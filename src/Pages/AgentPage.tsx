import BusinessToolCard, {
  BusinessArtifacts,
} from "@Features/Agent/components/BusinessToolCard";
import { useContext, useEffect, useRef, useState } from "react";
import { version } from "../../package.json";
import { useLocation, useNavigate, useParams } from "react-router-dom";
import { IoSend } from "react-icons/io5";
import { FaStopCircle } from "react-icons/fa";
import {
  LuBrain,
  LuCirclePause,
  LuFile,
  LuFileText,
  LuPaperclip,
  LuX,
} from "react-icons/lu";
import type { WorkFile } from "@app-types/WorkSource.types";
import Navigation from "@Features/Sidebar/components/Navigation";
import WorkflowLauncher from "@Features/Agent/components/WorkflowLauncher";
import type { AppTab } from "@app-types/Navigation.types";
import { CLEF_ENABLED } from "@config/workflow";
import { useAgentApi } from "@Features/Agent/hooks/useAgentApi";
import { useThreadMessages } from "@Features/Agent/hooks/useThreadMessages";
import {
  ThreadsContext,
  type ThreadsContextType,
} from "@Contexts/ThreadsContext";
import { WORKSPACE_ID } from "@Contexts/ThreadsProvider";
import { useAgentRun, phaseLabel } from "@Features/Agent/hooks/useAgentRun";
import {
  useCanvasRun,
  canvasPhaseLabel,
} from "@Features/Agent/hooks/useCanvasRun";
import { useCollections } from "@Features/Agent/hooks/useCollections";
import { useMemories } from "@Features/Agent/hooks/useMemories";
import AgentMessages from "@Features/Agent/components/AgentMessages";
import CanvasPanel from "@Features/Agent/components/CanvasPanel";
import MissingTermsForm from "@Features/Agent/components/MissingTermsForm";
import AnchorChoicePrompt from "@Features/Agent/components/AnchorChoicePrompt";
import FolderPanel from "@Features/Agent/components/FolderPanel";
import MemoryPanel from "@Features/Agent/components/MemoryPanel";
import WorkSourcePanel from "@Features/Agent/components/WorkSourcePanel";
// import { guideCopy } from "@config/guideCopy";

const TAB_TITLES: Record<AppTab, string> = {
  home: "케찹이",
  work: "업무",
  upload: "문서",
  context: "컨텍스트",
};

