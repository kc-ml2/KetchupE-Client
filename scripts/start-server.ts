import { loadConfig } from "../electron/config.js";
import { startWeb } from "../electron/webAgent.js";
import { startServer } from "../electron/server.js";

loadConfig();

const started = await startServer(process.env);
console.log(`[server] KetchupE HTTPS listening on https://${started.host}:${started.port}`);

const enableWeb = process.env.MARU_KEY_KC_FILE?.trim() || process.env.MARU_KEY_KC?.trim();
const web = enableWeb ? await startWeb(process.env) : undefined;
if (web) console.log(`[server] KC web (no SSO): http://127.0.0.1:${web.port}`);

let shuttingDown = false;
const shutdown = async () => {
  if (shuttingDown) return;
  shuttingDown = true;
  try {
    await Promise.all([started.close(), web?.close()]);
  } finally {
    process.exit(0);
  }
};
process.once("SIGINT", () => void shutdown());
process.once("SIGTERM", () => void shutdown());
