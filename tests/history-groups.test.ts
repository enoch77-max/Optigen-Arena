import assert from "node:assert/strict";
import test from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { BatchActions } from "../src/components/batch-actions";
import { HistoryGroupHeading, HistoryTagBatchHeading, HistoryTagHeading } from "../src/components/history-group-heading";
import { splitWorkspace, joinWorkspace } from "../src/db/cloud-codec";
import { setScopeSelection, selectRange, selectedInViewOrder, selectedText } from "../src/lib/batch-management";
import {
  collectGenerationGroups, generationGroupId, groupHistoryByTag, groupHistoryHits, globalTagRows,
  historyGroupRows, takeGlobalTagPage, takeHistoryGroupPage,
} from "../src/lib/history-groups";
import { applyLocalGeneration, commitLocalBatch, createDefaultWorkspace, normalizeWorkspace, parseBackupJson, type Generation } from "../src/lib/local-store";
import { buildPrompts, SAMPLE_PRESCRIPTION } from "../src/lib/prescriptions";
import { searchHistory } from "../src/lib/search";
import { applyTagUpdates, tagKey } from "../src/lib/tags";

function record(id: number, patch: Partial<Generation> = {}): Generation {
  const input = { name: `BUYER ${id}`, date: "2026-12-04", remark: "Photochromic", invoiceNumber: 6000 + id, prescription: SAMPLE_PRESCRIPTION };
  return { id, ...input, ...buildPrompts(input), createdAt: "2026-12-05T09:00:00.000Z", ...patch };
}

function batch(start: number, count: number, stamp = "2026-12-05T09:00:00.000Z") {
  return Array.from({ length: count }, (_, position) => record(start + position, {
    batchId: `batch:${start}`, batchPosition: position, batchSize: count, batchCreatedAt: stamp, createdAt: stamp,
  }));
}

function fixture() {
  const first = batch(1, 5, "2026-12-05T08:00:00.000Z");
  first[0].tags = ["Pombo"];
  first[1].tags = ["Driver"];
  first[2].tags = ["Jubair"];
  first[3].tags = ["driver"];
  first[4].tags = ["Pombo"];
  first[2].done = true;
  const single = record(6, { requestId: "single-click", createdAt: "2026-12-05T08:30:00.000Z", tags: ["Driver"] });
  const latest = batch(7, 2);
  latest[0].done = true;
  return [...latest.slice().reverse(), single, ...first.slice().reverse()];
}

function tagGroups(records: Generation[]) {
  const generations = collectGenerationGroups(records);
  const hits = searchHistory(records, "", "all").hits;
  return groupHistoryByTag(generations, hits);
}

test("Record stack contains every generation, including singles, not just the latest group", () => {
  const records = fixture();
  const groups = collectGenerationGroups(records);
  assert.deepEqual(groups.map((group) => group.records.map(({ id }) => id)), [[7, 8], [6], [1, 2, 3, 4, 5]]);
  assert.deepEqual(groups.map((group) => group.kind), ["batch", "single", "batch"]);
  assert.equal(new Set(groups.flatMap((group) => group.records.map(({ id }) => id))).size, records.length);
  const saved = normalizeWorkspace({ ...createDefaultWorkspace(), history: records });
  const rows = splitWorkspace(saved);
  assert.deepEqual(collectGenerationGroups(joinWorkspace(rows.header, rows.entries).history).map((group) => group.id), groups.map((group) => group.id));
  assert.deepEqual(collectGenerationGroups(parseBackupJson(JSON.stringify(saved)).history).map((group) => group.records.map(({ name }) => name)),
    groups.map((group) => group.records.map(({ name }) => name)));
});

test("nineteen saved batches show all thirty-eight records and distinct group/record counts", () => {
  const records = Array.from({ length: 19 }, (_, i) => batch(i * 2 + 1, 2)).flat().reverse();
  const groups = collectGenerationGroups(records);
  const searched = searchHistory(records, "", "all");
  const grouped = groupHistoryHits(groups, searched.hits);
  const rows = historyGroupRows(takeHistoryGroupPage(grouped, 100));
  assert.equal(groups.length, 19);
  assert.equal(rows.filter((row) => row.kind === "batch").length, 19);
  assert.equal(rows.filter((row) => row.kind === "record").length, 38);
  assert.equal(searched.counts.all, 38);
  assert.equal(grouped.flatMap((group) => group.hits).length, 38);
});

