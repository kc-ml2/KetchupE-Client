import { createHash } from "node:crypto";
import Decimal from "decimal.js";
import { z } from "zod";
import { compactDate, isoDate, nextBusinessDay, shiftDate } from "./dates.js";

const Money = Decimal.clone({ precision: 30, rounding: Decimal.ROUND_HALF_UP });
export type Amount = Decimal;
export type KcCurrency = "KRW" | "USD" | "JPY" | "CNY";

/** The common account model consumed by the existing Daily Cash report logic. */
export type KcAccount = {
  key: string;
  accountNumber: string;
  name: string;
  bank: string;
  currency: KcCurrency;
  product: string;
  opening: Amount;
  incoming: Amount;
  outgoing: Amount;
  ledger: Amount;
  balance: Amount;
  exactBalance: Amount;
  bookKrw: Amount;
  maturity?: string;
  start?: string;
  source: string;
};

export type CaperQuery = {
  fromDt: string;
  toDt: string;
};

export type CaperCashStatus = {
  accounts: KcAccount[];
  total: Amount;
  ledgerTotal: Amount;
  totalSource: string;
  query: CaperQuery;
  responseHash: string;
  rowCount: number;
  currencyCounts: Record<KcCurrency, number>;
};

export type KcAccountSnapshot = Omit<KcAccount, "opening" | "incoming" | "outgoing" | "ledger" | "balance" | "exactBalance" | "bookKrw"> & {
  opening: string;
  incoming: string;
  outgoing: string;
  ledger: string;
  balance: string;
  exactBalance: string;
  bookKrw: string;
};

export type CaperCashStatusSnapshot = Omit<CaperCashStatus, "accounts" | "total" | "ledgerTotal"> & {
  accounts: KcAccountSnapshot[];
  total: string;
  ledgerTotal: string;
};

export function caperQueryForReportDate(reportDate: string): CaperQuery {
  const from = isoDate(reportDate);
  // Include weekend/holiday bank movements before the next business day.
  const to = shiftDate(nextBusinessDay(from), -1);
  return { fromDt: compactDate(from), toDt: compactDate(to) };
}

const nullableDate = z.string().nullable();
const rowSchema = z.object({
  FINPRODUCT_CD: z.string(),
  FINPRODUCT_NM: z.string(),
  FINPRODUCT_NO: z.string(),
  PARTNER_NM: z.string(),
  EXCH_CD: z.enum(["KRW", "USD", "JPY", "CNY"]),
  NM_TP_DEPOSIT: z.string(),
  AM_BASICS2: z.number(),
  ACNT_IAMT_AMT2: z.number(),
  AM_WITHDRAW2: z.number(),
  AM_FINAL2: z.number(),
  BLNC_AMT: z.number(),
  AM_FINAL: z.number(),
  JOIN_DT: nullableDate,
  END_DT: nullableDate,
});
const responseSchema = z.object({
  success: z.literal(true),
  data: z.object({
    rows: z.array(rowSchema),
    rowCount: z.number().int().nonnegative(),
    truncated: z.boolean(),
  }),
});

type CaperRow = z.infer<typeof rowSchema>;

function amount(value: number, field: string, row: number): Decimal {
  if (!Number.isFinite(value)) throw new Error(`Caper ${row}행 ${field}: 유한한 숫자가 필요합니다.`);
  const result = new Money(String(value));
  if (result.abs().gt(Number.MAX_SAFE_INTEGER)) {
    throw new Error(`Caper ${row}행 ${field}: 금액 범위를 확인하세요.`);
  }
  return result;
}

function requiredText(value: string, field: string, row: number): string {
  const text = value.normalize("NFC").trim();
  if (!text) throw new Error(`Caper ${row}행 ${field}: 필수 값이 비어 있습니다.`);
  return text;
}

function erpDate(value: string | null, field: string, row: number): string | undefined {
  if (value === null || !value.trim()) return undefined;
  const compact = value.trim();
  if (!/^\d{8}$/.test(compact)) throw new Error(`Caper ${row}행 ${field}: YYYYMMDD 형식이어야 합니다.`);
  return isoDate(`${compact.slice(0, 4)}-${compact.slice(4, 6)}-${compact.slice(6, 8)}`);
}

function toAccount(row: CaperRow, index: number): KcAccount {
  const rowNumber = index + 1;
  // FINPRODUCT_CD is the workbook's account code. ACCT_CD is the accounting account and is not unique here.
  const code = requiredText(row.FINPRODUCT_CD, "FINPRODUCT_CD", rowNumber);
  const key = `${code}:${row.EXCH_CD}`;
  const opening = amount(row.AM_BASICS2, "AM_BASICS2", rowNumber);
  const incoming = amount(row.ACNT_IAMT_AMT2, "ACNT_IAMT_AMT2", rowNumber);
  const outgoing = amount(row.AM_WITHDRAW2, "AM_WITHDRAW2", rowNumber);
  const ledger = amount(row.AM_FINAL2, "AM_FINAL2", rowNumber);
  const balance = amount(row.BLNC_AMT, "BLNC_AMT", rowNumber);
  if (!opening.plus(incoming).minus(outgoing).eq(ledger)) {
    throw new Error(`${key}: 기초+입금-출금과 기말(거래)잔액이 일치하지 않습니다.`);
  }
  if (incoming.lt(0) || outgoing.lt(0)) {
    throw new Error(`${key}: 음수 입출금은 지원하지 않습니다. 정정 거래를 확인하세요.`);
  }
  return {
    key,
    accountNumber: row.FINPRODUCT_NO.normalize("NFC").trim(),
    name: row.FINPRODUCT_NM.normalize("NFC").trim(),
    bank: row.PARTNER_NM.normalize("NFC").trim(),
    currency: row.EXCH_CD,
    product: row.NM_TP_DEPOSIT.normalize("NFC").trim(),
    opening,
    incoming,
    outgoing,
    ledger,
    balance,
    exactBalance: balance.toDecimalPlaces(2),
    bookKrw: amount(row.AM_FINAL, "AM_FINAL", rowNumber),
    start: erpDate(row.JOIN_DT, "JOIN_DT", rowNumber),
    maturity: erpDate(row.END_DT, "END_DT", rowNumber),
    source: `Caper erp_cash_status_kc row ${rowNumber} (${key})`,
  };
}

