import { normalizeWorkspaceDrafts, type WorkspaceDrafts } from "./local-store";
import { EMPTY_TAG_DRAFT } from "./tags";

/** Large prescription pastes are submitted to /api/queue, never autosaved as drafts. */
export const MAX_SHARED_IMPORT_DRAFT = 4000;
const CACHE_PREFIX = "prompt-gen:typed-drafts:v1:";

export type SharedDraftPatch = Partial<WorkspaceDrafts>;
export type DraftReceipt = { baseRevision: number; revision: number };

export function sharedDraftPatch(drafts: WorkspaceDrafts): SharedDraftPatch {
  return {
    singleName: drafts.singleName,
    batchText: drafts.batchText,
    tags: drafts.tags ?? EMPTY_TAG_DRAFT,
    // Omitting the field preserves any existing server value instead of erasing it.
    ...(drafts.importText.length <= MAX_SHARED_IMPORT_DRAFT ? { importText: drafts.importText } : {}),
  };
}

function cacheKey(scope: string): string {
  return `${CACHE_PREFIX}${scope || "personal"}`;
}

/** Small, workspace-scoped cache: typing never requires rewriting the whole local workspace. */
export function loadCachedDrafts(scope: string): WorkspaceDrafts | undefined {
  if (typeof window === "undefined") return undefined;
  try {
    const raw = window.localStorage.getItem(cacheKey(scope));
    return raw ? normalizeWorkspaceDrafts(JSON.parse(raw)) : undefined;
  } catch {
    return undefined;
  }
}

export function cacheDrafts(scope: string, drafts: WorkspaceDrafts): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(cacheKey(scope), JSON.stringify(drafts));
  } catch {
    // A quota error must never discard the live textarea; the import can still be submitted.
  }
}
