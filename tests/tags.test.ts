import assert from "node:assert/strict";
import test from "node:test";
import { joinWorkspace, splitWorkspace } from "../src/db/cloud-codec";
import type { SavedWorkspace, WorkspaceStore } from "../src/db/workspace-store";
import { createDefaultWorkspace, normalizeWorkspace, parseBackupJson } from "../src/lib/local-store";
import { applyTagUpdates, diffTags, extendTagLibrary, mergeTags, normalizeTagList, readTagList, tagKey, tagStyle, tagsForBuyer } from "../src/lib/tags";
import { workspaceApi } from "../src/lib/workspace-api";

function memoryStore(): WorkspaceStore {
  const records = new Map<string, SavedWorkspace>();
  return {
    kind: "postgres", peek: async (key) => records.get(key)?.revision ?? null,
    read: async (key) => structuredClone(records.get(key) ?? null),
    insert: async (key, data) => {
      if (records.has(key)) return false;
      records.set(key, { data: normalizeWorkspace(data), revision: 1, updatedAt: "" });
      return true;
    },
    update: async (key, revision, data) => {
      if (records.get(key)?.revision !== revision) return false;
      records.set(key, { data: normalizeWorkspace(data), revision: revision + 1, updatedAt: "" });
      return true;
    },
  };
}

async function api(store: WorkspaceStore, path: string, method = "GET", data?: object) {
  return workspaceApi(new Request(`https://example.test/api/${path}`, {
    method, headers: { "Content-Type": "application/json" }, ...(data ? { body: JSON.stringify(data) } : {}),
  }), store);
}

test("tag labels are normalized, including casing and legacy tags; colors remain distinct", () => {
  assert.deepEqual(normalizeTagList(["   # Rush ", "rush", "Blue   Sky", null, 3, {}, "#"]), ["Rush", "Blue Sky"]);
  assert.equal(tagKey("   # RUSH "), "rush");
  assert.throws(() => readTagList(["a".repeat(25)]), /1–24/);
  assert.throws(() => readTagList([22]), /1–24/);
  const library = extendTagLibrary([], ["Rush", "Priority", "Follow up", "rush"]);
  assert.equal(library.length, 3);
  assert.equal(new Set(library.map((item) => tagStyle(item.name, item.hue).backgroundColor)).size, 3);
  assert.deepEqual(extendTagLibrary(library, ["RUSH", "Later"]).slice(0, 3), library);
});

test("tag deltas preserve unrelated additions from another device and reject overflow", () => {
  const delta = diffTags(["Keep", "Remove"], ["keep", "Add"]);
  assert.deepEqual(delta, { add: ["Add"], remove: ["Remove"] });
  const record = { id: 1, tags: ["Keep", "Remove", "Added remotely"], prompt: "original", done: true };
  const updated = applyTagUpdates([record], new Map([[1, delta]]));
  assert.deepEqual(updated[0].tags, ["Keep", "Added remotely", "Add"]);
  assert.equal(updated[0].done, true);
  assert.equal(updated[0].prompt, record.prompt);
  assert.equal(applyTagUpdates(updated, new Map([[1, delta]]))[0], updated[0]);
  assert.throws(() => mergeTags(Array.from({length: 8}, (_, i) => `Label ${i}`), ["Ninth"], []), /up to 8/);
  assert.deepEqual(tagsForBuyer(["Common"], [{ name: "ADA", tags: ["Extra", "common"] }], "ADA"), ["Common", "Extra"]);
});

test("libraries, archived invoice tags and unsubmitted selections survive workspace and D1 round trips", () => {
  const ws = createDefaultWorkspace();
  const tagged = normalizeWorkspace({ ...ws, settings: { ...ws.settings, tagLibrary: extendTagLibrary([], ["Reserve"]) }, drafts: {
    singleName: "ADA", batchText: "BOB", importText: "set", tags: { single: ["Reserve"], batch: ["Wholesale"], buyers: [{ name: " bob ", tags: ["Pickup"] }] },
  } });
  const rows = splitWorkspace(tagged);
  assert.deepEqual(joinWorkspace(rows.header, rows.entries), tagged);
  assert.deepEqual(tagged.drafts?.tags?.buyers, [{ name: "BOB", tags: ["Pickup"] }]);
  assert.deepEqual(parseBackupJson(JSON.stringify(tagged)).settings.tagLibrary, tagged.settings.tagLibrary);
});

test("API creates reusable tags, applies single/shared/per-buyer tags, and bulk edits only selected invoices", async () => {
  const store = memoryStore();
  const ws = createDefaultWorkspace();
  ws.queue = Array.from({length: 5}, (_, i) => ({ ...ws.queue[0], id: i + 1 }));
  assert.equal((await api(store, "workspace", "PUT", ws)).status, 200);
  assert.equal((await api(store, "tags", "POST", { create: ["Important"] })).status, 200);
  const single = await (await api(store, "generate", "POST", { name: "ADA", date: ws.settings.date, remark: ws.settings.remark, tags: ["important"] })).json();
  assert.deepEqual(single.generation.tags, ["Important"]);
  const batch = await (await api(store, "generate", "POST", { names: ["BOB", "CARA"], tags: ["Counter"], buyerTags: [{ name: "bob", tags: ["Before noon"] }], date: ws.settings.date, remark: ws.settings.remark, generationMode: "batch" })).json();
  assert.deepEqual(batch.generations.find((item: { name: string }) => item.name === "BOB").tags, ["Counter", "Before noon"]);
  assert.deepEqual(batch.generations.find((item: { name: string }) => item.name === "CARA").tags, ["Counter"]);
  const edits = { updates: batch.generations.map(({ id }: { id: number }) => ({ id, add: ["Collected"], remove: ["counter"] })) };
  assert.equal((await api(store, "tags", "POST", edits)).status, 200);
  assert.equal((await api(store, "tags", "POST", edits)).status, 200);
  const saved = await (await api(store, "workspace")).json();
  assert.deepEqual(saved.history.find((item: { name: string }) => item.name === "ADA").tags, ["Important"]);
  assert.deepEqual(saved.history.find((item: { name: string }) => item.name === "BOB").tags, ["Before noon", "Collected"]);
  assert.deepEqual(saved.history.find((item: { name: string }) => item.name === "CARA").tags, ["Collected"]);
  assert.equal(saved.history[0].promptTwo, batch.generations[0].promptTwo);
  assert.ok(saved.settings.tagLibrary.some((item: { name: string }) => item.name === "Counter"), "reusable even after all assignments removed");
  assert.equal((await api(store, "tags", "POST", { updates: [{ id: 0, add: ["Bad"] }] })).status, 400);
});
