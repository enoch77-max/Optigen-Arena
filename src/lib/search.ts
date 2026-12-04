import { ALL_HISTORY_DATES, inDateRange, type HistoryDateRange } from "./history-dates";
import type { Generation } from "./local-store";

/**
 * History search.
 *
 * Understands, in any combination (all parts must match):
 *   arun kumar        words, matched against name and remark (word starts first, then anywhere)
 *   "md aman"         exact phrase
 *   #3785 / 3785      invoice number (exact, starts with, or ends with: "85" finds 3785)
 *   3780-3790         invoice range
 *   24/11, 24-11-26   date (day/month, optional year) — also 2026-11-24
 *   done / pending    work status (also: is:done, not done, -done, todo)
 *   paid / unpaid     payment status (also: is:paid, not paid, -paid)
 *   ai used           prompt was used in AI (also: ai generated, not ai used)
 *   -khan             exclude records containing that word
 *
 * Results are ranked by how well they match. Typo-tolerant matching is used only
 * when nothing matches exactly, so normal searches never show surprising rows.
 */

export type StatusFilter = "all" | "pending" | "done" | "unpaid" | "paid";
export type Range = [number, number];
export type SearchHit = {
  item: Generation;
  score: number;
  name: Range[];
  remark: Range[];
  note: Range[];
  invoice: Range[];
  dateHit: boolean;
};
export type SearchResult = {
  hits: SearchHit[];
  counts: Record<StatusFilter, number>;
  hasQuery: boolean;
  fuzzy: boolean;
  total: number;
};

type DateQuery = { day: number; month?: number; year?: number };
type Query = {
  words: string[];
  phrases: string[];
  numbers: string[];
  ranges: Array<[number, number]>;
  dates: DateQuery[];
  excludes: string[];
  done?: boolean;
  paid?: boolean;
  aiGenerated?: boolean;
};
type Word = { norm: string; start: number; end: number; clean: boolean };
type Indexed = { name: Word[]; remark: Word[]; note: Word[]; nameFlat: string; remarkFlat: string; noteFlat: string; nameLower: string; remarkLower: string; noteLower: string; initials: string };

const STATUS_WORDS: Record<string, { done?: boolean; paid?: boolean; aiGenerated?: boolean }> = {
  done: { done: true },
  finished: { done: true },
  completed: { done: true },
  pending: { done: false },
  undone: { done: false },
  todo: { done: false },
  notdone: { done: false },
  paid: { paid: true },
  unpaid: { paid: false },
  notpaid: { paid: false },
  ai: { aiGenerated: true },
  aigenerated: { aiGenerated: true },
  generated: { aiGenerated: true },
  aiused: { aiGenerated: true },
  used: { aiGenerated: true },
  promptused: { aiGenerated: true },
  notgenerated: { aiGenerated: false },
  notused: { aiGenerated: false },
  unused: { aiGenerated: false },
};

export function normalizeText(value: string): string {
  return value
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

function wordsOf(text: string): Word[] {
  const words: Word[] = [];
  const pattern = /\S+/g;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(text))) {
    const lower = match[0].toLowerCase();
    const norm = lower.normalize("NFKD").replace(/[\u0300-\u036f]/g, "").replace(/[^a-z0-9]/g, "");
    if (!norm) continue;
    words.push({ norm, start: match.index, end: match.index + match[0].length, clean: norm === lower });
  }
  return words;
}

const cache = new WeakMap<Generation, Indexed>();
function indexOf(item: Generation): Indexed {
  let found = cache.get(item);
  if (!found) {
    const name = wordsOf(item.name);
    found = {
      name,
      remark: wordsOf(item.remark),
      note: wordsOf(item.note ?? ""),
      noteFlat: normalizeText(item.note ?? ""),
      noteLower: (item.note ?? "").toLowerCase(),
      nameFlat: normalizeText(item.name),
      remarkFlat: normalizeText(item.remark),
      nameLower: item.name.toLowerCase(),
      remarkLower: item.remark.toLowerCase(),
      initials: name.map((word) => word.norm[0]).join(""),
    };
    cache.set(item, found);
  }
  return found;
}

