import assert from "node:assert/strict";
import test from "node:test";
import { resolveSelection, selectedCsv, selectedInViewOrder, selectedText, selectRange, selectionRange, setScopeSelection } from "../src/lib/batch-management";
import { applyRecordUpdate, renameRecord, updateRecordDate } from "../src/lib/record-activity";
import { createDefaultWorkspace, planGeneration } from "../src/lib/local-store";
import { workspaceApi } from "../src/lib/workspace-api";
import type { WorkspaceStore, SavedWorkspace } from "../src/db/workspace-store";

function fixture() {
  const ws = createDefaultWorkspace();
  ws.queue = Array.from({ length: 4 }, (_, index) => ({ ...ws.queue[0], id: index + 1 }));
  const plan = planGeneration(ws, ["Ada", "Ben", "Cara"].map((name) => ({ name, date: "2026-11-23", remark: "Photochromic" })))!;
  ws.history = plan.generations.slice().reverse();
  return ws;
}

function memoryStore(): WorkspaceStore {
  const data = new Map<string, SavedWorkspace>();
  return { kind: "postgres", peek: async (key) => data.get(key)?.revision ?? null,
    read: async (key) => structuredClone(data.get(key) ?? null),
    insert: async (key, value) => { if (data.has(key)) return false; data.set(key, { data: structuredClone(value), revision: 1, updatedAt: "" }); return true; },
    update: async (key, revision, value) => { const old = data.get(key); if (!old || old.revision !== revision) return false; data.set(key, { data: structuredClone(value), revision: revision + 1, updatedAt: "" }); return true; },
  };
}

const call = (store: WorkspaceStore, path: string, method: string, body?: unknown) => workspaceApi(
  new Request(`https://example.test/api/${path}`, { method, headers: { "Content-Type": "application/json" }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) }), store,
);

test("selection modes cover all records, the generated batch, or a hand-picked set", () => {
  assert.deepEqual([...resolveSelection("custom", [1, 2, 3], [4, 5], new Set([2]))], [2]);
  assert.deepEqual([...resolveSelection("all", [1, 2, 3], [4, 5], new Set([2]))], [1, 2, 3]);
  assert.deepEqual([...resolveSelection("batch", [1, 2, 3], [4, 5], new Set([2]))], [4, 5]);
  // An empty batch selects nothing rather than silently falling back to everything.
  assert.equal(resolveSelection("batch", [1, 2, 3], [], new Set([2])).size, 0);
  // Stale custom picks cannot leak into the explicit modes.
  assert.deepEqual([...resolveSelection("all", [1], [9], new Set([9, 99]))], [1]);
});

test("select all affects only the current scope and selected output follows view order", () => {
  const all = setScopeSelection(new Set([1]), [2, 3], true);
  assert.deepEqual([...all], [1, 2, 3]);
  assert.deepEqual([...setScopeSelection(all, [2, 3], false)], [1]);
  const ws = fixture();
  assert.deepEqual(selectedInViewOrder(ws.history, [ws.history[1], ws.history[2]], new Set([1, 2, 3])).map(x => x.name), ["BEN", "ADA", "CARA"]);
  assert.deepEqual(selectedInViewOrder(ws.history, ws.history, new Set([3, 999])).map(x => x.name), ["CARA"]);
});

test("Shift-click and drag use the displayed order without including hidden records", () => {
  const displayed = [5, 9, 2, 8, 4];
  assert.deepEqual(selectionRange(displayed, 9, 8), [9, 2, 8]);
  assert.deepEqual(selectionRange(displayed, 8, 9), [9, 2, 8]);
  assert.deepEqual(selectionRange(displayed, 99, 8), [8], "a filtered-out anchor falls back to the target");
  assert.deepEqual(selectionRange(displayed, 9, 99), [], "hidden target is never selected");
  assert.deepEqual([...selectRange(new Set([5]), displayed, 9, 8)], [5, 9, 2, 8], "Shift-click preserves earlier choices");
  assert.deepEqual([...selectRange(new Set([5]), displayed, 9, 8, false)], [9, 2, 8], "plain drag replaces earlier choices");
  assert.deepEqual([...selectRange(new Set([5]), displayed, 8, 4)], [5, 8, 4], "Ctrl/Cmd-drag adds a range");
});

test("copy keeps the exact prompts, separating records, and CSV is spreadsheet-safe", () => {
  const records = fixture().history.slice(0, 2);
  assert.equal(selectedText(records, "one"), `${records[0].promptOne}\n\n---\n\n${records[1].promptOne}`);
  assert.equal(selectedText(records, "two"), `${records[0].promptTwo}\n\n---\n\n${records[1].promptTwo}`);
  assert.equal(selectedText(records, "names"), "CARA\nBEN");
  assert.ok(selectedText(records, "both").includes("--- PROMPT 2 ---"));
  const csv = selectedCsv([{ ...records[0], name: "=2+2", note: 'A "quoted" note,\nsecond line' }]);
  assert.ok(csv.startsWith("\ufeff"));
  assert.ok(csv.includes('"\'=2+2"'));
  assert.ok(csv.includes('"A ""quoted"" note,\nsecond line"'));
});

