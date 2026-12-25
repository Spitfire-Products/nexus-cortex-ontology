// SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Spitfire-Commercial
// Copyright (c) 2025-2026 Spitfire Products. See LICENSE and LICENSE-COMMERCIAL.md.
/**
 * The ACCOUNTING check (0.2.6): a second, deliberately simple reading of the question that can only VETO a figure. It does not look at what the resolver
 * did on the way: it gets the question, the definitions, the values and the finished plan, and it
 *   1. lists every CLAIM a reader could see in the text (a stored value, the name of a column, the words of a definition, a negation, a period, an operator);
 *      one phrase may carry several claims;
 *   2. lists what the plan USES, and finds for every filter, grouping and period the words of the question that back it (each word backs one condition);
 *   3. refuses the figure when a claim is unused, when a phrase has two or more readings and nothing in the question (a cue such as the column's name) or a
 *      `choices` answer picks one, when a choice is not exactly what the plan does, or when the plan does something no word of the question backs.
 * It never changes a plan and never makes an answer: the worst it can do is ask back.
 */
import type { Clarification, Ontology, SemanticFilter, SemanticQuery, Trust } from './types.js';
import type { Linker } from './linker.js';
import { reachableDimensions } from './graph.js';
import { EXCLUDING, LIMITERS, NEGATORS, dateColumnWords, groupWords, humanize, namePhrases, negationsIn, tokOffsets, verbRoot, complementOf, type Tok } from './language.js';
import { nounCount } from './resolver.js';
import { operatorsIn } from './operators.js';
import { parseTime, defaultZone, wallClock } from './time.js';
import { trustOf, trustRank } from './trust.js';
import { FILLER, STOP, ownEntry, preprocess, stem, tokenize } from './util.js';

export type ClaimKind = 'value' | 'name' | 'noun' | 'definition' | 'negator' | 'time' | 'operator';
/** one thing a reader could see at the words `from` .. `to` (token indexes, `to` excluded) */
export interface Claim { kind: ClaimKind; from: number; to: number; text: string; dim?: string; label?: string; id?: string;
  /** a word of the sentence's own frame ("do we have"): it need not be used */ optional?: boolean; /** a code written in capitals that is stored so */ code?: boolean }
export interface AccountInput { question: string; ontology: Ontology; linker: Linker; query: SemanticQuery; choices?: Record<string, string>; now?: Date; zone?: string; defaultTrust?: Trust;
  /** words already reported as not used (an `allowPartial` answer says so): their claims are not held against the plan */ excused?: string[] }
export type Verdict = { ok: true; /** readings the check accepted and the answer has to say */ notes?: string[] } | { ok: false; kind: 'ambiguous' | 'unknown_value' | 'internal_mismatch'; words: string[]; message: string; clarification?: Clarification };

const YES = new Set(['yes', 'true', '1', 'y', 't']); const NO = new Set(['no', 'false', '0', 'n', 'f']);
/** words that are nearly always the sentence's own: a stored value spelled like one is claimed only where it cannot be that */
const STRUCTURAL = new Set('a an the of in on at for to and or with by per from than is are was were be am do does did have has had how much many that which what'.split(' '));
/** words after which a condition of its own can stand, later in a question that excludes something */
const CLAUSE = new Set('with that which where who whose but having in of from on at for by per is are was were'.split(' '));
const COMPARING = new Set('over under above below more less fewer greater than at least most'.split(' '));
const PEOPLE = new Set(['we', 'you', 'i', 'they']); const AUX = new Set(['do', 'does', 'did', 'can', 'could', 'would', 'will', 'have', 'has']);
const REQUEST = new Set(['show', 'give', 'tell', 'let', 'get', 'find', 'list']);
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : [v]);
const isList = (w: string): boolean => STOP.has(w) || FILLER.has(w);

/** the question's words, with the case they were written in */
function words(question: string): { toks: Tok[]; raw: string[]; allCaps: boolean; lower: string } {
  const lower = question.toLowerCase(); const toks = tokOffsets(lower);
  // (lower-casing can change the length in a few scripts: then the written case is not known)
  const raw = toks.map((t) => (lower.length === question.length ? question.slice(t.start, t.end) : t.t));
  return { toks, raw, allCaps: question === question.toUpperCase(), lower };
}
const valueDims = (ont: Ontology, linker: Linker): string[] => Object.keys(ont.dimensions).filter((id) => linker.has(id) && ont.dimensions[id]!.type !== 'date');

/** a word that says what a date column records ("done_at" -> done) and can stand as a condition ("tasks were done") */
const dateVerb = (word: string, column: string): boolean => (/ed$/.test(word) || ['done', 'made', 'sent', 'paid', 'sold', 'built'].includes(word)) && dateColumnWords(column).some((w) => verbRoot(w) === verbRoot(word));

/**
 * the columns the engine reads before the check: one whose NAME is also a stored value of the question (is it yes/no?), and a date column whose verb the
 * question says (is it empty for some rows?)
 */
export function kindsNeeded(question: string, ont: Ontology, linker: Linker): string[] {
  const claims = claimsOf(question, ont, linker);
  const toks = tokOffsets(question.toLowerCase());
  const dated = Object.entries(ont.dimensions).filter(([id, d]) => d.type === 'date' && !linker.columnKind(id) && toks.some((t) => dateVerb(t.t, d.column))).map(([id]) => id);
  return [...new Set([...dated, ...claims.filter((c) => c.kind === 'name' && ont.dimensions[c.dim!]!.type !== 'date' && !linker.columnKind(c.dim!) && claims.some((v) => v.kind === 'value' && v.dim !== c.dim && v.from === c.from && v.to === c.to)).map((c) => c.dim!)])];
}

/** 1. every claim of the question, from its text alone */
export function claimsOf(question: string, ont: Ontology, linker: Linker, at: { now?: Date; zone?: string } = {}): Claim[] {
  const { toks, raw, allCaps, lower } = words(question); const out: Claim[] = [];
  const stems = toks.map((t) => stem(t.t));
  const text = (a: number, b: number): string => toks.slice(a, b).map((t) => t.t).join(' ');
  const phrase = (kind: ClaimKind, words_: string[], more: Partial<Claim>): void => {
    if (words_.length) for (let i = 0; i + words_.length <= toks.length; i++) if (words_.every((w, k) => stems[i + k] === w)) out.push({ kind, from: i, to: i + words_.length, text: text(i, i + words_.length), ...more });
  };
  for (const id of Object.keys(ont.dimensions)) for (const p of namePhrases(ont, id)) phrase('name', p, { dim: id });
  for (const [id, e] of Object.entries(ont.entities)) for (const x of [humanize(id), ...(e.synonyms ?? [])]) phrase('noun', tokenize(x.toLowerCase()).map(stem), { id });
  for (const [id, m] of Object.entries(ont.metrics)) for (const x of new Set([...m.synonyms, humanize(id), ...(m.label ? [m.label] : [])])) phrase('definition', tokenize(x.toLowerCase()).map(stem), { id });
  const noun = (k: number): boolean => out.some((c) => c.kind === 'noun' && c.from === k);
  const named = (k: number): boolean => out.some((c) => c.kind === 'name' && (c.to === k || (c.to === k - 1 && toks[k - 1]!.t === 'is')));

  // stored values. A capital code ("AT", "NO") is read case-sensitively; a structural word only where it cannot be plain grammar
  const dims = valueDims(ont, linker);
  const framed = (k: number): boolean => {
    const w = toks[k]!.t; const prev = toks[k - 1]?.t ?? ''; const next = toks[k + 1]?.t ?? '';
    return (w === 'how' && (next === 'many' || next === 'much')) || ((w === 'many' || w === 'much') && prev === 'how') || (w === 'of' && (prev === 'number' || prev === 'count'))
      || (AUX.has(w) && (PEOPLE.has(next) || PEOPLE.has(prev))) || (PEOPLE.has(w) && (AUX.has(prev) || ['have', 'has', 'had', 'do', 'did', 'need', 'want', 'are', 'were', 'can', 'could', 'would', 'will', 'got', 'get', 'know'].includes(next)))
      || ((w === 'been' || w === 'being') && ['have', 'has', 'had', 'is', 'are', 'was', 'were', 'be'].includes(prev) && !!next)   // ("have been <value>")
      || (REQUEST.has(w) && (k === 0 || prev === 'please' || prev === 'you')) || ((w === 'me' || (w === 'us' && !noun(k + 1))) && REQUEST.has(prev))
      || (w === 'please' && (k === 0 || !next || REQUEST.has(next))) || ((w === 'hello' || w === 'hi') && k === 0) || (w === 'there' && [prev, next].some((x) => x === 'is' || x === 'are' || x === 'was' || x === 'were'));
  };
  for (let a = 0; a < toks.length; a++) for (let b = a + 1; b <= Math.min(toks.length, a + 6); b++) {
    if (b === a + 1 && toks[a]!.t === 'other' && toks[b]?.t === 'than') continue;
    if (b - a > 1 && !/^[\s\-/_]*$/.test(lower.slice(toks[b - 2]!.end, toks[b - 1]!.start))) break;
    const t = text(a, b); const last = toks[b - 1]!.t; const single = b - a === 1;
    for (const d of dims) {
      if (ont.dimensions[d]!.type === 'number' && /^[\d. ]+$/.test(t)) continue;
      let hits = linker.lookup(d, t); if (!hits.length && stem(last) !== last) hits = linker.lookup(d, t.slice(0, -1));
      // (0.2.7) after a negation, a column that stores the word in the plural is a second reading of it
      if (!hits.length) { let k = a - 1; while (k >= 0 && ['a', 'an', 'the', 'any'].includes(toks[k]!.t)) k--; if (NEGATORS.has(toks[k]?.t ?? '') && dims.some((o) => o !== d && linker.lookup(o, t).length > 0)) hits = linker.lookup(d, `${t}s`); }
      for (const cl of hits) {
        const spellings = [cl.label, ...cl.raws]; let optional = false; let written = false;
        if (single) {
          const code = spellings.some((r) => /^\p{Lu}{1,3}$/u.test(r)) && spellings.every((r) => r.toLowerCase() !== r || r.toUpperCase() === r);
          const capitals = !allCaps && raw[a] === raw[a]!.toUpperCase() && /\p{Lu}/u.test(raw[a]!);
          written = code && capitals;
          if ((NEGATORS.has(t) || t === 'yes') && !(code && capitals)) continue;   // ("no" is a negation, "yes" belongs to the column before it)
          // (written small, a code that is also a small word may still be what was meant: it can back a condition, and is not held against a plan)
          if (code && (isList(t) || NEGATORS.has(t)) && !capitals) optional = true;
          else if (!(code && capitals)) {
            // a structural word is held against a plan only where a value stands: at the end, after a column's name, or as the word counted ("how many in parcels")
            const prev = toks[a - 1]?.t; const counted = noun(b) && (prev === 'many' || (prev === 'of' && (toks[a - 2]?.t === 'number' || toks[a - 2]?.t === 'count')));
            if (STRUCTURAL.has(t) && !(!toks[b] || /[,.;:?!()]/.test(lower.slice(toks[b - 1]!.end, toks[b]!.start)) || counted || named(a))) optional = true;
            if (framed(a)) optional = true;
          }
        } else if (tokenize(spellings.join(' ').toLowerCase()).length === 0) continue;
        out.push({ kind: 'value', from: a, to: b, text: t, dim: d, label: cl.label, ...(optional ? { optional } : {}), ...(written ? { code: true } : {}) });
      }
    }
    // a column with no value list that was found to hold the word
    if (single) for (const d of linker.holders(t) ?? []) if (!framed(a) && !STRUCTURAL.has(t)) out.push({ kind: 'value', from: a, to: b, text: t, dim: d, label: t });
  }

  for (const [a, b] of negationsIn(lower, toks)) {
    if (out.some((c) => c.kind === 'value' && c.from === a && c.to === a + 1 && !c.optional)) continue;   // (a capital code that is a value is no negation)
    out.push({ kind: 'negator', from: a, to: b + 1, text: text(a, b + 1) });
  }
  const zone = at.zone ?? defaultZone(); const pre = preprocess(question); const tm = parseTime(pre, ont.time, wallClock(at.now ?? new Date(), zone));
  if (tm) { const i = pre.indexOf(tm.matched); const nth = tokOffsets(pre.slice(0, i)).length; const n = tokOffsets(tm.matched).length;
    let from = toks.findIndex((_, k) => tokOffsets(tm.matched).every((m, j) => toks[k + j]?.t === m.t)); if (from < 0) from = nth;
    out.push({ kind: 'time', from, to: Math.min(toks.length, from + n), text: tm.matched }); }
  for (const op of operatorsIn(toks)) { const from = toks.findIndex((t) => t.start === op.start); out.push({ kind: 'operator', from, to: from + op.tokens.length, text: op.word }); }
  return out;
}

