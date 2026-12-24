import type ExcelJS from "exceljs";
import Decimal from "decimal.js";
import { isoDate, previousBusinessDay, weeklyRateDate } from "./dates.js";
import type { DailyCashEvidenceSource, DailyCashQuestionField, DailyCashRates, DailyCashWorkbookEvidence } from "./production.js";
import { layout } from "./report.js";
import { ratesSchema } from "./result.js";
import type { SelectiveWorkbook } from "./selectiveWorkbook.js";
import { money, sheetDate, text } from "./values.js";

export async function carriedRates(archive: SelectiveWorkbook, prior: ExcelJS.Worksheet, reportDate: string, fingerprint: string) {
  const basis = weeklyRateDate(reportDate);
  if (basis === reportDate || prior.name !== sheetDate(previousBusinessDay(reportDate))) return;
  // Before weekly FX was enabled, midweek sheets carried daily quotes. Recover the
  // verified first-business-day quote instead of propagating a different date.
  for (const name of new Set([prior.name, sheetDate(basis)])) {
    if (!archive.sheetNames.includes(name)) continue;
    try {
      const sheet = name === prior.name ? prior : (await archive.loadSheet(name)).worksheets[0];
      const { offset } = layout(sheet);
      if (text(sheet.getCell("M" + (19 + offset))) !== basis + " 최초 고시") continue;
      const read = (row: number) => money(sheet.getCell("K" + (row + offset)));
      const [usd, jpy, cny] = [21, 23, 26].map(read);
      if (![usd, jpy, cny].every(rate => rate.gt(0))) continue;
      const parsed = ratesSchema.safeParse({ date: basis, requestedDate: basis, round: "1", publishedAt: "",
        source: "일보 이월 · " + name, fetchedAt: new Date().toISOString(), responseHash: fingerprint,
        perUnit: { USD: usd.toFixed(), JPY: jpy.toFixed(), CNY: cny.toFixed() } });
      if (parsed.success) return parsed.data;
    } catch {
      // An invalid or missing Excel cache is not a zero rate. Fall back to Hana.
      continue;
    }
  }
}

type Answers = Record<string, unknown>;
type Resolution =
  | { rates: DailyCashRates }
  | { code: "FX_MANUAL_REQUIRED" | "FX_MANUAL_INVALID"; question: string; fields: DailyCashQuestionField[] };

function manualFields(basis: string, answers: Answers): DailyCashQuestionField[] {
  return [
    { key: "manualRateDate", label: "고시 기준일", type: "text", value: String(answers.manualRateDate ?? basis) },
    { key: "manualRateRound", label: "최초고시 회차", type: "number", value: String(answers.manualRateRound ?? "1") },
    { key: "manualUSD", label: "USD 매매기준율", type: "number", value: String(answers.manualUSD ?? "") },
    { key: "manualJPY100", label: "JPY 100엔 매매기준율", type: "number", value: String(answers.manualJPY100 ?? "") },
    { key: "manualCNY", label: "CNY 매매기준율", type: "number", value: String(answers.manualCNY ?? "") },
  ];
}

function manualRates(basis: string, answers: Answers) {
  const positive = (key: string) => {
    const value = answers[key];
    if (typeof value !== "string" || !value.trim()) throw new Error("환율을 입력하세요.");
    const amount = new Decimal(value);
    if (!amount.isFinite() || amount.lte(0)) throw new Error("환율은 양수여야 합니다.");
    return amount;
  };
  if (answers.manualRateRound !== "1" || isoDate(answers.manualRateDate) !== basis) {
    throw new Error("주간 최초고시 날짜와 회차를 확인하세요.");
  }
  return ratesSchema.parse({
    date: basis, requestedDate: basis, round: "1", publishedAt: "담당자 수동 입력",
    source: "담당자 수동 입력 (하나은행 최초고시 화면 확인)", fetchedAt: new Date().toISOString(), responseHash: "manual",
    perUnit: { USD: positive("manualUSD").toString(), JPY: positive("manualJPY100").div(100).toString(), CNY: positive("manualCNY").toString() },
  });
}

/** Resolve a single set of quotes; the runner owns durable memoization and signals. */
export async function resolveWeeklyRates(
  evidence: DailyCashWorkbookEvidence,
  source: Pick<DailyCashEvidenceSource, "fetchRates">,
  answers: Answers = {},
): Promise<Resolution> {
  const { reportDate, priorSheetDate, carriedRates } = evidence;
  const basis = weeklyRateDate(reportDate);
  if (carriedRates?.date === basis && basis !== reportDate && priorSheetDate === previousBusinessDay(reportDate)) {
    return { rates: carriedRates };
  }
  if (answers.manualRateDate) {
    try {
      return { rates: manualRates(basis, answers) };
    } catch {
      return { code: "FX_MANUAL_INVALID", question: basis + " 최초고시 1회차와 세 통화의 양수 환율을 확인하세요.", fields: manualFields(basis, answers) };
    }
  }
  try {
    const rates = ratesSchema.parse(await source.fetchRates(basis));
    if (rates.date !== basis || rates.requestedDate !== basis || rates.round !== "1" ||
        Object.values(rates.perUnit).some(v => !new Decimal(v).gt(0))) throw new Error("주간 최초고시 검증 실패");
    return { rates };
  } catch {
    return { code: "FX_MANUAL_REQUIRED", question: basis + " 하나은행 최초고시를 확인하지 못했습니다. 해당 날짜의 1회차 매매기준율을 입력하세요.", fields: manualFields(basis, {}) };
  }
}
