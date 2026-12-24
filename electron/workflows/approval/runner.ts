import type { JsonValue } from "@earendil-works/chord/json";
import { defineSignal, defineTool } from "@earendil-works/pi-durable";
import { map, obj, str, unknown } from "@earendil-works/pi-schema";
import { ZodError } from "zod";
import { GroupwareCdpPage, CdpError } from "../../integrations/cdp.js";
import { readGroupwareConfig } from "../../integrations/groupware.js";
import { businessWorkflows, type WorkflowRegistry } from "../index.js";
import {
  ApprovalError,
  type ApprovalDraft,
  type ApprovalFormAdapter,
  type ApprovalSubmitted,
} from "./contracts.js";
import type { ApprovalFormRegistry } from "./registry.js";
import {
  dismissNoticePopups,
  isLoggedIn,
  logoutGroupware,
  openApprovalHome,
  openLoginPage,
  type ApprovalBrowser,
  type ApprovalPageOpener,
} from "./session.js";

export const ApprovalAnswer = defineSignal({
  name: "ketchupe.groupware-approval.answer",
  version: 1,
  schema: obj({ code: str(), values: map(unknown()) }),
});

type ApprovalStage = "start" | "login_wait" | "line_check" | "line_wait" | "review_wait" | "submit";

type ApprovalCheckpoint = {
  stage: ApprovalStage;
  waitSequence: number;
  pendingSignalKey?: string;
  pendingCode?: string;
  pendingKeys?: string[];
  draft?: ApprovalDraft;
};

type ApprovalQuestionField = {
  key: string;
  label: string;
  type: "confirm";
  confirm: string;
};

export type ApprovalRunnerOptions = {
  forms: ApprovalFormRegistry;
  env?: NodeJS.ProcessEnv;
  cdpUrl?: string;
  workflows?: WorkflowRegistry;
  openPage?: ApprovalPageOpener;
};

const parameters = obj({
  kind: str({ pattern: "^[a-z][a-z0-9_]*$" }),
  input: unknown(),
});

let activeApprovalTaskId: number | undefined;

const CONFIRM_VALUE = "확인";

