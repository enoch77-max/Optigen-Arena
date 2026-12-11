# Arena AI preview deployment

Optigen builds on <https://github.com/enoch77-max/prompt-gen> for single and batch
optical prompt generation with optional shared database storage. The Next.js/Cloudflare D1
production paths remain compatible; invoice JSON and the existing status endpoint now
also persist archive state. Vite-only code stays in the preview entry and `src/preview/`
(no Vite-only imports or overrides in `src/app/`, `src/components/` or `src/lib/`).

## What the repository contains

```
functions/api/[[path]].ts     Cloudflare Pages Function: the /api routes for shared storage
   migrations/                   D1 schema (0001/0002) and optional demo seed (0003)
public/                       _routes.json + self-hosted fonts (SIL OFL 1.1)
src/app/                      Next.js App Router: layout.tsx, page.tsx (the whole UI), globals.css
   src/app/api/                  Next.js route handlers (workspace, generate, history, queue, tags, undo, status, batches, health, eyes)
src/components/               batch-actions, history-date-filter, invoice-activity, sync-panel, tags (+ css)
src/db/                       Drizzle schemas and the D1 / Postgres stores
src/lib/                      prescriptions, local-store, search, tags, sync-client, workspace-api, …
tests/                        unit tests (batch-management, history-dates, saved-batches, tags) + e2e scripts
next.config.ts, postcss.config.mjs, eslint.config.mjs, drizzle.config.json, tsconfig.json, wrangler.example.toml
```

## The preview build

The repository is a Next.js app, and the arena preview serves a single static
`dist/index.html`. The Vite pipeline that produces that file is kept, and four
small additive files bridge the two worlds:

| File | Purpose |
| --- | --- |
| `index.html` | Vite entry that reproduces `src/app/layout.tsx`: `lang="en"`, title *Optigen*, description, font preloads, `#root`. No env shim — see Storage mode. |
| `vite.config.ts` | Stock Vite + React + Tailwind + singlefile config (untouched). |
| `src/main.tsx` and `src/App.tsx` | Mount `src/app/page.tsx` and import `src/app/globals.css`. No env or storage overrides. |
| `src/preview/fonts.css` | The two Latin variable fonts (Inter, Roboto Mono) inlined as data URIs, so the single-file preview renders with the real typefaces. Loaded after `globals.css`, so these faces win. |
| `index.html` + `src/main.tsx` (PWA) | Also carry the web-app metadata and call the **shared** `src/lib/pwa.ts` registrar, so the preview is installable too. The service worker, manifest and icons themselves live in `public/`, which both the Vite and Next builds ship. |

### Storage mode

`src/app/page.tsx` decides between browser-only storage and the shared database
with the stock upstream line:

```ts
const LOCAL_ONLY = process.env.NEXT_PUBLIC_STORAGE_MODE === "local";
```

Next.js replaces that at build time (`next.config.ts` sets `shared`). A plain
Vite build compiles `process.env` to `{}`, so in the preview the page runs the
production code path. There are deliberately **no** env or storage overrides.
Because the static preview has no Pages Function, `src/preview/demo-api.ts`
(loaded only by `src/main.tsx`, still inside the isolated preview folder)
answers `/api/*` with the real `workspaceApi` over a D1-shaped store seeded
with the same demo data as production. See `CLOUDFLARE_D1_SETUP.md`.

### Self-hosted fonts

`public/fonts/` holds the real binaries `globals.css` and the layout preloads
reference, alongside `LICENSE.txt` (SIL OFL 1.1 for both families):

* `inter-latin.woff2`, `inter-latin-ext.woff2` (variable, weight 100–900)
* `roboto-mono-latin.woff2`, `roboto-mono-latin-ext.woff2` (variable, weight 100–700)

Next.js serves them at `/fonts/*` in production; the Vite build also copies
them to `dist/fonts/` when `dist/` is served as a directory.

