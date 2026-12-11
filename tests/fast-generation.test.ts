import assert from "node:assert/strict";
import test from "node:test";
import type { SavedWorkspace, WorkspaceStore } from "../src/db/workspace-store";
import { MAX_SHARED_IMPORT_DRAFT, sharedDraftPatch } from "../src/lib/drafts";
import {
  applyGenerationReceipt,
  applyRequestedGeneration,
  canApplyGenerationReceipt,
  type GenerationApiResult,
  type GenerationRequest,
} from "../src/lib/generation";
import {
  createDefaultWorkspace,
  nextEntryId,
  normalizeWorkspaceDraftPatch,
  planGeneration,
  planGenerationFromRows,
  type WorkspaceData,
} from "../src/lib/local-store";
import { withBackoff } from "../src/lib/retry";
import { workspaceApi } from "../src/lib/workspace-api";

function memoryStore() {
  const records = new Map<string, SavedWorkspace>();
  let reads = 0;
  const store: WorkspaceStore = {
    kind: "d1",
    peek: async (key) => records.get(key)?.revision ?? null,
    read: async (key) => {
      reads += 1;
      return records.has(key) ? structuredClone(records.get(key)!) : null;
    },
    insert: async (key, data) => {
      if (records.has(key)) return false;
      records.set(key, { data: structuredClone(data), revision: 1, updatedAt: new Date().toISOString() });
      return true;
    },
    update: async (key, revision, data) => {
      if (records.get(key)?.revision !== revision) return false;
      records.set(key, { data: structuredClone(data), revision: revision + 1, updatedAt: new Date().toISOString() });
      return true;
    },
  };
  return { store, records, reads: () => reads };
}

