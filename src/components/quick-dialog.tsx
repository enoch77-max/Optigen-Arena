"use client";

import { useEffect, useId, useRef } from "react";
import type { ReactNode } from "react";
import { X } from "lucide-react";
import "./quick-dialog.css";

type Props = {
  title: ReactNode;
  onClose: () => void;
  children: ReactNode;
};

const FOCUSABLE = "a[href], button:not(:disabled), input:not(:disabled):not([type='hidden']), textarea:not(:disabled), select:not(:disabled), [tabindex]:not([tabindex='-1'])";

/**
 * A compact window over the current view. It opens from the top of the screen so that, on a
 * phone, the first field stays above the on-screen keyboard; tall content scrolls with the overlay.
 * Escape, the close button or a tap outside closes it, and Tab stays inside while it is open.
 */
export function QuickDialog({ title, onClose, children }: Props) {
  const panel = useRef<HTMLDivElement>(null);
  const titleId = useId();
  const close = useRef(onClose);
  useEffect(() => { close.current = onClose; });

  useEffect(() => {
    const node = panel.current;
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const overflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    // Generate focuses its first field; informational dialogs focus their Close button.
    (node?.querySelector<HTMLElement>("input:not(:disabled):not([type='hidden']), textarea:not(:disabled)")
      ?? node?.querySelector<HTMLElement>(".quick-close"))?.focus({ preventScroll: true });

    const onKey = (event: KeyboardEvent) => {
      // A native dialog opened from here (tags) sits on top and handles its own keys.
      if (!node || document.querySelector("dialog[open]")) return;
      if (event.key === "Escape") {
        if (!event.defaultPrevented) { event.preventDefault(); close.current(); }
        return;
      }
      if (event.key !== "Tab") return;
      const items = Array.from(node.querySelectorAll<HTMLElement>(FOCUSABLE)).filter((item) => item.offsetParent !== null || item === document.activeElement);
      if (!items.length) return;
      const first = items[0];
      const last = items[items.length - 1];
      const active = document.activeElement;
      if (!node.contains(active)) { event.preventDefault(); first.focus(); }
      else if (event.shiftKey && active === first) { event.preventDefault(); last.focus(); }
      else if (!event.shiftKey && active === last) { event.preventDefault(); first.focus(); }
    };
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("keydown", onKey);
      document.body.style.overflow = overflow;
      if (opener?.isConnected) opener.focus({ preventScroll: true });
    };
  }, []);

  return (
    <div className="quick-overlay" onPointerDown={(event) => { if (event.target === event.currentTarget) onClose(); }}>
      <div className="quick-panel" role="dialog" aria-modal="true" aria-labelledby={titleId} ref={panel}>
        <header className="quick-head">
          <h2 id={titleId}>{title}</h2>
          <button type="button" className="in-btn quick-close" onClick={onClose} aria-label="Close" title="Close (Esc)">
            <X size={16} />
          </button>
        </header>
        <div className="quick-body">{children}</div>
      </div>
    </div>
  );
}
