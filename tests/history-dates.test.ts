import assert from "node:assert/strict";
import test from "node:test";
import { addedDay, inDateRange, localDay, quickDays } from "../src/lib/history-dates";
import { applyRecordUpdate, ACTIVITY_LIMIT } from "../src/lib/record-activity";
import { applyLocalGeneration, createDefaultWorkspace, normalizeWorkspace, parseBackupJson } from "../src/lib/local-store";
import { searchHistory } from "../src/lib/search";
import { splitWorkspace, joinWorkspace } from "../src/db/cloud-codec";

const input = { name: "SAMPLE BUYER", date: "2001-02-03", remark: "Photochromic" };
const sample = applyLocalGeneration(createDefaultWorkspace(), input).generation;

test("creation dates use the actual timestamp, including local day boundaries; no guessed legacy dates", () => {
  const at = new Date(2026, 0, 1, 0, 5);
  assert.equal(addedDay(at.toISOString()), "2026-01-01");
  assert.equal(addedDay("2026-01-01"), "2026-01-01");
  for (const value of ["", "bad", "2026-02-31"]) assert.equal(addedDay(value), "");
  const record = { ...sample, createdAt: at.toISOString() };
  assert.equal(inDateRange(record, { field: "added", from: "2026-01-01", to: "2026-01-01" }), true);
  assert.equal(inDateRange(record, { field: "invoice", from: "2026-01-01", to: "2026-01-01" }), false);
  assert.equal(inDateRange({ ...record, createdAt: "" }, { field: "added", from: "2025-01-01", to: "" }), false);
  assert.deepEqual(quickDays(7, 0, at), { from: "2025-12-26", to: "2026-01-01" });
  assert.equal(quickDays(1, 1, at).from, "2025-12-31");
  assert.equal(localDay(new Date("invalid")), "");
});

test("inclusive date limits compose with search, work/payment filters and their counts", () => {
  const rows = ["2026-01-01", "2026-01-02", "2026-01-03", "2026-01-04"].map((day, i) => ({ ...sample, id: i + 1, name: "BUYER " + i, createdAt: day, done: i === 1 }));
  const result = searchHistory(rows, "buyer", "done", { field: "added", from: "2026-01-02", to: "2026-01-03" });
  assert.deepEqual(result.hits.map(h => h.item.id), [2]);
  assert.deepEqual(result.counts, { all: 2, pending: 1, done: 1, unpaid: 2, paid: 0 });
  assert.equal(result.total, 4);
  assert.equal(searchHistory(rows, "", "all").hits.length, 4);
  assert.equal(searchHistory(rows, "", "all", { field: "invoice", from: input.date, to: input.date }).hits.length, 4);
});

test("only genuine status transitions add an event; log is bounded and creation time is immutable", () => {
  let record = applyRecordUpdate(sample, { note: "Pickup Friday" }, 1700000000);
  assert.equal(record.activity, undefined);
  record = applyRecordUpdate(record, { done: true, paid: true }, 1700000001);
  assert.deepEqual(record.activity, [[1700000001, "d"], [1700000001, "p"]]);
  assert.equal(applyRecordUpdate(record, { paid: true, done: true }, 1700000002), record);
  record = applyRecordUpdate(record, { done: false, paid: false }, 1700000003);
  assert.deepEqual(record.activity?.slice(-2), [[1700000003, "r"], [1700000003, "u"]]);
  for (let i = 0; i < 40; i++) record = applyRecordUpdate(record, { paid: !record.paid }, 1700000004 + i);
  assert.equal(record.activity?.length, ACTIVITY_LIMIT);
  assert.equal(record.createdAt, sample.createdAt);
  const ws = { ...createDefaultWorkspace(), history: [record] };
  assert.deepEqual(parseBackupJson(JSON.stringify(ws)).history[0].activity, record.activity);
  assert.equal(normalizeWorkspace({ ...ws, history: [{ ...record, activity: undefined, done: true }] }).history[0].activity, undefined);
});

test("2,000 full records round-trip in small D1 rows; legacy snapshots remain readable", () => {
  const record = applyRecordUpdate(sample, { done: true, paid: true }, 1770000000);
  const rows = Array.from({ length: 2000 }, (_, i) => ({ ...record, id: i + 1, invoiceNumber: 3785 + i }));
  const ws = normalizeWorkspace({ ...createDefaultWorkspace(), history: rows, drafts: { singleName: "ONE", batchText: "TWO", importText: "FRAME📷".repeat(15000) } });
  const raw = JSON.stringify(ws);
  assert.ok(Buffer.byteLength(raw) > 2000000, "fixture really exceeds D1’s old single-row limit");
  const split = splitWorkspace(ws);
  assert.ok(Buffer.byteLength(split.header) < 100000);
  assert.ok([...split.entries.values()].every(value => Buffer.byteLength(value) < 250000));
  assert.deepEqual(joinWorkspace(split.header, split.entries), ws);
  assert.deepEqual(joinWorkspace(raw, new Map()), ws);
});
