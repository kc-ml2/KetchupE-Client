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
import { basename, dirname, relative, sep } from "node:path";
import { isHiddenCollection } from "../tomato/filePolicy.ts";
import { WorkSourcesFlow, WORK_SOURCES_ROUTE } from "./workSourcesFlow.ts";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import type { AgentStreamEvent, CollectionSummary, MaruStorageSummary } from "../../src/app-types/Agent.types.ts";
import { CLEF_ENABLED } from "../../src/config/workflow.ts";
import { CollectionWatchers } from "../collectionWatchers.ts";
import { openAgentDb } from "../db/openAgentDb.ts";
import { PIPELINE_PROFILE, type Collection } from "../tomato/tomato.ts";
import { TomatoClient } from "../tomato/tomatoClient.ts";
import type { WorkflowStartInput } from "./workflows.ts";
import { Harness } from "./harness.ts";
import { ChatWorkflow } from "./chatWorkflow.ts";
import { CanvasFlow } from "./canvas/flow.ts";
import { decideChoice } from "./decision.ts";
import { CHAT_ROUTE, RAG_ROUTE, DOC_ROUTE, routeMessage } from "./router.ts";
import type { StartRunInput, StartRunResult } from "../../src/app-types/Agent.types.ts";
import { tomatoTools } from "./tools.ts";
import { settingsBackedModelClient } from "./liveModelClient.ts";
import { configuredModel, modelConfig } from "./modelConfig.ts";
import { listModels } from "./modelClient.ts";
import { ANSWER_PROMPT_VERSION, assignVariant, POLICY_VARIANTS } from "./policy.ts";
import { accountModelSettings, loadTelemetrySettings, type ModelSettings } from "./settings.ts";
import { interactionScore, LangfuseExporter, loadInstallId } from "./telemetry.ts";
import type { InteractionKind } from "../../src/app-types/Agent.types.ts";
import type { WorkFile } from "../../src/app-types/WorkSource.types.ts";
import { excludedMaruStorages, ensureWorkspace, inactiveCollections, getRunAction } from "./store.ts";
import { MaruClient } from "./maru.ts";
import { MaruAccess } from "./maruAccess.ts";
import { DEFAULT_TROLLEY_ENDPOINT, TrolleyClient } from "./trolley.ts";
import { McpConnection, type McpServerConfig } from "./mcp.ts";
import { ToolRegistry } from "./toolRegistry.ts";

export const DEFAULT_RETRIEVAL = { mode: "hybrid", topK: 8 } as const;

export type AgentRuntime = {
  db: DatabaseSync;
  tomato: TomatoClient;
  watchers: CollectionWatchers;
  canvas: CanvasFlow;
  workSourcesFlow: WorkSourcesFlow;
  businessFlow: BusinessFlow;
  /** Routes new messages to registered workflows; replies resume their persisted owner. */
  startMessage: (input: StartRunInput) => Promise<StartRunResult>;
  resumeRun: (runId: string, text: string, files?: WorkFile[]) => void;
  cancelRun: (runId: string) => Promise<void>;
  harness: Harness;
  collections: () => Collection[];
  refreshCollections: () => Promise<Collection[]>;
  collectionSummaries: (workspaceId: string) => Promise<CollectionSummary[]>;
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
  workerPath: string;
  appVersion: string;
  emitAgentEvent: (event: AgentStreamEvent) => void;
  emitCollectionsChanged: () => void;
  /** Account-scoped connections supplied by the application; every allowed tool must be reviewed as read-only. */
  readOnlyMcpServers?: Array<McpServerConfig & { allowedTools: readonly string[] }>;
};

