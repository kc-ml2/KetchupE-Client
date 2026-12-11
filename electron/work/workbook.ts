import ExcelJS from "exceljs";
import JSZip from "jszip";
import { z } from "zod";

export type WorkbookOverview = {
  fingerprint: string;
  sheets: Array<{ name: string; rowCount: number; columnCount: number; hidden: boolean }>;
  sheet: string;
  headers: Array<{ column: number; text: string }>;
  rows: Array<{ row: number; cells: Array<{ address: string; text: string; formula: boolean }> }>;
};

const SPREADSHEET_NS = "http://schemas.openxmlformats.org/spreadsheetml/2006/main";

/** Rewrites valid OOXML variants that ExcelJS misreads, without touching the source file. */
async function normalizeForExcelJS(bytes: Uint8Array): Promise<Uint8Array> {
  const zip = await JSZip.loadAsync(bytes);
  let changed = false, date1904 = false;
  const files = Object.values(zip.files).filter(file => !file.dir && file.name.endsWith(".xml")).sort((a, b) => Number(b.name === "xl/workbook.xml") - Number(a.name === "xl/workbook.xml"));
  for (const file of files) {
    const original = await file.async("string");
    let xml = original;
    const prefix = xml.match(new RegExp(`xmlns:([A-Za-z_][\\w.-]*)="${SPREADSHEET_NS}"`))?.[1];
    if (prefix && !/\sxmlns="/.test(xml)) xml = xml
      .replace(new RegExp(`<(/?)${prefix}:`, "g"), "<$1")
      .replace(new RegExp(`xmlns:${prefix}="${SPREADSHEET_NS}"`, "g"), `xmlns="${SPREADSHEET_NS}"`);
    if (file.name === "xl/workbook.xml") date1904 = /\sdate1904="(?:1|true)"/.test(xml);
    if (file.name.startsWith("xl/worksheets/")) xml = xml.replace(/<c\b([^>]*?)\st="d"([^>]*?)(?<!\/)>([\s\S]*?)<\/c>/g, (cell, before: string, after: string, body: string) => {
      const iso = body.match(/<v>([^<]*)<\/v>/)?.[1]?.trim();
      const time = iso ? Date.parse(/[zZ]|[+-]\d\d:?\d\d$/.test(iso) || !iso.includes("T") ? iso : `${iso}Z`) : NaN;
      if (!Number.isFinite(time)) return cell;
      const serial = time / 86400000 + 25569 - (date1904 ? 1462 : 0);
      return `<c${before}${after}>${body.replace(/<v>[^<]*<\/v>/, `<v>${serial}</v>`)}</c>`;
    });
    if (xml !== original) { zip.file(file.name, xml); changed = true; }
  }
  return changed ? zip.generateAsync({ type: "uint8array" }) : bytes;
}

export async function loadWorkbook(bytes: Uint8Array): Promise<ExcelJS.Workbook> {
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(Buffer.from(await normalizeForExcelJS(bytes)) as unknown as ExcelJS.Buffer);
  return workbook;
}

const normalize = (text: string) => text.normalize("NFC").trim();
function cellText(cell: ExcelJS.Cell): string {
  if (cell.value == null || (cell.isMerged && cell.master.address !== cell.address)) return "";
  return cell.text;
}

export function inspectWorkbook(workbook: ExcelJS.Workbook, fingerprint: string, sheetName?: string, headerRow = 1): WorkbookOverview {
  z.number().int().min(1).max(100000).parse(headerRow);
  const sheet = sheetName ? workbook.getWorksheet(sheetName) : workbook.worksheets[0];
  if (!sheet) throw new Error("선택한 시트가 없습니다.");
  const headers = Array.from({ length: sheet.columnCount }, (_, index) => ({ column: index + 1, text: normalize(cellText(sheet.getRow(headerRow).getCell(index + 1))) }));
  return {
    fingerprint,
    sheets: workbook.worksheets.map((item) => ({ name: item.name, rowCount: item.rowCount, columnCount: item.columnCount, hidden: item.state !== "visible" })),
    sheet: sheet.name, headers,
    rows: Array.from({ length: Math.min(12, Math.max(0, sheet.rowCount - headerRow + 1)) }, (_, index) => {
      const row = sheet.getRow(headerRow + index);
      return { row: row.number, cells: Array.from({ length: Math.min(30, sheet.columnCount) }, (_, col) => {
        const cell = row.getCell(col + 1);
        return { address: cell.address, text: cellText(cell).slice(0, 300), formula: cell.type === ExcelJS.ValueType.Formula };
      }) };
    }),
  };
}
