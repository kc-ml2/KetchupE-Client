import { createHash, randomUUID } from "node:crypto";
import { link, mkdir, readFile, unlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { CaperClient, readCaperConfig } from "../electron/integrations/caper.js";
import { caperQueryForReportDate, readCaperCashStatusJson, snapshotCaperCashStatus } from "../electron/workflows/daily-cash/caperCashStatus.js";
import { isBusinessDay, shiftDate } from "../electron/workflows/daily-cash/dates.js";

const directory = 'private/caper-cache/erp_cash_status_kc/v1';
const hash = (s: string) => createHash('sha256').update(s).digest('hex');
export function businessDates(month: string) {
  if (!['2026-08', '2026-09', '2026-10', '2026-11'].includes(month)) throw new Error('Unsupported shadow month');
  const days: string[] = [];
  for (let day = `${month}-01`; day.startsWith(month); day = shiftDate(day, 1)) {
    if (isBusinessDay(day)) days.push(day);
  }
  return days;
}

function location(date: string) {
  const query = caperQueryForReportDate(date);
  return join(directory, `${query.fromDt}-${query.toDt}.json`);
}

/** Simulation-only. Missing or corrupt records never trigger a network request. */
export async function readSnapshot(date: string) {
  const query = caperQueryForReportDate(date);
  if (date === '2026-10-14') {
    const archived = await readFile('private/caper/261014_erp_cash_status_kc.json', 'utf8');
    return snapshotCaperCashStatus(readCaperCashStatusJson(JSON.parse(archived), query, hash(archived)));
  }
  const { record, digest } = JSON.parse(await readFile(location(date), 'utf8'));
  if (hash(JSON.stringify(record)) !== digest || record.version !== 1 || record.date !== date ||
      record.snapshot.query.fromDt !== query.fromDt || record.snapshot.query.toDt !== query.toDt) {
    throw new Error('Snapshot integrity check failed');
  }
  return record.snapshot as ReturnType<typeof snapshotCaperCashStatus>;
}

export async function collect(month: string) {
  const days = businessDates(month);
  const config = readCaperConfig();
  if (!config.ok) throw new Error('Caper configuration required');
  const client = new CaperClient(config.config);
  await mkdir(directory, { recursive: true, mode: 0o700 });
  let fetched = 0;
  for (const date of days) {
    try {
      await readSnapshot(date);
      continue;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT' || date === '2026-10-14') throw error;
    }
    const snapshot = snapshotCaperCashStatus(await client.fetchCashStatus(date));
    const record = { version: 1, date, capturedAt: new Date().toISOString(), snapshot };
    const tmp = join(directory, `${randomUUID()}.tmp`);
    await writeFile(tmp, JSON.stringify({ record, digest: hash(JSON.stringify(record)) }), { flag: 'wx', mode: 0o600 });
    try { await link(tmp, location(date)); } finally { await unlink(tmp); }
    fetched++;
  }
  console.log({ month, fetched, reused: days.length - fetched });
}