export function startAgentRuntime(options: RuntimeOptions): AgentRuntime {
  const current = accountModelSettings(options.account.keys);
  const decision = CLEF_ENABLED ? accountModelSettings(options.account.keys, "decision") : undefined;
  const db = openAgentDb(join(options.userData, "agent.sqlite"));
  ensureWorkspace(db);
  const tomato = new TomatoClient(options.workerPath, join(options.userData, "tomato"));
  const lifetime = new AbortController();
  let stopped = false;
  let draining: Promise<unknown> | undefined;
  const telemetrySettings = loadTelemetrySettings();
  const installId = loadInstallId(options.userData);
  // Variant is fixed for the process lifetime so every run in a session lands in one arm.
  const variant = assignVariant(installId, telemetrySettings.variant);
  const policyProfile = POLICY_VARIANTS[variant];
  const telemetry = new LangfuseExporter(db, () => telemetrySettings, { installId, accountId: accountId(options.account.email), appVersion: options.appVersion, os: process.platform });
  let collections: Collection[] = [];
  const resolvedModelAlias = async () => current.modelAlias;

  // Content fingerprint per collection: lets the external benchmark match a trajectory to a corpus it also holds.
  const corpusFingerprints: Record<string, string> = {};
  const refreshFingerprint = async (name: string) => {
    try {
      corpusFingerprints[name] = await tomato.collectionFingerprint(name);
    } catch (error) {
      console.warn(`[agent] corpus fingerprint failed for ${name}:`, error);
    }
  };
  const watchers = new CollectionWatchers(tomato, () => options.emitCollectionsChanged(), (result) => {
    if (stopped) return;
    telemetry.indexSync(result);
    void refreshFingerprint(result.collection);
  });
  const harnessModel = settingsBackedModelClient(() => current, resolvedModelAlias, async () => configuredModel(modelConfig, "generation", "document"));
  const activeCollections = (workspaceId: string) => {
    const inactive = inactiveCollections(db, workspaceId);
    return collections.map((collection) => collection.name).filter((name) => !isHiddenCollection(name) && !inactive.has(name));
  };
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
    tomato,
    new URL(options.account.keys.maru.base_url),
    (document, localPath) => {
      lifetime.signal.throwIfAborted();
      db.prepare("UPDATE maru_documents SET local_path = ? WHERE ref_id = ?").run(localPath, document.refId);
    },
  );
  const maruAccess = new MaruAccess(db, maru, join(options.userData, "mcp-cache", "maru"));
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
      ...tomatoTools(tomato, DEFAULT_RETRIEVAL),
      ...(maru ? { maru } : {}),
      ...(trolley ? { trolley } : {}),
    },
    profiles: {
      retrieval: { ...PIPELINE_PROFILE, ...DEFAULT_RETRIEVAL },
      policy: { ...policyProfile, modelAlias: current.modelAlias || "gateway-default" },
      answer: { modelAlias: current.modelAlias || "gateway-default", promptVersion: ANSWER_PROMPT_VERSION },
    },
    activeCollections,
    excludedMaruStorages: (workspaceId) => excludedMaruStorages(db, workspaceId),
    authorizeContext: (threadId, signal) => maruAccess.authorizeThread(threadId, AbortSignal.any([signal, accessSignal()])),
    onExternalDocuments: (threadId, documents) => maruAccess.record(threadId, documents),
    emit,
    runMetadata: () => ({ variant, appVersion: options.appVersion, installId, corpusFingerprints: { ...corpusFingerprints } }),
  });
  telemetry.appSession(variant);

  const canvas = new CanvasFlow({
    db,
    model: harnessModel,
    retrieval: {
      search: (query, names, limit) => tomato.search(query, { collections: names, mode: DEFAULT_RETRIEVAL.mode, limit }),
      getChunks: (ids) => tomato.getChunks(ids),
      listSources: (names) => tomato.listSources(names),
      getSourceChunks: (sourceId) => tomato.getSourceChunks(sourceId),
    },
    profile: { ...policyProfile, modelAlias: configuredModel(modelConfig, "generation", "document") },
    activeCollections,
    emit,
    // Earlier documents stored in MARU are offered as references; the thread is granted access to what it reads.
    external: {
      find: ({ workspaceId, queries }, signal) => maru.findFiles(queries, excludedMaruStorages(db, workspaceId), AbortSignal.any([signal, accessSignal()])),
      load: async (threadId, document, signal) => {
        maruAccess.record(threadId, [document]);
        return maru.readDocument(document, signal);
      },
    },
    decide: decision ? (state, question, signal) => decideChoice(decision, state, "reference", question, signal) : undefined,
    // A file uploaded as a reference is indexed on its own, hidden from the person's collections.
    uploads: {
      ingest: async (path, signal) => {
        signal.throwIfAborted();
        await assertPublicSources(options.privateRoot, [path]);
        const source = await tomato.ingestFile(path, `upload_${createHash("sha256").update(path).digest("hex").slice(0, 16)}`, basename(path));
        return { sourceId: source.sourceId, relativePath: source.relativePath };
      },
    },
  });

  const workSourcesFlow = new WorkSourcesFlow(db, emit);
  const excelWorkerPath = join(dirname(options.workerPath), "excel.worker.js");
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
  const businessFlow = new BusinessFlow(db, [...businessTools.map((tool) => ({ ...tool, execute: ({ signal, values, files, checkpoint }: Parameters<typeof tool.execute>[0]) => executeBusinessJob(join(dirname(options.workerPath), "business.worker.js"), { toolId: tool.id, version: tool.version, input: { values, files, checkpoint } }, signal) })), excelTool], join(options.userData, "business-output"), emit, async (bytes, sheet) => {
    await readWorkbookJob(join(dirname(options.workerPath), "workbook.worker.js"), { bytes: Buffer.from(bytes), fingerprint: createHash("sha256").update(bytes).digest("hex"), action: sheet ? { kind: "validate", sheet } : { kind: "inspect" } });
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
    route: decision ? (text, routes, signal, context) => routeMessage(decision, text, signal, routes, context) : undefined,
    routingModelAlias: decision?.modelAlias,
    authorizeThread: (threadId, signal) => maruAccess.authorizeThread(threadId, AbortSignal.any([signal, accessSignal()])),
    emit: options.emitAgentEvent,
    onSettled: (runId) => telemetry.exportRun(db, runId),
  });

  const refreshCollections = async () => {
    collections = (await tomato.call("listCollections", [])).filter((collection) => !isHiddenCollection(collection.name));
    const names = new Set(collections.map((collection) => collection.name));
    for (const name of Object.keys(corpusFingerprints)) if (!names.has(name)) delete corpusFingerprints[name];
    await Promise.all(collections.filter((collection) => !corpusFingerprints[collection.name]).map((collection) => refreshFingerprint(collection.name)));
    return collections;
  };

  void refreshCollections()
    .then((list) => {
      if (stopped) return;
      watchers.start(list);
      for (const collection of list) watchers.requestSync(collection.name);
    })
    .catch(() => { if (!stopped) console.warn("[agent] tomato unavailable at startup"); });

  const quiesce = () => {
    if (stopped) return;
    stopped = true;
    lifetime.abort();
    watchers.stop();
    draining = harness.stop().then(() => Promise.allSettled([tomato.stop(), chat.stop(), canvas.stop(), businessFlow.stop()]));
  };

  return {
    db,
    tomato,
    watchers,
    canvas,
    workSourcesFlow,
    businessFlow,
    harness,
    startMessage: async (input) => harness.start(input),
    resumeRun: (runId, text, files) => { harness.resume(runId, text, files); },
    cancelRun: (runId) => harness.cancel(runId),
    collections: () => collections,
    refreshCollections,
    settings: () => current,
    listModels: () => (current.apiKey ? listModels(current.baseURL, current.apiKey) : Promise.resolve([])),
    resolvedModelAlias,
    telemetry,
    variant,
    variants: Object.keys(POLICY_VARIANTS),
    recordInteractionScore: (runId, kind) => telemetry.score(interactionScore(runId, kind)),
    async collectionSummaries(workspaceId) {
      const inactive = inactiveCollections(db, workspaceId);
      const status = await tomato.call("status", []);
      return status.filter((item) => !isHiddenCollection(item.name)).map((item) => {
        const state = watchers.state(item.name);
        return {
          name: item.name,
          path: item.path,
          active: !inactive.has(item.name),
          sources: item.sources,
          chunks: item.chunks,
          embedded: item.embedded,
          syncing: state?.syncing ?? false,
          analysisStatus: state?.syncing || state?.embedding ? "analyzing" : state?.pending ? "pending" : "idle",
          retryingFile: state?.retryingFile,
          lastError: state?.lastError,
          syncCounts: state?.lastReport ? { succeeded: Math.max(0, state.lastReport.scanned - state.lastReport.failed.length), failed: state.lastReport.failed.length } : undefined,
          failedFiles: state?.lastReport?.failed.map((failure) => ({ path: relative(item.path, failure.path).split(sep).join("/"), error: failure.error })) ?? [],
        };
      });
    },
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
