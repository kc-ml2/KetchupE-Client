import { readFile } from "node:fs/promises";
import { loadConfig } from "../electron/config.js";
import { createMaruExtension } from "../electron/maru.js";
import { fetchHana } from "../electron/integrations/hana.js";
import { restoreCaperCashStatus, type KcAccount } from "../electron/workflows/daily-cash/caperCashStatus.js";
import { nextBusinessDay, previousBusinessDay, weeklyRateDate } from "../electron/workflows/daily-cash/dates.js";
import { downloadMaruFile } from "../electron/workflows/daily-cash/maruSource.js";
import { accountPolicySchema, type DailyCashRates } from "../electron/workflows/daily-cash/production.js";
import { currencyAt, layout } from "../electron/workflows/daily-cash/report.js";
import { SelectiveWorkbook } from "../electron/workflows/daily-cash/selectiveWorkbook.js";
import { compact, money, Money, raw, sameWon, sheetDate, sum } from "../electron/workflows/daily-cash/values.js";
import { businessDates, readSnapshot } from "./daily-cash-snapshots.js";

// Retrospective, not a publication path. Never log monetary values or account identifiers.
loadConfig();
const dates = ["2026-09", "2026-10", "2026-11"].flatMap(businessDates);
const policy = accountPolicySchema.parse(JSON.parse(await readFile("private/daily-cash-policy.json", "utf8")));
const counts: Record<string, number> = {};
const failures: Record<string, string[]> = {};
function count(key: string) { counts[key] = (counts[key] ?? 0) + 1; }
function compare(day: string, key: string, ok: boolean) {
  if (ok) count(key);
  else (failures[key] ??= []).push(day);
}
const total = (rows: KcAccount[], field: "opening" | "balance" | "incoming" | "outgoing" | "bookKrw") => sum(rows.map(a => a[field]));
const quotes = new Map<string, DailyCashRates | null>();

async function quote(day: string) {
  const basis = weeklyRateDate(day);
  if (!quotes.has(basis)) {
    const q = await fetchHana(basis).catch(() => null);
    quotes.set(basis, q?.date === basis && q.round === "1" ? q : null);
  }
  return quotes.get(basis)?.perUnit;
}

async function simulate() {
  const days = [];
  let prior: Map<string, KcAccount> | undefined;
  for (const day of dates) {
    const kc = restoreCaperCashStatus(await readSnapshot(day));
    const current = new Map(kc.accounts.map(a => [a.key, a]));
    if (current.size !== kc.accounts.length || !total(kc.accounts.filter(a => a.currency === "KRW"), "balance").eq(kc.total)) throw new Error("invalid snapshot");
    if (prior) {
      count("transitions");
      for (const [k, p] of prior) if (!current.has(k)) {
        count("disappeared");
        if (!p.balance.isZero()) count("disappearedNonzero");
        if (p.product === "정기예금" && p.maturity === previousBusinessDay(day)) count("afterMaturity");
      }
    }
    for (const a of kc.accounts) {
      count("observations");
      if (!a.opening.plus(a.incoming).minus(a.outgoing).eq(a.ledger)) throw new Error("invalid account arithmetic");
      if (!a.balance.eq(a.ledger)) count(`ledgerMismatch:${day}:${a.currency}`);
      if (!prior) continue;
      const p = prior.get(a.key);
      if (!p) {
        count("appeared");
        if (!a.opening.isZero()) count("appearedNonzero");
        if (a.start === day) count("startOnAppearance");
        continue;
      }
      count("paired" + a.currency);
      if (p.ledger.eq(a.opening)) count("ledgerCarryMatch");
      if (p.balance.eq(a.opening)) count("balanceCarryMatch");
      if (!p.balance.eq(a.opening)) count(`carryMismatch:${day}:${a.currency}:ledgerMatches=${p.ledger.eq(a.opening)}`);
      if (p.maturity !== a.maturity) count("maturityChanged");
    }
    prior = current;
    const excluded = kc.accounts.filter(a => a.key === policy.testTrust?.key);
    if (excluded.some(a => a.name !== policy.testTrust?.name || a.product !== policy.testTrust?.product || a.currency !== "KRW")) throw new Error("scope mismatch");
    if (excluded.length) count("trustDays");
    const accounts = kc.accounts.filter(a => !excluded.includes(a));
    const won = accounts.filter(a => a.currency === "KRW");
    const cash = won.filter(a => policy.cashTargets[a.key]);
    const business = won.filter(a => policy.businessTargets[a.key]);
    const terms = won.filter(a => a.product === "정기예금");
    const unclassified = won.filter(a => !cash.includes(a) && !business.includes(a) && !terms.includes(a));
    if (unclassified.length) count("unclassifiedCashDays");
    const rates = await quote(day);
    const workRates = await quote(nextBusinessDay(day));
    const fx = accounts.filter(a => a.currency !== "KRW");
    const converted = rates && sum(fx.map(a => a.balance.mul(rates[a.currency as keyof typeof rates])));
    const krw = total(won, "balance");
    if (!krw.plus(total(excluded, "balance")).eq(kc.total)) throw new Error("excluded total mismatch");
    const workConverted = workRates && sum(fx.map(a => a.balance.mul(workRates[a.currency as keyof typeof workRates])));
    days.push({ day, rates, converted, workRates, workConverted, krw, cash, business, terms, fx, unclassified });
  }
  return days;
}

