import ExcelJS from "exceljs";
import JSZip from "jszip";
import { DOMParser, XMLSerializer } from "@xmldom/xmldom";
import { posix } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { z } from "zod";
import { EXCEL_LIMITS as L, ExcelError } from "./limits.ts";

export const editValue = z.union([z.number().finite(), z.string().max(32767), z.boolean(), z.object({ formula: z.string().min(2).max(8192).startsWith("=") }).strict()]);
export const workbookEdit = z.object({ sheet: z.string().min(1).max(100), cell: z.string().regex(/^[A-Z]{1,3}[1-9][0-9]{0,6}$/i), value: editValue }).strict();
export type WorkbookEdit = z.infer<typeof workbookEdit>;
const ns = "http://schemas.openxmlformats.org/spreadsheetml/2006/main";
const fail = (message: string): never => { throw new ExcelError("CONTRACT", message); };
function xml(text: string) {
  if (/<!DOCTYPE/i.test(text)) fail("DOCTYPE이 포함된 XLSX는 편집할 수 없습니다.");
  return new DOMParser({ xmlns: { xml: "http://www.w3.org/XML/1998/namespace", "x14ac": "http://schemas.microsoft.com/office/spreadsheetml/2009/9/ac" }, onError: (level, message) => { if (level !== "warning") fail(`${message}: ${text.slice(0, 300)}`); } }).parseFromString(text, "application/xml");
}
const serialize = (node: Parameters<XMLSerializer["serializeToString"]>[0]) => new XMLSerializer().serializeToString(node);
const column = (address: string) => [...address.replace(/[0-9]/g, "")].reduce((n, c) => n * 26 + c.charCodeAt(0) - 64, 0);
async function load(bytes: Uint8Array) {
  const book = new ExcelJS.Workbook();
  await book.xlsx.load(Buffer.from(bytes) as unknown as ExcelJS.Buffer);
  return book;
}
function snapshot(book: ExcelJS.Workbook) {
  const cells = new Map<string, unknown>();
  for (const sheet of book.worksheets) sheet.eachRow(row => row.eachCell(cell => {
    // Invalid dates can occur with date-formatted NaN serials; never call toISOString on them.
    const value = cell.value instanceof Date ? { date: Number.isFinite(cell.value.getTime()) ? cell.value.toISOString() : "invalid" } : cell.value;
    cells.set(JSON.stringify([sheet.name, cell.address]), cell.type === ExcelJS.ValueType.Formula ? { formula: cell.formula, result: cell.result } : value);
  }));
  return cells;
}
/** Fail closed: independent ExcelJS reads verify every non-target value and resolved formula. */
export async function checkPreservation(before: Uint8Array, after: Uint8Array, edits: WorkbookEdit[]) {
  const [a, b] = await Promise.all([load(before), load(after)]);
  if (!isDeepStrictEqual(a.worksheets.map(s => s.name), b.worksheets.map(s => s.name))) fail("고치지 않은 시트가 변경되었습니다.");
  const excluded = new Set(edits.map(e => JSON.stringify([e.sheet, e.cell.toUpperCase()])));
  const left = snapshot(a), right = snapshot(b);
  let compared = 0;
  for (const key of new Set([...left.keys(), ...right.keys()])) {
    if (excluded.has(key)) continue;
    if (!isDeepStrictEqual(left.get(key) ?? null, right.get(key) ?? null)) fail(`고치지 않은 셀 보존 검사 실패: ${key}`);
    compared++;
  }
  return { passed: true as const, compared };
}

