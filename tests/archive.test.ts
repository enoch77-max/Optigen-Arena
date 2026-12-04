import assert from "node:assert/strict";
import test from "node:test";
import { selectedCsv } from "../src/lib/batch-management";
import { createDefaultWorkspace, normalizeWorkspace, parseBackupJson, planGeneration } from "../src/lib/local-store";
import { applyRecordUpdate } from "../src/lib/record-activity";
import { workspaceApi } from "../src/lib/workspace-api";
import type { SavedWorkspace, WorkspaceStore } from "../src/db/workspace-store";

function memoryStore(): WorkspaceStore {
  const rows = new Map<string, SavedWorkspace>();
  return {
    kind: "postgres",
    peek: async (key) => rows.get(key)?.revision ?? null,
    read: async (key) => structuredClone(rows.get(key) ?? null),
    insert: async (key, data) => {
      if (rows.has(key)) return false;
      rows.set(key, { data: structuredClone(data), revision: 1, updatedAt: "" });
      return true;
    },
    update: async (key, revision, data) => {
      if (rows.get(key)?.revision !== revision) return false;
      rows.set(key, { data: structuredClone(data), revision: revision + 1, updatedAt: "" });
      return true;
    },
  };
}

async function request(store: WorkspaceStore, path: string, method = "GET", body?: unknown) {
  const response = await workspaceApi(new Request(`https://example.test/api/${path}`, {
    method,
    headers: { "Content-Type": "application/json" },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  }), store);
  return { status: response.status, data: await response.json() };
}

test("archiving and restoring are idempotent, retain content, and log transitions only", () => {
  const ws = createDefaultWorkspace();
  const record = planGeneration(ws, [{ name: "Asha", date: ws.settings.date, remark: ws.settings.remark }])!.generations[0];
  const done = applyRecordUpdate(record, { done: true, note: "Call Monday" }, 100);
  const archived = applyRecordUpdate(done, { archived: true }, 200);
  assert.equal(archived.archived, true);
  assert.equal(archived.archivedAt, new Date(200000).toISOString());
  assert.deepEqual(archived.activity?.map(([, action]) => action), ["d", "a"]);
  assert.equal(archived.note, "Call Monday");
  assert.equal(archived.promptOne, record.promptOne);
  assert.equal(applyRecordUpdate(archived, { archived: true }, 300), archived);
  const restored = applyRecordUpdate(archived, { archived: false }, 400);
  assert.equal(restored.archived, false);
  assert.equal(restored.archivedAt, "");
  assert.deepEqual(restored.activity?.map(([, action]) => action), ["d", "a", "t"]);
  assert.equal(applyRecordUpdate(restored, { archived: false }, 500), restored);
  assert.equal(normalizeWorkspace({ ...ws, history: [record] }).history[0].archived, false, "old backups remain active");
  const backup = parseBackupJson(JSON.stringify({ ...ws, history: [archived] }));
  assert.equal(backup.history[0].archived, true);
  assert.equal(backup.history[0].archivedAt, archived.archivedAt);
  assert.match(selectedCsv(backup.history), /"Archived","Archived at"/);
  assert.match(selectedCsv(backup.history), /"Yes","1970-01-01T00:03:20.000Z"/);
});

test("shared API archives selected invoices without deleting them, then restores them", async () => {
  const store = memoryStore();
  const ws = createDefaultWorkspace();
  ws.queue = Array.from({ length: 3 }, (_, i) => ({ ...ws.queue[0], id: i + 1 }));
  const plan = planGeneration(ws, ["Asha", "Ben", "Cara"].map((name) => ({ name, date: ws.settings.date, remark: ws.settings.remark })), "batch:example")!;
  ws.history = plan.generations.slice().reverse();
  const ids = ws.history.slice(0, 2).map((item) => item.id);
  await request(store, "workspace", "PUT", { ...ws, initial: true });

  assert.equal((await request(store, "status", "POST", { id: ids[0], archived: "yes" })).status, 400);
  const save = await request(store, "status", "POST", { updates: ids.map((id) => ({ id, archived: true })) });
  assert.equal(save.status, 200);
  let saved = (await request(store, "workspace")).data;
  assert.equal(saved.history.length, 3);
  assert.deepEqual(saved.history.filter((item: { archived: boolean }) => item.archived).map((item: { id: number }) => item.id), ids);
  assert.equal(saved.history[2].archived, false);
  assert.equal(saved.history[0].batchId, ws.history[0].batchId, "archiving keeps saved batch membership");
  assert.deepEqual(saved.queue, ws.queue);
  assert.equal(saved.settings.nextInvoice, ws.settings.nextInvoice);

  await request(store, "status", "POST", { updates: ids.map((id) => ({ id, archived: true })) });
  saved = (await request(store, "workspace")).data;
  assert.deepEqual(saved.history[0].activity.map(([, action]: [number, string]) => action), ["a"], "retries do not log twice");

  // Bulk tag the archived records: archiving must not destroy tags or prevent editing them.
  const tags = await request(store, "tags", "POST", { updates: ids.map((id) => ({ id, add: ["Follow up"], remove: [] })) });
  assert.equal(tags.status, 200);
  saved = (await request(store, "workspace")).data;
  assert.deepEqual(saved.history.slice(0, 2).map((item: { tags: string[] }) => item.tags), [["Follow up"], ["Follow up"]]);

  const restored = await request(store, "status", "POST", { id: ids[0], archived: false });
  assert.equal(restored.status, 200);
  saved = (await request(store, "workspace")).data;
  assert.equal(saved.history[0].archived, false);
  assert.equal(saved.history[0].archivedAt, "");
  assert.deepEqual(saved.history[0].activity.map(([, action]: [number, string]) => action), ["a", "t"]);
  assert.equal(saved.history[1].archived, true);
  assert.deepEqual(saved.history[0].tags, ["Follow up"]);
  assert.equal(saved.history[0].batchId, ws.history[0].batchId, "restoring puts the record back in its batch");
});