import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { createModels, fauxAssistantMessage, fauxProvider, fauxToolCall } from "@earendil-works/pi-ai";
import {
  createRegistry,
  defineExtension,
  Harness,
  MemoryStorage,
  type Conversation,
  type LiveState,
  type TaskId,
} from "@earendil-works/pi-durable";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { defineApprovalFormAdapter } from "./contracts.js";
import { ApprovalAnswer, createApprovalTool } from "./runner.js";
import { ApprovalFormRegistry } from "./registry.js";
import type { ApprovalBrowser } from "./session.js";

const context = BACKGROUND_CONTEXT;
const env: NodeJS.ProcessEnv = {
  KCG_BASE_URL: "https://kcg.kct.co.kr",
  KCG_CDP_URL: "http://127.0.0.1:19222",
};

type BrowserState = {
  loggedIn: boolean;
  loginPage: boolean;
  editorOpen: boolean;
  url: string;
};

class FakePage implements ApprovalBrowser {
  constructor(private readonly state: BrowserState) {}

  async currentUrl(): Promise<string> {
    return this.state.url;
  }

  async navigate(url: string): Promise<void> {
    this.state.url = url;
    this.state.loginPage = url.includes("/login/");
    if (url.includes("/ekp/scr/app/eapp/eapMain") && !this.state.loggedIn) {
      this.state.url = "https://kcg.kct.co.kr/ekp/view/login/userLogin";
      this.state.loginPage = true;
    }
  }

  async evaluate<T = unknown>(expression: string): Promise<T> {
    if (expression.includes("const loginForm =")) return this.state.loggedIn as T;
    if (expression.includes("#eapDocReg_regForm")) return this.state.editorOpen as T;
    if (expression.includes(".popnoti_lyr")) return { dismissed: 0, remaining: 0 } as T;
    if (expression.includes("const link = document.querySelector(\"a.btn_logout\")")) {
      if (!this.state.loggedIn) return false as T;
      this.state.loggedIn = false;
      this.state.loginPage = true;
      return true as T;
    }
    return true as T;
  }

  async click(): Promise<void> {}
  async fill(): Promise<void> {}
  async setFiles(): Promise<void> {}

  async waitFor(expression: string): Promise<void> {
    if (expression.includes('document.querySelector("#userId") && !!document.querySelector("#btnLogin")')) {
      if (!this.state.loginPage) throw new Error("not on login page");
      return;
    }
    if (expression.includes("#eapDocReg_regForm")) {
      if (!this.state.editorOpen) throw new Error("editor not open");
    }
  }

  close(): void {}
}

async function waitFor<T>(read: () => T | undefined, timeoutMs = 5_000): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const value = read();
    if (value !== undefined) return value;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  throw new Error("Timed out waiting for Harness state");
}

function watching(root: Conversation) {
  let watch: Awaited<ReturnType<Conversation["watch"]>> | undefined;
  return {
    async start() {
      watch = await root.watch(context);
      watch.start(async () => undefined);
    },
    slot() {
      const live = watch?.value.docs["pi.live"] as LiveState | undefined;
      return live?.tools?.find((tool) => tool.name === "groupware_approval");
    },
    async stop() {
      await watch?.stop();
    },
  };
}

type WaitingDetails = {
  code: string;
  signalKey: string;
  fields: { key: string; confirm?: string }[];
};

