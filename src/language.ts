// SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Spitfire-Commercial
// Copyright (c) 2025-2026 Spitfire Products. See LICENSE and LICENSE-COMMERCIAL.md.
/**
 * The words of a question, as the resolver reads them: tokens, identifier-like codes, negation words, the words that may stand for a value,
 * the cue phrases that say which dimension a value belongs to, and yes/no (flag) dimensions. Deterministic, no model, no data access.
 */
import type { Dimension, Ontology, SemanticFilter } from './types.js';
import { FILLER, STOP, contentTokens, stem, tokenize } from './util.js';

export interface Tok { t: string; start: number; end: number; }
export const tokOffsets = (s: string): Tok[] => [...s.matchAll(/[\p{L}\p{M}\p{N}]+(?:\.[0-9]+)?/gu)].map((m) => ({ t: m[0], start: m.index!, end: m.index! + m[0].length }));
export const humanize = (s: string): string => s.replace(/_/g, ' ');
export const escRe = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// ───────────── identifier-like codes ─────────────
/** A code such as AB-123, X_7 or A-1042/3: letters / digits joined by - _ / (and dots), with at least one digit. It is ONE token and matches a value whole or not at all. */
export function findCodes(s: string): Array<{ text: string; start: number; end: number }> {
  const out: Array<{ text: string; start: number; end: number }> = [];
  for (const m of s.matchAll(/(?<![\p{L}\p{N}])[\p{L}\p{N}]+(?:[-_/.][\p{L}\p{N}]+)+(?![\p{L}\p{N}])/gu)) {
    const t = m[0];
    if (!/\p{N}/u.test(t) || !/[-_/]/.test(t)) continue;                                   // no digit, or only dots: a word or a decimal
    if (/^\d{4}-\d{2}-\d{2}/.test(t) || /^(?:19|20)\d{2}[-/]\d{1,2}$/.test(t)) continue;   // a date or a year-month
    if (/^(?:\d{4}-q[1-4]|q[1-4][-/]\d{4}|fy[-/]?\d{2,4})$/.test(t)) continue;             // a quarter or a fiscal year
    if (/^\d+(?:[./]\d+)?[-/]?(?:in|mm|cm|ft|days?|weeks?|months?|years?|quarters?|st|nd|rd|th|s)$/.test(t)) continue;   // "2-in", "30-day"
    if (/^(?:non|top|bottom)-/.test(t)) continue;
    if (!/\p{L}/u.test(t) && !t.split(/[-_/.]/).some((x) => x.length >= 3)) continue;       // "2-4", "3/4": a range or a fraction
    out.push({ text: t, start: m.index!, end: m.index! + t.length });
  }
  return out;
}
/** whole-code equality: the same letter / digit groups in the same order (the separators and the case do not matter), never a part of them */
export const codeKey = (s: string): string => tokenize(String(s).toLowerCase()).join(' ');

/** the words of a numeric comparison: [words, operator, excludes the boundary] */
export const CMP: Array<[string, 'gt' | 'gte' | 'lt' | 'lte' | 'between', boolean]> = [
  ['between', 'between', false], ['greater than', 'gt', true], ['more than', 'gt', true], ['larger than', 'gt', true], ['bigger than', 'gt', true], ['longer than', 'gt', true], ['thicker than', 'gt', true], ['exceeding', 'gt', true], ['over', 'gt', true], ['above', 'gt', true],
  ['at least', 'gte', false], ['no less than', 'gte', false], ['not less than', 'gte', false], ['minimum', 'gte', false], ['min', 'gte', false],
  ['less than', 'lt', true], ['fewer than', 'lt', true], ['smaller than', 'lt', true], ['shorter than', 'lt', true], ['thinner than', 'lt', true], ['under', 'lt', true], ['below', 'lt', true],
  ['at most', 'lte', false], ['no more than', 'lte', false], ['not more than', 'lte', false], ['up to', 'lte', false], ['maximum', 'lte', false], ['max', 'lte', false],
];