test("bulk deletion removes only requested IDs and rejects empty or invalid selections", async () => {
  const store = memoryStore(), ws = fixture();
  assert.equal((await call(store, "workspace", "PUT", { ...ws, initial: true })).status, 200);
  const bad = await call(store, "history", "DELETE", { ids: [] });
  assert.equal(bad.status, 400);
  const badIds = await call(store, "history", "DELETE", { ids: [1, "2"] });
  assert.equal(badIds.status, 400);
  const deleted = await call(store, "history", "DELETE", { ids: [1, 3, 3, 999] });
  assert.deepEqual(await deleted.json(), { dbAvailable: true, removed: 2 });
  const remaining = await (await call(store, "workspace", "GET")).json();
  assert.deepEqual(remaining.history.map((x: { id: number }) => x.id), [2]);
  assert.equal(remaining.settings.nextInvoice, ws.settings.nextInvoice);
  assert.deepEqual(remaining.queue, ws.queue);
});

test("renaming a record rebuilds both prompts from its own fields", () => {
  const record = fixture().history[0];
  assert.equal(record.name, "CARA");
  const renamed = renameRecord(record, "  dana   west  ")!;
  assert.equal(renamed.name, "DANA WEST");
  assert.ok(renamed.promptOne.includes("Buyer: MD AMAN ULLAH to Buyer: DANA WEST"), "prompt 1 rebuilt");
  assert.ok(renamed.promptTwo.includes("Name: MD AMAN ULLAH to DANA WEST"), "prompt 2 rebuilt");
  assert.equal(renamed.invoiceNumber, record.invoiceNumber, "invoice stays the same");
  assert.equal(renamed.date, record.date, "date stays the same");
  assert.equal(renamed.remark, record.remark, "remark stays the same");
  assert.deepEqual(renamed.prescription, record.prescription, "eye values stay the same");
  assert.equal(renameRecord(record, record.name), null, "unchanged name is a no-op");
  assert.equal(renameRecord(record, "   "), null, "blank name is rejected");
  // A rename is not a status change, so it must not add an activity entry.
  const updated = applyRecordUpdate(record, { name: "NEW NAME" }, 1700000000);
  assert.equal(updated.name, "NEW NAME");
  assert.deepEqual(updated.activity ?? [], record.activity ?? []);
  assert.ok(updated.promptOne.includes("NEW NAME"));
});

test("the shared API saves a rename and rebuilds prompts for every device", async () => {
  const store = memoryStore(), ws = fixture();
  await call(store, "workspace", "PUT", { ...ws, initial: true });
  const id = ws.history[2].id;
  const response = await call(store, "status", "POST", { updates: [{ id, name: "renamed buyer" }] });
  assert.equal(response.status, 200);
  const { history } = await (await call(store, "workspace", "GET")).json();
  const saved = history.find((x: { id: number }) => x.id === id);
  assert.equal(saved.name, "RENAMED BUYER", "server normalises to capitals");
  assert.ok(saved.promptOne.includes("Buyer: MD AMAN ULLAH to Buyer: RENAMED BUYER"));
  assert.ok(saved.promptTwo.includes("Name: MD AMAN ULLAH to RENAMED BUYER"));
  assert.ok(!saved.promptOne.includes("Buyer: MD AMAN ULLAH to Buyer: CARA"), "old prompt text is replaced");
  assert.equal(history.find((x: { id: number }) => x.id !== id).name !== saved.name, true, "other records untouched");
  for (const bad of [{ name: "" }, { name: "   " }, { name: "x".repeat(201) }]) {
    assert.equal((await call(store, "status", "POST", { updates: [{ id, ...bad }] })).status, 400, JSON.stringify(bad));
  }
});

test("grouped status updates preserve other fields and record activity", async () => {
  const store = memoryStore(), ws = fixture();
  await call(store, "workspace", "PUT", { ...ws, initial: true });
  const response = await call(store, "status", "POST", { updates: [{ id: 1, done: true }, { id: 2, paid: true }] });
  assert.equal(response.status, 200);
  const { history } = await (await call(store, "workspace", "GET")).json();
  assert.equal(history.find((x: { id: number }) => x.id === 1).done, true);
  assert.equal(history.find((x: { id: number }) => x.id === 2).paid, true);
  assert.equal(history.find((x: { id: number }) => x.id === 3).done, false);
  assert.equal(history.find((x: { id: number }) => x.id === 1).activity[0][1], "d");
});

