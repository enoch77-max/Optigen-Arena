"use client";

import { useEffect, useId, useMemo, useRef, useState } from "react";
import type { FormEvent } from "react";
import { Check, LoaderCircle, Minus, Plus, Tag, X } from "lucide-react";
import { diffTags, extendTagLibrary, MAX_TAG_LENGTH, MAX_TAG_LIBRARY, MAX_TAGS_PER_RECORD, normalizeTag, normalizeTagList, tagKey, tagStyle, type TagDefinition } from "../lib/tags";
import "./tags.css";

export type TagColors = ReadonlyMap<string, number>;

type CapsuleProps = { tags: readonly string[]; colors: TagColors; onEdit?: () => void; editLabel?: string; action?: string; limit?: number };

/** Clicking a tag name opens the same tag options as the tag icon. */
export function TagCapsules({ tags, colors, onEdit, editLabel = "Edit tags", action, limit = 3 }: CapsuleProps) {
  if (!tags.length && !onEdit) return null;
  const remaining = tags.slice(limit);
  return <span className={`tag-capsules${tags.length ? "" : " is-empty"}`}>
    {tags.slice(0, limit).map((tag) => onEdit ? (
      <button type="button" key={tagKey(tag)} className="tag-pill tag-pill-button" style={tagStyle(tag, colors.get(tagKey(tag)))}
        onClick={onEdit} title={`${tag} — ${editLabel}`} aria-label={`${editLabel}: ${tag}`}>{tag}</button>
    ) : (
      <span key={tagKey(tag)} className="tag-pill" style={tagStyle(tag, colors.get(tagKey(tag)))} title={tag}>{tag}</span>
    ))}
    {remaining.length > 0 && (onEdit ? (
      <button type="button" className="tag-overflow tag-overflow-button" title={remaining.join(", ")}
        aria-label={`${remaining.length} more tags: ${remaining.join(", ")}. ${editLabel}`} onClick={onEdit}>+{remaining.length}</button>
    ) : (
      <span className="tag-overflow" title={remaining.join(", ")} aria-label={`${remaining.length} more tags: ${remaining.join(", ")}`}>+{remaining.length}</span>
    ))}
    {onEdit && <button type="button" className={`tag-edit-control${action ? " has-label" : ""}`} onClick={onEdit}
      aria-label={editLabel} title={editLabel}><Tag size={13} aria-hidden="true" />{action && <span>{action}</span>}</button>}
  </span>;
}

export type TagEditorResult = {
  tags: string[];
  add: string[];
  remove: string[];
  mode: "add" | "remove";
};

type DialogProps = {
  title: string;
  description?: string;
  tags: readonly string[];
  inherited?: readonly string[];
  library: readonly TagDefinition[];
  suggestions: readonly string[];
  removable?: readonly string[];
  bulk?: boolean;
  submitLabel?: string;
  onClose: () => void;
  onSave: (result: TagEditorResult) => Promise<void>;
};

