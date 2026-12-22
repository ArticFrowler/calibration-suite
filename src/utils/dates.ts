import type { DueDateStyle } from "../types/metrology";

/**
 * Date helpers. All dates in the app use local time, written as
 *   date:      "YYYY-MM-DD"
 *   date+time: "YYYY-MM-DD HH:MM:SS"
 */

const pad = (n: number, width = 2) => String(n).padStart(width, "0");

export function formatLocalDate(d: Date): string {
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

export function formatLocalTime(d: Date): string {
  return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

export function formatLocalDateTime(d: Date): string {
  return `${formatLocalDate(d)} ${formatLocalTime(d)}`;
}

export function todayLocal(): string {
  return formatLocalDate(new Date());
}

/** Parses "YYYY-MM-DD" (ignores any time part) as a local date. Returns null if unreadable. */
export function parseLocalDate(text: string | undefined | null): Date | null {
  if (!text) return null;
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(text.trim());
  if (!m) return null;
  const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  return Number.isNaN(d.getTime()) ? null : d;
}

/**
 * Adds whole months to a "YYYY-MM-DD" date. Clamps to the end of the month,
 * so 2026-01-31 + 1 month = 2026-02-28.
 */
export function addMonths(dateText: string, months: number): string {
  const d = parseLocalDate(dateText);
  if (!d) return dateText;
  const targetMonth = d.getMonth() + months;
  const lastDay = new Date(d.getFullYear(), targetMonth + 1, 0).getDate();
  const result = new Date(d.getFullYear(), targetMonth, Math.min(d.getDate(), lastDay));
  return formatLocalDate(result);
}

/** Whole days from `from` to `to` (positive when `to` is later). Null if either is unreadable. */
export function daysBetween(from: string, to: string): number | null {
  const a = parseLocalDate(from);
  const b = parseLocalDate(to);
  if (!a || !b) return null;
  return Math.round((b.getTime() - a.getTime()) / 86_400_000);
}

// ---------------------------------------------------------------------------------------------
// Due-date styles (D15)
// ---------------------------------------------------------------------------------------------


/** Friday of the Monday–Sunday week the date falls in. */
function fridayOfWeek(d: Date): Date {
  const dow = (d.getDay() + 6) % 7; // Monday = 0 … Sunday = 6
  return new Date(d.getFullYear(), d.getMonth(), d.getDate() - dow + 4);
}

/**
 * Places a due date by style:
 *  - Exact day:     unchanged
 *  - End of week:   the Friday of that week (reminders go out that Monday)
 *  - End of month:  the last day of that month
 */
export function applyDueDateStyle(dateText: string, style: DueDateStyle): string {
  const d = parseLocalDate(dateText);
  if (!d || style === "Exact day") return dateText;
  if (style === "End of week") return formatLocalDate(fridayOfWeek(d));
  return formatLocalDate(new Date(d.getFullYear(), d.getMonth() + 1, 0));
}

/**
 * Moves an existing due date onto a style, always earlier or the same, never later,
 * so nothing becomes overdue during a switch (D15).
 *  - End of week:   the Friday on or before the date
 *  - End of month:  the date itself if it's already the last day, else the end of the month before
 */
export function roundDueDateEarlier(dateText: string, style: DueDateStyle): string {
  const d = parseLocalDate(dateText);
  if (!d || style === "Exact day") return dateText;
  if (style === "End of week") {
    const fri = fridayOfWeek(d);
    if (fri.getTime() > d.getTime()) fri.setDate(fri.getDate() - 7);
    return formatLocalDate(fri);
  }
  const lastDay = new Date(d.getFullYear(), d.getMonth() + 1, 0);
  if (lastDay.getDate() === d.getDate()) return dateText;
  return formatLocalDate(new Date(d.getFullYear(), d.getMonth(), 0));
}

/** Next due date after a calibration: cal date + interval, placed by the style. */
export function nextDueDate(calDate: string, intervalMonths: number, style: DueDateStyle): string {
  return applyDueDateStyle(addMonths(calDate, intervalMonths), style);
}

/**
 * Shows a YYYY-MM-DD date (or the date part of a timestamp) in the chosen format (Settings ›
 * Appearance). Anything that isn't a date comes back unchanged.
 */
export function formatDisplayDate(iso: string | undefined | null, format: import("../types/metrology").DateFormat): string {
  if (!iso) return "";
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso);
  if (!m) return iso;
  const [, y, mo, d] = m;
  switch (format) {
    case "12/18/2026":
      return `${mo}/${d}/${y}`;
    case "18/12/2026":
      return `${d}/${mo}/${y}`;
    case "Dec 18, 2026":
      return new Date(Number(y), Number(mo) - 1, Number(d)).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });
    default:
      return `${y}-${mo}-${d}`;
  }
}

/** A date as the data keeps it: YYYY-MM-DD. */
export const isIsoDate = (s: string | undefined | null): s is string => !!s && /^\d{4}-\d{2}-\d{2}$/.test(s);
