import { loadConfig } from '../electron/config.js';
import { analyzeDailyCash } from '../electron/workflows/daily-cash/engine.js';
import { createMaruExtension } from '../electron/maru.js';
import { assignCashMovements } from '../electron/workflows/daily-cash/allocation.js';
import { restoreCaperCashStatus, type CaperCashStatus } from '../electron/workflows/daily-cash/caperCashStatus.js';
import { nextBusinessDay, previousBusinessDay } from '../electron/workflows/daily-cash/dates.js';
import { ProductionDailyCashSource } from '../electron/workflows/daily-cash/maruSource.js';
import type { DailyCashWorkbookEvidence } from '../electron/workflows/daily-cash/production.js';
import { Money, sum } from '../electron/workflows/daily-cash/values.js';
import { businessDates, readSnapshot } from './daily-cash-snapshots.js';

// Read-only shadow analysis. Only explicitly mapped holding KRW accounts participate.
// Prior Excel supplies planned descriptions, never the opening or closing balances.
function events(kc: CaperCashStatus, evidence: DailyCashWorkbookEvidence) {
  const { cashTargets, businessTargets, testTrust } = evidence.policy;
  const accounts = kc.accounts.filter(a => a.currency === 'KRW');
  const bindings = new Map<string, string>();
  for (const a of accounts) {
    if (a.key === testTrust?.key) {
      if (a.name !== testTrust.name || a.product !== testTrust.product) return ['scopeChanged'];
      continue;
    }
    if (a.product === '정기예금' || businessTargets[a.key]) continue;
    const target = cashTargets[a.key];
    const cell = evidence.cells[target];
    if (cell?.kind !== 'cash' || cell.currency !== 'KRW' || [...bindings.values()].includes(target)) return ['scopeUnknown'];
    if (!a.balance.eq(a.ledger) || !a.incoming.isInteger() || !a.outgoing.isInteger()) return ['balanceCheck'];
    bindings.set(a.key, target);
  }
  if (!bindings.size) return ['scopeUnknown'];
  const holding = accounts.filter(a => bindings.has(a.key));
  const options = [...bindings.values()].map(value => ({ value, label: evidence.cells[value].label }));
  const plan = evidence.planActual.map(m => ({ ...m, amount: new Money(m.amount) }));
  if (plan.some(m => !m.amount.isInteger() || !m.amount.gt(0))) return ['planCheck'];
  const allocation = assignCashMovements(options, holding, bindings, plan, {});
  const result: string[] = [];
  for (const direction of ['in', 'out'] as const) {
    const field = direction === 'in' ? 'incoming' : 'outgoing';
    const rows = allocation.movements.filter(m => m.direction === direction);
    const delta = sum(holding.map(a => a[field])).minus(sum(rows.map(m => m.amount)));
    if (!delta.isZero()) result.push(direction + (delta.gt(0) ? 'Short' : 'Excess'));
    if (rows.some(m => !options.some(o => o.value === m.account))) {
      result.push(direction + 'Unassigned');
    } else if (allocation.unmatchedFlows && holding.some(a =>
      !a[field].eq(sum(rows.filter(m => m.account === bindings.get(a.key)).map(m => m.amount))))) {
      result.push(direction + 'AllocationGap');
    }
  }
  return result;
}

loadConfig();
const { client } = await createMaruExtension();
try {
  const source = new ProductionDailyCashSource(client);
  const months = ['2026-08', '2026-09', '2026-10', '2026-11'];
  const days = months.flatMap(businessDates);
  const counts: Record<string, number> = {};
  const comparison: Record<string, { days: number; noHoldingFlowGap: number }> = {};
  const scopeDays: string[] = [];
  const count = (key: string) => { counts[key] = (counts[key] ?? 0) + 1; };
  let prior: CaperCashStatus | undefined;
  for (const reportDate of days) {
    const cashStatus = await readSnapshot(reportDate);
    const kc = restoreCaperCashStatus(cashStatus);
    const flags: string[] = [];
    if (!prior) count('noPriorSnapshot');
    else {
      for (const a of kc.accounts) {
        const p = prior.accounts.find(x => x.key === a.key);
        if (!p) { if (!a.opening.isZero()) flags.push('newNonzero'); continue; }
        if (!p.ledger.eq(a.opening)) flags.push('carryGap');
        if (!p.balance.eq(a.opening)) flags.push('bankCarryGap');
      }
      if (prior.accounts.some(p => !p.balance.isZero() && !kc.accounts.some(a => a.key === p.key))) flags.push('missingNonzero');
    }
    prior = kc;
    const evidence = await source.extractEvidence({ reportDate, workDate: nextBusinessDay(reportDate), weeklyPlans: [],
      previousReport: { storage_id: 'finance', path: '2026_일일자금일보_지주.xlsx' } });
    if (evidence.priorSheetDate !== previousBusinessDay(reportDate) || evidence.missingPlanDates.length) throw Error('Incomplete plan evidence');
    const flow = events(kc, evidence);
    flags.push(...flow);
    if (flow.includes('scopeUnknown')) scopeDays.push(reportDate);
    // Isolate workflow gates from FX availability. No converted total is evaluated or published.
    const rates = { date: reportDate, requestedDate: reportDate, round: '1', publishedAt: '', source: 'simulation',
      fetchedAt: '', responseHash: '', perUnit: { USD: '1', JPY: '1', CNY: '1' } };
    const baseline = await analyzeDailyCash({ evidence, rates, cashStatus, answers: {} });
    const status = baseline.status === 'completed' ? 'completed' : baseline.code;
    const bucket = comparison[status] ??= { days: 0, noHoldingFlowGap: 0 };
    bucket.days++;
    if (!flow.length) bucket.noHoldingFlowGap++;
    if (reportDate === '2026-11-23') {
      const transfers = evidence.planActual.filter(m => m.description.includes('자금대체'));
      console.log({ transfers: transfers.length, combinedSources: transfers.filter(m => m.source.includes(';')).length });
    }
    for (const flag of new Set(flags)) count(flag);
    if (!flags.length) count('noFlowException');
    if (reportDate.startsWith('2026-11')) console.log(reportDate, flags.join(',') || 'noFlowException');
  }
  console.log({ days: days.length, counts, comparison, scopeDays });
} finally { await client.close(); }
