# Cloudflare Pages + D1 database setup

Prompt Gen stores its shared workspace in **Cloudflare D1** when deployed to Cloudflare Pages.
The schema, the row codec and an idempotent demo seed are in this repository. Archive
support extends existing invoice JSON and the status endpoint; no table migration is needed.

## Architecture

```
Browser ── /api/*  ──► functions/api/[[path]].ts   → src/lib/workspace-api.ts   (unchanged)
        ── /api/eyes ► functions/api/eyes.ts       → src/lib/eye-values-api.ts  (new: edit eye values)
                          │ env.DB (D1 binding "DB")
                          ▼
                      src/db/cloud-store.ts        (drizzle-orm/d1, revisioned compare-and-swap)
                          ▼
                      shared_workspaces            (header: entries-v1 manifest)
                      workspace_entries            (one row per invoice / queued eye-value set)
```

* `next.config.ts` sets `NEXT_PUBLIC_STORAGE_MODE: "shared"` and, when `CF_PAGES=1`, switches to
  `output: "export"` with `pageExtensions: ["tsx","ts"]`, so the Next.js `route.api.ts` handlers
  are left out of the static bundle and the Pages Functions serve `/api/*`.
* `public/_routes.json` (`include: ["/api/*"]`) is copied to `out/_routes.json`.
* Cloudflare Pages prefers an exact route over a catch-all, so `functions/api/eyes.ts` handles
  only `/api/eyes`; everything else still reaches `[[path]].ts`. For the Node/PostgreSQL build the
  same handler is exposed by `src/app/api/eyes/route.api.ts`.

## Files added for the database

| File | Purpose |
| --- | --- |
| `migrations/0003_demo_data.sql` | Idempotent D1 seed: 5 buyers + 5 queued eye-value sets in the native `entries-v1` layout. |
| `scripts/build-demo.mjs` | Regenerates the seed from the app's real `buildPrompts()` and `cloud-codec.ts`. |
| `scripts/setup-d1.mjs` | Creates / migrates / seeds / verifies D1 and audits Pages compatibility. |
| `scripts/fetch-fonts.mjs` | Restores the four `public/fonts/*.woff2` binaries if they are missing. |
| `functions/api/eyes.ts`, `src/app/api/eyes/route.api.ts` | `POST /api/eyes` on Pages (D1) and on Node (PostgreSQL). |
| `src/lib/eye-values.ts`, `src/lib/eye-values-api.ts` | Validation + the edit itself; `tests/eye-values.test.ts` covers both. |
| `src/lib/record-activity.ts`, `src/lib/local-store.ts`, `src/lib/workspace-api.ts`, `src/db/cloud-store.ts` | Archive field, activity events, status validation and row-level receipts; `tests/archive.test.ts` covers transitions, backups, selected tags and restore. |
| `src/preview/demo-workspace.json`, `src/preview/demo-api.ts` | Arena preview only (never loaded by Next.js or the Functions). |

## Deploy: one-time database setup

Cloudflare Pages builds with **Node 22** (`.node-version` = `22`; Wrangler 4 needs >= 22.12).

```bash
npm install
node scripts/fetch-fonts.mjs                # only if public/fonts/*.woff2 are missing
node scripts/setup-d1.mjs --check           # static Pages/D1 compatibility audit, no account needed
npx wrangler login                          # once
node scripts/setup-d1.mjs --create-remote   # creates D1 "prompt-gen", writes wrangler.toml with its id
node scripts/setup-d1.mjs --remote          # applies 0001 + 0002 + 0003, then verifies the rows
```

With **dashboard bindings** (no `wrangler.toml`): create the D1 database `prompt-gen` in the
dashboard, then run `D1_DATABASE_ID=<your-d1-id> node scripts/setup-d1.mjs --remote`.

