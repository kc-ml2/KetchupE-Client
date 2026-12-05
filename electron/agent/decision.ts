// The decision model: Clef `/v1/systemone` typed choice over named criteria. Routing and reference selection share this one client,
// so a decision is always validated the same way (the choice and every probability must name a registered criterion).
import { z } from "zod";
import { AgentError } from "./contracts.ts";
import { normalizeBaseURL } from "./modelClient.ts";
import type { ModelSettings } from "./settings.ts";

export type DecisionSettings = Pick<ModelSettings, "baseURL" | "apiKey"> & { modelAlias: string };
export type ChoiceQuestion = { instructions: string; criteria: Record<string, string> };
export type ChoiceAnswer = { choice: string; confidence: number; probabilities: Record<string, number> };
/** What the caller tells the person when the decision fails; codes stay fixed so callers and tests can rely on them. */
export type DecisionMessages = { auth: string; http: (status: number) => string; protocol: string; undecided: string; unreachable: string; timeout: string };
/** One question to the decision model, bound to the account's decision settings. */
export type DecideChoice = (state: Record<string, unknown>, question: ChoiceQuestion, signal: AbortSignal) => Promise<ChoiceAnswer>;

const DEFAULT_MESSAGES: DecisionMessages = {
  auth: "LiteLLM 결정 모델 접근이 거부되었습니다. 로그아웃 후 다시 인증하거나 운영자에게 모델 권한을 확인해 주세요.",
  http: (status) => `결정 모델 요청이 실패했습니다 (HTTP ${status}).`,
  protocol: "결정 모델의 응답 형식이 올바르지 않습니다.",
  undecided: "결정 모델이 선택지를 고르지 못했습니다.",
  unreachable: "결정 모델에 연결하지 못했거나 응답을 읽지 못했습니다.",
  timeout: "결정 모델 요청이 취소되었거나 제한 시간을 초과했습니다.",
};

const answerSchema = z.object({
  type: z.literal("choice"),
  choice: z.string(),
  confidence: z.number().min(0).max(1),
  probabilities: z.record(z.string(), z.number().min(0).max(1)),
});

export async function decideChoice(settings: DecisionSettings, state: Record<string, unknown>, key: string, question: ChoiceQuestion, signal: AbortSignal, messages: Partial<DecisionMessages> = {}): Promise<ChoiceAnswer> {
  const text = { ...DEFAULT_MESSAGES, ...messages };
  const ids = Object.keys(question.criteria);
  if (!ids.length) throw new Error("at least one decision criterion is required");
  if (!settings.apiKey) throw new AgentError("MODEL_AUTH", "LiteLLM API key를 설정해 주세요.");
  const requestSignal = AbortSignal.any([signal, AbortSignal.timeout(30_000)]);
  try {
    requestSignal.throwIfAborted();
    const response = await fetch(new URL("systemone", normalizeBaseURL(settings.baseURL)), {
      method: "POST",
      headers: { Authorization: `Bearer ${settings.apiKey}`, "Content-Type": "application/json" },
      signal: requestSignal,
      body: JSON.stringify({ model: settings.modelAlias, state, questions: { [key]: { type: "choice", ...question } } }),
    });
    if (response.status === 401 || response.status === 403) throw new AgentError("MODEL_AUTH", text.auth);
    if (!response.ok) throw new AgentError("TOOL_UNAVAILABLE", text.http(response.status));
    const parsed = z.object({ answers: z.object({ [key]: answerSchema }) }).safeParse(await response.json());
    requestSignal.throwIfAborted();
    if (!parsed.success) throw new AgentError("MODEL_PROTOCOL", text.protocol);
    const answer = parsed.data.answers[key] as ChoiceAnswer;
    if (!ids.includes(answer.choice) || ids.some((id) => !Object.hasOwn(answer.probabilities, id)) || Object.keys(answer.probabilities).some((id) => !ids.includes(id))) {
      throw new AgentError("MODEL_PROTOCOL", text.undecided);
    }
    return answer;
  } catch (error) {
    if (requestSignal.aborted) throw new AgentError(signal.aborted && signal.reason?.name !== "TimeoutError" ? "CANCELLED" : "MODEL_TIMEOUT", text.timeout);
    if (error instanceof AgentError) throw error;
    throw new AgentError("TOOL_UNAVAILABLE", text.unreachable);
  }
}

/**
 * Several picks from one typed choice: the top choice plus any other criterion the model gave at least half its probability
 * (and `floor` in absolute terms). `none` is never picked alongside others.
 */
export function picksFrom(answer: ChoiceAnswer, options: { none?: string; max?: number; floor?: number } = {}): string[] {
  const { none, max = 3, floor = 0.2 } = options;
  if (answer.choice === none) return [];
  const top = answer.probabilities[answer.choice] ?? answer.confidence;
  const others = Object.entries(answer.probabilities)
    .filter(([id, p]) => id !== answer.choice && id !== none && p >= floor && p >= top / 2)
    .sort((a, b) => b[1] - a[1])
    .map(([id]) => id);
  return [answer.choice, ...others].slice(0, max);
}
