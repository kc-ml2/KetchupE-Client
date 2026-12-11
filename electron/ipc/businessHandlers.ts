import { copyFile, readFile } from "node:fs/promises";
import { basename, extname } from "node:path";
import { BrowserWindow, dialog, ipcMain, shell } from "electron";
import { z } from "zod";
import type { AgentRuntime } from "../agent/runtime.ts";
import { SessionFiles } from "../work/files.ts";

export function registerBusinessHandlers(runtime: AgentRuntime, handle: typeof ipcMain.handle = ipcMain.handle.bind(ipcMain), assertActive: () => void = () => undefined): void {
  handle("business:submit", (_event, runId: unknown, actionId: unknown, input: unknown) => { const id = z.string().min(1).parse(runId); runtime.harness.assertAvailable(id); return runtime.businessFlow.submit(id, z.string().min(1).parse(actionId), input); });
  handle("business:artifacts", (_event, threadId: unknown) => runtime.businessFlow.artifacts(z.string().min(1).parse(threadId)));
  handle("business:previewArtifact", async (_event, id: unknown) => {
    const path = await runtime.businessFlow.artifactPath(z.string().uuid().parse(id));
    if (extname(path).toLowerCase() !== ".png") throw new Error("PNG 결과만 미리볼 수 있습니다.");
    const bytes = await readFile(path);
    if (bytes.length > 20 * 1024 * 1024 || !bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))) throw new Error("잘못된 미리보기입니다.");
    assertActive();
    return `data:image/png;base64,${bytes.toString("base64")}`;
  });
  handle("business:openArtifact", async (_event, id: unknown) => {
    const path = await runtime.businessFlow.artifactPath(z.string().uuid().parse(id));
    assertActive();
    const error = await shell.openPath(path);
    if (error) throw new Error(error);
  });
  handle("business:saveArtifact", async (event, rawId: unknown) => {
    const id = z.string().uuid().parse(rawId);
    const path = await runtime.businessFlow.artifactPath(id);
    const owner = BrowserWindow.fromWebContents(event.sender);
    const extension = extname(path).slice(1);
    const options: Electron.SaveDialogOptions = { title: "결과 파일 저장", defaultPath: basename(path), filters: [{ name: extension.toUpperCase(), extensions: [extension] }] };
    const picked = owner ? await dialog.showSaveDialog(owner, options) : await dialog.showSaveDialog(options);
    assertActive();
    if (picked.canceled || !picked.filePath) return false;
    const verifiedPath = await runtime.businessFlow.artifactPath(id);
    assertActive();
    await copyFile(verifiedPath, picked.filePath);
    return true;
  });

  const files = new SessionFiles();
  handle("work:pickFiles", async (event, rawMultiple: unknown) => {
    const multiple = z.boolean().parse(rawMultiple);
    const owner = BrowserWindow.fromWebContents(event.sender);
    const options: Electron.OpenDialogOptions = { properties: multiple ? ["openFile", "multiSelections"] : ["openFile"], filters: [{ name: "Excel", extensions: ["xlsx"] }], title: "업무 파일 선택" };
    const picked = owner ? await dialog.showOpenDialog(owner, options) : await dialog.showOpenDialog(options);
    assertActive();
    if (picked.canceled) return [];
    return files.upload(picked.filePaths);
  });
}
