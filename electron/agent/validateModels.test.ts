// @vitest-environment node
import { afterEach, expect, it, vi } from "vitest";
import { validateAccountModels } from "./validateModels.ts";

const workflow = vi.hoisted(() => ({ CLEF_ENABLED: false }));
vi.mock("../../src/config/workflow.ts", () => workflow);

const keys = { litellm: { base_url: "https://account.example/gateway", api_key: "account-secret" }, maru: { base_url: "https://account.example/maru", api_key: "maru-secret" }, mock: false };
const config = { decision: { default: "clef-flash" }, generation: { default: "loki", document: "writer" } };
const response = (ids: string[]) => Response.json({ data: ids.map(id => ({ id })) });
afterEach(() => {
  workflow.CLEF_ENABLED = false;
  vi.unstubAllGlobals();
});

it("accepts the generation models without requiring the disabled Clef model", async () => {
  const fetcher = vi.fn().mockResolvedValue(response(["loki", "writer", "extra"]));
  vi.stubGlobal("fetch", fetcher);
  await expect(validateAccountModels(keys, config)).resolves.toBeUndefined();
  expect(fetcher).toHaveBeenCalledTimes(1);
  expect(String(fetcher.mock.calls[0][0])).toBe("https://account.example/gateway/v1/models");
  expect(fetcher.mock.calls[0][1].headers.Authorization).toBe("Bearer account-secret");
});

it("reports all missing categories including Clef when enabled and compares IDs case-sensitively", async () => {
  workflow.CLEF_ENABLED = true;
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(response(["Loki"])));
  await expect(validateAccountModels(keys, config)).rejects.toThrow("decision.default=clef-flash, generation.default=loki, generation.document=writer");
});

it("checks the effective document default when the override is omitted", async () => {
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(response(["clef-flash", "loki"])));
  await expect(validateAccountModels(keys, { decision: config.decision, generation: { default: "loki" } })).resolves.toBeUndefined();
});

it.each([401, 500])("blocks activation on HTTP %s without exposing upstream secrets", async (status) => {
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response("account-secret", { status })));
  await expect(validateAccountModels(keys, config)).rejects.toThrow("서버의 모델 목록을 확인하지 못했습니다");
});

it("blocks activation when the list cannot be read", async () => {
  vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("account-secret")));
  await expect(validateAccountModels(keys, config)).rejects.toThrow("서버의 모델 목록을 확인하지 못했습니다");
});
