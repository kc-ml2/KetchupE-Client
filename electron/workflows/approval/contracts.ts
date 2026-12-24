import type { ZodType } from "zod";

export type ApprovalLinePolicy = "default" | "preset" | "manual";

export type ApprovalLine = {
  policy: ApprovalLinePolicy;
  presetId?: string;
};

export type ApprovalAttachment = {
  /** Absolute path on the machine that runs the Edge runner. */
  path: string;
  name?: string;
};

export type ApprovalDraft = {
  kind: string;
  formName: string;
  title: string;
  bodyHtml?: string;
  opinion?: string;
  attachments: ApprovalAttachment[];
  approvalLine: ApprovalLine;
};

export type ApprovalSubmitted = {
  documentNo?: string;
  receiptNo?: string;
};

export type ApprovalErrorCode =
  | "UNKNOWN_APPROVAL_KIND"
  | "APPROVAL_INPUT_INVALID"
  | "GROUPWARE_UNAVAILABLE"
  | "LOGIN_REQUIRED"
  | "POPUP_BLOCKED"
  | "FORM_NOT_FOUND"
  | "FORM_CHANGED"
  | "APPROVAL_LINE_REQUIRED"
  | "ATTACHMENT_FAILED"
  | "SUBMIT_AMBIGUOUS"
  | "APPROVAL_CANCELLED"
  | "APPROVAL_BUSY"
  | "APPROVAL_WAKE_INVALID"
  | "APPROVAL_SIGNAL_INVALID"
  | "APPROVAL_STATE_LOST"
  | "APPROVAL_STATE_INVALID";

export class ApprovalError extends Error {
  constructor(
    readonly code: ApprovalErrorCode,
    message: string,
    readonly retryable = false,
    options?: ErrorOptions,
  ) {
    super(message, options);
    this.name = "ApprovalError";
  }
}

/** Minimal page surface the runner provides to form adapters. */
export type ApprovalPage = {
  currentUrl(): Promise<string>;
  navigate(url: string): Promise<void>;
  evaluate<T = unknown>(expression: string): Promise<T>;
  click(selector: string): Promise<void>;
  fill(selector: string, value: string): Promise<void>;
  setFiles(selector: string, paths: readonly string[]): Promise<void>;
  waitFor(expression: string, timeoutMs?: number): Promise<void>;
};

export type ApprovalPrepareContext = {
  env: NodeJS.ProcessEnv;
};

export type ApprovalFormAdapter = {
  kind: string;
  title: string;
  formName: string;
  inputSchema: ZodType<unknown>;
  prepare(input: unknown, context: ApprovalPrepareContext): Promise<ApprovalDraft>;
  /** Selects this form from the groupware's approval-work selector and opens the editor. */
  selectForm(page: ApprovalPage, context: ApprovalPrepareContext): Promise<void>;
  fill(page: ApprovalPage, draft: ApprovalDraft, context: ApprovalPrepareContext): Promise<void>;
  ensureApprovalLine(page: ApprovalPage, draft: ApprovalDraft): Promise<"ready" | "manual_required">;
  /** Clicks the form's submit button and confirms the dialog. Must not blindly retry. */
  submit(page: ApprovalPage): Promise<void>;
  verifySubmitted(page: ApprovalPage): Promise<ApprovalSubmitted>;
};

export type ApprovalFormDefinition<Input> = Omit<ApprovalFormAdapter, "inputSchema" | "prepare"> & {
  inputSchema: ZodType<Input>;
  prepare(input: Input, context: ApprovalPrepareContext): Promise<ApprovalDraft>;
};

/** Wraps a typed adapter definition with runtime input validation. */
export function defineApprovalFormAdapter<Input>(definition: ApprovalFormDefinition<Input>): ApprovalFormAdapter {
  const { inputSchema, prepare, ...rest } = definition;
  return {
    ...rest,
    inputSchema,
    async prepare(input, context) {
      const parsed = inputSchema.safeParse(input);
      if (!parsed.success) {
        const path = parsed.error.issues[0]?.path.join(".") || "input";
        throw new ApprovalError("APPROVAL_INPUT_INVALID", `전자결재 요청 값이 올바르지 않습니다 (${path}).`);
      }
      return prepare(parsed.data, context);
    },
  };
}
