// 交換日記の初期設定。パスワードを聞いて、Vercel に登録する2つの値を表示する。
// ファイルには何も保存しない。  使い方: node scripts/board-setup.mjs
import crypto from "node:crypto";
import readline from "node:readline";
import { hashPassword } from "../api/_board/password.js";

const MIN_LENGTH = 12;

function ask(question) {
  return new Promise((resolve) => {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout, terminal: true });
    process.stdout.write(question);
    rl._writeToOutput = () => {}; // 入力した文字を画面に出さない
    rl.question("", (answer) => {
      rl.close();
      process.stdout.write("\n");
      resolve(answer);
    });
  });
}

const password = await ask(`二人で使うパスワード (${MIN_LENGTH}文字以上、入力中は表示されません): `);
if (password.length < MIN_LENGTH) {
  console.error(`${MIN_LENGTH}文字以上にしてください。`);
  process.exit(1);
}
if ((await ask("もう一度入力: ")) !== password) {
  console.error("2回の入力が一致しませんでした。");
  process.exit(1);
}

console.log("\nVercel の Settings → Environment Variables に、次の2つを登録してください。\n");
console.log("BOARD_PASSWORD_HASH");
console.log(await hashPassword(password));
console.log("\nBOARD_SECRET");
console.log(crypto.randomBytes(32).toString("base64url"));
console.log("\nパスワードだけを変えるときは、BOARD_PASSWORD_HASH だけを差し替えてください。");
console.log("BOARD_SECRET を変えると、それまでの日記と写真は読めなくなります。");
