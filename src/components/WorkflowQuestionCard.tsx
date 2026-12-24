import { useState } from "react";
import { formatWon } from "../formatWon";
import { MovementEditor, type Row, type Residual, type FlowCheck, type Reschedule } from "./MovementEditor";
import type { ToolActivity } from "../types";

function movementError(value: string) {
  const rows: Row[] = JSON.parse(value);
  const index = rows.findIndex(row => !row.description.trim() || !["in", "out"].includes(row.direction) || !/^\d+$/.test(row.amount) || BigInt(row.amount) <= 0n);
  return index < 0 ? null : `${index + 1}번째 거래의 적요와 금액을 확인해 주세요. 금액은 1원 이상이어야 합니다.`;
}

const movementKeys = new Set(["actualMovements", "planMovements", "depositMovements"]);
const titles: Record<string, string> = {
  ACCOUNT_BINDING: "계좌 연결", UNEXPLAINED_FLOW: "미확인 입출금", MOVEMENT_ACCOUNT: "거래 계좌 확인",
  CASH_RECONCILE: "계좌별 입출금 확인", CASH_CHANGES_INVALID: "입출금 금액 확인",
  DEPOSIT_MISMATCH: "정기예금 확인", CLOSING_MISMATCH: "마감잔액 확인", REVIEW: "최종 검토",
  LOGIN_REQUIRED: "로그인 필요", APPROVAL_LINE_REQUIRED: "결재선 지정",
};

type QuestionField = {
  key: string;
  label: string;
  type: "confirm" | "json" | "number" | "text" | "select";
  confirm?: string;
  value?: string;
  options?: { value: string; label: string }[];
  residuals?: Residual[];
  flowChecks?: FlowCheck[];
  reschedule?: Reschedule;
};

type QuestionDetails = {
  workflow: "daily_cash" | "groupware_approval";
  status: "needs_input";
  code: string;
  question: string;
  notes?: string[];
  signalKey: string;
  preview?: boolean;
  fields: QuestionField[];
};

function questionOf(item: ToolActivity): QuestionDetails | null {
  if (item.status !== "sleeping" || typeof item.taskId !== "number" || !item.details || typeof item.details !== "object") return null;
  const details = item.details as Partial<QuestionDetails>;
  if (
    (details.workflow !== "daily_cash" && details.workflow !== "groupware_approval") || details.status !== "needs_input" ||
    typeof details.code !== "string" || typeof details.question !== "string" || typeof details.signalKey !== "string" ||
    (details.notes !== undefined && (!Array.isArray(details.notes) || !details.notes.every(note => typeof note === "string"))) ||
    !Array.isArray(details.fields) || details.fields.length === 0
  ) return null;
  const fields = details.fields.filter((field): field is QuestionField => (
    !!field && typeof field.key === "string" && typeof field.label === "string" &&
    ["confirm", "json", "number", "text", "select"].includes(field.type) &&
    (field.confirm === undefined || typeof field.confirm === "string") &&
    (field.value === undefined || typeof field.value === "string") &&
    (field.reschedule === undefined || (typeof field.reschedule?.from === "string" && typeof field.reschedule.to === "string" &&
      Array.isArray(field.reschedule.indices) && field.reschedule.indices.every(Number.isInteger))) &&
    (field.flowChecks === undefined || (Array.isArray(field.flowChecks) && field.flowChecks.every(check =>
      !!check && ["in", "out"].includes(check.direction) && Array.isArray(check.targets) && check.targets.every(t =>
        !!t && typeof t.account === "string" && typeof t.amount === "string" && /^[0-9]+$/.test(t.amount))))) &&
    (field.residuals === undefined || (Array.isArray(field.residuals) && field.residuals.every((r) =>
      !!r && typeof r.account === "string" && ["in", "out"].includes(r.direction) && typeof r.amount === "string" && /^\d+$/.test(r.amount) &&
      (r.suggestion === undefined || (typeof r.suggestion?.description === "string" && typeof r.suggestion?.reason === "string"))
    ))) &&
    (field.options === undefined || (Array.isArray(field.options) && field.options.every((option) =>
      !!option && typeof option.value === "string" && typeof option.label === "string",
    )))
  ));
  return fields.length === details.fields.length ? { ...details, fields } as QuestionDetails : null;
}

