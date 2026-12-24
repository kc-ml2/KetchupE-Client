import { useState } from "react";
import type { ToolActivity, ToolStatus } from "../types";

const toolLabel = (name: string) => {
  switch (name) {
    case "mcp__maru__browse_storage":
      return "폴더 구조 확인";
    case "mcp__maru__find_storage":
      return "파일 검색";
    case "excel_create":
      return "새 Excel 파일 만들기";
    case "daily_cash":
      return "일일자금일보 워크플로";
    case "groupware_approval":
      return "그룹웨어 전자결재";
    default:
      return name.replace(/^mcp__maru__/, "");
  }
};

const StatusIcon = ({ status }: { status: ToolStatus }) => {
  if (status === "running" || status === "sleeping" || status === "waiting") {
    return <span className="h-3.5 w-3.5 animate-spin rounded-full border-[1.5px] border-primary/25 border-t-primary" />;
  }
  if (status === "error") {
    return <span className="flex h-4 w-4 items-center justify-center rounded-full bg-red-100 text-[10px] font-bold text-red-600">!</span>;
  }
  if (status === "done") {
    return (
      <svg viewBox="0 0 16 16" className="h-4 w-4 text-emerald-600" fill="none" aria-hidden>
        <path d="m4 8.5 2.5 2.5L12 5.5" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" />
      </svg>
    );
  }
  return <span className="h-2 w-2 rounded-full bg-gray-300" />;
};

const statusText = (status: ToolStatus) => {
  switch (status) {
    case "running": return "실행 중";
    case "sleeping":
    case "waiting": return "응답 대기";
    case "done": return "완료";
    case "error": return "오류";
    default: return "대기";
  }
};

type DailyCashStepKey = "caper" | "previousReport" | "weeklyPlans" | "rates" | "ledger" | "review" | "export";

const dailyCashSteps: { key: DailyCashStepKey; label: string }[] = [
  { key: "caper", label: "Caper 자금현황 조회" },
  { key: "previousReport", label: "전일 일보 조회" },
  { key: "weeklyPlans", label: "주간자금계획 조회" },
  { key: "rates", label: "환율 확인" },
  { key: "ledger", label: "거래 검산" },
  { key: "review", label: "최종 검토" },
  { key: "export", label: "Excel 저장" },
];

const stepKeyOf = (step: unknown): DailyCashStepKey | null => {
  switch (step) {
    case "preflight":
    case "dates":
    case "evidence":
      return "caper";
    case "caper":
    case "previousReport":
    case "weeklyPlans":
      return step;
    case "rates":
      return "rates";
    case "analysis":
    case "ledger":
      return "ledger";
    case "review":
      return "review";
    case "export":
      return "export";
    default:
      return null;
  }
};

type DailyCashDetails = { workflow?: string; status?: string; step?: string; saved?: boolean };

const dailyCashStepsOf = (item: ToolActivity) => {
  if (item.name !== "daily_cash") return null;
  const details = (item.details && typeof item.details === "object" ? item.details : {}) as DailyCashDetails;
  if (details.workflow !== "daily_cash") return null;
  return {
    current: stepKeyOf(details.step),
    cancelled: details.status === "cancelled",
    completed: details.status !== "cancelled" && (item.status === "done" || details.status === "completed"),
    skipped: details.status === "completed" && !details.saved,
    failed: details.status === "failed" || details.status === "blocked" || item.status === "error",
    waiting: details.status === "needs_input",
  };
};

