import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { createWorkbook } from "./create.js";
import { dailyCashWorkflow } from "../workflows/daily-cash/definition.js";
import { assertDailyCashWrite } from "../workflows/daily-cash/publish.js";

it("creates only new workbook files under the export directory", async () => {
  const root = await mkdtemp(join(tmpdir(), "excel-create-"));
  try {
    const args = { filename: "테스트.xlsx", rows: [["내용", 123]] };
    const path = join(root, await createWorkbook(root, args));
    const before = await readFile(path);
    await expect(createWorkbook(root, { ...args, rows: [[456]] })).rejects.toMatchObject({ code: "EEXIST" });
    await expect(createWorkbook(root, { ...args, filename: "../기존.xlsx" })).rejects.toThrow();
    await expect(createWorkbook(root, { ...args, overwrite: true })).rejects.toThrow();
    expect((await readFile(path)).equals(before)).toBe(true);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

it("requires explicit, separate permissions for adding and replacing sheets", () => {
  expect(() => assertDailyCashWrite({ ...dailyCashWorkflow, excelWrites: undefined }, false)).toThrow();
  expect(() => assertDailyCashWrite({ ...dailyCashWorkflow, excelWrites: ["dailyCash.appendDate"] }, true)).toThrow();
  expect(() => assertDailyCashWrite({ ...dailyCashWorkflow, id: "other" }, true)).toThrow();
  expect(() => assertDailyCashWrite(dailyCashWorkflow, true)).not.toThrow();
});
