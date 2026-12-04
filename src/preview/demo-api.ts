/**
 * PREVIEW ONLY — never imported by Next.js, the Pages Function, or any production module.
 *
 * Cloudflare Pages serves /api/* with functions/api/[[path]].ts backed by a real D1 binding.
 * The static single-file preview has no server, so this module emulates that D1 binding in
 * the browser: it routes /api/* through the *real* src/lib/workspace-api.ts and stores rows
 * in localStorage using the *real* src/db/cloud-codec.ts "entries-v1" layout.
 *
 * Result: the preview boots in Shared mode, shows the seeded buyers + eye values, and every
 * production feature (generate, queue, status, tags, undo, drafts, polling) behaves the same
 * way it does against Cloudflare D1. Data survives reloads in this browser.
 */
import { joinWorkspace, splitWorkspace } from "../db/cloud-codec";
import type { WorkspaceStore } from "../db/workspace-store";
import { normalizeWorkspace, type Generation, type WorkspaceData } from "../lib/local-store";
import { applyRecordUpdate, type RecordReceipt } from "../lib/record-activity";
import { eyeValuesApi } from "../lib/eye-values-api";
import { workspaceApi } from "../lib/workspace-api";
import demoWorkspace from "./demo-workspace.json";

type Snapshot = { revision: number; header: string; entries: Array<[string, string]>; updatedAt: string };
type Database = Record<string, Snapshot>;

const STORAGE_KEY = "prompt-gen:preview-d1:v1";
const SEED = demoWorkspace as unknown as WorkspaceData;

function load(): Database {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    const parsed = raw ? JSON.parse(raw) : {};
    return parsed && typeof parsed === "object" ? parsed as Database : {};
  } catch {
    return {};
  }
}

function persist(db: Database) {
  try { window.localStorage.setItem(STORAGE_KEY, JSON.stringify(db)); } catch { /* storage can be blocked */ }
}

function snapshot(data: WorkspaceData, revision: number): Snapshot {
  const { header, entries } = splitWorkspace(normalizeWorkspace(data));
  return { revision, header, entries: [...entries], updatedAt: new Date().toISOString() };
}

/** Seeds the demo workspace the first time the (empty) D1 emulator is opened. */
function seedIfEmpty(db: Database, key: string) {
  if (db[key] || Object.keys(db).length > 0) return;
  db[key] = snapshot(SEED, 1);
  persist(db);
}

export function installDemoD1() {
  if (typeof window === "undefined" || !window.localStorage || !globalThis.crypto?.subtle) return;
  const marker = "__promptGenPreviewD1__" as const;
  if ((window as unknown as Record<string, unknown>)[marker]) return;

  const store: WorkspaceStore = {
    kind: "d1",
    async ping() {},
    async peek(key) {
      const db = load();
      seedIfEmpty(db, key);
      return db[key]?.revision ?? null;
    },
    async read(key) {
      const db = load();
      seedIfEmpty(db, key);
      const row = db[key];
      if (!row) return null;
      return { data: joinWorkspace(row.header, new Map(row.entries)), revision: row.revision, updatedAt: row.updatedAt };
    },
    async insert(key, data) {
      const db = load();
      if (db[key]) return false;
      db[key] = snapshot(data, 1);
      persist(db);
      return true;
    },
    async update(key, revision, data) {
      const db = load();
      if (!db[key] || db[key].revision !== revision) return false;
      db[key] = snapshot(data, revision + 1);
      persist(db);
      return true;
    },
    // Same contract as the D1 store: rewrite only the changed records and return a small receipt,
    // so the browser applies the change in place instead of downloading the whole workspace.
    async patchRecords(key, patches, timestamp) {
      const db = load();
      seedIfEmpty(db, key);
      const row = db[key];
      if (!row) return false;
      const data = joinWorkspace(row.header, new Map(row.entries));
      const byId = new Map(data.history.map((item) => [item.id, item]));
      if (patches.some((patch) => !byId.has(patch.id))) throw new Error("A record was removed on another device. Refresh and try again.");
      const finalById = new Map<number, Generation>();
      const records: RecordReceipt["records"] = [];
      for (const patch of patches) {
        const item = byId.get(patch.id)!;
        const next = applyRecordUpdate(item, patch, timestamp);
        if (next !== item) finalById.set(next.id, next);
        const final = finalById.get(patch.id) ?? item;
        records.push({ id: final.id, name: final.name, done: !!final.done, paid: !!final.paid, aiGenerated: !!final.aiGenerated,
          archived: !!final.archived, archivedAt: final.archivedAt ?? "", note: final.note ?? "", activity: final.activity });
      }
      if (!finalById.size) return { baseRevision: row.revision, revision: row.revision, records };
      const history = data.history.map((item) => finalById.get(item.id) ?? item);
      db[key] = snapshot({ ...data, history }, row.revision + 1);
      persist(db);
      return { baseRevision: row.revision, revision: row.revision + 1, records };
    },
  };

  const originalFetch = typeof window.fetch === "function"
    ? window.fetch.bind(window)
    : () => Promise.reject(new Error("Preview has no network fetch."));
  const handler = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    let pathname: string;
    try { pathname = new URL(url, window.location.href).pathname; } catch { return originalFetch(input, init); }
    if (!pathname.startsWith("/api/")) return originalFetch(input, init);
    const request = input instanceof Request ? input : new Request(new URL(url, window.location.href), init);
    try {
      // Mirrors Pages routing: functions/api/eyes.ts wins over the [[path]] catch-all.
      if (pathname.replace(/\/$/, "") === "/api/eyes") return await eyeValuesApi(request, store);
      return await workspaceApi(request, store);
    } catch (error) {
      return Response.json({ error: error instanceof Error ? error.message : "Preview database error." }, { status: 500 });
    }
  };

  window.fetch = handler;
  (globalThis as unknown as { fetch: typeof window.fetch }).fetch = handler;
  (window as unknown as Record<string, unknown>)[marker] = true;
}