/** one condition of the plan and the stretches of the question that could be what asked for it: one per value, any of the listed */
interface Need { filter: SemanticFilter; negated: boolean; /** yes/no: true = the yes rows */ flag?: boolean; per: Array<{ value: unknown; spans: Claim[] }> }

const overlaps = (a: { from: number; to: number }, b: { from: number; to: number }): boolean => a.from < b.to && b.from < a.to;
const covers = (a: { from: number; to: number }, b: { from: number; to: number }): boolean => a.from <= b.from && a.to >= b.to;
const flat = (list: SemanticFilter[] = []): SemanticFilter[] => list.flatMap((f) => (f.op === 'any' ? flat(f.value as SemanticFilter[]) : [f]));

/**
 * The lists a negation stands before ("excluding high and web", "not north, paid"), from the claims alone: the items joined by "and", "or", "nor" or a comma.
 * `both` = after "not" / "no", a list joined by "and" (or a comma): it can reach every item or only the first. A list of ONE item is given too (`items.length` 1).
 * `picked`: the words a `choices` answer reads as a condition, an item whatever they are; so is a small word that is a value and can govern nothing ("web and OR").
 * `every` (the scope veto): "nor" / "neither" open a list too, and a definition with a condition of its own is an item.
 */
function negatedLists(lower: string, toks: Tok[], claims: Claim[], picked: ReadonlyMap<number, number>, every?: { conditions: Claim[] }): Array<{ neg: number; excluding: boolean; both: boolean; none: boolean; items: Array<{ from: number; to: number }>; mention: string }> {
  const out: ReturnType<typeof negatedLists> = [];
  const things = claims.filter((c) => c.kind === 'value' || c.kind === 'name');
  const word = (k: number): string => toks[k]?.t ?? '';
  const code = (k: number): boolean => claims.some((c) => c.code && c.from === k);
  const JOIN = ['and', 'or', 'nor']; let excluding = false;
  // (a chosen value that begins with a negation is an item only of an excluding word's list: after "not" it keeps its own "not")
  const chosenItem = (k: number): boolean => picked.has(k) && (excluding || !NEGATORS.has(word(k)));
  const ending = (k: number): boolean => !toks[k + 1] || JOIN.includes(word(k + 1)) || /[^\s\-/_]/.test(lower.slice(toks[k]!.end, toks[k + 1]!.start));
  const smallValue = (k: number): boolean => ending(k) && claims.some((c) => c.kind === 'value' && c.from === k && c.to === k + 1 && (c.code || STOP.has(c.text)));
  const itemWord = (k: number, joined: boolean): boolean => (chosenItem(k) || smallValue(k)) && (!toks[k + 1] || (joined && ending(k)));
  const lead = (k: number): number => { let j = k; while (!ending(j) && !code(j) && !chosenItem(j) && ['a', 'an', 'the', 'any', 'in', 'from', 'at', 'on', 'of', 'for', 'with', 'than'].includes(word(j))) j++; return j; };
  const itemAt = (k: number): { to: number; cued: boolean } | undefined => {
    if (NEGATORS.has(word(k)) && !code(k) && !chosenItem(k)) return undefined;
    if (['over', 'under', 'above', 'below'].includes(word(k)) && /^\d/.test(word(k + 1))) return undefined;
    const at = (a: number): Claim | undefined => things.filter((c) => c.from === a && !(c.to - c.from === 1 && STRUCTURAL.has(c.text) && !c.code && !chosenItem(a) && !smallValue(a))).sort((x, y) => y.to - x.to)[0];
    const first = at(k) ?? every?.conditions.find((c) => c.from === k) ?? (chosenItem(k) ? { kind: 'value' as const, from: k, to: picked.get(k)!, text: word(k) } : undefined); if (!first) return undefined;
    let to = first.to; let cued = false;
    const named = claims.filter((c) => c.kind === 'name' && c.from === k);
    let j = to; if (word(j) === 'is') j++;
    const after = things.filter((c) => c.from === j && c.kind === 'value' && named.some((n) => n.dim === c.dim)).sort((x, y) => y.to - x.to)[0];
    if (after) { to = after.to; cued = true; } else if (named.length && (word(j) === 'yes' || word(j) === 'no')) { to = j + 1; cued = true; }
    else for (const n of claims) if (n.kind === 'name' && n.from === to && n.dim === first.dim) to = n.to;
    return { to, cued };
  };
  for (const g of claims.filter((c) => c.kind === 'negator')) {
    const w = word(g.from); const either = w === 'nor' || w === 'neither'; if (either && !every) continue;
    excluding = EXCLUDING.has(w) || either;
    let k = lead(g.to); if (excluding && !chosenItem(k) && ['both', 'either'].includes(word(k))) k = lead(k + 1); let item = itemAt(k); if (!item) continue;
    const items = [{ from: k, to: item.to }]; let ands = 0; let ors = 0; let commas = 0;
    for (;;) {
      let j = items[items.length - 1]!.to;
      for (const n of claims) if (n.kind === 'noun' && n.from === j) j = Math.max(j, n.to);
      if (!toks[j]) break;
      let joined = /,/.test(lower.slice(toks[j - 1]!.end, toks[j]!.start)); if (joined) commas++;
      if (/[&+]/.test(lower.slice(toks[j - 1]!.end, toks[j]!.start))) { joined = true; ands++; }
      while (JOIN.includes(word(j)) && !itemWord(j, joined)) { joined = true; if (word(j) === 'and') ands++; else ors++; j++; }
      if (!joined) break;
      // (a preposition here starts a clause of its own)
      // (0.2.7) "not X or in the Y": after "or" the "in" is the item's wrapper, and the item stays under the negation
      const inToo = !excluding && ['or', 'nor'].includes(word(j - 1)) && !code(j) && !claims.some((c) => c.kind === 'value' && c.from === j && c.to === j + 1);
      k = j; while (!chosenItem(k) && ['a', 'an', 'the', 'any', ...(inToo ? ['in'] : []), ...(excluding ? ['both', 'either', 'then'] : ['also'])].includes(word(k))) k++; item = itemAt(k); if (!item || (item.cued && !excluding) || (k + 1 < item.to && ['by', 'to', 'for', 'with'].includes(word(k + 1)))) break;
      items.push({ from: k, to: item.to });
    }
    out.push({ neg: g.from, excluding, both: !excluding && (ands > 0 || (commas > 0 && !ors)), none: excluding || (ands === 0 && ors > 0 && commas > 0), items, mention: lower.slice(toks[items[0]!.from]!.start, toks[items[items.length - 1]!.to - 1]!.end) });
  }
  return out;
}

