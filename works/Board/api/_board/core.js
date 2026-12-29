// オンライン糸電話 (ふたりの交換日記): 認証・暗号化・リクエスト処理。
// "_" で始まるフォルダなので Vercel はこのファイルを公開APIとして扱わない。
import { historyText } from "./history.js";
import crypto from "node:crypto";
import { isPasswordHash, verifyPassword } from "./password.js";

const COOKIE = "board_session";
const SESSION_MS = 30 * 24 * 60 * 60 * 1000;
const EXPORT_MEMBER = "1"; // 全履歴を書き出せる人 (setup.mjs で1人目に登録した人)
const MAX_TEXT = 2000;
const MAX_COMMENT = 500;
const MAX_PHOTOS = 4; // 0 にすると写真の投稿を受け付けない (index.html 側の MAX_PHOTOS も合わせる)
const MAX_FILES = 3; // 0 にすると PDF を受け付けない (index.html 側の MAX_FILES も合わせる)
const MAX_FILE_BYTES = 10 * 1024 * 1024;
const FILE_PART_BYTES = 700 * 1024; // index.html 側と合わせる
const FILE_KEEP_MS = 24 * 60 * 60 * 1000; // 手紙に付かなかった送りかけの PDF を残す時間
const MAX_PHOTO_BYTES = 700 * 1024; // Firestore の1件1MBの上限に収めるため
const PAGE_SIZE = 20;
const MIN_SECRET = 32;

const hmac = (key, value) => crypto.createHmac("sha256", key).update(value).digest();

function safeEqual(a, b) {
  const key = crypto.randomBytes(32);
  return crypto.timingSafeEqual(hmac(key, String(a)), hmac(key, String(b)));
}

// 本人のパスワードハッシュも鍵に含めるので、変更するとその人の全端末がログアウトされる。
function sign(cfg, member, exp) {
  return hmac(hmac(cfg.secret, `session:${member.id}:${member.hash}`), exp).toString("base64url");
}

function createToken(cfg, member, now) {
  const exp = String(now + SESSION_MS);
  return `${member.id}.${exp}.${sign(cfg, member, exp)}`;
}

function memberFromToken(cfg, token, now) {
  const [id, exp, sig] = String(token || "").split(".");
  const member = cfg.members.find((m) => m.id === id);
  if (!member || !sig || !(Number(exp) > now)) return null;
  return safeEqual(sig, sign(cfg, member, exp)) ? member : null;
}

// どちらのパスワードかで、どちらの人かを決める
async function memberFromPassword(cfg, password) {
  const results = await Promise.all(cfg.members.map((m) => verifyPassword(password, m.hash)));
  return cfg.members[results.indexOf(true)] || null;
}

function readCookie(req) {
  const found = String(req.headers.cookie || "")
    .split(";")
    .map((v) => v.trim())
    .find((v) => v.startsWith(`${COOKIE}=`));
  return found ? found.slice(COOKIE.length + 1) : "";
}

function cookie(value, maxAgeMs) {
  return `${COOKIE}=${value}; Path=/api/board; HttpOnly; Secure; SameSite=Strict; Max-Age=${Math.floor(maxAgeMs / 1000)}`;
}

function encrypt(secret, buffer) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", hmac(secret, "messages"), iv);
  const body = Buffer.concat([cipher.update(buffer), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), body]).toString("base64");
}

function decrypt(secret, payload) {
  const raw = Buffer.from(payload, "base64");
  const decipher = crypto.createDecipheriv("aes-256-gcm", hmac(secret, "messages"), raw.subarray(0, 12));
  decipher.setAuthTag(raw.subarray(12, 28));
  return Buffer.concat([decipher.update(raw.subarray(28)), decipher.final()]);
}

const encryptJson = (secret, data) => encrypt(secret, Buffer.from(JSON.stringify(data), "utf8"));

function decryptJson(secret, payload) {
  try {
    return JSON.parse(decrypt(secret, payload).toString("utf8"));
  } catch {
    return { by: "", text: "(この内容は復号できませんでした)" };
  }
}

function toEntry(cfg, me, row) {
  const reveal = (item) => {
    const { by, text } = decryptJson(cfg.secret, item.payload);
    const author = cfg.members.find((m) => m.id === by);
    return { id: item.id, at: item.at, text, name: author?.name || "?", mine: by === me.id };
  };
  return {
    ...reveal(row),
    date: row.date,
    photos: row.photos || [],
    files: decryptJson(cfg.secret, row.payload).files || [],
    openedAt: row.openedAt || null,
    comments: (row.comments || []).map(reveal).sort((a, b) => a.at - b.at),
  };
}

