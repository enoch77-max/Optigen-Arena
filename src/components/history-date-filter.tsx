"use client";

import { useEffect, useId, useRef, useState } from "react";
import { CalendarDays, Check, ChevronDown, X } from "lucide-react";
import { ALL_HISTORY_DATES, quickDays, shortDay, type HistoryDateRange } from "../lib/history-dates";
import { isValidDate } from "../lib/prescriptions";

export function HistoryDateFilter({ value, onChange }: { value: HistoryDateRange; onChange: (range: HistoryDateRange) => void }) {
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState(value);
  const [rangeMode, setRangeMode] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const id = useId();
  const active = !!(value.from || value.to);
  const invalidOrder = !!(rangeMode && draft.from && draft.to && draft.from > draft.to);
  const datesValid = (!draft.from || isValidDate(draft.from)) && (!draft.to || isValidDate(draft.to));
  const canApply = !invalidOrder && datesValid && (rangeMode ? !!(draft.from || draft.to) : !!draft.from);
  const label = value.field === "added" ? "Added" : "Invoice date";
  const summary = !active ? "Date filter" : value.from === value.to ? `${label}: ${shortDay(value.from)}` :
    `${label}: ${value.from ? shortDay(value.from) : "Any"} – ${value.to ? shortDay(value.to) : "Any"}`;

  function apply(next: HistoryDateRange) {
    onChange(next);
    setOpen(false);
    trigger.current?.focus();
  }

  useEffect(() => {
    if (!open) return;
    const outside = (event: PointerEvent) => { if (!root.current?.contains(event.target as Node)) setOpen(false); };
    const escape = (event: KeyboardEvent) => {
      if (event.key === "Escape") { setOpen(false); trigger.current?.focus(); }
    };
    document.addEventListener("pointerdown", outside);
    document.addEventListener("keydown", escape);
    return () => { document.removeEventListener("pointerdown", outside); document.removeEventListener("keydown", escape); };
  }, [open]);

  return <div className="history-date-control" ref={root}>
    <button type="button" className={`btn history-date-trigger ${active ? "applied" : ""}`} ref={trigger}
      aria-label={`Filter history by date${active ? `: ${summary}` : ""}`} aria-expanded={open}
      aria-haspopup="dialog" aria-controls={open ? id : undefined} title={summary}
      onClick={() => { setDraft(value); setRangeMode(active && value.from !== value.to); setOpen(!open); }}>
      <CalendarDays size={14} aria-hidden="true" /> <span>{summary}</span><ChevronDown size={12} aria-hidden="true" />
    </button>
    {active && <button type="button" className="date-filter-clear" aria-label="Clear date filter" title="Clear date filter" onClick={() => apply(ALL_HISTORY_DATES)}><X size={13} /></button>}
    {open && <div id={id} role="dialog" aria-label="Choose history date filter" className="date-filter-panel">
      <div className="date-filter-title"><CalendarDays size={15} /> Filter by date</div>
      <div className="date-basis"><label htmlFor={`${id}-field`}>Use</label><select id={`${id}-field`} value={draft.field}
        onChange={(e) => setDraft({ ...draft, field: e.target.value as HistoryDateRange["field"] })}>
        <option value="added">Date added</option><option value="invoice">Invoice date</option>
      </select></div>
      <div className="date-shortcuts">
        {([['Today', 1, 0], ['Yesterday', 1, 1], ['Last 7 days', 7, 0], ['Last 30 days', 30, 0]] as const).map(([name, days, offset]) =>
          <button key={name} type="button" className="mini" onClick={() => apply({ field: draft.field, ...quickDays(days, offset) })}>{name}</button>)}
      </div>
      <div className="seg date-mode" role="group" aria-label="Date selection">
        <button type="button" aria-pressed={!rangeMode} onClick={() => { setRangeMode(false); setDraft({ ...draft, to: draft.from }); }}>One day</button>
        <button type="button" aria-pressed={rangeMode} onClick={() => setRangeMode(true)}>Range</button>
      </div>
      <div className={`date-fields ${rangeMode ? "range" : ""}`}>
        <label>{rangeMode ? "From" : "On date"}<input type="date" value={draft.from}
          onChange={(e) => setDraft({ ...draft, from: e.target.value, to: rangeMode ? draft.to : e.target.value })} /></label>
        {rangeMode && <label>Through<input type="date" value={draft.to}
          onChange={(e) => setDraft({ ...draft, to: e.target.value })} /></label>}
      </div>
      {invalidOrder && <p className="date-error" role="alert">The end date must be on or after the start date.</p>}
      <div className="date-panel-actions"><button type="button" className="mini" onClick={() => apply(ALL_HISTORY_DATES)}>All dates</button>
        <button type="button" className="btn primary" disabled={!canApply} onClick={() => apply({ ...draft, to: rangeMode ? draft.to : draft.from })}><Check size={13} /> Apply</button></div>
    </div>}
  </div>;
}
