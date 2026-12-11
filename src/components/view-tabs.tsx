"use client";

import { History, Layers3, Zap } from "lucide-react";
import "./view-tabs.css";

export type ViewTab = "generate" | "queue" | "history";

type Props = {
  tab: ViewTab;
  onChange: (tab: ViewTab) => void;
  queueCount: number;
  historyCount: number;
  /** Hide the counts until the workspace has loaded. */
  loading: boolean;
  /** "top" lives in the desktop bar, "bottom" is the phone tab bar. Both share state. */
  placement: "top" | "bottom";
};

const VIEWS: Array<{ key: ViewTab; label: string; title: string }> = [
  { key: "history", label: "Records", title: "Saved records · search with Ctrl+K" },
  { key: "generate", label: "Add", title: "Add a record — generate optical prompts" },
  { key: "queue", label: "Eye Value", title: "Eye values waiting to be used" },
];

export function ViewTabs({ tab, onChange, queueCount, historyCount, loading, placement }: Props) {
  return (
    <nav className={`view-tabs ${placement}`} aria-label={placement === "bottom" ? "Views" : "Views"}>
      {VIEWS.map((view) => {
        const count = view.key === "queue" ? queueCount : view.key === "history" ? historyCount : null;
        const low = view.key === "queue" && queueCount <= 3;
        return (
          <button type="button" key={view.key} className="view-tab" aria-current={tab === view.key ? "page" : undefined}
            onClick={() => onChange(view.key)} title={view.title}>
            <span className="view-tab-icon" aria-hidden="true">
              {view.key === "generate" ? <Zap size={17} /> : view.key === "queue" ? <Layers3 size={17} /> : <History size={17} />}
              {placement === "bottom" && count !== null && !loading && <span className={`view-tab-badge ${low ? "low" : ""}`}>{count > 999 ? "999+" : count}</span>}
            </span>
            <span className="view-tab-label">{view.label}</span>
            {placement === "top" && count !== null && !loading && <span className={`view-tab-count num ${low ? "low" : ""}`}>{count}</span>}
          </button>
        );
      })}
    </nav>
  );
}
