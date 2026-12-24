import { financeStorage } from "../../financeStorage.js";
import { createHash } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { z } from "zod";
import { CaperClient, readCaperConfig } from "../../integrations/caper.js";
import { fetchHana } from "../../integrations/hana.js";
import type { MaruMcpClient } from "../../maru.js";
import {
  DailyCashSourceError,
  type DailyCashEvidenceSource,
  type DailyCashWorkbookEvidence,
  type MaruFileReference,
} from "./production.js";

import { sheetDate } from "./values.js";
import { extractDailyCashEvidence } from "./extract.js";
import { previousBusinessDay, shiftDate } from "./dates.js";
import type { CashDebug } from "./debug.js";
import { SelectiveWorkbook } from "./selectiveWorkbook.js";
import { readWeekly } from "./weekly.js";

const MAX_WORKBOOK_BYTES = 25 * 1024 * 1024;
const lookupSchema = z.object({
  results: z.array(z.object({
    path: z.string(),
    type: z.string(),
    storage_id: z.string(),
    size: z.number().nonnegative(),
    download: z.object({ status: z.string(), url: z.string().optional() }).passthrough(),
  }).passthrough()),
}).passthrough();

type MaruFile = {
  reference: MaruFileReference;
  name: string;
  bytes: Uint8Array;
  fingerprint: string;
};

function toolJson(result: unknown): unknown {
  const value = result as {
    isError?: boolean;
    structuredContent?: unknown;
    content?: { type: string; text?: string }[];
  };
  if (value.isError) throw new Error("MARU exact 파일 조회에 실패했습니다.");
  if (value.structuredContent !== undefined) return value.structuredContent;
  const text = value.content?.find((item) => item.type === "text")?.text;
  if (!text) throw new Error("MARU 파일 조회 응답이 비어 있습니다.");
  return JSON.parse(text);
}

async function responseBytes(response: Response): Promise<Uint8Array> {
  const declared = Number(response.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > MAX_WORKBOOK_BYTES) throw new Error("MARU XLSX가 25MiB 제한을 초과했습니다.");
  if (!response.body) throw new Error("MARU 다운로드 응답이 비어 있습니다.");
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      size += value.length;
      if (size > MAX_WORKBOOK_BYTES) throw new Error("MARU XLSX가 25MiB 제한을 초과했습니다.");
      chunks.push(value);
    }
  } finally {
    await reader.cancel();
  }
  return Buffer.concat(chunks);
}

export async function downloadMaruFile(maru: MaruMcpClient, reference: MaruFileReference): Promise<MaruFile> {
  // Exact lookup renews the short-lived URL. The model never supplies a URL or local path.
  const found = lookupSchema.parse(toolJson(await maru.callTool("find_storage", {
    storage_id: reference.storage_id,
    file_path: reference.path,
  })));
  if (found.partial || found.truncated) throw new DailyCashSourceError("MARU_PRIOR_PARTIAL", "MARU 조회 결과가 불완전합니다.");
  const matches = found.results.filter((item) =>
    item.type === "file" && item.path === reference.path && item.storage_id === reference.storage_id,
  );
  if (matches.length !== 1) throw new Error("MARU 파일 참조가 정확한 파일 하나와 일치하지 않습니다.");
  const match = matches[0];
  if (match.size > MAX_WORKBOOK_BYTES) throw new Error("MARU XLSX가 25MiB 제한을 초과했습니다.");
  if (match.download.status !== "ready" || !match.download.url) throw new Error("MARU 파일을 다운로드할 수 없습니다.");
  const url = new URL(match.download.url);
  const loopback = ["localhost", "127.0.0.1", "::1"].includes(url.hostname);
  if (url.protocol !== "https:" && !(url.protocol === "http:" && loopback)) {
    throw new Error("MARU 다운로드는 HTTPS 또는 로컬 MARU의 HTTP만 허용합니다.");
  }
  const response = await fetch(url, { signal: AbortSignal.timeout(30_000) });
  if (!response.ok) throw new Error(`MARU 다운로드 실패 (HTTP ${response.status}).`);
  const bytes = await responseBytes(response);
  return {
    reference,
    name: reference.path.split("/").pop()!.normalize("NFC"),
    bytes,
    fingerprint: createHash("sha256").update(bytes).digest("hex"),
  };
}