export function TagEditor({ title, description, tags, inherited = [], library, suggestions, removable = [], bulk, submitLabel = "Save tags", onClose, onSave }: DialogProps) {
  const id = useId();
  const ref = useRef<HTMLDialogElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const savingRef = useRef(false);
  const [baseline] = useState(() => normalizeTagList(tags));
  const [chosen, setChosen] = useState(baseline);
  const [query, setQuery] = useState("");
  const [action, setAction] = useState<"add" | "remove">("add");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const inheritedKeys = new Set(inherited.map(tagKey));
  const selectedKeys = new Set(chosen.map(tagKey));
  const source = action === "remove" ? removable : suggestions;
  const value = normalizeTag(query);
  const match = source.find((tag) => tagKey(tag) === tagKey(value));
  const candidate = value && (action === "add" || match) ? match ?? value : "";
  const total = new Set([...inheritedKeys, ...selectedKeys]).size;
  const canAdd = !!candidate && !selectedKeys.has(tagKey(candidate)) && !inheritedKeys.has(tagKey(candidate)) && total < MAX_TAGS_PER_RECORD;
  const allowed = source.filter((tag) => !selectedKeys.has(tagKey(tag)) && !inheritedKeys.has(tagKey(tag)) && tagKey(tag).includes(tagKey(value))).slice(0, 12);
  const final = canAdd ? [...chosen, candidate] : chosen;
  const delta = diffTags(baseline, final);
  const canSave = bulk ? final.length > 0 : delta.add.length > 0 || delta.remove.length > 0;
  const colors = useMemo(() => {
    let preview = library;
    try { preview = extendTagLibrary(library, action === "add" ? [...chosen, ...(candidate ? [candidate] : [])] : []); }
    catch { /* The server will explain the library limit if reached. */ }
    return new Map(preview.map(({ name, hue }) => [tagKey(name), hue]));
  }, [library, chosen, candidate, action]);

  useEffect(() => {
    const dialog = ref.current;
    const before = document.activeElement;
    if (dialog && !dialog.open) dialog.showModal();
    input.current?.focus();
    return () => {
      if (dialog?.open) dialog.close();
      if (before instanceof HTMLElement && before.isConnected) before.focus();
    };
  }, []);

  function pick(tag: string) {
    const key = tagKey(tag);
    if (saving || !tag || selectedKeys.has(key) || inheritedKeys.has(key) || total >= MAX_TAGS_PER_RECORD) return;
    setChosen((current) => [...current, tag]);
    setQuery("");
    setError("");
    input.current?.focus();
  }

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (savingRef.current || !canSave) return;
    savingRef.current = true;
    setSaving(true);
    setError("");
    try {
      await onSave({ tags: final, ...delta, mode: action });
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not save tags. Try again.");
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  }

  return <dialog ref={ref} className="tags-dialog" aria-labelledby={`${id}-title`} aria-describedby={description ? `${id}-description` : undefined}
    onCancel={(event) => { event.preventDefault(); if (!savingRef.current) onClose(); }}
    onClick={(event) => { if (event.target === ref.current && !savingRef.current) onClose(); }}>
    <form className="tags-dialog-form" onSubmit={save}>
      <header className="tags-dialog-head">
        <span className="tags-dialog-icon"><Tag size={17} /></span>
        <div><h2 id={`${id}-title`}>{title}</h2>{description && <p id={`${id}-description`}>{description}</p>}</div>
        <button type="button" className="icon-btn" aria-label="Close tag editor" onClick={onClose} disabled={saving}><X size={16} /></button>
      </header>
      <fieldset className="tags-dialog-body" disabled={saving}>
        {bulk && <div className="seg tag-action-mode" role="group" aria-label="Bulk tag action">
          {(["add", "remove"] as const).map((mode) => <button key={mode} type="button" aria-pressed={action === mode} onClick={() => {
            if (action === mode) return;
            setAction(mode); setChosen([]); setQuery(""); setError(""); input.current?.focus();
          }}>{mode === "add" ? <Plus size={13} /> : <Minus size={13} />}{mode === "add" ? "Add tags" : "Remove tags"}</button>)}
        </div>}
        {inherited.length > 0 && <div className="tags-inherited"><span>Shared with this batch</span><TagCapsules tags={inherited} colors={colors} limit={MAX_TAGS_PER_RECORD} /></div>}
        <div className="tags-picker-caption"><label htmlFor={`${id}-input`}>{action === "remove" ? "Find a tag to remove" : "Find or create a tag"}</label><span>{total}/{MAX_TAGS_PER_RECORD}</span></div>
        <div className="tags-picker-field">
          {chosen.map((tag) => <span key={tagKey(tag)} className="tag-pill tag-removable" style={tagStyle(tag, colors.get(tagKey(tag)))}>
            <span>{tag}</span><button type="button" aria-label={`Deselect tag ${tag}`} onClick={() => { setChosen((old) => old.filter((entry) => tagKey(entry) !== tagKey(tag))); setError(""); }}><X size={12} /></button>
          </span>)}
          <input ref={input} id={`${id}-input`} value={query} maxLength={MAX_TAG_LENGTH * 2} autoComplete="off" disabled={total >= MAX_TAGS_PER_RECORD}
            placeholder={total >= MAX_TAGS_PER_RECORD ? "Tag limit reached" : action === "remove" ? "Search selected tags…" : "Type a tag name…"}
            onChange={(event) => { setQuery(event.target.value); setError(""); }}
            onKeyDown={(event) => { if (event.key === "Enter" && !event.nativeEvent.isComposing) { event.preventDefault(); if (canAdd) pick(candidate); } }} />
        </div>
        <div className="tag-choices" aria-label={action === "remove" ? "Tags on selected invoices" : "Reusable tags"}>
          {allowed.map((tag) => <button key={tagKey(tag)} type="button" className="tag-pill tag-choice" style={tagStyle(tag, colors.get(tagKey(tag)))}
            disabled={total >= MAX_TAGS_PER_RECORD} onClick={() => pick(tag)}><Plus size={12} />{tag}</button>)}
          {canAdd && !match && <button type="button" className="tag-create" onClick={() => pick(candidate)}><Plus size={14} /> Create “{candidate}”</button>}
          {!allowed.length && !canAdd && total < MAX_TAGS_PER_RECORD && <p>{action === "remove" ? "No matching tags on the selected invoices." : !value ? "Type a name and press Enter to create your first tag here." : "That tag is already selected."}</p>}
        </div>
        {action === "add" && library.length >= MAX_TAG_LIBRARY && <p className="tag-help">The reusable tag library is full. You can still select existing tags.</p>}
        {error && <p className="tags-dialog-error" role="alert">{error}</p>}
      </fieldset>
      <footer className="tags-dialog-footer">
        <button type="button" className="btn" disabled={saving} onClick={onClose}>Cancel</button>
        <button type="submit" className="btn primary" disabled={!canSave || saving}>
          {saving ? <LoaderCircle size={15} className="spin" /> : <Check size={15} />}
          {saving ? "Saving…" : bulk ? action === "add" ? "Add to selected" : "Remove from selected" : submitLabel}
        </button>
      </footer>
    </form>
  </dialog>;
}
