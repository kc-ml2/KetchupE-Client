// @vitest-environment node
import { beforeAll, describe, expect, it, vi } from "vitest";
import { openAgentDb } from "../db/openAgentDb.ts";
import type { PolicyDecision } from "./contracts.ts";
import { ChatWorkflow } from "./chatWorkflow.ts";
import { createFixtureClient } from "../test/modelClient.ts";
import { ANSWER_PROMPT_VERSION, assignVariant, DEFAULT_POLICY_PROFILE, POLICY_VARIANTS } from "./policy.ts";
import { createThread, ensureWorkspace, recordInteraction, createRun, setRunStatus } from "./store.ts";
import { buildRunTrace, interactionScore, LangfuseExporter, retryAfterMs, traceIdFor } from "./telemetry.ts";
import { readTrace, TraceWriter } from "./trace.ts";

let runId: string;
let maruRunId: string;
const db = openAgentDb(":memory:");
const base = { taskDifficulty: 1, predictedSuccess: 0.7, evidenceSufficiency: 0.5, policyVersion: "orchestration-1" } as const;
const decisions: PolicyDecision[] = [
  { ...base, action: "SEARCH", reasonCode: "MISSING_EVIDENCE", search: { tool: "search_documents", query: "연차 정산" } },
  { ...base, action: "ANSWER", reasonCode: "ENOUGH_EVIDENCE" },
];

beforeAll(async () => {
  const excerpt = { document: { refId: "telemetry-doc", provider: "maru" as const, storageId: "s1", storageName: "인사팀", path: "규정/연차.md" }, text: "미사용 연차는 수당으로 정산한다." };
  const workspace = ensureWorkspace(db);
  const settled: string[] = [];
  const harness = new ChatWorkflow({
    db,
    model: createFixtureClient({ decide: decisions, answer: "수당으로 정산합니다 [[e1]]" }),
    tools: { maru: { call: async () => ({ summary: "", documents: [] }), readDocument: async (document) => ({ document, text: excerpt.text }), searchExcerpts: async () => [excerpt] } },
    profiles: { retrieval: {}, policy: DEFAULT_POLICY_PROFILE, answer: { modelAlias: "fixture", promptVersion: ANSWER_PROMPT_VERSION } },
    runMetadata: () => ({ variant: "baseline-v1" }),
    onRunSettled: (id, status) => settled.push(`${id}:${status}`),
  });
  const handle = harness.startRun({ workspaceId: workspace.id, threadId: createThread(db, workspace.id).id, text: "연차 정산?" });
  await handle.done;
  runId = handle.runId;
  expect(settled).toEqual([`${runId}:completed`]);
  recordInteraction(db, runId, "accepted");

  const maruHarness = new ChatWorkflow({
    db,
    model: createFixtureClient({
      decide: [
        { ...base, action: "SEARCH", reasonCode: "MISSING_EVIDENCE", search: { tool: "browse_storage" } },
        { ...base, action: "ANSWER", reasonCode: "ENOUGH_EVIDENCE" },
      ],
      answer: "MARU 비밀 답변",
    }),
    tools: {
      maru: {
        call: async () => ({ summary: JSON.stringify({ storages: [{ name: "공유문서 비밀", storage_id: "secret-storage" }] }), documents: [] }),
        readDocument: async () => { throw new Error("not used"); },
      },
    },
    profiles: { retrieval: {}, policy: DEFAULT_POLICY_PROFILE, answer: { modelAlias: "fixture", promptVersion: ANSWER_PROMPT_VERSION } },
  });
  const maruHandle = maruHarness.startRun({ workspaceId: workspace.id, threadId: createThread(db, workspace.id).id, text: "MARU 목록" });
  await maruHandle.done;
  maruRunId = maruHandle.runId;
});

