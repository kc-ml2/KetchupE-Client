import { parse } from "yaml";
import { z } from "zod";

const text = z.string().default("");
const modelRole = z.strictObject({
  /** Exact model ID; the app never discovers or falls back to another model. */
  model: z.string().trim().min(1),
  /** Empty: use the authenticated account's model gateway. */
  baseUrl: text,
  /** Empty: use the authenticated account's API key. */
  apiKey: text,
});
const connection = z.strictObject({ baseUrl: text, apiKey: text });

const schema = z.strictObject({
  generation: modelRole,
  decision: modelRole,
  maru: connection,
});

export type ModelRoleConfig = z.infer<typeof modelRole>;
export type ServiceConnectionConfig = z.infer<typeof connection>;
export type ServiceConfig = z.infer<typeof schema>;
export type ModelConfig = Pick<ServiceConfig, "generation" | "decision">;

export function parseServiceConfig(source: string): ServiceConfig {
  return schema.parse(parse(source));
}

export function requireServiceConnection(
  role: ServiceConnectionConfig,
  name: "generation" | "decision" | "maru",
): { baseUrl: string; apiKey: string } {
  const baseUrl = role.baseUrl.trim();
  const apiKey = role.apiKey.trim();
  if (!baseUrl) throw new Error(`services.config.yaml에 ${name}.baseUrl을 설정하세요.`);
  if (name !== "maru" && !apiKey) throw new Error(`services.config.yaml에 ${name}.apiKey를 설정하세요.`);
  return { baseUrl, apiKey };
}