const DailyCashSteps = ({ item }: { item: ToolActivity }) => {
  const state = dailyCashStepsOf(item);
  if (!state) return null;
  const index = dailyCashSteps.findIndex(step => step.key === state.current);

  return (
    <ol className="mt-1.5 flex flex-wrap items-center gap-x-2 gap-y-1" aria-label="일일자금일보 단계">
      {dailyCashSteps.map((step, position) => {
        const skipped = step.key === "export" && state.skipped;
        const status = skipped ? "pending" : state.completed || position < index ? "done"
          : position !== index ? "pending" : state.cancelled ? "waiting" : state.failed ? "error" : state.waiting ? "waiting" : "active";
        const dot = status === "done"
          ? "bg-emerald-500"
          : status === "active"
            ? "animate-pulse bg-primary"
            : status === "waiting"
              ? "bg-amber-500"
              : status === "error"
                ? "bg-red-500"
                : "bg-gray-300";
        const label = status === "done"
          ? "text-subtext"
          : status === "active"
            ? "font-medium text-primary"
            : status === "waiting"
              ? "font-medium text-amber-700"
              : status === "error"
                ? "font-medium text-red-600"
                : "text-gray-400";
        return (
          <li key={step.key} aria-current={position === index && !state.completed ? "step" : undefined} className="flex items-center gap-1.5">
            {position > 0 && <span className="h-px w-2.5 bg-lightgray" aria-hidden />}
            <span className={`h-1.5 w-1.5 shrink-0 rounded-full ${dot}`} aria-hidden />
            <span className={`text-[10px] ${label}`}>{skipped ? "저장 안 함" : step.label}</span>
          </li>
        );
      })}
    </ol>
  );
};

const workflowCancelled = (item: ToolActivity) => {
  if (dailyCashStepsOf(item)?.cancelled) return true;
  const details = item.details && typeof item.details === "object" ? item.details as { workflow?: string; status?: string } : {};
  return details.workflow === "groupware_approval" && details.status === "cancelled";
};

const ActivityRow = ({ item }: { item: ToolActivity }) => {
  const cancelled = workflowCancelled(item);
  const active = item.status !== "done" && item.status !== "error";

  return (
    <div className="flex items-center gap-2.5 border-t border-lightgray/70 px-3 py-2.5 first:border-t-0">
        {cancelled ? <span className="text-amber-600">■</span> : <StatusIcon status={item.status} />}
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2">
            <span className="text-xs font-medium text-text">{toolLabel(item.name)}</span>
            <span className={`text-[10px] ${cancelled ? "text-amber-700" : item.status === "error" ? "text-red-600" : active ? "text-primary" : "text-subtext"}`}>
              {cancelled ? "중단" : statusText(item.status)}
            </span>
          </div>
          <DailyCashSteps item={item} />
        </div>
    </div>
  );
};

export const ActivityPanel = ({ items, history = false }: { items: ToolActivity[]; history?: boolean }) => {
  const [expanded, setExpanded] = useState<boolean>();
  const open = expanded ?? !history;
  if (items.length === 0) return null;

  const completed = items.filter((item) => item.status === "done" || item.status === "error").length;
  const hasActive = completed < items.length;
  const failed = items.find(item => item.status === "error" && !workflowCancelled(item));
  const stopped = failed ?? items.find(workflowCancelled);
  const failedStep = stopped && dailyCashStepsOf(stopped)?.current;
  const label = dailyCashSteps.find(step => step.key === failedStep)?.label;
  const summary = stopped ? [failed ? "작업 실패" : "작성 중단", label ?? toolLabel(stopped.name)].join(" · ") : "작업 완료";

  return (
    <section className="ml-11 max-w-[calc(100%-2.75rem)] overflow-hidden rounded-xl border border-lightgray bg-white" aria-label="도구 실행 과정" aria-live="polite">
      <button type="button" onClick={() => setExpanded(!open)} className="flex w-full items-center gap-2 px-3 py-2 text-left hover:bg-gray-50/70" aria-expanded={open}>
        <span className={`h-1.5 w-1.5 rounded-full ${hasActive ? "animate-pulse bg-primary" : failed ? "bg-red-500" : stopped ? "bg-amber-500" : "bg-emerald-500"}`} />
        <span className="text-[11px] font-medium text-text">{history ? summary : "작업 과정"}</span>
        {!history && <span className="text-[10px] text-subtext">{completed}/{items.length}</span>}
        <svg viewBox="0 0 16 16" className={`ml-auto h-3.5 w-3.5 text-subtext transition-transform ${open ? "rotate-180" : ""}`} fill="none" aria-hidden>
          <path d="m4 6 4 4 4-4" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      </button>
      {open && <div className="border-t border-lightgray/70">{items.map((item) => <ActivityRow key={item.id} item={item} />)}</div>}
    </section>
  );
};
