import { useState, type ClipboardEvent, type KeyboardEvent } from "react";

export type Row = { direction: string; description: string; party: string; amount: string; account?: string; source?: string };
export type Residual = {
  account: string; direction: "in" | "out"; amount: string;
  suggestion?: { description: string; reason: string };
};
export type FlowCheck = { direction: "in" | "out"; targets: { account: string; amount: string }[] };
export type Reschedule = { from: string; to: string; indices: number[] };
type Props = {
  reschedule?: Reschedule;
  flowChecks?: FlowCheck[];
  residuals?: Residual[];
  initialValue?: string;
  label: string;
  value: string;
  options?: { label: string; value: string }[];
  disabled: boolean;
  onChange: (value: string) => void;
};

const money = (value: string) => value.replace(/\B(?=(\d{3})+(?!\d))/g, ",");
const amount = (row: Row) => /^\d+$/.test(row.amount) ? BigInt(row.amount) : 0n;
const empty = (item?: Residual): Row => ({ direction: item?.direction ?? "out", account: item?.account, description: "", party: "", amount: "" });
const cell = "w-full min-w-0 bg-transparent px-2 py-2 outline-none focus:bg-white focus:ring-2 focus:ring-inset focus:ring-primary";

function moveDown(event: KeyboardEvent<HTMLTableSectionElement>) {
  if (event.key !== "Enter" || event.nativeEvent.isComposing || !(event.target instanceof HTMLInputElement)) return;
  const td = event.target.closest("td");
  if (!td) return;
  event.preventDefault();
  const next = event.shiftKey ? td.parentElement?.previousElementSibling : td.parentElement?.nextElementSibling;
  next?.children[td.cellIndex]?.querySelector("input")?.focus();
}

