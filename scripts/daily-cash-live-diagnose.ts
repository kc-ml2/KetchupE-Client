import { loadConfig } from "../electron/config.js";
import { createMaruExtension } from "../electron/maru.js";
import { previousBusinessDay } from "../electron/workflows/daily-cash/dates.js";
import { ProductionDailyCashSource } from "../electron/workflows/daily-cash/maruSource.js";
import { snapshotCaperCashStatus } from "../electron/workflows/daily-cash/caperCashStatus.js";
import { analyzeDailyCash } from "../electron/workflows/daily-cash/engine.js";
import { resolveWeeklyRates } from "../electron/workflows/daily-cash/rates.js";

loadConfig();
const [workDate, previousPath, ...weeklyPaths] = process.argv.slice(2);
if (!workDate || !previousPath || !weeklyPaths.length) throw new Error("Usage: vite-node scripts/daily-cash-live-diagnose.ts <workDate> <previousPath> <weeklyPath> [...]");
const maru = await createMaruExtension();
try {
  const source = new ProductionDailyCashSource(maru.client, process.env);
  const reportDate = previousBusinessDay(workDate);
  const [cashStatus, evidence] = await Promise.all([
    source.fetchCashStatus(reportDate),
    source.extractEvidence({
      workDate, reportDate,
      previousReport: { storage_id: "finance", path: previousPath },
      weeklyPlans: weeklyPaths.map((path) => ({ storage_id: "finance", path })),
    }),
  ]);
  const resolution = await resolveWeeklyRates(evidence, source);
  if ("code" in resolution) throw new Error(resolution.question);
  const { rates } = resolution;
  const analysis = await analyzeDailyCash({ evidence, cashStatus: snapshotCaperCashStatus(cashStatus), rates, answers: {} });
  console.log(JSON.stringify(analysis.status === "needs_input" ? {
    status: analysis.status,
    code: analysis.code,
    fields: analysis.fields.length,
  } : analysis.status === "failed" ? analysis : {
    status: analysis.status,
    accounts: analysis.result.accounts.length,
    reconciliation: analysis.result.reconciliation.status,
    reviewHash: analysis.result.reviewHash,
  }, null, 2));
} catch (error) {
  console.error(JSON.stringify({
    name: error instanceof Error ? error.name : "Unknown",
    code: typeof error === "object" && error !== null && "code" in error ? String(error.code) : undefined,
    message: error instanceof Error ? error.message : String(error),
  }, null, 2));
  process.exitCode = 1;
} finally {
  await maru.client.close();
}
