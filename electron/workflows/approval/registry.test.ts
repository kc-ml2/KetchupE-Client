import { describe, expect, it } from "vitest";
import { z } from "zod";
import { probeGroupwareCdp, readGroupwareConfig } from "../../integrations/groupware.js";
import { groupwareApprovalWorkflow } from "./definition.js";
import { ApprovalError, defineApprovalFormAdapter, type ApprovalDraft } from "./contracts.js";
import { ApprovalFormRegistry } from "./registry.js";
import { WorkflowRegistry } from "../registry.js";

describe("Groupware configuration", () => {
  it("defaults to the fixed KCG origin and accepts an optional loopback CDP endpoint", () => {
    expect(readGroupwareConfig({})).toEqual({
      ok: true,
      config: { baseUrl: "https://kcg.kct.co.kr" },
    });
    expect(readGroupwareConfig({ KCG_CDP_URL: "http://127.0.0.1:19222" })).toEqual({
      ok: true,
      config: { baseUrl: "https://kcg.kct.co.kr", cdpUrl: "http://127.0.0.1:19222" },
    });
  });

  it("rejects other hosts, cleartext URLs, credentials, paths, and non-loopback CDP", () => {
    expect(readGroupwareConfig({ KCG_BASE_URL: "https://evil.example" }).ok).toBe(false);
    expect(readGroupwareConfig({ KCG_BASE_URL: "http://kcg.kct.co.kr" }).ok).toBe(false);
    expect(readGroupwareConfig({ KCG_BASE_URL: "https://user:secret@kcg.kct.co.kr" }).ok).toBe(false);
    expect(readGroupwareConfig({ KCG_CDP_URL: "http://192.168.0.10:19222" }).ok).toBe(false);
    expect(readGroupwareConfig({ KCG_CDP_URL: "http://127.0.0.1:19222/json" }).ok).toBe(false);
  });

  it("probes CDP without leaking response bodies", async () => {
    const ok = await probeGroupwareCdp("http://127.0.0.1:19222", async () => new Response(
      JSON.stringify({ Browser: "Edg/159.0.0.0" }),
      { status: 200, headers: { "content-type": "application/json" } },
    ));
    expect(ok).toEqual({ ok: true, browser: "Edg/159.0.0.0" });

    const unreachable = await probeGroupwareCdp("http://127.0.0.1:19222", async () => {
      throw new Error("secret");
    });
    expect(unreachable).toEqual({ ok: false, reason: "unreachable" });
  });
});

describe("Groupware workflow preflight", () => {
  it("declares only the groupware integration", () => {
    expect(groupwareApprovalWorkflow.requiredIntegrations).toEqual(["groupware"]);
  });

  it("blocks before the runner on invalid groupware configuration", async () => {
    const registry = new WorkflowRegistry([groupwareApprovalWorkflow]);
    let called = false;
    const result = await registry.enter("groupware_approval", { KCG_BASE_URL: "https://evil.example" }, () => {
      called = true;
      return "should-not-run";
    });
    expect(called).toBe(false);
    expect(result).toMatchObject({ status: "blocked", workflowId: "groupware_approval" });
    if (result.status !== "blocked") return;
    expect(result.issues[0]).toMatchObject({ code: "invalid_env", integration: "groupware", variables: ["KCG_BASE_URL"] });
  });
});

const draft: ApprovalDraft = {
  kind: "general_draft",
  formName: "기안지",
  title: "테스트 제목",
  bodyHtml: "<p>본문</p>",
  attachments: [],
  approvalLine: { policy: "manual" },
};

function adapter() {
  return defineApprovalFormAdapter({
    kind: "general_draft",
    title: "일반 기안지",
    formName: "기안지",
    inputSchema: z.object({ title: z.string().min(1) }),
    async prepare(input) {
      return { ...draft, title: input.title };
    },
    async selectForm() {},
    async fill() {},
    async ensureApprovalLine() { return "manual_required"; },
    async submit() {},
    async verifySubmitted() { return {}; },
  });
}

describe("ApprovalFormRegistry", () => {
  it("validates adapter input and returns the prepared draft", async () => {
    const registry = new ApprovalFormRegistry([adapter()]);
    expect(registry.kinds()).toEqual(["general_draft"]);
    await expect(registry.get("general_draft").prepare({ title: "기안 제목" }, { env: {} }))
      .resolves.toMatchObject({ kind: "general_draft", formName: "기안지", title: "기안 제목" });
  });

  it("rejects unknown kinds and invalid input with structured approval errors", async () => {
    const registry = new ApprovalFormRegistry([adapter()]);
    expect(() => registry.get("missing")).toThrow(ApprovalError);
    await expect(registry.get("general_draft").prepare({ title: "" }, { env: {} }))
      .rejects.toMatchObject({ code: "APPROVAL_INPUT_INVALID" });
  });

  it("rejects duplicate and malformed adapters", () => {
    const registry = new ApprovalFormRegistry([adapter()]);
    expect(() => registry.register(adapter())).toThrow("중복 전자결재 양식");
    expect(() => registry.register({ ...adapter(), kind: "Bad-Kind" })).toThrow("전자결재 양식 ID");
  });
});
