export type IntegrationId = "caper" | "maru" | "groupware";

export type BusinessWorkflowDefinition = {
  id: string;
  title: string;
  description: string;
  examples: readonly string[];
  /** Explicitly declare every external integration. Use [] when the workflow needs none. */
  requiredIntegrations: readonly IntegrationId[];
  /** No declaration means no changes to existing workbooks. */
  readonly excelWrites?: readonly ("dailyCash.appendDate" | "dailyCash.replaceComparison")[];
};

export type WorkflowIssue = {
  code: "unknown_workflow" | "missing_env" | "invalid_env" | "integration_unavailable";
  message: string;
  integration?: IntegrationId;
  variables?: readonly string[];
};

export type WorkflowPreflightResult =
  | { ok: true }
  | { ok: false; issues: readonly WorkflowIssue[] };

export type WorkflowEntryResult<T> =
  | { status: "started"; workflowId: string; value: T }
  | { status: "blocked"; workflowId: string; issues: readonly WorkflowIssue[] };

export type WorkflowStart<T> = (workflow: BusinessWorkflowDefinition) => T | Promise<T>;
