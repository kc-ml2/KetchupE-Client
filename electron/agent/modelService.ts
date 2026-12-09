import type { ServiceKeys } from "../auth/broker.ts";
import { decideChoice } from "./decision.ts";
import { serviceConfig, resolveServiceConnection, type ModelConfig } from "./serviceConfig.ts";
import type { GenerationInput, ModelCallInfo, ModelService, StructuredGenerationInput } from "./modelClient.ts";
import { createOpenAiCompatibleClient } from "./openAiCompatible.ts";

export type ModelRoleSettings = { baseUrl: string; apiKey: string; model: string };
export type ResolvedModelRoles = { generation: ModelRoleSettings; decision: ModelRoleSettings };

/** Role overrides win; empty endpoint/key settings inherit the authenticated account's existing credentials. */
export function resolveModelRoles(keys: ServiceKeys, config: ModelConfig = serviceConfig): ResolvedModelRoles {
  const resolve = (role: ModelConfig["generation"]): ModelRoleSettings => ({
    model: role.model,
    ...resolveServiceConnection(role, { baseUrl: keys.litellm.base_url, apiKey: keys.litellm.api_key }),
  });
  return { generation: resolve(config.generation), decision: resolve(config.decision) };
}

/** Fixed generation/decision functions for one authenticated account. No model discovery or alias fallback occurs on calls. */
export function createModelService(keys: ServiceKeys, config: ModelConfig = serviceConfig): ModelService {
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
