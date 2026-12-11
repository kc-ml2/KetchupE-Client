import type { ZodType } from "zod";
import {
  PolicyDecisionSchema,
  VerificationResultSchema,
  type AnswerEvent,
  type AnswerInput,
  type PolicyDecision,
  type PolicyProfile,
  type PolicyState,
  type VerificationResult,
  type VerifyInput,
} from "./contracts.ts";
import { buildAnswerMessages, buildPolicyMessages, buildVerifyMessages } from "./policy.ts";
import type { DecideChoice } from "./decision.ts";

export type ModelCallPurpose = "policy" | "verify" | "answer" | "excel" | "business";

export type ModelCallInfo = {
  purpose: ModelCallPurpose;
  modelAlias: string;
  latencyMs: number;
  promptTokens: number;
  /** Prompt tokens the gateway served from its prefix cache; 0 also when the gateway does not report it. */
  cachedPromptTokens?: number;
  completionTokens: number;
  finishReason: string;
  /** Request start to the first streamed text; streaming calls only. */
  ttftMs?: number;
};

export type GenerationInput = {
  system?: string;
  prompt: string;
  purpose?: ModelCallPurpose;
  maxOutputTokens?: number;
  /** Override `chat_template_kwargs.enable_thinking` for this call; undefined inherits the client default. */
  thinking?: boolean;
};

export type StructuredGenerationInput<T> = GenerationInput & {
  toolName: string;
  description: string;
  schema: ZodType<T>;
};

/** Role-based model surface. Implementations bind the fixed role model, endpoint and API key once per account. */
export type ModelService = {
  readonly generationModel: string;
  readonly decisionModel: string;
  readonly lastCall?: ModelCallInfo;
  lastCallFor?(signal: AbortSignal): ModelCallInfo | undefined;
  generation(input: GenerationInput, options: { signal: AbortSignal }): Promise<string>;
  generationStream(input: GenerationInput, options: { signal: AbortSignal }): AsyncIterable<AnswerEvent>;
  generationStructured<T>(input: StructuredGenerationInput<T>, options: { signal: AbortSignal }): Promise<T>;
  decision: DecideChoice;
};

/** Existing executor interface; model selection is owned by ModelService, not by a policy profile. */
export interface ModelClient {
  /** Usage/latency of the most recent call; read by the harness right after each call. */
  lastCall?: ModelCallInfo;
  /** Shared runtime clients isolate usage by the run's abort signal. */
  lastCallFor?: (signal: AbortSignal) => ModelCallInfo | undefined;
  decide(state: PolicyState, profile: PolicyProfile, signal: AbortSignal): Promise<PolicyDecision>;
  verify(input: VerifyInput, profile: PolicyProfile, signal: AbortSignal): Promise<VerificationResult>;
  streamAnswer(input: AnswerInput, profile: PolicyProfile, signal: AbortSignal): AsyncIterable<AnswerEvent>;
  /** Plain text completion for structured business decisions. */
  complete(input: GenerationInput, profile: PolicyProfile, signal: AbortSignal): Promise<string>;
}

/** System-prompt overrides used by benchmarks and smoke probes; model IDs remain fixed by the service. */
export type PromptOverrides = { policySystem?: string; answerSystem?: string; verifySystem?: string };

/** Adapts the fixed role functions to the workflow model interface. */
export function asModelClient(service: ModelService, prompts: PromptOverrides = {}): ModelClient {
  return {
    get lastCall() { return service.lastCall; },
    lastCallFor: (signal) => service.lastCallFor?.(signal),
    decide: (state, profile, signal) => service.generationStructured({
      ...buildPolicyMessages(state, profile, prompts.policySystem),
      toolName: "policy_decision",
      description: "Choose the next orchestration action with difficulty and probability estimates.",
      schema: PolicyDecisionSchema,
      purpose: "policy",
    }, { signal }),
    verify: (input, _profile, signal) => service.generationStructured({
      ...buildVerifyMessages(input, prompts.verifySystem),
      toolName: "verification_result",
      description: "Report whether the evidence supports the claims.",
      schema: VerificationResultSchema,
      purpose: "verify",
    }, { signal }),
    streamAnswer: (input, _profile, signal) => service.generationStream({
      ...buildAnswerMessages(input, prompts.answerSystem),
      purpose: "answer",
    }, { signal }),
    complete: (input, _profile, signal) => service.generation(input, { signal }),
  };
}
