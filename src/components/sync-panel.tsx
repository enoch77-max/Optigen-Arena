"use client";

import { useState } from "react";
import "./sync-panel.css";
import { Check, Cloud, Copy, Database, KeyRound, Link, RefreshCw, Upload, X } from "lucide-react";
import { saveWorkspaceKey, shareLink, workspaceKey } from "../lib/sync-client";

export function SyncPanel({ open, onClose, connected, storage, revision, hasLocalData, onConnect, onImport, onCopy }: {
  open: boolean;
  onClose: () => void;
  connected: boolean;
  storage: string;
  revision: number;
  hasLocalData: boolean;
  onConnect: (key: string) => Promise<void>;
  onImport: () => Promise<void>;
  onCopy: (text: string) => Promise<void>;
}) {
  const [key, setKey] = useState(() => workspaceKey());
  const [busy, setBusy] = useState(false);
  if (!open) return null;
  return (
    <div className="sync-backdrop" onMouseDown={onClose}>
      <section className="sync-panel" role="dialog" aria-modal="true" aria-labelledby="sync-title" onMouseDown={(event) => event.stopPropagation()}>
        <header><div className="sync-icon"><Cloud size={21} /></div><div><h2 id="sync-title">Shared workspace</h2><p>One invoice counter. Every device.</p></div><button className="icon-btn" onClick={onClose} aria-label="Close shared workspace"><X size={16} /></button></header>
        <div className={`sync-state ${connected ? "connected" : ""}`}><span>{connected ? <Check size={15} /> : <Database size={15} />}</span><div><strong>{connected ? "Connected to shared storage" : "Shared database not connected"}</strong><p>{connected ? `${storage === "d1" ? "Cloudflare D1" : "PostgreSQL"} · revision ${revision} · refreshes automatically` : "Cloudflare Pages needs a D1 binding named DB. Your browser cache is not shared."}</p></div></div>
        <label className="sync-label" htmlFor="workspace-key"><KeyRound size={14} /> Workspace key <span>optional</span></label>
        <div className="inp"><input id="workspace-key" value={key} onChange={(event) => setKey(event.target.value)} placeholder="Same key on every device" autoComplete="off" spellCheck={false} /></div>
        <p className="sync-help">Use the same key on each device. Treat it like a password; anyone with it can access that workspace. Leave it blank for the default shared workspace.</p>
        <div className="sync-actions"><button className="btn primary" disabled={busy} onClick={async () => { setBusy(true); try { saveWorkspaceKey(key.trim()); await onConnect(key.trim()); } finally { setBusy(false); } }}><RefreshCw size={14} /> {busy ? "Connecting…" : "Connect"}</button><button className="btn" onClick={() => void onCopy(shareLink(key.trim()))}><Link size={14} /> Copy link</button></div>
        {hasLocalData && <div className="sync-import"><div><strong>Bring this device’s data across</strong><p>Import your browser’s invoice, queue and history once. Existing shared data is never overwritten.</p></div><button className="btn" disabled={!connected || busy} onClick={async () => { setBusy(true); try { await onImport(); } finally { setBusy(false); } }}><Upload size={14} /> Import</button></div>}
        <div className="sync-foot"><Copy size={13} /><span>Open the same site on another device. Use the shared link if you have a workspace key.</span></div>
      </section>
    </div>
  );
}
