import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { caperQueryForReportDate, readCaperCashStatusJson } from "./caperCashStatus.js";

const baseRow = {
  FINPRODUCT_CD: "account-code-1",
  FINPRODUCT_NM: "운영자금",
  FINPRODUCT_NO: "000-00-000000",
  PARTNER_NM: "은행",
  ACCT_CD: "shared-accounting-code",
  EXCH_CD: "KRW",
  NM_TP_DEPOSIT: "보통예금",
  AM_BASICS2: 100,
  ACNT_IAMT_AMT2: 20,
  AM_WITHDRAW2: 5,
  AM_FINAL2: 115,
  BLNC_AMT: 116,
  AM_FINAL: 115,
  JOIN_DT: "20260102",
  END_DT: null,
};

const response = (rows: unknown[] = [baseRow]) => ({
  success: true,
  data: { rows, rowCount: rows.length, truncated: false },
});
const query = { fromDt: "20261204", toDt: "20261206" };

describe("Caper query window", () => {
  it("uses the report date and the day before the next business day", () => {
    expect(caperQueryForReportDate("2026-12-04")).toEqual({ fromDt: "20261204", toDt: "20261206" });
    expect(caperQueryForReportDate("2026-10-14")).toEqual({ fromDt: "20261014", toDt: "20261014" });
    expect(caperQueryForReportDate("2026-12-24")).toEqual({ fromDt: "20261224", toDt: "20261227" });
  });
});

describe("readCaperCashStatusJson", () => {
  it("maps FINPRODUCT_CD and account-currency *2 fields into the common account model", () => {
    const result = readCaperCashStatusJson(response(), query);
    expect(result.accounts).toHaveLength(1);
    const account = result.accounts[0];
    expect(account.key).toBe("account-code-1:KRW");
    expect(account.key).not.toContain("shared-accounting-code");
    expect(account.opening.toString()).toBe("100");
    expect(account.incoming.toString()).toBe("20");
    expect(account.outgoing.toString()).toBe("5");
    expect(account.ledger.toString()).toBe("115");
    expect(account.bookKrw.toString()).toBe("115");
    expect(account.balance.toString()).toBe("116");
    expect(account.start).toBe("2026-01-02");
    expect(account.maturity).toBeUndefined();
    expect(result.total.toString()).toBe("116");
    expect(result.ledgerTotal.toString()).toBe("115");
    expect(result.responseHash).toMatch(/^[a-f0-9]{64}$/);
  });

  it("keeps foreign-currency balances separate from KRW book amounts", () => {
    const result = readCaperCashStatusJson(response([baseRow, {
      ...baseRow,
      FINPRODUCT_CD: "account-code-usd",
      EXCH_CD: "USD",
      AM_BASICS2: 100.25,
      ACNT_IAMT_AMT2: 1.5,
      AM_WITHDRAW2: 0.25,
      AM_FINAL2: 101.5,
      BLNC_AMT: 101.5,
      AM_FINAL: 145000,
    }]), query);
    expect(result.accounts[1].ledger.toString()).toBe("101.5");
    expect(result.accounts[1].bookKrw.toString()).toBe("145000");
    expect(result.total.toString()).toBe("116");
  });

  it("rejects duplicate account/currency keys", () => {
    expect(() => readCaperCashStatusJson(response([baseRow, baseRow]), query)).toThrow("중복 계좌/통화");
  });

  it("rejects arithmetic mismatches instead of repairing them", () => {
    expect(() => readCaperCashStatusJson(response([{ ...baseRow, AM_FINAL2: 114 }]), query)).toThrow("기초+입금-출금");
  });

  it("rejects negative movements and incomplete responses", () => {
    expect(() => readCaperCashStatusJson(response([{ ...baseRow, AM_WITHDRAW2: -5, AM_FINAL2: 125 }]), query)).toThrow("음수 입출금");
    expect(() => readCaperCashStatusJson({ success: true, data: { rows: [baseRow], rowCount: 50, truncated: true } }, query)).toThrow("잘렸습니다");
    expect(() => readCaperCashStatusJson({ success: true, data: { rows: [baseRow], rowCount: 2, truncated: false } }, query)).toThrow("rowCount");
  });
});

const fixtures = [
  {
    file: "private/caper/261014_erp_cash_status_kc.json",
    query: { fromDt: "20261014", toDt: "20261014" },
    counts: { KRW: 33, USD: 16, JPY: 0, CNY: 1 },
  },
  {
    file: "private/caper/261204_erp_cash_status_kc.json",
    query: { fromDt: "20261204", toDt: "20261204" },
    counts: { KRW: 34, USD: 15, JPY: 0, CNY: 1 },
  },
];

for (const fixture of fixtures) {
  const path = resolve(process.cwd(), fixture.file);
  const test = existsSync(path) ? it : it.skip;
  test(`validates the private fixture ${fixture.file}`, () => {
    const input = JSON.parse(readFileSync(path, "utf8"));
    const result = readCaperCashStatusJson(input, fixture.query);
    expect(result.rowCount).toBe(50);
    expect(result.accounts).toHaveLength(50);
    expect(result.currencyCounts).toEqual(fixture.counts);
    const krw = input.data.rows.filter((r: { EXCH_CD: string }) => r.EXCH_CD === "KRW");
    for (const [field, actual] of [["BLNC_AMT", result.total], ["AM_FINAL2", result.ledgerTotal]] as const) {
      const expected = krw.reduce((sum: number, row: Record<string, number>) => sum + row[field], 0);
      expect(actual.toNumber()).toBeCloseTo(expected, 2);
    }
    expect(new Set(result.accounts.map((account) => account.key)).size).toBe(50);
  });
}
