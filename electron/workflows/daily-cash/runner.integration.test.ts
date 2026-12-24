import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { createModels, fauxAssistantMessage, fauxProvider, fauxToolCall, type FauxResponseStep } from "@earendil-works/pi-ai";
import { createRegistry, defineExtension, Harness, MemoryStorage, type Conversation, type LiveState, type TaskId } from "@earendil-works/pi-durable";
import { openNodeSqliteStorage } from "@earendil-works/pi-durable/storage/sqlite/node";
import { describe, expect, it, vi } from "vitest";
import { MaruMcpClient } from "../../maru.js";
import { sheetTarget } from "./publish.js";
import { SelectiveWorkbook } from "./selectiveWorkbook.js";
import { ProductionDailyCashSource } from "./maruSource.js";
import ExcelJS from "exceljs";
import { readWeekly } from "./weekly.js";
import { layout, withPriorPlan } from "./report.js";
import { weeklyRateDate } from "./dates.js";
import { uniqueAllocation } from "./allocation.js";
import { Money } from "./values.js";
import { CaperError } from "../../integrations/caper.js";
import { caperQueryForReportDate, readCaperCashStatusJson, restoreCaperCashStatus, snapshotCaperCashStatus } from "./caperCashStatus.js";
import { legacyDailyCashAuditSchema } from "./legacyParity.js";
import { extractDailyCashEvidence } from "./extract.js";
import type { DailyCashEvidenceSource } from "./production.js";
import { createDailyCashTool, DailyCashAnswer } from "./runner.js";

const context = BACKGROUND_CONTEXT;
const env = { CAPER_BASE_URL: "https://caper.kct.co.kr", CAPER_API_KEY: "test-key" };
const workDate = "2026-10-14";
const fixture = (name: string) => resolve(process.cwd(), "fixtures/daily-cash", name);

async function golden() {
  const audit = legacyDailyCashAuditSchema.parse(JSON.parse(await readFile(fixture("legacy-audit.json"), "utf8")));
  const caper = readCaperCashStatusJson(JSON.parse(await readFile(fixture("caper-response.json"), "utf8")), caperQueryForReportDate(audit.reportDate));
  const snapshot = snapshotCaperCashStatus(caper);
  return { audit, snapshot };
}

function source(options: {
  priorSheetDate?: string;
  onFetch?: () => void;
  onExtract?: () => void;
}): DailyCashEvidenceSource {
  return {
    fetchCashStatus: async () => {
      options.onFetch?.();
      return restoreCaperCashStatus((await golden()).snapshot);
    },
    fetchRates: async date => ({ ...(await golden()).audit.rates, date, requestedDate: date }),
    extractEvidence: async (input) => {
      options.onExtract?.();
      await input.onWeeklyStart?.();
      const evidence = await extractDailyCashEvidence({
        ...input,
        previousReport: { path: fixture("previous-report.xlsx"), name: "전일일보.xlsx", fingerprint: "previous" },
        weeklyPlans: [{ path: fixture("weekly-plan.xlsx"), name: "계획.xlsx", fingerprint: "weekly" }],
      });
      return options.priorSheetDate ? { ...evidence, priorSheetDate: options.priorSheetDate } : evidence;
    },
  };
}

async function openAgent(options: {
  database?: string;
  source: DailyCashEvidenceSource;
  responses: FauxResponseStep[];
  env?: NodeJS.ProcessEnv;
}) {
  const faux = fauxProvider({ provider: "faux", models: [{ id: "faux-model" }] });
  const models = createModels();
  models.setProvider(faux.provider);
  const tool = createDailyCashTool({
    source: options.source,
    env: options.env ?? env,
  });
  const registry = createRegistry();
  registry.install(defineExtension({ name: "daily-cash", tools: [tool] }));
  const storage = options.database ? await openNodeSqliteStorage(options.database) : new MemoryStorage();
  const harness = await Harness.open(storage, { models, registry }, context);
  const root = await harness.root(context, {
    agent: { model: { provider: faux.provider.id, modelId: faux.getModel().id }, tools: [tool] },
  });
  faux.setResponses(options.responses);
  return { faux, harness, root, tool };
}

