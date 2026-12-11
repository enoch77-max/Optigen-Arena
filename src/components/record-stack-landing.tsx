"use client";

import { ArrowRight, CalendarDays, Layers3, Plus, Search, Sparkles, Tag, Users, Zap } from "lucide-react";
import type { Generation } from "../lib/local-store";
import type { GenerationGroup } from "../lib/history-groups";
import { generationGroupTitle, groupInvoiceLabel } from "../lib/history-groups";
import { formatDates } from "../lib/prescriptions";
import { tagKey, tagStyle } from "../lib/tags";
import "./record-stack-landing.css";

export type StackTagSummary = { tag: string; count: number };

type Props = {
  records: readonly Generation[];
  stacks: readonly GenerationGroup[];
  tagGroups: readonly StackTagSummary[];
  archivedCount: number;
  colors: ReadonlyMap<string, number>;
  onNewPrompt?: () => void;
  onSearch?: () => void;
  onViewAll?: () => void;
  onOpenStack?: (id: string) => void;
  onOpenTag?: (tag: string) => void;
};

/**
 * The landing page for the Record Stack: a visual overview of the workspace where
 * every generation keeps its own stack. Cards in the hero are the newest records;
 * the tiles and stack grid are the real data behind the stacked list below.
 */
export function RecordStackLanding({
  records, stacks, tagGroups, archivedCount, colors,
  onNewPrompt, onSearch, onViewAll, onOpenStack, onOpenTag,
}: Props) {
  const stackCount = stacks.length;
  const newest = records.slice(0, 5);
  const stats: Array<{ label: string; value: number; icon: typeof Users }> = [
    { label: "Records", value: records.length, icon: Users },
    { label: "Stacks", value: stackCount, icon: Layers3 },
    { label: "Tag stacks", value: tagGroups.length, icon: Tag },
    { label: "Archived", value: archivedCount, icon: Sparkles },
  ];

  return (
    <section className="stack-landing" aria-labelledby="stack-landing-title" data-testid="record-stack-landing">
      <div className="stack-hero">
        <div className="stack-hero-copy">
          <p className="stack-eyebrow"><span className="stack-eyebrow-mark" aria-hidden="true" /> Record Stack</p>
          <h2 id="stack-landing-title">Every record keeps the stack it was generated in.</h2>
          <p className="stack-lead">
            Names generated together stay together. A separately generated invoice gets its own stack,
            and one tag choice can restack the whole view.
          </p>
          <div className="stack-actions">
            <button type="button" className="btn primary" onClick={onViewAll}>
              <Layers3 size={15} aria-hidden="true" /> View all records
            </button>
            <button type="button" className="btn" onClick={onNewPrompt}>
              <Zap size={15} aria-hidden="true" /> New prompt
            </button>
            <button type="button" className="btn" onClick={onSearch}>
              <Search size={15} aria-hidden="true" /> Search records
            </button>
          </div>
        </div>

        <div className="stack-hero-visual" aria-hidden="true">
          <div className="stack-hero-base" />
          {newest.map((item, index) => (
            <article className="stack-card" key={item.id} style={{ ["--i" as string]: index }}>
              <div className="stack-card-top">
                <span className="stack-card-invoice num">#{item.invoiceNumber}</span>
                <span className="stack-card-date num">{formatDates(item.date).invoice}</span>
              </div>
              <strong className="stack-card-name">{item.name}</strong>
              <div className="stack-card-foot">
                {item.tags?.length ? (
                  <span className="stack-card-tag" style={tagStyle(item.tags[0], colors.get(tagKey(item.tags[0])))}>{item.tags[0]}</span>
                ) : <span className="stack-card-tag is-empty">Untagged</span>}
                <span className="stack-card-open"><ArrowRight size={12} /></span>
              </div>
            </article>
          ))}
        </div>
      </div>

      <div className="stack-stats">
        {stats.map(({ label, value, icon: Icon }) => (
          <div className="stack-stat" key={label}>
            <span className="stack-stat-icon" aria-hidden="true"><Icon size={15} /></span>
            <span className="stack-stat-value num">{value}</span>
            <span className="stack-stat-label">{label}</span>
          </div>
        ))}
      </div>

      {tagGroups.length > 0 && (
        <div className="stack-tag-strip">
          <span className="stack-tag-strip-label"><Tag size={13} aria-hidden="true" /> Tag stacks</span>
          <div className="stack-tag-strip-list">
            {tagGroups.slice(0, 12).map(({ tag, count }) => (
              <button type="button" className="stack-tag-chip" key={tagKey(tag)} onClick={() => onOpenTag?.(tag)}
                title={`Show every record tagged ${tag}`}>
                <span className="stack-tag-dot" style={tagStyle(tag, colors.get(tagKey(tag)))} aria-hidden="true" />
                <span className="stack-tag-name">{tag}</span>
                <b className="num">{count}</b>
              </button>
            ))}
            {tagGroups.length > 12 && (
              <button type="button" className="stack-tag-chip is-more" onClick={() => onOpenTag?.(tagGroups[12].tag)}>
                +{tagGroups.length - 12} more
              </button>
            )}
          </div>
        </div>
      )}

      <div className="stack-grid">
        <div className="stack-grid-head">
          <h3>Stacks</h3>
          <button type="button" className="btn" onClick={onViewAll}>
            View all records <ArrowRight size={14} aria-hidden="true" />
          </button>
        </div>
        <div className="stack-grid-list">
          {stacks.slice(0, 6).map((group) => {
            const names = group.records.map((item) => item.name);
            const date = new Date(group.createdAt);
            return (
              <button type="button" className="stack-tile" key={group.id} onClick={() => onOpenStack?.(group.id)}
                title={`Open ${generationGroupTitle(group).toLowerCase()} ${groupInvoiceLabel(group)}`}>
                <span className="stack-tile-edges" aria-hidden="true" />
                <span className="stack-tile-head">
                  <span className="stack-tile-kind">{generationGroupTitle(group)}</span>
                  <b className="num">{group.records.length} {group.records.length === 1 ? "record" : "records"}</b>
                </span>
                <span className="stack-tile-invoice num">{groupInvoiceLabel(group)}</span>
                <span className="stack-tile-names">
                  {names.slice(0, 3).map((name) => name).join(", ")}
                  {names.length > 3 ? ` +${names.length - 3} more` : ""}
                </span>
                <span className="stack-tile-foot">
                  <CalendarDays size={12} aria-hidden="true" />
                  {Number.isFinite(date.getTime()) ? date.toLocaleDateString(undefined, { day: "2-digit", month: "short", year: "numeric" }) : "Date unavailable"}
                  <ArrowRight size={13} className="stack-tile-arrow" aria-hidden="true" />
                </span>
              </button>
            );
          })}
        </div>
        {stacks.length > 6 && (
          <button type="button" className="stack-grid-more" onClick={onViewAll}>
            <Plus size={14} aria-hidden="true" /> Show all {stacks.length} stacks
          </button>
        )}
      </div>
    </section>
  );
}
