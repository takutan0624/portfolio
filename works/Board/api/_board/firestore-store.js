// 交換日記の保存先 (Firestore)。文章と写真は core.js で暗号化済みのものだけが渡ってくる。
const MAX_ATTEMPTS = 10;
const WINDOW_MS = 15 * 60 * 1000;

export function createFirestoreStore(db, FieldValue) {
  const entries = db.collection("board_entries");
  const photoDocs = db.collection("board_photos");
  // PDF は 1件1MB の上限に収まるよう分けて置く。本体の情報が {id}、中身が {id}_0, {id}_1, …
  const files = db.collection("board_files");
  const attempts = db.collection("board_login_attempts");
  const meta = db.collection("board_meta").doc("state");
  // 画面はこの番号の変化だけを定期確認するので、読み取り回数が少なくて済む。
  const bump = (writer) => writer.set(meta, { version: FieldValue.increment(1) }, { merge: true });

  const deleteFile = (writer, { id, total }) => {
    writer.delete(files.doc(id));
    for (let i = 0; i < total; i++) writer.delete(files.doc(`${id}_${i}`));
  };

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
    async getFile(id) {
      const snap = await files.doc(id).get();
      return snap.exists ? { id, ...snap.data() } : null;
    },
    async getFilePart(id, index) {
      const snap = await files.doc(`${id}_${index}`).get();
      return snap.exists ? snap.data().payload : null;
    },
    // 手紙に付くまでは pendingSince を持つ。送りかけで残ったものは、次に送るときに片付ける
    async startFile({ id, by, at, total, payload, part }) {
      const batch = db.batch();
      batch.set(files.doc(id), { by, total, payload, count: 1, pendingSince: at });
      batch.set(files.doc(`${id}_0`), { payload: part });
      await batch.commit();
    },
    async addFilePart(id, by, index, part) {
      return db.runTransaction(async (tx) => {
        const snap = await tx.get(files.doc(id));
        const file = snap.exists ? snap.data() : null;
        if (!file || !file.pendingSince || file.by !== by || file.count !== index || index >= file.total) return false;
        tx.set(files.doc(`${id}_${index}`), { payload: part });
        tx.update(files.doc(id), { count: index + 1 });
        return true;
      });
    },
    async sweepFiles(before) {
      const snap = await files.where("pendingSince", "<", before).limit(5).get();
      if (!snap.docs.length) return;
      const batch = db.batch();
      snap.docs.forEach((d) => deleteFile(batch, { id: d.id, total: d.data().total }));
      await batch.commit();
    },
    async addEntry({ id, entry, photos }) {
      const batch = db.batch();
      batch.set(entries.doc(id), { ...entry, key: id });
      photos.forEach((p) => batch.set(photoDocs.doc(p.id), { payload: p.payload }));
      (entry.files || []).forEach((f) => batch.set(files.doc(f.id), { pendingSince: null }, { merge: true }));
      bump(batch);
      await batch.commit();
    },
    async removeEntry(id) {
      await db.runTransaction(async (tx) => {
        const snap = await tx.get(entries.doc(id));
        if (!snap.exists) return;
        (snap.data().photos || []).forEach((photoId) => tx.delete(photoDocs.doc(photoId)));
        (snap.data().files || []).forEach((file) => deleteFile(tx, file));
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
