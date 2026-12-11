"use client";

import { Tag } from "lucide-react";
import { generationGroupTitle, groupInvoiceLabel, type HistoryGroup, type GlobalTagGroup, type TagGenerationGroup } from "../lib/history-groups";
import { tagKey, tagStyle } from "../lib/tags";

const dateFormatter = new Intl.DateTimeFormat("en-GB", {
  day: "2-digit", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit",
});

export function HistoryGroupHeading({ group, selectedIds, disabled, onSelect }: {
  group: HistoryGroup;
  selectedIds: ReadonlySet<number>;
  disabled: boolean;
  onSelect: (ids: number[], checked: boolean) => void;
}) {
  const { batch, hits } = group;
  const ids = hits.map(({ item }) => item.id);
  const selected = ids.filter((id) => selectedIds.has(id)).length;
  const invoiceLabel = groupInvoiceLabel(batch);
  const date = new Date(batch.createdAt);
  return (
    <div className="hist-generation-heading" role="row" data-generation-group={batch.id}
      id={`generation-group-${encodeURIComponent(batch.id)}`} tabIndex={-1}>
      <div className="hist-generation-heading-cell" role="cell" aria-colspan={8}>
        <label className="hist-group-check">
          <input type="checkbox" className="bulk-checkbox" checked={selected === ids.length} disabled={disabled}
            ref={(node) => { if (node) node.indeterminate = selected > 0 && selected < ids.length; }}
            onChange={(event) => onSelect(ids, event.target.checked)}
            aria-label={`Select matching records in ${generationGroupTitle(batch).toLowerCase()} ${invoiceLabel} (${ids.length})`} />
        </label>
        <div className="hist-generation-identity">
          <div className="hist-generation-title"><strong>{generationGroupTitle(batch)}</strong><span className="num">{invoiceLabel}</span></div>
          <div className="hist-generation-meta">
            {Number.isFinite(date.getTime()) ? <time dateTime={batch.createdAt}>{dateFormatter.format(date)}</time> : <span>Generation date unavailable</span>}
            {batch.recovered && <span>Recovered batch</span>}
          </div>
        </div>
        <span className="hist-generation-count">
          <b className="num">{hits.length}</b>{hits.length !== batch.records.length ? <> of <b className="num">{batch.records.length}</b></> : null}
          {` ${batch.records.length === 1 ? "record" : "records"}${hits.length !== batch.records.length ? " match" : ""}`}
        </span>
      </div>
    </div>
  );
}

export function HistoryTagHeading({ group, selectedIds, disabled, onSelect, colors }: {
  group: GlobalTagGroup & { batches: TagGenerationGroup[] };
  selectedIds: ReadonlySet<number>;
  disabled: boolean;
  onSelect: (ids: number[], checked: boolean) => void;
  colors: ReadonlyMap<string, number>;
}) {
  const ids = group.hits.map(({ item }) => item.id);
  const visibleIds = group.batches.flatMap((batch) => batch.hits.map(({ item }) => item.id));
  const selected = ids.filter((id) => selectedIds.has(id)).length;
  const lastVisibleIds = new Set(group.batches[group.batches.length - 1]?.hits.map(({ item }) => item.id) ?? []);
  return (
    <div className={`hist-tag-heading${lastVisibleIds.size ? " is-sticky" : ""}`} role="row" data-tag-section={group.key || "untagged"}>
      <div role="cell" aria-colspan={8}>
        <label className="hist-group-check">
          <input type="checkbox" className="bulk-checkbox" checked={selected === ids.length} disabled={disabled}
            ref={(node) => { if (node) node.indeterminate = selected > 0 && selected < ids.length; }}
            onChange={(event) => onSelect(ids, event.target.checked)}
            aria-label={`Select all ${group.tags[0] || "untagged"} records (${ids.length})`} />
        </label>
        <Tag size={12} aria-hidden="true" />
        <span className="hist-tag-labels">
          {group.tags.length ? group.tags.map((tag) => (
            <span className="hist-group-tag" key={tagKey(tag)} style={tagStyle(tag, colors.get(tagKey(tag)))}>{tag}</span>
          )) : <span>Untagged</span>}
        </span>
        <span className="hist-tag-count">
          {visibleIds.length < ids.length && <>Showing {visibleIds.length} of </>}
          {ids.length} {ids.length === 1 ? "record" : "records"}
        </span>
      </div>
    </div>
  );
}

export function HistoryTagBatchHeading({ group, tagGroupKey, selectedIds, disabled, onSelect }: {
  group: TagGenerationGroup;
  tagGroupKey: string;
  selectedIds: ReadonlySet<number>;
  disabled: boolean;
  onSelect: (ids: number[], checked: boolean) => void;
}) {
  const ids = group.hits.map(({ item }) => item.id);
  const selected = ids.filter((id) => selectedIds.has(id)).length;
  const invoiceLabel = groupInvoiceLabel(group.batch);
  const date = new Date(group.batch.createdAt);
  const title = generationGroupTitle(group.batch);
  return (
    <div className="hist-tag-batch-heading" role="row" data-generation-group={group.batch.id}
      id={`generation-tag-batch-${encodeURIComponent(group.batch.id)}-${encodeURIComponent(tagGroupKey || "untagged")}`} tabIndex={-1}>
      <div role="cell" aria-colspan={8}>
        <label className="hist-group-check">
          <input type="checkbox" className="bulk-checkbox" checked={selected === ids.length} disabled={disabled}
            ref={(node) => { if (node) node.indeterminate = selected > 0 && selected < ids.length; }}
            onChange={(event) => onSelect(ids, event.target.checked)}
            aria-label={`Select matching ${tagGroupKey || "untagged"} records in ${title.toLowerCase()} ${invoiceLabel} (${ids.length})`} />
        </label>
        <div className="hist-tag-batch-name"><strong>{title}</strong><span className="num">{invoiceLabel}</span></div>
        <span className="hist-tag-batch-count"><b className="num">{ids.length}</b> {ids.length === 1 ? "record" : "records"}</span>
        <span className="hist-tag-batch-meta">
          <time dateTime={group.batch.createdAt}>{Number.isFinite(date.getTime()) ? dateFormatter.format(date) : "Date unavailable"}</time>
          {group.batch.recovered && <span className="hist-tag-batch-recovered">Recovered</span>}
        </span>
      </div>
    </div>
  );
}