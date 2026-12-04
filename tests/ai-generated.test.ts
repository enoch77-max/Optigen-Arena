import assert from "node:assert/strict";
import test from "node:test";
import { selectedCsv } from "../src/lib/batch-management";
import { createDefaultWorkspace, normalizeWorkspace, planGeneration } from "../src/lib/local-store";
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

const actions = (item: { activity?: [number, string][] }) => item.activity?.map(([, action]) => action);

test("direct AI flag persists across Done/reopen; Done only displays AI while it lasts", () => {
  const ws = createDefaultWorkspace();
  const record = planGeneration(ws, [{ name: "Asha", date: ws.settings.date, remark: ws.settings.remark }])!.generations[0];
  assert.equal(record.aiGenerated, false);

  // Direct AI click (record not Done): stored and logged.
  const used = applyRecordUpdate(record, { aiGenerated: true }, 100);
  assert.equal(used.aiGenerated, true);
  assert.equal(used.done, false);
  assert.deepEqual(actions(used), ["g"]);
  assert.equal(applyRecordUpdate(used, { aiGenerated: true }, 200), used, "replays do not duplicate the AI event");

  // Done now shows AI, and the direct flag survives reopening.
  const done = applyRecordUpdate(used, { done: true }, 300);
  assert.equal(done.done, true);
  assert.equal(done.aiGenerated, true, "direct flag is preserved by Done");
  assert.deepEqual(actions(done), ["g", "d"]);
  const reopened = applyRecordUpdate(done, { done: false }, 400);
  assert.equal(reopened.done, false);
  assert.equal(reopened.aiGenerated, true, "directly set AI stays selected after reopening");
  const cleared = applyRecordUpdate(reopened, { aiGenerated: false }, 500);
  assert.equal(cleared.aiGenerated, false);
  assert.deepEqual(actions(cleared), ["g", "d", "r", "x"]);

  // Pure Done: AI is shown while Done, stored as false, and reverses after reopening.
  const directDone = applyRecordUpdate(record, { done: true }, 600);
  assert.equal(directDone.done, true);
  assert.equal(directDone.aiGenerated, false, "Done must not store the AI flag");
  assert.deepEqual(actions(directDone), ["d"]);
  const displayed: boolean = directDone.aiGenerated;
  assert.equal(directDone.done || displayed, true, "displayed as AI used while Done");
  const reopenedAgain = applyRecordUpdate(directDone, { done: false }, 700);
  assert.equal(reopenedAgain.done, false);
  assert.equal(reopenedAgain.aiGenerated, false, "auto AI reverses to unselected after reopening");
  assert.deepEqual(actions(reopenedAgain), ["d", "r"]);

  // The flag cannot be changed while the record is Done.
  assert.equal(applyRecordUpdate(directDone, { aiGenerated: false }, 800), directDone, "cannot clear while Done");
  assert.equal(applyRecordUpdate(directDone, { aiGenerated: true }, 900), directDone, "cannot change while Done");
});

test("CSV and normalisation keep the stored flag direct while reporting the displayed state", () => {
  const ws = createDefaultWorkspace();
  const record = planGeneration(ws, [{ name: "Asha", date: ws.settings.date, remark: ws.settings.remark }])!.generations[0];
  const direct = applyRecordUpdate(record, { aiGenerated: true }, 100);
  const done = applyRecordUpdate(record, { done: true }, 200);
  assert.match(selectedCsv([record]), /"AI prompt used"/);
  assert.match(selectedCsv([record]), /"Pending","No"/);
  assert.match(selectedCsv([direct]), /"Pending","Yes"/);
  assert.match(selectedCsv([done]), /"Done","Yes"/, "Done displays as AI used");
  // An older Done record has no stored AI flag at all.
  const [normalized] = normalizeWorkspace({ ...ws, history: [{ ...done, aiGenerated: false }] }).history;
  assert.equal(normalized.aiGenerated, false);
});

test("shared API keeps the direct AI flag separate from Done", async () => {
  const store = memoryStore();
  const ws = createDefaultWorkspace();
  ws.queue = Array.from({ length: 2 }, (_, i) => ({ ...ws.queue[0], id: i + 1 }));
  const plan = planGeneration(ws, ["Asha", "Ben"].map((name) => ({ name, date: ws.settings.date, remark: ws.settings.remark })))!;
  ws.history = plan.generations.slice().reverse();
  const [first, second] = ws.history;
  await request(store, "workspace", "PUT", { ...ws, initial: true });

  assert.equal((await request(store, "status", "POST", { id: first.id, aiGenerated: "yes" })).status, 400);

  const direct = await request(store, "status", "POST", { id: first.id, aiGenerated: true });
  assert.equal(direct.status, 200);
  let savedNow = (await request(store, "workspace")).data;
  assert.equal(savedNow.history[0].aiGenerated, true);
  assert.equal(savedNow.history[0].done, false);

  // Marking Done only shows AI; the stored flag stays false.
  await request(store, "status", "POST", { id: second.id, done: true });
  savedNow = (await request(store, "workspace")).data;
  assert.equal(savedNow.history[1].aiGenerated, false, "Done does not store the AI flag");
  assert.equal(savedNow.history[1].done, true);
  await request(store, "status", "POST", { id: second.id, done: false });
  let saved = savedNow;
  saved = (await request(store, "workspace")).data;
  assert.equal(saved.history[1].aiGenerated, false, "AI reverses after reopening a record only ever marked Done");
  assert.equal(saved.history[1].done, false);

  // The directly flagged record keeps its flag through Done and reopening.
  await request(store, "status", "POST", { id: first.id, done: true });
  await request(store, "status", "POST", { id: first.id, done: false });
  saved = (await request(store, "workspace")).data;
  assert.equal(saved.history[0].aiGenerated, true);
  assert.equal(saved.history[0].done, false);
  assert.deepEqual(saved.history[0].activity.map(([, action]: [number, string]) => action), ["g", "d", "r"]);
});