const QuestionCard = ({ item, question }: { item: ToolActivity; question: QuestionDetails }) => {
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [drafts, setDrafts] = useState<Record<string, string>>(() => Object.fromEntries(
    question.fields.map((field) => [field.key, field.value ?? ""]),
  ));

  const review = question.code === "REVIEW";
  const workflowLabel = question.workflow === "groupware_approval" ? "그룹웨어 전자결재" : "일일자금일보";
  const cancelLabel = question.workflow === "groupware_approval" ? "작업 중단" : "작성 중단";
  const cancelMessage = question.workflow === "groupware_approval"
    ? "전자결재 작업을 중단할까요? 상신하지 않으며, 작성 중인 내용은 저장되지 않습니다."
    : "일보 작성을 중단할까요? 입력한 내용은 저장되지 않으며, 다시 작성하려면 처음부터 시작해야 합니다.";
  const [expanded, setExpanded] = useState<string[]>([]);
  const changed = (field: QuestionField) => movementKeys.has(field.key) && drafts[field.key] !== field.value;
  const editing = review && question.fields.some(changed);
  const visible = question.fields.filter(f => !review || (f.key !== "review" && (movementKeys.has(f.key) || !editing)));
  const inputAction = question.fields.some(f => movementKeys.has(f.key)) ? "입력 반영하고 검산" : "확인하고 계속";
  const unchangedFlow = ["UNEXPLAINED_FLOW", "CLOSING_MISMATCH"].includes(question.code) && !question.fields.some(changed);
  const confirmation = question.fields.find(f => f.key === "review");

  const action = !review ? inputAction : editing ? "수정 내용 다시 계산" : confirmation?.label;

  const respond = async (cancel = false) => {
    if (pending || typeof item.taskId !== "number") return;
    if (cancel && !window.confirm(cancelMessage)) return;
    const values: Record<string, unknown> = cancel ? { cancelWorkflow: true } : {};
    const selected = new Set<string>();
    for (const field of cancel ? [] : question.fields) {
      if (review && (editing ? !changed(field) : movementKeys.has(field.key))) continue;
      if (field.type === "confirm") {
        values[field.key] = field.confirm ?? "확인";
        continue;
      }
      const value = drafts[field.key] ?? "";
      if (!value.trim()) {
        setError(`${field.label}을(를) 입력해 주세요.`);
        return;
      }
      if (field.key.startsWith("binding::")) {
        if (selected.has(value)) return setError("같은 일보 항목을 두 계좌에 연결할 수 없어요.");
        selected.add(value);
      }
      if (movementKeys.has(field.key)) {
        const issue = movementError(value);
        if (issue) {
          if (review) setExpanded(keys => keys.includes(field.key) ? keys : [...keys, field.key]);
          return setError(field.label + " · " + issue);
        }
      }
      if (field.type === "json") {
        try { JSON.parse(value); } catch {
          setError(`${field.label}의 JSON 형식이 올바르지 않습니다.`);
          return;
        }
      }
      values[field.key] = value;
    }
    setPending(true);
    setError(null);
    try {
      const result = await window.agentAPI.respondWorkflow({
        callId: item.id,
        taskId: item.taskId,
        signalKey: question.signalKey,
        code: question.code,
        values,
      });
      if (!result.ok) {
        setError(result.error ?? "응답을 전달하지 못했습니다.");
        setPending(false);
      }
    } catch {
      setError("응답을 전달하지 못했습니다. 작업 상태를 확인해 주세요.");
      setPending(false);
    }
  };

  return (
    <section className="ml-11 max-w-[calc(100%-2.75rem)] rounded-xl border border-primary/25 bg-[#F5F8FF] p-4" aria-label="워크플로 확인 필요" aria-live="polite">
      <div className="flex items-center gap-2">
        <span className="text-xs font-semibold text-primary">{workflowLabel} · {titles[question.code] ?? "입력 확인"}</span>
        {question.preview && <span className="rounded bg-primary/10 px-1.5 py-0.5 text-[10px] text-primary">runner 검증</span>}
      </div>
      <p className="mt-2 whitespace-pre-wrap text-sm leading-relaxed text-text">{editing
        ? "수정한 내역을 다시 계산한 뒤 저장할 수 있어요."
        : formatWon(question.question)}</p>
      {!!question.notes?.length && (review || question.workflow === "groupware_approval") && <aside aria-label="참고 정보" className="mt-2 space-y-1 border-l-2 border-primary/20 pl-3 text-xs leading-relaxed text-subtext [overflow-wrap:anywhere]">
        {question.notes.map(note => <p key={note} className="tabular-nums">{formatWon(note)}</p>)}
      </aside>}
      <div className="mt-3 space-y-2">
        {visible.map((field) => movementKeys.has(field.key) ? (
          <div key={field.key} className={review ? "rounded-lg bg-white" : undefined}>
            {review && (
              <button type="button" disabled={pending} aria-expanded={expanded.includes(field.key)}
                className="flex w-full flex-wrap items-center gap-2 rounded-lg px-3 py-2.5 text-left text-xs hover:bg-primary/5"
                onClick={() => setExpanded(keys => keys.includes(field.key) ? keys.filter(k => k !== field.key) : [...keys, field.key])}>
                <span className="flex-1 font-medium">{field.label}</span>
                <span className={changed(field) ? "text-amber-700" : "text-subtext"}>
                  {JSON.parse(drafts[field.key]).length}건{changed(field) ? " · 수정됨" : ""}
                </span>
                <span className="text-primary">{expanded.includes(field.key) ? "접기 ▴" : "상세 ▾"}</span>
              </button>
            )}
            <div hidden={review && !expanded.includes(field.key)}>
            <MovementEditor label={field.label.replace(/ 배열$/, "")} value={drafts[field.key]}
              disabled={pending} options={field.options} reschedule={field.reschedule} flowChecks={field.flowChecks} residuals={field.residuals} initialValue={field.value} onChange={value => setDrafts(current => ({ ...current, [field.key]: value }))} />
            </div>
          </div>
        ) : (
          <label key={field.key} className="block rounded-lg bg-white px-3 py-2.5">
            <span className="block whitespace-pre-line text-sm font-medium leading-relaxed text-text">{formatWon(field.label)}</span>
            {field.type === "confirm" ? (
              <span className="mt-1 block text-xs text-subtext">{field.confirm ?? "확인"}</span>
            ) : field.type === "select" ? (
              <select
                value={drafts[field.key]}
                onChange={(event) => setDrafts((current) => ({ ...current, [field.key]: event.target.value }))}
                disabled={pending}
                className="mt-2 w-full rounded-md border border-border bg-white px-2 py-2 text-xs text-text outline-none focus:border-primary disabled:opacity-60"
              >
                <option value="">{field.key.startsWith("binding::") ? "전일 일보에서 같은 항목을 선택하세요" : "선택하세요"}</option>
                {(field.options ?? []).map((option) => (
                  <option key={option.value} value={option.value}>{option.label}</option>
                ))}
              </select>
            ) : field.type === "json" ? (
              <textarea
                value={drafts[field.key]}
                onChange={(event) => setDrafts((current) => ({ ...current, [field.key]: event.target.value }))}
                disabled={pending}
                spellCheck={false}
                rows={8}
                className="mt-2 w-full resize-y rounded-md border border-border bg-white p-2 font-mono text-xs leading-relaxed text-text outline-none focus:border-primary disabled:opacity-60"
              />
            ) : (
              <input
                value={drafts[field.key]}
                onChange={(event) => setDrafts((current) => ({ ...current, [field.key]: event.target.value }))}
                disabled={pending}
                inputMode={field.type === "number" ? "decimal" : "text"}
                className="mt-2 w-full rounded-md border border-border bg-white px-2 py-1.5 text-xs text-text outline-none focus:border-primary disabled:opacity-60"
              />
            )}
          </label>
        ))}
      </div>
      <button
        type="button"
        disabled={pending || unchangedFlow}
        onClick={() => void respond()}
        className="mt-3 rounded-lg bg-primary px-4 py-2 text-xs font-medium text-white transition hover:bg-[#0052CC] disabled:cursor-not-allowed disabled:opacity-50"
      >
        {pending ? "처리 중…" : action}
      </button>
      <button type="button" disabled={pending} onClick={() => void respond(true)}
        className="ml-2 mt-3 rounded-lg border border-border bg-white px-4 py-2 text-xs font-medium text-subtext hover:text-red-600 disabled:opacity-50">
        {cancelLabel}
      </button>
      {error && <p className="mt-2 text-xs text-red-600">{formatWon(error)}</p>}
    </section>
  );
};

export const WorkflowQuestionCard = ({ items }: { items: ToolActivity[] }) => {
  const item = items.find((activity) => questionOf(activity) !== null);
  const question = item ? questionOf(item) : null;
  if (!item || !question) return null;
  return <QuestionCard key={`${item.id}:${question.signalKey}`} item={item} question={question} />;
};
