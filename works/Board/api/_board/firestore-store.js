// 交換日記の保存先 (Firestore)。文章と写真は core.js で暗号化済みのものだけが渡ってくる。
const MAX_ATTEMPTS = 10;
const WINDOW_MS = 15 * 60 * 1000;

export function createFirestoreStore(db, FieldValue) {
  const entries = db.collection("board_entries");
  const photoDocs = db.collection("board_photos");
  const attempts = db.collection("board_login_attempts");
  const meta = db.collection("board_meta").doc("state");
  // 画面はこの番号の変化だけを定期確認するので、読み取り回数が少なくて済む。
  const bump = (writer) => writer.set(meta, { version: FieldValue.increment(1) }, { merge: true });

  return {
    async getVersion() {
      const snap = await meta.get();
      return snap.exists ? snap.data().version : 0;
    },
    async list({ before, limit }) {
      let q = entries.orderBy("key", "desc");
      if (before) q = q.where("key", "<", before);
      const snap = await q.limit(limit).get();
      return snap.docs.map((d) => ({ id: d.id, ...d.data() }));
    },
    async getEntry(id) {
      const snap = await entries.doc(id).get();
      return snap.exists ? { id, ...snap.data() } : null;
    },
    // 開封の記録と本文の読み取りを一度に行い、直している途中の手紙とすれ違わないようにする
    async markOpened(id, at) {
      return db.runTransaction(async (tx) => {
        const snap = await tx.get(entries.doc(id));
        if (!snap.exists) return null;
        const row = { id, ...snap.data() };
        if (row.openedAt) return row;
        tx.update(entries.doc(id), { openedAt: at });
        bump(tx);
        return { ...row, openedAt: at };
      });
    },
    // 書き込む瞬間に未開封かを確かめる。相手が先に開封していたら書き換えない
    async editEntry(id, payload) {
      return db.runTransaction(async (tx) => {
        const snap = await tx.get(entries.doc(id));
        if (!snap.exists) return "missing";
        if (snap.data().openedAt) return "opened";
        tx.update(entries.doc(id), { payload });
        bump(tx);
        return "ok";
      });
    },
    async editComment(id, commentId, payload) {
      return db.runTransaction(async (tx) => {
        const snap = await tx.get(entries.doc(id));
        const comments = (snap.exists && snap.data().comments) || [];
        if (!comments.some((c) => c.id === commentId)) return "missing";
        tx.update(entries.doc(id), { comments: comments.map((c) => (c.id === commentId ? { ...c, payload } : c)) });
        bump(tx);
        return "ok";
      });
    },
    async getPhoto(id) {
      const snap = await photoDocs.doc(id).get();
      return snap.exists ? snap.data().payload : null;
    },
    async addEntry({ id, entry, photos }) {
      const batch = db.batch();
      batch.set(entries.doc(id), { ...entry, key: id });
      photos.forEach((p) => batch.set(photoDocs.doc(p.id), { payload: p.payload }));
      bump(batch);
      await batch.commit();
    },
    async removeEntry(id) {
      await db.runTransaction(async (tx) => {
        const snap = await tx.get(entries.doc(id));
        if (!snap.exists) return;
        (snap.data().photos || []).forEach((photoId) => tx.delete(photoDocs.doc(photoId)));
        tx.delete(entries.doc(id));
        bump(tx);
      });
    },
    async addComment(id, comment) {
      return db.runTransaction(async (tx) => {
        const snap = await tx.get(entries.doc(id));
        if (!snap.exists) return false;
        tx.update(entries.doc(id), { comments: [...(snap.data().comments || []), comment] });
        bump(tx);
        return true;
      });
    },
    async removeComment(id, commentId) {
      await db.runTransaction(async (tx) => {
        const snap = await tx.get(entries.doc(id));
        if (!snap.exists) return;
        tx.update(entries.doc(id), { comments: (snap.data().comments || []).filter((c) => c.id !== commentId) });
        bump(tx);
      });
    },
    async takeLoginAttempt(key, now) {
      const ref = attempts.doc(key);
      return db.runTransaction(async (tx) => {
        const snap = await tx.get(ref);
        const prev = snap.exists ? snap.data() : null;
        const current = prev && prev.resetAt > now ? prev : { count: 0, resetAt: now + WINDOW_MS };
        if (current.count >= MAX_ATTEMPTS) return false;
        tx.set(ref, { count: current.count + 1, resetAt: current.resetAt });
        return true;
      });
    },
    async clearLoginAttempts(key) {
      await attempts.doc(key).delete();
    },
  };
}
