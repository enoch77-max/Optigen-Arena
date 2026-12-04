"use client";

import { useEffect, useId, useRef, useState } from "react";
import type { ReactNode } from "react";
import "./action-menu.css";

export type MenuItem =
  | { kind?: "item"; icon?: ReactNode; label: string; hint?: string; onSelect: () => void; danger?: boolean; disabled?: boolean; active?: boolean }
  | { kind: "label"; label: string }
  | { kind: "rule" };

type Props = {
  /** Trigger content (icon and/or text). */
  trigger: ReactNode;
  label: string;
  items: MenuItem[];
  className?: string;
  triggerClassName?: string;
  align?: "left" | "right";
  disabled?: boolean;
  /** Called whenever the menu opens or closes. */
  onToggle?: (open: boolean) => void;
};

/**
 * A small, keyboard-friendly popover menu. One place for every "more actions" control
 * so the top bar and each history row share the same behaviour: click outside or press
 * Escape to close, arrow keys to move, Enter/Space to choose.
 */
export function ActionMenu({ trigger, label, items, className = "", triggerClassName = "", align = "right", disabled, onToggle }: Props) {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const menuId = useId();

  const toggle = (next: boolean) => {
    setOpen(next);
    onToggle?.(next);
  };

  useEffect(() => {
    if (!open) return;
    const outside = (event: PointerEvent) => { if (!root.current?.contains(event.target as Node)) toggle(false); };
    const keys = (event: KeyboardEvent) => {
      if (event.key === "Escape") { toggle(false); (root.current?.querySelector("button") as HTMLButtonElement | null)?.focus(); return; }
      if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
      const buttons = Array.from(list.current?.querySelectorAll<HTMLButtonElement>("button:not(:disabled)") ?? []);
      if (!buttons.length) return;
      event.preventDefault();
      const index = buttons.indexOf(document.activeElement as HTMLButtonElement);
      const next = event.key === "ArrowDown" ? (index + 1) % buttons.length : (index - 1 + buttons.length) % buttons.length;
      buttons[next].focus();
    };
    document.addEventListener("pointerdown", outside);
    document.addEventListener("keydown", keys);
    const first = list.current?.querySelector<HTMLButtonElement>("button:not(:disabled)");
    window.setTimeout(() => first?.focus(), 0);
    return () => { document.removeEventListener("pointerdown", outside); document.removeEventListener("keydown", keys); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  return (
    <div className={`action-menu ${open ? "is-open" : ""} ${className}`} ref={root}>
      <button type="button" className={triggerClassName} onClick={() => toggle(!open)} aria-haspopup="menu" aria-expanded={open}
        aria-controls={open ? menuId : undefined} aria-label={label} title={label} disabled={disabled}>
        {trigger}
      </button>
      {open && <div className="action-menu-backdrop" onPointerDown={() => toggle(false)} aria-hidden="true" />}
      {open && (
        <div className={`action-menu-list ${align}`} role="menu" id={menuId} ref={list} aria-label={label}>
          <span className="action-menu-grip" aria-hidden="true" />
          {items.map((item, index) => {
            if (item.kind === "rule") return <span key={`rule-${index}`} className="action-menu-rule" role="separator" />;
            if (item.kind === "label") return <span key={`label-${index}`} className="action-menu-label">{item.label}</span>;
            return (
              <button type="button" key={item.label} role="menuitem" disabled={item.disabled}
                className={`action-menu-item ${item.danger ? "danger" : ""} ${item.active ? "is-active" : ""}`}
                onClick={() => { toggle(false); item.onSelect(); }}>
                {item.icon && <span className="action-menu-icon" aria-hidden="true">{item.icon}</span>}
                <span className="action-menu-text">{item.label}</span>
                {item.hint && <span className="action-menu-hint">{item.hint}</span>}
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}
