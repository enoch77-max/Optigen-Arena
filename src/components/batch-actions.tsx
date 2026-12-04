"use client";

import { useEffect, useId, useRef, useState } from "react";
import type { KeyboardEvent as ReactKeyboardEvent } from "react";
import { Archive, ArchiveRestore, Banknote, Check, CheckCheck, Copy, FileDown, ListChecks, LoaderCircle, MoreHorizontal, Sparkles, Tag, Trash2, Users, X } from "lucide-react";
import type { CopySelection } from "../lib/batch-management";
import { batchLabel, type BatchGroup } from "../lib/batch-groups";
import "./batch-actions.css";

export type HistoryView = "all" | "batch" | "archive";

type Props = {
  scopeLabel: string;
  scopeCount: number;
  scopeSelected: number;
  selectedCount: number;
  /** A background save is in flight. Shows a small spinner; never disables or moves controls. */
  saving: boolean;
  canChange: boolean;
  copied: string | null;
  /** Optional History view filter ("All records" / "Batches" / "Archive"). Filtering never selects rows. */
  view?: HistoryView;
  onViewChange?: (view: HistoryView) => void;
  batches?: BatchGroup[];
  archivedCount?: number;
  /** How many of the selected invoices currently show AI used (Done counts as used). */
  aiSelectedCount?: number;
  /** How many of the selected invoices are currently Done / Paid. */
  doneSelectedCount?: number;
  paidSelectedCount?: number;
  selectedBatchId?: string | null;
  onBatchChange?: (id: string) => void;
  canSaveBatch?: boolean;
  onCreateBatch?: () => void;
  onScope: (checked: boolean) => void;
  onClear: () => void;
  onCopy: (kind: CopySelection) => void;
  onStatus: (patch: { done?: boolean; paid?: boolean; aiGenerated?: boolean }) => void;
  onTags: () => void;
  onArchive: () => void;
  onExport: () => void;
  onDelete: () => void;
};