| Pages setting | Value |
| --- | --- |
| Build command | `npx next build` |
| Output directory | `out` |
| Framework preset | None |
| Node version | `22` |
| D1 database binding | variable name **`DB`**, database `prompt-gen` |
| Secret (optional) | `WORKSPACE_KEY` — the same key must be entered in the cloud panel on every device |
| Root directory | repository root (deploy the repo, not just `out/`, so `functions/` is included) |

The schema is also created automatically by `cloudStore.ready()` on the first request.

## Demo data (5 names + eye values)

| Invoice | Buyer | R/E SPH / CYL / AXIS | L/E SPH / CYL / AXIS | P.D |
| ---: | --- | --- | --- | --- |
| #3780 | BILLAL HOSSAIN | -0.75 / +0.25 / 115 | -1.00 / +0.50 / 110 | 62.5 |
| #3781 | SHANEL FERNANDEZ | -1.25 / -0.50 / 180 | -1.50 / -0.25 / 170 | 63 |
| #3782 | MD AMAN ULLAH | +0.50 / -0.75 / 90 | +0.75 / -0.50 / 85 | 61 |
| #3783 | PRIYA RAMESH | -2.00 / -1.00 / 10 | -2.25 / -0.75 / 165 | 64 |
| #3784 | ARJUN DESAI | -0.50 / +0.25 / 75 | -0.75 / +0.25 / 100 | 60.5 |

The same five prescriptions are queued as pending eye values and `nextInvoice` is `3785`.

### Which workspace the seed fills — and a correction

The default workspace id is the literal **`personal`**: `keyFor()` in `src/lib/workspace-api.ts`
returns it unhashed (only workspace keys typed by a user are hashed), with or without a
`WORKSPACE_KEY` secret. The seed targets that row.

> **Correction.** The first version of `0003_demo_data.sql` wrote the demo rows under
> `SHA-256("personal")`, an id the app never reads, so they would not have appeared in a real
> deployment. The file now seeds `personal` and deletes the unreachable rows the old version
> created. If you applied the old file, run `node scripts/setup-d1.mjs --remote` once more.

The seed is non-destructive and safe to re-run: the header is `INSERT OR IGNORE … WHERE NOT
EXISTS`, every entry is guarded by that exact header, and it is inserted before the entries
because `workspace_entries` has a foreign key that D1 enforces. **If the default workspace
already holds data (for example the app was used before seeding), nothing is inserted.**

Regenerate after changing the demo names or values: `node scripts/build-demo.mjs`.

## `POST /api/eyes` — edit queued eye values

```json
{ "updates": [{ "id": 92001, "prescription": {
  "right": { "sph": "-3.25", "cyl": "-1.50", "axis": "45" },
  "left":  { "sph": "-3.00", "cyl": "-1.25", "axis": "135" }, "pd": "66.5" } }] }
```

* Values are checked with the same parser as the queue import (`parsePrescriptions`).
* The edit goes through the same revisioned compare-and-swap as every other write; on D1 only
  the edited `q:<id>` row and the header are written. A set that another device already used is
  rejected instead of being brought back.
* The response carries `{ receipt: { baseRevision, revision } }`, so the browser applies the edit
  without downloading the whole workspace again.
* It resolves the workspace exactly like `workspace-api.ts` (same key rule, same
  `x-workspace-key` / `WORKSPACE_KEY` handling); the test suite asserts both APIs meet in one row.

## Archive and selected-invoice tags

Archive/restore uses the **existing** `POST /api/status` route. To archive one invoice send
`{"id": 91001, "archived": true}`; to restore it send `{"id": 91001, "archived": false}`.
For several use `{"updates": [{"id": 91001, "archived": true}, {"id": 91002, "archived": true}]}`.
The server stamps an `archivedAt` ISO timestamp and adds one activity event per real transition;
repeating a request does not duplicate the event. D1 `patchRecords` writes only the affected
`h:<id>` rows plus their revision and returns the archive state in its receipt, so the client
does not need to download every saved prompt. No D1 schema change or migration is needed:
`archived` and `archivedAt` live in each existing row's JSON payload and old backups default
to active. Archived records retain prompts, batch membership, notes, tags and status.

