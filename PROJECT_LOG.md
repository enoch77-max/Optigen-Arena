# Project Log: Prompt Gen (Automated Prompt Generation App)

- **Repository**: [https://github.com/enoch77-max/prompt-gen](https://github.com/enoch77-max/prompt-gen)
- **Local Directory**: `D:\Websites\Website designs\Tools\automated-prompt-generation-app`
- **Visibility**: Public
- **Production Branch**: `main`
- **Stack**: Next.js 16, React 19, Tailwind CSS 4, Drizzle ORM, Cloudflare Pages (D1 database)

---

## Project Overview
Prompt Gen is an automated single and batch optical prompt generation platform designed for image editing workflows. It features shared database persistence across multiple devices via Cloudflare D1 / PostgreSQL, atomic invoice number assignment, real-time draft/queue synchronization, and work status tracking (Done / Paid).

---

## Update & Commit History

### Pending Commit — 2026-11-28 22:45:00 (+03:00)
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
