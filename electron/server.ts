import { createHash } from "node:crypto";
import type { TLSSocket } from "node:tls";
import { members, pkiPath } from "./pki.js";
import { readFile } from "node:fs/promises";
import type { IncomingMessage, ServerResponse } from "node:http";
import { createServer as createHttpsServer } from "node:https";
import path from "node:path";
import type { StreamEvent, SubmitResult, WorkflowResponseResult } from "../src/types.js";
import { createAgentBackend } from "./agentBackend.js";

type AgentBackend = ReturnType<typeof createAgentBackend>;

export type StartedServer = { host: string; port: number; close: () => Promise<void> };

function identity(socket: TLSSocket, dir: string) {
  if (!socket.authorized) return;
  const cert = socket.getPeerCertificate();
  if (!cert?.fingerprint256 || !(Date.parse(cert.valid_to) > Date.now())) return;
  try {
    return members(dir).find(row => row.fingerprint === cert.fingerprint256);
  } catch {
    return undefined; // fail closed during registry failure
  }
}

async function readJsonBody(req: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    size += buffer.length;
    if (size > 512 * 1024) throw new Error("REQUEST_TOO_LARGE");
    chunks.push(buffer);
  }
  return JSON.parse(Buffer.concat(chunks).toString("utf8"));
}

function replyJson(res: ServerResponse, status: number, body: unknown): void {
  if (res.writableEnded) return;
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" });
  res.end(JSON.stringify(body));
}

function sendSse(res: ServerResponse, event: StreamEvent): void {
  if (res.writableEnded || res.destroyed) return;
  if (res.writableLength > 1024 * 1024) {
    res.destroy();
    return;
  }
  res.write(`data: ${JSON.stringify(event)}\n\n`);
}

type Session = {
  backend?: AgentBackend;
  ready?: Promise<void>;
  clients: Set<ServerResponse>;
};

