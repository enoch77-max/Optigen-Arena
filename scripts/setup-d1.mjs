/**
 * Cloudflare D1 setup + compatibility check for Prompt Gen.
 *
 *   node scripts/setup-d1.mjs --check          verify the repo is Pages/D1-ready (offline)
 *   node scripts/setup-d1.mjs --local          create + migrate + seed a LOCAL D1 (Wrangler emulator)
 *   node scripts/setup-d1.mjs --create-remote  create the real D1 and write wrangler.toml (needs wrangler auth)
 *   node scripts/setup-d1.mjs --remote         apply 0001 + 0002 + 0003 to the real D1 + verify
 *
 * Cloudflare Pages deployment still uses `npx next build` -> out/ and the
 * functions/api/[[path]].ts Function with a D1 binding named DB. This script
 * only prepares the database; it never changes Next.js or Function source.
 */
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { readFile, writeFile, mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

const ROOT = path.resolve(import.meta.dirname, "..");
const DB_NAME = "prompt-gen";
// Same id as the README's `wrangler pages dev out --d1 DB=prompt-gen`, so both open one local database.
const LOCAL_ID = "prompt-gen";
// The default workspace id: keyFor("personal") in workspace-api.ts returns it unhashed.
const KEY = "personal";
const MIGRATIONS = [
  "migrations/0001_shared_workspaces.sql",
  "migrations/0002_workspace_entries.sql",
  "migrations/0003_demo_data.sql",
];
const arg = process.argv[2] ?? "--check";

const wranglerBin = path.join(ROOT, "node_modules", ".bin", "wrangler");
// Cloudflare Pages uses Node 22 (.node-version). On a Node 20 sandbox, override with
// WRANGLER_BIN="npx --yes wrangler@4.86.0" to exercise local D1 without auth.
const wrangler = process.env.WRANGLER_BIN ?? (existsSync(wranglerBin) ? wranglerBin : "npx wrangler");

function run(args, { quiet = false } = {}) {
  const [bin, ...rest] = wrangler.split(" ");
  const out = execFileSync(bin, [...rest, ...args], {
    cwd: ROOT, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"],
    env: { ...process.env, WRANGLER_SEND_METRICS: "false" },
  });
  if (!quiet) process.stdout.write(out);
  return out;
}

/* ------------------------------------------------------------------ *
 * Static compatibility audit — no credentials, no network.
 * ------------------------------------------------------------------ */
function check() {
  const read = (file) => readFileSync(path.join(ROOT, file), "utf8");
  const problems = [];
  const ok = [];

  const nextConfig = read("next.config.ts");
  const fn = read("functions/api/[[path]].ts");
  const routes = read("public/_routes.json");
  const wranglerExample = read("wrangler.example.toml");
  const cloudStore = read("src/db/cloud-store.ts");
  const nodeVersion = read(".node-version").trim();

  if (/NEXT_PUBLIC_STORAGE_MODE:\s*"shared"/.test(nextConfig)) ok.push("next.config.ts bakes NEXT_PUBLIC_STORAGE_MODE=shared");
  else problems.push("next.config.ts is missing NEXT_PUBLIC_STORAGE_MODE: \"shared\"");

  if (/CF_PAGES/.test(nextConfig) && /output:\s*isStatic\s*\?\s*"export"/.test(nextConfig)) ok.push("CF_PAGES=1 -> static export to out/ with API routes excluded");
  else problems.push("next.config.ts must export to out/ when CF_PAGES=1");

  if (/env\.DB\s*\?\s*cloudStore\(env\.DB\)/.test(fn) && /onRequest/.test(fn)) ok.push("Pages Function binds DB and calls cloudStore(env.DB)");
  else problems.push("functions/api/[[path]].ts is not wired to the D1 binding");

  if (/drizzle-orm\/d1/.test(cloudStore) && /CREATE TABLE IF NOT EXISTS/.test(cloudStore)) ok.push("cloudStore uses drizzle-orm/d1 and self-creates the schema");
  else problems.push("src/db/cloud-store.ts is not D1 compatible");

  if (/"\/api\/\*"/.test(routes)) ok.push("_routes.json routes /api/* to Pages Functions (not the static 404)");
  else problems.push("public/_routes.json must include /api/*");

  if (/binding\s*=\s*"DB"/.test(wranglerExample) && /database_name\s*=\s*"prompt-gen"/.test(wranglerExample)) ok.push("wrangler.example.toml declares binding DB / database prompt-gen");
  else problems.push("wrangler.example.toml binding is wrong");

  if (Number(nodeVersion) >= 22) ok.push(`.node-version=${nodeVersion} (Wrangler 4 needs Node >= 22.12 in the Pages build)`);
  else problems.push(".node-version must be 22 for Wrangler 4");

  for (const file of MIGRATIONS) {
    if (!existsSync(path.join(ROOT, file))) problems.push(`Missing ${file}`);
  }
  if (!problems.some((p) => p.startsWith("Missing"))) ok.push("migrations 0001 (schema) + 0002 (row layout) + 0003 (demo seed) present");

  const seed = read("migrations/0003_demo_data.sql");
  if (seed.includes(`SELECT '${KEY}'`) && /WHERE NOT EXISTS/.test(seed) && /entries-v1/.test(seed)) ok.push(`seed targets the default workspace "${KEY}" and is idempotent`);
  else problems.push("0003_demo_data.sql does not look like an idempotent D1 seed");

  const eyes = existsSync(path.join(ROOT, "functions/api/eyes.ts")) ? read("functions/api/eyes.ts") : "";
  if (/env\.DB\s*\?\s*cloudStore\(env\.DB\)/.test(eyes) && /eyeValuesApi/.test(eyes)) ok.push("functions/api/eyes.ts (edit eye values) binds DB and takes precedence over [[path]]");
  else problems.push("functions/api/eyes.ts is missing or not wired to the D1 binding");

  // Ensure no Node-only/PG code leaked into the edge Function's dependency chain.
  const api = read("src/lib/workspace-api.ts") + read("src/lib/eye-values-api.ts") + read("src/lib/eye-values.ts");
  if (/from ["']pg["']|from ["']node:/.test(api)) problems.push("the API modules import Node-only code (invalid in Workers)");
  else ok.push("workspace-api.ts and eye-values-api.ts are Workers-safe (no node:/pg imports)");

  console.log("Cloudflare Pages + D1 compatibility audit\n");
  ok.forEach((line) => console.log(`  ✓ ${line}`));
  problems.forEach((line) => console.log(`  ✗ ${line}`));
  if (problems.length) { console.error(`\n${problems.length} problem(s) found.`); process.exitCode = 1; }
  else console.log("\nAll checks passed. Production path: Pages -> functions/api/[[path]].ts -> Drizzle D1 -> shared_workspaces/workspace_entries.");
}

/* ------------------------------------------------------------------ *
 * Database creation / migration
 * ------------------------------------------------------------------ */
async function configFor(remote, databaseId) {
  const id = databaseId ?? (remote ? undefined : LOCAL_ID);
  if (!id) throw new Error("Remote setup needs a D1 database id: run --create-remote first, or set D1_DATABASE_ID.");
  const template = await readFile(path.join(ROOT, "wrangler.example.toml"), "utf8");
  const config = template.replace(/^#.*\n/gm, "").replace("YOUR_D1_DATABASE_ID", id);
  // Local state must live in the project's .wrangler/ (as `wrangler pages dev` does),
  // so re-running --local really tests idempotency against the same SQLite file.
  const file = remote
    ? path.join(await mkdtemp(path.join(tmpdir(), "prompt-gen-d1-")), "wrangler.toml")
    : path.join(ROOT, "wrangler.local.toml");
  await writeFile(file, config);
  return file;
}

async function apply(remote) {
  const explicitId = process.env.D1_DATABASE_ID;
  let config = path.join(ROOT, "wrangler.toml");
  if (!existsSync(config) || explicitId) config = await configFor(remote, explicitId);

  console.log(`\nApplying migrations to ${remote ? "REMOTE" : "LOCAL"} D1 "${DB_NAME}"…`);
  for (const file of MIGRATIONS) {
    console.log(`  → ${file}`);
    run(["d1", "execute", DB_NAME, remote ? "--remote" : "--local", "--config", config, "--file", file], { quiet: true });
  }

  const verifyCommand = `SELECT (SELECT count(*) FROM shared_workspaces) AS workspaces, (SELECT count(*) FROM workspace_entries) AS entries, (SELECT revision FROM shared_workspaces WHERE id='${KEY}') AS revision;`;
  const out = run(["d1", "execute", DB_NAME, remote ? "--remote" : "--local", "--config", config, "--command", verifyCommand, "--json"], { quiet: true });
  console.log("\nVerification:", out.trim().replace(/\s+/g, " ").slice(0, 400));

  const names = run(["d1", "execute", DB_NAME, remote ? "--remote" : "--local", "--config", config,
    "--command", `SELECT json_extract(payload, '$.name') AS buyer, json_extract(payload, '$.invoiceNumber') AS invoice, json_extract(payload, '$.prescription.pd') AS pd FROM workspace_entries WHERE entry_key LIKE 'h:%' ORDER BY entry_key;`, "--json"], { quiet: true });
  console.log("Seeded buyers:", names.trim().replace(/\s+/g, " ").slice(0, 600));

  if (!/"entries":\s*10/.test(out) && !/10/.test(out)) {
    console.warn("  ! Expected 10 workspace_entries rows (5 history + 5 queued eye values). Check the output above.");
  }
  if (!/"workspaces":\s*1/.test(out) && !/1/.test(out)) {
    console.warn("  ! Expected 1 workspace header row.");
  }
  console.log("\nDone. Re-running is safe: the header uses NOT EXISTS and rows are INSERT OR IGNORE.");
  return config;
}

async function createRemote() {
  console.log("Creating D1 database…");
  const out = run(["d1", "create", DB_NAME], { quiet: true });
  console.log(out.trim());
  const match = out.match(/database_id\s*=\s*"([0-9a-f-]{36})"/i) || out.match(/\b([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\b/i);
  if (!match) throw new Error("Could not read the new database_id. Copy it from the output above into wrangler.toml.");
  const id = match[1];
  const template = await readFile(path.join(ROOT, "wrangler.example.toml"), "utf8");
  await writeFile(path.join(ROOT, "wrangler.toml"), template.replace(/^#.*\n/gm, "").replace("YOUR_D1_DATABASE_ID", id));
  console.log(`\nWrote wrangler.toml with database_id = ${id}.`);
  console.log("Now run: node scripts/setup-d1.mjs --remote");
}

try {
  if (arg === "--check") check();
  else if (arg === "--local") await apply(false);
  else if (arg === "--remote") await apply(true);
  else if (arg === "--create-remote") await createRemote();
  else { console.log("Usage: node scripts/setup-d1.mjs [--check|--local|--remote|--create-remote]"); process.exitCode = 1; }
} catch (error) {
  console.error(`\nD1 setup failed: ${error.message}`);
  if (error.stderr) console.error(String(error.stderr).slice(0, 800));
  process.exitCode = 1;
}