/** Optimal-string-alignment distance with an early exit once it exceeds `max`. */
function editDistance(a: string, b: string, max: number): number {
  if (Math.abs(a.length - b.length) > max) return max + 1;
  let twoBack: number[] = [];
  let previous = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const current = [i];
    let rowMin = i;
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      let value = Math.min(previous[j] + 1, current[j - 1] + 1, previous[j - 1] + cost);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) value = Math.min(value, twoBack[j - 2] + 1);
      current[j] = value;
      if (value < rowMin) rowMin = value;
    }
    if (rowMin > max) return max + 1;
    twoBack = previous;
    previous = current;
  }
  return previous[b.length];
}

function isFuzzy(term: string, word: string): boolean {
  if (term.length < 4) return false;
  const max = term.length >= 7 ? 2 : 1;
  if (editDistance(term, word, max) <= max) return true;
  return word.length > term.length && editDistance(term, word.slice(0, term.length), max) <= max;
}

export function parseQuery(raw: string): Query {
  const query: Query = { words: [], phrases: [], numbers: [], ranges: [], dates: [], excludes: [] };
  const pattern = /"([^"]*)"?|(\S+)/g;
  let negateNext = false;
  let match: RegExpExecArray | null;

  const addText = (value: string) => {
    for (const part of normalizeText(value).split(" ")) {
      if (!part) continue;
      if (/^\d+$/.test(part)) query.numbers.push(part);
      else query.words.push(part);
    }
  };

  while ((match = pattern.exec(raw))) {
    if (match[1] !== undefined) {
      const phrase = normalizeText(match[1]);
      if (phrase.includes(" ")) query.phrases.push(phrase);
      else if (phrase) addText(phrase);
      negateNext = false;
      continue;
    }
    const token = match[2];
    let lower = token.toLowerCase();
    if (lower === "not") {
      negateNext = true;
      continue;
    }
    let negate = negateNext;
    negateNext = false;

    lower = lower.replace(/^(?:is|status):/, "");
    if (/^(?:not|isnt|no):/.test(lower)) {
      negate = true;
      lower = lower.replace(/^(?:not|isnt|no):/, "");
    }
    const bare = lower.replace(/^[-!]/, "");
    const status = STATUS_WORDS[bare.replace(/[^a-z]/g, "")];
    if (status) {
      const flip = negate || bare !== lower;
      if (status.done !== undefined) query.done = flip ? !status.done : status.done;
      if (status.paid !== undefined) query.paid = flip ? !status.paid : status.paid;
      if (status.aiGenerated !== undefined) query.aiGenerated = flip ? !status.aiGenerated : status.aiGenerated;
      continue;
    }

    if (/^[-!]./.test(lower)) {
      const excluded = normalizeText(lower.slice(1));
      if (excluded) query.excludes.push(...excluded.split(" "));
      continue;
    }

    let parts = lower.match(/^#?(\d{3,})\s*(?:-|–|—|\.\.|~)\s*#?(\d{3,})$/);
    if (parts) {
      const a = Number(parts[1]);
      const b = Number(parts[2]);
      query.ranges.push([Math.min(a, b), Math.max(a, b)]);
      continue;
    }
    parts = lower.match(/^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})$/);
    if (parts) {
      const [year, month, day] = [Number(parts[1]), Number(parts[2]), Number(parts[3])];
      if (month >= 1 && month <= 12 && day >= 1 && day <= 31) {
        query.dates.push({ day, month, year });
        continue;
      }
    }
    parts = lower.match(/^(\d{1,2})[-/.](\d{1,2})(?:[-/.](\d{2}|\d{4}))?$/);
    if (parts) {
      const day = Number(parts[1]);
      const month = Number(parts[2]);
      if (month >= 1 && month <= 12 && day >= 1 && day <= 31) {
        const year = parts[3] ? (parts[3].length === 2 ? 2000 + Number(parts[3]) : Number(parts[3])) : undefined;
        query.dates.push({ day, month, year });
        continue;
      }
    }
    parts = lower.match(/^#(\d+)$/);
    if (parts) {
      query.numbers.push(parts[1]);
      continue;
    }
    addText(token);
  }
  return query;
}

