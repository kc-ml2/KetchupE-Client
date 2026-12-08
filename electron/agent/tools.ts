import { AgentError, type AgentErrorCode, type ExternalDocumentRef } from "./contracts.ts";
import type { TrolleyDiscoveryTool } from "./trolley.ts";

export type ExternalCallResult = {
  data?: unknown;
  summary: string;
  documents: ExternalDocumentRef[];
  excerpts?: Array<{ document: ExternalDocumentRef; text: string }>;
};

/** Retrieval surface the harness depends on; every source is remote (MARU / Trolley). */
export interface SearchTools {
  trolley?: { call(tool: TrolleyDiscoveryTool, signal: AbortSignal): Promise<ExternalCallResult> };
  maru?: {
    call(tool: "browse_storage" | "find_storage", args: Record<string, unknown>, signal: AbortSignal): Promise<ExternalCallResult>;
    readDocument(document: ExternalDocumentRef, signal: AbortSignal): Promise<{ document: ExternalDocumentRef; text: string }>;
    searchExcerpts?(question: string, excludedStorageIds: string[], signal: AbortSignal): Promise<Array<{ document: ExternalDocumentRef; text: string }>>;
  };
}

export function normalizeQuery(query: string): string {
  return query.normalize("NFC").toLowerCase().replace(/\s+/g, " ").trim();
}

export async function withTimeout<T>(promise: Promise<T>, ms: number, code: AgentErrorCode, signal?: AbortSignal): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let onAbort: (() => void) | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new AgentError(code, `timed out after ${ms}ms`)), ms);
    onAbort = () => reject(new AgentError("CANCELLED", "cancelled"));
    signal?.addEventListener("abort", onAbort, { once: true });
    if (signal?.aborted) onAbort();
  });
  try {
    return await Promise.race(signal?.aborted ? [timeout, promise] : [promise, timeout]);
  } finally {
    clearTimeout(timer);
    if (onAbort) signal?.removeEventListener("abort", onAbort);
  }
}
