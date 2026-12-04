"use client";

import { useEffect, useState } from "react";
import { Check, Download, MonitorSmartphone, Share, Smartphone } from "lucide-react";
import {
  canInstall, installState, isIosManualInstall, markInstallDismissed, promptInstall,
  subscribeInstall, type InstallState,
} from "@/lib/pwa";
import { QuickDialog } from "./quick-dialog";
import "./install-app.css";

/**
 * The install call-to-action. It renders only when installing is actually possible
 * (a native prompt is captured, or an iOS device where the Share-sheet route works);
 * inside an already installed window it renders nothing.
 */
export function InstallButton({ compact = false }: { compact?: boolean }) {
  const [state, setState] = useState<InstallState>(() => installState());
  const [busy, setBusy] = useState(false);
  useEffect(() => subscribeInstall(setState), []);

  const visible = !state.installed && (state.canPrompt || state.iosManual);
  if (!visible) return null;

  async function install() {
    if (busy) return;
    if (canInstall()) {
      setBusy(true);
      await promptInstall();
      setBusy(false);
      return;
    }
    // No prompt API (e.g. iOS Safari): open the step-by-step guide.
    window.dispatchEvent(new CustomEvent("promptgen:open-install"));
  }

  return (
    <button type="button" className={`btn install-trigger ${compact ? "compact" : ""}`} onClick={() => void install()}
      aria-label="Install Prompt Gen as an app" title="Install this app for one-tap access and offline use">
      <Download size={15} aria-hidden="true" />
      {!compact && <span>Install app</span>}
    </button>
  );
}

type DialogProps = { onClose: () => void };

/**
 * A small how-to dialog: the real browser prompt where it exists, and precise
 * Share-sheet / menu instructions where browsers deliberately hide one (iOS Safari).
 */
export function InstallDialog({ onClose }: DialogProps) {
  const [state, setState] = useState<InstallState>(() => installState());
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);
  useEffect(() => subscribeInstall(setState), []);

  async function run() {
    setBusy(true);
    const accepted = await promptInstall();
    setBusy(false);
    if (accepted) setDone(true);
    else if (!canInstall()) setState(installState());
  }

  const ios = state.iosManual || isIosManualInstall();
  const supported = state.canPrompt;
  return (
    <QuickDialog title={<><Download size={17} aria-hidden="true" /> Install Prompt Gen</>} onClose={onClose}>
      <div className="install-guide">
        {done || state.installed ? (
          <div className="install-success" role="status">
            <span className="install-success-mark"><Check size={20} aria-hidden="true" /></span>
            <strong>{state.installed ? "Prompt Gen is installed" : "Installation started"}</strong>
            <p>{state.installed
              ? "Open it from your dock, home screen or app list — it works offline and remembers your workspace."
              : "Follow the browser's confirmation. The app will appear with your other apps."}</p>
            <button type="button" className="btn" onClick={onClose}>Close</button>
          </div>
        ) : (
          <>
            <div className="install-intro">
              <span className="install-mark" aria-hidden="true"><MonitorSmartphone size={22} /></span>
              <div>
                <strong>One tap from your home screen</strong>
                <p>Install the app for a full-screen window and offline access. Your invoices stay in the same shared workspace.</p>
              </div>
            </div>
            {supported && (
              <button type="button" className="btn primary install-action" onClick={() => void run()} disabled={busy}>
                <Download size={16} aria-hidden="true" /> {busy ? "Opening install…" : "Install app"}
              </button>
            )}
            {ios && (
              <ol className="install-steps">
                <li><span className="install-step-icon"><Share size={15} aria-hidden="true" /></span><div><strong>Tap Share</strong><span>In Safari's toolbar, choose the square with an arrow.</span></div></li>
                <li><span className="install-step-icon"><Smartphone size={15} aria-hidden="true" /></span><div><strong>Add to Home Screen</strong><span>Scroll the share sheet and tap the plus icon.</span></div></li>
                <li><span className="install-step-icon"><Check size={15} aria-hidden="true" /></span><div><strong>Confirm</strong><span>Tap Add. Prompt Gen opens standalone and works offline.</span></div></li>
              </ol>
            )}
            {!supported && !ios && (
              <div className="install-note">
                <strong>Use your browser's install option</strong>
                <p>Open the browser menu and choose <b>Install app</b> or <b>Add to Home Screen</b>. On desktop Chrome or Edge, the install icon appears in the address bar. The app works in any modern browser meanwhile.</p>
              </div>
            )}
            <p className="install-footnote">No app store needed. Installing changes nothing about how your data is stored.</p>
          </>
        )}
      </div>
    </QuickDialog>
  );
}

type BannerProps = { onOpen: () => void };

/** A one-time, dismissible invitation. Never shown installed, or after the user said no. */
export function InstallBanner({ onOpen }: BannerProps) {
  const [state, setState] = useState<InstallState>(() => installState());
  useEffect(() => subscribeInstall(setState), []);
  const visible = !state.installed && !state.dismissed && (state.canPrompt || state.iosManual);
  if (!visible) return null;
  return (
    <aside className="install-banner" role="region" aria-label="Install this app">
      <span className="install-banner-mark" aria-hidden="true"><Download size={16} /></span>
      <div className="install-banner-text">
        <strong>Install Prompt Gen</strong>
        <span>Full-screen, one tap away, and works offline.</span>
      </div>
      <button type="button" className="btn primary install-banner-go" onClick={onOpen}>Install</button>
      <button type="button" className="install-banner-close" onClick={() => markInstallDismissed()} aria-label="Dismiss install suggestion">
        <span aria-hidden="true">×</span>
      </button>
    </aside>
  );
}