async function call(store: WorkspaceStore, path: string, method = "GET", body?: unknown) {
  const response = await workspaceApi(new Request(`https://example.test${path}`, {
    method,
    headers: { "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  }), store);
  return { status: response.status, data: await response.json() as Record<string, any> };
}

function installFastPaths(store: WorkspaceStore, records: Map<string, SavedWorkspace>) {
  store.generateRecords = async (key, request: GenerationRequest) => {
    const current = records.get(key);
    if (!current) return false;
    const { data, result } = applyRequestedGeneration(current.data, request, nextEntryId(current.data.history));
    if (!result.replayed) {
      records.set(key, { data: structuredClone(data), revision: current.revision + 1, updatedAt: new Date().toISOString() });
    }
    return {
      ...result,
      receipt: {
        baseRevision: current.revision,
        revision: current.revision + (result.replayed ? 0 : 1),
        consumedQueueIds: result.replayed ? [] : current.data.queue.slice(0, request.names.length).map((entry) => entry.id),
        replayed: result.replayed,
      },
    };
  };
  store.patchDrafts = async (key, patch) => {
    const current = records.get(key);
    if (!current) return false;
    records.set(key, {
      ...current,
      revision: current.revision + 1,
      data: {
        ...current.data,
        drafts: { singleName: "", batchText: "", importText: "", ...current.data.drafts, ...patch },
      },
    });
    return { baseRevision: current.revision, revision: current.revision + 1 };
  };
}

test("row planning is identical to full-workspace planning", () => {
  const workspace = createDefaultWorkspace();
  workspace.queue = Array.from({ length: 4 }, (_, index) => ({ ...workspace.queue[0], id: index + 10 }));
  workspace.history = [{ id: 42 } as WorkspaceData["history"][number]];
  const inputs = ["Asha", "Ben", "Cara"].map((name) => ({ name, date: "2026-12-01", remark: "Blue cut" }));
  const full = planGeneration(workspace, inputs, "batch:same")!;
  const rows = planGenerationFromRows(workspace.settings, workspace.queue, 43, inputs, "batch:same")!;
  const timeless = rows.generations.map(({ createdAt, batchCreatedAt, ...item }) => item);
  const fullTimeless = full.generations.map(({ createdAt, batchCreatedAt, ...item }) => item);
  assert.deepEqual(timeless, fullTimeless);
  assert.equal(rows.nextInvoice, full.nextInvoice);
  assert.equal(rows.used, full.used);
});

test("generation uses its receipt fast path, consumes exact rows, and replays safely", async () => {
  const { store, records, reads } = memoryStore();
  const initial = createDefaultWorkspace();
  initial.queue = Array.from({ length: 5 }, (_, index) => ({ ...initial.queue[0], id: index + 1 }));
  initial.drafts = { singleName: "", batchText: "", importText: "" };
  assert.equal((await call(store, "/api/workspace", "PUT", { ...initial, initial: true })).status, 200);
  installFastPaths(store, records);
  const before = structuredClone(records.get("personal")!);
  const readsBefore = reads();

  const body = {
    names: ["Asha", "Ben"], date: "2026-12-02", remark: "Blue cut",
    requestId: "request-one", generationMode: "batch",
  };
  const generated = await call(store, "/api/generate", "POST", body);
  assert.equal(generated.status, 200);
  assert.equal(reads(), readsBefore, "fast generation never calls store.read");
  assert.equal(generated.data.generations.length, 2);
  assert.deepEqual(generated.data.receipt.consumedQueueIds, [1, 2]);
  assert.equal(generated.data.receipt.baseRevision, before.revision);
  assert.equal(generated.data.receipt.revision, before.revision + 1);
  assert.deepEqual(generated.data.generations.map((item: any) => item.invoiceNumber), [3786, 3785]);

  const local = applyGenerationReceipt(before.data, generated.data as GenerationApiResult, before.revision);
  const saved = records.get("personal")!;
  assert.deepEqual(local.queue, saved.data.queue);
  assert.deepEqual(local.history, saved.data.history);
  assert.deepEqual(local.settings, saved.data.settings);
  assert.equal(canApplyGenerationReceipt(before.data, before.revision + 1, generated.data.receipt), false);

  const replay = await call(store, "/api/generate", "POST", body);
  assert.equal(replay.data.replayed, true);
  assert.equal(replay.data.receipt.revision, saved.revision, "a replay does not advance the revision");
  assert.equal(records.get("personal")!.data.history.length, saved.data.history.length);
  assert.equal(reads(), readsBefore, "replay also avoids a full snapshot read");
});

test("large import text stays local and partial draft saves preserve server fields", async () => {
  const { store, records, reads } = memoryStore();
  const initial = createDefaultWorkspace();
  initial.drafts = { singleName: "OLD", batchText: "", importText: "existing remote import" };
  await call(store, "/api/workspace", "PUT", { ...initial, initial: true });
  installFastPaths(store, records);
  const beforeRevision = records.get("personal")!.revision;
  const readsBefore = reads();
  const large = "x".repeat(MAX_SHARED_IMPORT_DRAFT + 1);
  const drafts = { singleName: "NEW BUYER", batchText: "A\nB", importText: large };
  const patch = sharedDraftPatch(drafts);
  assert.equal(Object.hasOwn(patch, "importText"), false);
  assert.deepEqual(normalizeWorkspaceDraftPatch(patch), patch);

  const response = await call(store, "/api/workspace", "PATCH", { drafts: patch });
  assert.equal(response.status, 200);
  assert.equal(reads(), readsBefore, "draft receipt does not read or re-download the workspace");
  assert.equal(response.data.receipt.baseRevision, beforeRevision);
  const saved = records.get("personal")!.data.drafts!;
  assert.equal(saved.singleName, "NEW BUYER");
  assert.equal(saved.batchText, "A\nB");
  assert.equal(saved.importText, "existing remote import", "omitted import text is not erased");
  assert.deepEqual(sharedDraftPatch({ ...drafts, importText: "small" }).importText, "small");
});

test("backoff retries transient work but honours a non-retryable failure", async () => {
  let attempts = 0;
  const waits: number[] = [];
  const value = await withBackoff(async () => {
    attempts += 1;
    if (attempts < 3) throw new Error("temporary");
    return "ok";
  }, { attempts: 4, delays: [10, 20], wait: async (ms) => { waits.push(ms); } });
  assert.equal(value, "ok");
  assert.equal(attempts, 3);
  assert.deepEqual(waits, [10, 20]);

  attempts = 0;
  await assert.rejects(withBackoff(async () => {
    attempts += 1;
    throw new Error("auth");
  }, { attempts: 4, shouldRetry: () => false, wait: async () => {} }), /auth/);
  assert.equal(attempts, 1);
});
