import { z } from "zod";
import type { BusinessField } from "../../src/app-types/BusinessTool.types.ts";
import type { WorkflowRoute } from "../agent/router.ts";

export const businessTraceSchema = z.object({
  phase: z.enum(["files", "profile", "model", "analysis", "edit", "export", "error"]), durationMs: z.number().nonnegative(),
  operation: z.enum(["revision"]).optional(),
  attempt: z.number().int().nonnegative().optional(), rowCount: z.number().int().nonnegative().optional(),
  outputBytes: z.number().int().nonnegative().optional(),
  promptTokens: z.number().nonnegative().optional(), completionTokens: z.number().nonnegative().optional(),
  modelAlias: z.string().max(200).optional(), finishReason: z.string().max(100).optional(),
  errorCode: z.string().regex(/^[A-Z_]+$/).max(80).optional(),
}).strict();
export type BusinessTrace = z.infer<typeof businessTraceSchema>;
const MAX_FILES_PER_FIELD = 50;
export const businessInputSchema = z.object({
  values: z.record(z.string(), z.string().max(4000)),
  files: z.record(z.string(), z.array(z.object({ sourceId: z.string().min(1).max(100), relativePath: z.string().max(4096), name: z.string().max(500) }).strict()).max(MAX_FILES_PER_FIELD)),
}).strict();
/** Time spent in each named step of one execution, in order; the last entry is where it stopped. */
export type StepTrace = { step: string; ms: number };
/** What the user can do about a failure. Absent = unclassified: keep state, explain, never re-run automatically. */
export type Recovery = "fix_input" | "retry" | "environment" | "new_run";
/** `code` names why a tool stopped (a stable ID per question or failure); `step` names where. Both are for tracing and the chat turn, never shown as-is. */
type Stop = { code?: string; step?: string; trace?: StepTrace[] };
export type ToolResult =
  | Stop & { status: "needs_input"; replaceFields?: boolean; question: string; fields: BusinessField[]; checkpoint?: Record<string, unknown> }
  | Stop & { status: "completed"; summary: string; file: { name: string; bytes: Uint8Array }; additionalFiles?: { name: string; bytes: Uint8Array }[]; previews?: string[]; checkpoint?: Record<string, unknown>; image?: { name: string; bytes: Uint8Array }; validationSheet?: string; checks: { name: string; passed: boolean }[]; externalData?: Record<string, unknown> }
  | Stop & { status: "failed"; message: string; recovery?: Recovery };
export type BusinessTool = WorkflowRoute & {
  version: string;
  title: string;
  fields: BusinessField[];
  unavailableReason?: string;
  initialQuestion?: string;
  executionTimeoutMs?: number;
  editable?: boolean;
  /** Required for non-XLSX outputs; only app-shipped validators can opt in. */
  validateOutput?: (file: { name: string; bytes: Uint8Array }, signal: AbortSignal) => Promise<void>;
  /** Replace this selected XLSX after a successful, validated run. */
  updateSource?: string;
  /** Editable default values for a new run (today = Asia/Seoul YYYY-MM-DD). */
  defaults?: (today: string) => Record<string, string>;
  /** Files come only from the picker for each run, never from connected folders, and are not remembered as sources. */
  uploadOnly?: boolean;
  /**
   * Names which connected files could fill each file field, by file name and path only (indices into `files`).
   * `context` is what the tool derived from the values (e.g. the report date) for choosing between several candidates.
   * The executor prefills a field only when one candidate is clearly it; the tool still validates every file it is given.
   */
  /** "trajectory": this tool's runs are exported to central telemetry — stop codes, steps, decisions, counts and timings as written, and what was said (request, chat, replies, questions, errors) as the telemetry content mode allows. Absent: local trace only. */
  telemetry?: "trajectory";
  suggestFiles?: (files: { name: string; relativePath: string }[], values: Record<string, string>) => { candidates: Record<string, number[]>; context?: Record<string, string> };
  execute: (input: {
    values: Record<string, string>;
    /** Files in the order the user chose them; single-file fields hold one entry. */
    files: Record<string, { bytes: Buffer; fingerprint: string; name: string }[]>;
    checkpoint: Record<string, unknown>;
    signal: AbortSignal;
    changedKeys?: string[];
    userText?: string;
    onTrace?: (event: BusinessTrace) => void;
    onProgress?: (phase: string) => void;
  }) => Promise<ToolResult>;
};
