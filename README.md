# Prompt Gen

Single and batch optical prompt generation, with shared database storage across devices.

## Cloudflare Pages: shared data on every device

1. In Cloudflare, create a D1 database named `prompt-gen` (Workers & Pages → D1).
2. Open your Pages project → Settings → Bindings → D1 database binding. Set the variable name to `DB` and select that database. Use the same database for production and preview if you want both to share data.
3. Connect this repository to Pages. Build command: `npx next build`. Output directory: `out`. Framework preset: None. The `functions/api/[[path]].ts` file provides the API; deploy the repository (not just the `out` folder) so Pages includes Functions. The active repository has no `wrangler.toml`, so dashboard bindings are used. If you prefer code-based configuration, copy `wrangler.example.toml` to `wrangler.toml` and fill in your D1 database ID.
4. Deploy. The schema is created automatically by Drizzle on first use. For manual setup, apply `migrations/0001_shared_workspaces.sql` and `migrations/0002_workspace_entries.sql` in D1's console, in that order.
5. Open the same Pages URL on every device. Invoice numbers, date, remarks, queue, drafts and history now come from D1, not from a browser. The cloud icon shows connection status and revision.

Optional privacy: set a `WORKSPACE_KEY` secret in Pages and enter that same key in the cloud panel on every device, or use its Copy link button. The key is stored in the URL fragment (not sent to the server as part of the URL). Without a key, the deployment uses one default shared workspace. Use a key if the URL is public.

Existing browser data is imported once when a new default shared database is empty. It is never silently overwritten if shared data already exists. The cloud panel also has an Import button for an explicit first-time import into a keyed workspace.

## Local preview / PostgreSQL

Set `DATABASE_URL` and run `npm run dev`, or `npm run build && npm run start`. The shared snapshot table is defined in `src/db/shared-schema.ts`; apply it with `npx drizzle-kit push`. Existing `workspace_settings`, `prescription_queue` and `prompt_generations` data is migrated automatically into the shared snapshot on first access.

## Testing Cloudflare locally

Run `STATIC_EXPORT=1 npx next build`, then `npx wrangler pages dev out --d1 DB=prompt-gen`. The local D1 database persists in Wrangler's local state. The Pages function and the Next.js API use the same revisioned workspace logic and atomic writes, so invoice numbers are not reused by simultaneous devices.

## Work status

Every generated record has two toggles: **Done** (work finished) and **Paid** (default **Unpaid**).
They appear on the single result, each batch row, and every history row. The whole history row
turns light green when marked Done. Status changes appear immediately and fast consecutive clicks
are saved together; all devices see the same final state. Prompt 2 also instructs the image editor
to keep all letters of the name in capital letters.

Use the small note icon in a History row to expand an inline note editor. Notes autosave as you
type, show a quiet one-line preview under the buyer, and can be found through History search.
If a save fails, the note stays in the editor with a Retry button. Use **Add remark** under the
saved remark chips to add a new preset; the choice and preset list are shared across devices.

## Date added, filters and activity

The small **Added** date under each History invoice is the original generation time in your
device’s local calendar, not the fixed **Invoice date**. Editing a note or status does not change
it. Older backups without a creation timestamp show **Added —**; no dates are invented.

Click **Date filter** to filter by date added (default) or invoice date. Choose a day, an inclusive
range, Today, Yesterday, Last 7 days or Last 30 days. A range may have just a start or end.
The filter works together with text search and work/payment chips; clearing it costs no database
write. Typing a date in the search box still searches the invoice date.

Click the small Added date to see the creation time and the **latest 20 saved status changes**.
Done, reopened, paid and unpaid transitions each store just an action code and a Unix timestamp.
The server timestamps confirmed changes; retries, note edits and repeated writes of the same
state do not add entries. Fast clicks are still coalesced. Existing records start logging on
their next status change; older Done/Paid times cannot be reconstructed. Backups retain both
the original added date and any recorded activity.

### D1 Free storage at 1,000–2,000 invoices

