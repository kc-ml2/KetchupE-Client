import source from "../../services.config.yaml?raw";
import { parseServiceConfig } from "./serviceConfigCore.ts";

export * from "./serviceConfigCore.ts";

/** The desktop app's only connection/configuration file; loaded into each Vite/Electron bundle that needs it. */
export const serviceConfig = parseServiceConfig(source);