export function createApprovalTool(options: ApprovalRunnerOptions) {
  const workflows = options.workflows ?? businessWorkflows;
  const env = options.env ?? process.env;
  const openPage: ApprovalPageOpener = options.openPage ?? ((cdpUrl, baseUrl) => GroupwareCdpPage.attach(cdpUrl, baseUrl));

  return defineTool<typeof parameters, JsonValue, ApprovalCheckpoint>({
    name: "groupware_approval",
    description: "그룹웨어 전자결재에 기안을 작성하고 사람의 검토·승인 후 상신합니다. kind로 양식을 고르고 양식별 input을 전달하세요. 로그인은 Edge 창에서 사람이 직접 입력합니다.",
    parameters,
    replay: "unsafe",
    executionMode: "sequential",
    async execute(args, api, context) {
      let currentStep = "preflight";
      let acquired = false;
      let parked = false;

      const details = async (value: JsonValue) => {
        await api.details(value, context);
      };

      const fail = async (code: string, message: string, step = currentStep, retryable = false) => {
        const value = {
          workflow: "groupware_approval",
          status: "failed",
          step,
          error: { code, message, retryable },
        } as unknown as JsonValue;
        await details(value);
        api.diagnostic({ severity: "error", code, message: `${message} 자동 재시도하지 않고 종료합니다.` });
        return { isError: true as const, output: [{ type: "text" as const, text: `${code}: ${message}` }], details: value };
      };

      const entered = await workflows.enter("groupware_approval", env, async () => {
        if (activeApprovalTaskId !== undefined && activeApprovalTaskId !== api.taskId) {
          return await fail("APPROVAL_BUSY", "다른 전자결재 작업이 진행 중입니다. 먼저 진행 중인 작업을 완료하거나 중단해 주세요.");
        }
        if (activeApprovalTaskId === undefined) activeApprovalTaskId = api.taskId;
        acquired = true;

        const configResult = readGroupwareConfig(env);
        if (!configResult.ok) {
          return await fail("GROUPWARE_UNAVAILABLE", configResult.issues.map((issue) => issue.message).join(" "));
        }
        const config = configResult.config;
        const baseUrl = config.baseUrl;
        const cdpUrl = options.cdpUrl ?? config.cdpUrl;

        let adapter: ApprovalFormAdapter;
        try {
          adapter = options.forms.get(args.kind);
        } catch (error) {
          if (error instanceof ApprovalError) return await fail(error.code, error.message);
          throw error;
        }

        const state: ApprovalCheckpoint = api.checkpoint
          ? { ...api.checkpoint }
          : { stage: "start", waitSequence: 0 };

        let browser: ApprovalBrowser | undefined;
        const closeConnection = () => {
          if (!browser) return;
          try {
            browser.close();
          } catch {
            // best-effort connection cleanup
          }
          browser = undefined;
        };

        const openBrowser = async (): Promise<ApprovalBrowser> => {
          if (browser) return browser;
          if (!cdpUrl) {
            throw new ApprovalError("GROUPWARE_UNAVAILABLE", "KCG_CDP_URL이 설정되지 않았습니다. Edge 디버깅 주소를 설정해 주세요.");
          }
          browser = await openPage(cdpUrl, baseUrl);
          return browser;
        };

        const cleanupSession = async (allowOpen: boolean): Promise<{ loggedOut: boolean }> => {
          let loggedOut = false;
          if (!browser && allowOpen && cdpUrl) {
            try {
              await openBrowser();
            } catch {
              // nothing to clean up when Edge cannot be reached
            }
          }
          if (browser) {
            try {
              loggedOut = await logoutGroupware(browser, baseUrl);
            } catch {
              loggedOut = false;
            } finally {
              closeConnection();
            }
          }
          return { loggedOut };
        };

        const progress = async (step: string) => {
          currentStep = step;
          await details({ workflow: "groupware_approval", status: "running", step } as unknown as JsonValue);
        };

        const park = async (
          code: string,
          question: string,
          fields: ApprovalQuestionField[],
          step: string,
          notes: string[] = [],
        ) => {
          const waitSequence = state.waitSequence + 1;
          const signalKey = `${code.toLowerCase().replaceAll("_", "-")}-${waitSequence}`;
          const value = {
            workflow: "groupware_approval",
            status: "needs_input",
            step,
            code,
            question,
            fields,
            notes,
            taskId: api.taskId,
            callId: api.callId,
            signalKey,
          } as unknown as JsonValue;
          await details(value);
          parked = true;
          state.waitSequence = waitSequence;
          state.pendingSignalKey = signalKey;
          state.pendingCode = code;
          state.pendingKeys = fields.map((field) => field.key);
          return {
            kind: "sleep" as const,
            checkpoint: state,
            signals: [ApprovalAnswer.key(signalKey)],
          };
        };

        const handleWorkflow = async () => {
          // Validate a resumed response before touching the browser.
          if (api.wake) {
            if (api.wake.reason !== "signal" || !state.pendingSignalKey || !state.pendingCode) {
              return await fail("APPROVAL_WAKE_INVALID", "워크플로 재개 정보가 올바르지 않습니다.");
            }
            const received = await api.readSignal(ApprovalAnswer, state.pendingSignalKey, context);
            if (received?.kind !== "value" || received.value.code !== state.pendingCode) {
              return await fail("APPROVAL_SIGNAL_INVALID", "만료되었거나 현재 질문과 다른 응답입니다.");
            }
            const values = received.value.values;
            const keys = Object.keys(values);
            if (keys.length === 1 && values.cancelWorkflow === true) {
              const cleanup = await cleanupSession(true);
              const step = state.pendingCode === "REVIEW" ? "review" : state.pendingCode === "APPROVAL_LINE_REQUIRED" ? "line" : "login";
              const value = {
                workflow: "groupware_approval",
                status: "cancelled",
                step,
                cleanup,
              } as unknown as JsonValue;
              await details(value);
              state.pendingSignalKey = undefined;
              state.pendingCode = undefined;
              state.pendingKeys = undefined;
              return {
                isError: true as const,
                output: [{ type: "text" as const, text: "사용자 요청으로 전자결재 작업을 중단했습니다. 상신하지 않았습니다." }],
                details: value,
              };
            }
            const expectedKeys = state.pendingKeys ?? [];
            const valid = keys.length === expectedKeys.length &&
              expectedKeys.every((key) => keys.includes(key) && values[key] === CONFIRM_VALUE);
            if (!valid) return await fail("APPROVAL_SIGNAL_INVALID", "현재 질문에 해당하는 확인 값만 전달해 주세요.");
            if (state.pendingCode === "LOGIN_REQUIRED") state.stage = "start";
            else if (state.pendingCode === "APPROVAL_LINE_REQUIRED") state.stage = "line_check";
            else if (state.pendingCode === "REVIEW") state.stage = "submit";
            else return await fail("APPROVAL_WAKE_INVALID", "워크플로 재개 코드가 올바르지 않습니다.");
            state.pendingSignalKey = undefined;
            state.pendingCode = undefined;
            state.pendingKeys = undefined;
          }

          if (!state.draft) {
            try {
              state.draft = await adapter.prepare(args.input, { env });
            } catch (error) {
              if (error instanceof ApprovalError) return await fail(error.code, error.message, "prepare");
              if (error instanceof ZodError) return await fail("APPROVAL_INPUT_INVALID", "전자결재 요청 값이 올바르지 않습니다.", "prepare");
              throw error;
            }
          }
          const draft = state.draft;
          if (!draft) return await fail("APPROVAL_STATE_INVALID", "전자결재 초안이 없습니다. 처음부터 다시 요청해 주세요.");

          const ensureEditorOpen = async (page: ApprovalBrowser) => {
            const open = await page.evaluate<boolean>(`(() => {
              const form = document.querySelector("#eapDocReg_regForm");
              return !!form && !!(form.offsetWidth || form.offsetHeight || form.getClientRects().length);
            })()`);
            if (!open) {
              throw new ApprovalError("APPROVAL_STATE_LOST", "기안지 작성 화면이 닫혀 있어 이어서 진행할 수 없습니다. 처음부터 다시 요청해 주세요.");
            }
          };

          if (state.stage === "start") {
            await progress("connect");
            const page = await openBrowser();
            await progress("login");
            await openApprovalHome(page, baseUrl);
            if (!(await isLoggedIn(page))) {
              await openLoginPage(page, baseUrl);
              return await park(
                "LOGIN_REQUIRED",
                "그룹웨어 로그인이 필요합니다. Edge 창에서 아이디·비밀번호를 직접 입력해 로그인한 뒤 확인을 눌러주세요.",
                [{ key: "loginConfirmed", label: "Edge에서 로그인 완료", type: "confirm", confirm: CONFIRM_VALUE }],
                "login",
                ["비밀번호는 케찹이가 저장하거나 입력하지 않습니다."],
              );
            }
            await progress("popup");
            await dismissNoticePopups(page);
            await progress("form");
            await adapter.selectForm(page, { env });
            await progress("fill");
            await adapter.fill(page, draft, { env });
            state.stage = "line_check";
          }

          if (state.stage === "line_check") {
            const page = await openBrowser();
            await ensureEditorOpen(page);
            await progress("line");
            const line = await adapter.ensureApprovalLine(page, draft);
            if (line === "manual_required") {
              return await park(
                "APPROVAL_LINE_REQUIRED",
                "결재선이 지정되지 않았습니다. Edge 창에서 결재선을 지정한 뒤 확인을 눌러주세요.",
                [{ key: "lineConfirmed", label: "결재선 지정 완료", type: "confirm", confirm: CONFIRM_VALUE }],
                "line",
                ["결재선은 반드시 Edge 화면에서 직접 지정합니다."],
              );
            }
            state.stage = "review_wait";
          }

          if (state.stage === "review_wait") {
            await progress("review");
            const summary = [
              `${draft.formName} 상신 전 확인`,
              `제목: ${draft.title}`,
              ...(draft.attachments.length ? [`첨부파일 ${draft.attachments.length}개`] : []),
            ].join("\n");
            return await park(
              "REVIEW",
              summary,
              [{ key: "review", label: "결재상신", type: "confirm", confirm: CONFIRM_VALUE }],
              "review",
              ["Edge 화면에서 제목·본문·결재선을 한 번 더 확인해 주세요.", "상신 후 작업을 마치면 그룹웨어에서 로그아웃합니다."],
            );
          }

          if (state.stage === "submit") {
            await progress("submit");
            const page = await openBrowser();
            await ensureEditorOpen(page);
            await adapter.submit(page);
            const submitted: ApprovalSubmitted = await adapter.verifySubmitted(page);
            await progress("cleanup");
            const cleanup = await cleanupSession(false);
            const value = {
              workflow: "groupware_approval",
              status: "completed",
              step: "submit",
              kind: draft.kind,
              formName: draft.formName,
              title: draft.title,
              attachments: draft.attachments.length,
              submitted,
              cleanup,
            } as unknown as JsonValue;
            await details(value);
            const documentNo = submitted.documentNo ?? submitted.receiptNo;
            return {
              output: [{
                type: "text" as const,
                text: `${draft.formName} 결재상신을 마쳤습니다.\n제목: ${draft.title}${documentNo ? `\n문서번호: ${documentNo}` : ""}`,
              }],
              details: value,
            };
          }

          return await fail("APPROVAL_STATE_INVALID", "전자결재 단계 상태가 올바르지 않습니다.");
        };

        try {
          return await handleWorkflow();
        } catch (error) {
          if (error instanceof ApprovalError) return await fail(error.code, error.message);
          if (error instanceof CdpError) return await fail("GROUPWARE_UNAVAILABLE", "그룹웨어 Edge 연결 또는 페이지 상태를 확인하지 못했습니다.");
          return await fail("GROUPWARE_APPROVAL_FAILED", "전자결재 작업을 완료하지 못했습니다.");
        } finally {
          if (!parked) await cleanupSession(false);
          else closeConnection();
        }
      });

      try {
        if (entered.status === "blocked") {
          const message = entered.issues.map((issue) => issue.message).join(" ");
          const value = {
            workflow: "groupware_approval",
            status: "blocked",
            step: "preflight",
            issues: entered.issues.map((issue) => ({
              code: issue.code,
              message: issue.message,
              ...(issue.integration ? { integration: issue.integration } : {}),
              ...(issue.variables ? { variables: [...issue.variables] } : {}),
            })),
          } as unknown as JsonValue;
          await details(value);
          api.diagnostic({ severity: "error", code: "WORKFLOW_PREFLIGHT_BLOCKED", message });
          return { isError: true, output: [{ type: "text" as const, text: message }], details: value };
        }
        return entered.value;
      } finally {
        if (acquired && !parked && activeApprovalTaskId === api.taskId) activeApprovalTaskId = undefined;
      }
    },
  });
}
