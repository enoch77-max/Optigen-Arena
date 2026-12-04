/**
 * PWA support: service-worker registration and the install experience.
 *
 * Kept dependency-free so both the Next.js build and the isolated Vite preview
 * use the same logic. A host that does not serve /sw.js — such as a single-file
 * preview — fails silently, and the app keeps working without it.
 */

type PromptOutcome = "accepted" | "dismissed";

/** The browser-only BeforeInstallPromptEvent (not in TypeScript's DOM lib). */
export type InstallPrompt = Event & {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: PromptOutcome; platform: string }>;
};

export type InstallState = {
  /** The app is already running installed (standalone window). */
  installed: boolean;
  /** A native install prompt is available (Chromium and compatible browsers). */
  canPrompt: boolean;
  /** iOS/iPadOS Safari has no prompt API; install from the Share sheet. */
  iosManual: boolean;
  /** The user dismissed an install offer in this session. */
  dismissed: boolean;
};

type Listener = (state: InstallState) => void;

let deferred: InstallPrompt | null = null;
let dismissed = false;
const listeners = new Set<Listener>();
const INSTALL_DISMISSED_KEY = "promptgen-install-dismissed";

function environment(): { installed: boolean; iosManual: boolean } {
  if (typeof window === "undefined") return { installed: false, iosManual: false };
  const installed = window.matchMedia("(display-mode: standalone)").matches ||
    (navigator as Navigator & { standalone?: boolean }).standalone === true;
  const ua = navigator.userAgent;
  const ios = /iphone|ipad|ipod/i.test(ua) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
  // Only Safari can add to the Home Screen on iOS; every other iOS browser opens the Share sheet without it.
  const iosManual = ios && /safari/i.test(ua) && !/crios|fxios|edgios|opios/i.test(ua);
  return { installed, iosManual };
}

export function installState(): InstallState {
  const { installed, iosManual } = environment();
  return { installed, canPrompt: !!deferred && !installed, iosManual, dismissed: dismissed && !installed };
}

function emit() {
  const state = installState();
  listeners.forEach((listener) => listener(state));
}

/** Subscribe to install availability (prompt captured, app installed, dismissed). */
export function subscribeInstall(listener: Listener): () => void {
  listeners.add(listener);
  listener(installState());
  return () => { listeners.delete(listener); };
}

/** True when the browser gave us a native prompt that can be shown right now. */
export function canInstall(): boolean {
  return !!deferred && !environment().installed;
}

export function isIosManualInstall(): boolean {
  return !environment().installed && environment().iosManual;
}

export function markInstallDismissed(): void {
  dismissed = true;
  try { window.sessionStorage.setItem(INSTALL_DISMISSED_KEY, "1"); } catch { /* storage may be blocked */ }
  emit();
}

/** Shows the browser's install dialog. Returns false when no native prompt is available. */
export async function promptInstall(): Promise<boolean> {
  if (!deferred) return false;
  const prompt = deferred;
  // A prompt event can only be used once; a later beforeinstallprompt re-arms it.
  deferred = null;
  try {
    await prompt.prompt();
    const choice = await prompt.userChoice;
    if (choice.outcome === "accepted") dismissed = false;
    else markInstallDismissed();
    emit();
    return choice.outcome === "accepted";
  } catch {
    emit();
    return false;
  }
}

function watchInstallEvents(): void {
  if (typeof window === "undefined") return;
  window.addEventListener("beforeinstallprompt", (event) => {
    // Keep the event so our own buttons can open the browser's install dialog.
    event.preventDefault();
    deferred = event as InstallPrompt;
    emit();
  });
  window.addEventListener("appinstalled", () => {
    deferred = null;
    dismissed = false;
    try { window.sessionStorage.removeItem(INSTALL_DISMISSED_KEY); } catch { /* ignore */ }
    emit();
  });
  // The installed window can be opened later; reflect that in any open UI.
  window.matchMedia("(display-mode: standalone)").addEventListener?.("change", emit);
  try { dismissed = window.sessionStorage.getItem(INSTALL_DISMISSED_KEY) === "1"; } catch { dismissed = false; }
}

if (typeof window !== "undefined") watchInstallEvents();

function isDevelopment(): boolean {
  try {
    // Next.js replaces `process.env.NODE_ENV` with a literal at build time, so this
    // becomes `return "development" === "development"` in dev bundles (skipping the
    // service worker there) and `"production" === "development"` in production.
    // Vite either inlines it or leaves `process` undefined in the browser, in which
    // case the thrown ReferenceError is caught and we register normally.
    return process.env.NODE_ENV === "development";
  } catch {
    return false;
  }
}

export function registerServiceWorker(): void {
  if (typeof window === "undefined" || !("serviceWorker" in navigator)) return;
  if (isDevelopment()) return;
  if (!window.isSecureContext) return;

  const register = () => {
    const script = new URL("sw.js", document.baseURI);
    const scope = new URL("./", document.baseURI);
    navigator.serviceWorker
      .register(script.href, { scope: scope.href, updateViaCache: "none" })
      .catch(() => {
        // The static preview may serve only index.html; nothing to register there.
      });
  };

  if (document.readyState === "complete") register();
  else window.addEventListener("load", register, { once: true });
}
