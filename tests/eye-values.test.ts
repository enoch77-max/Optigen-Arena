import assert from "node:assert/strict";
import test from "node:test";
import type { SavedWorkspace, WorkspaceStore } from "../src/db/workspace-store";
import { applyEyeUpdates, invalidEyeFields, readPrescription } from "../src/lib/eye-values";
import { eyeValuesApi } from "../src/lib/eye-values-api";
import { createDefaultWorkspace } from "../src/lib/local-store";
import { workspaceApi } from "../src/lib/workspace-api";

function memoryStore(): WorkspaceStore & { keys: () => string[] } {
  const records = new Map<string, SavedWorkspace>();
  return {
    kind: "postgres",
    keys: () => [...records.keys()],
    peek: async (key) => records.get(key)?.revision ?? null,
    read: async (key) => (records.has(key) ? structuredClone(records.get(key)!) : null),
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
}

type Api = typeof workspaceApi;
async function call(api: Api, store: WorkspaceStore, path: string, method = "GET", body?: unknown, headers: Record<string, string> = {}, requiredKey?: string) {
  const response = await api(new Request(`https://example.test${path}`, {
    method, headers: { "content-type": "application/json", ...headers }, body: body === undefined ? undefined : JSON.stringify(body),
  }), store, requiredKey);
  return { status: response.status, data: await response.json() };
}

const edited = { right: { sph: "-2.50", cyl: "-0.75", axis: "95" }, left: { sph: "-2.25", cyl: "+0.25", axis: "80" }, pd: "64.5" };

test("typed eye values follow the queue import rules", () => {
  assert.deepEqual(readPrescription(edited), edited);
  assert.deepEqual(readPrescription({ ...edited, right: { sph: " −2.50 ", cyl: "PL", axis: "0" }, pd: "31 / 32.5" }),
    { ...edited, right: { sph: "-2.50", cyl: "PL", axis: "0" }, pd: "31/32.5" });
  for (const bad of [
    { ...edited, right: { ...edited.right, axis: "181" } },
    { ...edited, left: { ...edited.left, sph: "" } },
    { ...edited, left: { ...edited.left, cyl: "0.25 0.50" } },
    { ...edited, pd: "0" },
    { ...edited, pd: "62\nR/E 1 1 1\nL/E 1 1 1\nP.D 60" },
    { ...edited, right: { ...edited.right, sph: "L/E" } },
    null, "text", {},
  ]) assert.equal(readPrescription(bad), null);
  assert.deepEqual(invalidEyeFields({ ...edited, right: { sph: "-", cyl: "+0.25", axis: "200" }, pd: "x" }), ["right.sph", "right.axis", "pd"]);
  assert.deepEqual(invalidEyeFields(edited), []);
});

test("applyEyeUpdates edits only the chosen set", () => {
  const workspace = createDefaultWorkspace();
  const next = applyEyeUpdates(workspace, [{ id: 1, prescription: edited }]);
  assert.deepEqual(next.queue[0], { id: 1, isSample: false, prescription: edited });
  assert.equal(workspace.queue[0].isSample, true, "the input is not mutated");
  assert.throws(() => applyEyeUpdates(workspace, [{ id: 99, prescription: edited }]), /already used or removed/);
});

test("POST /api/eyes edits the set the next generation uses", async () => {
  const store = memoryStore();
  await call(workspaceApi, store, "/api/queue", "POST", { mode: "replace", text: "R/E -0.75 +0.25 115\nL/E -1.00 +0.50 110\nP.D 62.5\n\nR/E -1.25 -0.50 180\nL/E -1.50 -0.25 170\nP.D 63" });
  const before = (await call(workspaceApi, store, "/api/workspace")).data;
  const [first, second] = before.queue;

  const saved = await call(eyeValuesApi as Api, store, "/api/eyes", "POST", { updates: [{ id: first.id, prescription: edited }] });
  assert.equal(saved.status, 200);
  assert.deepEqual(saved.data.receipt, { baseRevision: before.revision, revision: before.revision + 1 });

  const after = (await call(workspaceApi, store, "/api/workspace")).data;
  assert.equal(after.revision, before.revision + 1);
  assert.deepEqual(after.queue[0].prescription, edited);
  assert.deepEqual(after.queue[1], second, "other sets are untouched");

  const generated = (await call(workspaceApi, store, "/api/generate", "POST", { name: "Test Buyer", date: "2026-11-23", remark: "Blue cut" })).data;
  assert.deepEqual(generated.generation.prescription, edited);
  assert.match(generated.generation.promptOne, /R\/E {9}-2\.50 {5}-0\.75 {4}95/);
  assert.match(generated.generation.promptTwo, /P\.D {9}64\.5/);

  const gone = await call(eyeValuesApi as Api, store, "/api/eyes", "POST", { id: first.id, prescription: edited });
  assert.equal(gone.status, 400);
  assert.match(gone.data.error, /already used or removed/);
});

test("POST /api/eyes validates input and honours workspace keys", async () => {
  const store = memoryStore();
  const post = (body: unknown, headers = {}, requiredKey?: string) => call(eyeValuesApi as Api, store, "/api/eyes", "POST", body, headers, requiredKey);

  assert.equal((await post({ id: 1, prescription: { ...edited, pd: "abc" } })).status, 400);
  assert.equal((await post({ updates: [] })).status, 400);
  assert.equal((await post({ updates: [{ id: 1, prescription: edited }, { id: 1, prescription: edited }] })).status, 400);
  assert.equal((await call(eyeValuesApi as Api, store, "/api/eyes", "GET")).status, 404);
  assert.equal((await call(eyeValuesApi as Api, null as unknown as WorkspaceStore, "/api/eyes", "POST", {})).status, 503);
  assert.deepEqual(store.keys(), [], "rejected requests write nothing");

  // No key: the default workspace, exactly where workspaceApi reads it.
  assert.equal((await post({ id: 1, prescription: edited })).status, 200);
  assert.deepEqual(store.keys(), ["personal"]);
  assert.deepEqual((await call(workspaceApi, store, "/api/workspace")).data.queue[0].prescription, edited);

  // A typed workspace key selects a separate workspace in both APIs.
  assert.equal((await post({ id: 1, prescription: edited }, { "x-workspace-key": "team-a" })).status, 200);
  assert.equal(store.keys().length, 2);
  assert.deepEqual((await call(workspaceApi, store, "/api/workspace", "GET", undefined, { "x-workspace-key": "team-a" })).data.queue[0].prescription, edited);

  // A required key (WORKSPACE_KEY secret) is enforced, and unlocks the default workspace.
  const denied = await post({ id: 1, prescription: edited }, {}, "secret");
  assert.equal(denied.status, 401);
  assert.equal(denied.data.requiresKey, true);
  assert.equal((await post({ id: 1, prescription: { ...edited, pd: "70" } }, { "x-workspace-key": "secret" }, "secret")).status, 200);
  assert.equal((await call(workspaceApi, store, "/api/workspace", "GET", undefined, { "x-workspace-key": "secret" }, "secret")).data.queue[0].prescription.pd, "70");
});
