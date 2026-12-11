import { AgentError, type AnswerInput, type PolicyDecision, type PolicyState, type VerificationResult, type VerifyInput } from "../agent/contracts.ts";
import type { ModelCallInfo, ModelCallPurpose, ModelClient } from "../agent/modelClient.ts";

export type FixtureScript = {
  decide: PolicyDecision[] | ((state: PolicyState) => PolicyDecision);
  answer?: string | ((input: AnswerInput) => string);
  verify?: VerificationResult | ((input: VerifyInput) => VerificationResult);
  /** Text completions for structured prompts, in call order or by prompt. */
  complete?: string[] | ((prompt: string) => string);
  onCall?: (info: ModelCallInfo) => void;
};

/** Deterministic client for harness tests. */
export function createFixtureClient(script: FixtureScript): ModelClient {
  const queue = Array.isArray(script.decide) ? [...script.decide] : undefined;
  const completions = Array.isArray(script.complete) ? [...script.complete] : undefined;
  const self: ModelClient = {} as ModelClient;
  const report = (purpose: ModelCallPurpose) => {
    self.lastCall = { purpose, modelAlias: "fixture", latencyMs: 0, promptTokens: 0, completionTokens: 0, finishReason: "stop", ...(purpose === "answer" ? { ttftMs: 0 } : {}) };
    script.onCall?.(self.lastCall);
  };
  return Object.assign(self, {
    async decide(state) {
      report("policy");
      if (typeof script.decide === "function") return script.decide(state);
      const next = queue?.shift();
      if (!next) throw new AgentError("MODEL_PROTOCOL", "fixture has no more decisions");
      return next;
    },
    async verify(input) {
      report("verify");
      if (!script.verify) return { supported: true, missingClaims: [], confidence: 1 };
      return typeof script.verify === "function" ? script.verify(input) : script.verify;
    },
    async complete(input) {
      report("answer");
      if (typeof script.complete === "function") return script.complete(input.prompt);
      const next = completions?.shift();
      if (next === undefined) throw new AgentError("MODEL_PROTOCOL", "fixture has no more completions");
      return next;
    },
    async *streamAnswer(input) {
      const text = typeof script.answer === "function" ? script.answer(input) : (script.answer ?? "");
      for (const piece of text.match(/.{1,24}/gsu) ?? []) yield { type: "text_delta", text: piece };
      report("answer");
      yield { type: "completed", promptTokens: 0, completionTokens: 0 };
    },
  } satisfies ModelClient);
}
