"use client";

import { Keyboard } from "lucide-react";
import { QuickDialog } from "./quick-dialog";
import "./shortcut-guide.css";

type Props = { onClose: () => void };

const GROUPS = [
  {
    title: "Find and navigate",
    entries: [
      { keys: ["Ctrl / Cmd", "K"], label: "Search History" },
      { keys: ["/"], label: "Focus search while in History" },
      { keys: ["G"], label: "Open Generate from History" },
      { keys: ["R"], label: "Refresh data" },
      { keys: ["?"], label: "Show these shortcuts" },
      { keys: ["I"], label: "Install the app" },
    ],
  },
  {
    title: "Select invoices",
    entries: [
      { keys: ["Click"], label: "Select a row from its empty area" },
      { keys: ["Drag"], label: "Select a visible range with the left mouse button" },
      { keys: ["Ctrl / Cmd", "Click / Drag"], label: "Add to or remove from your selection" },
      { keys: ["Shift", "Click"], label: "Select between two checkboxes" },
      { keys: ["Cmd / Ctrl", "A"], label: "Select visible rows while the list is focused" },
      { keys: ["Up / Down"], label: "Move between row checkboxes" },
      { keys: ["Shift", "Up / Down"], label: "Extend a selection from the keyboard" },
      { keys: ["Space"], label: "Toggle a focused checkbox" },
      { keys: ["Esc"], label: "Clear selection when the list is focused" },
    ],
  },
] as const;

export function ShortcutGuide({ onClose }: Props) {
  return (
    <QuickDialog title={<><Keyboard size={17} aria-hidden="true" /> Keyboard shortcuts</>} onClose={onClose}>
      <div className="shortcut-guide">
        <p>Use shortcuts while you are not typing. To select a range, click a checkbox, then Shift-click another.
          Mouse dragging starts on the empty area of a record, so buttons and links still work normally.</p>
        {GROUPS.map((group) => (
          <section className="shortcut-section" key={group.title} aria-label={group.title}>
            <h3>{group.title}</h3>
            <dl>
              {group.entries.map(({ keys, label }) => (
                <div className="shortcut-entry" key={label}>
                  <dt>{keys.map((key, index) => <kbd key={`${key}-${index}`}>{key}</kbd>)}</dt>
                  <dd>{label}</dd>
                </div>
              ))}
            </dl>
          </section>
        ))}
        <p className="shortcut-footnote">Range selection follows the rows currently displayed. On touch devices, use the checkboxes and Select all matching.</p>
      </div>
    </QuickDialog>
  );
}