export function MovementEditor({ label, value, options, reschedule, flowChecks = [], residuals = [], initialValue, disabled, onChange }: Props) {
  // Keep the ERP remainder out of the submitted rows until the user actually edits it.
  const [sheets, setSheets] = useState<Row[][]>(() => [JSON.parse(value), ...residuals.map(() => [])]);
  const [undo, setUndo] = useState<Row[][]>();
  const [error, setError] = useState("");
  const original: Row[] = JSON.parse(initialValue ?? "[]");
  const update = (group: number, rows: Row[], reversible = false) => {
    const next = sheets.map((list, i) => i === group ? rows : list);
    setUndo(reversible ? sheets : undefined);
    setError("");
    setSheets(next);
    onChange(JSON.stringify(next.flat()));
  };

  const candidates = reschedule?.indices ?? [];
  const showSchedule = reschedule && candidates.length > 0 && JSON.stringify(sheets[0]) === JSON.stringify(original) &&
    candidates.every(i => original[i]?.direction === "out");

  function comparison({ direction, targets }: FlowCheck) {
    const name = direction === "in" ? "입금" : "지급";
    const rows = sheets.flat().filter(row => row.direction === direction);
    const total = targets.reduce((n, t) => n + BigInt(t.amount), 0n);
    const delta = total - rows.reduce((n, row) => n + amount(row), 0n);
    const unassigned = rows.some(row => !targets.some(t => t.account === row.account));
    const difference = (n: bigint) => n === 0n ? "합계 일치" : money((n < 0n ? -n : n).toString()) + (n < 0n ? "원 초과" : "원 부족");
    return <div key={direction} className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs tabular-nums">
      <p className="font-semibold">{name} · {difference(delta)}</p>
      {unassigned && <p className="mt-1">계좌가 정해지지 않은 거래가 있어요. 아래는 계좌별 {name} 총액이에요.</p>}
      {targets.map(t => {
        const expected = BigInt(t.amount);
        const diff = expected - rows.reduce((n, row) => row.account === t.account ? n + amount(row) : n, 0n);
        if (unassigned ? !expected : !diff) return null;
        return <div key={t.account} className="mt-1 flex flex-wrap justify-between gap-x-3">
          <span>{options?.find(o => o.value === t.account)?.label}</span>
          <span>{unassigned ? money(t.amount) + "원" : difference(diff)}</span>
        </div>;
      })}
    </div>;
  }

  function table(group: number, item?: Residual) {
    const rows = sheets[group];
    const title = item ? `${options?.find(o => o.value === item.account)?.label ?? "계좌"} · ${item.direction === "in" ? "입금" : "지급"}` : label;
    const subtotal = (list: Row[], direction: string) => list.reduce((sum, row) =>
      row.direction === direction && (!item || row.account === item.account) ? sum + amount(row) : sum, 0n);
    const remaining = item ? BigInt(item.amount) + subtotal(original, item.direction) - subtotal(sheets.flat(), item.direction) : 0n;
    const pending = item && remaining > 0n;
    const shown = pending ? [...rows, { ...empty(item), amount: remaining.toString() }] : rows;
    const change = (i: number, patch: Partial<Row>) => {
      const next = rows.slice();
      next[i] = { ...shown[i], ...patch };
      update(group, next);
    };
    const paste = (event: ClipboardEvent<HTMLInputElement>, i: number) => {
      const data = event.clipboardData.getData("text/plain").replace(/\r/g, "").replace(/\n$/, "");
      if (!/[\t\n]/.test(data)) return;
      event.preventDefault();
      const lines = data.split("\n").map(line => line.split("\t").map(v => v.trim()));
      if (lines.some(line => line.length !== 3 || !line[0] || !/^(?:\d+|\d{1,3}(?:,\d{3})+)$/.test(line[2]) || line[2].replaceAll(",", "").length > 20)) {
        setError("Excel에서 적요, 거래처, 금액 세 열을 복사해 적요 칸에 붙여 넣어 주세요.");
        return;
      }
      const next = rows.slice();
      const inserted = lines.map(([description, party, value]) => ({ ...empty(item), direction: shown[i].direction, description, party, amount: value.replaceAll(",", "") }));
      // Never overwrite a populated row or transfer its source attribution to pasted data.
      const blank = !shown[i].description && !shown[i].party && (!shown[i].amount || i === rows.length);
      next.splice(i + (blank ? 0 : 1), blank ? 1 : 0, ...inserted);
      update(group, next, true);
    };
    return <div key={group} className="min-w-0 overflow-hidden rounded-lg border border-lightgray bg-white text-xs">
      <div className={`flex flex-wrap items-center justify-between gap-1.5 px-3 py-2 ${item ? "bg-amber-50" : ""}`}>
        <span className="font-medium">{title}{item && <b className="ml-2 tabular-nums">{money(item.amount)}원</b>}</span>
        {item ? <>
          {remaining < 0n && <span className="text-red-700">{money((-remaining).toString())}원 초과</span>}
          {remaining === 0n && <span className="text-subtext">금액 일치</span>}
          {remaining > 0n && rows.length > 0 && <span>남은 금액 {money(remaining.toString())}원</span>}
          {pending && !rows.some(row => !row.amount) && <button type="button" className="text-primary" onClick={() => update(group, [...rows, empty(item)], true)}>여러 건으로 나누기</button>}
        </> : <button type="button" className="text-primary" onClick={() => update(group, [...rows, empty()])}>+ 행 추가</button>}
      </div>
      {item?.suggestion && !rows.length && pending && remaining === BigInt(item.amount) && <div className="px-3 pb-2 text-subtext">
        {item.suggestion.reason} <button type="button" className="font-medium text-primary" onClick={() => change(rows.length, { description: item.suggestion!.description })}>{item.suggestion.description} 입력</button>
      </div>}
      {!!shown.length && <div className="max-h-80 overflow-auto">
        <table aria-label={title} className={`w-full table-fixed border-collapse text-left tabular-nums ${item ? "min-w-[400px]" : "min-w-[555px]"}`}>
          <thead className="sticky top-0 bg-slate-100 text-subtext [&_th]:px-2 [&_th]:py-1.5 [&_th]:font-medium"><tr>
            {!item && <th className="w-16">구분</th>}<th>적요</th><th className="w-[22%]">거래처</th><th className="w-32 text-right">금액(원)</th>
            {!item && !!options?.length && <th className="w-[22%]">계좌</th>}<th className="w-7"><span className="sr-only">제외</span></th>
          </tr></thead>
          <tbody onKeyDown={moveDown} className="[&_td]:border [&_td]:border-slate-200">
            {shown.map((row, i) => {
              const name = `${title} ${i + 1}행`;
              return <tr key={i} className={item && (!row.description.trim() || !amount(row)) ? "bg-amber-50" : "focus-within:bg-blue-50"}>
                {!item && <td><select aria-label={`${name} 구분`} className={cell} value={row.direction} onChange={e => change(i, { direction: e.target.value })}>
                  <option value="in">입금</option><option value="out">지급</option>
                </select></td>}
                <td><input className={cell} aria-label={`${name} 적요`} title={row.description || "Excel에서 적요 · 거래처 · 금액 붙여넣기"} placeholder="적요 입력" value={row.description} onPaste={e => paste(e, i)} onChange={e => change(i, { description: e.target.value })} /></td>
                <td><input className={cell} aria-label={`${name} 거래처`} placeholder="선택" value={row.party} onChange={e => change(i, { party: e.target.value })} /></td>
                <td><input className={`${cell} text-right`} aria-label={`${name} 금액`} inputMode="numeric" placeholder="금액" value={money(row.amount)} onFocus={e => e.target.select()} onChange={e => {
                  const value = e.target.value.replaceAll(",", "");
                  if (/^\d{0,20}$/.test(value)) change(i, { amount: value });
                }} /></td>
                {!item && !!options?.length && <td><select className={cell} aria-label={`${name} 계좌`} value={row.account ?? ""} onChange={e => change(i, { account: e.target.value })}>
                  <option value="">자동 연결</option>{options.map(o => <option key={o.value} value={o.value}>{o.label}</option>)}
                </select></td>}
                <td className="text-center">{i < rows.length && <button type="button" aria-label={`${name} 제외`} className="w-full py-1 text-base text-subtext hover:text-red-600" onClick={() => update(group, rows.filter((_, j) => j !== i), true)}>×</button>}</td>
              </tr>;
            })}
          </tbody>
        </table>
      </div>}
      {!item && !!rows.length && <div className="flex flex-wrap justify-end gap-4 px-3 py-2 tabular-nums">
        <span>입금 {money(subtotal(rows, "in").toString())}원</span><span>지급 {money(subtotal(rows, "out").toString())}원</span>
      </div>}
    </div>;
  }

  return <fieldset disabled={disabled} className="min-w-0 space-y-2">
    {showSchedule && <div className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-xs">
      <p className="font-semibold">지급일이 변경됐나요?</p>
      <p className="mt-1">{reschedule.from} 지급 초안 중 {candidates.length}건이 {reschedule.to} 예정 내역과 적요·거래처·금액이 같아요.</p>
      <details className="mt-2">
        <summary className="cursor-pointer">{original[candidates[0]].description}{candidates.length > 1 ? " 외 " + (candidates.length - 1) + "건" : ""}</summary>
        {candidates.map(i => <p key={i} className="mt-1 flex justify-between gap-2"><span>{original[i].description} {original[i].party}</span><span className="shrink-0">{money(original[i].amount)}원</span></p>)}
      </details>
      <button type="button" className="mt-2 font-medium text-primary" onClick={() => update(0, sheets[0].filter((_, i) => !candidates.includes(i)), true)}>
        {reschedule.from.slice(5).replace("-", "/")} 실적에서만 {candidates.length}건 제외
      </button>
    </div>}
    {flowChecks.map(comparison)}
    {residuals.map((item, i) => table(i + 1, item))}
    {residuals.length ? <details className="text-xs">
      <summary className="cursor-pointer py-1 text-subtext">기존 거래 {sheets[0].length}건 확인 · 수정 · 추가</summary>
      {table(0)}
    </details> : table(0)}
    {error && <p className="text-xs text-red-700">{error}</p>}
    {undo && <button type="button" className="text-xs text-primary" onClick={() => {
      setSheets(undo); onChange(JSON.stringify(undo.flat())); setUndo(undefined);
    }}>직전 변경 되돌리기</button>}
  </fieldset>;
}
