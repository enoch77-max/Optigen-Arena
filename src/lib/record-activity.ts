import type { Generation } from "./local-store";
import { buildPrompts, isValidDate, normalizeName } from "./prescriptions";

// Unix seconds + one action code. Never repeat buyer names, notes or prompt text in a log.
export const ACTIVITY_LIMIT = 20;
export const ACTIVITY_LABELS = {
  d: "Marked done",
  r: "Reopened",
  p: "Marked paid",
  u: "Marked unpaid",
  a: "Archived",
  t: "Restored from archive",
  g: "AI prompt used",
  x: "AI prompt use cleared",
} as const;
export type ActivityEntry = [timestamp: number, action: keyof typeof ACTIVITY_LABELS];
export type RecordUpdate = { id: number; done?: boolean; paid?: boolean; aiGenerated?: boolean; archived?: boolean; note?: string; name?: string; date?: string };
export type RecordReceipt = {
  baseRevision: number;
  revision: number;
  records: Array<{ id: number; name: string; date: string; done: boolean; paid: boolean; aiGenerated: boolean; archived: boolean; archivedAt: string; note: string; activity?: ActivityEntry[] }>;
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

/**
 * Update a saved record's invoice/prompt date and rebuild both prompts from its own
 * name, invoice, remark and eye values. Returns null when the date is invalid or unchanged.
 */
export function updateRecordDate(item: Generation, rawDate: string): Generation | null {
  const date = rawDate.trim();
  if (!isValidDate(date) || date === item.date) return null;
  return {
    ...item,
    date,
    ...buildPrompts({ name: item.name, date, invoiceNumber: item.invoiceNumber, remark: item.remark, prescription: item.prescription }),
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
 * Apply absolute state changes; replays, note edits, renames and date updates must not
 * add duplicate log entries. Name or date changes rebuild both prompts.
 */
export function applyRecordUpdate(item: Generation, patch: Omit<RecordUpdate, "id">, timestamp: number): Generation {
  const wasDone = item.done === true;
  const wasAiGenerated = item.aiGenerated === true;
  const isDone = patch.done ?? wasDone;
  // `aiGenerated` is only the DIRECT flag: the user clicked the AI button (or used
  // "Mark AI used"). Done merely *displays* AI-used while it lasts; it never stores
  // the flag, so reopening a record that was never directly AI-marked goes back to
  // unselected. The flag can only change while the record is not Done.
  const aiPatch = isDone ? undefined : patch.aiGenerated;
  const isAiGenerated = aiPatch ?? wasAiGenerated;
  const events: ActivityEntry[] = [];
  if (isDone !== wasDone) events.push([timestamp, isDone ? "d" : "r"]);
  if (patch.paid !== undefined && patch.paid !== (item.paid === true)) events.push([timestamp, patch.paid ? "p" : "u"]);
  if (aiPatch !== undefined && aiPatch !== wasAiGenerated) events.push([timestamp, aiPatch ? "g" : "x"]);
  if (patch.archived !== undefined && patch.archived !== (item.archived === true)) events.push([timestamp, patch.archived ? "a" : "t"]);
  const renamed = patch.name !== undefined ? renameRecord(item, patch.name) : null;
  const afterName = renamed ?? item;
  const redated = patch.date !== undefined ? updateRecordDate(afterName, patch.date) : null;
  const rebuilt = redated ?? renamed;
  const noteChanged = patch.note !== undefined && patch.note !== (item.note ?? "");
  if (!events.length && !rebuilt && !noteChanged) return item;
  const next = rebuilt ?? { ...item };
  next.done = isDone;
  if (aiPatch !== undefined) next.aiGenerated = isAiGenerated;
  if (patch.paid !== undefined) next.paid = patch.paid;
  if (patch.archived !== undefined && patch.archived !== (item.archived === true)) {
    next.archived = patch.archived;
    next.archivedAt = patch.archived ? new Date(timestamp * 1000).toISOString() : "";
  }
  if (noteChanged) next.note = patch.note;
  if (events.length) next.activity = [...(next.activity ?? []), ...events].slice(-ACTIVITY_LIMIT);
  return next;
}
