/**
 * Preview entry (Vite) for the cloned Next.js App Router project.
 *
 * The repository is a Next.js app: `src/app/layout.tsx` owns <html>/<body>, the
 * metadata and the font preloads, and `src/app/page.tsx` is the "use client"
 * page. This preview build keeps every repository file untouched and reproduces
 * the root layout here instead:
 *
 *   - globals.css (and every component stylesheet) is imported exactly like the
 *     layout / components import them.
 *   - The page component is mounted into #root, matching the app's own markup.
 *   - No env or storage overrides live here: the page reads
 *     process.env.NEXT_PUBLIC_STORAGE_MODE, which only Next.js injects at build
 *     time. Since the static preview has no /api server, installDemoD1() (also
 *     isolated under src/preview/) answers /api/* with the production
 *     workspaceApi over a localStorage-backed D1-shaped store.
 *   - The service worker (public/sw.js) is registered through the same shared
 *     src/lib/pwa.ts the Next.js root layout uses, so the preview is installable
 *     and keeps working offline whenever the host serves the static files.
 */
import { createRoot } from "react-dom/client";
import "./app/globals.css";
import "./preview/fonts.css";
import HomePage from "./app/page";
import { installDemoD1 } from "./preview/demo-api";
import { registerServiceWorker } from "./lib/pwa";

// The static preview has no Cloudflare Pages Function, so install the isolated
// in-browser D1 emulator (same workspaceApi + same entries-v1 row codec) before
// the app's connect() effect fires. Next.js never loads this entry point.
installDemoD1();

const container = document.getElementById("root");

if (container) {
  // No StrictMode: the production Next.js build never double-invokes effects,
  // and the page's connect() effect is written for that behaviour.
  createRoot(container).render(<HomePage />);
}

registerServiceWorker();
