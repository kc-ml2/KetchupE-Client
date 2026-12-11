// @vitest-environment node
import { expect, it } from "vitest";
import { parseServiceConfig, requireServiceConnection, serviceConfig } from "./serviceConfig.ts";

const valid = `generation:
  model: writer
decision:
  model: router
  baseUrl: https://decision.example
  apiKey: decision-key
maru:
  baseUrl: https://maru.example/mcp
  apiKey: maru-key
`;

it("loads desktop services from one YAML file", () => {
  expect(serviceConfig.generation.model).toBe("Qwen4-35B-A3B-oQ6e-mtp");
  expect(serviceConfig.decision.model).toBe("clef-oQ8e");
  expect(serviceConfig.maru).toEqual({ baseUrl: "http://localhost:8000/mcp", apiKey: "" });
});

it("accepts direct role settings and defaults omitted role endpoints/keys", () => {
  const config = parseServiceConfig(valid);
  expect(config.generation).toEqual({ model: "writer", baseUrl: "", apiKey: "" });
  expect(config.decision).toEqual({ model: "router", baseUrl: "https://decision.example", apiKey: "decision-key" });
  expect(config.maru.baseUrl).toBe("https://maru.example/mcp");
});

it("requires direct local connection settings without a broker fallback", () => {
  expect(requireServiceConnection({ baseUrl: "https://config.example/mcp", apiKey: "config-key" }, "maru"))
    .toEqual({ baseUrl: "https://config.example/mcp", apiKey: "config-key" });
  expect(requireServiceConnection({ baseUrl: "http://localhost:8000/mcp", apiKey: "" }, "maru"))
    .toEqual({ baseUrl: "http://localhost:8000/mcp", apiKey: "" });
  expect(() => requireServiceConnection({ baseUrl: "", apiKey: "" }, "maru")).toThrow("maru.baseUrl");
  expect(() => requireServiceConnection({ baseUrl: "http://localhost:9000", apiKey: "" }, "generation")).toThrow("generation.apiKey");
});

it.each([
  valid.replace("model: writer", "model: writer\n  document: other"),
  valid.replace("model: writer", "model: \"\""),
  valid.replace("model: writer", "model: 42"),
  valid + "providers: {}\n",
  valid.replace("model: writer", "model: writer\n  model: duplicate"),
  valid.replace("maru:\n  baseUrl: https://maru.example/mcp\n  apiKey: maru-key\n", ""),
])("rejects invalid or incomplete service YAML", (source) => {
  expect(() => parseServiceConfig(source)).toThrow();
});
