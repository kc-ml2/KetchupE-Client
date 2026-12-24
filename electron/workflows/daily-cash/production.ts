import { z } from "zod";
import type { CashDebug } from "./debug.js";
import type { CaperCashStatus } from "./caperCashStatus.js";
import { dailyCashResultSchema, moneySchema, movementSchema, ratesSchema, sourceFileSchema } from "./result.js";

const dateSchema = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);

export const accountPolicySchema = z.object({
  cashTargets: z.record(z.string(), z.string()),
  businessTargets: z.record(z.string(), z.string()),
  testTrust: z.object({ key: z.string().endsWith(":KRW"), name: z.string().includes("자사주신탁"), product: z.string().min(1) }).optional(),
});

export const workbookEvidenceSchema = z.object({
  schemaVersion: z.literal(1),
  workDate: dateSchema,
  reportDate: dateSchema,
  priorSheet: z.string(),
  template: z.string().min(1),
  rollovers: z.record(z.string(), z.string()),
  policy: accountPolicySchema,
  priorSheetDate: dateSchema,
  carriedRates: ratesSchema.optional(),
  cells: z.record(z.string(), z.object({
    label: z.string(),
    currency: z.enum(["KRW", "USD", "JPY", "CNY"]),
    kind: z.enum(["cash", "term", "other", "business"]),
    opening: moneySchema.nullable(),
    bookOpening: moneySchema.nullable(),
    maturity: dateSchema.nullable(),
  }).strict()),
  planActual: z.array(movementSchema),
  planNext: z.array(movementSchema),
  deposits: z.array(movementSchema),
  missingPlanDates: z.array(dateSchema),
  sources: z.record(z.string(), z.array(sourceFileSchema)),
}).strict();

export type DailyCashWorkbookEvidence = z.infer<typeof workbookEvidenceSchema>;
export class DailyCashSourceError extends Error {
  constructor(readonly code: string, message: string, readonly retryable = false) {
    super(message);
    this.name = "DailyCashSourceError";
  }
}

export type DailyCashRates = z.infer<typeof ratesSchema>;
export type MaruFileReference = { storage_id: string; path: string };

export type DailyCashEvidenceSource = {
  fetchCashStatus(reportDate: string): Promise<CaperCashStatus>;
  fetchRates(reportDate: string): Promise<DailyCashRates>;
  extractEvidence(input: {
    workDate: string;
    reportDate: string;
    previousReport: MaruFileReference;
    weeklyPlans: MaruFileReference[];
    debug?: CashDebug;
    onWeeklyStart?: () => Promise<void>;
  }): Promise<DailyCashWorkbookEvidence>;
};

type ExtractionSource = {
  path: string;
  name: string;
  fingerprint: string;
  storageId?: string;
  /** Original MARU path; `path` above is the read-only temporary download. */
  sourcePath?: string;
};

export type DailyCashExtractionInput = {
  workDate: string;
  reportDate: string;
  previousReport: ExtractionSource;
  weeklyPlans: ExtractionSource[];
};

export const dailyCashQuestionFieldSchema = z.object({
  key: z.string(),
  label: z.string(),
  type: z.enum(["confirm", "json", "number", "text", "select"]),
  confirm: z.string().optional(),
  value: z.string().optional(),
  options: z.array(z.object({ value: z.string(), label: z.string() }).strict()).optional(),
  reschedule: z.object({ from: dateSchema, to: dateSchema, indices: z.array(z.number().int().nonnegative()).min(1) }).strict().optional(),
  flowChecks: z.array(z.object({
    direction: z.enum(["in", "out"]),
    targets: z.array(z.object({ account: z.string(), amount: z.string().regex(/^[0-9]+$/) }).strict()),
  }).strict()).optional(),
  residuals: z.array(z.object({
    account: z.string(), direction: z.enum(["in", "out"]), amount: moneySchema,
    suggestion: z.object({ description: z.string(), reason: z.string() }).strict().optional(),
  }).strict()).optional(),
}).strict();

export type DailyCashQuestionField = z.infer<typeof dailyCashQuestionFieldSchema>;
export const analysisSchema = z.discriminatedUnion("status", [
  z.object({
    status: z.literal("needs_input"),
    code: z.string(),
    question: z.string(),
    fields: z.array(dailyCashQuestionFieldSchema).min(1),
  }).strict(),
  z.object({ status: z.literal("completed"), result: dailyCashResultSchema }).strict(),
  z.object({
    status: z.literal("failed"),
    code: z.string(),
    message: z.string(),
    retryable: z.boolean(),
  }).strict(),
]);

export type DailyCashAnalysis = z.infer<typeof analysisSchema>;
