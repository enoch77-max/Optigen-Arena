import { readActivity, type ActivityEntry } from "./record-activity";
import { EMPTY_TAG_DRAFT, extendTagLibrary, normalizeTagDraft, normalizeTagLibrary, normalizeTagList, type TagDefinition, type TagDraft } from "./tags";
import { recoverLegacyBatches } from "./batch-groups";
import {
  buildPrompts,
  DEFAULT_REMARK_PRESETS,
  isValidDate,
  normalizeName,
  SAMPLE_PRESCRIPTION,
  type EyeValues,
  type Prescription,
} from "./prescriptions";

export type Settings = {
  date: string;
  nextInvoice: number;
  remark: string;
  remarkPresets: string[];
  tagLibrary?: TagDefinition[];
};

export type QueueEntry = {
  id: number;
  isSample: boolean;
  prescription: Prescription;
};

export type Generation = {
  id: number;
  requestId?: string;
  batchId?: string;
  batchPosition?: number;
  batchSize?: number;
  batchCreatedAt?: string;
  done?: boolean;
  paid?: boolean;
  aiGenerated?: boolean;
  archived?: boolean;
  archivedAt?: string;
  note?: string;
  tags?: string[];
  activity?: ActivityEntry[];
  name: string;
  date: string;
  invoiceNumber: number;
  remark: string;
  prescription: Prescription;
  promptOne: string;
  promptTwo: string;
  createdAt: string;
};

export type WorkspaceDrafts = { singleName: string; batchText: string; importText: string; tags?: TagDraft };
export type WorkspaceData = {
  settings: Settings;
  queue: QueueEntry[];
  history: Generation[];
  drafts?: WorkspaceDrafts;
};

export type Prefs = { autoCopy: boolean; dbSeen: boolean };

export const MAX_INVOICE = 2147483646;

const LS_KEY = "optigen_workspace_v1";
const REV_KEY = "optigen_rev_v1";
const PREFS_KEY = "optigen_prefs_v1";
const IDB_NAME = "optigen_db";
const IDB_STORE = "workspace";
const IDB_KEY = "state";
/** How many recent generations localStorage keeps once the full history no longer fits there. */
const JOURNAL_SIZE = 50;

type Stored = { data: WorkspaceData; rev: number; partial: boolean };

// Every save gets a higher revision. The newest revision always wins, in whichever store it sits.
let lastRev = 0;
let fullCopyFits = true;
let dbPromise: Promise<IDBDatabase | null> | null = null;
let idbChain: Promise<void> = Promise.resolve();

export function createDefaultWorkspace(): WorkspaceData {
  return {
    settings: {
      date: "2026-11-23",
      nextInvoice: 3785,
      remark: "Photochromic",
      remarkPresets: [...DEFAULT_REMARK_PRESETS],
    },
    queue: [{ id: 1, isSample: true, prescription: SAMPLE_PRESCRIPTION }],
    history: [],
  };
}

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null;
const isEye = (value: unknown): value is EyeValues =>
  isRecord(value) && typeof value.sph === "string" && typeof value.cyl === "string" && typeof value.axis === "string";
const isPrescription = (value: unknown): value is Prescription =>
  isRecord(value) && isEye(value.right) && isEye(value.left) && typeof value.pd === "string";
const isInt = (value: unknown): value is number => typeof value === "number" && Number.isInteger(value);

function cleanPrescription(p: Prescription): Prescription {
  return {
    right: { sph: p.right.sph, cyl: p.right.cyl, axis: p.right.axis },
    left: { sph: p.left.sph, cyl: p.left.cyl, axis: p.left.axis },
    pd: p.pd,
  };
}

export function normalizeWorkspaceDrafts(raw: unknown): WorkspaceDrafts | undefined {
  if (!isRecord(raw)) return undefined;
  const tags = normalizeTagDraft(raw.tags);
  return {
    singleName: typeof raw.singleName === "string" ? raw.singleName.slice(0, 200) : "",
    batchText: typeof raw.batchText === "string" ? raw.batchText.slice(0, 10000) : "",
    importText: typeof raw.importText === "string" ? raw.importText.slice(0, 1000000) : "",
    ...(tags !== EMPTY_TAG_DRAFT ? { tags } : {}),
  };
}

/**
 * Draft autosaves are partial: an omitted importText must not erase a large local paste
 * (or an older chunked server draft). Unknown fields are ignored just like full drafts.
 */
