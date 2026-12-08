// @vitest-environment node
import { afterEach, expect, it, vi } from "vitest";
import { validateAccountModels } from "./validateModels.ts";

const keys = { litellm: { base_url: "https://account.example/gateway", api_key: "account-secret" }, maru: { base_url: "https://account.example/maru", api_key: "maru-secret" }, mock: false };
const role = (model: string) => ({ model, baseUrl: "", apiKey: "" });
const config = { decision: role("clef-flash"), generation: role("loki") };
const response = (ids: string[]) => Response.json({ data: ids.map(id => ({ id })) });
afterEach(() => vi.unstubAllGlobals());

it("accepts fixed models even when the account exposes additional models", async () => {
  const fetcher = vi.fn().mockResolvedValue(response(["clef-flash", "loki", "extra"]));
  vi.stubGlobal("fetch", fetcher);
  await expect(validateAccountModels(keys, config)).resolves.toBeUndefined();
  expect(fetcher).toHaveBeenCalledTimes(1);
  expect(String(fetcher.mock.calls[0][0])).toBe("https://account.example/gateway/v1/models");
  expect(fetcher.mock.calls[0][1].headers.Authorization).toBe("Bearer account-secret");
});

it("reports all missing roles and compares IDs case-sensitively", async () => {
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(response(["Loki"])));
  await expect(validateAccountModels(keys, config)).rejects.toThrow("generation.model=loki, decision.model=clef-flash");
});

it("checks each role against its own endpoint and key", async () => {
  const fetcher = vi.fn().mockImplementation(async (url) => Response.json({ data: [{ id: String(url).includes("decision") ? "router" : "writer" }] }));
  vi.stubGlobal("fetch", fetcher);
  await expect(validateAccountModels(keys, {
    generation: { model: "writer", baseUrl: "https://generation.example", apiKey: "generation-key" },
    decision: { model: "router", baseUrl: "https://decision.example", apiKey: "decision-key" },
  })).resolves.toBeUndefined();
  expect(fetcher).toHaveBeenCalledTimes(2);
  expect(fetcher.mock.calls.map(([, init]) => init.headers.Authorization).sort()).toEqual(["Bearer decision-key", "Bearer generation-key"]);
});

it.each([401, 500])("blocks activation on HTTP %s without exposing upstream secrets", async (status) => {
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response("account-secret", { status })));
  await expect(validateAccountModels(keys, config)).rejects.toThrow("모델 목록을 확인하지 못했습니다");
});

it("blocks activation when the list cannot be read", async () => {
  vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("account-secret")));
  await expect(validateAccountModels(keys, config)).rejects.toThrow("모델 목록을 확인하지 못했습니다");
});