const initialResponses = (date = workDate) => [
  fauxAssistantMessage([fauxToolCall("daily_cash", {
    workDate: date,
  }, { id: "daily-cash-call" })], { stopReason: "toolUse" }),
  fauxAssistantMessage("워크플로 결과를 확인했습니다."),
];

async function waitFor<T>(read: () => T | undefined, timeoutMs = 5_000): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const value = read();
    if (value !== undefined) return value;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  throw new Error("Timed out waiting for Harness state");
}

async function watchDailyCashSlot(root: Conversation) {
  const watch = await root.watch(context);
  watch.start(async () => undefined);
  return {
    watch,
    slot: () => {
      const live = watch.value.docs["pi.live"] as LiveState | undefined;
      return live?.tools?.find((tool) => tool.name === "daily_cash");
    },
  };
}

type WaitingDetails = {
  code: string;
  signalKey: string;
  fields?: { key: string; value?: string; confirm?: string }[];
};

async function answer(harness: Harness, taskId: TaskId, details: WaitingDetails, values?: Record<string, unknown>) {
  return harness.signal(taskId, DailyCashAnswer, details.signalKey, {
    code: details.code,
    values: values ?? Object.fromEntries((details.fields ?? []).map((field) => [field.key, field.value ?? field.confirm ?? "확인"])),
  }, context);
}

