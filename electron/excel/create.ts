import { lstat, mkdir, open, unlink } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { defineTool } from "@earendil-works/pi-durable";
import ExcelJS from "exceljs";
import { z } from "zod";

const input = z.object({
  filename: z.string().trim().normalize().regex(/^[\p{L}\p{N}][\p{L}\p{N} _().-]{0,70}\.xlsx$/iu),
  rows: z.array(z.array(z.union([z.string().max(32767), z.number().finite(), z.boolean(), z.null()])).min(1).max(100)).min(1).max(1000),
}).strict();

export async function createWorkbook(root: string, args: unknown) {
  const { filename, rows } = input.parse(args);
  if (JSON.stringify(rows).length > 1_000_000) throw new Error("Too large");
  const book = new ExcelJS.Workbook();
  book.addWorksheet("Sheet1").addRows(rows);
  const bytes = Buffer.from(await book.xlsx.writeBuffer());
  const dir = join(root, "생성문서");
  if (!(await lstat(root)).isDirectory()) throw new Error("Invalid storage");
  await mkdir(dir, { recursive: true, mode: 0o700 });
  if (!(await lstat(dir)).isDirectory()) throw new Error("Invalid directory");
  const path = join(dir, filename);
  // Exclusive creation rejects existing files and symlinks, including concurrent requests.
  const file = await open(path, "wx", 0o600);
  try {
    await file.writeFile(bytes);
    await file.sync();
  } catch (error) {
    await unlink(path);
    throw error;
  } finally {
    await file.close();
  }
  return `생성문서/${filename}`;
}

export const excelCreate = defineTool({
  name: "excel_create",
  description: "Finance 생성문서에 새 .xlsx 파일 하나를 만듭니다. filename은 경로 없는 파일명, rows는 헤더 포함 행 배열입니다. 값만 지원하며 수식, 덮어쓰기, 기존 파일 수정은 불가합니다.",
  replay: "unsafe",
  executionMode: "sequential",
  parameters: {
    type: "object", additionalProperties: false, required: ["filename", "rows"],
    properties: {
      filename: { type: "string" },
      rows: { type: "array", items: { type: "array", items: { type: ["string", "number", "boolean", "null"] } } },
    },
  },
  async execute(args) {
    try {
      const path = await createWorkbook(join(homedir(), "MARU-DATA"), args);
      return { output: [{ type: "text", text: `Finance에 새 Excel 파일을 만들었습니다: ${path}` }] };
    } catch (error) {
      const text = (error as NodeJS.ErrnoException).code === "EEXIST"
        ? "같은 이름의 파일이 있어 저장하지 않았습니다. 다른 이름을 지정해 주세요."
        : "새 Excel 파일을 만들지 못했습니다. 파일명, 데이터 크기와 저장 위치를 확인하세요.";
      return { isError: true, output: [{ type: "text", text }] };
    }
  },
});