function mergeRanges(ranges: Range[]): Range[] {
  if (ranges.length < 2) return ranges;
  const sorted = ranges.slice().sort((a, b) => a[0] - b[0]);
  const merged: Range[] = [sorted[0]];
  for (const [start, end] of sorted.slice(1)) {
    const last = merged[merged.length - 1];
    if (start <= last[1]) last[1] = Math.max(last[1], end);
    else merged.push([start, end]);
  }
  return merged;
}

type WordMatch = { score: number; ranges: Range[] };

function matchInWords(term: string, words: Word[], weights: { exact: number; prefix: number; inside: number; fuzzy: number }, fuzzy: boolean): WordMatch | null {
  let best: WordMatch | null = null;
  for (const word of words) {
    let found: WordMatch | null = null;
    if (word.norm === term) {
      found = { score: weights.exact, ranges: [[word.start, word.end]] };
    } else if (word.norm.startsWith(term)) {
      found = { score: weights.prefix, ranges: [word.clean ? [word.start, word.start + term.length] : [word.start, word.end]] };
    } else if (term.length >= 3) {
      const at = word.norm.indexOf(term);
      if (at >= 0) found = { score: weights.inside, ranges: [word.clean ? [word.start + at, word.start + at + term.length] : [word.start, word.end]] };
    }
    if (!found && fuzzy && isFuzzy(term, word.norm)) found = { score: weights.fuzzy, ranges: [[word.start, word.end]] };
    if (found && (!best || found.score > best.score)) best = found;
  }
  return best;
}

function matchInitials(term: string, index: Indexed): WordMatch | null {
  if (term.length < 3 || !/^[a-z]+$/.test(term)) return null;
  const at = index.initials.indexOf(term);
  if (at < 0) return null;
  const ranges = index.name.slice(at, at + term.length).map((word): Range => [word.start, word.start + 1]);
  return { score: 12, ranges };
}

function dateMatches(date: string, query: DateQuery): boolean {
  const [year, month, day] = date.split("-").map(Number);
  return day === query.day && (query.month === undefined || month === query.month) && (query.year === undefined || year === query.year);
}