## Fast row-level sync and resilient connections

Production D1 requests no longer run table-creation checks (migrations own the schema; development
can still opt into auto-creation). `POST /api/generate` reads the header and only the queue rows it
consumes, writes only new history rows plus consumed-row deletions and the header, and returns a
revision receipt. The browser applies that receipt directly; legacy/PostgreSQL storage retains the
full-snapshot fallback, and repeated request IDs remain idempotent. Run migration
`0004_generation_requests.sql` to index those request-ID lookups (the code remains correct without it).

Typed drafts use a separate debounced write chain, so Generate never waits for them. Small drafts
are patched through the D1 header (with at most one small import chunk) and do not trigger a full
workspace download. Import pastes over 4,000 characters remain in a workspace-scoped browser cache
until submitted to `/api/queue`. Initial connect retries with backoff, polling requires four
consecutive transport failures before showing Offline, and background/online-event reconnection is
automatic.

## Commands

```bash
npm install          # installs the repository dependencies (next, drizzle-orm, pg, lucide-react, …)
npm run build        # Vite single-file build -> dist/index.html (what the preview serves)
npm run dev          # Vite dev server for the same preview bundle
npx tsc --noEmit     # typechecks the whole clone (passes)
npx next dev         # the repository's own Next.js dev server (shared storage; needs DATABASE_URL)
STATIC_EXPORT=1 npx next build   # the repository's static export -> out/ (Cloudflare Pages style)
```

## Verified

* `npm run build` → `dist/index.html` (single file, Latin fonts inlined; full
  binaries also copied to `dist/fonts/`).
* `npx tsc --noEmit` → no errors.
* `npx next build` → production server build incl. API routes; and
  `STATIC_EXPORT=1 npx next build` → static export in `out/` (both compile the
  `shared` storage mode).
* Production archive support is additive: `Generation` JSON fields and `/api/status`
  validation/receipts. D1 updates only affected invoice rows; existing migrations are
  untouched. The Vite preview emulator remains isolated to `src/preview/`.
* Runtime smoke test of the built preview bundle (jsdom): the page mounts with
  no errors, shows **Shared / d1** at revision 1, `GET /api/workspace` returns
  5 buyers + 5 queued eye-value sets, all 5 names render in Records, and a
  `POST /api/generate` consumes one queued set, creates invoice #3785, bumps
  the revision to 2 and persists.
* `node scripts/setup-d1.mjs --check` passes, and the seed + `/api/eyes` were exercised through the
  real Pages Functions on a local D1 (`wrangler pages dev`). See `CLOUDFLARE_D1_SETUP.md`, which
  also records a correction to the seed's workspace id.
* PWA: the Vite preview and a real `wrangler pages dev out --d1 DB=prompt-gen` were both driven in
  Chromium — the service worker registers and takes control, the manifest loads with
  `application/manifest+json` and every icon returns 200, the cache holds the shell plus Next's
  hashed chunks but **no `/api` entries**, and an offline reload still renders the app with no
  console errors. `CF_PAGES=1 npx next build` ships `sw.js`, `manifest.webmanifest` and
  `public/icons/` into `out/` while `_routes.json` keeps `/api/*` on the Pages Function.
* Install UI: Chromium at desktop and phone sizes was driven with a synthetic
  `beforeinstallprompt` — header **Install app** button, banner and dialog all appear, the button
  opens the native prompt once, dismissal persists for the session, the More menu entry and the
  **I** shortcut open the dialog, and a simulated standalone window hides all install UI. An
  iPhone Safari user agent gets the Share-sheet steps (no dead install button); a browser without
  prompt support gets the browser-menu guidance. No console errors or layout overflow.

## UI redesign (history list + header)

The original redesign introduced these interactions:

* **Header** — brand name/logo removed. Desktop: a segmented *Generate / Eye Value / Records* bar
  (always labelled, with counts), a colour-coded connection pill (Local only / Shared / Offline → opens
  the sharing panel), Refresh, and one labelled **⋯ More** menu (Share across devices, Refresh, Download
  backup, Restore from backup). Phones: the current view's name on the left, the same pill/refresh/menu on
  the right, and a fixed **bottom tab bar** with icons, labels and count badges
  (`src/components/view-tabs.tsx`, `view-tabs.css`).
* **Records rows** — the 7-column table became a responsive grid list (`src/app/history-list.css`):
  wide screens keep aligned columns (Invoice + Added · Buyer with tags/note · Invoice date · Remark ·
  Work/Payment · Copy prompt · ⋯); tablets tuck date/remark under the buyer; phones get one card per record
  with the actions on their own line — no horizontal scrolling at any width. Buyer name opens the prompts;
  copy/edit tools appear on hover (always on touch); "Prompt 1 / Prompt 2" are labelled and confirm with
  "Copied"; everything rarer (open, copy name, edit name, tags, note, activity, batch, delete) sits in a
  per-row **⋯** menu, which is a bottom sheet on phones (`src/components/action-menu.tsx`, `action-menu.css`).
  "Clear all" moved out of the filter bar. All records and Archive now have separate,
  explicitly confirmed deletion actions.
* Eye Value tab no longer auto-focuses the paste box on touch devices (it popped the keyboard).

## Generate window + editable eye values

* **Generator from Records** — a **New prompt** button in the sticky top bar (a ⚡ icon on phones, `G` on a
  keyboard) opens the same Generate form in a compact window (`src/components/quick-dialog.tsx`) without
  leaving the list. It opens from the top so the name field stays above a phone keyboard. After generating,
  a result strip shows the invoice with Prompt 1 / Prompt 2 copy buttons and Undo, and the name field is ready
  for the next buyer. A batch closes the window without selecting records or changing the
  Records view. Record stack now opens on the Record Stack landing page and stacks every
  generation, including singles, with an optional
  **Group globally by tag** arrangement across all generations, nested generation dividers, and explicit unique-record/tag-placement counts. The Record Stack landing page (hero fan, live summary tiles, tag-stack shortcuts and stack grid) heads that view. Sections are named **Generator**, **Eye Value** and **Records**.
* **Edit eye values** — the read-only "Next eye values" table became a switch, off by default (values hidden).
  On: R/E, L/E and P.D are laid out as written and only the seven values can be typed
  (`src/components/eye-editor.tsx`), with a ± key on touch devices because phone number pads have no minus.
  The prompt cards switch to a live preview that follows the typing. Edits autosave to the queue
  (`POST /api/eyes` in shared mode, straight to browser storage otherwise) and Generate always uses exactly
  what is on screen; an invalid value blocks generation and names the field. Batch mode lists one editor per name.
* The form exists once in `src/app/page.tsx` (`generateForm`) and is rendered either in the Generator tab or in
  the window, so both always behave the same.
* Restored the `.count` chip style ("5 left") that the header redesign had dropped.

## Archive and selected-invoice tags

An untagged buyer exposes a tag icon next to their name on desktop and mobile. Checking
invoices reveals a tag icon in the selection toolbar, which adds or removes labels for only those records,
including archived invoices. Records has **All records / Record stack / Archive** views (the Archive
tab and the toolbar archive button are red, with the archived count in the tab); the Archive view
is also reachable from the top-bar **More** menu and from the **View archive** action in the
post-archive toast, so it can be found from any tab. View switches never select invoices. Each row's menu can archive, restore or permanently delete
that invoice; selected invoices can be archived or restored together. Archive preserves
prompts, tags, notes, payment/work state and saved batch membership, and it is searchable.
Backups and CSV exports carry the archive flag/timestamp. **Delete active history** does
not touch the archive; **Empty archive** requires confirmation. On Cloudflare Pages,
`POST /api/status` writes the archive fields to existing D1 invoice rows without a new
table or schema migration. See `CLOUDFLARE_D1_SETUP.md`.