export async function startServer(
  env: NodeJS.ProcessEnv = process.env,
): Promise<StartedServer> {
  const host = env.KETCHUPE_SERVER_HOST?.trim() || "127.0.0.1";
  const port = Number(env.KETCHUPE_SERVER_PORT || 8443);
  if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error("Invalid port");
  const dir = pkiPath(env);
  members(dir);
  const [key, cert, ca] = await Promise.all(["server.key", "server.crt", "ca.crt"].map(file => readFile(path.join(dir, file))));
  const sockets = new Set<TLSSocket>();
  const sessions = new Map<string, Session>();
  const sessionFor = (userId: string): Session => {
    let session = sessions.get(userId);
    if (!session) {
      session = { clients: new Set() };
      sessions.set(userId, session);
    }
    return session;
  };
  const ensureBackend = async (session: Session, profile: "desktop" | "finance", maruKey: string): Promise<AgentBackend> => {
    if (session.backend) return session.backend;
    if (!session.ready) {
      session.ready = (async () => {
        const backend = createAgentBackend((event) => {
          for (const client of session.clients) sendSse(client, event);
        }, undefined, { profile, maruKey });
        await backend.init();
        session.backend = backend;
      })();
      session.ready.catch(() => { session.ready = undefined; });
    }
    await session.ready;
    if (!session.backend) throw new Error("agent backend를 초기화하지 못했습니다.");
    return session.backend;
  };

  const handle = async (req: IncomingMessage, res: ServerResponse) => {
    res.setHeader("X-Frame-Options", "DENY");
    res.setHeader("X-Content-Type-Options", "nosniff");
    const url = new URL(req.url ?? "/", "https://localhost");
    const user = identity(req.socket as TLSSocket, dir);
    if (!user) return replyJson(res, 401, { ok: false, error: "인증이 필요합니다." });
    const maruKey = req.headers.authorization?.match(/^Bearer ([!-~]{1,4096})$/)?.[1];
    const { profile, fingerprint } = user;
    if (!profile || !maruKey || createHash("sha256").update(maruKey).digest("hex") !== user.maruHash) {
      return replyJson(res, 401, { ok: false, error: "인증 파일을 확인하세요." });
    }
    const sessionId = `${fingerprint}:${profile}:${user.maruHash}`;
    if (req.method === "GET" && url.pathname === "/api/me") {
      return replyJson(res, 200, { ok: true, user: { id: user.id } });
    }
    if (req.method === "GET" && url.pathname === "/api/events") {
      const session = sessionFor(sessionId);
      res.writeHead(200, {
        "Content-Type": "text/event-stream",
        "Cache-Control": "no-store, no-transform",
        "X-Accel-Buffering": "no",
        Connection: "keep-alive",
      });
      res.write(": connected\n\n");
      session.clients.add(res);
      const ping = setInterval(() => {
        if (!res.writableEnded) res.write(": ping\n\n");
      }, 15_000);
      res.on("close", () => {
        clearInterval(ping);
        session.clients.delete(res);
        if (!session.clients.size && sessions.get(sessionId) === session) {
          sessions.delete(sessionId);
          void session.ready?.then(() => session.backend?.close()).catch(() => {});
        }
      });
      return;
    }
    if (req.method === "POST" && url.pathname === "/api/submit") {
      if (!req.headers["content-type"]?.startsWith("application/json")) return replyJson(res, 415, { ok: false, error: "JSON 요청이 필요합니다." });
      const body = await readJsonBody(req) as { input?: unknown };
      if (typeof body?.input !== "string" || !body.input.trim()) return replyJson(res, 400, { ok: false, error: "메시지를 입력하세요." });
      const session = sessions.get(sessionId);
      if (!session?.clients.size) return replyJson(res, 409, { ok: false });
      const backend = await ensureBackend(session, profile, maruKey);
      if (!session.clients.size) return replyJson(res, 409, { ok: false });
      const result: SubmitResult = await backend.submit(body.input);
      return replyJson(res, 200, result);
    }
    if (req.method === "POST" && url.pathname === "/api/workflow/respond") {
      if (!req.headers["content-type"]?.startsWith("application/json")) return replyJson(res, 415, { ok: false, error: "JSON 요청이 필요합니다." });
      if (profile !== "finance") return replyJson(res, 403, { ok: false });
      const body = await readJsonBody(req);
      const backend = sessions.get(sessionId)?.backend;
      if (!backend) return replyJson(res, 409, { ok: false });
      const result: WorkflowResponseResult = await backend.respondWorkflow(body);
      return replyJson(res, 200, result);
    }
    return replyJson(res, 404, { ok: false });
  };

  const server = createHttpsServer({ key, cert, ca, requestCert: true, rejectUnauthorized: true,
    minVersion: "TLSv1.3", handshakeTimeout: 10000, requestTimeout: 30000, headersTimeout: 10000 }, (req, res) => {
    void handle(req, res).catch((error) => {
      console.error("[server] request error:", error instanceof Error ? error.name : "unknown");
      replyJson(res, 400, { ok: false, error: "요청을 처리하지 못했습니다." });
    });
  });

  server.maxConnections = 100;
  server.on("secureConnection", socket => {
    sockets.add(socket);
    socket.once("close", () => sockets.delete(socket));
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, host, () => {
      server.off("error", reject);
      resolve();
    });
  });

  const monitor = setInterval(() => {
    for (const socket of sockets) if (!identity(socket, dir)) socket.destroy();
  }, 2000);
  const close = async () => {
    clearInterval(monitor);
    const stopped = new Promise<void>(resolve => server.close(() => resolve()));
    server.closeAllConnections();
    const active = [...sessions.values()];
    sessions.clear();
    for (const session of active) {
      for (const client of session.clients) client.end();
      session.clients.clear();
      await session.ready?.catch(() => {});
      await session.backend?.close();
    }
    await stopped;
  };

  return { host, port: (server.address() as { port: number }).port, close };
}
