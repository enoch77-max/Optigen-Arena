import type { WorkspaceData } from "../lib/local-store";

export type SavedWorkspace = { data: WorkspaceData; revision: number; updatedAt: string };
export type WorkspaceStore = {
  kind: "postgres" | "d1";
  ping?: () => Promise<void>;
  /** Optional row-level fast path. False means this legacy snapshot needs a normal CAS save. */
  patchRecords?: (key: string, patches: import("../lib/record-activity").RecordUpdate[], timestamp: number) => Promise<false | import("../lib/record-activity").RecordReceipt>;
  patchTags?: (key: string, updates: import("../lib/tags").TagUpdate[], create: string[]) => Promise<false | import("../lib/tags").TagReceipt>;
  peek: (key: string) => Promise<number | null>;
  read: (key: string) => Promise<SavedWorkspace | null>;
  insert: (key: string, data: WorkspaceData) => Promise<boolean>;
  update: (key: string, revision: number, data: WorkspaceData) => Promise<boolean>;
};

export class ConflictError extends Error {}

export async function mutateWorkspace<T>(store: WorkspaceStore, key: string, fallback: WorkspaceData, mutate: (data: WorkspaceData) => { data: WorkspaceData; result: T }): Promise<T> {
  for (let attempt = 0; attempt < 12; attempt++) {
    const current = await store.read(key);
    const next = mutate(structuredClone(current?.data ?? fallback));
    const ok = current
      ? await store.update(key, current.revision, next.data)
      : await store.insert(key, next.data);
    if (ok) return next.result;
  }
  throw new ConflictError("Another device updated the workspace. Please try again.");
}
