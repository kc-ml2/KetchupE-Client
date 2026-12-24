import { describe, expect, it } from "vitest";
import { readCaperConfig } from "../integrations/caper.js";
import type { BusinessWorkflowDefinition } from "./contracts.js";
import { dailyCashWorkflow } from "./daily-cash/definition.js";
import { WorkflowRegistry } from "./registry.js";

const workflow = (id: string, requiredIntegrations: BusinessWorkflowDefinition["requiredIntegrations"] = []): BusinessWorkflowDefinition => ({
  id,
  title: id,
  description: "테스트 워크플로",
  examples: [],
  requiredIntegrations,
});

describe("Caper configuration", () => {
  it("requires both values and normalizes the base URL without exposing the key in issues", () => {
    expect(readCaperConfig({})).toMatchObject({
      ok: false,
      issues: [
        { code: "missing_env", variables: ["CAPER_BASE_URL"] },
        { code: "missing_env", variables: ["CAPER_API_KEY"] },
      ],
    });
    const result = readCaperConfig({ CAPER_BASE_URL: "https://caper.kct.co.kr/", CAPER_API_KEY: "test-key" });
    expect(result).toEqual({ ok: true, config: { baseUrl: "https://caper.kct.co.kr", apiKey: "test-key" } });
  });

  it("rejects cleartext or credential-bearing URLs", () => {
    expect(readCaperConfig({ CAPER_BASE_URL: "http://caper.kct.co.kr", CAPER_API_KEY: "secret" })).toMatchObject({ ok: false });
    expect(readCaperConfig({ CAPER_BASE_URL: "https://user:secret@caper.kct.co.kr", CAPER_API_KEY: "secret" })).toMatchObject({ ok: false });
  });
});

describe("WorkflowRegistry entry preflight", () => {
  it("declares Caper only for workflows that need it", () => {
    expect(dailyCashWorkflow.requiredIntegrations).toEqual(["caper", "maru"]);
    expect(workflow("document_summary").requiredIntegrations).toEqual([]);
  });

  it("blocks Daily Cash before the runner when Caper configuration is missing", async () => {
    const registry = new WorkflowRegistry([dailyCashWorkflow]);
    let called = false;
    const result = await registry.enter("daily_cash", {}, () => {
      called = true;
      return "should-not-run";
    });
    expect(result.status).toBe("blocked");
    expect(called).toBe(false);
    if (result.status !== "blocked") return;
    expect(result.issues.flatMap((issue) => issue.variables ?? [])).toEqual(["CAPER_BASE_URL", "CAPER_API_KEY"]);
    expect(result.issues.every((issue) => issue.integration === "caper")).toBe(true);
  });

  it("allows a workflow without Caper requirements using the same entry gate", async () => {
    const registry = new WorkflowRegistry([workflow("document_summary")]);
    const result = await registry.enter("document_summary", {}, () => "completed");
    expect(result).toEqual({ status: "started", workflowId: "document_summary", value: "completed" });
  });

  it("enters a Caper workflow only after valid configuration is present", async () => {
    const registry = new WorkflowRegistry([dailyCashWorkflow]);
    let called = false;
    const result = await registry.enter("daily_cash", {
      CAPER_BASE_URL: "https://caper.kct.co.kr",
      CAPER_API_KEY: "test-key",
    }, () => {
      called = true;
      return "started-task";
    });
    expect(called).toBe(true);
    expect(result).toEqual({ status: "started", workflowId: "daily_cash", value: "started-task" });
  });

  it("does not leak a configured API key through a blocked entry result", async () => {
    const registry = new WorkflowRegistry([dailyCashWorkflow]);
    const result = await registry.enter("daily_cash", {
      CAPER_BASE_URL: "http://caper.kct.co.kr",
      CAPER_API_KEY: "do-not-leak-this-key",
    }, () => "should-not-run");
    expect(result.status).toBe("blocked");
    expect(JSON.stringify(result)).not.toContain("do-not-leak-this-key");
  });

  it("rejects unknown workflows before invoking the runner", async () => {
    const registry = new WorkflowRegistry([dailyCashWorkflow]);
    let called = false;
    const result = await registry.enter("unknown", {}, () => {
      called = true;
      return "should-not-run";
    });
    expect(result).toMatchObject({ status: "blocked", issues: [{ code: "unknown_workflow" }] });
    expect(called).toBe(false);
  });

  it("rejects duplicate workflow IDs and integration declarations", () => {
    const registry = new WorkflowRegistry([dailyCashWorkflow]);
    expect(() => registry.register(dailyCashWorkflow)).toThrow("중복 워크플로");
    expect(() => new WorkflowRegistry([workflow("duplicate_requirement", ["caper", "caper"])])).toThrow("중복된 integration");
  });
});
