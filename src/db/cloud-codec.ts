import { normalizeWorkspace, type WorkspaceData } from "../lib/local-store";

export const ROW_FORMAT = "entries-v1";

type Manifest = {
  format: typeof ROW_FORMAT;
  settings: WorkspaceData["settings"];
  historyOrder: number[];
  queueOrder: number[];
  drafts?: Omit<NonNullable<WorkspaceData["drafts"]>, "importText"> & { chunks: number };
};

export function splitWorkspace(data: WorkspaceData) {
  const entries = new Map<string, string>();
  for (const item of data.history) entries.set(`h:${item.id}`, JSON.stringify(item));
  for (const item of data.queue) entries.set(`q:${item.id}`, JSON.stringify(item));
  if (entries.size !== data.history.length + data.queue.length) throw new Error("The backup contains duplicate record IDs.");
  const manifest: Manifest = {
    format: ROW_FORMAT, settings: data.settings,
    historyOrder: data.history.map((item) => item.id), queueOrder: data.queue.map((item) => item.id),
  };
  if (data.drafts) {
    const { importText, ...draft } = data.drafts;
    const chunks = Math.ceil(importText.length / 32000);
    manifest.drafts = { ...draft, chunks };
    for (let i = 0; i < chunks; i++) entries.set(`draft:${i}`, JSON.stringify(importText.slice(i * 32000, (i + 1) * 32000)));
  }
  return { header: JSON.stringify(manifest), entries };
}

export function joinWorkspace(header: string, entries: Map<string, string>): WorkspaceData {
  const parsed = JSON.parse(header);
  // No destructive migration. The original full snapshot is still the authoritative version until an atomic save.
  if (parsed.format !== ROW_FORMAT) return normalizeWorkspace(parsed);
  const manifest = parsed as Manifest;
  const unpack = (key: string) => {
    const value = entries.get(key);
    if (value === undefined) throw new Error("Incomplete shared workspace. Reload before editing.");
    return JSON.parse(value);
  };
  return normalizeWorkspace({
    settings: manifest.settings,
    history: manifest.historyOrder.map((id) => unpack(`h:${id}`)),
    queue: manifest.queueOrder.map((id) => unpack(`q:${id}`)),
    drafts: manifest.drafts ? {
      ...manifest.drafts,
      importText: Array.from({ length: manifest.drafts.chunks }, (_, i) => unpack(`draft:${i}`)).join(""),
    } : undefined,
  });
}
