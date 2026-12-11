import {
  planGenerationFromRows,
  type Generation,
  type QueueEntry,
  type Settings,
  type WorkspaceData,
} from "./local-store";
import { canonicalTags, extendTagLibrary } from "./tags";

/** Validated by workspace-api before it reaches either storage implementation. */
export type GenerationRequest = {
  names: string[];
  date: string;
  remark: string;
  tagsByName: string[][];
  requestId: string;
  batchId?: string;
};

export type GenerationResult = {
  generations: Generation[]; // newest invoice first, matching WorkspaceData.history
  generation: Generation;
  settings: Settings;
  replayed: boolean;
};

/** Small enough to apply without fetching any unrelated queue or history rows. */
export type GenerationReceipt = {
  baseRevision: number;
  revision: number;
  consumedQueueIds: number[];
  replayed: boolean;
};

export type GenerationStoreResult = GenerationResult & { receipt: GenerationReceipt };
export type GenerationApiResult = GenerationResult & { receipt?: GenerationReceipt };

export type GenerationPlan = GenerationResult & { consumedQueueIds: number[] };

/**
 * Plans from just the header settings/order and the queue rows being consumed.
 * No existing history row is needed: the next ID comes from historyOrder in the header.
 */
export function planRequestedGeneration(
  settings: Settings,
  queue: QueueEntry[],
  nextHistoryId: number,
  request: GenerationRequest,
): GenerationPlan | null {
  const library = extendTagLibrary(settings.tagLibrary, request.tagsByName.flat());
  const inputs = request.names.map((name, index) => ({
    name,
    date: request.date,
    remark: request.remark,
    tags: canonicalTags(request.tagsByName[index], library),
  }));
  const plan = planGenerationFromRows(settings, queue, nextHistoryId, inputs, request.batchId);
  if (!plan) return null;
  const ascending = plan.generations.map((item) => request.requestId ? { ...item, requestId: request.requestId } : item);
  const generations = ascending.slice().reverse();
  return {
    generations,
    generation: generations[0],
    settings: {
      ...settings,
      date: request.date,
      remark: request.remark,
      nextInvoice: plan.nextInvoice,
      ...(library.length ? { tagLibrary: library } : {}),
    },
    consumedQueueIds: queue.slice(0, plan.used).map((entry) => entry.id),
    replayed: false,
  };
}

/** Full-snapshot fallback used by PostgreSQL and legacy D1 snapshots. */
export function applyRequestedGeneration(
  current: WorkspaceData,
  request: GenerationRequest,
  nextHistoryId: number,
): { data: WorkspaceData; result: GenerationResult } {
  const duplicate = request.requestId
    ? current.history.filter((item) => item.requestId === request.requestId)
    : [];
  if (duplicate.length) {
    const generations = duplicate.slice().sort((a, b) => b.invoiceNumber - a.invoiceNumber);
    return {
      data: current,
      result: { generations, generation: generations[0], settings: current.settings, replayed: true },
    };
  }
  const planned = planRequestedGeneration(current.settings, current.queue, nextHistoryId, request);
  if (!planned) throw new Error("Not enough eye values for every name, or the invoice limit was reached.");
  const data: WorkspaceData = {
    ...current,
    settings: planned.settings,
    queue: current.queue.slice(request.names.length),
    history: [...planned.generations, ...current.history],
  };
  return {
    data,
    result: {
      generations: planned.generations,
      generation: planned.generation,
      settings: planned.settings,
      replayed: false,
    },
  };
}

/** A receipt is safe only against the exact snapshot and queue prefix it was based on. */
export function canApplyGenerationReceipt(
  current: WorkspaceData,
  currentRevision: number,
  receipt: GenerationReceipt,
): boolean {
  if (receipt.baseRevision !== currentRevision) return false;
  return receipt.consumedQueueIds.every((id, index) => current.queue[index]?.id === id);
}

/** Applies new rows in place; replayed responses are de-duplicated by record ID. */
export function applyGenerationReceipt(current: WorkspaceData, response: GenerationApiResult, currentRevision: number): WorkspaceData {
  const receipt = response.receipt;
  if (!receipt || !canApplyGenerationReceipt(current, currentRevision, receipt)) {
    throw new Error("The generation receipt does not match this workspace. Refresh and try again.");
  }
  const present = new Set(current.history.map((item) => item.id));
  const fresh = response.generations.filter((item) => !present.has(item.id));
  // Replaying a request this workspace already applied must be a no-op: re-prepending those
  // rows would push an older invoice in front of a newer one.
  if (!fresh.length && !receipt.consumedQueueIds.length) return current;
  // Only the rows actually added here may be replaced; a row that was already present
  // (a duplicate delivery) must never be filtered out of history.
  const freshIds = new Set(fresh.map((item) => item.id));
  const consumed = new Set(receipt.consumedQueueIds);
  return {
    ...current,
    settings: response.settings,
    queue: consumed.size ? current.queue.filter((entry) => !consumed.has(entry.id)) : current.queue,
    history: [...fresh, ...current.history.filter((item) => !freshIds.has(item.id))],
  };
}
