import { randomUUID } from "node:crypto";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { readFile } from "node:fs/promises";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { loadConfig } from "./config.js";
import type { Plugin } from "vite";
import type { ChatMessage, StreamEvent } from "../src/types.js";
import { createAgentBackend } from "./agentBackend.js";

function reply(res: ServerResponse, status: number, data: unknown) {
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" });
  res.end(JSON.stringify(data));
}

function conversation(maruKey: string) {
  const clients = new Set<ServerResponse>();
  const messages: ChatMessage[] = [];
  let running = false;
  let activity: Extract<StreamEvent, { type: "activities" }> | undefined;
  let partial = "";
  let touched = Date.now();
  const snapshot = (): StreamEvent => ({ type: "snapshot", messages, running, activity, partial });
  function send(event: StreamEvent, targets: Iterable<ServerResponse> = clients) {
    const data = `data: ${JSON.stringify(event)}\n\n`;
    for (const client of targets) {
      if (client.writableLength > 1024 * 1024) client.destroy();
      else client.write(data);
    }
  }
  const backend = createAgentBackend(event => {
    if (!running) return;
    if (event.type === "activities") {
      activity = { ...event, busy: true };
      if (event.phase === "tools") partial = "";
      send(activity);
    } else if (event.type === "partial" && event.text.trim() !== "storages") {
      partial = event.text;
      send(event);
    }
  }, undefined, { profile: "kc", maruKey });

  async function submit(input: string) {
    running = true;
    const request: ChatMessage = { role: "user", id: randomUUID(), content: input, timestamp: Date.now() };
    messages.push(request);
    send(snapshot());
    const result = await backend.submit(input);
    request.history = result.history;
    messages.push({ id: randomUUID(), timestamp: Date.now(), role: result.ok ? "assistant" : "system",
      content: result.answer ?? "요청을 처리하지 못했습니다. 서버 설정을 확인하세요." });
    running = false;
    partial = "";
    activity = undefined;
    touched = Date.now();
    send(snapshot());
  }
  return {
    expired: () => !running && !clients.size && Date.now() - touched > 30 * 60_000,
    close: backend.close,
    post(input: string, res: ServerResponse) {
      if (running) return reply(res, 409, { ok: false, error: "진행 중인 요청이 있습니다." });
      void submit(input);
      reply(res, 202, { ok: true });
    },
    stream(res: ServerResponse) {
      res.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-store, no-transform", "X-Accel-Buffering": "no" });
      clients.add(res);
      send(snapshot(), [res]);
      const ping = setInterval(() => res.write(": ping\n\n"), 15_000);
      res.on("close", () => { touched = Date.now(); clients.delete(res); clearInterval(ping); });
    },
  };
}

// Temporary KC access: loopback only, no identity/profile supplied by the browser.
function kcKey(env: NodeJS.ProcessEnv) {
  const file = env.MARU_KEY_KC_FILE?.trim();
  const key = file ? readFileSync(file, "utf8").trim() : env.MARU_KEY_KC?.trim();
  if (!key || !/^[!-~]{1,4096}$/.test(key)) throw new Error("웹 전용 MARU_KEY_KC 또는 단일 키 파일이 필요합니다.");
  return key;
}

function webApi(port: number, key: string) {
  const hosts = new Set([`127.0.0.1:${port}`, `localhost:${port}`]);
  const sessions = new Map<string, ReturnType<typeof conversation>>();
  const timer = setInterval(() => {
    for (const [id, session] of sessions) if (session.expired()) {
      sessions.delete(id);
      void session.close();
    }
  }, 60_000);
  timer.unref();
  async function handle(req: IncomingMessage, res: ServerResponse, next: () => void) {
    const host = req.headers.host ?? "";
    const origin = req.headers.origin;
    if (!hosts.has(host) || (origin && origin !== `http://${host}`) || req.headers["sec-fetch-site"] === "cross-site") {
      return reply(res, 403, { ok: false });
    }
    res.setHeader("X-Frame-Options", "DENY");
    if (!req.url?.startsWith("/api/")) return next();
    if (req.url === "/api/workflow/respond") return reply(res, 403, { ok: false });
    const id = req.headers.cookie?.match(/(?:^|;\s*)kc_session=([a-f0-9-]{36})(?:;|$)/)?.[1];
    let session = id && sessions.get(id);
    if (req.method === "GET" && req.url === "/api/events") {
      if (!session) {
        if (sessions.size >= 500) return reply(res, 503, { ok: false });
        const token = randomUUID();
        session = conversation(key);
        sessions.set(token, session);
        res.setHeader("Set-Cookie", `kc_session=${token}; Path=/api; HttpOnly; SameSite=Strict`);
      }
      return session.stream(res);
    }
    if (req.method !== "POST" || req.url !== "/api/submit") return reply(res, 404, { ok: false });
    if (!session || !origin || req.headers["content-type"] !== "application/json") return reply(res, 403, { ok: false });
    try {
      const chunks: Buffer[] = [];
      let size = 0;
      for await (const chunk of req) {
        size += chunk.length;
        if (size > 512 * 1024) throw new Error();
        chunks.push(chunk);
      }
      const input = JSON.parse(Buffer.concat(chunks).toString("utf8"));
      if (typeof input !== "string" || !input.trim()) throw new Error();
      session.post(input.trim(), res);
    } catch { reply(res, 400, { ok: false, error: "입력 형식과 크기를 확인하세요." }); }
  }
  return { handle, async close() {
    clearInterval(timer);
    await Promise.all([...sessions.values()].map(session => session.close()));
    sessions.clear();
  } };
}

export async function startWeb(env: NodeJS.ProcessEnv) {
  const key = kcKey(env);
  const server = createServer();
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(Number(env.KETCHUPE_WEB_PORT ?? 8080), "127.0.0.1", resolve);
  });
  const port = (server.address() as { port: number }).port;
  const api = webApi(port, key);
  server.on("request", (req, res) => void api.handle(req, res, () => {
    const file = req.url === "/" ? "index.html" : req.url?.slice(1) ?? "";
    if (req.method !== "GET" || (file !== "index.html" && !/^assets\/[\w.-]+$/.test(file))) return reply(res, 404, {});
    const types: Record<string, string> = { html: "text/html; charset=utf-8", js: "text/javascript", css: "text/css", png: "image/png", svg: "image/svg+xml", woff2: "font/woff2" };
    void readFile(join("dist-web", file)).then(data => {
      res.writeHead(200, { "Content-Type": types[file.split(".").pop()!] ?? "application/octet-stream" });
      res.end(data);
    }, () => reply(res, 404, {}));
  }));
  return { port, async close() { server.close(); server.closeAllConnections(); await api.close(); } };
}

export function webAgent(): Plugin {
  return {
    name: "ketchupe-local-agent", apply: "serve",
    configureServer(server) {
      const { root, server: config } = server.config;
      if (config.host !== "127.0.0.1" || !config.strictPort) throw new Error("브라우저 모드는 127.0.0.1에서만 실행할 수 있습니다.");
      loadConfig(root);
      const api = webApi(config.port!, kcKey(process.env));
      server.middlewares.use((req, res, next) => void api.handle(req, res, next));
      server.httpServer?.once("close", () => { void api.close(); });
    },
  };
}
