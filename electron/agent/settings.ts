import { serviceConfig, TELEMETRY_CONTENT_MODES, type TelemetryContentMode } from "./serviceConfig.ts";
export { TELEMETRY_CONTENT_MODES } from "./serviceConfig.ts";
export type { TelemetryContentMode } from "./serviceConfig.ts";

/** Service-owned telemetry. Normal desktop connections come only from services.config.yaml. */
export type TelemetrySettings = {
  endpoint: string;
  token?: string;
  contentMode: TelemetryContentMode;
  environment: string;
  tenantId: string;
  /** Policy variant override; empty → deterministic assignment by install id. */
  variant: string;
};

export function loadTelemetrySettings(): TelemetrySettings {
  const configured = serviceConfig.telemetry;
  // dev:observe starts a loopback gateway after Vite has loaded the YAML. This override never applies to production builds.
  const development = process.env.NODE_ENV === "development";
  const override = (key: string) => development ? process.env[key]?.trim() || undefined : undefined;
  const requestedMode = override("KETCHUPE_TELEMETRY_CONTENT_MODE") ?? configured.contentMode;
  const contentMode = TELEMETRY_CONTENT_MODES.includes(requestedMode as TelemetryContentMode)
    ? requestedMode as TelemetryContentMode
    : "ops";
  return {
    endpoint: override("KETCHUPE_OTLP_ENDPOINT") ?? configured.endpoint.trim(),
    token: (override("KETCHUPE_OTLP_TOKEN") ?? configured.token.trim()) || undefined,
    contentMode,
    environment: (override("KETCHUPE_ENVIRONMENT") ?? configured.environment.trim()) || "production",
    tenantId: (override("KETCHUPE_TENANT_ID") ?? configured.tenantId.trim()) || "public",
    variant: override("KETCHUPE_VARIANT") ?? configured.variant,
  };
}
