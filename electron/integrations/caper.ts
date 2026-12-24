import { createHash } from "node:crypto";
import { caperQueryForReportDate, readCaperCashStatusJson, type CaperCashStatus } from "../workflows/daily-cash/caperCashStatus.js";

export type CaperConfig = {
  baseUrl: string;
  apiKey: string;
};

export type CaperConfigIssue = {
  code: "missing_env" | "invalid_env";
  message: string;
  variables: readonly string[];
};

export type CaperConfigResult =
  | { ok: true; config: CaperConfig }
  | { ok: false; issues: readonly CaperConfigIssue[] };

/** Reads Caper configuration for a workflow that explicitly requires it. Never log the returned API key. */
export function readCaperConfig(env: NodeJS.ProcessEnv = process.env): CaperConfigResult {
  const baseUrl = env.CAPER_BASE_URL?.trim();
  const apiKey = env.CAPER_API_KEY?.trim();
  const issues: CaperConfigIssue[] = [];
  if (!baseUrl) {
    issues.push({ code: "missing_env", message: "CAPER_BASE_URL이 설정되지 않았습니다.", variables: ["CAPER_BASE_URL"] });
  }
  if (!apiKey) {
    issues.push({ code: "missing_env", message: "CAPER_API_KEY가 설정되지 않았습니다.", variables: ["CAPER_API_KEY"] });
  }
  if (issues.length) return { ok: false, issues };

  let parsed: URL;
  try {
    parsed = new URL(baseUrl!);
  } catch {
    return { ok: false, issues: [{ code: "invalid_env", message: "CAPER_BASE_URL은 유효한 절대 URL이어야 합니다.", variables: ["CAPER_BASE_URL"] }] };
  }
  if (parsed.protocol !== "https:" || parsed.username || parsed.password || parsed.search || parsed.hash) {
    return {
      ok: false,
      issues: [{
        code: "invalid_env",
        message: "CAPER_BASE_URL은 자격증명·쿼리·fragment 없는 HTTPS URL이어야 합니다.",
        variables: ["CAPER_BASE_URL"],
      }],
    };
  }
  return {
    ok: true,
    config: { baseUrl: baseUrl!.replace(/\/+$/, ""), apiKey: apiKey! },
  };
}

export type CaperClientOptions = {
  fetch?: typeof globalThis.fetch;
  timeoutMs?: number;
  maxResponseBytes?: number;
};

export type CaperErrorCode =
  | "CAPER_RESPONSE_INVALID"
  | "CAPER_HTTP_ERROR"
  | "CAPER_NETWORK_ERROR"
  | "CAPER_TIMEOUT";

/** Machine-readable failure policy for the harness; `retryable` is never an automatic retry instruction. */
export class CaperError extends Error {
  constructor(
    readonly code: CaperErrorCode,
    message: string,
    readonly retryable: boolean,
    readonly httpStatus?: number,
    options?: ErrorOptions,
  ) {
    super(message, options);
    this.name = "CaperError";
  }
}

const DEFAULT_TIMEOUT_MS = 30_000;
const DEFAULT_MAX_RESPONSE_BYTES = 5 * 1024 * 1024;

/** Read-only Caper agent-tools client. Construction and errors never include the API key. */
export class CaperClient {
  private readonly fetch: typeof globalThis.fetch;
  private readonly timeoutMs: number;
  private readonly maxResponseBytes: number;

  constructor(private readonly config: CaperConfig, options: CaperClientOptions = {}) {
    this.fetch = options.fetch ?? globalThis.fetch;
    this.timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    this.maxResponseBytes = options.maxResponseBytes ?? DEFAULT_MAX_RESPONSE_BYTES;
    if (!Number.isSafeInteger(this.timeoutMs) || this.timeoutMs <= 0) throw new Error("Caper timeout이 올바르지 않습니다.");
    if (!Number.isSafeInteger(this.maxResponseBytes) || this.maxResponseBytes <= 0) throw new Error("Caper 응답 크기 제한이 올바르지 않습니다.");
  }

  async fetchCashStatus(reportDate: string, parentSignal?: AbortSignal): Promise<CaperCashStatus> {
    const query = caperQueryForReportDate(reportDate);
    const agentTools = this.config.baseUrl.endsWith("/api/agent-tools")
      ? this.config.baseUrl
      : `${this.config.baseUrl}/api/agent-tools`;
    const url = `${agentTools}/erp_cash_status_kc`;
    const controller = new AbortController();
    const abort = () => controller.abort(parentSignal?.reason);
    if (parentSignal?.aborted) abort();
    else parentSignal?.addEventListener("abort", abort, { once: true });
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      controller.abort(new Error("Caper request timeout"));
    }, this.timeoutMs);

    try {
      const response = await this.fetch(url, {
        method: "POST",
        headers: {
          accept: "application/json",
          "content-type": "application/json",
          authorization: `Bearer ${this.config.apiKey}`,
        },
        body: JSON.stringify({ from_dt: query.fromDt, to_dt: query.toDt }),
        signal: controller.signal,
      });
      const declaredLength = Number(response.headers.get("content-length"));
      if (Number.isFinite(declaredLength) && declaredLength > this.maxResponseBytes) {
        throw new CaperError("CAPER_RESPONSE_INVALID", "Caper 응답이 허용 크기를 초과했습니다. 자동 재시도하지 마세요.", false);
      }
      const text = await response.text();
      if (Buffer.byteLength(text, "utf8") > this.maxResponseBytes) {
        throw new CaperError("CAPER_RESPONSE_INVALID", "Caper 응답이 허용 크기를 초과했습니다. 자동 재시도하지 마세요.", false);
      }
      if (!response.ok) {
        const retryable = response.status === 408 || response.status === 429 || response.status >= 500;
        throw new CaperError("CAPER_HTTP_ERROR", `Caper API 요청이 실패했습니다 (HTTP ${response.status}).`, retryable, response.status);
      }
      let payload: unknown;
      try {
        payload = JSON.parse(text);
      } catch (error) {
        throw new CaperError("CAPER_RESPONSE_INVALID", "Caper API가 JSON 응답을 반환하지 않았습니다. 자동 재시도하지 마세요.", false, undefined, { cause: error });
      }
      const responseHash = createHash("sha256").update(text).digest("hex");
      try {
        return readCaperCashStatusJson(payload, query, responseHash);
      } catch (error) {
        throw new CaperError(
          "CAPER_RESPONSE_INVALID",
          "Caper 응답이 계약·금액 검증에 실패했습니다. 같은 요청을 자동 재시도하지 마세요.",
          false,
          undefined,
          { cause: error },
        );
      }
    } catch (error) {
      if (parentSignal?.aborted) throw parentSignal.reason ?? new Error("Caper 요청이 취소되었습니다.");
      if (timedOut) throw new CaperError("CAPER_TIMEOUT", `Caper API 요청 시간이 초과했습니다 (${this.timeoutMs}ms).`, true);
      if (error instanceof CaperError) throw error;
      if (error instanceof TypeError && error.message === "fetch failed") {
        throw new CaperError("CAPER_NETWORK_ERROR", "Caper API에 연결하지 못했습니다. 네트워크 또는 VPN 연결을 확인하세요.", true, undefined, { cause: error });
      }
      throw error;
    } finally {
      clearTimeout(timer);
      parentSignal?.removeEventListener("abort", abort);
    }
  }
}
