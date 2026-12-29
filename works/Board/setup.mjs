// オンライン糸電話の設定。パスワードを決める・変えるときに Mac で実行する。
//   cd works/Board && node setup.mjs
// 一人ずつ別のパスワードにする。どちらのパスワードで入ったかで、どちらの画面かが決まる。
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

function ask(question, { hidden = false } = {}) {
  return new Promise((resolve) => {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout, terminal: true });
    if (hidden) {
      process.stdout.write(question);
      rl._writeToOutput = () => {}; // 入力した文字を画面に出さない
    }
    rl.on("SIGINT", () => stop("中止しました。何も変更していません。"));
    rl.question(hidden ? "" : question, (answer) => {
      rl.close();
      if (hidden) process.stdout.write("\n");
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

async function askMember(id) {
  console.log(`\n── ${id}人目 ──`);
  const name = (await ask("画面に出す名前: ")).trim();
  if (!name || name.length > 20) stop("名前は1〜20文字で入力してください。何も変更していません。");
  const password = await ask(`${name}さんのパスワード (${MIN_LENGTH}文字以上、入力中は表示されません): `, { hidden: true });
  if (password.length < MIN_LENGTH) stop(`${MIN_LENGTH}文字以上にしてください。何も変更していません。`);
  if ((await ask("もう一度入力: ", { hidden: true })) !== password) stop("2回の入力が一致しませんでした。何も変更していません。");
  return { id, name, password };
}

console.log("1/3 設定を確認しています…");
const list = vercel(["env", "ls", "production", "--project", PROJECT]);
if (!list.ok) stop("Vercel に接続できませんでした。npx vercel login でログインしてからもう一度お試しください。");
const has = (name) => new RegExp(`\\b${name}\\b`).test(list.out);
const key = has(KEY_NAME) ? "" : readKey();
if (!has(KEY_NAME) && !key) stop("HP の Vercel プロジェクトから Firebase の鍵を読み取れませんでした。何も変更していません。");

const members = [];
if (has("BOARD_MEMBER_1") && has("BOARD_MEMBER_2")) {
  const id = (await ask("\nどちらを変更しますか？ (1 = 1人目、2 = 2人目): ")).trim();
  if (id !== "1" && id !== "2") stop("1 か 2 を入力してください。何も変更していません。");
  members.push(await askMember(id));
} else {
  members.push(await askMember("1"), await askMember("2"));
  if (members[0].password === members[1].password) stop("二人のパスワードは別々にしてください。何も変更していません。");
}

console.log("\n2/3 設定を登録しています…");
if (key) save(KEY_NAME, key);
// 変えると過去の日記が読めなくなるので、すでにあるときは触らない
if (!has("BOARD_SECRET")) save("BOARD_SECRET", crypto.randomBytes(32).toString("base64url"));
for (const { id, name, password } of members) {
  save(`BOARD_MEMBER_${id}`, JSON.stringify({ name, hash: await hashPassword(password) }));
}

console.log("3/3 公開し直しています (1分ほどかかります)…");
if (!vercel(["deploy", "--prod", "--yes"]).ok) stop("設定は登録できましたが、公開し直せませんでした。もう一度実行してください。");

for (const { name, password } of members) {
  const res = await fetch(`${SITE}/api/board`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: SITE },
    body: JSON.stringify({ action: "login", password }),
  }).catch(() => null);
  if (!res?.ok) stop(`公開はできましたが、${name}さんのログイン確認に失敗しました (${res?.status ?? "通信エラー"})。この表示を Claude に伝えてください。`);
  if ((await res.json()).name !== name) stop("二人のパスワードが同じになっています。もう一度実行して、別のパスワードにしてください。");
}
console.log(`\n完了しました。${SITE} を開いて、それぞれのパスワードで入れます。`);
