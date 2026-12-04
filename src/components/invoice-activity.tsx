import { ChevronDown, Clock3, X } from "lucide-react";
import type { Generation } from "../lib/local-store";
import { ACTIVITY_LABELS, ACTIVITY_LIMIT } from "../lib/record-activity";
import { addedDay, shortDay, localTimestamp } from "../lib/history-dates";

export function AddedDate({ item, open, toggle }: { item: Generation; open: boolean; toggle: () => void }) {
  const day = addedDay(item.createdAt);
  return <button className="added-date" type="button" onClick={toggle} aria-expanded={open}
    aria-controls={open ? `activity-${item.id}` : undefined} aria-label={`Activity for invoice ${item.invoiceNumber}`}
    title={day ? `Added ${localTimestamp(item.createdAt)} (local time). View activity.` : "Date added unavailable. View activity."}>
    <span>Added {day ? <time dateTime={item.createdAt}>{shortDay(day)}</time> : "—"}</span>
    <ChevronDown size={10} aria-hidden="true" />
  </button>;
}

export function InvoiceActivity({ item, close }: { item: Generation; close: () => void }) {
  const activity = item.activity ?? [];
  return <section className="invoice-activity" id={`activity-${item.id}`} aria-label={`Activity log for invoice ${item.invoiceNumber}`}>
    <header><span className="activity-heading"><Clock3 size={14} /> Activity <span className="num">#{item.invoiceNumber}</span></span>
      <span className="activity-limit">Latest {ACTIVITY_LIMIT} changes · local time</span>
      <button type="button" className="in-btn" onClick={close} aria-label="Close activity log"><X size={14} /></button></header>
    {activity.length > 0 ? <ul>{activity.slice().reverse().map(([seconds, action], i) =>
      <li key={`${seconds}-${action}-${i}`}><span className={`activity-dot ${action === "d" || action === "p" || action === "g" ? "positive" : ""}`} aria-hidden="true" />
        <span>{ACTIVITY_LABELS[action]}</span><time dateTime={new Date(seconds * 1000).toISOString()}>{localTimestamp(seconds * 1000)}</time></li>)}</ul>
      : <p>No recorded status changes.</p>}
    {addedDay(item.createdAt) && <div className="activity-created"><span>Record added</span><time dateTime={item.createdAt}>{localTimestamp(item.createdAt)}</time></div>}
  </section>;
}
