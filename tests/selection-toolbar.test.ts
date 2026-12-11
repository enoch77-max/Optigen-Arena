import assert from "node:assert/strict";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import test from "node:test";
import { BatchActions } from "../src/components/batch-actions";

function toolbar(selectedCount: number, counts: { done?: number; ai?: number; paid?: number } = {}, archived = false, withViewSwitcher = false) {
  const noop = () => {};
  return renderToStaticMarkup(createElement(BatchActions, {
    scopeLabel: "Select all matching",
    scopeCount: 5,
    scopeSelected: selectedCount,
    selectedCount,
    saving: false,
    canChange: true,
    copied: null,
    view: archived ? "archive" : "all",
    ...(withViewSwitcher ? { onViewChange: noop, batchCount: 0, archivedCount: 3 } : {}),
    doneSelectedCount: counts.done,
    aiSelectedCount: counts.ai,
    paidSelectedCount: counts.paid,
    onScope: noop,
    onClear: noop,
    onCopy: noop,
    onStatus: noop,
    onTags: noop,
    onArchive: noop,
    onExport: noop,
    onDelete: noop,
  }));
}

test("selection actions appear only after records are explicitly selected", () => {
  const idle = toolbar(0);
  assert.doesNotMatch(idle, /aria-label="Actions for selected invoices"/);
  assert.doesNotMatch(idle, /aria-label="Tag selected invoices"/);
  const selected = toolbar(2);
  for (const label of ["Actions for selected invoices", "Clear selection", "Tag selected invoices",
    "Archive selected invoices", "Done for selected invoices", "Prompt used for selected invoices",
    "Paid for selected invoices", "Copy prompt 1 for selected invoices", "Copy prompt 2 for selected invoices",
    "Copy selected buyer names", "More selection actions"]) {
    assert.ok(selected.includes(`aria-label="${label}"`), `${label} is available to assistive technology`);
  }
});

test("mixed selections are indicated without being treated as all selected", () => {
  const mixed = toolbar(2, { done: 1, ai: 1, paid: 0 });
  assert.match(mixed, /aria-pressed="mixed" aria-label="Done for selected invoices"/);
  assert.match(mixed, /aria-pressed="mixed" aria-label="Prompt used for selected invoices"/);
  assert.match(mixed, /aria-pressed="false" aria-label="Paid for selected invoices"/);
  const all = toolbar(2, { done: 2, ai: 2, paid: 2 });
  assert.match(all, /aria-pressed="true" aria-label="Done for selected invoices"/);
  assert.match(all, /aria-pressed="true" aria-label="Prompt used for selected invoices"/);
  assert.match(all, /aria-pressed="true" aria-label="Paid for selected invoices"/);
});

test("the archive view exposes a restore action", () => {
  const archived = toolbar(1, {}, true);
  assert.ok(archived.includes('aria-label="Restore selected invoices"'));
  assert.ok(!archived.includes('aria-label="Archive selected invoices"'));
});

test("archive controls are red and the Archive view is offered with its count", () => {
  const idle = toolbar(0, {}, false, true);
  assert.match(idle, /class="bulk-mode-archive"[^>]*aria-pressed="false"/, "Archive tab is present");
  assert.match(idle, /<span class="bulk-mode-count">3<\/span>/, "Archive tab shows the archived count");
  const selected = toolbar(1, {}, false, true);
  assert.match(selected, /class="bulk-icon bulk-icon-danger"[\s\S]{0,200}aria-label="Archive selected invoices"/, "archive action is marked red");
  const archived = toolbar(1, {}, true, true);
  assert.match(archived, /aria-label="Restore selected invoices"/);
  assert.doesNotMatch(archived, /bulk-icon-danger/, "restore is not styled as archive");
});