test("Rush stays globally contiguous across older/newer generations and separately generated names", () => {
  const records = fixture();
  records.find((item) => item.id === 2)!.tags = ["Rush"];
  records.find((item) => item.id === 4)!.tags = ["Rush"];
  records.find((item) => item.id === 6)!.tags = ["Rush"];
  const before = JSON.stringify(records);
  const grouped = tagGroups(records);
  assert.deepEqual(grouped.map(({ tags }) => tags[0] || "Untagged"), ["Jubair", "Pombo", "Rush", "Untagged"]);
  const rush = grouped.find(({ tags }) => tags[0] === "Rush")!;
  assert.deepEqual(rush.hits.map(({ item }) => item.id), [6, 2, 4], "different dates cannot put unrelated invoices between Rush matches");
  assert.deepEqual(rush.batches.map(({ batch: item }) => item.records.length), [1, 5], "generation boundaries stay nested inside the contiguous Rush section");
  assert.deepEqual(grouped[0].hits.map(({ item }) => item.id), [3]);
  assert.deepEqual(grouped[1].hits.map(({ item }) => item.id), [1, 5]);
  assert.deepEqual(grouped[3].hits.map(({ item }) => item.id), [7, 8]);
  const rows = globalTagRows(takeGlobalTagPage(grouped, 100));
  const rushHeading = rows.findIndex((row) => row.kind === "global-tag" && row.key === "rush");
  assert.ok(rushHeading > 0);
  const nextTagHeading = rows.findIndex((row, index) => index > rushHeading && row.kind === "global-tag");
  assert.ok(nextTagHeading > rushHeading);
  assert.deepEqual(rows.slice(rushHeading + 1, nextTagHeading).filter((row) => row.kind === "record").map((row) => row.kind === "record" ? row.hit.item.id : -1), [6, 2, 4]);
  assert.equal(new Set(grouped.flatMap((group) => group.hits.map(({ item }) => item.id))).size, records.length);
  assert.equal(JSON.stringify(records), before, "visual sorting never changes stored records");
});

test("multi-tag records appear in every matching global tag section but stay one invoice", () => {
  const records = batch(10, 6);
  records[0].tags = ["Driver", "Jubair"];
  records[1].tags = ["jubair", "DRIVER"];
  records[2].tags = [];
  records[3].tags = ["Driver"];
  records[4].tags = ["e", "é"];
  records[5].tags = ["é", "e"];
  const grouped = tagGroups(records);
  const driver = grouped.find(({ tags }) => tags[0] === "Driver")!;
  const jubair = grouped.find(({ tags }) => tags[0] === "Jubair")!;
  const untagged = grouped.find(({ tags }) => tags.length === 0)!;
  const accented = grouped.find(({ tags }) => tags[0] === "é")!;
  assert.deepEqual(driver.hits.map(({ item }) => item.id), [10, 11, 13]);
  assert.deepEqual(jubair.hits.map(({ item }) => item.id), [10, 11]);
  assert.deepEqual(untagged.hits.map(({ item }) => item.id), [12]);
  assert.deepEqual(accented.hits.map(({ item }) => item.id), [14, 15]);
  assert.equal(new Set(grouped.flatMap((group) => group.hits.map(({ item }) => item.id))).size, 6);
  assert.equal(grouped.reduce((count, group) => count + group.hits.length, 0), 10, "tag placements may exceed unique invoices by design");
  const rows = globalTagRows(takeGlobalTagPage(grouped, 100));
  const driverRows = rows.filter((row) => row.kind === "record" && row.activeTagKeys?.includes("driver"));
  assert.equal(driverRows.length, 3);
  assert.ok(driverRows.every((row) => row.kind === "record" && row.hit.item.id !== 12), "untagged records are not assigned to a tag section");
});

test("a selected tag filter only builds sections for that tag, even for multi-tag records", () => {
  const records = fixture();
  for (const id of [2, 4, 6]) records.find((item) => item.id === id)!.tags = ["Rush"];
  const generations = collectGenerationGroups(records);
  const hits = searchHistory(records, "", "all").hits;
  const rush = groupHistoryByTag(generations, hits, [], "rush");
  assert.deepEqual(rush.map(({ tags }) => tags), [["Rush"]]);
  assert.deepEqual(rush[0].hits.map(({ item }) => item.id), [6, 2, 4]);
});

