import type { BatchGroup } from "./batch-groups";
import type { Generation } from "./local-store";
import type { SearchHit } from "./search";
import { normalizeTagList, tagKey, type TagDefinition } from "./tags";

export type WithinBatchOrder = "generation" | "tags";
export type GenerationGroup = BatchGroup & { kind: "batch" | "single" | "manual" };
export type HistoryGroup = { batch: GenerationGroup; hits: SearchHit[] };
export type TagGenerationGroup = { batch: GenerationGroup; hits: SearchHit[] };
export type GlobalTagGroup = { key: string; tags: string[]; hits: SearchHit[]; batches: TagGenerationGroup[] };
export type VisibleGlobalTagGroup = GlobalTagGroup & { batches: TagGenerationGroup[] };
export type HistoryDisplayRow =
  | { kind: "batch"; key: string; group: HistoryGroup }
  | { kind: "global-tag"; key: string; group: VisibleGlobalTagGroup }
  | { kind: "tag-batch"; key: string; tagKey: string; group: TagGenerationGroup; tags: string[] }
  | { kind: "record"; key: string; hit: SearchHit; activeTagKeys?: string[] };

const compareLabels = new Intl.Collator("en", { sensitivity: "base", numeric: true }).compare;
const timestamp = (value: string) => Date.parse(value) || 0;
const compareTags = (a: string, b: string) => compareLabels(tagKey(a), tagKey(b)) ||
  (tagKey(a) < tagKey(b) ? -1 : tagKey(a) > tagKey(b) ? 1 : 0);

/** Names/tags/invoice dates never determine membership. Legacy records without an identity stay separate. */
export function generationGroupId(item: Pick<Generation, "id" | "batchId" | "requestId">): string {
  if (item.batchId) return JSON.stringify(["batch", item.batchId]);
  if (item.requestId) return JSON.stringify(["request", item.requestId]);
  return JSON.stringify(["single", item.id]);
}

/** Every invoice belongs to exactly one group, including individually generated invoices. */
export function collectGenerationGroups(history: readonly Generation[]): GenerationGroup[] {
  const groups = new Map<string, GenerationGroup & { newestId: number }>();
  for (const item of history) {
    const id = generationGroupId(item);
    let group = groups.get(id);
    const createdAt = item.batchCreatedAt || item.createdAt;
    if (!group) {
      group = {
        id, createdAt, records: [], newestId: item.id,
        kind: item.batchId?.startsWith("manual:") ? "manual" : item.batchId && item.batchSize !== 1 ? "batch" : "single",
        recovered: item.batchId?.startsWith("legacy-") ?? false,
      };
      groups.set(id, group);
    }
    group.records.push(item);
    group.newestId = Math.max(group.newestId, item.id);
    if (timestamp(createdAt) && (!timestamp(group.createdAt) || timestamp(createdAt) < timestamp(group.createdAt))) {
      group.createdAt = createdAt;
    }
    if (group.kind !== "manual" && (group.records.length > 1 || (item.batchSize ?? 0) > 1)) group.kind = "batch";
  }
  return [...groups.values()]
    .sort((a, b) => timestamp(b.createdAt) - timestamp(a.createdAt) || b.newestId - a.newestId)
    .map(({ newestId: _newestId, ...group }) => ({
      ...group,
      records: group.records.sort((a, b) =>
        (a.batchPosition ?? Number.MAX_SAFE_INTEGER) - (b.batchPosition ?? Number.MAX_SAFE_INTEGER) ||
        a.invoiceNumber - b.invoiceNumber || a.id - b.id),
    }));
}

/** Group the search hits, not the source rows, so status/date/tag filters and highlights still compose. */
export function groupHistoryHits(
  batches: readonly GenerationGroup[],
  hits: readonly SearchHit[],
): HistoryGroup[] {
  const byId = new Map(hits.map((hit) => [hit.item.id, hit]));
  const result: HistoryGroup[] = [];
  for (const batch of batches) {
    const members = batch.records.flatMap((item) => {
      const hit = byId.get(item.id);
      return hit ? [hit] : [];
    });
    if (!members.length) continue;
    result.push({ batch, hits: members });
  }
  return result;
}

/**
 * Tags are the primary/global sort here: all Driver invoices come first, then all Jubair,
 * etc., regardless of the generation date. A multi-tag invoice is intentionally present in
 * each matching tag group; its data and invoice ID are never duplicated or modified.
 * Generation groups remain visible as smaller boundaries inside each tag.
 */
