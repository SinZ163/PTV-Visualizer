const SECONDS_PER_DAY = 86400;

const pad = (value: number) => String(value).padStart(2, "0");

const dateFormat = new Intl.DateTimeFormat("en-AU", {
  weekday: "short",
  day: "numeric",
  month: "short",
  year: "numeric",
  timeZone: "UTC",
});

const shortDateFormat = new Intl.DateTimeFormat("en-AU", {
  day: "numeric",
  month: "short",
  year: "numeric",
  timeZone: "UTC",
});

const monthFormat = new Intl.DateTimeFormat("en-AU", {
  month: "long",
  year: "numeric",
  timeZone: "UTC",
});

/** Wall-clock HH:MM:SS for seconds after a service day's midnight (wraps past 24:00). */
export function formatClock(seconds: number): string {
  const total = Math.floor(seconds);
  const wrapped = ((total % SECONDS_PER_DAY) + SECONDS_PER_DAY) % SECONDS_PER_DAY;
  return `${pad(Math.floor(wrapped / 3600))}:${pad(Math.floor((wrapped % 3600) / 60))}:${pad(wrapped % 60)}`;
}

/** GTFS-style HH:MM:SS, where hours keep counting past 24 (25:30:00). */
export function formatServiceTime(seconds: number): string {
  const total = Math.floor(seconds);
  return `${pad(Math.floor(total / 3600))}:${pad(Math.floor((total % 3600) / 60))}:${pad(total % 60)}`;
}

/** Whole days past the service day, e.g. 1 for 25:30:00. */
export function dayOffset(seconds: number): number {
  return Math.floor(seconds / SECONDS_PER_DAY);
}

export function formatHour(hour: number): string {
  return pad(hour % 24);
}

/** "Tue 22 Dec 2026" for a YYYY-MM-DD date. */
export function formatDate(iso: string): string {
  return dateFormat.format(Date.parse(iso));
}

/** "22 Dec 2026" for a YYYY-MM-DD date. */
export function formatShortDate(iso: string): string {
  return shortDateFormat.format(Date.parse(iso));
}

/** "December 2026" for a 0-based month. */
export function formatMonth(year: number, month: number): string {
  return monthFormat.format(Date.UTC(year, month, 1));
}

export function isoDate(year: number, month: number, day: number): string {
  return `${year}-${pad(month + 1)}-${pad(day)}`;
}

/** Today's local date as YYYY-MM-DD. */
export function todayIso(): string {
  const now = new Date();
  return isoDate(now.getFullYear(), now.getMonth(), now.getDate());
}
