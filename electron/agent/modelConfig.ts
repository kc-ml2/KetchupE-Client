import { parse } from "yaml";
import { z } from "zod";
import source from "../../llm.config.yaml?raw";

const role = z.strictObject({
  /** Exact model ID; the app never discovers or falls back to another model. */
  model: z.string().trim().min(1),
  /** Empty or ${ENV_VAR}: use the authenticated account's model gateway. */
  baseUrl: z.string().default(""),
  /** Empty or ${ENV_VAR}: use the authenticated account's API key. */
  apiKey: z.string().default(""),
});

const schema = z.strictObject({ generation: role, decision: role });
export type ModelRole = keyof z.infer<typeof schema>;
export type ModelRoleConfig = z.infer<typeof role>;
export type ModelConfig = z.infer<typeof schema>;

export function parseModelConfig(source: string): ModelConfig {
  return schema.parse(parse(source));
}

/** Validate bundled YAML before opening account resources. */
export const modelConfig = parseModelConfig(source);
