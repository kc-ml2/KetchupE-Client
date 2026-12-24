import { loadConfig } from "../electron/config.js";
import { createMaruExtension } from "../electron/maru.js";

loadConfig();
const queries = process.argv.slice(2);
if (!queries.length) throw new Error("Usage: vite-node scripts/maru-source-diagnose.ts <filename> [...]");
const maru = await createMaruExtension();
try {
  for (const query of queries) {
    const response = await maru.client.callTool("find_storage", { query, search_in: "filename", max_results: 10 }) as {
      isError?: boolean;
      structuredContent?: { results?: Record<string, unknown>[] };
      content?: { type: string; text?: string }[];
    };
    const data = (response.structuredContent ?? JSON.parse(response.content?.find((item) => item.type === "text")?.text ?? "{}")) as { results?: Record<string, unknown>[] };
    console.log(JSON.stringify({
      query,
      isError: response.isError ?? false,
      results: (data.results ?? []).map((item) => ({
        storage_id: item.storage_id,
        storage_name: item.storage_name,
        path: item.path,
        size: item.size,
        downloadStatus: (item.download as { status?: unknown } | undefined)?.status,
        downloadOrigin: (() => {
          const value = (item.download as { url?: unknown } | undefined)?.url;
          if (typeof value !== "string") return undefined;
          try { const url = new URL(value); return `${url.protocol}//${url.host}`; } catch { return "invalid"; }
        })(),
      })),
    }, null, 2));
  }
} finally {
  await maru.client.close();
}
