import type { ServiceKeys } from "../auth/broker.ts";
import { decideChoice } from "./decision.ts";
import { modelConfig, type ModelConfig, type ModelRoleConfig } from "./modelConfig.ts";
import type { GenerationInput, ModelCallInfo, ModelService, StructuredGenerationInput } from "./modelClient.ts";
import { createOpenAiCompatibleClient } from "./openAiCompatible.ts";

export type ModelRoleSettings = { baseUrl: string; apiKey: string; model: string };
export type ResolvedModelRoles = { generation: ModelRoleSettings; decision: ModelRoleSettings };

/** Supports a literal config value or an exact ${ENV_VAR} reference; secrets should use the latter. */
function configuredValue(value: string): string {
  const trimmed = value.trim();
  const reference = /^\$\{([A-Z_][A-Z0-9_]*)\}$/.exec(trimmed);
  return (reference ? process.env[reference[1]] : trimmed)?.trim() ?? "";
}

/** Role overrides win; empty endpoint/key settings inherit the authenticated account's existing credentials. */
export function resolveModelRoles(keys: ServiceKeys, config: ModelConfig = modelConfig): ResolvedModelRoles {
  const resolve = (role: ModelRoleConfig): ModelRoleSettings => ({
    model: role.model,
    baseUrl: configuredValue(role.baseUrl) || keys.litellm.base_url,
    apiKey: configuredValue(role.apiKey) || keys.litellm.api_key,
  });
  return { generation: resolve(config.generation), decision: resolve(config.decision) };
}

/** Fixed generation/decision functions for one authenticated account. No model discovery or alias fallback occurs on calls. */
export function createModelService(keys: ServiceKeys, config: ModelConfig = modelConfig): ModelService {
  const roles = resolveModelRoles(keys, config);
  const lastCalls = new WeakMap<AbortSignal, ModelCallInfo>();
  const self = {
    lastCall: undefined as ModelCallInfo | undefined,
    generationModel: roles.generation.model,
    decisionModel: roles.decision.model,
    lastCallFor: (signal: AbortSignal) => lastCalls.get(signal),
    generation(input: GenerationInput, { signal }: { signal: AbortSignal }) {
      return client(signal).complete(input, signal);
    },
    async *generationStream(input: GenerationInput, { signal }: { signal: AbortSignal }) {
      yield* client(signal).stream(input, signal);
    },
    generationStructured<T>(input: StructuredGenerationInput<T>, { signal }: { signal: AbortSignal }) {
      return client(signal).structured(input, signal);
    },
    decision: (state: Record<string, unknown>, question: Parameters<ModelService["decision"]>[1], signal: AbortSignal, messages?: Parameters<ModelService["decision"]>[3]) =>
      decideChoice(roles.decision, state, question, signal, messages),
  } satisfies ModelService;

  function client(signal: AbortSignal) {
    // A fresh call must not expose the previous call's usage if this one fails before reporting usage.
    lastCalls.delete(signal);
    return createOpenAiCompatibleClient({
      ...roles.generation,
      onCall: (info) => {
        self.lastCall = info;
        lastCalls.set(signal, info);
      },
    });
  }

  return self;
}
