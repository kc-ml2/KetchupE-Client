import { createCipheriv, createDecipheriv, randomBytes, scryptSync } from "node:crypto";

function derive(password: string, salt: Buffer) {
  if (password.length < 12 || salt.length !== 16) throw new Error("인증 파일 비밀번호는 12자 이상이어야 합니다.");
  return scryptSync(password, salt, 32, { N: 131072, r: 8, p: 1, maxmem: 256 * 1024 * 1024 });
}

export function sealCredential(data: object, password: string) {
  const salt = randomBytes(16);
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", derive(password, salt), iv);
  const payload = Buffer.concat([cipher.update(JSON.stringify(data), "utf8"), cipher.final()]);
  return JSON.stringify({ version: 2, salt: salt.toString("base64"), iv: iv.toString("base64"),
    payload: payload.toString("base64"), tag: cipher.getAuthTag().toString("base64") });
}

export function openCredential(text: string, password: string) {
  const bundle = JSON.parse(text);
  if (bundle.version !== 2) throw new Error("인증 파일을 재발급하세요.");
  const decode = (field: string) => Buffer.from(bundle[field], "base64");
  const decipher = createDecipheriv("aes-256-gcm", derive(password, decode("salt")), decode("iv"), { authTagLength: 16 });
  decipher.setAuthTag(decode("tag"));
  return JSON.parse(Buffer.concat([decipher.update(decode("payload")), decipher.final()]).toString("utf8"));
}
