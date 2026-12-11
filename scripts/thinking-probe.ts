// Compare the server's thinking default with explicit per-call ON/OFF overrides.
// Usage: npx vite-node scripts/thinking-probe.ts [prompt]
import { scriptServiceConfig } from "./loadServiceConfig.ts";
import { resolveModelRoles } from "../electron/agent/modelService.ts";
import { createOpenAiCompatibleClient } from "../electron/agent/openAiCompatible.ts";

const role = resolveModelRoles(scriptServiceConfig).generation;
const client = createOpenAiCompatibleClient({ ...role, thinking: "model" });
const prompt = process.argv.slice(2).join(" ").trim() || "17×23은 얼마야? 최종 숫자만 답해줘.";
const modes = [
  { mode: "server-default", thinking: undefined },
  { mode: "on", thinking: true },
  { mode: "off", thinking: false },
] satisfies { mode: string; thinking?: boolean }[];

console.log("model:", role.model);
console.log("prompt:", prompt);
for (const { mode, thinking } of modes) {
  try {
    const answer = await client.complete({ prompt, thinking, maxOutputTokens: 512, purpose: "answer" }, AbortSignal.timeout(180_000));
    const usage = client.lastCall;
    console.log(JSON.stringify({
      mode,
      answer,
      latencyMs: usage?.latencyMs,
      promptTokens: usage?.promptTokens,
      completionTokens: usage?.completionTokens,
      finishReason: usage?.finishReason,
    }));
  } catch (error) {
    console.error(JSON.stringify({ mode, error: error instanceof Error ? error.message : String(error) }));
    process.exitCode = 1;
  }
}
