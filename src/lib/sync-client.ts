const KEY = "promptgen-workspace-key";
let memoryKey = "";

export function workspaceKey(): string {
  if (typeof window === "undefined") return memoryKey;
  try { return window.localStorage.getItem(KEY) || memoryKey; } catch { return memoryKey; }
}

export function saveWorkspaceKey(value: string) {
  memoryKey = value.trim();
  if (typeof window === "undefined") return;
  try {
    if (memoryKey) window.localStorage.setItem(KEY, memoryKey);
    else window.localStorage.removeItem(KEY);
  } catch { /* Keep the key in memory if storage is blocked. */ }
}

export function keyFromLink(): string | null {
  if (typeof window === "undefined") return null;
  return new URLSearchParams(window.location.hash.slice(1)).get("workspace");
}

export function shareLink(key: string): string {
  const url = new URL(window.location.href);
  url.hash = key ? `workspace=${encodeURIComponent(key)}` : "";
  return url.toString();
}
