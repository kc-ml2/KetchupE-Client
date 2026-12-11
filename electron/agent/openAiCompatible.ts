import { agentErrorMessage } from "../../src/lib/agentErrorMessage.ts";
import { createOpenAICompatible } from "@ai-sdk/openai-compatible";
import { APICallError, generateText, streamText, tool, ToolChoiceViolationError } from "ai";
import { z } from "zod";
import { AgentError, LIMITS, type AgentErrorCode, type AnswerEvent } from "./contracts.ts";
import type { GenerationInput, ModelCallInfo, StructuredGenerationInput } from "./modelClient.ts";

export const DEFAULT_MODEL_BASE_URL = "https://centinels.ml2-alpha.com/v1/";

/** Accepts a bare domain, a URL, or a URL with /v1; returns `https://host[/path]/v1/`. */
export function normalizeBaseURL(input: string): string {
  const trimmed = input.trim();
  if (!trimmed) return DEFAULT_MODEL_BASE_URL;
  const withScheme = /^[a-z]+:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
  const url = new URL(withScheme);
  const path = url.pathname.replace(/\/+$/, "");
  url.pathname = `${path.endsWith("/v1") ? path : `${path}/v1`}/`;
  url.search = "";
  url.hash = "";
  return url.toString();
}

/** GET /models on an OpenAI-compatible gateway, used only to validate fixed configured model IDs. */
export async function listModels(baseURL: string, apiKey: string, signal?: AbortSignal): Promise<string[]> {
  const timeout = AbortSignal.timeout(LIMITS.toolTimeoutMs);
  const response = await fetch(new URL("models", normalizeBaseURL(baseURL)), {
    headers: { Authorization: `Bearer ${apiKey}` },
    signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
  });
  if (response.status === 401 || response.status === 403) throw new AgentError("MODEL_AUTH", "모델 서버 키가 거부되었습니다. services.config.yaml의 generation.apiKey를 확인해 주세요.");
  if (!response.ok) throw new AgentError("MODEL_PROTOCOL", `GET /models failed: ${response.status}`);
  const body = z.object({ data: z.array(z.object({ id: z.string().trim().min(1) })) }).safeParse(await response.json());
  if (!body.success) throw new AgentError("MODEL_PROTOCOL", "모델 목록을 확인하지 못했습니다.");
  return [...new Set(body.data.data.map((item) => item.id))];
}

export function toModelError(error: unknown): AgentError {
  if (error instanceof AgentError) return error;
  if (error instanceof Error && error.name === "AbortError") return new AgentError("CANCELLED", "cancelled");
  if (error instanceof Error && error.name === "TimeoutError") return new AgentError("MODEL_TIMEOUT", "model timed out");
  if (APICallError.isInstance(error)) {
    // 200 means the body broke after headers (stream cut mid-way). The cause is a transport error, never the response body.
    if (error.statusCode === 200) {
      const cause = error.cause instanceof Error ? (error.cause.cause instanceof Error ? error.cause.cause.message : error.cause.message) : "";
      return new AgentError("MODEL_PROTOCOL", `모델 응답 스트림이 중간에 끊겼습니다${cause ? ` (${cause.slice(0, 120)})` : ""}.`);
    }
    if (error.statusCode === undefined) {
      const cause = error.cause instanceof Error ? (error.cause.cause instanceof Error ? error.cause.cause.message : error.cause.message) : "";
      return new AgentError("MODEL_PROTOCOL", `모델 서버 연결이 응답 전에 끊겼습니다${cause ? ` (${cause.slice(0, 120)})` : ""}.`);
    }
    if (error.statusCode === 400 || error.statusCode === 404) return new AgentError("MODEL_PROTOCOL", agentErrorMessage("MODEL_PROTOCOL", ""));
    const code: AgentErrorCode = error.statusCode === 401 || error.statusCode === 403 ? "MODEL_AUTH" : "MODEL_PROTOCOL";
    return new AgentError(code, error.statusCode === 401 ? "모델 인증이 만료되었거나 키가 거부되었습니다. services.config.yaml의 generation.apiKey를 확인해 주세요." : error.statusCode === 403 ? "이 모델에 접근할 권한이 없습니다. 운영자에게 확인해 주세요." : `모델 요청이 실패했습니다 (HTTP ${error.statusCode ?? "unknown"}).`);
  }
  return new AgentError("MODEL_PROTOCOL", "모델에 연결하지 못했거나 응답을 처리하지 못했습니다.");
}

