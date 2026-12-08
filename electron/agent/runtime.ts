import { EXCEL_LIMITS } from "../excel/limits.ts";
import { createExcelTool } from "../excel/tool.ts";
import { createExcelWorker, executeExcelJob } from "../excel/workerClient.ts";
import type { ExcelJob } from "../excel/workerClient.ts";
import type { ExcelJobs } from "../excel/tool.ts";
import { printReportPdf, captureChartPng } from "../excel/pdf.ts";
import { BusinessFlow } from "../business/flow.ts";
import { businessTools } from "../business/registry.ts";
import { executeBusinessJob } from "../business/workerClient.ts";
import { readWorkbookJob } from "../work/reader.ts";
import { createHash } from "node:crypto";
import type { AccountCredentials } from "../auth/storage.ts";
import { accountId } from "../auth/storage.ts";
import { assertPublicSources } from "../auth/sourcePaths.ts";
import { WorkSourcesFlow, WORK_SOURCES_ROUTE } from "./workSourcesFlow.ts";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import type { AgentStreamEvent, MaruStorageSummary } from "../../src/app-types/Agent.types.ts";
import { openAgentDb } from "../db/openAgentDb.ts";
import type { WorkflowStartInput } from "./workflows.ts";
import { Harness } from "./harness.ts";
import { ChatWorkflow } from "./chatWorkflow.ts";
import { CanvasFlow } from "./canvas/flow.ts";
import { decideChoice } from "./decision.ts";
import { CHAT_ROUTE, RAG_ROUTE, DOC_ROUTE } from "./router.ts";
import type { StartRunInput, StartRunResult } from "../../src/app-types/Agent.types.ts";
import { settingsBackedModelClient } from "./liveModelClient.ts";
import { configuredModel, modelConfig } from "./modelConfig.ts";
import { listModels } from "./modelClient.ts";
import { ANSWER_PROMPT_VERSION, assignVariant, POLICY_VARIANTS } from "./policy.ts";
import { accountModelSettings, loadTelemetrySettings, type ModelSettings } from "./settings.ts";
import { interactionScore, LangfuseExporter, loadInstallId } from "./telemetry.ts";
import type { InteractionKind } from "../../src/app-types/Agent.types.ts";
import type { WorkFile } from "../../src/app-types/WorkSource.types.ts";
import { excludedMaruStorages, ensureWorkspace, getRunAction } from "./store.ts";
import { MaruClient } from "./maru.ts";
import { MaruAccess } from "./maruAccess.ts";
import { DEFAULT_TROLLEY_ENDPOINT, TrolleyClient } from "./trolley.ts";
import { McpConnection, type McpServerConfig } from "./mcp.ts";
import { ToolRegistry } from "./toolRegistry.ts";

/** Stored with every run so a retrieval profile change is visible in the trace. */
const RETRIEVAL_PROFILE = { source: "maru-excerpts" } as const;

export type AgentRuntime = {
  db: DatabaseSync;
  canvas: CanvasFlow;
  workSourcesFlow: WorkSourcesFlow;
  businessFlow: BusinessFlow;
  /** Routes new messages to registered workflows; replies resume their persisted owner. */
  startMessage: (input: StartRunInput) => Promise<StartRunResult>;
  resumeRun: (runId: string, text: string, files?: WorkFile[]) => void;
  cancelRun: (runId: string) => Promise<void>;
  harness: Harness;
  /** MARU storages the account can read, with this workspace's on/off state (default on). */
  maruStorages: (workspaceId: string) => Promise<MaruStorageSummary[]>;
  downloadMaruFile: (storageId: string, path: string) => Promise<string>;
  browseMaruFolder: (storageId: string, path: string) => Promise<import("../../src/app-types/Agent.types.ts").FolderListing>;
  settings: () => ModelSettings;
  listModels: () => Promise<string[]>;
  resolvedModelAlias: () => Promise<string>;
  telemetry: LangfuseExporter;
  variant: string;
  variants: string[];
  recordInteractionScore: (runId: string, kind: InteractionKind) => void;
  quiesce: () => void;
  authorizeThread: (threadId: string) => Promise<void>;
  sourcePath: (path: string) => Promise<string>;
  assertSourcePaths: (paths: string[]) => Promise<void>;
  stop: () => Promise<void>;
};