function runSearch(history: Generation[], query: Query, fuzzy: boolean): SearchHit[] {
  const hits: SearchHit[] = [];
  const nameWeights = { exact: 32, prefix: 26, inside: 14, fuzzy: 8 };
  const remarkWeights = { exact: 12, prefix: 10, inside: 6, fuzzy: 3 };
  const noteWeights = { exact: 10, prefix: 8, inside: 5, fuzzy: 2 };

  for (const item of history) {
    if (query.done !== undefined && (item.done === true) !== query.done) continue;
    if (query.paid !== undefined && (item.paid === true) !== query.paid) continue;
    if (query.aiGenerated !== undefined && (item.aiGenerated === true || item.done === true) !== query.aiGenerated) continue;
    if (query.ranges.length && !query.ranges.some(([low, high]) => item.invoiceNumber >= low && item.invoiceNumber <= high)) continue;

    let score = 0;
    let dateHit = false;
    const nameRanges: Range[] = [];
    const remarkRanges: Range[] = [];
    const noteRanges: Range[] = [];
    const invoiceRanges: Range[] = [];
    const invoice = String(item.invoiceNumber);
    let ok = true;

    if (query.dates.length) {
      if (!query.dates.some((date) => dateMatches(item.date, date))) continue;
      dateHit = true;
      score += 20;
    }

    for (const number of query.numbers) {
      if (invoice === number) {
        score += 60;
        invoiceRanges.push([0, invoice.length]);
      } else if (invoice.startsWith(number)) {
        score += 40;
        invoiceRanges.push([0, number.length]);
      } else if (invoice.endsWith(number)) {
        score += 30;
        invoiceRanges.push([invoice.length - number.length, invoice.length]);
      } else if (number.length >= 3 && invoice.includes(number)) {
        const at = invoice.indexOf(number);
        score += 15;
        invoiceRanges.push([at, at + number.length]);
      } else if (number.length <= 2 && Number(item.date.slice(8, 10)) === Number(number)) {
        score += 8;
        dateHit = true;
      } else {
        ok = false;
        break;
      }
    }
    if (!ok) continue;

    const index = indexOf(item);

    for (const phrase of query.phrases) {
      const inName = index.nameFlat.includes(phrase);
      const inRemark = index.remarkFlat.includes(phrase);
      const inNote = index.noteFlat.includes(phrase);
      if (!inName && !inRemark && !inNote) {
        ok = false;
        break;
      }
      score += inName ? 28 : inRemark ? 10 : 8;
      const source = inName ? index.nameLower : inRemark ? index.remarkLower : index.noteLower;
      const at = source.indexOf(phrase);
      if (at >= 0) (inName ? nameRanges : inRemark ? remarkRanges : noteRanges).push([at, at + phrase.length]);
    }
    if (!ok) continue;

    for (const term of query.words) {
      const inName = matchInWords(term, index.name, nameWeights, fuzzy) ?? (fuzzy ? null : matchInitials(term, index));
      const inRemark = matchInWords(term, index.remark, remarkWeights, fuzzy);
      const inNote = matchInWords(term, index.note, noteWeights, fuzzy);
      const best = [
        inName && { ...inName, target: nameRanges },
        inRemark && { ...inRemark, target: remarkRanges },
        inNote && { ...inNote, target: noteRanges },
      ].filter((match): match is WordMatch & { target: Range[] } => Boolean(match))
        .sort((a, b) => b.score - a.score)[0];
      if (!best) {
        ok = false;
        break;
      }
      score += best.score;
      best.target.push(...best.ranges);
    }
    if (!ok) continue;

    if (query.excludes.some((term) => index.name.some((w) => w.norm.startsWith(term)) || index.remark.some((w) => w.norm.startsWith(term)) || index.note.some((w) => w.norm.startsWith(term)))) continue;

    // A match at the very start of the name reads as the most relevant.
    if (nameRanges.some(([start]) => start === 0)) score += 4;

    hits.push({ item, score, name: mergeRanges(nameRanges), remark: mergeRanges(remarkRanges), note: mergeRanges(noteRanges), invoice: mergeRanges(invoiceRanges), dateHit });
  }
  return hits;
}

function statusOf(item: Generation, filter: StatusFilter): boolean {
  switch (filter) {
    case "pending": return item.done !== true;
    case "done": return item.done === true;
    case "unpaid": return item.paid !== true;
    case "paid": return item.paid === true;
    default: return true;
  }
}

export function searchHistory(history: Generation[], raw: string, filter: StatusFilter, range: HistoryDateRange = ALL_HISTORY_DATES): SearchResult {
  const total = history.length;
  const dateFiltered = Boolean(range.from || range.to);
  if (dateFiltered) history = history.filter((item) => inDateRange(item, range));
  const query = parseQuery(raw);
  const ranked = query.words.length + query.phrases.length + query.numbers.length > 0;
  const hasQuery =
    ranked || query.ranges.length > 0 || query.dates.length > 0 || query.excludes.length > 0 ||
    query.done !== undefined || query.paid !== undefined || query.aiGenerated !== undefined;

  let hits: SearchHit[];
  let fuzzy = false;
  if (!hasQuery) {
    hits = history.map((item) => ({ item, score: 0, name: [], remark: [], note: [], invoice: [], dateHit: false }));
  } else {
    hits = runSearch(history, query, false);
    if (!hits.length && query.words.some((word) => word.length >= 4)) {
      hits = runSearch(history, query, true);
      fuzzy = hits.length > 0;
    }
    if (ranked) hits.sort((a, b) => b.score - a.score || b.item.invoiceNumber - a.item.invoiceNumber);
  }

  const counts: Record<StatusFilter, number> = { all: hits.length, pending: 0, done: 0, unpaid: 0, paid: 0 };
  for (const hit of hits) {
    if (hit.item.done === true) counts.done++;
    else counts.pending++;
    if (hit.item.paid === true) counts.paid++;
    else counts.unpaid++;
  }

  return {
    hits: filter === "all" ? hits : hits.filter((hit) => statusOf(hit.item, filter)),
    counts,
    hasQuery: hasQuery || dateFiltered,
    fuzzy,
    total,
  };
}
