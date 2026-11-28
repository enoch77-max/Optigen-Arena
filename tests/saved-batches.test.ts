import assert from "node:assert/strict";
import test from "node:test";
import { assignBatch, collectBatches } from "../src/lib/batch-groups";
import { createDefaultWorkspace, normalizeWorkspace, parseBackupJson, planGeneration, type WorkspaceData } from "../src/lib/local-store";
import type { SavedWorkspace, WorkspaceStore } from "../src/db/workspace-store";
import { workspaceApi } from "../src/lib/workspace-api";

function memoryStore(): WorkspaceStore {
  const data = new Map<string, SavedWorkspace>();
  return { kind: "postgres", peek: async (key) => data.get(key)?.revision ?? null,
    read: async (key) => structuredClone(data.get(key) ?? null),
    insert: async (key, value) => { if (data.has(key)) return false; data.set(key, { data: structuredClone(value), revision: 1, updatedAt: "" }); return true; },
    update: async (key, revision, value) => { const old = data.get(key); if (!old || old.revision !== revision) return false; data.set(key, { data: structuredClone(value), revision: revision + 1, updatedAt: "" }); return true; },
  };
}
const call = (store: WorkspaceStore, path: string, method: string, body?: unknown) => workspaceApi(
  new Request(`https://example.test/api/${path}`, { method, headers: { "Content-Type": "application/json" }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) }), store,
);
const inputs = (names: string[]) => names.map((name) => ({ name, date: "2026-11-23", remark: "Photochromic" }));
function workspace(): WorkspaceData {
  const ws = createDefaultWorkspace();
  ws.queue = Array.from({ length: 10 }, (_, i) => ({ ...ws.queue[0], id: i + 1 }));
  return ws;
}

test("saved batches retain identity, original order and backups", () => {
  const ws = workspace();
  const plan = planGeneration(ws, inputs(["Ada", "Ben", "Cara"]), "batch:first")!;
  const saved = normalizeWorkspace({ ...ws, history: plan.generations.slice().reverse() });
  const [group] = collectBatches(saved.history);
  assert.equal(group.id, "batch:first");
  assert.deepEqual(group.records.map((record) => record.name), ["ADA", "BEN", "CARA"]);
  assert.deepEqual(group.records.map((record) => record.batchPosition), [0, 1, 2]);
  assert.equal(group.records[0].batchSize, 3);
  const restored = parseBackupJson(JSON.stringify(saved));
  assert.deepEqual(collectBatches(restored.history)[0].records.map((record) => record.name), ["ADA", "BEN", "CARA"]);
  const onlyOne = normalizeWorkspace({ ...saved, history: [saved.history[0]] });
  assert.equal(collectBatches(onlyOne.history)[0].records.length, 1, "remaining record keeps its batch even after other records are deleted");
});

test("recovers prior groups from shared request IDs and exact legacy timestamps, but not unrelated singles", () => {
  const ws = workspace();
  const plan = planGeneration(ws, inputs(["Ada", "Ben", "Cara", "Dana", "Eva", "Finn", "Gina"]))!;
  const records = plan.generations.map((record, index) => ({ ...record,
    requestId: index < 3 ? "old-request" : index === 6 ? "single-request" : undefined,
    createdAt: index >= 3 && index <= 4 ? "2026-11-24T10:00:00.123Z" : index === 5 ? "2026-11-24T11:00:00.123Z" : record.createdAt,
  })).reverse();
  const recovered = normalizeWorkspace({ ...ws, history: records });
  const groups = collectBatches(recovered.history);
  assert.equal(groups.length, 2);
  assert.deepEqual(groups.find((group) => group.id === "legacy-request:old-request")?.records.map((record) => record.name), ["ADA", "BEN", "CARA"]);
  assert.deepEqual(groups.find((group) => group.id.startsWith("legacy-time:"))?.records.map((record) => record.name), ["DANA", "EVA"]);
  assert.equal(recovered.history.find((record) => record.name === "FINN")?.batchId, undefined);
  assert.equal(recovered.history.find((record) => record.name === "GINA")?.batchId, undefined);
  const huge = Array.from({ length: 100 }, (_, i) => ({ ...plan.generations[0], id: i + 1, invoiceNumber: i + 1, name: `NAME ${i}`, requestId: undefined, createdAt: "2026-11-24T10:00:00.123Z" }));
  assert.equal(collectBatches(normalizeWorkspace({ ...ws, history: huge }).history).length, 0, "large imported sets are not guessed into one batch");
});

