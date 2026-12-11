// @vitest-environment node
import { afterEach, expect, it, vi } from "vitest";
import { VerificationResultSchema } from "./contracts.ts";
import { createOpenAiCompatibleClient, listModels } from "./openAiCompatible.ts";

afterEach(() => vi.unstubAllGlobals());

const options = { baseUrl: "https://gateway.example.com/v1/", apiKey: "test", model: "fixed-model" } as const;

it("streams text with the supplied system prompt and fixed model", async () => {
  const fetcher = vi.fn<typeof fetch>(async () => new Response(`data: ${JSON.stringify({ choices: [{ delta: { role: "assistant", content: "답변" }, finish_reason: "stop" }] })}\n\ndata: [DONE]\n\n`, { headers: { "content-type": "text/event-stream" } }));
  vi.stubGlobal("fetch", fetcher);
  const client = createOpenAiCompatibleClient(options);
  const events = [];
  for await (const event of client.stream({ system: "system", prompt: "질문" }, new AbortController().signal)) events.push(event);
  const [, init] = fetcher.mock.calls[0];
  const body = JSON.parse(String(init?.body));
  expect(body.model).toBe("fixed-model");
  expect(body.messages).toEqual([{ role: "system", content: "system" }, { role: "user", content: "질문" }]);
  expect(body.tools).toBeUndefined();
  expect(events).toContainEqual({ type: "text_delta", text: "답변" });
});

it("omits temperature and streams completions so long generations keep bytes flowing", async () => {
  let body: Record<string, unknown> | undefined;
  vi.stubGlobal("fetch", vi.fn(async (_input: string | URL | Request, init?: RequestInit) => {
    body = JSON.parse(String(init?.body)) as Record<string, unknown>;
    const chunks = [
      { choices: [{ delta: { role: "assistant", content: "o" } }] },
      { choices: [{ delta: { content: "k" }, finish_reason: "stop" }], usage: { prompt_tokens: 1, completion_tokens: 1 } },
    ];
    return new Response(chunks.map((chunk) => `data: ${JSON.stringify(chunk)}\n\n`).join("") + "data: [DONE]\n\n", { status: 200, headers: { "content-type": "text/event-stream" } });
  }));

  const client = createOpenAiCompatibleClient(options);
  await expect(client.complete({ prompt: "hello" }, new AbortController().signal)).resolves.toBe("ok");
  expect(body).not.toHaveProperty("temperature");
  expect(body).toMatchObject({ stream: true, chat_template_kwargs: { enable_thinking: false } });
});

it("resends once when the connection drops before any HTTP response", async () => {
  const fetch = vi.fn()
    .mockRejectedValueOnce(new TypeError("fetch failed", { cause: new Error("other side closed") }))
    .mockResolvedValueOnce(new Response(`data: ${JSON.stringify({ choices: [{ delta: { role: "assistant", content: "ok" }, finish_reason: "stop" }] })}\n\ndata: [DONE]\n\n`, { status: 200, headers: { "content-type": "text/event-stream" } }));
  vi.stubGlobal("fetch", fetch);
  const client = createOpenAiCompatibleClient(options);
  await expect(client.complete({ prompt: "hello" }, new AbortController().signal)).resolves.toBe("ok");
  expect(fetch).toHaveBeenCalledTimes(2);

  fetch.mockReset().mockRejectedValue(new TypeError("fetch failed", { cause: new Error("other side closed") }));
  await expect(client.complete({ prompt: "hello" }, new AbortController().signal)).rejects.toMatchObject({ code: "MODEL_PROTOCOL", message: expect.stringContaining("other side closed") });
  expect(fetch).toHaveBeenCalledTimes(2);
});

