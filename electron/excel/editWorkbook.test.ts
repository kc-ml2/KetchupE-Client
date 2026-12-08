// @vitest-environment node
import { expect, it, vi } from "vitest";
import ExcelJS from "exceljs";
import JSZip from "jszip";
import { applyEdits, checkPreservation } from "./editWorkbook.ts";
import { createExcelTool } from "./tool.ts";
import { profileWorkbook } from "./workbook.ts";
import { renderXlsx } from "./render.ts";

async function fixture() {
  const book = new ExcelJS.Workbook(), sheet = book.addWorksheet("Model");
  sheet.getCell("A1").value = 3; sheet.getCell("A1").numFmt = "0.00";
  sheet.getCell("C1").value = "unchanged";
  sheet.getCell("A3").value = false;
  return Buffer.from(await book.xlsx.writeBuffer());
}
async function load(bytes: Uint8Array) { const book = new ExcelJS.Workbook(); await book.xlsx.load(Buffer.from(bytes) as unknown as ExcelJS.Buffer); return book; }
it("patches primitive values and formulas, inserts sorted cells/rows, and retains styles and other zip parts", async () => {
  const before = await fixture();
  const edits = [{ sheet: "Model", cell: "a1", value: 9 }, { sheet: "Model", cell: "B1", value: " <&> " }, { sheet: "Model", cell: "D1", value: true }, { sheet: "Model", cell: "A2", value: { formula: "=A1*2" } }, { sheet: "Model", cell: "B4", value: 4 }];
  const result = await applyEdits(before, edits), sheet = (await load(result.bytes)).getWorksheet("Model")!;
  expect(result.check.passed).toBe(true);
  expect(sheet.getCell("A1").value).toBe(9); expect(sheet.getCell("A1").numFmt).toBe("0.00");
  expect(sheet.getCell("B1").value).toBe(" <&> "); expect(sheet.getCell("D1").value).toBe(true);
  expect(sheet.getCell("A2").formula).toBe("A1*2"); expect(sheet.getCell("A2").result).toBeUndefined();
  const a = await JSZip.loadAsync(before), b = await JSZip.loadAsync(result.bytes);
  for (const name of Object.keys(a.files).filter(n => !a.files[n].dir && !["xl/workbook.xml", "xl/worksheets/sheet1.xml"].includes(n))) expect(await b.file(name)!.async("string")).toBe(await a.file(name)!.async("string"));
  expect(await b.file("xl/workbook.xml")!.async("string")).toContain('fullCalcOnLoad="1"');
  expect(await b.file("xl/worksheets/sheet1.xml")!.async("string")).toMatch(/r="A1"[\s\S]*r="B1"[\s\S]*r="C1"[\s\S]*r="D1"/);
});
it("patches LibreOffice-style rows with hundreds of self-closing cells without fragment parsing", async () => {
  const zip = await JSZip.loadAsync(await fixture());
  const rows = Array.from({ length: 300 }, (_, i) => `<row r="${i + 4}" customFormat="false" ht="15.75" customHeight="false"><c r="A${i + 4}" s="1"/><c r="B${i + 4}" t="n"><v>7</v></c><c r="C${i + 4}" s="1"/></row>`).join("");
  zip.file("xl/worksheets/sheet1.xml", `<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData><row r="1" customFormat="false" ht="15.75"><c r="A1" s="1"/><c r="C1" t="n"><f aca="false">1+2</f><v>3</v></c></row><row r="3"/>${rows}</sheetData></worksheet>`);
  const before = await zip.generateAsync({ type: "uint8array" });
  const edits = [{ sheet: "Model", cell: "A1", value: 1 }, { sheet: "Model", cell: "B1", value: { formula: "=1+1" } }, { sheet: "Model", cell: "A2", value: 2 }, { sheet: "Model", cell: "A3", value: 3 }, { sheet: "Model", cell: "B4", value: 8 }];
  const result = await applyEdits(before, edits), sheet = (await load(result.bytes)).getWorksheet("Model")!;
  expect(result.check.passed).toBe(true);
  expect(sheet.getCell("A1").value).toBe(1); expect(sheet.getCell("A1").numFmt).toBe("0.00");
  expect(sheet.getCell("B1").formula).toBe("1+1"); expect(sheet.getCell("A2").value).toBe(2);
  expect(sheet.getCell("A3").value).toBe(3); expect(sheet.getCell("B4").value).toBe(8);
  expect(sheet.getCell("C1").formula).toBe("1+2"); expect(sheet.getCell("B303").value).toBe(7);
  const output = await JSZip.loadAsync(result.bytes);
  expect(await output.file("xl/worksheets/sheet1.xml")!.async("string")).toContain('aca="false"');
});
it("normalizes invalid date-formatted formula caches in the preservation gate", async () => {
  const book = new ExcelJS.Workbook(), sheet = book.addWorksheet("Model");
  sheet.getCell("A1").value = { formula: 'TEXT(1,"0")', result: "text" };
  sheet.getCell("A1").numFmt = "yyyy-mm-dd";
  const bytes = Buffer.from(await book.xlsx.writeBuffer());
  expect((await checkPreservation(bytes, bytes, [])).passed).toBe(true);
  expect((await applyEdits(bytes, [{ sheet: "Model", cell: "B1", value: 1 }])).check.passed).toBe(true);
});
it("rejects DOCTYPE declarations", async () => {
  const zip = await JSZip.loadAsync(await fixture());
  const text = await zip.file("xl/workbook.xml")!.async("string");
  zip.file("xl/workbook.xml", text.replace("<workbook", '<!DOCTYPE workbook><workbook'));
  await expect(applyEdits(await zip.generateAsync({ type: "uint8array" }), [{ sheet: "Model", cell: "A1", value: 1 }])).rejects.toThrow("DOCTYPE");
});
it("expands a shared formula group before replacing its master", async () => {
  const book = new ExcelJS.Workbook(), sheet = book.addWorksheet("Model");
  sheet.getCell("A1").value = 3; sheet.getCell("A2").value = 4;
  sheet.fillFormula("B1:B2", "A1*2", [6, 8]);
  const result = await applyEdits(Buffer.from(await book.xlsx.writeBuffer()), [{ sheet: "Model", cell: "B1", value: 99 }]);
  const output = (await load(result.bytes)).getWorksheet("Model")!;
  expect(output.getCell("B2").formula).toBe("A2*2"); expect(output.getCell("B2").result).toBe(8);
});
it("rejects merged cells and array-formula dependents", async () => {
  const book = new ExcelJS.Workbook(), sheet = book.addWorksheet("Model");
  sheet.mergeCells("C1:D1"); sheet.getCell("C1").value = 1;
  const arrayFormula = { formula: "ROW(A1:A2)", result: 1, shareType: "array", ref: "A1:A2" };
  sheet.getCell("A1").value = arrayFormula;
  sheet.getCell("A2").value = 2;
  const bytes = Buffer.from(await book.xlsx.writeBuffer());
  await expect(applyEdits(bytes, [{ sheet: "Model", cell: "D1", value: 9 }])).rejects.toThrow("병합");
  await expect(applyEdits(bytes, [{ sheet: "Model", cell: "A2", value: 9 }])).rejects.toThrow("배열");
});
it.each(["A0", "XFE1", "A1048577", "A1:B2", "$A$1"])("rejects invalid address %s", async cell => {
  await expect(applyEdits(await fixture(), [{ sheet: "Model", cell, value: 1 }])).rejects.toThrow();
});
it("rejects unknown sheets, limits and collateral changes", async () => {
  const bytes = await fixture();
  await expect(applyEdits(bytes, [{ sheet: "Missing", cell: "A1", value: 1 }])).rejects.toThrow("시트");
  await expect(applyEdits(bytes, Array.from({ length: 201 }, () => ({ sheet: "Model", cell: "A1", value: 1 })))).rejects.toThrow("200");
  const changed = await applyEdits(bytes, [{ sheet: "Model", cell: "C1", value: 0 }]);
  await expect(checkPreservation(bytes, changed.bytes, [{ sheet: "Model", cell: "A1", value: 1 }])).rejects.toThrow("보존 검사 실패");
});
it("keeps the analysis report primary and uses the edit job for application and replay", async () => {
  const edit = vi.fn((bytes: Uint8Array, edits: Parameters<typeof applyEdits>[1]) => applyEdits(bytes, edits));
  const complete = vi.fn()
    .mockResolvedValueOnce(JSON.stringify({ kind: "edit", sheet: "Model", reason: "fix", edits: [{ cell: "A1", value: 99 }] }))
    .mockResolvedValueOnce(JSON.stringify({ kind: "execute", title: "Report", format: "html", inputs: [{ fileId: "file1", sheet: "Model", headerRow: 0, firstDataRow: 1, lastDataRow: 1, columns: [{ index: 1, name: "", key: "x" }] }], steps: ["Read"], assumptions: [], code: "return {};", summary: "Checked" }));
  const tool = createExcelTool({ complete, edit, profile: bytes => profileWorkbook(bytes), analyze: async () => ({ result: { tables: [{ title: "Table", columns: ["Value"], rows: [{ cells: [1], sourceRows: [1] }] }], excluded: [], notes: [], chart: null }, rowCount: 1, blankRows: 0, rowSources: {} }), export: async () => Buffer.from("report"), pdf: vi.fn() });
  const result = await tool.execute({ files: { source: [{ bytes: await fixture(), fingerprint: "a".repeat(64), name: "input.xlsx" }] }, values: { request: "수정하고 보고서 작성" }, checkpoint: {}, signal: new AbortController().signal });
  expect(result.status).toBe("completed");
  if (result.status !== "completed") throw new Error(JSON.stringify(result));
  expect(result.file.name).toBe("Report.html");
  expect(result.additionalFiles?.map(file => file.name)).toEqual(["input-수정.xlsx"]);
  expect(edit).toHaveBeenCalledTimes(2);
  expect((await load(result.additionalFiles![0].bytes)).getWorksheet("Model")!.getCell("A1").value).toBe(99);
});
it.each(["xlsx", "pdf"])("inspect → edit → finish publishes only the edited source despite %s format and replays checkpoint edits", async format => {
  const complete = vi.fn().mockResolvedValueOnce(JSON.stringify({ kind: "inspect", fileId: "file1", sheet: "Model", query: "", startRow: 1, endRow: 3 }))
    .mockResolvedValueOnce(JSON.stringify({ kind: "edit", sheet: "Model", reason: "fix", edits: [{ cell: "A1", value: 99 }] }))
    .mockResolvedValue(JSON.stringify({ kind: "finish", summary: "모델 수정 완료" }));
  const tool = createExcelTool({ complete, profile: (bytes, _signal, query, range) => profileWorkbook(bytes, query, range), analyze: vi.fn(), export: report => renderXlsx(report), pdf: async () => Buffer.from("%PDF-fixture") });
  const input = { files: { source: [{ bytes: await fixture(), fingerprint: "a".repeat(64), name: "input.xlsx" }] }, values: { request: "이 파일을 고쳐 줘", format }, checkpoint: {}, signal: new AbortController().signal };
  const result = await tool.execute(input);
  expect(result.status).toBe("completed");
  if (result.status !== "completed") throw new Error(JSON.stringify(result));
  expect(result.file.name).toBe("input-수정.xlsx");
  expect((await load(result.file.bytes)).getWorksheet("Model")!.getCell("A1").value).toBe(99);
  expect((await load(result.file.bytes)).getWorksheet("Model")!.getCell("C1").value).toBe("unchanged");
  expect(result.additionalFiles).toBeUndefined();
  expect(result.summary).toBe("1셀 수정 · 고치지 않은 셀 보존 검사 통과\nModel!A1");
  expect(result.checks).toContainEqual({ name: "고치지 않은 셀 보존", passed: true });
  expect(result.checkpoint).toMatchObject({ excelState: { editSteps: [[{ sheet: "Model", cell: "A1", value: 99 }]] } });
  const replay = await tool.execute({ ...input, checkpoint: result.checkpoint!, changedKeys: [] });
  expect(replay.status).toBe("completed");
  if (replay.status === "completed") expect((await load(replay.file.bytes)).getWorksheet("Model")!.getCell("A1").value).toBe(99);
});