Cloudflare lists **500 MB per free D1 database**, but only **2 MB per row/value**
([D1 limits](https://developers.cloudflare.com/d1/platform/limits/)). A single JSON workspace row
would exceed the latter with about 2,000 full prompt pairs. D1 now stores each invoice and each
queued prescription in its own row. The workspace header holds settings and order, and long
import drafts are chunked. Existing snapshots are readable immediately and move to the new
layout atomically on their next write. IDs, order, invoice numbers, prompts and dates are kept.
There is no manual data export or destructive reset for this upgrade.

Measured with full generated prompts, typical names, empty notes and two status events per invoice
in an isolated local D1 database (decimal MB, including SQLite pages and indexes):

| Invoices | Stored invoice payloads | Allocated database |
| ---: | ---: | ---: |
| 1,000 | 1.52 MB | 2.22 MB |
| 2,000 | 3.05 MB | 4.43 MB |

These are representative measurements, not fixed prices or size guarantees. Two events add about
47 bytes of JSON per invoice; names, notes and SQLite page allocation affect the exact result.
D1 status saves read/write only the affected invoice rows plus the revision. A matching revision
lets the browser accept the small status receipt without fetching all prompts again. Daily read
and write allowances are separate from storage capacity.

## Batch

Switch to Batch and enter one name per line. Numbered lists, commas, semicolons and labels are detected automatically. Each name gets the next queued eye values and a separate invoice number. Copy prompt 1 or 2 from each result row. Names are capitalized automatically.

## Batch management

The selection mode switch chooses what the selection covers:

- **Custom** — pick records yourself with the row checkboxes, including "select all matching" for the current filters.
- **All records** — every record in History, not just the ones on screen.
- **Batch** — select a saved batch from the dropdown; its records appear together in their original generation order. Generating a batch switches here automatically. Batch identity and original ordering are saved with the records, so the count and batch remain available after a refresh, on another device, and in backups. The currently chosen batch stays selected even if another device creates a newer one.

Earlier batches are recovered automatically when their records share an original generation request ID, or a precise matching creation timestamp and consecutive invoice/record numbers. The chooser marks these groups as **recovered**. If older records do not contain enough grouping information, select the ungrouped records in Custom and click **Save as batch**; this groups them without changing their names, prompts, statuses or invoice numbers. Records already in a batch cannot be silently reassigned.

Editing any checkbox returns to Custom and carries the current rows with it. Selections survive search/date/status changes, and the toolbar warns when selected records are outside the current view. Clear the selection at any time.

**Copy names** copies every selected buyer name, one per line — useful for pasting into another tool. Copy prompt 1, prompt 2 or both prompts as well; prompt copies retain the exact saved text, separated by `---` in the visible order. In generated batch results, the header also offers **All names** alongside All 1 / All 2.

Mark the selection Done, Paid, Pending or Unpaid; status changes are grouped into atomic writes of up to 50 records, update immediately, and retain each record's activity log. If a write fails after some groups were saved, the app reloads the confirmed state and leaves the selection in place for review.

The More menu also offers spreadsheet-safe CSV export and confirmed deletion of selected history records. Deletion does not restore consumed eye values or change the invoice number.

## Invoice tags

Use **Add tags** below the buyer input in Single or Batch. Type a label and press Enter (or click **Create**), then click **Use tags**. Created labels are reusable and get distinct, borderless colors that are saved in the shared workspace. Before generating a batch, choose shared tags for every buyer and use the small tag icon next to an individual detected name for any extra tags.

After generation, use the tag icon beside an invoice number in Single results, Batch results, or History. Select multiple invoices (or a saved batch) and click **Edit tags** in the selection toolbar to add or remove labels without replacing other tags. Tags do not affect either prompt, the invoice counter, or status. History can be filtered by tag, and exports include assigned tags. Saved tag colors and assignments are included in backups and sync across devices.

## Typefaces

Interface text uses **Inter** and every number uses **Roboto Mono**, so invoice figures, eye
values and prompt columns line up. Both are variable fonts hosted from this project
(`public/fonts`, SIL Open Font License 1.1) rather than loaded from a third-party CDN, so the app
looks the same on every device, keeps working offline, and loads no external font requests on
Cloudflare Pages. Only the Latin subsets are shipped, with the two main files preloaded in `<head>`.
To change the typeface later, replace the `.woff2` files and update the `@font-face` rules and the
`--sans` / `--mono` variables in `src/app/globals.css`.

## Editing a name

Each History row has a pencil next to the buyer name (the single-result view has one too). Type the
corrected name and press Enter, click the checkmark, or simply click away; Escape cancels without
saving. The name is stored in capitals and capped at 200 characters, and **both prompts are rebuilt
automatically** from that record's own invoice number, date, remark and eye values — so Prompt 1 and
Prompt 2 stay consistent without regenerating anything else. Status, note, activity log and invoice
number are untouched, and other devices pick the change up on their next sync.
