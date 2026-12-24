import { constants } from "node:fs";
import { mkdir, open, rename } from "node:fs/promises";
import { join } from "node:path";

// Only operational metadata. Never serialize tool arguments, answers, messages or errors.
type Event = {
  event: "start" | "weekly" | "resume" | "evidence" | "analysis" | "allocation" | "waiting" | "failed" | "blocked" | "cancelled" | "completed";
  code?: string;
  workDate?: string;
  reportDate?: string;
  priorDate?: string;
  accounts?: number;
  actual?: number;
  planned?: number;
  deposits?: number;
  weeklyFiles?: number;
  candidates?: number;
  planDates?: string[];
  unexplained?: number;
  missingPlanDates?: number;
  fields?: number;
  assigned?: number;
  pendingIn?: number;
  pendingOut?: number;
  unmatchedFlows?: number;
  combinationAssigned?: number;
  retryable?: boolean;
  saved?: boolean;
};
export type CashDebug = (event: Event) => Promise<void>;

export function cashDebug(directory: string | undefined, task: number): CashDebug {
  return async event => {
    if (!directory) return;
    try {
      await mkdir(directory, { recursive: true, mode: 0o700 });
      const path = join(directory, "daily-cash.jsonl");
      const file = await open(path, constants.O_CREAT | constants.O_APPEND | constants.O_WRONLY | constants.O_NOFOLLOW, 0o600);
      try {
        const id = process.env.KETCHUPE_LOCAL_BUILD;
        const build = id && /^[a-f0-9]{12}$/.test(id) ? id : undefined;
        await file.writeFile(JSON.stringify({ time: new Date().toISOString(), pid: process.pid, build, task, ...event }) + "\n");
        if ((await file.stat()).size >= 1024 * 1024) await rename(path, `${path}.1`);
      } finally {
        await file.close();
      }
    } catch {
      console.warn("[daily_cash] 진단 로그를 기록할 수 없습니다.");
    }
  };
}
