import { drizzle } from "drizzle-orm/d1";
import { and, eq, exists, inArray, sql } from "drizzle-orm";
import type { BatchItem } from "drizzle-orm/batch";
import type { D1Database } from "@cloudflare/workers-types";
import { cloudWorkspaces as heads, workspaceEntries as entries } from "./cloud-schema";
import { ConflictError, type WorkspaceStore } from "./workspace-store";
import { normalizeWorkspace, type Generation, type WorkspaceData } from "../lib/local-store";
import { applyRecordUpdate, type RecordReceipt } from "../lib/record-activity";
import { joinWorkspace, ROW_FORMAT, splitWorkspace } from "./cloud-codec";
import { applyTagUpdates, extendTagLibrary, normalizeTagLibrary } from "../lib/tags";

const initialized = new WeakSet<object>();
const encoder = new TextEncoder();

// A fixed-size SQL statement with a bound JSON array avoids D1's 100-parameter limit.
// Each archive batch stays far below the 2 MB bound-value/row limit, even for UTF-8 text.
function* bulkValues(changed: Map<string, string>) {
  let parts: string[] = [];
  let bytes = 2;
  for (const pair of changed) {
    const encoded = JSON.stringify(pair);
    const size = encoder.encode(encoded).length + 1;
    if (size > 1_850_000) throw new Error("One record is too large to save in D1.");
    if (parts.length && bytes + size > 850_000) {
      yield `[${parts.join(",")}]`;
      parts = [];
      bytes = 2;
    }
    parts.push(encoded);
    bytes += size;
  }
  if (parts.length) yield `[${parts.join(",")}]`;
}

