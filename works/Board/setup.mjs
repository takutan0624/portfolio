// オンライン糸電話の設定。パスワードを決める・変えるときに Mac で実行する。
//   cd works/Board && node setup.mjs
// 行うこと: パスワードのハッシュ化、暗号化キーの作成 (初回だけ)、
// HP の Vercel プロジェクトにある Firebase の鍵のコピー、公開し直し、動作確認。
// 値は Vercel に直接登録し、画面にもファイルにも出さない。
import crypto from "node:crypto";
import readline from "node:readline";
import { spawnSync } from "node:child_process";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { hashPassword } from "./api/_board/password.js";

const SITE = "https://online-itodenwa.vercel.app";
const PROJECT = "online-itodenwa";
const KEY_PROJECT = "portfolio";
const KEY_NAME = "FIREBASE_SERVICE_ACCOUNT_MENTAL";
const MIN_LENGTH = 12;
const HERE = dirname(fileURLToPath(import.meta.url));

// 下の readKey から呼ばれたときだけ通る
if (process.argv[2] === "--read-key") {
  console.log(`<<${Buffer.from(process.env[KEY_NAME] || "").toString("base64")}>>`);
  process.exit(0);
}

function stop(message) {
  console.error(`\n${message}`);
  process.exit(1);
}

function vercel(args, input = "") {
  const result = spawnSync("npx", ["--no-install", "vercel", ...args], { cwd: HERE, input, encoding: "utf8", timeout: 5 * 60 * 1000 });
  return { ok: result.status === 0, out: result.stdout || "" };
}

function ask(question) {
  return new Promise((resolve) => {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout, terminal: true });
    process.stdout.write(question);
    rl._writeToOutput = () => {}; // 入力した文字を画面に出さない
    rl.on("SIGINT", () => stop("中止しました。何も変更していません。"));
    rl.question("", (answer) => {
      rl.close();
      process.stdout.write("\n");
      resolve(answer);
    });
  });
}

function readKey() {
  const { out } = vercel(["env", "run", "-e", "production", "--project", KEY_PROJECT, "--", "node", "setup.mjs", "--read-key"]);
  const key = Buffer.from(/<<([A-Za-z0-9+/=]*)>>/.exec(out)?.[1] || "", "base64").toString("utf8");
  try {
    return JSON.parse(key).private_key ? key : "";
  } catch {
    return "";
  }
}

function save(name, value) {
  const { ok } = vercel(["env", "add", name, "--environment", "production", "--project", PROJECT, "--sensitive", "--force", "--yes"], value);
  if (!ok) stop(`${name} を登録できませんでした。もう一度実行してください。`);
}

const password = await ask(`二人で使うパスワード (${MIN_LENGTH}文字以上、入力中は表示されません): `);
if (password.length < MIN_LENGTH) stop(`${MIN_LENGTH}文字以上にしてください。何も変更していません。`);
if ((await ask("もう一度入力: ")) !== password) stop("2回の入力が一致しませんでした。何も変更していません。");

console.log("\n1/3 設定を確認しています…");
const list = vercel(["env", "ls", "production", "--project", PROJECT]);
if (!list.ok) stop("Vercel に接続できませんでした。npx vercel login でログインしてからもう一度お試しください。");
const has = (name) => new RegExp(`\\b${name}\\b`).test(list.out);
const key = has(KEY_NAME) ? "" : readKey();
if (!has(KEY_NAME) && !key) stop("HP の Vercel プロジェクトから Firebase の鍵を読み取れませんでした。何も変更していません。");

console.log("2/3 設定を登録しています…");
if (key) save(KEY_NAME, key);
// 変えると過去の日記が読めなくなるので、すでにあるときは触らない
if (!has("BOARD_SECRET")) save("BOARD_SECRET", crypto.randomBytes(32).toString("base64url"));
save("BOARD_PASSWORD_HASH", await hashPassword(password));

console.log("3/3 公開し直しています (1分ほどかかります)…");
if (!vercel(["deploy", "--prod", "--yes"]).ok) stop("設定は登録できましたが、公開し直せませんでした。もう一度実行してください。");

const res = await fetch(`${SITE}/api/board`, {
  method: "POST",
  headers: { "Content-Type": "application/json", Origin: SITE },
  body: JSON.stringify({ action: "login", password }),
}).catch(() => null);
if (!res?.ok) stop(`公開はできましたが、ログインの確認に失敗しました (${res?.status ?? "通信エラー"})。この表示を Claude に伝えてください。`);
console.log(`\n完了しました。${SITE} を開いて、決めたパスワードで入れます。`);
