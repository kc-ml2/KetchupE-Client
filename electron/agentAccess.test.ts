import { createServer } from "node:http";
import { expect, it, vi } from "vitest";
import { createAgentBackend } from "./agentBackend.js";

it("offers only profile-authorized tools to the model", async () => {
  const offered: string[][] = [];
  const model = createServer(async (req, res) => {
    let text = "";
    for await (const chunk of req) text += chunk;
    const payload = JSON.parse(text);
    offered.push(payload.tools.map((tool: { function: { name: string } }) => tool.function.name).sort());
    res.writeHead(200, { "Content-Type": "text/event-stream" });
    const answer = { id: "test", choices: [{ index: 0, delta: { role: "assistant", content: "ok" }, finish_reason: "stop" }] };
    res.end(`data: ${JSON.stringify(answer)}\n\ndata: [DONE]\n\n`);
  });
  await new Promise<void>(resolve => model.listen(0, "127.0.0.1", resolve));
  const { port } = model.address() as { port: number };
  vi.stubEnv("OPENAI_COMPATIBLE_BASE_URL", `http://127.0.0.1:${port}/v1`);
  vi.stubEnv("OPENAI_COMPATIBLE_MODEL", "test");
  vi.stubEnv("OPENAI_COMPATIBLE_API_KEY", "test");
  try {
    const basic = ["mcp__maru__browse_storage", "mcp__maru__find_storage"];
    for (const profile of ["kc", "desktop", "finance"] as const) {
      const agent = createAgentBackend(() => {}, undefined, { profile, maruKey: "test" });
      try {
        expect(await agent.submit("hello")).toMatchObject({ ok: true });
        expect(offered.pop()).toEqual(profile === "finance" ? ["daily_cash", "excel_create", ...basic] : basic);
      } finally { await agent.close(); }
    }
  } finally {
    vi.unstubAllEnvs();
    model.close();
    model.closeAllConnections();
  }
}, 15000);