/** Some gateways answer a forced tool call with JSON text instead. Accept that once. */
function extractJsonObject(text: string): unknown {
  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  if (start < 0 || end <= start) throw new AgentError("MODEL_PROTOCOL", "model returned neither tool call nor JSON");
  try {
    return JSON.parse(text.slice(start, end + 1));
  } catch {
    throw new AgentError("MODEL_PROTOCOL", "model returned invalid JSON");
  }
}

/**
 * The gateway can close a pooled keep-alive socket right after a response; the next request then fails instantly with
 * no HTTP status. Resend once on a fresh connection. Any HTTP response (including 5xx) is returned as is, never retried.
 */
export async function fetchWithConnectionRetry(input: string | URL | Request, init?: RequestInit): Promise<Response> {
  try {
    return await fetch(input, init);
  } catch (error) {
    if (init?.signal?.aborted || !(error instanceof TypeError)) throw error;
    return fetch(input, init);
  }
}

const PROVIDER_NAME = "ketchupeOpenAiCompatible";
/**
 * Turns off thinking on the vLLM-served Qwen behind the compatible gateway (passed through as `chat_template_kwargs`).
 * With thinking on, a one-sentence answer took 17s/563 tokens vs 1s/34 off, and long answers hit MODEL_TIMEOUT.
 */
const NO_THINKING = { [PROVIDER_NAME]: { chat_template_kwargs: { enable_thinking: false } } };
const WITH_THINKING = { [PROVIDER_NAME]: { chat_template_kwargs: { enable_thinking: true } } };

export type OpenAiCompatibleOptions = {
  baseUrl: string;
  apiKey: string;
  /** Exact fixed model ID for every call made by this client. */
  model: string;
  onCall?: (info: ModelCallInfo) => void;
  /**
   * `"off"` (default) sends `chat_template_kwargs: { enable_thinking: false }` with every call.
   * `"model"` leaves the model's own thinking default: upstreams that reject the field answer HTTP 400,
   * and an evaluation that compares models must not override the model default.
   */
  thinking?: "off" | "model";
};

export type OpenAiCompatibleClient = {
  readonly lastCall?: ModelCallInfo;
  complete(input: GenerationInput, signal: AbortSignal): Promise<string>;
  stream(input: GenerationInput, signal: AbortSignal): AsyncIterable<AnswerEvent>;
  structured<T>(input: StructuredGenerationInput<T>, signal: AbortSignal): Promise<T>;
};

