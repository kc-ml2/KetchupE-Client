import { loadConfig } from '../electron/config.js';
import ExcelJS from 'exceljs';
import { createMaruExtension } from '../electron/maru.js';
import { nextBusinessDay, previousBusinessDay } from '../electron/workflows/daily-cash/dates.js';
import { analyzeDailyCash } from '../electron/workflows/daily-cash/engine.js';
import { downloadMaruFile, ProductionDailyCashSource } from '../electron/workflows/daily-cash/maruSource.js';
import { layout } from '../electron/workflows/daily-cash/report.js';
import { SelectiveWorkbook } from '../electron/workflows/daily-cash/selectiveWorkbook.js';
import { money, raw, sameWon, sheetDate, text } from '../electron/workflows/daily-cash/values.js';
import { businessDates, readSnapshot } from './daily-cash-snapshots.js';

// Compare independently replayed days, not a chain of generated sheets. No publication or live ERP.
loadConfig();
const reference = { storage_id: 'finance', path: '2026_일일자금일보_지주.xlsx' };
const months = process.argv.slice(2);
const days = (months.length ? months : ['2026-08', '2026-09', '2026-10', '2026-11']).flatMap(businessDates);
const groups: Record<string, string[]> = {};
function count(key: string, day: string) { (groups[key] ??= []).push(day); }

function entries(sheet: ExcelJS.Worksheet, planned: boolean) {
  const l = layout(sheet);
  const rows: string[] = [];
  for (let r = l.opening + 1; r < l.outSum; r++) {
    if (r === l.inSum) continue;
    const amount = sheet.getCell((planned ? 'H' : 'D') + r);
    if (!amount.formula && [null, undefined, '', '-'].includes(raw(amount) as string)) continue;
    const value = money(amount);
    if (value.isZero()) continue;
    const label = text(sheet.getCell((planned ? 'F' : 'B') + r)).replace(/㈜|（주）/g, '(주)').replace(/[\s/]/g, '');
    rows.push(`${r < l.inSum ? 'in' : 'out'}:${value.toFixed()}:${label}`);
  }
  return rows.sort();
}

const { client } = await createMaruExtension();
try {
  const source = new ProductionDailyCashSource(client);
  const file = await downloadMaruFile(client, reference);
  const archive = await SelectiveWorkbook.open(file.bytes);
  for (const reportDate of days) {
    let stage = 'snapshot';
    try {
      const cashStatus = await readSnapshot(reportDate);
      stage = 'source';
      const evidence = await source.extractEvidence({ workDate: nextBusinessDay(reportDate), reportDate, previousReport: reference, weeklyPlans: [] });
      if (evidence.priorSheetDate !== previousBusinessDay(reportDate) || evidence.sources.previousReport[0].fingerprint !== file.fingerprint) throw Error('prior');
      // Synthetic unit rates only for rendering. Do not evaluate converted totals.
      const rates = { date: reportDate, requestedDate: reportDate, round: '1', publishedAt: '', source: 'simulation', fetchedAt: '', responseHash: '', perUnit: { USD: '1', JPY: '1', CNY: '1' } };
      stage = 'engine';
      const book = new ExcelJS.Workbook();
      const result = await analyzeDailyCash({ evidence, rates, cashStatus, answers: {} }, book);
      if (result.status !== 'completed') { count(`${result.status}:${result.code}`, reportDate); continue; }
      stage = 'comparison';
      const generated = book.getWorksheet(sheetDate(reportDate))!;
      const original = (await archive.loadSheet(sheetDate(reportDate))).worksheets[0];
      const l = layout(original);
      const tests: Record<string, boolean> = {
        accountCells: result.result.accounts.every(account => {
          if (!account.binding) return false;
          const cell = original.getCell(account.binding);
          if (!cell.formula && (cell.value == null || raw(cell) === '-')) return false;
          const left = money(cell), right = money(generated.getCell(account.binding));
          return account.currency === 'KRW' ? sameWon(left, right) : left.eq(right);
        }),
        cashTotals: ['opening', 'inSum', 'outSum', 'closing'].every(key => {
          const row = key as 'opening' | 'inSum' | 'outSum' | 'closing';
          return sameWon(money(original.getCell('D' + l[row])), money(generated.getCell('D' + layout(generated)[row])));
        }),
        totalKrw: sameWon(money(original.getCell('G' + l.total)), money(generated.getCell('G' + layout(generated).total))),
      };
      for (const planned of [false, true]) {
        const a = entries(generated, planned), b = entries(original, planned);
        const key = planned ? 'plan' : 'actual';
        const amounts = (list: string[]) => list.map(item => item.split(':', 2).join(':')).sort();
        tests[key + 'Amounts'] = JSON.stringify(amounts(a)) === JSON.stringify(amounts(b));
        tests[key + 'Labels'] = JSON.stringify(a) === JSON.stringify(b);
        if (a.length < b.length) count(key + 'Fewer', reportDate);
        if (a.length > b.length) count(key + 'More', reportDate);
      }
      for (const [key, ok] of Object.entries(tests)) if (!ok) count('diff:' + key, reportDate);
      if (Object.values(tests).every(Boolean)) count('allComparedFields', reportDate);
      count('completed', reportDate);
    } catch (error) {
      const code = (error as {code?: string}).code;
      count(`error:${stage}:${code && /^[A-Z_]+$/.test(code) ? code : 'other'}`, reportDate);
    }
  }
  console.log(JSON.stringify({ days: days.length, groups }));
} finally { await client.close(); }