test("manual grouping preserves records and rejects missing or already-grouped selections", () => {
  const ws = workspace();
  const records = planGeneration(ws, inputs(["Ada", "Ben", "Cara"]))!.generations;
  const grouped = assignBatch(records, [records[2].id, records[0].id], "manual:one", "2026-11-24T10:00:00.000Z");
  assert.deepEqual(collectBatches(grouped)[0].records.map((record) => record.name), ["ADA", "CARA"]);
  assert.equal(grouped[0].promptOne, records[0].promptOne);
  assert.equal(grouped[1].batchId, undefined);
  assert.throws(() => assignBatch(grouped, [records[0].id], "manual:two", ""), /already belong/);
  assert.throws(() => assignBatch(grouped, [999], "manual:two", ""), /no longer exist/);
});

test("API keeps separate generation batches, including a one-name batch and idempotent retries", async () => {
  const store = memoryStore();
  await call(store, "workspace", "PUT", { ...workspace(), initial: true });
  const first = await call(store, "generate", "POST", { names: ["Ada", "Ben", "Cara"], date: "2026-11-23", remark: "Photochromic", requestId: "first", generationMode: "batch" });
  assert.equal(first.status, 200);
  const firstData = await first.json();
  assert.equal(new Set(firstData.generations.map((record: { batchId: string }) => record.batchId)).size, 1);
  const retry = await (await call(store, "generate", "POST", { names: ["Ada", "Ben", "Cara"], date: "2026-11-23", remark: "Photochromic", requestId: "first", generationMode: "batch" })).json();
  assert.equal(retry.replayed, true);
  await call(store, "generate", "POST", { names: ["Dana"], date: "2026-11-23", remark: "Photochromic", requestId: "second", generationMode: "batch" });
  await call(store, "generate", "POST", { names: ["Eva"], date: "2026-11-23", remark: "Photochromic", requestId: "single", generationMode: "single" });
  const state = await (await call(store, "workspace", "GET")).json();
  const groups = collectBatches(state.history);
  assert.equal(groups.length, 2);
  assert.deepEqual(groups.map((group) => group.records.length).sort(), [1, 3]);
  assert.equal(state.history.find((record: { name: string }) => record.name === "EVA").batchId, undefined);
  assert.equal(state.settings.nextInvoice, 3790);
});

test("API saves older ungrouped records as a batch without touching other data", async () => {
  const store = memoryStore();
  const ws = workspace();
  ws.history = planGeneration(ws, inputs(["Ada", "Ben", "Cara"]))!.generations.map((record, index) => ({ ...record, createdAt: `2026-11-24T10:00:0${index}.000Z` })).reverse();
  await call(store, "workspace", "PUT", { ...ws, initial: true });
  const response = await call(store, "batches", "POST", { ids: [1, 3], requestId: "manual-group" });
  assert.equal(response.status, 200);
  const { batchId } = await response.json();
  const replay = await call(store, "batches", "POST", { ids: [1, 3], requestId: "manual-group" });
  assert.equal(replay.status, 200);
  assert.equal((await replay.json()).replayed, true, "retry after a lost response returns the same batch");
  const state = await (await call(store, "workspace", "GET")).json();
  assert.deepEqual(collectBatches(state.history).find((group) => group.id === batchId)?.records.map((record) => record.name), ["ADA", "CARA"]);
  assert.equal(state.settings.nextInvoice, ws.settings.nextInvoice);
  assert.deepEqual(state.queue, ws.queue);
  assert.equal((await call(store, "batches", "POST", { ids: [1, 2] })).status, 400);
  assert.equal((await call(store, "batches", "POST", { ids: [2, 999] })).status, 400);
  assert.equal((await call(store, "batches", "POST", { ids: [2, 2] })).status, 400);
});