## Clickable tags and AI prompt used

Clicking the coloured tag name itself (not only the small tag icon) opens that record's tag
options; the overflow `+N` control does the same. Each record also has a sparkles **AI**
status beside Done and Paid. Click it while not Done to mark that the prompt was used in AI;
that direct mark **persists** if the record is later marked Done and reopened. **Done** shows
AI as used while it lasts but does **not** store the mark, so a record never AI-clicked
directly shows AI unselected again after it is reopened. In short: AI reverts on reopen only
when it was not set by a direct AI click. Selected records have a **Prompt used** toggle in
the bulk
toolbar. The direct flag is stored as `aiGenerated` in the existing invoice JSON, returned in
D1 status receipts, kept in backups/CSV, logged as `g`/`x` activity, and searchable with
`ai used` / `not ai used`.

Verified in Chromium (desktop + mobile) and against real local D1 through the Pages Function:
a direct AI click then Done then reopen keeps `aiGenerated:true`; a pure Done then reopen
leaves `aiGenerated:false`.

## Stable selection toolbar (no page movement on clicks)

Clicking a bulk action used to move and dim the whole page: a "Saving changes…" line was inserted
into the toolbar (pushing the list down), and every toolbar button was disabled while the save ran
(dimming them). Actions now occupy one compact icon-first toolbar on desktop, and a small fixed
selection bar above the bottom tabs on phones. Icons have accessible names, hover descriptions and
keyboard navigation. The mixed status state uses a dashed outline and the first click marks all.
During a save, a reserved spinner slot prevents reflow and controls stay usable. Saves queue in
order and apply to the optimistic state. The arena preview store implements `patchRecords` the
same way D1 does, avoiding a full workspace download for each status change. On narrow phones,
Copy names is kept in More with batch, export and deletion actions. Records reserves scroll room
for the selection bar, and save notifications appear above it.

Measured with 600 ms of simulated API latency in Chromium (desktop and 390 px): row and toolbar
positions stay constant through Done, Prompt used, Paid and Archive actions; each click sends only
its own `POST /api/status`, with no workspace reload or loading screen.

## Desktop multi-selection and shortcut reference

Records and generated Batch results use the same displayed-row range selection: mouse left-click
and drag on a row's noninteractive area selects the inclusive range; Ctrl/Cmd-drag adds a range;
Ctrl/Cmd-click toggles one row; Shift-click checkboxes (including repeated Shift-clicks) selects
all intervening displayed rows without pulling in filtered-out records. Lists also support
Up/Down, Shift+Up/Down, Space on a focused checkbox, Ctrl/Cmd+A with list focus, and Esc to clear
selection. All drag selection is mouse-only, preserving mobile touch scrolling and row controls.
The top-right three-dot menu opens **Keyboard shortcuts**, which documents the existing search,
refresh and Generate shortcuts and these new selection gestures. `?` opens the guide directly.

## Upgraded Prompt 1 generation

`src/lib/prescriptions.ts` follows the supplied reference invoice (Al Saeed Optical): line 1
Frame at `300.00`, line 2 Lens at `200.00`, total `500.00`, VAT and discount zero, and the total
in words. Prompt 1 replaces `200` with the lens price, `500` with the total, the frame `300` only
when it changes, and rewrites the amount in words — so every generated invoice satisfies
**frame + lens = total**. Totals are strictly between 400 and 600 and end in zero, mixing round
and non-round figures; a fixed 16-entry table indexed by the invoice number keeps neighbouring
invoices different and is fully deterministic. Invoice #6873 yields the sample's `300 + 150 = 450`.
**Prompt 2 is unchanged.** Verified by `tests/prompt-generation.test.ts` and by generating a
5-invoice batch through the UI in Chromium (all sums and words correct, rename keeps the money).
