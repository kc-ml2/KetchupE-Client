// @vitest-environment node
import { afterEach, describe, expect, it, vi } from "vitest";
import { decideChoice, picksFrom } from "./decision.ts";

const settings = { baseURL: "https://gateway.example.com/v1/", apiKey: "k", modelAlias: "clef" };
const signal = new AbortController().signal;
afterEach(() => vi.unstubAllGlobals());

describe("decision model", () => {
  it("sends one typed choice under the given key and validates it against the criteria", async () => {
    const fetcher = vi.fn().mockResolvedValue(Response.json({ answers: { reference: { type: "choice", choice: "c2", confidence: 0.7, probabilities: { c1: 0.2, c2: 0.7, none: 0.1 } } } }));
    vi.stubGlobal("fetch", fetcher);
    const answer = await decideChoice(settings, { request: "용역계약서" }, "reference", { instructions: "고르라", criteria: { c1: "a", c2: "b", none: "없음" } }, signal);
    expect(answer.choice).toBe("c2");
    const body = JSON.parse(fetcher.mock.calls[0][1].body);
    expect(body.questions.reference).toEqual({ type: "choice", instructions: "고르라", criteria: { c1: "a", c2: "b", none: "없음" } });
    expect(body.state).toEqual({ request: "용역계약서" });
  });

  it("rejects a choice outside the criteria", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(Response.json({ answers: { reference: { type: "choice", choice: "c9", confidence: 1, probabilities: { c1: 0, c9: 1 } } } })));
    await expect(decideChoice(settings, {}, "reference", { instructions: "", criteria: { c1: "a" } }, signal)).rejects.toMatchObject({ code: "MODEL_PROTOCOL" });
  });

  it("picks the top choice plus close runners-up, never alongside none", () => {
    expect(picksFrom({ choice: "c1", confidence: 0.5, probabilities: { c1: 0.5, c2: 0.3, c3: 0.1, none: 0.1 } }, { none: "none" })).toEqual(["c1", "c2"]);
    expect(picksFrom({ choice: "none", confidence: 0.6, probabilities: { c1: 0.4, none: 0.6 } }, { none: "none" })).toEqual([]);
    expect(picksFrom({ choice: "c1", confidence: 0.4, probabilities: { c1: 0.4, none: 0.35, c2: 0.25 } }, { none: "none" })).toEqual(["c1", "c2"]);
  });
});
