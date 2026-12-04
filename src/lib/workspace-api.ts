import { applyRecordUpdate, type RecordUpdate } from "./record-activity";
import { assignBatch } from "./batch-groups";
import { MAX_RECORDS_PER_TAG_UPDATE, applyTagUpdates, canonicalTags, extendTagLibrary, readTagList, tagsForBuyer, type BuyerTags, type TagUpdate } from "./tags";
import { ConflictError, mutateWorkspace, type WorkspaceStore } from "../db/workspace-store";
import { applyLocalImport, applyLocalUndo, createDefaultWorkspace, MAX_INVOICE, normalizeWorkspace, normalizeWorkspaceDrafts, planGeneration } from "./local-store";
import { isValidDate, MAX_BATCH, normalizeName, parsePrescriptions } from "./prescriptions";

const json = (data: unknown, status = 200) => Response.json(data, { status, headers: { "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" } });

async function keyFor(value: string) {
  if (value === "personal") return "personal";
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return Array.from(new Uint8Array(digest)).map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

export async function workspaceApi(request: Request, store: WorkspaceStore | null, requiredKey?: string): Promise<Response> {
  const suppliedKey = request.headers.get("x-workspace-key")?.trim() || "";
  if (new URL(request.url).pathname !== "/api/health" && requiredKey && suppliedKey !== requiredKey) return json({ error: "Enter your workspace key to connect.", requiresKey: true }, 401);
  const key = await keyFor(requiredKey && suppliedKey === requiredKey ? "personal" : suppliedKey || "personal");
  const path = new URL(request.url).pathname.replace(/\/$/, "");
  if (path === "/api/health") {
    try { if (!store) return json({ ok: false, db: false, mode: "unconfigured" }, 503); if (store.ping) await store.ping(); return json({ ok: true, db: true, mode: store.kind }); }
    catch { return json({ ok: false, db: false }, 503); }
  }
  if (!store) return json({ dbAvailable: false, error: "Shared database is not connected. Bind a D1 database named DB on Cloudflare Pages." }, 503);

  try {
    const fallback = createDefaultWorkspace();
    const method = request.method;
    const body = method === "GET" || method === "HEAD" ? {} : await request.json().catch(() => ({}));
    if (path === "/api/workspace" && method === "GET") {
      const sinceRaw = new URL(request.url).searchParams.get("since");
      if (sinceRaw !== null && /^\d+$/.test(sinceRaw)) {
        const revision = (await store.peek(key)) ?? 0;
        if (revision === Number(sinceRaw)) {
          return json({ dbAvailable: true, storage: store.kind, revision, unchanged: true });
        }
      }
      const saved = await store.read(key);
      return json({ dbAvailable: true, storage: store.kind, revision: saved?.revision ?? 0, updatedAt: saved?.updatedAt ?? null, fresh: !saved, ...(saved?.data ?? fallback) });
    }
    if (path === "/api/workspace" && (method === "PATCH" || method === "PUT")) {
      if (method === "PUT") {
        if (!body.settings || !Array.isArray(body.queue)) return json({ error: "Not a valid backup file." }, 400);
        const data = normalizeWorkspace(body);
        if (data.queue.length > 20000 || data.history.length > 20000) return json({ error: "Backup is too large." }, 400);
        if (body.initial === true) {
          const current = await store.read(key);
          if (current) return json({ dbAvailable: true, revision: current.revision, ...current.data, skipped: true });
          if (!await store.insert(key, data)) return json({ error: "Another device already connected. Refresh to see its data." }, 409);
          return json({ dbAvailable: true, revision: 1, ...data });
        }
        return json(await mutateWorkspace(store, key, fallback, () => ({ data, result: { dbAvailable: true, restored: true } })));
      }
      const drafts = normalizeWorkspaceDrafts(body.drafts);
      if (drafts) {
        return json(await mutateWorkspace(store, key, fallback, (current) => ({ data: { ...current, drafts }, result: { dbAvailable: true } })));
      }
      const patch = Object.fromEntries(Object.entries(body).filter(([key]) => ["date", "nextInvoice", "remark", "remarkPresets"].includes(key))) as Partial<typeof fallback.settings>;
      if (patch.date !== undefined && (typeof patch.date !== "string" || !isValidDate(patch.date))) return json({ error: "Select a valid date." }, 400);
      if (patch.nextInvoice !== undefined && (!Number.isInteger(patch.nextInvoice) || patch.nextInvoice < 1 || patch.nextInvoice > MAX_INVOICE)) return json({ error: "Enter a valid invoice number." }, 400);
      if (patch.remark !== undefined && (typeof patch.remark !== "string" || !patch.remark.trim() || patch.remark.length > 150)) return json({ error: "Enter a remark of 1–150 characters." }, 400);
      if (patch.remarkPresets !== undefined && (!Array.isArray(patch.remarkPresets) || patch.remarkPresets.length > 30 || patch.remarkPresets.some((item) => typeof item !== "string" || !item.trim() || item.length > 150))) return json({ error: "Invalid remark presets." }, 400);
      return json(await mutateWorkspace(store, key, fallback, (current) => {
        const data = { ...current, settings: { ...current.settings, ...patch } };
        return { data, result: { dbAvailable: true, settings: data.settings } };
      }));
    }
    if (path === "/api/generate" && method === "POST") {
      const names = (Array.isArray(body.names) ? body.names : [body.name]).filter((name: unknown): name is string => typeof name === "string").map(normalizeName).filter(Boolean);
      if (!names.length || names.length > MAX_BATCH || names.some((name: string) => name.length > 200)) return json({ error: `Enter 1–${MAX_BATCH} names, up to 200 characters each.` }, 400);
      if (typeof body.date !== "string" || !isValidDate(body.date)) return json({ error: "Select a valid date." }, 400);
      if (typeof body.remark !== "string" || !body.remark.trim() || body.remark.length > 150) return json({ error: "Enter a remark of 1–150 characters." }, 400);
      const requestId = typeof body.requestId === "string" ? body.requestId : "";
      if (requestId.length > 200) return json({ error: "Request ID is too long." }, 400);
      if (body.generationMode !== undefined && body.generationMode !== "single" && body.generationMode !== "batch") return json({ error: "Invalid generation mode." }, 400);
      // One stable identity for the entire request, including retries and single-name batches.
      const batchId = body.generationMode === "batch" || names.length > 1 ? `batch:${requestId || crypto.randomUUID()}` : undefined;
      const commonTags = readTagList(body.tags);
      const buyerTags: BuyerTags[] = [];
      if (body.buyerTags !== undefined) {
        if (!Array.isArray(body.buyerTags) || body.buyerTags.length > MAX_BATCH) return json({ error: "Invalid per-buyer tags." }, 400);
        const seen = new Set<string>();
        for (const entry of body.buyerTags) {
          const name = typeof entry?.name === "string" ? normalizeName(entry.name) : "";
          if (!names.includes(name) || seen.has(name)) return json({ error: "Per-buyer tags must match a unique name in this generation." }, 400);
          seen.add(name);
          buyerTags.push({ name, tags: readTagList(entry.tags) });
        }
      }
      const tagsByName = names.map((name: string) => tagsForBuyer(commonTags, buyerTags, name));
      const labels = tagsByName.flat();
      return json(await mutateWorkspace(store, key, fallback, (current) => {
        const duplicate = requestId ? current.history.filter((item) => item.requestId === requestId) : [];
        if (duplicate.length) return { data: current, result: { dbAvailable: true, generations: duplicate.slice().reverse(), generation: duplicate[0], settings: current.settings, replayed: true } };
        const library = extendTagLibrary(current.settings.tagLibrary, labels);
        const inputs = names.map((name: string, index: number) => ({
          name, date: body.date, remark: body.remark.trim(), tags: canonicalTags(tagsByName[index], library),
        }));
        const plan = planGeneration(current, inputs, batchId);
        if (!plan) throw new Error("Not enough eye values for every name, or the invoice limit was reached.");
        const generations = plan.generations.map((item) => requestId ? { ...item, requestId } : item);
        const data = {
          ...current,
          settings: { ...current.settings, date: body.date as string, remark: body.remark.trim(), nextInvoice: plan.nextInvoice,
            ...(library.length ? { tagLibrary: library } : {}) },
          queue: current.queue.slice(plan.used),
          history: [...generations.slice().reverse(), ...current.history],
        };
        return { data, result: { dbAvailable: true, generations: generations.slice().reverse(), generation: generations[generations.length - 1], settings: data.settings, replayed: false } };
      }));
    }
    if (path === "/api/batches" && method === "POST") {
      const ids: unknown[] = Array.isArray(body.ids) ? body.ids : [];
      if (!ids.length || ids.length > MAX_BATCH || ids.some((id) => !Number.isSafeInteger(id) || (id as number) < 1)) {
        return json({ error: `Select 1–${MAX_BATCH} valid records.` }, 400);
      }
      if (new Set(ids).size !== ids.length) return json({ error: "Duplicate records cannot be grouped." }, 400);
      const requestId = typeof body.requestId === "string" ? body.requestId : "";
      if (requestId.length > 200) return json({ error: "Request ID is too long." }, 400);
      const batchId = `manual:${requestId || crypto.randomUUID()}`;
      const createdAt = new Date().toISOString();
      return json(await mutateWorkspace(store, key, fallback, (current) => {
        const selected = current.history.filter((item) => (ids as number[]).includes(item.id));
        // A retry after a lost response must not fail or create a second group.
        if (requestId && selected.length === ids.length && selected.every((item) => item.batchId === batchId)) {
          return { data: current, result: { dbAvailable: true, batchId, count: ids.length, replayed: true } };
        }
        return {
          data: { ...current, history: assignBatch(current.history, ids as number[], batchId, createdAt) },
          result: { dbAvailable: true, batchId, count: ids.length, replayed: false },
        };
      }));
    }
    if (path === "/api/queue" && method === "POST") {
      if (typeof body.text !== "string" || body.text.length > 1000000) return json({ error: "Paste prescription values under 1 MB." }, 400);
      if (body.mode !== "append" && body.mode !== "replace") return json({ error: "Choose append or replace." }, 400);
      const parsed = parsePrescriptions(body.text);
      if (parsed.errors.length || !parsed.items.length) return json({ error: parsed.errors[0] || "Add at least one prescription." }, 400);
      if (parsed.items.length > 5000) return json({ error: "Import at most 5,000 sets at a time." }, 400);
      return json(await mutateWorkspace(store, key, fallback, (current) => ({ data: applyLocalImport(current, parsed.items, body.mode), result: { dbAvailable: true, added: parsed.items.length } })));
    }
    if (path === "/api/queue" && method === "DELETE") {
      return json(await mutateWorkspace(store, key, fallback, (current) => ({ data: { ...current, queue: body.all ? [] : current.queue.filter((item) => item.id !== body.id) }, result: { dbAvailable: true } })));
    }
    if (path === "/api/history" && method === "DELETE") {
      const all = body.all === true;
      const rawIds: unknown[] = Array.isArray(body.ids) ? body.ids : [body.id];
      if (!all && (!rawIds.length || rawIds.length > 20000 || rawIds.some((id) => !Number.isSafeInteger(id) || (id as number) < 1))) {
        return json({ error: "Select valid records to delete (up to 20,000)." }, 400);
      }
      const ids = new Set(rawIds as number[]);
      return json(await mutateWorkspace(store, key, fallback, (current) => {
        const history = all ? [] : current.history.filter((item) => !ids.has(item.id));
        return { data: { ...current, history }, result: { dbAvailable: true, removed: current.history.length - history.length } };
      }));
    }
    if (path === "/api/undo" && method === "POST") {
      if (!Number.isInteger(body.id)) return json({ error: "Nothing to undo." }, 400);
      return json(await mutateWorkspace(store, key, fallback, (current) => ({ data: applyLocalUndo(current, body.id), result: { dbAvailable: true } })));
    }
    if (path === "/api/status" && method === "POST") {
      type RecordPatch = RecordUpdate;
      const supplied: unknown[] = Array.isArray(body.updates) ? body.updates : [body];
      if (supplied.length < 1 || supplied.length > 50) return json({ error: "Update 1–50 records at a time." }, 400);
      const updates = new Map<number, RecordPatch>();
      for (const candidate of supplied) {
        if (!candidate || typeof candidate !== "object") return json({ error: "Invalid record update." }, 400);
        const row = candidate as RecordPatch;
        if (!Number.isInteger(row.id) || row.id < 1) return json({ error: "Select a record to update." }, 400);
        const patch: RecordPatch = { id: row.id };
        if (row.done !== undefined) {
          if (typeof row.done !== "boolean") return json({ error: "Invalid done state." }, 400);
          patch.done = row.done;
        }
        if (row.paid !== undefined) {
          if (typeof row.paid !== "boolean") return json({ error: "Invalid paid state." }, 400);
          patch.paid = row.paid;
        }
        if (row.aiGenerated !== undefined) {
          if (typeof row.aiGenerated !== "boolean") return json({ error: "Invalid AI generated state." }, 400);
          patch.aiGenerated = row.aiGenerated;
        }
        if (row.archived !== undefined) {
          if (typeof row.archived !== "boolean") return json({ error: "Invalid archive state." }, 400);
          patch.archived = row.archived;
        }
        if (row.note !== undefined) {
          if (typeof row.note !== "string" || row.note.length > 800) return json({ error: "Notes must be 800 characters or fewer." }, 400);
          patch.note = row.note.trim();
        }
        if (row.name !== undefined) {
          if (typeof row.name !== "string" || !normalizeName(row.name)) return json({ error: "Enter a buyer name." }, 400);
          if (normalizeName(row.name).length > 200) return json({ error: "Names must be 200 characters or fewer." }, 400);
          patch.name = row.name;
        }
        if (Object.keys(patch).length < 2) return json({ error: "Nothing to update." }, 400);
        updates.set(row.id, { ...updates.get(row.id), ...patch });
      }
      // The server timestamps confirmed transitions, never client clocks or optimistic clicks.
      const timestamp = Math.floor(Date.now() / 1000);
      if (store.patchRecords) {
        const receipt = await store.patchRecords(key, [...updates.values()], timestamp);
        if (receipt) return json({ dbAvailable: true, updated: [...updates.keys()], receipt });
      }
      return json(await mutateWorkspace(store, key, fallback, (current) => {
        const ids = new Set(current.history.map((item) => item.id));
        for (const id of updates.keys()) if (!ids.has(id)) throw new Error("Record not found. It may have been deleted on another device.");
        const data = {
          ...current,
          history: current.history.map((item) => {
            const patch = updates.get(item.id);
            return patch ? applyRecordUpdate(item, patch, timestamp) : item;
          }),
        };
        return { data, result: { dbAvailable: true, updated: [...updates.keys()] } };
      }));
    }
    if (path === "/api/tags" && method === "POST") {
      const create = readTagList(body?.create);
      const supplied: unknown = body?.updates ?? [];
      if (!Array.isArray(supplied) || supplied.length > MAX_RECORDS_PER_TAG_UPDATE) {
        return json({ error: `Update up to ${MAX_RECORDS_PER_TAG_UPDATE} records at a time.` }, 400);
      }
      const changes = new Map<number, TagUpdate>();
      for (const candidate of supplied) {
        if (!candidate || typeof candidate !== "object") return json({ error: "Invalid tag update." }, 400);
        const row = candidate as { id: number; add?: unknown; remove?: unknown };
        if (!Number.isSafeInteger(row.id) || row.id < 1 || changes.has(row.id)) return json({ error: "Select unique, valid records." }, 400);
        const add = readTagList(row.add);
        const remove = readTagList(row.remove);
        if (!add.length && !remove.length) return json({ error: "No tag changes for one of the selected records." }, 400);
        changes.set(row.id, { id: row.id, add, remove });
      }
      if (!changes.size && !create.length) return json({ error: "No tag changes." }, 400);
      const updates = [...changes.values()];
      if (store.patchTags) {
        const receipt = await store.patchTags(key, updates, create);
        if (receipt) return json({ dbAvailable: true, updated: [...changes.keys()], receipt });
      }
      return json(await mutateWorkspace(store, key, fallback, (current) => {
        const existing = new Set(current.history.map((item) => item.id));
        for (const id of changes.keys()) if (!existing.has(id)) throw new Error("A record was removed on another device. Refresh and try again.");
        const library = extendTagLibrary(current.settings.tagLibrary, [...create, ...updates.flatMap((item) => item.add)]);
        return {
          data: { ...current, settings: { ...current.settings, tagLibrary: library }, history: applyTagUpdates(current.history, changes, library) },
          result: { dbAvailable: true, updated: [...changes.keys()] },
        };
      }));
    }
    return json({ error: "Not found." }, 404);
  } catch (error) {
    if (error instanceof ConflictError) return json({ error: error.message }, 409);
    console.error("Workspace API", error);
    return json({ error: error instanceof Error ? error.message : "Could not save your workspace." }, 400);
  }
}
