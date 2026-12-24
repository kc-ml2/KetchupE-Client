import { financeStorage } from "../../financeStorage.js";
import { createHash, randomUUID } from "node:crypto";
import { lstat, open, readFile, rename, rm } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import type { BusinessWorkflowDefinition } from "../contracts.js";
import type ExcelJS from "exceljs";
import { DailyCashSourceError } from "./production.js";
import { layout } from "./report.js";
import type { DailyCashResult } from "./result.js";
import { SelectiveWorkbook } from "./selectiveWorkbook.js";
import { Money, money, sheetDate } from "./values.js";

const root = join(homedir(), "MARU-DATA");
const digest = (b: Buffer) => createHash("sha256").update(b).digest("hex");
const invalid = (message: string): never => { throw new DailyCashSourceError("DAILY_CASH_EXPORT_INVALID", message); };
const stat = (file: string) => lstat(file).catch(e => {
  if (e.code === "ENOENT") return undefined;
  throw e;
});

export type SaveTarget = { file: string; sheet: string; version: string; replace: boolean };

export async function sheetTarget(archive: SelectiveWorkbook, date: string) {
  const sheet = archive.sheetNames.includes(date) ? date + "_케찹이" : date;
  const replace = archive.sheetNames.includes(sheet);
  if (replace && !await archive.isComparison(sheet)) {
    return invalid("같은 이름의 비교 시트가 있지만 케찹이 작성 여부를 확인할 수 없어 교체하지 않았어요.");
  }
  return { sheet, replace };
}

async function destination(result: DailyCashResult) {
  const ref = result.provenance.sources.previousReport?.[0];
  const file = result.reportDate.slice(0, 4) + "_일일자금일보_지주.xlsx";
  if (ref?.storageId !== financeStorage() || ref.path?.normalize("NFC") !== file || !(await stat(root))?.isDirectory()) return invalid("Finance 원본 경로를 확인하세요.");
  const path = join(root, file);
  const entry = await stat(path);
  if (!entry?.isFile() || entry.nlink !== 1) return invalid("원본 파일을 확인하세요.");
  if (await stat(join(root, "~$" + file))) return invalid("원본을 Excel에서 닫고 다시 시도하세요.");
  const bytes = await readFile(path);
  const version = digest(bytes);
  if (version !== ref.fingerprint) return invalid("원본이 변경됐어요. 다시 검토해 주세요.");
  const archive = await SelectiveWorkbook.open(bytes);
  if (!archive.sheetNames.includes(result.priorSheet)) return invalid("전일 마감 시트를 확인하세요.");
  const target = await sheetTarget(archive, sheetDate(result.reportDate));
  return { path, archive, target: { file, version, ...target } };
}

export async function inspectExcel(result: DailyCashResult): Promise<SaveTarget> {
  return (await destination(result)).target;
}

export function assertDailyCashWrite(workflow: BusinessWorkflowDefinition, replace: boolean) {
  const permission = replace ? "dailyCash.replaceComparison" : "dailyCash.appendDate";
  if (workflow.id !== "daily_cash" || !workflow.excelWrites?.includes(permission)) {
    throw new DailyCashSourceError("EXCEL_WRITE_DENIED", "이 워크플로에 해당 시트 변경 권한이 없습니다.");
  }
}

export async function saveExcel(result: DailyCashResult, book: ExcelJS.Workbook,
  expected: SaveTarget, workflow: BusinessWorkflowDefinition) {
  assertDailyCashWrite(workflow, expected.replace);
  const initial = await destination(result);
  const lock = `${initial.path}.lock`;
  const handle = await open(lock, "wx", 0o600).catch(() => invalid("작성본이 잠겨 있습니다. 다른 작업이 진행 중인지 확인하세요."));
  const temp = join(root, `.ketchupe-${randomUUID()}.tmp`);
  try {
    const { path, archive, target } = await destination(result);
    if (target.sheet !== expected.sheet || target.version !== expected.version || target.file !== expected.file || target.replace !== expected.replace) {
      return invalid("검토 후 작성본이 바뀌었습니다. 다시 검토하세요.");
    }
    const sheet = book.getWorksheet(sheetDate(result.reportDate))!;
    sheet.name = target.sheet;
    const l = layout(sheet);
    sheet.eachRow(row => row.eachCell(cell => {
      if (cell.formula?.includes('!')) {
        invalid("다른 시트 참조가 남아 있습니다.");
      }
    }));
    const bytes = await archive.appendSheet(book, target.sheet, target.replace);
    const file = await open(temp, "wx", 0o600);
    try { await file.writeFile(bytes); await file.sync(); } finally { await file.close(); }
    const check = await SelectiveWorkbook.open(await readFile(temp));
    const written = (await check.loadSheet(target.sheet)).worksheets[0];
    if (!await check.independent(target.sheet) || !money(written.getCell(`G${l.total}`)).eq(result.reconciliation.actualKrw)) return invalid("저장한 일보의 원화 합계를 확인할 수 없습니다.");
    for (const a of result.accounts) {
      const address = result.accountBindings[a.key];
      const expectedBalance = address.startsWith("P") ? new Money(a.exactBalance) : new Money(a.balance).round();
      if (!money(written.getCell(address)).eq(expectedBalance)) return invalid("작성본의 계좌 잔고를 재검증하지 못했습니다.");
    }
    if ((await destination(result)).target.version !== target.version) return invalid("저장 중 원본이 변경됐습니다.");
    await rename(temp, path);
  } finally {
    await handle.close();
    await rm(lock, { force: true });
    await rm(temp, { force: true });
  }
}
