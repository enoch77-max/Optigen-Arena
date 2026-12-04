/**
 * Generates the demo workspace from the app's OWN production code, so the seeded
 * rows are exactly what Cloudflare D1 / the Pages Function would read and write:
 *
 *   src/preview/demo-workspace.json      full workspace (used by the isolated Vite preview)
 *   migrations/0003_demo_data.sql       D1-native `entries-v1` rows, idempotent
 *
 * Run: node scripts/build-demo.mjs
 * Nothing here is imported by Next.js or by the Pages Function at runtime.
 */
import { build } from "esbuild";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";

const ROOT = path.resolve(import.meta.dirname, "..");
const tmp = await mkdtemp(path.join(tmpdir(), "prompt-gen-demo-"));

async function bundle(entry, name) {
  const outfile = path.join(tmp, `${name}.mjs`);
  await build({ entryPoints: [path.join(ROOT, entry)], bundle: true, platform: "node", format: "esm", outfile, logLevel: "silent" });
  return import(`${pathToFileURL(outfile).href}?v=${Date.now()}`);
}

const [{ buildPrompts }, { splitWorkspace, joinWorkspace, ROW_FORMAT }] = await Promise.all([
  bundle("src/lib/prescriptions.ts", "prescriptions"),
  bundle("src/db/cloud-codec.ts", "cloud-codec"),
]);

/* ------------------------------------------------------------------ *
 * Demo data: 5 buyer names, each with a full R/E + L/E + P.D prescription.
 * The same 5 prescriptions are also queued as "eye values" so the Queue view
 * is populated and Generate can immediately produce the next invoice.
 * ------------------------------------------------------------------ */
const DATE = "2026-11-23";
const FIRST_INVOICE = 3780;
const REMARKS = ["Photochromic", "Blue cut", "Blue cut + Photochromic"];

const PEOPLE = [
  {
    name: "BILLAL HOSSAIN", remark: "Photochromic", tag: "VIP", done: false, paid: false, note: "",
    rx: { right: { sph: "-0.75", cyl: "+0.25", axis: "115" }, left: { sph: "-1.00", cyl: "+0.50", axis: "110" }, pd: "62.5" },
  },
  {
    name: "SHANEL FERNANDEZ", remark: "Blue cut", tag: "Blue cut", done: true, paid: false, note: "Collect on Friday",
    rx: { right: { sph: "-1.25", cyl: "-0.50", axis: "180" }, left: { sph: "-1.50", cyl: "-0.25", axis: "170" }, pd: "63" },
  },
  {
    name: "MD AMAN ULLAH", remark: "Blue cut + Photochromic", tag: "", done: false, paid: true, note: "",
    rx: { right: { sph: "+0.50", cyl: "-0.75", axis: "90" }, left: { sph: "+0.75", cyl: "-0.50", axis: "85" }, pd: "61" },
  },
  {
    name: "PRIYA RAMESH", remark: "Photochromic", tag: "Rush", done: true, paid: true, note: "Deliver by 30 Nov",
    rx: { right: { sph: "-2.00", cyl: "-1.00", axis: "10" }, left: { sph: "-2.25", cyl: "-0.75", axis: "165" }, pd: "64" },
  },
  {
    name: "ARJUN DESAI", remark: "Blue cut", tag: "VIP", done: false, paid: false, note: "",
    rx: { right: { sph: "-0.50", cyl: "+0.25", axis: "75" }, left: { sph: "-0.75", cyl: "+0.25", axis: "100" }, pd: "60.5" },
  },
];

const now = Date.now();
const history = PEOPLE.map((person, index) => {
  const invoiceNumber = FIRST_INVOICE + index;
  const { promptOne, promptTwo } = buildPrompts({
    name: person.name, date: DATE, invoiceNumber, remark: person.remark, prescription: person.rx,
  });
  return {
    id: 91001 + index,
    invoiceNumber,
    name: person.name,
    date: DATE,
    remark: person.remark,
    prescription: person.rx,
    promptOne,
    promptTwo,
    createdAt: new Date(now - (index + 1) * 36e5 * 6).toISOString(),
    done: person.done,
    paid: person.paid,
    note: person.note,
    ...(person.tag ? { tags: [person.tag] } : {}),
    activity: person.done ? [[Math.floor(now / 1000) - (index + 1) * 3600, "d"]] : [],
  };
});

const queue = PEOPLE.map((person, index) => ({
  id: 92001 + index,
  isSample: false,
  prescription: person.rx,
}));

const workspace = {
  settings: {
    date: DATE,
    nextInvoice: FIRST_INVOICE + PEOPLE.length,
    remark: REMARKS[0],
    remarkPresets: REMARKS,
    tagLibrary: [
      { name: "VIP", hue: 220 },
      { name: "Blue cut", hue: 196 },
      { name: "Rush", hue: 28 },
    ],
  },
  queue,
  history,
  drafts: { singleName: "", batchText: "", importText: "" },
};

