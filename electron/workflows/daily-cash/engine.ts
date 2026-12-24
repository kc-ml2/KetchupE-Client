import ExcelJS from "exceljs";
import { z } from "zod";
import { caperQueryForReportDate, restoreCaperCashStatus, type CaperCashStatusSnapshot } from "./caperCashStatus.js";
import { differences } from "./differences.js";
import { assignCashMovements, type CashChanges } from "./allocation.js";
import { analysisSchema, type DailyCashAnalysis, type DailyCashQuestionField, type DailyCashRates, type DailyCashWorkbookEvidence } from "./production.js";
import { bindAccounts, buildReport, cashAccountOptions, depositIssues, layout, maturity, planIdentity, priorAmounts } from "./report.js";
import { movementSchema, sealDailyCashResult } from "./result.js";
import { decimal, sameWon, sum, type Amount } from "./values.js";
import { depositKind, serialize, type Movement } from "./weekly.js";

import type { CashDebug } from "./debug.js";

type Input = { debug?: CashDebug; evidence: DailyCashWorkbookEvidence; cashStatus: CaperCashStatusSnapshot; rates: DailyCashRates; answers: Record<string, unknown> };
type Rows = z.infer<typeof movementSchema>[];
const ask = (code: string, question: string, fields: DailyCashQuestionField[]): DailyCashAnalysis => ({ status: "needs_input", code, question, fields });
const fail = (code: string, message: string): DailyCashAnalysis => ({ status: "failed", code, message, retryable: false });
const amounts = (rows: Rows): Movement[] => rows.map(row => ({ ...row, amount: decimal(row.amount, "거래 금액") }));

function readEdits(value: unknown, date: string, originals: Rows): Movement[] {
  const rows = z.array(movementSchema.partial({ source: true, date: true })).parse(JSON.parse(String(value)));
  return rows.map(row => {
    const amount = decimal(row.amount, "금액");
    if (!amount.isInteger() || !amount.isPositive() || !row.description.trim()) throw new Error("적요와 금액을 확인하세요.");
    const source = originals.find(m => m.source === row.source)?.source ?? "담당자 추가";
    if (!row.account) delete row.account;
    return { ...row, amount, date, source };
  });
}

