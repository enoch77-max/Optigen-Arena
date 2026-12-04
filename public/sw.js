/*
 * Prompt Gen service worker.
 *
 * Goal: the app opens instantly and keeps working offline, while the workspace
 * data itself is never served from cache — /api always goes to the network, so
 * the browser's existing sync/offline logic stays the single source of truth.
 *
 *   - navigations: network first (fresh HTML), cached shell as the offline fallback
 *   - hashed/static assets (Next chunks, bundles, fonts, icons): cache first
 *   - everything else (including /api/*): plain network, never cached
 */
const VERSION = "prompt-gen-v1";
const CACHE = `prompt-gen-static-${VERSION}`;
const SHELL = "/";
const NAV_TIMEOUT_MS = 4000;
const STATIC_PREFIXES = ["/_next/static/", "/assets/", "/fonts/", "/icons/"];
const STATIC_EXACT = new Set(["/manifest.webmanifest", "/favicon.ico"]);
const PRECACHE = [
  SHELL,
  "/manifest.webmanifest",
  "/icons/icon.svg",
  "/icons/icon-192x192.png",
  "/icons/icon-512x512.png",
  "/icons/apple-touch-icon.png",
  "/icons/favicon-32x32.png",
  "/fonts/inter-latin.woff2",
  "/fonts/inter-latin-ext.woff2",
  "/fonts/roboto-mono-latin.woff2",
  "/fonts/roboto-mono-latin-ext.woff2",
];

const isStaticAsset = (url) =>
  STATIC_PREFIXES.some((prefix) => url.pathname.startsWith(prefix)) || STATIC_EXACT.has(url.pathname) || url.pathname.endsWith(".woff2");

/**
 * The shell's own asset URLs are hashed (Next.js) or inline (Vite preview), so they cannot be
 * listed up front. Reading them from the shell HTML at install time means the very first offline
 * visit already has its scripts and styles, instead of a page with no JS.
 */
async function precacheShellAssets(cache) {
  let html;
  try {
    html = await (await fetch(SHELL, { cache: "no-store" })).text();
  } catch {
    return;
  }
  const assets = new Set();
  const pattern = /(?:href|src)="([^"]+)"/g;
  let match;
  while ((match = pattern.exec(html))) {
    const raw = match[1];
    if (raw.startsWith("data:") || raw.startsWith("#")) continue;
    let url;
    try { url = new URL(raw, self.location.origin); } catch { continue; }
    if (url.origin !== self.location.origin || !isStaticAsset(url)) continue;
    assets.add(url.pathname + url.search);
  }
  await Promise.all([...assets].map((url) => cache.add(url).catch(() => undefined)));
}

self.addEventListener("install", (event) => {
  event.waitUntil((async () => {
    const cache = await caches.open(CACHE);
    // Each entry individually: a host that serves only index.html must not fail the install.
    await Promise.all(PRECACHE.map((url) => cache.add(url).catch(() => undefined)));
    await precacheShellAssets(cache);
    await self.skipWaiting();
  })());
});

self.addEventListener("activate", (event) => {
  event.waitUntil((async () => {
    const keys = await caches.keys();
    await Promise.all(keys.filter((key) => key !== CACHE).map((key) => caches.delete(key)));
    await self.clients.claim();
  })());
});

async function networkFirst(request) {
  const cache = await caches.open(CACHE);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), NAV_TIMEOUT_MS);
  let response;
  try {
    response = await fetch(request, { signal: controller.signal, cache: "no-store" });
  } catch {
    clearTimeout(timer);
    const cached = (await cache.match(request)) || (await cache.match(SHELL));
    if (cached) return cached;
    return new Response("You are offline.", { status: 503, headers: { "Content-Type": "text/plain; charset=utf-8" } });
  }
  clearTimeout(timer);
  if (response.ok) {
    // Keep exactly one shell so a stale copy can never win over a fresh one.
    const target = new URL(request.url).pathname === "/" ? SHELL : request;
    const copy = response.clone();
    cache.put(target, copy).catch(() => undefined);
  }
  return response;
}

async function cacheFirst(request) {
  const cache = await caches.open(CACHE);
  // ignoreSearch: Next may append a deployment query to an otherwise identical hashed asset.
  const cached = (await cache.match(request)) || (await cache.match(request, { ignoreSearch: true }));
  if (cached) return cached;
  try {
    const response = await fetch(request);
    if (response.ok) {
      const copy = response.clone();
      cache.put(request, copy).catch(() => undefined);
    }
    return response;
  } catch {
    return new Response("", { status: 504, statusText: "Offline" });
  }
}

self.addEventListener("fetch", (event) => {
  const request = event.request;
  if (request.method !== "GET") return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;
  // Workspace data must always be live; the app has its own offline handling for it.
  if (url.pathname.startsWith("/api/")) return;
  if (request.mode === "navigate") {
    event.respondWith(networkFirst(request));
    return;
  }
  if (isStaticAsset(url)) event.respondWith(cacheFirst(request));
});
