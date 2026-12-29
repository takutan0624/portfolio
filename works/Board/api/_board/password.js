// パスワードは元に戻せない形 (scrypt) にして保存し、照合だけを行う。
import crypto from "node:crypto";
import { promisify } from "node:util";

const scrypt = promisify(crypto.scrypt);
const OPTIONS = { N: 32768, r: 8, p: 1, maxmem: 64 * 1024 * 1024 };
const FORMAT = /^scrypt\.([A-Za-z0-9_-]{22})\.([A-Za-z0-9_-]{43})$/;

export const isPasswordHash = (value) => FORMAT.test(value);

export async function hashPassword(password) {
  const salt = crypto.randomBytes(16);
  const hash = await scrypt(password.normalize("NFKC"), salt, 32, OPTIONS);
  return `scrypt.${salt.toString("base64url")}.${hash.toString("base64url")}`;
}

export async function verifyPassword(password, stored) {
  const match = FORMAT.exec(stored);
  if (!match || typeof password !== "string" || password.length > 200) return false;
  const hash = await scrypt(password.normalize("NFKC"), Buffer.from(match[1], "base64url"), 32, OPTIONS);
  return crypto.timingSafeEqual(hash, Buffer.from(match[2], "base64url"));
}
