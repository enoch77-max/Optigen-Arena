import type { Generation } from "./local-store";
import { buildPrompts, normalizeName } from "./prescriptions";

// Unix seconds + one action code. Never repeat buyer names, notes or prompt text in a log.
export const ACTIVITY_LIMIT = 20;
export const ACTIVITY_LABELS = {
  d: "Marked done",
  r: "Reopened",
  p: "Marked paid",
  u: "Marked unpaid",
} as const;
export type ActivityEntry = [timestamp: number, action: keyof typeof ACTIVITY_LABELS];
export type RecordUpdate = { id: number; done?: boolean; paid?: boolean; note?: string; name?: string };
export type RecordReceipt = {
  baseRevision: number;
  revision: number;
  records: Array<{ id: number; name: string; done: boolean; paid: boolean; note: string; activity?: ActivityEntry[] }>;
};

/**
 * Rename a saved record and rebuild both prompts from its own date, invoice,
 * remark and eye values. Returns null when the name is empty or unchanged.
 */
export function renameRecord(item: Generation, rawName: string): Generation | null {
  const name = normalizeName(rawName);
  if (!name || name.length > 200 || name === item.name) return null;
  return {
    ...item,
    name,
    ...buildPrompts({ name, date: item.date, invoiceNumber: item.invoiceNumber, remark: item.remark, prescription: item.prescription }),
  };
}

export function readActivity(raw: unknown): ActivityEntry[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const entries = raw.slice(-ACTIVITY_LIMIT).filter((entry): entry is ActivityEntry =>
    Array.isArray(entry) && entry.length === 2 && Number.isSafeInteger(entry[0]) &&
    entry[0] >= 0 && entry[0] <= 8640000000000 && typeof entry[1] === "string" && Object.hasOwn(ACTIVITY_LABELS, entry[1]),
  );
  return entries.length ? entries : undefined;
}

/**
 * Apply absolute state changes; replays, note edits and renames must not add
 * duplicate log entries. A name change rebuilds both prompts.
 */
export function applyRecordUpdate(item: Generation, patch: Omit<RecordUpdate, "id">, timestamp: number): Generation {
  const events: ActivityEntry[] = [];
  if (patch.done !== undefined && patch.done !== (item.done === true)) events.push([timestamp, patch.done ? "d" : "r"]);
  if (patch.paid !== undefined && patch.paid !== (item.paid === true)) events.push([timestamp, patch.paid ? "p" : "u"]);
  const renamed = patch.name !== undefined ? renameRecord(item, patch.name) : null;
  const noteChanged = patch.note !== undefined && patch.note !== (item.note ?? "");
  if (!events.length && !renamed && !noteChanged) return item;
  const next = renamed ?? { ...item };
  if (patch.done !== undefined) next.done = patch.done;
  if (patch.paid !== undefined) next.paid = patch.paid;
  if (noteChanged) next.note = patch.note;
  if (events.length) next.activity = [...(next.activity ?? []), ...events].slice(-ACTIVITY_LIMIT);
  return next;
}