/** OpenAI-compatible transport only; role names and account configuration live in modelService.ts. */
export function createOpenAiCompatibleClient(options: OpenAiCompatibleOptions): OpenAiCompatibleClient {
  const self = {} as OpenAiCompatibleClient & { lastCall?: ModelCallInfo };
  const defaultProviderOptions = options.thinking === "model" ? undefined : NO_THINKING;
  const providerOptions = (thinking?: boolean) => thinking === undefined ? defaultProviderOptions : thinking ? WITH_THINKING : NO_THINKING;
  const report = (info: ModelCallInfo) => {
    self.lastCall = info;
    options.onCall?.(info);
  };
  function requestModel() {
    const provider = createOpenAICompatible({
      name: PROVIDER_NAME,
      baseURL: normalizeBaseURL(options.baseUrl),
      apiKey: options.apiKey,
      includeUsage: true,
      fetch: fetchWithConnectionRetry,
    });
    return provider(options.model);
  }

  async function structured<T>(input: StructuredGenerationInput<T>, signal: AbortSignal): Promise<T> {
    const startedAt = Date.now();
    const validate = (value: unknown): T => {
      const parsed = input.schema.safeParse(value);
      if (!parsed.success) throw new AgentError(input.toolName === "policy_decision" ? "INVALID_DECISION" : "MODEL_PROTOCOL", `model returned invalid ${input.toolName}`);
      return parsed.data;
    };
    try {
      const result = await generateText({
        model: requestModel(),
        system: input.system,
        prompt: input.prompt,
        abortSignal: signal,
        maxRetries: 0,
        tools: { [input.toolName]: tool({ description: input.description, inputSchema: input.schema }) },
        toolChoice: { type: "tool", toolName: input.toolName },
        providerOptions: providerOptions(input.thinking),
        onLanguageModelCallEnd: ({ usage, finishReason }) => report({
          purpose: input.purpose ?? "policy",
          modelAlias: options.model,
          latencyMs: Date.now() - startedAt,
          promptTokens: usage.inputTokens ?? 0,
          cachedPromptTokens: usage.inputTokenDetails.cacheReadTokens,
          completionTokens: usage.outputTokens ?? 0,
          finishReason,
        }),
      });
      const call = result.toolCalls.find((item) => item.toolName === input.toolName);
      return validate(call ? call.input : extractJsonObject(result.text));
    } catch (error) {
      if (ToolChoiceViolationError.isInstance(error)) {
        const text = error.content.filter((part) => part.type === "text").map((part) => part.text).join("");
        return validate(extractJsonObject(text));
      }
      throw toModelError(error);
    }
  }

  return Object.assign(self, {
    structured,
    async complete(input: GenerationInput, signal: AbortSignal) {
      const startedAt = Date.now();
      try {
        // Streamed so long drafts keep bytes flowing; a silent request is cut at the gateway proxy's ~100s idle limit (HTTP 524).
        const result = streamText({ model: requestModel(), system: input.system, prompt: input.prompt, maxOutputTokens: input.maxOutputTokens, abortSignal: signal, maxRetries: 0, providerOptions: providerOptions(input.thinking), onError: () => undefined });
        let text = "";
        for await (const part of result.fullStream) {
          if (part.type === "text-delta") text += part.text;
          else if (part.type === "error") throw part.error;
        }
        const usage = await result.usage;
        report({ purpose: input.purpose ?? "answer", modelAlias: options.model, latencyMs: Date.now() - startedAt, promptTokens: usage.inputTokens ?? 0, completionTokens: usage.outputTokens ?? 0, finishReason: await result.finishReason });
        return text;
      } catch (error) {
        throw toModelError(error);
      }
    },
    async *stream(input: GenerationInput, signal: AbortSignal) {
      const startedAt = Date.now();
      try {
        const result = streamText({
          model: requestModel(),
          system: input.system,
          prompt: input.prompt,
          abortSignal: signal,
          maxRetries: 0,
          providerOptions: providerOptions(input.thinking),
          onError: () => undefined,
        });
        let ttftMs: number | undefined;
        for await (const part of result.fullStream) {
          if (part.type === "error") throw part.error;
          if (part.type !== "text-delta") continue;
          if (part.text) ttftMs ??= Date.now() - startedAt;
          yield { type: "text_delta", text: part.text };
        }
        const usage = await result.usage;
        const info: ModelCallInfo = {
          purpose: input.purpose ?? "answer",
          modelAlias: options.model,
          latencyMs: Date.now() - startedAt,
          promptTokens: usage.inputTokens ?? 0,
          cachedPromptTokens: usage.inputTokenDetails.cacheReadTokens,
          completionTokens: usage.outputTokens ?? 0,
          finishReason: await result.finishReason,
          ttftMs,
        };
        report(info);
        yield { type: "completed", promptTokens: info.promptTokens, completionTokens: info.completionTokens };
      } catch (error) {
        throw toModelError(error);
      }
    },
  });
}
