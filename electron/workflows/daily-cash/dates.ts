const DAY_MS = 86_400_000;

/** Validates and returns an ISO calendar date without depending on the host timezone. */
export function isoDate(value: unknown): string {
  if (value instanceof Date) value = value.toISOString().slice(0, 10);
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    throw new Error("날짜는 YYYY-MM-DD 형식이어야 합니다.");
  }
  const parsed = new Date(`${value}T00:00:00Z`);
  if (!Number.isFinite(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== value) {
    throw new Error("유효한 날짜가 아닙니다.");
  }
  return value;
}

export function shiftDate(value: string, days: number): string {
  if (!Number.isSafeInteger(days)) throw new Error("날짜 이동 일수가 올바르지 않습니다.");
  return new Date(new Date(`${isoDate(value)}T00:00:00Z`).getTime() + days * DAY_MS)
    .toISOString()
    .slice(0, 10);
}

// Korean public holidays are an annually maintained calendar, not something the model may infer.
// Production fails closed when the requested year is outside this reviewed coverage.
const CALENDAR_YEARS = new Set([2026, 2027]);

export class BusinessCalendarError extends Error {
  readonly code = "BUSINESS_CALENDAR_COVERAGE_REQUIRED";
  constructor(year: number) {
    super(`${year}년 업무일 달력이 검토되지 않았습니다. 공휴일 달력을 등록한 뒤 시작하세요.`);
    this.name = "BusinessCalendarError";
  }
}

function requireCalendarCoverage(value: string): void {
  const year = Number(value.slice(0, 4));
  if (!CALENDAR_YEARS.has(year)) throw new BusinessCalendarError(year);
}

const HOLIDAYS = new Set([
  "2026-01-01", "2026-02-16", "2026-02-17", "2026-02-18", "2026-03-02",
  "2026-05-01", "2026-05-05", "2026-05-25", "2026-06-03", "2026-07-17",
  "2026-08-17", "2026-09-24", "2026-09-25", "2026-10-05", "2026-10-09", "2026-12-25",
  "2027-01-01", "2027-02-08", "2027-02-09", "2027-03-01", "2027-05-03",
  "2027-05-05", "2027-05-13", "2027-07-19", "2027-08-16", "2027-09-14",
  "2027-09-15", "2027-09-16", "2027-10-04", "2027-10-11", "2027-12-27",
]);

export function isBusinessDay(value: string): boolean {
  const day = isoDate(value);
  requireCalendarCoverage(day);
  const weekday = new Date(`${day}T00:00:00Z`).getUTCDay();
  return weekday !== 0 && weekday !== 6 && !HOLIDAYS.has(day);
}

export function previousBusinessDay(value: string): string {
  let day = shiftDate(value, -1);
  while (!isBusinessDay(day)) day = shiftDate(day, -1);
  return day;
}

export function nextBusinessDay(value: string): string {
  let day = shiftDate(value, 1);
  while (!isBusinessDay(day)) day = shiftDate(day, 1);
  return day;
}

/** 월요일이 휴일이면 그 주 첫 영업일을 적용한다. 기준은 작업일이 아닌 일보일이다. */
export function weeklyRateDate(reportDate: string): string {
  if (!isBusinessDay(reportDate)) throw new Error("환율 기준일은 영업일이어야 합니다.");
  let day = shiftDate(reportDate, -((new Date(reportDate).getUTCDay() + 6) % 7));
  while (!isBusinessDay(day)) day = shiftDate(day, 1);
  return day;
}

export function compactDate(value: string): string {
  return isoDate(value).replaceAll("-", "");
}
