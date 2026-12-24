import { financeStorage } from "../../financeStorage.js";
import type { JsonValue } from "@earendil-works/chord/json";
import { defineSignal, defineTool } from "@earendil-works/pi-durable";
import { map, obj, str, unknown } from "@earendil-works/pi-schema";
import ExcelJS from "exceljs";
import { ZodError } from "zod";
import { CaperError } from "../../integrations/caper.js";
import { BusinessCalendarError, isoDate, isBusinessDay, nextBusinessDay, previousBusinessDay } from "./dates.js";
import { restoreCaperCashStatus, snapshotCaperCashStatus, type CaperCashStatusSnapshot } from "./caperCashStatus.js";
import { businessWorkflows, type WorkflowRegistry } from "../index.js";
import {
  DailyCashSourceError,
  workbookEvidenceSchema,
  type DailyCashEvidenceSource,
  type DailyCashQuestionField,
} from "./production.js";
import { analyzeDailyCash } from "./engine.js";
import { resolveWeeklyRates } from "./rates.js";
import { cashAccountOptions } from "./report.js";
import { cashDebug } from "./debug.js";
import { inspectExcel, saveExcel, type SaveTarget } from "./publish.js";
import { dailyCashResultJsonSchema, ratesSchema } from "./result.js";

export const DailyCashAnswer = defineSignal({
  name: "ketchupe.daily-cash.answer",
  version: 1,
  schema: obj({ code: str(), values: map(unknown()) }),
});

export type { DailyCashEvidenceSource } from "./production.js";

export type DailyCashRunnerOptions = {
  source: DailyCashEvidenceSource;
  saveExcel?: boolean;
  debugDirectory?: string;
  env?: NodeJS.ProcessEnv;
  workflows?: WorkflowRegistry;
};

type DailyCashToolCheckpoint = {
  answers: Record<string, JsonValue>;
  waitSequence: number;
  pendingSignalKey?: string;
  pendingCode?: string;
  pendingKeys?: string[];
  approvedTarget?: SaveTarget;
  reviewHash?: string;
};

const parameters = obj({
  workDate: str({ pattern: "^\\d{4}-\\d{2}-\\d{2}$" }),
});

function stepForCode(code: string): string {
  if (code.startsWith("FX_")) return "rates";
  if (code === "REVIEW") return "review";
  if (["ACCOUNT_BINDING", "UNEXPLAINED_FLOW", "EDITS_INVALID", "CASH_CHANGES_INVALID", "CASH_RECONCILE", "CLOSING_MISMATCH", "MOVEMENT_ACCOUNT", "DEPOSIT_MISMATCH"].includes(code)) return "ledger";
  return "previousReport";
}

