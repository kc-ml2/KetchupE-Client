import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import dotenv from "dotenv";
import { z } from "zod";

const text = z.string().trim().min(1);
const port = z.number().int().min(1).max(65535);
const configSchema = z.object({
  server: z.object({ host: text.optional(), port: port.optional(), webPort: port.optional() }).strict().optional(),
  llm: z.object({ baseUrl: text, model: text }).strict().optional(),
  maru: z.object({
    baseUrl: text,
    keyFiles: z.object({ kc: text.optional() }).strict().optional(),
    storages: z.object({ finance: text.optional() }).strict().optional(),
  }).strict().optional(),
  caper: z.object({ baseUrl: text }).strict().optional(),
  groupware: z.object({ cdpUrl: text }).strict().optional(),
}).strict();

// Existing deployment overrides take precedence over .env and config.json.
export function loadConfig(root = process.cwd(), env: NodeJS.ProcessEnv = process.env) {
  dotenv.config({ path: join(root, ".env"), quiet: true, processEnv: env });
  const file = join(root, "config.json");
  if (!existsSync(file)) return;
  const config = configSchema.parse(JSON.parse(readFileSync(file, "utf8")));
  const kc = config.maru?.keyFiles?.kc;
  const values = {
    KETCHUPE_SERVER_HOST: config.server?.host,
    KETCHUPE_SERVER_PORT: config.server?.port,
    KETCHUPE_WEB_PORT: config.server?.webPort,
    OPENAI_COMPATIBLE_BASE_URL: config.llm?.baseUrl,
    OPENAI_COMPATIBLE_MODEL: config.llm?.model,
    MARU_BASE_URL: config.maru?.baseUrl,
    MARU_FINANCE_STORAGE_ID: config.maru?.storages?.finance,
    MARU_KEY_KC_FILE: kc && !env.MARU_KEY_KC ? (kc.startsWith("~/") ? join(homedir(), kc.slice(2)) : resolve(root, kc)) : undefined,
    CAPER_BASE_URL: config.caper?.baseUrl,
    KCG_CDP_URL: config.groupware?.cdpUrl,
  };
  for (const [name, value] of Object.entries(values)) {
    if (value !== undefined) env[name] ??= String(value);
  }
}
