import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { parseServiceConfig } from "../electron/agent/serviceConfigCore.ts";

/** Standalone diagnostics read the same file without relying on Vite's ?raw loader. */
export const scriptServiceConfig = parseServiceConfig(readFileSync(resolve("services.config.yaml"), "utf8"));