const AgentPage = (): React.JSX.Element => {
  const api = useAgentApi();
  const navigate = useNavigate();
  const location = useLocation();
  const { threadId } = useParams<{ threadId: string }>();
  const selectedId = threadId ?? null;
  const { createThread } = useContext(ThreadsContext) as ThreadsContextType;
  const { messages, hasMore, reload, loadOlder, error: historyError } = useThreadMessages(
    api,
    selectedId,
  );
  const {
    view,
    attach: attachAgent,
    resume,
  } = useAgentRun(api, selectedId, () => void reload());
  const canvasRun = useCanvasRun(api, selectedId, () => void reload());
  const canvas = canvasRun.view;
  const collectionsState = useCollections(api, WORKSPACE_ID);
  const memoriesState = useMemories(api, WORKSPACE_ID);
  const [tab, setTab] = useState<AppTab>("home");
  const [input, setInput] = useState("");
  // Files attached in the composer for a conversational business tool (excel_work); sent with the next reply.
  const [attachments, setAttachments] = useState<WorkFile[]>([]);
  const [memoryEnabled, setMemoryEnabled] = useState(true);
  // Business results open in their own right-hand panel; closing it leaves a reopen button above the input.
  const [resultsHidden, setResultsHidden] = useState(false);
  const [resultsAvailable, setResultsAvailable] = useState(false);
  // An older Excel result picked in the results panel; the next chat request revises it instead of the latest one.
  const [revisionTarget, setRevisionTarget] = useState<string | null>(null);
  useEffect(() => { setResultsHidden(false); setResultsAvailable(false); }, [selectedId]);
  useEffect(() => { if (view.isRunning) setResultsHidden(false); }, [view.isRunning]);
  const [memoryStatus, setMemoryStatus] = useState<string | null>(null);
  const [starting, setStarting] = useState(false);
  const [dismissedActionId, setDismissedActionId] = useState<string | null>(
    null,
  );
  const [startError, setStartError] = useState<string | null>(null);
  const bottomRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  // Wraps whichever inline prompt (business input card or anchor choice) is waiting, so 이어가기 can bring it into view.
  const promptRef = useRef<HTMLDivElement>(null);
  const [stopping, setStopping] = useState(false);
  const [changingWorkflow, setChangingWorkflow] = useState(false);
  const [correction, setCorrection] = useState("");
  const [switching, setSwitching] = useState(false);

  useEffect(() => { setChangingWorkflow(false); setCorrection(""); }, [selectedId]);
  const awaitingContractRequest =
    location.state?.workflow === "doc" &&
    !view.runId &&
    !canvas.runId &&
    messages.length === 0;

  useEffect(() => {
    if (awaitingContractRequest) inputRef.current?.focus();
  }, [awaitingContractRequest, location.key]);

  useEffect(() => {
    void api?.getWorkspace().then((workspace) => {
      setMemoryEnabled(workspace.memoryEnabled);
    });
  }, [api]);

  // Any navigation (thread pick, 새 질문, workflow start) brings the chat screen back.
  useEffect(() => {
    setTab("home");
  }, [location.key]);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [
    messages,
    view.streamingText,
    view.phase,
    view.action,
    starting,
    canvas.phase,
  ]);

  const conversational = view.action?.type === "business_tool" && view.action.conversational === true && view.waitingQuestion !== null;
  useEffect(() => { if (!conversational) setAttachments([]); }, [conversational]);

  if (!api) {
    return (
      <div className="flex flex-1 min-h-0 overflow-hidden">
        <Navigation tab={tab} onChange={setTab} />
        <div className="flex flex-1 items-center justify-center text-sm text-[#71717A]">
          케찹이는 데스크톱 앱에서만 사용할 수 있습니다.
        </div>
      </div>
    );
  }

  const canvasActive = Boolean(canvas.runId);
  const busy = starting || stopping || switching || view.isRunning || canvas.isBusy;
  const attachFiles = async () => {
    if (view.action?.type !== "business_tool") return;
    try {
      const picked = await api.pickWorkFiles(true, view.action.uploadOnly);
      setAttachments((current) => [...current, ...picked].filter((file, index, list) => list.findIndex((item) => item.sourceId === file.sourceId && item.relativePath === file.relativePath) === index));
      inputRef.current?.focus();
    } catch (cause) {
      setStartError(cause instanceof Error ? cause.message : String(cause));
    }
  };
  /** Quick-reply chips on the business card answer exactly like typing the label in the composer. */
  const reply = async (text: string) => {
    if (busy || view.waitingQuestion === null) return;
    const files = attachments;
    setAttachments([]);
    await resume(text, files);
  };
  const agentPending = view.isRunning || view.waitingQuestion !== null;
  const canvasPending = canvas.isBusy || canvas.interrupt !== null;
  const activeRunId = agentPending
    ? view.runId
    : canvasPending
      ? canvas.runId
      : null;

  const stopWorkflow = async () => {
    if (stopping) return;
    if (awaitingContractRequest && !starting) {
      setInput("");
      navigate(location.pathname, { replace: true, state: null });
      return;
    }
    if (!activeRunId) return;
    setStopping(true);
    setStartError(null);
    try {
      await api.cancelRun(activeRunId);
    } catch (cause) {
      setStartError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setStopping(false);
    }
  };

  const changeWorkflow = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!activeRunId || !correction.trim() || switching) return;
    setSwitching(true);
    setStartError(null);
    try {
      await api.switchWorkflow(activeRunId, correction.trim());
      setChangingWorkflow(false);
      setCorrection("");
    } catch (cause) {
      setStartError(cause instanceof Error ? cause.message : String(cause));
    } finally { setSwitching(false); }
  };

  const continueWorkflow = () => {
    if (view.action?.type === "work_sources") setDismissedActionId(null);
    else if (
      (view.action?.type === "business_tool" && !conversational) ||
      canvas.interrupt?.type === "awaiting_anchor_choice"
    ) {
      promptRef.current?.scrollIntoView({
        behavior: "smooth",
        block: "center",
      });
      promptRef.current?.focus({ preventScroll: true });
    } else {
      if (canvas.interrupt?.type === "awaiting_edit") canvasRun.reopen();
      inputRef.current?.focus();
    }
  };

  const toggleMemory = async (enabled: boolean) => {
    setMemoryEnabled(enabled);
    setMemoryStatus(null);
    try {
      await api.setMemoryEnabled(WORKSPACE_ID, enabled);
    } catch (cause) {
      setMemoryEnabled(!enabled);
      setMemoryStatus(cause instanceof Error ? cause.message : String(cause));
    }
  };

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    const text = input.trim();
    if ((!text && !(conversational && attachments.length)) || busy) return;
    if (canvasActive && canvas.interrupt) {
      setInput("");
      await canvasRun.sendMessage(text);
      return;
    }
    if (view.waitingQuestion !== null) {
      setInput("");
      if (conversational) await reply(text);
      else await resume(text);
      return;
    }
    setInput("");
    if (revisionTarget && !activeRunId) {
      await startRequest(text, "excel_work", selectedId, revisionTarget);
      return;
    }
    await startRequest(
      text,
      awaitingContractRequest ? "doc" : "auto",
      selectedId,
    );
  };

  /** "auto" lets the Harness resolve $commands and the default workflow. */
  const startRequest = async (
    text: string,
    mode: string,
    threadId: string | null,
    baseArtifactId?: string,
  ) => {
    setStartError(null);
    setStarting(true);
    try {
      let target = threadId;
      if (!target) {
        target = (await createThread())?.id ?? null;
        if (target)
          navigate(`/agent/${target}`, {
            state: awaitingContractRequest ? { workflow: "doc" } : null,
          });
      }
      if (!target) return;
      const started = await api.startRun({
        threadId: target,
        workspaceId: WORKSPACE_ID,
        text,
        mode,
        baseArtifactId,
      });
      if (started.kind === "canvas") canvasRun.attach(started.runId);
      else attachAgent(started.runId, started.action, started.status);
      void reload(target);
    } catch (cause) {
      setStartError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setStarting(false);
    }
  };

  const placeholder = (() => {
    if (awaitingContractRequest)
      return "계약서 종류와 주요 조건을 입력해 주세요";
    if (canvas.interrupt?.type === "awaiting_anchor_choice")
      return "위에서 고르거나 채팅으로 말씀해 주세요 (예: 추천대로 진행해, 2번도 참고해)";
    if (canvas.actionContexts.length > 1)
      return `선택한 ${canvas.actionContexts.length}개 블록에 적용할 내용을 입력하세요`;
    if (canvas.actionContexts[0]?.op === "edit")
      return "선택한 블록을 어떻게 수정할지 입력하세요";
    if (canvas.actionContexts[0]?.op === "add")
      return "선택한 블록 아래에 추가할 내용을 입력하세요";
    if (canvas.interrupt?.type === "awaiting_edit")
      return "고칠 내용이나 궁금한 점을 입력하세요 (예: 제3조 대금을 분할 지급으로 바꿔줘)";
    if (conversational && view.action?.type === "business_tool" && !view.action.input.files.source?.length)
      return "원하는 작업을 적고 📎로 엑셀 파일을 첨부하세요";
    if (conversational)
      return "답변이나 수정할 내용을 입력하세요";
    if (view.action?.type === "business_tool" && (view.action.revisionMode || view.action.fields.some((field) => field.key === "revisionAnswer")))
      return "수정할 내용이나 질문을 입력하세요 (위 카드에 입력해도 같습니다)";
    if (view.waitingQuestion !== null)
      return "에이전트의 질문에 답해 주세요...";
    return "무엇을 도와드릴까요? 예: 계약서 초안 작성, 일일자금일보 작성";
  })();
  const errorText = startError ?? historyError ?? view.error ?? canvas.error ?? null;
  const responsePersisted = Boolean(
    !view.isRunning &&
    view.runId &&
    view.streamingText &&
    messages.some(
      (message) =>
        message.role === "assistant" &&
        message.runId === view.runId &&
        message.content === view.streamingText,
    ),
  );
  const streamingText = responsePersisted ? "" : view.streamingText;
  const workflowBusy = stopping || starting || view.isRunning || canvas.isBusy;
  const workflowStatus = (() => {
    if (stopping) return "작업을 중단하는 중...";
    if (starting) return "요청을 준비하는 중...";
    if (view.isRunning) return phaseLabel(view.phase) || "작업 중...";
    if (canvas.isBusy)
      return canvasPhaseLabel(canvas.phase) || "문서를 처리하는 중...";
    if (view.action) return `${view.action.title} · 입력 대기`;
    if (canvas.interrupt?.type === "awaiting_anchor_choice")
      return "계약서 작성 · 참고 문서 선택 대기";
    if (canvas.interrupt?.type === "awaiting_edit")
      return "문서 작성 · 초안 검토 및 수정 대기";
    if (view.waitingQuestion !== null)
      return "답변 대기 · 아래에 답변을 입력해 주세요";
    if (awaitingContractRequest) return "계약서 작성 · 요청 입력 대기";
    return "진행 중인 업무가 없습니다";
  })();
  const canContinue =
    !busy && (awaitingContractRequest || agentPending || canvasPending);

  return (
    <div className="flex flex-1 min-h-0 overflow-hidden font-['Inter',sans-serif]">
      <Navigation tab={tab} onChange={setTab} />

      <div className="flex flex-col flex-1 min-w-0 min-h-0 bg-white dark:bg-[#0F0F0F]">
        <div className="flex shrink-0 items-center gap-3 h-[60px] px-6 border-b border-[#E4E4E7] dark:border-[#27272A]">
          <span className="text-lg font-semibold text-[#18181B] dark:text-[#FAFAFA]">
            {TAB_TITLES[tab]}
          </span>
          {tab === "home" && (
            <span className="text-xs text-[#71717A]">
              현재 질문은 이 대화에만 적용됩니다.
            </span>
          )}
          <span className="ml-auto shrink-0 text-xs text-[#71717A] dark:text-[#A1A1AA]" aria-label={`앱 버전 ${version}`}>
            v{version}
          </span>
        </div>

        {tab !== "home" && (
          <div
            role="tabpanel"
            className={`flex-1 min-h-0 px-6 md:px-8 py-6 ${tab === "upload" ? "flex flex-col overflow-hidden" : "overflow-y-auto"}`}
          >
            <div className={`mx-auto w-full max-w-3xl ${tab === "upload" ? "flex min-h-0 flex-1 flex-col" : ""}`}>
              {tab === "work" && (
                <>
                  <p className="mb-4 text-sm text-[#71717A]">
                    실행할 업무를 고르면 새 대화에서 안내합니다.
                  </p>
                  <WorkflowLauncher
                    disabled={busy}
                    onStart={(workflow) => {
                      setTab("home");
                      if (workflow.mode === "doc") {
                        setInput("");
                        setStartError(null);
                        navigate("/agent", { state: { workflow: "doc" } });
                        return;
                      }
                      void startRequest(workflow.label, workflow.mode, null);
                    }}
                  />
                </>
              )}
              {tab === "upload" && (
                <>
                  <FolderPanel api={api} workspaceId={WORKSPACE_ID}
                    collections={collectionsState.collections} error={collectionsState.error}
                    onAdd={() => void collectionsState.add()}
                    onRemove={collectionsState.remove} onSync={collectionsState.sync} />
                </>
              )}
              {tab === "context" && (
                <section>
                  <div className="flex items-center justify-between gap-3">
                    <h3 className="flex items-center gap-1.5 text-sm font-semibold text-[#18181B] dark:text-[#FAFAFA]">
                      <LuBrain className="h-4 w-4" />
                      저장된 컨텍스트
                    </h3>
                    <label className="flex items-center gap-1.5 text-xs text-[#71717A]">
                      <input
                        type="checkbox"
                        checked={memoryEnabled}
                        onChange={(event) =>
                          void toggleMemory(event.target.checked)
                        }
                      />
                      사용
                    </label>
                  </div>
                  <p className="mb-4 mt-1 text-xs leading-relaxed text-[#71717A]">
                    {memoryEnabled
                      ? "고정한 항목은 항상, 나머지는 관련 질문에서 사용합니다."
                      : "꺼져 있어 저장된 컨텍스트를 답변에 사용하지 않습니다."}
                  </p>
                  {memoryStatus && (
                    <p className="mb-3 text-xs text-[#DC2626]">
                      {memoryStatus}
                    </p>
                  )}
                  <MemoryPanel
                    memories={memoriesState.memories}
                    onAdd={memoriesState.add}
                    onUpdate={memoriesState.update}
                    onPin={memoriesState.setPinned}
                    onConfirm={memoriesState.confirm}
                    onDelete={memoriesState.remove}
                  />
                </section>
              )}

            </div>
          </div>
        )}

        <div className={tab === "home" ? "flex flex-1 min-h-0" : "hidden"}>
          <div className="flex flex-col flex-1 min-w-0 min-h-0">
            <div className="flex-1 overflow-y-auto px-6 md:px-8 py-4">
              <div className="mx-auto w-full max-w-3xl">
                <AgentMessages
                  initialPrompt={
                    awaitingContractRequest
                      ? "어떤 계약서 작성을 도와드릴까요?"
                      : undefined
                  }
                  messages={messages}
                  streamingText={streamingText}
                  streamingRunId={view.runId}
                  streamingCitations={responsePersisted ? [] : view.citations}
                  streamingAppliedContext={
                    responsePersisted ? { memories: [] } : view.appliedContext
                  }
                  progressText={null}
                  hasMore={hasMore}
                  onLoadOlder={() => void loadOlder()}
                  onOpenCitation={(runId, evidenceId) =>
                    void api.openCitation(runId, evidenceId).catch(() => setStartError("원문을 열지 못했습니다. 문서 접근 권한과 연결 상태를 확인해 주세요."))
                  }
                />
                {view.action?.type === "business_tool" && view.runId && (
                  <div
                    ref={promptRef}
                    tabIndex={-1}
                    aria-label={`${view.action.title} 입력 대기`}
                  >
                    <BusinessToolCard
                      key={view.action.id}
                      api={api}
                      runId={view.runId}
                      action={view.action}
                      onReply={(text) => void reply(text)}
                      replyDisabled={busy}
                    />
                  </div>
                )}
                {canvas.interrupt?.type === "awaiting_anchor_choice" && (
                  <div ref={promptRef} tabIndex={-1} aria-label="참고 문서 선택">
                    <AnchorChoicePrompt
                      candidates={canvas.interrupt.candidates}
                      recommendedIds={canvas.interrupt.recommended}
                      onUpload={canvas.interrupt.can_upload ? () => void canvasRun.uploadReference() : undefined}
                      selectedIds={canvas.selectedAnchorIds}
                      disabled={canvas.isBusy}
                      onToggle={canvasRun.toggleAnchor}
                      onSubmit={(action) =>
                        void canvasRun.submitAnchorChoice(action)
                      }
                    />
                  </div>
                )}
                {canvas.canvas && canvasRun.showMissingTermsForm && (
                  <MissingTermsForm
                    terms={canvas.canvas.missing_terms}
                    disabled={canvas.isBusy}
                    onSubmit={canvasRun.submitMissingTerms}
                  />
                )}
                <div ref={bottomRef} />
              </div>
            </div>

            <div className="px-6 md:px-8 pb-4">
              <div className="mx-auto w-full max-w-3xl">
                {errorText && (
                  <div className="mb-2 text-xs text-[#DC2626]">{errorText}</div>
                )}
                {canvas.actionContexts.length > 0 && (
                  <div className="flex flex-wrap gap-2 mb-2">
                    {canvas.actionContexts.map((context) => (
                      <span
                        key={
                          context.op === "edit"
                            ? `edit:${context.block_id}`
                            : `add:${context.after_block_id}`
                        }
                        className="inline-flex items-center gap-2 rounded-full border border-[#0066FF] bg-[#EFF6FF] px-3 py-1 text-xs font-medium text-[#0066FF] dark:bg-[#0B1B33]"
                      >
                        {context.label}{" "}
                        {context.op === "edit" ? "수정" : "아래 추가"}
                        <button
                          type="button"
                          onClick={() => canvasRun.removeContext(context)}
                          className="rounded-full hover:bg-[#0066FF] hover:text-white w-4 h-4 leading-none"
                          title="선택 해제"
                        >
                          ×
                        </button>
                      </span>
                    ))}
                  </div>
                )}
                {canvas.canvas && canvas.hidden && (
                  <button
                    type="button"
                    onClick={canvasRun.reopen}
                    className="inline-flex items-center gap-1 mb-2 rounded border border-[#D4D4D8] dark:border-[#52525B] p-2 bg-white dark:bg-[#18181B] text-sm text-black dark:text-white"
                  >
                    <LuFileText aria-hidden />
                    {canvas.canvas.title || "문서"} 다시 열기
                  </button>
                )}
                {resultsAvailable && resultsHidden && (
                  <button
                    type="button"
                    onClick={() => setResultsHidden(false)}
                    className="inline-flex items-center gap-1 mb-2 rounded border border-[#D4D4D8] dark:border-[#52525B] p-2 bg-white dark:bg-[#18181B] text-sm text-black dark:text-white"
                  >
                    <LuFileText aria-hidden />
                    업무 결과 다시 열기
                  </button>
                )}
                <div
                  role="group"
                  aria-label="워크플로 상태"
                  className="flex flex-wrap items-center gap-3 mb-2 rounded-lg border border-[#E4E4E7] dark:border-[#27272A] bg-[#F4F4F5] dark:bg-[#1F1F1F] px-3 py-2 text-sm"
                >
                  <LuCirclePause
                    aria-hidden
                    className="w-4 h-4 shrink-0 text-[#0066FF]"
                  />
                  <span
                    role="status"
                    className={`flex-1 font-medium text-[#18181B] dark:text-[#FAFAFA] ${workflowBusy ? "animate-pulse motion-reduce:animate-none" : ""}`}
                  >
                    {workflowStatus}
                  </span>
                  {CLEF_ENABLED && activeRunId && !starting && (
                    <button type="button" disabled={stopping || switching || view.phase === "routing" || canvas.phase === "routing"} onClick={() => setChangingWorkflow((value) => !value)}
                      aria-expanded={changingWorkflow} aria-controls="workflow-correction" className="rounded px-3 py-1 text-[#0066FF] disabled:opacity-40">
                      작업 변경
                    </button>
                  )}
                  {canContinue && (
                    <button
                      type="button"
                      onClick={continueWorkflow}
                      className="rounded bg-[#0066FF] px-3 py-1 font-medium text-white"
                    >
                      이어가기
                    </button>
                  )}
                  {(activeRunId || awaitingContractRequest || starting) && (
                    <button
                      type="button"
                      disabled={stopping || (!activeRunId && starting)}
                      onClick={() => void stopWorkflow()}
                      className="rounded px-3 py-1 text-[#DC2626] hover:bg-[#FEE2E2] dark:hover:bg-[#3B1111] disabled:opacity-40"
                    >
                      작업 중단
                    </button>
                  )}
                </div>
                {CLEF_ENABLED && changingWorkflow && activeRunId && (
                  <form id="workflow-correction" onSubmit={(event) => void changeWorkflow(event)} className="mb-3 flex flex-wrap items-end gap-2 rounded-lg border border-[#E4E4E7] dark:border-[#27272A] p-3">
                    <label className="flex-1 min-w-48 text-sm text-[#18181B] dark:text-[#FAFAFA]">
                      어떤 작업으로 바꿀까요?
                      <input autoFocus value={correction} onChange={(event) => setCorrection(event.target.value)} maxLength={20000} disabled={switching}
                        placeholder="예: 문서 작성이 아니라 엑셀 합계가 필요해요" className="mt-2 w-full rounded border border-[#D4D4D8] dark:border-[#52525B] bg-transparent p-2" />
                    </label>
                    <button type="submit" disabled={!correction.trim() || switching} className="rounded bg-[#0066FF] px-3 py-2 text-sm text-white disabled:opacity-40">변경하기</button>
                    <button type="button" onClick={() => setChangingWorkflow(false)} className="rounded px-3 py-2 text-sm text-[#71717A]">닫기</button>
                  </form>
                )}
                {conversational && attachments.length > 0 && (
                  <ul aria-label="첨부한 파일" className="mb-2 flex min-w-0 flex-wrap gap-2">
                    {attachments.map((file) => (
                      <li key={`${file.sourceId}:${file.relativePath}`} className="flex max-w-full items-center gap-2 rounded-xl border border-[#E4E4E7] bg-white py-1 pl-3 pr-1 text-xs dark:border-[#3F3F46] dark:bg-[#27272A] dark:text-[#FAFAFA]">
                        <LuFile aria-hidden className="h-4 w-4 shrink-0 text-[#71717A]" />
                        <span title={file.relativePath || file.name} className="min-w-0 truncate">{file.relativePath || file.name}</span>
                        <button type="button" aria-label={`${file.name} 첨부 빼기`} onClick={() => setAttachments((current) => current.filter((item) => item !== file))} className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg text-[#71717A] hover:bg-[#F4F4F5] dark:hover:bg-[#3F3F46]">
                          <LuX aria-hidden className="h-3.5 w-3.5" />
                        </button>
                      </li>
                    ))}
                  </ul>
                )}
                <form
                  onSubmit={submit}
                  className="flex items-end gap-2 p-2 rounded-xl border border-[#E4E4E7] dark:border-[#27272A]"
                >
                  {conversational && (
                    <button type="button" onClick={() => void attachFiles()} disabled={busy} title="엑셀 파일 첨부" aria-label="엑셀 파일 첨부" className="p-2 text-[#52525B] hover:text-[#18181B] disabled:opacity-40 dark:text-[#A1A1AA] dark:hover:text-[#FAFAFA]">
                      <LuPaperclip className="w-5 h-5" />
                    </button>
                  )}
                  <textarea
                    ref={inputRef}
                    value={input}
                    onChange={(event) => setInput(event.target.value)}
                    onKeyDown={(event) => {
                      // 한글 등 IME 조합 중 Enter는 조합 확정용이므로 전송하지 않는다.
                      // 여기서 전송하면 입력창을 비운 뒤 조합 중이던 마지막 글자가 다시 들어간다.
                      if (event.nativeEvent.isComposing || event.keyCode === 229) return;
                      if (event.key === "Enter" && !event.shiftKey) {
                        event.preventDefault();
                        void submit(event);
                      }
                    }}
                    placeholder={placeholder}
                    rows={2}
                    className="flex-1 resize-none bg-transparent px-2 py-1 text-sm outline-none text-[#18181B] dark:text-[#FAFAFA]"
                  />
                  {busy ? (
                    <button
                      type="button"
                      disabled={stopping || !activeRunId}
                      onClick={() => void stopWorkflow()}
                      className="p-2 text-[#DC2626]"
                      title="중단"
                    >
                      <FaStopCircle className="w-5 h-5" />
                    </button>
                  ) : (
                    <button
                      type="submit"
                      disabled={!input.trim() && !(conversational && attachments.length)}
                      className="p-2 text-[#0066FF] disabled:opacity-40"
                      title="보내기"
                    >
                      <IoSend className="w-5 h-5" />
                    </button>
                  )}
                </form>
              </div>
            </div>
          </div>

          {selectedId && (
            <BusinessArtifacts
              api={api}
              threadId={selectedId}
              running={view.isRunning}
              hidden={resultsHidden}
              onClose={() => setResultsHidden(true)}
              onAvailableChange={setResultsAvailable}
              onRevisionTargetChange={setRevisionTarget}
            />
          )}
          {canvas.canvas && !canvas.hidden && (
            <CanvasPanel
              canvas={canvas.canvas}
              changedBlockIds={canvas.changedBlockIds}
              canUndo={
                canvas.interrupt?.type === "awaiting_edit" &&
                canvas.interrupt.can_undo
              }
              canRedo={
                canvas.interrupt?.type === "awaiting_edit" &&
                canvas.interrupt.can_redo
              }
              onClose={canvasRun.close}
              activeActionContexts={canvas.actionContexts}
              onEditBlock={canvasRun.startEditBlock}
              onAddBlockAfter={canvasRun.startAddBlockAfter}
              onDeleteBlock={canvasRun.deleteBlock}
              onUpdateBlockContent={canvasRun.updateBlockContent}
              onChangeVersion={canvasRun.changeVersion}
              onFinalize={canvasRun.finalize}
              onOpenSource={(documentId) =>
                canvas.canvas &&
                void api.openCanvasSource(canvas.canvas.canvas_id, documentId)
              }
            />
          )}
        </div>
      </div>

      {view.action?.type === "work_sources" &&
        view.runId &&
        view.action.id !== dismissedActionId && (
          <WorkSourcePanel
            key={view.action.id}
            api={api}
            request={{ runId: view.runId, actionId: view.action.id }}
            onClose={() => setDismissedActionId(view.action!.id)}
          />
        )}
    </div>
  );
};

export default AgentPage;
