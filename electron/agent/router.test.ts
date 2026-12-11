// @vitest-environment node
import { afterEach, describe, expect, it, vi } from "vitest";
import { decideChoice, type DecideChoice, type DecisionMessages, type DecisionSettings } from "./decision.ts";
import { CHAT_ROUTE, RAG_ROUTE, routeMessage } from "./router.ts";

const signal = new AbortController().signal;
const settings = { baseUrl: "https://gateway.example.com/v1/", apiKey: "test-key", model: "clef" };
const decideWith = (role: DecisionSettings): DecideChoice => (state, question, requestSignal, messages?: Partial<DecisionMessages>) => decideChoice(role, state, question, requestSignal, messages);
const decide = decideWith(settings);
const reply = (choice = "chat", probabilities: Record<string, number> = { chat: 0.9, rag: 0.1 }) => ({ answers: { choice: { type: "choice", choice, confidence: 0.9, probabilities } } });
afterEach(() => vi.unstubAllGlobals());

describe("decision-based workflow routing", () => {
  it("sends all manifests and context as typed choices, independently of the generation model", async () => {
    const fetcher = vi.fn().mockResolvedValue(Response.json(reply("summary", { chat: 0.05, rag: 0.05, summary: 0.9 })));
    vi.stubGlobal("fetch", fetcher);
    const routes = [CHAT_ROUTE, RAG_ROUTE, { id: "summary", description: "요약", matches: () => false, examples: ["핵심만 정리"], requiredInputs: ["원문"] }];
    const context = { recentMessages: [{ role: "assistant" as const, content: "지난달 비용 분석 결과", runKind: "excel_work" }] };
    const custom = decideWith({ ...settings, baseUrl: "https://gateway.example.com", model: "custom-clef" });
    expect(await routeMessage(custom, "짧게 줄여줘", signal, routes, context)).toBe("summary");
    const [url, options] = fetcher.mock.calls[0];
    expect(String(url)).toBe("https://gateway.example.com/v1/systemone");
    expect(options.headers.Authorization).toBe("Bearer test-key");
    expect(options.method).toBe("POST");
    const body = JSON.parse(options.body);
    expect(body.model).toBe("custom-clef");
    expect(body.state).toEqual({ message: "짧게 줄여줘", context });
    expect(Object.keys(body.questions.choice.criteria)).toEqual(["chat", "rag", "summary"]);
    for (const text of ["핵심만 정리", "원문"]) expect(body.questions.choice.criteria.summary).toContain(text);
    expect(body.questions.choice.instructions).toContain("설명·방법·개념");
    expect(options.signal).toBeInstanceOf(AbortSignal);
  });

  it("uses the typed choice for questions and execution requests", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValueOnce(Response.json(reply())).mockResolvedValueOnce(Response.json(reply("rag", { chat: 0.05, rag: 0.9 }))));
    expect(await routeMessage(decide, "운전자본이란?", signal)).toBe("chat");
    expect(await routeMessage(decide, "회사 규정을 찾아줘", signal)).toBe("rag");
  });

  it.each([
    ["운전자본이 뭐야?", "chat"],
    ["일일자금일보 작성 방법을 설명해줘", "chat"],
    ["우리 회사 출장비 규정 알려줘", "rag"],
    ["오늘 일일자금일보 작성해줘", "daily_cash"],
    ["거래처별 미수금 집계를 기준부터 같이 정하면서 만들어보자", "excel_work"],
  ])("passes all capabilities and obeys the decision role for %s", async (message, choice) => {
    const routes = [CHAT_ROUTE, RAG_ROUTE,
      { id: "daily_cash", description: "일일자금일보 작성" },
      { id: "excel_work", description: "엑셀 업무를 기준을 구체화하며 실행" }];
    const probabilities = Object.fromEntries(routes.map(({ id }) => [id, id === choice ? 1 : 0]));
    const fetcher = vi.fn().mockResolvedValue(Response.json(reply(choice, probabilities)));
    vi.stubGlobal("fetch", fetcher);
    expect(await routeMessage(decide, message, signal, routes)).toBe(choice);
    const body = JSON.parse(fetcher.mock.calls[0][1].body);
    expect(Object.keys(body.questions.choice.criteria)).toEqual(routes.map(({ id }) => id));
    expect(body.questions.choice.instructions).toContain("전용 기능이 없는 엑셀 업무");
    expect(body.questions.choice.instructions).toContain("현재 요청을 우선");
  });

  it.each([
    reply("unknown"), {}, { answers: { choice: { choice: "chat" } } },
    reply("chat", { chat: 1 }),
    reply("chat", { chat: 0.9, rag: 0.1, unknown: 0 }),
    reply("chat", { chat: 2, rag: -1 }),
  ])("rejects malformed or unregistered decisions without starting a workflow", async (body) => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(Response.json(body)));
    await expect(routeMessage(decide, "실행해", signal)).rejects.toMatchObject({ code: "MODEL_PROTOCOL" });
  });

  it.each([400, 401, 403, 404, 500])("reports HTTP %s without retrying or silently falling back", async (status) => {
    const fetcher = vi.fn().mockResolvedValue(new Response("secret upstream details", { status }));
    vi.stubGlobal("fetch", fetcher);
    await expect(routeMessage(decide, "실행해", signal)).rejects.toMatchObject({ code: status === 401 || status === 403 ? "MODEL_AUTH" : "TOOL_UNAVAILABLE" });
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it("points HTTP 400 failures to YAML without exposing upstream details", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response("secret upstream details", { status: 400 })));
    const error = await routeMessage(decide, "실행해", signal).catch((error: Error) => error);
    expect(error).toBeInstanceOf(Error);
    expect((error as Error).message).toContain("services.config.yaml의 decision.model");
    expect((error as Error).message).not.toContain("secret upstream details");
  });

  it("does not expose transport errors or credentials", async () => {
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("secret-key")));
    await expect(routeMessage(decide, "실행해", signal)).rejects.toThrow("연결하지 못");
  });

  it("preserves cancellation and timeout, including a late response", async () => {
    const controller = new AbortController();
    vi.stubGlobal("fetch", vi.fn().mockImplementation(async () => { controller.abort(); return Response.json(reply()); }));
    await expect(routeMessage(decide, "실행해", controller.signal)).rejects.toMatchObject({ code: "CANCELLED" });
    await expect(routeMessage(decide, "실행해", AbortSignal.abort(new DOMException("timeout", "TimeoutError")))).rejects.toMatchObject({ code: "MODEL_TIMEOUT" });
  });

  it("bypasses the model for explicit IDs and a single route, but rejects unknown IDs and empty routes", async () => {
    const fetcher = vi.fn(); vi.stubGlobal("fetch", fetcher);
    const noKey = decideWith({ ...settings, apiKey: undefined });
    expect(await routeMessage(noKey, "$rag 문서 검색", signal)).toBe("rag");
    expect(await routeMessage(noKey, "안녕", signal, [CHAT_ROUTE])).toBe("chat");
    await expect(routeMessage(noKey, "$missing 실행", signal)).rejects.toThrow("등록되지 않은");
    await expect(routeMessage(noKey, "안녕", signal, [])).rejects.toThrow("at least one");
    await expect(routeMessage(noKey, "안녕", signal)).rejects.toMatchObject({ code: "MODEL_AUTH" });
    expect(fetcher).not.toHaveBeenCalled();
  });
});