describe("telemetry", () => {
  it("parses Retry-After dates, seconds and invalid values without timer overflow", () => {
    const now = Date.parse("2026-10-12T00:00:00Z");
    expect(retryAfterMs("90", now)).toBe(90_000);
    expect(retryAfterMs("Mon, 12 Oct 2026 00:01:00 GMT", now)).toBe(60_000);
    expect(retryAfterMs("Sun, 11 Oct 2026 00:00:00 GMT", now)).toBe(0);
    expect(retryAfterMs("invalid", now)).toBe(0);
    expect(retryAfterMs(null, now)).toBe(0);
    expect(retryAfterMs("999999999", now)).toBe(2_147_483_647);
  });

  it("bounds telemetry requests and schedules throttled items after Retry-After", async () => {
    const originalFetch = globalThis.fetch;
    let signal: AbortSignal | undefined;
    const timer = vi.spyOn(globalThis, "setTimeout");
    const exporter = new LangfuseExporter(
      db,
      () => ({ endpoint: "https://collector.test/v1/traces", contentMode: "ops", environment: "test", tenantId: "test", variant: "" }),
      { installId: "inst", appVersion: "3.0.0", os: "darwin" },
      () => undefined,
    );
    try {
      globalThis.fetch = (async (_url, init) => {
        signal = init?.signal as AbortSignal;
        return new Response("busy", { status: 429, headers: { "retry-after": "90" } });
      }) as typeof fetch;
      exporter.score(interactionScore(runId, "corrected"));
      expect((await exporter.flush()).error).toContain("429");
      expect(signal).toBeInstanceOf(AbortSignal);
      expect(timer).toHaveBeenLastCalledWith(expect.any(Function), 90_000);
      expect(db.prepare("SELECT attempts FROM telemetry_outbox WHERE kind = 'score'").get()).toMatchObject({ attempts: 1 });
    } finally {
      globalThis.fetch = (async () => new Response("{}")) as typeof fetch;
      await exporter.stop();
      globalThis.fetch = originalFetch;
      timer.mockRestore();
    }
  });

  it("maps a run to one OTLP trace with step, tool, and generation spans, redacted by default", () => {
    const built = buildRunTrace(db, runId, { userId: "install:test", identityKey: "local-secret", contentMode: "ops", environment: "test", tenantId: "test", resource: { "service.name": "ketchupe" } });
    expect(built).toBeDefined();
    const spans = (built!.payload as { resourceSpans: Array<{ scopeSpans: Array<{ spans: Array<{ name: string; traceId: string; spanId: string; parentSpanId?: string; attributes: Array<{ key: string; value: Record<string, unknown> }> }> }> }> }).resourceSpans[0].scopeSpans[0].spans;
    expect(built!.traceId).toMatch(/^[0-9a-f]{32}$/);
    expect(spans.every((span) => span.traceId === built!.traceId && /^[0-9a-f]{16}$/.test(span.spanId))).toBe(true);
    expect(spans.map((span) => span.name)).toEqual(["agent.run", "policy.step.1", "policy.step.2", "model.policy", "tool.search_documents", "model.policy", "model.answer", "agent.time_to_first_token"]);
    const generation = spans.find((span) => span.name === "model.answer");
    const firstToken = generation?.attributes.find((item) => item.key === "langfuse.observation.completion_start_time")?.value as { stringValue: string };
    const wait = spans.at(-1) as unknown as { startTimeUnixNano: string; endTimeUnixNano: string };
    expect(wait.endTimeUnixNano).toBe(`${Date.parse(firstToken.stringValue) * 1_000_000}`);
    expect(Number(wait.endTimeUnixNano)).toBeGreaterThanOrEqual(Number(wait.startTimeUnixNano));
    const root = spans[0];
    const value = (key: string) => root.attributes.find((item) => item.key === key)?.value;
    expect(value("langfuse.user.id")).toEqual({ stringValue: "install:test" });
    expect(value("langfuse.trace.tags")).toEqual({ arrayValue: { values: [{ stringValue: "baseline-v1" }, { stringValue: "completed" }] } });
    expect(value("langfuse.trace.metadata.variant")).toEqual({ stringValue: "baseline-v1" });
    expect(value("langfuse.trace.metadata.actions")).toEqual({ stringValue: "SEARCH>ANSWER" });
    expect((value("langfuse.observation.input") as { stringValue: string }).stringValue).toMatch(/^hmac-sha256:/);
    expect(JSON.stringify(built!.payload)).not.toContain("연차");
    expect(spans.every((span) => span.attributes.some((item) => item.key === "langfuse.trace.metadata.trajectorySchemaVersion"))).toBe(true);
    expect(spans.find((span) => span.name === "tool.search_documents")?.parentSpanId).toBe(spans[1].spanId);
    expect(built!.scores.map((score) => score.name)).toEqual(["runtime/completed", "runtime/citation_valid", "agent/predicted_success", "runtime/steps", "runtime/searches"]);
  });

  it("includes content only for the service-selected internal mode", () => {
    const built = buildRunTrace(db, runId, { userId: "u", identityKey: "key", contentMode: "internal_full", environment: "test", tenantId: "test", resource: {} });
    expect(JSON.stringify(built!.payload)).toContain("연차 정산?");
    expect(JSON.stringify(built!.payload)).toContain("미사용 연차는 수당으로 정산한다.");
    expect(JSON.stringify(built!.payload)).toContain("tool.search_documents");
  });

  it("never exports MARU content, even in internal mode", () => {
    const built = buildRunTrace(db, maruRunId, { userId: "u", identityKey: "key", contentMode: "internal_full", environment: "test", tenantId: "test", resource: {} });
    const payload = JSON.stringify(built!.payload);
    expect(payload).toContain("[TOOL_RESULT_OMITTED]");
    expect(payload).toContain("browse_storage");
    expect(payload).not.toContain("공유문서 비밀");
    expect(payload).not.toContain("MARU 비밀 답변");
    expect(payload).not.toContain("secret-storage");
  });

  it("turns interactions into scores on the same trace id", () => {
    expect(interactionScore(runId, "accepted")).toMatchObject({ traceId: traceIdFor(runId), name: "user/user_feedback", value: 1, dataType: "BOOLEAN" });
    expect(interactionScore(runId, "corrected").value).toBe(0);
  });

  it("assigns variants deterministically and honours overrides", () => {
    const names = Object.keys(POLICY_VARIANTS);
    expect(assignVariant("install-a")).toBe(assignVariant("install-a"));
    expect(names).toContain(assignVariant("install-a"));
    expect(assignVariant("install-a", "adaptive-v1")).toBe("adaptive-v1");
    expect(assignVariant("install-a", "nope")).toBe(assignVariant("install-a"));
  });

  it("posts traces and evaluator spans to the single OTLP gateway", async () => {
    const calls: Array<{ url: string; headers: Record<string, string>; body: string }> = [];
    const originalFetch = globalThis.fetch;
    globalThis.fetch = (async (url: string | URL, init?: RequestInit) => {
      calls.push({ url: String(url), headers: init?.headers as Record<string, string>, body: String(init?.body) });
      return new Response("{}", { status: 200 });
    }) as typeof fetch;
    try {
      const exporter = new LangfuseExporter(db, () => ({ endpoint: "https://collector.test/v1/traces", token: "public-ingest", contentMode: "ops", environment: "test", tenantId: "test", variant: "" }), { installId: "inst", appVersion: "3.0.0", os: "darwin" });
      exporter.exportRun(db, runId);
      exporter.score(interactionScore(runId, "accepted"));
      const result = await exporter.flush();
      expect(result).toEqual({ traces: 1, scores: 6 });
      expect(calls.every((call) => call.url === "https://collector.test/v1/traces")).toBe(true);
      expect(calls[0].headers.Authorization).toBe("Bearer public-ingest");
      expect(calls[0].headers["x-langfuse-ingestion-version"]).toBe("4");
      expect(calls).toHaveLength(7);
      expect(exporter.userId()).toMatch(/^install:hmac-sha256:/);
      expect(exporter.userId()).not.toBe("install:inst");
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it("keeps failed telemetry in SQLite and retries it", async () => {
    const originalFetch = globalThis.fetch;
    let unavailable = true;
    globalThis.fetch = (async () => unavailable ? new Response("down", { status: 503 }) : new Response("{}", { status: 200 })) as typeof fetch;
    try {
      const exporter = new LangfuseExporter(
        db,
        () => ({ endpoint: "https://collector.test/v1/traces", contentMode: "ops", environment: "test", tenantId: "test", variant: "" }),
        { installId: "inst", appVersion: "3.0.0", os: "darwin" },
        () => undefined,
      );
      exporter.score(interactionScore(runId, "retried"));
      expect((await exporter.flush()).error).toContain("503");
      expect((db.prepare("SELECT COUNT(*) AS count FROM telemetry_outbox WHERE kind = 'score'").get() as { count: number }).count).toBe(1);

      unavailable = false;
      const restarted = new LangfuseExporter(
        db,
        () => ({ endpoint: "https://collector.test/v1/traces", contentMode: "ops", environment: "test", tenantId: "test", variant: "" }),
        { installId: "inst", appVersion: "3.0.0", os: "darwin" },
        () => undefined,
      );
      expect(await restarted.flush()).toEqual({ traces: 0, scores: 1, error: undefined });
      await exporter.flush(); // clears the first instance's scheduled retry
      expect((db.prepare("SELECT COUNT(*) AS count FROM telemetry_outbox WHERE kind = 'score'").get() as { count: number }).count).toBe(0);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it("does nothing when disabled", async () => {
    const exporter = new LangfuseExporter(db, () => ({ endpoint: "", contentMode: "ops", environment: "test", tenantId: "test", variant: "" }), { installId: "i", appVersion: "0", os: "darwin" });
    exporter.exportRun(db, runId);
    expect(await exporter.flush()).toEqual({ traces: 0, scores: 0 });
  });
});


it("does not export a mixed request after a local-only executor or raw handoff reasons in ops mode", () => {
  const workspace = ensureWorkspace(db);
  const id = createRun(db, { threadId: createThread(db, workspace.id).id, goal: "switch", kind: "agent", retrievalProfile: "test", policyProfile: "test", answerProfile: "test" });
  const trace = new TraceWriter(db, id);
  trace.record("run.started", "input", {});
  const transition = structuredClone(readTrace(db, runId).find((event) => event.type === "policy.decided")!.payload.transition) as { decision: PolicyDecision };
  transition.decision = { ...base, action: "HANDOFF", reasonCode: "MISSING_EVIDENCE", handoff: { workflow: "rag", reason: "Private reason user@example.com" } };
  trace.record("policy.decided", "policy", { transition });
  trace.record("run.failed", "runtime", { code: "CANCELLED", message: "old executor cancelled for handoff" });
  setRunStatus(db, id, "completed");
  const options = { userId: "test", identityKey: "key", contentMode: "ops" as const, environment: "test", tenantId: "test", resource: {} };
  const built = buildRunTrace(db, id, options)!;
  expect(JSON.stringify(built.payload)).not.toContain("user@example.com");
  expect(JSON.stringify(built.payload)).not.toContain("old executor cancelled");
  trace.record("run.started", "runtime", { localOnly: true });
  expect(buildRunTrace(db, id, options)).toBeUndefined();
});