/* Sanity check with the production codec: the row layout must round-trip. */
const { header, entries } = splitWorkspace(workspace);
if (JSON.parse(header).format !== ROW_FORMAT) throw new Error("Unexpected D1 row format.");
const roundTrip = joinWorkspace(header, entries);
if (roundTrip.history.length !== PEOPLE.length || roundTrip.queue.length !== PEOPLE.length) {
  throw new Error("D1 row layout did not round-trip.");
}

await writeFile(path.join(ROOT, "src/preview/demo-workspace.json"), JSON.stringify(workspace, null, 2) + "\n");

/* ------------------------------------------------------------------ *
 * SQL for Cloudflare D1. The default workspace id is the literal "personal":
 * keyFor() in src/lib/workspace-api.ts returns it unhashed (only workspace keys
 * typed by a user are hashed), with or without a WORKSPACE_KEY secret.
 *
 * Idempotent & non-destructive: the header row MUST be inserted first because
 * workspace_entries has a foreign key to shared_workspaces (D1 enables FKs).
 * Entry INSERTs are then guarded by that exact header (data + revision + stamp),
 * so a re-run, or a deployment that already holds real data, changes nothing.
 * ------------------------------------------------------------------ */
const KEY = "personal";
// Earlier revisions of this seed hashed the id. The app never reads that row, so it is removed.
const LEGACY_KEY = createHash("sha256").update("personal").digest("hex");
const q = (value) => `'${String(value).replaceAll("'", "''")}'`;
const stamp = new Date(now).toISOString();

const sql = [
  "-- Prompt Gen · demo workspace for Cloudflare D1 (idempotent, non-destructive).",
  "-- Generated by scripts/build-demo.mjs from the app's production prompt builder + D1 codec.",
  "-- Apply AFTER 0001_shared_workspaces.sql and 0002_workspace_entries.sql.",
  "-- Safe to re-run: if the default workspace already exists, NOTHING is inserted or overwritten.",
  "-- 5 buyers with full R/E + L/E + P.D eye values, plus 5 queued prescription sets.",
  "",
  "CREATE TABLE IF NOT EXISTS shared_workspaces (",
  "  id TEXT PRIMARY KEY NOT NULL,",
  "  data TEXT NOT NULL,",
  "  revision INTEGER NOT NULL DEFAULT 1,",
  "  updated_at TEXT NOT NULL",
  ");",
  "",
  "CREATE TABLE IF NOT EXISTS workspace_entries (",
  "  workspace TEXT NOT NULL REFERENCES shared_workspaces(id) ON DELETE CASCADE,",
  "  entry_key TEXT NOT NULL,",
  "  payload TEXT NOT NULL,",
  "  PRIMARY KEY (workspace, entry_key)",
  ");",
  "",
  "-- An earlier revision of this seed used a hashed workspace id that the app never reads.",
  "-- Remove those unreachable rows (no real workspace can have this id).",
  `DELETE FROM workspace_entries WHERE workspace = ${q(LEGACY_KEY)};`,
  `DELETE FROM shared_workspaces WHERE id = ${q(LEGACY_KEY)};`,
  "",
  "-- Header FIRST: workspace_entries has a FK to shared_workspaces and D1 enforces it.",
  "-- The OR IGNORE + NOT EXISTS guard makes this safe on an existing database.",
  `INSERT OR IGNORE INTO shared_workspaces (id, data, revision, updated_at)\n  SELECT ${q(KEY)}, ${q(header)}, 1, ${q(stamp)}\n  WHERE NOT EXISTS (SELECT 1 FROM shared_workspaces WHERE id = ${q(KEY)});`,
  "",
  "-- Each invoice / queued eye-value set is its own D1 row (the production entries-v1 layout).",
  "-- Guarded by the exact seeded header, so real data is never touched and re-runs are no-ops.",
  ...[...entries].map(([entryKey, payload]) =>
    `INSERT OR IGNORE INTO workspace_entries (workspace, entry_key, payload)\n  SELECT ${q(KEY)}, ${q(entryKey)}, ${q(payload)}\n  WHERE EXISTS (SELECT 1 FROM shared_workspaces WHERE id = ${q(KEY)} AND data = ${q(header)} AND revision = 1 AND updated_at = ${q(stamp)});`),
  "",
].join("\n");

await writeFile(path.join(ROOT, "migrations/0003_demo_data.sql"), sql);
await rm(tmp, { recursive: true, force: true });

const existing = await readFile(path.join(ROOT, "src/preview/demo-workspace.json"), "utf8");
console.log(`Demo workspace: ${JSON.parse(existing).history.length} buyers, ${JSON.parse(existing).queue.length} queued eye-value sets.`);
console.log(`D1 rows: 1 workspace header + ${entries.size} entries (${ROW_FORMAT}).`);
console.log("Wrote src/preview/demo-workspace.json and migrations/0003_demo_data.sql");
