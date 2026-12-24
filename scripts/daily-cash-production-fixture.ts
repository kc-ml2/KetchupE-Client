import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { chmod, mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { caperQueryForReportDate, readCaperCashStatusJson, snapshotCaperCashStatus } from "../electron/workflows/daily-cash/caperCashStatus.js";
import { legacyDailyCashAuditSchema } from "../electron/workflows/daily-cash/legacyParity.js";
import { analyzeDailyCash } from "../electron/workflows/daily-cash/engine.js";
import { extractDailyCashEvidence } from "../electron/workflows/daily-cash/extract.js";

const root = process.cwd();
const fixture = (name: string) => resolve(root, "fixtures/daily-cash", name);
const audit = legacyDailyCashAuditSchema.parse(JSON.parse(await readFile(fixture("legacy-audit.json"), "utf8")));
const previousBytes = await readFile(fixture("previous-report.xlsx"));
const weeklyBytes = await readFile(fixture("weekly-plan.xlsx"));
const evidence = await extractDailyCashEvidence({
  workDate: audit.workDate,
  reportDate: audit.reportDate,
  previousReport: {
    path: fixture("previous-report.xlsx"), name: "전일일보.xlsx",
    fingerprint: createHash("sha256").update(previousBytes).digest("hex"),
  },
  weeklyPlans: [{
    path: fixture("weekly-plan.xlsx"), name: "계획.xlsx",
    fingerprint: createHash("sha256").update(weeklyBytes).digest("hex"),
  }],
});
const cashStatus = snapshotCaperCashStatus(readCaperCashStatusJson(
  JSON.parse(await readFile(fixture("caper-response.json"), "utf8")),
  caperQueryForReportDate(audit.reportDate),
));
const analysis = await analyzeDailyCash({ evidence, cashStatus, rates: audit.rates, answers: {} });
if (analysis.status !== "completed") throw new Error("자동 대사 실패: " + analysis.code);
const result = analysis.result;
assert.deepEqual(result.accountBindings, audit.bindings);
assert.deepEqual(result.actual, audit.actual);
assert.deepEqual(result.plan, audit.plan);
assert.deepEqual(result.differences, audit.differences);
assert.deepEqual(result.deposits, audit.deposits);
assert.deepEqual(result.newDeposits, audit.newDeposits);
assert.deepEqual(result.maturityNotes, audit.matured);
assert.equal(result.reconciliation.status, "matched");
assert.equal(result.reconciliation.actualKrw, audit.kcTotal);

const output = resolve(root, "private/results/daily-cash-production.json");
await mkdir(dirname(output), { recursive: true, mode: 0o700 });
await writeFile(output, `${JSON.stringify(result, null, 2)}\n`, { encoding: "utf8", mode: 0o600 });
await chmod(output, 0o600);
console.log([
  "Daily Cash production fixture 완료",
  `계좌 ${result.accounts.length}개 · 실적 ${result.actual.length}건 · 계획 ${result.plan.length}건`,
  `legacy 핵심 결과 일치 · 대사 ${result.reconciliation.status}`,
  `reviewHash ${result.reviewHash}`,
  `결과 ${output}`,
].join("\n"));