it("does not hide HTTP retries outside the harness budget", async () => {
  const fetch = vi.fn(async () => new Response("busy", { status: 503 }));
  vi.stubGlobal("fetch", fetch);
  const client = createOpenAiCompatibleClient(options);
  await expect(client.complete({ prompt: "hello" }, new AbortController().signal)).rejects.toMatchObject({ code: "MODEL_PROTOCOL" });
  expect(fetch).toHaveBeenCalledTimes(1);
});

it("validates JSON fallback structured results instead of trusting a type cast", async () => {
  let result: unknown = { supported: "yes", confidence: 2, missingClaims: [] };
  vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({
    choices: [{ message: { role: "assistant", content: JSON.stringify(result) }, finish_reason: "stop" }],
    usage: { prompt_tokens: 1, completion_tokens: 1 },
  }), { headers: { "content-type": "application/json" } })));
  const client = createOpenAiCompatibleClient(options);
  const input = { system: "verify", prompt: "claims", toolName: "verification_result", description: "verify", schema: VerificationResultSchema, purpose: "verify" as const };
  await expect(client.structured(input, new AbortController().signal)).rejects.toMatchObject({ code: "MODEL_PROTOCOL" });
  result = { supported: true, confidence: 0.9, missingClaims: [] };
  await expect(client.structured(input, new AbortController().signal)).resolves.toEqual(result);
  expect(client.lastCall?.promptTokens).toBe(1);
  expect(fetch).toHaveBeenCalledTimes(2);
});

it("bounds fixed-model validation even when no caller signal is provided", async () => {
  let requestSignal: AbortSignal | undefined;
  vi.stubGlobal("fetch", vi.fn(async (_url, init: RequestInit) => {
    requestSignal = init.signal as AbortSignal;
    return new Response(JSON.stringify({ data: [{ id: "fixture" }] }));
  }));
  await expect(listModels("https://gateway.example.com/v1/", "test")).resolves.toEqual(["fixture"]);
  expect(requestSignal).toBeInstanceOf(AbortSignal);
  const controller = new AbortController();
  await listModels("https://gateway.example.com/v1/", "test", controller.signal);
  controller.abort();
  expect(requestSignal?.aborted).toBe(true);
});

it("turns thinking off on structured decisions", async () => {
  let body: Record<string, unknown> | undefined;
  vi.stubGlobal("fetch", vi.fn(async (_input: string | URL | Request, init?: RequestInit) => {
    body = JSON.parse(String(init?.body)) as Record<string, unknown>;
    return new Response("busy", { status: 503 });
  }));

  const client = createOpenAiCompatibleClient(options);
  await client.structured({ prompt: "decide", toolName: "decision", description: "decide", schema: VerificationResultSchema }, new AbortController().signal).catch(() => undefined);
  expect(body).toMatchObject({ chat_template_kwargs: { enable_thinking: false } });
  expect(body).not.toHaveProperty("reasoning_effort");
});

it.each([true, false])("overrides the client thinking default for one generation call: %s", async (thinking) => {
  let body: Record<string, unknown> | undefined;
  vi.stubGlobal("fetch", vi.fn(async (_input: string | URL | Request, init?: RequestInit) => {
    body = JSON.parse(String(init?.body)) as Record<string, unknown>;
    const chunks = [
      { choices: [{ delta: { role: "assistant", content: "ok" }, finish_reason: "stop" }], usage: { prompt_tokens: 1, completion_tokens: 1 } },
    ];
    return new Response(chunks.map((chunk) => `data: ${JSON.stringify(chunk)}\n\n`).join("") + "data: [DONE]\n\n", { status: 200, headers: { "content-type": "text/event-stream" } });
  }));

  const client = createOpenAiCompatibleClient({ ...options, thinking: "model" });
  await expect(client.complete({ prompt: "hello", thinking }, new AbortController().signal)).resolves.toBe("ok");
  expect(body).toMatchObject({ chat_template_kwargs: { enable_thinking: thinking } });
});

