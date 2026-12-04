import type { ZodType } from "zod";

/**
 * Reads one JSON object a chat model returned as its decision and validates it with `schema`.
 * Seen from the live model: one closing brace too many, one too few, or a trailing sentence. Try the text as given,
 * then with up to three braces added, each time taking the longest prefix that is one JSON object.
 */
export function parseModelJson<T>(raw: string, schema: ZodType<T>): T {
  const start = raw.indexOf("{");
  for (const text of start < 0 ? [] : ["", "}", "}}", "}}}"].map((extra) => raw.slice(start).trimEnd() + extra)) {
    for (let end = text.lastIndexOf("}"); end > 0; end = text.lastIndexOf("}", end - 1)) {
      let value: unknown;
      try { value = JSON.parse(text.slice(0, end + 1)); } catch { continue; }
      return schema.parse(value);
    }
  }
  throw new Error("model returned no decision");
}