describe("Daily Cash production durable runner", () => {
  it("only replaces a marked comparison sheet, never the original date", async () => {
    const book = new ExcelJS.Workbook();
    book.addWorksheet("261120").getCell("D10").value = 10;
    const initial = await SelectiveWorkbook.open(new Uint8Array(await book.xlsx.writeBuffer()));
    expect(await sheetTarget(initial, "261123")).toEqual({ sheet: "261123", replace: false });
    const name = "261120_케찹이";
    expect(await sheetTarget(initial, "261120")).toEqual({ sheet: name, replace: false });
    const comparison = book.addWorksheet(name);
    comparison.getCell("H10").value = { formula: "D10+E10-G10", result: 10 };
    const manual = await SelectiveWorkbook.open(new Uint8Array(await book.xlsx.writeBuffer()));
    await expect(sheetTarget(manual, "261120")).rejects.toThrow(/교체/);
    const both = await SelectiveWorkbook.open(await initial.appendSheet(book, name));
    expect(await sheetTarget(both, "261120")).toEqual({ sheet: name, replace: true });
    await expect(both.appendSheet(book, "261120", true)).rejects.toThrow(/비교/);
    const replaced = await SelectiveWorkbook.open(await both.appendSheet(book, name, true));
    expect(replaced.sheetNames).toEqual(["261120", name]);
    expect((await replaced.loadSheet("261120")).worksheets[0].getCell("D10").value).toBe(10);
    expect((await replaced.loadSheet(name)).worksheets[0].getCell("H10").formula).toBe("D10+E10-G10");
  });

  it("uses only the exact prior date in the original, never a comparison sheet", async () => {
    const maru = new MaruMcpClient("https://example.invalid");
    const source = new ProductionDailyCashSource(maru);
    const ref = (path: string) => ({ storage_id: "finance", path });
    const previousReport = ref("2026_일일자금일보_지주.xlsx");
    const extract = () => source.extractEvidence({ workDate, reportDate: "2026-10-13", previousReport, weeklyPlans: [ref("weekly.xlsx")] });
    const prior = await readFile(fixture("previous-report.xlsx"));
    const weekly = await readFile(fixture("weekly-plan.xlsx"));
    const comparison = new ExcelJS.Workbook();
    comparison.addWorksheet("261012_케찹이");
    const comparisonOnly = new Uint8Array(await comparison.xlsx.writeBuffer());
    let mode = "normal";
    const lookup = vi.spyOn(maru, "callTool").mockImplementation(async (_, args) => ({ content: [], structuredContent: {
      partial: mode === "partial", truncated: false,
      results: [{ ...ref(String(args.file_path)), type: "file", size: prior.length,
        download: { status: "ready", url: "https://example.invalid/" + (args.file_path === previousReport.path ? "original" : "weekly") } }],
    } }));
    vi.stubGlobal("fetch", async (url: URL) => {
      if (mode === "denied") return new Response(null, { status: 403 });
      return new Response(new Uint8Array(url.pathname === "/weekly" ? weekly : mode === "comparison" ? comparisonOnly : prior));
    });
    try {
      expect((await extract()).sources.previousReport[0].path).toBe(previousReport.path);
      mode = "comparison";
      await expect(extract()).rejects.toMatchObject({ code: "PRIOR_SHEET_REQUIRED" });
      mode = "partial";
      await expect(extract()).rejects.toMatchObject({ code: "MARU_PRIOR_PARTIAL" });
      mode = "denied";
      await expect(extract()).rejects.toMatchObject({ code: "MARU_SOURCE_FAILED" });
    } finally {
      lookup.mockRestore();
      vi.unstubAllGlobals();
    }
  });

  it("uses the report week, including a Monday holiday", () => {
    expect(weeklyRateDate("2026-11-02")).toBe("2026-11-02");
    expect(weeklyRateDate("2026-11-06")).toBe("2026-11-02");
    expect(weeklyRateDate("2026-10-06")).toBe("2026-10-06");
    expect(weeklyRateDate("2026-10-08")).toBe("2026-10-06");
  });

  it("keeps both holding transfer legs once, even when the prior plan omits the bank", async () => {
    const book = new ExcelJS.Workbook();
    const sheet = book.addWorksheet("세부계획(원화,외화)");
    const description = "가은행에서 나은행으로 자금대체";
    for (const [address, value] of Object.entries({ B3: "일자", C4: "구분", H4: "구분", L4: "금액", B7: "2026-11-23",
      C7: "지주자금대체", H7: "지주자금대체", D7: description, I7: description, F7: "은행", K7: "은행", G7: 100, L7: 100, B8: "지주-현금입금" })) {
      sheet.getCell(address).value = value;
    }
    const read = () => readWeekly(book, "plan.xlsx").movements;
    expect(read().map(m => m.direction)).toEqual(["in", "out"]);
    const prior = (await new ExcelJS.Workbook().xlsx.readFile(fixture("previous-report.xlsx"))).worksheets[0];
    prior.name = "261120";
    const l = layout(prior);
    prior.getCell("E" + l.opening).value = "기초금액(11/23)";
    for (let i = l.opening + 1; i < l.outSum; i++) prior.getCell("H" + i).value = null;
    for (const row of [l.opening + 1, l.inSum + 1]) {
      prior.getCell("F" + row).value = description;
      prior.getCell("H" + row).value = 100;
    }
    const combined = withPriorPlan(read(), prior, "2026-11-23");
    expect(combined).toHaveLength(2);
    expect(combined.every(m => m.source.includes("261120"))).toBe(true);
    sheet.getCell("L7").value = 99;
    expect(read).toThrow(/지주자금대체/);
    sheet.getCell("H7").value = "사업자금대체";
    expect(read()).toHaveLength(0);
  });

  it("only accepts a unique whole-transaction allocation", () => {
    const solve = (rows: number[], slots: number[]) => uniqueAllocation(rows.map(v => new Money(v)), slots.map(v => new Money(v)));
    expect(solve([2, 8, 4, 5], [11, 8])).toEqual([0, 1, 0, 0]);
    expect(solve([2, 8, 3, 6], [11, 8])).toBeUndefined();
    expect(solve([2, 3, 5], [5, 5])).toBeUndefined();
    expect(solve([3, 3, 4], [3, 7])).toBeUndefined();
    expect(solve([2, 4], [3, 3])).toBeUndefined();
    expect(solve([2, 4], [2, 5])).toBeUndefined();
  });
  it("restores park, revalidates inputs, and returns a structured result", async () => {
    const directory = await mkdtemp(join(tmpdir(), "ketchupe-daily-cash-"));
    const database = join(directory, "session.sqlite");
    let sourceCalls = 0;
    let extractCalls = 0;
    const evidenceSource = source({
      priorSheetDate: "2026-10-09",
      onFetch: () => { sourceCalls += 1; },
      onExtract: () => { extractCalls += 1; },
    });
    let first: Awaited<ReturnType<typeof openAgent>> | undefined;
    let reopened: Awaited<ReturnType<typeof openAgent>> | undefined;
    try {
      first = await openAgent({ database, source: evidenceSource, responses: initialResponses() });
      const submission = await first.root.submit({ type: "input", content: "일일자금일보 작성해줘" }, context);
      const firstWatch = await watchDailyCashSlot(first.root);
      const parked = await waitFor(() => {
        const slot = firstWatch.slot();
        return slot?.status === "sleeping" ? slot : undefined;
      });
      const carry = parked.details as unknown as WaitingDetails;
      expect(carry).toMatchObject({ code: "CARRY_GAP", step: "previousReport" });
      expect(parked.taskId).toBeDefined();
      expect(sourceCalls).toBe(1);
      expect(extractCalls).toBe(1);
      await firstWatch.watch.stop();
      await first.harness.close(context);
      first = undefined;

      reopened = await openAgent({
        database, source: evidenceSource,
        responses: [fauxAssistantMessage("재개된 워크플로 결과를 확인했습니다.")],
      });
      const restoredWatch = await watchDailyCashSlot(reopened.root);
      expect(restoredWatch.slot()?.status).toBe("sleeping");
      reopened.harness.resume();
      expect(await answer(reopened.harness, parked.taskId!, carry)).toBe("delivered");
      expect(["duplicate", "closed"]).toContain(await answer(reopened.harness, parked.taskId!, carry));

      const next = await waitFor(() => {
        const slot = restoredWatch.slot();
        const details = slot?.details as unknown as WaitingDetails | undefined;
        return slot?.status === "sleeping" && details?.signalKey !== carry.signalKey ? { slot, details: details! } : undefined;
      });
      expect(next.details.code).toBe("REVIEW");
      const fields = next.details.fields!;
      const rows = JSON.parse(fields.find(f => f.key === "actualMovements")!.value!);
      expect(rows.every((row: { account?: string }) => !!row.account)).toBe(true);
      rows[0].description += " 수정";
      await answer(reopened.harness, parked.taskId!, next.details, { actualMovements: JSON.stringify(rows) });
      const review = await waitFor(() => {
        const slot = restoredWatch.slot();
        const details = slot?.details as unknown as WaitingDetails | undefined;
        return slot?.status === "sleeping" && details?.code === "REVIEW" && details.signalKey !== next.details.signalKey ? details : undefined;
      });
      const hash = review.fields!.find(f => f.key === "review")!.confirm;
      expect(hash).not.toBe(fields.find(f => f.key === "review")!.confirm);
      expect(review.fields!.find(f => f.key === "actualMovements")!.value).toContain("수정");
      await answer(reopened.harness, parked.taskId!, review, { review: hash });

      const reacquired = await reopened.harness.submission(submission.id, context);
      expect((await reacquired!.wait(context)).status).toBe("done");
      expect(sourceCalls).toBe(1);
      expect(extractCalls).toBe(1);
      const entries = await reopened.root.entries({}, 50, undefined, context);
      const toolResult = entries.items.flatMap((entry) => entry.model ?? []).find((message) => message.role === "toolResult");
      if (toolResult?.role !== "toolResult") throw new Error("Missing structured tool result");
      expect(toolResult.isError).toBeFalsy();
      const summary = toolResult.content.filter(block => block.type === "text").map(block => block.text).join("\n");
      expect(summary).toContain("2026-10-13 일일자금일보");
      expect(summary).toContain("저장하지 않음");
      expect(summary).not.toMatch(/matched|review|KRW|대사/i);
      expect(summary).not.toContain(hash!.slice(0, 12));
      await restoredWatch.watch.stop();
    } finally {
      if (first) await first.harness.close(context);
      if (reopened) await reopened.harness.close(context);
      await rm(directory, { recursive: true, force: true });
    }
  }, 20_000);

  it("explains a Saturday before fetching ERP or workbooks", async () => {
    let calls = 0;
    const count = () => { calls++; };
    const agent = await openAgent({ source: source({ onFetch: count, onExtract: count }), responses: initialResponses("2026-11-07") });
    try {
      const submission = await agent.root.submit({ type: "input", content: "11월 7일 일보" }, context);
      await submission.wait(context);
      const entries = await agent.root.entries({}, 50, undefined, context);
      const tool = entries.items.flatMap(entry => entry.model ?? []).find(m => m.role === "toolResult");
      expect(JSON.stringify(tool?.content)).toContain("2026-11-07(토요일)");
      expect(JSON.stringify(tool?.content)).toContain("2026-11-06(금요일)");
      expect(JSON.stringify(tool?.content)).toContain("2026-11-09(월요일)");
      expect(calls).toBe(0);
    } finally {
      await agent.harness.close(context);
    }
  });

  it("stops at an input card without replaying or producing a report", async () => {
    let calls = 0;
    const agent = await openAgent({ source: source({ priorSheetDate: "2026-10-09", onExtract: () => { calls++; } }), responses: initialResponses() });
    const live = await watchDailyCashSlot(agent.root);
    try {
      const submission = await agent.root.submit({ type: "input", content: "일일자금일보 작성해줘" }, context);
      const slot = await waitFor(() => live.slot()?.status === "sleeping" ? live.slot() : undefined);
      await answer(agent.harness, slot.taskId!, slot.details as unknown as WaitingDetails, { cancelWorkflow: true });
      expect((await submission.wait(context)).status).toBe("done");
      const entries = await agent.root.entries({}, 50, undefined, context);
      const result = entries.items.flatMap(entry => entry.model ?? []).find(message => message.role === "toolResult");
      expect(JSON.stringify(result)).toContain("작성을 중단했습니다");
      expect(calls).toBe(1);
    } finally {
      await live.watch.stop();
      await agent.harness.close(context);
    }
  });

  it("returns a non-retryable Caper validation failure without another request", async () => {
    let sourceCalls = 0;
    const failingSource: DailyCashEvidenceSource = {
      fetchCashStatus: async () => {
        sourceCalls += 1;
        throw new CaperError("CAPER_RESPONSE_INVALID", "Caper 응답이 계약·금액 검증에 실패했습니다. 같은 요청을 자동 재시도하지 마세요.", false);
      },
      fetchRates: async () => { throw new Error("not reached"); },
      extractEvidence: async () => { throw new Error("not reached"); },
    };
    const agent = await openAgent({ source: failingSource, responses: initialResponses() });
    try {
      const submission = await agent.root.submit({ type: "input", content: "일일자금일보 작성해줘" }, context);
      expect((await submission.wait(context)).status).toBe("done");
      expect(sourceCalls).toBe(1);
      const entries = await agent.root.entries({}, 50, undefined, context);
      const toolResult = entries.items.flatMap((entry) => entry.model ?? []).find((message) => message.role === "toolResult");
      expect(toolResult).toMatchObject({ role: "toolResult", isError: true });
      if (toolResult?.role !== "toolResult") throw new Error("Missing tool result");
      const text = toolResult.content.filter((block) => block.type === "text").map((block) => block.text).join("\n");
      expect(text).toContain("CAPER_RESPONSE_INVALID");
      expect(text).toContain("자동 재시도하지 않고 종료합니다");
    } finally {
      await agent.harness.close(context);
    }
  });

  it("blocks missing Caper configuration before reading evidence", async () => {
    let sourceCalls = 0;
    const blockedSource = source({ onFetch: () => { sourceCalls += 1; } });
    const agent = await openAgent({ source: blockedSource, env: {}, responses: initialResponses() });
    try {
      const submission = await agent.root.submit({ type: "input", content: "일일자금일보 작성해줘" }, context);
      expect((await submission.wait(context)).status).toBe("done");
      expect(sourceCalls).toBe(0);
      const entries = await agent.root.entries({}, 50, undefined, context);
      const toolResult = entries.items.flatMap((entry) => entry.model ?? []).find((message) => message.role === "toolResult");
      if (toolResult?.role !== "toolResult") throw new Error("Missing tool result");
      const text = toolResult.content.filter((block) => block.type === "text").map((block) => block.text).join("\n");
      expect(text).toContain("CAPER_BASE_URL");
      expect(text).toContain("CAPER_API_KEY");
    } finally {
      await agent.harness.close(context);
    }
  });
});
