// @vitest-environment node
import { EventEmitter } from "node:events";
import { afterEach, expect, it, vi } from "vitest";
const mock = vi.hoisted(() => ({ fork: vi.fn() }));
vi.mock("electron", () => ({ utilityProcess: { fork: mock.fork } }));
import { executeExcelJob } from "./workerClient.ts";
import type { ExcelJob } from "./workerClient.ts";
const job = { kind: "profile" as const, bytes: new Uint8Array([1]) };
const child = () => {
  const process = Object.assign(new EventEmitter(), { kill: vi.fn(), postMessage: vi.fn() });
  mock.fork.mockReturnValue(process); return process;
};
afterEach(() => { vi.useRealTimers(); vi.resetAllMocks(); });
it("passes only job data to the worker and terminates on completion", async () => {
  const process = child();
  const pending = executeExcelJob("worker", job, new AbortController().signal);
  expect(mock.fork).toHaveBeenCalledWith("worker", [], { serviceName: "ketchupe-excel", stdio: "ignore" });
  process.emit("spawn"); await vi.waitFor(() => expect(process.postMessage).toHaveBeenCalledWith(job));
  process.emit("message", { ok: true, result: { sheets: [] } });
  await expect(pending).resolves.toEqual({ sheets: [] }); expect(process.kill).toHaveBeenCalledOnce();
});
it("terminates cancelled workers without accepting late results", async () => {
  const process = child(), controller = new AbortController();
  const pending = executeExcelJob("worker", job, controller.signal);
  controller.abort(); process.emit("message", { ok: true, result: { sheets: [] } });
  await expect(pending).rejects.toThrow("중단"); expect(process.kill).toHaveBeenCalledOnce();
});
it.each(["profile", "analyze"] as const)("allows %s parsing beyond 30 seconds and accepts its result", async (kind) => {
  vi.useFakeTimers();
  const process = child();
  const input = { ...job, kind } as ExcelJob;
  const pending = executeExcelJob("worker", input, new AbortController().signal);
  process.emit("spawn");
  await vi.advanceTimersByTimeAsync(60000);
  expect(process.postMessage).toHaveBeenCalledWith(input);
  expect(process.kill).not.toHaveBeenCalled();
  process.emit("message", { ok: true, result: { sheets: [] } });
  await expect(pending).resolves.toEqual({ sheets: [] });
});
it("still terminates slow parsing when the caller deadline aborts", async () => {
  vi.useFakeTimers();
  const process = child(), controller = new AbortController();
  const pending = executeExcelJob("worker", job, controller.signal);
  process.emit("spawn");
  await vi.advanceTimersByTimeAsync(60000);
  controller.abort();
  process.emit("message", { ok: true, result: { sheets: [] } });
  await expect(pending).rejects.toThrow("중단");
  expect(process.kill).toHaveBeenCalledOnce();
});
it("serializes edit jobs and returns the preservation result", async () => {
  const process = child();
  const input: ExcelJob = { kind: "edit", bytes: new Uint8Array([1]), edits: [{ sheet: "Sheet1", cell: "A1", value: 2 }] };
  const result = { bytes: new Uint8Array([2]), applied: input.edits, check: { passed: true } };
  const pending = executeExcelJob("worker", input, new AbortController().signal);
  process.emit("spawn");
  await vi.waitFor(() => expect(process.postMessage).toHaveBeenCalledWith(input));
  process.emit("message", { ok: true, result });
  await expect(pending).resolves.toEqual(result);
});
it.each(["export", "edit"] as const)("retains the %s timeout", async (kind) => {
  vi.useFakeTimers(); const other = child();
  const timed = executeExcelJob("worker", { kind } as ExcelJob, new AbortController().signal);
  const assertion = expect(timed).rejects.toThrow("60초");
  await vi.advanceTimersByTimeAsync(30000);
  expect(other.kill).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(30000); await assertion;
  expect(other.kill).toHaveBeenCalledOnce();
});
it("reuses one worker across jobs and replaces it after a crash", async () => {
  const { createExcelWorker } = await import("./workerClient.ts");
  const first = child(), worker = createExcelWorker("worker"), signal = new AbortController().signal;
  const a = worker.run(job, signal); first.emit("spawn");
  await vi.waitFor(() => expect(first.postMessage).toHaveBeenCalledOnce());
  first.emit("message", { ok: false, error: "bad range", code: "LIMIT" }); await expect(a).rejects.toMatchObject({ message: "bad range", code: "LIMIT" });
  const b = worker.run(job, signal);
  await vi.waitFor(() => expect(first.postMessage).toHaveBeenCalledTimes(2));
  first.emit("message", { ok: true, result: { sheets: [] } }); await expect(b).resolves.toEqual({ sheets: [] });
  expect(mock.fork).toHaveBeenCalledOnce(); expect(first.kill).not.toHaveBeenCalled();
  first.emit("exit"); const second = child();
  const c = worker.run(job, signal); second.emit("spawn");
  await vi.waitFor(() => expect(second.postMessage).toHaveBeenCalledOnce());
  second.emit("message", { ok: true, result: { sheets: [] } }); await c;
  worker.close(); expect(second.kill).toHaveBeenCalledOnce();
});
