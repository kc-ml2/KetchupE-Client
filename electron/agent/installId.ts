import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

/** Anonymous, stable per install; used only for local policy assignment and run metadata. */
export function loadInstallId(userData: string): string {
  const path = join(userData, "install-id");
  if (existsSync(path)) return readFileSync(path, "utf8").trim();
  mkdirSync(userData, { recursive: true });
  const id = randomUUID();
  writeFileSync(path, id);
  return id;
}