test("status, date, search and tag filters compose without breaking global sections", () => {
  const records = fixture();
  const generations = collectGenerationGroups(records);
  const done = searchHistory(records, "", "done");
  assert.equal(done.counts.all, records.length);
  assert.equal(done.counts.done, 2);
  const groupedDone = groupHistoryByTag(generations, done.hits);
  assert.deepEqual(groupedDone.map(({ tags }) => tags[0] || "Untagged"), ["Jubair", "Untagged"]);
  assert.deepEqual(groupedDone.map((group) => group.hits.map(({ item }) => item.id)), [[3], [7]]);

  const drivers = records.filter((item) => item.tags?.some((tag) => tagKey(tag) === "driver"));
  const searched = searchHistory(drivers, "#6002", "all", { field: "added", from: "2026-12-05", to: "2026-12-05" });
  const filtered = groupHistoryByTag(generations, searched.hits);
  assert.equal(filtered.length, 1);
  assert.equal(filtered[0].tags[0], "Driver");
  assert.deepEqual(filtered[0].hits.map(({ item }) => item.id), [2]);
  assert.equal(filtered[0].hits[0].invoice.length > 0, true, "search highlights survive global grouping");
  const batchHeader = renderToStaticMarkup(createElement(HistoryTagBatchHeading, {
    group: filtered[0].batches[0], tagGroupKey: "Driver", selectedIds: new Set<number>(), disabled: false, onSelect: () => {},
  }));
  assert.match(batchHeader, /<b class="num">1<\/b> record/);
});

test("pagination keeps global tag sections contiguous and does not split generations", () => {
  const records = [...batch(1, 60), ...batch(61, 60), ...batch(121, 5)].reverse();
  const groups = groupHistoryByTag(collectGenerationGroups(records), searchHistory(records, "", "all").hits);
  assert.deepEqual(groups.map(({ tags }) => tags), [[]], "an untagged workspace has one final group");
  const page = takeGlobalTagPage(groups, 100);
  const rows = globalTagRows(page);
  assert.equal(rows.filter((row) => row.kind === "record").length, 125, "whole batches are included at the page boundary");
  assert.ok(page[0].batches.every((group) => group.hits.length === group.batch.records.length));
  assert.equal(takeGlobalTagPage([], 100).length, 0);

  const tagged = records.map((item, index) => ({ ...item, tags: [index % 2 ? "Rush" : "Driver"] }));
  const sortedTags = groupHistoryByTag(collectGenerationGroups(tagged), searchHistory(tagged, "", "all").hits);
  assert.deepEqual(sortedTags.map(({ tags }) => tags[0]), ["Driver", "Rush"]);
  const firstTagPage = takeGlobalTagPage(sortedTags, 60);
  assert.deepEqual(firstTagPage.map(({ tags }) => tags[0]), ["Driver"]);
  const nextTagPage = takeGlobalTagPage(sortedTags, 120);
  assert.deepEqual(nextTagPage.map(({ tags }) => tags[0]), ["Driver", "Rush"]);
});

test("archive, delete and tag edits do not alter generation identity", () => {
  const records = fixture();
  const edited = applyTagUpdates(records, new Map([[3, { add: ["Driver"], remove: ["Jubair"] }]]));
  const originalId = generationGroupId(records.find((item) => item.id === 3)!);
  assert.equal(generationGroupId(edited.find((item) => item.id === 3)!), originalId);
  const active = edited.filter((item) => item.id !== 7 && item.id !== 3);
  const groups = collectGenerationGroups(active);
  assert.equal(groups.length, 3);
  assert.equal(groups[0].kind, "batch", "a batch with one remaining invoice retains its identity");
  assert.equal(groups[2].id, originalId);
  assert.equal(collectGenerationGroups([record(8, { batchId: "older-batch" })])[0].kind, "batch", "older batches may not carry an original size");

  const sameTime = [record(1, { requestId: "click-a" }), record(2, { requestId: "click-b" })];
  assert.equal(collectGenerationGroups(normalizeWorkspace({ ...createDefaultWorkspace(), history: sameTime }).history).length, 2);
  assert.equal(collectGenerationGroups([record(1), record(2)]).length, 2, "unknown legacy singles are not merged by display code");
});

