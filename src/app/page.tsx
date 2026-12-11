"use client";

import { Fragment, useCallback, useDeferredValue, useEffect, useMemo, useRef, useState } from "react";
import type { ChangeEvent, FormEvent, KeyboardEvent, PointerEvent as ReactPointerEvent, ReactNode } from "react";
import {
  Archive, ArchiveRestore, ArrowUpRight, Banknote, CalendarDays, Check, CheckCircle2, ChevronDown, ChevronRight, Circle, ClipboardPaste, Clock3, Cloud, Copy, Database,
  Download, HardDrive, Hash, Info, Keyboard, Layers3, LoaderCircle, MoreHorizontal, Plus, RefreshCw,
  Pencil, Search, Sparkles, StickyNote, Tag, Trash2, Undo2, Upload, User, Users, X, Zap,
} from "lucide-react";
import {
  buildPrompts, detectNames, formatDates, isValidDate, MAX_BATCH, normalizeName, parsePrescriptions,
  SAMPLE_PRESCRIPTION, type Prescription,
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
import { BatchActions, type HistoryView } from "@/components/batch-actions";
import { ActionMenu, type MenuItem } from "@/components/action-menu";
import { ViewTabs } from "@/components/view-tabs";
import { EyeEditor } from "@/components/eye-editor";
import { QuickDialog } from "@/components/quick-dialog";
import { ShortcutGuide } from "@/components/shortcut-guide";
import { InstallBanner, InstallButton, InstallDialog } from "@/components/install-app";
import { installState } from "@/lib/pwa";
import {
  applyEyeUpdates, EYE_FIELD_LABELS, invalidEyeFields, readPrescription, samePrescription, setEyeField,
  type EyeField, type EyeReceipt, type EyeUpdate,
} from "@/lib/eye-values";
import { selectRange, selectedCsv, selectedInViewOrder, selectedText, setScopeSelection, type CopySelection } from "@/lib/batch-management";
import { assignBatch, collectBatches, type BatchGroup } from "@/lib/batch-groups";
import {
  collectGenerationGroups, generationGroupId, groupHistoryByTag, groupHistoryHits, globalTagRows, historyGroupRows,
  takeGlobalTagPage, takeHistoryGroupPage, type HistoryDisplayRow, type WithinBatchOrder,
} from "@/lib/history-groups";
import { HistoryGroupHeading, HistoryTagBatchHeading, HistoryTagHeading } from "@/components/history-group-heading";
import { RecordStackLanding } from "@/components/record-stack-landing";
import { AddedDate, InvoiceActivity } from "@/components/invoice-activity";
import { HistoryDateFilter } from "@/components/history-date-filter";
import { ALL_HISTORY_DATES, type HistoryDateRange } from "@/lib/history-dates";
import { applyRecordUpdate, renameRecord, updateRecordDate, type RecordReceipt } from "@/lib/record-activity";
import {
  applyTagUpdates, canonicalTags, EMPTY_TAG_DRAFT, extendTagLibrary, MAX_RECORDS_PER_TAG_UPDATE,
  tagKey, tagsForBuyer, tagSuggestions, type TagDraft, type TagReceipt, type TagUpdate,
} from "@/lib/tags";
import { TagCapsules, TagEditor, type TagEditorResult } from "@/components/tags";
import "@/components/history-dates.css";
import "./history-list.css";
import { searchHistory, type Range, type StatusFilter } from "@/lib/search";
import { keyFromLink, saveWorkspaceKey, workspaceKey } from "@/lib/sync-client";
import { applyGenerationReceipt, canApplyGenerationReceipt, type GenerationApiResult } from "@/lib/generation";
import { cacheDrafts, loadCachedDrafts, MAX_SHARED_IMPORT_DRAFT, sharedDraftPatch } from "@/lib/drafts";
import { POLL_FAILURE_LIMIT, reconnectDelay, withBackoff } from "@/lib/retry";

type Tab = "generate" | "queue" | "history";
type Mode = "loading" | "local" | "db" | "offline";
type FormMode = "single" | "batch";
type TagTarget = { kind: "form"; mode: FormMode } | { kind: "buyer"; name: string } | { kind: "record"; id: number } | { kind: "bulk"; ids: number[] };
type ToastAction = { label: string; run: () => void };
type Toast = { id: number; message: string; isError: boolean; action?: ToastAction };
type CopyState = { id: number | null; p1: boolean; p2: boolean };
type RecordPatch = { done?: boolean; paid?: boolean; aiGenerated?: boolean; archived?: boolean; note?: string; name?: string; date?: string };
type SelectionScope = "history" | "batch";
type DragGesture = {
  pointerId: number;
  scope: SelectionScope;
  container: HTMLElement;
  viewIds: number[];
  startId: number;
  base: Set<number>;
  additive: boolean;
  startX: number;
  startY: number;
  lastX: number;
  lastY: number;
  lastId: number;
  moved: boolean;
  frame: number | null;
};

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

function RecordEditor({ id, name, date, onNameChange, onDateChange, onSave, onCancel, compact = false }: {
  id: number;
  name: string;
  date: string;
  onNameChange: (value: string) => void;
  onDateChange: (value: string) => void;
  onSave: () => void;
  onCancel: () => void;
  compact?: boolean;
}) {
  return (
    <span className={`name-editor ${compact ? "compact" : ""}`}>
      <span className="inp name-editor-input">
        <input
          id={`name-edit-${id}`}
          value={name}
          maxLength={200}
          autoComplete="off"
          spellCheck={false}
          aria-label="Edit buyer name"
          placeholder="BUYER NAME"
          onChange={(event) => onNameChange(event.target.value.toUpperCase())}
          onKeyDown={(event) => {
            if (event.key === "Enter") { event.preventDefault(); onSave(); }
            if (event.key === "Escape") { event.preventDefault(); onCancel(); }
          }}
        />
      </span>
      <span className="inp name-editor-date">
        <input
          id={`date-edit-${id}`}
          type="date"
          value={date}
          aria-label="Edit prompt date"
          onChange={(event) => onDateChange(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter") { event.preventDefault(); onSave(); }
            if (event.key === "Escape") { event.preventDefault(); onCancel(); }
          }}
        />
      </span>
      <span className="name-editor-actions">
        <button type="button" className="in-btn name-editor-save" onClick={onSave} title="Save changes and rebuild prompts" aria-label="Save changes">
          <Check size={14} />
        </button>
        <button type="button" className="in-btn" onClick={onCancel} title="Cancel" aria-label="Cancel editing">
          <X size={14} />
        </button>
      </span>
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
  { example: "ai used", label: "AI prompt used" },
  { example: "not done", label: "pending work" },
  { example: '"md aman"', label: "exact phrase" },
  { example: "-khan", label: "exclude" },
];

function WorkStatus({ item, onToggle }: { item: Generation; onToggle: (id: number, field: "done" | "paid" | "aiGenerated") => void }) {
  const done = item.done === true;
  const paid = item.paid === true;
  // Displayed AI-used = direct flag OR Done (Done shows it while it lasts, without storing it).
  const aiShown = done || item.aiGenerated === true;
  return (
    <span className="work-status">
      <button
        type="button"
        className={`state-chip ai-state ${aiShown ? "is-ai-generated" : ""}`}
        aria-pressed={aiShown}
        disabled={done}
        onClick={() => onToggle(item.id, "aiGenerated")}
        title={done ? "AI prompt used — shown while Done, not stored by Done" : item.aiGenerated === true ? "AI prompt used. Click to clear" : "Mark prompt as used in AI — stays after Done is reopened"}
        aria-label={done ? `Prompt for invoice ${item.invoiceNumber} is used in AI while Done` : item.aiGenerated === true ? `Clear AI prompt used for invoice ${item.invoiceNumber}` : `Mark prompt for invoice ${item.invoiceNumber} as used in AI`}
      >
        <Sparkles size={13} aria-hidden="true" />
        <span>AI</span>
      </button>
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
  const [tab, setTab] = useState<Tab>("history");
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
  // Records selection & view are completely separate from Generator's batch results,
  // and nothing is ever auto-selected without the user checking a box.
  const [selectedIds, setSelectedIds] = useState<Set<number>>(() => new Set());
  const [batchSelectedIds, setBatchSelectedIds] = useState<Set<number>>(() => new Set());
  const [dragSelecting, setDragSelecting] = useState<SelectionScope | null>(null);
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  const [installOpen, setInstallOpen] = useState(false);
  const selectionAnchorRef = useRef<Record<SelectionScope, number | null>>({ history: null, batch: null });
  const checkboxClickRef = useRef<{ id: number; scope: SelectionScope; shift: boolean } | null>(null);
  const dragRef = useRef<DragGesture | null>(null);
  const [historyView, setHistoryView] = useState<HistoryView>("all");
  const [withinBatchOrder, setWithinBatchOrder] = useState<WithinBatchOrder>("generation");
  const [focusedHistoryGroupId, setFocusedHistoryGroupId] = useState<string | null>(null);
  const [generatedBatchId, setGeneratedBatchId] = useState<string | null>(null);
  const [bulkSaving, setBulkSaving] = useState(false);
  const [statusFilter, setStatusFilter] = useState<StatusFilter>("all");
  const [searchTips, setSearchTips] = useState(false);
  const [dateRange, setDateRange] = useState<HistoryDateRange>(ALL_HISTORY_DATES);
  const [activityId, setActivityId] = useState<number | null>(null);
  const [openNoteId, setOpenNoteId] = useState<number | null>(null);
  const [editingId, setEditingId] = useState<number | null>(null);
  const [editingName, setEditingName] = useState("");
  const [editingDate, setEditingDate] = useState("");
  const [bulkDateTarget, setBulkDateTarget] = useState<number[] | null>(null);
  const [bulkDateValue, setBulkDateValue] = useState("");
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
  // Eye values stay hidden until "Edit eye values" is on; edits overlay the queue until their autosave lands.
  const [eyeEdit, setEyeEdit] = useState(false);
  const [eyeDrafts, setEyeDrafts] = useState<Record<number, Prescription>>({});
  const [eyeState, setEyeState] = useState<"idle" | "saving" | "saved" | "error">("idle");
  const [previewNext, setPreviewNext] = useState(false);
  // The Generator window on the Records tab, and the invoice it produced last.
  const [quickOpen, setQuickOpen] = useState(false);
  const [quickDone, setQuickDone] = useState<number | null>(null);
  const eyeDraftsRef = useRef<Record<number, Prescription>>({});
  const eyeTimerRef = useRef<number | null>(null);
  const quickRef = useRef(false);
  const revisionRef = useRef(0);
  const pendingCount = useRef(0);
  const lastEdit = useRef(0);
  const generationRequest = useRef<string | null>(null);
  const groupingRequest = useRef<{ ids: string; requestId: string } | null>(null);
  const syncFailures = useRef(0);
  const pollInFlight = useRef(false);

  const wsRef = useRef(ws);
  const modeRef = useRef<Mode>("loading");
  const pendingPatch = useRef<Promise<void>>(Promise.resolve());
  // Typed drafts are deliberately not on the critical write chain used by Generate.
  const pendingDrafts = useRef<Promise<void>>(Promise.resolve());
  const connectTask = useRef<Promise<void> | null>(null);
  const importTextRef = useRef("");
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
  const bulkMessageRef = useRef<{ message: string; action?: ToastAction } | undefined>(undefined);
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
  const canUndo = canEdit && formMode === "single" && result !== null && !result.archived && history.find((item) => !item.archived)?.id === result.id;
  const parsed = useMemo(() => parsePrescriptions(importText), [importText]);

  // Names are found as they are typed, so the count and the queue warning are always live.
  const detected = useMemo(() => detectNames(batchText), [batchText]);
  const batchShort = detected.length > queue.length;
  const batchReady = detected.length > 0 && !batchShort;

  // The next set as it will be used: what is being typed wins over what is stored.
  const headEyes = head ? eyeDrafts[head.id] ?? head.prescription : SAMPLE_PRESCRIPTION;
  // Sets listed in the editor: the next one, or one for every detected name in a batch.
  const eyeSets = eyeEdit ? queue.slice(0, formMode === "batch" ? Math.max(1, detected.length) : 1) : [];
  const preview = useMemo(
    () =>
      buildPrompts({
        name: normalizeName(name) || "BUYER NAME",
        date,
        invoiceNumber: Number(invoice) || settings.nextInvoice,
        remark: remark.trim() || "remark",
        prescription: headEyes,
      }),
    [name, date, invoice, remark, settings.nextInvoice, headEyes],
  );
  // While the next eye values are being edited, the cards show the live preview instead of the last result.
  const shownResult = previewNext ? null : result;
  const shown = shownResult ?? preview;
  const quickResult = quickDone !== null && result?.id === quickDone ? result : null;
  // Copy progress is tracked only for prompts generated or copied in this session.
  const tracked = shownResult !== null && copied.id === shownResult.id;
  const isCopied = (which: "p1" | "p2") => tracked && copied[which];
  const nextCopy = !tracked ? null : !copied.p1 ? "p1" : !copied.p2 ? "p2" : null;

  // Archived records remain in the workspace and backups, but not in active History/batches.
  const activeHistory = useMemo(() => history.filter((item) => !item.archived), [history]);
  const archivedHistory = useMemo(() => history.filter((item) => item.archived), [history]);
  const savedBatches = useMemo(() => collectBatches(activeHistory), [activeHistory]);
  const batches = useMemo(() => {
    const available = batchResults.filter((item) => !item.archived);
    const id = available[0]?.batchId;
    if (!id || savedBatches.some((group) => group.id === id)) return savedBatches;
    // Show a just-generated batch while its shared snapshot is being fetched.
    const pending: BatchGroup = { id, createdAt: available[0].batchCreatedAt || available[0].createdAt, records: available, recovered: false };
    return [pending, ...savedBatches];
  }, [savedBatches, batchResults]);
  // Generator keeps its latest result panel; Records always groups the entire active workspace.
  const generatedBatch = useMemo(() => generatedBatchId ? batches.find((group) => group.id === generatedBatchId) ?? null : null, [batches, generatedBatchId]);
  const currentBatchRecords = useMemo(() => generatedBatch?.records ?? [], [generatedBatch]);
  const generationGroups = useMemo(() => collectGenerationGroups(activeHistory), [activeHistory]);
  const tagStackSummaries = useMemo(() => tagLabels
    .map((tag) => ({ tag, count: activeHistory.filter((item) => item.tags?.some((entry) => tagKey(entry) === tagKey(tag))).length }))
    .filter((entry) => entry.count > 0)
    .sort((a, b) => b.count - a.count || a.tag.localeCompare(b.tag)), [tagLabels, activeHistory]);

  useEffect(() => {
    // If another device archives/restores an invoice, do not leave an invisible row selected.
    const visible = new Set((historyView === "archive" ? archivedHistory : activeHistory).map((item) => item.id));
    const inBatch = new Set(currentBatchRecords.map((item) => item.id));
    const keep = (current: Set<number>, allowed: Set<number>) => {
      if (![...current].some((id) => !allowed.has(id))) return current;
      return new Set([...current].filter((id) => allowed.has(id)));
    };
    setSelectedIds((current) => keep(current, visible));
    setBatchSelectedIds((current) => keep(current, inBatch));
  }, [activeHistory, archivedHistory, currentBatchRecords, historyView]);

  // Record stack is a layout, not a filter: counts and search cover the same records as All records.
  const historyForSearch = historyView === "archive" ? archivedHistory : activeHistory;
  const deferredSearch = useDeferredValue(search);
  const historyForTag = useMemo(() => {
    if (tagFilter === "untagged") return historyForSearch.filter((item) => !item.tags?.length);
    if (!tagFilter.startsWith("tag:")) return historyForSearch;
    return historyForSearch.filter((item) => item.tags?.some((entry) => tagKey(entry) === tagFilter.slice(4)));
  }, [historyForSearch, tagFilter]);
  const searchResult = useMemo(() => searchHistory(historyForTag, deferredSearch, statusFilter, dateRange), [historyForTag, deferredSearch, statusFilter, dateRange]);
  const filteredHistory = searchResult.hits;
  const historyGroups = useMemo(() => historyView === "batch" && withinBatchOrder === "generation"
    ? groupHistoryHits(generationGroups, searchResult.hits) : [],
  [historyView, withinBatchOrder, generationGroups, searchResult.hits]);
  const globalTagGroups = useMemo(() => historyView === "batch" && withinBatchOrder === "tags"
    ? groupHistoryByTag(generationGroups, searchResult.hits, tagLibrary, tagFilter.startsWith("tag:") ? tagFilter.slice(4) : "") : [],
  [historyView, withinBatchOrder, generationGroups, searchResult.hits, tagLibrary, tagFilter]);
  const filteredGenerationGroupCount = useMemo(() => new Set(searchResult.hits.map(({ item }) => generationGroupId(item))).size,
    [searchResult.hits]);
  const visibleHistoryGroups = useMemo(() => takeHistoryGroupPage(historyGroups, historyShown), [historyGroups, historyShown]);
  const visibleGlobalTagGroups = useMemo(() => takeGlobalTagPage(globalTagGroups, historyShown), [globalTagGroups, historyShown]);
  const historyDisplayRows = useMemo<HistoryDisplayRow[]>(() => historyView === "batch"
    ? withinBatchOrder === "tags" ? globalTagRows(visibleGlobalTagGroups) : historyGroupRows(visibleHistoryGroups)
    : filteredHistory.slice(0, historyShown).map((hit) => ({ kind: "record", key: `record:${hit.item.id}`, hit })),
  [historyView, withinBatchOrder, visibleHistoryGroups, visibleGlobalTagGroups, filteredHistory, historyShown]);
  const visibleHistoryIds = useMemo(() => [...new Set(historyDisplayRows.flatMap((row) => row.kind === "record" ? [row.hit.item.id] : []))], [historyDisplayRows]);
  const visibleRecordRowCount = useMemo(() => historyDisplayRows.filter((row) => row.kind === "record").length, [historyDisplayRows]);
  const totalRecordRowCount = withinBatchOrder === "tags" && historyView === "batch"
    ? globalTagGroups.reduce((count, group) => count + group.hits.length, 0)
    : filteredHistory.length;
  const displayedGroupCount = withinBatchOrder === "tags" && historyView === "batch"
    ? new Set(visibleGlobalTagGroups.flatMap((group) => group.batches.map(({ batch }) => batch.id))).size
    : visibleHistoryGroups.length;
  const visibleBatchIds = useMemo(() => currentBatchRecords.map(({ id }) => id), [currentBatchRecords]);
  const filtersActive = searchResult.hasQuery || statusFilter !== "all" || !!tagFilter;
  const historyScope = useMemo(() => filteredHistory.map((hit) => hit.item), [filteredHistory]);
  const batchScope = useMemo(() => tab === "history" ? historyScope : formMode === "batch" ? currentBatchRecords : [], [tab, historyScope, formMode, currentBatchRecords]);
  const scopeIds = useMemo(() => batchScope.map((item) => item.id), [batchScope]);
  // Selection is strictly what the user explicitly checked on the current tab.
  const activeSelection = tab === "history" ? selectedIds : batchSelectedIds;
  const scopeSelected = useMemo(() => scopeIds.reduce((count, id) => count + Number(activeSelection.has(id)), 0), [scopeIds, activeSelection]);
  const displayedHistoryOrder = useMemo(() => {
    const seen = new Set<number>();
    const ordered = historyDisplayRows.flatMap((row) => {
      if (row.kind !== "record" || seen.has(row.hit.item.id)) return [];
      seen.add(row.hit.item.id);
      return [row.hit.item];
    });
    return [...ordered, ...historyScope];
  }, [historyDisplayRows, historyScope]);
  const selectionOrder = tab === "history" ? displayedHistoryOrder : currentBatchRecords;
  const selectedRecords = useMemo(() => selectedInViewOrder(history, selectionOrder, activeSelection), [history, selectionOrder, activeSelection]);
  // Displayed AI-used drives the "Prompt used" toggle: Done counts as used.
  const aiSelectedCount = useMemo(() => selectedRecords.filter((item) => item.done === true || item.aiGenerated === true).length, [selectedRecords]);
  // The Done / Paid toggles are pressed only when every selected invoice has that state.
  const doneSelectedCount = useMemo(() => selectedRecords.filter((item) => item.done === true).length, [selectedRecords]);
  const paidSelectedCount = useMemo(() => selectedRecords.filter((item) => item.paid === true).length, [selectedRecords]);
  function openBulkTagEditor() {
    if (!selectedRecords.length || !canEdit || busy) return;
    setTagTarget({ kind: "bulk", ids: selectedRecords.map(({ id }) => id) });
  }

  function updateSelection(scope: SelectionScope, updater: (current: Set<number>) => Set<number>) {
    if (scope === "history") setSelectedIds(updater);
    else setBatchSelectedIds(updater);
  }

  function updateTabSelection(updater: (current: Set<number>) => Set<number>) {
    updateSelection(tab === "history" ? "history" : "batch", updater);
  }

  function toggleSelection(id: number, checked: boolean, scope: SelectionScope, shift = false) {
    const ordered = scope === "history" ? visibleHistoryIds : visibleBatchIds;
    const anchor = selectionAnchorRef.current[scope];
    if (shift && anchor !== null && ordered.includes(anchor) && ordered.includes(id)) {
      // Shift-click always includes both endpoints, even if the target checkbox was already checked.
      updateSelection(scope, (current) => selectRange(current, ordered, anchor, id));
    } else {
      updateSelection(scope, (current) => setScopeSelection(current, [id], checked));
      selectionAnchorRef.current[scope] = id;
    }
  }

  function handleCheckboxChange(event: ChangeEvent<HTMLInputElement>, id: number, scope: SelectionScope) {
    const click = checkboxClickRef.current;
    const shift = (click?.scope === scope && click.id === id && click.shift) ||
      ("shiftKey" in event.nativeEvent && event.nativeEvent.shiftKey === true);
    checkboxClickRef.current = null;
    toggleSelection(id, event.currentTarget.checked, scope, shift);
  }

  function endSelectionDrag(pointerId?: number) {
    const drag = dragRef.current;
    if (!drag || (pointerId !== undefined && drag.pointerId !== pointerId)) return;
    if (drag.frame !== null) window.cancelAnimationFrame(drag.frame);
    if (drag.container.hasPointerCapture(drag.pointerId)) drag.container.releasePointerCapture(drag.pointerId);
    dragRef.current = null;
    setDragSelecting(null);
  }

  function dragTarget(drag: DragGesture): number {
    const hit = document.elementFromPoint(drag.lastX, drag.lastY)?.closest<HTMLElement>("[data-select-id]");
    const id = Number(hit?.dataset.selectId);
    if (hit && drag.container.contains(hit) && drag.viewIds.includes(id)) return id;
    const rows = [...drag.container.querySelectorAll<HTMLElement>("[data-select-id]")];
    if (!rows.length) return drag.lastId;
    // When dragging outside the list, clamp to the nearest row (also supports auto-scroll).
    const nearest = rows.reduce((best, row) => {
      const bounds = row.getBoundingClientRect();
      const distance = Math.abs(drag.lastY - (bounds.top + bounds.bottom) / 2);
      return distance < best.distance ? { row, distance } : best;
    }, { row: rows[0], distance: Infinity });
    return Number(nearest.row.dataset.selectId);
  }

  function extendDrag(drag: DragGesture) {
    const id = dragTarget(drag);
    if (id === drag.lastId && drag.moved) return;
    drag.lastId = id;
    updateSelection(drag.scope, () => selectRange(drag.base, drag.viewIds, drag.startId, id, drag.additive));
  }

  function scrollWhileDragging() {
    const drag = dragRef.current;
    if (!drag || !drag.moved) return;
    const edge = 56;
    const direction = drag.lastY < edge ? -1 : drag.lastY > window.innerHeight - edge ? 1 : 0;
    if (direction) {
      window.scrollBy(0, direction * 13);
      extendDrag(drag);
    }
    drag.frame = window.requestAnimationFrame(scrollWhileDragging);
  }

  function startSelectionDrag(event: ReactPointerEvent<HTMLElement>, scope: SelectionScope, ordered: number[]) {
    if (event.pointerType !== "mouse" || event.button !== 0 || event.altKey || busy) return;
    const target = event.target as Element;
    if (target.closest("button, input, label, a, select, textarea, [contenteditable], [role='menu'], [role='dialog']")) return;
    const row = target.closest<HTMLElement>("[data-select-id]");
    const id = Number(row?.dataset.selectId);
    if (!row || !event.currentTarget.contains(row) || !ordered.includes(id)) return;
    event.preventDefault();
    event.currentTarget.focus({ preventScroll: true });
    const scopeSelection = scope === "history" ? selectedIds : batchSelectedIds;
    dragRef.current = {
      pointerId: event.pointerId, scope, container: event.currentTarget, viewIds: [...ordered],
      startId: id, base: new Set(scopeSelection), additive: event.ctrlKey || event.metaKey,
      startX: event.clientX, startY: event.clientY, lastX: event.clientX, lastY: event.clientY,
      lastId: id, moved: false, frame: null,
    };
    event.currentTarget.setPointerCapture(event.pointerId);
  }

  function moveSelectionDrag(event: ReactPointerEvent<HTMLElement>) {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    drag.lastX = event.clientX;
    drag.lastY = event.clientY;
    if (!drag.moved) {
      if (Math.hypot(event.clientX - drag.startX, event.clientY - drag.startY) < 5) return;
      drag.moved = true;
      setDragSelecting(drag.scope);
      drag.frame = window.requestAnimationFrame(scrollWhileDragging);
    }
    event.preventDefault();
    extendDrag(drag);
  }

  function finishSelectionDrag(event: ReactPointerEvent<HTMLElement>) {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    if (drag.moved) {
      extendDrag(drag);
      selectionAnchorRef.current[drag.scope] = drag.startId;
    } else if (event.shiftKey) {
      toggleSelection(drag.startId, true, drag.scope, true);
    } else {
      updateSelection(drag.scope, () => {
        if (!drag.additive) return new Set([drag.startId]);
        return setScopeSelection(drag.base, [drag.startId], !drag.base.has(drag.startId));
      });
      selectionAnchorRef.current[drag.scope] = drag.startId;
    }
    endSelectionDrag(event.pointerId);
  }

  function handleSelectionKey(event: KeyboardEvent<HTMLElement>, scope: SelectionScope, ordered: number[]) {
    const target = event.target as HTMLElement;
    const checkbox = target.matches("input.bulk-checkbox") ? target as HTMLInputElement : null;
    if (!checkbox && target !== event.currentTarget) return;
    if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "a" && ordered.length) {
      event.preventDefault();
      updateSelection(scope, (current) => new Set([...current, ...ordered]));
      selectionAnchorRef.current[scope] = ordered[0];
      return;
    }
    if (event.key === "Escape") {
      event.preventDefault();
      updateSelection(scope, () => new Set());
      selectionAnchorRef.current[scope] = null;
      return;
    }
    if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
    const currentId = Number(checkbox?.closest<HTMLElement>("[data-select-id]")?.dataset.selectId);
    const currentIndex = checkbox ? ordered.indexOf(currentId) : event.key === "ArrowDown" ? -1 : ordered.length;
    if (!ordered.length) return;
    const next = Math.max(0, Math.min(ordered.length - 1, currentIndex + (event.key === "ArrowDown" ? 1 : -1)));
    event.preventDefault();
    if (event.shiftKey && checkbox) {
      const anchor = selectionAnchorRef.current[scope] ?? currentId;
      selectionAnchorRef.current[scope] = anchor;
      updateSelection(scope, (current) => selectRange(current, ordered, anchor, ordered[next]));
    } else {
      selectionAnchorRef.current[scope] = ordered[next];
    }
    event.currentTarget.querySelector<HTMLElement>(`[data-select-id="${ordered[next]}"] input.bulk-checkbox`)?.focus();
  }

  function changeHistoryView(view: HistoryView) {
    if (view === historyView) return;
    // A view switch never carries hidden selections into a different bulk action.
    setSelectedIds(new Set());
    selectionAnchorRef.current.history = null;
    setActivityId(null);
    setEditingId(null);
    setFocusedHistoryGroupId(null);
    setHistoryView(view);
    setHistoryShown(HISTORY_PAGE);
  }

  function clearSelection() {
    updateTabSelection(() => new Set());
    selectionAnchorRef.current[tab === "history" ? "history" : "batch"] = null;
  }

  function chooseBatch(id: string) {
    setSelectedIds(new Set());
    selectionAnchorRef.current.history = null;
    setTab("history");
    setHistoryView("batch");
    setSearch("");
    setStatusFilter("all");
    setDateRange(ALL_HISTORY_DATES);
    setTagFilter("");
    let displayRowsThroughGroup = 0;
    if (withinBatchOrder === "tags") {
      const allHits = searchHistory(activeHistory, "", "all").hits;
      const tagGroups = groupHistoryByTag(generationGroups, allHits, tagLibrary);
      let found = false;
      for (const tagGroup of tagGroups) {
        displayRowsThroughGroup += tagGroup.hits.length;
        if (tagGroup.batches.some(({ batch }) => batch.id === id)) {
          found = true;
          break;
        }
      }
      if (!found) displayRowsThroughGroup = activeHistory.length;
    } else {
      for (const group of generationGroups) {
        displayRowsThroughGroup += group.records.length;
        if (group.id === id) break;
      }
    }
    setHistoryShown(Math.max(HISTORY_PAGE, displayRowsThroughGroup));
    setFocusedHistoryGroupId(id);
  }

  useEffect(() => {
    if (!focusedHistoryGroupId || tab !== "history" || historyView !== "batch") return;
    const timer = window.setTimeout(() => {
      const node = document.getElementById(`generation-group-${encodeURIComponent(focusedHistoryGroupId)}`) ??
        [...document.querySelectorAll<HTMLElement>("[data-generation-group]")]
          .find((element) => element.dataset.generationGroup === focusedHistoryGroupId);
      if (!node) return;
      node.scrollIntoView({ block: "start", behavior: "auto" });
      node.focus({ preventScroll: true });
      setFocusedHistoryGroupId(null);
    }, 50);
    return () => window.clearTimeout(timer);
  }, [focusedHistoryGroupId, tab, historyView, historyShown, historyDisplayRows]);

  function changeSearch(value: string) {
    setSearch(value);
    setHistoryShown(HISTORY_PAGE);
  }

  function changeStatusFilter(value: StatusFilter) {
    setStatusFilter(value);
    setHistoryShown(HISTORY_PAGE);
  }

  // Ctrl/⌘ + K opens Records search from anywhere; "/" focuses it while on Records.
  useEffect(() => {
    const onKey = (event: globalThis.KeyboardEvent) => {
      if (document.querySelector("dialog[open], [role='dialog'][aria-modal='true']") || quickRef.current) return;
      const target = event.target as HTMLElement | null;
      const typing = !!target && (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.isContentEditable);
      if ((event.key === "k" || event.key === "K") && (event.metaKey || event.ctrlKey) && !event.altKey) {
        event.preventDefault();
        setTab("history");
        window.setTimeout(() => { searchRef.current?.focus(); searchRef.current?.select(); }, 30);
      } else if (event.key === "/" && !typing && !event.metaKey && !event.ctrlKey && tab === "history") {
        event.preventDefault();
        searchRef.current?.focus();
      } else if ((event.key === "g" || event.key === "G") && !typing && !event.metaKey && !event.ctrlKey && !event.altKey
        && tab === "history" && (modeRef.current === "local" || modeRef.current === "db")) {
        // G opens the Generator window without leaving Records.
        event.preventDefault();
        quickRef.current = true;
        setQuickDone(null);
        setQuickOpen(true);
      } else if (event.key === "?" && !typing && !event.metaKey && !event.ctrlKey && !event.altKey && !event.repeat) {
        event.preventDefault();
        setShortcutsOpen(true);
      } else if ((event.key === "i" || event.key === "I") && !typing && !event.metaKey && !event.ctrlKey && !event.altKey && !event.repeat) {
        // Open the install help without hunting through the menu.
        event.preventDefault();
        setInstallOpen(true);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [tab]);

  // The install banner/button can ask for the step-by-step dialog (iOS has no prompt API).
  useEffect(() => {
    const open = () => setInstallOpen(true);
    window.addEventListener("promptgen:open-install", open);
    return () => window.removeEventListener("promptgen:open-install", open);
  }, []);

  function clearSearch() {
    changeSearch("");
    changeStatusFilter("all");
    setDateRange(ALL_HISTORY_DATES);
    setTagFilter("");
    searchRef.current?.focus();
  }

  const notify = useCallback((message: string, isError = false, action?: ToastAction) => {
    setToast({ id: Date.now() + Math.random(), message, isError, action });
  }, []);

  const switchMode = useCallback((next: Mode) => {
    modeRef.current = next;
    setMode(next);
  }, []);

  const updateImportText = useCallback((value: string) => {
    importTextRef.current = value;
    setImportText(value);
  }, []);

  /**
   * Mirrors stored drafts into the form. Without this, whatever was typed before a backup
   * restore or a device import stays in the inputs and the next debounced save overwrites
   * the drafts that were just restored.
   */
  const adoptDrafts = useCallback((drafts: WorkspaceData["drafts"]) => {
    setName(drafts?.singleName ?? "");
    setBatchText(drafts?.batchText ?? "");
    updateImportText(drafts?.importText ?? "");
    setTagDraft(drafts?.tags ?? EMPTY_TAG_DRAFT);
  }, [updateImportText]);

  /** Single place where the workspace changes: updates the screen and saves to this browser. */
  const commit = useCallback((next: WorkspaceData, options?: { save?: boolean; syncInputs?: boolean }) => {
    wsRef.current = next;
    setWs(next);
    // Edits for eye values that were used or removed (here or on another device) no longer apply.
    const drafts = eyeDraftsRef.current;
    if (Object.keys(drafts).length) {
      const queued = new Set(next.queue.map((entry) => entry.id));
      if (Object.keys(drafts).some((key) => !queued.has(Number(key)))) {
        const kept = Object.fromEntries(Object.entries(drafts).filter(([key]) => queued.has(Number(key))));
        eyeDraftsRef.current = kept;
        setEyeDrafts(kept);
      }
    }
    const prune = (current: Set<number>) => {
      if (!current.size) return current;
      const available = new Set(next.history.map((item) => item.id));
      const remaining = new Set([...current].filter((id) => available.has(id)));
      return remaining.size === current.size ? current : remaining;
    };
    setSelectedIds(prune);
    setBatchSelectedIds(prune);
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

  const connect = useCallback((options?: { attempts?: number }): Promise<void> => {
    if (connectTask.current) return connectTask.current;
    const task = (async () => {
      const linkKey = keyFromLink();
      if (linkKey) { saveWorkspaceKey(linkKey); window.history.replaceState(null, "", window.location.pathname); }
      const local = await loadLocalWorkspace();
      const cached = loadCachedDrafts(workspaceKey());
      setLocalHasData(local.history.length > 0 || local.queue.some((item) => !item.isSample) || (local.settings.nextInvoice !== 2992 && local.settings.nextInvoice !== 3785));
      const prefs = loadPrefs();
      setAutoCopy(prefs.autoCopy);
      const adoptLocal = (next: Mode) => {
        const drafts = cached ?? local.drafts;
        commit(local, { save: false, syncInputs: true });
        setResult(local.history[0] ?? null);
        setName(drafts?.singleName ?? "");
        setBatchText(drafts?.batchText ?? "");
        updateImportText(drafts?.importText ?? "");
        setTagDraft(drafts?.tags ?? EMPTY_TAG_DRAFT);
        setDraftsReady(true);
        setCopied(NO_COPIES);
        switchMode(next);
      };
      if (LOCAL_ONLY) return adoptLocal("local");
      try {
        const remote = await withBackoff(async () => {
          let next = await apiJson<{ dbAvailable: boolean; fresh?: boolean; storage?: string; revision?: number }>("/api/workspace");
          if (!next.dbAvailable) throw new ApiError("Database unavailable.", "server");
          if (next.fresh && !workspaceKey() && (local.history.length > 0 || local.queue.some((item) => !item.isSample) || (local.settings.nextInvoice !== 2992 && local.settings.nextInvoice !== 3785))) {
            await apiJson("/api/workspace", { method: "PUT", body: JSON.stringify({ ...local, initial: true }) });
            next = await apiJson("/api/workspace");
            notify("Your existing browser data was moved to shared storage.");
          }
          return next;
        }, {
          attempts: options?.attempts ?? 4,
          shouldRetry: (error) => !(error instanceof ApiError && error.kind === "auth"),
        });
        const data = normalizeWorkspace(remote);
        revisionRef.current = remote.revision ?? 0;
        setRevision(revisionRef.current);
        setStorageKind(remote.storage ?? "postgres");
        commit(data, { syncInputs: true });
        setResult(data.history[0] ?? null);
        setName(data.drafts?.singleName ?? "");
        setBatchText(data.drafts?.batchText ?? "");
        const activeImport = importTextRef.current.length > MAX_SHARED_IMPORT_DRAFT ? importTextRef.current : "";
        const cachedImport = cached && cached.importText.length > MAX_SHARED_IMPORT_DRAFT ? cached.importText : "";
        updateImportText(activeImport || cachedImport || data.drafts?.importText || "");
        setTagDraft(data.drafts?.tags ?? EMPTY_TAG_DRAFT);
        setDraftsReady(true);
        setCopied(NO_COPIES);
        savePrefs({ dbSeen: true });
        syncFailures.current = 0;
        switchMode("db");
      } catch (error) {
        // Authentication is not retried. Transient failures only adopt Offline after all attempts;
        // the background connector below keeps trying instead of requiring a manual refresh.
        if (error instanceof ApiError && error.kind === "auth") setSyncOpen(true);
        adoptLocal("offline");
      }
    })().finally(() => { connectTask.current = null; });
    connectTask.current = task;
    return task;
  }, [commit, switchMode, notify, updateImportText]);

  useEffect(() => {
    const timer = window.setTimeout(() => void connect({ attempts: 4 }), 0);
    return () => window.clearTimeout(timer);
  }, [connect]);

  // Offline is a temporary transport state, not a dead end. Retry with bounded backoff and
  // immediately when the browser reports connectivity, without replacing the visible local copy.
  useEffect(() => {
    if (LOCAL_ONLY) return;
    let disposed = false;
    let failures = 0;
    let timer = 0;
    const arm = (delay = reconnectDelay(failures)) => {
      window.clearTimeout(timer);
      timer = window.setTimeout(run, delay);
    };
    const run = async () => {
      if (disposed) return;
      if (modeRef.current === "db" || modeRef.current === "local") {
        failures = 0;
        arm(2500);
        return;
      }
      if (navigator.onLine === false) {
        arm(1500);
        return;
      }
      await connect({ attempts: 1 });
      if (disposed) return;
      failures = (modeRef.current as Mode) === "db" ? 0 : failures + 1;
      arm();
    };
    const online = () => {
      failures = 0;
      if (modeRef.current === "offline" || modeRef.current === "loading") arm(0);
    };
    window.addEventListener("online", online);
    arm(1000);
    return () => {
      disposed = true;
      window.clearTimeout(timer);
      window.removeEventListener("online", online);
    };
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
      if (modeRef.current !== "db" || document.visibilityState === "hidden" || pendingCount.current || pollInFlight.current) return;
      pollInFlight.current = true;
      try {
        const remote = await apiJson<{ dbAvailable: boolean; revision: number; storage: string; unchanged?: boolean }>(`/api/workspace?since=${revisionRef.current}`);
        if (!remote.dbAvailable) throw new ApiError("Database unavailable.", "server");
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
            if (importTextRef.current.length <= MAX_SHARED_IMPORT_DRAFT) updateImportText(data.drafts.importText);
            setTagDraft(data.drafts.tags ?? EMPTY_TAG_DRAFT);
          }
        }
        setResult((current) => current && !data.history.some((item) => item.id === current.id) ? null : current);
      } catch (error) {
        const transportLost = (error instanceof ApiError && error.kind === "missing") || navigator.onLine === false;
        syncFailures.current = transportLost ? syncFailures.current + 1 : 0;
        // One hiccup, two brief poll failures, or a 5xx must not discard a healthy Shared session.
        // Network loss is demoted only after four consecutive failures; server errors keep polling.
        if (transportLost && syncFailures.current >= POLL_FAILURE_LIMIT && modeRef.current === "db") {
          switchMode("offline");
          notify("Shared database disconnected. Reconnecting automatically; your last saved copy is still here.", true);
        }
      } finally {
        pollInFlight.current = false;
      }
    };
    const timer = window.setInterval(() => void refresh(), 3000);
    window.addEventListener("focus", refresh);
    document.addEventListener("visibilitychange", refresh);
    return () => { window.clearInterval(timer); window.removeEventListener("focus", refresh); document.removeEventListener("visibilitychange", refresh); };
  }, [commit, switchMode, notify, withPendingRecords, syncRenderedRecords, updateImportText]);

  useEffect(() => {
    if (!draftsReady) return;
    const drafts = normalizeWorkspaceDrafts({ singleName: name, batchText, importText, tags: tagDraft });
    if (!drafts) return;
    const scope = workspaceKey();
    const unchanged = JSON.stringify(wsRef.current.drafts ?? { singleName: "", batchText: "", importText: "" }) === JSON.stringify(drafts);
    const timer = window.setTimeout(() => {
      // Cache every draft locally, including large import text, without rewriting the workspace.
      cacheDrafts(scope, drafts);
      if (modeRef.current !== "db" || unchanged) return;
      const patch = sharedDraftPatch(drafts);
      // This chain is independent from pendingPatch: Generate never waits for this debounce/save,
      // and a draft response never downloads the workspace again.
      const task = pendingDrafts.current.catch(() => undefined).then(async () => {
        try {
          if (workspaceKey() !== scope || modeRef.current !== "db") return;
          const { receipt } = await apiJson<{ receipt?: { baseRevision: number; revision: number } }>("/api/workspace", {
            method: "PATCH", body: JSON.stringify({ drafts: patch }),
          });
          if (receipt && receipt.baseRevision === revisionRef.current) {
            revisionRef.current = receipt.revision;
            setRevision(receipt.revision);
          }
          commit({ ...wsRef.current, drafts }, { save: false });
        } catch {
          // The scoped local cache still has the text; a later edit or reconnection retries it.
        }
      });
      pendingDrafts.current = task;
    }, 650);
    return () => window.clearTimeout(timer);
  }, [name, batchText, importText, tagDraft, mode, draftsReady, commit]);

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
    // Toasts with an action stay a little longer so the shortcut can be used.
    const timer = window.setTimeout(() => setToast(null), toast.isError ? 4600 : toast.action ? 5200 : 2400);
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
      if (document.querySelector("dialog[open], [role='dialog'][aria-modal='true']")) return;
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
          await refreshFromDb(false).catch(() => undefined);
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

  function setDrafts(next: Record<number, Prescription>) {
    eyeDraftsRef.current = next;
    setEyeDrafts(next);
  }

  /** Valid edits that differ from what is stored. */
  function pendingEyes(): EyeUpdate[] {
    const queued = new Map(wsRef.current.queue.map((entry) => [entry.id, entry]));
    const updates: EyeUpdate[] = [];
    for (const [key, draft] of Object.entries(eyeDraftsRef.current)) {
      const entry = queued.get(Number(key));
      const prescription = readPrescription(draft);
      if (entry && prescription && !samePrescription(prescription, entry.prescription)) updates.push({ id: entry.id, prescription });
    }
    return updates;
  }

  /** Drops edits that are now stored; keeps anything typed since, and anything not valid yet. */
  function settleEyes() {
    const queued = new Map(wsRef.current.queue.map((entry) => [entry.id, entry]));
    setDrafts(Object.fromEntries(Object.entries(eyeDraftsRef.current).filter(([key, draft]) => {
      const entry = queued.get(Number(key));
      const clean = readPrescription(draft);
      return entry !== undefined && !(clean && samePrescription(clean, entry.prescription));
    })));
  }

  /** Browser-only storage: writes the edited eye values straight into the queue. */
  function saveEyesLocal(): boolean {
    if (eyeTimerRef.current) { window.clearTimeout(eyeTimerRef.current); eyeTimerRef.current = null; }
    const updates = pendingEyes();
    if (!updates.length) { settleEyes(); return true; }
    try {
      commit(applyEyeUpdates(wsRef.current, updates));
      settleEyes();
      setEyeState("saved");
      void confirmSaved();
      return true;
    } catch (error) {
      setEyeState("error");
      notify(errorText(error, "Could not save the eye values."), true);
      return false;
    }
  }

  /** Saves the edited eye values (this browser or the shared database). Resolves false when the save failed. */
  function flushEyes(): Promise<boolean> {
    if (modeRef.current === "local") {
      const newer = readNewerLocal(wsRef.current);
      if (newer) commit(newer, { save: false });
      return Promise.resolve(saveEyesLocal());
    }
    if (eyeTimerRef.current) { window.clearTimeout(eyeTimerRef.current); eyeTimerRef.current = null; }
    if (modeRef.current !== "db") return Promise.resolve(pendingEyes().length === 0);
    if (!pendingEyes().length) { settleEyes(); return Promise.resolve(true); }
    // Same ordered write chain as settings, drafts and status, so Generate always runs after the edit.
    pendingCount.current += 1;
    const task = pendingPatch.current.catch(() => undefined).then(async () => {
      try {
        const updates = pendingEyes();
        if (!updates.length) { settleEyes(); return true; }
        setEyeState("saving");
        const { receipt } = await apiJson<{ receipt?: EyeReceipt }>("/api/eyes", { method: "POST", body: JSON.stringify({ updates }) });
        let applied = false;
        if (receipt && receipt.baseRevision === revisionRef.current) {
          // Nothing else changed: apply the same edit here instead of downloading every prompt again.
          try {
            commit(applyEyeUpdates(wsRef.current, updates));
            revisionRef.current = receipt.revision;
            setRevision(receipt.revision);
            applied = true;
          } catch { /* The queue moved meanwhile: take the full snapshot below. */ }
        }
        if (!applied) await refreshFromDb(false);
        settleEyes();
        setEyeState("saved");
        return true;
      } catch (error) {
        setEyeState("error");
        notify(errorText(error, "Could not save the eye values."), true);
        return false;
      } finally {
        pendingCount.current -= 1;
      }
    });
    pendingPatch.current = task.then(() => undefined);
    return task;
  }

  function changeEye(id: number, field: EyeField, value: string) {
    const entry = wsRef.current.queue.find((item) => item.id === id);
    if (!entry) return;
    lastEdit.current = Date.now();
    setDrafts({ ...eyeDraftsRef.current, [id]: setEyeField(eyeDraftsRef.current[id] ?? entry.prescription, field, value) });
    setEyeState("idle");
    // The prompt cards follow the typing straight away.
    if (formMode === "single") setPreviewNext(true);
    if (eyeTimerRef.current) window.clearTimeout(eyeTimerRef.current);
    // Saved shortly after typing stops; Generate saves immediately.
    eyeTimerRef.current = window.setTimeout(() => { eyeTimerRef.current = null; void flushEyes(); }, 900);
  }

  /** Names the first edited set that cannot be used yet, so a generation never silently ignores an edit. */
  function eyeProblem(count: number): string | null {
    for (const entry of wsRef.current.queue.slice(0, count)) {
      const draft = eyeDraftsRef.current[entry.id];
      if (draft && !readPrescription(draft)) {
        setEyeEdit(true);
        return `Check the eye values: ${invalidEyeFields(draft).map((field) => EYE_FIELD_LABELS[field]).join(", ")}.`;
      }
    }
    return null;
  }

  function toggleEyeEdit() {
    const next = !eyeEdit;
    setEyeEdit(next);
    setPreviewNext(next && formMode === "single");
    if (!next) void flushEyes();
  }

  function openQuick() {
    if (!canMutate()) return;
    quickRef.current = true;
    setQuickDone(null);
    setQuickOpen(true);
  }

  function closeQuick() {
    quickRef.current = false;
    setQuickOpen(false);
    void flushEyes();
  }

  /** After a batch: the Generate tab lists it; from the History window the list stays, showing that batch. */
  function showBatchResults() {
    setEyeState("idle");
    if (quickRef.current) closeQuick();
    else setTab("generate");
  }

  async function copyQuick(item: Generation, which: "p1" | "p2") {
    try {
      await copyToClipboard(which === "p1" ? item.promptOne : item.promptTwo);
      setCopied((current) => ({ ...(current.id === item.id ? current : NO_COPIES), id: item.id, [which]: true }));
    } catch {
      notify("Copy failed. Select the text and copy it manually.", true);
    }
  }

  function finishSingle(generation: Generation) {
    // Protect the cleared draft from snapshots until its debounced save runs.
    lastEdit.current = Date.now();
    setResult(generation);
    setCopied({ id: generation.id, p1: false, p2: false });
    setName("");
    setTagDraft((current) => ({ ...current, single: [] }));
    setPreviewNext(false);
    setEyeState("idle");
    // From the History window the result is shown right there instead of switching tabs.
    if (quickRef.current) setQuickDone(generation.id);
    else setTab("generate");
    nameRef.current?.focus();
    // In the History window the result strip is the confirmation, so no toast covers the form.
    const say = (message: string) => { if (!quickRef.current) notify(message); };
    if (!autoCopy) {
      say(`#${generation.invoiceNumber} generated`);
      return;
    }
    copyToClipboard(generation.promptOne).then(
      () => {
        setCopied((current) => (current.id === generation.id ? { ...current, p1: true } : current));
        say(`#${generation.invoiceNumber} generated · Prompt 1 copied`);
      },
      () => say(`#${generation.invoiceNumber} generated`),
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
    const eyeIssue = eyeProblem(names.length);
    if (eyeIssue) return notify(eyeIssue, true);
    const currentQueue = wsRef.current.queue.length;
    if (currentQueue < names.length) {
      notify(
        currentQueue === 0
          ? "Eye Value is empty. Add eye values."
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
        // Edited eye values are stored first, so this generation uses exactly what is on screen.
        if (!saveEyesLocal()) return;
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
          // Only update the Generate tab's Batch results; never hijack History's view or auto-select rows.
          setBatchSelectedIds(new Set());
          setGeneratedBatchId(batchId);
          setBatchResults(plan.generations);
          setExpanded(null);
          lastEdit.current = Date.now();
          setBatchText("");
          setTagDraft((current) => ({ ...current, batch: [], buyers: [] }));
          showBatchResults();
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
    pendingCount.current += 1;
    try {
      // Eye edits remain critical. Debounced typed drafts use pendingDrafts and are never awaited here.
      if (!(await flushEyes())) return;
      await pendingPatch.current;
      if (!generationRequest.current) generationRequest.current = crypto.randomUUID();
      const payload = JSON.stringify({ names, date, remark: cleanRemark, tags, buyerTags, requestId: generationRequest.current, generationMode: formMode });
      const response = await withBackoff(async () => {
        const controller = new AbortController();
        const timeout = window.setTimeout(() => controller.abort(), 15000);
        try {
          return await apiJson<GenerationApiResult>("/api/generate", { method: "POST", body: payload, signal: controller.signal });
        } finally {
          window.clearTimeout(timeout);
        }
      }, {
        attempts: 2,
        delays: [300],
        // requestId makes this safe even if the first request committed but its response was lost.
        shouldRetry: (error) => error instanceof ApiError && error.kind === "missing",
      });
      if (!response.generations.length) throw new Error("The server returned no records. Refresh and try again.");

      let applied = false;
      if (response.receipt && canApplyGenerationReceipt(wsRef.current, revisionRef.current, response.receipt)) {
        const data = applyGenerationReceipt(wsRef.current, response, revisionRef.current);
        revisionRef.current = response.receipt.revision;
        setRevision(response.receipt.revision);
        commit(data, { syncInputs: true });
        syncRenderedRecords(data);
        applied = true;
      }
      // PostgreSQL, legacy snapshots, or a concurrent remote revision use the compatible fallback.
      if (!applied) await refreshFromDb(true);

      const ordered = response.generations.slice().sort((a, b) => a.invoiceNumber - b.invoiceNumber);
      if (formMode === "batch") {
        // Only update the Generate tab's Batch results; never hijack History's view or auto-select rows.
        setBatchSelectedIds(new Set());
        setGeneratedBatchId(ordered[0]?.batchId ?? null);
        setBatchResults(ordered);
        setExpanded(null);
        lastEdit.current = Date.now();
        setBatchText("");
        setTagDraft((current) => ({ ...current, batch: [], buyers: [] }));
        showBatchResults();
        notify(`${ordered.length} prompts · #${ordered[0].invoiceNumber}–${ordered[ordered.length - 1].invoiceNumber}`);
      } else {
        finishSingle(ordered[ordered.length - 1]);
      }
      generationRequest.current = null;
    } catch (error) {
      notify(errorText(error, "Could not generate."), true);
    } finally {
      pendingCount.current -= 1;
      setBusy(false);
    }
  }

  async function handleUndo() {
    if (!result || busy || !canMutate()) return;
    const target = result;
    const done = () => {
      setResult(null);
      setQuickDone(null);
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
              // Server truth wins; rebuild prompts if it normalized the name or updated the date.
              const renamed = saved.name !== item.name ? renameRecord(item, saved.name) : null;
              const baseAfterName = renamed ?? item;
              const redated = saved.date && saved.date !== baseAfterName.date ? updateRecordDate(baseAfterName, saved.date) : null;
              return { ...(redated ?? baseAfterName), ...saved };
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
          notify("Could not confirm the latest update. Your last confirmed data is shown; background sync will retry.", true);
        }
        if (!recordPendingRef.current.size) recordOverlayRef.current.clear();
        recordFlushQueuedRef.current = false;
        pendingCount.current -= 1;
        if (recordPendingRef.current.size) {
          queueRecordFlush();
        } else if (bulkSavingRef.current) {
          bulkSavingRef.current = false;
          setBulkSaving(false);
          if (!failed) notify(bulkMessageRef.current?.message ?? `Updated ${bulkChangedRef.current} ${bulkChangedRef.current === 1 ? "record" : "records"}`, false, bulkMessageRef.current?.action);
          bulkChangedRef.current = 0;
          bulkMessageRef.current = undefined;
        }
      }
    });
    void pendingPatch.current.catch(() => undefined);
  }

  function updateRecords(ids: readonly number[], patch: RecordPatch, bulk = false, message?: string, action?: ToastAction) {
    if (!canMutate()) return;
    const current = wsRef.current;
    const targets = new Set(ids);
    const changed = current.history.filter((item) => targets.has(item.id) && (
      // A bulk command is absolute: send every selected record even if this device's
      // last snapshot already shows that state. Another device may have changed it.
      (bulk && modeRef.current === "db") ||
      (patch.done !== undefined && patch.done !== (item.done === true)) ||
      (patch.paid !== undefined && patch.paid !== (item.paid === true)) ||
      (patch.aiGenerated !== undefined && patch.aiGenerated !== (item.aiGenerated === true)) ||
      (patch.archived !== undefined && patch.archived !== (item.archived === true)) ||
      (patch.note !== undefined && patch.note !== (item.note ?? "")) ||
      (patch.name !== undefined && normalizeName(patch.name) !== item.name) ||
      (patch.date !== undefined && patch.date.trim() !== item.date)
    ));
    if (!changed.length) {
      if (bulk) notify(patch.date !== undefined ? "Selected records already have that date." : "Selected records already have that status.");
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
      if (bulk) notify(message ?? `Updated ${changed.length} ${changed.length === 1 ? "record" : "records"}`, false, action);
      else if (message) notify(message, false, action);
      return;
    }
    for (const id of changedIds) {
      recordPendingRef.current.set(id, { ...recordPendingRef.current.get(id), ...patch });
      recordOverlayRef.current.set(id, { ...recordOverlayRef.current.get(id), ...patch });
    }
    if (bulk || message) {
      bulkSavingRef.current = true;
      bulkChangedRef.current += changed.length;
      bulkMessageRef.current = message ? { message, action } : undefined;
      setBulkSaving(true);
    }
    queueRecordFlush();
  }

  function updateRecord(id: number, patch: RecordPatch) {
    updateRecords([id], patch);
  }

  function archiveRecords(ids: readonly number[], archived: boolean) {
    // Saves queue in order and work from the optimistic state, so a save in flight never blocks a new action.
    if (busy || !canMutate()) return;
    const targets = new Set(ids);
    const affected = wsRef.current.history.filter((item) => targets.has(item.id) && (item.archived === true) !== archived);
    if (!affected.length) { notify(archived ? "Already archived." : "Already in Records."); return; }
    const changedIds = affected.map((item) => item.id);
    if (noteOpenRef.current !== null && targets.has(noteOpenRef.current)) {
      const noteId = noteOpenRef.current;
      if (noteTimerRef.current !== null) window.clearTimeout(noteTimerRef.current);
      if (noteDraftRef.current.trim() !== (wsRef.current.history.find((item) => item.id === noteId)?.note ?? "")) {
        saveNote(noteId, noteDraftRef.current);
      }
      noteOpenRef.current = null;
      setOpenNoteId(null);
    }
    setActivityId((current) => current !== null && targets.has(current) ? null : current);
    setEditingId((current) => current !== null && targets.has(current) ? null : current);
    // Archiving hides records from History, so the toast offers a direct route to the Archive view.
    const jumpToArchive = { label: "View archive", run: () => { setTab("history"); changeHistoryView("archive"); } };
    updateRecords(changedIds, { archived }, changedIds.length > 1,
      `${archived ? "Archived" : "Restored"} ${affected.length} ${affected.length === 1 ? "invoice" : "invoices"}`,
      archived ? jumpToArchive : undefined);
    setSelectedIds((current) => setScopeSelection(current, changedIds, false));
    setBatchSelectedIds((current) => setScopeSelection(current, changedIds, false));
  }

  function setWorkStatus(id: number, field: "done" | "paid" | "aiGenerated") {
    const item = wsRef.current.history.find((entry) => entry.id === id);
    if (!item) return;
    if (field === "aiGenerated") {
      // Done only *displays* AI-used; the direct flag can change while not Done.
      if (item.done === true) return;
      updateRecord(id, { aiGenerated: item.aiGenerated !== true });
      return;
    }
    updateRecord(id, { [field]: item[field] !== true });
  }

  /**
   * Bulk "Prompt used" toggle. AI cannot change while a record is Done, so Done
   * records are skipped; when every selected record is Done there is nothing to do.
   */
  function updateAiSelected(desired: boolean) {
    if (!canMutate()) return;
    const changeable = selectedRecords.filter((item) => item.done !== true);
    if (!changeable.length) { notify("Reopen Done records to change AI used."); return; }
    const count = changeable.length;
    updateRecords(changeable.map((item) => item.id), { aiGenerated: desired }, true,
      desired ? `Marked ${count} ${count === 1 ? "invoice" : "invoices"} as AI used`
        : `Cleared AI used on ${count} ${count === 1 ? "invoice" : "invoices"}`);
  }

  /** Routes the bulk toggles, with a message that names the direction actually applied. */
  function handleBulkStatus(patch: { done?: boolean; paid?: boolean; aiGenerated?: boolean }) {
    const onlyAi = patch.aiGenerated !== undefined && patch.done === undefined && patch.paid === undefined;
    if (onlyAi) {
      updateAiSelected(patch.aiGenerated!);
      return;
    }
    const ids = selectedRecords.map((item) => item.id);
    const count = ids.length;
    if (patch.done !== undefined && patch.paid === undefined && patch.aiGenerated === undefined) {
      updateRecords(ids, { done: patch.done }, true, patch.done ? `Marked ${count} as done` : `Marked ${count} as not done`);
      return;
    }
    if (patch.paid !== undefined && patch.done === undefined && patch.aiGenerated === undefined) {
      updateRecords(ids, { paid: patch.paid }, true, patch.paid ? `Marked ${count} as paid` : `Marked ${count} as unpaid`);
      return;
    }
    updateRecords(ids, patch, true);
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

  function startEditRecord(item: Generation, focus: "name" | "date" = "name") {
    if (!canMutate()) return;
    setEditingName(item.name);
    setEditingDate(item.date);
    setEditingId(item.id);
    window.setTimeout(() => {
      const input = document.getElementById(`${focus}-edit-${item.id}`) as HTMLInputElement | null;
      input?.focus();
      if (focus === "name") input?.select();
    }, 30);
  }

  /** Update a saved record's name and/or prompt date; both prompts are rebuilt from its own fields. */
  async function saveEditRecord(id: number) {
    const item = wsRef.current.history.find((entry) => entry.id === id);
    if (!item) { setEditingId(null); return; }
    const cleanedName = normalizeName(editingName);
    const cleanedDate = editingDate.trim();
    if (!cleanedName) { notify("Enter a buyer name.", true); return; }
    if (!isValidDate(cleanedDate)) { notify("Pick a valid date.", true); return; }
    const nameChanged = cleanedName !== item.name;
    const dateChanged = cleanedDate !== item.date;
    if (!nameChanged && !dateChanged) { setEditingId(null); return; }
    if (!canMutate()) return;
    const patch: RecordPatch = {
      ...(nameChanged ? { name: cleanedName } : {}),
      ...(dateChanged ? { date: cleanedDate } : {}),
    };
    const label = nameChanged && dateChanged
      ? "Name & date updated · prompts rebuilt"
      : dateChanged
        ? "Date updated · prompts rebuilt"
        : "Name updated · prompts rebuilt";
    updateRecords([id], patch, false, label);
    // The optimistic update is already on screen; just leave the editor.
    setEditingId(null);
    setFlash(`name-edit-${id}`);
  }

  function openBulkDateEditor() {
    if (!selectedRecords.length || !canEdit || busy) return;
    setBulkDateValue(selectedRecords[0]?.date || wsRef.current.settings.date);
    setBulkDateTarget(selectedRecords.map(({ id }) => id));
  }

  function saveBulkDateEdit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!bulkDateTarget?.length || !canMutate()) return;
    const cleaned = bulkDateValue.trim();
    if (!isValidDate(cleaned)) { notify("Pick a valid date.", true); return; }
    const count = bulkDateTarget.length;
    updateRecords(bulkDateTarget, { date: cleaned }, true,
      `Date updated on ${count} ${count === 1 ? "invoice" : "invoices"} · prompts rebuilt`);
    setBulkDateTarget(null);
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
    if (!shownResult) return;
    const target = shownResult;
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
    if (busy || !canMutate() || !selectedRecords.length) return;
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
      setSelectedIds(new Set());
      setBatchSelectedIds(new Set());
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
    link.download = `optigen-selected-${new Date().toISOString().slice(0, 10)}.csv`;
    document.body.appendChild(link);
    link.click();
    link.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    notify(`Exported ${selectedRecords.length} ${selectedRecords.length === 1 ? "record" : "records"}`);
  }

  async function deleteSelected() {
    if (busy || !canMutate() || !selectedRecords.length) return;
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
      setBatchSelectedIds((current) => setScopeSelection(current, ids, false));
      setBatchResults((current) => current.filter((item) => !targets.has(item.id)));
      setResult((current) => current && targets.has(current.id) ? null : current);
      setQuickDone((current) => current !== null && targets.has(current) ? null : current);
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
        const available = new Set(current.history.map((item) => item.id));
        if (updates.some((entry) => !available.has(entry.id))) throw new Error("A selected invoice was removed. Refresh and try again.");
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
    if (quickRef.current) closeQuick();
    const current = wsRef.current.queue;
    setImportMode(current.length === 0 || current.every((item) => item.isSample) ? "replace" : "append");
    setTab("queue");
    // Focusing the paste box is handy with a keyboard, but on phones it would pop the on-screen keyboard every time.
    if (!window.matchMedia("(pointer: coarse)").matches) window.setTimeout(() => importRef.current?.focus(), 40);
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
      updateImportText(text);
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
      updateImportText("");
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
    const ids = id !== undefined ? [id] : (historyView === "archive" ? archivedHistory : activeHistory).map((item) => item.id);
    if (!ids.length) return;
    const targets = new Set(ids);
    const label = id !== undefined ? `invoice #${wsRef.current.history.find((item) => item.id === id)?.invoiceNumber ?? id}`
      : historyView === "archive" ? `all ${ids.length} archived invoices` : `all ${ids.length} active invoices`;
    if (!window.confirm(`Permanently delete ${label}? This cannot be undone.\n\nThe next invoice number and queued eye values will not change${id === undefined && historyView !== "archive" ? ". Archived invoices will be kept" : ""}.`)) return;
    setBusy(true);
    try {
      if (noteOpenRef.current !== null && targets.has(noteOpenRef.current)) {
        if (noteTimerRef.current !== null) window.clearTimeout(noteTimerRef.current);
        const openId = noteOpenRef.current;
        if (noteDraftRef.current.trim() !== (wsRef.current.history.find((item) => item.id === openId)?.note ?? "")) {
          saveNote(openId, noteDraftRef.current);
        }
      }
      if (modeRef.current === "db") {
        await pendingPatch.current;
        await apiJson("/api/history", { method: "DELETE", body: JSON.stringify({ ids }) });
        await refreshFromDb(false);
      } else {
        const current = wsRef.current;
        commit({ ...current, history: current.history.filter((item) => !targets.has(item.id)) });
        void confirmSaved();
      }
      if (noteOpenRef.current !== null && targets.has(noteOpenRef.current)) {
        noteOpenRef.current = null;
        setOpenNoteId(null);
      }
      setActivityId((current) => current !== null && targets.has(current) ? null : current);
      setEditingId((current) => current !== null && targets.has(current) ? null : current);
      setQuickDone((current) => current !== null && targets.has(current) ? null : current);
      setResult((current) => current !== null && targets.has(current.id) ? null : current);
      if (result && targets.has(result.id)) setCopied(NO_COPIES);
      setBatchResults((current) => current.filter((item) => !targets.has(item.id)));
      setSelectedIds((current) => setScopeSelection(current, ids, false));
      setBatchSelectedIds((current) => setScopeSelection(current, ids, false));
      notify(`${ids.length} ${ids.length === 1 ? "invoice" : "invoices"} deleted permanently`);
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
    const payload = { app: "optigen", exportedAt: new Date().toISOString(), ...data };
    const url = URL.createObjectURL(new Blob([JSON.stringify(payload, null, 2)], { type: "application/json" }));
    const link = document.createElement("a");
    link.href = url;
    link.download = `optigen-backup-${new Date().toISOString().slice(0, 10)}.json`;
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
        await Promise.all([pendingPatch.current, pendingDrafts.current]);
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
      setBatchSelectedIds(new Set());
      setHistoryView("all");
      setFocusedHistoryGroupId(null);
      setGeneratedBatchId(null);
      setQuickDone(null);
      adoptDrafts(data.drafts);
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
      setSelectedIds(new Set()); setBatchSelectedIds(new Set()); setHistoryView("all"); setFocusedHistoryGroupId(null); setGeneratedBatchId(null); setBatchResults([]); setQuickDone(null);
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
      adoptDrafts((await refreshFromDb(true)).drafts);
    } catch (error) { notify(errorText(error, "Could not import this device’s data."), true); }
  }

  const parseState = !importText.trim() ? "" : parsed.errors.length ? "err" : "ok";

  function changeTab(next: Tab) {
    if (next === "queue") openQueue();
    else setTab(next);
  }

  /** Shows a saved record's two prompts on the Generate view. */
  function openPrompts(item: Generation) {
    setPreviewNext(false);
    setResult(item);
    setCopied(NO_COPIES);
    setFormMode("single");
    setTab("generate");
    window.setTimeout(() => document.getElementById("prompt-1")?.scrollIntoView({ block: "nearest", behavior: "smooth" }), 60);
  }

  // Read once per render: the menu entry simply opens the install dialog, which
  // explains the native prompt, the iOS Share-sheet route, or the browser menu.
  const installSnapshot = installState();
  const installHint = installSnapshot.installed ? "installed" : installSnapshot.canPrompt ? "ready" : installSnapshot.iosManual ? "iOS" : "help";

  // Rare, whole-workspace actions live behind one labelled menu instead of a row of look-alike icons.
  const topMenu: MenuItem[] = [
    { kind: "label", label: "Workspace" },
    { icon: <Cloud size={15} />, label: mode === "db" ? "Shared workspace…" : "Share across devices…", hint: mode === "db" ? "connected" : undefined, onSelect: () => setSyncOpen(true) },
    { icon: <RefreshCw size={15} />, label: "Refresh data", hint: "R", onSelect: () => void manualRefresh(), disabled: refreshing },
    { kind: "rule" },
    { kind: "label", label: "Records" },
    { icon: <Archive size={15} />, label: "Archive", hint: archivedHistory.length ? `${archivedHistory.length}` : "empty", onSelect: () => { setTab("history"); changeHistoryView("archive"); } },
    { kind: "rule" },
    { kind: "label", label: "Backup" },
    { icon: <Download size={15} />, label: "Download backup file", onSelect: () => void exportBackup(), disabled: mode === "loading" },
    { icon: <Upload size={15} />, label: "Restore from backup…", onSelect: () => fileRef.current?.click(), disabled: !canEdit || busy },
    { kind: "rule" },
    { kind: "label", label: "App" },
    { icon: <Download size={15} />, label: "Install app", hint: installHint, onSelect: () => setInstallOpen(true), disabled: installHint === "installed" },
    { kind: "rule" },
    { kind: "label", label: "Help" },
    { icon: <Keyboard size={15} />, label: "Keyboard shortcuts", hint: "?", onSelect: () => setShortcutsOpen(true) },
  ];

  const batchSpan =
    currentBatchRecords.length > 1
      ? `#${currentBatchRecords[0].invoiceNumber}–${currentBatchRecords[currentBatchRecords.length - 1].invoiceNumber}`
      : currentBatchRecords.length === 1
        ? `#${currentBatchRecords[0].invoiceNumber}`
        : "";

  // One form, two places: the Generate tab and the Generate window on History (never both at once).
  const generateForm = (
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
        enterKeyHint="go"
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

        <div className={`eyes ${eyeEdit || !head ? "is-open" : ""}`}>
          <div className="eyes-head">
            <button type="button" role="switch" aria-checked={eyeEdit} className="switch-row eyes-toggle" onClick={toggleEyeEdit}
              title={eyeEdit ? "Hide the eye values" : "Show and change the eye values this generation uses"}>
              <span className="switch" aria-hidden="true" />
              <span>Edit eye values</span>
            </button>
            <span className="eyes-actions">
              {head?.isSample && <span className="eyes-sample" title="Only the built-in sample values are queued">sample</span>}
              <span className={`count ${queue.length <= 3 ? "low" : ""}`}>{queue.length} left</span>
              <button type="button" className="mini" onClick={openQueue}>
                <Plus size={12} /> Add
              </button>
            </span>
          </div>
          {!head ? (
            <div className="eyes-empty">
              <span>Nothing queued</span>
              <button type="button" className="btn primary" onClick={openQueue}>
                <ClipboardPaste size={14} /> Paste values
              </button>
            </div>
          ) : eyeEdit && (
            <div className="eyes-list">
              {eyeSets.map((entry, index) => {
                const values = eyeDrafts[entry.id] ?? entry.prescription;
                return (
                  <EyeEditor
                    key={entry.id}
                    idPrefix={`eye-${entry.id}`}
                    values={values}
                    invalid={eyeDrafts[entry.id] ? invalidEyeFields(values) : []}
                    caption={formMode === "batch" ? <><b className="num">{index + 1}</b><span>{detected[index] ?? "Next name"}</span></> : undefined}
                    status={index === 0 ? (
                      <span className={`eye-state ${eyeState}`}>
                        {eyeState === "saving" ? "Saving…" : eyeState === "saved" ? "Saved" : eyeState === "error" ? "Not saved"
                          : formMode === "batch" ? "Autosaves" : <>Used for <span className="num">#{invoice || "?"}</span></>}
                      </span>
                    ) : undefined}
                    onChange={(field, value) => changeEye(entry.id, field, value)}
                    onKeyDown={settleOnEnter}
                  />
                );
              })}
              {formMode === "batch" && detected.length > queue.length && <p className="eyes-more">Only {queue.length} sets are queued.</p>}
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
  );

  return (
    <div className="app">
      <header className="topbar">
        <div className="topbar-left">
          <div className="app-brand">
            <svg className="app-brand-mark" viewBox="0 0 32 32" fill="none" aria-hidden="true">
              <rect width="32" height="32" rx="7" fill="#2f5fff" />
              <g stroke="#fff" strokeWidth="2.2" strokeLinecap="round">
                <circle cx="10.5" cy="16.5" r="3.6" />
                <circle cx="21.5" cy="15.5" r="3.6" />
                <path d="M14.1 16.9 15.6 16.3M3 15.5l3.9-1.8M25.2 14.2l3.8-1.7" />
              </g>
            </svg>
            <h1 className="app-brand-name">Optigen</h1>
          </div>
          <span className="view-title">{tab === "generate" ? "Add" : tab === "queue" ? "Eye Value" : "Records"}</span>
          <ViewTabs tab={tab} onChange={changeTab} queueCount={queue.length} historyCount={activeHistory.length} loading={mode === "loading"} placement="top" />
        </div>

        <div className="topbar-right">
          {tab === "history" && (
            <button type="button" className="btn primary quick-trigger" onClick={openQuick} disabled={mode === "loading"} aria-haspopup="dialog"
              title="Generate a prompt without leaving Records (G)" aria-label="Generate a prompt here">
              <Zap size={15} aria-hidden="true" /><span>New prompt</span>
            </button>
          )}
          <InstallButton />
          <button type="button" className={`conn-pill ${mode === "offline" ? "is-offline" : mode === "db" ? "is-shared" : mode === "loading" ? "is-loading" : "is-local"}`}
            onClick={() => setSyncOpen(true)}
            title={mode === "offline" ? "Shared database unavailable. Click to reconnect." : mode === "db" ? "Shared across devices. Click for details." : mode === "loading" ? "Loading…" : "Saved in this browser only. Click to share across devices."}
            aria-label={mode === "offline" ? "Offline. Shared database unavailable" : mode === "db" ? "Shared storage connected" : mode === "loading" ? "Loading" : "Local only storage"}>
            <span className="conn-dot" aria-hidden="true" />
            {mode === "db" ? <Database size={13} aria-hidden="true" /> : mode === "offline" ? <Cloud size={13} aria-hidden="true" /> : <HardDrive size={13} aria-hidden="true" />}
            <span className="conn-text">{mode === "loading" ? "Loading" : mode === "db" ? "Shared" : mode === "offline" ? "Offline" : "Local only"}</span>
          </button>
          <button type="button" className={`icon-btn refresh-btn ${refreshing ? "is-spinning" : ""}`} onClick={() => void manualRefresh()} disabled={refreshing} title="Refresh data (R)" aria-label="Refresh data" aria-busy={refreshing}>
            <RefreshCw size={15} />
          </button>
          <ActionMenu label="More options" triggerClassName="icon-btn" trigger={<MoreHorizontal size={16} />} items={topMenu} />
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
                {generateForm}

                <section className="out" aria-label="Prompts">
                  {formMode === "single" ? (
                    <>
                      <div className="out-bar">
                        <div className="out-bar-main">
                        <div className={`status ${shownResult ? "ready status-with-tags" : ""}`} role="status">
                          {shownResult ? (
                            <>
                              <Check size={15} aria-hidden="true" />
                              <span className="invoice-tag-group">
                                <span className="num">#{shownResult.invoiceNumber}</span>
                                <TagCapsules tags={shownResult.tags ?? []} colors={tagColors} limit={2} editLabel={`Edit tags for invoice ${shownResult.invoiceNumber}`}
                                  onEdit={canEdit && !busy ? () => setTagTarget({ kind: "record", id: shownResult.id }) : undefined} />
                              </span>
                              {editingId === shownResult.id ? (
                                <RecordEditor
                                  id={shownResult.id}
                                  name={editingName}
                                  date={editingDate}
                                  onNameChange={setEditingName}
                                  onDateChange={setEditingDate}
                                  onSave={() => void saveEditRecord(shownResult.id)}
                                  onCancel={() => setEditingId(null)}
                                  compact
                                />
                              ) : (
                                <>
                                  <span className="status-name">{shownResult.name}</span>
                                  <button
                                    type="button"
                                    className="status-date-pill num"
                                    onClick={() => startEditRecord(shownResult, "date")}
                                    disabled={!canEdit || busy}
                                    aria-label={`Edit prompt date ${formatDates(shownResult.date).invoice}`}
                                    title="Edit prompt date and rebuild prompts"
                                  >
                                    <CalendarDays size={12} aria-hidden="true" />
                                    <span>{formatDates(shownResult.date).invoice}</span>
                                  </button>
                                  <button
                                    type="button"
                                    className={`status-name-copy ${flash === `name-result-${shownResult.id}` ? "is-copied" : ""}`}
                                    onClick={() => void copyName(shownResult.name, `result-${shownResult.id}`)}
                                    aria-label={`Copy name ${shownResult.name}`}
                                    title="Copy name"
                                  >
                                    {flash === `name-result-${shownResult.id}` ? <Check size={13} /> : <Copy size={13} />}
                                  </button>
                                  <button
                                    type="button"
                                    className="status-name-copy"
                                    onClick={() => startEditRecord(shownResult, "name")}
                                    disabled={!canEdit || busy}
                                    aria-label={`Edit name and date for ${shownResult.name}`}
                                    title="Edit name and date (rebuilds prompts)"
                                  >
                                    <Pencil size={13} />
                                  </button>
                                </>
                              )}
                            </>
                          ) : (
                            <span>{previewNext ? <>Live preview · next <span className="num">#{invoice || "?"}</span></> : "Preview"}</span>
                          )}
                        </div>
                        {shownResult && <WorkStatus item={shownResult} onToggle={setWorkStatus} />}
                        {previewNext && result && (
                          <button type="button" className="mini" onClick={() => setPreviewNext(false)} title="Back to the last generated prompts">
                            Show <span className="num">#{result.invoiceNumber}</span>
                          </button>
                        )}
                        </div>
                        {canUndo && shownResult && (
                          <button type="button" className="btn" disabled={busy} onClick={() => void handleUndo()} title="Take back this generation: restores its eye values and invoice number">
                            <Undo2 size={15} /> Undo
                          </button>
                        )}
                      </div>

                      <div className={`out-cards ${shownResult?.done ? "is-complete" : ""}`}>
                        <PromptCard
                          step={1}
                          title="Invoice"
                          tag="no P.D"
                          text={shown.promptOne}
                          ready={shownResult !== null}
                          copied={isCopied("p1")}
                          next={nextCopy === "p1"}
                          onCopy={() => void copyPrompt("p1")}
                        />
                        <PromptCard
                          step={2}
                          title="Prescription"
                          tag="P.D + remark"
                          text={shown.promptTwo}
                          ready={shownResult !== null}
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
                          onScope={(checked) => setBatchSelectedIds((current) => setScopeSelection(current, scopeIds, checked))}
                          onClear={clearSelection} onCopy={(kind) => void copySelected(kind)}
                          onStatus={handleBulkStatus} aiSelectedCount={aiSelectedCount} doneSelectedCount={doneSelectedCount} paidSelectedCount={paidSelectedCount}
                          onTags={openBulkTagEditor}
                          onEditDate={openBulkDateEditor}
                          onArchive={() => archiveRecords(selectedRecords.map((item) => item.id), true)}
                          onExport={exportSelected} onDelete={() => void deleteSelected()} />
                        <ul className={`batch-list ${dragSelecting === "batch" ? "is-drag-selecting" : ""}`}
                          tabIndex={0} aria-label="Generated batch records"
                          onKeyDown={(event) => handleSelectionKey(event, "batch", visibleBatchIds)}
                          onPointerDown={(event) => startSelectionDrag(event, "batch", visibleBatchIds)}
                          onPointerMove={moveSelectionDrag} onPointerUp={finishSelectionDrag}
                          onPointerCancel={(event) => endSelectionDrag(event.pointerId)}
                          onLostPointerCapture={(event) => endSelectionDrag(event.pointerId)}>
                          {currentBatchRecords.map((item, index) => {
                            const open = expanded === item.id;
                            return (
                              <li className={`batch-item ${item.done ? "is-complete" : ""} ${activeSelection.has(item.id) ? "is-selected" : ""}`} data-select-id={item.id} key={item.id}>
                                <div className="batch-line">
                                  <label className="bulk-row-label"><input type="checkbox" className="bulk-checkbox" checked={activeSelection.has(item.id)} disabled={busy}
                                    onPointerDown={(event) => { checkboxClickRef.current = { id: item.id, scope: "batch", shift: event.shiftKey }; }}
                                    onChange={(event) => handleCheckboxChange(event, item.id, "batch")}
                                    aria-label={`Select invoice ${item.invoiceNumber}, ${item.name}`} /></label>
                                  {editingId === item.id ? (
                                    <div className="batch-editor-wrap">
                                      <RecordEditor
                                        id={item.id}
                                        name={editingName}
                                        date={editingDate}
                                        onNameChange={setEditingName}
                                        onDateChange={setEditingDate}
                                        onSave={() => void saveEditRecord(item.id)}
                                        onCancel={() => setEditingId(null)}
                                        compact
                                      />
                                    </div>
                                  ) : (
                                    <>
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

                                      <span className="batch-row-tools batch-result-name-copy">
                                        <button
                                          type="button"
                                          className={`name-copy-btn ${flash === `name-generated-${item.id}` ? "is-copied" : ""}`}
                                          onClick={() => void copyName(item.name, `generated-${item.id}`)}
                                          title={`Copy name ${item.name}`}
                                          aria-label={`Copy name ${item.name}`}
                                        >
                                          {flash === `name-generated-${item.id}` ? <Check size={13} /> : <Copy size={13} />}
                                        </button>
                                        <button
                                          type="button"
                                          className="name-copy-btn"
                                          onClick={() => startEditRecord(item, "name")}
                                          disabled={!canEdit || busy}
                                          title="Edit name and date (rebuilds prompts)"
                                          aria-label={`Edit name and date for ${item.name}`}
                                        >
                                          <Pencil size={12} />
                                        </button>
                                      </span>
                                    </>
                                  )}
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
                        <button type="button" className="btn" onClick={() => updateImportText("")}>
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
                    onChange={(e) => { lastEdit.current = Date.now(); updateImportText(e.target.value); }}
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
                    {importText.length > MAX_SHARED_IMPORT_DRAFT ? " · Large paste is saved only on this device until added." : ""}
                  </p>
                </section>

                <section className="card">
                  <header className="card-head">
                    <span className="card-title">
                      <Layers3 size={15} aria-hidden="true" /> Eye Value <span className="count">{queue.length}</span>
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
                          <tr><td colSpan={5} className="empty">No eye values queued yet.</td></tr>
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
                                  <button type="button" className="icon-btn danger" disabled={busy || !canEdit} onClick={() => void removeQueue(item.id)} title="Remove" aria-label={`Remove eye value set ${index + 1}`}>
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
                      aria-label="Search records"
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
                    <span className="result-count" aria-live="polite" data-testid="history-result-count">
                      <span className="num">{filteredHistory.length}</span>
                      {filtersActive && <> of <span className="num">{historyForSearch.length}</span></>}
                      {` ${filteredHistory.length === 1 && !filtersActive ? "record" : "records"}`}
                      {historyView === "batch" && <>
                        {" · "}<span className="num">{filteredGenerationGroupCount}</span>
                        {filteredGenerationGroupCount !== generationGroups.length && <> of <span className="num">{generationGroups.length}</span></>}
                        {` ${generationGroups.length === 1 ? "batch" : "batches"}`}
                        {withinBatchOrder === "tags" && <> · <span className="num">{globalTagGroups.length}</span> {globalTagGroups.length === 1 ? "tag group" : "tag groups"}</>}
                      </>}
                    </span>
                    {filtersActive && <button type="button" className="mini" onClick={clearSearch}>Clear filters</button>}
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

                <BatchActions scopeLabel={historyView === "archive" ? "Select all matching archived" : "Select all matching"} scopeCount={scopeIds.length} scopeSelected={scopeSelected}
                  selectedCount={selectedRecords.length} saving={bulkSaving || tagSaving} canChange={canEdit && !busy} copied={flash?.startsWith("selected-") ? flash.slice(9) : null}
                  view={historyView} onViewChange={changeHistoryView} batchCount={generationGroups.length} archivedCount={archivedHistory.length}
                  withinBatchOrder={withinBatchOrder} onBatchOrderChange={(order) => {
                    endSelectionDrag();
                    selectionAnchorRef.current.history = null;
                    setWithinBatchOrder(order);
                    setHistoryShown(HISTORY_PAGE);
                  }}
                  canSaveBatch={historyView === "all" && selectedRecords.every((item) => !item.batchId)}
                  onScope={(checked) => setSelectedIds((current) => setScopeSelection(current, scopeIds, checked))}
                  onClear={clearSelection} onCopy={(kind) => void copySelected(kind)} onCreateBatch={() => void createBatchFromSelection()}
                  onStatus={handleBulkStatus} aiSelectedCount={aiSelectedCount} doneSelectedCount={doneSelectedCount} paidSelectedCount={paidSelectedCount}
                  onTags={openBulkTagEditor}
                  onEditDate={openBulkDateEditor}
                  onArchive={() => archiveRecords(selectedRecords.map((item) => item.id), historyView !== "archive")}
                  onExport={exportSelected} onDelete={() => void deleteSelected()} />
                {historyView === "batch" && !filtersActive && (
                  <RecordStackLanding
                    records={activeHistory}
                    stacks={generationGroups}
                    tagGroups={tagStackSummaries}
                    archivedCount={archivedHistory.length}
                    colors={tagColors}
                    onNewPrompt={openQuick}
                    onSearch={() => searchRef.current?.focus()}
                    onViewAll={() => changeHistoryView("all")}
                    onOpenStack={chooseBatch}
                    onOpenTag={(tag) => { setTagFilter(`tag:${tagKey(tag)}`); setHistoryShown(HISTORY_PAGE); }}
                  />
                )}
                <div className={`hist-list ${historyView === "batch" ? "is-grouped" : ""} ${dragSelecting === "history" ? "is-drag-selecting" : ""}`}
                  role="table" tabIndex={0} aria-label="Saved records" aria-colcount={8}
                  onKeyDown={(event) => handleSelectionKey(event, "history", visibleHistoryIds)}
                  onPointerDown={(event) => startSelectionDrag(event, "history", visibleHistoryIds)}
                  onPointerMove={moveSelectionDrag} onPointerUp={finishSelectionDrag}
                  onPointerCancel={(event) => endSelectionDrag(event.pointerId)}
                  onLostPointerCapture={(event) => endSelectionDrag(event.pointerId)}>
                  <div className="hist-head" role="row">
                    <span className="hist-check" role="columnheader"><span className="sr-only">Select</span></span>
                    <span className="hist-invoice" role="columnheader">Invoice</span>
                    <span className="hist-buyer" role="columnheader">Buyer</span>
                    <span className="hist-meta" role="presentation">
                      <span className="hist-date" role="columnheader">Invoice date</span>
                      <span className="hist-remark" role="columnheader">Remark</span>
                    </span>
                    <span className="hist-status" role="columnheader">Status</span>
                    <span className="hist-copy" role="columnheader">Copy</span>
                    <span className="hist-more" role="columnheader"><span className="sr-only">More actions</span></span>
                  </div>
                      {filteredHistory.length === 0 ? (
                        <div className="hist-empty" role="row">
                          <div className="empty" role="cell">
                            {historyView === "archive" && archivedHistory.length === 0 ? (
                              <div className="empty-search"><Archive size={20} aria-hidden="true" /><strong>Archive is empty</strong><span>Archive records to keep them without cluttering Records. You can restore them here later.</span>
                                <button type="button" className="btn" onClick={() => changeHistoryView("all")}>Show all records</button></div>
                            ) : history.length === 0 ? (
                              <div className="empty-search"><Zap size={20} aria-hidden="true" /><strong>Nothing generated yet</strong><span>Generated records appear here with their prompts, status and notes.</span>
                                <button type="button" className="btn" onClick={() => setTab("generate")}><Zap size={14} /> Go to Add</button></div>
                            ) : historyView !== "archive" && activeHistory.length === 0 ? (
                              <div className="empty-search"><Archive size={20} aria-hidden="true" /><strong>No active invoices</strong><span>Your invoices are safe in Archive.</span>
                                <button type="button" className="btn" onClick={() => changeHistoryView("archive")}>View archive</button></div>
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
                          </div>
                        </div>
                      ) : (
                        historyDisplayRows.map((row, rowIndex) => {
                          if (row.kind === "batch") return <HistoryGroupHeading key={row.key} group={row.group} selectedIds={selectedIds} disabled={busy}
                            onSelect={(ids, checked) => setSelectedIds((current) => setScopeSelection(current, ids, checked))} />;
                          if (row.kind === "global-tag") return <HistoryTagHeading key={row.key} group={row.group} selectedIds={selectedIds} disabled={busy} colors={tagColors}
                            onSelect={(ids, checked) => setSelectedIds((current) => setScopeSelection(current, ids, checked))} />;
                          if (row.kind === "tag-batch") return <HistoryTagBatchHeading key={row.key} group={row.group} tagGroupKey={row.tagKey} selectedIds={selectedIds} disabled={busy}
                            onSelect={(ids, checked) => setSelectedIds((current) => setScopeSelection(current, ids, checked))} />;
                          const { item, name: nameRanges, remark: remarkRanges, note: noteRanges, invoice: invoiceRanges, dateHit } = row.hit;
                          const selected = activeSelection.has(item.id);
                          const expanded = activityId === item.id || openNoteId === item.id;
                          const activeTagKeys = row.kind === "record" ? row.activeTagKeys ?? [] : [];
                          const rowTags = (item.tags ?? []).filter((tag) => !activeTagKeys.some((key) => key === tagKey(tag)));
                          const rowMenu: MenuItem[] = [
                            { icon: <ArrowUpRight size={15} />, label: "Open prompts", onSelect: () => openPrompts(item) },
                            { icon: <Copy size={15} />, label: "Copy buyer name", onSelect: () => void copyName(item.name, `history-${item.id}`) },
                            { kind: "rule" },
                            { icon: <Pencil size={15} />, label: "Edit name…", hint: "rebuilds prompts", onSelect: () => startEditRecord(item, "name"), disabled: !canEdit || busy },
                            { icon: <CalendarDays size={15} />, label: "Edit date…", hint: "rebuilds prompts", onSelect: () => startEditRecord(item, "date"), disabled: !canEdit || busy },
                            { icon: <Tag size={15} />, label: item.tags?.length ? "Edit tags…" : "Add tags…", onSelect: () => setTagTarget({ kind: "record", id: item.id }), disabled: !canEdit || busy },
                            { icon: <StickyNote size={15} />, label: item.note ? "Edit note" : "Add note", onSelect: () => toggleNote(item), active: openNoteId === item.id },
                            { icon: <Clock3 size={15} />, label: "Activity log", onSelect: () => setActivityId((id) => id === item.id ? null : item.id), active: activityId === item.id },
                            ...(!item.archived ? [{ icon: <Users size={15} />, label: "Show its batch", onSelect: () => chooseBatch(generationGroupId(item)) } satisfies MenuItem] : []),
                            { kind: "rule" },
                            { icon: item.archived ? <ArchiveRestore size={15} /> : <Archive size={15} />, label: item.archived ? "Restore to Records" : "Archive record", onSelect: () => archiveRecords([item.id], !item.archived), disabled: busy || !canEdit || bulkSaving || tagSaving },
                            { icon: <Trash2 size={15} />, label: "Delete permanently…", onSelect: () => void removeHistory(item.id), danger: true, disabled: busy || !canEdit },
                          ];
                          return (
                          <Fragment key={row.key}>
                          <article className={`hist-row ${historyView === "batch" ? "is-grouped" : ""} ${item.archived ? "is-archived" : item.done ? "is-complete" : ""} ${selected ? "is-selected" : ""} ${expanded ? "is-expanded" : ""}`} data-invoice={item.invoiceNumber} data-select-id={item.id} role="row" aria-selected={selected}>
                            <label className="hist-check bulk-row-label" role="cell"><input type="checkbox" className="bulk-checkbox" checked={selected}
                              disabled={busy} onPointerDown={(event) => { checkboxClickRef.current = { id: item.id, scope: "history", shift: event.shiftKey }; }}
                              onChange={(event) => handleCheckboxChange(event, item.id, "history")}
                              aria-label={`Select invoice ${item.invoiceNumber}, ${item.name}`} /></label>

                            <div className="hist-invoice" role="cell">
                              <span className="invoice-id num">#<Highlight text={String(item.invoiceNumber)} ranges={invoiceRanges} /></span>
                              <AddedDate item={item} open={activityId === item.id} toggle={() => setActivityId((id) => id === item.id ? null : item.id)} />
                            </div>

                            <div className="hist-buyer" role="cell">
                              {editingId === item.id ? (
                                <RecordEditor
                                  id={item.id}
                                  name={editingName}
                                  date={editingDate}
                                  onNameChange={setEditingName}
                                  onDateChange={setEditingDate}
                                  onSave={() => void saveEditRecord(item.id)}
                                  onCancel={() => setEditingId(null)}
                                />
                              ) : (
                                <div className="hist-name-line">
                                  <button type="button" className="hist-name" onClick={() => openPrompts(item)} title="Open both prompts for this invoice">
                                    <span className="hist-name-text"><Highlight text={item.name} ranges={nameRanges} /></span>
                                    <ArrowUpRight size={13} className="hist-name-arrow" aria-hidden="true" />
                                  </button>
                                  <TagCapsules tags={rowTags} colors={tagColors} limit={3}
                                    editLabel={`${item.tags?.length ? "Edit" : "Add"} tags for invoice ${item.invoiceNumber}`}
                                    onEdit={canEdit && !busy ? () => setTagTarget({ kind: "record", id: item.id }) : undefined} />
                                  <span className="hist-name-tools">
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
                                      onClick={() => startEditRecord(item, "name")}
                                      disabled={!canEdit || busy}
                                      title="Edit name and date (rebuilds prompts)"
                                      aria-label={`Edit name and date for ${item.name}`}
                                    >
                                      <Pencil size={12} />
                                    </button>
                                  </span>
                                </div>
                              )}
                              {item.note && (
                                <button type="button" className={`history-note-preview ${openNoteId === item.id ? "is-open" : ""}`} title="Open note" onClick={() => toggleNote(item)}
                                  aria-expanded={openNoteId === item.id} aria-controls={`note-${item.id}`}>
                                  <StickyNote size={11} aria-hidden="true" />
                                  <span><Highlight text={item.note} ranges={noteRanges} /></span>
                                </button>
                              )}
                              {item.archived && <span className="archive-stamp"><Archive size={12} aria-hidden="true" />
                                {item.archivedAt && !Number.isNaN(Date.parse(item.archivedAt))
                                  ? <>Archived <time dateTime={item.archivedAt}>{new Date(item.archivedAt).toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" })}</time></>
                                  : "Archived"}
                              </span>}
                            </div>

                            <div className="hist-meta" role="presentation">
                              <span className="hist-date num" role="cell">
                                {editingId === item.id ? (
                                  <span>{isValidDate(editingDate) ? formatDates(editingDate).invoice : formatDates(item.date).invoice}</span>
                                ) : (
                                  <button
                                    type="button"
                                    className="hist-date-btn"
                                    onClick={() => startEditRecord(item, "date")}
                                    disabled={!canEdit || busy}
                                    title="Edit prompt date and rebuild prompts"
                                    aria-label={`Edit prompt date ${formatDates(item.date).invoice} for invoice ${item.invoiceNumber}`}
                                  >
                                    {dateHit ? <mark className="hl">{formatDates(item.date).invoice}</mark> : formatDates(item.date).invoice}
                                  </button>
                                )}
                              </span>
                              <span className="hist-remark" role="cell" title={item.remark}><Highlight text={item.remark} ranges={remarkRanges} /></span>
                            </div>

                            <div className="hist-status" role="cell"><WorkStatus item={item} onToggle={setWorkStatus} /></div>

                            <div className="hist-copy" role="cell">
                              <button type="button" className={`copy-btn ${flash === `p1-${item.id}` ? "done" : ""}`} onClick={() => void copyFromHistory(item, "p1")} title="Copy prompt 1 (invoice)" aria-label={`Copy prompt 1 of invoice ${item.invoiceNumber}`}>
                                {flash === `p1-${item.id}` ? <Check size={13} /> : <Copy size={13} />}<span><span className="copy-btn-word">{flash === `p1-${item.id}` ? "Copied" : "Prompt"} </span><span className="copy-btn-short">P</span><b className="num">1</b></span>
                              </button>
                              <button type="button" className={`copy-btn ${flash === `p2-${item.id}` ? "done" : ""}`} onClick={() => void copyFromHistory(item, "p2")} title="Copy prompt 2 (name)" aria-label={`Copy prompt 2 of invoice ${item.invoiceNumber}`}>
                                {flash === `p2-${item.id}` ? <Check size={13} /> : <Copy size={13} />}<span><span className="copy-btn-word">{flash === `p2-${item.id}` ? "Copied" : "Prompt"} </span><span className="copy-btn-short">P</span><b className="num">2</b></span>
                              </button>
                            </div>

                            <div className="hist-more" role="cell">
                              {item.note && !openNoteId && <span className="sr-only">Has note.</span>}
                              <ActionMenu label={`More actions for invoice ${item.invoiceNumber}`} triggerClassName={`icon-btn hist-more-btn ${item.note ? "has-note" : ""}`}
                                trigger={<><MoreHorizontal size={16} />{item.note && <span className="note-indicator" aria-hidden="true" />}</>} items={rowMenu} />
                            </div>
                          </article>
                          {activityId === item.id && <div className={`hist-expand ${item.archived ? "is-archived" : item.done ? "is-complete" : ""}`} role="row">
                            <div role="cell"><InvoiceActivity item={item} close={() => setActivityId(null)} /></div>
                          </div>}
                          {openNoteId === item.id && (
                            <div className={`hist-expand ${item.archived ? "is-archived" : item.done ? "is-complete" : ""}`} id={`note-${item.id}`} role="row">
                              <div role="cell">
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
                              </div>
                            </div>
                          )}
                          </Fragment>
                          );
                        })
                      )}
                </div>
                {historyForSearch.length > 0 && (
                  <div className="hist-foot">
                    <span className="hist-foot-note" data-testid="history-page-count">
                      {historyView === "batch" && withinBatchOrder === "tags" ? <>
                        Showing <span className="num">{visibleHistoryIds.length}</span>
                        {visibleHistoryIds.length < filteredHistory.length && <> of <span className="num">{filteredHistory.length}</span></>}
                        {" unique "}{filtersActive ? "matching " : ""}{filteredHistory.length === 1 ? "record" : "records"}
                        {" across "}<span className="num">{displayedGroupCount}</span>
                        {displayedGroupCount < filteredGenerationGroupCount && <> of <span className="num">{filteredGenerationGroupCount}</span></>}
                        {" "}{filteredGenerationGroupCount === 1 ? "batch" : "batches"}{" and "}
                        <span className="num">{visibleGlobalTagGroups.length}</span>
                        {visibleGlobalTagGroups.length < globalTagGroups.length && <> of <span className="num">{globalTagGroups.length}</span></>}
                        {" "}{globalTagGroups.length === 1 ? "tag group" : "tag groups"}
                        {visibleRecordRowCount > visibleHistoryIds.length && <> · <span className="num">{visibleRecordRowCount}</span> tag placements</>}
                      </> : <>
                        Showing {visibleHistoryIds.length === filteredHistory.length ? "all " : ""}<span className="num">{visibleHistoryIds.length}</span>
                        {visibleHistoryIds.length < filteredHistory.length && <> of <span className="num">{filteredHistory.length}</span></>}
                        {filtersActive ? " matching" : historyView === "archive" ? " archived" : ""} {filteredHistory.length === 1 ? "record" : "records"}
                        {historyView === "batch" && <> in <span className="num">{displayedGroupCount}</span>
                          {displayedGroupCount < filteredGenerationGroupCount && <> of <span className="num">{filteredGenerationGroupCount}</span></>}
                          {` ${filteredGenerationGroupCount === 1 ? "batch" : "batches"}`}</>}
                      </>}
                    </span>
                    {totalRecordRowCount > visibleRecordRowCount && (
                      <button type="button" className="btn" onClick={() => setHistoryShown((shown) => shown + HISTORY_PAGE)}>
                        <ChevronDown size={14} /> Show more (<span className="num">{totalRecordRowCount - visibleRecordRowCount}</span> {historyView === "batch" && withinBatchOrder === "tags" ? "tag placements" : "records"} remaining)
                      </button>
                    )}
                    {historyView !== "batch" && (historyView === "archive" ? archivedHistory.length : activeHistory.length) > 0 && (
                      <button type="button" className="hist-clear-all" disabled={busy || !canEdit} onClick={() => void removeHistory()}
                        title={historyView === "archive" ? "Permanently delete every archived invoice" : "Permanently delete active invoices; archived ones are kept"}>
                        <Trash2 size={13} /> {historyView === "archive" ? "Empty archive…" : "Delete active records…"}
                      </button>
                    )}
                  </div>
                )}
              </section>
            )}
          </>
        )}
      </main>
      <ViewTabs tab={tab} onChange={changeTab} queueCount={queue.length} historyCount={activeHistory.length} loading={mode === "loading"} placement="bottom" />

      {shortcutsOpen && <ShortcutGuide onClose={() => setShortcutsOpen(false)} />}
      {installOpen && <InstallDialog onClose={() => setInstallOpen(false)} />}
      <InstallBanner onOpen={() => setInstallOpen(true)} />
      {quickOpen && tab === "history" && (
        <QuickDialog title={<><Zap size={16} aria-hidden="true" /> Add</>} onClose={closeQuick}>
          {quickResult && (
            <div className="quick-result" role="status">
              <span className="quick-result-name">
                <Check size={14} aria-hidden="true" />
                <b className="num">#{quickResult.invoiceNumber}</b>
                <span>{quickResult.name}</span>
              </span>
              <span className="quick-result-actions">
                {(["p1", "p2"] as const).map((which) => {
                  const done = copied.id === quickResult.id && copied[which];
                  const step = which === "p1" ? 1 : 2;
                  return (
                    <button type="button" key={which} className={`copy-btn ${done ? "done" : ""}`} onClick={() => void copyQuick(quickResult, which)}
                      title={`Copy prompt ${step}`} aria-label={`Copy prompt ${step} of invoice ${quickResult.invoiceNumber}`}>
                      {done ? <Check size={13} /> : <Copy size={13} />}<span>{done ? "Copied" : "Prompt"} <b className="num">{step}</b></span>
                    </button>
                  );
                })}
                {canUndo && (
                  <button type="button" className="icon-btn quick-undo" disabled={busy} onClick={() => void handleUndo()}
                    title="Undo: restores its eye values and invoice number" aria-label={`Undo invoice ${quickResult.invoiceNumber}`}>
                    <Undo2 size={14} />
                  </button>
                )}
              </span>
            </div>
          )}
          {generateForm}
        </QuickDialog>
      )}
      {bulkDateTarget && (
        <QuickDialog title={<><CalendarDays size={16} aria-hidden="true" /> Edit prompt date</>} onClose={() => setBulkDateTarget(null)}>
          <form className="bulk-date-form" onSubmit={saveBulkDateEdit}>
            <p className="hint">
              Update the prompt date on <strong className="num">{bulkDateTarget.length}</strong> selected{" "}
              {bulkDateTarget.length === 1 ? "invoice" : "invoices"}. Rebuilds both Prompt 1 and Prompt 2.
            </p>
            <div className="field">
              <label className="lbl" htmlFor="bulk-date-input">
                <CalendarDays size={14} aria-hidden="true" /> New prompt date
                <span className="meta num">{formatDates(bulkDateValue).invoice}</span>
              </label>
              <div className="inp">
                <input
                  id="bulk-date-input"
                  type="date"
                  value={bulkDateValue}
                  aria-label="New prompt date"
                  onChange={(event) => setBulkDateValue(event.target.value)}
                />
              </div>
            </div>
            <div className="bulk-date-actions">
              <button type="button" className="btn" onClick={() => setBulkDateTarget(null)}>Cancel</button>
              <button type="submit" className="btn primary" disabled={!isValidDate(bulkDateValue) || busy}>
                <Check size={15} /> Update date
              </button>
            </div>
          </form>
        </QuickDialog>
      )}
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
          {toast.action && (
            <button type="button" className="toast-action" onClick={() => { const run = toast.action?.run; setToast(null); run?.(); }}>
              {toast.action.label}
            </button>
          )}
          <button type="button" onClick={() => setToast(null)} aria-label="Dismiss">
            <X size={14} />
          </button>
        </div>
      )}
    </div>
  );
}
