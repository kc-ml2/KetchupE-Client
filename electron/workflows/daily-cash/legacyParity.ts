import Decimal from "decimal.js";
import { z } from "zod";
import type { CaperCashStatusSnapshot } from "./caperCashStatus.js";
import {
  differenceSchema,
  moneySchema,
  movementSchema,
  ratesSchema,
  sealDailyCashResult,
  type DailyCashResult,
} from "./result.js";

const numericSchema = z.union([z.string(), z.number().finite()])
  .transform((value) => String(value))
  .pipe(moneySchema);
const overridesSchema = z.record(z.string(), numericSchema);
const cashChangesSchema = z.record(z.string(), z.object({ incoming: numericSchema, outgoing: numericSchema }).strict());
const sourceFilesSchema = z.record(z.string(), z.array(z.object({ name: z.string(), fingerprint: z.string() }).strict()));

/** Shape of the legacy completed externalData/audit. Unknown output fields are deliberately ignored. */
export const legacyDailyCashAuditSchema = z.object({
  workDate: z.string(),
  reportDate: z.string(),
  priorSheet: z.string(),
  sourceDate: z.string(),
  rates: ratesSchema,
  bindings: z.record(z.string(), z.string()),
  previousOverrides: z.string().nullable(),
  cashChanges: z.string().nullable(),
  actual: z.array(movementSchema),
  plan: z.array(movementSchema),
  differences: z.array(differenceSchema),
  deposits: z.array(movementSchema),
  depositDifferences: z.array(differenceSchema),
  newDeposits: z.array(z.object({
    key: z.string(),
    bank: z.string(),
    currency: z.enum(["KRW", "USD", "JPY", "CNY"]),
    start: z.string().optional(),
    maturity: z.string().optional(),
    amount: moneySchema,
    target: z.string().optional(),
  }).strict()),
  matured: z.array(z.string()),
  kcTotal: moneySchema,
  kcTotalSource: z.string(),
  sources: sourceFilesSchema,
});

function nullableJson<T>(value: string | null, schema: z.ZodType<T>): T | null {
  return value === null ? null : schema.parse(JSON.parse(value));
}

/**
 * Comparison adapter only: legacy audit omits account balances, so the locked Caper snapshot is required.
 * The new engine must calculate its own result rather than depending on this adapter.
 */
export function legacyAuditToDailyCashResult(
  input: unknown,
  cashStatus: CaperCashStatusSnapshot,
): DailyCashResult {
  const audit = legacyDailyCashAuditSchema.parse(input);
  const accounts = cashStatus.accounts.map((account) => ({
    ...account,
    binding: audit.bindings[account.key] ?? null,
  }));
  const actualKrw = accounts
    .filter((account) => account.currency === "KRW")
    .reduce((total, account) => total.plus(account.balance), new Decimal(0));
  const expectedKrw = new Decimal(audit.kcTotal);
  const differenceKrw = actualKrw.minus(expectedKrw);
  const matched = differenceKrw.isZero();

  return sealDailyCashResult({
    schemaVersion: 1,
    workDate: audit.workDate,
    reportDate: audit.reportDate,
    priorSheet: audit.priorSheet,
    sourceDate: audit.sourceDate,
    accounts,
    accountBindings: audit.bindings,
    actual: audit.actual,
    plan: audit.plan,
    deposits: audit.deposits,
    differences: audit.differences,
    depositDifferences: audit.depositDifferences,
    newDeposits: audit.newDeposits.map((deposit) => ({ ...deposit, target: deposit.target ?? null })),
    maturityNotes: audit.matured,
    previousOverrides: nullableJson(audit.previousOverrides, overridesSchema),
    cashChanges: nullableJson(audit.cashChanges, cashChangesSchema),
    rates: audit.rates,
    reconciliation: {
      status: matched ? "matched" : "mismatch",
      expectedKrw: expectedKrw.toString(),
      actualKrw: actualKrw.toString(),
      differenceKrw: differenceKrw.toString(),
      source: audit.kcTotalSource,
    },
    issues: matched ? [] : [{
      code: "LEGACY_TOTAL_MISMATCH",
      message: "legacy 총 원화와 Caper KRW 계좌잔고 합계가 다릅니다.",
      retryable: false,
    }],
    provenance: {
      caperQuery: cashStatus.query,
      caperResponseHash: cashStatus.responseHash,
      sources: audit.sources,
    },
  });
}
