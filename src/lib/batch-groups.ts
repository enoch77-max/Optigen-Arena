import type { Generation } from "./local-store";

export type BatchGroup = {
  id: string;
  createdAt: string;
  records: Generation[];
  recovered: boolean;
};

/**
 * Older versions stored a shared requestId but no batch metadata. Recover those
 * groups without guessing from invoice numbers. Very old batches without a
 * requestId can be recovered when records share the exact creation timestamp,
 * invoice date and remark, and have consecutive invoice/record IDs.
 */
export function recoverLegacyBatches(records: Generation[]): Generation[] {
  const byRequest = new Map<string, Generation[]>();
  const byTimestamp = new Map<string, Generation[]>();
  for (const item of records) {
    if (item.batchId) continue;
    if (item.requestId) {
      const group = byRequest.get(item.requestId) ?? [];
      group.push(item);
      byRequest.set(item.requestId, group);
    } else if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(item.createdAt) && Number.isFinite(Date.parse(item.createdAt))) {
      const key = JSON.stringify([item.createdAt, item.date, item.remark]);
      const group = byTimestamp.get(key) ?? [];
      group.push(item);
      byTimestamp.set(key, group);
    }
  }
  const assignments = new Map<number, { batchId: string; batchPosition: number; batchSize: number; batchCreatedAt: string }>();
  const assign = (group: Generation[], batchId: string) => {
    if (group.length < 2) return;
    const ordered = [...group].sort((a, b) => a.invoiceNumber - b.invoiceNumber || a.id - b.id);
    for (let i = 0; i < ordered.length; i++) assignments.set(ordered[i].id, {
      batchId, batchPosition: i, batchSize: ordered.length, batchCreatedAt: ordered[0].createdAt,
    });
  };
  for (const [requestId, group] of byRequest) assign(group, `legacy-request:${requestId}`);
  for (const group of byTimestamp.values()) {
    const ordered = [...group].sort((a, b) => a.invoiceNumber - b.invoiceNumber || a.id - b.id);
    let run: Generation[] = [];
    const finish = () => {
      // Earlier batch generation was limited to 50 names. Never infer one enormous
      // batch from a bulk-imported backup that happens to reuse the same timestamp.
      if (run.length >= 2 && run.length <= 50 && new Set(run.map((item) => item.name)).size === run.length) {
        assign(run, `legacy-time:${run[0].createdAt}:${run[0].id}`);
      }
      run = [];
    };
    for (const item of ordered) {
      const previous = run[run.length - 1];
      if (previous && (item.invoiceNumber !== previous.invoiceNumber + 1 || item.id !== previous.id + 1)) finish();
      run.push(item);
    }
    finish();
  }
  if (!assignments.size) return records;
  return records.map((item) => assignments.has(item.id) ? { ...item, ...assignments.get(item.id)! } : item);
}

/** Most recent batches first; names inside each batch stay in their original generation order. */
export function collectBatches(history: readonly Generation[]): BatchGroup[] {
  const groups = new Map<string, BatchGroup>();
  for (const item of history) {
    if (!item.batchId) continue;
    let group = groups.get(item.batchId);
    if (!group) {
      group = { id: item.batchId, createdAt: item.batchCreatedAt || item.createdAt, records: [], recovered: item.batchId.startsWith("legacy-") };
      groups.set(item.batchId, group);
    }
    group.records.push(item);
  }
  return [...groups.values()].map((group) => ({ ...group, records: group.records.sort((a, b) =>
    (a.batchPosition ?? Number.MAX_SAFE_INTEGER) - (b.batchPosition ?? Number.MAX_SAFE_INTEGER) || a.invoiceNumber - b.invoiceNumber || a.id - b.id,
  ) })).sort((a, b) => {
    const timeA = Date.parse(a.createdAt) || 0;
    const timeB = Date.parse(b.createdAt) || 0;
    return timeB - timeA || Math.max(...b.records.map((item) => item.id)) - Math.max(...a.records.map((item) => item.id));
  });
}

/** Assign an explicit batch to previously ungrouped records, preserving all other data. */
export function assignBatch(history: readonly Generation[], ids: readonly number[], batchId: string, createdAt: string): Generation[] {
  const unique = new Set(ids);
  const selected = history.filter((item) => unique.has(item.id));
  if (!batchId || !unique.size || selected.length !== unique.size) throw new Error("Some selected records no longer exist. Refresh and try again.");
  if (selected.some((item) => item.batchId)) throw new Error("Some selected records already belong to a batch. Select only ungrouped records.");
  const ordered = [...selected].sort((a, b) => a.invoiceNumber - b.invoiceNumber || a.id - b.id);
  const positions = new Map(ordered.map((item, index) => [item.id, index]));
  return history.map((item) => positions.has(item.id) ? {
    ...item, batchId, batchPosition: positions.get(item.id)!, batchSize: ordered.length, batchCreatedAt: createdAt,
  } : item);
}

const batchDateFormatter = new Intl.DateTimeFormat("en-GB", { day: "2-digit", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" });

export function batchLabel(group: BatchGroup): string {
  const first = group.records[0];
  const last = group.records[group.records.length - 1];
  const date = new Date(group.createdAt);
  const formatted = Number.isFinite(date.getTime())
    ? batchDateFormatter.format(date)
    : "Date unavailable";
  const invoices = first.invoiceNumber === last.invoiceNumber ? `#${first.invoiceNumber}` : `#${first.invoiceNumber}–${last.invoiceNumber}`;
  return `${formatted} · ${invoices} · ${group.records.length} ${group.records.length === 1 ? "name" : "names"}${group.recovered ? " · recovered" : ""}`;
}