export function normalizeWorkspaceDraftPatch(raw: unknown): Partial<WorkspaceDrafts> | undefined {
  if (!isRecord(raw)) return undefined;
  const patch: Partial<WorkspaceDrafts> = {};
  if (typeof raw.singleName === "string") patch.singleName = raw.singleName.slice(0, 200);
  if (typeof raw.batchText === "string") patch.batchText = raw.batchText.slice(0, 10000);
  if (typeof raw.importText === "string") patch.importText = raw.importText.slice(0, 1000000);
  if (raw.tags !== undefined) patch.tags = normalizeTagDraft(raw.tags);
  return patch;
}

/** Turns anything (stored data, a server response, a backup file) into a well-formed workspace. */
export function normalizeWorkspace(raw: unknown): WorkspaceData {
  const defaults = createDefaultWorkspace();
  if (!isRecord(raw)) return defaults;
  const s = isRecord(raw.settings) ? raw.settings : {};
  const tagLibrary = normalizeTagLibrary(s.tagLibrary);

  const presets = Array.isArray(s.remarkPresets)
    ? Array.from(new Set(s.remarkPresets.filter((item): item is string => typeof item === "string").map((item) => item.trim()).filter(Boolean)))
    : [];

  const queue: QueueEntry[] = [];
  if (Array.isArray(raw.queue)) {
    for (const item of raw.queue) {
      if (isRecord(item) && isInt(item.id) && isPrescription(item.prescription)) {
        queue.push({ id: item.id, isSample: item.isSample === true, prescription: cleanPrescription(item.prescription) });
      }
    }
  }

  const history: Generation[] = [];
  if (Array.isArray(raw.history)) {
    for (const item of raw.history) {
      if (
        isRecord(item) && isInt(item.id) && isInt(item.invoiceNumber) &&
        typeof item.name === "string" && typeof item.date === "string" && typeof item.remark === "string" &&
        typeof item.promptOne === "string" && typeof item.promptTwo === "string" && isPrescription(item.prescription)
      ) {
        history.push({
          id: item.id,
          requestId: typeof item.requestId === "string" ? item.requestId : undefined,
          batchId: typeof item.batchId === "string" && item.batchId.trim() ? item.batchId : undefined,
          batchPosition: isInt(item.batchPosition) && item.batchPosition >= 0 ? item.batchPosition : undefined,
          batchSize: isInt(item.batchSize) && item.batchSize > 0 ? item.batchSize : undefined,
          batchCreatedAt: typeof item.batchCreatedAt === "string" ? item.batchCreatedAt : undefined,
          activity: readActivity(item.activity),
          done: item.done === true,
          paid: item.paid === true,
          // Only the direct AI flag is stored; Done displays AI-used itself and
          // never writes this field.
          aiGenerated: item.aiGenerated === true,
          archived: item.archived === true,
          archivedAt: item.archived === true && typeof item.archivedAt === "string" ? item.archivedAt : "",
          note: typeof item.note === "string" ? item.note.slice(0, 800) : "",
          ...(Array.isArray(item.tags) ? { tags: normalizeTagList(item.tags) } : {}),
          name: item.name,
          date: item.date,
          invoiceNumber: item.invoiceNumber,
          remark: item.remark,
          prescription: cleanPrescription(item.prescription),
          promptOne: item.promptOne,
          promptTwo: item.promptTwo,
          createdAt: typeof item.createdAt === "string" ? item.createdAt : "",
        });
      }
    }
  }

  return {
    settings: {
      date: typeof s.date === "string" && isValidDate(s.date) ? s.date : defaults.settings.date,
      nextInvoice: isInt(s.nextInvoice) && s.nextInvoice >= 1 && s.nextInvoice <= MAX_INVOICE ? s.nextInvoice : defaults.settings.nextInvoice,
      remark: typeof s.remark === "string" && s.remark.trim() ? s.remark.trim() : defaults.settings.remark,
      remarkPresets: presets.length ? presets : defaults.settings.remarkPresets,
      ...(tagLibrary.length ? { tagLibrary } : {}),
    },
    queue: Array.isArray(raw.queue) ? queue : defaults.queue,
    history: recoverLegacyBatches(history),
    drafts: normalizeWorkspaceDrafts(raw.drafts),
  };
}