function sum(values: Decimal.Value[]): Decimal {
  return values.reduce<Decimal>((total, value) => total.plus(value), new Money(0));
}

/**
 * Converts and validates the Caper response without asking a model to interpret financial values.
 * `responseHash` should be the hash of the raw HTTP body when available; fixtures may use the canonical JSON hash.
 */
export function readCaperCashStatusJson(
  input: unknown,
  query: CaperQuery,
  responseHash?: string,
): CaperCashStatus {
  if (!/^\d{8}$/.test(query.fromDt) || !/^\d{8}$/.test(query.toDt)) {
    throw new Error("Caper 조회일은 YYYYMMDD 형식이어야 합니다.");
  }
  const from = isoDate(`${query.fromDt.slice(0, 4)}-${query.fromDt.slice(4, 6)}-${query.fromDt.slice(6, 8)}`);
  const to = isoDate(`${query.toDt.slice(0, 4)}-${query.toDt.slice(4, 6)}-${query.toDt.slice(6, 8)}`);
  if (from > to) throw new Error("Caper 조회 시작일이 종료일보다 늦습니다.");

  const parsed = responseSchema.safeParse(input);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    const where = issue?.path.length ? ` (${issue.path.join(".")})` : "";
    throw new Error(`Caper 자금현황 응답 형식이 올바르지 않습니다${where}.`);
  }
  const { rows, rowCount, truncated } = parsed.data.data;
  if (truncated) throw new Error("Caper 자금현황 응답이 잘렸습니다. 전체 계좌를 조회한 뒤 다시 시작하세요.");
  if (rowCount !== rows.length) throw new Error("Caper rowCount와 실제 행 수가 다릅니다. 누락 없는 응답을 다시 받아야 합니다.");

  const accounts = rows.map(toAccount);
  const keys = new Set<string>();
  for (const account of accounts) {
    if (keys.has(account.key)) throw new Error(`중복 계좌/통화: ${account.key}`);
    keys.add(account.key);
  }
  const krw = accounts.filter((account) => account.currency === "KRW");
  if (!krw.length) throw new Error("Caper 응답에 KRW 계좌가 없습니다. 조회 조건과 원천 자료를 확인하세요.");

  const currencyCounts: Record<KcCurrency, number> = { KRW: 0, USD: 0, JPY: 0, CNY: 0 };
  for (const account of accounts) currencyCounts[account.currency] += 1;
  const canonical = JSON.stringify(input);
  if (canonical === undefined) throw new Error("Caper 응답을 직렬화할 수 없습니다.");
  return {
    accounts,
    total: sum(krw.map((account) => account.balance)),
    ledgerTotal: sum(krw.map((account) => account.ledger)),
    totalSource: `Caper erp_cash_status_kc ${query.fromDt}~${query.toDt} KRW 계좌잔고 합계`,
    query: { ...query },
    responseHash: responseHash ?? createHash("sha256").update(canonical).digest("hex"),
    rowCount,
    currencyCounts,
  };
}

/** JSON-safe durable representation; Decimal instances never enter Harness checkpoints or SQLite documents. */
export function snapshotCaperCashStatus(status: CaperCashStatus): CaperCashStatusSnapshot {
  return {
    ...status,
    query: { ...status.query },
    currencyCounts: { ...status.currencyCounts },
    total: status.total.toString(),
    ledgerTotal: status.ledgerTotal.toString(),
    accounts: status.accounts.map((account) => ({
      ...account,
      opening: account.opening.toString(),
      incoming: account.incoming.toString(),
      outgoing: account.outgoing.toString(),
      ledger: account.ledger.toString(),
      balance: account.balance.toString(),
      exactBalance: account.exactBalance.toString(),
      bookKrw: account.bookKrw.toString(),
    })),
  };
}

export function restoreCaperCashStatus(snapshot: CaperCashStatusSnapshot): CaperCashStatus {
  return {
    ...snapshot,
    query: { ...snapshot.query },
    currencyCounts: { ...snapshot.currencyCounts },
    total: new Money(snapshot.total),
    ledgerTotal: new Money(snapshot.ledgerTotal),
    accounts: snapshot.accounts.map((account) => ({
      ...account,
      opening: new Money(account.opening),
      incoming: new Money(account.incoming),
      outgoing: new Money(account.outgoing),
      ledger: new Money(account.ledger),
      balance: new Money(account.balance),
      exactBalance: new Money(account.exactBalance),
      bookKrw: new Money(account.bookKrw),
    })),
  };
}
