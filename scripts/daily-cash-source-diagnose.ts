import { loadConfig } from "../electron/config.js";
import { createMaruExtension } from "../electron/maru.js";
import { previousBusinessDay } from "../electron/workflows/daily-cash/dates.js";
import { ProductionDailyCashSource } from "../electron/workflows/daily-cash/maruSource.js";

loadConfig();
const [workDate, previousPath, ...weeklyPaths] = process.argv.slice(2);
if (!workDate || !previousPath || !weeklyPaths.length) {
  throw new Error("Usage: vite-node scripts/daily-cash-source-diagnose.ts <workDate> <previousPath> <weeklyPath> [...]");
}
const maru = await createMaruExtension();
try {
  const source = new ProductionDailyCashSource(maru.client, process.env);
  const evidence = await source.extractEvidence({
    workDate,
    reportDate: previousBusinessDay(workDate),
    previousReport: { storage_id: "finance", path: previousPath },
    weeklyPlans: weeklyPaths.map((path) => ({ storage_id: "finance", path })),
  });
  console.log(JSON.stringify({
    ok: true,
    priorSheet: evidence.priorSheet,
    priorSheetDate: evidence.priorSheetDate,
    cells: Object.keys(evidence.cells).length,
    subtotalCandidates: Object.values(evidence.cells).filter(cell => /^(소계|합계|小計|合計)$/.test(cell.label.replace(/\s/g, ""))).length,
    actual: evidence.planActual.length,
    plan: evidence.planNext.length,
    deposits: evidence.deposits.length,
    missingPlanDates: evidence.missingPlanDates,
  }, null, 2));
} catch (error) {
  console.error(JSON.stringify({
    ok: false,
    name: error instanceof Error ? error.name : "Unknown",
    code: typeof error === "object" && error !== null && "code" in error ? String(error.code) : undefined,
    message: error instanceof Error ? error.message : String(error),
  }, null, 2));
  process.exitCode = 1;
} finally {
  await maru.client.close();
}
