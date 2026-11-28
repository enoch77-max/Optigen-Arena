"use client";

import { Fragment, useCallback, useDeferredValue, useEffect, useMemo, useRef, useState } from "react";
import type { ChangeEvent, FormEvent, KeyboardEvent, ReactNode } from "react";
import {
  ArrowUpRight, Banknote, CalendarDays, Check, CheckCircle2, ChevronDown, ChevronRight, Circle, ClipboardPaste, Cloud, Copy, Database,
  Download, Eye, Glasses, HardDrive, Hash, History, Info, Layers3, LoaderCircle, Plus, RefreshCw,
  Pencil, Search, StickyNote, Tag, Trash2, Undo2, Upload, User, Users, X, Zap,
} from "lucide-react";
import {
  buildPrompts, detectNames, formatDates, isValidDate, MAX_BATCH, normalizeName, parsePrescriptions,
  SAMPLE_PRESCRIPTION,
} from "@/lib/prescriptions";
import {
  applyLocalGeneration, applyLocalImport, applyLocalUndo, createDefaultWorkspace,
  ensureDurable, loadLocalWorkspace, loadPrefs, MAX_INVOICE, normalizeWorkspace, normalizeWorkspaceDrafts, parseBackupJson,
  planGeneration, readNewerLocal, saveLocalWorkspace, savePrefs, subscribeLocalChanges,
  type Generation, type Settings, type WorkspaceData,
} from "@/lib/local-store";

// Static builds (Cloudflare Pages) bake in "local": everything stays in the browser and no server is contacted.
const LOCAL_ONLY = process.env.NEXT_PUBLIC_STORAGE_MODE === "local";
const HISTORY_PAGE = 100;
const QUEUE_PAGE = 200;

import { SyncPanel } from "@/components/sync-panel";
import { BatchActions } from "@/components/batch-actions";
import { resolveSelection, selectedCsv, selectedInViewOrder, selectedText, setScopeSelection, type CopySelection, type SelectionMode } from "@/lib/batch-management";
import { assignBatch, collectBatches, type BatchGroup } from "@/lib/batch-groups";
import { AddedDate, InvoiceActivity } from "@/components/invoice-activity";
import { HistoryDateFilter } from "@/components/history-date-filter";
import { ALL_HISTORY_DATES, type HistoryDateRange } from "@/lib/history-dates";
import { applyRecordUpdate, renameRecord, type RecordReceipt } from "@/lib/record-activity";
import {
  applyTagUpdates, canonicalTags, EMPTY_TAG_DRAFT, extendTagLibrary, MAX_RECORDS_PER_TAG_UPDATE,
  tagKey, tagsForBuyer, tagSuggestions, type TagDraft, type TagReceipt, type TagUpdate,
} from "@/lib/tags";
import { TagCapsules, TagEditor, type TagEditorResult } from "@/components/tags";
import "@/components/history-dates.css";
import { searchHistory, type Range, type StatusFilter } from "@/lib/search";
import { keyFromLink, saveWorkspaceKey, workspaceKey } from "@/lib/sync-client";

type Tab = "generate" | "queue" | "history";
type Mode = "loading" | "local" | "db" | "offline";
type FormMode = "single" | "batch";
type TagTarget = { kind: "form"; mode: FormMode } | { kind: "buyer"; name: string } | { kind: "record"; id: number } | { kind: "bulk"; ids: number[] };
type Toast = { id: number; message: string; isError: boolean };
type CopyState = { id: number | null; p1: boolean; p2: boolean };
type RecordPatch = { done?: boolean; paid?: boolean; note?: string; name?: string };

const NO_COPIES: CopyState = { id: null, p1: false, p2: false };

class ApiError extends Error {
  kind: "missing" | "server" | "auth";
  constructor(message: string, kind: "missing" | "server" | "auth") {
    super(message);
    this.kind = kind;
  }
}

async function apiJson<T>(url: string, options?: RequestInit): Promise<T> {
  let response: Response;
  try {
    response = await fetch(url, {
      cache: "no-store",
      ...options,
      headers: { "Content-Type": "application/json", ...(workspaceKey() ? { "x-workspace-key": workspaceKey() } : {}), ...options?.headers },
    });
  } catch {
    throw new ApiError("Network error. Try again.", "missing");
  }
  if (!(response.headers.get("content-type") || "").includes("application/json")) {
    throw new ApiError("Server unavailable.", "missing");
  }
  const data = await response.json();
  if (!response.ok) throw new ApiError(data.error || "Request failed.", response.status === 401 ? "auth" : "server");
  return data as T;
}

async function copyToClipboard(text: string) {
  if (navigator.clipboard && window.isSecureContext) {
    await navigator.clipboard.writeText(text);
    return;
  }
  const box = document.createElement("textarea");
  box.value = text;
  box.setAttribute("readonly", "");
  box.style.position = "fixed";
  box.style.opacity = "0";
  document.body.appendChild(box);
  box.select();
  const ok = document.execCommand("copy");
  box.remove();
  if (!ok) throw new Error("Copy failed.");
}

const errorText = (error: unknown, fallback: string) =>
  error instanceof Error && error.message ? error.message : fallback;

function PromptCard({ step, title, tag, text, ready, copied, next, onCopy }: {
  step: 1 | 2;
  title: string;
  tag: string;
  text: string;
  ready: boolean;
  copied: boolean;
  next: boolean;
  onCopy: () => void;
}) {
  return (
    <article className={`card prompt ${ready ? "" : "is-preview"}`}>
      <header className="prompt-head">
        <div className="prompt-title">
          <span className="step" aria-hidden="true">{step}</span>
          <span>{title}</span>
          <span className="tag">{tag}</span>
        </div>
        <button
          type="button"
          className={`btn copy ${copied ? "done" : next ? "primary" : ""}`}
          disabled={!ready}
          onClick={onCopy}
          aria-label={copied ? `Prompt ${step} copied. Copy again` : `Copy prompt ${step}`}
          title={ready ? undefined : "Generate first"}
        >
          {copied ? <Check size={15} /> : <Copy size={15} />}
          <span>{copied ? "Copied" : "Copy"}</span>
        </button>
      </header>
      <pre className="prompt-text" id={`prompt-${step}`}>{text}</pre>
    </article>
  );
}

function NameEditor({ id, value, onChange, onSave, onCancel, compact = false }: {
  id: number;
  value: string;
  onChange: (value: string) => void;
  onSave: () => void;
  onCancel: () => void;
  compact?: boolean;
}) {
  return (
    <span className={`name-editor ${compact ? "compact" : ""}`}>
      <span className="inp name-editor-input">
        <input
          id={`name-edit-${id}`}
          value={value}
          maxLength={200}
          autoComplete="off"
          spellCheck={false}
          aria-label="Edit buyer name"
          placeholder="BUYER NAME"
          onChange={(event) => onChange(event.target.value.toUpperCase())}
          onKeyDown={(event) => {
            if (event.key === "Enter") { event.preventDefault(); onSave(); }
            if (event.key === "Escape") { event.preventDefault(); onCancel(); }
          }}
          // Keep focus off the input so Save/Cancel clicks register; clicking elsewhere commits too.
          onBlur={() => onSave()}
        />
      </span>
      <button type="button" className="in-btn name-editor-save" onMouseDown={(event) => event.preventDefault()} onClick={onSave} title="Save name and rebuild prompts" aria-label="Save name">
        <Check size={14} />
      </button>
      <button type="button" className="in-btn" onMouseDown={(event) => event.preventDefault()} onClick={onCancel} title="Cancel" aria-label="Cancel editing">
        <X size={14} />
      </button>
    </span>
  );
}

function Highlight({ text, ranges }: { text: string; ranges: Range[] }) {
  if (!ranges.length) return <>{text}</>;
  const parts: ReactNode[] = [];
  let at = 0;
  ranges.forEach(([start, end], index) => {
    const from = Math.max(at, Math.min(start, text.length));
    const to = Math.min(end, text.length);
    if (to <= from) return;
    if (from > at) parts.push(<span key={`t${index}`}>{text.slice(at, from)}</span>);
    parts.push(<mark key={`m${index}`} className="hl">{text.slice(from, to)}</mark>);
    at = to;
  });
  if (at < text.length) parts.push(<span key="rest">{text.slice(at)}</span>);
  return <>{parts}</>;
}

const STATUS_FILTERS: Array<{ key: StatusFilter; label: string }> = [
  { key: "all", label: "All" },
  { key: "pending", label: "Pending" },
  { key: "done", label: "Done" },
  { key: "unpaid", label: "Unpaid" },
  { key: "paid", label: "Paid" },
];

const SEARCH_TIPS: Array<{ example: string; label: string }> = [
  { example: "#3785", label: "invoice" },
  { example: "3780-3790", label: "invoice range" },
  { example: "24/11", label: "invoice date" },
  { example: "unpaid", label: "status" },
  { example: "not done", label: "pending work" },
  { example: '"md aman"', label: "exact phrase" },
  { example: "-khan", label: "exclude" },
];

function WorkStatus({ item, onToggle }: { item: Generation; onToggle: (id: number, field: "done" | "paid") => void }) {
  const done = item.done === true;
  const paid = item.paid === true;
  return (
    <span className="work-status">
      <button
        type="button"
        className={`state-chip ${done ? "is-done" : ""}`}
        aria-pressed={done}
        onClick={() => onToggle(item.id, "done")}
        title={done ? "Mark as not done" : "Mark work as done"}
        aria-label={done ? `Mark invoice ${item.invoiceNumber} as not done` : `Mark invoice ${item.invoiceNumber} as done`}
      >
        {done ? <CheckCircle2 size={13} /> : <Circle size={13} />}
        <span>Done</span>
      </button>
      <button
        type="button"
        className={`state-chip ${paid ? "is-paid" : "is-unpaid"}`}
        aria-pressed={paid}
        onClick={() => onToggle(item.id, "paid")}
        title={paid ? "Mark as unpaid" : "Mark as paid"}
        aria-label={paid ? `Mark invoice ${item.invoiceNumber} as unpaid` : `Mark invoice ${item.invoiceNumber} as paid`}
      >
        <Banknote size={13} />
        <span>{paid ? "Paid" : "Unpaid"}</span>
      </button>
    </span>
  );
}