export function groupHistoryByTag(
  batches: readonly GenerationGroup[],
  hits: readonly SearchHit[],
  library: readonly TagDefinition[] = [],
  onlyTagKey: string = "",
): GlobalTagGroup[] {
  const byId = new Map(hits.map((hit) => [hit.item.id, hit]));
  const labels = new Map(library.map(({ name }) => [tagKey(name), name]));
  const groups = new Map<string, { tags: string[]; hits: SearchHit[]; batches: Map<string, TagGenerationGroup> }>();

  for (const batch of batches) {
    for (const item of batch.records) {
      const hit = byId.get(item.id);
      if (!hit) continue;
      let tags = normalizeTagList(item.tags).sort(compareTags);
      if (onlyTagKey) {
        tags = tags.filter((tag) => tagKey(tag) === onlyTagKey);
        if (!tags.length) continue;
      } else if (!tags.length) tags.push("");
      for (const tag of tags) {
        const key = tag ? tagKey(tag) : "";
        const label = tag ? labels.get(key) ?? tag : "";
        let section = groups.get(key);
        if (!section) {
          section = { tags: label ? [label] : [], hits: [], batches: new Map() };
          groups.set(key, section);
        }
        section.hits.push(hit);
        let batchGroup = section.batches.get(batch.id);
        if (!batchGroup) {
          batchGroup = { batch, hits: [] };
          section.batches.set(batch.id, batchGroup);
        }
        batchGroup.hits.push(hit);
      }
    }
  }

  return [...groups.entries()].sort(([keyA, a], [keyB, b]) => {
    if (!keyA || !keyB) return keyA === keyB ? 0 : keyA ? -1 : 1;
    return compareTags(a.tags[0], b.tags[0]);
  }).map(([key, group]) => ({
    key,
    tags: group.tags,
    hits: group.hits,
    batches: [...group.batches.values()],
  }));
}

/** Pagination ends at a batch boundary, never halfway through a generation. */
export function takeHistoryGroupPage(groups: readonly HistoryGroup[], recordLimit: number): HistoryGroup[] {
  const page: HistoryGroup[] = [];
  let count = 0;
  for (const group of groups) {
    if (count >= Math.max(1, recordLimit)) break;
    page.push(group);
    count += group.hits.length;
  }
  return page;
}

/** Tag sections stay globally contiguous; pagination adds complete generation subgroups. */
export function takeGlobalTagPage(groups: readonly GlobalTagGroup[], recordLimit: number): VisibleGlobalTagGroup[] {
  const page: VisibleGlobalTagGroup[] = [];
  const visibleIds = new Set<number>();
  const limit = Math.max(1, recordLimit);
  for (const group of groups) {
    const batches: TagGenerationGroup[] = [];
    let shouldStop = false;
    for (const batch of group.batches) {
      if (visibleIds.size >= limit) { shouldStop = true; break; }
      batches.push(batch);
      batch.hits.forEach(({ item }) => visibleIds.add(item.id));
    }
    if (batches.length) page.push({ ...group, batches });
    if (shouldStop || visibleIds.size >= limit) break;
  }
  return page;
}

export function historyGroupRows(groups: readonly HistoryGroup[]): HistoryDisplayRow[] {
  return groups.flatMap((group): HistoryDisplayRow[] => [
    { kind: "batch", key: group.batch.id, group },
    ...group.hits.map((hit): HistoryDisplayRow => ({ kind: "record", key: `record:${hit.item.id}`, hit })),
  ]);
}

export function globalTagRows(groups: readonly VisibleGlobalTagGroup[]): HistoryDisplayRow[] {
  return groups.flatMap((tagGroup): HistoryDisplayRow[] => [
    { kind: "global-tag", key: tagGroup.key || "untagged", group: tagGroup },
    ...tagGroup.batches.flatMap((batchGroup): HistoryDisplayRow[] => [
      { kind: "tag-batch", key: `${tagGroup.key || "untagged"}:${batchGroup.batch.id}`, tagKey: tagGroup.tags[0] ?? "", tags: tagGroup.tags, group: batchGroup },
      ...batchGroup.hits.map((hit): HistoryDisplayRow => ({
        kind: "record", key: `record:${tagGroup.key || "untagged"}:${hit.item.id}`, hit,
        activeTagKeys: tagGroup.key ? [tagGroup.key] : [],
      })),
    ]),
  ]);
}

export function generationGroupTitle(group: GenerationGroup): string {
  return group.kind === "manual" ? "Saved group" : group.kind === "single" ? "Single generation" : "Generated together";
}

export function groupInvoiceLabel(group: GenerationGroup): string {
  if (!group.records.length) return "";
  const first = group.records[0].invoiceNumber;
  const last = group.records[group.records.length - 1].invoiceNumber;
  return first === last ? `#${first}` : `#${first} - #${last}`;
}