/** the words after which everything is read as left out ("n't", "not" and "no" are not among them: they have rules of their own) */
const LEAVING_OUT: string[][] = [['excluding'], ['exclude'], ['except'], ['without'], ['other', 'than'], ['apart', 'from'], ['aside', 'from'], ['but', 'not'], ['not', 'counting'], ['leaving', 'out']];
/** the first such word of the question (token range), not counting one that is part of a stored value or a definition the plan uses (`held`) */
export function excludingWord(toks: Tok[], held: (i: number) => boolean = () => false): { from: number; to: number } | undefined {
  for (let i = 0; i < toks.length; i++) { const w = LEAVING_OUT.find((x) => x.every((t, k) => toks[i + k]?.t === t)); if (w && !held(i)) return { from: i, to: i + w.length }; }
  return undefined;
}
/** the one plain message for anything positive after such a word */
export const leftOutMessage = (word: string): string => `Everything after "${word}" is read as left out. Say what should be counted before it`;

/**
 * A definition whose label or synonym EXACTLY equals a maximal phrase of the question ("a", "an", "the" aside) is the reading of that phrase: the
 * values, negations and operators inside it are not claims of their own. Not so when another definition matches as much of it, a longer value or column
 * name reaches beyond it, or a column's name, a list, a negation, a grouping word or a choice outside it says otherwise.
 */
