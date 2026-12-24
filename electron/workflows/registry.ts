import { readCaperConfig } from "../integrations/caper.js";
import { readGroupwareConfig } from "../integrations/groupware.js";
import type {
  BusinessWorkflowDefinition,
  IntegrationId,
  WorkflowEntryResult,
  WorkflowIssue,
  WorkflowPreflightResult,
  WorkflowStart,
} from "./contracts.js";

type IntegrationChecker = (
  env: NodeJS.ProcessEnv,
) => readonly Omit<WorkflowIssue, "integration">[] | Promise<readonly Omit<WorkflowIssue, "integration">[]>;

const integrationCheckers: Record<IntegrationId, IntegrationChecker> = {
  caper: (env) => {
    const result = readCaperConfig(env);
    return result.ok ? [] : result.issues;
  },
  groupware: (env) => {
    const result = readGroupwareConfig(env);
    return result.ok ? [] : result.issues;
  },
  maru: (env) => {
    try {
      const url = new URL(env.MARU_BASE_URL ?? "http://localhost:8000");
      if (!["http:", "https:"].includes(url.protocol) || url.username || url.password || url.search || url.hash) throw new Error("invalid");
      return [];
    } catch {
      return [{ code: "invalid_env", message: "MARU_BASE_URL은 자격증명·쿼리·fragment 없는 HTTP(S) URL이어야 합니다.", variables: ["MARU_BASE_URL"] }];
    }
  },
};

/** Registry and side-effect-free entry gate for all business workflows. */
export class WorkflowRegistry {
  private readonly workflows = new Map<string, BusinessWorkflowDefinition>();

  constructor(definitions: readonly BusinessWorkflowDefinition[] = []) {
    for (const definition of definitions) this.register(definition);
  }

  register(definition: BusinessWorkflowDefinition): this {
    if (!/^[a-z][a-z0-9_]*$/.test(definition.id)) throw new Error("워크플로 ID 형식이 올바르지 않습니다.");
    if (this.workflows.has(definition.id)) throw new Error(`중복 워크플로: ${definition.id}`);
    if (new Set(definition.requiredIntegrations).size !== definition.requiredIntegrations.length) {
      throw new Error(`${definition.id}: 중복된 integration 요구사항이 있습니다.`);
    }
    this.workflows.set(definition.id, Object.freeze({
      ...definition,
      excelWrites: Object.freeze([...(definition.excelWrites ?? [])]),
      examples: Object.freeze([...definition.examples]),
      requiredIntegrations: Object.freeze([...definition.requiredIntegrations]),
    }));
    return this;
  }

  list(): readonly BusinessWorkflowDefinition[] {
    return [...this.workflows.values()];
  }

  async preflight(workflowId: string, env: NodeJS.ProcessEnv = process.env): Promise<WorkflowPreflightResult> {
    const workflow = this.workflows.get(workflowId);
    if (!workflow) {
      return { ok: false, issues: [{ code: "unknown_workflow", message: `알 수 없는 워크플로: ${workflowId}` }] };
    }
    const issues: WorkflowIssue[] = [];
    for (const integration of workflow.requiredIntegrations) {
      const checker = integrationCheckers[integration];
      if (!checker) {
        issues.push({ code: "integration_unavailable", message: `${integration} 연결을 사용할 수 없습니다.`, integration });
        continue;
      }
      try {
        for (const issue of await checker(env)) issues.push({ ...issue, integration });
      } catch {
        issues.push({ code: "integration_unavailable", message: `${integration} 설정을 확인하지 못했습니다.`, integration });
      }
    }
    return issues.length ? { ok: false, issues } : { ok: true };
  }

  /**
   * The only business workflow entry point. `start` contains task creation and all other side effects;
   * it is not called until every declared integration has passed validation.
   */
  async enter<T>(
    workflowId: string,
    env: NodeJS.ProcessEnv,
    start: WorkflowStart<T>,
  ): Promise<WorkflowEntryResult<T>> {
    const preflight = await this.preflight(workflowId, env);
    if (!preflight.ok) return { status: "blocked", workflowId, issues: preflight.issues };
    const workflow = this.workflows.get(workflowId)!;
    const value = await start(workflow);
    return { status: "started", workflowId, value };
  }
}