// The Friday before the target week is a search hint only. Never accept a file by name alone.
async function discoverPlans(maru: MaruMcpClient, days: string[], debug?: CashDebug) {
  const weeks = new Map<string, string[]>();
  for (const day of days) {
    const monday = shiftDate(day, -((new Date(day).getUTCDay() + 6) % 7));
    weeks.set(monday, [...(weeks.get(monday) ?? []), day]);
  }
  const selected = new Map<string, MaruFile>();
  for (const [monday, required] of weeks) {
    const friday = shiftDate(monday, -3);
    const hints = new Set([friday, previousBusinessDay(monday)]);
    const candidates = new Map<string, MaruFile>();
    for (const hint of hints) {
      const suffix = hint.slice(5).replace("-", "");
      const data = z.object({ results: lookupSchema.shape.results, partial: z.boolean(), truncated: z.boolean() }).parse(
        toolJson(await maru.callTool("find_storage", { storage_id: financeStorage(), search_in: "filename",
          query: "주간자금계획서_" + suffix, max_results: 50 })),
      );
      if (data.partial || data.truncated) throw new DailyCashSourceError("MARU_WEEKLY_PARTIAL", "주간계획 검색 결과가 불완전합니다. 계획 없음으로 처리하지 않습니다.");
      for (const item of data.results) {
        const file = path.posix.basename(item.path).normalize("NFC");
        if (item.storage_id !== financeStorage() || item.type !== "file" || !item.path.normalize("NFC").startsWith(hint.slice(0, 4) + "년/") ||
            !file.startsWith("주간자금계획서_" + suffix) || !/\.xlsx$/i.test(file) || /사업/.test(file)) continue;
        if (candidates.size >= 6) throw new DailyCashSourceError("WEEKLY_PLAN_AMBIGUOUS", "주간계획 후보가 너무 많습니다. 해당 주의 버전을 확인하세요.");
        const candidate = await downloadMaruFile(maru, { storage_id: financeStorage(), path: item.path });
        candidates.set(candidate.fingerprint, candidate);
      }
    }
    const valid: MaruFile[] = [];
    for (const candidate of candidates.values()) {
      const archive = await SelectiveWorkbook.open(candidate.bytes);
      const name = "세부계획(원화,외화)";
      if (!archive.sheetNames.includes(name)) continue;
      const book = await archive.loadSheet(name);
      const sheet = book.worksheets[0];
      if (!sheet.getColumn("B").values.some(v => typeof v === "string" && v.trim() === "지주-현금입금")) continue;
      const week = readWeekly(book, candidate.name);
      if (required.every(day => week.dates.has(day))) valid.push(candidate);
    }
    await debug?.({ event: "weekly", planDates: required, candidates: candidates.size, weeklyFiles: valid.length });
    if (valid.length > 1) throw new DailyCashSourceError("WEEKLY_PLAN_AMBIGUOUS", required.join(", ") + "에 맞는 지주용 계획이 여러 버전입니다. 사용할 버전을 확인하세요.");
    if (valid.length === 0) throw new DailyCashSourceError("WEEKLY_PLAN_NOT_FOUND", required.join(", ") + " 날짜가 있는 지주용 주간계획을 확인하지 못했습니다. 거래 0건과 다르므로 파일을 확인하세요.");
    selected.set(valid[0].fingerprint, valid[0]);
  }
  return [...selected.values()];
}

export class ProductionDailyCashSource implements DailyCashEvidenceSource {
  private caper: CaperClient | undefined;

  constructor(
    private readonly maru: MaruMcpClient,
    private readonly env: NodeJS.ProcessEnv = process.env,
  ) {}

  async fetchCashStatus(reportDate: string) {
    if (!this.caper) {
      const config = readCaperConfig(this.env);
      if (!config.ok) throw new Error("Caper 설정이 완료되지 않았습니다.");
      this.caper = new CaperClient(config.config);
    }
    try {
      await this.maru.checkFinance();
    } catch {
      throw new DailyCashSourceError("MARU_UNAVAILABLE", "MARU Finance 저장소에 연결할 수 없어요. 연결과 접근 권한을 확인해 주세요.");
    }
    return this.caper.fetchCashStatus(reportDate);
  }

  fetchRates(reportDate: string) {
    return fetchHana(reportDate);
  }

  async extractEvidence(input: Parameters<DailyCashEvidenceSource["extractEvidence"]>[0]): Promise<DailyCashWorkbookEvidence> {
    let files: MaruFile[];

    try {
      const previous = await downloadMaruFile(this.maru, input.previousReport);
      const expected = previousBusinessDay(input.reportDate);
      if (!(await SelectiveWorkbook.open(previous.bytes)).sheetNames.includes(sheetDate(expected))) {
        throw new DailyCashSourceError("PRIOR_SHEET_REQUIRED", expected + " 마감 시트가 원본에 없어 작성하지 않았어요. 비교 시트는 이월에 사용하지 않아요.");
      }
      await input.onWeeklyStart?.();
      const plans = input.weeklyPlans.length
        ? await Promise.all(input.weeklyPlans.map(reference => downloadMaruFile(this.maru, reference)))
        : await discoverPlans(this.maru, [input.reportDate, input.workDate], input.debug);
      files = [previous, ...plans];
    } catch (error) {
      if (error instanceof DailyCashSourceError) throw error;
      const message = error instanceof z.ZodError
        ? "MARU 파일 조회 응답 형식이 올바르지 않습니다."
        : "MARU에서 일보·주간계획을 조회하거나 읽지 못했습니다. 연결과 파일 상태를 확인하세요.";
      throw new DailyCashSourceError("MARU_SOURCE_FAILED", message, false);
    }
    const directory = await mkdtemp(path.join(tmpdir(), "ketchupe-daily-cash-"));
    try {
      const paths: string[] = [];
      for (let index = 0; index < files.length; index += 1) {
        const temporary = path.join(directory, `${index}.xlsx`);
        await writeFile(temporary, files[index].bytes, { mode: 0o600 });
        paths.push(temporary);
      }
      const metadata = (file: MaruFile) => ({
        name: file.name,
        fingerprint: file.fingerprint,
        storageId: file.reference.storage_id,
        sourcePath: file.reference.path,
      });
      const evidence = await extractDailyCashEvidence({
        workDate: input.workDate,
        reportDate: input.reportDate,
        previousReport: { path: paths[0], ...metadata(files[0]) },
        weeklyPlans: files.slice(1).map((file, index) => ({ path: paths[index + 1], ...metadata(file) })),
      });

      return evidence;
    } finally {
      // Only temporary copies are deleted. MARU and the original workbooks are never written.
      await rm(directory, { recursive: true, force: true });
    }
  }
}
