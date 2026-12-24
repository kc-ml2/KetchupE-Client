import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";

export const pkiPath = (env: NodeJS.ProcessEnv) => path.resolve(env.KETCHUPE_PKI_DIR || path.join(homedir(), ".ketchupe-pki"));
export type Member = { id: string; fingerprint: string; profile?: "desktop" | "finance"; maruHash?: string };
export const validId = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/;

export function members(dir: string): Member[] {
  const records = JSON.parse(readFileSync(path.join(dir, "members.json"), "utf8"));
  const ids = new Set<string>();
  const fingerprints = new Set<string>();
  if (!Array.isArray(records)) throw new Error("Invalid members.json");
  for (const row of records) {
    if (typeof row?.id !== "string" || !validId.test(row.id) || typeof row.fingerprint !== "string" ||
        !/^(?:[0-9A-F]{2}:){31}[0-9A-F]{2}$/.test(row.fingerprint) || ids.has(row.id) || fingerprints.has(row.fingerprint)) {
      throw new Error("Invalid member");
    }
    if (row.profile !== undefined || row.maruHash !== undefined) {
      if (!["desktop", "finance"].includes(row.profile) || typeof row.maruHash !== "string" || !/^[a-f0-9]{64}$/.test(row.maruHash)) throw new Error("Invalid member access");
    }
    ids.add(row.id);
    fingerprints.add(row.fingerprint);
  }
  return records;
}