// ───────────── negation ─────────────
/** (0.2.6) words that limit ("only north"): where a column holds one as a value, it is never taken for that value without asking */
export const LIMITERS: ReadonlySet<string> = new Set(['only', 'just', 'solely', 'exclusively', 'alone', 'other', 'but', 'either', 'both', 'each', 'every']);
/** (0.2.6) the negations after which a list is all excluded ("excluding high and web"); after "not" / "no" the word "and" can be read two ways */
export const EXCLUDING: ReadonlySet<string> = new Set(['excluding', 'exclude', 'except', 'without', 'other']);
export const NEGATORS = new Set(['not', 'no', 'without', 'missing', 'lacking', 'never', 'except', 'excluding', 'exclude', 'non', 'nor', 'neither', 'cannot', 'arent', 'isnt', 'dont', 'doesnt', 'didnt', 'hasnt', 'havent', 'hadnt', 'wasnt', 'werent', 'wont', 'wouldnt', 'shouldnt', 'couldnt', 'cant']);
const CONTRACTED = new Set(['aren', 'isn', 'don', 'doesn', 'didn', 'hasn', 'haven', 'hadn', 'wasn', 'weren', 'won', 'wouldn', 'shouldn', 'couldn', 'can']);
/** Which tokens are negation words: index -> the index of its last token ("aren't" and "other than" are two tokens each). `s` is the text the tokens were cut from. */
export function negationsIn(s: string, toks: Tok[]): Map<number, number> {
  const out = new Map<number, number>();
  for (let i = 0; i < toks.length; i++) {
    const a = toks[i]!; const b = toks[i + 1];
    if (NEGATORS.has(a.t)) out.set(i, i);
    else if (CONTRACTED.has(a.t) && b?.t === 't' && /^['’]$/.test(s.slice(a.end, b.start))) { out.set(i, i + 1); i++; }
    else if (a.t === 'other' && b?.t === 'than') { out.set(i, i + 1); i++; }
  }
  return out;
}
/** words that may stand between a negation and the thing it negates ("not in the ...", "do not have any ...") */
export const skippable = (t: string): boolean => STOP.has(t) || FILLER.has(t) || ['yet', 'single', 'one', 'also', 'even'].includes(t);

// ───────────── values ─────────────
/** words that never count as an unknown VALUE next to a cue ("the main reason", "another department"): they are reported as unused words instead */
export const NOT_VALUE = new Set(['most', 'least', 'top', 'bottom', 'biggest', 'largest', 'smallest', 'highest', 'lowest', 'else', 'common', 'main', 'best', 'worst', 'first', 'last', 'next', 'previous', 'other', 'another', 'same', 'different', 'new', 'old', 'latest', 'oldest', 'newest', 'each', 'every', 'which', 'what', 'who', 'whose', 'when', 'where', 'why', 'whole', 'entire', 'only', 'exactly', 'exact', 'some', 'many', 'more', 'less', 'fewer', 'anyone', 'anybody', 'someone', 'somebody', 'nobody', 'anything', 'nothing', 'empty', 'blank', 'missing', 'none', 'null', 'several', 'given', 'certain', 'particular', 'specific', 'average', 'mean', 'total', 'number', 'count']);

/** the words of a dimension: its synonyms and its column name */
export function dimWords(ont: Ontology, id: string): string[] { const d = ont.dimensions[id]!; return [...(d.synonyms ?? []), ...(d.bands ? [] : [d.type === 'number' ? humanize(d.column).replace(/ (in|mm|cm|ft)$/, '') : humanize(d.column)])].map((x) => x.toLowerCase()); }
export const entityWordsOf = (ont: Ontology, id: string): string[] => { const e = ont.entities[id]!; return contentTokens([humanize(id), e.table, ...(e.synonyms ?? [])].join(' ').replace(/_/g, ' ')); };

/** cue phrase -> the string dimensions it names ("approved by", "type", "region"). `suffix` = the value may stand before it ("the X department"). */
export function cuePhrases(ont: Ontology, linked: (dim: string) => boolean): Array<{ phrase: string; dims: string[]; suffix: boolean }> {
  const m = new Map<string, string[]>();
  for (const [id, d] of Object.entries(ont.dimensions)) {
    if (d.type !== 'string' || d.bands || !linked(id)) continue;
    for (const w of new Set(dimWords(ont, id))) { if (/^(which|what) /.test(w) || w.length < 2) continue; const a = m.get(w) ?? []; a.push(id); m.set(w, a); }
  }
  return [...m.entries()].map(([phrase, dims]) => ({ phrase, dims, suffix: !/ (by|with|for|to)$/.test(phrase) })).sort((a, b) => b.phrase.length - a.phrase.length);
}
/** the words that can name a grouping: the dimension's words, and for a yes/no name also what it says ("by pdf copy") */
export function groupWords(ont: Ontology, id: string): string[] { return [...new Set([...dimWords(ont, id), ...(hasFlagName(ont.dimensions[id]!) ? dimWords(ont, id).map((w) => w.replace(/^(is|has|was) /, '').replace(/ flag$/, '').trim()).filter(Boolean) : [])])]; }
/**
 * 0.2.7: "<noun> that are not <definition>" = the rows of the count the question's noun names (`baseId`, from the plan: `nounCount`) but those of the
 * definition `id`. `extra` = how many conditions of the definition the base does not carry; with exactly one, `filter` is that condition negated (a row with
 * no value is counted). Undefined: the two cannot be compared (another table or counted expression, a join the base lacks, or a condition with no "not").
 */
export function complementOf(ont: Ontology, baseId: string, id: string): { extra: number; filter?: SemanticFilter } | undefined {
  const b = ont.metrics[baseId]; const m = ont.metrics[id];
  const key = (x: unknown): string => JSON.stringify(x);
  if (!b || !m || b.agg !== 'count' || m.agg !== 'count' || b.base !== m.base || key(b.expr) !== key(m.expr)) return undefined;
  const joins = b.joins ?? []; if (!(m.joins ?? []).every((j) => joins.includes(j))) return undefined;
  const mine = (b.where ?? []).map(key); const extra = (m.where ?? []).filter((w) => !mine.includes(key(w)));
  if (extra.length !== 1) return { extra: extra.length };
  const w = extra[0]!; const d = ont.dimensions[w.dimension];
  if ((w.op !== 'eq' && w.op !== 'in') || w.value === null || w.value === undefined || !d || d.type === 'date') return undefined;
  // (a condition on another table needs the base's own join to it, one row for each of the base's: else it is a join the base lacks)
  if (d.entity !== m.base && !joins.some((j) => { const x = ont.joins?.[j]; return x?.to === d.entity && x.cardinality !== 'one_to_many'; })) return undefined;
  return { extra: 1, filter: { dimension: w.dimension, op: 'neq', value: w.value as SemanticFilter['value'] } };
}
/** what a person calls a dimension in a message: its first synonym, else its column name */
export const dimLabel = (ont: Ontology, id: string): string => (ont.dimensions[id]!.synonyms?.[0] ?? humanize(ont.dimensions[id]!.column)).toLowerCase();

// ───────────── yes / no dimensions ─────────────
export const hasFlagName = (d: Dimension): boolean => /^(is|has|was|can|needs?|should)_|_flag$/i.test(d.column) || (d.synonyms ?? []).some((x) => / flag$/i.test(x));
/** a NUMBER column with such a name is expected to hold nothing but yes and no */
export const isFlagNamed = (d: Dimension): boolean => d.type === 'number' && hasFlagName(d);
/** the whole phrases that name a dimension itself ("approved by", "approver", "shipped at"; "is_numbered" -> also "numbered"; "pdf copy flag" -> "pdf copy"), as stemmed words */
export function namePhrases(ont: Ontology, id: string): string[][] {
  const out = new Set<string>();
  for (const w of dimWords(ont, id)) for (const p of [w, w.replace(/^(is|has|was) /, '').replace(/ flag$/, '').trim()]) if (p) out.add(p);
  return [...out].map((p) => tokenize(p).map(stem)).filter((x) => x.length).sort((a, b) => b.length - a.length);
}

// ───────────── dates ─────────────
const DATE_WORDS = new Set(['date', 'at', 'on', 'time', 'ts', 'timestamp', 'day', 'ms']);
/** the root of a verb, roughly: released / releases / release -> releas; created / create -> creat */
export const verbRoot = (w: string): string => (w.length > 4 ? w.replace(/(?:ing|ed|es|e|s)$/, '') : w);
/** the words of a date column that a question's verb can name ("released_at" -> released) */
export const dateColumnWords = (column: string): string[] => column.replace(/([a-z0-9])([A-Z])/g, '$1_$2').toLowerCase().split('_').filter((w) => w.length > 2 && !DATE_WORDS.has(w));

export const stemAll = (words: string[]): string[] => words.map(stem);
