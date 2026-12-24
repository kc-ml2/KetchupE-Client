import type { KcAccount } from "./caperCashStatus.js";
import { Money, sum, type Amount } from "./values.js";
import type { Movement } from "./weekly.js";

type AccountOption = { value: string; label: string };
export type CashChanges = Record<string, { incoming: Amount; outgoing: Amount }>;

export const transferEndpoints = (description: string) => {
  const match = description.normalize("NFKC").replace(/\s/g, "").match(/^(.*?)에서(.+?)자금대체/);
  return match ? { in: match[2], out: match[1] } : undefined;
};
export function linkedCashAccount(options: AccountOption[], description: string) {
  const labels = [...description.normalize("NFKC").replace(/\s/g, "").matchAll(/(?:^|\()([^()]+?)연동계좌(?:\)|$)/g)].map((match) => match[1]);
  if (!labels.length) return;
  const matches = options.filter((a) => labels.every((label) => a.label.normalize("NFKC").replace(/\s/g, "") === label));
  return { label: labels.join(" / "), target: matches.length === 1 ? matches[0].value : undefined };
}

/** 한 거래는 한 계좌로만 배정한다. 두 번째 해가 있거나 탐색 한도를 넘으면 첫 해도 사용하지 않는다. */
export function uniqueAllocation(amounts: Amount[], balances: Amount[]): number[] | undefined {
  if (!amounts.length || amounts.length > 128 || amounts.some(v => !v.gt(0)) ||
      balances.some(v => v.lt(0)) || !sum(amounts).eq(sum(balances))) return;
  // 큰 거래부터 시도하되 동일 금액도 서로 다른 거래로 취급한다.
  const order = amounts.map((_, i) => i).sort((a, b) => amounts[b].cmp(amounts[a]));
  const left = [...balances];
  const path: number[] = [];
  let first: number[] | undefined;
  let budget = 30_000;
  function search(depth: number): boolean {
    if (--budget < 0) return false;
    if (depth === order.length) {
      if (!left.every(v => v.isZero())) return true;
      if (first) return false;
      first = [...path];
      return true;
    }
    const index = order[depth];
    for (let i = 0; i < left.length; i++) {
      const before = left[i];
      if (before.lt(amounts[index])) continue;
      left[i] = before.minus(amounts[index]);
      path[index] = i;
      if (!search(depth + 1)) return false;
      left[i] = before;
    }
    return true;
  }
  return search(0) ? first : undefined;
}

/** 거래가 놓인 행과 계좌는 별개다. 적요의 계좌 또는 KC 증감으로 유일하게 연결되는 거래만 자동 배정한다. */
export function assignCashMovements(options: AccountOption[], accounts: KcAccount[], bindings: Map<string, string>, items: Movement[], changes: CashChanges) {
  const allowed = new Set(options.map((a) => a.value));
  const remaining = new Map(options.map((a) => [a.value, { in: new Money(0), out: new Money(0) }]));
  for (const a of accounts) {
    const target = bindings.get(a.key); if (!target || !allowed.has(target)) continue;
    const flow = changes[a.key] ?? a;
    remaining.set(target, { in: flow.incoming.round(), out: flow.outgoing.round() });
  }
  const issues: string[] = [], ambiguous = new Set<Movement>();
  const movements = items.map((m) => ({ ...m, amount: m.amount.round() })).filter((m) => m.amount.gt(0));
  for (const m of movements) {
    if (!m.account) {
      const description = m.description.replace(/\s/g, "");
      const transfer = transferEndpoints(description), endpoint = transfer?.[m.direction] ?? description;
      const link = transfer ? linkedCashAccount(options, endpoint) : undefined;
      if (link) {
        m.account = link.target;
        if (!m.account) { ambiguous.add(m); issues.push(`${m.description}: '${link.label}' 연동계좌에 해당하는 원화 거래처를 유일하게 찾을 수 없습니다. 거래 계좌를 선택하세요.`); }
      } else {
        const matches = options.filter((a) => {
          const identifiers = [...a.label.matchAll(/\d{6,}/g)].map((match) => match[0]);
          for (const [key, target] of bindings) if (target === a.value) identifiers.push(key.split(":")[0]);
          return identifiers.some((id) => /^\d{6,}$/.test(id) && (endpoint.replace(/-/g, "").match(/\d+/g) ?? []).some((number) => number.endsWith(id)));
        });
        if (matches.length === 1) m.account = matches[0].value;
      }
    }
    if (!m.account) continue;
    if (!allowed.has(m.account)) { issues.push(`${m.description}: 연결할 원화 계좌를 다시 선택하세요.`); continue; }
    const flow = remaining.get(m.account)!; flow[m.direction] = flow[m.direction].minus(m.amount);
  }
  let progress = true;
  while (progress) {
    progress = false;
    for (const m of movements.filter((m) => !m.account && !ambiguous.has(m))) {
      const candidates = [...remaining].filter(([, flow]) => flow[m.direction].gte(m.amount));
      if (candidates.length !== 1) continue;
      const [target, flow] = candidates[0]; m.account = target; flow[m.direction] = flow[m.direction].minus(m.amount); progress = true;
    }
  }
  let combinationAssigned = 0;
  for (const direction of ["in", "out"] as const) {
    const pending = movements.filter(m => !m.account && m.direction === direction);
    if (!pending.length || pending.some(m => ambiguous.has(m))) continue;
    const slots = [...remaining].filter(([, flow]) => !flow[direction].isZero());
    const solution = uniqueAllocation(pending.map(m => m.amount), slots.map(([, flow]) => flow[direction]));
    if (!solution) continue;
    pending.forEach((m, i) => {
      const [target, flow] = slots[solution[i]];
      m.account = target;
      flow[direction] = flow[direction].minus(m.amount);
    });
    combinationAssigned += pending.length;
  }
  for (const m of movements.filter((m) => !m.account)) issues.push(`${m.direction === "in" ? "입금" : "지급"} ${m.amount}원 / ${m.description}: 거래 계좌를 선택하세요.`);
  let unmatchedFlows = 0;
  for (const [target, flow] of remaining) for (const direction of ["in", "out"] as const) {
    if (flow[direction].isZero()) continue;
    unmatchedFlows++;
    issues.push(`${options.find((a) => a.value === target)!.label}: 확인된 ${direction === "in" ? "입금" : "출금"}과 배정한 집행내역의 차이 ${flow[direction]}원`);
  }
  // A residual is an aggregate, not a voucher. Do not attribute it to an account
  // while a same-direction draft still has an ambiguous or overdrawn allocation.
  const residuals = (["in", "out"] as const).flatMap(direction => {
    if (movements.some(m => m.direction === direction && (!m.account || !allowed.has(m.account))) ||
        [...remaining.values()].some(flow => flow[direction].lt(0))) return [];
    return [...remaining].filter(([, flow]) => flow[direction].gt(0)).map(([account, flow]) => ({
      account, direction, amount: flow[direction].toFixed(),
    }));
  });
  return { movements, issues, unmatchedFlows, combinationAssigned, residuals };
}