/** MARU + Caper → 검토 → 승인된 대상 하나에만 저장. */
export function createDailyCashTool(options: DailyCashRunnerOptions) {
  const workflows = options.workflows ?? businessWorkflows;

  return defineTool<typeof parameters, JsonValue, DailyCashToolCheckpoint>({
    name: "daily_cash",
    description: "작업일(workDate)만 입력하세요. MARU에서 전일 일보와 주간계획을 자동 탐색하고 Caper KC 자금현황으로 검증된 구조화된 일일자금일보를 작성합니다. 승인 후 원본에 날짜 또는 비교 시트를 저장합니다. 기존 날짜 시트는 교체하지 않습니다.",
    parameters,
    structuredOutputSchema: dailyCashResultJsonSchema,
    replay: options.saveExcel ? "unsafe" : "safe",
    executionMode: "sequential",
    async execute(args, api, context) {
      const debug = cashDebug(options.debugDirectory, Number(api.taskId));
      let currentStep = "evidence";
      const fail = async (code: string, message: string, retryable = false, step = currentStep) => {
        await debug({ event: "failed", code, retryable });
        const details = { workflow: "daily_cash", status: "failed", step, error: { code, message, retryable } };
        await api.details(details, context);
        api.diagnostic({ severity: "error", code, message: `${message} 자동 재시도하지 않고 종료합니다.` });
        return { isError: true, output: [{ type: "text" as const, text: `${code}: ${message}` }], details };
      };

      const entered = await workflows.enter("daily_cash", options.env ?? process.env, async workflow => {
        const state: DailyCashToolCheckpoint = api.checkpoint ? { ...api.checkpoint } : { answers: {}, waitSequence: 0 };
        let approved = false;

        if (api.wake) {
          const key = state.pendingSignalKey;
          const code = state.pendingCode;
          if (api.wake.reason !== "signal" || !key || !code) return fail("DAILY_CASH_WAKE_INVALID", "워크플로 재개 정보가 올바르지 않습니다.");
          const received = await api.readSignal(DailyCashAnswer, key, context);
          if (received?.kind !== "value" || received.value.code !== code) return fail("DAILY_CASH_SIGNAL_INVALID", "만료되었거나 현재 질문과 다른 응답입니다.");
          const values = received.value.values;
          const keys = Object.keys(values);
          if (keys.length === 1 && values.cancelWorkflow === true) {
            await debug({ event: "cancelled", code });
            const details = { workflow: "daily_cash", status: "cancelled", step: stepForCode(code) };
            await api.details(details, context);
            // No DailyCashResult is produced when the user stops before approval.
            return { isError: true, details, output: [{ type: "text" as const,
              text: "사용자 요청으로 일일자금일보 작성을 중단했습니다. Excel에 저장하지 않았습니다." }] };
          }
          await debug({ event: "resume", code });
          if (!keys.length || keys.some(k => !state.pendingKeys?.includes(k))) {
            return fail("DAILY_CASH_SIGNAL_INVALID", "현재 질문에 해당하는 값만 입력하세요.");
          }
          // Approval is valid for one wake only. A change request can never also authorize a write.
          if (code === "REVIEW" && "review" in values) {
            if (!state.reviewHash || keys.length !== 1 || values.review !== state.reviewHash || (options.saveExcel && !state.approvedTarget)) {
              return fail("REVIEW_INVALID", "검토한 내용과 저장 대상이 일치하지 않습니다.");
            }
            approved = true;
          } else {
            if ("review" in values || "replace" in values || keys.some(k => typeof values[k] !== "string")) {
              return fail("REVIEW_INVALID", "수정과 저장을 동시에 요청할 수 없습니다.");
            }
            state.answers = { ...state.answers, ...(values as Record<string, JsonValue>) };
          }
          delete state.pendingKeys;
          delete state.pendingSignalKey;
          delete state.pendingCode;
        }

        const park = async (code: string, question: string, fields: DailyCashQuestionField[], step = stepForCode(code), notes: string[] = []) => {
          await debug({ event: "waiting", code, fields: Array.isArray(fields) ? fields.length : 0 });
          const waitSequence = state.waitSequence + 1;
          const signalKey = `${code.toLowerCase().replaceAll("_", "-")}-${waitSequence}`;
          const details = {
            workflow: "daily_cash", status: "needs_input", step, code, question, fields, notes,
            taskId: api.taskId, callId: api.callId, signalKey,
          } as unknown as JsonValue;
          await api.details(details, context);
          return {
            kind: "sleep" as const,
            checkpoint: { ...state, waitSequence, pendingSignalKey: signalKey, pendingCode: code, pendingKeys: fields.map(f => f.key) },
            signals: [DailyCashAnswer.key(signalKey)],
          };
        };

        try {
          const workDate = isoDate(args.workDate);
          if (!isBusinessDay(workDate)) {
            const weekday = (date: string) => "일월화수목금토"[new Date(date).getUTCDay()] + "요일";
            const next = nextBusinessDay(workDate);
            const prior = previousBusinessDay(next);
            await debug({ event: "blocked", code: "NON_BUSINESS_DAY", workDate, reportDate: prior });
            const message = `${workDate}(${weekday(workDate)})은 영업일이 아니어서 일보를 작성하지 않았어요. ${prior}(${weekday(prior)}) 마감 일보를 작성하려면 다음 영업일인 ${next}(${weekday(next)})을 작업일로 요청해 주세요.`;
            return { isError: true, output: [{ type: "text" as const, text: message }],
              details: { workflow: "daily_cash", status: "blocked", step: "dates", code: "NON_BUSINESS_DAY", workDate, next, prior } };
          }
          const reportDate = previousBusinessDay(workDate);
          if (!api.wake) await debug({ event: "start", workDate, reportDate, code: "AUTO_FINANCE" });
          const progress = async (step: "caper" | "previousReport" | "weeklyPlans" | "rates" | "analysis" | "export") => {
            currentStep = step;
            await api.details({ workflow: "daily_cash", status: "running", step, workDate, reportDate }, context);
          };

          const caperKey = "daily-cash.production.caper.v1";
          currentStep = "caper";
          const storedCaper = await api.memo<JsonValue>(caperKey, context);
          let caperSnapshot: CaperCashStatusSnapshot;
          if (storedCaper !== undefined) {
            caperSnapshot = storedCaper as unknown as CaperCashStatusSnapshot;
          } else {
            await progress("caper");
            const fetched = await options.source.fetchCashStatus(reportDate);
            caperSnapshot = snapshotCaperCashStatus(fetched);
            await api.memo(caperKey, caperSnapshot as unknown as JsonValue, context);
          }
          // Validate the durable representation on every pass, including restart/resume.
          restoreCaperCashStatus(caperSnapshot);

          const evidenceKey = "daily-cash.production.workbook-evidence.v7";
          currentStep = "previousReport";
          const storedEvidence = await api.memo<JsonValue>(evidenceKey, context);
          const evidence = workbookEvidenceSchema.parse(storedEvidence ?? await (async () => {
            await progress("previousReport");
            const extracted = await options.source.extractEvidence({
              workDate, reportDate,
              previousReport: { storage_id: financeStorage(), path: `${reportDate.slice(0, 4)}_일일자금일보_지주.xlsx` },
              weeklyPlans: [], debug, onWeeklyStart: () => progress("weeklyPlans"),
            });
            await api.memo(evidenceKey, extracted as unknown as JsonValue, context);
            return extracted;
          })());

          await debug({ event: "evidence", reportDate, priorDate: evidence.priorSheetDate, code: "ORIGINAL_PRIOR", accounts: caperSnapshot.accounts.length,
            actual: evidence.planActual.length, planned: evidence.planNext.length, deposits: evidence.deposits.length,
            weeklyFiles: evidence.sources.weeklyPlans.length, missingPlanDates: evidence.missingPlanDates.length });
          const expectedPriorDate = previousBusinessDay(reportDate);
          if (options.saveExcel && evidence.priorSheetDate !== expectedPriorDate) {
            return fail("PRIOR_SHEET_REQUIRED", `${expectedPriorDate} 마감 일보의 이월 금액을 확인할 수 없습니다.`, false, "previousReport");
          }
          if (evidence.priorSheetDate !== expectedPriorDate && state.answers.carryConfirmation !== "확인") {
            return park("CARRY_GAP", `${evidence.priorSheetDate} 마감 금액을 ${reportDate}의 전일 금액으로 이월합니다. 휴일 동안 거래가 없고 마지막 마감 일보가 맞으면 확인해 주세요.`, [
              { key: "carryConfirmation", label: "휴일 거래 없음 · 마지막 마감 일보 확인", type: "confirm", confirm: "확인" },
            ]);
          }

          currentStep = "rates";
          const ratesKey = "daily-cash.production.rates.weekly.v1";
          const storedRates = await api.memo<JsonValue>(ratesKey, context);
          if (storedRates === undefined) await progress("rates");
          const resolution = storedRates === undefined
            ? await resolveWeeklyRates(evidence, options.source, state.answers)
            : { rates: ratesSchema.parse(storedRates) };
          if ("code" in resolution) return park(resolution.code, resolution.question, resolution.fields, "rates");
          const { rates } = resolution;
          if (storedRates === undefined) await api.memo(ratesKey, rates as unknown as JsonValue, context);

          await progress("analysis");
          const book = new ExcelJS.Workbook();
          await debug({ event: "analysis", reportDate });
          const analysis = await analyzeDailyCash({ evidence, cashStatus: caperSnapshot, rates, answers: state.answers, debug }, book);
          if (analysis.status === "needs_input") return park(analysis.code, analysis.question, analysis.fields);
          if (analysis.status === "failed") return fail(analysis.code, analysis.message, analysis.retryable);

          const result = analysis.result;
          if (result.reconciliation.status !== "matched" || result.issues.length) return fail("RECONCILIATION_FAILED", "대사가 완료되지 않았습니다.");
          if (!approved || state.reviewHash !== result.reviewHash) {
            state.reviewHash = result.reviewHash;
            currentStep = "review";
            const target = options.saveExcel ? await inspectExcel(result) : undefined;
            if (target) state.approvedTarget = target;
            const accounts = cashAccountOptions(book.getWorksheet(result.priorSheet)!);
            const summary = [
              reportDate + " 일일자금일보",
              target ? "검산을 마쳤어요. 아직 Excel에 저장하지 않았어요." : "검산을 마쳤어요.",
              ...(target?.sheet.endsWith("_케찹이") ? ["같은 날짜의 일보는 그대로 두고 비교 시트만 " + (target.replace ? "교체해요." : "추가해요.")] : []),
            ].join("\n");

            const notes = [
              `전일 잔액 · ${evidence.priorSheetDate} 원본의 마감잔액을 기초잔액으로 사용했어요.`,
            ];
            const excluded = result.testExclusion;
            if (excluded) notes.push(`* 규칙에 따라 일보 합계에서 제외한 계좌 · ${excluded.name.replaceAll("_", " · ")} (${excluded.excludedKrw}원)`);
            if (target) notes.push(target.file + " → " + target.sheet + " 시트");
            return park("REVIEW", summary, [
              { key: "actualMovements", label: reportDate + " 실제 집행 · 배정 계좌", type: "json", value: JSON.stringify(result.actual), options: accounts },
              { key: "planMovements", label: workDate + " 집행 예정", type: "json", value: JSON.stringify(result.plan) },
              { key: "depositMovements", label: reportDate + " 정기예금 집행", type: "json", value: JSON.stringify(result.deposits) },
              { key: "review", label: !target ? "완료" : target.replace ? "비교 시트 교체" :
                target.sheet.endsWith("_케찹이") ? "원본에 비교 시트 추가" : "원본에 시트 추가", type: "confirm", confirm: result.reviewHash },
            ], "review", notes);
          }

          let saved = "";
          if (options.saveExcel) {
            const expected = state.approvedTarget;
            if (!expected) return fail("REVIEW_INVALID", "저장 위치 확인이 필요합니다.");
            await progress("export");
            await saveExcel(result, book, expected, workflow);
            saved = expected.file + " · " + expected.sheet;
          }
          await debug({ event: "completed", reportDate, actual: result.actual.length, saved: !!saved });
          const details = { workflow: "daily_cash", status: "completed", step: "review", result, saved } as unknown as JsonValue;
          await api.details(details, context);
          return {
            output: [{ type: "text" as const, text: `${reportDate} 일일자금일보 ${saved ? "저장 완료" : "검토 완료 · 저장하지 않음"} (작업일 ${workDate})\n계좌 ${result.accounts.length}개 · 실적 ${result.actual.length}건${saved ? `\n${saved} 시트` : ""}` }],
            structuredOutput: result as unknown as JsonValue,
            details,
          };
        } catch (error) {
          if (error instanceof CaperError) return fail(error.code, error.message, error.retryable);
          if (error instanceof BusinessCalendarError) return fail(error.code, error.message, false);
          if (error instanceof DailyCashSourceError) return fail(error.code, error.message, error.retryable);
          if (error instanceof ZodError) {
            const path = error.issues[0]?.path.join(".");
            return fail("DAILY_CASH_CONTRACT_INVALID", `생성된 데이터가 스키마와 다릅니다${path ? ` (${path})` : ""}. 원본을 변경하지 않고 종료합니다.`, false);
          }
          return fail("DAILY_CASH_SOURCE_FAILED", "MARU·원천 workbook·실행 조건을 검증하지 못했습니다. 원본을 수정하지 않은 채 작업을 종료합니다.");
        }
      });

      if (entered.status === "blocked") {
        await debug({ event: "blocked", code: entered.issues[0]?.code });
        const message = entered.issues.map((issue) => issue.message).join(" ");
        const details = {
          workflow: "daily_cash", status: "blocked", step: "preflight",
          issues: entered.issues.map((issue) => ({ code: issue.code, message: issue.message, ...(issue.integration ? { integration: issue.integration } : {}), ...(issue.variables ? { variables: [...issue.variables] } : {}) })),
        };
        await api.details(details, context);
        api.diagnostic({ severity: "error", code: "WORKFLOW_PREFLIGHT_BLOCKED", message });
        return { isError: true, output: [{ type: "text" as const, text: message }], details };
      }
      return entered.value;
    },
  });
}