/** A compact, icon-first toolbar for actions on explicitly selected records. */
export function BatchActions({
  scopeLabel, scopeCount, scopeSelected, selectedCount, saving, canChange, copied,
  view, onViewChange, batches = [], archivedCount = 0, aiSelectedCount = 0, doneSelectedCount = 0, paidSelectedCount = 0, selectedBatchId = null, onBatchChange,
  canSaveBatch = false, onCreateBatch, onScope, onClear, onCopy, onStatus, onTags, onArchive, onExport, onDelete,
}: Props) {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const menuId = useId();
  const all = scopeCount > 0 && scopeSelected === scopeCount;
  const some = scopeSelected > 0 && !all;
  const outside = Math.max(0, selectedCount - scopeSelected);
  const idle = selectedCount === 0;

  useEffect(() => {
    if (idle) setOpen(false);
  }, [idle]);

  useEffect(() => {
    if (!open) return;
    const outsideClick = (event: PointerEvent) => { if (!root.current?.contains(event.target as Node)) setOpen(false); };
    const escape = (event: KeyboardEvent) => { if (event.key === "Escape") setOpen(false); };
    document.addEventListener("pointerdown", outsideClick);
    document.addEventListener("keydown", escape);
    return () => { document.removeEventListener("pointerdown", outsideClick); document.removeEventListener("keydown", escape); };
  }, [open]);

  const action = (fn: () => void) => { setOpen(false); fn(); };
  // Each status is one toggle for both directions: when every selected invoice
  // already has it, the next click clears it; otherwise (none or mixed) it marks
  // them all. This mirrors the single-invoice chips.
  const allAi = selectedCount > 0 && aiSelectedCount >= selectedCount;
  const allDone = selectedCount > 0 && doneSelectedCount >= selectedCount;
  const allPaid = selectedCount > 0 && paidSelectedCount >= selectedCount;
  const mixedAi = aiSelectedCount > 0 && !allAi;
  const mixedDone = doneSelectedCount > 0 && !allDone;
  const mixedPaid = paidSelectedCount > 0 && !allPaid;
  // Only exclusive operations (generate, delete, restore) disable controls, via canChange.
  const ready = canChange;

  function navigateToolbar(event: ReactKeyboardEvent<HTMLDivElement>) {
    if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key) || (event.target as HTMLElement).closest(".bulk-menu")) return;
    const controls = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>(".bulk-summary-clear, .bulk-controls > .bulk-icon, .bulk-more > .bulk-icon"))
      .filter((button) => !button.disabled && button.getClientRects().length > 0);
    const index = controls.indexOf(event.target as HTMLButtonElement);
    if (index < 0 || !controls.length) return;
    event.preventDefault();
    const next = event.key === "Home" ? 0 : event.key === "End" ? controls.length - 1
      : event.key === "ArrowRight" ? (index + 1) % controls.length : (index - 1 + controls.length) % controls.length;
    controls[next].focus();
  }

  return (
    <section className={`bulk-panel ${idle ? "" : "has-selection"}`} aria-label="Selection and batch actions">
      <div className="bulk-panel-top">
        {view && onViewChange && (
          <div className="seg bulk-mode" role="group" aria-label="History view">
            <button type="button" aria-pressed={view === "all"} title="Show every saved invoice" onClick={() => onViewChange("all")}>
              <ListChecks size={13} />
              <span>All records</span>
            </button>
            <button type="button" aria-pressed={view === "batch"} title="Filter to a saved batch" onClick={() => onViewChange("batch")}>
              <Users size={13} />
              <span>Batches</span>
              <span className="bulk-mode-count">{batches.length}</span>
            </button>
            <button type="button" className="bulk-mode-archive" aria-pressed={view === "archive"} title="Find and restore archived invoices" onClick={() => onViewChange("archive")}>
              <Archive size={13} />
              <span>Archive</span>
              <span className="bulk-mode-count">{archivedCount}</span>
            </button>
          </div>
        )}
        <label className="bulk-select-all">
          <input type="checkbox" className="bulk-checkbox" checked={all} disabled={!scopeCount}
            ref={(element) => { if (element) element.indeterminate = some; }}
            onChange={(event) => onScope(event.target.checked)} aria-label={`${scopeLabel} (${scopeCount})`} />
          <span>{scopeLabel} <span className="bulk-scope-count">({scopeCount})</span></span>
        </label>
      </div>
      {view === "batch" && onBatchChange && batches.length > 0 && <div className="bulk-batch-picker">
        <label htmlFor={`${menuId}-batches`}>Saved batch</label>
        <select id={`${menuId}-batches`} aria-label="Choose saved batch" value={selectedBatchId ?? ""} onChange={(event) => onBatchChange(event.target.value)}>
          {!selectedBatchId && <option value="" disabled>Choose a saved batch</option>}
          {batches.map((batch, index) => <option key={batch.id} value={batch.id}>{index === 0 ? "Latest · " : ""}{batchLabel(batch)}</option>)}
        </select>
        <span className="bulk-batch-total">{batches.length} {batches.length === 1 ? "batch" : "batches"}</span>
      </div>}
      {view === "batch" && batches.length === 0 && <p className="bulk-mode-note">No saved batches yet. Generate names in Batch, or select older records in All records and save them as a batch.</p>}
      {selectedCount > 0 && <div className="bulk-panel-bottom" role="toolbar" aria-label="Actions for selected invoices" onKeyDown={navigateToolbar}>
        <div className="bulk-summary" aria-live="polite">
          <span className="bulk-summary-count"><strong>{selectedCount}</strong> selected</span>
          {outside > 0 && <span className="bulk-hidden">({outside} outside this view)</span>}
          <span className="bulk-saving-indicator" role={saving ? "status" : undefined} aria-hidden={!saving}>
            {saving && <><LoaderCircle size={13} className="spin" /><span className="sr-only">Saving selected invoices</span></>}
          </span>
          <button type="button" className="bulk-summary-clear" onClick={onClear} aria-label="Clear selection" title="Clear selection">
            <X size={15} aria-hidden="true" />
          </button>
        </div>
        <div className="bulk-controls">
          <button type="button" className="bulk-icon bulk-icon-tag" disabled={!ready} onClick={onTags} aria-haspopup="dialog"
            aria-label="Tag selected invoices" title="Tag selected invoices">
            <Tag size={17} aria-hidden="true" />
          </button>
          <button type="button" className={`bulk-icon ${view === "archive" ? "" : "bulk-icon-danger"}`} disabled={!ready} onClick={onArchive}
            aria-label={view === "archive" ? "Restore selected invoices" : "Archive selected invoices"}
            title={view === "archive" ? "Restore selected invoices" : "Archive selected invoices"}>
            {view === "archive" ? <ArchiveRestore size={17} aria-hidden="true" /> : <Archive size={17} aria-hidden="true" />}
          </button>
          <span className="bulk-divider" aria-hidden="true" />
          <button type="button" className={`bulk-icon bulk-status-action ${allDone ? "is-on" : mixedDone ? "is-mixed" : ""}`} disabled={!ready}
            onClick={() => onStatus({ done: !allDone })} aria-pressed={mixedDone ? "mixed" : allDone}
            aria-label="Done for selected invoices" title={allDone ? "Mark selected invoices as not done" : "Mark selected invoices as done"}>
            <CheckCheck size={17} aria-hidden="true" />
          </button>
          <button type="button" className={`bulk-icon bulk-status-action bulk-ai-action ${allAi ? "is-on" : mixedAi ? "is-mixed" : ""}`} disabled={!ready}
            onClick={() => onStatus({ aiGenerated: !allAi })} aria-pressed={mixedAi ? "mixed" : allAi}
            aria-label="Prompt used for selected invoices" title={allAi ? "Clear prompt used on selected invoices" : "Mark selected prompts as used"}>
            <Sparkles size={17} aria-hidden="true" />
          </button>
          <button type="button" className={`bulk-icon bulk-status-action ${allPaid ? "is-on" : mixedPaid ? "is-mixed" : ""}`} disabled={!ready}
            onClick={() => onStatus({ paid: !allPaid })} aria-pressed={mixedPaid ? "mixed" : allPaid}
            aria-label="Paid for selected invoices" title={allPaid ? "Mark selected invoices as unpaid" : "Mark selected invoices as paid"}>
            <Banknote size={17} aria-hidden="true" />
          </button>
          <span className="bulk-divider" aria-hidden="true" />
          <button type="button" className={`bulk-icon bulk-copy ${copied === "one" ? "is-copied" : ""}`} onClick={() => onCopy("one")}
            aria-label={copied === "one" ? "Prompt 1 copied" : "Copy prompt 1 for selected invoices"} title={copied === "one" ? "Copied prompt 1" : "Copy prompt 1"}>
            {copied === "one" ? <Check size={16} aria-hidden="true" /> : <Copy size={16} aria-hidden="true" />}<span className="bulk-copy-number" aria-hidden="true">1</span>
          </button>
          <button type="button" className={`bulk-icon bulk-copy ${copied === "two" ? "is-copied" : ""}`} onClick={() => onCopy("two")}
            aria-label={copied === "two" ? "Prompt 2 copied" : "Copy prompt 2 for selected invoices"} title={copied === "two" ? "Copied prompt 2" : "Copy prompt 2"}>
            {copied === "two" ? <Check size={16} aria-hidden="true" /> : <Copy size={16} aria-hidden="true" />}<span className="bulk-copy-number" aria-hidden="true">2</span>
          </button>
          <button type="button" className={`bulk-icon bulk-copy-names ${copied === "names" ? "is-copied" : ""}`} onClick={() => onCopy("names")}
            aria-label={copied === "names" ? "Names copied" : "Copy selected buyer names"} title={copied === "names" ? "Copied names" : "Copy names"}>
            {copied === "names" ? <Check size={17} aria-hidden="true" /> : <Users size={17} aria-hidden="true" />}
          </button>
          <div className="bulk-more" ref={root}>
            <button type="button" className={`bulk-icon ${open ? "is-open" : ""}`} onClick={() => setOpen(!open)} aria-expanded={open} aria-controls={open ? menuId : undefined}
              aria-label="More selection actions" title="More actions">
              <MoreHorizontal size={18} aria-hidden="true" />
            </button>
            {open && <div className="bulk-menu" id={menuId} role="group" aria-label="More batch actions">
              {canSaveBatch && onCreateBatch && <button type="button" disabled={!ready} onClick={() => action(onCreateBatch)}><Users size={14} /> Save as batch</button>}
              <button type="button" className="bulk-menu-copy-names" onClick={() => action(() => onCopy("names"))}><Users size={14} /> Copy names</button>
              <button type="button" onClick={() => action(() => onCopy("both"))}><Copy size={14} /> Copy both prompts</button>
              <button type="button" onClick={() => action(onExport)}><FileDown size={14} /> Export selected CSV</button>
              <span className="bulk-menu-rule" />
              <button type="button" className="bulk-menu-danger" disabled={!ready} onClick={() => action(onDelete)}><Trash2 size={14} /> Delete selected permanently...</button>
            </div>}
          </div>
        </div>
      </div>}
    </section>
  );
}