export function cloudStore(binding: D1Database): WorkspaceStore {
  const db = drizzle(binding);
  // This adapter lives for one request. Never share a user's payload in a process-level cache.
  let baseline: { key: string; revision: number; entries: Map<string, string> } | null = null;

  async function ready() {
    if (initialized.has(binding)) return;
    await db.run(sql`CREATE TABLE IF NOT EXISTS shared_workspaces (id TEXT PRIMARY KEY NOT NULL, data TEXT NOT NULL, revision INTEGER NOT NULL DEFAULT 1, updated_at TEXT NOT NULL)`);
    await db.run(sql`CREATE TABLE IF NOT EXISTS workspace_entries (workspace TEXT NOT NULL REFERENCES shared_workspaces(id) ON DELETE CASCADE, entry_key TEXT NOT NULL, payload TEXT NOT NULL, PRIMARY KEY (workspace, entry_key))`);
    initialized.add(binding);
  }

  async function read(key: string) {
    await ready();
    // A D1 batch is a transaction: the header and invoice rows are from the same revision.
    const [headers, rows] = await db.batch([
      db.select().from(heads).where(eq(heads.id, key)).limit(1),
      db.select({ key: entries.entryKey, data: entries.payload }).from(entries).where(eq(entries.workspace, key)),
    ]);
    if (!headers[0]) return null;
    const row = headers[0];
    const parts = new Map(rows.map((entry) => [entry.key, entry.data]));
    baseline = { key, revision: row.revision, entries: parts };
    return { data: joinWorkspace(row.data, parts), revision: row.revision, updatedAt: row.updatedAt };
  }

  async function write(key: string, expected: number, edits: Map<string, string>, removed: string[], header?: string) {
    await ready();
    const statements: BatchItem<"sqlite">[] = [];
    const updatedAt = new Date().toISOString();
    const check = and(eq(heads.id, key), eq(heads.revision, expected));
    const guard = exists(db.select({ id: heads.id }).from(heads).where(check));
    if (expected === 0) {
      // Uncommitted sentinel; the same transaction advances it to revision 1.
      statements.push(db.insert(heads).values({ id: key, data: "{}", revision: 0, updatedAt }).onConflictDoNothing());
    }
    if (removed.length) {
      statements.push(db.delete(entries).where(and(eq(entries.workspace, key), guard,
        sql`${entries.entryKey} IN (SELECT value FROM json_each(${JSON.stringify(removed)}))`)));
    }
    for (const payload of bulkValues(edits)) {
      statements.push(db.insert(entries).select(sql`SELECT ${key}, json_extract(value, '$[0]'), json_extract(value, '$[1]') FROM json_each(${payload}) WHERE ${guard}`)
        .onConflictDoUpdate({ target: [entries.workspace, entries.entryKey], set: { payload: sql`excluded.payload` } }));
    }
    // All previous statements have the same revision guard. Losing a race writes nothing.
    const finish = db.update(heads).set({ ...(header !== undefined ? { data: header } : {}), revision: expected + 1, updatedAt })
      .where(check).returning({ revision: heads.revision });
    if (!statements.length) return (await finish).length === 1;
    const results = await db.batch([statements[0], ...statements.slice(1), finish]);
    const last: unknown = results[results.length - 1];
    return Array.isArray(last) && last.length === 1;
  }

  async function save(key: string, revision: number, data: WorkspaceData) {
    if (revision && (baseline?.key !== key || baseline.revision !== revision)) {
      const current = await read(key);
      if (!current || current.revision !== revision) return false;
    }
    const { header, entries: next } = splitWorkspace(normalizeWorkspace(data));
    const previous = revision ? baseline?.entries : undefined;
    const edits = new Map([...next].filter(([id, payload]) => previous?.get(id) !== payload));
    const removed = previous ? [...previous.keys()].filter((id) => !next.has(id)) : [];
    return write(key, revision, edits, removed, header);
  }

  return {
    kind: "d1",
    async ping() { await ready(); await db.select({ id: heads.id }).from(heads).limit(1); },
    async peek(key) {
      await ready();
      const [row] = await db.select({ revision: heads.revision }).from(heads).where(eq(heads.id, key)).limit(1);
      return row?.revision ?? null;
    },
    read,
    insert: (key, data) => save(key, 0, data),
    update: save,
    async patchTags(key, updates, create) {
      await ready();
      const changes = new Map(updates.map((update) => [update.id, update]));
      const ids = JSON.stringify(updates.map((update) => `h:${update.id}`));
      for (let attempt = 0; attempt < 8; attempt++) {
        // One bound JSON value, even when there are more than 100 invoices in a request.
        const [headers, selected] = await db.batch([
          db.select({ data: heads.data, revision: heads.revision }).from(heads).where(eq(heads.id, key)).limit(1),
          db.select({ data: entries.payload }).from(entries).where(and(eq(entries.workspace, key),
            sql`${entries.entryKey} IN (SELECT value FROM json_each(${ids}))`)),
        ]);
        if (!headers[0]) return false;
        const head = headers[0];
        const manifest = JSON.parse(head.data) as { format?: string; settings: WorkspaceData["settings"] };
        if (manifest.format !== ROW_FORMAT) return false;
        if (selected.length !== updates.length) throw new Error("A record was removed on another device. Refresh and try again.");
        const oldLibrary = normalizeTagLibrary(manifest.settings.tagLibrary);
        const library = extendTagLibrary(oldLibrary, [...create, ...updates.flatMap((item) => item.add)]);
        const before = selected.map((row) => JSON.parse(row.data) as Generation);
        const after = applyTagUpdates(before, changes, library);
        const records = after.map((item) => ({ id: item.id, tags: item.tags ?? [] }));
        const edits = new Map<string, string>();
        after.forEach((item, i) => { if (item !== before[i]) edits.set(`h:${item.id}`, JSON.stringify(item)); });
        const header = library.length === oldLibrary.length ? undefined : JSON.stringify({
          ...manifest, settings: { ...manifest.settings, tagLibrary: library },
        });
        if (!edits.size && header === undefined) return { baseRevision: head.revision, revision: head.revision, library, records };
        if (await write(key, head.revision, edits, [], header)) {
          return { baseRevision: head.revision, revision: head.revision + 1, library, records };
        }
      }
      throw new ConflictError("Another device is updating tags. Please try again.");
    },
    async patchRecords(key, patches, timestamp) {
      await ready();
      const ids = patches.map((patch) => `h:${patch.id}`);
      for (let attempt = 0; attempt < 12; attempt++) {
        const [metadata, selected] = await db.batch([
          db.select({ revision: heads.revision, format: sql<string | null>`json_extract(${heads.data}, '$.format')` })
            .from(heads).where(eq(heads.id, key)).limit(1),
          db.select({ key: entries.entryKey, data: entries.payload }).from(entries)
            .where(and(eq(entries.workspace, key), inArray(entries.entryKey, ids))),
        ]);
        if (metadata[0]?.format !== ROW_FORMAT) return false; // legacy snapshot: migrate via the usual CAS save
        if (selected.length !== patches.length) throw new Error("A record was removed on another device. Refresh and try again.");
        const current = new Map(selected.map((row) => [row.key, JSON.parse(row.data) as Generation]));
        const edits = new Map<string, string>();
        const records: RecordReceipt["records"] = [];
        for (const patch of patches) {
          const id = `h:${patch.id}`;
          const item = current.get(id)!;
          const next = applyRecordUpdate(item, patch, timestamp);
          records.push({ id: next.id, name: next.name, done: !!next.done, paid: !!next.paid, aiGenerated: !!next.aiGenerated,
            archived: !!next.archived, archivedAt: next.archivedAt ?? "", note: next.note ?? "", activity: next.activity });
          if (item !== next) edits.set(id, JSON.stringify(next));
        }
        const baseRevision = metadata[0].revision;
        if (!edits.size || await write(key, baseRevision, edits, [])) {
          return { baseRevision, revision: baseRevision + (edits.size ? 1 : 0), records };
        }
      }
      throw new ConflictError("Another device is updating this record. Please try again.");
    },
  };
}
