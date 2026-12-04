import { ConflictError, type WorkspaceStore } from "../db/workspace-store";
import { applyEyeUpdates, MAX_EYE_UPDATES, readPrescription, type EyeReceipt, type EyeUpdate } from "./eye-values";
import { createDefaultWorkspace } from "./local-store";

const json = (data: unknown, status = 200) =>
  Response.json(data, { status, headers: { "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" } });

/** Same rule as keyFor() in workspace-api.ts, so both APIs always open the same workspace. */
async function workspaceId(value: string) {
  if (value === "personal") return "personal";
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return Array.from(new Uint8Array(digest)).map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

/**
 * POST /api/eyes — edits the values of queued eye-value sets in place.
 *
 * Body: { updates: [{ id, prescription: { right: { sph, cyl, axis }, left: { … }, pd } }] } (or one such object).
 * Works with every WorkspaceStore (Cloudflare D1 and PostgreSQL) through the same revisioned
 * compare-and-swap the rest of the API uses, so an edit can never resurrect a set that another
 * device already used. On D1 only the edited rows and the header are written.
 */
export async function eyeValuesApi(request: Request, store: WorkspaceStore | null, requiredKey?: string): Promise<Response> {
  const suppliedKey = request.headers.get("x-workspace-key")?.trim() || "";
  if (requiredKey && suppliedKey !== requiredKey) return json({ error: "Enter your workspace key to connect.", requiresKey: true }, 401);
  if (!store) return json({ dbAvailable: false, error: "Shared database is not connected. Bind a D1 database named DB on Cloudflare Pages." }, 503);
  if (request.method !== "POST") return json({ error: "Not found." }, 404);
  const key = await workspaceId(requiredKey && suppliedKey === requiredKey ? "personal" : suppliedKey || "personal");

  try {
    const body: unknown = await request.json().catch(() => null);
    const supplied: unknown[] = body && typeof body === "object" && Array.isArray((body as { updates?: unknown }).updates)
      ? (body as { updates: unknown[] }).updates
      : [body];
    if (supplied.length < 1 || supplied.length > MAX_EYE_UPDATES) return json({ error: `Edit 1–${MAX_EYE_UPDATES} sets of eye values at a time.` }, 400);

    const updates: EyeUpdate[] = [];
    const seen = new Set<number>();
    for (const candidate of supplied) {
      const row = candidate && typeof candidate === "object" ? candidate as { id?: unknown; prescription?: unknown } : {};
      const id = row.id;
      if (typeof id !== "number" || !Number.isSafeInteger(id) || id < 1 || seen.has(id)) return json({ error: "Choose valid, unique sets of eye values." }, 400);
      const prescription = readPrescription(row.prescription);
      if (!prescription) return json({ error: "Use SPH and CYL like -0.75 or +1.25, AXIS 0–180 and a P.D like 62.5." }, 400);
      seen.add(id);
      updates.push({ id, prescription });
    }

    // The same optimistic loop as mutateWorkspace, but it also reports the revisions,
    // so the browser can apply the edit without fetching every prompt again.
    for (let attempt = 0; attempt < 12; attempt++) {
      const current = await store.read(key);
      const data = applyEyeUpdates(structuredClone(current?.data ?? createDefaultWorkspace()), updates);
      const saved = current ? await store.update(key, current.revision, data) : await store.insert(key, data);
      if (saved) {
        const baseRevision = current?.revision ?? 0;
        const receipt: EyeReceipt = { baseRevision, revision: baseRevision + 1 };
        return json({ dbAvailable: true, updated: updates.map((update) => update.id), receipt });
      }
    }
    throw new ConflictError("Another device updated the workspace. Please try again.");
  } catch (error) {
    if (error instanceof ConflictError) return json({ error: error.message }, 409);
    console.error("Eye values API", error);
    return json({ error: error instanceof Error ? error.message : "Could not save the eye values." }, 400);
  }
}
