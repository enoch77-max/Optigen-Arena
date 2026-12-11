import assert from "node:assert/strict";
import test from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { BatchActions } from "../src/components/batch-actions";
import { RecordStackLanding } from "../src/components/record-stack-landing";
import { ViewTabs } from "../src/components/view-tabs";
import { collectGenerationGroups } from "../src/lib/history-groups";
import { type Generation } from "../src/lib/local-store";
import { buildPrompts, SAMPLE_PRESCRIPTION } from "../src/lib/prescriptions";

function record(id: number, patch: Partial<Generation> = {}): Generation {
  const input = {
    name: `BUYER ${id}`,
    date: "2026-12-04",
    remark: "Photochromic",
    invoiceNumber: 6000 + id,
    prescription: SAMPLE_PRESCRIPTION,
  };
  return { id, ...input, ...buildPrompts(input), createdAt: "2026-12-05T09:00:00.000Z", ...patch };
}

/** Five records across three stacks: [4,5] together, 3 alone, [1,2] together. */
function fixture(): Generation[] {
  const older = [record(1, { batchId: "batch:1", batchPosition: 0, batchSize: 2, tags: ["Driver"] }),
    record(2, { batchId: "batch:1", batchPosition: 1, batchSize: 2, tags: ["Driver"] })];
  const single = record(3, { requestId: "single", tags: ["Jubair"], createdAt: "2026-12-05T08:30:00.000Z" });
  const latest = [record(4, { batchId: "batch:2", batchPosition: 0, batchSize: 2 }), record(5, { batchId: "batch:2", batchPosition: 1, batchSize: 2 })];
  return [...latest.reverse(), single, ...older.reverse()];
}

function renderLanding(records = fixture(), tagGroups = [{ tag: "Driver", count: 2 }, { tag: "Jubair", count: 1 }]) {
  return renderToStaticMarkup(createElement(RecordStackLanding, {
    records,
    stacks: collectGenerationGroups(records),
    tagGroups,
    archivedCount: 3,
    colors: new Map([["driver", 218], ["jubair", 158]]),
    onNewPrompt: () => {},
    onSearch: () => {},
    onViewAll: () => {},
    onOpenStack: () => {},
    onOpenTag: () => {},
  }));
}

const stat = (markup: string, label: string, value: number) => {
  const escaped = label.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  assert.ok(
    markup.includes(`<span class="stack-stat-value num">${value}</span><span class="stack-stat-label">${label}</span>`),
    `stat ${label} must show ${value}, got: ${markup.match(new RegExp(`stack-stat-value num">(\\d+)</span><span class="stack-stat-label">${escaped}`))?.[1] ?? "missing"}`,
  );
};

test("the Record Stack landing page names its sections and reports real workspace totals", () => {
  const markup = renderLanding();
  assert.match(markup, /Record Stack/, "the landing page is explicitly labelled Record Stack");
  assert.match(markup, /Every record keeps the stack it was generated in\./);
  assert.match(markup, /Names generated together stay together\./);

  stat(markup, "Records", 5);
  stat(markup, "Stacks", 3);
  stat(markup, "Tag stacks", 2);
  stat(markup, "Archived", 3);

  assert.match(markup, /<h3>Stacks<\/h3>/);
  assert.match(markup, /View all records/);
  assert.match(markup, /New prompt/);
  assert.match(markup, /Search records/);
  assert.match(markup, /Generated together/);
  assert.match(markup, /Single generation/);
  assert.match(markup, /BUYER 1/);
  assert.match(markup, /Driver/);
  assert.match(markup, /Jubair/);
});

test("each stack tile carries its own invoice range, names and count", () => {
  const markup = renderLanding();
  assert.match(markup, /class="stack-tile-invoice num">#6004 - #6005<\/span>/);
  assert.match(markup, /<b class="num">2 records<\/b>/);
  assert.match(markup, /<b class="num">1 record<\/b>/);
  assert.doesNotMatch(markup, /Show all \d+ stacks/, "three stacks fit without a overflow control");
});

test("the stack grid offers an overflow control only when stacks are hidden", () => {
  const records = Array.from({ length: 9 }, (_, index) =>
    record(index + 1, { batchId: `batch:${index}`, batchPosition: 0, batchSize: 1 }));
  const markup = renderLanding(records, [{ tag: "Driver", count: 9 }]);
  assert.match(markup, /Show all 9 stacks/);
});

test("the landing page handles an empty workspace without inventing content", () => {
  const markup = renderLanding([], []);
  assert.match(markup, /Record Stack/);
  assert.doesNotMatch(markup, /stack-card-name/);
  stat(markup, "Records", 0);
  stat(markup, "Stacks", 0);
  stat(markup, "Tag stacks", 0);
  assert.doesNotMatch(markup, /Show all \d+ stacks/);
});

test("sections are named Add, Eye Value and Records, with Records first", () => {
  const noop = () => {};
  const tabs = renderToStaticMarkup(createElement(ViewTabs, {
    tab: "history", onChange: noop, queueCount: 7, historyCount: 8, loading: false, placement: "top",
  }));
  assert.match(tabs, />Add</);
  assert.match(tabs, />Eye Value</);
  assert.match(tabs, />Records</);
  assert.ok(tabs.indexOf(">Records<") < tabs.indexOf(">Add<"), "Records is the first tab");
  assert.ok(tabs.indexOf(">Add<") < tabs.indexOf(">Eye Value<"), "Add comes before Eye Value");
  assert.doesNotMatch(tabs, />Generate</);
  assert.doesNotMatch(tabs, />Queue</);
  assert.doesNotMatch(tabs, />History</);

  const controls = renderToStaticMarkup(createElement(BatchActions, {
    scopeLabel: "Select all matching", scopeCount: 5, scopeSelected: 0, selectedCount: 0, saving: false,
    canChange: true, copied: null, view: "batch", onViewChange: noop, batchCount: 3,
    withinBatchOrder: "generation", onBatchOrderChange: noop, onScope: noop, onClear: noop, onCopy: noop,
    onStatus: noop, onTags: noop, onArchive: noop, onExport: noop, onDelete: noop,
  }));
  assert.match(controls, /Record stack/);
  assert.doesNotMatch(controls, />Batches</);
});
