import { ipcMain, type IpcMainInvokeEvent } from "electron";

/** One local runtime's IPC surface; there is no login, account switch or session id. */
export class IpcScope {
  private active = true;
  private readonly channels: string[] = [];
  private readonly pending = new Set<Promise<unknown>>();

  constructor(private readonly trusted: (event: IpcMainInvokeEvent) => boolean) {}

  assertActive = (): void => {
    if (!this.active) throw new Error("로컬 에이전트가 종료되었습니다.");
  };

  handle: typeof ipcMain.handle = (channel, listener) => {
    this.channels.push(channel);
    ipcMain.handle(channel, (event, ...args: unknown[]) => {
      this.assertActive();
      if (!this.trusted(event)) throw new Error("허용되지 않은 요청입니다.");
      const task = Promise.resolve().then(() => { this.assertActive(); return listener(event, ...args); }).then((result: unknown) => {
        this.assertActive();
        return result;
      });
      this.pending.add(task);
      void task.finally(() => this.pending.delete(task)).catch(() => undefined);
      return task;
    });
  };

  block(): void { this.active = false; }

  async close(): Promise<void> {
    this.block();
    for (const channel of this.channels) ipcMain.removeHandler(channel);
    await Promise.allSettled([...this.pending]);
  }
}
