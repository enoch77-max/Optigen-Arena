import type { Generation } from "./local-store";

export type CopySelection = "one" | "two" | "both" | "names";

/** What the current selection covers: every record, the generated batch, or a hand-picked set. */
export type SelectionMode = "custom" | "all" | "batch";
export const SELECTION_MODES: Array<{ key: SelectionMode; label: string; title: string }> = [
  { key: "custom", label: "Custom", title: "Pick records yourself with the checkboxes" },
  { key: "all", label: "All records", title: "Every record in History" },
  { key: "batch", label: "Batch", title: "Choose a saved batch of records" },
];

/** Resolve which record IDs the current mode covers. */
export function resolveSelection(mode: SelectionMode, allIds: readonly number[], batchIds: readonly number[], custom: ReadonlySet<number>): Set<number> {
  if (mode === "all") return new Set(allIds);
  if (mode === "batch") return new Set(batchIds);
  return new Set(custom);
}

/** Select/deselect exactly the current filtered scope; leave selections in other views untouched. */
export function setScopeSelection(current: ReadonlySet<number>, scope: readonly number[], checked: boolean): Set<number> {
  const next = new Set(current);
  for (const id of scope) checked ? next.add(id) : next.delete(id);
  return next;
}

/** Keep output in the current view's order, followed by any selected records outside that view. */
export function selectedInViewOrder(history: readonly Generation[], view: readonly Generation[], selected: ReadonlySet<number>): Generation[] {
  const available = new Map(history.map((record) => [record.id, record]));
  const seen = new Set<number>();
  const result: Generation[] = [];
  for (const record of [...view, ...history]) {
    const latest = available.get(record.id);
    if (latest && selected.has(record.id) && !seen.has(record.id)) {
      seen.add(record.id);
      result.push(latest);
    }
  }
  return result;
}

/** Preserve each saved prompt exactly; separators go only between prompts/records. */
export function selectedText(records: readonly Generation[], what: CopySelection): string {
  if (what === "names") return records.map((record) => record.name).join("\n");
  return records.map((record) => {
    if (what === "one") return record.promptOne;
    if (what === "two") return record.promptTwo;
    return `${record.promptOne}\n\n--- PROMPT 2 ---\n\n${record.promptTwo}`;
  }).join("\n\n---\n\n");
}

/** Escape CSV text and guard against spreadsheet formula injection. */
function csvCell(value: unknown): string {
  let text = String(value ?? "");
  if (/^[\s\u0000-\u001f]*[=+\-@]/.test(text) || /^[\t\r\n]/.test(text)) text = `'${text}`;
  return `"${text.replace(/"/g, '""')}"`;
}

export function selectedCsv(records: readonly Generation[]): string {
  const rows: unknown[][] = [
    ["Invoice", "Buyer", "Invoice date", "Date added", "Remark", "Work status", "Payment status", "Note", "Tags"],
    ...records.map((record) => [record.invoiceNumber, record.name, record.date, record.createdAt, record.remark,
      record.done ? "Done" : "Pending", record.paid ? "Paid" : "Unpaid", record.note ?? "", record.tags?.join(", ") ?? ""]),
  ];
  return `\ufeff${rows.map((row) => row.map(csvCell).join(",")).join("\r\n")}\r\n`;
}
