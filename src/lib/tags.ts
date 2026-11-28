import type { CSSProperties } from "react";
import { MAX_BATCH, normalizeName } from "./prescriptions";

export const MAX_TAGS_PER_RECORD = 8;
export const MAX_TAG_LENGTH = 24;
export const MAX_TAG_LIBRARY = 300;
export const MAX_RECORDS_PER_TAG_UPDATE = 200;

export type TagDefinition = { name: string; hue: number };
export type TagChange = { add: string[]; remove: string[] };
export type TagUpdate = { id: number } & TagChange;
export type TagReceipt = {
  baseRevision: number;
  revision: number;
  library: TagDefinition[];
  records: Array<{ id: number; tags: string[] }>;
};
export type BuyerTags = { name: string; tags: string[] };
export type TagDraft = { single: string[]; batch: string[]; buyers: BuyerTags[] };
export const EMPTY_TAG_DRAFT: TagDraft = { single: [], batch: [], buyers: [] };

type Tagged = { id: number; tags?: string[] };
const hues = [218, 330, 158, 36, 267, 191, 7, 84, 291, 53, 133, 242, 18, 175, 315, 105];

function cleanTag(value: string): string {
  return value.normalize("NFC").replace(/[\u0000-\u001f\u007f-\u009f]/g, " ").replace(/\s+/g, " ").trim().replace(/^#+\s*/, "");
}

export function normalizeTag(value: string): string {
  return [...cleanTag(value)].slice(0, MAX_TAG_LENGTH).join("").trim();
}

export const tagKey = (tag: string) => normalizeTag(tag).toLowerCase();

/** Backup/cache normalization is forgiving, but never turns numbers or objects into labels. */
export function normalizeTagList(values: unknown, limit = MAX_TAGS_PER_RECORD): string[] {
  if (!Array.isArray(values)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of values) {
    if (typeof raw !== "string") continue;
    const name = normalizeTag(raw);
    const key = name.toLowerCase();
    if (!name || seen.has(key)) continue;
    if (out.length >= limit) break;
    seen.add(key);
    out.push(name);
  }
  return out;
}

/** Writes fail explicitly rather than dropping labels the user tried to assign. */
export function readTagList(values: unknown, limit = MAX_TAGS_PER_RECORD): string[] {
  if (values === undefined) return [];
  if (!Array.isArray(values) || values.length > MAX_TAG_LIBRARY || values.some((raw) => {
    if (typeof raw !== "string") return true;
    const name = cleanTag(raw);
    return !name || [...name].length > MAX_TAG_LENGTH;
  })) throw new Error(`Tag names must be 1–${MAX_TAG_LENGTH} characters.`);
  const labels = normalizeTagList(values, Infinity);
  if (labels.length > limit) throw new Error(`Choose up to ${limit} tags.`);
  return labels;
}

function tagHue(tag: string): number {
  let hash = 2166136261;
  for (const char of tagKey(tag)) hash = Math.imul(hash ^ char.codePointAt(0)!, 16777619);
  return (hash >>> 0) % 360;
}

export function tagStyle(tag: string, hue?: number): CSSProperties {
  const h = hue ?? tagHue(tag);
  return { backgroundColor: `hsl(${h} 76% 89%)`, color: `hsl(${h} 62% 24%)` };
}

export function normalizeTagLibrary(value: unknown): TagDefinition[] {
  if (!Array.isArray(value)) return [];
  const entries: TagDefinition[] = [];
  const seen = new Set<string>();
  for (const item of value) {
    if (!item || typeof item.name !== "string") continue;
    const name = normalizeTag(item.name);
    const key = tagKey(name);
    if (!name || seen.has(key)) continue;
    seen.add(key);
    const hue = Number.isInteger(item.hue) && item.hue >= 0 && item.hue < 360 ? item.hue as number : tagHue(name);
    entries.push({ name, hue });
    if (entries.length >= MAX_TAG_LIBRARY) break;
  }
  return entries;
}

/** Give a tag an adjacent-free palette color and keep it even after its last invoice is untagged. */
export function extendTagLibrary(library: readonly TagDefinition[] | undefined, labels: readonly string[]): TagDefinition[] {
  const next = [...(library ?? [])];
  const seen = new Set(next.map((entry) => tagKey(entry.name)));
  const used = new Set(next.map((entry) => entry.hue));
  for (const name of normalizeTagList(labels, Infinity)) {
    const key = tagKey(name);
    if (seen.has(key)) continue;
    if (next.length >= MAX_TAG_LIBRARY) throw new Error(`The workspace can store up to ${MAX_TAG_LIBRARY} reusable tags.`);
    let hue = hues.find((n) => !used.has(n)) ?? tagHue(name);
    while (used.has(hue)) hue = (hue + 1) % 360;
    next.push({ name, hue });
    seen.add(key);
    used.add(hue);
  }
  return next;
}

export function canonicalTags(labels: readonly string[], library: readonly TagDefinition[]): string[] {
  const names = new Map(library.map((item) => [tagKey(item.name), item.name]));
  return labels.map((tag) => names.get(tagKey(tag)) ?? tag);
}

/** Merges are case-insensitive and idempotent; removal wins within the same action. */
export function mergeTags(current: readonly string[], add: readonly string[], remove: readonly string[]): string[] {
  const removed = new Set(remove.map(tagKey));
  const next = normalizeTagList([...current, ...add], Infinity).filter((name) => !removed.has(tagKey(name)));
  if (next.length > MAX_TAGS_PER_RECORD) throw new Error(`An invoice can have up to ${MAX_TAGS_PER_RECORD} tags. Remove a tag first.`);
  return next;
}

export function diffTags(before: readonly string[], after: readonly string[]): TagChange {
  const beforeKeys = new Set(before.map(tagKey));
  const afterKeys = new Set(after.map(tagKey));
  return { add: after.filter((tag) => !beforeKeys.has(tagKey(tag))), remove: before.filter((tag) => !afterKeys.has(tagKey(tag))) };
}

export function applyTagUpdates<T extends Tagged>(history: T[], updates: ReadonlyMap<number, TagChange>, library: readonly TagDefinition[] = []): T[] {
  const canonical = new Map(library.map((entry) => [tagKey(entry.name), entry.name]));
  return history.map((item) => {
    const change = updates.get(item.id);
    if (!change) return item;
    const before = item.tags ?? [];
    const tags = mergeTags(before, change.add.map((tag) => canonical.get(tagKey(tag)) ?? tag), change.remove);
    if (tags.length === before.length && tags.every((tag, i) => tag === before[i])) return item;
    return { ...item, tags };
  });
}

/** Reusable labels plus legacy labels already attached to records. */
export function tagSuggestions(records: readonly { tags?: string[] }[], library: readonly TagDefinition[] = []): string[] {
  const used = new Map<string, { name: string; count: number }>();
  for (const { tags } of records) for (const name of tags ?? []) {
    const key = tagKey(name);
    const old = used.get(key);
    used.set(key, { name: old?.name ?? name, count: (old?.count ?? 0) + 1 });
  }
  for (const { name } of library) used.set(tagKey(name), { name, count: used.get(tagKey(name))?.count ?? 0 });
  return [...used.values()].sort((a, b) => b.count - a.count || a.name.localeCompare(b.name)).map(({ name }) => name);
}

export function normalizeBuyerTags(raw: unknown): BuyerTags[] {
  if (!Array.isArray(raw)) return [];
  const byName = new Map<string, BuyerTags>();
  for (const item of raw.slice(0, MAX_BATCH)) {
    if (!item || typeof item.name !== "string") continue;
    const name = normalizeName(item.name);
    if (!name || name.length > 200) continue;
    const tags = normalizeTagList(item.tags);
    if (tags.length) byName.set(name, { name, tags });
  }
  return [...byName.values()];
}

export function normalizeTagDraft(raw: unknown): TagDraft {
  if (!raw || typeof raw !== "object") return EMPTY_TAG_DRAFT;
  const input = raw as Partial<TagDraft>;
  const draft = { single: normalizeTagList(input.single), batch: normalizeTagList(input.batch), buyers: normalizeBuyerTags(input.buyers) };
  return draft.single.length || draft.batch.length || draft.buyers.length ? draft : EMPTY_TAG_DRAFT;
}

export function tagsForBuyer(common: readonly string[], buyerTags: readonly BuyerTags[], name: string): string[] {
  return mergeTags(common, buyerTags.find((item) => item.name === name)?.tags ?? [], []);
}
