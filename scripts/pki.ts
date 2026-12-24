import { execFileSync } from "node:child_process";
import { sealCredential } from "../electron/credential.js";
import { createHash, randomBytes, X509Certificate } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import dotenv from "dotenv";
import { members, pkiPath, validId } from "../electron/pki.js";

dotenv.config({ quiet: true });
process.umask(0o077);
const dir = pkiPath(process.env);
const [action, id, profile = "desktop"] = process.argv.slice(2);
if (action === "init") mkdirSync(dir, { mode: 0o700 }); // Never overwrite a CA.
const lock = path.join(dir, ".lock");
mkdirSync(lock);
try {
  const tmp = mkdtempSync(path.join(lock, "tmp-"));
  const read = (name: string) => readFileSync(path.join(dir, name), "utf8");
  const ssl = (...args: string[]) => execFileSync("openssl", args, { cwd: dir, stdio: ["ignore", "ignore", "pipe"] });
  const issue = (name: string, purpose: "clientAuth" | "serverAuth") => {
    const key = path.join(tmp, "leaf.key");
    const csr = path.join(tmp, "leaf.csr");
    const crt = path.join(tmp, "leaf.crt");
    const ext = path.join(tmp, "extensions");
    writeFileSync(ext, `basicConstraints=critical,CA:FALSE\nkeyUsage=critical,digitalSignature\nextendedKeyUsage=${purpose}\n` +
      (purpose === "serverAuth" ? `subjectAltName=DNS:${name}\n` : ""));
    ssl("req", "-new", "-newkey", "ec", "-pkeyopt", "ec_paramgen_curve:P-256", "-nodes", "-subj", `/CN=${name}`, "-keyout", key, "-out", csr);
    ssl("x509", "-req", "-in", csr, "-CA", "ca.crt", "-CAkey", "ca.key", "-set_serial", `0x${randomBytes(16).toString("hex")}`, "-days", "365", "-sha256", "-extfile", ext, "-out", crt);
    return { key, crt };
  };
  const save = (rows: ReturnType<typeof members>) => {
    const file = path.join(tmp, "members.json");
    writeFileSync(file, JSON.stringify(rows, null, 2) + "\n");
    renameSync(file, path.join(dir, "members.json"));
  };
  if (action === "init") {
    ssl("req", "-x509", "-newkey", "ec", "-pkeyopt", "ec_paramgen_curve:P-256", "-nodes", "-days", "3650", "-subj", "/CN=KetchupE CA", "-keyout", "ca.key", "-out", "ca.crt", "-addext", "basicConstraints=critical,CA:TRUE,pathlen:0", "-addext", "keyUsage=critical,keyCertSign,cRLSign");
    save([]);
  }
  if (action === "init" || action === "renew") {
    const leaf = issue("ketchupe.internal", "serverAuth");
    renameSync(leaf.key, path.join(dir, "server.key"));
    renameSync(leaf.crt, path.join(dir, "server.crt"));
    console.log(`Server certificate: ${dir}/server.crt`);
  } else if (action === "list") {
    console.table(members(dir));
  } else {
    if (!id || !validId.test(id)) throw new Error("사용자 ID: 영문, 숫자, -, _ (최대 64자)");
    const rows = members(dir);
    const found = rows.some(row => row.id === id);
    if (action === "revoke" && found) {
      save(rows.filter(row => row.id !== id));
      console.log(`Revoked: ${id}`);
    } else if (action === "issue" && !found) {
      if (profile !== "desktop" && profile !== "finance") throw new Error("프로필: desktop 또는 finance");
      const maruKey = process.env.KETCHUPE_ISSUE_MARU_KEY?.trim();
      const password = process.env.KETCHUPE_ISSUE_PASSWORD;
      if (!maruKey || !/^[!-~]{1,4096}$/.test(maruKey) || !password) throw new Error("KETCHUPE_ISSUE_MARU_KEY 및 KETCHUPE_ISSUE_PASSWORD가 필요합니다.");
      const maruHash = createHash("sha256").update(maruKey).digest("hex");
      const leaf = issue(id, "clientAuth");
      const cert = readFileSync(leaf.crt, "utf8");
      const file = path.join(dir, `${id}.ketchup`);
      const bundle = { ca: read("ca.crt"), cert, key: readFileSync(leaf.key, "utf8"), maruKey };
      writeFileSync(path.join(tmp, "bundle"), sealCredential(bundle, password));
      renameSync(path.join(tmp, "bundle"), file);
      save([...rows, { id, profile, maruHash, fingerprint: new X509Certificate(cert).fingerprint256 }]);
      console.log(`Client file: ${file}`);
    } else throw new Error("사용자 등록 상태를 확인하세요: npm run client:list");
  }
} finally {
  rmSync(lock, { recursive: true, force: true });
}
