import Decimal from "decimal.js";
import type ExcelJS from "exceljs";

export const Money = Decimal.clone({ precision: 30, rounding: Decimal.ROUND_HALF_UP });
export type Amount = Decimal;
/** 원천자료의 소수 금액과 정수로 작성한 일보의 대사는 1원 미만 차이만 허용한다. */
export const sameWon = (a: Decimal, b: Decimal.Value) => a.minus(b).abs().lt(1);
export const sum = (values: Decimal.Value[]) => values.reduce<Decimal>((total, value) => total.plus(value), new Money(0));
export function decimal(value: unknown, label: string): Decimal {
  if ((typeof value !== "number" && typeof value !== "string") || !/^[+-]?(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d+)?$/.test(String(value).trim())) throw new Error(`${label}: 숫자가 필요합니다. 빈 값은 0으로 추정하지 않습니다.`);
  const n = new Money(String(value).trim().replaceAll(",", ""));
  if (!n.isFinite() || n.abs().gt(Number.MAX_SAFE_INTEGER)) throw new Error(`${label}: 금액 범위를 확인하세요.`);
  return n;
}
export function raw(cell: ExcelJS.Cell): unknown {
  const v = cell.value;
  if (v && typeof v === "object" && !(v instanceof Date)) {
    if ("formula" in v || "sharedFormula" in v) return cell.result;
    if ("richText" in v) return v.richText.map((x) => x.text).join("");
    if ("text" in v) return v.text;
    throw new Error(`${cell.address}: 오류 셀입니다.`);
  }
  return v;
}
export const text = (cell: ExcelJS.Cell) => String(raw(cell) ?? "").normalize("NFC").trim();
export const compact = (cell: ExcelJS.Cell) => text(cell).replace(/\s/g, "");
export const money = (cell: ExcelJS.Cell) => decimal(raw(cell), `${cell.worksheet.name}!${cell.address}`);
export function date(value: unknown): string {
  if (value instanceof Date) value = value.toISOString().slice(0, 10);
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) throw new Error("날짜는 YYYY-MM-DD 또는 Excel 날짜 셀이어야 합니다.");
  const d = new Date(`${value}T00:00:00Z`);
  if (!Number.isFinite(d.getTime()) || d.toISOString().slice(0, 10) !== value) throw new Error("유효하지 않은 날짜입니다.");
  return value;
}
export const sheetDate = (value: string) => date(value).slice(2).replaceAll("-", "");
export const isoSheetDate = (value: string) => date(`20${value.slice(0, 2)}-${value.slice(2, 4)}-${value.slice(4, 6)}`);
export function numeric(cell: ExcelJS.Cell, value: Decimal.Value) { cell.value = decimal(value instanceof Money ? value.toString() : value, cell.address).round().toNumber(); }
