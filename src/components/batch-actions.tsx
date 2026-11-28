"use client";

import { useEffect, useId, useRef, useState } from "react";
import { Banknote, Check, CheckCheck, CheckSquare, ChevronDown, Circle, Copy, FileDown, ListChecks, LoaderCircle, MoreHorizontal, Tag, Trash2, Users, X } from "lucide-react";
import { SELECTION_MODES, type CopySelection, type SelectionMode } from "../lib/batch-management";
import { batchLabel, type BatchGroup } from "../lib/batch-groups";
import "./batch-actions.css";

type Props = {
  scopeLabel: string;
  scopeCount: number;
  scopeSelected: number;
  selectedCount: number;
  saving: boolean;
  canChange: boolean;
  copied: string | null;
  mode: SelectionMode;
  batchCount: number;
  batches: BatchGroup[];
  selectedBatchId: string | null;
  onBatchChange: (id: string) => void;
  onCreateBatch: () => void;
  onModeChange: (mode: SelectionMode) => void;
  onScope: (checked: boolean) => void;
  onClear: () => void;
  onCopy: (kind: CopySelection) => void;
  onStatus: (patch: { done?: boolean; paid?: boolean }) => void;
  onTags: () => void;
  onExport: () => void;
  onDelete: () => void;
};

export function BatchActions({ scopeLabel, scopeCount, scopeSelected, selectedCount, saving, canChange, copied, mode, batchCount, batches, selectedBatchId, onBatchChange, onCreateBatch, onModeChange, onScope, onClear, onCopy, onStatus, onTags, onExport, onDelete }: Props) {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const menuId = useId();
  const all = scopeCount > 0 && scopeSelected === scopeCount;
  const some = scopeSelected > 0 && !all;
  const outside = Math.max(0, selectedCount - scopeSelected);

  useEffect(() => {
    if (!open) return;
    const outsideClick = (event: PointerEvent) => { if (!root.current?.contains(event.target as Node)) setOpen(false); };
    const escape = (event: KeyboardEvent) => { if (event.key === "Escape") setOpen(false); };
    document.addEventListener("pointerdown", outsideClick);
    document.addEventListener("keydown", escape);
    return () => { document.removeEventListener("pointerdown", outsideClick); document.removeEventListener("keydown", escape); };
  }, [open]);

  const action = (fn: () => void) => { setOpen(false); fn(); };
  return (
    <section className={`bulk-panel ${selectedCount ? "has-selection" : ""}`} aria-label="Batch management">
      <div className="bulk-panel-top">
        <div className="seg bulk-mode" role="group" aria-label="Selection mode">
          {SELECTION_MODES.map((option) => (
            <button type="button" key={option.key} aria-pressed={mode === option.key} title={option.title} onClick={() => onModeChange(option.key)}>
              {option.key === "all" ? <ListChecks size={13} /> : option.key === "batch" ? <Users size={13} /> : <CheckSquare size={13} />}
              <span>{option.label}</span>
              {option.key === "batch" && <span className="bulk-mode-count">{batchCount}</span>}
            </button>
          ))}
        </div>
        {mode === "custom" && <label className="bulk-select-all">
          <input type="checkbox" className="bulk-checkbox" checked={all} disabled={!scopeCount}
            ref={(element) => { if (element) element.indeterminate = some; }}
            onChange={(event) => onScope(event.target.checked)} aria-label={`${scopeLabel} (${scopeCount})`} />
          <span>{scopeLabel} <span className="bulk-scope-count">({scopeCount})</span></span>
        </label>}
        {selectedCount > 0 && <div className="bulk-count" aria-live="polite"><ListChecks size={14} /> <strong>{selectedCount} selected</strong>
          {outside > 0 && <span className="bulk-hidden">· {outside} outside this view</span>}
        </div>}
        {selectedCount > 0 && <button type="button" className="bulk-clear" onClick={onClear}><X size={13} /> Clear selection</button>}
      </div>
      {mode === "batch" && batches.length > 0 && <div className="bulk-batch-picker">
        <label htmlFor={`${menuId}-batches`}>Saved batch</label>
        <select id={`${menuId}-batches`} aria-label="Choose saved batch" value={selectedBatchId ?? ""} onChange={(event) => onBatchChange(event.target.value)}>
          {!selectedBatchId && <option value="" disabled>Choose a saved batch</option>}
          {batches.map((batch, index) => <option key={batch.id} value={batch.id}>{index === 0 ? "Latest · " : ""}{batchLabel(batch)}</option>)}
        </select>
        <span className="bulk-batch-total">{batches.length} {batches.length === 1 ? "batch" : "batches"}</span>
      </div>}
      {mode === "batch" && batchCount === 0 && <p className="bulk-mode-note">{batches.length ? "This batch is no longer available. Choose another saved batch above." : "No saved batches found. Generate names in Batch, or select older records in Custom and save them as a batch."}</p>}
      {selectedCount > 0 && <div className="bulk-panel-bottom">
        <div className="bulk-buttons">
          <button type="button" className={`btn bulk-copy ${copied === "one" ? "done" : ""}`} onClick={() => onCopy("one")}>
            {copied === "one" ? <Check size={14} /> : <Copy size={14} />} {copied === "one" ? "Copied" : "Copy prompt 1"}
          </button>
          <button type="button" className={`btn bulk-copy ${copied === "two" ? "done" : ""}`} onClick={() => onCopy("two")}>
            {copied === "two" ? <Check size={14} /> : <Copy size={14} />} {copied === "two" ? "Copied" : "Copy prompt 2"}
          </button>
          <button type="button" className={`btn bulk-copy bulk-copy-names ${copied === "names" ? "done" : ""}`} onClick={() => onCopy("names")} title="Copy every selected buyer name, one per line">
            {copied === "names" ? <Check size={14} /> : <Users size={14} />} {copied === "names" ? "Copied" : "Copy names"}
          </button>
          {mode === "custom" && <button type="button" className="btn bulk-save-batch" disabled={!canChange || saving} onClick={onCreateBatch} title="Save these older ungrouped records as a batch">
            <Users size={14} /> Save as batch
          </button>}
          <span className="bulk-divider" aria-hidden="true" />
          <button type="button" className="btn bulk-status-action" disabled={!canChange || saving} onClick={() => onStatus({ done: true })}>
            <CheckCheck size={15} /> Mark done
          </button>
          <button type="button" className="btn bulk-status-action" disabled={!canChange || saving} onClick={() => onStatus({ paid: true })}>
            <Banknote size={15} /> Mark paid
          </button>
          <button type="button" className="btn bulk-edit-tags" disabled={!canChange || saving} onClick={onTags} aria-haspopup="dialog" title="Add or remove tags on the selected records">
            <Tag size={14} /> Edit tags
          </button>
          <div className="bulk-more" ref={root}>
            <button type="button" className="btn" onClick={() => setOpen(!open)} aria-expanded={open} aria-controls={open ? menuId : undefined}>
              <MoreHorizontal size={15} /> More <ChevronDown size={12} />
            </button>
            {open && <div className="bulk-menu" id={menuId} role="group" aria-label="More batch actions">
              <span className="bulk-menu-label">Update status</span>
              <button type="button" disabled={!canChange || saving} onClick={() => action(() => onStatus({ done: false }))}><Circle size={14} /> Mark pending</button>
              <button type="button" disabled={!canChange || saving} onClick={() => action(() => onStatus({ paid: false }))}><Banknote size={14} /> Mark unpaid</button>
              <span className="bulk-menu-rule" />
              <button type="button" onClick={() => action(() => onCopy("both"))}><Copy size={14} /> Copy both prompts</button>
              <button type="button" disabled={saving} onClick={() => action(onExport)}><FileDown size={14} /> Export selected CSV</button>
              <span className="bulk-menu-rule" />
              <button type="button" className="bulk-menu-danger" disabled={!canChange || saving} onClick={() => action(onDelete)}><Trash2 size={14} /> Delete selected…</button>
            </div>}
          </div>
        </div>
        {saving && <span className="bulk-saving" role="status"><LoaderCircle size={13} className="spin" /> Saving changes…</span>}
      </div>}
    </section>
  );
}