test("selection, Shift ranges and copying follow global tag section order without duplicate IDs", () => {
  const records = fixture();
  const globalTags = tagGroups(records);
  const order: Generation[] = [];
  const seen = new Set<number>();
  for (const group of globalTags) for (const hit of group.hits) {
    if (seen.has(hit.item.id)) continue;
    seen.add(hit.item.id);
    order.push(hit.item);
  }
  assert.deepEqual(order.map(({ id }) => id), [6, 2, 4, 3, 1, 5, 7, 8]);
  const selected = selectRange(new Set(), order.map(({ id }) => id), order[1].id, order[3].id);
  assert.deepEqual([...selected], [2, 4, 3]);
  const selectedRecords = selectedInViewOrder(records, order, selected);
  assert.equal(selectedText(selectedRecords, "names"), "BUYER 2\nBUYER 4\nBUYER 3");
  const allDrivers = globalTags.find(({ tags }) => tags[0] === "Driver")!.hits.map(({ item }) => item.id);
  assert.deepEqual(allDrivers, [6, 2, 4]);
  const singleSelected = setScopeSelection(selected, [6], true);
  const withoutDriver = setScopeSelection(singleSelected, allDrivers, false);
  assert.deepEqual([...withoutDriver], [3], "clearing one tag section preserves other selections");
});

test("browser-only generation gives every submit a durable group identity", () => {
  let ws = createDefaultWorkspace();
  ws.queue = Array.from({ length: 8 }, (_, i) => ({ ...ws.queue[0], id: i + 1 }));
  const input = { name: "FIRST BUYER", date: ws.settings.date, remark: ws.settings.remark };
  ws = commitLocalBatch(ws, Array.from({ length: 5 }, (_, i) => ({ ...input, name: `BATCH BUYER ${i}` })), input.date, input.remark);
  const first = applyLocalGeneration(ws, input);
  const second = applyLocalGeneration(first.workspace, { ...input, name: "SECOND BUYER" });
  assert.ok(first.generation.requestId);
  assert.notEqual(first.generation.requestId, second.generation.requestId);
  const grouped = collectGenerationGroups(normalizeWorkspace(second.workspace).history);
  assert.deepEqual(grouped.map((group) => group.records.length), [1, 1, 5]);
});

test("the tag control explicitly describes global grouping and multi-tag placements", () => {
  const noop = () => {};
  const markup = renderToStaticMarkup(createElement(BatchActions, {
    scopeLabel: "Select all matching", scopeCount: 38, scopeSelected: 0, selectedCount: 0, saving: false,
    canChange: true, copied: null, view: "batch", onViewChange: noop, batchCount: 19,
    withinBatchOrder: "tags", onBatchOrderChange: noop, onScope: noop, onClear: noop, onCopy: noop,
    onStatus: noop, onTags: noop, onArchive: noop, onExport: noop, onDelete: noop,
  }));
  assert.match(markup, /Select all matching \(38\)/);
  assert.match(markup, /Group globally by tag/);
  assert.match(markup, /Tags are the primary sections across all generations/);
  assert.match(markup, /multi-tag invoice appears in every matching tag section/);
  assert.doesNotMatch(markup, /Choose saved batch|Latest ·|Saved batch/);
  assert.doesNotMatch(markup, /Actions for selected invoices/);

  const group = tagGroups(fixture())[0];
  const tagHeading = renderToStaticMarkup(createElement(HistoryTagHeading, {
    group, selectedIds: new Set<number>(), disabled: false, colors: new Map(), onSelect: noop,
  }));
  assert.match(tagHeading, /Driver/);
  assert.match(tagHeading, /3 records/);
});

test("Records is the landing tab and defaults to All records on startup, backup restore, and workspace switch", async () => {
  const { readFileSync } = await import("node:fs");
  const pageSource = readFileSync("src/app/page.tsx", "utf8");
  assert.match(pageSource, /useState<Tab>\("history"\)/, "the app must land on the Records tab");
  assert.doesNotMatch(pageSource, /useState<Tab>\("generate"\)/);
  assert.match(pageSource, /useState<HistoryView>\("all"\)/, "Records must default to All records, not the Record stack");
  assert.doesNotMatch(pageSource, /useState<HistoryView>\("batch"\)/);
});