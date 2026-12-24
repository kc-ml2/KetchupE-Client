import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import https from "node:https";
import { tmpdir } from "node:os";
import path from "node:path";
import { expect, it } from "vitest";
import { startWeb } from "./webAgent.js";
import { startServer } from "./server.js";
import { createRemoteBackend, parseClientConfig } from "./remoteClient.js";

it("authenticates over IP, rejects anonymous requests, and disconnects only revoked clients", async () => {
  const root = mkdtempSync(path.join(tmpdir(), "ketchup-test-"));
  const dir = path.join(root, "pki");
  const env = { ...process.env, KETCHUPE_PKI_DIR: dir, KETCHUPE_SERVER_PORT: "0", KETCHUPE_SERVER_HOST: "127.0.0.1" };
  const password = "test-only-password";
  const run = (...args: string[]) => execFileSync(process.execPath, ["node_modules/vite-node/vite-node.mjs", "scripts/pki.ts", ...args], {
    env: { ...env, KETCHUPE_ISSUE_PASSWORD: password, KETCHUPE_ISSUE_MARU_KEY: `key-${args[1]}` },
  });
  const read = (file: string) => readFileSync(path.join(dir, file), "utf8");
  let server: Awaited<ReturnType<typeof startServer>> | undefined;
  try {
    run("init");
    server = await startServer(env);
    run("issue", "alice", "finance");
    run("issue", "bob");
    const url = `https://127.0.0.1:${server.port}`;
    expect(read("alice.ketchup")).not.toContain("key-alice");
    expect(read("members.json")).not.toContain("key-alice");
    expect(() => parseClientConfig(read("alice.ketchup"), url, "incorrect-password")).toThrow();
    const client = (name: string) => parseClientConfig(read(`${name}.ketchup`), url, password);
    const alice = client("alice");
    const bob = client("bob");
    const get = (endpoint: string, auth: Partial<typeof alice>) => new Promise<import("node:http").IncomingMessage>((resolve, reject) => {
      https.get(url + endpoint, { ...auth, headers: { Authorization: `Bearer ${auth.maruKey}` }, servername: "ketchupe.internal", agent: false }, resolve).on("error", reject);
    });
    await expect(get("/api/me", { ca: alice.ca })).rejects.toThrow();
    expect((await get("/api/me", { ...alice, maruKey: bob.maruKey })).statusCode).toBe(401);
    const backend = createRemoteBackend(() => {}, alice);
    await backend.init();
    await backend.close();
    const stream = await get("/api/events", alice);
    expect(stream.statusCode).toBe(200);
    stream.resume();
    stream.on("error", () => {});
    run("revoke", "alice");
    await expect.poll(() => stream.destroyed, { timeout: 4000 }).toBe(true);
    expect((await get("/api/me", alice)).statusCode).toBe(401);
    expect((await get("/api/me", bob)).statusCode).toBe(200);
  } finally {
    await server?.close();
    rmSync(root, { recursive: true, force: true });
  }
}, 20000);

it("isolates KC browser sessions and denies workflow and profile overrides", async () => {
  const web = await startWeb({ MARU_KEY_KC: "kc-test", KETCHUPE_WEB_PORT: "0" });
  const origin = `http://127.0.0.1:${web.port}`;
  try {
    const stream = () => fetch(`${origin}/api/events`);
    const a = await stream();
    const b = await stream();
    const cookie = a.headers.get("set-cookie")!.split(";")[0];
    expect(cookie).toMatch(/^kc_session=/);
    expect(b.headers.get("set-cookie")).not.toContain(cookie);
    const headers = { origin, cookie, "content-type": "application/json" };
    const post = (route: string) => fetch(`${origin}/api/${route}`, { method: "POST", headers, body: JSON.stringify({ profile: "finance", input: "test" }) });
    expect((await post("workflow/respond")).status).toBe(403);
    expect((await post("submit")).status).toBe(400);
    const resumed = await fetch(`${origin}/api/events`, { headers: { cookie } });
    expect(resumed.headers.has("set-cookie")).toBe(false);
    for (const response of [a, b, resumed]) await response.body?.cancel();
  } finally { await web.close(); }
});