/** Only changed worksheet cells and calcPr are serialized; all other zip entry contents are retained. */
export async function applyEdits(bytes: Uint8Array, raw: WorkbookEdit[]) {
  if (bytes.length > L.fileBytes || raw.length > L.editsPerStep) throw new ExcelError("LIMIT", `편집은 스텝당 ${L.editsPerStep}셀, 파일은 5MB 이하입니다.`);
  const edits = z.array(workbookEdit).parse(raw).map(e => ({ ...e, cell: e.cell.toUpperCase() }));
  if (!edits.length) return { bytes, applied: edits, check: await checkPreservation(bytes, bytes, []) };
  const book = await load(bytes);
  const zip = await JSZip.loadAsync(bytes);
  const read = async (path: string) => { const file = zip.file(path); if (!file) return fail(`XLSX 구성 파일 없음: ${path}`); return file.async("string"); };
  let workbook = await read("xl/workbook.xml");
  const sheets = xml(workbook).getElementsByTagNameNS("*", "sheet");
  const relations = xml(await read("xl/_rels/workbook.xml.rels")).getElementsByTagNameNS("*", "Relationship");
  const paths = new Map<string, string>();
  for (const sheet of Array.from(sheets)) {
    const id = sheet.getAttributeNS("http://schemas.openxmlformats.org/officeDocument/2006/relationships", "id");
    const rel = Array.from(relations).find(r => r.getAttribute("Id") === id);
    const target = rel?.getAttribute("Target");
    if (!target || rel?.getAttribute("TargetMode") === "External") fail("시트의 내부 경로를 확인할 수 없습니다.");
    paths.set(sheet.getAttribute("name")!, posix.normalize(target!.startsWith("/") ? target!.slice(1) : posix.join("xl", target!)));
  }
  for (const name of new Set(edits.map(e => e.sheet))) {
    const path = paths.get(name), sheet = book.getWorksheet(name);
    if (!path || !sheet) fail(`시트가 없습니다: ${name}`);
    let text = await read(path!);
    const sheetEdits = edits.filter(e => e.sheet === name);
    // Array/data-table formulas describe a range, not independently editable cells.
    for (const f of Array.from(xml(text).getElementsByTagNameNS("*", "f"))) {
      const type = f.getAttribute("t"), ref = f.getAttribute("ref");
      if (!["array", "dataTable"].includes(type ?? "") || !ref) continue;
      const [start, end = start] = ref.toUpperCase().split(":");
      const row = (cell: string) => Number(cell.match(/[0-9]+$/)?.[0]);
      if (sheetEdits.some(e => column(e.cell) >= column(start) && column(e.cell) <= column(end) && row(e.cell) >= row(start) && row(e.cell) <= row(end))) fail("배열·데이터 테이블 수식 범위는 편집할 수 없습니다.");
    }
    for (const edit of sheetEdits) {
      if (column(edit.cell) > 16384 || Number(edit.cell.match(/[0-9]+$/)![0]) > 1048576) fail(`셀 주소 범위 초과: ${edit.cell}`);
      if (sheet!.getCell(edit.cell).isMerged) fail(`병합 셀은 편집할 수 없습니다: ${edit.cell}`);
    }
    // Editing a shared master must not orphan its dependents. Expand the entire affected group,
    // preserving each cached value and resolved formula, before replacing any requested cell.
    const cellPattern = /<c\b[^>]*(?:\/>|>[\s\S]*?<\/c>)/g;
    const shared = new Set<string>();
    for (const match of text.matchAll(cellPattern)) {
      const c = xml(match[0]).documentElement!;
      const f = c.getElementsByTagName("f")[0];
      if (sheetEdits.some(e => e.cell === c.getAttribute("r")) && f?.getAttribute("t") === "shared") shared.add(f.getAttribute("si")!);
      if (sheetEdits.some(e => e.cell === c.getAttribute("r")) && f?.getAttribute("t") === "array") fail("배열 수식은 편집할 수 없습니다.");
    }
    text = text.replace(cellPattern, rawCell => {
      const doc = xml(rawCell), c = doc.documentElement!, f = c.getElementsByTagName("f")[0];
      if (!f || f.getAttribute("t") !== "shared" || !shared.has(f.getAttribute("si")!)) return rawCell;
      const formula = sheet!.getCell(c.getAttribute("r")!).formula;
      if (!formula) return fail("공유 수식을 해석할 수 없습니다.");
      const replacement = doc.createElement("f"); replacement.textContent = formula;
      c.replaceChild(replacement, f);
      return serialize(c);
    });
    for (const edit of sheetEdits) {
      let found = false;
      const replacement = (rawCell?: string) => {
        const doc = xml(rawCell ?? `<c r="${edit.cell}"/>`), c = doc.documentElement!;
        for (const child of Array.from(c.childNodes)) if (["v", "f", "is"].includes(child.localName ?? "")) c.removeChild(child);
        c.removeAttribute("t");
        const append = (tag: string, value: string) => { const node = doc.createElement(tag); node.textContent = value; c.appendChild(node); return node; };
        if (typeof edit.value === "object") append("f", edit.value.formula.slice(1));
        else if (typeof edit.value === "string") {
          c.setAttribute("t", "inlineStr"); const inline = append("is", ""), t = doc.createElement("t"); t.setAttributeNS("http://www.w3.org/XML/1998/namespace", "xml:space", "preserve"); t.textContent = edit.value; inline.appendChild(t);
        } else { if (typeof edit.value === "boolean") c.setAttribute("t", "b"); append("v", typeof edit.value === "boolean" ? String(Number(edit.value)) : String(edit.value)); }
        return serialize(c);
      };
      text = text.replace(cellPattern, rawCell => {
        if (xml(rawCell).documentElement!.getAttribute("r") !== edit.cell) return rawCell;
        found = true; return replacement(rawCell);
      });
      if (found) continue;
      const rowNumber = Number(edit.cell.match(/[0-9]+$/)![0]);
      const rowPattern = /<row\b[^>]*(?:\/>|>[\s\S]*?<\/row>)/g;
      let rowFound = false;
      text = text.replace(rowPattern, rawRow => {
        if (Number(xml(rawRow).documentElement!.getAttribute("r")) !== rowNumber) return rawRow;
        rowFound = true;
        const next = [...rawRow.matchAll(cellPattern)].find(match => column(xml(match[0]).documentElement!.getAttribute("r")!) > column(edit.cell));
        if (next) return rawRow.slice(0, next.index) + replacement() + rawRow.slice(next.index);
        return rawRow.endsWith("/>") ? rawRow.slice(0, -2) + ">" + replacement() + "</row>" : rawRow.replace("</row>", replacement() + "</row>");
      });
      if (!rowFound) {
        const newRow = `<row r="${rowNumber}">${replacement()}</row>`;
        let inserted = false;
        text = text.replace(rowPattern, rawRow => {
          if (!inserted && Number(xml(rawRow).documentElement!.getAttribute("r")) > rowNumber) { inserted = true; return newRow + rawRow; }
          return rawRow;
        });
        if (!inserted) {
          if (text.includes("</sheetData>")) text = text.replace("</sheetData>", newRow + "</sheetData>");
          else if (/<sheetData\b[^>]*\/>/.test(text)) text = text.replace(/<sheetData\b[^>]*\/>/, `<sheetData>${newRow}</sheetData>`);
          else fail("sheetData가 없습니다.");
        }
      }
    }
    zip.file(path!, text);
  }
  if (/<calcPr\b[^>]*(?:\/>|>[\s\S]*?<\/calcPr>)/.test(workbook)) workbook = workbook.replace(/<calcPr\b[^>]*(?:\/>|>[\s\S]*?<\/calcPr>)/, raw => { const c = xml(raw).documentElement!; c.setAttribute("fullCalcOnLoad", "1"); return serialize(c); });
  else workbook = workbook.replace("</workbook>", `<calcPr xmlns="${ns}" fullCalcOnLoad="1"/></workbook>`);
  zip.file("xl/workbook.xml", workbook);
  const output = await zip.generateAsync({ type: "uint8array", compression: "DEFLATE" });
  const check = await checkPreservation(bytes, output, edits);
  return { bytes: output, applied: edits, check };
}
