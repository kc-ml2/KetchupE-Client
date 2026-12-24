import { readFile } from "node:fs/promises";
import { describe, expect, it } from "vitest";
import { caperQueryForReportDate, readCaperCashStatusJson, snapshotCaperCashStatus } from "./caperCashStatus.js";
import { legacyAuditToDailyCashResult, legacyDailyCashAuditSchema } from "./legacyParity.js";
import { sealDailyCashResult } from "./result.js";

async function goldenFixture() {
  const [auditJson, caperJson] = await Promise.all([
    readFile(new URL("../../../fixtures/daily-cash/legacy-audit.json", import.meta.url), "utf8"),
    readFile(new URL("../../../fixtures/daily-cash/caper-response.json", import.meta.url), "utf8"),
  ]);
  const audit = legacyDailyCashAuditSchema.parse(JSON.parse(auditJson));
  const caper = readCaperCashStatusJson(JSON.parse(caperJson), caperQueryForReportDate(audit.reportDate));
  return { audit, status: snapshotCaperCashStatus(caper) };
}

describe("legacy Daily Cash parity adapter", () => {
  it("converts the recorded legacy completion and passes deterministic validation", async () => {
    const { audit, status } = await goldenFixture();
    const result = legacyAuditToDailyCashResult(audit, status);

    expect(result.accounts).toHaveLength(2);
    expect(result.accountBindings).toEqual(audit.bindings);
    expect(result.actual).toEqual(audit.actual);
    expect(result.plan).toEqual(audit.plan);
    expect(result.reconciliation).toMatchObject({
      status: "matched", expectedKrw: "109000", actualKrw: "109000", differenceKrw: "0",
    });
    expect(result.issues).toEqual([]);
    expect(result.reviewHash).toMatch(/^[a-f0-9]{64}$/);

    const draft: Record<string, unknown> = { ...result };
    delete draft.reviewHash;
    expect(sealDailyCashResult(draft)).toEqual(result);

  });
});
