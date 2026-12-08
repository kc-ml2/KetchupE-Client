// @vitest-environment node
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ModelCallInfo } from "./modelClient.ts";
import { createModelService, resolveModelRoles } from "./modelService.ts";
import { createOpenAiCompatibleClient } from "./openAiCompatible.ts";
import type { ServiceKeys } from "../auth/broker.ts";

vi.mock("./openAiCompatible.ts", async (importOriginal) => ({
  ...await importOriginal<typeof import("./openAiCompatible.ts")>(),
  createOpenAiCompatibleClient: vi.fn(),
}));

afterEach(() => {
  vi.resetAllMocks();
  vi.unstubAllGlobals();
  delete process.env.KETCHUPE_GENERATION_BASE_URL;
  delete process.env.KETCHUPE_GENERATION_API_KEY;
});

const keys = { litellm: { base_url: "https://account.example/gateway", api_key: "account-key" }, maru: { base_url: "https://account.example/maru/mcp", api_key: "maru-key" }, mock: false } satisfies ServiceKeys;
const config = {
  generation: { model: "loki", baseUrl: "", apiKey: "" },
  decision: { model: "clef-flash", baseUrl: "", apiKey: "" },
};
const usage = (promptTokens: number): ModelCallInfo => ({ purpose: "canvas", modelAlias: "loki", latencyMs: 1, promptTokens, completionTokens: 2, finishReason: "stop" });

function transport(complete: (options: { onCall?: (info: ModelCallInfo) => void }) => Promise<string> = async () => "done") {
  const client = {
    complete: vi.fn(() => complete(vi.mocked(createOpenAiCompatibleClient).mock.calls.at(-1)![0])),
    stream: vi.fn(),
    structured: vi.fn(),
  };
  vi.mocked(createOpenAiCompatibleClient).mockReturnValue(client as unknown as ReturnType<typeof createOpenAiCompatibleClient>);
  return client;
}

describe("fixed model service", () => {
  it("uses the fixed generation model and account credentials for every generation call", async () => {
    const live = transport();
    const service = createModelService(keys, config);
    const signal = new AbortController().signal;
    await service.generation({ prompt: "draft", purpose: "canvas" }, { signal });
    await service.generation({ prompt: "plan", purpose: "excel" }, { signal });
    expect(live.complete).toHaveBeenCalledTimes(2);
    for (const [options] of vi.mocked(createOpenAiCompatibleClient).mock.calls) {
      expect(options).toMatchObject({ baseUrl: keys.litellm.base_url, apiKey: "account-key", model: "loki" });
    }
    expect(service.decisionModel).toBe("clef-flash");
  });

  it("resolves independent role endpoints and API keys from environment references", () => {
    process.env.KETCHUPE_GENERATION_BASE_URL = "https://generation.example/v1";
    process.env.KETCHUPE_GENERATION_API_KEY = "generation-key";
    const roles = resolveModelRoles(keys, {
      generation: { model: "writer", baseUrl: "${KETCHUPE_GENERATION_BASE_URL}", apiKey: "${KETCHUPE_GENERATION_API_KEY}" },
      decision: { model: "router", baseUrl: "https://decision.example", apiKey: "decision-key" },
    });
    expect(roles).toEqual({
      generation: { model: "writer", baseUrl: "https://generation.example/v1", apiKey: "generation-key" },
      decision: { model: "router", baseUrl: "https://decision.example", apiKey: "decision-key" },
    });
  });

  it("keeps reported usage when validation fails and clears stale usage on network failure", async () => {
    vi.mocked(createOpenAiCompatibleClient)
      .mockReturnValueOnce({ complete: async () => { vi.mocked(createOpenAiCompatibleClient).mock.calls[0][0].onCall?.(usage(10)); throw new Error("invalid schema"); } } as unknown as ReturnType<typeof createOpenAiCompatibleClient>)
      .mockReturnValueOnce({ complete: async () => { throw new Error("offline"); } } as unknown as ReturnType<typeof createOpenAiCompatibleClient>);
    const service = createModelService(keys, config);
    const signal = new AbortController().signal;
    await expect(service.generation({ prompt: "bad schema" }, { signal })).rejects.toThrow("invalid schema");
    expect(service.lastCallFor?.(signal)?.promptTokens).toBe(10);
    await expect(service.generation({ prompt: "offline" }, { signal })).rejects.toThrow("offline");
    expect(service.lastCallFor?.(signal)).toBeUndefined();
  });

  it("isolates usage for concurrent runs", async () => {
    let release!: () => void;
    vi.mocked(createOpenAiCompatibleClient).mockImplementation((options) => ({
      complete: async (input: { prompt: string }) => {
        if (input.prompt === "first") await new Promise<void>((resolve) => { release = resolve; });
        options.onCall?.(usage(input.prompt === "first" ? 10 : 20));
        return input.prompt;
      },
    }) as unknown as ReturnType<typeof createOpenAiCompatibleClient>);
    const service = createModelService(keys, config);
    const signal1 = new AbortController().signal;
    const signal2 = new AbortController().signal;
    const pending = service.generation({ prompt: "first" }, { signal: signal1 });
    await vi.waitFor(() => expect(release).toBeTypeOf("function"));
    await service.generation({ prompt: "second" }, { signal: signal2 });
    release();
    await pending;
    expect(service.lastCallFor?.(signal1)?.promptTokens).toBe(10);
    expect(service.lastCallFor?.(signal2)?.promptTokens).toBe(20);
    expect(service.lastCallFor?.(new AbortController().signal)).toBeUndefined();
  });

  it("uses the decision role's own model, endpoint and API key", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({
      answers: { choice: { type: "choice", choice: "chat", confidence: 1, probabilities: { chat: 1 } } },
    }))));
    const service = createModelService(keys, {
      generation: config.generation,
      decision: { model: "router-fixed", baseUrl: "https://decision.example", apiKey: "decision-key" },
    });
    const answer = await service.decision({ message: "hello" }, { instructions: "choose", criteria: { chat: "general" } }, new AbortController().signal);
    expect(answer.choice).toBe("chat");
    const [url, init] = vi.mocked(fetch).mock.calls[0];
    expect(String(url)).toBe("https://decision.example/v1/systemone");
    expect(JSON.parse(String(init?.body))).toMatchObject({ model: "router-fixed" });
    expect(init?.headers).toMatchObject({ Authorization: "Bearer decision-key" });
  });
});
