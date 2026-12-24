import { carriedRates } from "./rates.js";
import { readFile } from "node:fs/promises";
import { z } from "zod";
import { accountPolicySchema, DailyCashSourceError, workbookEvidenceSchema, type DailyCashExtractionInput, type DailyCashWorkbookEvidence } from "./production.js";
import { currencyAt, layout, maturity, priorAmounts, rolloverFormulas, withPriorPlan } from "./report.js";
import { SelectiveWorkbook } from "./selectiveWorkbook.js";
import { isoSheetDate, sheetDate, text } from "./values.js";
import { readWeekly, serialize } from "./weekly.js";

async function policy() {
  try {
    const content = await readFile("private/daily-cash-policy.json", "utf8");
    return accountPolicySchema.extend({ version: z.literal(1) }).parse(JSON.parse(content));
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return { cashTargets: {}, businessTargets: {} };
    throw new DailyCashSourceError("DAILY_CASH_POLICY_INVALID", "계좌 연결 정책을 확인하세요.");
  }
}

const source = (f: DailyCashExtractionInput["previousReport"]) => ({
  name: f.name, fingerprint: f.fingerprint, ...(f.storageId && { storageId: f.storageId }), ...(f.sourcePath && { path: f.sourcePath }),
});

export async function extractDailyCashEvidence(input: DailyCashExtractionInput): Promise<DailyCashWorkbookEvidence> {
  const { reportDate, workDate, previousReport, weeklyPlans } = input;
  try {
    const archive = await SelectiveWorkbook.open(await readFile(previousReport.path));
    const priorSheet = archive.sheetNames.filter(n => /^\d{6}$/.test(n) && n < sheetDate(reportDate)).sort().at(-1);
    if (!priorSheet) throw new Error("기준일보다 앞선 마감 일보가 없습니다.");
    // Only the selected prior sheet is retained across park/resume, never later human results.
    const book = await archive.loadSheet(priorSheet);
    const sheet = book.worksheets[0];
    const l = layout(sheet);
    const { values } = priorAmounts(sheet, {});
    const cells: DailyCashWorkbookEvidence["cells"] = {};
    for (const row of [...l.cashRows, ...l.termRows, ...l.otherRows, ...l.businessRows]) {
      const business = l.businessRows.includes(row);
      const address = `${business ? "P" : "H"}${row}`;
      const label = text(sheet.getCell(`${business ? "O" : "C"}${row}`));
      if (business && (!label || /^(소계|합계|小計|合計)$/.test(label.replace(/\s/g, "")))) continue;
      cells[address] = {
        label, kind: business ? "business" : l.termRows.includes(row) ? "term" : l.cashRows.includes(row) ? "cash" : "other",
        currency: business ? /USD/.test(label) ? "USD" : /JPY/.test(label) ? "JPY" : /CNY/.test(label) ? "CNY" : "KRW" : currencyAt(row, l),
        opening: values[address]?.toFixed() ?? null, bookOpening: values[`I${row}`]?.toFixed() ?? null,
        maturity: l.activeTerms.includes(row) ? maturity(sheet, row) : null,
      };
    }
    const weeks = await Promise.all(weeklyPlans.map(async f => {
      const weekly = await SelectiveWorkbook.open(await readFile(f.path));
      return readWeekly(await weekly.loadSheet("세부계획(원화,외화)"), f.name);
    }));
    const missingPlanDates = [reportDate, workDate].filter(day => {
      const count = weeks.filter(w => w.dates.has(day)).length;
      if (count > 1) throw new Error(`${day} 주간계획이 중복됩니다. 해당 주의 지주용 파일 하나만 선택하세요.`);
      return count === 0;
    });
    const rows = weeks.flatMap(w => w.movements);
    const rollovers = Object.fromEntries(await rolloverFormulas(archive, sheet));
    const carried = await carriedRates(archive, sheet, reportDate, previousReport.fingerprint);
    return workbookEvidenceSchema.parse({
      ...(carried && { carriedRates: carried }),
      schemaVersion: 1, workDate, reportDate, priorSheet, priorSheetDate: isoSheetDate(priorSheet), cells,
      template: Buffer.from(await book.xlsx.writeBuffer()).toString("base64"), rollovers, policy: await policy(),
      planActual: serialize(withPriorPlan(rows.filter(m => m.date === reportDate), sheet, reportDate)),
      planNext: serialize(rows.filter(m => m.date === workDate)),
      deposits: serialize(weeks.flatMap(w => w.deposits).filter(m => m.date === reportDate)), missingPlanDates,
      sources: { previousReport: [source(previousReport)], weeklyPlans: weeklyPlans.map(source) },
    });
  } catch (e) {
    if (e instanceof DailyCashSourceError) throw e;
    throw new DailyCashSourceError("DAILY_CASH_WORKBOOK_INVALID", e instanceof Error && /[가-힣]/.test(e.message) ? e.message : "일보 또는 주간계획 파일의 양식을 확인하세요.");
  }
}