// 手紙の日付は、出した瞬間の日本時間で決める。画面から送られた日付は使わない
const dateInJapan = (at) => new Date(at + 9 * 60 * 60 * 1000).toISOString().slice(0, 10);

// 画面側でJPEGに変換してから送られてくる。JPEG以外は受け付けない。
function parsePhoto(value) {
  if (typeof value !== "string") return null;
  const buffer = Buffer.from(value, "base64");
  const isJpeg = buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff;
  return isJpeg && buffer.length <= MAX_PHOTO_BYTES ? buffer : null;
}

const isId = (value) => typeof value === "string" && /^[A-Za-z0-9_-]{1,64}$/.test(value);
const newId = () => crypto.randomBytes(12).toString("hex");

function clientKey(req, secret) {
  const ip = String(req.headers["x-real-ip"] || req.headers["x-forwarded-for"] || "unknown").split(",")[0].trim();
  return hmac(secret, `ip:${ip}`).toString("hex").slice(0, 32);
}

function isSameOrigin(req) {
  try {
    return new URL(req.headers.origin).host === req.headers.host;
  } catch {
    return false;
  }
}

export function createHandler({ getStore, getConfig, now = Date.now }) {
  return async function handler(req, res) {
    res.setHeader("Cache-Control", "no-store");
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Referrer-Policy", "no-referrer");
    const fail = (status, error) => res.status(status).json({ error });

    if (req.method !== "GET" && req.method !== "POST") return fail(405, "Method Not Allowed");

    const cfg = getConfig();
    if (cfg.members.length !== 2 || !cfg.members.every((m) => m.name && isPasswordHash(m.hash)) || cfg.secret.length < MIN_SECRET) {
      return fail(503, "交換日記の初期設定がまだ終わっていません。");
    }

    try {
      const me = memberFromToken(cfg, readCookie(req), now());
      const isAuthor = (item) => decryptJson(cfg.secret, item.payload).by === me.id;

      if (req.method === "GET") {
        if (!me) return fail(401, "ログインしてください。");
        const store = await getStore();

        if (req.query?.photo !== undefined) {
          if (!isId(req.query.photo)) return fail(400, "Invalid id");
          const payload = await store.getPhoto(req.query.photo);
          if (!payload) return fail(404, "写真が見つかりません。");
          const image = decrypt(cfg.secret, payload);
          res.setHeader("Content-Type", "image/jpeg");
          res.setHeader("Cache-Control", "private, max-age=3600");
          return res.status(200).send(image);
        }

        if (req.query?.file !== undefined) {
          if (!isId(req.query.file)) return fail(400, "Invalid id");
          const file = await store.getFile(req.query.file);
          const part = file && !file.pendingSince ? await store.getFilePart(file.id, 0) : null;
          if (!part) return fail(404, "PDFが見つかりません。");
          const { name, size } = decryptJson(cfg.secret, file.payload);
          res.setHeader("Content-Type", "application/pdf");
          res.setHeader("Content-Length", String(size));
          res.setHeader("Content-Disposition", `inline; filename="letter.pdf"; filename*=UTF-8''${encodeURIComponent(name).replace(/['()*]/g, (c) => "%" + c.charCodeAt(0).toString(16))}`);
          res.status(200);
          res.write(decrypt(cfg.secret, part));
          try {
            // 一度に返せる大きさに上限があるので、少しずつ流す
            for (let i = 1; i < file.total; i++) res.write(decrypt(cfg.secret, await store.getFilePart(file.id, i)));
            return res.end();
          } catch (e) {
            console.error("board file error:", e?.message);
            return res.destroy();
          }
        }

        if (req.query?.export !== undefined) {
          if (me.id !== EXPORT_MEMBER) return fail(403, "書き出しはできません。");
          const rows = [];
          for (let page; !page || page.length === 100; ) {
            page = await store.list({ before: rows.at(-1)?.id || "", limit: 100 });
            rows.push(...page);
          }
          const partner = cfg.members.find((m) => m !== me).name;
          const text = Buffer.from("\ufeff" + historyText(rows.map((row) => toEntry(cfg, me, row)), { partner, at: now() }), "utf8");
          res.setHeader("Content-Type", "text/plain; charset=utf-8");
          res.setHeader("Content-Disposition", 'attachment; filename="history.txt"');
          res.status(200);
          for (let i = 0; i < text.length; i += 1024 * 1024) res.write(text.subarray(i, i + 1024 * 1024));
          return res.end();
        }

        const before = isId(req.query?.before) ? req.query.before : "";
        const version = await store.getVersion();
        if (!before && req.query?.v === String(version)) {
          return res.status(200).json({ unchanged: true });
        }
        const rows = await store.list({ before, limit: PAGE_SIZE + 1 });
        return res.status(200).json({
          version: String(version),
          me: me.name,
          canExport: me.id === EXPORT_MEMBER,
          partner: cfg.members.find((m) => m !== me).name,
          entries: rows.slice(0, PAGE_SIZE).map((row) => toEntry(cfg, me, row)),
          more: rows.length > PAGE_SIZE,
        });
      }

      if (!isSameOrigin(req)) return fail(403, "Origin not allowed");
      if (!String(req.headers["content-type"] || "").includes("application/json")) {
        return fail(415, "Unsupported Content-Type");
      }
      const body = req.body && typeof req.body === "object" ? req.body : {};

      if (body.action === "login") {
        const store = await getStore();
        const key = clientKey(req, cfg.secret);
        // 照合前に回数を数えるので、同時に大量に試しても制限を超えられない。
        if (!(await store.takeLoginAttempt(key, now()))) {
          return fail(429, "試行回数が多すぎます。15分ほど待ってからもう一度お試しください。");
        }
        const member = await memberFromPassword(cfg, body.password);
        if (!member) {
          return fail(401, "パスワードが違います。");
        }
        await store.clearLoginAttempts(key);
        res.setHeader("Set-Cookie", cookie(createToken(cfg, member, now()), SESSION_MS));
        return res.status(200).json({ ok: true, name: member.name });
      }

      if (body.action === "logout") {
        res.setHeader("Set-Cookie", cookie("", 0));
        return res.status(200).json({ ok: true });
      }

      if (!me) return fail(401, "ログインしてください。");

      // PDF は分けて送られてくる。最初の分で番号を渡し、続きは順番どおりにだけ受け取る
      if (body.action === "upload") {
        const index = body.index, size = body.size;
        if (!MAX_FILES || !Number.isInteger(size) || size < 1 || size > MAX_FILE_BYTES) return fail(400, `PDFは${MAX_FILE_BYTES / 1024 / 1024}MBまでです。`);
        const total = Math.ceil(size / FILE_PART_BYTES);
        if (!Number.isInteger(index) || index < 0 || index >= total) return fail(400, "Invalid part");
        const data = Buffer.from(typeof body.data === "string" ? body.data : "", "base64");
        if (data.length !== Math.min(FILE_PART_BYTES, size - index * FILE_PART_BYTES)) return fail(400, "PDFを読み込めませんでした。");
        const store = await getStore();
        const part = encrypt(cfg.secret, data);
        if (index > 0) {
          if (!isId(body.file)) return fail(400, "Invalid id");
          const added = await store.addFilePart(body.file, me.id, index, part);
          return added ? res.status(200).json({ ok: true, file: body.file }) : fail(409, "PDFを送れませんでした。もう一度お試しください。");
        }
        if (data.subarray(0, 5).toString("latin1") !== "%PDF-") return fail(400, "PDFではないファイルです。");
        const name = String(body.name || "").toWellFormed().replace(/[\u0000-\u001f\u007f/\\]/g, "").slice(0, 120).toWellFormed() || "letter.pdf";
        const at = now(), id = newId();
        await store.sweepFiles(at - FILE_KEEP_MS);
        await store.startFile({ id, by: me.id, at, total, payload: encryptJson(cfg.secret, { name, size }), part });
        return res.status(200).json({ ok: true, file: id });
      }

      if (body.action === "post" || body.action === "comment") {
        const max = body.action === "post" ? MAX_TEXT : MAX_COMMENT;
        const text = String(body.text || "").trim();
        if (text.length > max) return fail(400, `${max}文字以内で入力してください。`);
        const at = now();
        if (body.action === "comment") {
          const payload = encryptJson(cfg.secret, { by: me.id, text });
          if (!text) return fail(400, "コメントを入力してください。");
          if (!isId(body.id)) return fail(400, "Invalid id");
          const store = await getStore();
          const added = await store.addComment(body.id, { id: newId(), at, payload });
          return added ? res.status(200).json({ ok: true }) : fail(404, "この日記は削除されています。");
        }

        const date = dateInJapan(at);
        const sent = Array.isArray(body.photos) ? body.photos : [];
        if (sent.length > MAX_PHOTOS) return fail(400, `写真は${MAX_PHOTOS}枚までです。`);
        const images = sent.map(parsePhoto);
        if (images.includes(null)) return fail(400, "写真を読み込めませんでした。");
        const fileIds = Array.isArray(body.files) ? [...new Set(body.files)] : [];
        if (fileIds.length > MAX_FILES) return fail(400, `PDFは${MAX_FILES}つまでです。`);
        if (!fileIds.every(isId)) return fail(400, "Invalid id");
        if (!text && !images.length && !fileIds.length) return fail(400, "文章か写真、PDFを入れてください。");
        const photos = images.map((image) => ({ id: newId(), payload: encrypt(cfg.secret, image) }));
        const store = await getStore();
        const files = await Promise.all(fileIds.map((fileId) => store.getFile(fileId)));
        if (!files.every((f) => f && f.pendingSince && f.by === me.id && f.count === f.total)) return fail(400, "PDFをもう一度選び直してください。");
        const attached = files.map((f) => ({ id: f.id, ...decryptJson(cfg.secret, f.payload) }));
        const payload = encryptJson(cfg.secret, { by: me.id, text, files: attached });
        // id の順番がそのまま「日付順、同じ日は書いた順」になる
        const id = `${date}_${String(at).padStart(15, "0")}_${newId().slice(0, 8)}`;
        await store.addEntry({
          id,
          entry: { date, at, payload, photos: photos.map((p) => p.id), files: files.map((f) => ({ id: f.id, total: f.total })), comments: [] },
          photos,
        });
        return res.status(200).json({ ok: true, id });
      }

      if (body.action === "open") {
        if (!isId(body.id)) return fail(400, "Invalid id");
        const store = await getStore();
        const entry = await store.getEntry(body.id);
        if (!entry) return fail(404, "この手紙は削除されています。");
        // 自分の手紙を読み返しても開封にはならない。最初の1回だけ記録する
        const row = isAuthor(entry) ? entry : await store.markOpened(body.id, now());
        if (!row) return fail(404, "この手紙は削除されています。");
        return res.status(200).json({ ok: true, entry: toEntry(cfg, me, row) });
      }

      // 手紙は相手が開封する前だけ、コメントはいつでも、書いた本人が直せる
      if (body.action === "edit") {
        const isComment = body.commentId !== undefined;
        if (!isId(body.id) || (isComment && !isId(body.commentId))) return fail(400, "Invalid id");
        const max = isComment ? MAX_COMMENT : MAX_TEXT;
        const text = String(body.text || "").trim();
        if (text.length > max) return fail(400, `${max}文字以内で入力してください。`);
        const store = await getStore();
        const entry = await store.getEntry(body.id);
        const target = isComment ? entry?.comments?.find((c) => c.id === body.commentId) : entry;
        if (!target) return fail(404, "すでに削除されています。");
        if (!isAuthor(target)) return fail(403, "自分が書いたものだけ直せます。");
        if (!text && isComment) return fail(400, "コメントを入力してください。");
        if (!text && !entry.photos?.length && !entry.files?.length) return fail(400, "文章か写真、PDFを入れてください。");
        const payload = encryptJson(cfg.secret, { ...decryptJson(cfg.secret, target.payload), text });
        const result = isComment ? await store.editComment(body.id, body.commentId, payload) : await store.editEntry(body.id, payload);
        if (result === "missing") return fail(404, "すでに削除されています。");
        if (result === "opened") return fail(409, `${cfg.members.find((m) => m !== me).name}さんが開封したので、もう直せません。`);
        return res.status(200).json({ ok: true });
      }

      if (body.action === "delete") {
        if (!isId(body.id)) return fail(400, "Invalid id");
        if (body.commentId !== undefined && !isId(body.commentId)) return fail(400, "Invalid id");
        const store = await getStore();
        const entry = await store.getEntry(body.id);
        const target = body.commentId ? entry?.comments?.find((c) => c.id === body.commentId) : entry;
        if (!target) return res.status(200).json({ ok: true });
        if (!isAuthor(target)) return fail(403, "自分が書いたものだけ削除できます。");
        if (body.commentId) await store.removeComment(body.id, body.commentId);
        else await store.removeEntry(body.id);
        return res.status(200).json({ ok: true });
      }

      return fail(400, "Unknown action");
    } catch (e) {
      console.error("board error:", e?.message);
      return fail(500, "サーバーでエラーが起きました。少し待ってからもう一度お試しください。");
    }
  };
}
