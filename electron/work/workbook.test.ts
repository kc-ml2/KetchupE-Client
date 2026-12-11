// @vitest-environment node
import ExcelJS from "exceljs";
import { expect, it } from "vitest";
import { inspectWorkbook, loadWorkbook } from "./workbook.ts";

it("loads XLSX and inspects cells without duplicating merged values", async () => {
  const workbook = new ExcelJS.Workbook();
  const sheet = workbook.addWorksheet("입출금");
  sheet.addRows([["ERP 내역"], ["계좌", "출금액"], ["00123", "1,234.50"]]);
  sheet.mergeCells("C2:D2"); sheet.mergeCells("C3:D3");
  sheet.getCell("C2").value = "참고";
  const loaded = await loadWorkbook(new Uint8Array(await workbook.xlsx.writeBuffer()));
  const overview = inspectWorkbook(loaded, "hash", "입출금", 2);
  expect(overview.rows[0].cells[0]).toMatchObject({ address: "A2", text: "계좌" });
  expect(overview.headers[3].text).toBe("");
  expect(overview.rows[1].cells[3].text).toBe("");
});