it("leaves the model's thinking default when thinking: \"model\"", async () => {
  let body: Record<string, unknown> | undefined;
  vi.stubGlobal("fetch", vi.fn(async (_input: string | URL | Request, init?: RequestInit) => {
    body = JSON.parse(String(init?.body)) as Record<string, unknown>;
    const chunks = [
      { choices: [{ delta: { role: "assistant", content: "o" } }] },
      { choices: [{ delta: { content: "k" }, finish_reason: "stop" }], usage: { prompt_tokens: 1, completion_tokens: 1 } },
    ];
    return new Response(chunks.map((chunk) => `data: ${JSON.stringify(chunk)}\n\n`).join("") + "data: [DONE]\n\n", { status: 200, headers: { "content-type": "text/event-stream" } });
  }));

  const client = createOpenAiCompatibleClient({ ...options, thinking: "model" });
  await expect(client.complete({ prompt: "hello" }, new AbortController().signal)).resolves.toBe("ok");
  expect(body).toMatchObject({ stream: true });
  expect(body).not.toHaveProperty("chat_template_kwargs");
  expect(body).not.toHaveProperty("reasoning_effort");
});

const unavailable = (status = 400) => new Response(JSON.stringify({ error: { message: "Invalid model name passed in model=retired. secret-key-must-not-escape", code: status } }), { status, headers: { "content-type": "application/json" } });

it.each([400, 404])("does not discover or switch models after invalid-model HTTP %s", async (status) => {
  const fetch = vi.fn<typeof globalThis.fetch>(async () => unavailable(status));
  vi.stubGlobal("fetch", fetch);
  const client = createOpenAiCompatibleClient({ ...options, model: "retired" });
  await expect(client.complete({ prompt: "hello" }, new AbortController().signal)).rejects.toMatchObject({ code: "MODEL_PROTOCOL" });
  expect(fetch).toHaveBeenCalledTimes(1);
  expect(JSON.parse(fetch.mock.calls[0][1]!.body as string)).toMatchObject({ model: "retired" });
});

it.each([
  [400, "invalid messages"], [401, "Invalid model"], [403, "Invalid model"], [429, "rate limited"], [500, "Invalid model"],
])("does not switch models for HTTP %s: %s", async (status, message) => {
  const fetch = vi.fn(async () => new Response(JSON.stringify({ error: { message } }), { status: Number(status), headers: { "content-type": "application/json" } }));
  vi.stubGlobal("fetch", fetch);
  const client = createOpenAiCompatibleClient({ ...options, model: "retired" });
  await expect(client.complete({ prompt: "hello" }, new AbortController().signal)).rejects.toMatchObject({ code: status === 401 || status === 403 ? "MODEL_AUTH" : "MODEL_PROTOCOL" });
  expect(fetch).toHaveBeenCalledTimes(1);
});

it("does not replay a partially received answer or log raw streaming errors", async () => {
  const consoleError = vi.spyOn(console, "error").mockImplementation(() => undefined);
  try {
    const fetch = vi.fn(async () => new Response(new ReadableStream({
      start(controller) { controller.enqueue(new TextEncoder().encode(`data: ${JSON.stringify({ choices: [{ delta: { content: "partial" } }] })}\n\n`)); },
      pull(controller) { controller.error(new Error("secret-upstream-detail")); },
    }), { headers: { "content-type": "text/event-stream" } }));
    vi.stubGlobal("fetch", fetch);
    const client = createOpenAiCompatibleClient({ ...options, model: "retired" });
    await expect(Array.fromAsync(client.stream({ prompt: "안녕" }, new AbortController().signal))).rejects.toMatchObject({ code: "MODEL_PROTOCOL" });
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(consoleError).not.toHaveBeenCalled();
  } finally { consoleError.mockRestore(); }
});

it("validates the model-list response shape", async () => {
  vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ data: [{ id: 42 }] }))));
  await expect(listModels("https://gateway.example", "test")).rejects.toMatchObject({ code: "MODEL_PROTOCOL" });
});