function toStored(raw: unknown): Stored {
  const record = isRecord(raw) ? raw : {};
  return {
    data: normalizeWorkspace(raw),
    rev: typeof record.rev === "number" && Number.isFinite(record.rev) ? record.rev : 0,
    partial: record.partial === true,
  };
}

/** A partial copy holds only the newest generations; everything older comes from the complete copy. */
function mergeOlderHistory(recent: Generation[], complete: Generation[]): Generation[] {
  if (!recent.length) return complete;
  const oldestRecent = Math.min(...recent.map((item) => item.id));
  return [...recent, ...complete.filter((item) => item.id < oldestRecent)];
}

function readLs(): Stored | null {
  if (typeof window === "undefined") return null;
  for (const key of [LS_KEY, LS_KEY + "_mirror"]) {
    try {
      const raw = window.localStorage.getItem(key);
      if (raw) return toStored(JSON.parse(raw));
    } catch {
      // Try the spare copy.
    }
  }
  return null;
}

function writeLs(data: WorkspaceData, rev: number) {
  if (typeof window === "undefined") return;
  try {
    const put = (history: Generation[], partial: boolean) => {
      // Two keys: the mirror is a second, independent chance to hold the newest save.
      const payload = JSON.stringify({ ...data, history, rev, partial });
      window.localStorage.setItem(LS_KEY, payload);
      try {
        window.localStorage.setItem(LS_KEY + "_mirror", payload);
      } catch {
        // The mirror is only a spare copy.
      }
      window.localStorage.setItem(REV_KEY, String(rev));
    };
    if (fullCopyFits || data.history.length <= JOURNAL_SIZE) {
      try {
        put(data.history, false);
        fullCopyFits = true;
        return;
      } catch {
        fullCopyFits = false;
      }
    }
    // Too big for one key: keep the newest generations here and let IndexedDB hold the rest.
    put(data.history.slice(0, JOURNAL_SIZE), data.history.length > JOURNAL_SIZE);
  } catch {
    // Storage is blocked or full; IndexedDB still holds the complete copy.
  }
}

function openDatabase(): Promise<IDBDatabase | null> {
  if (typeof window === "undefined" || !("indexedDB" in window)) return Promise.resolve(null);
  if (!dbPromise) {
    dbPromise = new Promise<IDBDatabase | null>((resolve) => {
      try {
        const request = window.indexedDB.open(IDB_NAME, 1);
        request.onupgradeneeded = () => {
          if (!request.result.objectStoreNames.contains(IDB_STORE)) request.result.createObjectStore(IDB_STORE);
        };
        request.onsuccess = () => {
          const database = request.result;
          database.onversionchange = () => {
            database.close();
            dbPromise = null;
          };
          database.onclose = () => {
            dbPromise = null;
          };
          resolve(database);
        };
        request.onerror = () => resolve(null);
        request.onblocked = () => resolve(null);
      } catch {
        resolve(null);
      }
    }).then((database) => {
      if (!database) dbPromise = null;
      return database;
    });
  }
  return dbPromise;
}