function definitionReadings(lower: string, toks: Tok[], claims: Claim[], ont: Ontology, choices: Record<string, string>): Array<{ id: string; from: number; to: number }> {
  const word = (k: number): string => toks[k]?.t ?? '';
  const values = claims.filter((c) => c.kind === 'value'); const names = claims.filter((c) => c.kind === 'name');
  const ARTICLES = new Set(['a', 'an', 'the']);
  const article = (k: number): boolean => ARTICLES.has(word(k)) && ![...values, ...names].some((v) => v.from === k && v.to === k + 1 && !(v.kind === 'value' && v.optional));
  const found: Array<{ id: string; from: number; to: number }> = [];
  for (const [id, m] of Object.entries(ont.metrics)) for (const x of new Set([...m.synonyms, ...(m.label ? [m.label] : [])])) {
    const want = tokenize(x.toLowerCase()).map(stem); if (!want.length) continue;
    for (let from = 0; from < toks.length; from++) {
      if (article(from)) continue;
      let to = from; let k = 0;
      while (k < want.length && toks[to]) {
        if (to > from && !/^[\s\-/'’]*$/.test(lower.slice(toks[to - 1]!.end, toks[to]!.start))) break;
        if (stem(word(to)) === want[k]) { k++; to++; } else if (ARTICLES.has(want[k]!)) k++; else if (article(to) && !ARTICLES.has(word(to - 1))) to++; else break;
      }
      if (k === want.length) found.push({ id, from, to });
    }
  }
  const joiner = (k: number): boolean => ['or', 'and', 'nor'].includes(word(k));
  const comma = (k: number): boolean => k >= 0 && !!toks[k + 1] && /[,&]/.test(lower.slice(toks[k]!.end, toks[k + 1]!.start));
  const listed = (v: Claim, f: { from: number; to: number }): boolean => {
    let a = f.from - 1; const before = joiner(a) || comma(a); while (joiner(a) || word(a) === 'the') a--;
    let b = f.to; const after = joiner(b) || comma(b - 1); while (joiner(b) || word(b) === 'the') b++;
    return values.some((w) => w.dim === v.dim && ((before && w.to === a + 1) || (after && w.from === b)));
  };
  return found.filter((f) => {
    const size = f.to - f.from;
    if (found.some((g) => g !== f && g.from <= f.from && g.to >= f.to && g.to - g.from > size)) return false;
    if (found.some((g) => g.id !== f.id && overlaps(f, g) && g.to - g.from >= size)) return false;
    if ([...values, ...names].some((c) => overlaps(f, c) && !covers(f, c))) return false;
    if (claims.some((c) => c.kind === 'time' && overlaps(f, c))) return false;
    for (const v of values) {
      if (!covers(f, v)) continue;
      let k = v.from; while (k > 0 && ['is', 'of', 'equals', 'not', 'the', 'a', 'an'].includes(word(k - 1))) k--;
      if (names.some((n) => n.dim === v.dim && ((n.to === k && n.from < f.from) || (n.from === v.to && n.to > f.to))) || listed(v, f)) return false;
    }
    let k = f.from - 1; while (k >= 0 && ['a', 'an', 'the', 'any', 'of', 'yet', 'even', 'in', 'from', 'at', 'for', 'with'].includes(word(k))) k--;
    if (NEGATORS.has(word(k)) || ['by', 'per', 'each', 'every'].includes(word(k))) return false;
    if ((joiner(f.from - 1) || comma(f.from - 1)) && claims.some((c) => c.kind === 'negator' && c.to <= f.from)) return false;
    // (an answer that reads a word of it as a value keeps that reading)
    return !Object.entries(choices).some(([key, id]) => id.includes('=') && tokOffsets(key.toLowerCase()).some((t) => toks.slice(f.from, f.to).some((x) => x.t === t.t)));
  });
}

/** 2 + 3. does the plan account for the question? */
export function account(input: AccountInput): Verdict {
  const { question, ontology: ont, linker, query: sq } = input; const choices = input.choices ?? {};
  const { toks, lower } = words(question);
  const all = claimsOf(question, ont, linker, { ...(input.now ? { now: input.now } : {}), ...(input.zone ? { zone: input.zone } : {}) });
  // (0.2.7) "not <definition>": the query counts the rows of the count the question's noun names and excludes the one condition, and the negation stands right
  // before the definition's words. Those words are then that definition's alone where it is chosen by name, or they are more than one word
  const excludedDefinitions = all.filter((d) => {
    if (d.kind !== 'definition' || sq.exists || ont.metrics[d.id!]!.agg !== 'count' || !ont.metrics[d.id!]!.where?.length) return false;
    let k = d.from - 1; while (k >= 0 && ['a', 'an', 'the', 'any'].includes(toks[k]!.t)) k--;
    const negator = all.find((g) => g.kind === 'negator' && g.to === k + 1); if (!negator) return false;
    // the plan's metric must be the count the question's noun names, and the condition it excludes the one the definition has beyond it
    const base = nounCount(lower, toks[negator.from]!.start, toks[d.to - 1]!.end, ont.metrics[d.id!]!.base, ont, linker, { now: input.now ?? new Date(), ...(input.zone ? { zone: input.zone } : {}), ...(input.defaultTrust ? { defaultTrust: input.defaultTrust } : {}), choices }).metric;
    const c = base === sq.metric ? complementOf(ont, base, d.id!)?.filter : undefined; if (!c) return false;
    return flat(sq.filters).some((f) => f.op === 'neq' && f.dimension === c.dimension && JSON.stringify(arr(f.value)) === JSON.stringify(arr(c.value)));
  });
  const byName = (d: Claim): boolean => d.to - d.from > 1 || Object.values(choices).includes(d.id!);
  // (0.2.6) inside the exact phrase of a definition the query counts there is nothing else to claim: a condition resting on those words is then unbacked
  const phrases: Array<{ from: number; to: number }> = [...definitionReadings(lower, toks, all, ont, choices).filter((f) => f.id === sq.metric || f.id === sq.exists?.metric), ...excludedDefinitions.filter(byName)];
  const claims = all.filter((c) => !((c.kind === 'value' || c.kind === 'negator' || c.kind === 'operator') && phrases.some((f) => covers(f, c))));
  const values = claims.filter((c) => c.kind === 'value'); const names = claims.filter((c) => c.kind === 'name'); const nouns = claims.filter((c) => c.kind === 'noun');
  const defs = claims.filter((c) => c.kind === 'definition'); const times = claims.filter((c) => c.kind === 'time');
  const orig = (a: number, b: number): string => question.slice(toks[a]!.start, toks[b - 1]!.end);
  const spanText = (a: number, b: number): string => toks.slice(a, b).map((t) => t.t).join(' ');
  const mismatch = (message: string, at_: Array<{ from: number; to: number }> = []): Verdict => ({ ok: false, kind: 'internal_mismatch', words: at_.map((x) => spanText(x.from, x.to)), message });

  const metrics = [sq.metric, ...(sq.exists ? [sq.exists.metric] : [])];
  const reach = new Set(metrics.flatMap((m) => reachableDimensions(ont, m)));
  const sure = new Set(metrics.flatMap((m) => reachableDimensions(ont, m, { reviewedOnly: true })));
  const dimOf = (id: string) => ont.dimensions[id]!;
  const conditions = [...flat(sq.filters), ...flat(sq.exists?.filters)];
  const groups = sq.groupBy ?? [];
  const flagColumn = (d: string): boolean => linker.columnKind(d)?.kind === 'yesno';
  const couldBeFlag = (d: string): boolean => dimOf(d).type !== 'date' && (!linker.columnKind(d) || flagColumn(d));
  /** columns a join declares to be the same thing */
  const tied = (a: string, b: string): boolean => Object.values(ont.joins ?? {}).some((j) => j.on.some((o) => (j.from === dimOf(a).entity && j.to === dimOf(b).entity && o.left === dimOf(a).column && o.right === dimOf(b).column) || (j.from === dimOf(b).entity && j.to === dimOf(a).entity && o.left === dimOf(b).column && o.right === dimOf(a).column)));

  /** a negation right before the words ("not yet done", "not a procedure", "not in done") */
  // (words that begin with a negation of their own, "not done", are not reached through "the" or "in")
  const negationBefore = (a: number): boolean => { const between = ['been', 'being', 'be', 'yet', 'even', 'ever', ...(NEGATORS.has(toks[a]?.t ?? '') ? [] : ['a', 'an', 'the', 'any', 'in', 'from', 'at', 'on', 'of', 'for', 'with'])]; let k = a - 1; while (k >= 0 && between.includes(toks[k]!.t)) k--; return claims.some((c) => c.kind === 'negator' && c.to === k + 1); };
  /** the dimensions whose NAME stands before (or after) the words: "with status done", "the north region" */
  const cuesAt = (a: number, b: number): { dims: string[]; spans: Claim[] } => {
    let k = a; while (k > 0 && ['is', 'the', 'a', 'an', 'not'].includes(toks[k - 1]!.t)) k--;
    const before = names.filter((n) => n.to === k); const after = names.filter((n) => n.from === b);
    const found = [...before, ...after]; return { dims: [...new Set(found.map((n) => n.dim!))], spans: found };
  };
  /** the earlier members of "red, blue or green" share the cue of the first */
  const listCue = (c: { from: number; to: number; dim?: string }): boolean => {
    let a = c.from;
    for (let guard = 0; guard < 8; guard++) {
      if (cuesAt(a, c.to).dims.includes(c.dim!)) return true;
      let k = a - 1; const between = toks[k]?.t; const comma = k >= 0 && /,/.test(lower.slice(toks[k]!.end, toks[a]!.start));
      if (between === 'or' || between === 'and' || between === 'nor') k--; else if (!comma) return false;
      while (between && toks[k]?.t === 'the') k--;
      const prev = values.find((v) => v.dim === c.dim && v.to === k + 1); if (!prev) return false; a = prev.from;
    }
    return false;
  };

  // (0.2.6) a list after a negation: which of its items are excluded (every one, or with a `scope:first` answer only the first)
  // the words a `choices` answer reads as a condition (a "not …" or "… no" reading of a phrase carries its own negation)
  const picked = new Map<number, number>();
  for (const [key, id] of Object.entries(choices)) {
    const k = tokOffsets(key.toLowerCase()).map((t) => t.t); if (!k.length) continue;
    if (!id.includes('=') || id.startsWith('not:') || (id.endsWith('=no') && NEGATORS.has(k[0]!))) continue;
    for (let i = 0; i + k.length <= toks.length; i++) if (k.every((w, j) => toks[i + j]!.t === w)) picked.set(i, i + k.length);
  }
  const lists = negatedLists(lower, toks, claims, picked).filter((l) => l.items.length > 1);
  const scopeOf = (l: (typeof lists)[number]): 'all' | 'first' | 'ask' | 'own' => {
    if (l.none) return 'all';
    if (!l.both) return 'own';
    const pick = Object.entries(choices).find(([key]) => key.toLowerCase() === l.mention)?.[1];
    return pick === 'scope:all' ? 'all' : pick === 'scope:first' ? 'first' : 'ask';
  };
  const inExcluded = (a: number): boolean => lists.some((l) => scopeOf(l) === 'all' && l.items.some((i) => a >= i.from && a < i.to));

  // ── choices first: each must be exactly what the plan does with those words ──
  const skip: Array<{ from: number; to: number }> = [];   // (words a choice turned into no condition)
  const chosen: Array<{ from: number; to: number; dim?: string; id: string }> = [];
  const settled: Array<{ from: number; to: number }> = [];   // (words a definition was chosen for: definition or value is answered there)
  for (const [key, id] of Object.entries(choices)) {
    const k = tokOffsets(key.toLowerCase()).map((t) => t.t); if (!k.length) continue;
    // a definition chosen for its words ("jobs done", which need not stand together): definition or value is answered on each of them
    if (ownEntry(ont.metrics, id)) {
      const at_ = toks.flatMap((t, i) => (k.includes(t.t) ? [{ from: i, to: i + 1 }] : [])); if (!at_.length) continue;
      if (!metrics.includes(id) && !excludedDefinitions.some((d) => d.id === id)) return mismatch(`the chosen definition ${id} is not the one the query counts`, at_); settled.push(...at_); continue;
    }
    const spots: number[] = []; for (let i = 0; i + k.length <= toks.length; i++) if (k.every((w, j) => toks[i + j]!.t === w)) spots.push(i);
    if (!spots.length) continue;
    const joinsItems = (i: number): boolean => lists.some((l) => l.items.some((x, n) => n > 0 && i >= l.items[n - 1]!.to && i < x.from));
    const at_ = spots.find((i) => !joinsItems(i)) ?? spots[0]!;
    const span = { from: at_, to: at_ + k.length };
    if (id === 'grammar') { for (const i of spots) skip.push({ from: i, to: i + k.length }); continue; }
    if (id.startsWith('metric:')) { if (sq.metric !== id.slice(7)) return mismatch(`the chosen definition ${id.slice(7)} is not the one the query counts`, [span]); skip.push(span); continue; }
    const m = /^(not:)?([^=]+)=(.*)$/.exec(id); if (!m || !ont.dimensions[m[2]!]) continue;
    // (0.2.7) "not held or done": a later word of an "or" list after a negation, of the same column as the words before it, is left out with them
    const goesOn = lists.some((l) => scopeOf(l) === 'own' && l.items.some((x, n) => n > 0 && x.from === span.from && l.items.slice(0, n).every((y) => values.some((v) => v.dim === m[2] && v.from === y.from && v.to === y.to))));
    const dim = m[2]!; const label = m[3]!; const negated = !!m[1] || goesOn || negationBefore(span.from) || inExcluded(span.from) || (excludingWord(toks)?.to ?? Infinity) <= span.from;   // (after an excluding word a chosen reading is left out)
    const flag = (label === 'yes' || label === 'no') && couldBeFlag(dim) && !values.some((v) => v.dim === dim && v.from === span.from && v.to === span.to);
    const want = flag ? (label === 'yes') !== negated : undefined;
    const has = conditions.some((f) => {
      if (f.dimension !== dim) return false; const vs = arr(f.value).map((v) => String(v).toLowerCase());
      if (flag) return want ? (['eq', 'in'].includes(f.op) && vs.every((v) => YES.has(v))) || f.op === 'gt' || f.op === 'present' : (['eq', 'in'].includes(f.op) && vs.every((v) => NO.has(v))) || (f.op === 'neq' && vs.every((v) => YES.has(v)));
      return (negated ? f.op === 'neq' : f.op === 'eq' || f.op === 'in') && vs.includes(label.toLowerCase());
    });
    if (!has) return mismatch(`the query does not do what was chosen for "${key}" (${id})`, [span]);
    chosen.push({ ...span, dim, id });
  }
  const chosenAt = (a: number, b: number) => chosen.filter((c) => c.from < b && a < c.to);
  const excused = new Set((input.excused ?? []).map((w) => w.toLowerCase()));
  const isExcused = (c: { from: number; to: number }): boolean => excused.size > 0 && toks.slice(c.from, c.to).some((t) => excused.has(t.t));

  // ── what backs each condition of the plan ──
  const needs: Need[] = [];
  for (const f of conditions) {
    const negated = f.op === 'neq' || f.op === 'empty' || f.op === 'unlinked';
    const need: Need = { filter: f, negated, per: [] };
    // (0.2.7) the words of a definition back the NEGATION of its condition only where they passed the "not <definition>" test above (the noun's count, the one extra)
    const asDefinition = defs.filter((d) => (ont.metrics[d.id!]!.where ?? []).some((w) => w.dimension === f.dimension && JSON.stringify(arr(w.value)) === JSON.stringify(arr(f.value)) && (f.op !== 'neq' || (w.op as string) === 'neq' || excludedDefinitions.includes(d))));
    if (f.op === 'linked' || f.op === 'unlinked') { const to = ont.joins![f.join!]!.to; need.per.push({ value: to, spans: nouns.filter((n) => n.id === to) }); needs.push(need); continue; }
    const d = f.dimension; const own = names.filter((n) => n.dim === d);
    const lows = arr(f.value).map((v) => String(v).toLowerCase());
    const flagValue = f.value !== null && flagColumn(d) && lows.every((v) => YES.has(v) || NO.has(v));
    // (the value may be written in the singular of a stored plural: "with shape crate" where "crates" is stored is no "has a shape")
    const cueOfValue = (n: Claim): boolean => { const k = toks[n.to]?.t === 'is' ? n.to + 1 : n.to; return values.some((v) => v.dim === d && (v.from === n.to || v.from === k)) || (!!toks[k] && linker.has(d) && linker.lookup(d, `${toks[k]!.t}s`).length > 0); };
    if (f.op === 'empty' || f.op === 'present' || f.value === null) need.per.push({ value: f.op, spans: [...own.filter((n) => !cueOfValue(n)), ...asDefinition] });
    else if (['gt', 'gte', 'lt', 'lte'].includes(f.op) || (dimOf(d).type === 'number' && !flagValue && typeof arr(f.value)[0] === 'number' && !values.some((v) => v.dim === d))) {
      const nums: Claim[] = toks.flatMap((t, i) => (/^\d/.test(t.t) ? [{ kind: 'value' as const, from: i, to: i + 1, text: t.t }] : []));
      need.per.push({ value: f.value, spans: [...(f.op === 'gt' && Number(f.value) === 0 ? own : []), ...nums, ...asDefinition] });
    } else if (dimOf(d).type === 'date') need.per.push({ value: f.value, spans: times });
    else {
      if (flagValue) { need.flag = f.op === 'neq' ? !lows.every((v) => YES.has(v)) : lows.every((v) => YES.has(v)); need.negated = !need.flag; }
      for (const value of flagValue ? [lows[0]] : arr(f.value)) {
        const key = String(value).toLowerCase(); const spans: Claim[] = [...asDefinition];
        if (flagValue) for (const n of own) spans.push((toks[n.to]?.t === 'yes' || toks[n.to]?.t === 'no') && !values.some((v) => v.code && v.from === n.to) ? { ...n, to: n.to + 1 } : n);
        const same = (v: Claim): boolean => v.label!.toLowerCase() === key || linker.lookup(v.dim!, String(value)).some((c) => c.label === v.label);
        spans.push(...values.filter((v) => v.dim === d && same(v)));
        // the same value in another table's column (this one has no row with it)
        if (!spans.length) spans.push(...values.filter(same));
        // values that contain the words ("304 tube"), and several spellings of one
        if (!spans.length && !flagValue) {
          const have = new Set([String(value), ...linker.rawsFor(d, String(value))].flatMap((x) => tokenize(x.toLowerCase())));
          for (let a = 0; a < toks.length; a++) { let b = a; while (b < toks.length && (have.has(toks[b]!.t) || have.has(stem(toks[b]!.t)))) b++;
            if (b > a) { if (toks.slice(a, b).some((t) => !STRUCTURAL.has(t.t))) spans.push({ kind: 'value', from: a, to: b, text: spanText(a, b), dim: d, label: String(value) }); a = b; } }
        }
        need.per.push({ value, spans: spans.filter((x) => x.kind === 'definition' || !phrases.some((f) => covers(f, x))) });
      }
    }
    needs.push(need);
  }

  // one word backs one condition (the values of one list may share their words)
  const used: Claim[] = []; const taken = new Map<number, number>();
  const assignment: Claim[][] = needs.map(() => []);
  const order = needs.map((_, i) => i).sort((a, b) => needs[a]!.per.reduce((n, p) => n + p.spans.length, 0) - needs[b]!.per.reduce((n, p) => n + p.spans.length, 0));
  let steps = 0;
  const place = (o: number, p: number): boolean => {
    if (o === order.length) return true;
    if (++steps > 4000) return false;
    const i = order[o]!; const need = needs[i]!; if (p === need.per.length) return place(o + 1, 0);
    // the longest reading of a place first
    for (const span of [...need.per[p]!.spans].sort((a, b) => Number(!!a.optional) - Number(!!b.optional) || b.to - b.from - (a.to - a.from) || a.from - b.from)) {
      if (skip.some((x) => overlaps(span, x))) continue;
      const pinned = chosenAt(span.from, span.to); if (pinned.length && !pinned.some((c) => c.dim === need.filter.dimension)) continue;
      const mine: number[] = []; let free = true;
      for (let k = span.from; k < span.to; k++) { const by = taken.get(k); if (by !== undefined && by !== i) free = false; else if (by === undefined) mine.push(k); }
      // two words of the same text, two conditions: fine; the same word twice: not
      if (!free) continue;
      for (const k of mine) taken.set(k, i); assignment[i]!.push(span);
      if (place(o, p + 1)) return true;
      for (const k of mine) taken.delete(k); assignment[i]!.pop();
    }
    return false;
  };
  if (!place(0, 0)) {
    const poor = needs.filter((n) => n.per.some((p) => !p.spans.length));
    return mismatch(`the query has ${poor.length ? 'a condition no word of the question asks for' : 'two conditions that rest on the same words'}: ${(poor.length ? poor : needs).map((n) => `${n.filter.dimension || n.filter.join} ${n.filter.op} ${JSON.stringify(n.filter.value)}`).join(', ')}`, poor.length ? [] : assignment.flat());
  }
  assignment.forEach((spans) => used.push(...spans));

  // several values of one column are one list where the question joins them ("red or blue", "red, blue and green") or writes them side by side ("north south")
  const notes: string[] = [];
  for (const [i, spans] of assignment.entries()) {
    const distinct = [...new Map(spans.filter((s) => s.kind === 'value').map((s) => [`${s.from}:${s.to}`, s])).values()].sort((a, b) => a.from - b.from);
    for (let k = 1; k < distinct.length; k++) {
      const x = distinct[k - 1]!; const y = distinct[k]!; const gapToks = toks.slice(x.to, y.from).map((t) => t.t);
      if (gapToks.some((t) => t === 'or' || t === 'and' || t === 'nor') || /[,&]/.test(lower.slice(toks[x.to - 1]!.end, toks[y.from]?.start ?? lower.length))) continue;
      const f = needs[i]!.filter;
      // (not where one of the two could name a column as well: "held done" is then no list of values)
      if (!gapToks.length && !names.some((n) => (n.from === x.from && n.to === x.to) || (n.from === y.from && n.to === y.to)) && (f.op === 'in' || f.op === 'neq') && /^\s+$/.test(lower.slice(toks[x.to - 1]!.end, toks[y.from]!.start))) { notes.push(`"${orig(x.from, y.to)}" -> ${f.op === 'neq' ? 'neither' : 'either'} of the two values of ${f.dimension}`); continue; }
      return { ok: false, kind: 'unknown_value', words: [orig(x.from, x.to), orig(y.from, y.to)], message: `"${orig(x.from, x.to)}" and "${orig(y.from, y.to)}" are two values of ${needs[i]!.filter.dimension} that nothing joins: it could mean both at once or either (name them in one list, "A or B")` };
    }
  }

  // ── groupings ──
  const groupSpans: Claim[] = [];
  for (const g of groups) {
    const gw = groupWords(ont, g).map((w) => tokenize(w).map(stem)); const byName = /(^|_)(name|title|label)$/i.test(dimOf(g).column) || dimOf(g).column === dimOf(g).entity;   // ("per depot" is the depot's name)
    const found: Claim[] = [...names.filter((n) => n.dim === g), ...(byName ? nouns.filter((n) => n.id === dimOf(g).entity) : [])];
    for (const w of gw) for (let i = 0; i + w.length <= toks.length; i++) if (w.every((x, k) => stem(toks[i + k]!.t) === x)) found.push({ kind: 'name', from: i, to: i + w.length, text: spanText(i, i + w.length), dim: g });
    const where = toks.findIndex((t) => t.t === 'where'); if (where >= 0) found.push({ kind: 'name', from: where, to: where + 1, text: 'where', dim: g });
    if (!found.length) return mismatch(`the query groups by ${g}, which no word of the question asks for`);
    groupSpans.push(...found.filter((c) => c.from > 0 && ['by', 'per', 'each', 'every', 'and', ',', 'the', 'a', 'an'].includes(toks[c.from - 1]!.t) || c.text === 'where'));
    used.push(...found);
  }
  // ── the period ──
  if (sq.time && !times.length) return mismatch('the query has a period that no word of the question asks for');
  if (sq.time) used.push(...times);

  // ── the counted thing: the words of its definitions, and the nouns ──
  const own = new Set(metrics.flatMap((id) => { const m = ont.metrics[id]!; return [...m.synonyms, humanize(id), ...(m.label ? [m.label] : [])].flatMap((x) => tokenize(x.toLowerCase())).map(stem); }));
  const metricWord = (k: number): boolean => own.has(stem(toks[k]!.t)) && !isList(toks[k]!.t);
  const usedAt = (k: number): boolean => used.some((u) => u.from <= k && k < u.to);
  const inUsed = (c: Claim): boolean => { for (let k = c.from; k < c.to; k++) if (!usedAt(k)) return false; return true; };
  /** a longer claim that is used holds these words */
  const heldByLonger = (c: Claim): boolean => [...used, ...nouns, ...defs.filter((d) => metrics.includes(d.id!) && !ont.metrics[d.id!]!.where?.length), ...values.filter((v) => used.some((u) => u.from === v.from && u.to === v.to && u.dim === v.dim))]
    .some((u) => covers(u, c) && u.to - u.from > c.to - c.from);

  /** the readings the words from..to can have, as conditions */
  const readingsAt = (a: number, b: number): Array<{ id: string; label: string; dim: string }> => {
    const out: Array<{ id: string; label: string; dim: string }> = [];
    let dims = values.filter((v) => v.from === a && v.to === b && reach.has(v.dim!) && !v.optional);
    const confirmed = dims.filter((v) => sure.has(v.dim!)); if (confirmed.length) dims = confirmed;
    const best = Math.max(0, ...dims.map((v) => trustRank(trustOf(ont, 'dimension', v.dim!, input.defaultTrust ?? 'reviewed'))));
    dims = dims.filter((v) => trustRank(trustOf(ont, 'dimension', v.dim!, input.defaultTrust ?? 'reviewed')) === best);
    for (const v of dims) if (!out.some((o) => o.dim === v.dim || tied(o.dim, v.dim!))) out.push({ id: `${v.dim}=${v.label}`, label: `the value "${v.label}" of ${v.dim}`, dim: v.dim! });
    // (of two columns of one name, the counted table's own is the one a bare name means)
    const flags = names.filter((n) => n.from === a && n.to === b && reach.has(n.dim!) && couldBeFlag(n.dim!));
    const counted = flags.filter((n) => dimOf(n.dim!).entity === ont.metrics[sq.metric]!.base);
    for (const n of counted.length ? counted : flags) if (!out.some((o) => o.dim === n.dim)) out.push({ id: `${n.dim}=yes`, label: `the yes/no column ${n.dim}`, dim: n.dim! });
    // a value that starts with a negation is also the negation of the shorter value
    if (b - a > 1 && NEGATORS.has(toks[a]!.t) && out.length) {
      for (const v of values) if (v.from === a + 1 && v.to === b && reach.has(v.dim!)) out.push({ id: `not:${v.dim}=${v.label}`, label: `not the value "${v.label}" of ${v.dim}`, dim: v.dim! });
      for (const n of names) if (n.from === a + 1 && n.to === b && reach.has(n.dim!) && couldBeFlag(n.dim!) && !out.some((o) => o.id === `${n.dim}=no`)) out.push({ id: `${n.dim}=no`, label: `the yes/no column ${n.dim}, its "no" rows`, dim: n.dim! });
    }
    return out;
  };
  /** definitions that carry a condition of their own and whose words stand here */
  const definitionsAt = (a: number, b: number): Claim[] => (settled.some((x) => x.from < b && a < x.to) ? [] : defs.filter((d) => d.from <= a && d.to >= b && !!ont.metrics[d.id!]!.where?.length));
  const ambiguous = (a: number, b: number, readings: Array<{ id: string; label: string }>): Verdict => {
    const mention = spanText(a, b);
    return { ok: false, kind: 'ambiguous', words: [mention], message: `"${orig(a, b)}" can be read in more than one way (${readings.map((r) => r.label).join('; ')}), and nothing in the question says which`,
      clarification: { kind: 'value', mention, question: `"${mention}" can be read in more than one way here. Which do you mean?`, interpretations: readings.map((r) => ({ id: r.id, label: r.label })) } };
  };
  const unknown = (c: { from: number; to: number }, what: string): Verdict => ({ ok: false, kind: 'unknown_value', words: [orig(c.from, c.to)], message: `"${orig(c.from, c.to)}" ${what}, and the query does not use it` });

  // words that a cue or a choice gave to a column's value are that value's alone: a definition that carries its own condition may not rest on them
  // as well ("jobs with status made" counted as "made jobs")
  for (const [i, spans] of assignment.entries()) for (const s of spans) {
    const f = needs[i]!.filter; if (s.kind !== 'value' || !f.dimension) continue;
    if (!(chosenAt(s.from, s.to).some((c) => c.dim === f.dimension) || cuesAt(s.from, s.to).dims.includes(f.dimension))) continue;
    for (const id of metrics) {
      const where = ont.metrics[id]!.where ?? []; if (!where.length || where.some((w) => w.dimension === f.dimension)) continue;
      const said = defs.filter((d) => d.id === id);
      if (said.length && said.every((d) => overlaps(d, s))) return mismatch(`the words "${orig(s.from, s.to)}" are the value of ${f.dimension} here, and the definition ${id} rests on them too`, [s]);
    }
  }

  // ── two readings on words the plan used ──
  for (const [i, spans] of assignment.entries()) for (const s of spans) {
    const f = needs[i]!.filter; if (!f.dimension || f.value === null) continue;
    if (chosenAt(s.from, s.to).length) continue;
    const cue = cuesAt(s.from, s.to);
    if (cue.dims.includes(f.dimension) || listCue({ from: s.from, to: s.to, dim: f.dimension })) continue;
    const pinnedElsewhere = values.find((v) => v.from === s.from && v.to === s.to && reach.has(v.dim!) && cue.dims.includes(v.dim!));
    if (pinnedElsewhere && !tied(pinnedElsewhere.dim!, f.dimension)) return unknown(pinnedElsewhere, `stands beside the name of ${pinnedElsewhere.dim}`);
    const readings = readingsAt(s.from, s.to).filter((r) => !cue.dims.length || cue.dims.includes(r.dim) || !values.some((v) => v.from === s.from && cue.dims.includes(v.dim!)));
    const distinct = new Set(readings.map((r) => r.id));
    if (distinct.size > 1 && (!needs[i]!.flag || readings.some((r) => r.dim !== f.dimension))) return ambiguous(s.from, s.to, readings);
    // the words are also a definition of their own ("made jobs") and a condition
    if (values.some((v) => v.from === s.from && v.to === s.to)) { const d = definitionsAt(s.from, s.to).find((x) => x.to - x.from === s.to - s.from && !ont.metrics[x.id!]!.where!.some((w) => w.dimension === f.dimension));
      if (d) return ambiguous(s.from, s.to, [...readings, { id: `metric:${d.id}`, label: `the definition ${d.id}` }]); }
  }

  // (0.2.6) a limiting word a column holds ("only north"): the value or plain grammar, never chosen for the person
  for (const [i, spans] of assignment.entries()) for (const s of spans) {
    const f = needs[i]!.filter; if (s.kind !== 'value' || s.to - s.from !== 1 || !LIMITERS.has(s.text) || !f.dimension) continue;
    if (chosenAt(s.from, s.to).length || cuesAt(s.from, s.to).dims.includes(f.dimension) || listCue({ from: s.from, to: s.to, dim: f.dimension })) continue;
    return ambiguous(s.from, s.to, [...readingsAt(s.from, s.to), { id: 'grammar', label: `no condition: "${s.text}" is only part of the sentence` }]);
  }
  // (0.2.6) a list after a negation: every item is excluded, or the question is asked back; a choice keeps the negation
  for (const l of lists) {
    const scope = scopeOf(l); if (scope === 'own') continue;
    if (scope === 'ask') return { ok: false, kind: 'ambiguous', words: [l.mention], message: `"${orig(l.items[0]!.from, l.items[l.items.length - 1]!.to)}" follows a negation that may reach every item or only the first`,
      clarification: { kind: 'value', mention: l.mention, question: `Does the negation before "${l.mention}" reach every item or only the first?`, interpretations: [{ id: 'scope:all', label: 'none of them' }, { id: 'scope:first', label: 'only the first is excluded' }] } };
    for (const [k, item] of l.items.entries()) {
      if (skip.some((x) => overlaps(item, x)) || isExcused(item)) continue;
      const mine = needs.filter((_, i) => assignment[i]!.some((s) => overlaps(s, item)));
      const wanted = scope === 'all' || k === 0;
      if (!mine.length || mine.some((n) => n.negated !== wanted)) return mismatch(`"${orig(item.from, item.to)}" is in a list after a negation: it has to be ${wanted ? 'excluded' : 'required'}, and the query does not do that`, [item]);
    }
  }

  // (0.2.6) after "excluding", "except", "without", "other than" a later value is required only where a word begins a clause of its own before it
  // ("… except web orders IN north"): "… excluding high as well as web" is not answered with web required
  const after = claims.filter((c) => c.kind === 'negator' && EXCLUDING.has(toks[c.from]!.t));
  if (after.length) for (const [i, n] of needs.entries()) {
    if (n.negated || !n.filter.dimension || n.filter.value === null) continue;
    for (const s of assignment[i]!) {
      if (s.kind !== 'value' || !after.some((g) => g.to <= s.from)) continue;
      let k = s.from - 1; while (k >= 0 && (['a', 'an', 'the'].includes(toks[k]!.t) || names.some((x) => x.from <= k && k < x.to && x.dim === n.filter.dimension))) k--;
      // (a word that itself backs a condition begins no clause: "except IN AT" with "in" chosen as a code)
      if (CLAUSE.has(toks[k]?.t ?? '') && !taken.has(k)) continue;
      // (a chosen reading says WHICH value is meant, not whether the excluding word reaches it)
      if (chosenAt(s.from, s.to).length) return mismatch(`"${orig(s.from, s.to)}" follows an excluding word, and nothing says whether it is excluded too or required`, [s]);
      return unknown(s, 'follows an excluding word, and nothing says whether it is excluded too or required');
    }
  }

  // ("excluding web and over 100": the comparison may be excluded too)
  if (after.length) for (const [i, n] of needs.entries()) {
    if (!['gt', 'gte', 'lt', 'lte'].includes(n.filter.op)) continue;
    for (const s of assignment[i]!) {
      const g = after.find((x) => x.to <= s.from); if (!g) continue;
      let k = s.from - 1; while (k > g.to && (COMPARING.has(toks[k]!.t) || names.some((x) => x.from <= k && k < x.to))) k--;
      if (!['and', 'or', 'nor'].includes(toks[k]!.t) && !/,/.test(lower.slice(toks[k]!.end, toks[k + 1]!.start))) continue;
      return unknown(s, 'is compared right after an excluding word\'s list, and nothing says whether it is excluded too or required');
    }
  }

  // a capital code that is also a preposition, where a place can follow ("orders AT the north depot", "IN FR"): the code or the preposition
  for (const v of values) {
    if (!v.code || !['in', 'on', 'at', 'to', 'of', 'by', 'as'].includes(v.text) || chosenAt(v.from, v.to).length || cuesAt(v.from, v.to).dims.includes(v.dim!)) continue;
    const list = (w: Claim): boolean => w.dim === v.dim && (/,/.test(lower.slice(toks[v.to - 1]!.end, toks[w.from]!.start)) || (!!w.code && nouns.some((n) => n.from >= w.to)));
    if (toks[v.to]?.t === 'the' || values.some((w) => w.from === v.to && !w.optional && reach.has(w.dim!) && !list(w))) return unknown(v, 'is written like a code and can also be the preposition before what follows');
  }

  // ── every claim is used ──
  const timeColumn = sq.time ? dimOf(sq.time.dimension ?? ont.metrics[sq.metric]!.time ?? '')?.column : undefined;
  const grouped = (c: Claim): boolean => groupSpans.some((g) => overlaps(c, g));
  for (const v of values) {
    if (v.optional || !reach.has(v.dim!) || isExcused(v)) continue;
    if (skip.some((x) => overlaps(v, x)) || grouped(v) || times.some((t) => covers(t, v))) continue;
    if (chosenAt(v.from, v.to).length) continue;
    // "amount over 100": the word is the comparison the query makes, not the value spelled like it (unless its column's name says so)
    if (['over', 'under', 'above', 'below'].includes(v.text) && /^\d/.test(toks[v.to]?.t ?? '') && needs.some((n, i) => ['gt', 'gte', 'lt', 'lte'].includes(n.filter.op) && assignment[i]!.some((s) => s.from === v.to)) && !cuesAt(v.from, v.to).dims.includes(v.dim!)) continue;
    // "orders shipped in March": the word names the date column the period is applied to
    if (timeColumn && v.to - v.from === 1 && dateVerb(v.text, timeColumn)) continue;
    if (needs.some((n, i) => assignment[i]!.some((s) => covers(s, v)) && (n.filter.dimension === v.dim || n.per.some((p) => String(p.value).toLowerCase() === v.label!.toLowerCase())))) continue;
    // another claim on the same words is used as a condition: the two readings were judged above (never when a column's name pins this one)
    if (!cuesAt(v.from, v.to).dims.includes(v.dim!) && used.some((u) => u.from === v.from && u.to === v.to && (u.kind === 'value' || u.dim === v.dim)) ) continue;
    if (heldByLonger(v)) continue;
    // the condition a counted definition declares: the query applies it ("jobs in held state" for a definition of held jobs)
    if (metrics.some((id) => (ont.metrics[id]!.where ?? []).some((w) => w.dimension === v.dim && arr(w.value).some((x) => String(x).toLowerCase() === v.label!.toLowerCase())))) continue;
    // the same value said twice is one value
    if (values.some((w) => w !== v && w.dim === v.dim && w.label === v.label && w.text === v.text && assignment.flat().some((s) => covers(s, w)))) continue;
    // a longer stored value holds it, and that one is judged by itself
    if (values.some((w) => covers(w, v) && w.to - w.from > v.to - v.from && reach.has(w.dim!))) continue;
    // the name of a column standing before its value ("status done", "done yes")
    if (names.some((n) => n.from === v.from && n.to === v.to && (values.some((w) => w.dim === n.dim && (w.from === n.to || (toks[n.to]?.t === 'is' && w.from === n.to + 1))) || ((toks[n.to]?.t === 'yes' || toks[n.to]?.t === 'no') && !values.some((w) => w.code && w.from === n.to))))) continue;
    const readings = readingsAt(v.from, v.to);
    const cued = cuesAt(v.from, v.to).dims.includes(v.dim!);
    const def = definitionsAt(v.from, v.to).find((d) => metrics.includes(d.id!));
    // the words of the counted thing's own definition ("sealed parcels"): a value only when it has a second reading
    if (!cued && inDefinition(v)) { if (def && !ont.metrics[def.id!]!.where!.some((w) => w.dimension === v.dim)) return ambiguous(v.from, v.to, [...readings, { id: `metric:${def.id}`, label: `the definition ${def.id}` }]); continue; }
    if (!cued && readings.length > 1) return ambiguous(v.from, v.to, readings);
    return unknown(v, `is a value of ${[...new Set(values.filter((w) => w.from === v.from && w.to === v.to && reach.has(w.dim!)).map((w) => w.dim))].join(', ')}`);
  }
  function inDefinition(c: Claim): boolean { return defs.some((d) => metrics.includes(d.id!) && covers(d, c)) || (c.to - c.from === 1 && metricWord(c.from)); }

  // a yes/no column named and not used ("done tasks")
  for (const n of names) {
    if (!reach.has(n.dim!) || !flagColumn(n.dim!) || isExcused(n) || skip.some((x) => overlaps(n, x)) || chosenAt(n.from, n.to).length) continue;
    if (inUsed(n) || grouped(n) || heldByLonger(n) || inDefinition(n) || times.some((t) => covers(t, n))) continue;
    if (names.some((m) => m !== n && overlaps(m, n) && (m.to - m.from > n.to - n.from || used.some((u) => u.dim === m.dim && overlaps(u, m))))) continue;
    if (toks.slice(n.from, n.to).every((t) => isList(t.t))) continue;
    return unknown(n, `names the yes/no column ${n.dim}`);
  }

  // "tasks were done" where done_at is empty for some rows: that says which rows, and no condition of the query does
  if (!sq.time) for (const d of reach) {
    const k = linker.columnKind(d); if (dimOf(d).type !== 'date' || !k || k.kind !== 'other' || !k.hasBlank) continue;
    for (const [i, t] of toks.entries()) {
      const at_ = { from: i, to: i + 1 };
      if (!dateVerb(t.t, dimOf(d).column) || inUsed(at_ as Claim) || needs.some((n) => n.filter.dimension === d) || skip.some((x) => overlaps(at_ as Claim, x)) || chosenAt(i, i + 1).length || isExcused(at_)) continue;
      if (names.some((n) => n.from <= i && n.to > i && n.to - n.from > 1) || defs.some((x) => metrics.includes(x.id!) && covers(x, at_)) || groupSpans.some((g) => overlaps(g, at_))) continue;
      return unknown(at_, `says what the date column ${d} records, and that column is empty for some rows`);
    }
  }
  // "not A or B" where B stands bare: the negation may reach B or not
  for (const f of sq.filters ?? []) if (f.op === 'any') {
    const members = (f.value as SemanticFilter[]).map((m) => { const i = needs.findIndex((n) => n.filter === m); return { i, negated: needs[i]?.negated, span: assignment[i]?.[0] }; }).filter((m) => m.span).sort((a, b) => a.span!.from - b.span!.from);
    for (let k = 1; k < members.length; k++) {
      const first = members[0]!; const later = members[k]!;
      let or = later.span!.from - 1; while (['a', 'an', 'the', 'any', 'in'].includes(toks[or]?.t ?? '')) or--;   // (0.2.7) "or in the Y" is still the "or" list
      if (!first.negated || later.negated || toks[or]?.t !== 'or' || !claims.some((c) => c.kind === 'negator' && c.to <= first.span!.from)) continue;
      const [a, b] = [orig(first.span!.from, first.span!.to), orig(later.span!.from, later.span!.to)];
      return { ok: false, kind: 'unknown_value', words: [orig(first.span!.from, later.span!.to)], message: `"${orig(first.span!.from, later.span!.to)}" after a negation can be read two ways (the negation may reach both or only the first). Say "not ${a} and not ${b}" to leave out both` };
    }
  }
  // negations: each stands before (or right after) a condition that negates, and each negating condition has one
  const negators = claims.filter((c) => c.kind === 'negator');
  const numeric = conditions.some((f) => ['gt', 'gte', 'lt', 'lte'].includes(f.op));
  const negatedSpans = needs.flatMap((n, i) => (n.negated ? assignment[i]! : []));
  const between = (a: number, b: number): boolean => { for (let k = a; k < b; k++) { const t = toks[k]!.t; if (!(isList(t) || NEGATORS.has(t) || ['yet', 'single', 'one', 'also', 'even', 'those', 'outside', 'been', 'being', 'be', 'set', 'filled', 'other', 'than'].includes(t) || names.some((n) => n.from <= k && k < n.to) || nouns.some((n) => n.from <= k && k < n.to) || negatedSpans.some((s) => s.from <= k && k < s.to))) return false; } return true; };
  const holdsNegation = (g: Claim): boolean => values.some((v) => covers(v, g) && used.some((u) => covers(u, v))) || defs.some((d) => metrics.includes(d.id!) && covers(d, g)) || used.some((u) => covers(u, g) && u.to - u.from > g.to - g.from);
  for (const g of negators) {
    // (0.2.6) "that weren't or held": a negation joined to nothing is not a sentence that can be read
    if (['or', 'and'].includes(toks[g.to]?.t ?? '') && !isExcused(g) && !skip.some((x) => overlaps(g, x)) && !values.some((v) => covers(v, g)) && !used.some((u) => u.from === g.to)) return unknown({ from: g.from, to: g.to + 1 }, 'is a negation with nothing right after it');
    // "no more than 100", "not less than 3": part of a comparison the query makes
    if (numeric && ['more', 'less', 'fewer'].includes(toks[g.to]?.t ?? '') && toks[g.to + 1]?.t === 'than') continue;
    if (isExcused(g) || skip.some((x) => overlaps(g, x)) || times.some((t) => covers(t, g)) || chosenAt(g.from, g.to).length || holdsNegation(g)) continue;
    // a definition counted here whose own words hold the negation ("parcels not checked" for "parcels that are not checked")
    const said = new Set(toks.map((t) => stem(t.t)));
    if (metrics.some((id) => ont.metrics[id]!.synonyms.some((x) => { const w = tokenize(x.toLowerCase()); return w.some((t) => NEGATORS.has(t)) && w.every((t) => NEGATORS.has(t) || said.has(stem(t))); }))) continue;
    if (negatedSpans.some((s) => covers(s, g) || (s.from >= g.from && (s.from <= g.to || between(g.to, s.from))) || s.to === g.from || (s.to < g.from && between(s.to, g.from)))) continue;
    return unknown(g, 'is a negation');
  }
  for (const [i, n] of needs.entries()) {
    if (!n.negated || !assignment[i]!.length || assignment[i]!.some((s) => s.kind === 'definition')) continue;   // (a definition's own condition needs no word of negation)
    const said = assignment[i]!.some((s) => negators.some((g) => g.from <= s.to) || toks.slice(s.from, s.to + 1).some((t) => NO.has(t.t) || NEGATORS.has(t.t))) || negators.length > 0 || toks.some((t) => ['empty', 'blank', 'unset', 'outside', 'unfilled'].includes(t.t));   // ("where courier is empty")
    if (!said) return mismatch(`the query negates ${n.filter.dimension || n.filter.join}, which no word of the question asks for`, assignment[i]!);
  }

  // periods
  for (const t of times) if (!sq.time && !inUsed(t) && !isExcused(t) && !defs.some((d) => metrics.includes(d.id!) && covers(d, t)) && !needs.some((n) => dimOf(n.filter.dimension || '')?.type === 'date')) return unknown(t, 'is a period');

  // operators: each must be visible in the plan
  const m = ont.metrics[sq.metric]!; const listed = conditions.reduce((n, f) => n + Math.max(1, arr(f.value).length), 0);
  const things = listed + groups.length + (sq.time ? 1 : 0) + (sq.exists ? 1 : 0) + (m.where?.length ?? 0);
  for (const o of claims.filter((c) => c.kind === 'operator')) {
    if (isExcused(o) || skip.some((x) => overlaps(o, x))) continue;
    if ([...values, ...names, ...defs.filter((d) => metrics.includes(d.id!)), ...times].some((c) => covers(c, o) && (c.kind !== 'value' || used.some((u) => covers(u, c))))) continue;
    if (times.some((t) => t.from >= o.from && t.from <= o.to + 1)) continue;
    const w = o.text;
    // ("green or green": a value on both sides is one list, and each value claim is judged by itself)
    const bothSides = values.some((v) => v.to <= o.from) && values.some((v) => v.from >= o.to);
    const fine = w === 'or' || w === 'either' ? conditions.length > 0 && (listed > 1 || bothSides || (sq.filters ?? []).some((f) => f.op === 'any'))
      : w === 'and' || w === 'both' ? things >= 2 || bothSides || toks[o.to]?.t === 'where'
        : w === 'only' || w === 'just' || w === 'within' || w === 'during' ? things >= 1
          : w === 'by' || w === 'per' || w === 'each' || w === 'every' ? groups.length > 0 || names.some((n) => n.to > o.from && n.from < o.from) || values.some((v) => v.from >= o.to && used.some((u) => covers(u, v)))
            : w === 'total' || w === 'sum' ? m.agg === 'sum' || m.agg === 'count' || m.agg === 'count_distinct'
              : w === 'average' || w === 'mean' ? m.agg === 'avg'
                : ['except', 'excluding', 'neither', 'nor', 'other than'].includes(w) ? needs.some((n) => n.negated)
                  : ['at least', 'at most', 'more than', 'less than', 'fewer than', 'over', 'under', 'above', 'below', 'between'].includes(w) ? numeric
                    : false;
    if (!fine) return unknown(o, 'is an operator');
  }
  // (0.2.6) THE SCOPE VETO, from the text alone: every condition that rests on words a negation reaches is negated, the chosen readings included. An
  // excluding word reaches every item of its list; "not" / "no" every item too, or only the first with a `scope:first` answer
  const counted = defs.filter((d) => metrics.includes(d.id!) && !!ont.metrics[d.id!]!.where?.length);
  for (const l of negatedLists(lower, toks, claims, picked, { conditions: counted })) {
    const reached = scopeOf(l) === 'first' ? l.items.slice(0, 1) : l.items;
    // the whole stretch, the words that join the items too (a choice can read one of them as a value)
    const range = { from: reached[0]!.from, to: reached[reached.length - 1]!.to };
    // (a phrase that holds the negation itself is not inside it)
    const inside = (i: number): boolean => assignment[i]!.some((s) => s.kind !== 'definition' && s.from > l.neg && overlaps(s, range) && !skip.some((x) => overlaps(s, x)) && !isExcused(s));
    const bare = needs.findIndex((n, i) => !n.negated && inside(i));
    if (bare >= 0) return mismatch(`"${orig(range.from, range.to)}" stands where a negation reaches it, and the query requires ${needs[bare]!.filter.dimension || needs[bare]!.filter.join} instead of excluding it`, [range]);
    // (what is excluded one by one cannot be "one of these": an excluding word BEFORE the whole "or"; "… by X or with no approver" is another matter)
    const members = (f: SemanticFilter): number[] => (f.value as SemanticFilter[]).map((m) => needs.findIndex((n) => n.filter === m)).filter((i) => i >= 0);
    if (l.excluding && (sq.filters ?? []).some((f) => f.op === 'any' && members(f).some(inside) && members(f).every((i) => assignment[i]!.every((s) => s.from > l.neg)))) return mismatch(`"${orig(range.from, range.to)}" stands where a negation reaches it, and the query joins it with "or"`, [range]);
    for (const item of reached) {
      // a definition cannot be excluded: counting it where its words are reached would count what was to be left out
      const chosenDefinition = Object.values(choices).some((id) => { const d = id.replace(/^metric:/, ''); return metrics.includes(d) && !!ownEntry(ont.metrics, d)?.where?.length
        && toks.slice(item.from, item.to).some((t, k) => !nouns.some((n) => n.from <= item.from + k && item.from + k < n.to) && tokenize([ont.metrics[d]!.label ?? '', ...ont.metrics[d]!.synonyms].join(' ').toLowerCase()).some((w) => stem(w) === stem(t.t))); });
      if (chosenDefinition || (!skip.some((x) => overlaps(item, x)) && !isExcused(item) && counted.some((d) => d.from > l.neg && covers(item, d)))) return mismatch(`"${orig(item.from, item.to)}" stands where a negation reaches it, and the query counts a definition of these words`, [item]);
    }
  }

  // (0.2.6) AFTER AN EXCLUDING WORD NOTHING POSITIVE MAY FOLLOW, to the end of the question: every condition whose words stand after it is negated, no
  // period is counted within, and only a last "by" / "per" / "for each" grouping may stand there. Whatever built the plan, whatever `allowPartial` says
  const leftOut = excludingWord(toks, (i) => used.some((u) => u.kind === 'value' && u.from <= i && i < u.to) || defs.some((d) => metrics.includes(d.id!) && d.from <= i && i < d.to));
  if (leftOut) {
    const later = (c: { from: number }): boolean => c.from >= leftOut.to;
    const byWords = (c: { from: number }): boolean => ['by', 'per', 'each', 'every'].includes(toks[c.from - 1]?.t ?? '') || (['the', 'a', 'an'].includes(toks[c.from - 1]?.t ?? '') && ['by', 'per', 'each', 'every'].includes(toks[c.from - 2]?.t ?? ''));
    // where a grouping stands after the excluding word it has to be the last phrase
    const grouping = groups.length ? toks.findIndex((t, i) => i >= leftOut.to && ['by', 'per', 'each', 'every'].includes(t.t)) : -1;
    const positive = needs.some((n, i) => !n.negated && assignment[i]!.some(later));
    const afterGrouping = grouping >= 0 && needs.some((_, i) => assignment[i]!.some((x) => x.from > grouping));
    const looseGrouping = groupSpans.length === 0 && groups.length > 0 && used.some((u) => later(u) && u.kind === 'name' && !byWords(u) && groups.includes(u.dim!) && !needs.some((n) => n.filter.dimension === u.dim));
    const period = !!sq.time && times.some(later);
    const definition = metrics.some((id) => !!ont.metrics[id]!.where?.length && defs.some((d) => d.id === id && later(d)) && !defs.some((d) => d.id === id && d.from < leftOut.from));
    const limited = toks.some((t, i) => i >= leftOut.to && ['only', 'just', 'solely', 'exclusively', 'alone'].includes(t.t) && !used.some((u) => u.from <= i && i < u.to));
    if (positive || afterGrouping || looseGrouping || period || definition || limited) return { ok: false, kind: 'unknown_value', words: [orig(leftOut.from, toks.length)], message: leftOutMessage(orig(leftOut.from, leftOut.to)) };
  }
  return { ok: true, ...(notes.length ? { notes } : {}) };
}