describe("Groupware approval durable runner", () => {
  it("parks for manual login, line selection, and final review, then submits and logs out", async () => {
    const state: BrowserState = { loggedIn: false, loginPage: false, editorOpen: false, url: "edge://newtab/" };
    const calls: string[] = [];
    let lineReady = false;
    const adapter = defineApprovalFormAdapter({
      kind: "test_draft",
      title: "테스트 양식",
      formName: "테스트양식",
      inputSchema: z.object({ title: z.string().min(1) }),
      async prepare(input) {
        calls.push("prepare");
        return {
          kind: "test_draft",
          formName: "테스트양식",
          title: input.title,
          bodyHtml: "<p>본문</p>",
          attachments: [],
          approvalLine: { policy: "manual" },
        };
      },
      async selectForm() {
        calls.push("selectForm");
        state.editorOpen = true;
      },
      async fill() {
        calls.push("fill");
      },
      async ensureApprovalLine() {
        calls.push("ensureApprovalLine");
        return lineReady ? "ready" : "manual_required";
      },
      async submit() {
        calls.push("submit");
      },
      async verifySubmitted() {
        calls.push("verifySubmitted");
        state.editorOpen = false;
        state.url = "https://kcg.kct.co.kr/ekp/main/home/homGwMain";
        return { documentNo: "TEST-DOC-001" };
      },
    });

    const faux = fauxProvider({ provider: "faux", models: [{ id: "faux-model" }] });
    const models = createModels();
    models.setProvider(faux.provider);
    const tool = createApprovalTool({
      forms: new ApprovalFormRegistry([adapter]),
      env,
      openPage: async () => new FakePage(state),
    });
    const registry = createRegistry();
    registry.install(defineExtension({ name: "groupware-approval", tools: [tool] }));
    const harness = await Harness.open(new MemoryStorage(), { models, registry }, context);
    const root = await harness.root(context, {
      agent: { model: { provider: faux.provider.id, modelId: faux.getModel().id }, tools: [tool] },
    });
    faux.setResponses([
      fauxAssistantMessage([fauxToolCall("groupware_approval", {
        kind: "test_draft",
        input: { title: "테스트 기안" },
      }, { id: "approval-call" })], { stopReason: "toolUse" }),
      fauxAssistantMessage("전자결재 결과를 확인했습니다."),
    ]);

    const watcher = watching(root);
    await watcher.start();
    try {
      const submission = await root.submit({ type: "input", content: "기안 올려줘" }, context);

      const loginWait = await waitFor(() => {
        const slot = watcher.slot();
        const details = slot?.details as unknown as WaitingDetails | undefined;
        return slot?.status === "sleeping" && details?.code === "LOGIN_REQUIRED" ? { slot, details } : undefined;
      });
      expect(state.loginPage).toBe(true);
      state.loggedIn = true;
      expect(await harness.signal(loginWait.slot.taskId as TaskId, ApprovalAnswer, loginWait.details.signalKey, {
        code: "LOGIN_REQUIRED",
        values: { loginConfirmed: "확인" },
      }, context)).toBe("delivered");

      const lineWait = await waitFor(() => {
        const slot = watcher.slot();
        const details = slot?.details as unknown as WaitingDetails | undefined;
        return slot?.status === "sleeping" && details?.code === "APPROVAL_LINE_REQUIRED" ? { slot, details } : undefined;
      });
      expect(calls).toEqual(["prepare", "selectForm", "fill", "ensureApprovalLine"]);
      lineReady = true;
      expect(await harness.signal(lineWait.slot.taskId as TaskId, ApprovalAnswer, lineWait.details.signalKey, {
        code: "APPROVAL_LINE_REQUIRED",
        values: { lineConfirmed: "확인" },
      }, context)).toBe("delivered");

      const reviewWait = await waitFor(() => {
        const slot = watcher.slot();
        const details = slot?.details as unknown as WaitingDetails | undefined;
        return slot?.status === "sleeping" && details?.code === "REVIEW" ? { slot, details } : undefined;
      });
      expect(calls).toEqual(["prepare", "selectForm", "fill", "ensureApprovalLine", "ensureApprovalLine"]);
      expect(await harness.signal(reviewWait.slot.taskId as TaskId, ApprovalAnswer, reviewWait.details.signalKey, {
        code: "REVIEW",
        values: { review: "확인" },
      }, context)).toBe("delivered");

      const settled = await submission.wait(context);
      expect(settled).toMatchObject({ status: "done" });
      expect(calls).toEqual([
        "prepare", "selectForm", "fill", "ensureApprovalLine", "ensureApprovalLine", "submit", "verifySubmitted",
      ]);
      expect(state.loggedIn).toBe(false);
    } finally {
      await watcher.stop();
      await harness.close(context);
    }
  });

  it("rejects a signal value that does not match the pending question", async () => {
    const state: BrowserState = { loggedIn: false, loginPage: false, editorOpen: false, url: "edge://newtab/" };
    const calls: string[] = [];
    const adapter = defineApprovalFormAdapter({
      kind: "test_draft",
      title: "테스트",
      formName: "테스트",
      inputSchema: z.object({ title: z.string().min(1) }),
      async prepare(input) {
        calls.push("prepare");
        return { kind: "test_draft", formName: "테스트", title: input.title, bodyHtml: "<p>본문</p>", attachments: [], approvalLine: { policy: "manual" } };
      },
      async selectForm() { calls.push("selectForm"); state.editorOpen = true; },
      async fill() { calls.push("fill"); },
      async ensureApprovalLine() { calls.push("ensureApprovalLine"); return "ready"; },
      async submit() { calls.push("submit"); },
      async verifySubmitted() { calls.push("verifySubmitted"); return {}; },
    });
    const faux = fauxProvider({ provider: "faux", models: [{ id: "faux-model" }] });
    const models = createModels();
    models.setProvider(faux.provider);
    const tool = createApprovalTool({
      forms: new ApprovalFormRegistry([adapter]),
      env,
      openPage: async () => new FakePage(state),
    });
    const registry = createRegistry();
    registry.install(defineExtension({ name: "groupware-approval", tools: [tool] }));
    const harness = await Harness.open(new MemoryStorage(), { models, registry }, context);
    const root = await harness.root(context, {
      agent: { model: { provider: faux.provider.id, modelId: faux.getModel().id }, tools: [tool] },
    });
    faux.setResponses([
      fauxAssistantMessage([fauxToolCall("groupware_approval", {
        kind: "test_draft",
        input: { title: "테스트" },
      }, { id: "approval-call" })], { stopReason: "toolUse" }),
      fauxAssistantMessage("실패를 확인했습니다."),
    ]);
    const watcher = watching(root);
    await watcher.start();
    try {
      const submission = await root.submit({ type: "input", content: "기안 올려줘" }, context);
      const loginWait = await waitFor(() => {
        const slot = watcher.slot();
        const details = slot?.details as unknown as WaitingDetails | undefined;
        return slot?.status === "sleeping" && details?.code === "LOGIN_REQUIRED" ? { slot, details } : undefined;
      });
      expect(await harness.signal(loginWait.slot.taskId as TaskId, ApprovalAnswer, loginWait.details.signalKey, {
        code: "LOGIN_REQUIRED",
        values: { loginConfirmed: "아니요" },
      }, context)).toBe("delivered");
      const settled = await submission.wait(context);
      expect(settled).toMatchObject({ status: "done" });
      expect(calls).toEqual(["prepare"]);
    } finally {
      await watcher.stop();
      await harness.close(context);
    }
  });
});
