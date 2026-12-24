import { loadConfig } from "../electron/config.js";
import { readFile } from "node:fs/promises";
import { createMaruExtension } from "../electron/maru.js";
import { downloadMaruFile } from "../electron/workflows/daily-cash/maruSource.js";
import { SelectiveWorkbook } from "../electron/workflows/daily-cash/selectiveWorkbook.js";
import { readCaperCashStatusJson, restoreCaperCashStatus } from "../electron/workflows/daily-cash/caperCashStatus.js";
import { layout } from "../electron/workflows/daily-cash/report.js";
import { compact, money, raw, sameWon, sheetDate, sum } from "../electron/workflows/daily-cash/values.js";
import { businessDates, readSnapshot } from "./daily-cash-snapshots.js";

// Retrospective only. No live Caper calls, account identifiers, amounts or workbook writes.
loadConfig();
const maru = await createMaruExtension();
let day = "";
try {
  const reference = readCaperCashStatusJson(JSON.parse(await readFile("private/caper/261204_erp_cash_status_kc.json", "utf8")), { fromDt: "20261204", toDt: "20261204" });
  const targets = {
    trust: reference.accounts.filter(a => a.currency === "KRW" && /삼성/.test(a.name) && /자사주/.test(a.name)),
    ibk: reference.accounts.filter(a => a.currency === "KRW" && /기업/.test(a.name) && /입출금/.test(a.name)),
  };
  if (Object.values(targets).some(list => list.length !== 1)) throw new Error("기준 계좌 구분 필요");
  const file = await downloadMaruFile(maru.client, { storage_id: "finance", path: "2026_일일자금일보_지주.xlsx" });
  const archive = await SelectiveWorkbook.open(file.bytes);
  for (const month of ["2026-09", "2026-10", "2026-11"]) {
    const counts: Record<string, number> = {};
    const count = (key: string) => { counts[key] = (counts[key] ?? 0) + 1; };
    for (day of businessDates(month)) {
      const status = restoreCaperCashStatus(await readSnapshot(day));
      const krw = status.accounts.filter(a => a.currency === "KRW");
      const sheet = (await archive.loadSheet(sheetDate(day))).worksheets[0];
      const l = layout(sheet);
      const business = l.businessRows.filter(r => !/USD|JPY|CNY/.test(compact(sheet.getCell(`O${r}`))));
      const addresses = [
        ...l.cashRows.filter(r => r < 20).map(r => `H${r}`), ...l.krwTermRows.map(r => `H${r}`),
        ...business.map(r => `P${r}`),
      ];
      const details = addresses.flatMap(address => {
        const cell = sheet.getCell(address);
        if (!cell.formula && (cell.value == null || raw(cell) === "-" || raw(cell) === "")) return [];
        return [{ address, amount: money(cell) }];
      });
      const total = money(sheet.getCell(`G${l.total}`));
      const detail = sum(details.map(d => d.amount));
      if (sameWon(status.total, total)) count("reportedMatch");
      else console.log(day, "reportedMismatch", { formulaMatchesDetail: sameWon(total, detail) });
      if (sameWon(status.total, detail)) count("detailMatch");
      for (const [group, [target]] of Object.entries(targets)) {
        const list = krw.filter(a => a.key === target.key);
        if (target.accountNumber && krw.some(a => a.key !== target.key && a.accountNumber === target.accountNumber)) count(`${group}:sameNumberOtherCode`);
        if (list.length !== 1) { count(`${group}:${list.length ? "multiple" : "absent"}`); continue; }
        const [account] = list;
        if (group === "trust") console.log(day, "trust", { openingZero: account.opening.isZero(), incoming: account.incoming.gt(0), outgoing: account.outgoing.gt(0), zero: account.balance.isZero(), excludedMatchesTotal: sameWon(status.total.minus(account.balance), total), excludedMatchesDetail: sameWon(status.total.minus(account.balance), detail) });
        if (group === "ibk") {
          const rows = business.filter(r => compact(sheet.getCell(`O${r}`)) === "기업원화");
          if (rows.length === 1 && details.some(d => d.address === `P${rows[0]}` && sameWon(account.balance, d.amount))) count("ibk:labelMatch");
          else console.log(day, "IBK check", { zero: account.balance.isZero(), labels: rows.length });
        }
        if (account.balance.isZero()) { count(`${group}:zero`); continue; }
        count(`${group}:nonzero`);
        const matches = details.filter(d => sameWon(account.balance, d.amount));
        const unique = matches.length === 1 && krw.filter(a => sameWon(a.balance, matches[0].amount)).length === 1;
        if (unique) {
          const address = matches[0].address;
          const label = compact(sheet.getCell(address.replace(/^P/, "O").replace(/^H/, "C")));
          count(`${group}:${address}:${label === "기업원화" ? "IBK" : "other"}`);
        } else count(`${group}:${matches.length ? "ambiguous" : "noMatch"}`);
        if (sameWon(status.total.minus(account.balance), detail)) count(`${group}:exclusionMatches`);
      }
      if (krw.some(a => /자사주|자기주식/.test(a.name) && a.key !== targets.trust[0].key)) count("otherTreasury");
      count("days");
    }
    console.log(month, counts);
  }
} catch {
  console.error("비교 중단: 스냅샷·일보 양식·수식 캐시를 확인하세요.", day);
  process.exitCode = 1;
} finally {
  await maru.client.close();
}
