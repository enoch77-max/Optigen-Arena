import type { Generation } from "./local-store";
import { isValidDate } from "./prescriptions";

export type HistoryDateRange = { field: "added" | "invoice"; from: string; to: string };
export const ALL_HISTORY_DATES: HistoryDateRange = { field: "added", from: "", to: "" };

export function localDay(date: Date): string {
  if (!Number.isFinite(date.getTime())) return "";
  return `${String(date.getFullYear()).padStart(4, "0")}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
}

export function addedDay(createdAt: string): string {
  // Date-only legacy values are calendar dates, not UTC midnight instants.
  const prefix = createdAt?.slice(0, 10);
  if (!prefix || !isValidDate(prefix)) return "";
  if (createdAt.length === 10) return prefix;
  return localDay(new Date(createdAt));
}

const dayFormatter = new Intl.DateTimeFormat("en-GB", { day: "2-digit", month: "short", year: "numeric" });
const timeFormatter = new Intl.DateTimeFormat("en-GB", { day: "2-digit", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" });

export function shortDay(day: string): string {
  if (!isValidDate(day)) return "Unknown date";
  const [year, month, date] = day.split("-").map(Number);
  return dayFormatter.format(new Date(year, month - 1, date, 12));
}

export function localTimestamp(value: string | number): string {
  if (typeof value === "string" && isValidDate(value)) return shortDay(value);
  const date = new Date(value);
  return value !== "" && Number.isFinite(date.getTime()) ? timeFormatter.format(date) : "Time unavailable";
}

export function inDateRange(item: Generation, range: HistoryDateRange): boolean {
  if (!range.from && !range.to) return true;
  const day = range.field === "added" ? addedDay(item.createdAt) : item.date;
  return Boolean(day) && (!range.from || day >= range.from) && (!range.to || day <= range.to);
}

export function quickDays(days: number, endOffset = 0, today = new Date()) {
  // Use local calendar arithmetic, not 24h millisecond offsets (DST-safe).
  const end = new Date(today.getFullYear(), today.getMonth(), today.getDate() - endOffset, 12);
  const start = new Date(end.getFullYear(), end.getMonth(), end.getDate() - days + 1, 12);
  return { from: localDay(start), to: localDay(end) };
}