async function run({ evidence: e, cashStatus, rates, answers, debug }: Input, output?: ExcelJS.Workbook): Promise<DailyCashAnalysis> {
  const { workDate, reportDate, priorSheet, cells } = e;
  const query = caperQueryForReportDate(reportDate);
  if (query.fromDt !== cashStatus.query.fromDt || query.toDt !== cashStatus.query.toDt) return fail("CAPER_DATE_MISMATCH", "Caper 조회 기간이 기준일과 다릅니다.");
  const kc = restoreCaperCashStatus(cashStatus);
  // Local comparison only: never infer an exclusion from a name or a balance gap.
  const rule = e.policy.testTrust;
  const trust = rule && kc.accounts.find(a => a.key === rule.key);
  if (trust && (trust.currency !== "KRW" || trust.name !== rule.name || trust.product !== rule.product)) {
    return fail("ACCOUNT_SCOPE_CHANGED", "테스트 제외 대상의 계좌 정보가 변경됐습니다. 관리 범위를 다시 확인하세요.");
  }
  // Compare unrounded ERP totals before report rounding. These are not voucher-level matches.
  const transferSource = trust && trust.opening.isZero() && trust.incoming.gt(0) && trust.outgoing.isZero() &&
    trust.balance.eq(trust.incoming) && trust.bank.trim() && trust.name.includes("삼성증권")
    ? kc.accounts.filter(a => a.currency === "KRW" && a.outgoing.eq(trust.incoming)) : [];
  const payer = transferSource.length === 1 ? transferSource[0] : undefined;
  const trustPayerKey = trust && payer && payer.bank === trust.bank && payer.product === "지분증권" &&
    payer.incoming.isZero() && payer.balance.isZero() && payer.ledger.isZero() &&
    kc.accounts.filter(a => a.currency === "KRW" && a.incoming.eq(trust.incoming)).length === 1
    ? payer.key : undefined;
  const accounts = kc.accounts.filter(a => a !== trust);
  const scopedTotal = kc.total.minus(trust?.balance ?? 0);
  const scopeNote = trust ? '* 규칙에 따라 일보 합계에서 제외한 계좌 · ' + trust.name.replaceAll('_', ' · ') + '\n' : '';
  for (const a of accounts) for (const key of ["opening", "incoming", "outgoing", "ledger", "balance", "bookKrw"] as const) a[key] = a[key].round();
  const krw = accounts.filter(a => a.currency === "KRW");
  if (!sum(krw.map(a => a.balance)).eq(scopedTotal.round())) return fail("ROUNDING_MISMATCH", "계좌별 원화 잔고 반올림 합계가 Caper 총액과 다릅니다.");
  const book = output ?? new ExcelJS.Workbook();
  await book.xlsx.load(Buffer.from(e.template, "base64") as unknown as ExcelJS.Buffer);
  const sheet = book.getWorksheet(priorSheet)!;
  const l = layout(sheet);
  if (e.missingPlanDates.length && answers.noPlanDates !== e.missingPlanDates.join(",")) {
    return ask("NO_PLAN_DATE", `${e.missingPlanDates.join(", ")} 날짜가 주간계획에 없습니다. 다른 주의 파일이 필요하면 다시 선택하세요. 해당 날짜에 계획이 없는 경우에만 확인하세요.`, [
      { key: "noPlanDates", label: "해당 날짜에 계획 없음", type: "confirm", confirm: e.missingPlanDates.join(",") },
    ]);
  }
  const overrides: Record<string, Amount> = {};
  const previous = priorAmounts(sheet, {});
  for (const address of previous.missing) {
    const v = answers[`prior::${address}`];
    if (v != null) overrides[address] = decimal(v, address);
  }
  const { values, missing } = priorAmounts(sheet, overrides);
  if (missing.length) return ask("PRIOR_AMOUNT_INVALID", "전일 수식의 저장된 결과가 없습니다. 확인한 금액만 입력하세요.", missing.map(a => ({ key: `prior::${a}`, label: `${priorSheet} · ${a}`, type: "number" })));

  const options = cashAccountOptions(sheet);
  function field(key: string, label: string, rows: Rows): DailyCashQuestionField {
    return { key, label, type: "json", value: typeof answers[key] === "string" ? answers[key] : JSON.stringify(rows), ...(key === "actualMovements" && { options }) };
  }
  const actualField = field("actualMovements", `${reportDate} 실제 집행`, e.planActual);
  const planField = field("planMovements", `${workDate} 집행 예정`, e.planNext);
  const depositField = field("depositMovements", `${reportDate} 정기예금 집행`, e.deposits);
  const fields = [actualField, planField, depositField];
  // A clean draft proceeds directly to the editable final review. Exceptions may
  // return just one section; keep the other sections from the frozen sources.
  let actual: Movement[], plan: Movement[], deposits: Movement[];
  try {
    actual = readEdits(actualField.value, reportDate, e.planActual);
    plan = readEdits(planField.value, workDate, e.planNext);
    deposits = readEdits(depositField.value, reportDate, e.deposits);
    if (deposits.some(m => !depositKind(m))) return ask("EDITS_INVALID", "정기예금은 만기 원금·이자 또는 가입 내역인지 적요와 입금·지급 구분을 확인하세요.", [depositField]);
  } catch {
    return ask("EDITS_INVALID", "거래 적요와 1원 이상의 정수 금액을 확인하세요.", fields.map(f => ({ ...f, value: JSON.stringify(f === actualField ? e.planActual : f === planField ? e.planNext : e.deposits) })));
  }
  const explicit: Record<string, string> = {};
  for (const a of accounts) {
    const answer = answers[`binding::${a.key}`];
    if (typeof answer === "string" && cells[answer]) explicit[a.key] = answer;
  }
  const { bindings, unresolved } = bindAccounts(sheet, accounts, values, explicit, reportDate, actual, e.policy);
  if (unresolved.length) {
    const used = new Set(bindings.values());
    const selections: DailyCashQuestionField[] = [];
    for (const a of accounts.filter(a => !bindings.has(a.key))) {
      const term = a.product === "정기예금";
      const fresh = term && a.start === reportDate && a.opening.isZero() && a.incoming.gt(0) && a.outgoing.isZero() && a.balance.eq(a.incoming) && a.maturity && a.maturity > reportDate;
      const candidates = Object.entries(cells).filter(([address, cell]) => {
        if (used.has(address) || cell.currency !== a.currency || cell.kind === "other" || term !== (cell.kind === "term")) return false;
        if (term) return fresh ? !cell.label && !cell.maturity && values[address].isZero() : !!cell.label && !!cell.maturity && cell.maturity === a.maturity;
        return !!cell.label;
      }).map(([value, cell]) => {
        const name = cell.label.replace(/\s/g, "");
        const match = name && (a.name.includes(name) || a.bank.includes(name));
        return { value, label: `${cell.label || "빈 예금 행"} · ${cell.kind === "business" ? "사업부문" : "본표"} (${value})`, score: (match ? 2 : 0) + (values[value]?.eq(a.opening) ? 1 : 0) };
      }).sort((a, b) => b.score - a.score);
      if (!candidates.length) return fail(term ? "TERM_SOURCE_MISMATCH" : "ACCOUNT_TARGET_MISSING", `${a.name || a.bank} · ${a.currency} ${a.maturity ?? ""}에 맞는 전일 일보 항목이 없습니다. 원본과 만기일을 확인하세요.`);
      selections.push({ key: `binding::${a.key}`, type: "select", label: `${a.name}\n${[a.bank, a.product, a.currency, a.start && `가입 ${a.start}`, a.maturity && `만기 ${a.maturity}`].filter(Boolean).join(" · ")}`, options: candidates.map(({value, label}) => ({value, label})) });
    }
    if (!selections.length) return fail("ACCOUNT_SOURCE_MISMATCH", "전일 잔액이 남아 있는 항목의 연결을 확인하세요.\n" + unresolved.join("\n"));
    return ask("ACCOUNT_BINDING", `${e.priorSheetDate} 일보에서 각 계좌에 해당하는 항목을 선택하세요. 원본은 바뀌지 않아요.`, selections);
  }
  const holding = krw.filter(a => options.some(o => o.value === bindings.get(a.key)));
  const expected = sum(holding.map(a => a.balance));
  const opening = sum(options.map(o => values[o.value]));
  const closing = opening.plus(sum(actual.map(m => m.direction === "in" ? m.amount : m.amount.neg())));
  const reconcile = (changes: CashChanges) => {
    const allocation = assignCashMovements(options, accounts, bindings, actual, changes);
    actualField.residuals = allocation.residuals.filter(item => {
      const account = holding.find(a => bindings.get(a.key) === item.account);
      if (!account) return false;
      const flow = changes[account.key] ?? account;
      return sameWon(values[item.account].plus(flow.incoming).minus(flow.outgoing), account.balance);
    });
    if (trust && trustPayerKey && !changes[trustPayerKey]) {
      const candidate = actualField.residuals.find(item => item.direction === "out" &&
        item.account === bindings.get(trustPayerKey) && trust.incoming.eq(item.amount));
      if (candidate) candidate.suggestion = {
        description: "자사주신탁계약체결",
        reason: "같은 조회 기간의 삼성증권 출금액과 자사주신탁 입금액이 일치해요. 전표로 확인된 거래는 아니니 실제 사유를 확인해 주세요.",
      };
    }
    // Compare each direction independently. Never treat an unassigned payout as a missing voucher.
    actualField.flowChecks = (["in", "out"] as const).flatMap(direction => {
      if (actualField.residuals?.some(r => r.direction === direction)) return [];
      const rows = allocation.movements.filter(m => m.direction === direction);
      const targets = options.map(({ value: account }) => {
        const a = holding.find(a => bindings.get(a.key) === account);
        const flow = a && (changes[a.key] ?? a);
        const expected = direction === "in" ? flow?.incoming : flow?.outgoing;
        return { account, amount: expected?.round().toFixed() ?? "0" };
      });
      const mismatch = rows.some(m => !targets.some(t => t.account === m.account)) || targets.some(t =>
        !sum(rows.filter(m => m.account === t.account).map(m => m.amount)).eq(t.amount));
      return mismatch ? [{ direction, targets }] : [];
    });
    // A repeated plan is evidence for review only. Skip ambiguous repeated amounts/labels.
    const excess = sum(actual.filter(m => m.direction === "out").map(m => m.amount))
      .minus(sum(holding.map(a => (changes[a.key] ?? a).outgoing)));
    if (excess.gt(0)) {
      const next = plan.filter(m => m.direction === "out" && m.date === workDate).map(planIdentity);
      const keys = actual.map(planIdentity);
      const indices = actual.flatMap((row, i) => {
        if (row.direction !== "out" || row.date !== reportDate || row.source === "담당자 추가") return [];
        const key = keys[i];
        return next.includes(key) && next.indexOf(key) === next.lastIndexOf(key) && keys.indexOf(key) === keys.lastIndexOf(key) ? [i] : [];
      });
      const candidateTotal = sum(indices.map(i => actual[i].amount));
      if (indices.length && excess.minus(candidateTotal).abs().lt(excess)) {
        actualField.reschedule = { from: reportDate, to: workDate, indices };
      }
    }
    return allocation;
  };
  const guidance = `${reportDate} · 빠진 거래는 노란 칸에 입력하고, 금액이 바뀐 거래는 기존 내역에서 수정해 주세요.`;
  const termIssues = depositIssues(sheet, values, accounts, bindings, [...actual, ...deposits], reportDate);
  if (termIssues.length) return ask("DEPOSIT_MISMATCH", termIssues.join("\n"), [actualField, depositField]);
  const changes: CashChanges = {};
  const flowFields: DailyCashQuestionField[] = [];
  for (const a of accounts) {
    const address = bindings.get(a.key)!;
    if (!address.startsWith("H")) continue;
    const row = Number(address.slice(1));
    if (l.activeTerms.includes(row) && maturity(sheet, row) <= reportDate) {
      if (!a.balance.isZero()) return fail("TERM_SOURCE_MISMATCH", `${a.name} 만기 후 잔액이 남아 있습니다. 만기·연장 여부를 확인하세요.`);
      continue;
    }
    const prior = values[address];
    if (sameWon(prior.plus(a.incoming).minus(a.outgoing), a.balance)) continue;
    if (!l.cashRows.includes(row)) return fail("TERM_SOURCE_MISMATCH", `${a.name} 전일 예금과 잔고가 일치하지 않습니다.`);
    if (prior.eq(a.opening) && a.balance.eq(a.ledger)) return fail("ROUNDING_MISMATCH", `${a.name}의 입출금 반올림 후 잔액 차이가 있습니다.`);
    const flow = { incoming: a.incoming, outgoing: a.outgoing };
    for (const key of ["incoming", "outgoing"] as const) {
      const v = answers[`flow::${key}::${a.key}`];
      if (v != null) flow[key] = decimal(v, "입출금").round();
    }
    if (flow.incoming.isNegative() || flow.outgoing.isNegative() || !sameWon(prior.plus(flow.incoming).minus(flow.outgoing), a.balance)) {
      for (const key of ["incoming", "outgoing"] as const) flowFields.push({ key: `flow::${key}::${a.key}`, label: `${a.name} · ${a.currency} · ${key === "incoming" ? "입금" : "출금"}`, type: "number", value: flow[key].toFixed() });
    } else changes[a.key] = flow;
  }
  if (flowFields.length) return ask("CASH_RECONCILE", "전일 잔액에 입출금을 반영한 금액과 계좌잔고가 다릅니다. 확인된 입출금만 입력하세요.", flowFields);
  const assigned = reconcile(changes);
  await debug?.({ event: "analysis", reportDate, unexplained: actualField.residuals?.length });
  if (actualField.residuals?.length) return ask("UNEXPLAINED_FLOW", guidance + (scopeNote ? "\n" + scopeNote.trim() : ""), [actualField]);
  if (actualField.flowChecks?.length && !sameWon(closing, expected)) {
    return ask("CLOSING_MISMATCH", reportDate + " · 거래 금액과 계좌를 확인해 주세요.", [actualField]);
  }
  if (!sameWon(closing, expected)) return ask("CLOSING_MISMATCH", `원화 계좌잔고와 집행 후 잔액의 차이: ${expected.minus(closing).toFixed()}원. 실제 입출금을 확인하세요.`, [actualField]);
  await debug?.({ event: "allocation", reportDate, assigned: assigned.movements.filter(m => m.account).length,
    pendingIn: assigned.movements.filter(m => !m.account && m.direction === "in").length,
    pendingOut: assigned.movements.filter(m => !m.account && m.direction === "out").length,
    unmatchedFlows: assigned.unmatchedFlows, combinationAssigned: assigned.combinationAssigned });
  if (assigned.issues.length) return ask("MOVEMENT_ACCOUNT", assigned.issues.join("\n"), [actualField]);
  actual = assigned.movements;
  const built = buildReport(book, sheet, reportDate, workDate, values, accounts, bindings, actual, plan, rates, changes, new Map(Object.entries(e.rollovers)));
  const expectedKrw = scopedTotal.round().plus(sum(krw.filter(a => bindings.get(a.key)!.startsWith("P")).map(a => a.exactBalance.minus(a.balance))));
  const difference = built.totalKrw.minus(expectedKrw);
  if (!difference.isZero() || !sameWon(built.totalKrw.plus(trust?.balance ?? 0), kc.total)) return fail("RECONCILIATION_FAILED", "작성한 일보의 원화 합계와 Caper 잔고 합계가 다릅니다.");
  const result = sealDailyCashResult({
    schemaVersion: 1, workDate, reportDate, priorSheet, sourceDate: reportDate,
    ...(trust && { testExclusion: { key: trust.key, name: trust.name, excludedKrw: trust.balance.toFixed(), caperTotalKrw: kc.total.toFixed() } }),
    accounts: cashStatus.accounts.filter(a => a.key !== trust?.key).map(a => ({ ...a, binding: bindings.get(a.key) })), accountBindings: Object.fromEntries(bindings),
    actual: serialize(actual), plan: serialize(plan), deposits: serialize(deposits), rates,
    differences: differences(amounts(e.planActual), actual), depositDifferences: differences(amounts(e.deposits), deposits),
    newDeposits: accounts.filter(a => a.product === "정기예금" && !l.activeTerms.includes(Number(bindings.get(a.key)!.slice(1)))).map(a => ({ key: a.key, bank: a.bank, currency: a.currency, start: a.start, maturity: a.maturity, amount: a.incoming.toFixed(), target: bindings.get(a.key) })),
    maturityNotes: l.activeTerms.filter(r => maturity(sheet, r) <= reportDate && !values[`H${r}`].isZero()).map(r => `일보 H${r}: ${values[`H${r}`]} 감소, 만기 ${maturity(sheet, r)}`),
    previousOverrides: Object.fromEntries(Object.entries(overrides).map(([k, v]) => [k, v.toFixed()])),
    cashChanges: Object.fromEntries(Object.entries(changes).map(([k, v]) => [k, { incoming: v.incoming.toFixed(), outgoing: v.outgoing.toFixed() }])),
    reconciliation: { status: "matched", expectedKrw: expectedKrw.toFixed(), actualKrw: built.totalKrw.toFixed(), differenceKrw: difference.toFixed(), source: kc.totalSource },
    issues: [], provenance: { caperQuery: kc.query, caperResponseHash: kc.responseHash, sources: e.sources },
  });
  return { status: "completed", result };
}

export async function analyzeDailyCash(input: Input, output?: ExcelJS.Workbook): Promise<DailyCashAnalysis> {
  try {
    return analysisSchema.parse(await run(input, output));
  } catch (error) {
    if (error instanceof z.ZodError) throw error;
    const message = error instanceof Error && /[가-힣]/.test(error.message) ? error.message.replace(/\S+:(KRW|USD|CNY|JPY):/g, "계좌:") : "일보의 계산식과 입력 양식을 확인하세요.";
    return fail("DAILY_CASH_ANALYSIS_INVALID", message);
  }
}
