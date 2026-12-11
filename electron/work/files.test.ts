// @vitest-environment node
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { afterEach, beforeEach, expect, it } from "vitest";
import { SessionFiles } from "./files.ts";

let folder: string;
let files: SessionFiles;
beforeEach(async () => { folder = await mkdtemp(join(tmpdir(), "picked-files-")); files = new SessionFiles(); });
afterEach(async () => { await rm(folder, { recursive: true, force: true }); });

it("reads only native-picker handles", async () => {
  const path = join(folder, "source.xlsx"); await writeFile(path, "original");
  const [file] = await files.upload([path]);
  expect(file).toMatchObject({ name: "source.xlsx", id: expect.stringMatching(/^file:/) });
  expect(files.has(file.id)).toBe(true);
  const original = await files.read(file);
  expect(original.bytes.toString()).toBe("original");
  await expect(files.read({ ...file, id: "file:unknown" })).rejects.toThrow("다시");
  await writeFile(path, "changed");
  expect((await files.read(file)).fingerprint).not.toBe(original.fingerprint);
});

it("replaces a picked workbook with one backup and rejects stale bytes", async () => {
  const path = join(folder, "source.xlsx"); await writeFile(path, "before");
  const [file] = await files.upload([path]);
  const original = await files.read(file);
  expect(await files.replace(file, original.fingerprint, Buffer.from("after"))).toBe("source.xlsx.bak");
  expect(await readFile(path, "utf8")).toBe("after");
  expect(await readFile(`${path}.bak`, "utf8")).toBe("before");
  await expect(files.replace(file, original.fingerprint, Buffer.from("stale"))).rejects.toThrow("변경");
});

it("accepts only XLSX files from the picker", async () => {
  const path = join(folder, "notes.txt"); await writeFile(path, "notes");
  await expect(files.upload([path])).rejects.toThrow("XLSX");
});
