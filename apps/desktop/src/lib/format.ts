import { BUSINESS_TIME_ZONE } from "@alyassir/shared";

/** Dates are shown DD/MM/YYYY in Casablanca time, in both languages (SPEC 1). */
const dateTime = new Intl.DateTimeFormat("fr-MA", {
  timeZone: BUSINESS_TIME_ZONE,
  day: "2-digit",
  month: "2-digit",
  year: "numeric",
  hour: "2-digit",
  minute: "2-digit",
  hour12: false,
});

const date = new Intl.DateTimeFormat("fr-MA", { timeZone: BUSINESS_TIME_ZONE, day: "2-digit", month: "2-digit", year: "numeric" });
const time = new Intl.DateTimeFormat("fr-MA", { timeZone: BUSINESS_TIME_ZONE, hour: "2-digit", minute: "2-digit", hour12: false });

export function formatDateTime(iso: string | Date | null | undefined): string {
  if (!iso) return "";
  return dateTime.format(typeof iso === "string" ? new Date(iso) : iso).replace(",", "");
}

export function formatDate(iso: string | Date | null | undefined): string {
  if (!iso) return "";
  return date.format(typeof iso === "string" ? new Date(iso) : iso);
}

export function formatTime(iso: string | Date | null | undefined): string {
  if (!iso) return "";
  return time.format(typeof iso === "string" ? new Date(iso) : iso);
}

const yearMonth = new Intl.DateTimeFormat("en-CA", { timeZone: BUSINESS_TIME_ZONE, year: "numeric", month: "2-digit" });
const isoDay = new Intl.DateTimeFormat("en-CA", { timeZone: BUSINESS_TIME_ZONE, year: "numeric", month: "2-digit", day: "2-digit" });

/** "YYYY-MM-DD" of an instant in Casablanca: the business day it belongs to. */
export function dayOf(iso: string): string {
  return isoDay.format(new Date(iso));
}

/** "YYYY-MM" of the month before the one of `at` in Casablanca: the month usually settled with an insurer. */
export function previousMonth(at: Date = new Date()): string {
  const parts = yearMonth.formatToParts(at);
  const year = Number(parts.find((p) => p.type === "year")?.value);
  const month = Number(parts.find((p) => p.type === "month")?.value);
  return month === 1 ? `${year - 1}-12` : `${year}-${String(month - 1).padStart(2, "0")}`;
}

/** "2026-10" shown as "10/2026", like the dates (SPEC 1). */
export function formatMonth(month: string | null | undefined): string {
  if (!month) return "";
  const m = /^(\d{4})-(\d{2})$/.exec(month);
  return m ? `${m[2]}/${m[1]}` : month;
}

/** Offset of Casablanca from UTC at a given instant, in milliseconds (changes during Ramadan). */
function casablancaOffset(at: Date): number {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: BUSINESS_TIME_ZONE, hourCycle: "h23",
    year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit",
  }).formatToParts(at);
  const get = (type: string) => Number(parts.find((p) => p.type === type)?.value);
  const local = Date.UTC(get("year"), get("month") - 1, get("day"), get("hour"), get("minute"), get("second"));
  return local - Math.floor(at.getTime() / 1000) * 1000;
}

/**
 * A commission rate typed in percent ("12,5" or "12.5") as basis points (1 250); "" is null (no rate) and
 * anything else undefined (refused before sending). Two decimals at most, 100 % at most.
 */
export function parseRate(text: string): number | null | undefined {
  const v = text.trim().replace(",", ".");
  if (v === "") return null;
  if (!/^\d{1,3}(\.\d{1,2})?$/.test(v)) return undefined;
  const bp = Math.round(Number(v) * 100);
  return bp <= 10_000 ? bp : undefined;
}

/** 1 250 basis points -> "12,5" (decimal comma, as the amounts on the screens). */
export function formatRate(bp: number | null | undefined): string {
  return bp === null || bp === undefined ? "" : (bp / 100).toLocaleString("fr-FR", { maximumFractionDigits: 2, useGrouping: false });
}

/** First or last instant of a business day "YYYY-MM-DD" in Casablanca, as ISO text (SPEC 4.11). */
export function businessDayBound(day: string, end: boolean): string | undefined {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(day);
  if (!m) return undefined;
  const wall = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]), end ? 23 : 0, end ? 59 : 0, end ? 59 : 0, end ? 999 : 0);
  const guess = new Date(wall);
  return new Date(wall - casablancaOffset(new Date(wall - casablancaOffset(guess)))).toISOString();
}