// The human workbook is opened only after every Caper-only draft has been computed.
const days = await simulate();
const maru = await createMaruExtension();
try {
  const file = await downloadMaruFile(maru.client, { storage_id: "finance", path: "2026_일일자금일보_지주.xlsx" });
  const archive = await SelectiveWorkbook.open(file.bytes);
  for (const { day, rates, converted, workRates, workConverted, krw, cash, business, terms, fx, unclassified } of days) {
    const s = (await archive.loadSheet(sheetDate(day))).worksheets[0];
    const l = layout(s);
    const cell = (key: string) => {
      const c = s.getCell(key);
      if (!c.formula && (c.value == null || raw(c) === "-" || raw(c) === "")) return new Money(0);
      return money(c);
    };
    const businessRows = l.businessRows.filter(r => !/USD|CNY|JPY/.test(compact(s.getCell("O" + r))));
    const cashRows = l.cashRows.filter(r => currencyAt(r, l) === "KRW");
    const h = (rows: number[]) => sum(rows.map(r => cell("H" + r)));
    const b = sum(businessRows.map(r => cell("P" + r)));
    const details = h(cashRows).plus(h(l.krwTermRows)).plus(b);
    compare(day, "krwDetail", sameWon(krw, details));
    compare(day, "krwReport", sameWon(krw, money(s.getCell("G" + l.total))));
    compare(day, "cashOpening", sameWon(total(cash, "opening"), money(s.getCell("D" + l.opening))));
    compare(day, "cashIncoming", sameWon(total(cash, "incoming"), money(s.getCell("D" + l.inSum))));
    compare(day, "cashOutgoing", sameWon(total(cash, "outgoing"), money(s.getCell("D" + l.outSum))));
    compare(day, "cashClosing", sameWon(total(cash, "balance"), money(s.getCell("D" + l.closing))));
    compare(day, "business", sameWon(total(business, "balance"), b));
    if (unclassified.length) {
      const extra = [...cash, ...unclassified];
      const fields = [["opening", l.opening], ["incoming", l.inSum], ["outgoing", l.outSum], ["balance", l.closing]] as const;
      compare(day, "extraHoldingCandidate", fields.every(([field, row]) => sameWon(total(extra, field), money(s.getCell("D" + row)))));
    }
    compare(day, "termDetail", sameWon(total(terms, "balance"), h(l.krwTermRows)));
    for (const currency of ["USD", "JPY", "CNY"] as const) {
      const rows = [...l.cashRows, ...l.fxTermRows].filter(r => currencyAt(r, l) === currency);
      const side = l.businessRows.filter(r => compact(s.getCell("O" + r)).includes(currency));
      const units = h(rows).plus(sum(side.map(r => cell("P" + r))));
      const expected = total(fx.filter(a => a.currency === currency), "balance");
      compare(day, currency + "Units", expected.eq(units));
      if (!expected.eq(units)) {
        for (const row of side) {
          const label = compact(s.getCell("O" + row));
          const mapped = fx.filter(a => policy.businessTargets[a.key] === label);
          if (units.minus(cell("P" + row)).eq(expected)) {
            if (!mapped.length) count(currency + "SideAccountAbsent");
            else if (mapped.length === 1 && mapped[0].balance.isZero()) count(currency + "SideAccountZero");
          }
        }
      }
      if (!expected.eq(units)) count(currency + (expected.minus(units).abs().lt(1) ? "Subunit" : "Larger"));
    }
    if (workRates && workConverted) {
      const sameRates = (["USD", "JPY", "CNY"] as const).every((code, i) => money(s.getCell("K" + ([21, 23, 26][i] + l.offset))).eq(workRates[code]));
      compare(day, "workWeeklyRates", sameRates);
      compare(day, "workFxConverted", sameWon(workConverted, money(s.getCell("F" + l.total))));
      compare(day, "workCombined", sameWon(krw.plus(workConverted), money(s.getCell("H" + l.total))));
    }
    if (!rates || !converted) { count("missingFxDays"); continue; }
    count("fxDays");
    const rateMatch = (["USD", "JPY", "CNY"] as const).every((code, i) => money(s.getCell("K" + ([21, 23, 26][i] + l.offset))).eq(rates[code]));
    compare(day, "weeklyRates", rateMatch);
    compare(day, "fxConverted", sameWon(converted, money(s.getCell("F" + l.total))));
    compare(day, "combined", sameWon(krw.plus(converted), money(s.getCell("H" + l.total))));
  }
  console.log(JSON.stringify({ days: days.length, weeks: quotes.size, counts, failures }));
} finally {
  await maru.client.close();
}