The History toolbar filters **All records**, **Batches** (active invoices only) or **Archive**;
filtering never selects anything. Only checked rows can be acted upon. The selection toolbar's tag icon uses the
existing `/api/tags` endpoint with the IDs explicitly selected, supports adding/removing multiple
labels and works in Archive as well. Untagged invoices expose a tag icon beside the buyer name.

Verified through `wrangler pages dev out --d1 DB=prompt-gen`: bulk archive returned a D1 receipt,
kept every invoice and queued eye-value set, repeated archive did not advance the revision, bulk
tags applied to archived invoices, and restore cleared the archive timestamp while retaining tags.

## AI prompt used state

The same `POST /api/status` route accepts `aiGenerated: true/false`. It needs no D1 migration:
the flag lives in each invoice's existing JSON row and only records a **direct** AI click (or
the bulk "Prompt used" toggle). The UI shows AI as used while a record is Done too (`done ||
aiGenerated`), but Done does not write the flag, so a record that was never AI-marked directly
shows AI unselected again after it is reopened. Directly set `aiGenerated` persists through Done
and reopening. The flag can only change while the record is not Done. Transitions use activity
codes `g` (AI prompt used) and `x` (AI prompt use cleared); the D1 receipt includes the stored
`aiGenerated` flag. Clicking a tag name in the UI opens that record's tag editor; this is a
client interaction and does not change the API.

Verified on local D1: a direct AI click returned `done:false, aiGenerated:true`; marking a
different invoice Done returned `done:true, aiGenerated:false` (Done never stores the flag);
reopening it left `aiGenerated:false`, while the directly flagged invoice kept
`aiGenerated:true` through Done and reopening; an invalid string value returned
`400 Invalid AI generated state.`

## Local D1 (no Cloudflare account needed)

```bash
node scripts/setup-d1.mjs --local            # migrates + seeds .wrangler/state (database id "prompt-gen")
CF_PAGES=1 npx next build
npx wrangler pages dev out --d1 DB=prompt-gen
```

`--local` uses the same database id as that `pages dev` command, so both open one database.
On Node 20, Wrangler 4.169 refuses to run; use
`WRANGLER_BIN="npx --yes wrangler@4.86.0" node scripts/setup-d1.mjs --local`.

## Verified in this workspace

* `node scripts/setup-d1.mjs --check` → every compatibility check passes.
* `--local` on a real Wrangler D1 emulator → `{ workspaces: 1, entries: 10, revision: 1 }`.
  A second run changed nothing, and a row planted under the old hashed id was removed.
* **Through the real Pages Functions** (`wrangler pages dev out --d1 DB=prompt-gen`, workerd):
  `GET /api/health` → `mode: "d1"`; `GET /api/workspace` → the five seeded buyers, `revision 1`,
  `fresh: false`; `POST /api/eyes` → handled by `functions/api/eyes.ts`, receipt `1 → 2`;
  invalid values → `400`; `POST /api/generate` → invoice #3785 built with the edited values;
  `GET /api/workspace?since=3` → `unchanged` (still served by `[[path]].ts`).
* `npx next build` → 10 API routes including `/api/eyes`; `CF_PAGES=1 npx next build` → static
  `out/` with `_routes.json` and the four fonts.
* Both Functions bundle for the Workers runtime (no `node:` imports, no `pg` driver).
* `tests/eye-values.test.ts` → 4/4 (validation, the mutation, generation with edited values,
  workspace keys).

## Arena preview

The arena serves the static single-file `dist/index.html`, which has no Pages Function.
`src/preview/demo-api.ts` (loaded only by the Vite entry `src/main.tsx`) answers `/api/*` with
the real `workspaceApi` / `eyeValuesApi` over a localStorage-backed store that uses the real
`entries-v1` codec, seeded from `demo-workspace.json`. It is isolated under `src/preview/` and is
not part of the production bundle.
