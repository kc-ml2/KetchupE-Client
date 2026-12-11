// @vitest-environment node
import { expect, it, vi } from "vitest";
import type { PolicyDecision } from "./contracts.ts";
import { asModelClient, type GenerationInput, type ModelService, type StructuredGenerationInput } from "./modelClient.ts";
import { ANSWER_SYSTEM, DEFAULT_POLICY_PROFILE, GENERAL_ANSWER_SYSTEM } from "./policy.ts";

function serviceStub() {
  const generated: GenerationInput[] = [];
  const structured: StructuredGenerationInput<unknown>[] = [];
  const service: ModelService = {
    generationModel: "fixed-generation",
    decisionModel: "fixed-decision",
    generation: vi.fn(async (input) => { generated.push(input); return "done"; }),
    generationStream: (input) => {
      generated.push(input);
      return (async function* () { yield { type: "text_delta" as const, text: "답변" }; })();
    },
    generationStructured: async <T>(input: StructuredGenerationInput<T>) => {
      structured.push(input as StructuredGenerationInput<unknown>);
      if (input.toolName === "policy_decision") {
        return { action: "ANSWER", taskDifficulty: 0, predictedSuccess: 1, evidenceSufficiency: 1, reasonCode: "ENOUGH_EVIDENCE", policyVersion: "test" } as T;
      }
      return { supported: true, missingClaims: [], confidence: 1 } as T;
    },
    decision: async () => { throw new Error("not used"); },
  };
  return { service, generated, structured };
}

it.each(["general", "grounded"] as const)("adapts the %s answer prompt to generationStream", async (answerMode) => {
  const { service, generated } = serviceStub();
  const client = asModelClient(service);
  const events = [];
  for await (const event of client.streamAnswer({ userGoal: "질문", context: "이전 답변", evidence: [], answerMode }, DEFAULT_POLICY_PROFILE, new AbortController().signal)) events.push(event);
  expect(generated[0].system).toBe(answerMode === "general" ? GENERAL_ANSWER_SYSTEM : ANSWER_SYSTEM);
  expect(generated[0].prompt).toContain("이전 답변");
  expect(generated[0].purpose).toBe("answer");
  expect(events).toContainEqual({ type: "text_delta", text: "답변" });
});

it("routes policy and verification through generationStructured with schemas", async () => {
  const { service, structured } = serviceStub();
  const client = asModelClient(service);
  const decision = await client.decide({ runId: "r", step: 1, userGoal: "q", selectedMemories: [], recentMessages: [], evidence: [], previousDecisions: [], remaining: { steps: 1, modelCalls: 1, searches: 1, verifies: 1, wallTimeMs: 1 } } as Parameters<typeof client.decide>[0], DEFAULT_POLICY_PROFILE, new AbortController().signal);
  expect((decision as PolicyDecision).action).toBe("ANSWER");
  await client.verify({ userGoal: "q", claims: [], evidence: [] }, DEFAULT_POLICY_PROFILE, new AbortController().signal);
  expect(structured.map((call) => call.toolName)).toEqual(["policy_decision", "verification_result"]);
  expect(structured[0].prompt).toContain("userGoal: q");
});

it("forwards plain completions to generation without selecting another model", async () => {
  const { service, generated } = serviceStub();
  const client = asModelClient(service);
  await expect(client.complete({ prompt: "draft", purpose: "answer" }, DEFAULT_POLICY_PROFILE, new AbortController().signal)).resolves.toBe("done");
  expect(generated).toEqual([{ prompt: "draft", purpose: "answer" }]);
  expect(service.generationModel).toBe("fixed-generation");
});