test("updating a record's date rebuilds both prompts from its own fields", () => {
  const record = fixture().history[0];
  assert.equal(record.date, "2026-11-23");
  const redated = updateRecordDate(record, "2026-12-09")!;
  assert.equal(redated.date, "2026-12-09");
  assert.ok(redated.promptOne.includes(`131120262578 to 09122026${record.invoiceNumber}`), "prompt 1 serial date updated");
  assert.ok(redated.promptOne.includes("change the date next to Invoice Date : 09/12/2026"), "prompt 1 invoice date updated");
  assert.ok(redated.promptTwo.includes("Date : 09-12-26"), "prompt 2 date updated");
  assert.equal(redated.name, record.name, "buyer name stays the same");
  assert.equal(redated.invoiceNumber, record.invoiceNumber, "invoice number stays the same");
  assert.equal(redated.remark, record.remark, "remark stays the same");
  assert.deepEqual(redated.prescription, record.prescription, "eye values stay the same");
  assert.equal(updateRecordDate(record, record.date), null, "unchanged date is a no-op");
  for (const invalid of ["", "2026-02-30", "09/12/2026", "bad"]) assert.equal(updateRecordDate(record, invalid), null);

  // Updating both name and date in one edit rebuilds prompts using both new values without adding activity.
  const both = applyRecordUpdate(record, { name: "DANA WEST", date: "2026-12-09" }, 1700000000);
  assert.equal(both.name, "DANA WEST");
  assert.equal(both.date, "2026-12-09");
  assert.ok(both.promptOne.includes("Buyer: MD AMAN ULLAH to Buyer: DANA WEST"));
  assert.ok(both.promptOne.includes("Invoice Date : 09/12/2026"));
  assert.ok(both.promptTwo.includes("Name: MD AMAN ULLAH to DANA WEST"));
  assert.ok(both.promptTwo.includes("Date : 09-12-26"));
  assert.deepEqual(both.activity ?? [], record.activity ?? []);
});

test("the shared API saves date updates (with and without receipt fast path) and rejects bad dates", async () => {
  const store = memoryStore(), ws = fixture();
  await call(store, "workspace", "PUT", { ...ws, initial: true });
  const id = ws.history[1].id;
  const response = await call(store, "status", "POST", { updates: [{ id, date: "2026-12-15" }] });
  assert.equal(response.status, 200);
  const { history } = await (await call(store, "workspace", "GET")).json();
  const saved = history.find((x: { id: number }) => x.id === id);
  assert.equal(saved.date, "2026-12-15");
  assert.ok(saved.promptOne.includes(`131120262578 to 15122026${saved.invoiceNumber}`));
  assert.ok(saved.promptOne.includes("Invoice Date : 15/12/2026"));
  assert.ok(saved.promptTwo.includes("Date : 15-12-26"));
  assert.equal(history.find((x: { id: number }) => x.id !== id).date, "2026-11-23", "other records untouched");
  for (const bad of [{ date: "" }, { date: "2026-02-30" }, { date: "15/12/2026" }, { date: 20261215 }]) {
    assert.equal((await call(store, "status", "POST", { updates: [{ id, ...bad }] })).status, 400, JSON.stringify(bad));
  }

  // Verify the targeted receipt contract includes the updated date without touching full reads.
  let reads = 0;
  const origRead = store.read;
  store.read = async (key) => { reads += 1; return origRead(key); };
  store.patchRecords = async (key, patches, timestamp) => {
    const current = (await origRead(key))!;
    const patched = current.data.history.map((item) => {
      const p = patches.find((entry) => entry.id === item.id);
      return p ? applyRecordUpdate(item, p, timestamp) : item;
    });
    await store.update(key, current.revision, { ...current.data, history: patched });
    return {
      baseRevision: current.revision,
      revision: current.revision + 1,
      records: patches.map((p) => {
        const final = patched.find((item) => item.id === p.id)!;
        return { id: final.id, name: final.name, date: final.date, done: !!final.done, paid: !!final.paid, aiGenerated: !!final.aiGenerated, archived: !!final.archived, archivedAt: final.archivedAt ?? "", note: final.note ?? "", activity: final.activity };
      }),
    };
  };
  const readsBefore = reads;
  const fastRes = await call(store, "status", "POST", { updates: [{ id, date: "2026-12-20" }] });
  assert.equal(fastRes.status, 200);
  const fastBody = await fastRes.json();
  assert.equal(reads, readsBefore, "fast path does not call workspace store.read");
  assert.equal(fastBody.receipt.records[0].date, "2026-12-20");
  const afterFast = await (await origRead("personal"))!;
  assert.ok(afterFast.data.history.find((x) => x.id === id)!.promptOne.includes("Invoice Date : 20/12/2026"));
});
