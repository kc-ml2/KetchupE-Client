import https from "node:https";
import { openCredential } from "./credential.js";
import { X509Certificate, createPrivateKey } from "node:crypto";
import type { StreamEvent, SubmitResult, WorkflowResponseResult } from "../src/types.js";

export type ClientConfig = {
  serverUrl: string;
  maruKey: string;
  ca: string;
  cert: string;
  key: string;
};

export type RemoteAgentBackend = {
  init: () => Promise<void>;
  submit: (input: string) => Promise<SubmitResult>;
  respondWorkflow: (input: unknown) => Promise<WorkflowResponseResult>;
  close: () => Promise<void>;
};

export function parseClientConfig(text: string, address: string, password: string): ClientConfig {
  const url = new URL(address);
  if (url.protocol !== "https:" || url.username || url.password || url.search || url.hash || url.pathname !== "/") {
    throw new Error("HTTPS 서버 주소를 확인하세요.");
  }
  const { maruKey, ca, cert, key } = openCredential(text, password);
  if (typeof maruKey !== "string" || !/^[!-~]{1,4096}$/.test(maruKey) || typeof ca !== "string" || typeof cert !== "string" || typeof key !== "string") throw new Error("잘못된 인증 파일");
  const leaf = new X509Certificate(cert);
  const root = new X509Certificate(ca);
  if (!root.ca || !leaf.verify(root.publicKey) || !leaf.checkPrivateKey(createPrivateKey(key))) throw new Error("인증서 검증 실패");
  return { serverUrl: url.origin, ca: root.toString(), cert: leaf.toString(), key, maruKey };
}

export function createRemoteBackend(
  emit: (event: StreamEvent) => void,
  config: ClientConfig,
): RemoteAgentBackend {
  let agent: https.Agent | undefined;
  let closed = false;
  let streamRequest: ReturnType<typeof https.request> | undefined;
  let reconnectTimer: NodeJS.Timeout | undefined;
  let reconnectDelay = 1_000;

  const requestJson = (
    method: string,
    endpoint: string,
    body?: unknown,
    timeoutMs?: number,
  ): Promise<{ status: number; body: unknown }> =>
    new Promise((resolve, reject) => {
      const url = new URL(endpoint, config.serverUrl);
      if (url.origin !== new URL(config.serverUrl).origin) {
        reject(new Error("서버 주소가 일치하지 않습니다."));
        return;
      }
      const payload = body === undefined ? undefined : JSON.stringify(body);
      const req = https.request(url, {
        method,
        agent,
        headers: {
          Accept: "application/json",
          Authorization: `Bearer ${config.maruKey}`,
          ...(payload ? { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(payload) } : {}),
        },
      }, (res) => {
        res.on("error", reject);
        const chunks: Buffer[] = [];
        res.on("data", (chunk: Buffer | string) => chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)));
        res.on("end", () => {
          const text = Buffer.concat(chunks).toString("utf8");
          let parsed: unknown;
          try {
            parsed = text ? JSON.parse(text) : undefined;
          } catch {
            parsed = undefined;
          }
          resolve({ status: res.statusCode ?? 0, body: parsed });
        });
      });
      if (timeoutMs) req.setTimeout(timeoutMs, () => req.destroy(new Error("서버 응답 시간이 초과되었습니다.")));
      req.on("error", reject);
      if (payload) req.write(payload);
      req.end();
    });

  const scheduleReconnect = () => {
    if (closed || reconnectTimer) return;
    reconnectTimer = setTimeout(() => {
      reconnectTimer = undefined;
      reconnectDelay = Math.min(reconnectDelay * 2, 10_000);
      openEventStream();
    }, reconnectDelay);
    reconnectTimer.unref?.();
  };

  let connected = false;
  const openEventStream = (ready?: () => void, failed?: (error: Error) => void) => {
    if (closed || !agent) return;
    const disconnect = () => {
      connected = false;
      if (failed) failed(new Error("서버 인증 또는 연결 실패"));
      else scheduleReconnect();
    };
    const url = new URL("/api/events", config.serverUrl);
    const req = https.request(url, {
      method: "GET",
      agent,
      headers: { Accept: "text/event-stream", Authorization: `Bearer ${config.maruKey}` },
    }, (res) => {
      if (res.statusCode !== 200) {
        res.resume();
        disconnect();
        return;
      }
      connected = true;
      ready?.();
      failed = undefined;
      reconnectDelay = 1_000;
      let buffer = "";
      res.setEncoding("utf8");
      res.on("data", (chunk: string) => {
        buffer += chunk;
        let boundary = buffer.indexOf("\n\n");
        while (boundary >= 0) {
          const block = buffer.slice(0, boundary);
          buffer = buffer.slice(boundary + 2);
          const data = block.split(/\r?\n/)
            .filter((line) => line.startsWith("data:"))
            .map((line) => line.slice(5).trimStart())
            .join("\n");
          if (data) {
            try {
              emit(JSON.parse(data) as StreamEvent);
            } catch {
              // ignore malformed stream event
            }
          }
          boundary = buffer.indexOf("\n\n");
        }
      });
      res.on("error", () => res.destroy());
      res.on("close", disconnect);
    });
    req.setTimeout(45000, () => req.destroy(new Error("스트림 연결 시간 초과")));
    req.on("error", disconnect);
    req.end();
    streamRequest = req;
  };

  return {
    async init() {
      const { ca, cert, key } = config;
      agent = new https.Agent({ ca, cert, key, servername: "ketchupe.internal", keepAlive: true,
        rejectUnauthorized: true, minVersion: "TLSv1.3", maxCachedSessions: 0 });
      try {
        await new Promise<void>((resolve, reject) => openEventStream(resolve, reject));
      } catch (error) {
        closed = true;
        agent.destroy();
        throw error;
      }
    },

    async submit(input: string) {
      if (!connected) return { ok: false, error: "서버 연결을 확인하세요." };
      try {
        const response = await requestJson("POST", "/api/submit", { input });
        if (response.status !== 200 || !response.body || typeof response.body !== "object") {
          const error = (response.body as { error?: unknown } | undefined)?.error;
          return { ok: false, error: typeof error === "string" ? error : `서버 요청 실패 (${response.status})` };
        }
        return response.body as SubmitResult;
      } catch {
        return { ok: false, error: "KetchupE 서버에 연결하지 못했습니다." };
      }
    },

    async respondWorkflow(input: unknown) {
      if (!connected) return { ok: false, error: "서버 연결을 확인하세요." };
      try {
        const response = await requestJson("POST", "/api/workflow/respond", input, 30_000);
        if (response.status !== 200 || !response.body || typeof response.body !== "object") {
          const error = (response.body as { error?: unknown } | undefined)?.error;
          return { ok: false, error: typeof error === "string" ? error : `서버 요청 실패 (${response.status})` };
        }
        return response.body as WorkflowResponseResult;
      } catch {
        return { ok: false, error: "KetchupE 서버에 연결하지 못했습니다." };
      }
    },

    async close() {
      closed = true;
      connected = false;
      if (reconnectTimer) clearTimeout(reconnectTimer);
      reconnectTimer = undefined;
      streamRequest?.destroy();
      streamRequest = undefined;
      agent?.destroy();
      agent = undefined;
    },
  };
}
