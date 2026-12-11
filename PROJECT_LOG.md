# Project Log: Optigen (Automated Prompt Generation App)

- **Public Arena Repository**: [https://github.com/enoch77-max/Optigen-Arena](https://github.com/enoch77-max/Optigen-Arena) (Public, branch `main`)
- **Private Production Repository**: [https://github.com/enoch77-max/Optigen](https://github.com/enoch77-max/Optigen) (Private, branch `main`, Cloudflare Workers + D1)
- **Local Directory**: `D:\Websites\Website designs\Tools\automated-prompt-generation-app`
- **Production Branch**: `main`
- **Stack**: Next.js 16, React 19, Tailwind CSS 4, Drizzle ORM, Cloudflare Pages (D1 database), Vite 7 Preview, PWA (Offline Support)

---

## Project Overview
Prompt Gen is an automated single and batch optical prompt generation platform designed for image editing workflows. It features shared database persistence across multiple devices via Cloudflare D1 / PostgreSQL, atomic invoice number assignment, real-time draft/queue synchronization, work status tracking (AI Used / Done / Paid), invoice archiving, inline eye-value editing, and installable Progressive Web App (PWA) offline support.

---

## Update & Commit History

### [b852777] — 2026-12-11 13:49:00 (+03:00)
- **Target**: `Optigen-Arena` (renamed from `prompt-gen`) & `Optigen` (Private Cloudflare Repo)
- **Author**: `enoch77-max`
- **Type**: Repository Rename & Private Production Sync
- **Summary**:
  - Renamed public repository `enoch77-max/prompt-gen` to `enoch77-max/Optigen-Arena` and updated local remote.
  - Synced all Optigen UI, Records/Record Stack landing view, and date-editing updates to the private production repository (`enoch77-max/Optigen`, commit `b852777`) while preserving Cloudflare Workers config (`wrangler.json`, `worker.ts`, `next.config.ts` `WORKERS_CI=1`, `package.json` `next build`).

### [8d33de2] — 2026-12-11 13:35:44 (+03:00)
- **Archive Source**: `optigen.zip`
- **Author**: `enoch77-max`
- **Type**: Rebrand (Optigen), Records & Record Stack Redesign & Fast Generation
- **Summary**:
  - **Optigen Rebrand**: Rebranded the app UI, PWA manifest, and icons to **Optigen** while keeping all existing workspace, Cloudflare D1 binding, and browser storage keys backward-compatible with older backups and live data.
  - **Records & Record Stack Views**: Renamed History to **Records**, added grouped date/section headings (`history-group-heading.tsx`), introduced the **Record Stack** landing view (`record-stack-landing.tsx`), and added inline invoice date editing.
  - **Fast Idempotent Generation & Resilience**: Added D1 index migration (`migrations/0004_generation_requests.sql`), dedicated generation/draft/retry helpers (`generation.ts`, `drafts.ts`, `retry.ts`), and expanded unit + E2E test coverage (`branding`, `data-integrity`, `fast-generation`, `history-groups`, `record-stack-landing`, `date-edit`).

### [c8b1c6a] — 2026-12-04 14:09:30 (+03:00)
- **Archive Source**: `prompt-gen.zip`
- **Author**: `enoch77-max`
- **Type**: Major Feature, UI & PWA Upgrade
- **Summary**:
  - **Responsive Layout & Header Redesign**: Added a clean top navigation switcher on desktop and a fixed bottom tab bar on mobile, moved secondary tools into a single More menu and per-row bottom action sheet, and added a quick "New prompt" window from the History screen so new prompts can be created without leaving the invoice list.
  - **Archive & Multi-Selection**: Added an Archive view tab with count badge, dedicated archive/restore/empty-archive actions (preserving tags, notes, batches, and prompts), mouse drag-to-select and Shift-click range selection on desktop, and a stable bulk action bar that stays still during saves.
  - **AI Used Status & Clickable Tags**: Added a persistent AI prompt-used toggle beside Done and Paid (searchable via `ai used` / `not ai used`), made colored tag pills clickable directly, and added quick tag buttons on untagged buyers.
  - **Inline Eye Value Editing**: Added an editable R/E, L/E, and P.D table switch with a live prompt preview and automatic saving to the shared queue (`/api/eyes`).
  - **Upgraded Prompt 1 Pricing Logic**: Automatically varies invoice frame, lens, and total amounts strictly between 400 and 600 (ending in zero) alongside written-out SAR totals based deterministically on the invoice number, while keeping Prompt 2 consistent.
  - **Installable PWA & Self-Hosted Fonts**: Bundled self-hosted Inter and Roboto Mono fonts, app icons, manifest, service worker offline shell caching, and an install prompt button/dialog, while ensuring `/api/*` database calls always stay live.
  - **Database & Build Compatibility**: Added D1 setup/audit script (`scripts/setup-d1.mjs`), idempotent demo seed migration (`0003_demo_data.sql`), Vite preview support, and expanded unit and end-to-end test suites.

### [8a4feee] — 2026-11-28 22:45:00 (+03:00)
- **Archive Source**: `automated-prompt-generation-app.zip`
- **Type**: Initial Ingestion & Setup
- **Summary**:
  - Ingested initial codebase for Prompt Gen.
  - Configured Next.js 16 app with Cloudflare Pages Functions (`functions/api/[[path]].ts`).
  - Added Drizzle ORM D1 migrations (`migrations/0001_shared_workspaces.sql`, `migrations/0002_workspace_entries.sql`).
  - Built single and batch optical prompt generation engines with shared revisioned workspaces.
  - Added test suite for worker and queue functions (`tests/`).
  - Published public repository to GitHub: `enoch77-max/prompt-gen`.

---

## Sensitive Guidelines & Project Invariants
- Preserve all fonts and assets under `public/`.
- Ensure Cloudflare Pages functions remain compatible with D1 binding.
- When applying updates from `.zip` archives, keep the archive on disk and never delete it.