export type RuntimeOptions = {
  account: AccountCredentials;
  privateRoot: string;
  userData: string;
  /** Directory holding the built utility-process entry points (excel/business/workbook workers). */
  workerDir: string;
  appVersion: string;
  emitAgentEvent: (event: AgentStreamEvent) => void;
  /** Account-scoped connections supplied by the application; every allowed tool must be reviewed as read-only. */
  readOnlyMcpServers?: Array<McpServerConfig & { allowedTools: readonly string[] }>;
};

export function startAgentRuntime(options: RuntimeOptions): AgentRuntime {
  const current = accountModelSettings(options.account.keys);
  const decision = accountModelSettings(options.account.keys, "decision");
  const db = openAgentDb(join(options.userData, "agent.sqlite"));
  ensureWorkspace(db);
  const lifetime = new AbortController();
  let stopped = false;
  let draining: Promise<unknown> | undefined;
  const telemetrySettings = loadTelemetrySettings();
  const installId = loadInstallId(options.userData);
  // Variant is fixed for the process lifetime so every run in a session lands in one arm.
  const variant = assignVariant(installId, telemetrySettings.variant);
  const policyProfile = POLICY_VARIANTS[variant];
  const telemetry = new LangfuseExporter(db, () => telemetrySettings, { installId, accountId: accountId(options.account.email), appVersion: options.appVersion, os: process.platform });
  const resolvedModelAlias = async () => current.modelAlias;

  const harnessModel = settingsBackedModelClient(() => current, resolvedModelAlias, async () => configuredModel(modelConfig, "generation", "document"));
  const emit = (event: AgentStreamEvent): void => harness.forward(event);
  const maruToken = options.account.keys.maru.api_key;
  const trolleyKey = process.env.TROLLEY_API_KEY?.trim();
  const trolley = trolleyKey ? new TrolleyClient(
    trolleyKey,
    options.appVersion,
    new URL(process.env.TROLLEY_MCP_ENDPOINT?.trim() || DEFAULT_TROLLEY_ENDPOINT.href),
  ) : undefined;
  const maru = new MaruClient(
    maruToken,
    options.appVersion,
    join(options.userData, "mcp-cache", "maru"),
    new URL(options.account.keys.maru.base_url),
  );
  const maruAccess = new MaruAccess(db, maru);
  const accessSignal = () => AbortSignal.any([lifetime.signal, AbortSignal.timeout(30_000)]);
  const authorizeThread = (threadId: string) => maruAccess.authorizeThread(threadId, accessSignal());
  const toolRegistry = new ToolRegistry();
  const additionalServers = (options.readOnlyMcpServers ?? []).map((config) => ({ config, connection: new McpConnection(config) }));
  const toolsReady = Promise.all(additionalServers.map(async ({ config, connection }) => {
    try { await toolRegistry.registerMcp(connection, config.allowedTools, accessSignal()); }
    catch { console.warn(`[agent] MCP tool discovery unavailable: ${config.id}`); }
  }));
  const chat = new ChatWorkflow({
    db,
    model: harnessModel,
    workflows: () => harness.routes(),
    toolRegistry,
    toolsReady,
    tools: {
      ...(maru ? { maru } : {}),
      ...(trolley ? { trolley } : {}),
    },
    profiles: {
      retrieval: RETRIEVAL_PROFILE,
      policy: { ...policyProfile, modelAlias: current.modelAlias || "gateway-default" },
      answer: { modelAlias: current.modelAlias || "gateway-default", promptVersion: ANSWER_PROMPT_VERSION },
    },
    excludedMaruStorages: (workspaceId) => excludedMaruStorages(db, workspaceId),
    authorizeContext: (threadId, signal) => maruAccess.authorizeThread(threadId, AbortSignal.any([signal, accessSignal()])),
    onExternalDocuments: (threadId, documents) => maruAccess.record(threadId, documents),
    emit,
    runMetadata: () => ({ variant, appVersion: options.appVersion, installId }),
  });
  telemetry.appSession(variant);

  const canvas = new CanvasFlow({
    db,
    model: harnessModel,
    profile: { ...policyProfile, modelAlias: configuredModel(modelConfig, "generation", "document") },
    emit,
    // Earlier documents stored in MARU are offered as references; the thread is granted access to what it reads.
    external: {
      find: ({ workspaceId, queries }, signal) => maru.findFiles(queries, excludedMaruStorages(db, workspaceId), AbortSignal.any([signal, accessSignal()])),
      load: async (threadId, document, signal) => {
        maruAccess.record(threadId, [document]);
        return (await maru.readDocument(document, signal)).text;
      },
    },
    decide: (state, question, signal) => decideChoice(decision, state, "reference", question, signal),
  });

  const workSourcesFlow = new WorkSourcesFlow(db, emit);
  const excelWorkerPath = join(options.workerDir, "excel.worker.js");
  const excelJobs = (run: <J extends ExcelJob>(job: J, signal: AbortSignal) => Promise<unknown>): ExcelJobs => ({
    profile: (bytes, signal, query, inspection) => run({ kind: "profile", bytes, query, inspection }, signal) as ReturnType<ExcelJobs["profile"]>,
    analyze: (files, plan, signal) => run({ kind: "analyze", files, plan }, signal) as ReturnType<ExcelJobs["analyze"]>,
    export: (report, format, signal) => run({ kind: "export", report, format }, signal) as ReturnType<ExcelJobs["export"]>,
  });
  const excelTool = createExcelTool({
    complete: (system, prompt, signal) => harnessModel.complete({ system, prompt, purpose: "excel", maxOutputTokens: EXCEL_LIMITS.outputTokens }, { ...policyProfile, modelAlias: current.modelAlias || "gateway-default" }, signal),
    callInfo: signal => harnessModel.lastCallFor?.(signal),
    ...excelJobs((job, signal) => executeExcelJob(excelWorkerPath, job, signal)),
    session: () => { const worker = createExcelWorker(excelWorkerPath); return { ...excelJobs(worker.run), close: worker.close }; },
    pdf: printReportPdf,
    png: captureChartPng,
    revise: (system, prompt, signal) => harnessModel.complete({ system, prompt, purpose: "excel", maxOutputTokens: 2000 }, { ...policyProfile, modelAlias: current.modelAlias || "gateway-default" }, signal),
  });
  const businessFlow = new BusinessFlow(db, [...businessTools.map((tool) => ({ ...tool, execute: ({ signal, values, files, checkpoint }: Parameters<typeof tool.execute>[0]) => executeBusinessJob(join(options.workerDir, "business.worker.js"), { toolId: tool.id, version: tool.version, input: { values, files, checkpoint } }, signal) })), excelTool], join(options.userData, "business-output"), emit, async (bytes, sheet) => {
    await readWorkbookJob(join(options.workerDir, "workbook.worker.js"), { bytes: Buffer.from(bytes), fingerprint: createHash("sha256").update(bytes).digest("hex"), action: sheet ? { kind: "validate", sheet } : { kind: "inspect" } });
  }, undefined, (system, prompt, signal) => harnessModel.complete({ system, prompt, purpose: "business", maxOutputTokens: 2000 }, { ...policyProfile, modelAlias: current.modelAlias || "gateway-default" }, signal));
  const harness: Harness = new Harness({ db, workflows: [
    {
      ...CHAT_ROUTE,
      kind: "chat",
      start: (input) => chat.startRun(input, "general"),
      cancel: async (runId) => { chat.cancelRun(runId); await chat.drain(runId); },
    },
    {
      ...RAG_ROUTE,
      kind: "agent",
      start: (input) => chat.startRun(input),
      resume: (runId, text) => chat.resumeRun(runId, text),
      cancel: async (runId) => { chat.cancelRun(runId); await chat.drain(runId); },
    },
    {
      ...DOC_ROUTE,
      kind: "canvas",
      start: (input) => canvas.start({ workspaceId: input.workspaceId, threadId: input.threadId, instruction: input.text, runId: input.runId, canvasType: input.canvas?.canvasType, anchorOnly: input.canvas?.anchorOnly }),
      // Chat while a draft waits (reference choice or review) goes through the same Harness.resume path as every other workflow.
      resume: (runId, text) => canvas.resume(runId, text),
      cancel: async (runId) => { canvas.cancel(runId); await canvas.drain(runId); },
    },
    ...([WORK_SOURCES_ROUTE] as const).map((route) => ({
      ...route, kind: route.id,
      start: (input: WorkflowStartInput) => workSourcesFlow.start(input, route.id as "work_sources" | "daily_cash"),
      resume: (runId: string, text: string) => workSourcesFlow.resume(runId, text),
      cancel: (runId: string) => workSourcesFlow.cancel(runId),
    })),
    ...businessFlow.workflows().map((workflow) => ({ ...workflow,
      // Preserve resumability for input requests created before the business-tool runner shipped.
      resume: (id: string, text: string, files?: WorkFile[]) => getRunAction(db, id)?.type === "work_sources" ? workSourcesFlow.resume(id, text) : workflow.resume!(id, text, files),
      cancel: (id: string) => getRunAction(db, id)?.type === "work_sources" ? workSourcesFlow.cancel(id) : workflow.cancel(id),
    })),
  ],
    routingSettings: () => decision,
    authorizeThread: (threadId, signal) => maruAccess.authorizeThread(threadId, AbortSignal.any([signal, accessSignal()])),
    emit: options.emitAgentEvent,
    onSettled: (runId) => telemetry.exportRun(db, runId),
  });

  const quiesce = () => {
    if (stopped) return;
    stopped = true;
    lifetime.abort();
    draining = harness.stop().then(() => Promise.allSettled([chat.stop(), canvas.stop(), businessFlow.stop()]));
  };

  return {
    db,
    canvas,
    workSourcesFlow,
    businessFlow,
    harness,
    startMessage: async (input) => harness.start(input),
    resumeRun: (runId, text, files) => { harness.resume(runId, text, files); },
    cancelRun: (runId) => harness.cancel(runId),
    settings: () => current,
    listModels: () => (current.apiKey ? listModels(current.baseURL, current.apiKey) : Promise.resolve([])),
    resolvedModelAlias,
    telemetry,
    variant,
    variants: Object.keys(POLICY_VARIANTS),
    recordInteractionScore: (runId, kind) => telemetry.score(interactionScore(runId, kind)),
    downloadMaruFile: (storageId, path) => maru.downloadFolderFile(storageId, path, accessSignal()),
    browseMaruFolder: (storageId, path) => maru.browseFolder(storageId, path, accessSignal()),
    async maruStorages(workspaceId) {
      const excluded = new Set(excludedMaruStorages(db, workspaceId));
      return (await maru.listStorages(accessSignal())).map((storage) => ({ ...storage, active: !excluded.has(storage.storageId) }));
    },
    quiesce,
    authorizeThread,
    sourcePath: (path) => maruAccess.sourcePath(path, accessSignal()),
    assertSourcePaths: (paths) => assertPublicSources(options.privateRoot, paths),
    stop: async () => {
      quiesce();
      await draining;
      await toolsReady;
      await Promise.all(additionalServers.map(({ connection }) => connection.close()));
      await maru?.close();
      await trolley?.close();
      await telemetry.stop();
      db.close();
    },
  };
}