async function readIdb(): Promise<Stored | null> {
  const database = await openDatabase();
  if (!database) return null;
  return new Promise((resolve) => {
    try {
      const request = database.transaction(IDB_STORE, "readonly").objectStore(IDB_STORE).get(IDB_KEY);
      request.onsuccess = () => resolve(request.result ? toStored(request.result) : null);
      request.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

function queueIdbWrite(data: WorkspaceData, rev: number) {
  idbChain = idbChain.then(async () => {
    if (rev < lastRev) return; // a newer save is already queued behind this one
    const database = await openDatabase();
    if (!database) return;
    await new Promise<void>((resolve) => {
      try {
        const tx = database.transaction(IDB_STORE, "readwrite");
        tx.objectStore(IDB_STORE).put({ ...data, rev }, IDB_KEY);
        tx.oncomplete = () => resolve();
        tx.onerror = () => resolve();
        tx.onabort = () => resolve();
      } catch {
        resolve();
      }
    });
  });
}

/** Loads the newest saved workspace from this browser, or the starting defaults if nothing is saved. */
export async function loadLocalWorkspace(): Promise<WorkspaceData> {
  const ls = readLs();
  const idb = await readIdb();
  let chosen: Stored | null;
  let heal = false;

  if (ls && idb) {
    if (ls.rev > idb.rev) {
      // The last IndexedDB write never landed (e.g. the tab closed right after generating).
      chosen = ls.partial
        ? { rev: ls.rev, partial: false, data: { ...ls.data, history: mergeOlderHistory(ls.data.history, idb.data.history) } }
        : ls;
      heal = true;
    } else {
      chosen = idb;
    }
  } else {
    chosen = ls ?? idb;
    heal = Boolean(ls && !ls.partial);
  }

  if (!chosen) return createDefaultWorkspace();
  lastRev = Math.max(lastRev, chosen.rev);
  if (heal) queueIdbWrite(chosen.data, chosen.rev);
  return chosen.data;
}

/** Saves to localStorage immediately (so nothing is lost if the tab closes) and to IndexedDB right after. */
export function saveLocalWorkspace(data: WorkspaceData): void {
  if (typeof window === "undefined") return;
  lastRev = Math.max(Date.now(), lastRev + 1);
  writeLs(data, lastRev);
  queueIdbWrite(data, lastRev);
}

/**
 * Confirms the newest save really reached IndexedDB and retries once if it did not.
 * Called after generating and when the tab is hidden or closed, so a save that was interrupted
 * (or a browser that blocked IndexedDB for a moment) cannot leave an older invoice number behind.
 * Returns false when only localStorage is holding the data.
 */
export async function ensureDurable(): Promise<boolean> {
  if (typeof window === "undefined") return true;
  await idbChain;
  const stored = readLs();
  if (!stored) return true;
  const current = await readIdb();
  if (current && current.rev >= stored.rev) return true;

  dbPromise = null; // force a fresh connection in case the old one was closed
  queueIdbWrite(stored.data, stored.rev);
  await idbChain;
  const retried = await readIdb();
  return Boolean(retried && retried.rev >= stored.rev);
}

/** Returns the saved workspace if another tab has saved something newer than what this tab holds. */
export function readNewerLocal(current: WorkspaceData): WorkspaceData | null {
  if (typeof window === "undefined") return null;
  try {
    if ((Number(window.localStorage.getItem(REV_KEY)) || 0) <= lastRev) return null;
  } catch {
    return null;
  }
  const stored = readLs();
  if (!stored || stored.rev <= lastRev) return null;
  lastRev = stored.rev;
  return stored.partial
    ? { ...stored.data, history: mergeOlderHistory(stored.data.history, current.history) }
    : stored.data;
}

export function subscribeLocalChanges(callback: () => void): () => void {
  if (typeof window === "undefined") return () => undefined;
  const onStorage = (event: StorageEvent) => {
    if (event.key === REV_KEY) callback();
  };
  window.addEventListener("storage", onStorage);
  return () => window.removeEventListener("storage", onStorage);
}

export function loadPrefs(): Prefs {
  try {
    const raw = JSON.parse(window.localStorage.getItem(PREFS_KEY) || "{}");
    return { autoCopy: raw.autoCopy !== false, dbSeen: raw.dbSeen === true };
  } catch {
    return { autoCopy: true, dbSeen: false };
  }
}

export function savePrefs(patch: Partial<Prefs>): void {
  try {
    window.localStorage.setItem(PREFS_KEY, JSON.stringify({ ...loadPrefs(), ...patch }));
  } catch {
    // Preferences are a convenience only.
  }
}

export function nextEntryId(items: { id: number }[]): number {
  return items.reduce((max, item) => (item.id > max ? item.id : max), 0) + 1;
}

export type GenerationInput = { name: string; date: string; remark: string; tags?: string[] };

/**
 * Works out every prompt for a batch without changing anything: name 1 takes the first queued
 * set, name 2 the second, and so on. Returns null when the queue cannot cover every name.
 */
export function planGeneration(
  workspace: WorkspaceData,
  inputs: GenerationInput[],
  batchId?: string,
): { generations: Generation[]; nextInvoice: number; used: number } | null {
  return planGenerationFromRows(workspace.settings, workspace.queue, nextEntryId(workspace.history), inputs, batchId);
}

/** Row-level variant: only settings, consumed queue rows and the next history ID are needed. */
export function planGenerationFromRows(
  settings: Settings,
  queue: QueueEntry[],
  nextHistoryId: number,
  inputs: GenerationInput[],
  batchId?: string,
): { generations: Generation[]; nextInvoice: number; used: number } | null {
  if (!inputs.length) return null;
  if (inputs.length > queue.length) return null;
  const start = settings.nextInvoice;
  if (start + inputs.length - 1 > MAX_INVOICE) return null;

  const stamp = new Date().toISOString();
  const firstId = nextHistoryId;
  const generations = inputs.map((input, index) => {
    const name = normalizeName(input.name);
    const invoiceNumber = start + index;
    const prescription = queue[index].prescription;
    return {
      id: firstId + index,
      name,
      date: input.date,
      invoiceNumber,
      remark: input.remark,
      prescription,
      ...buildPrompts({ name, date: input.date, invoiceNumber, remark: input.remark, prescription }),
      done: false,
      paid: false,
      aiGenerated: false,
      note: "",
      ...(input.tags?.length ? { tags: normalizeTagList(input.tags) } : {}),
      createdAt: stamp,
      ...(batchId ? { batchId, batchPosition: index, batchSize: inputs.length, batchCreatedAt: stamp } : {}),
    };
  });
  return { generations, nextInvoice: start + inputs.length, used: inputs.length };
}

/** Adds a batch to history in one save. The newest prompt is first, the same as single generations. */
export function commitLocalBatch(workspace: WorkspaceData, inputs: GenerationInput[], date: string, remark: string): WorkspaceData {
  const plan = planGeneration(workspace, inputs, `batch:${crypto.randomUUID()}`);
  if (!plan) throw new Error("Not enough eye values queued for every name.");
  const labels = plan.generations.flatMap((item) => item.tags ?? []);
  return {
    ...workspace,
    settings: { ...workspace.settings, date, remark, nextInvoice: plan.nextInvoice,
      ...(labels.length ? { tagLibrary: extendTagLibrary(workspace.settings.tagLibrary, labels) } : {}) },
    queue: workspace.queue.slice(plan.used),
    history: [...plan.generations.slice().reverse(), ...workspace.history],
  };
}

export function applyLocalGeneration(
  workspace: WorkspaceData,
  input: GenerationInput,
): { workspace: WorkspaceData; generation: Generation } {
  const plan = planGeneration(workspace, [input]);
  if (!plan) throw new Error(workspace.queue.length ? "Invoice limit reached. Set a new number." : "Eye Value is empty. Add eye values first.");
  // Keep separate clicks separate even if their timestamps happen to match.
  const generation = { ...plan.generations[0], requestId: crypto.randomUUID() };
  return {
    generation,
    workspace: {
      ...workspace,
      settings: { ...workspace.settings, date: input.date, remark: input.remark, nextInvoice: plan.nextInvoice,
        ...(generation.tags?.length ? { tagLibrary: extendTagLibrary(workspace.settings.tagLibrary, generation.tags) } : {}) },
      queue: workspace.queue.slice(plan.used),
      history: [generation, ...workspace.history],
    },
  };
}

/** Reverses the latest generation: its eye values go back to the front of the queue and the invoice number is given back. */
export function applyLocalUndo(workspace: WorkspaceData, generationId: number): WorkspaceData {
  const [latest, ...rest] = workspace.history;
  if (!latest || latest.id !== generationId) throw new Error("Only the latest generation can be undone.");
  return {
    ...workspace,
    settings:
      workspace.settings.nextInvoice === latest.invoiceNumber + 1
        ? { ...workspace.settings, nextInvoice: latest.invoiceNumber }
        : workspace.settings,
    queue: [{ id: nextEntryId(workspace.queue), isSample: false, prescription: latest.prescription }, ...workspace.queue],
    history: rest,
  };
}

export function applyLocalImport(
  workspace: WorkspaceData,
  items: Prescription[],
  mode: "append" | "replace",
): WorkspaceData {
  const baseQueue = mode === "replace" ? [] : workspace.queue;
  let nextId = nextEntryId(baseQueue);
  return {
    ...workspace,
    queue: [...baseQueue, ...items.map((prescription) => ({ id: nextId++, isSample: false, prescription }))],
  };
}

export function parseBackupJson(raw: string): WorkspaceData {
  const parsed: unknown = JSON.parse(raw);
  if (!isRecord(parsed) || !isRecord(parsed.settings) || !Array.isArray(parsed.queue)) {
    throw new Error("Not a valid backup file.");
  }
  const data = normalizeWorkspace(parsed);
  const total = data.history.length;
  return {
    settings: data.settings,
    queue: data.queue.map((item, index) => ({ ...item, id: index + 1 })),
    history: data.history.map((item, index) => ({ ...item, id: total - index })),
    // A backup round trip must not silently drop the text the user was typing.
    drafts: data.drafts,
  };
}
