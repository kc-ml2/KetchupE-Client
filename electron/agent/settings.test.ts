// @vitest-environment node
import { afterEach, expect, it, vi } from "vitest";
import { parseServiceConfig, resolveServiceConnection, serviceConfig } from "./serviceConfig.ts";
import { loadTelemetrySettings } from "./settings.ts";

const telemetryDefaults = structuredClone(serviceConfig.telemetry);
afterEach(() => {
  serviceConfig.telemetry = structuredClone(telemetryDefaults);
  vi.unstubAllEnvs();
});

const valid = `generation:
  model: writer
decision:
  model: router
  baseUrl: https://decision.example
  apiKey: decision-key
maru:
  baseUrl: https://maru.example/mcp
  apiKey: maru-key
trolley:
  baseUrl: https://trolley.example/mcp
  apiKey: trolley-key
telemetry:
  endpoint: ""
  token: ""
  contentMode: ops
  environment: test
  tenantId: public
  variant: ""
libreOffice:
  path: ""
`;

it("loads all desktop services from one YAML file", () => {
  expect(serviceConfig.generation.model).toBe("loki");
  expect(serviceConfig.decision.model).toBe("clef-flash");
  expect(serviceConfig.maru).toEqual({ baseUrl: "", apiKey: "" });
  expect(serviceConfig.trolley.baseUrl).toBe("https://trolley.ml2-alpha.com/mcp/");
  expect(serviceConfig.telemetry.contentMode).toBe("ops");
  expect(serviceConfig.libreOffice.path).toBe("");
});

it("accepts direct role settings and defaults omitted role endpoints/keys", () => {
  const config = parseServiceConfig(valid);
  expect(config.generation).toEqual({ model: "writer", baseUrl: "", apiKey: "" });
  expect(config.decision).toEqual({ model: "router", baseUrl: "https://decision.example", apiKey: "decision-key" });
  expect(config.maru.baseUrl).toBe("https://maru.example/mcp");
});

it("resolves direct connections or authenticated-account fallbacks", () => {
  const fallback = { baseUrl: "https://account.example/mcp", apiKey: "account-key" };
  expect(resolveServiceConnection({ baseUrl: "", apiKey: "" }, fallback)).toEqual(fallback);
  expect(resolveServiceConnection({ baseUrl: "https://config.example/mcp", apiKey: "config-key" }, fallback))
    .toEqual({ baseUrl: "https://config.example/mcp", apiKey: "config-key" });
});

it("reads telemetry from YAML, with only development overrides for dev:observe", () => {
  serviceConfig.telemetry = { ...serviceConfig.telemetry, endpoint: "https://collector.example/v1/traces", token: "yaml-token", environment: "yaml-env" };
  vi.stubEnv("NODE_ENV", "production");
  vi.stubEnv("KETCHUPE_OTLP_ENDPOINT", "http://127.0.0.1:9999/v1/traces");
  expect(loadTelemetrySettings()).toMatchObject({ endpoint: "https://collector.example/v1/traces", token: "yaml-token", environment: "yaml-env" });

  vi.stubEnv("NODE_ENV", "development");
  vi.stubEnv("KETCHUPE_OTLP_TOKEN", "loopback-token");
  expect(loadTelemetrySettings()).toMatchObject({ endpoint: "http://127.0.0.1:9999/v1/traces", token: "loopback-token" });
});

it.each([
  valid.replace("model: writer", "model: writer\n  document: other"),
  valid.replace("model: writer", "model: \"\""),
  valid.replace("model: writer", "model: 42"),
  valid.replace("contentMode: ops", "contentMode: unknown"),
  valid + "providers: {}\n",
  valid.replace("model: writer", "model: writer\n  model: duplicate"),
  valid.replace("maru:\n  baseUrl: https://maru.example/mcp\n  apiKey: maru-key\n", ""),
])("rejects invalid or incomplete service YAML", (source) => {
  expect(() => parseServiceConfig(source)).toThrow();
});