export default function HomePage() {
  const [ws, setWs] = useState<WorkspaceData>(createDefaultWorkspace);
  const [mode, setMode] = useState<Mode>("loading");
  const [tab, setTab] = useState<Tab>("generate");
  const [formMode, setFormMode] = useState<FormMode>("single");
  const [name, setName] = useState("");
  const [batchText, setBatchText] = useState("");
  const [date, setDate] = useState(ws.settings.date);
  const [invoice, setInvoice] = useState(String(ws.settings.nextInvoice));
  const [remark, setRemark] = useState(ws.settings.remark);
  const [result, setResult] = useState<Generation | null>(null);
  const [batchResults, setBatchResults] = useState<Generation[]>([]);
  const [expanded, setExpanded] = useState<number | null>(null);
  const [copied, setCopied] = useState<CopyState>(NO_COPIES);
  const [autoCopy, setAutoCopy] = useState(true);
  const [importText, setImportText] = useState("");
  const [importMode, setImportMode] = useState<"append" | "replace">("append");
  const [search, setSearch] = useState("");
  const [historyShown, setHistoryShown] = useState(HISTORY_PAGE);
  const [selectedIds, setSelectedIds] = useState<Set<number>>(() => new Set());
  const [selectionMode, setSelectionMode] = useState<SelectionMode>("custom");
  const [selectedBatchId, setSelectedBatchId] = useState<string | null>(null);
  const [bulkSaving, setBulkSaving] = useState(false);
  const [statusFilter, setStatusFilter] = useState<StatusFilter>("all");
  const [searchTips, setSearchTips] = useState(false);
  const [dateRange, setDateRange] = useState<HistoryDateRange>(ALL_HISTORY_DATES);
  const [activityId, setActivityId] = useState<number | null>(null);
  const [openNoteId, setOpenNoteId] = useState<number | null>(null);
  const [editingId, setEditingId] = useState<number | null>(null);
  const [editingName, setEditingName] = useState("");
  const [noteDraft, setNoteDraft] = useState("");
  const [noteState, setNoteState] = useState<"idle" | "saving" | "saved" | "error">("idle");
  const [remarkAdding, setRemarkAdding] = useState(false);
  const [newRemark, setNewRemark] = useState("");
  const [tagDraft, setTagDraft] = useState<TagDraft>(EMPTY_TAG_DRAFT);
  const [tagTarget, setTagTarget] = useState<TagTarget | null>(null);
  const [tagFilter, setTagFilter] = useState("");
  const [tagSaving, setTagSaving] = useState(false);
  const tagSavingRef = useRef(false);
  const [busy, setBusy] = useState(false);
  const [flash, setFlash] = useState<string | null>(null);
  const [toast, setToast] = useState<Toast | null>(null);
  const [syncOpen, setSyncOpen] = useState(false);
  const [storageKind, setStorageKind] = useState("postgres");
  const [revision, setRevision] = useState(0);
  const [localHasData, setLocalHasData] = useState(false);
  const [draftsReady, setDraftsReady] = useState(false);
  const revisionRef = useRef(0);
  const pendingCount = useRef(0);
  const lastEdit = useRef(0);
  const generationRequest = useRef<string | null>(null);
  const groupingRequest = useRef<{ ids: string; requestId: string } | null>(null);
  const syncFailures = useRef(0);

  const wsRef = useRef(ws);
  const modeRef = useRef<Mode>("loading");
  const pendingPatch = useRef<Promise<void>>(Promise.resolve());
  const nameRef = useRef<HTMLInputElement>(null);
  const batchRef = useRef<HTMLTextAreaElement>(null);
  const importRef = useRef<HTMLTextAreaElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const newRemarkRef = useRef<HTMLInputElement>(null);
  const noteTimerRef = useRef<number | null>(null);
  const noteDraftRef = useRef("");
  const noteOpenRef = useRef<number | null>(null);
  const recordPendingRef = useRef<Map<number, RecordPatch>>(new Map());
  const recordOverlayRef = useRef<Map<number, RecordPatch>>(new Map());
  const settingsOverlayRef = useRef<Partial<Settings>>({});
  const recordFlushQueuedRef = useRef(false);
  const bulkSavingRef = useRef(false);
  const bulkChangedRef = useRef(0);
  const bulkMessageRef = useRef<string | undefined>(undefined);
  const storageWarned = useRef(false);

  const { settings, queue, history } = ws;
  const presets = settings.remarkPresets;
  const tagLibrary = useMemo(() => settings.tagLibrary ?? [], [settings.tagLibrary]);
  const tagColors = useMemo(() => new Map(tagLibrary.map(({ name, hue }) => [tagKey(name), hue])), [tagLibrary]);
  const tagLabels = useMemo(() => tagSuggestions(history, tagLibrary), [history, tagLibrary]);
  const editTagRecord = tagTarget?.kind === "record" ? history.find((item) => item.id === tagTarget.id) : undefined;
  const removableTags = useMemo(() => {
    if (tagTarget?.kind !== "bulk") return [];
    const ids = new Set(tagTarget.ids);
    return tagSuggestions(history.filter((item) => ids.has(item.id)));
  }, [tagTarget, history]);
  const head = queue[0];
  const dates = formatDates(date);
  const canEdit = mode === "local" || mode === "db";
  const canUndo = canEdit && formMode === "single" && result !== null && history[0]?.id === result.id;
  const parsed = useMemo(() => parsePrescriptions(importText), [importText]);

  // Names are found as they are typed, so the count and the queue warning are always live.
  const detected = useMemo(() => detectNames(batchText), [batchText]);
  const batchShort = detected.length > queue.length;
  const batchReady = detected.length > 0 && !batchShort;

  const preview = useMemo(
    () =>
      buildPrompts({
        name: normalizeName(name) || "BUYER NAME",
        date,
        invoiceNumber: Number(invoice) || settings.nextInvoice,
        remark: remark.trim() || "remark",
        prescription: head?.prescription ?? SAMPLE_PRESCRIPTION,
      }),
    [name, date, invoice, remark, settings.nextInvoice, head],
  );
  const shown = result ?? preview;
  // Copy progress is tracked only for prompts generated or copied in this session.
  const tracked = result !== null && copied.id === result.id;
  const isCopied = (which: "p1" | "p2") => tracked && copied[which];
  const nextCopy = !tracked ? null : !copied.p1 ? "p1" : !copied.p2 ? "p2" : null;

  // Batch membership is read from saved history, not temporary component state.
  const savedBatches = useMemo(() => collectBatches(history), [history]);
  const batches = useMemo(() => {
    const id = batchResults[0]?.batchId;
    if (!id || savedBatches.some((group) => group.id === id)) return savedBatches;
    // Show a just-generated batch while its shared snapshot is being fetched.
    const pending: BatchGroup = { id, createdAt: batchResults[0].batchCreatedAt || batchResults[0].createdAt, records: batchResults, recovered: false };
    return [pending, ...savedBatches];
  }, [savedBatches, batchResults]);
  // Keep an explicitly chosen batch stable as other devices add or remove records.
  // If it disappears, require a new choice rather than silently selecting another batch.
  const currentBatch = useMemo(() => selectedBatchId ? batches.find((group) => group.id === selectedBatchId) ?? null : batches[0] ?? null, [batches, selectedBatchId]);
  const currentBatchRecords = useMemo(() => currentBatch?.records ?? [], [currentBatch]);

  // Batch mode shows its records together, in their original generation order.
  const historyForSearch = useMemo(() => tab === "history" && selectionMode === "batch" ? currentBatchRecords : history, [tab, selectionMode, currentBatchRecords, history]);
  const deferredSearch = useDeferredValue(search);
  const historyForTag = useMemo(() => {
    if (tagFilter === "untagged") return historyForSearch.filter((item) => !item.tags?.length);
    if (!tagFilter.startsWith("tag:")) return historyForSearch;
    return historyForSearch.filter((item) => item.tags?.some((entry) => tagKey(entry) === tagFilter.slice(4)));
  }, [historyForSearch, tagFilter]);
  const searchResult = useMemo(() => searchHistory(historyForTag, deferredSearch, statusFilter, dateRange), [historyForTag, deferredSearch, statusFilter, dateRange]);
  const filteredHistory = searchResult.hits;
  const filtersActive = searchResult.hasQuery || statusFilter !== "all" || !!tagFilter;
  const historyScope = useMemo(() => filteredHistory.map((hit) => hit.item), [filteredHistory]);
  const batchScope = useMemo(() => tab === "history" ? historyScope : formMode === "batch" ? currentBatchRecords : [], [tab, historyScope, formMode, currentBatchRecords]);
  const scopeIds = useMemo(() => batchScope.map((item) => item.id), [batchScope]);
  const allIds = useMemo(() => history.map((item) => item.id), [history]);
  const batchIds = useMemo(() => currentBatchRecords.map((item) => item.id), [currentBatchRecords]);
  const activeSelection = useMemo(() => resolveSelection(selectionMode, allIds, batchIds, selectedIds), [selectionMode, allIds, batchIds, selectedIds]);
  const scopeSelected = useMemo(() => scopeIds.reduce((count, id) => count + Number(activeSelection.has(id)), 0), [scopeIds, activeSelection]);
  const selectionOrder = selectionMode === "batch" ? currentBatchRecords : batchScope;
  const selectedRecords = useMemo(() => selectedInViewOrder(history, selectionOrder, activeSelection), [history, selectionOrder, activeSelection]);
  function openBulkTagEditor() {
    setTagTarget({ kind: "bulk", ids: selectedRecords.map(({ id }) => id) });
  }

  /** Editing a checkbox always returns to Custom mode, carrying the current rows with it. */
  function toggleSelection(id: number, checked: boolean) {
    if (selectionMode !== "custom") {
      const next = new Set(activeSelection);
      if (checked) next.add(id); else next.delete(id);
      setSelectionMode("custom");
      setSelectedIds(next);
      return;
    }
    setSelectedIds((current) => setScopeSelection(current, [id], checked));
  }

  function changeSelectionMode(mode: SelectionMode) {
    // Returning to Custom keeps earlier hand-picked rows; only adopt the mode's rows if there are none.
    if (mode === "custom" && selectionMode !== "custom" && !selectedIds.size) setSelectedIds(new Set(activeSelection));
    // Pin the batch currently shown; a new batch created on another device must
    // not silently change which records are selected for a bulk action.
    if (mode === "batch" && currentBatch) setSelectedBatchId(currentBatch.id);
    setSelectionMode(mode);
  }

  function clearSelection() {
    setSelectionMode("custom");
    setSelectedIds(new Set());
  }

  function chooseBatch(id: string) {
    setSelectedBatchId(id);
    setSelectionMode("batch");
    setHistoryShown(HISTORY_PAGE);
  }

  function changeSearch(value: string) {
    setSearch(value);
    setHistoryShown(HISTORY_PAGE);
  }

  function changeStatusFilter(value: StatusFilter) {
    setStatusFilter(value);
    setHistoryShown(HISTORY_PAGE);
  }

  // Ctrl/⌘ + K opens History search from anywhere; "/" focuses it while on History.
  useEffect(() => {
    const onKey = (event: globalThis.KeyboardEvent) => {
      if (document.querySelector("dialog.tags-dialog[open]")) return;
      const target = event.target as HTMLElement | null;
      const typing = !!target && (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.isContentEditable);
      if ((event.key === "k" || event.key === "K") && (event.metaKey || event.ctrlKey) && !event.altKey) {
        event.preventDefault();
        setTab("history");
        window.setTimeout(() => { searchRef.current?.focus(); searchRef.current?.select(); }, 30);
      } else if (event.key === "/" && !typing && !event.metaKey && !event.ctrlKey && tab === "history") {
        event.preventDefault();
        searchRef.current?.focus();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [tab]);

  function clearSearch() {
    changeSearch("");
    changeStatusFilter("all");
    setDateRange(ALL_HISTORY_DATES);
    setTagFilter("");
    searchRef.current?.focus();
  }

  const notify = useCallback((message: string, isError = false) => {
    setToast({ id: Date.now() + Math.random(), message, isError });
  }, []);

  const switchMode = useCallback((next: Mode) => {
    modeRef.current = next;
    setMode(next);
  }, []);

  /** Single place where the workspace changes: updates the screen and saves to this browser. */
  const commit = useCallback((next: WorkspaceData, options?: { save?: boolean; syncInputs?: boolean }) => {
    wsRef.current = next;
    setWs(next);
    setSelectedIds((current) => {
      if (!current.size) return current;
      const available = new Set(next.history.map((item) => item.id));
      const remaining = new Set([...current].filter((id) => available.has(id)));
      return remaining.size === current.size ? current : remaining;
    });
    if (options?.save !== false) saveLocalWorkspace(next);
    if (options?.syncInputs) {
      setDate(next.settings.date);
      setInvoice(String(next.settings.nextInvoice));
      setRemark(next.settings.remark);
    }
  }, []);

  const withPendingRecords = useCallback((data: WorkspaceData): WorkspaceData => {
    const pendingSettings = settingsOverlayRef.current;
    if (!recordOverlayRef.current.size && !Object.keys(pendingSettings).length) return data;
    return {
      ...data,
      settings: { ...data.settings, ...pendingSettings },
      history: recordOverlayRef.current.size ? data.history.map((item) => {
        const patch = recordOverlayRef.current.get(item.id);
        return patch ? applyRecordUpdate(item, patch, Math.floor(Date.now() / 1000)) : item;
      }) : data.history,
    };
  }, []);

  const syncRenderedRecords = useCallback((data: WorkspaceData) => {
    const byId = new Map(data.history.map((item) => [item.id, item]));
    setResult((current) => current ? byId.get(current.id) ?? current : current);
    setBatchResults((current) => current.length ? current.flatMap((item) => {
      const updated = byId.get(item.id);
      return updated ? [updated] : [];
    }) : current);
    setEditingId((current) => (current !== null && !byId.has(current) ? null : current));
  }, []);

  const refreshFromDb = useCallback(async (syncInputs: boolean) => {
    const remote = await apiJson<{ dbAvailable: boolean; revision?: number }>("/api/workspace");
    if (!remote.dbAvailable) throw new ApiError("Database unavailable.", "server");
    if (remote.revision !== undefined && remote.revision < revisionRef.current) return wsRef.current;
    const data = withPendingRecords(normalizeWorkspace(remote));
    revisionRef.current = remote.revision ?? revisionRef.current;
    setRevision(revisionRef.current);
    commit(data, { syncInputs: syncInputs || Date.now() - lastEdit.current > 1200 });
    syncRenderedRecords(data);
    return data;
  }, [commit, withPendingRecords, syncRenderedRecords]);

  /** Makes sure the newest save is in both browser stores, and says so once if the browser refused. */
  const confirmSaved = useCallback(async () => {
    if (LOCAL_ONLY || modeRef.current === "local") {
      const durable = await ensureDurable();
      if (!durable && !storageWarned.current) {
        storageWarned.current = true;
        notify("This browser blocked part of local storage. Use the download icon for a backup.", true);
      }
    }
  }, [notify]);

  const connect = useCallback(async () => {
    const linkKey = keyFromLink();
    if (linkKey) { saveWorkspaceKey(linkKey); window.history.replaceState(null, "", window.location.pathname); }
    const local = await loadLocalWorkspace();
    setLocalHasData(local.history.length > 0 || local.queue.some((item) => !item.isSample) || (local.settings.nextInvoice !== 2992 && local.settings.nextInvoice !== 3785));
    const prefs = loadPrefs();
    setAutoCopy(prefs.autoCopy);
    const adoptLocal = (next: Mode) => {
      commit(local, { save: false, syncInputs: true });
      setResult(local.history[0] ?? null);
      setName(local.drafts?.singleName ?? "");
      setBatchText(local.drafts?.batchText ?? "");
      setImportText(local.drafts?.importText ?? "");
      setTagDraft(local.drafts?.tags ?? EMPTY_TAG_DRAFT);
      setDraftsReady(true);
      setCopied(NO_COPIES);
      switchMode(next);
    };
    if (LOCAL_ONLY) return adoptLocal("local");
    try {
      let remote = await apiJson<{ dbAvailable: boolean; fresh?: boolean; storage?: string; revision?: number }>("/api/workspace");
      if (!remote.dbAvailable) return adoptLocal("offline");
      if (remote.fresh && !workspaceKey() && (local.history.length > 0 || local.queue.some((item) => !item.isSample) || (local.settings.nextInvoice !== 2992 && local.settings.nextInvoice !== 3785))) {
        await apiJson("/api/workspace", { method: "PUT", body: JSON.stringify({ ...local, initial: true }) });
        remote = await apiJson("/api/workspace");
        notify("Your existing browser data was moved to shared storage.");
      }
      const data = normalizeWorkspace(remote);
      revisionRef.current = remote.revision ?? 0;
      setRevision(revisionRef.current);
      setStorageKind(remote.storage ?? "postgres");
      commit(data, { syncInputs: true });
      setResult(data.history[0] ?? null);
      setName(data.drafts?.singleName ?? "");
      setBatchText(data.drafts?.batchText ?? "");
      setImportText(data.drafts?.importText ?? "");
      setTagDraft(data.drafts?.tags ?? EMPTY_TAG_DRAFT);
      setDraftsReady(true);
      setCopied(NO_COPIES);
      savePrefs({ dbSeen: true });
      switchMode("db");
    } catch (error) {
      // A server that has a database but cannot reach it must not silently fall back to browser-only data.
      if (error instanceof ApiError && error.kind === "auth") setSyncOpen(true);
      adoptLocal("offline");
    }
  }, [commit, switchMode, notify]);

  useEffect(() => {
    const timer = window.setTimeout(() => void connect(), 0);
    return () => window.clearTimeout(timer);
  }, [connect]);

  // Keep several open tabs in step so an invoice number is never used twice.
  useEffect(
    () =>
      subscribeLocalChanges(() => {
        if (modeRef.current !== "local") return;
        const newer = readNewerLocal(wsRef.current);
        if (!newer) return;
        commit(newer, { save: false, syncInputs: true });
        setResult((current) => (current && newer.history.some((item) => item.id === current.id) ? current : null));
      }),
    [commit],
  );

  // The database is authoritative. Other devices refresh without requiring a page reload.
  useEffect(() => {
    const refresh = async () => {
      if (modeRef.current !== "db" || document.visibilityState === "hidden" || pendingCount.current) return;
      try {
        const remote = await apiJson<{ dbAvailable: boolean; revision: number; storage: string; unchanged?: boolean }>(`/api/workspace?since=${revisionRef.current}`);
        if (!remote.dbAvailable) throw new Error("Database unavailable");
        syncFailures.current = 0;
        if (pendingCount.current || remote.unchanged || remote.revision <= revisionRef.current) return;
        revisionRef.current = remote.revision;
        setRevision(remote.revision);
        setStorageKind(remote.storage ?? "postgres");
        const data = withPendingRecords(normalizeWorkspace(remote));
        commit(data);
        syncRenderedRecords(data);
        if (Date.now() - lastEdit.current > 1200) {
          setInvoice(String(data.settings.nextInvoice));
          setDate(data.settings.date);
          setRemark(data.settings.remark);
          if (data.drafts) {
            setName(data.drafts.singleName);
            setBatchText(data.drafts.batchText);
            setImportText(data.drafts.importText);
            setTagDraft(data.drafts.tags ?? EMPTY_TAG_DRAFT);
          }
        }
        setResult((current) => current && !data.history.some((item) => item.id === current.id) ? null : current);
      } catch { syncFailures.current += 1; if (syncFailures.current >= 2) { switchMode("offline"); notify("Shared database disconnected. Your last saved copy is still here.", true); } }
    };
    const timer = window.setInterval(() => void refresh(), 3000);
    window.addEventListener("focus", refresh);
    document.addEventListener("visibilitychange", refresh);
    return () => { window.clearInterval(timer); window.removeEventListener("focus", refresh); document.removeEventListener("visibilitychange", refresh); };
  }, [commit, switchMode, notify, withPendingRecords, syncRenderedRecords]);

  useEffect(() => {
    if (!draftsReady || mode !== "db") return;
    const drafts = normalizeWorkspaceDrafts({ singleName: name, batchText, importText, tags: tagDraft });
    if (JSON.stringify(wsRef.current.drafts ?? { singleName: "", batchText: "", importText: "" }) === JSON.stringify(drafts)) return;
    const timer = window.setTimeout(() => {
      if (modeRef.current !== "db") return;
      pendingCount.current += 1;
      const task = pendingPatch.current.catch(() => undefined).then(async () => {
        try { await apiJson("/api/workspace", { method: "PATCH", body: JSON.stringify({ drafts }) }); await refreshFromDb(false); }
        catch { /* A later edit retries; never discard the user's draft. */ }
        finally { pendingCount.current -= 1; }
      });
      pendingPatch.current = task;
    }, 650);
    return () => window.clearTimeout(timer);
  }, [name, batchText, importText, tagDraft, mode, draftsReady, refreshFromDb]);

  // Closing or backgrounding the tab finishes any write still in flight.
  useEffect(() => {
    const flush = () => void ensureDurable();
    const onHidden = () => {
      if (document.visibilityState === "hidden") flush();
    };
    window.addEventListener("pagehide", flush);
    document.addEventListener("visibilitychange", onHidden);
    return () => {
      window.removeEventListener("pagehide", flush);
      document.removeEventListener("visibilitychange", onHidden);
    };
  }, []);

  const generationTagSignature = JSON.stringify([tagDraft[formMode], formMode === "batch" ? tagDraft.buyers : []]);
  useEffect(() => { generationRequest.current = null; }, [name, batchText, generationTagSignature, formMode]);

  useEffect(() => {
    if (!toast) return;
    const timer = window.setTimeout(() => setToast(null), toast.isError ? 4600 : 2400);
    return () => window.clearTimeout(timer);
  }, [toast]);

  useEffect(() => {
    if (!flash) return;
    const timer = window.setTimeout(() => setFlash(null), 1600);
    return () => window.clearTimeout(timer);
  }, [flash]);

  useEffect(() => {
    if (!canEdit || tab !== "generate") return;
    if (!window.matchMedia("(pointer: fine)").matches) return;
    if (formMode === "single") nameRef.current?.focus();
    else batchRef.current?.focus();
  }, [canEdit, tab, formMode]);

  function canMutate() {
    if (modeRef.current === "local" || modeRef.current === "db") return true;
    notify(modeRef.current === "offline" ? "Database unreachable. Retry first." : "Still loading.", true);
    return false;
  }

  function retry() {
    switchMode("loading");
    void connect();
  }

  const refreshingRef = useRef(false);
  const [refreshing, setRefreshing] = useState(false);
  async function manualRefresh() {
    if (refreshingRef.current) return;
    refreshingRef.current = true;
    setRefreshing(true);
    try {
      if (modeRef.current === "offline" || modeRef.current === "loading") {
        await connect();
        const after = modeRef.current as Mode;
        if (after === "db") notify("Reconnected · data up to date");
        else notify("Still offline. Check your connection.", true);
        return;
      }
      if (modeRef.current === "local") {
        const local = await loadLocalWorkspace();
        commit(local, { save: false, syncInputs: true });
        notify("Refreshed");
        return;
      }
      // Let in-flight saves land first so a refresh never reverts what was just clicked.
      await pendingPatch.current.catch(() => undefined);
      await refreshFromDb(Date.now() - lastEdit.current > 1200);
      syncFailures.current = 0;
      notify("Up to date");
    } catch (error) {
      notify(errorText(error, "Could not refresh. Check your connection."), true);
    } finally {
      refreshingRef.current = false;
      setRefreshing(false);
    }
  }

  useEffect(() => {
    const onKey = (event: globalThis.KeyboardEvent) => {
      if (document.querySelector("dialog.tags-dialog[open]")) return;
      const target = event.target as HTMLElement | null;
      if (target && (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.tagName === "SELECT" || target.isContentEditable)) return;
      if ((event.key === "r" || event.key === "R") && !event.metaKey && !event.ctrlKey && !event.altKey) {
        event.preventDefault();
        void manualRefresh();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  function updateSettings(patch: Partial<Settings>) {
    if (!canMutate()) return;
    const current = wsRef.current;
    if (modeRef.current === "local") {
      commit({ ...current, settings: { ...current.settings, ...patch } });
      return;
    }
    // Update the view immediately. Incoming snapshots keep this patch until the server confirms it.
    settingsOverlayRef.current = { ...settingsOverlayRef.current, ...patch };
    commit({ ...current, settings: { ...current.settings, ...patch } }, { save: false });
    pendingCount.current += 1;
    pendingPatch.current = pendingPatch.current
      .catch(() => undefined)
      .then(async () => {
        const clearThisPatch = () => {
          const overlay = settingsOverlayRef.current as Record<string, unknown>;
          const sent = patch as Record<string, unknown>;
          for (const field of Object.keys(sent)) {
            if (Object.is(overlay[field], sent[field])) delete overlay[field];
          }
        };
        try {
          await apiJson("/api/workspace", { method: "PATCH", body: JSON.stringify(patch) });
          clearThisPatch();
          await refreshFromDb(false);
        } catch (error) {
          clearThisPatch();
          notify(errorText(error, "Could not save."), true);
          await refreshFromDb(false).catch(() => switchMode("offline"));
          throw error;
        } finally { pendingCount.current -= 1; }
      });
    void pendingPatch.current.catch(() => undefined);
  }

  function changeInvoice(text: string) {
    setInvoice(text);
    const value = Number(text);
    if (text.trim() && Number.isInteger(value) && value >= 1 && value <= MAX_INVOICE) updateSettings({ nextInvoice: value });
  }

  function stepInvoice(delta: number) {
    const current = Number(invoice) || wsRef.current.settings.nextInvoice;
    changeInvoice(String(Math.max(1, Math.min(MAX_INVOICE, current + delta))));
  }

  /** Enter in a settings field moves on to the name instead of submitting early. */
  function settleOnEnter(event: KeyboardEvent<HTMLInputElement>) {
    if (event.key === "Enter" && !(formMode === "batch" ? detected.length : name.trim())) {
      event.preventDefault();
      event.currentTarget.blur();
      if (formMode === "single") nameRef.current?.focus();
    }
  }

  function finishSingle(generation: Generation) {
    // Protect the cleared draft from snapshots until its debounced save runs.
    lastEdit.current = Date.now();
    setResult(generation);
    setCopied({ id: generation.id, p1: false, p2: false });
    setName("");
    setTagDraft((current) => ({ ...current, single: [] }));
    setTab("generate");
    nameRef.current?.focus();
    if (!autoCopy) {
      notify(`#${generation.invoiceNumber} generated`);
      return;
    }
    copyToClipboard(generation.promptOne).then(
      () => {
        setCopied((current) => (current.id === generation.id ? { ...current, p1: true } : current));
        notify(`#${generation.invoiceNumber} generated · Prompt 1 copied`);
      },
      () => notify(`#${generation.invoiceNumber} generated`),
    );
  }

  async function handleGenerate(event?: FormEvent) {
    event?.preventDefault();
    if (busy || !canMutate()) return;
    const cleanRemark = remark.trim();
    const names = formMode === "batch" ? detected : [normalizeName(name)].filter(Boolean);
    const tags = tagDraft[formMode];
    const buyerTags = formMode === "batch" ? tagDraft.buyers.filter((entry) => names.includes(entry.name)) : [];
    const invoiceNumber = Number(invoice);

    if (!names.length) {
      notify(formMode === "batch" ? "Type one name per line." : "Enter the buyer name.", true);
      if (formMode === "single") nameRef.current?.focus();
      else batchRef.current?.focus();
      return;
    }
    if (names.length > MAX_BATCH) return notify(`Up to ${MAX_BATCH} names at a time.`, true);
    if (!isValidDate(date)) return notify("Pick a valid date.", true);
    if (!invoice.trim() || !Number.isInteger(invoiceNumber) || invoiceNumber < 1 || invoiceNumber > MAX_INVOICE) {
      return notify("Enter a valid invoice number.", true);
    }
    if (!cleanRemark) return notify("Enter a remark.", true);
    let generationTags: string[][];
    try { generationTags = names.map((entry) => tagsForBuyer(tags, buyerTags, entry)); }
    catch (error) { return notify(errorText(error, "Check the tags for this generation."), true); }
    const currentQueue = wsRef.current.queue.length;
    if (currentQueue < names.length) {
      notify(
        currentQueue === 0
          ? "Queue is empty. Add eye values."
          : `${names.length} names need ${names.length} eye values, only ${currentQueue} left. Add more first.`,
        true,
      );
      openQueue();
      return;
    }

    if (modeRef.current === "local") {
      try {
        // If another tab generated in the meantime, continue from its numbers instead of reusing ours.
        const newer = readNewerLocal(wsRef.current);
        if (newer) commit(newer, { save: false });
        const base = wsRef.current;
        const library = extendTagLibrary(base.settings.tagLibrary, generationTags.flat());
        const inputs = names.map((entry, index) => ({ name: entry, date, remark: cleanRemark, tags: canonicalTags(generationTags[index], library) }));
        if (formMode === "batch") {
          const batchId = `batch:${crypto.randomUUID()}`;
          const plan = planGeneration(
            newer ? { ...base, settings: { ...base.settings, nextInvoice: newer.settings.nextInvoice } } : base,
            inputs,
            batchId,
          );
          if (!plan) {
            notify(`Need ${names.length} eye values, ${base.queue.length} left.`, true);
            openQueue();
            return;
          }
          commit({ ...base, settings: { ...base.settings, date, remark: cleanRemark, nextInvoice: plan.nextInvoice, tagLibrary: library },
            queue: base.queue.slice(plan.used), history: [...plan.generations.slice().reverse(), ...base.history] }, { syncInputs: true });
          setSelectedIds(new Set());
          setSelectionMode("batch");
          setSelectedBatchId(batchId);
          setBatchResults(plan.generations);
          setExpanded(null);
          lastEdit.current = Date.now();
          setBatchText("");
          setTagDraft((current) => ({ ...current, batch: [], buyers: [] }));
          setTab("generate");
          notify(`${plan.generations.length} prompts · #${plan.generations[0].invoiceNumber}–${plan.generations[plan.generations.length - 1].invoiceNumber}`);
          void confirmSaved();
          return;
        }
        const { workspace, generation } = applyLocalGeneration(base, inputs[0]);
        commit(workspace, { syncInputs: true });
        finishSingle(generation);
        void confirmSaved();
      } catch (error) {
        notify(errorText(error, "Could not generate."), true);
      }
      return;
    }

    setBusy(true);
    try {
      await pendingPatch.current;
      if (!generationRequest.current) generationRequest.current = crypto.randomUUID();
      const response = await apiJson<{ generations: Generation[] }>("/api/generate", {
        method: "POST",
        body: JSON.stringify({ names, date, remark: cleanRemark, tags, buyerTags, requestId: generationRequest.current, generationMode: formMode }),
      });
      const ordered = response.generations.slice().sort((a, b) => a.invoiceNumber - b.invoiceNumber);
      if (formMode === "batch") {
        setSelectedIds(new Set());
        setSelectionMode("batch");
        setSelectedBatchId(ordered[0]?.batchId ?? null);
        setBatchResults(ordered);
        setExpanded(null);
        lastEdit.current = Date.now();
        setBatchText("");
        setTagDraft((current) => ({ ...current, batch: [], buyers: [] }));
        setTab("generate");
        notify(`${ordered.length} prompts · #${ordered[0].invoiceNumber}–${ordered[ordered.length - 1].invoiceNumber}`);
      } else {
        finishSingle(ordered[ordered.length - 1]);
      }
      await refreshFromDb(true);
      generationRequest.current = null;
    } catch (error) {
      notify(errorText(error, "Could not generate."), true);
    } finally {
      setBusy(false);
    }
  }

  async function handleUndo() {
    if (!result || busy || !canMutate()) return;
    const target = result;
    const done = () => {
      setResult(null);
      setCopied(NO_COPIES);
      setName(target.name);
      setTagDraft((current) => ({ ...current, single: target.tags ?? [] }));
      notify(`Undid #${target.invoiceNumber}`);
      window.setTimeout(() => nameRef.current?.focus(), 30);
    };

    if (modeRef.current === "local") {
      try {
        const newer = readNewerLocal(wsRef.current);
        if (newer) commit(newer, { save: false });
        commit(applyLocalUndo(wsRef.current, target.id), { syncInputs: true });
        done();
        void confirmSaved();
      } catch (error) {
        notify(errorText(error, "Could not undo."), true);
      }
      return;
    }

    setBusy(true);
    try {
      await pendingPatch.current;
      await apiJson("/api/undo", { method: "POST", body: JSON.stringify({ id: target.id }) });
      await refreshFromDb(true);
      done();
    } catch (error) {
      notify(errorText(error, "Could not undo."), true);
    } finally {
      setBusy(false);
    }
  }

  async function saveStatusBatch(updates: Array<{ id: number } & RecordPatch>) {
    const controller = new AbortController();
    const timeout = window.setTimeout(() => controller.abort(), 12000);
    try {
      return await apiJson<{ receipt?: RecordReceipt }>("/api/status", {
        method: "POST", body: JSON.stringify({ updates }), signal: controller.signal,
      });
    } finally {
      window.clearTimeout(timeout);
    }
  }

  // Write at most once per short burst, even when several Done/Paid buttons are clicked quickly.
  // The optimistic overlay stays in place until the server confirms the final states.
  function queueRecordFlush() {
    if (recordFlushQueuedRef.current || modeRef.current !== "db") return;
    recordFlushQueuedRef.current = true;
    pendingCount.current += 1;
    pendingPatch.current = pendingPatch.current.catch(() => undefined).then(async () => {
      let failed = false;
      const startRevision = revisionRef.current;
      let acknowledgedRevision = startRevision;
      let needSnapshot = false;
      const confirmed = new Map<number, RecordReceipt["records"][number]>();
      try {
        await new Promise<void>((resolve) => window.setTimeout(resolve, 100));
        while (recordPendingRef.current.size) {
          const updates = [...recordPendingRef.current.entries()].slice(0, 50)
            .map(([id, patch]) => ({ id, ...patch }));
          updates.forEach(({ id }) => recordPendingRef.current.delete(id));
          let saved = false;
          for (let attempt = 0; attempt < 2 && !saved; attempt++) {
            try {
              const { receipt } = await saveStatusBatch(updates);
              if (!receipt || receipt.baseRevision !== acknowledgedRevision) {
                // PostgreSQL/legacy storage, or another device changed something too.
                needSnapshot = true;
              } else {
                acknowledgedRevision = receipt.revision;
                for (const entry of receipt.records) confirmed.set(entry.id, entry);
              }
              saved = true;
            } catch (error) {
              if (attempt === 1) throw error;
              await new Promise<void>((resolve) => window.setTimeout(resolve, 220));
            }
          }
        }
      } catch (error) {
        failed = true;
        recordPendingRef.current.clear();
        recordOverlayRef.current.clear();
        setNoteState("error");
        notify(bulkSavingRef.current ? "Some updates may not have saved. Review the selected records and retry." : errorText(error, "Could not save. Please try again."), true);
      } finally {
        try {
          // Do not mask a newer remote status with an already acknowledged optimistic patch.
          recordOverlayRef.current = new Map(recordPendingRef.current);
          let latest: WorkspaceData;
          if (!failed && !needSnapshot && startRevision === revisionRef.current) {
            const current = wsRef.current;
            latest = withPendingRecords({ ...current, history: current.history.map((item) => {
              const saved = confirmed.get(item.id);
              if (!saved) return item;
              // Server truth wins; rebuild prompts if it normalized the name differently.
              const renamed = saved.name !== item.name ? renameRecord(item, saved.name) : null;
              return { ...(renamed ?? item), ...saved };
            }) });
            revisionRef.current = acknowledgedRevision;
            setRevision(acknowledgedRevision);
            commit(latest, { save: !Object.keys(settingsOverlayRef.current).length });
            syncRenderedRecords(latest);
          } else {
            latest = await refreshFromDb(false);
          }
          if (!failed && !recordPendingRef.current.size && noteOpenRef.current !== null &&
            latest.history.find((item) => item.id === noteOpenRef.current)?.note === noteDraftRef.current.trim()) {
            setNoteState("saved");
          }
        } catch {
          failed = true;
          switchMode("offline");
          notify("Connection lost. Your last confirmed data is shown; reconnect to continue.", true);
        }
        if (!recordPendingRef.current.size) recordOverlayRef.current.clear();
        recordFlushQueuedRef.current = false;
        pendingCount.current -= 1;
        if (recordPendingRef.current.size) {
          queueRecordFlush();
        } else if (bulkSavingRef.current) {
          bulkSavingRef.current = false;
          setBulkSaving(false);
          if (!failed) notify(bulkMessageRef.current ?? `Updated ${bulkChangedRef.current} ${bulkChangedRef.current === 1 ? "record" : "records"}`);
          bulkChangedRef.current = 0;
          bulkMessageRef.current = undefined;
        }
      }
    });
    void pendingPatch.current.catch(() => undefined);
  }

  function updateRecords(ids: readonly number[], patch: RecordPatch, bulk = false, message?: string) {
    if (!canMutate()) return;
    const current = wsRef.current;
    const targets = new Set(ids);
    const changed = current.history.filter((item) => targets.has(item.id) && (
      // A bulk command is absolute: send every selected record even if this device's
      // last snapshot already shows that state. Another device may have changed it.
      (bulk && modeRef.current === "db") ||
      (patch.done !== undefined && patch.done !== (item.done === true)) ||
      (patch.paid !== undefined && patch.paid !== (item.paid === true)) ||
      (patch.note !== undefined && patch.note !== (item.note ?? "")) ||
      (patch.name !== undefined && normalizeName(patch.name) !== item.name)
    ));
    if (!changed.length) {
      if (bulk) notify("Selected records already have that status.");
      return;
    }
    const changedIds = new Set(changed.map((item) => item.id));
    const timestamp = Math.floor(Date.now() / 1000);
    const updated = { ...current, history: current.history.map((item) => {
      if (!changedIds.has(item.id)) return item;
      return applyRecordUpdate(item, patch, timestamp);
    }) };
    commit(updated, { save: modeRef.current === "local" });
    syncRenderedRecords(updated);
    if (modeRef.current === "local") {
      void confirmSaved();
      if (patch.note !== undefined) setNoteState("saved");
      if (bulk) notify(message ?? `Updated ${changed.length} ${changed.length === 1 ? "record" : "records"}`);
      else if (message) notify(message);
      return;
    }
    for (const id of changedIds) {
      recordPendingRef.current.set(id, { ...recordPendingRef.current.get(id), ...patch });
      recordOverlayRef.current.set(id, { ...recordOverlayRef.current.get(id), ...patch });
    }
    if (bulk || message) {
      bulkSavingRef.current = true;
      bulkChangedRef.current += changed.length;
      bulkMessageRef.current = message;
      setBulkSaving(true);
    }
    queueRecordFlush();
  }

  function updateRecord(id: number, patch: RecordPatch) {
    updateRecords([id], patch);
  }

  function setWorkStatus(id: number, field: "done" | "paid") {
    const item = wsRef.current.history.find((entry) => entry.id === id);
    if (!item) return;
    updateRecord(id, { [field]: item[field] !== true });
  }

  function saveNote(id: number, raw: string) {
    const note = raw.trim();
    if (!canMutate()) return;
    if ((wsRef.current.history.find((item) => item.id === id)?.note ?? "") === note) {
      if (noteOpenRef.current === id) setNoteState("saved");
      return;
    }
    setNoteState("saving");
    updateRecord(id, { note });
  }

  function toggleNote(item: Generation) {
    if (noteTimerRef.current) window.clearTimeout(noteTimerRef.current);
    if (noteOpenRef.current === item.id) {
      if (noteDraftRef.current.trim() !== (wsRef.current.history.find((entry) => entry.id === item.id)?.note ?? "")) {
        saveNote(item.id, noteDraftRef.current);
      }
      noteOpenRef.current = null;
      setOpenNoteId(null);
      return;
    }
    if (noteOpenRef.current !== null && noteDraftRef.current.trim() !==
      (wsRef.current.history.find((entry) => entry.id === noteOpenRef.current)?.note ?? "")) {
      saveNote(noteOpenRef.current, noteDraftRef.current);
    }
    noteOpenRef.current = item.id;
    noteDraftRef.current = item.note ?? "";
    setNoteDraft(noteDraftRef.current);
    setNoteState("idle");
    setOpenNoteId(item.id);
  }

  function editNote(id: number, value: string) {
    noteDraftRef.current = value;
    setNoteDraft(value);
    setNoteState("idle");
    if (noteTimerRef.current) window.clearTimeout(noteTimerRef.current);
    noteTimerRef.current = window.setTimeout(() => saveNote(id, value), 700);
  }

  function startEditName(item: Generation) {
    if (!canMutate()) return;
    setEditingName(item.name);
    setEditingId(item.id);
    window.setTimeout(() => {
      const input = document.getElementById(`name-edit-${item.id}`) as HTMLInputElement | null;
      input?.focus();
      input?.select();
    }, 30);
  }

  /** Rename a saved record; both prompts are rebuilt from its own date, invoice, remark and eye values. */
  async function saveEditName(id: number) {
    const item = wsRef.current.history.find((entry) => entry.id === id);
    if (!item) { setEditingId(null); return; }
    const cleaned = normalizeName(editingName);
    if (!cleaned) { notify("Enter a buyer name.", true); return; }
    if (cleaned === item.name) { setEditingId(null); return; }
    if (!canMutate()) return;
    const before = item;
    updateRecords([id], { name: cleaned }, false, "Name updated · prompts rebuilt");
    // The optimistic rename is already on screen; just leave the editor.
    setEditingId(null);
    if (before.name !== cleaned) setFlash(`name-edit-${id}`);
  }

  async function copyName(value: string, key: string) {
    const cleaned = normalizeName(value);
    if (!cleaned) return;
    try {
      await copyToClipboard(cleaned);
      setFlash(`name-${key}`);
      notify("Name copied");
    } catch {
      notify("Could not copy name. Please select and copy it manually.", true);
    }
  }

  async function copyPrompt(which: "p1" | "p2") {
    if (!result) return;
    const target = result;
    try {
      await copyToClipboard(which === "p1" ? target.promptOne : target.promptTwo);
      setCopied((current) => ({ ...(current.id === target.id ? current : NO_COPIES), id: target.id, [which]: true }));
    } catch {
      notify("Copy failed. Select the text and copy it manually.", true);
    }
  }

  async function copyFromHistory(item: Generation, which: "p1" | "p2") {
    try {
      await copyToClipboard(which === "p1" ? item.promptOne : item.promptTwo);
      setFlash(`${which}-${item.id}`);
    } catch {
      notify("Copy failed.", true);
    }
  }

  async function copyBatch(item: Generation, which: "p1" | "p2") {
    try {
      await copyToClipboard(which === "p1" ? item.promptOne : item.promptTwo);
      setFlash(`b-${which}-${item.id}`);
    } catch {
      notify("Copy failed.", true);
    }
  }

  async function copyAllBatch(which: "p1" | "p2" | "names") {
    if (!currentBatchRecords.length) return;
    const text = which === "names"
      ? currentBatchRecords.map((item) => item.name).join("\n")
      : currentBatchRecords.map((item) => (which === "p1" ? item.promptOne : item.promptTwo)).join("\n\n---\n\n");
    try {
      await copyToClipboard(text);
      setFlash(`b-all-${which}`);
      notify(which === "names"
        ? `Copied ${currentBatchRecords.length} names`
        : `Copied ${currentBatchRecords.length} prompt ${which === "p1" ? "1s" : "2s"}`);
    } catch {
      notify("Copy failed.", true);
    }
  }

  async function createBatchFromSelection() {
    if (busy || bulkSavingRef.current || !canMutate() || !selectedRecords.length) return;
    if (selectedRecords.length > MAX_BATCH) return notify(`Select at most ${MAX_BATCH} records for one batch.`, true);
    if (selectedRecords.some((item) => item.batchId)) return notify("Select only records that are not already in a batch.", true);
    const ids = selectedRecords.map((item) => item.id);
    setBusy(true);
    try {
      let batchId: string;
      if (modeRef.current === "db") {
        await pendingPatch.current;
        const fingerprint = [...ids].sort((a, b) => a - b).join(",");
        if (groupingRequest.current?.ids !== fingerprint) groupingRequest.current = { ids: fingerprint, requestId: crypto.randomUUID() };
        const response = await apiJson<{ batchId: string }>("/api/batches", { method: "POST", body: JSON.stringify({ ids, requestId: groupingRequest.current.requestId }) });
        batchId = response.batchId;
        await refreshFromDb(false);
        groupingRequest.current = null;
      } else {
        batchId = `manual:${crypto.randomUUID()}`;
        const current = wsRef.current;
        commit({ ...current, history: assignBatch(current.history, ids, batchId, new Date().toISOString()) });
        void confirmSaved();
      }
      setSelectedBatchId(batchId);
      setSelectedIds(new Set());
      setSelectionMode("batch");
      setHistoryShown(HISTORY_PAGE);
      notify(`Saved batch of ${ids.length} ${ids.length === 1 ? "name" : "names"}`);
    } catch (error) {
      notify(errorText(error, "Could not save the batch."), true);
    } finally {
      setBusy(false);
    }
  }

  async function copySelected(kind: CopySelection) {
    if (!selectedRecords.length) return;
    try {
      await copyToClipboard(selectedText(selectedRecords, kind));
      setFlash(`selected-${kind}`);
      notify(`Copied ${kind === "names" ? "names" : kind === "both" ? "both prompts" : `prompt ${kind === "one" ? "1" : "2"}`} for ${selectedRecords.length} ${selectedRecords.length === 1 ? "record" : "records"}`);
    } catch {
      notify("Copy failed. Please try again.", true);
    }
  }

  function exportSelected() {
    if (!selectedRecords.length) return;
    const url = URL.createObjectURL(new Blob([selectedCsv(selectedRecords)], { type: "text/csv;charset=utf-8" }));
    const link = document.createElement("a");
    link.href = url;
    link.download = `prompt-gen-selected-${new Date().toISOString().slice(0, 10)}.csv`;
    document.body.appendChild(link);
    link.click();
    link.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    notify(`Exported ${selectedRecords.length} ${selectedRecords.length === 1 ? "record" : "records"}`);
  }

  async function deleteSelected() {
    if (busy || bulkSavingRef.current || !canMutate() || !selectedRecords.length) return;
    const ids = selectedRecords.map((item) => item.id);
    const targets = new Set(ids);
    if (!window.confirm(`Permanently delete ${ids.length} selected ${ids.length === 1 ? "record" : "records"}?\n\nSaved prompts, notes and activity will be removed. Eye values will not return to the queue and the next invoice number will not change.`)) return;
    setBusy(true);
    try {
      if (noteOpenRef.current !== null && targets.has(noteOpenRef.current)) {
        if (noteTimerRef.current !== null) window.clearTimeout(noteTimerRef.current);
        const openId = noteOpenRef.current;
        if (noteDraftRef.current.trim() !== (wsRef.current.history.find((item) => item.id === openId)?.note ?? "")) saveNote(openId, noteDraftRef.current);
      }
      let removed = ids.length;
      if (modeRef.current === "db") {
        await pendingPatch.current;
        const response = await apiJson<{ removed: number }>("/api/history", { method: "DELETE", body: JSON.stringify({ ids }) });
        removed = response.removed;
        await refreshFromDb(false);
      } else {
        const current = wsRef.current;
        removed = current.history.filter((item) => targets.has(item.id)).length;
        commit({ ...current, history: current.history.filter((item) => !targets.has(item.id)) });
        void confirmSaved();
      }
      setSelectedIds((current) => setScopeSelection(current, ids, false));
      setBatchResults((current) => current.filter((item) => !targets.has(item.id)));
      setResult((current) => current && targets.has(current.id) ? null : current);
      if (noteOpenRef.current !== null && targets.has(noteOpenRef.current)) { noteOpenRef.current = null; setOpenNoteId(null); }
      if (activityId !== null && targets.has(activityId)) setActivityId(null);
      notify(`${removed} ${removed === 1 ? "record" : "records"} deleted${removed < ids.length ? "; some were already removed" : ""}`);
    } catch (error) {
      notify(errorText(error, "Could not delete the selected records."), true);
    } finally {
      setBusy(false);
    }
  }

  async function writeTags(updates: TagUpdate[], create: string[] = []) {
    if (!updates.length && !create.length) return;
    if (tagSavingRef.current) throw new Error("A tag update is already saving.");
    if (modeRef.current !== "db" && modeRef.current !== "local") throw new Error("Reconnect the shared workspace to save tags.");
    tagSavingRef.current = true;
    setTagSaving(true);
    const scope = workspaceKey();
    const shared = modeRef.current === "db";
    if (shared) pendingCount.current += 1;
    try {
      if (!shared) {
        const current = readNewerLocal(wsRef.current) ?? wsRef.current;
        const library = extendTagLibrary(current.settings.tagLibrary, [...create, ...updates.flatMap((entry) => entry.add)]);
        const history = applyTagUpdates(current.history, new Map(updates.map((entry) => [entry.id, entry])), library);
        const data = { ...current, settings: { ...current.settings, tagLibrary: library }, history };
        commit(data);
        syncRenderedRecords(data);
        await confirmSaved();
        return;
      }
      const task = pendingPatch.current.catch(() => undefined).then(async () => {
        if (workspaceKey() !== scope || modeRef.current !== "db") throw new Error("The shared workspace changed. Reopen the tag editor and try again.");
        const groups: TagUpdate[][] = [];
        for (let i = 0; i < updates.length; i += MAX_RECORDS_PER_TAG_UPDATE) groups.push(updates.slice(i, i + MAX_RECORDS_PER_TAG_UPDATE));
        if (!groups.length) groups.push([]);
        let confirmed = 0;
        let revision = revisionRef.current;
        let needsSnapshot = false;
        let library = wsRef.current.settings.tagLibrary ?? [];
        const saved = new Map<number, string[]>();
        try {
          // Catch known capacity conflicts before making any changes to a large selection.
          const current = wsRef.current;
          applyTagUpdates(current.history, new Map(updates.map((entry) => [entry.id, entry])));
          for (const [index, group] of groups.entries()) {
            if (workspaceKey() !== scope) throw new Error("The shared workspace changed.");
            const payload = JSON.stringify({ updates: group, create: index === 0 ? create : [] });
            const request = async () => {
              const controller = new AbortController();
              const timeout = window.setTimeout(() => controller.abort(), 15000);
              try {
                return await apiJson<{ receipt?: TagReceipt }>("/api/tags", { method: "POST", body: payload, signal: controller.signal });
              } finally { window.clearTimeout(timeout); }
            };
            const result = await request().catch((error: unknown) => {
              if (error instanceof ApiError && error.kind === "missing" && workspaceKey() === scope) return request();
              throw error;
            });
            confirmed += group.length;
            if (!result.receipt || result.receipt.baseRevision !== revision) needsSnapshot = true;
            else {
              revision = result.receipt.revision;
              library = result.receipt.library;
              for (const record of result.receipt.records) saved.set(record.id, record.tags);
            }
          }
          if (needsSnapshot) await refreshFromDb(false);
          else {
            const current = wsRef.current;
            const data = { ...current, settings: { ...current.settings, tagLibrary: library }, history: current.history.map((item) => {
              const tags = saved.get(item.id);
              return tags ? { ...item, tags } : item;
            }) };
            revisionRef.current = revision;
            setRevision(revision);
            commit(data, { save: !recordOverlayRef.current.size && !Object.keys(settingsOverlayRef.current).length });
            syncRenderedRecords(data);
          }
        } catch (error) {
          if (workspaceKey() === scope) await refreshFromDb(false).catch(() => undefined);
          const message = errorText(error, "Could not save tags.");
          throw new Error(confirmed && confirmed < updates.length ? `${confirmed} of ${updates.length} records saved. ${message} You can retry safely.` : message);
        }
      });
      pendingPatch.current = task.catch(() => undefined);
      await task;
    } finally {
      if (shared) pendingCount.current -= 1;
      tagSavingRef.current = false;
      setTagSaving(false);
    }
  }

  async function saveTagChoice(choice: TagEditorResult) {
    const target = tagTarget;
    if (!target) return;
    if (target.kind === "record" || target.kind === "bulk") {
      const ids = target.kind === "record" ? [target.id] : target.ids;
      const { add, remove } = target.kind === "record" ? choice : { add: choice.mode === "add" ? choice.tags : [], remove: choice.mode === "remove" ? choice.tags : [] };
      await writeTags(ids.map((id) => ({ id, add, remove })));
      notify(target.kind === "record" ? "Tags saved" : `Tags updated on ${ids.length} ${ids.length === 1 ? "invoice" : "invoices"}`);
      return;
    }
    const next = target.kind === "form" ? { ...tagDraft, [target.mode]: choice.tags } : {
      ...tagDraft,
      buyers: [...tagDraft.buyers.filter((entry) => entry.name !== target.name && detected.includes(entry.name)),
        ...(choice.tags.length ? [{ name: target.name, tags: choice.tags }] : [])],
    };
    if (target.kind === "buyer" || target.mode === "batch") {
      for (const buyer of detected) {
        try { tagsForBuyer(next.batch, next.buyers, buyer); }
        catch (error) { throw new Error(`${buyer}: ${errorText(error, "Too many tags for this invoice.")}`); }
      }
    }
    const known = new Set((wsRef.current.settings.tagLibrary ?? []).map(({ name }) => tagKey(name)));
    await writeTags([], choice.tags.filter((tag) => !known.has(tagKey(tag))));
    lastEdit.current = Date.now();
    setTagDraft(next);
    if (modeRef.current === "local") {
      const current = wsRef.current;
      commit({ ...current, drafts: normalizeWorkspaceDrafts({ singleName: name, batchText, importText, tags: next }) });
    }
    notify(target.kind === "buyer" ? "Buyer tags ready" : "Tags ready for generation");
  }

  function openQueue() {
    const current = wsRef.current.queue;
    setImportMode(current.length === 0 || current.every((item) => item.isSample) ? "replace" : "append");
    setTab("queue");
    window.setTimeout(() => importRef.current?.focus(), 40);
  }

  async function pasteName() {
    try {
      const text = normalizeName(await navigator.clipboard.readText());
      if (!text) return notify("Clipboard is empty.", true);
      setName(text.slice(0, 200));
    } catch {
      notify("Paste blocked. Press Ctrl+V in the field.", true);
    }
    nameRef.current?.focus();
  }

  /** Paste a list of names; each line (or comma separated entry) becomes its own prompt. */
  async function pasteNames() {
    try {
      const text = await navigator.clipboard.readText();
      if (!text.trim()) return notify("Clipboard is empty.", true);
      const found = detectNames(text);
      if (!found.length) return notify("No names found in the clipboard.", true);
      const kept = found.slice(0, MAX_BATCH);
      setBatchText(kept.join("\n"));
      notify(`${kept.length} ${kept.length === 1 ? "name" : "names"} found`);
    } catch {
      notify("Paste blocked. Press Ctrl+V in the box.", true);
      batchRef.current?.focus();
    }
  }

  async function pasteValues() {
    try {
      const text = await navigator.clipboard.readText();
      if (!text.trim()) return notify("Clipboard is empty.", true);
      setImportText(text);
    } catch {
      notify("Paste blocked. Press Ctrl+V in the box.", true);
      importRef.current?.focus();
    }
  }

  async function handleImport() {
    if (busy || !parsed.items.length || parsed.errors.length || !canMutate()) return;
    const count = parsed.items.length;
    setBusy(true);
    try {
      if (modeRef.current === "db") {
        await apiJson("/api/queue", { method: "POST", body: JSON.stringify({ text: importText, mode: importMode }) });
        await refreshFromDb(false);
      } else {
        commit(applyLocalImport(wsRef.current, parsed.items, importMode));
        void confirmSaved();
      }
      setImportText("");
      setTab("generate");
      notify(`Added ${count} ${count === 1 ? "set" : "sets"}`);
    } catch (error) {
      notify(errorText(error, "Could not add values."), true);
    } finally {
      setBusy(false);
    }
  }

  async function removeQueue(id?: number) {
    if (busy || !canMutate()) return;
    if (id === undefined && !window.confirm(`Remove all ${wsRef.current.queue.length} queued sets?`)) return;
    setBusy(true);
    try {
      if (modeRef.current === "db") {
        await apiJson("/api/queue", { method: "DELETE", body: JSON.stringify(id === undefined ? { all: true } : { id }) });
        await refreshFromDb(false);
      } else {
        const current = wsRef.current;
        commit({ ...current, queue: id === undefined ? [] : current.queue.filter((item) => item.id !== id) });
        void confirmSaved();
      }
    } catch (error) {
      notify(errorText(error, "Could not update the queue."), true);
    } finally {
      setBusy(false);
    }
  }

  async function removeHistory(id?: number) {
    if (busy || !canMutate()) return;
    if (id === undefined && !window.confirm("Delete all saved prompts? Invoice number and queue stay as they are.")) return;
    setBusy(true);
    try {
      if (noteOpenRef.current !== null && (id === undefined || noteOpenRef.current === id)) {
        if (noteTimerRef.current !== null) window.clearTimeout(noteTimerRef.current);
        const openId = noteOpenRef.current;
        if (noteDraftRef.current.trim() !== (wsRef.current.history.find((item) => item.id === openId)?.note ?? "")) {
          saveNote(openId, noteDraftRef.current);
        }
      }
      if (modeRef.current === "db") {
        await pendingPatch.current;
        await apiJson("/api/history", { method: "DELETE", body: JSON.stringify(id === undefined ? { all: true } : { id }) });
        await refreshFromDb(false);
      } else {
        const current = wsRef.current;
        commit({ ...current, history: id === undefined ? [] : current.history.filter((item) => item.id !== id) });
        void confirmSaved();
      }
      if (noteOpenRef.current !== null && (id === undefined || noteOpenRef.current === id)) {
        noteOpenRef.current = null;
        setOpenNoteId(null);
      }
      if (result && (id === undefined || result.id === id)) {
        setResult(null);
        setCopied(NO_COPIES);
      }
      if (id === undefined) setBatchResults([]);
    } catch (error) {
      notify(errorText(error, "Could not delete."), true);
    } finally {
      setBusy(false);
    }
  }

  function pinPreset(value = remark) {
    const clean = value.trim();
    if (!clean) return notify("Enter a remark first.", true);
    if (clean.length > 150) return notify("Remarks can be up to 150 characters.", true);
    const existing = wsRef.current.settings.remarkPresets;
    const match = existing.find((preset) => preset.toLowerCase() === clean.toLowerCase());
    if (match) {
      setRemark(match);
      updateSettings({ remark: match });
      setRemarkAdding(false);
      setNewRemark("");
      return;
    }
    if (existing.length >= 30) return notify("Maximum 30 saved remarks. Remove one before adding another.", true);
    updateSettings({ remark: clean, remarkPresets: [...existing, clean] });
    setRemark(clean);
    setRemarkAdding(false);
    setNewRemark("");
    notify("Remark saved");
  }

  async function exportBackup() {
    let data = wsRef.current;
    if (modeRef.current === "db") {
      try {
        await pendingPatch.current;
        data = normalizeWorkspace(await apiJson("/api/workspace?full=1"));
      } catch (error) {
        return notify(errorText(error, "Could not export."), true);
      }
    }
    const payload = { app: "prompt-gen", exportedAt: new Date().toISOString(), ...data };
    const url = URL.createObjectURL(new Blob([JSON.stringify(payload, null, 2)], { type: "application/json" }));
    const link = document.createElement("a");
    link.href = url;
    link.download = `prompt-gen-backup-${new Date().toISOString().slice(0, 10)}.json`;
    document.body.appendChild(link);
    link.click();
    link.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    notify("Backup downloaded");
  }

  async function importBackup(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file || busy || !canMutate()) return;
    let data: WorkspaceData;
    try {
      data = parseBackupJson(await file.text());
    } catch {
      return notify("Not a valid backup file.", true);
    }
    const summary = `${data.queue.length} queued sets, ${data.history.length} saved prompts, next invoice #${data.settings.nextInvoice}`;
    if (!window.confirm(`Replace everything here with this backup?\n\n${summary}`)) return;
    setBusy(true);
    try {
      if (modeRef.current === "db") {
        await pendingPatch.current;
        await apiJson("/api/workspace", { method: "PUT", body: JSON.stringify(data) });
        data = await refreshFromDb(true);
      } else {
        commit(data, { syncInputs: true });
        void confirmSaved();
      }
      setResult(data.history[0] ?? null);
      setCopied(NO_COPIES);
      setBatchResults([]);
      setSelectedIds(new Set());
      setSelectedBatchId(null);
      setSelectionMode("custom");
      setTagDraft(data.drafts?.tags ?? EMPTY_TAG_DRAFT);
      setTagFilter("");
      setTagTarget(null);
      setTab("generate");
      notify("Backup restored");
    } catch (error) {
      notify(errorText(error, "Could not restore."), true);
    } finally {
      setBusy(false);
    }
  }

  async function connectShared(key: string) {
    if (workspaceKey() !== key.trim()) {
      setSelectedIds(new Set()); setSelectedBatchId(null); setBatchResults([]); setSelectionMode("custom");
      setTagTarget(null); setTagFilter(""); setTagDraft(EMPTY_TAG_DRAFT);
    }
    saveWorkspaceKey(key); switchMode("loading"); await connect();
    if (modeRef.current === "db") setSyncOpen(false);
  }
  async function importDeviceData() {
    const local = await loadLocalWorkspace();
    try {
      const response = await apiJson<{ skipped?: boolean }>("/api/workspace", { method: "PUT", body: JSON.stringify({ ...local, initial: true }) });
      if (response.skipped) notify("Shared data already exists. It was not overwritten.");
      else notify("This device’s data is now shared.");
      await refreshFromDb(true);
    } catch (error) { notify(errorText(error, "Could not import this device’s data."), true); }
  }

  const parseState = !importText.trim() ? "" : parsed.errors.length ? "err" : "ok";
  const batchSpan =
    currentBatchRecords.length > 1
      ? `#${currentBatchRecords[0].invoiceNumber}–${currentBatchRecords[currentBatchRecords.length - 1].invoiceNumber}`
      : currentBatchRecords.length === 1
        ? `#${currentBatchRecords[0].invoiceNumber}`
        : "";

  return (
    <div className="app">
      <header className="topbar">
        <div className="topbar-left">
          <div className="brand">
            <span className="brand-mark" aria-hidden="true"><Glasses size={17} /></span>
            <span>Prompt Gen</span>
          </div>
          <nav className="tabs" aria-label="Views">
            <button type="button" className="tab" aria-current={tab === "generate" ? "page" : undefined} onClick={() => setTab("generate")}>
              <Zap size={15} aria-hidden="true" />
              <span className="tab-label">Generate</span>
            </button>
            <button type="button" className="tab" aria-current={tab === "queue" ? "page" : undefined} onClick={openQueue}>
              <Layers3 size={15} aria-hidden="true" />
              <span className="tab-label">Queue</span>
              {mode !== "loading" && <span className={`count ${queue.length <= 3 ? "low" : ""}`}>{queue.length}</span>}
            </button>
            <button type="button" className="tab" aria-current={tab === "history" ? "page" : undefined} onClick={() => setTab("history")} title="History · search with Ctrl+K">
              <History size={15} aria-hidden="true" />
              <span className="tab-label">History</span>
              {mode !== "loading" && <span className="count">{history.length}</span>}
            </button>
          </nav>
        </div>

        <div className="topbar-right">
          {mode === "offline" ? (
            <button type="button" className="pill alert" onClick={() => setSyncOpen(true)} aria-label="Shared database unavailable" title="Connect shared database">
              <RefreshCw size={13} aria-hidden="true" />
              <span>Offline · Retry</span>
            </button>
          ) : (
            <button type="button" className="pill" onClick={() => setSyncOpen(true)} title={mode === "db" ? "Shared across devices. Click for details" : "This browser only"}>
              {mode === "db" ? <Database size={13} aria-hidden="true" /> : <HardDrive size={13} aria-hidden="true" />}
              <span>{mode === "loading" ? "Loading" : mode === "db" ? "Shared" : "Local only"}</span>
            </button>
          )}
          <button type="button" className={`icon-btn refresh-btn ${refreshing ? "is-spinning" : ""}`} onClick={() => void manualRefresh()} disabled={refreshing} title="Refresh data (R)" aria-label="Refresh data" aria-busy={refreshing}>
            <RefreshCw size={15} />
          </button>
          <button type="button" className="icon-btn" onClick={() => setSyncOpen(true)} title="Shared workspace" aria-label="Shared workspace"><Cloud size={15} /></button>
          <button type="button" className="icon-btn" onClick={() => void exportBackup()} disabled={mode === "loading"} title="Download backup file" aria-label="Download backup file">
            <Download size={15} />
          </button>
          <button type="button" className="icon-btn" onClick={() => fileRef.current?.click()} disabled={!canEdit || busy} title="Restore from backup file" aria-label="Restore from backup file">
            <Upload size={15} />
          </button>
          <input ref={fileRef} type="file" accept="application/json,.json" hidden onChange={importBackup} />
        </div>
      </header>

      <main className="main">
        {mode === "loading" ? (
          <div className="loading" role="status" aria-label="Loading">
            <LoaderCircle size={22} className="spin" />
          </div>
        ) : (
          <>
            {mode === "offline" && (
              <div className="banner" role="alert">
                <span>Shared database unavailable. Connect it to keep data across devices.</span>
                <button type="button" className="btn" onClick={retry}>
                  <RefreshCw size={14} /> Retry
                </button>
              </div>
            )}

            {tab === "generate" && (
              <div className="gen">
                <form className="card controls" onSubmit={handleGenerate}>
                  <fieldset className="fields" disabled={!canEdit}>
                    <div className="seg mode" role="group" aria-label="Single or batch">
                      <button type="button" aria-pressed={formMode === "single"} onClick={() => setFormMode("single")} title="One buyer">
                        <User size={14} /> Single
                      </button>
                      <button type="button" aria-pressed={formMode === "batch"} onClick={() => setFormMode("batch")} title="Several buyers, one prompt each">
                        <Users size={14} /> Batch
                      </button>
                    </div>

                    {formMode === "single" ? (
                      <div className="field">
                        <label className="lbl" htmlFor="buyer-name">
                          <User size={14} aria-hidden="true" /> Buyer name
                          <span className="meta">CAPS</span>
                        </label>
                        <div className="inp big">
                          <input
                            ref={nameRef}
                            id="buyer-name"
                            className="name-input"
                            value={name}
                            maxLength={200}
                            autoComplete="off"
                            spellCheck={false}
                            placeholder="Name, then Enter"
                            onChange={(e) => { lastEdit.current = Date.now(); setName(e.target.value.toUpperCase()); }}
                          />
                          <button
                            type="button"
                            className={`in-btn name-copy-btn ${flash === "name-single" ? "is-copied" : ""}`}
                            onClick={() => void copyName(name, "single")}
                            disabled={!normalizeName(name)}
                            title="Copy buyer name"
                            aria-label="Copy buyer name"
                          >
                            {flash === "name-single" ? <Check size={15} /> : <Copy size={15} />}
                          </button>
                          {name && (
                            <button
                              type="button"
                              className="in-btn"
                              onClick={() => {
                                setName("");
                                nameRef.current?.focus();
                              }}
                              title="Clear"
                              aria-label="Clear buyer name"
                            >
                              <X size={15} />
                            </button>
                          )}
                          <button type="button" className="in-btn" onClick={() => void pasteName()} title="Paste from clipboard" aria-label="Paste buyer name">
                            <ClipboardPaste size={15} />
                          </button>
                        </div>
                      </div>
                    ) : (
                      <div className="field">
                        <label className="lbl" htmlFor="buyer-names">
                          <Users size={14} aria-hidden="true" /> Buyer names
                          <span className="meta num">
                            {detected.length} {detected.length === 1 ? "NAME" : "NAMES"} · {queue.length} SETS
                          </span>
                        </label>
                        <div className="names-wrap">
                          <textarea
                            ref={batchRef}
                            id="buyer-names"
                            className="names-input"
                            value={batchText}
                            spellCheck={false}
                            aria-label="Buyer names, one per line"
                            placeholder={"One name per line\n\nARUN KUMAR\nBALA PERERA\nCHITRA SILVA"}
                            onChange={(e) => { lastEdit.current = Date.now(); setBatchText(e.target.value); }}
                          />
                          <span className="names-actions">
                            <button type="button" className="in-btn" onClick={() => void pasteNames()} title="Paste a list of names from the clipboard" aria-label="Paste names from clipboard">
                              <ClipboardPaste size={14} />
                            </button>
                            <button
                              type="button"
                              className="in-btn"
                              onClick={() => {
                                setBatchText("");
                                setTagDraft((current) => ({ ...current, buyers: [] }));
                                batchRef.current?.focus();
                              }}
                              title="Clear the list"
                              aria-label="Clear the name list"
                              disabled={!batchText}
                            >
                              <X size={14} />
                            </button>
                          </span>
                        </div>
                        <div className="names-foot" aria-live="polite">
                          {detected.length > 0 ? (
                            <>
                              <span className="detected">
                                {detected.map((entry, index) => (
                                  <span className="detected-chip" key={entry}>
                                    <b className="num">{index + 1}</b>
                                    <span className="detected-name">{entry}</span>
                                    <button type="button" className="tag-edit-control" disabled={!canEdit || busy} title={`Tags for ${entry}`} aria-label={`Tags for ${entry}`}
                                      onClick={() => setTagTarget({ kind: "buyer", name: entry })}>
                                      <Tag size={12} />{tagDraft.buyers.some((item) => item.name === entry) && <span className="buyer-tag-count">{tagDraft.buyers.find((item) => item.name === entry)?.tags.length}</span>}
                                    </button>
                                    <button
                                      type="button"
                                      className={`name-copy-btn chip-copy ${flash === `name-batch-${entry}` ? "is-copied" : ""}`}
                                      onClick={() => void copyName(entry, `batch-${entry}`)}
                                      title={`Copy ${entry}`}
                                      aria-label={`Copy name ${entry}`}
                                    >
                                      {flash === `name-batch-${entry}` ? <Check size={13} /> : <Copy size={13} />}
                                    </button>
                                  </span>
                                ))}
                              </span>
                            </>
                          ) : (
                            <span className="names-hint">Type or paste names — commas, numbered lists and blank lines all work.</span>
                          )}
                        </div>
                        {detected.length > 0 && batchShort && (
                          <p className="hint warn">
                            {detected.length} names need {detected.length} eye values, {queue.length} left.{" "}
                            <button type="button" className="link" onClick={openQueue}>Add values</button>
                          </p>
                        )}
                      </div>
                    )}

                    <div className="tag-composer">
                      <span className="lbl"><Tag size={14} aria-hidden="true" /> Tags</span>
                      <TagCapsules tags={tagDraft[formMode]} colors={tagColors} action={tagDraft[formMode].length ? "Edit" : "Add tags"}
                        editLabel={formMode === "batch" ? "Edit shared batch tags" : "Edit tags for this buyer"}
                        onEdit={!busy && canEdit ? () => setTagTarget({ kind: "form", mode: formMode }) : undefined} />
                      {formMode === "batch" && <span className="tag-composer-meta">Every buyer in this batch</span>}
                    </div>

                    <div className="row2">
                      <div className="field">
                        <label className="lbl" htmlFor="prompt-date">
                          <CalendarDays size={14} aria-hidden="true" /> Date
                          <span className="meta num">{dates.invoice}</span>
                        </label>
                        <div className="inp">
                          <input
                            id="prompt-date"
                            type="date"
                            value={date}
                            onChange={(e) => {
                              setDate(e.target.value);
                              if (isValidDate(e.target.value)) updateSettings({ date: e.target.value });
                            }}
                          />
                        </div>
                      </div>
                      <div className="field">
                        <label className="lbl" htmlFor="invoice">
                          <Hash size={14} aria-hidden="true" /> Invoice
                          <span className="meta">AUTO +1</span>
                        </label>
                        <div className="inp">
                          <input
                            id="invoice"
                            className="num"
                            type="number"
                            inputMode="numeric"
                            min={1}
                            max={MAX_INVOICE}
                            value={invoice}
                            onChange={(e) => changeInvoice(e.target.value)}
                            onKeyDown={settleOnEnter}
                          />
                          <button type="button" className="in-btn" onClick={() => stepInvoice(-1)} title="Invoice −1" aria-label="Decrease invoice number">
                            <span aria-hidden="true" className="minus">−</span>
                          </button>
                          <button type="button" className="in-btn" onClick={() => stepInvoice(1)} title="Invoice +1" aria-label="Increase invoice number">
                            <Plus size={14} />
                          </button>
                        </div>
                      </div>
                    </div>

                    <div className="eyes">
                      <div className="eyes-head">
                        <span className="lbl">
                          <Eye size={14} aria-hidden="true" /> {formMode === "batch" ? "Eye values in order" : "Next eye values"}
                        </span>
                        <span className="eyes-actions">
                          <span className={`count ${queue.length <= 3 ? "low" : ""}`}>{queue.length} left</span>
                          <button type="button" className="mini" onClick={openQueue}>
                            <Plus size={12} /> Add
                          </button>
                        </span>
                      </div>
                      {head ? (
                        <table className="eye-table num">
                          <thead>
                            <tr>
                              <th scope="col"><span className="sr-only">Eye</span></th>
                              <th scope="col">SPH</th>
                              <th scope="col">CYL</th>
                              <th scope="col">AXIS</th>
                              <th scope="col">P.D</th>
                            </tr>
                          </thead>
                          <tbody>
                            <tr>
                              <td>R/E</td>
                              <td>{head.prescription.right.sph}</td>
                              <td>{head.prescription.right.cyl}</td>
                              <td>{head.prescription.right.axis}</td>
                              <td>{head.prescription.pd}</td>
                            </tr>
                            <tr>
                              <td>L/E</td>
                              <td>{head.prescription.left.sph}</td>
                              <td>{head.prescription.left.cyl}</td>
                              <td>{head.prescription.left.axis}</td>
                              <td className="dim">{head.isSample ? "sample" : ""}</td>
                            </tr>
                          </tbody>
                        </table>
                      ) : (
                        <div className="eyes-empty">
                          <span>Nothing queued</span>
                          <button type="button" className="btn primary" onClick={openQueue}>
                            <ClipboardPaste size={14} /> Paste values
                          </button>
                        </div>
                      )}
                    </div>

                    <div className="field">
                      <label className="lbl" htmlFor="remark">
                        <Tag size={14} aria-hidden="true" /> Remark
                        <span className="meta">PROMPT 2</span>
                      </label>
                      <div className="inp">
                        <input
                          id="remark"
                          value={remark}
                          maxLength={150}
                          autoComplete="off"
                          placeholder="e.g. Photochromic"
                          onChange={(e) => { lastEdit.current = Date.now(); setRemark(e.target.value); }}
                          onBlur={() => {
                            if (remark.trim() && remark.trim() !== wsRef.current.settings.remark) updateSettings({ remark: remark.trim() });
                          }}
                          onKeyDown={settleOnEnter}
                        />
                        {remark.trim() && !presets.includes(remark.trim()) && (
                          <button type="button" className="in-btn" onClick={() => pinPreset()} title="Save as a preset button" aria-label="Save remark as preset">
                            <Plus size={15} />
                          </button>
                        )}
                      </div>
                      <div className="chips">
                        {presets.map((item) => (
                          <span key={item} className={`chip ${remark.trim() === item ? "active" : ""}`}>
                            <button
                              type="button"
                              className="chip-pick"
                              aria-pressed={remark.trim() === item}
                              onClick={() => {
                                setRemark(item);
                                updateSettings({ remark: item });
                              }}
                            >
                              {item}
                            </button>
                            {presets.length > 1 && (
                              <button
                                type="button"
                                className="chip-x"
                                onClick={() => updateSettings({ remarkPresets: presets.filter((preset) => preset !== item) })}
                                title="Remove preset"
                                aria-label={`Remove preset ${item}`}
                              >
                                <X size={12} />
                              </button>
                            )}
                          </span>
                        ))}
                        <button
                          type="button"
                          className="remark-add"
                          onClick={() => {
                            setNewRemark("");
                            setRemarkAdding(true);
                            window.setTimeout(() => newRemarkRef.current?.focus(), 30);
                          }}
                          aria-label="Add remark"
                          disabled={presets.length >= 30}
                        >
                          <Plus size={13} /> Add remark
                        </button>
                      </div>
                      {remarkAdding && (
                        <div className="remark-creator">
                          <input
                            ref={newRemarkRef}
                            value={newRemark}
                            onChange={(event) => setNewRemark(event.target.value)}
                            onKeyDown={(event) => {
                              if (event.key === "Enter") { event.preventDefault(); pinPreset(newRemark); }
                              if (event.key === "Escape") { event.preventDefault(); setRemarkAdding(false); setNewRemark(""); }
                            }}
                            maxLength={150}
                            placeholder="Type a new remark"
                            aria-label="New remark"
                            autoComplete="off"
                          />
                          <button type="button" className="mini remark-save" onClick={() => pinPreset(newRemark)} disabled={!newRemark.trim()}><Check size={13} /> Save</button>
                          <button type="button" className="in-btn" onClick={() => { setRemarkAdding(false); setNewRemark(""); }} aria-label="Cancel adding remark" title="Cancel"><X size={14} /></button>
                        </div>
                      )}
                    </div>

                    <button type="submit" className="btn primary go" disabled={busy || (formMode === "batch" && !batchReady)}>
                      {busy ? <LoaderCircle size={16} className="spin" /> : formMode === "batch" ? <Users size={16} /> : <Zap size={16} />}
                      {formMode === "batch" ? (
                        <span>
                          Generate <span className="num">{detected.length || "0"}</span> {detected.length === 1 ? "prompt" : "prompts"}
                        </span>
                      ) : (
                        <span>
                          Generate <span className="num">#{invoice || "?"}</span>
                        </span>
                      )}
                      {formMode === "single" && <span className="kbd" aria-hidden="true">↵</span>}
                    </button>

                    {formMode === "single" ? (
                      <button
                        type="button"
                        role="switch"
                        aria-checked={autoCopy}
                        className="switch-row"
                        onClick={() => {
                          savePrefs({ autoCopy: !autoCopy });
                          setAutoCopy(!autoCopy);
                        }}
                      >
                        <span className="switch" aria-hidden="true" />
                        <span>Auto-copy prompt 1</span>
                      </button>
                    ) : (
                      <p className="hint">Name 1 uses the first eye values, name 2 the next, and so on.</p>
                    )}
                  </fieldset>
                </form>

                <section className="out" aria-label="Prompts">
                  {formMode === "single" ? (
                    <>
                      <div className="out-bar">
                        <div className="out-bar-main">
                        <div className={`status ${result ? "ready status-with-tags" : ""}`} role="status">
                          {result ? (
                            <>
                              <Check size={15} aria-hidden="true" />
                              <span className="invoice-tag-group">
                                <span className="num">#{result.invoiceNumber}</span>
                                <TagCapsules tags={result.tags ?? []} colors={tagColors} limit={2} editLabel={`Edit tags for invoice ${result.invoiceNumber}`}
                                  onEdit={canEdit && !busy ? () => setTagTarget({ kind: "record", id: result.id }) : undefined} />
                              </span>
                              {editingId === result.id ? (
                                <NameEditor
                                  id={result.id}
                                  value={editingName}
                                  onChange={setEditingName}
                                  onSave={() => void saveEditName(result.id)}
                                  onCancel={() => setEditingId(null)}
                                  compact
                                />
                              ) : (
                                <>
                                  <span className="status-name">{result.name}</span>
                                  <button
                                    type="button"
                                    className={`status-name-copy ${flash === `name-result-${result.id}` ? "is-copied" : ""}`}
                                    onClick={() => void copyName(result.name, `result-${result.id}`)}
                                    aria-label={`Copy name ${result.name}`}
                                    title="Copy name"
                                  >
                                    {flash === `name-result-${result.id}` ? <Check size={13} /> : <Copy size={13} />}
                                  </button>
                                  <button
                                    type="button"
                                    className="status-name-copy"
                                    onClick={() => startEditName(result)}
                                    disabled={!canEdit || busy}
                                    aria-label={`Edit name ${result.name}`}
                                    title="Edit name and rebuild prompts"
                                  >
                                    <Pencil size={13} />
                                  </button>

                                </>
                              )}
                            </>
                          ) : (
                            <span>Preview</span>
                          )}
                        </div>
                        {result && <WorkStatus item={result} onToggle={setWorkStatus} />}
                        </div>
                        {canUndo && (
                          <button type="button" className="btn" disabled={busy} onClick={() => void handleUndo()} title="Take back this generation: restores its eye values and invoice number">
                            <Undo2 size={15} /> Undo
                          </button>
                        )}
                      </div>

                      <div className={`out-cards ${result?.done ? "is-complete" : ""}`}>
                        <PromptCard
                          step={1}
                          title="Invoice"
                          tag="no P.D"
                          text={shown.promptOne}
                          ready={result !== null}
                          copied={isCopied("p1")}
                          next={nextCopy === "p1"}
                          onCopy={() => void copyPrompt("p1")}
                        />
                        <PromptCard
                          step={2}
                          title="Prescription"
                          tag="P.D + remark"
                          text={shown.promptTwo}
                          ready={result !== null}
                          copied={isCopied("p2")}
                          next={nextCopy === "p2"}
                          onCopy={() => void copyPrompt("p2")}
                        />
                      </div>
                    </>
                  ) : currentBatchRecords.length === 0 ? (
                    <div className="card empty-batch">
                      <Users size={22} aria-hidden="true" />
                      <strong>Batch</strong>
                      <p>Paste your names, one per line. Every name gets its own invoice number and the next eye values in the queue.</p>
                    </div>
                  ) : (
                    <>
                      <div className="out-bar">
                        <div className="status ready" role="status">
                          <Check size={15} aria-hidden="true" />
                          <span className="num">{currentBatchRecords.length} prompts</span>
                          <span className="status-name">{batchSpan}</span>
                        </div>
                        <div className="group">
                          <button type="button" className={`btn ${flash === "b-all-p1" ? "done" : ""}`} onClick={() => void copyAllBatch("p1")} title="Copy every prompt 1 in one go">
                            {flash === "b-all-p1" ? <Check size={14} /> : <Copy size={14} />} All 1
                          </button>
                          <button type="button" className={`btn ${flash === "b-all-p2" ? "done" : ""}`} onClick={() => void copyAllBatch("p2")} title="Copy every prompt 2 in one go">
                            {flash === "b-all-p2" ? <Check size={14} /> : <Copy size={14} />} All 2
                          </button>
                          <button type="button" className={`btn ${flash === "b-all-names" ? "done" : ""}`} onClick={() => void copyAllBatch("names")} title="Copy every buyer name in this batch">
                            {flash === "b-all-names" ? <Check size={14} /> : <Users size={14} />} All names
                          </button>
                        </div>
                      </div>
                      <section className="card batch-card" aria-label="Batch results">
                        <BatchActions scopeLabel="Select all in batch" scopeCount={scopeIds.length} scopeSelected={scopeSelected}
                          selectedCount={selectedRecords.length} saving={bulkSaving || tagSaving} canChange={canEdit && !busy} copied={flash?.startsWith("selected-") ? flash.slice(9) : null}
                          mode={selectionMode} batchCount={currentBatchRecords.length} batches={batches} selectedBatchId={currentBatch?.id ?? null} onBatchChange={chooseBatch} onModeChange={changeSelectionMode}
                          onScope={(checked) => { setSelectionMode("custom"); setSelectedIds((current) => setScopeSelection(current, scopeIds, checked)); }}
                          onClear={clearSelection} onCopy={(kind) => void copySelected(kind)} onCreateBatch={() => void createBatchFromSelection()}
                          onStatus={(patch) => updateRecords(selectedRecords.map((item) => item.id), patch, true)}
                          onTags={openBulkTagEditor}
                          onExport={exportSelected} onDelete={() => void deleteSelected()} />
                        <ul className="batch-list">
                          {currentBatchRecords.map((item, index) => {
                            const open = expanded === item.id;
                            return (
                              <li className={`batch-item ${item.done ? "is-complete" : ""} ${activeSelection.has(item.id) ? "is-selected" : ""}`} key={item.id}>
                                <div className="batch-line">
                                  <label className="bulk-row-label"><input type="checkbox" className="bulk-checkbox" checked={activeSelection.has(item.id)} disabled={busy}
                                    onChange={(event) => toggleSelection(item.id, event.target.checked)} aria-label={`Select invoice ${item.invoiceNumber}, ${item.name}`} /></label>
                                  <button
                                    type="button"
                                    className="batch-open"
                                    aria-expanded={open}
                                    aria-controls={`batch-prompts-${item.id}`}
                                    onClick={() => setExpanded(open ? null : item.id)}
                                    title="Show or hide both prompts"
                                  >
                                    {open ? <ChevronDown size={15} /> : <ChevronRight size={15} />}
                                    <span className="batch-no num">{index + 1}</span>
                                    <span className="batch-name">{item.name}</span>
                                  </button>
                                  <span className="invoice-tag-group batch-invoice-tags">
                                    <span className="mono dim">#{item.invoiceNumber}</span>
                                    <TagCapsules tags={item.tags ?? []} colors={tagColors} limit={2} editLabel={`Edit tags for invoice ${item.invoiceNumber}`}
                                      onEdit={canEdit && !busy ? () => setTagTarget({ kind: "record", id: item.id }) : undefined} />
                                  </span>

                                  <button
                                    type="button"
                                    className={`name-copy-btn batch-result-name-copy ${flash === `name-generated-${item.id}` ? "is-copied" : ""}`}
                                    onClick={() => void copyName(item.name, `generated-${item.id}`)}
                                    title={`Copy name ${item.name}`}
                                    aria-label={`Copy name ${item.name}`}
                                  >
                                    {flash === `name-generated-${item.id}` ? <Check size={13} /> : <Copy size={13} />}
                                  </button>
                                  <WorkStatus item={item} onToggle={setWorkStatus} />
                                  <span className="batch-actions">
                                    <button
                                      type="button"
                                      className={`mini ${flash === `b-p1-${item.id}` ? "done" : ""}`}
                                      onClick={() => void copyBatch(item, "p1")}
                                      title={`Copy prompt 1 for ${item.name}`}
                                      aria-label={`Copy prompt 1 for ${item.name}`}
                                    >
                                      {flash === `b-p1-${item.id}` ? <Check size={12} /> : <Copy size={12} />} 1
                                    </button>
                                    <button
                                      type="button"
                                      className={`mini ${flash === `b-p2-${item.id}` ? "done" : ""}`}
                                      onClick={() => void copyBatch(item, "p2")}
                                      title={`Copy prompt 2 for ${item.name}`}
                                      aria-label={`Copy prompt 2 for ${item.name}`}
                                    >
                                      {flash === `b-p2-${item.id}` ? <Check size={12} /> : <Copy size={12} />} 2
                                    </button>
                                  </span>
                                </div>

                                {open && (
                                  <div className="batch-prompts" id={`batch-prompts-${item.id}`}>
                                    <div>
                                      <span className="tag">Prompt 1 · no P.D</span>
                                      <pre className="batch-pre">{item.promptOne}</pre>
                                    </div>
                                    <div>
                                      <span className="tag">Prompt 2 · P.D + remark</span>
                                      <pre className="batch-pre">{item.promptTwo}</pre>
                                    </div>
                                  </div>
                                )}
                              </li>
                            );
                          })}
                        </ul>
                      </section>
                    </>
                  )}
                </section>
              </div>
            )}

            {tab === "queue" && (
              <div className="stack">
                <section className="card panel">
                  <div className="toolbar">
                    <div className="group">
                      <button type="button" className="btn" onClick={() => void pasteValues()}>
                        <ClipboardPaste size={15} /> Paste
                      </button>
                      {importText && (
                        <button type="button" className="btn" onClick={() => setImportText("")}>
                          <X size={15} /> Clear
                        </button>
                      )}
                    </div>
                    <div className="group">
                      <div className="seg" role="group" aria-label="How to add">
                        <button type="button" aria-pressed={importMode === "append"} onClick={() => setImportMode("append")}>Append</button>
                        <button type="button" aria-pressed={importMode === "replace"} onClick={() => setImportMode("replace")}>Replace</button>
                      </div>
                      <button
                        type="button"
                        className="btn primary"
                        disabled={busy || !canEdit || !parsed.items.length || parsed.errors.length > 0}
                        onClick={() => void handleImport()}
                      >
                        <Plus size={15} /> Add <span className="num">{parsed.items.length || ""}</span> {parsed.items.length === 1 ? "set" : "sets"}
                      </button>
                    </div>
                  </div>
                  <textarea
                    ref={importRef}
                    className="bulk"
                    value={importText}
                    onChange={(e) => { lastEdit.current = Date.now(); setImportText(e.target.value); }}
                    spellCheck={false}
                    aria-label="Eye values to add"
                    placeholder={"R/E    -0.75    +0.25    115\nL/E    -1.00    +0.50    110\nP.D    62.5\n\nR/E    -1.25    -0.50    180\nL/E    -1.50    -0.25    170\nP.D    63"}
                  />
                  <p className={`parse ${parseState}`} role="status">
                    {parseState === ""
                      ? "Paste one or hundreds of R/E, L/E, P.D sets."
                      : parseState === "err"
                        ? `${parsed.errors[0]}${parsed.errors.length > 1 ? ` (+${parsed.errors.length - 1} more)` : ""}`
                        : `${parsed.items.length} ${parsed.items.length === 1 ? "set" : "sets"} ready`}
                  </p>
                </section>

                <section className="card">
                  <header className="card-head">
                    <span className="card-title">
                      <Layers3 size={15} aria-hidden="true" /> Queued <span className="count">{queue.length}</span>
                    </span>
                    {queue.length > 0 && (
                      <button type="button" className="btn" disabled={busy || !canEdit} onClick={() => void removeQueue()}>
                        <Trash2 size={14} /> Clear all
                      </button>
                    )}
                  </header>
                  <div className="table-wrap">
                    <table className="table">
                      <thead>
                        <tr>
                          <th scope="col">#</th>
                          <th scope="col">R/E · SPH / CYL / AXIS</th>
                          <th scope="col">L/E · SPH / CYL / AXIS</th>
                          <th scope="col">P.D</th>
                          <th scope="col"><span className="sr-only">Remove</span></th>
                        </tr>
                      </thead>
                      <tbody>
                        {queue.length === 0 ? (
                          <tr><td colSpan={5} className="empty">Queue is empty.</td></tr>
                        ) : (
                          queue.slice(0, QUEUE_PAGE).map((item, index) => (
                            <tr key={item.id}>
                              <td className="mono">
                                {index + 1}
                                {index === 0 && <span className="next">NEXT</span>}
                              </td>
                              <td className="mono">{item.prescription.right.sph} / {item.prescription.right.cyl} / {item.prescription.right.axis}</td>
                              <td className="mono">{item.prescription.left.sph} / {item.prescription.left.cyl} / {item.prescription.left.axis}</td>
                              <td className="mono">{item.prescription.pd}</td>
                              <td>
                                <div className="row-actions">
                                  <button type="button" className="icon-btn danger" disabled={busy || !canEdit} onClick={() => void removeQueue(item.id)} title="Remove" aria-label={`Remove queued set ${index + 1}`}>
                                    <Trash2 size={14} />
                                  </button>
                                </div>
                              </td>
                            </tr>
                          ))
                        )}
                        {queue.length > QUEUE_PAGE && (
                          <tr><td colSpan={5} className="empty">+ {queue.length - QUEUE_PAGE} more, used in order</td></tr>
                        )}
                      </tbody>
                    </table>
                  </div>
                </section>
              </div>
            )}

            {tab === "history" && (
              <section className="card history-card">
                <header className="card-head history-head">
                  <div className="inp search" role="search">
                    <Search size={15} aria-hidden="true" className="dim" />
                    <input
                      ref={searchRef}
                      type="search"
                      value={search}
                      onChange={(e) => changeSearch(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === "Escape") {
                          e.preventDefault();
                          if (search) changeSearch("");
                          else e.currentTarget.blur();
                        }
                      }}
                      placeholder="Search name, note, #invoice, date…"
                      aria-label="Search history"
                      autoComplete="off"
                      spellCheck={false}
                      enterKeyHint="search"
                    />
                    {search ? (
                      <button type="button" className="in-btn" onClick={() => { changeSearch(""); searchRef.current?.focus(); }} aria-label="Clear search" title="Clear (Esc)">
                        <X size={14} />
                      </button>
                    ) : (
                      <kbd className="search-kbd" aria-hidden="true">/</kbd>
                    )}
                    <button
                      type="button"
                      className={`in-btn ${searchTips ? "is-on" : ""}`}
                      onClick={() => setSearchTips((open) => !open)}
                      aria-expanded={searchTips}
                      aria-controls="search-tips"
                      title="Search tips"
                      aria-label="Search tips"
                    >
                      <Info size={14} />
                    </button>
                  </div>
                  <div className="search-meta">
                    <HistoryDateFilter value={dateRange} onChange={(next) => { setDateRange(next); setHistoryShown(HISTORY_PAGE); }} />
                    {(tagLabels.length > 0 || tagFilter) && <select className={`tag-filter${tagFilter ? " is-active" : ""}`} aria-label="Filter by tag" value={tagFilter}
                      onChange={(event) => { setTagFilter(event.target.value); setHistoryShown(HISTORY_PAGE); }}>
                      <option value="">All tags</option><option value="untagged">Untagged</option>
                      {tagLabels.map((tag) => <option key={tagKey(tag)} value={`tag:${tagKey(tag)}`}>{tag}</option>)}
                    </select>}
                    <span className="result-count" aria-live="polite">
                      {filtersActive ? (
                        <><span className="num">{filteredHistory.length}</span> of <span className="num">{historyForSearch.length}</span></>
                      ) : (
                        <><span className="num">{searchResult.total}</span> {searchResult.total === 1 ? "record" : "records"}</>
                      )}
                    </span>
                    {history.length > 0 && (
                      <button type="button" className="btn" disabled={busy || !canEdit} onClick={() => void removeHistory()}>
                        <Trash2 size={14} /> Clear all
                      </button>
                    )}
                  </div>
                </header>

                {searchTips && (
                  <div className="search-tips" id="search-tips">
                    <span className="tips-label">Try</span>
                    {SEARCH_TIPS.map((tip) => (
                      <button
                        type="button"
                        key={tip.example}
                        className="tip-chip"
                        onClick={() => { changeSearch(tip.example); searchRef.current?.focus(); }}
                        title={`Search ${tip.label}`}
                      >
                        <code>{tip.example}</code>
                        <span>{tip.label}</span>
                      </button>
                    ))}
                    <span className="tips-note">Combine anything — all parts must match. Typos are forgiven when nothing matches exactly.</span>
                  </div>
                )}

                <div className="filter-row" role="group" aria-label="Filter by status">
                  {STATUS_FILTERS.map((filter) => (
                    <button
                      type="button"
                      key={filter.key}
                      className="filter-chip"
                      aria-pressed={statusFilter === filter.key}
                      onClick={() => changeStatusFilter(filter.key)}
                    >
                      <span>{filter.label}</span>
                      <span className="filter-count num">{searchResult.counts[filter.key]}</span>
                    </button>
                  ))}
                  {searchResult.fuzzy && (
                    <span className="fuzzy-note" role="status">Showing close matches</span>
                  )}
                </div>

                <BatchActions scopeLabel="Select all matching" scopeCount={scopeIds.length} scopeSelected={scopeSelected}
                  selectedCount={selectedRecords.length} saving={bulkSaving || tagSaving} canChange={canEdit && !busy} copied={flash?.startsWith("selected-") ? flash.slice(9) : null}
                  mode={selectionMode} batchCount={currentBatchRecords.length} batches={batches} selectedBatchId={currentBatch?.id ?? null} onBatchChange={chooseBatch} onModeChange={changeSelectionMode}
                  onScope={(checked) => { setSelectionMode("custom"); setSelectedIds((current) => setScopeSelection(current, scopeIds, checked)); }}
                  onClear={clearSelection} onCopy={(kind) => void copySelected(kind)} onCreateBatch={() => void createBatchFromSelection()}
                  onStatus={(patch) => updateRecords(selectedRecords.map((item) => item.id), patch, true)}
                  onTags={openBulkTagEditor}
                  onExport={exportSelected} onDelete={() => void deleteSelected()} />
                <div className="table-wrap">
                  <table className="table">
                    <thead>
                      <tr>
                        <th scope="col" className="bulk-select-cell"><span className="sr-only">Select</span></th>
                        <th scope="col">Invoice</th>
                        <th scope="col">Buyer</th>
                        <th scope="col">Invoice date</th>
                        <th scope="col">Remark</th>
                        <th scope="col">Status</th>
                        <th scope="col"><span className="sr-only">Actions</span></th>
                      </tr>
                    </thead>
                    <tbody>
                      {filteredHistory.length === 0 ? (
                        <tr>
                          <td colSpan={7} className="empty">
                            {history.length === 0 ? (
                              "Nothing generated yet."
                            ) : selectionMode === "batch" && !currentBatch ? (
                              <div className="empty-search"><Users size={20} aria-hidden="true" /><strong>{batches.length ? "Choose another saved batch" : "No saved batches found"}</strong><span>{batches.length ? "This batch was removed or no longer has any records." : "Choose Custom, select older records and save them as a batch."}</span></div>
                            ) : (
                              <div className="empty-search">
                                <Search size={20} aria-hidden="true" />
                                <strong>No matches{search.trim() ? <> for “{search.trim()}”</> : null}</strong>
                                <span>{dateRange.from || dateRange.to || tagFilter ? "Try another tag or date, or clear the filters." : "Try fewer words, part of a name, or an invoice number."}</span>
                                <button type="button" className="btn" onClick={clearSearch}>
                                  <X size={14} /> Clear search &amp; filters
                                </button>
                              </div>
                            )}
                          </td>
                        </tr>
                      ) : (
                        filteredHistory.slice(0, historyShown).map(({ item, name: nameRanges, remark: remarkRanges, note: noteRanges, invoice: invoiceRanges, dateHit }) => (
                          <Fragment key={item.id}>
                          <tr className={`history-row ${item.done ? "is-complete" : ""} ${activeSelection.has(item.id) ? "is-selected" : ""}`} data-invoice={item.invoiceNumber}>
                            <td className="bulk-select-cell"><label className="bulk-row-label"><input type="checkbox" className="bulk-checkbox" checked={activeSelection.has(item.id)}
                              disabled={busy} onChange={(event) => toggleSelection(item.id, event.target.checked)} aria-label={`Select invoice ${item.invoiceNumber}, ${item.name}`} /></label></td>
                            <td className="mono strong">
                              <span className="invoice-tag-group">
                                <span className="invoice-id">#<Highlight text={String(item.invoiceNumber)} ranges={invoiceRanges} /></span>
                                <TagCapsules tags={item.tags ?? []} colors={tagColors} limit={2} editLabel={`Edit tags for invoice ${item.invoiceNumber}`}
                                  onEdit={canEdit && !busy ? () => setTagTarget({ kind: "record", id: item.id }) : undefined} />
                              </span>
                              <AddedDate item={item} open={activityId === item.id} toggle={() => setActivityId((id) => id === item.id ? null : item.id)} />
                            </td>
                            <td className="strong">
                              {editingId === item.id ? (
                                <NameEditor
                                  id={item.id}
                                  value={editingName}
                                  onChange={setEditingName}
                                  onSave={() => void saveEditName(item.id)}
                                  onCancel={() => setEditingId(null)}
                                />
                              ) : (
                                <span className="history-name">
                                  <span><Highlight text={item.name} ranges={nameRanges} /></span>
                                  {item.batchId && <button type="button" className="history-batch-tag" title="Show this saved batch" aria-label={`Show batch for invoice ${item.invoiceNumber}`} onClick={() => chooseBatch(item.batchId!)}>Batch</button>}
                                  <button
                                    type="button"
                                    className={`name-copy-btn history-name-copy ${flash === `name-history-${item.id}` ? "is-copied" : ""}`}
                                    onClick={() => void copyName(item.name, `history-${item.id}`)}
                                    title={`Copy name ${item.name}`}
                                    aria-label={`Copy name ${item.name}`}
                                  >
                                    {flash === `name-history-${item.id}` ? <Check size={13} /> : <Copy size={13} />}
                                  </button>
                                  <button
                                    type="button"
                                    className="name-copy-btn history-name-edit"
                                    onClick={() => startEditName(item)}
                                    disabled={!canEdit || busy}
                                    title="Edit name and rebuild prompts"
                                    aria-label={`Edit name ${item.name}`}
                                  >
                                    <Pencil size={12} />
                                  </button>
                                </span>
                              )}
                               {item.note && (
                                 <div className="history-note-preview" title={item.note}>
                                   <StickyNote size={11} aria-hidden="true" />
                                   <span><Highlight text={item.note} ranges={noteRanges} /></span>
                                 </div>
                               )}

                             </td>
                            <td className="mono">{dateHit ? <mark className="hl">{formatDates(item.date).invoice}</mark> : formatDates(item.date).invoice}</td>
                            <td><Highlight text={item.remark} ranges={remarkRanges} /></td>
                            <td><WorkStatus item={item} onToggle={setWorkStatus} /></td>
                            <td>
                              <div className="row-actions">
                                <button
                                  type="button"
                                  className={`icon-btn history-note-toggle ${item.note ? "has-note" : ""}`}
                                  aria-label={`${item.note ? "Edit" : "Add"} note for invoice ${item.invoiceNumber}`}
                                  title={item.note ? "View / edit note" : "Add a note"}
                                  aria-expanded={openNoteId === item.id}
                                  aria-controls={`note-${item.id}`}
                                  onClick={() => toggleNote(item)}
                                >
                                  <StickyNote size={14} />
                                  {item.note && <span className="note-indicator" />}
                                </button>
                                <button type="button" className={`mini ${flash === `p1-${item.id}` ? "done" : ""}`} onClick={() => void copyFromHistory(item, "p1")} title="Copy prompt 1" aria-label={`Copy prompt 1 of invoice ${item.invoiceNumber}`}>
                                  {flash === `p1-${item.id}` ? <Check size={12} /> : <Copy size={12} />} 1
                                </button>
                                <button type="button" className={`mini ${flash === `p2-${item.id}` ? "done" : ""}`} onClick={() => void copyFromHistory(item, "p2")} title="Copy prompt 2" aria-label={`Copy prompt 2 of invoice ${item.invoiceNumber}`}>
                                  {flash === `p2-${item.id}` ? <Check size={12} /> : <Copy size={12} />} 2
                                </button>
                                <button
                                  type="button"
                                  className="icon-btn"
                                  onClick={() => {
                                    setResult(item);
                                    setCopied(NO_COPIES);
                                    setFormMode("single");
                                    setTab("generate");
                                  }}
                                  title="Show prompts"
                                  aria-label={`Show prompts of invoice ${item.invoiceNumber}`}
                                >
                                  <ArrowUpRight size={14} />
                                </button>
                                <button type="button" className="icon-btn danger" disabled={busy || !canEdit} onClick={() => void removeHistory(item.id)} title="Delete" aria-label={`Delete invoice ${item.invoiceNumber} from history`}>
                                  <Trash2 size={14} />
                                </button>
                              </div>
                            </td>
                          </tr>
                          {activityId === item.id && <tr className={`history-activity-row ${item.done ? "is-complete" : ""}`}>
                            <td colSpan={7}><InvoiceActivity item={item} close={() => setActivityId(null)} /></td>
                          </tr>}
                          {openNoteId === item.id && (
                            <tr className={`history-note-row ${item.done ? "is-complete" : ""}`} id={`note-${item.id}`}>
                              <td colSpan={7}>
                                <div className="inline-note">
                                  <div className="inline-note-top">
                                    <span className="inline-note-title"><StickyNote size={14} /> Note for <strong className="num">#{item.invoiceNumber}</strong></span>
                                    <span className={`inline-note-state ${noteState}`} aria-live="polite">
                                      {noteState === "saving" ? "Saving…" : noteState === "saved" ? "Saved" : noteState === "error" ? "Not saved — try again" : "Autosaves as you type"}
                                    </span>
                                    <button type="button" className="in-btn" aria-label="Close note" title="Close note" onClick={() => toggleNote(item)}><X size={14} /></button>
                                  </div>
                                  <textarea
                                    className="inline-note-input"
                                    value={noteDraft}
                                    maxLength={800}
                                    placeholder="Add a note about this work…"
                                    aria-label={`Note for invoice ${item.invoiceNumber}`}
                                    disabled={!canEdit}
                                    onChange={(event) => editNote(item.id, event.target.value)}
                                    onBlur={() => {
                                      if (noteTimerRef.current) window.clearTimeout(noteTimerRef.current);
                                      saveNote(item.id, noteDraftRef.current);
                                    }}
                                    onKeyDown={(event) => {
                                      if (event.key === "Enter" && (event.ctrlKey || event.metaKey)) {
                                        event.preventDefault();
                                        if (noteTimerRef.current) window.clearTimeout(noteTimerRef.current);
                                        saveNote(item.id, noteDraftRef.current);
                                        event.currentTarget.blur();
                                      }
                                    }}
                                  />
                                  <div className="inline-note-bottom">
                                    <span className="num">{noteDraft.length}/800</span>
                                    {noteState === "error" && <button type="button" className="mini" onClick={() => saveNote(item.id, noteDraftRef.current)}>Retry save</button>}
                                  </div>
                                </div>
                              </td>
                            </tr>
                          )}

                          </Fragment>
                        ))
                      )}
                    </tbody>
                  </table>
                </div>
                {filteredHistory.length > historyShown && (
                  <div className="more">
                    <button type="button" className="btn" onClick={() => setHistoryShown((shownCount) => shownCount + HISTORY_PAGE)}>
                      Show more (<span className="num">{filteredHistory.length - historyShown}</span>)
                    </button>
                  </div>
                )}
              </section>
            )}
          </>
        )}
      </main>

      {tagTarget && <TagEditor
        title={tagTarget.kind === "bulk" ? `Edit tags on ${tagTarget.ids.length} ${tagTarget.ids.length === 1 ? "invoice" : "invoices"}` :
          tagTarget.kind === "record" ? `Tags for invoice #${editTagRecord?.invoiceNumber ?? "—"}` :
          tagTarget.kind === "buyer" ? `Tags for ${tagTarget.name}` : tagTarget.mode === "batch" ? "Shared batch tags" : "Tags for this buyer"}
        description={tagTarget.kind === "bulk" ? "Add or remove labels without replacing the other tags." :
          tagTarget.kind === "record" ? "Changes update the saved invoice, not its prompts." :
          tagTarget.kind === "buyer" ? "These labels are in addition to the shared batch tags." :
          tagTarget.mode === "batch" ? "Apply these tags to every name in the batch." : "Apply tags when you generate this invoice."}
        tags={tagTarget.kind === "form" ? tagDraft[tagTarget.mode] : tagTarget.kind === "buyer" ? tagDraft.buyers.find((entry) => entry.name === tagTarget.name)?.tags ?? [] : editTagRecord?.tags ?? []}
        inherited={tagTarget.kind === "buyer" ? tagDraft.batch : undefined}
        library={tagLibrary} suggestions={tagLabels} removable={removableTags} bulk={tagTarget.kind === "bulk"}
        submitLabel={tagTarget.kind === "form" || tagTarget.kind === "buyer" ? "Use tags" : "Save tags"}
        onClose={() => setTagTarget(null)} onSave={saveTagChoice} />}
      <SyncPanel open={syncOpen} onClose={() => setSyncOpen(false)} connected={mode === "db"} storage={storageKind} revision={revision} hasLocalData={localHasData} onConnect={connectShared} onImport={importDeviceData} onCopy={async (text) => { try { await copyToClipboard(text); notify("Shared link copied"); } catch { notify("Copy failed. Select and copy the link manually.", true); } }} />
      {toast && (
        <div className={`toast ${toast.isError ? "error" : ""}`} role={toast.isError ? "alert" : "status"}>
          <span>{toast.message}</span>
          <button type="button" onClick={() => setToast(null)} aria-label="Dismiss">
            <X size={14} />
          </button>
        </div>
      )}
    </div>
  );
}
