// Compatibility check against the configured OpenAI-compatible generation endpoint.
// Usage: KETCHUPE_GENERATION_API_KEY=... [KETCHUPE_GENERATION_BASE_URL=domain] npm run smoke:models
import "dotenv/config";
import type { ModelCallInfo } from "../electron/agent/modelClient.ts";
import { asModelClient } from "../electron/agent/modelClient.ts";
import { modelConfig } from "../electron/agent/modelConfig.ts";
import { createModelService } from "../electron/agent/modelService.ts";
import { validateDecision, type PolicyState } from "../electron/agent/contracts.ts";
import { DEFAULT_POLICY_PROFILE, POLICY_SYSTEM } from "../electron/agent/policy.ts";
import { DEFAULT_MODEL_BASE_URL } from "../electron/agent/openAiCompatible.ts";

const apiKey = process.env.KETCHUPE_GENERATION_API_KEY;
if (!apiKey) {
  console.error("KETCHUPE_GENERATION_API_KEY is required (KETCHUPE_GENERATION_BASE_URL is optional)");
  process.exit(2);
}
const models = createModelService({
  litellm: { base_url: process.env.KETCHUPE_GENERATION_BASE_URL ?? DEFAULT_MODEL_BASE_URL, api_key: apiKey },
  maru: { base_url: "https://ketchupe.ml2-alpha.com/maru/mcp", api_key: "unused" },
  mock: false,
}, modelConfig);
console.log("0 fixed generation model:", models.generationModel);
const client = asModelClient(models);

const state: PolicyState = {
  runId: "smoke",
  step: 1,
  userGoal: "퇴직 전 미사용 연차는 어떻게 정산하나?",
  selectedMemories: [],
  recentMessages: [],
  evidence: [],
  previousDecisions: [],
  remaining: { steps: 6, modelCalls: 8, searches: 3, verifies: 1, wallTimeMs: 180_000 },
};

const results: Record<string, boolean> = {};

// 1. text SSE
try {
  let text = "";
  for await (const event of client.streamAnswer({ userGoal: "한 문장으로 인사해줘", context: "", evidence: [] }, DEFAULT_POLICY_PROFILE, new AbortController().signal)) {
    if (event.type === "text_delta") text += event.text;
  }
  results.stream = text.length > 0;
  console.log("1 stream:", text.slice(0, 80));
} catch (error) {
  results.stream = false;
  console.log("1 stream failed:", error);
}

// 2. schema-valid decision via structured generation
try {
  const decision = await client.decide(state, DEFAULT_POLICY_PROFILE, new AbortController().signal);
  const validation = validateDecision(decision, state);
  results.decision = validation.ok && decision.action === "SEARCH";
  console.log("2 decision:", JSON.stringify(decision), validation.ok ? "" : validation.reason);
} catch (error) {
  results.decision = false;
  console.log("2 decision failed:", error);
}

// 3. abort
try {
  const controller = new AbortController();
  setTimeout(() => controller.abort(), 300);
  await Array.fromAsync(client.streamAnswer({ userGoal: "1부터 500까지 세어줘", context: "", evidence: [] }, DEFAULT_POLICY_PROFILE, controller.signal));
  results.abort = false;
} catch (error) {
  results.abort = (error as { code?: string }).code === "CANCELLED";
  console.log("3 abort:", (error as { code?: string }).code);
}

// 4. usage is retained on the role service after streaming
await Array.fromAsync(client.streamAnswer({ userGoal: "hi", context: "", evidence: [] }, DEFAULT_POLICY_PROFILE, new AbortController().signal));
results.usage = (models.lastCall?.promptTokens ?? 0) > 0;

// 5. prefix cache probe (informational): the same policy prompt twice behind a fresh nonce, so call 1 is cold and call 2 can hit.
const probeCalls: ModelCallInfo[] = [];
const probeClient = asModelClient(models, { policySystem: `probe ${Date.now()}\n${POLICY_SYSTEM}` });
try {
  await probeClient.decide(state, DEFAULT_POLICY_PROFILE, new AbortController().signal);
  if (models.lastCall) probeCalls.push(models.lastCall);
  await probeClient.decide(state, DEFAULT_POLICY_PROFILE, new AbortController().signal);
  if (models.lastCall) probeCalls.push(models.lastCall);
} catch (error) {
  console.log("5 prefix cache probe failed:", error);
}
console.log("5 prefix cache:", probeCalls.map(({ latencyMs, promptTokens, cachedPromptTokens }) => ({ latencyMs, promptTokens, cachedPromptTokens })));

console.log(results);
process.exit(Object.values(results).every(Boolean) ? 0 : 1);
