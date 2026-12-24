import { createHash } from "node:crypto";
import { z } from "zod";

export const moneySchema = z.string().regex(/^-?(?:0|[1-9]\d*)(?:\.\d{1,10})?$/, "Decimal 문자열이어야 합니다.");
const dateSchema = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const currencySchema = z.enum(["KRW", "USD", "JPY", "CNY"]);

export const movementSchema = z.object({
  date: dateSchema,
  direction: z.enum(["in", "out"]),
  description: z.string(),
  party: z.string(),
  amount: moneySchema,
  source: z.string(),
  account: z.string().optional(),
}).strict();

export const differenceSchema = z.object({
  key: z.array(z.string()),
  planned: moneySchema,
  actual: moneySchema,
  delta: moneySchema,
}).strict();

export const ratesSchema = z.object({
  date: dateSchema,
  requestedDate: dateSchema,
  round: z.string(),
  publishedAt: z.string(),
  source: z.string(),
  fetchedAt: z.string(),
  responseHash: z.string(),
  perUnit: z.object({ USD: moneySchema, JPY: moneySchema, CNY: moneySchema }).strict(),
}).strict();

export const sourceFileSchema = z.object({
  name: z.string(),
  fingerprint: z.string(),
  storageId: z.string().optional(),
  path: z.string().optional(),
}).strict();
const sourceFilesSchema = z.record(z.string(), z.array(sourceFileSchema));
const bindingSchema = z.string().regex(/^[HP]\d{1,3}$/);

export const dailyCashResultSchema = z.object({
  schemaVersion: z.literal(1),
  workDate: dateSchema,
  reportDate: dateSchema,
  priorSheet: z.string(),
  sourceDate: dateSchema,
  accounts: z.array(z.object({
    key: z.string(),
    accountNumber: z.string(),
    name: z.string(),
    bank: z.string(),
    currency: currencySchema,
    product: z.string(),
    opening: moneySchema,
    incoming: moneySchema,
    outgoing: moneySchema,
    ledger: moneySchema,
    balance: moneySchema,
    exactBalance: moneySchema,
    bookKrw: moneySchema,
    start: dateSchema.optional(),
    maturity: dateSchema.optional(),
    source: z.string(),
    binding: bindingSchema.nullable(),
  }).strict()),
  testExclusion: z.object({
    key: z.string(), name: z.string(), excludedKrw: moneySchema, caperTotalKrw: moneySchema,
  }).strict().optional(),
  accountBindings: z.record(z.string(), bindingSchema),
  actual: z.array(movementSchema),
  plan: z.array(movementSchema),
  deposits: z.array(movementSchema),
  differences: z.array(differenceSchema),
  depositDifferences: z.array(differenceSchema),
  newDeposits: z.array(z.object({
    key: z.string(),
    bank: z.string(),
    currency: currencySchema,
    start: dateSchema.optional(),
    maturity: dateSchema.optional(),
    amount: moneySchema,
    target: bindingSchema.nullable(),
  }).strict()),
  maturityNotes: z.array(z.string()),
  previousOverrides: z.record(z.string(), moneySchema).nullable(),
  cashChanges: z.record(z.string(), z.object({ incoming: moneySchema, outgoing: moneySchema }).strict()).nullable(),
  rates: ratesSchema,
  reconciliation: z.object({
    status: z.enum(["matched", "mismatch"]),
    expectedKrw: moneySchema,
    actualKrw: moneySchema,
    differenceKrw: moneySchema,
    source: z.string(),
  }).strict(),
  issues: z.array(z.object({ code: z.string(), message: z.string(), retryable: z.boolean() }).strict()),
  provenance: z.object({
    caperQuery: z.object({ fromDt: z.string().regex(/^\d{8}$/), toDt: z.string().regex(/^\d{8}$/) }).strict(),
    caperResponseHash: z.string().regex(/^[a-f0-9]{64}$/),
    sources: sourceFilesSchema,
  }).strict(),
  reviewHash: z.string().regex(/^[a-f0-9]{64}$/),
}).strict();

export const dailyCashDraftSchema = dailyCashResultSchema.omit({ reviewHash: true });
export type DailyCashResult = z.infer<typeof dailyCashResultSchema>;
export type DailyCashDraft = z.infer<typeof dailyCashDraftSchema>;
export const dailyCashResultJsonSchema = z.toJSONSchema(dailyCashResultSchema);

/** Canonical review hash input: sorted object keys and no whitespace. */
export function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  if (value && typeof value === "object") {
    return `{${Object.entries(value as Record<string, unknown>)
      .filter(([, item]) => item !== undefined)
      .sort(([left], [right]) => left < right ? -1 : left > right ? 1 : 0)
      .map(([key, item]) => `${JSON.stringify(key)}:${canonicalJson(item)}`)
      .join(",")}}`;
  }
  return JSON.stringify(value) ?? "null";
}

export function sealDailyCashResult(input: unknown): DailyCashResult {
  const draft = dailyCashDraftSchema.parse(input);
  const reviewHash = createHash("sha256").update(canonicalJson(draft), "utf8").digest("hex");
  return dailyCashResultSchema.parse({ ...draft, reviewHash });
}
