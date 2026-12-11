import { createHash, randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { copyFile, lstat, open, rename, unlink } from "node:fs/promises";
import { basename, dirname, extname, join } from "node:path";
import type { WorkFile } from "../../src/app-types/WorkFile.types.ts";
import { realpath } from "./paths.ts";
import { messageOf } from "../errors.ts";

export const MAX_WORKBOOK_BYTES = 20 * 1024 * 1024;
type PickedFile = { id: string; name: string; path: string };
// Picked files are opaque, process-local handles. They are never persisted, enumerated or exposed as folders.
const session = new Map<string, PickedFile>();

export class SessionFiles {

  /** Keeps native-dialog selections available until the app exits; restarting requires picking the files again. */
  async upload(paths: string[]): Promise<WorkFile[]> {
    const picked = await Promise.all(paths.map(async (path) => {
      const canonical = await realpath(path);
      if (!(await lstat(canonical)).isFile() || extname(canonical).toLowerCase() !== ".xlsx") throw new Error("XLSX 파일을 선택해 주세요.");
      return { id: `file:${randomUUID()}`, name: basename(canonical), path: canonical };
    }));
    for (const file of picked) session.set(file.id, file);
    return picked.map((file) => ({ id: file.id, name: file.name }));
  }

  has(id: string): boolean { return session.has(id); }

  private picked(file: WorkFile): PickedFile {
    const picked = session.get(file.id);
    if (!picked) throw new Error("선택한 파일은 앱을 재시작하면 다시 골라야 합니다. 파일을 다시 첨부해 주세요.");
    return picked;
  }

  async read(file: WorkFile): Promise<{ bytes: Buffer; fingerprint: string }> {
    const picked = this.picked(file);
    const target = picked.path;
    if (await realpath(target) !== target) throw new Error("파일 경로가 변경되었거나 심볼릭 링크입니다. 원본을 다시 선택해 주세요.");
    const handle = await open(target, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
    try {
      const stat = await handle.stat();
      if (!stat.isFile() || stat.size > MAX_WORKBOOK_BYTES) throw new Error("20MB 이하의 일반 XLSX 파일을 선택해 주세요.");
      // Bound the actual read too: a file may grow after stat(). Never modify or copy the source during a read.
      const buffer = Buffer.alloc(stat.size + 1);
      let length = 0;
      while (length < buffer.length) {
        const part = await handle.read(buffer, length, buffer.length - length, null);
        if (!part.bytesRead) break;
        length += part.bytesRead;
      }
      const after = await handle.stat();
      if (length !== stat.size || after.size !== stat.size || after.mtimeMs !== stat.mtimeMs) throw new Error("읽는 동안 파일이 변경되었습니다. 저장을 마친 뒤 다시 읽어 주세요.");
      const bytes = buffer.subarray(0, length);
      return { bytes, fingerprint: createHash("sha256").update(bytes).digest("hex") };
    } finally { await handle.close(); }
  }

  /** Replaces a picked workbook and leaves one `.bak` copy of its previous version beside it. */
  async replace(file: WorkFile, expectedFingerprint: string, bytes: Uint8Array): Promise<string> {
    const target = this.picked(file).path;
    if (await realpath(target) !== target || extname(target).toLowerCase() !== ".xlsx") throw new Error("선택한 XLSX 경로가 변경되었습니다. 원본을 다시 선택해 주세요.");
    const current = await this.read(file);
    if (current.fingerprint !== expectedFingerprint) throw new Error("작업 중 원본 파일이 변경되었습니다. 최신 파일로 새 작업을 시작해 주세요.");
    if (bytes.length > MAX_WORKBOOK_BYTES) throw new Error("수정된 통합문서가 20MB 제한을 초과합니다.");
    const info = await lstat(target);
    if (!info.isFile() || info.isSymbolicLink()) throw new Error("일반 XLSX 파일만 갱신할 수 있습니다.");
    const temporary = join(dirname(target), `.${basename(target)}.${randomUUID()}.tmp`);
    try {
      const handle = await open(temporary, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL, info.mode & 0o777);
      try { await handle.writeFile(bytes); await handle.sync(); } finally { await handle.close(); }
      if (await realpath(target) !== target || (await lstat(target)).ino !== info.ino) throw new Error("원본 파일이 교체되었습니다. 최신 파일로 새 작업을 시작해 주세요.");
      const backup = `${target}.bak`;
      try { await copyFile(target, backup); } catch (error) { throw new Error(`교체 전 사본을 만들지 못해 원본을 바꾸지 않았습니다: ${messageOf(error)}`); }
      await rename(temporary, target);
      return basename(backup);
    } finally { await unlink(temporary).catch(() => undefined); }
  }
}
