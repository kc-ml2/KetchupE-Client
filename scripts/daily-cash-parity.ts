import { chmod, mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import {
  caperQueryForReportDate,
  readCaperCashStatusJson,
  snapshotCaperCashStatus,
} from "../electron/workflows/daily-cash/caperCashStatus.js";
import { legacyAuditToDailyCashResult, legacyDailyCashAuditSchema } from "../electron/workflows/daily-cash/legacyParity.js";

type Options = { audit: string; caper: string; output: string };

function options(argv: string[]): Options {
  const values: Options = {
    audit: "fixtures/daily-cash/legacy-audit.json",
    caper: "fixtures/daily-cash/caper-response.json",
    output: "private/results/daily-cash-parity.json",
  };
  for (let index = 0; index < argv.length; index += 1) {
    const flag = argv[index];
    const key = flag === "--audit" ? "audit" : flag === "--caper" ? "caper" : flag === "--output" ? "output" : undefined;
    const value = argv[index + 1];
    if (!key || !value) throw new Error("사용법: npm run parity:daily-cash -- [--audit file] [--caper file] [--output file]");
    values[key] = value;
    index += 1;
  }
  return values;
}

async function readJson(path: string): Promise<unknown> {
  return JSON.parse(await readFile(path, "utf8"));
}

async function main() {
  const root = process.cwd();
  const args = options(process.argv.slice(2));
  const auditPath = resolve(root, args.audit);
  const caperPath = resolve(root, args.caper);
  const outputPath = resolve(root, args.output);
  if (new Set([auditPath, caperPath]).has(outputPath)) throw new Error("출력이 입력 파일을 덮어쓸 수 없습니다.");

  // Explicit files only: this runner does not search the local filesystem or substitute it for MARU.
  const audit = legacyDailyCashAuditSchema.parse(await readJson(auditPath));
  const caper = readCaperCashStatusJson(
    await readJson(caperPath),
    caperQueryForReportDate(audit.reportDate),
  );
  const result = legacyAuditToDailyCashResult(audit, snapshotCaperCashStatus(caper));
  if (result.reconciliation.status !== "matched") throw new Error("golden fixture의 KRW 대사가 일치하지 않습니다.");

  await mkdir(dirname(outputPath), { recursive: true, mode: 0o700 });
  await writeFile(outputPath, `${JSON.stringify(result, null, 2)}\n`, { encoding: "utf8", mode: 0o600 });
  await chmod(outputPath, 0o600);
  console.log([
    "Daily Cash structured parity 완료",
    `계좌 ${result.accounts.length}개 · 실적 ${result.actual.length}건 · 계획 ${result.plan.length}건`,
    `대사 ${result.reconciliation.status} · issues ${result.issues.length}개`,
    `reviewHash ${result.reviewHash}`,
    `결과 ${outputPath}`,
  ].join("\n"));
}

main().catch((error) => {
  console.error(`Daily Cash structured parity 실패: ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
});
