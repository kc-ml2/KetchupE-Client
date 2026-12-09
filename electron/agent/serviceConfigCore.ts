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

export const TELEMETRY_CONTENT_MODES = ["ops", "redacted_eval", "internal_full"] as const;
export type TelemetryContentMode = (typeof TELEMETRY_CONTENT_MODES)[number];

const schema = z.strictObject({
  generation: modelRole,
  decision: modelRole,
  maru: connection,
  trolley: connection,
  telemetry: z.strictObject({
    endpoint: text,
    token: text,
    contentMode: z.enum(TELEMETRY_CONTENT_MODES).default("ops"),
    environment: z.string().default("production"),
    tenantId: z.string().default("public"),
    variant: text,
  }),
  libreOffice: z.strictObject({ path: text }),
});

export type ModelRoleConfig = z.infer<typeof modelRole>;
export type ServiceConnectionConfig = z.infer<typeof connection>;
export type ServiceConfig = z.infer<typeof schema>;
export type ModelConfig = Pick<ServiceConfig, "generation" | "decision">;

export function parseServiceConfig(source: string): ServiceConfig {
  return schema.parse(parse(source));
}

export function resolveServiceConnection(
  role: ServiceConnectionConfig,
  fallback: { baseUrl: string; apiKey: string },
): { baseUrl: string; apiKey: string } {
  return {
    baseUrl: role.baseUrl.trim() || fallback.baseUrl,
    apiKey: role.apiKey.trim() || fallback.apiKey,
  };
}
