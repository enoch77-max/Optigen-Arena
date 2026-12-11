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
import { joinWorkspace, parseWorkspaceManifest, splitWorkspace, type WorkspaceManifest } from "../db/cloud-codec";
import type { WorkspaceStore } from "../db/workspace-store";
import { normalizeWorkspace, type Generation, type QueueEntry, type WorkspaceData } from "../lib/local-store";
import { applyRecordUpdate, type RecordReceipt } from "../lib/record-activity";
import { planRequestedGeneration } from "../lib/generation";
import type { DraftReceipt } from "../lib/drafts";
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
    async patchDrafts(key, patch) {
      const db = load();
      seedIfEmpty(db, key);
      const row = db[key];
      const manifest = row && parseWorkspaceManifest(row.header);
      if (!row || !manifest) return false;
      const previous = manifest.drafts ?? { singleName: "", batchText: "", chunks: 0 };
      const next: NonNullable<WorkspaceManifest["drafts"]> = { ...previous };
      if (patch.singleName !== undefined) next.singleName = patch.singleName;
      if (patch.batchText !== undefined) next.batchText = patch.batchText;
      if (patch.tags !== undefined) next.tags = patch.tags;
      const entries = new Map(row.entries);
      if (patch.importText !== undefined) {
        const chunks = Math.ceil(patch.importText.length / 32000);
        for (let i = 0; i < chunks; i++) entries.set(`draft:${i}`, JSON.stringify(patch.importText.slice(i * 32000, (i + 1) * 32000)));
        for (let i = chunks; i < previous.chunks; i++) entries.delete(`draft:${i}`);
        next.chunks = chunks;
      }
      const header = JSON.stringify({ ...manifest, drafts: next });
      const receipt: DraftReceipt = { baseRevision: row.revision, revision: row.revision };
      if (header === row.header && patch.importText === undefined) return receipt;
      db[key] = { revision: row.revision + 1, header, entries: [...entries], updatedAt: new Date().toISOString() };
      persist(db);
      return { baseRevision: row.revision, revision: row.revision + 1 };
    },
    async generateRecords(key, request) {
      const db = load();
      seedIfEmpty(db, key);
      const row = db[key];
      const manifest = row && parseWorkspaceManifest(row.header);
      if (!row || !manifest) return false;
      const entries = new Map(row.entries);
      if (request.requestId) {
        const generations = [...entries].flatMap(([entryKey, payload]) => {
          if (!entryKey.startsWith("h:")) return [];
          const item = JSON.parse(payload) as Generation;
          return item.requestId === request.requestId ? [item] : [];
        }).sort((a, b) => b.invoiceNumber - a.invoiceNumber);
        if (generations.length) {
          return {
            generations, generation: generations[0], settings: manifest.settings, replayed: true,
            receipt: { baseRevision: row.revision, revision: row.revision, consumedQueueIds: [], replayed: true },
          };
        }
      }
      const queueIds = manifest.queueOrder.slice(0, request.names.length);
      if (queueIds.length !== request.names.length) throw new Error("Not enough eye values for every name, or the invoice limit was reached.");
      const queue = queueIds.map((id) => {
        const payload = entries.get(`q:${id}`);
        if (!payload) throw new Error("The queue changed on another device. Refresh and try again.");
        return JSON.parse(payload) as QueueEntry;
      });
      const nextHistoryId = manifest.historyOrder.reduce((max, id) => Math.max(max, id), 0) + 1;
      const planned = planRequestedGeneration(manifest.settings, queue, nextHistoryId, request);
      if (!planned) throw new Error("Not enough eye values for every name, or the invoice limit was reached.");
      for (const item of planned.generations) entries.set(`h:${item.id}`, JSON.stringify(item));
      for (const id of planned.consumedQueueIds) entries.delete(`q:${id}`);
      const header = JSON.stringify({
        ...manifest,
        settings: planned.settings,
        historyOrder: [...planned.generations.map((item) => item.id), ...manifest.historyOrder],
        queueOrder: manifest.queueOrder.slice(request.names.length),
      });
      db[key] = { revision: row.revision + 1, header, entries: [...entries], updatedAt: new Date().toISOString() };
      persist(db);
      return {
        generations: planned.generations, generation: planned.generation, settings: planned.settings, replayed: false,
        receipt: { baseRevision: row.revision, revision: row.revision + 1, consumedQueueIds: planned.consumedQueueIds, replayed: false },
      };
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
        records.push({ id: final.id, name: final.name, date: final.date, done: !!final.done, paid: !!final.paid, aiGenerated: !!final.aiGenerated,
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
