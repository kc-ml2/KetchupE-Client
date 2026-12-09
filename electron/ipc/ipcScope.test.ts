// @vitest-environment node
import { expect, it, vi } from "vitest";
import type { IpcMainInvokeEvent } from "electron";

const handlers = vi.hoisted(() => new Map<string, (...args: unknown[]) => unknown>());
vi.mock("electron", () => ({ ipcMain: { handle: (name: string, listener: (...args: unknown[]) => unknown) => handlers.set(name, listener), removeHandler: (name: string) => handlers.delete(name) } }));
const { IpcScope } = await import("./ipcScope.ts");

it("blocks a closed local scope and drains in-flight calls", async () => {
  const scope = new IpcScope(() => true);
  let finish!: (value: string) => void;
  scope.handle("data", () => new Promise<string>((resolve) => { finish = resolve; }));
  const handler = handlers.get("data")!;
  const result = handler({} as IpcMainInvokeEvent) as Promise<string>;
  await Promise.resolve();
  const rejected = expect(result).rejects.toThrow("종료");
  let drained = false;
  const closed = scope.close().then(() => { drained = true; });
  await Promise.resolve(); expect(drained).toBe(false);
  finish("private data"); await rejected; await closed;
  expect(handlers.has("data")).toBe(false);
});

it("rejects requests from an untrusted renderer", () => {
  const scope = new IpcScope(() => false);
  scope.handle("private", () => "secret");
  expect(() => handlers.get("private")!({} as IpcMainInvokeEvent)).toThrow("허용되지 않은");
});
