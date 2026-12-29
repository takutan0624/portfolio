// オンライン糸電話 (ふたりの交換日記) API
// HP本体とは別の Vercel プロジェクト (Root Directory: works/Board) として公開する。
// 必要な環境変数 (Vercel):
// (最初の2つは node setup.mjs で作る。値は Git に入れない)
//   BOARD_PASSWORD_HASH  二人で使うパスワードをハッシュ化したもの
//   BOARD_SECRET         暗号化用のランダムな文字列。変更すると過去の日記は読めなくなる
//   FIREBASE_SERVICE_ACCOUNT_MENTAL  Mental partner と同じ Firebase を使う
import admin from "firebase-admin";
import { createHandler } from "./_board/core.js";
import { createFirestoreStore } from "./_board/firestore-store.js";

const APP_NAME = "board";
let store = null;

function getStore() {
  if (store) return store;
  const raw = process.env.FIREBASE_SERVICE_ACCOUNT_MENTAL;
  if (!raw) throw new Error("FIREBASE_SERVICE_ACCOUNT_MENTAL is not set");
  const app =
    admin.apps.find((a) => a?.name === APP_NAME) ||
    admin.initializeApp({ credential: admin.credential.cert(JSON.parse(raw)) }, APP_NAME);
  store = createFirestoreStore(app.firestore(), admin.firestore.FieldValue);
  return store;
}

export default createHandler({
  getStore,
  getConfig: () => ({
    passwordHash: process.env.BOARD_PASSWORD_HASH || "",
    secret: process.env.BOARD_SECRET || "",
  }),
});
