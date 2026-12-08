// @vitest-environment node
import { expect, it } from "vitest";
import { modelConfig, parseModelConfig } from "./modelConfig.ts";

it("pins generation and decision models with independent endpoint/key settings", () => {
  expect(modelConfig.generation.model).toBe("loki");
  expect(modelConfig.decision.model).toBe("clef-flash");
  expect(modelConfig.generation.baseUrl).toBe("${KETCHUPE_GENERATION_BASE_URL}");
  expect(modelConfig.decision.apiKey).toBe("${KETCHUPE_DECISION_API_KEY}");
});

it("accepts literal role settings and defaults omitted endpoint/key values to empty", () => {
  const config = parseModelConfig("generation:\n  model: writer\ndecision:\n  model: router\n  baseUrl: https://decision.example\n  apiKey: ${TEST_DECISION_KEY}\n");
  expect(config.generation).toEqual({ model: "writer", baseUrl: "", apiKey: "" });
  expect(config.decision).toEqual({ model: "router", baseUrl: "https://decision.example", apiKey: "${TEST_DECISION_KEY}" });
});

it.each([
  "decision: {model: clef}\ngeneration: {model: loki, documnt: writer}",
  "decision: {model: clef, policy: loki}\ngeneration: {model: loki}",
  "decision: {model: clef}\ngeneration: {baseUrl: https://example.com}",
  "decision: {model: clef}\ngeneration: {model: \"\"}",
  "decision: {model: clef}\ngeneration: {model: 42}",
  "decision: {model: clef}\ngeneration: {model: loki}\nproviders: {}",
  "decision: {model: clef}\ngeneration: {model: loki, model: writer}",
])("rejects invalid YAML configuration: %s", (source) => {
  expect(() => parseModelConfig(source)).toThrow();
});
