// SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Spitfire-Commercial
// Copyright (c) 2025-2026 Spitfire Products. See LICENSE and LICENSE-COMMERCIAL.md.
/**
 * Resolver (deterministic, no model): business words -> ontology objects.
 * Order: refusal check -> codes -> time phrase -> metric (synonym match, most specific wins, ties are AMBIGUITY) -> numeric ranges with units
 * -> group-by phrases -> value linking (a cue such as "approved by" says which dimension) -> negation -> what was left over. A mention that fits two
 * definitions yields a clarification, never a guess. Every word left over is reported (`ignored`): the engine does not answer `ok` while one exists.
 */
import type { Clarification, DefinitionUsed, Ontology, SemanticFilter, SemanticQuery, Trust } from './types.js';
import { trustOf, trustRank } from './trust.js';
import { asTyped, type Cluster, type Linker } from './linker.js';
import { ownJoins, reachableDimensions, reachableEntities } from './graph.js';
import { exprRefs, metricText } from './ontology.js';
import { parseTime } from './time.js';
import { FILLER, STOP, contentTokens, ownEntry, preprocess, stem, stripInvisible, tokenize } from './util.js';
import { operatorsIn } from './operators.js';
import { defaultZone, isUtc, wallClock } from './time.js';
import { CMP, EXCLUDING, LIMITERS, NEGATORS, NOT_VALUE, hasFlagName, codeKey, cuePhrases, dateColumnWords, dimLabel, dimWords, entityWordsOf, escRe, findCodes, groupWords, humanize, namePhrases, negationsIn, skippable, tokOffsets, verbRoot, complementOf, type Tok } from './language.js';
import { nearest } from './nearest.js';
import { readGrammar } from './grammar.js';
import { ASKS, readSymbols, symbolValues } from './symbols.js';

export interface Resolution {
  status: 'resolved' | 'ambiguous' | 'unanswerable' | 'refused';
  query?: SemanticQuery; clarifications: Clarification[]; missing: string[]; reason?: string;
  interpretation: string[]; definitions: DefinitionUsed[]; /** words of the question that nothing used */ ignored: string[];
  /** 0.2.1: why some of those words could not be used: a value that does not exist, a negation or an "or" that cannot be honoured */
  problems?: Array<{ kind: 'value' | 'negation' | 'presence' | 'or' | 'operator' | 'subject' | /** 0.2.4: a value only a LINKED table has, where the counted one has a column of the same meaning */ 'reading'; message: string }>;
  /** 0.2.3: the dimensions a code of the question filtered */ codes?: string[];
  /** 0.2.1: the nearest definitions to the unused words, ready to show */ suggestions?: string[];
  /** 0.2.5: words to look for in the columns that list no values (`linker.probe`) before they can be skipped as grammar */ probe?: string[];
  /** 0.2.2: dimensions whose column has to be read (`linker.classify`) before "with" / "no" can be understood; resolve again after that */ need?: string[];
  /** 0.2.8: the governance term that refused the question */ term?: string;
  /** 0.2.11: sentences for the summary: a word read as a stored value that it is only a part of */ reads?: string[];
}
export interface ResolveOptions { now: Date; /** 0.2.3: the time zone whose days the question's time words mean */ zone?: string; /** mention text -> chosen interpretation id (answers an earlier clarification) */ choices?: Record<string, string>;
  /** 0.2.0: the level of a definition that carries no `trust` mark (reviewed, or draft in an unapproved source). Only used to break ties between candidates of unequal trust. */ defaultTrust?: Trust;
  /** 0.2.10: the text is one this module built from a question whose symbols were read already */ symbolsRead?: boolean; }

// ───────────── refusal ─────────────
const WRITE_PATTERNS: RegExp[] = [
  /\b(drop|truncate|alter|create)\s+(table|database|schema|index|view|column|user|role)\b/i,
  /\bdelete\s+(from|all|the|every|rows?|records?|entries|data|my|our|any|those|these)\b/i, /\binsert\s+(into|a|new|rows?|records?)\b/i, /\bupdate\s+\w+(\s+\w+)?\s+set\b/i,
  /\b(grant|revoke)\s+\w+/i, /;\s*(drop|delete|insert|update|alter|truncate|create)\b/i,
  /^\s*(please\s+|can you\s+|could you\s+)?(delete|remove|erase|wipe|purge|truncate|drop|insert|update|modify|overwrite|alter|create|rename|set)\b/i,
];
export function checkRefusal(q: string, ont: Ontology): { reason: string; detail: string; term?: string } | undefined {
  for (const p of WRITE_PATTERNS) if (p.test(q)) return { reason: 'write_or_ddl', detail: 'This package is read-only: it answers questions, it never inserts, updates, deletes or changes schema.' };
  const toks = contentTokens(q).join(' ');
  for (const term of ont.governance?.excludeTerms ?? []) { const t = contentTokens(term).join(' '); if (t && new RegExp(`(^| )${t}( |$)`).test(toks)) return { reason: 'excluded_term', term, detail: `"${term}" refers to data that governance excludes from this ontology.` }; }
  return undefined;
}

/** is this run of words inside a stored value or a phrase of the definitions? */
function phraseHeld(phrase: string, ont: Ontology, linker: Linker): boolean {
  const want = ` ${tokenize(phrase).join(' ')} `; const has = (x: string): boolean => ` ${tokenize(x.toLowerCase()).join(' ')} `.includes(want);
  return [...Object.values(ont.metrics).flatMap((m) => m.synonyms), ...Object.values(ont.dimensions).flatMap((d) => d.synonyms ?? [])].some(has)
    || Object.keys(ont.dimensions).some((d) => linker.has(d) && linker.clusters(d).some((c) => [...c.raws].some(has)));
}

// ───────────── numeric constraints ─────────────
const UNIT_M: Record<string, number> = { in: 0.0254, mm: 0.001, cm: 0.01, ft: 0.3048 };
interface Constraint { start: number; end: number; op: 'gt' | 'gte' | 'lt' | 'lte' | 'between' | 'eq'; word: string; strict: boolean; a: number; b?: number; unit?: string; dimWord?: string; dims?: string[]; }

// ───────────── "how much" ─────────────
/** a column that holds a quantity on hand / an amount (never a key: `*_id` is excluded) */
const QTY = /(^|_)(qty|quantity|on_?hand|onhand|amount|stock|balance)($|_)|count_on_hand/i;
/** a column that says where something is */
const LOC = /(^|_)(location|bin|warehouse|site|rack|shelf|area|region|zone|territory|city|county|country|plant|store|depot|branch)s?($|_)/i;
interface HowMuch { metric?: string; clarification?: Clarification; unanswerable?: string; where?: { dimension?: string; clarification?: Clarification; note?: string } }
/** For "how much <entity> …" resolved to the row count `countId`: the sum metric of the ONE quantity-like numeric column of that entity (else the person chooses), and the ONE location-like column when the question also says "where". Exported for tests. */
export function howMuch(ont: Ontology, countId: string, q: string, choices: Record<string, string>): HowMuch {
  const base = ont.metrics[countId]!.base; const out: HowMuch = {};
  const qty = Object.entries(ont.dimensions).filter(([, d]) => d.entity === base && d.type === 'number' && !/_id$/i.test(d.column) && QTY.test(d.column));
  const sumOf = (dimId: string): string | undefined => { const d = ont.dimensions[dimId]!; const ms = Object.entries(ont.metrics).filter(([, m]) => m.agg === 'sum' && m.base === base && m.expr === `${d.entity}.${d.column}` && !m.joins?.length && !m.where?.length).map(([id]) => id); return ms.find((x) => /_total$/.test(x)) ?? ms[0]; };
  const pick = ownEntry(choices, 'how much') ?? ownEntry(choices, 'metric');
  const options = qty.map(([id]) => ({ dim: id, metric: sumOf(id) })).filter((x): x is { dim: string; metric: string } => !!x.metric);
  // (0.2.7: also a sum that is offered when there is no quantity-like column; choosing it asked the same question again)
  if (pick && (pick === countId || options.some((o) => o.metric === pick) || (!qty.length && ownEntry(ont.metrics, pick)?.agg === 'sum' && ownEntry(ont.metrics, pick)!.base === base))) { if (pick !== countId) out.metric = pick; }
  else if (qty.length === 1 && options.length === 1) out.metric = options[0]!.metric;
  else if (qty.length === 1) out.unanswerable = `a metric that sums ${base}.${ont.dimensions[qty[0]![0]]!.column} (the one quantity column of ${base}); add a sum metric to the definitions, or ask "how many" for a row count`;
  else {
    const others = Object.entries(ont.metrics).filter(([id, m]) => m.agg === 'sum' && m.base === base && id !== countId && !options.some((o) => o.metric === id)).map(([id]) => id);
    const ids = [...options.map((o) => o.metric), ...(options.length ? [] : others)];
    out.clarification = { kind: 'metric', mention: 'how much', question: qty.length ? `"how much" asks for a quantity, and ${base} has ${qty.length} quantity-like columns (${qty.map(([, d]) => d.column).join(', ')}). Which do you want, or do you want the row count?` : `"how much" asks for a quantity, but ${base} has no quantity-like column (qty, quantity, on_hand, amount, stock, balance). Which do you want, or do you want the row count?`,
      interpretations: [...ids.map((id) => ({ id, label: ont.metrics[id]!.label ?? humanize(id), definition: metricText(ont, id) })), { id: countId, label: `${ont.metrics[countId]!.label ?? humanize(countId)} (a row count)`, definition: metricText(ont, countId) }] };
    return out;
  }
  const w = whereOf(ont, base, q, choices); if (w) out.where = w;
  return out;
}
/** "where" in a "how much …" question: the ONE location-like column of the metric's entity to group by, a clarification when there are several, a note when there is none; undefined when the question has no "where". Exported for tests. */
export function whereOf(ont: Ontology, base: string, q: string, choices: Record<string, string>): HowMuch['where'] {
  if (!/(?<![a-z0-9])where(?![a-z0-9])/.test(q)) return undefined;
  const loc = Object.entries(ont.dimensions).filter(([, d]) => d.entity === base && d.type !== 'date' && LOC.test(d.column)).map(([id]) => id);
  const wpick = ownEntry(choices, 'where');
  if (wpick && loc.includes(wpick)) return { dimension: wpick };
  if (loc.length === 1) return { dimension: loc[0]! };
  if (loc.length > 1) return { clarification: { kind: 'dimension', mention: 'where', question: `"where" could mean more than one column of ${base}. Group by which?`, interpretations: loc.map((d) => ({ id: d, label: d })) } };
  return { note: `"where" was not used: ${base} has no location-like column (location, region, site, warehouse, bin, rack, shelf, area, zone, city, country, plant, store, depot, branch) to group by` };
}

// ───────────── the resolver ─────────────
/** 0.2.8: words that say a row changed and name no one date column */
const CHANGE_WORDS = new Set(['changed', 'updated', 'modified']);
/** 0.2.8: the question with the column's own word in place of the change word, else before the period: "recipes tested last week" */
function dateRewording(question: string, period: string, column: string): string | undefined {
  const word = dateColumnWords(column)[0]; if (!word) return undefined;
  const changed = new RegExp(`(?<![\\p{L}\\p{N}])(?:${[...CHANGE_WORDS].join('|')})(?![\\p{L}\\p{N}])`, 'iu');
  if (changed.test(question)) return question.replace(changed, word);
  const at = question.toLowerCase().indexOf(period); return at < 0 ? undefined : `${question.slice(0, at)}${word} ${question.slice(at)}`;
}
/** the words that end the head phrase of a question: an entity named after one of them is not what is counted */
const SUBJECT_END = new Set(['with', 'without', 'in', 'on', 'at', 'of', 'from', 'by', 'per', 'for', 'that', 'which', 'where', 'who', 'whose', 'handled', 'have', 'has', 'had', 'having', 'are', 'is', 'was', 'were', 'not', 'no', 'excluding', 'except', 'missing', 'and', 'or', 'since', 'before', 'after', 'during', 'within', 'under', 'over', 'than', 'to']);
/** the words that say "one group per ..." */
const BY = 'grouped by|group by|split by|broken down by|broken out by|for each|for every|by each|by which|by what|by|per|each|every';
type Hit = { d: string; cl: Cluster };
/** one value the question named: where it stands, the dimension and the stored values it means */
interface Mention { start: number; end: number; cueStart?: number; /** named with its own cue ("handled by X") */ cued?: boolean; /** where its negation starts */ from?: number; dim: string; labels: string[]; text: string; def: DefinitionUsed; /** the lines it added to `interpretation` */ notes: string[]; negated?: boolean }

/** 0.2.11: a word that, beside the words asked, makes a stored value mean something else (printed in the README; and "to be") */
const CHANGES_MEANING = new Set(['not', 'non', 'no', 'never', 'un', 'pre', 'post', 'pending', 'partial', 'partially', 'half', 'ex', 'former', 'formerly', 'without', 'except', 'excluding', 'anti', 'draft', 'provisional',
  'conditional', 'conditionally', 'rejected', 'cancelled', 'canceled', 'void', 'expired', 'superseded', 'withdrawn',
  'unsigned', 'revoked', 'denied', 'reversed', 'suspended', 'declined', 'lapsed', 'failed', 'rescinded', 'retracted', 'recalled', 'reopened', 'unresolved', 'refunded', 'bounced', 'returned', 'refused', 'invalid',
  'incomplete', 'unverified', 'unconfirmed', 'disputed', 'planned', 'expected', 'requested', 'awaiting', 'obsolete', 'unapproved']);

/**
 * 0.2.11: the one stored value a part of it may stand for without asking: the only one of the column that holds these words, the words at its head (or all the rest
 * in brackets), and no word in the rest that changes the meaning. Anything else is asked.
 */
export function onlyReading(linker: Linker, d: string, text: string): string | undefined {
  const words = (x: string): string[] => tokenize(x.toLowerCase()); const want = words(text); const found = linker.lookupPartial(d, text);
  if (found.length !== 1) return undefined;
  const held = new Map([found[0]!.label, ...found[0]!.raws].filter((r) => { const have = new Set(words(r)); return want.every((w) => have.has(w)); }).map((r) => [r.trim().toLowerCase(), r.trim()]));
  if (held.size !== 1) return undefined;
  const value = [...held.values()][0]!; const all = words(value); const same = (x: string[]): boolean => x.join(' ') === want.join(' ');
  let rest: string[];
  if (same(all.slice(0, want.length))) rest = all.slice(want.length);
  else if (same(words(value.replace(/\([^()]*\)|\[[^\[\]]*\]/g, ' ')))) rest = words((value.match(/\([^()]*\)|\[[^\[\]]*\]/g) ?? []).join(' '));
  else return undefined;
  return rest.some((w) => CHANGES_MEANING.has(w)) || /(?:^| )to be(?: |$)/.test(rest.join(' ')) ? undefined : value;
}

/** 0.2.11: questions back that are never answered by taking the one reading that can be counted */
export const MUST_ASK = new WeakSet<Clarification>();

/**
 * 0.2.7: the count the question's noun names, the BASE that "not <definition>" is taken from: what this engine answers for the question WITHOUT the negation
 * and the definition's words (`[start, end)` of `text`). Where that names no count: a noun that stands only inside those words is kept; with no noun at all,
 * the table's own noun is asked. Two counts for the noun = the same clarification the noun alone gets. The resolver and the accounting check both read it.
 */
export function nounCount(text: string, start: number, end: number, entity: string, ont: Ontology, linker: Linker, opts: ResolveOptions): { metric?: string; clarification?: Clarification; need?: string[]; probe?: string[] } {
  const toks = tokOffsets(text); const stems = toks.map((t) => stem(t.t));
  const e = ont.entities[entity]!;
  const phrases = [humanize(entity), ...(e.synonyms ?? [])].map((x) => tokenize(x.toLowerCase()).map(stem)).filter((p) => p.length);
  const nouns = phrases.flatMap((p) => stems.flatMap((_, i) => (p.every((w, k) => stems[i + k] === w) ? [{ a: toks[i]!.start, b: toks[i + p.length - 1]!.end }] : [])));
  const outside = nouns.some((n) => n.b <= start || n.a >= end);
  const inside = nouns.filter((n) => n.a >= start && n.b <= end).sort((x, y) => y.b - x.b || x.a - y.a)[0];
  const noun = inside ? text.slice(inside.a, inside.b) : e.synonyms?.find((x) => x.endsWith('s')) ?? humanize(entity);
  const read = (q: string): ReturnType<typeof nounCount> => {
    const r = resolve(q, ont, linker, { ...opts, symbolsRead: true });
    const more = { ...(r.need ? { need: r.need } : {}), ...(r.probe ? { probe: r.probe } : {}) };
    if (r.query?.exists) return more;   // ("with a ..." is more than a count of this table: no base)
    const metric = r.query?.metric ?? r.definitions.find((d) => d.kind === 'metric')?.id;
    if (metric) return { metric, ...more };
    return r.reason === 'ambiguous_metric' && r.clarifications[0] ? { clarification: r.clarifications[0], ...more } : more;
  };
  const around = (kept: string): string => `${text.slice(0, start)} ${kept} ${text.slice(end)}`;
  // the question's own words first ("records that are not ..."); where they name no count, the noun inside the definition's words, or the table's own
  let got = read(around(''));
  for (const q of outside ? [] : [around(noun), `how many ${noun}`]) if (!got.metric && !got.clarification) got = read(q);
  return got;
}

export function resolve(question: string, ont: Ontology, linker: Linker, opts: ResolveOptions): Resolution {
  question = stripInvisible(question);
  const out: Resolution = { status: 'resolved', clarifications: [], missing: [], interpretation: [], definitions: [], ignored: [] };
  const ref = checkRefusal(question, ont); if (ref) return { ...out, status: 'refused', reason: ref.reason, interpretation: [ref.detail], ...(ref.term ? { term: ref.term } : {}) };
  // 0.2.10: a symbol is read with its meaning or the question is refused, before any reader that keeps letters and digits only
  if (!opts.symbolsRead) {
    const sym = readSymbols(question, ont, linker);
    if (sym.unread.length) { const missing = sym.why ?? []; return { ...out, status: 'unanswerable', reason: 'symbol_not_read', missing, ignored: [...sym.unread], problems: missing.map((message) => ({ kind: 'operator' as const, message })) }; }
    question = sym.question;
  }
  // 0.2.11: a negation that opens the question, before a word that asks ("not how many open jobs"), is before nothing that could be left out: it was applied to a value further on
  const stray = new RegExp(`^\\s*(?:(?:please|so|ok|okay|hi|hello|hey|thanks|thank you)(?![\\p{L}\\p{N}])[,!:.]*\\s*)*(not|no|never|without|except|excluding)(?![\\p{L}\\p{N}])[\\s,!:.]*(?:(?:even|also)\\s+)?(${ASKS})(?![\\p{L}\\p{N}])`, 'iu').exec(question);
  // (a stored value or a definition's phrase may begin like that: "no show appointments")
  if (stray && !phraseHeld(`${stray[1]} ${stray[2]}`.toLowerCase(), ont, linker)) { const message = `the "${stray[1]}" that opens the question negates nothing: say what to leave out right before it ("not open"), or leave the word away`; return { ...out, status: 'unanswerable', reason: 'negation_not_supported', missing: [message], ignored: [stray[1]!.toLowerCase()], problems: [{ kind: 'negation', message }] }; }
  // 0.2.11: a stored value that holds a symbol ("A<>B", "R&D", "<5") is kept as written and taken as that value before anything else reads its parts
  const literals = symbolValues(question, ont, linker);
  let s = ''; const literalAt: Array<{ start: number; end: number; text: string; hits: Array<{ d: string; cl: Cluster }> }> = [];
  { let from = 0; for (const l of literals) { s += preprocess(question.slice(from, l.start)); const text = question.slice(l.start, l.end); literalAt.push({ start: s.length, end: s.length + text.length, text, hits: l.hits }); s += text.toLowerCase(); from = l.end; } s += preprocess(question.slice(from)); }
  const mask = new Array<boolean>(s.length).fill(false);
  const consume = (a: number, b: number): void => { for (let i = Math.max(0, a); i < Math.min(s.length, b); i++) mask[i] = true; };
  // by UTF-16 unit, so that offsets stay the same for every script
  const view = (): string => s.split('').map((c, i) => (mask[i] ? ' ' : c)).join('');
  const free = (a: number, b: number): boolean => { for (let i = a; i < b; i++) if (mask[i]) return false; return true; };
  const choices = opts.choices ?? {};
  // 0.2.0 trust tie-break: of several candidates that fit the same words, the most trusted wins (certified > reviewed > draft); equals stay a tie (ambiguity, as before).
  const dt: Trust = opts.defaultTrust ?? 'reviewed';
  const moreTrusted = <T>(xs: T[], kind: 'metric' | 'dimension', id: (x: T) => string, word: string): T[] => {
    if (xs.length < 2) return xs;
    const best = Math.max(...xs.map((x) => trustRank(trustOf(ont, kind, id(x), dt)))); const top = xs.filter((x) => trustRank(trustOf(ont, kind, id(x), dt)) === best);
    if (top.length < xs.length) out.interpretation.push(`"${word}" fits ${xs.map((x) => `${kind} ${id(x)} (${trustOf(ont, kind, id(x), dt)})`).join(' and ')}: the more trusted ${top.length === 1 ? 'definition was' : 'definitions were'} used (certified > reviewed > draft)`);
    return top;
  };
  const allToks = tokOffsets(s);
  const original = (text: string): string => { const m = new RegExp(escRe(text), 'i').exec(question); return m ? m[0] : text; };

  // 0. codes (AB-123): one token each, out of the way of the time, metric and number readers
  const phrasesOfOntology = [...Object.values(ont.metrics).flatMap((m) => m.synonyms), ...Object.values(ont.dimensions).flatMap((d) => d.synonyms ?? [])].map((x) => x.toLowerCase());
  const codes = findCodes(s).filter((c) => !phrasesOfOntology.some((p) => p.includes(c.text)));
  for (const c of codes) consume(c.start, c.end);
  for (const l of literalAt) consume(l.start, l.end);

  // 0b. (0.2.6) what a word of the grammar lists could be besides grammar: a stored value, the name of a column; and the values of several words ("to do")
  const everyValueDim = Object.keys(ont.dimensions).filter((id) => linker.has(id) && ont.dimensions[id]!.type !== 'date');
  const holds = (d: string, w: string): boolean => linker.lookup(d, w).length > 0 || (stem(w) !== w && linker.lookup(d, w.slice(0, -1)).length > 0);
  const isStored = (w: string): boolean => everyValueDim.some((d) => holds(d, w)) || !!linker.holders(w)?.length;
  const listed = (w: string): boolean => STOP.has(w) || FILLER.has(w) || (LIMITERS.has(w) && isStored(w));
  const names = new Map<string, string[][]>(Object.keys(ont.dimensions).map((id) => [id, namePhrases(ont, id)]));
  /** the columns whose own name is this one word */
  const namedBy = (w: string): string[] => Object.keys(ont.dimensions).filter((id) => names.get(id)!.some((p) => p.length === 1 && p[0] === stem(w)));
  /** the definitions whose whole synonym is this one word */
  const definitionsNamed = (w: string): string[] => Object.entries(ont.metrics).filter(([, m]) => m.synonyms.some((x) => { const t = tokenize(x.toLowerCase()); return t.length === 1 && stem(t[0]!) === stem(w); })).map(([id]) => id);
  const need = new Set<string>();
  /** could the column be a yes/no column? (asked of the source when not known yet) */
  const flagLike = (id: string): boolean => {
    if (ont.dimensions[id]!.type === 'date') return false;
    const k = linker.columnKind(id); if (!k) { need.add(id); return true; }
    return k.kind === 'yesno' || k.kind === 'unreadable';
  };
  const flagsNamed = (w: string): string[] => namedBy(w).filter(flagLike);
  const definitionPhrases = new Set(Object.values(ont.metrics).flatMap((m) => m.synonyms).map((x) => tokenize(x.toLowerCase()).join(' ')));   // (a column's name may be a value too: then two readings)
  /** token start -> the value of several words it is part of */
  const inValue = new Map<number, { start: number; end: number; text: string }>();
  for (let n = 6; n >= 2; n--) for (let i = 0; i + n <= allToks.length; i++) {
    const win = allToks.slice(i, i + n);
    if (!win.some((t) => listed(t.t)) || win.some((t, k) => inValue.has(t.start) || !free(t.start, t.end) || (k > 0 && !/^[\s\-/]*$/.test(s.slice(win[k - 1]!.end, t.start))))) continue;
    const text = win.map((t) => t.t).join(' '); if (definitionPhrases.has(text)) continue;
    if (!everyValueDim.some((d) => linker.lookup(d, text).some((cl) => [cl.label, ...cl.raws].some((r) => tokenize(String(r).toLowerCase()).join(' ') === text)))) continue;
    const span = { start: win[0]!.start, end: win[n - 1]!.end, text }; for (const t of win) inValue.set(t.start, span);
  }
  // (0.2.6) a value that starts with a negation ("not done") can be the negation of a shorter value or of a yes/no column too
  const restHeld = (from: number, to: number): boolean => { const text = allToks.slice(from, to).map((t) => t.t).join(' '); return everyValueDim.some((d) => linker.lookup(d, text).length > 0) || [...names.entries()].some(([id, ps]) => ps.some((p) => p.join(' ') === allToks.slice(from, to).map((t) => stem(t.t)).join(' ')) && flagLike(id)); };
  for (let n = 6; n >= 2; n--) for (let i = 0; i + n <= allToks.length; i++) {
    const win = allToks.slice(i, i + n);
    if (!NEGATORS.has(win[0]!.t) || win.some((t, k) => inValue.has(t.start) || !free(t.start, t.end) || (k > 0 && !/^[\s\-/]*$/.test(s.slice(win[k - 1]!.end, t.start))))) continue;
    const text = win.map((t) => t.t).join(' ');
    if (!everyValueDim.some((d) => linker.lookup(d, text).some((cl) => [cl.label, ...cl.raws].some((r) => tokenize(String(r).toLowerCase()).join(' ') === text))) || !restHeld(i + 1, i + n)) continue;
    const span = { start: win[0]!.start, end: win[n - 1]!.end, text }; for (const t of win) inValue.set(t.start, span);
  }
  /** (0.2.6) a two- or three-letter code written in capitals that is stored in capitals ("AT", "IN", "NO"): never a small word */
  const codeTokens = new Set<number>(); const codeWritten = new Map<string, string>();
  /** a word written as a code is read case-sensitively: "NO" is no spelling of a column's "no" */
  const asWritten = (cl: Cluster, text: string): boolean => { const w = codeWritten.get(text); return !w || [cl.label, ...cl.raws].includes(w); };
  if (question !== question.toUpperCase()) for (const [k, t] of allToks.entries()) {
    if (t.t.length > 3) continue;
    const written = [...question.matchAll(new RegExp(`(?<![\\p{L}\\p{N}])${escRe(t.t)}(?![\\p{L}\\p{N}])`, 'giu'))][allToks.slice(0, k).filter((x) => x.t === t.t).length]?.[0];
    if (!written || written !== written.toUpperCase() || !/^\p{Lu}+$/u.test(written)) continue;
    if (everyValueDim.some((d) => linker.lookup(d, t.t).some((cl) => [cl.label, ...cl.raws].includes(written)))) { codeTokens.add(t.start); codeWritten.set(t.t, written); }
  }
  /** (0.2.6) words a `choices` answer read as a value: no column name, cue or definition may take them again */
  const pinned = new Set<number>();
  for (const [key, id] of Object.entries(choices)) {
    if (!id.includes('=')) continue; const k = tokOffsets(key.toLowerCase()).map((t) => t.t);
    for (let i = 0; k.length && i + k.length <= allToks.length; i++) if (k.every((w, j) => allToks[i + j]!.t === w)) { for (let j = 0; j < k.length; j++) pinned.add(allToks[i + j]!.start); break; }
  }
  /** token starts where a stored value that begins with a negation stands ("not done", "non conforming") */
  const negativeValueAt = new Set<number>();
  for (const [i, t] of allToks.entries()) if (NEGATORS.has(t.t)) for (let n = 2; n <= 6 && i + n <= allToks.length; n++) { const text = allToks.slice(i, i + n).map((x) => x.t).join(' '); if (everyValueDim.some((d) => linker.lookup(d, text).some((cl) => [cl.label, ...cl.raws].some((r) => tokenize(String(r).toLowerCase()).join(' ') === text)))) negativeValueAt.add(t.start); }
  /** conditions that could as well be grammar where they stand, besides those `grammar.ts` finds */
  const alsoGrammar = new Set<number>();

  // 0c. (0.2.6) a negation before a LIST of values and columns ("excluding high and web", "not north, paid"): how far it reaches
  interface NegList { neg: number; excluding: boolean; /** token ranges */ items: Array<[number, number]>; all: boolean; first: boolean; mention: string }
  const negLists: NegList[] = [];
  /** the first item a negation reaches, past "the" or "in" ("not in OR"): its token start -> the negator's token */
  const reached = new Map<number, number>();
  {
    /** words a `choices` answer reads as a condition, wherever they stand: an ITEM of a list, never a joiner or a preposition of it (a "not …" reading carries its own negation) */
    const picked = new Map<number, number>(); const asGrammar = new Set<string>();
    for (const [key, id] of Object.entries(choices)) {
      const k = tokOffsets(key.toLowerCase()).map((t) => t.t); if (!k.length) continue;
      if (id === 'grammar' || id.startsWith('metric:')) { asGrammar.add(k.join(' ')); continue; }
      if (!id.includes('=') || id.startsWith('not:') || (id.endsWith('=no') && NEGATORS.has(k[0]!))) continue;   // (those carry their own negation)
      for (let i = 0; i + k.length <= allToks.length; i++) if (k.every((w, j) => allToks[i + j]!.t === w)) picked.set(i, i + k.length);
    }
    const JOIN = ['and', 'or', 'nor'];
    /** is the word at k chosen as a condition? A chosen value that BEGINS with a negation ("not done") is an item only of an excluding word's list; after "not" it keeps its own "not" */
    let excl = false;
    const chosenItem = (k: number): boolean => picked.has(k) && (excl || !NEGATORS.has(allToks[k]!.t));
    /** nothing after token k that it could govern: the end, punctuation or a joiner ("web and OR", not "web and in north") */
    const ending = (k: number): boolean => { const n = allToks[k + 1]; return !n || JOIN.includes(n.t) || /[^\s\-/_]/.test(s.slice(allToks[k]!.end, n.start)); };
    /** a small word that is a stored value (a code such as "OR", "IN", "AT") standing where only a value can: an item like any other */
    const smallValue = (k: number): boolean => { const t = allToks[k]!; return (codeTokens.has(t.start) || (STOP.has(t.t) && isStored(t.t))) && !asGrammar.has(t.t) && (ending(k) || (codeTokens.has(t.start) && (nounEnd(k + 1) > k + 1 || ['one', 'ones'].includes(allToks[k + 1]?.t ?? '')))); };
    /** after an excluding word an item may come wrapped in a little clause of its own ("orders from AT", "those with X", "the ones that are X"): the words are
     * the item's wrapper, never the start of something wanted */
    const WRAPPER = new Set(['a', 'an', 'the', 'any', 'those', 'these', 'ones', 'one', 'from', 'in', 'of', 'with', 'for', 'at', 'on', 'that', 'which', 'are', 'is', 'were', 'was', 'also', 'then', 'both', 'either']);
    const unwrap = (k: number): number => {
      for (let j = k; ;) {
        const t = allToks[j]; if (!t || chosenItem(j) || codeTokens.has(t.start) || (STOP.has(t.t) && isStored(t.t) && ending(j))) return j;
        const n = nounEnd(j); if (n > j && allToks[n]) { j = n; continue; }
        if (WRAPPER.has(t.t) && allToks[j + 1]) { j++; continue; }
        return j;
      }
    };
    /** "and" / "or" / "nor" at k is an item, not a joiner: chosen as a value, or a small value after a joiner or at the very end */
    const itemWord = (k: number, joined: boolean): boolean => (chosenItem(k) || smallValue(k)) && (!allToks[k + 1] || (joined && ending(k)));
    /** the value or column named from token k on: the token after it */
    const itemAt = (k: number): { to: number; cued: boolean } | undefined => {
      const t = allToks[k]; if (!t || !free(t.start, t.end) || NEGATORS.has(t.t) && !codeTokens.has(t.start) && !chosenItem(k)) return undefined;
      if (['over', 'under', 'above', 'below'].includes(t.t) && /^\d/.test(allToks[k + 1]?.t ?? '')) return undefined;
      const run = (a: number, n: number): string => allToks.slice(a, a + n).map((x) => x.t).join(' ');
      const value = (a: number): number => { for (let n = 6; n >= 1; n--) { if (a + n > allToks.length) continue; const text = run(a, n); if (n === 1 && (STOP.has(text) || /^\d+$/.test(text)) && !codeTokens.has(allToks[a]!.start) && !chosenItem(a) && !smallValue(a)) continue; if (everyValueDim.some((d) => holds(d, text))) return a + n; } return -1; };
      const name = (a: number): number => { let best = -1; for (const ps of names.values()) for (const p of ps) if (p.every((w, i) => !!allToks[a + i] && stem(allToks[a + i]!.t) === w)) best = Math.max(best, a + p.length); return best; };
      const v = value(k); const n = name(k); let to = Math.max(v, n); if (to < 0 && chosenItem(k)) to = picked.get(k)!; if (to < 0) return undefined;
      let cued = false;
      // "status done", "done no", "high priority"
      if (n >= 0 && n >= v) { let j = n; if (allToks[j]?.t === 'is') j++; const after = value(j); if (after > 0) { to = after; cued = true; } else if (['yes', 'no'].includes(allToks[j]?.t ?? '')) { to = j + 1; cued = true; } }
      else { const after = name(to); if (after > 0 && value(to) < 0) to = after; }
      return { to, cued };
    };
    /** does a column's name stand among these words? */
    const columnNamed = (from: number, to: number): boolean => Array.from({ length: to - from }, (_, i) => from + i).some((k) => [...names.values()].some((ps) => ps.some((p) => p.every((w, i) => !!allToks[k + i] && stem(allToks[k + i]!.t) === w))));
    const nounEnd = (k: number): number => { for (const e of Object.entries(ont.entities).flatMap(([id, x]) => [humanize(id), ...(x.synonyms ?? [])])) { const w = tokenize(e.toLowerCase()).map(stem); if (w.length && w.every((x, i) => !!allToks[k + i] && stem(allToks[k + i]!.t) === x)) return k + w.length; } return k; };
    /** past "the", and a preposition before the item ("not in AT") */
    const lead = (k: number): number => { let j = k; while (allToks[j] && !codeTokens.has(allToks[j]!.start) && !chosenItem(j) && ['a', 'an', 'the', 'any', 'in', 'from', 'at', 'on', 'of', 'for', 'with'].includes(allToks[j]!.t) && !ending(j)) j++; return j; };
    for (const [a, b] of negationsIn(s, allToks)) {
      const word = allToks[a]!.t; if (word === 'nor' || word === 'neither' || inValue.has(allToks[a]!.start) || !free(allToks[a]!.start, allToks[b]!.end) || codeTokens.has(allToks[a]!.start)) continue;
      const excluding = EXCLUDING.has(word); excl = excluding;
      let k = lead(b + 1); if (excluding && !chosenItem(k) && ['both', 'either'].includes(allToks[k]?.t ?? '')) k = lead(k + 1); let item = itemAt(k); if (!item && excluding) { k = unwrap(k); item = itemAt(k); } if (!item) continue;
      reached.set(allToks[k]!.start, a);
      const items: Array<[number, number]> = [[k, item.to]]; let ands = 0; let ors = 0; let commas = 0;
      for (;;) {
        let j = nounEnd(items[items.length - 1]![1]); if (excluding && ['one', 'ones'].includes(allToks[j]?.t ?? '')) j++; const last = allToks[j - 1]!; const next = allToks[j]; if (!next) break;
        let joined = /,/.test(s.slice(last.end, next.start)); if (joined) commas++;
        if (/[&+]/.test(s.slice(last.end, next.start))) { joined = true; ands++; }
        while (allToks[j] && JOIN.includes(allToks[j]!.t) && !itemWord(j, joined)) { joined = true; if (allToks[j]!.t === 'and') ands++; else ors++; j++; }
        if (!joined) break;
        // (a preposition here starts a clause of its own: "without a colour and of type drum")
        k = j; // ("and also …" after an excluding word adds a condition: not an item; so does a verb's phrase, "and handled by …")
        // (0.2.7) "not X or in the Y": after "or" the "in" is the item's wrapper, and the item stays under the negation
        const inToo = !excluding && ['or', 'nor'].includes(allToks[j - 1]!.t) && !isStored('in');
        while (!chosenItem(k) && ['a', 'an', 'the', 'any', ...(inToo ? ['in'] : []), ...(excluding ? ['both', 'either', 'then'] : ['also'])].includes(allToks[k]?.t ?? '')) k++; item = itemAt(k);
        // (a later item in a little clause of its own is taken only as a BARE value: "and of type drum", "or that are fragile" name a column and stay unread,
        // so that the question is refused below instead of being read either way)
        if (!item && excluding) { const w = unwrap(k); const found = itemAt(w); if (found && !columnNamed(w, found.to)) { k = w; item = found; } }
        if (!item || (item.cued && !excluding) || (k + 1 < item.to && ['by', 'to', 'for', 'with'].includes(allToks[k + 1]?.t ?? ''))) break;
        items.push([k, item.to]);
      }
      // after "not" / "no", a list joined by "or" ("not red, blue or green") keeps the reading it had
      const joins = ands > 0 || (commas > 0 && !ors);
      // ("no X, Y nor Z", "not X, Y or Z": none of them)
      const none = excluding || (!joins && commas > 0);
      if (items.length < 2 || (!none && !joins)) continue;
      const mention = s.slice(allToks[items[0]![0]]!.start, allToks[items[items.length - 1]![1] - 1]!.end);
      const pick = none ? undefined : ownEntry(choices, mention);
      negLists.push({ neg: a, excluding, items, mention, all: none || pick === 'scope:all', first: pick === 'scope:first' });
      if (none || pick === 'scope:all' || pick === 'scope:first') continue;
      // two readings: the negation reaches every item, or only the first
      const text = ([x, y]: [number, number]): string => original(s.slice(allToks[x]!.start, allToks[y - 1]!.end));
      const no = word === 'no' ? 'no' : 'not';
      const head = s.slice(0, allToks[a]!.start); const tail = s.slice(allToks[items[items.length - 1]![1] - 1]!.end).replace(/[?.!]+\s*$/, '');
      const ask = (middle: string): string => `${head}${middle}${tail}`.replace(/\s+/g, ' ').trim();
      out.clarifications.push({ kind: 'value', mention, question: `"${no} ${mention}" can be read in more than one way here. Which do you mean?`, interpretations: [
        { id: 'scope:all', label: `none of them (${items.map((x) => `${no} ${text(x)}`).join(', ')}); ask: ${ask(items.map((x) => `${no} ${text(x)}`).join(' and '))}` },
        { id: 'scope:first', label: `only "${text(items[0]!)}" is excluded, and ${items.slice(1).map(text).join(', ')} is required; ask: ${ask(`${items.slice(1).map(text).join(' and ')} and ${no} ${text(items[0]!)}`)}` },
      ] });
    }
  }
  /** does this token stand in a list every item of which is excluded? */
  const excluded = (start: number): boolean => negLists.some((l) => l.all && l.items.some(([x, y]) => start >= allToks[x]!.start && start <= allToks[y - 1]!.start));
  /** the later items of a list only whose first is excluded: no negation reaches them */
  const required = (start: number): boolean => negLists.some((l) => l.first && l.items.slice(1).some(([x, y]) => start >= allToks[x]!.start && start <= allToks[y - 1]!.start));

  // 1. time
  let time: SemanticQuery['time']; let timeText = '';
  // day, week and month words mean the days of the configured zone: the reader is given that zone's wall clock
  const zone = opts.zone ?? defaultZone(); const localNow = wallClock(opts.now, zone); let timeSpan: [number, number] | undefined;
  { const v = view(); const tm = parseTime(v, ont.time, localNow); if (tm) { const i = v.indexOf(tm.matched); const lead = /(?<![a-z0-9]|\d\s)(?:over|during|within|throughout|across|in|for|from)\s+(?:the\s+)?$/.exec(v.slice(0, i)); timeSpan = [lead ? lead.index : i, i + tm.matched.length];
    // (0.2.6) "in IN today", "from IN last month", "walk in today": a word that is a value where it stands is left to be one, and the period starts after it
    for (;;) {
      const k = allToks.findIndex((t) => t.start >= timeSpan![0]); const t = allToks[k]; if (!t || t.end >= timeSpan[1]) break;
      const phrase = inValue.get(t.start);
      if (phrase) { if (phrase.end >= timeSpan[1]) break; timeSpan[0] = allToks.find((x) => x.start >= phrase.end)!.start; continue; }
      if (!['in', 'for', 'from', 'on', 'of'].includes(t.t) || !isStored(t.t)) break;
      const before = allToks[k - 1]?.t ?? '';
      const governs = (w: string): boolean => ['in', 'from', 'for', 'of', 'at', 'on', 'to', 'with', 'by'].includes(w) || NEGATORS.has(w) || (!!w && namedBy(w).length > 0);
      // the word before it governs it ("in IN", "from IN", "country IN", "not IN"); or it is written as a code ("IN") in a question that is not all capitals
      // (not when that word is itself the value another word governs: "in AT in the last 7 days")
      const governed = governs(before) && !(isStored(before) && ['in', 'from', 'for', 'of', 'at', 'on', 'to', 'with', 'by'].includes(allToks[k - 2]?.t ?? ''));
      const nth = allToks.slice(0, k).filter((x) => x.t === t.t).length;
      const written = [...question.matchAll(new RegExp(`(?<![\\p{L}\\p{N}])${escRe(t.t)}(?![\\p{L}\\p{N}])`, 'giu'))][nth]?.[0];
      const code = !governed && written === t.t.toUpperCase() && question !== question.toUpperCase();
      if (!governed && !code) break;
      if (code) alsoGrammar.add(t.start);
      timeSpan[0] = allToks[k + 1]!.start;
    }
    consume(timeSpan[0], timeSpan[1]); time = { ...tm.range, ...(isUtc(zone) ? {} : { zone }) }; timeText = tm.matched; } }

  // "across all departments", "for all types": says "everything"
  const everyNoun = [...new Set([...Object.keys(ont.dimensions).flatMap((id) => dimWords(ont, id)), ...Object.entries(ont.entities).flatMap(([id, e]) => [humanize(id), ...(e.synonyms ?? [])].map((x) => x.toLowerCase()))])].sort((a, b) => b.length - a.length);
  if (!isStored('all')) for (const m of view().matchAll(new RegExp(`(?<![a-z0-9])(?:across|in|for|from|of)\\s+all\\s+(?:(?:the|our)\\s+)?(?:${everyNoun.map(escRe).join('|')})(?:e?s)?(?![a-z0-9])`, 'g'))) consume(m.index!, m.index! + m[0].length);

  // the entity nouns of the question, and its SUBJECT: the first one in the head phrase ("how many DEPOTS have …", "DEPOTS with …")
  const entityPhrases = Object.entries(ont.entities).flatMap(([id, e]) => [humanize(id), ...(e.synonyms ?? [])].map((x) => ({ id, words: tokenize(x.toLowerCase()).map(stem) }))).filter((p) => p.words.length).sort((a, b) => b.words.length - a.words.length);
  const entityAt = (k: number): { id: string; words: string[] } | undefined => entityPhrases.find((p) => p.words.every((w, i) => !!allToks[k + i] && stem(allToks[k + i]!.t) === w));
  const nouns = allToks.flatMap((t, k) => { const e = free(t.start, t.end) ? entityAt(k) : undefined; return e ? [{ entity: e.id, start: t.start, end: allToks[k + e.words.length - 1]!.end }] : []; });
  const howMuchAsked = /(?<![a-z0-9])how much(?![a-z0-9])/.test(s) && !/(?<![a-z0-9])how many(?![a-z0-9])/.test(s);
  const counting = /(?<![a-z0-9])(?:how many|number of|count of)(?![a-z0-9])/.exec(s);
  let subject: { entity: string; start: number; end: number } | undefined;
  if (!howMuchAsked) {
    let k = counting ? allToks.findIndex((t) => t.start >= counting.index + counting[0].length) : 0;
    while (k >= 0 && allToks[k] && ['of', 'the', 'a', 'an', 'all', 'our', 'your', 'these', 'those', 'total', 'distinct', 'different', 'only', 'just'].includes(allToks[k]!.t)) k++;
    for (; k >= 0 && k < allToks.length; k++) {
      const t = allToks[k]!; if (SUBJECT_END.has(t.t) || !free(t.start, t.end)) break;
      const e = entityAt(k); if (!e) continue;
      // (0.2.6) "customers orders", "a depot's parcels": the noun after a parent's noun is the head; it is what is counted
      let at = k; let head = e;
      for (;;) {
        let j = at + head.words.length; if (allToks[j]?.t === 's' && /^['’]$/.test(s.slice(allToks[j - 1]!.end, allToks[j]!.start))) j++;
        const next = entityAt(j); if (!next || !/^[\s'’]*$/.test(s.slice(allToks[j - 1]!.end, allToks[j]!.start)) || !Object.values(ont.joins ?? {}).some((x) => x.from === next.id && x.to === head.id)) break;
        at = j; head = next;
      }
      subject = { entity: head.id, start: allToks[at]!.start, end: allToks[at + head.words.length - 1]!.end }; break;
    }
  }

  // 1b. which of the small words are grammar HERE (`grammar.ts`); the rest are content words from here on: linked when a value, else reported
  /** "status done", "done yes": the word at k is a column's name, followed by a value of that column */
  const naming = (k: number): boolean => {
    const t = allToks[k]; if (!t || inValue.has(t.start)) return false;
    let j = k + 1; if (allToks[j]?.t === 'is') j++;
    return namedBy(t.t).some((d) => [1, 2, 3, 4].some((n) => { const run = allToks.slice(j, j + n); const text = run.map((x) => x.t).join(' '); return run.length === n && !codeTokens.has(run[0]!.start) && (linker.has(d) ? linker.lookup(d, text).length > 0 : n === 1 && (text === 'yes' || text === 'no') && flagLike(d)); }));
  };
  const words = readGrammar({
    s, toks: allToks, free: (t) => free(t.start, t.end), fixed: (t) => inValue.has(t.start), code: (t) => codeTokens.has(t.start), naming, noun: (k) => !!entityAt(k),
    isValue: (w) => isStored(w) || flagsNamed(w).length > 0,
    isName: (w) => namedBy(w).length > 0 || definitionsNamed(w).length > 0,
    cues: Object.keys(ont.dimensions).filter((id) => ont.dimensions[id]!.type === 'string').flatMap((id) => dimWords(ont, id)),
    phrases: [...phrasesOfOntology, ...Object.values(ont.metrics).flatMap((m) => (m.label ? [m.label] : [])), ...Object.keys(ont.dimensions).flatMap((id) => dimWords(ont, id)), ...Object.entries(ont.entities).flatMap(([id, e]) => [humanize(id), ...(e.synonyms ?? [])])],
    ...(timeSpan ? { timeStart: timeSpan[0] } : {}),
  });
  const unasked = words.probe.filter((w) => !linker.holders(w)); if (unasked.length) out.probe = unasked;
  if (need.size) out.need = [...need];
  const stopped = (t: Tok): boolean => STOP.has(t.t) && !words.content.has(t.start);
  const filled = (t: Tok): boolean => FILLER.has(t.t) && !words.content.has(t.start);
  const skips = (t: Tok): boolean => !words.content.has(t.start) && skippable(t.t);

  // 2. metric
  const toks0 = tokOffsets(view());
  // (0.2.6) "with status made": after the column's name the word is that column's value, and no definition labelled with it ("made jobs") takes it
  const cuedValue = new Set<number>();
  {
    const valueColumns = Object.keys(ont.dimensions).filter((id) => linker.has(id) && ont.dimensions[id]!.type === 'string');
    for (const q of cuePhrases(ont, (d) => valueColumns.includes(d))) for (const m of s.matchAll(new RegExp(`(?<![a-z0-9])${escRe(q.phrase)}\\s+(?:(?:is|=|:)\\s*)?(?:not\\s+)?`, 'g'))) {   // ("with status not made" too)
      const from = allToks.findIndex((t) => t.start >= m.index! + m[0].length); if (from < 0 || allToks[from]!.start !== m.index! + m[0].length) continue;
      for (let n = 4; n >= 1; n--) { const run = allToks.slice(from, from + n); if (run.length === n && q.dims.some((d) => valueColumns.includes(d) && linker.lookup(d, run.map((t) => t.t).join(' ')).length > 0)) { for (const t of run) cuedValue.add(t.start); break; } }
    }
  }
  const stems = toks0.map((t) => (STOP.has(t.t) || cuedValue.has(t.start) || pinned.has(t.start) ? '' : stem(t.t)));
  // (0.2.6) a definition's label or synonym that EXACTLY equals a maximal phrase of the question is THE reading of that phrase: its words are no value,
  // column name, small word or operator of their own. Not so when two definitions tie, a column's name (or a list, a negation, a grouping word) outside the
  // phrase says otherwise, or a longer stored value or column name reaches beyond it.
  interface Exact { id: string; from: number; to: number; start: number; end: number }
  const exact: Exact[] = [];
  {
    const ARTICLES = new Set(['a', 'an', 'the']);   // (never "of": "total of parcels" is not "total parcels")
    const article = (w: string): boolean => ARTICLES.has(w) && !isStored(w) && !namedBy(w).length;
    const found: Exact[] = [];
    for (const [id, m] of Object.entries(ont.metrics)) for (const x of new Set([...m.synonyms, ...(m.label ? [m.label] : [])])) {
      const want = tokenize(x.toLowerCase()).map(stem); if (!want.length) continue;
      for (let from = 0; from < allToks.length; from++) {
        if (article(allToks[from]!.t)) continue;
        let to = from; let k = 0;
        while (k < want.length) {
          const t = allToks[to]; if (!t || !free(t.start, t.end) || (to > from && !/^[\s\-/'’]*$/.test(s.slice(allToks[to - 1]!.end, t.start)))) break;
          if (stem(t.t) === want[k]) { k++; to++; } else if (ARTICLES.has(want[k]!)) k++; else if (article(t.t) && !words.content.has(t.start) && !ARTICLES.has(allToks[to - 1]?.t ?? '')) to++; else break;
        }
        if (k === want.length && !found.some((f) => f.id === id && f.from === from && f.to === to)) found.push({ id, from, to, start: allToks[from]!.start, end: allToks[to - 1]!.end });
      }
    }
    const run = (a: number, b: number): string => allToks.slice(a, b).map((t) => t.t).join(' ');
    const isName = (d: string, a: number, b: number): boolean => { const w = allToks.slice(a, b).map((t) => stem(t.t)).join(' '); return names.get(d)!.some((p) => p.join(' ') === w) || dimWords(ont, d).some((p) => tokenize(p).map(stem).join(' ') === w); };
    const nameEnds = (d: string, k: number, before: number): boolean => [1, 2, 3, 4].some((n) => k - n >= 0 && k - n < before && isName(d, k - n, k));
    const nameStarts = (d: string, k: number, after: number): boolean => [1, 2, 3, 4].some((n) => k + n <= allToks.length && k + n > after && isName(d, k, k + n));
    const joins = (k: number): boolean => ['or', 'and', 'nor'].includes(allToks[k]?.t ?? '') || (k >= 0 && !!allToks[k + 1] && /[,&]/.test(s.slice(allToks[k]!.end, allToks[k + 1]!.start)));
    /** is the word before token k (past a joiner) a value of column d? */
    const valueBefore = (d: string, k: number): boolean => { let j = k - 1; const joined = joins(j); while (['or', 'and', 'nor', 'the'].includes(allToks[j]?.t ?? '')) j--; return joined && j >= 0 && [1, 2, 3].some((n) => j - n + 1 >= 0 && holds(d, run(j - n + 1, j + 1))); };
    const valueAfter = (d: string, k: number): boolean => { let j = k; const joined = joins(['or', 'and', 'nor'].includes(allToks[k]?.t ?? '') ? k : k - 1); while (['or', 'and', 'nor', 'the'].includes(allToks[j]?.t ?? '')) j++; return joined && [1, 2, 3].some((n) => j + n <= allToks.length && holds(d, run(j, j + n))); };
    const reaches = (f: Exact): boolean => {
      for (let a = Math.max(0, f.from - 5); a < f.to; a++) for (let b = Math.max(a + 1, f.from + 1); b <= Math.min(allToks.length, a + 6); b++) {
        if (a >= f.from && b <= f.to) continue;
        if (everyValueDim.some((d) => holds(d, run(a, b))) || [...names.values()].some((ps) => ps.some((p) => p.join(' ') === allToks.slice(a, b).map((t) => stem(t.t)).join(' ')))) return true;
      }
      return false;
    };
    const cued = (f: Exact): boolean => {
      for (let a = f.from; a < f.to; a++) for (let b = a + 1; b <= f.to; b++) for (const d of everyValueDim) {
        if (!holds(d, run(a, b)) && !holds(d, `${run(a, b)}s`)) continue;
        let k = a; while (k > 0 && ['is', 'of', 'equals', 'not', 'the', 'a', 'an'].includes(allToks[k - 1]!.t)) k--;
        if (nameEnds(d, k, f.from) || nameStarts(d, b, f.to) || valueBefore(d, f.from) || valueAfter(d, f.to)) return true;
      }
      return false;
    };
    const otherwise = (f: Exact): boolean => {
      let k = f.from - 1; while (k >= 0 && ['a', 'an', 'the', 'any', 'of', 'yet', 'even', 'in', 'from', 'at', 'for', 'with'].includes(allToks[k]!.t)) k--;
      if (NEGATORS.has(allToks[k]?.t ?? '') || ['by', 'per', 'each', 'every'].includes(allToks[k]?.t ?? '')) return true;
      return allToks.slice(f.from, f.to).some((t, i) => cuedValue.has(t.start) || pinned.has(t.start) || negLists.some((l) => l.items.some(([x, y]) => f.from + i >= x && f.from + i < y)));
    };
    for (const f of found) {
      const size = f.to - f.from;
      if (found.some((g) => g !== f && g.from <= f.from && g.to >= f.to && g.to - g.from > size)) continue;   // (not maximal)
      if (found.some((g) => g.id !== f.id && g.from < f.to && f.from < g.to && g.to - g.from >= size)) continue;   // (two definitions: a tie)
      if (!reaches(f) && !cued(f) && !otherwise(f)) exact.push(f);
    }
  }
  const inPhrase = (f: Exact, t: Tok): boolean => t.start >= f.start && t.end <= f.end;
  const negs0 = negationsIn(s, toks0); const contracted = [...negs0].filter(([a, b]) => toks0[b]!.t === 't' && a !== b).map(([, b]) => b);
  // words that name a grouping ("per department") are a weak match for a metric: "documents per department" counts documents, grouped by department
  const inGroup = new Set<number>();
  {
    const words = [...new Set([...Object.keys(ont.dimensions).flatMap((id) => (ont.dimensions[id]!.type === 'date' ? [] : groupWords(ont, id))), ...Object.entries(ont.entities).flatMap(([id, e]) => [humanize(id), ...(e.synonyms ?? [])].map((x) => x.toLowerCase()))])].sort((a, b) => b.length - a.length);
    const mark = (a: number, b: number): void => { toks0.forEach((t, i) => { if (t.start >= a && t.start < b) inGroup.add(i); }); };
    if (words.length) for (const m of view().matchAll(new RegExp(`(?<![a-z0-9])(?:${BY})\\s+(?:(?:the|a|an)\\s+)?(${words.map(escRe).join('|')})(?![a-z0-9])`, 'g'))) {
      let end = m.index! + m[0].length; mark(end - m[1]!.length, end);
      for (;;) { const next = new RegExp(`^\\s*(?:(?:,\\s*)?and\\s+|,\\s*)(${words.map(escRe).join('|')})(?![a-z0-9])`).exec(view().slice(end)); if (!next) break; end += next[0].length; mark(end - next[1]!.length, end); }
    }
  }
  // … and so does a thing named to say WHERE ("in the X department", "for department X"): it qualifies what is counted
  {
    const nouns = [...new Set(Object.entries(ont.entities).flatMap(([id, e]) => [humanize(id), ...(e.synonyms ?? [])].map((x) => x.toLowerCase())))].sort((a, b) => b.length - a.length);
    if (nouns.length) for (const m of view().matchAll(new RegExp(`(?<![a-z0-9])(?:in|for|from|at|within|under|except|excluding|other than)\\s+(?:(?:the|a|an)\\s+)?(?:[^\\s]+\\s+){0,3}?(${nouns.map(escRe).join('|')})(?![a-z0-9])`, 'g'))) { const from = m.index! + m[0].length - m[1]!.length; toks0.forEach((t, i) => { if (t.start >= from && t.start < m.index! + m[0].length) inGroup.add(i); }); }
  }
  {
    const s0 = view(); const words0 = tokOffsets(s0);
    for (const [i, t] of toks0.entries()) {
      const dims = Object.keys(ont.dimensions).filter((id) => linker.has(id) && dimWords(ont, id).some((w) => stem(w) === stem(t.t))); if (!dims.length) continue;
      const k = words0.findIndex((w) => w.start === t.start);
      for (let n = 3; n >= 1; n--) { if (k - n < 0) continue; const text = words0.slice(k - n, k).map((w) => w.t).join(' '); if (dims.some((d) => linker.lookup(d, text).length)) { inGroup.add(i); break; } }
    }
  }
  const nextMeant = (i: number): number => { let j = i + 1; while (j < toks0.length && skippable(toks0[j]!.t)) j++; return j; };
  interface Cand { id: string; score: number; span: number; idx: number[]; outside: number; }
  let cands: Cand[] = [];
  for (const [id, m] of Object.entries(ont.metrics)) {
    let best: Cand | undefined;
    for (const syn of [...m.synonyms, humanize(id), ...(m.label ? [m.label] : [])]) {
      const ct = contentTokens(syn); if (!ct.length) continue;
      const pos = ct.map((c) => [...stems.flatMap((x, i) => (x === c ? [i] : [])), ...(c === 'not' ? contracted : [])]); if (pos.some((p) => !p.length)) continue;
      for (const a of pos[0]!) {
        const used = new Set<number>([a]); const idx = [a]; let ok = true;
        for (let k = 1; k < ct.length; k++) { const near = pos[k]!.filter((p) => !used.has(p)).sort((x, y) => Math.abs(x - a) - Math.abs(y - a))[0]; if (near === undefined) { ok = false; break; } used.add(near); idx.push(near); }
        if (!ok) continue; const span = Math.max(...idx) - Math.min(...idx) + 1; if (span > ct.length + 3) continue;
        // "not X" in a definition means the question negates X, not some other word that happens to be near
        if (ct.some((c, k) => NEGATORS.has(c) && k < ct.length - 1 && !idx.includes(nextMeant(idx[k]!)))) continue;
        // … and words on the two sides of a negation the definition does not have are not its phrase ("parcels WITHOUT sealed" is not "sealed parcels")
        const lo = Math.min(...idx); const hi = Math.max(...idx);
        if (!ct.some((c) => NEGATORS.has(c)) && [...negs0].some(([a]) => a > lo && a < hi)) continue;
        // nor on the two sides of a grouping word ("parcels BY sealed" groups parcels, it does not count sealed parcels)
        if (!/(?<![a-z0-9])(?:by|per|each)(?![a-z0-9])/.test(syn.toLowerCase()) && toks0.some((t, i) => i > lo && i < hi && /^(by|per|each)$/.test(t.t))) continue;
        const c: Cand = { id, score: ct.length, span, idx, outside: idx.filter((i) => !inGroup.has(i)).length };
        if (!best || c.score > best.score || (c.score === best.score && (c.outside > best.outside || (c.outside === best.outside && c.span < best.span)))) best = c;
      }
    }
    // the exact phrase is where this definition is matched
    for (const f of exact) if (f.id === id) {
      const idx = toks0.flatMap((t, i) => (inPhrase(f, t) && stems[i] ? [i] : []));
      if (idx.length && (!best || idx.length >= best.score)) best = { id, score: idx.length, span: Math.max(...idx) - Math.min(...idx) + 1, idx, outside: idx.filter((i) => !inGroup.has(i)).length };
    }
    if (best) cands.push(best);
  }
  if (cands.some((c) => c.outside > 0)) cands = cands.filter((c) => c.outside > 0);
  const aggOf = (id: string): string => ont.metrics[id]!.agg; const isCount = (id: string): boolean => aggOf(id) === 'count' || aggOf(id) === 'count_distinct';
  /** the plainest count of a table: the one with the fewest conditions of its own */
  const countOf = (entity: string): string | undefined => Object.entries(ont.metrics).filter(([, m]) => m.base === entity && m.agg === 'count').sort((a, b) => (a[1].where?.length ?? 0) - (b[1].where?.length ?? 0))[0]?.[0];
  const stand = (id: string): Cand => ({ id, score: 1, span: 1, idx: [], outside: 0 });
  // "how many things with <a number>" counts things: a sum or an average named only AFTER the condition word is that condition, not the figure
  if (counting && !howMuchAsked) {
    const from = subject ? subject.end : counting.index + counting[0].length;
    const condition = allToks.find((t) => t.start >= from && /^(with|having|without|that|which|where|have|has|no|not|missing)$/.test(t.t))?.start ?? Infinity;
    const fit = cands.filter((c) => isCount(c.id) || c.idx.every((i) => toks0[i]!.start < condition));
    if (fit.length) cands = fit; else if (cands.length && subject && countOf(subject.entity)) cands = [stand(countOf(subject.entity)!)];
  }
  // "average X" asks for an average, whatever else the words fit
  if (/(?<![a-z0-9])(?:average|mean)(?![a-z0-9])/.test(s)) { const avg = cands.filter((c) => aggOf(c.id) === 'avg'); if (avg.length) cands = avg; }
  // the counted thing is the subject: a count of another table is not an answer to "how many <subject>"
  let exists: { join: string; parent: string; child: string; childAt: number; /** a negation up to here would be about the linked thing as a whole */ negBefore: number } | undefined; let subjectProblem: string | undefined;
  if (subject && cands.length) {
    const H = subject.entity; const at = toks0.findIndex((t) => t.start === subject!.start);
    const best = Math.max(...cands.map((c) => c.score));
    const phrase = cands.some((c) => c.score === best && c.score >= 2 && c.idx.includes(at) && ont.metrics[c.id]!.base !== H);   // "good parts", "documents released": a definition's own words
    const children = Object.entries(ont.joins ?? {}).filter(([, j]) => j.to === H && j.from !== H);
    const named = children.filter(([, j]) => nouns.some((n) => n.entity === j.from && n.start !== subject!.start) || cands.some((c) => ont.metrics[c.id]!.base === j.from && !c.idx.includes(at)));
    const countsHere = cands.every((c) => isCount(c.id));
    if (!phrase && countsHere && (named.length || cands.some((c) => ont.metrics[c.id]!.base !== H))) {
      const own = cands.filter((c) => ont.metrics[c.id]!.base === H).sort((a, b) => b.score - a.score);
      const parent = own[0]?.id ?? countOf(H);
      if (!parent) subjectProblem = `the question counts ${humanize(H)}, and no definition counts ${humanize(H)}`;
      else if (named.length === 1) {
        const [jn, j] = named[0]!; const theirs = cands.filter((c) => ont.metrics[c.id]!.base === j.from).sort((a, b) => b.score - a.score || (ont.metrics[a.id]!.where?.length ?? 0) - (ont.metrics[b.id]!.where?.length ?? 0));
        const childCand = theirs[0] ?? (countOf(j.from) ? stand(countOf(j.from)!) : undefined);
        const childNouns = nouns.filter((n) => n.entity === j.from).map((n) => n.start); const childAt = Math.min(...childNouns, ...(childCand?.idx.map((i) => toks0[i]!.start) ?? []));
        // "without overdue documents": also when "without ..." is the child definition's own phrase, "no such row" is not "a row without it"
        const negBefore = childNouns.length ? Math.min(...childNouns) : childAt + 1;
        if (childCand) { exists = { join: jn, parent, child: childCand.id, childAt, negBefore }; cands = [childCand]; } else subjectProblem = `no definition counts ${humanize(j.from)}`;
      } else if (named.length > 1) subjectProblem = 'the question names more than one table linked to the counted one';
      else cands = own.length ? own : [stand(parent)];
    }
  }
  // of the best candidates, the ones that are not named as a grouping or a qualifier ("document count by type and department")
  const top = Math.max(0, ...cands.map((c) => c.score)); const leading = cands.filter((c) => c.score === top);
  const fewest = Math.min(...leading.map((c) => c.idx.length - c.outside)); let tiedAll = leading.filter((c) => c.idx.length - c.outside === fewest);
  // of equals, a phrase that stands together beats words picked from both sides of "with" / "that" ("number of parcels with sealed")
  const together = tiedAll.filter((c) => !toks0.some((t, i) => i > Math.min(...c.idx) && i < Math.max(...c.idx) && /^(with|having|that|which|where)$/.test(t.t))); if (together.length) tiedAll = together;
  // (0.2.6) of equals, the one whose phrase stands there exactly, when the others only use words of that phrase
  if (tiedAll.length > 1) {
    const whole = tiedAll.filter((c) => exact.some((f) => f.id === c.id && c.idx.every((i) => inPhrase(f, toks0[i]!))));
    if (whole.length === 1 && tiedAll.every((c) => exact.some((f) => f.id === whole[0]!.id && c.idx.every((i) => inPhrase(f, toks0[i]!))))) tiedAll = whole;
  }
  /** (0.2.7) the base of "not <definition>": the count the noun names, `[a, b)` of the question being the negation and the definition's words */
  const baseFor = (a: number, b: number, entity: string): { metric?: string; clarification?: Clarification } => {
    const got = nounCount(s, a, b, entity, ont, linker, opts);
    if (got.need) out.need = [...new Set([...(out.need ?? []), ...got.need])];
    if (got.probe) out.probe = [...new Set([...(out.probe ?? []), ...got.probe])];
    return got;
  };
  const askNoun = (c: Clarification): Resolution => ({ ...out, status: 'ambiguous', reason: 'ambiguous_metric', clarifications: [c] });
  // (0.2.7) "how many are not procedures" with "procedures" chosen as a column's value: the definition of that name is gone, the rows it was a part of are counted
  if (!tiedAll.length && pinned.size) for (const [id, m] of Object.entries(ont.metrics)) {
    if (tiedAll.length || m.agg !== 'count' || !m.where?.length) continue;
    let span: [number, number] | undefined;
    for (const x of m.synonyms) {
      const want = tokenize(x.toLowerCase()).map(stem);
      const i = allToks.findIndex((_, i) => i > 0 && NEGATORS.has(allToks[i - 1]!.t) && want.length > 0 && want.every((w, k) => !!allToks[i + k] && pinned.has(allToks[i + k]!.start) && stem(allToks[i + k]!.t) === w));
      if (i > 0) { span = [allToks[i - 1]!.start, allToks[i + want.length - 1]!.end]; break; }
    }
    if (!span) continue;
    const base = baseFor(span[0], span[1], m.base);
    if (base.clarification) return askNoun(base.clarification);
    if (base.metric && complementOf(ont, base.metric, id)?.filter) tiedAll = [stand(base.metric)];
  }
  const unmatched = [...new Set([...toks0.map((t) => t.t).filter((t) => !STOP.has(t) && !/^\d/.test(t)), ...codes.map((c) => c.text)])];
  if (!tiedAll.length) return { ...out, ignored: unmatched.filter((t) => !FILLER.has(t)), status: 'unanswerable', reason: 'no_metric', missing: [`a metric definition for ${unmatched.length ? unmatched.map((w) => `"${w}"`).join(' ') : 'this question'}`], interpretation: [`Known metrics: ${Object.entries(ont.metrics).map(([id, m]) => `${id} (${m.synonyms[0]})`).join('; ')}`] };
  const mention = [...new Set(tiedAll.flatMap((c) => c.idx))].sort((a, b) => a - b).map((i) => toks0[i]!.t).join(' ');
  // a person's explicit choice (answering an earlier clarification) wins over any trust ordering
  const pick = tiedAll.length > 1 ? (ownEntry(choices, mention) ?? ownEntry(choices, 'metric')) : undefined; const picked = pick !== undefined ? tiedAll.find((c) => c.id === pick) : undefined;
  const tied = tiedAll.length > 1 && !picked ? moreTrusted(tiedAll, 'metric', (c) => c.id, mention) : tiedAll;
  let chosen: Cand | undefined = picked ?? (tied.length === 1 ? tied[0] : undefined);
  if (!chosen) out.clarifications.push({ kind: 'metric', mention, question: `"${mention}" can mean more than one thing here. Which do you want?`, interpretations: tied.map((c) => ({ id: c.id, label: ont.metrics[c.id]!.label ?? humanize(c.id), definition: metricText(ont, c.id) })) });
  if (!chosen) return { ...out, status: 'ambiguous', reason: 'ambiguous_metric' };
  let metricId = chosen.id; let metric = ont.metrics[metricId]!;
  // 2b. "how much <thing> (is in stock) (and where)": a QUANTITY question. "how many <thing>" keeps counting rows; "how much" over a plain row count looks for the one quantity-like column
  // of that entity and sums it, and "where" groups by the one location-like column. Zero or several candidates is an ambiguity the person settles, never a guess (0.1.2, field report 12-11 / 12-12).
  let whereGroup: string | undefined;
  if (/(?<![a-z0-9])how much(?![a-z0-9])/.test(s) && !/(?<![a-z0-9])how many(?![a-z0-9])/.test(s) && metric.agg === 'count' && !metric.joins?.length) {
    const hm = howMuch(ont, metricId, s, choices);
    if (hm.clarification) return { ...out, status: 'ambiguous', reason: 'ambiguous_how_much', clarifications: [hm.clarification], interpretation: out.interpretation };
    if (hm.unanswerable) return { ...out, status: 'unanswerable', reason: 'no_sum_metric', missing: [hm.unanswerable], interpretation: out.interpretation };
    if (hm.metric) { out.interpretation.push(`"how much" asks for a quantity: ${hm.metric} (${metricText(ont, hm.metric)}) instead of the row count ${metricId} ("how many" would count rows)`); metricId = hm.metric; metric = ont.metrics[metricId]!; }
    if (hm.where?.clarification) return { ...out, status: 'ambiguous', reason: 'ambiguous_where', clarifications: [hm.where.clarification], interpretation: out.interpretation };
    if (hm.where?.dimension) whereGroup = hm.where.dimension; else if (hm.where?.note) out.interpretation.push(hm.where.note);
    // "… is in stock", "… on hand": part of the quantity question itself
    for (const m of view().matchAll(/(?<![a-z0-9])(?:in stock|on hand)(?![a-z0-9])/g)) consume(m.index!, m.index! + m[0].length);
  } else if (/(?<![a-z0-9])how much(?![a-z0-9])/.test(s) && !/(?<![a-z0-9])how many(?![a-z0-9])/.test(s)) {
    // "how much total amount and where": the question already named a quantity metric (a sum, an average …), so only "where" is left to settle (0.1.3, field report 12-12)
    const w = whereOf(ont, metric.base, s, choices);
    if (w?.clarification) return { ...out, status: 'ambiguous', reason: 'ambiguous_where', clarifications: [w.clarification], interpretation: out.interpretation };
    if (w?.dimension) whereGroup = w.dimension; else if (w?.note) out.interpretation.push(w.note);
  }
  for (const i of chosen.idx) consume(toks0[i]!.start, toks0[i]!.end);
  for (const [a, b] of negs0) if (a !== b && chosen.idx.includes(b)) consume(toks0[a]!.start, toks0[a]!.end);   // "don't" read as "not": both halves are used
  if (exists) consume(subject!.start, subject!.end);
  // 2c. (0.2.12) "total <number column>" asks for the column added up, never for a number of rows. A sum your definitions already have over that column, with the
  // count's own conditions, is used and named; with none the word "total" is not read and there is no figure
  let unsummed: { start: number; end: number; message: string } | undefined;
  if ((metric.agg === 'count' || metric.agg === 'count_distinct') && !howMuchAsked) {
    const nums = reachableDimensions(ont, metricId).filter((id) => ont.dimensions[id]!.type === 'number' && !hasFlagName(ont.dimensions[id]!));
    const nounWords = new Set(Object.entries(ont.entities).flatMap(([id, e]) => [humanize(id), ...(e.synonyms ?? [])].map((x) => x.toLowerCase())));
    const words = [...new Set(nums.flatMap((id) => dimWords(ont, id)))].filter((w) => !nounWords.has(w)).sort((a, b) => b.length - a.length);
    const W = words.map(escRe).join('|');
    const found = words.length ? new RegExp(`(?<![a-z0-9])(?:(?:total|sum)(?:\\s+(?:of|for))?(?:\\s+(?:the|all|our|their|a|an))?\\s+(${W})|(${W})\\s+(?:total|sum))(?![a-z0-9])`).exec(view()) : null;
    // ("how many jobs with a total offset under 5": the words describe the column of a condition, and the rows are what is counted)
    if (found && !(counting && /^\s*(?:is\s+)?(?:(?:over|under|above|below|between|at least|at most|more than|less than)(?![a-z])|[=]|-?\d)/.test(view().slice(found.index + found[0].length)))) {
      const word = found[1] ?? found[2]!; const dims = nums.filter((id) => dimWords(ont, id).includes(word));
      const same = (a: unknown, b: unknown): boolean => JSON.stringify(a ?? []) === JSON.stringify(b ?? []);
      const sums = dims.length === 1 ? Object.entries(ont.metrics).filter(([, m]) => m.agg === 'sum' && m.base === metric.base && m.expr === `${ont.dimensions[dims[0]!]!.entity}.${ont.dimensions[dims[0]!]!.column}` && same(m.where, metric.where) && same(m.joins, metric.joins)).map(([id]) => id) : [];
      const sum = sums.find((id) => /_total$/.test(id)) ?? (sums.length === 1 ? sums[0] : undefined);
      const column = ont.dimensions[dims[0]!]!.column;
      // (a count the person chose is not exchanged for another: that choice then has no figure)
      if (sum && !exists && !picked) {
        out.interpretation.push(`"${found[0]}" asks for the column added up: ${sum} (${metricText(ont, sum)}) instead of the row count ${metricId}`);
        (out.reads ??= []).push(`"${found[0]}" is the sum of ${column}.`);
        metricId = sum; metric = ont.metrics[sum]!;
      } else unsummed = { start: found.index, end: found.index + found[0].length, message: `"total" is not read: no definition here sums ${dimLabel(ont, dims[0]!)} for what this question counts, and a number of rows is not that total` };
    }
  }
  let metricToks = chosen.idx.map((i) => toks0[i]!);
  // (0.2.7) "not procedures", "documents that are not procedure documents": the negation stands right before the exact words of a filtered count, so the
  // rows of the count the question's noun names are counted but those (`nounCount`, `complementOf`)
  let complemented: { id: string; filter: SemanticFilter; start: number; end: number } | undefined;
  let noRest: { message: string; start: number; end: number } | undefined;
  {
    const idx = [...chosen.idx].sort((a, b) => a - b);
    const lo = idx[0]; const hi = idx[idx.length - 1];
    if (metric.agg === 'count' && metric.where?.length && !exists && !whereGroup && !howMuchAsked && lo !== undefined && hi !== undefined && hi - lo === idx.length - 1 && (!subject || subject.entity === metric.base)
      && !allToks.some((t) => t.t === 'and' || t.t === 'or' || t.t === 'nor') && !s.includes(',')) {
      const said = idx.map((i) => stem(toks0[i]!.t)).join(' ');
      const exactly = [...metric.synonyms, ...(metric.label ? [metric.label] : [])].some((x) => tokenize(x.toLowerCase()).map(stem).join(' ') === said);
      const column = idx.some((i) => namedBy(toks0[i]!.t).length > 0);
      let k = lo - 1; while (k >= 0 && ['a', 'an', 'the', 'any'].includes(toks0[k]!.t)) k--;
      const neg = [...negs0].find(([, b]) => b === k);
      const word = neg ? toks0[neg[0]]!.t : '';
      if (exactly && !column && neg && negs0.size === 1 && (['not', 'no', 'without', 'except', 'excluding', 'other'].includes(word) || toks0[neg[1]]!.t === 't')) {
        const start = toks0[neg[0]]!.start; const end = toks0[hi]!.end; const phrase = s.slice(start, end);
        const got = baseFor(start, end, metric.base);
        if (got.clarification) return askNoun(got.clarification);
        const c = got.metric ? complementOf(ont, got.metric, metricId) : undefined;
        const name = (id: string): string => ont.metrics[id]!.label ?? humanize(id);
        if (c?.filter && (!time || ont.metrics[got.metric!]!.time === metric.time)) {
          complemented = { id: metricId, filter: c.filter, start, end };
          const was = metricId; metricId = got.metric!; metric = ont.metrics[metricId]!; metricToks = [];
          consume(start, end);
          for (const t of allToks) if (t.start >= start && t.end <= end) words.content.delete(t.start);
          const values = (Array.isArray(c.filter.value) ? c.filter.value : [c.filter.value]).join(', ');
          out.interpretation.push(`"${phrase}" -> the rows of "${name(metricId)}" but those of "${name(was)}": ${c.filter.dimension} is not ${values} (rows with no value are counted)`);
        } else if (c?.extra === 0) noRest = { start, end, message: got.metric === metricId ? `"${phrase}" leaves nothing to count: "${name(metricId)}" is the very count the question asks about` : `"${phrase}" leaves nothing to count: every row of "${name(got.metric!)}" already meets "${name(metricId)}"` };
        else if (c && c.extra > 1) noRest = { start, end, message: `the negation "${toks0[neg[0]]!.t}" is not supported before "${name(metricId)}": that definition has ${c.extra} conditions of its own beyond "${name(got.metric!)}", and "not" is applied to one condition only` };
      }
    }
  }
  // "not numbered OR approved by X": with an "or" in the question, a definition that is another count plus one condition is read as that count and the condition
  let phraseAtom: { start: number; end: number; filter: SemanticFilter } | undefined;
  if (allToks.some((t) => t.t === 'or' && free(t.start, t.end)) && metric.where?.length && isCount(metricId)) {
    const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);
    const plainer = Object.entries(ont.metrics).filter(([id, b]) => id !== metricId && b.base === metric.base && b.agg === metric.agg && same(b.expr, metric.expr) && (b.where?.length ?? 0) < metric.where!.length && (b.where ?? []).every((w) => metric.where!.some((x) => same(x, w))) && (b.joins ?? []).every((j) => metric.joins?.includes(j))).sort((a, b) => (b[1].where?.length ?? 0) - (a[1].where?.length ?? 0))[0];
    const own = metricToks.filter((t) => !nouns.some((n) => n.start === t.start && n.entity === metric.base));
    const extra = plainer ? metric.where.filter((w) => !(plainer[1].where ?? []).some((x) => same(x, w))) : [];
    if (plainer && own.length && extra.length === 1) {
      phraseAtom = { start: Math.min(...own.map((t) => t.start)), end: Math.max(...own.map((t) => t.end)), filter: { dimension: extra[0]!.dimension, op: extra[0]!.op, value: extra[0]!.value } };
      metricId = plainer[0]; metric = plainer[1]; out.interpretation.push(`"${s.slice(phraseAtom.start, phraseAtom.end)}" -> the condition ${extra[0]!.dimension} ${extra[0]!.op} ${JSON.stringify(extra[0]!.value)} of the definition, so that "or" can join it`);
    }
  }
  out.definitions.push({ id: metricId, kind: 'metric', definition: metricText(ont, metricId) });
  if (complemented) out.definitions.push({ id: complemented.id, kind: 'metric', definition: `not (${metricText(ont, complemented.id)})` });
  // (0.2.6) the chosen definition's exact phrase is used whole
  const held = exact.filter((f) => f.id === metricId && metricToks.some((t) => inPhrase(f, t)));
  const heldAt = new Set<number>();
  for (const f of held) { consume(f.start, f.end); for (const t of allToks) if (inPhrase(f, t)) { heldAt.add(t.start); words.content.delete(t.start); } }
  if (picked) out.interpretation.push(`"${mention}" interpreted as metric ${metricId} (your choice)`);
  const others = cands.filter((c) => c.id !== metricId && !tiedAll.some((t) => t.id === c.id)); if (others.length) out.interpretation.push(`also matched but not used (one metric per question): ${others.map((c) => c.id).join(', ')}`);
  // "number of X" says "count X", which the metric does
  if (metric.agg === 'count' || metric.agg === 'count_distinct' || metric.agg === 'sum') for (const m of view().matchAll(/(?<![a-z0-9])(?:number|count|amount|quantity)\s+of(?![a-z0-9])/g)) {
    const before = tokOffsets(s.slice(0, m.index!)).pop()?.t; if (!before || STOP.has(before) || FILLER.has(before)) consume(m.index!, m.index! + m[0].length);
  }

  const reach = reachableDimensions(ont, metricId); const dimOf = (id: string) => ont.dimensions[id]!;
  // A dimension that is reachable ONLY through a join the draft proposed (unreviewed) must not make a word ambiguous that the metric's own, confirmed side already answers
  // ("M-TB1" is a machine_id in two tables joined on a shared job_id: the metric's own table wins): the confirmed candidates are used when there are any.
  const sure = new Set(reachableDimensions(ont, metricId, { reviewedOnly: true })); const prefer = <T>(xs: T[], id: (x: T) => string): T[] => { const f = xs.filter((x) => sure.has(id(x))); return f.length ? f : xs; };
  const filters: SemanticFilter[] = []; const groupBy: string[] = [];
  const problems: NonNullable<Resolution['problems']> = []; const loose: Array<{ start: number; word: string }> = [];
  // the unused words of a stretch of the question; a code inside it stays ONE word
  const lose = (a: number, b: number): void => { const inCode = codes.filter((c) => c.start >= a && c.end <= b); for (const c of inCode) loose.push({ start: c.start, word: c.text }); for (const t of allToks) if (t.start >= a && t.end <= b && !stopped(t) && !inCode.some((c) => t.start >= c.start && t.end <= c.end)) loose.push({ start: t.start, word: t.t }); consume(a, b); };
  const problem = (kind: NonNullable<Resolution['problems']>[number]['kind'], message: string, a: number, b: number): void => { problems.push({ kind, message }); lose(a, b); };
  let whereSpan: [number, number] | undefined;
  if (noRest) problem('negation', noRest.message, noRest.start, noRest.end);
  if (unsummed) { loose.push({ start: unsummed.start, word: 'total' }); problem('operator', unsummed.message, unsummed.start, unsummed.end); }
  if (whereGroup) { groupBy.push(whereGroup); const wi = s.search(/(?<![a-z0-9])where(?![a-z0-9])/); if (wi >= 0) { consume(wi, wi + 5); whereSpan = [wi, wi + 5]; } out.interpretation.push(`"where" -> grouped by ${whereGroup}`); out.definitions.push({ id: whereGroup, kind: 'dimension', definition: `${dimOf(whereGroup).entity}.${dimOf(whereGroup).column}` }); }

  // 3. time needs a time dimension
  if (time) {
    let timeDim = metric.time;
    const several = (metric.timeCandidates ?? []).filter((d) => ont.dimensions[d]?.type === 'date');
    if (several.length > 1) {
      // a draft with two or more date columns did not decide which one a period means: the question's own verb does ("released this month" -> released_at), else the person chooses
      const entityWords = new Set(Object.keys(ont.entities).flatMap((e) => entityWordsOf(ont, e)));
      const said = allToks.filter((t) => !STOP.has(t.t) && (/ed$/.test(t.t) || !entityWords.has(stem(t.t))));
      const spoken = several.map((d) => ({ d, toks: said.filter((t) => dateColumnWords(dimOf(d).column).some((w) => verbRoot(w) === verbRoot(t.t))) })).filter((x) => x.toks.length);
      const chosenDate = ownEntry(choices, 'time') ?? ownEntry(choices, timeText);
      if (chosenDate && several.includes(chosenDate)) {
        timeDim = chosenDate;
        // (0.2.8) "changed last week": a change word names no one date, so the person's choice of the date is what it means. Without a choice it stays unused
        for (const [k, t] of allToks.entries()) if (CHANGE_WORDS.has(t.t) && free(t.start, t.end) && !isStored(t.t) && !namedBy(t.t).length && !NEGATORS.has(allToks[k - 1]?.t ?? '')) { consume(t.start, t.end); out.interpretation.push(`"${t.t}" -> read as the ${dimLabel(ont, chosenDate)} (your choice)`); }
      }
      else if (spoken.length === 1) { timeDim = spoken[0]!.d; for (const t of spoken[0]!.toks) consume(t.start, t.end); out.interpretation.push(`"${spoken[0]!.toks[0]!.t}" -> the period is applied to ${timeDim}`); }
      // (0.2.8) each reading is named as the definitions call the column, with the question that asks for it (the engine offers it only when it makes this plan)
      else return { ...out, status: 'ambiguous', reason: 'ambiguous_time', clarifications: [{ kind: 'dimension', mention: 'time', question: `Which date does "${timeText}" mean?`, interpretations: several.map((d) => { const ask = dateRewording(question, timeText, dimOf(d).column); return { id: d, label: `${dimLabel(ont, d)}${ask ? `; ask: ${ask}` : ''}` }; }) }] };
    }
    if (!timeDim) return { ...out, status: 'unanswerable', reason: 'no_time_dimension', missing: [`a time dimension for metric ${metricId} (its source has no date column)`], interpretation: out.interpretation };
    time = { ...time, dimension: timeDim };
    out.definitions.push({ id: 'time', kind: 'time', definition: `${time.label}: ${time.from} to ${time.to} inclusive on ${timeDim}` });
    // a range of days says how many, whether today is one of them and, in the same line, its zone (every other period keeps its line, and the zone line below)
    const days = time.kind === 'rolling_days' ? `, ${(Date.parse(time.to) - Date.parse(time.from)) / 86_400_000 + 1} calendar day(s), today included) in time zone ${zone}` : time.kind === 'previous_days' ? `, today not included) in time zone ${zone}` : time.kind.startsWith('rolling_') ? ', today included)' : ')';
    out.interpretation.push(`time "${time.kind}" -> ${time.from}..${time.to} (inclusive${days}, resolved by code from now=${localNow.toISOString().slice(0, 10)}${ont.time?.defaultQuarter ? `; quarters default to ${ont.time.defaultQuarter}` : ''}`);
    if (!isUtc(zone) || /day|week/.test(time.kind)) out.interpretation.push(`time zone ${zone}: ${time.from}..${time.to} are calendar days there`);
  }

  // "last day" / "past day" without a number: not a period (`parseTime` leaves it), and never dropped as a mere word
  const dayless: Array<[number, number]> = [];
  for (const m of view().matchAll(/(?<![a-z0-9])(?:last|past)\s+days?(?![a-z0-9])/g)) { dayless.push([m.index!, m.index! + m[0].length]); problem('operator', `"${m[0]}" is not supported: it can mean yesterday, today or the last 24 hours. Ask "today", "yesterday" or "in the last N days"`, m.index!, m.index! + m[0].length); }

  // 4. numeric constraints with units
  const numDims = reach.filter((id) => dimOf(id).type === 'number'); const numDimsAll = Object.keys(ont.dimensions).filter((id) => dimOf(id).type === 'number');
  const wordsOf = new Map<string, string[]>(numDimsAll.map((id) => [id, dimWords(ont, id)])); // all number dimensions: a constraint on an unreachable one must be REPORTED, never dropped
  const allWords = [...new Set([...wordsOf.values()].flat())].sort((a, b) => b.length - a.length);
  const wordRe = allWords.length ? new RegExp(`(?:${allWords.map(escRe).join('|')})(?![a-z0-9])`) : undefined;
  const cons: Constraint[] = [];
  {
    const v = view(); const num = '(-?\\d+(?:\\.\\d+)?)'; const unit = '(?:\\s*(in|mm|cm|ft)(?![a-z0-9]))?';
    const re = new RegExp(`(?<![a-z0-9])(${CMP.map((c) => escRe(c[0])).sort((a, b) => b.length - a.length).join('|')})\\s+${num}${unit}(?:\\s+and\\s+${num}${unit})?`, 'g');
    for (const m of v.matchAll(re)) {
      const word = m[1]!; const spec = CMP.find((c) => c[0] === word)!; if (spec[1] === 'between' && m[4] === undefined) continue; if (spec[1] !== 'between' && m[4] !== undefined) { /* "over 2 and 4": treat the tail as unrelated */ }
      const start = m.index!; let end = start + m[0].length; const c: Constraint = { start, end, op: spec[1], word, strict: spec[2], a: Number(m[2]), unit: m[3] ?? m[5] };
      if (spec[1] === 'between') c.b = Number(m[4]); else if (m[4] !== undefined) { end = start + m[0].lastIndexOf(' and '); c.end = end; }
      const after = wordRe ? new RegExp(`^\\s*(?:tube\\s+|tubes\\s+)?(${wordRe.source})`).exec(v.slice(c.end)) : null;
      if (after) { c.dimWord = after[1]; c.end += after[0].length; }
      else if (wordRe) { const before = new RegExp(`(${wordRe.source})\\s+(?:is\\s+|of\\s+)?$`).exec(v.slice(0, start)); if (before) { c.dimWord = before[1]; c.start = before.index!; } }
      cons.push(c);
    }
    // unit-only equality: "2 in OD"
    for (const m of v.matchAll(new RegExp(`(?<![a-z0-9.-])${num}\\s*(in|mm|cm|ft)(?![a-z0-9])\\s*(${wordRe?.source ?? '(?!)'})`, 'g'))) {
      if (cons.some((c) => m.index! >= c.start && m.index! < c.end)) continue;
      cons.push({ start: m.index!, end: m.index! + m[0].length, op: 'eq', word: '=', strict: false, a: Number(m[1]), unit: m[2], dimWord: m[3] });
    }
    cons.sort((x, y) => x.start - y.start);
  }
  // "at least 3 parcels", "more than 2 colour": no measurement is named, so nothing says what the number is compared with
  for (const c of [...cons]) if (!c.dimWord && !c.unit) { cons.splice(cons.indexOf(c), 1); problem('operator', `"${c.word} ${c.a}" names no measurement to compare with (a count condition is not supported)`, c.start, c.end); }
  const consAtoms: Array<{ start: number; end: number; filters: SemanticFilter[] }> = [];
  if (complemented) consAtoms.push({ start: complemented.start, end: complemented.end, filters: [complemented.filter] });
  for (const c of cons) if (c.dimWord) c.dims = moreTrusted(prefer(numDims.filter((id) => wordsOf.get(id)!.includes(c.dimWord!)), (x) => x), 'dimension', (x) => x, c.dimWord);
  const unreachableWord = (w: string): string | undefined => numDimsAll.find((id) => !numDims.includes(id) && wordsOf.get(id)!.includes(w));
  for (const [i, c] of cons.entries()) {
    if (c.dims?.length) continue;
    const nb = [cons[i + 1], cons[i - 1]].find((x) => x?.dims?.length); if (nb) { c.dims = nb.dims; continue; }
    const unitOk = numDims.filter((id) => !c.unit || (dimOf(id).unit && ownEntry(UNIT_M, dimOf(id).unit) !== undefined));
    c.dims = prefer(unitOk, (x) => x);
  }
  for (const c of cons) {
    const dims = c.dims ?? []; const phrase = `${c.word} ${c.a}${c.unit ? ' ' + c.unit : ''}${c.b !== undefined ? ' and ' + c.b : ''}${c.dimWord ? ' ' + c.dimWord : ''}`;
    if (!dims.length) {
      const un = c.dimWord ? unreachableWord(c.dimWord) : undefined;
      if (un) return { ...out, status: 'unanswerable', reason: 'dimension_not_reachable', missing: [`dimension ${un} ("${c.dimWord}") is not reachable from metric ${metricId}`], interpretation: out.interpretation };
      return { ...out, status: 'unanswerable', reason: 'dimension_unknown', missing: [`a measurement to apply "${phrase}" to (no numeric dimension is reachable from metric ${metricId})`], interpretation: out.interpretation };
    }
    let dim = dims.length === 1 ? dims[0]! : undefined;
    if (!dim) {
      const pick = ownEntry(choices, phrase) ?? ownEntry(choices, `${c.a}`); dim = dims.find((d) => d === pick);
      if (!dim) { out.clarifications.push({ kind: 'dimension', mention: phrase, question: `"${phrase}" could apply to more than one measurement. Which one?`, interpretations: dims.map((d) => ({ id: d, label: `${d} (${dimOf(d).unit ?? 'no unit'})`, definition: dimOf(d).description })) }); continue; }
    }
    const firstFilter = filters.length;
    const du = dimOf(dim).unit; const conv = (n: number): number => (c.unit && du && ownEntry(UNIT_M, c.unit) && ownEntry(UNIT_M, du) && c.unit !== du ? Math.round((n * UNIT_M[c.unit]! / UNIT_M[du]!) * 1e6) / 1e6 : n);
    const a = conv(c.a); const b = c.b !== undefined ? conv(c.b) : undefined; const col = dim; const uTxt = du ?? '';
    const note = (t: string): void => { out.interpretation.push(t); };
    const conversion = c.unit && du && c.unit !== du ? ` (${c.a} ${c.unit} = ${a} ${du})` : '';
    if (c.op === 'between') { filters.push({ dimension: col, op: 'gte', value: Math.min(a, b!) }, { dimension: col, op: 'lte', value: Math.max(a, b!) }); note(`${col} >= ${Math.min(a, b!)} AND ${col} <= ${Math.max(a, b!)} ${uTxt} (inclusive: "between" includes both ends)${conversion}`); }
    else if (c.op === 'eq') { filters.push({ dimension: col, op: 'eq', value: a }); note(`${col} = ${a} ${uTxt}${conversion}`); }
    else { filters.push({ dimension: col, op: c.op, value: a }); const sym = { gt: '>', gte: '>=', lt: '<', lte: '<=' }[c.op]; note(`${col} ${sym} ${a} ${uTxt} (${c.strict ? 'strict' : 'inclusive'}: "${c.word}" ${c.strict ? 'excludes' : 'includes'} the boundary value)${conversion}`); }
    if (!out.definitions.some((d) => d.id === col)) out.definitions.push({ id: col, kind: 'dimension', definition: `${dimOf(col).entity}.${dimOf(col).column}${du ? ` [${du}]` : ''}` });
    consAtoms.push({ start: c.start, end: c.end, filters: filters.splice(firstFilter) });
  }
  for (const c of cons) consume(c.start, c.end);
  // (0.2.11) a minus sign that no comparison with a number column took: without it the number would be read as its opposite
  for (const m of s.matchAll(/(?<![a-z0-9._/-])-\d+(?:\.\d+)?/g)) if (free(m.index!, m.index! + m[0].length)) problem('operator', `"${m[0]}" is not supported here: a negative number is read only after a comparison with a number column ("under -5")`, m.index!, m.index! + m[0].length);

  // 5. group by
  const keyed: string[] = [];
  const addGroup = (g: string, word: string): void => {
    // grouped by the THING ("per depot"): two depots of one name are two groups
    const d = dimOf(g); if (d.entity !== metric.base && (/(^|_)(name|title|label)$/i.test(d.column) || d.column === d.entity) && entityPhrases.some((p) => p.id === d.entity && p.words.join(' ') === tokenize(word).map(stem).join(' ')) && !keyed.includes(g)) keyed.push(g);
    if (!groupBy.includes(g)) { groupBy.push(g); out.interpretation.push(`grouped by ${g}`); out.definitions.push({ id: g, kind: 'dimension', definition: `${dimOf(g).entity}.${dimOf(g).column}` }); } };
  const groupSpans: Array<[number, number]> = whereSpan ? [whereSpan] : [];
  {
    const gdims = reach.filter((id) => dimOf(id).type !== 'date'); const gwords = new Map<string, string[]>(gdims.map((id) => [id, groupWords(ont, id)]));
    const all = [...new Set([...gwords.values()].flat())].sort((a, b) => b.length - a.length);
    if (all.length) {
      const v = view(); const re = new RegExp(`(?<![a-z0-9])(?:${BY})\\s+(?:(?:the|a|an)\\s+)?(${all.map(escRe).join('|')})(?![a-z0-9])`, 'g');
      for (const m of v.matchAll(re)) {
        const hits = moreTrusted(prefer(gdims.filter((id) => gwords.get(id)!.includes(m[1]!)), (x) => x), 'dimension', (x) => x, m[1]!); consume(m.index!, m.index! + m[0].length); groupSpans.push([m.index!, m.index! + m[0].length]);
        const g = hits.length === 1 ? hits[0] : hits.find((d) => d === (ownEntry(choices, m[1]!) ?? ownEntry(choices, `by ${m[1]}`)));
        if (!g) { out.clarifications.push({ kind: 'dimension', mention: `by ${m[1]}`, question: `Group by which "${m[1]}"?`, interpretations: hits.map((d) => ({ id: d, label: d })) }); continue; }
        addGroup(g, m[1]!);
        // "by type and department": every name of the list groups
        for (let end = m.index! + m[0].length; ;) {
          const next = new RegExp(`^\\s*(?:(?:,\\s*)?and\\s+(?:then\\s+)?(?:(?:by|per)\\s+)?|,\\s*)(?:(?:the|a|an)\\s+)?(${all.map(escRe).join('|')})(?![a-z0-9])`).exec(view().slice(end)); if (!next) break;
          const more = moreTrusted(prefer(gdims.filter((id) => gwords.get(id)!.includes(next[1]!)), (x) => x), 'dimension', (x) => x, next[1]!); const h = more.length === 1 ? more[0] : more.find((d) => d === (ownEntry(choices, next[1]!) ?? ownEntry(choices, `by ${next[1]}`)));
          consume(end, end + next[0].length); groupSpans.push([end, end + next[0].length]); end += next[0].length;
          if (h) addGroup(h, next[1]!); else out.clarifications.push({ kind: 'dimension', mention: `by ${next[1]}`, question: `Group by which "${next[1]}"?`, interpretations: more.map((d) => ({ id: d, label: d })) });
        }
      }
    }
    // "per <entity>" with no dimension of that name: group by the entity's one name column; where there is none the word is reported, never ignored
    const entWords = [...new Set(Object.entries(ont.entities).flatMap(([id, e]) => [humanize(id), ...(e.synonyms ?? [])].map((x) => x.toLowerCase())))].sort((a, b) => b.length - a.length);
    if (entWords.length) for (const m of view().matchAll(new RegExp(`(?<![a-z0-9])(?:${BY})\\s+(?:(?:the|a|an)\\s+)?(${entWords.map(escRe).join('|')})(?![a-z0-9])`, 'g'))) {
      const ents = Object.entries(ont.entities).filter(([id, e]) => [humanize(id), ...(e.synonyms ?? [])].some((x) => x.toLowerCase() === m[1])).map(([id]) => id);
      const names = prefer(gdims.filter((id) => ents.includes(dimOf(id).entity) && dimOf(id).type === 'string' && /(^|_)(name|title|label)$/i.test(dimOf(id).column)), (x) => x);
      const from = m.index! + m[0].length - m[1]!.length;
      if (names.length === 1) { addGroup(names[0]!, m[1]!); consume(m.index!, m.index! + m[0].length); groupSpans.push([m.index!, m.index! + m[0].length]); }
      else { for (const t of allToks) if (t.start >= from && t.end <= m.index! + m[0].length) loose.push({ start: t.start, word: t.t }); consume(m.index!, m.index! + m[0].length); }
    }
  }

  // 6. value linking
  const valueDims = reach.filter((id) => linker.has(id));
  const linkedAll = Object.keys(ont.dimensions).filter((id) => linker.has(id) && dimOf(id).type !== 'date');
  const mentions: Mention[] = [];
  const byTrust = <H extends { d: string }>(hs: H[], text: string): H[] => (new Set(hs.map((h) => h.d)).size > 1 ? moreTrusted(hs, 'dimension', (h) => h.d, text) : hs);
  // the value as written, else the singular of a plural ("manuals" -> manual)
  const exactHits = (dims: string[], text: string): Hit[] => {
    const hit = (t: string): Hit[] => dims.flatMap((d) => linker.lookup(d, t).filter((cl) => asWritten(cl, t)).map((cl) => ({ d, cl })));
    const as = hit(text); const last = text.split(' ').pop()!; return as.length || stem(last) === last ? as : hit(text.slice(0, -1));
  };
  /** (0.2.7) the column a `choices` answer names for these words, also where it stores them in the plural or singular ("Procedure" / "procedures") */
  const chosenValue = (dims: string[], text: string): Hit | undefined => {
    const id = ownEntry(choices, text); const at = id?.indexOf('=') ?? -1; if (!id || at < 0 || id.startsWith('not:')) return undefined;
    const d = id.slice(0, at); const label = id.slice(at + 1); if (!dims.includes(d)) return undefined;
    const last = text.split(' ').pop()!;
    for (const t of [text, ...(stem(last) === last ? [] : [text.slice(0, -1)]), `${text}s`]) { const cl = linker.lookup(d, t).find((x) => x.label === label && asWritten(x, t)); if (cl) return { d, cl }; }
    return undefined;
  };
  const partialHits = (dims: string[], text: string): Hit[] => dims.flatMap((d) => linker.lookupPartial(d, text).map((cl) => ({ d, cl })));
  const codeHits = (dims: string[], text: string): Hit[] => dims.flatMap((d) => linker.lookupCode(d, text).map((cl) => ({ d, cl })));
  /** the column a join ties to this one: the same thing by declaration (a name shared by two unrelated tables says nothing) */
  const tiedBy = (d: string, x: string): boolean => Object.values(ont.joins ?? {}).some((j) => !j.unreviewed && j.on.some((o) => (j.from === dimOf(d).entity && j.to === dimOf(x).entity && o.left === dimOf(d).column && o.right === dimOf(x).column) || (j.to === dimOf(d).entity && j.from === dimOf(x).entity && o.right === dimOf(d).column && o.left === dimOf(x).column)));
  const siblings = (dims: string[]): string[] => linkedAll.filter((x) => !dims.includes(x) && dims.some((d) => tiedBy(d, x)));
  const otherSpellings = (cl: Cluster): string => ([...cl.raws].filter((r) => r !== cl.label).length ? ` (also stored as: ${[...cl.raws].filter((r) => r !== cl.label).slice(0, 6).join(', ')})` : '');
  /** one value, from the hits of an exact (or whole-code) lookup */
  const addExact = (found: Hit[], text: string, start: number, end: number, cueStart?: number): Mention | undefined => {
    // 0.2.12: within one column, the value written as the question writes it ("pre-approved") is the one meant: the others differ in punctuation only
    const typed = asTyped(s.slice(start, end)); const written = (h: Hit): boolean => [h.cl.label, ...h.cl.raws].some((r) => asTyped(r) === typed);
    const hits = found.length < 2 || ownEntry(choices, text) !== undefined ? found : found.filter((h) => written(h) || !found.some((x) => x.d === h.d && written(x)));
    const pick = hits.length === 1 ? hits[0] : hits.find((h) => `${h.d}=${h.cl.label}` === ownEntry(choices, text));
    if (!pick) { out.clarifications.push({ kind: 'value', mention: text, question: `"${text}" matches more than one value. Which do you mean?`, interpretations: hits.map((h) => ({ id: `${h.d}=${h.cl.label}`, label: `${h.cl.label} (${h.d})` })) }); return undefined; }
    const note = `"${text}" -> ${pick.d} = ${pick.cl.label}${otherSpellings(pick.cl)}`; out.interpretation.push(note);
    const def: DefinitionUsed = { id: `${pick.d}=${pick.cl.label}`, kind: 'value', definition: `${pick.d} IN [${[...pick.cl.raws].slice(0, 8).join(', ')}]` }; out.definitions.push(def);
    const m: Mention = { start, end, ...(cueStart !== undefined ? { cueStart } : {}), dim: pick.d, labels: [pick.cl.label], text, def, notes: [note] }; mentions.push(m); return m;
  };
  /** every value of ONE dimension that contains all the words ("304 tube") */
  const addPartial = (part: Hit[], text: string, words: number, start: number, end: number, cueStart?: number): void => {
    const d = part[0]!.d; const labels = [...new Set(part.map((h) => h.cl.label))];
    // 0.2.11: no value IS these words, some only hold them ("approved" in "Not Approved"): the person says which values are meant
    const said = ownEntry(choices, text); const one = part.find((h) => `${h.d}=${h.cl.label}` === said);
    if (one) { addExact([one], text, start, end, cueStart); return; }
    // ("north north": a word said twice is that word, and where the values found ARE it they are not held in part)
    const once = [...new Set(tokenize(text))].join(' '); const whole = once !== text && part.every((h) => [h.cl.label, ...h.cl.raws].some((r) => tokenize(String(r).toLowerCase()).join(' ') === once));
    const plain = !whole && said !== `${d}~${text}` ? onlyReading(linker, d, text) : undefined;
    if (plain !== undefined) (out.reads ??= []).push(`"${original(text)}" read as the stored value "${plain}".`);
    else if (!whole && said !== `${d}~${text}`) {
      const c: Clarification = { kind: 'value', mention: text, question: `No ${dimLabel(ont, d)} is "${text}"; it is only a part of ${labels.length === 1 ? 'a stored value' : 'stored values'}. Which do you mean?`,
        interpretations: [...part.map((h) => ({ id: `${d}=${h.cl.label}`, label: `${h.cl.label} (${d})` })), ...(labels.length > 1 ? [{ id: `${d}~${text}`, label: `any of the ${labels.length} values that hold ${words > 1 ? 'these words' : 'this word'} (${labels.slice(0, 6).join(', ')}${labels.length > 6 ? ', …' : ''})` }] : [])] };
      MUST_ASK.add(c); out.clarifications.push(c);
    }
    const note = `"${text}" -> ${d} in [${labels.slice(0, 6).join(', ')}${labels.length > 6 ? ', …' : ''}] (${labels.length} value${labels.length === 1 ? '' : 's'} containing ${words > 1 ? 'all of these words' : 'this word'}, not an exact match)`; out.interpretation.push(note);
    const def: DefinitionUsed = { id: `${d}~${text}`, kind: 'value', definition: `${d} values containing "${text}": ${labels.slice(0, 8).join(', ')}` }; out.definitions.push(def);
    mentions.push({ start, end, ...(cueStart !== undefined ? { cueStart } : {}), dim: d, labels, text, def, notes: [note] });
  };
  const listValues = (dims: string[]): string => { const all = [...new Set(dims.flatMap((d) => linker.clusters(d).map((c) => c.label)))].sort(); return all.length ? `${all.slice(0, 12).join(', ')}${all.length > 12 ? `, … (${all.length} in all)` : ''}` : '(no values in the data)'; };
  const noSuch = (label: string, value: string, dims: string[]): string => `no such ${label}: "${original(value)}" (no definition or value for it)${dims.length ? `; known ${label} values: ${listValues(dims)}` : ''}`;
  const exactWordAt = new Set<number>();   // token starts that "exactly" points at: whole values only
  for (const [i, t] of allToks.entries()) if ((t.t === 'exactly' || t.t === 'exact') && free(t.start, t.end)) { let j = i + 1; while (allToks[j] && skippable(allToks[j]!.t)) j++; if (allToks[j]) exactWordAt.add(allToks[j]!.start); }
  const cues = cuePhrases(ont, (d) => linker.has(d));

  // 6-pre. (0.2.6) ONE reading or none: a word (or value of several words) of the grammar lists that could be two things gives no figure; each reading is named
  const flagged: Array<{ start: number; end: number; dim: string; yes: boolean; taken?: boolean }> = [];
  const claimed: Array<[number, number]> = held.map((f): [number, number] => [f.start, f.end]);
  {
    const IDIOMS = new Set(['in total', 'in all', 'all in all', 'so far', 'at all', 'of course']);
    const counted = (ont.entities[metric.base]!.synonyms ?? []).find((x) => x.endsWith('s')) ?? humanize(metric.base);
    /** the question with `from..to` taken out and a condition added at the end */
    const ask = (from: number, to: number, tail: string): string => {
      let before = s.slice(0, from).trimEnd(); if (tail) before = before.replace(/(?<![a-z0-9])(?<!(?:number|count) )(?:in|from|for|of|at|on)$/, '').trimEnd();
      let rest = `${before} ${s.slice(to).trimStart()}`.replace(/[?.!]+\s*$/, '').replace(/\s+/g, ' ').trim();
      for (let was = ''; was !== rest;) { was = rest; rest = rest.replace(/\s+(?:(?:have|has|had|did|do|does|can|could|would|will)\s+(?:we|you|i|they)(?:\s+been)?|(?:that|which)\s+(?:are|were|is|was|have been|has been)|(?:have|has) been|are there|were there|(?:that|which) (?:have|has)|are|were|is|was|be|been|not|we|you|they|with|having|in|and|or|all)$/, ''); }
      return `${rest}${tail ? ` ${tail}` : ''}`;
    };
    // "<column> yes" / "<column> no" asks for a yes/no column by name (first: the "yes" is that column's and no other's), a name of several words too ("to do yes")
    for (const [i, t] of allToks.entries()) for (let n = 3; n >= 1; n--) {
      const last = allToks[i + n - 1]; const next = allToks[i + n]; if (!last || !next || !free(t.start, next.end) || (next.t !== 'yes' && next.t !== 'no') || codeTokens.has(next.start)) continue;
      const name = allToks.slice(i, i + n).map((x) => stem(x.t)).join(' ');
      const d = reach.filter((id) => names.get(id)!.some((p) => p.join(' ') === name) && flagLike(id) && (!linker.has(id) || linker.lookup(id, next.t).length > 0 || linker.columnKind(id)?.kind === 'yesno'));
      if (d.length !== 1) continue;
      consume(t.start, next.end); claimed.push([t.start, next.end]); flagged.push({ start: t.start, end: next.end, dim: d[0]!, yes: next.t === 'yes', taken: true }); break;
    }
    const seen = new Set<string>();
    const spans = [...new Set(inValue.values()), ...allToks.filter((t) => !inValue.has(t.start) && (listed(t.t) || (isStored(t.t) && flagsNamed(t.t).length > 0))).map((t) => ({ start: t.start, end: t.end, text: t.t }))].sort((a, b) => a.start - b.start);
    for (const x of spans) {
      if (heldAt.has(x.start)) continue;
      const phrase = inValue.has(x.start); const usedByMetric = metricToks.some((t) => t.start === x.start);
      if (!usedByMetric && (!free(x.start, x.end) || (!phrase && listed(x.text) && !words.content.has(x.start)))) continue;
      const w = x.text; if (!phrase && naming(allToks.findIndex((t) => t.start === x.start))) continue;   // ("status done", "done yes": the column's name)
      // after its cue the word is that column's value and nothing else ("with status done"; "done status")
      const before = view().slice(0, x.start); const after = view().slice(x.end);
      if (cues.some((q) => q.dims.some((d) => valueDims.includes(d)) && (new RegExp(`(?<![a-z0-9])${escRe(q.phrase)}\\s+(?:(?:is|=|:)\\s*)?$`).test(before) || (q.suffix && new RegExp(`^\\s+${escRe(q.phrase)}(?![a-z0-9])`).test(after) && q.dims.some((d) => valueDims.includes(d) && holds(d, w)))))) continue;
      const vals = valueDims.filter((d) => (phrase ? linker.lookup(d, w).length > 0 : codeWritten.has(w) ? linker.lookup(d, w).some((cl) => asWritten(cl, w)) : holds(d, w)));
      const unlisted = phrase ? [] : (linker.holders(w) ?? []).filter((d) => reach.includes(d));
      const flags = phrase ? reach.filter((d) => names.get(d)!.some((p) => p.join(' ') === tokenize(w).map(stem).join(' ')) && flagLike(d)) : flagsNamed(w).filter((d) => reach.includes(d) && linker.columnKind(d)?.kind !== 'unreadable');
      // a value that starts with a negation ("not done"): also the negation of the shorter value, or of a yes/no column
      const rest = phrase && NEGATORS.has(tokenize(w)[0] ?? '') ? tokenize(w).slice(1).join(' ') : '';
      const notValues = rest ? valueDims.flatMap((d) => linker.lookup(d, rest).map((cl) => ({ d, cl }))) : [];
      const notFlags = rest ? reach.filter((d) => names.get(d)!.some((p) => p.join(' ') === rest.split(' ').map(stem).join(' ')) && flagLike(d)) : [];
      const stored = vals.length > 0 || unlisted.length > 0; if (!stored && !flags.length) continue;
      // another column of this name, or a definition called by exactly this word
      const others = !stored || phrase ? [] : namedBy(w).filter((d) => reach.includes(d) && !flags.includes(d) && !vals.includes(d) && !unlisted.includes(d));
      const definition = usedByMetric && definitionsNamed(w).includes(metricId);
      if (usedByMetric && !definition) continue;
      const grammatical = !usedByMetric && (words.both.has(x.start) || alsoGrammar.has(x.start) || (phrase && IDIOMS.has(w)));
      const two = (stored && (flags.length > 0 || others.length > 0 || grammatical || definition || notValues.length > 0 || notFlags.length > 0)) || (flags.length > 0 && (grammatical || definition)) || flags.length > 1;
      if (!two) { if (!stored && flags.length === 1) flagged.push({ start: x.start, end: x.end, dim: flags[0]!, yes: true }); continue; }
      // the question for each reading: "not <w>" keeps its negation
      let from = x.start; let negated = false;
      { let i = allToks.findIndex((t) => t.start === x.start) - 1; while (i >= 0 && ['been', 'being', 'be', 'yet', 'even', 'ever'].includes(allToks[i]!.t)) i--; if (i >= 0 && NEGATORS.has(allToks[i]!.t)) { negated = true; from = allToks[i]!.start; } }
      if (excluded(x.start)) negated = true;
      // the negation that reaches these words past "the" or "in": a chosen reading stands inside it too
      if (!negated && reached.has(x.start)) { negated = true; from = allToks[reached.get(x.start)!]!.start; }
      const valueRead = [...vals.map((d) => ({ d, label: linker.lookup(d, w)[0]?.label ?? linker.lookup(d, w.slice(0, -1))[0]?.label ?? w })), ...unlisted.map((d) => ({ d, label: w }))];
      const readings = [
        ...valueRead.map((v) => ({ id: `${v.d}=${v.label}`, label: `the value "${v.label}" of ${v.d}; ask: ${ask(from, x.end, `${negated ? 'without' : 'with'} ${dimLabel(ont, v.d)} ${v.label}`)}`, definition: `${dimOf(v.d).entity}.${dimOf(v.d).column}` })),
        ...flags.map((d) => ({ id: `${d}=yes`, label: `the yes/no column ${d}; ask: ${ask(from, x.end, `with ${humanize(dimOf(d).column)} ${negated ? 'no' : 'yes'}`)}`, definition: `${dimOf(d).entity}.${dimOf(d).column}` })),
        ...notValues.map((v) => ({ id: `not:${v.d}=${v.cl.label}`, label: `not the value "${v.cl.label}" of ${v.d}; ask: ${ask(from, x.end, `without ${dimLabel(ont, v.d)} ${v.cl.label}`)}`, definition: `${dimOf(v.d).entity}.${dimOf(v.d).column}` })),
        ...notFlags.map((d) => ({ id: `${d}=no`, label: `the yes/no column ${d}, its "no" rows; ask: ${ask(from, x.end, `with ${humanize(dimOf(d).column)} no`)}`, definition: `${dimOf(d).entity}.${dimOf(d).column}` })),
        ...others.map((d) => ({ id: d, label: `the column ${d}, which is no condition by itself; to group by it, ask: ${ask(from, x.end, `by ${w}`)}`, definition: `${dimOf(d).entity}.${dimOf(d).column}` })),
        ...(definition ? [{ id: `metric:${metricId}`, label: `the definition "${w}" (${metricId}); answer with choices`, definition: metricText(ont, metricId) }] : []),
        ...(grammatical ? [{ id: 'grammar', label: `no condition: "${w}" is only part of the sentence; ask: ${ask(x.start, x.end, '') || `how many ${counted}`}`, definition: undefined }] : []),
      ];
      const pick = readings.find((r) => r.id === ownEntry(choices, w));
      if (pick) {
        // (0.2.6) a choice takes its words: nothing else reads them again; a negation before them belongs to the chosen reading
        const taken = (): void => { consume(negated ? from : x.start, x.end); claimed.push([negated ? from : x.start, x.end]); for (const t of allToks) if (t.start >= x.start && t.end <= x.end) pinned.add(t.start); };
        if (pick.id === 'grammar' || pick.id.startsWith('metric:')) { for (const t of allToks) if (t.start >= x.start && t.end <= x.end) words.content.delete(t.start); consume(x.start, x.end); if (LIMITERS.has(w)) claimed.push([x.start, x.end]); out.interpretation.push(`"${w}" read as ${pick.id === 'grammar' ? 'grammar' : 'the definition'} (your choice)`); continue; }
        if (flags.some((d) => `${d}=yes` === pick.id)) { taken(); flagged.push({ start: negated ? from : x.start, end: x.end, dim: pick.id.slice(0, -4), yes: !negated, taken: true }); continue; }
        if (notFlags.some((d) => `${d}=no` === pick.id)) { taken(); flagged.push({ start: x.start, end: x.end, dim: pick.id.slice(0, -3), yes: false, taken: true }); continue; }
        const not = notValues.find((r) => `not:${r.d}=${r.cl.label}` === pick.id);
        if (not) { taken(); const m = addExact([not], rest, x.start, x.end); if (m) { m.negated = true; m.from = x.start; } continue; }
        const v = valueRead.find((r) => `${r.d}=${r.label}` === pick.id);
        if (v) { const cl = linker.lookup(v.d, v.label)[0]; if (cl) { taken(); const m = addExact([{ d: v.d, cl }], w, x.start, x.end); if (m && negated) { m.negated = true; m.from = from; } } continue; }
        consume(x.start, x.end); addGroup(pick.id, w); continue;
      }
      consume(x.start, x.end); if (seen.has(w)) continue; seen.add(w);
      out.clarifications.push({ kind: 'value', mention: w, question: `"${w}" can be read in more than one way here. Which do you mean?`, interpretations: readings.map((r) => ({ id: r.id, label: r.label, ...(r.definition ? { definition: r.definition } : {}) })) });
    }
  }

  // 6a0. (0.2.11) stored values that hold a symbol: the value as it is written
  for (const l of literalAt) {
    const inside = allToks.filter((t) => t.start >= l.start && t.end <= l.end); if (!inside.length) continue;
    const cue = cues.map((q) => ({ q, m: new RegExp(`(?<![a-z0-9])${escRe(q.phrase)}\\s+(?:(?:is|=|:)\\s*)?$`).exec(s.slice(0, l.start)) })).find((x) => x.m && l.hits.some((h) => x.q.dims.includes(h.d)));
    const own = prefer(cue ? l.hits.filter((h) => cue.q.dims.includes(h.d)) : l.hits, (h) => h.d);
    // the value's symbol can stand before its first letter or digit ("<5"): the condition starts at that character, where a negation or a list looks for it
    const hits = byTrust(own.filter((h) => valueDims.includes(h.d)).length ? own.filter((h) => valueDims.includes(h.d)) : own, l.text);
    if (cue) consume(cue.m!.index, l.start);
    addExact(hits, l.text.toLowerCase(), inside[0]!.start, l.end, cue ? cue.m!.index : undefined);
  }

  // 6a. codes: whole or not at all
  const codeDimsUsed: string[] = [];
  const codeDims = valueDims.length ? valueDims : [];
  for (const c of codes) {
    const before = s.slice(0, c.start);
    const cue = cues.map((q) => ({ q, m: new RegExp(`(?<![a-z0-9])${escRe(q.phrase)}\\s+(?:(?:is|=|:)\\s*)?$`).exec(before) })).find((x) => x.m && x.q.dims.some((d) => valueDims.includes(d)));
    const dims = cue ? cue.q.dims.filter((d) => valueDims.includes(d)) : codeDims;
    const start = cue ? cue.m!.index : c.start;
    const hits = byTrust(prefer(codeHits(dims, c.text), (h) => h.d), c.text);
    if (hits.length) { if (cue) consume(start, c.start); const m = addExact(hits, c.text, c.start, c.end, cue ? start : undefined); if (m) codeDimsUsed.push(m.dim); continue; }
    // the code exists in the same column of another table: filter the reachable one, the figure is then 0
    const side = codeHits(siblings(dims), c.text);
    const target = side.length ? dims.find((d) => siblings([side[0]!.d]).includes(d)) : undefined;
    if (target) { if (cue) consume(start, c.start); out.interpretation.push(`"${c.text}" is a value of ${side[0]!.d}; ${target} has no row with it`); addExact([{ d: target, cl: side[0]!.cl }], c.text, c.start, c.end, cue ? start : undefined); continue; }
    const codeLike = dims.filter((d) => linker.clusters(d).some((x) => [...x.raws].some((r) => findCodes(r.toLowerCase()).length)));
    const near = codeLike.filter((d) => linker.clusters(d).some((x) => codeKey(x.label).split(' ')[0] === codeKey(c.text).split(' ')[0]));
    const named = cue ? dims : near.length ? near : codeLike;
    const label = cue ? dimLabel(ont, dims[0]!) : named.length ? [...new Set(named.map((d) => dimLabel(ont, d)))].join(' or ') : 'value';
    const elsewhere = codeHits(linkedAll.filter((d) => !valueDims.includes(d)), c.text)[0];
    problem('value', elsewhere && !cue ? `"${original(c.text)}" is a value of ${elsewhere.d}, which metric ${metricId} does not reach` : `no such ${label}: "${original(c.text)}" (a code matches a stored value whole, never in part${named.length ? '' : '; no value-linked definition holds it'})`, start, c.end);
  }

  // 6b. values next to a cue ("approved by X", "in the X department"): looked up in the dimensions the cue names
  const entityWordsAll = new Set(Object.keys(ont.entities).flatMap((e) => entityWordsOf(ont, e)));
  const dimWordsAll = new Set(Object.keys(ont.dimensions).flatMap((id) => contentTokens(dimWords(ont, id).join(' '))));
  const gap = /^[\s\-/,&()'’.]*$/;
  const wordOfValue = (t: Tok): boolean => !stopped(t) && !filled(t) && !NEGATORS.has(t.t) && !entityWordsAll.has(stem(t.t)) && !dimWordsAll.has(stem(t.t));
  // a run can name a value when its nearest word could be part of one, and it is not made of words like "other" / "anyone" alone ("Nobody Atall" is a name)
  const nonValue = (t: Tok): boolean => NOT_VALUE.has(t.t) && !words.content.has(t.start);   // (a small word standing as a value is judged as one)
  const plausible = (run: Tok[]): boolean => !!run[0] && wordOfValue(run[0]) && run.some((t) => wordOfValue(t) && !nonValue(t));
  const inner = new Set(['and', 'of']);
  if (linkedAll.length) for (const cue of cues) for (const m of s.matchAll(new RegExp(`(?<![a-z0-9])${escRe(cue.phrase)}(?![a-z0-9])`, 'g'))) {
    const cStart = m.index!; const cEnd = cStart + cue.phrase.length;
    if (claimed.some(([a, b]) => cStart < b && cEnd > a) || groupSpans.some(([a, b]) => cStart < b && cEnd > a)) continue;
    const here = prefer(cue.dims.filter((d) => valueDims.includes(d)), (x) => x); const dims = here.length ? here : cue.dims;
    // the words after the cue, and the words before it
    const lead = /^\s*(?:(?:is|=|:|equals|equal to)\s+|[=:]\s*)?(?:the\s+)?/.exec(s.slice(cEnd))![0].length;
    let ai = allToks.findIndex((t) => t.start >= cEnd + lead);
    if (ai >= 0 && (allToks[ai]!.t === 'a' || allToks[ai]!.t === 'an')) { const nx = allToks[ai + 1]; if (nx && !stopped(nx) && free(nx.start, nx.end)) ai++; }
    const after: Tok[] = [];
    if (ai >= 0) for (let k = ai; k < allToks.length && after.length < 6; k++) {
      const t = allToks[k]!; const prev = after[after.length - 1];
      if (!free(t.start, t.end) || (NEGATORS.has(t.t) && !codeTokens.has(t.start) && !(!prev && negativeValueAt.has(t.start))) || !gap.test(s.slice(prev ? prev.end : k === ai ? t.start : cEnd, t.start))) break;
      if (stopped(t) && !inner.has(t.t) && !(!prev && t.t.length === 1)) break;
      after.push(t);
    }
    const back: Tok[] = [];
    if (cue.suffix) for (let k = allToks.length - 1; k >= 0 && back.length < 6; k--) {
      const t = allToks[k]!; if (t.end > cStart) continue; const next = back[0];
      if (!free(t.start, t.end) || NEGATORS.has(t.t) || !gap.test(s.slice(t.end, next ? next.start : cStart))) break;
      if (stopped(t) && !inner.has(t.t)) break;
      back.unshift(t);
    }
    // "done AT orders": a code after the name of a yes/no column is not that column's value
    if (after[0] && codeTokens.has(after[0].start) && here.length && here.every((d) => linker.columnKind(d)?.kind === 'yesno') && !exactHits(here, after[0].t).length) after.length = 0;
    const text = (ws: Tok[]): string => ws.map((w) => w.t).join(' ');
    const ends = (ws: Tok[]): boolean => !stopped(ws[ws.length - 1]!) || ws.length === 1;
    type Win = { toks: Tok[]; from: number; to: number; side: 'after' | 'before' };
    const wins: Win[] = [];
    for (let n = after.length; n >= 1; n--) { const w = after.slice(0, n); if (ends(w)) wins.push({ toks: w, from: cStart, to: w[n - 1]!.end, side: 'after' }); }
    for (let n = back.length; n >= 1; n--) { const w = back.slice(back.length - n); if (!stopped(w[0]!)) wins.push({ toks: w, from: w[0]!.start, to: cEnd, side: 'before' }); }
    if (!wins.length) continue;
    const take = (w: Win): void => { consume(w.from, w.to); claimed.push([w.from, w.to]); };
    const at = (w: Win): { start: number; cueStart?: number } => (w.side === 'after' ? { start: w.toks[0]!.start, cueStart: cStart } : { start: w.from });
    let done = false;
    if (here.length) {
      // 1. a whole value
      for (const w of wins) {
        const hits = byTrust(prefer(exactHits(here, text(w.toks)), (h) => h.d), text(w.toks)); if (!hits.length) continue;
        take(w); const p = at(w); const first = addExact(hits, text(w.toks), p.start, w.to, p.cueStart); done = true;
        // "approved by A or B"
        if (first && w.side === 'after') for (let end = w.to; ;) {
          const link = /^\s*(?:,\s*)?(?:(?:or|and|nor)\s+|,\s*)(?:the\s+)?/.exec(s.slice(end)); if (!link) break;
          const from = end + link[0].length; const rest = allToks.filter((t) => t.start >= from && free(t.start, t.end)).slice(0, 4);
          let found = false;
          for (let n = rest.length; n >= 1 && !found; n--) {
            const r = rest.slice(0, n); if (r[0]!.start !== from || r.some((t, i) => i > 0 && !gap.test(s.slice(r[i - 1]!.end, t.start)))) continue;
            const own = linker.lookup(first.dim, text(r)); const more = own.length ? own : exactHits(siblings([first.dim]), text(r)).map((h) => h.cl).slice(0, 1); if (more.length !== 1) continue;
            first.labels.push(more[0]!.label); end = r[n - 1]!.end; first.end = end; consume(from, end); claimed.push([from, end]); const note = `"${text(r)}" -> ${first.dim} = ${more[0]!.label}${own.length ? otherSpellings(more[0]!) : ' (no row here has it)'}`; out.interpretation.push(note); first.notes.push(note); found = true;
          }
          if (!found) break;
        }
        break;
      }
      // 2. every value containing the words
      if (!done) for (const w of wins) {
        if (exactWordAt.has(w.toks[0]!.start) || w.toks.every((t) => listed(t.t) || stopped(t) || filled(t) || entityWordsAll.has(stem(t.t)) || dimWordsAll.has(stem(t.t)))) continue;
        const part = byTrust(prefer(partialHits(here, text(w.toks)), (h) => h.d), text(w.toks)); if (!part.length || new Set(part.map((h) => h.d)).size !== 1) continue;
        take(w); const p = at(w); addPartial(part, text(w.toks), w.toks.length, p.start, w.to, p.cueStart); done = true; break;
      }
      // 3. the value exists in the same column of another table: nothing here has it (the figure is 0, which is right)
      if (!done) for (const w of wins) {
        const side = exactHits(siblings(here), text(w.toks)); if (!side.length) continue;
        const target = here.find((d) => siblings([side[0]!.d]).includes(d)); if (!target) continue;
        take(w); const p = at(w); out.interpretation.push(`"${text(w.toks)}" is a value of ${side[0]!.d}; ${target} has no row with it`); addExact([{ d: target, cl: side[0]!.cl }], text(w.toks), p.start, w.to, p.cueStart); done = true; break;
      }
    }
    if (done) continue;
    // 4. a value was named that does not exist: say so. (A word that other definitions hold as a value is left to the general linker.)
    const run = plausible(after) ? after : plausible([...back].reverse()) ? back : undefined; if (!run) continue;
    let value: Tok[];
    if (run === after) { const stop = run.findIndex((t, i) => i > 0 && stopped(t)); value = stop < 0 ? run : run.slice(0, stop); }
    else { let i = run.length - 1; while (i > 0 && wordOfValue(run[i - 1]!)) i--; value = run.slice(i); }
    if (!value.some((t) => !nonValue(t))) continue;
    const known = exactHits(linkedAll, text(value));
    if (!here.length) {
      if (known.some((h) => dims.includes(h.d))) problem('value', `"${text(value)}" is a value of ${known[0]!.d}, which metric ${metricId} does not reach`, run === after ? cStart : value[0]!.start, run === after ? value[value.length - 1]!.end : cEnd);
      continue;
    }
    if (known.some((h) => valueDims.includes(h.d) && !here.includes(h.d)) && cue.phrase === 'name') continue;
    const from = run === after ? cStart : value[0]!.start; const to = run === after ? value[value.length - 1]!.end : cEnd;
    problem('value', noSuch(dimLabel(ont, here[0]!), text(value), here), from, to); claimed.push([from, to]);
  }

  for (const m of mentions) m.cued = true;   // everything found so far stood beside a cue (or is a code)
  // 6c. every other value (longest n-gram first)
  if (valueDims.length) {
    const toks = tokOffsets(view()); const taken = new Array<boolean>(toks.length).fill(false);
    for (let n = 4; n >= 1; n--) for (let i = 0; i + n <= toks.length; i++) {
      if (taken.slice(i, i + n).some(Boolean)) continue;
      const win = toks.slice(i, i + n);
      // one word read as grammar is never a value; several small words are one only when a value is spelled exactly so ("to do")
      if (n === 1 && words.grammar.has(win[0]!.start)) continue;
      if (win.every(stopped) && !(n > 1 && words.content.has(win[n - 1]!.start) && exactHits(valueDims, win.map((w) => w.t).join(' ')).length)) continue;
      if (win.every((w) => (NEGATORS.has(w.t) && !codeTokens.has(w.start)) || w.t === 't')) continue;
      if (win.some((w) => w.t === 'other' && allToks[allToks.findIndex((x) => x.start === w.start) + 1]?.t === 'than')) continue;   // ("other than" is a negation, whatever a column holds)
      if (win.some((w, k) => k > 0 && /\S/.test(s.slice(win[k - 1]!.end, w.start).replace(/[\s\-/,]/g, '')))) continue;
      const text = win.map((w) => w.t).join(' ');
      const said = chosenValue(valueDims, text);
      const hits = said ? [said] : byTrust(prefer(exactHits(valueDims, text), (h) => h.d), text);
      if (hits.length) { for (let k = i; k < i + n; k++) taken[k] = true; consume(win[0]!.start, win[n - 1]!.end); addExact(hits, text, win[0]!.start, win[n - 1]!.end); continue; }
      // no spelling EQUALS the words: values that CONTAIN all of them ("304 tube" -> every stock item with 304 and tube in it) — one IN filter when they sit in one dimension
      if (exactWordAt.has(win[0]!.start) || win.some((w) => NEGATORS.has(w.t)) || !win.some(wordOfValue) || win.every((w) => listed(w.t))) continue;
      const part = byTrust(prefer(partialHits(valueDims, text), (h) => h.d), text); if (!part.length) continue;
      for (let k = i; k < i + n; k++) taken[k] = true; consume(win[0]!.start, win[n - 1]!.end);
      if (new Set(part.map((h) => h.d)).size === 1) addPartial(part, text, win.length, win[0]!.start, win[n - 1]!.end);
      else { const before = out.clarifications.length; addExact(part, text, win[0]!.start, win[n - 1]!.end); for (const c of out.clarifications.slice(before)) MUST_ASK.add(c); }   // (parts of values in two columns: never taken)
    }
  }
  for (const t of allToks) if ((t.t === 'exactly' || t.t === 'exact') && free(t.start, t.end)) { let j = allToks.indexOf(t) + 1; while (allToks[j] && skippable(allToks[j]!.t)) j++; if (allToks[j] && (mentions.some((m) => m.start === allToks[j]!.start) || cons.some((c) => c.start <= allToks[j]!.start && c.end > allToks[j]!.start))) consume(t.start, t.end); }

  // 6d. negation and presence: "no X" / "with X" are read from what the column behind X IS; "not <value>" is every other value. Anything else is reported, never ignored
  const columnFilters: SemanticFilter[] = []; const columnAt: number[] = []; const columnSpans: Array<{ start: number; end: number }> = [];
  {
    // X as a whole phrase that names a dimension itself, from token k on ("a", "the" may stand inside)
    const open = (t: Tok): boolean => !pinned.has(t.start) && (free(t.start, t.end) || mentions.some((m) => !m.negated && t.start >= m.start && t.end <= m.end));   // (not used by the metric, a time or a number)
    const seq = (at: number, words: string[]): number => { let k = at; let end = -1; for (const w of words) { while (allToks[k] && end >= 0 && ['a', 'an', 'the'].includes(allToks[k]!.t)) k++; const t = allToks[k]; if (!t || !open(t) || stem(t.t) !== w) return -1; end = t.end; k++; } return end; };
    // the values read inside the name of a dimension were not values
    const drop = (start: number, end: number): void => { for (const m of mentions.filter((x) => x.start >= start && x.end <= end)) { mentions.splice(mentions.indexOf(m), 1); for (const n of m.notes) { const at = out.interpretation.indexOf(n); if (at >= 0) out.interpretation.splice(at, 1); } const d = out.definitions.indexOf(m.def); if (d >= 0) out.definitions.splice(d, 1); } };
    const valueBeyond = (start: number, end: number): boolean => mentions.some((m) => (m.start === start || m.cueStart === start) && m.end > end);
    /** does the question say that this value is the linked thing's? Its NAME ("Sales documents", "not in Sales"), "active departments", "departments that are active", "department status closed" */
    const namesLinked = (m: Mention, E: string, own: string[]): boolean => {
      const d = dimOf(m.dim); const cued = m.cueStart !== undefined && m.cueStart < m.start;
      // words right before it that only the counted table's column has ("with name Harbor") say whose value was meant
      const before = s.slice(0, m.start).trimEnd(); const ends = (x: string): number => Math.max(0, ...dimWords(ont, x).filter((w) => new RegExp(`(?<![a-z0-9])${escRe(w)}$`).test(before)).map((w) => w.length));
      if (Math.max(0, ...own.map(ends)) > ends(m.dim)) return false;
      // the linked thing called by its own name is that thing (unless a word such as "name" points at a column both have)
      if (!cued && (/(^|_)(name|title|label)$/i.test(d.column) || d.column === d.entity)) return true;
      // a cue only the linked column has ("department status closed")
      if (cued) { const cue = s.slice(m.cueStart, m.start); const longest = (x: string): number => Math.max(0, ...dimWords(ont, x).filter((w) => new RegExp(`(?<![a-z0-9])${escRe(w)}(?![a-z0-9])`).test(cue)).map((w) => w.length)); if (longest(m.dim) > Math.max(0, ...own.map(longest))) return true; }
      const nounHere = (t: Tok): string | undefined => nouns.find((n) => t.start >= n.start && t.end <= n.end)?.entity;
      const inValue = (t: Tok): boolean => mentions.some((x) => t.start >= x.start && t.end <= x.end);
      // the noun it stands before: "active departments", "active or closed departments", "active status departments"; another noun there is what it describes
      const words = new Set(dimWords(ont, m.dim).flatMap((w) => tokenize(w)));
      let described = false;
      for (const t of allToks.filter((x) => x.start >= m.end)) { const noun = nounHere(t); if (noun) { if (noun === E) return true; described = true; break; } if (!(inValue(t) || words.has(t.t) || ['and', 'or', 'nor', 'not', 'the', 'a', 'an'].includes(t.t))) break; }
      // the noun before it: "departments that are active", "in departments with status active". A value of ANOTHER column in between ("in depot Harbor that are active") leaves it open
      if (!described) {
        const listed = (t: Tok): boolean => mentions.some((x) => x.dim === m.dim && t.start >= x.start && t.end <= x.end);
        for (const t of allToks.filter((x) => x.end <= (m.from ?? m.cueStart ?? m.start)).reverse()) { const noun = nounHere(t); if (noun) { if (noun === E) return true; break; } if (!(listed(t) || words.has(t.t) || ['that', 'which', 'are', 'is', 'with', 'whose', 'having', 'the', 'a', 'an', 'not', 'and', 'or', 'currently', 'now', 'still', 'also'].includes(t.t))) break; }
      }
      // a CODE of the linked thing after a word of place names that thing: "for LIB-001"
      return /(^|_)code$/i.test(d.column) && /(?<![a-z0-9])(?:in|from|at|of|for)\s+(?:(?:the|a|an)\s+)?$/.test(s.slice(0, m.start));
    };
    const nounAt = (k: number): { dims: string[]; end: number; link?: string } | undefined => {
      let end = -1; const dims: string[] = [];
      for (const d of reach) for (const p of namePhrases(ont, d)) { const e = seq(k, p); if (e < 0) continue; if (e > end) { end = e; dims.length = 0; } if (e === end && !dims.includes(d)) dims.push(d); }
      // the name of a table the counted one links to: "no supplier" is a missing link
      for (const [jn, j] of Object.entries(ont.joins ?? {})) if (j.from === metric.base) for (const p of entityPhrases) if (p.id === j.to) { const e = seq(k, p.words); if (e >= 0 && e >= end) return { dims: [], end: e, link: jn }; }
      return end < 0 ? undefined : { dims, end };
    };
    const where = (d: string): string => `${dimOf(d).entity}.${dimOf(d).column}`;
    const cannot = (dim: string, why: string): string => `cannot tell what "no ${dimLabel(ont, dim)}" / "with ${dimLabel(ont, dim)}" means: ${why}. It takes a yes/no column (only 0/1, true/false, yes/no, y/n or t/f), or a text or date column that can be empty; or ask with a value`;
    /** read "no X" (positive false) or "with X" (positive true) for a named dimension: 'done' = honoured or asked back, 'no' = this wording cannot be read this way, else why not */
    const apply = (noun: { dims: string[]; end: number; link?: string }, start: number, positive: boolean, absent: boolean, said: string, from: number = start): 'done' | 'no' | { why: string } => {
      if (noun.link) {
        if (!positive && !absent) return 'no';
        const to = ont.joins![noun.link]!.to; columnFilters.push({ dimension: '', op: positive ? 'linked' : 'unlinked', value: null, join: noun.link }); columnAt.push(start); columnSpans.push({ start: from, end: noun.end });
        out.interpretation.push(`"${said}" -> ${positive ? `it has a ${to}` : `it has no ${to} (no link, or a link that leads nowhere)`}`); out.definitions.push({ id: noun.link, kind: 'join', definition: `${ont.joins![noun.link]!.from} -> ${to}` }); return 'done';
      }
      const own = noun.dims.filter((d) => dimOf(d).entity === metric.base); const pool = prefer(own.length ? own : noun.dims, (x) => x);
      const columns = [...new Set(pool.map(where))]; const words = s.slice(start, noun.end);
      const dim = columns.length === 1 ? pool[0]! : pool.find((d) => d === ownEntry(choices, words));
      const kinds = (dim ? [dim] : pool).map((d) => ({ d, k: linker.columnKind(d) }));
      const unread = kinds.filter((x) => !x.k); if (unread.length) { for (const x of unread) need.add(x.d); return { why: cannot(pool[0]!, 'the column has not been read') }; }
      const yesno = kinds.every((x) => x.k!.kind === 'yesno');
      // "not X" says something only about a yes/no column; "no X" about an empty one too
      if (!positive && !absent && !yesno) return 'no';
      if (!dim) { out.clarifications.push({ kind: 'dimension', mention: words, question: `"${said}" could be about more than one column. Which one?`, interpretations: pool.map((d) => ({ id: d, label: d })) }); return 'done'; }
      const k = linker.columnKind(dim)!;
      const add = (filter: SemanticFilter, reading: string): 'done' => { columnFilters.push(filter); columnAt.push(start); columnSpans.push({ start: from, end: noun.end }); out.interpretation.push(`"${said}" -> ${dim} ${reading}`); out.definitions.push({ id: dim, kind: 'dimension', definition: where(dim) }); return 'done'; };
      if (k.kind === 'unreadable') return { why: cannot(dim, `the source did not answer the check of ${where(dim)} (${k.why})`) };
      if (k.kind === 'yesno') {
        const one = (vs: unknown[]): SemanticFilter => ({ dimension: dim, op: vs.length === 1 ? 'eq' : 'in', value: vs.length === 1 ? vs[0] : vs });
        const how = '(yes/no column, read from the data';
        if (positive) return add(one(k.yes), `is true ${how})`);
        // only "yes" and nothing are stored: nothing is how this column says no
        if (!k.noStored && k.hasBlank) return add({ dimension: dim, op: 'neq', value: k.yes.length === 1 ? k.yes[0] : k.yes }, `is false ${how}: only "yes" and empty are stored, so empty counts as no)`);
        return add(one(k.no), `is false ${how}${k.hasBlank ? '; rows with no value are not counted' : ''})`);
      }
      if (k.expected) return { why: cannot(dim, `${where(dim)} is ${k.expected} a yes/no column but holds ${k.hasValues ? 'other values' : 'no value'}`) };
      if (k.mixed) return { why: cannot(dim, `${where(dim)} holds yes/no words beside other values`) };
      if (k.doubt !== undefined) return { why: cannot(dim, `${where(dim)} holds only "${k.doubt}", and one value does not say whether it is a yes/no column (declare both values in the definitions)`) };
      // an "empty" reading is only certain on the thing counted: a row whose joined row is missing is dropped by the join
      if (!positive && dimOf(dim).entity !== metric.base) return { why: cannot(dim, `${where(dim)} belongs to a joined table, where a missing row is not counted at all`) };
      // "with a discount": the rows where the number is above 0, which is what having one means
      if (positive && dimOf(dim).type === 'number') return k.negative ? { why: cannot(dim, `${where(dim)} holds numbers below 0, so "with" does not say which rows`) } : add({ dimension: dim, op: 'gt', value: 0 }, 'is greater than 0');
      if (dimOf(dim).type === 'number' && !(k.hasBlank && !k.hasZero)) return { why: cannot(dim, `${where(dim)} holds numbers${k.hasZero ? ', and 0 may mean none as well as an empty value' : ' and is never empty'}`) };
      return add({ dimension: dim, op: positive ? 'present' : 'empty', value: null }, positive ? 'is not empty' : 'is empty');
    };
    const unread = (why: string, a: number, b: number): void => problem('negation', why, a, b);

    // "<X> not set", "<X> is empty", "<X> missing"
    for (let k = 0; k < allToks.length; k++) {
      if (!open(allToks[k]!)) continue;
      const noun = nounAt(k); if (!noun || valueBeyond(allToks[k]!.start, noun.end)) continue;
      const tail = /^\s*(?:(?:is|are)\s+)?(?:(?:still\s+)?(?:not\s+(?:set|filled(?:\s+in)?|given|recorded)|empty|blank|unset|missing)(?!\s+(?:a|an|the)\b))(?![a-z0-9])/.exec(view().slice(noun.end)); if (!tail) continue;
      // "without a scan missing" is not this form, and "X missing Y" says Y is missing
      const after = tokOffsets(view().slice(noun.end + tail[0].length))[0]; if (/missing$/.test(tail[0]) && after && !STOP.has(after.t) && !FILLER.has(after.t)) continue;
      const start = allToks[k]!.start; const end = noun.end + tail[0].length;
      const r = apply(noun, start, false, true, s.slice(start, end)); drop(start, end);
      if (r === 'done') consume(start, end); else unread(r === 'no' ? 'this wording is not supported' : r.why, start, end);
    }

    /** "not in A or B": the other values of the same dimension that the list goes on with */
    const goesOn = (m: Mention, from: number): void => { for (let end = m.end; ;) { const nx = mentions.find((x) => !x.negated && !required(x.start) && x.dim === m.dim && x.start >= end && /^\s*(?:,\s*)?(?:(?:or|nor)\s+(?:in\s+)?(?:(?:the|a|an)\s+)?|(?:and\s+|,\s*)(?:the\s+)?)$/.test(s.slice(end, x.start)) && x.cueStart === undefined); if (!nx) break; nx.negated = true; nx.from = from; consume(end, nx.start); end = nx.end; } };
    // (0.2.7) a word read by a choice keeps the negation before it: the list after it goes on as it does without a choice
    for (const m of mentions) if (m.negated && m.from !== undefined && pinned.has(m.start)) goesOn(m, m.from);
    const toks = tokOffsets(view()); const negs = negationsIn(s, toks);
    for (const [a, b] of negs) {
      const first = toks[a]!; const last = toks[b]!; if (!free(first.start, last.end)) continue;
      const word = s.slice(first.start, last.end);
      let k = allToks.findIndex((t) => t.start >= last.end); let had = false; let handled = false; let why = '';
      for (; k >= 0 && k < allToks.length; k++) {
        const t = allToks[k]!;
        const m = mentions.find((x) => !x.negated && (x.start === t.start || x.cueStart === t.start));
        // the words after the negation name a dimension itself: that reading comes first (a value only when it goes further: "not approved by X")
        const noun = nounAt(k);
        if (noun && !valueBeyond(t.start, noun.end)) {
          const absent = ['no', 'without', 'nor', 'missing', 'lacking'].includes(first.t) || had;
          const r = apply(noun, t.start, false, absent, `${word} ${s.slice(t.start, noun.end)}`, first.start);
          if (r === 'done') { consume(t.start, noun.end); drop(t.start, noun.end); handled = true; break; }
          if (r !== 'no') { why = r.why; drop(t.start, noun.end); consume(t.start, noun.end); lose(t.start, noun.end); break; }
        }
        if (m) {
          m.negated = true; m.from = first.start; handled = true;
          goesOn(m, first.start);
          break;
        }
        if (t.t === 'have' || t.t === 'has') had = true;
        if (NEGATORS.has(t.t) || !free(t.start, t.end) || !skips(t)) break;
      }
      if (handled) { consume(first.start, last.end); continue; }
      const next = why ? undefined : k >= 0 ? allToks[k] : undefined;
      problem('negation', why || `the negation "${word}" is not supported here${next ? ` (before "${next.t}")` : ''}: it can be honoured before a value, a yes/no definition, or as "no <definition>"; a definition can also carry the negative phrase itself`, first.start, last.end);
      if (next) loose.push({ start: next.start, word: next.t });
    }

    // (0.2.6) every item of the list is excluded, whatever column it is of
    for (const l of negLists) if (l.all) {
      const from = allToks[l.neg]!.start;
      claimed.push([from, allToks[l.items[l.items.length - 1]![1] - 1]!.end]);   // (the negation and the words that join the list are honoured)
      // … and the words that only wrap an item after an excluding word ("those from X", "the ones in X", "the X ones")
      if (l.excluding) for (let k = l.neg + 1; k <= l.items[l.items.length - 1]![1]; k++) { const t = allToks[k]; if (t && ['one', 'ones', 'those', 'these', 'also'].includes(t.t) && free(t.start, t.end) && !l.items.some(([x, y]) => k >= x && k < y)) consume(t.start, t.end); }
      for (const [i, [x, y]] of l.items.entries()) {
        const start = allToks[x]!.start; const end = allToks[y - 1]!.end;
        if (i > 0) { const before = allToks[l.items[i - 1]![1] - 1]!.end; for (const t of allToks) if (t.start >= before && t.end <= start && (t.t === 'and' || t.t === 'or' || t.t === 'nor')) consume(t.start, t.end); }
        const here = mentions.filter((m) => m.start < end && start < m.end);
        if (here.length) { for (const m of here) { m.negated = true; m.from = from; } consume(from, allToks[l.neg]!.end); continue; }
        const flag = flagged.find((f) => f.start < end && start < f.end); if (flag) { flag.yes = false; continue; }
        if (columnSpans.some((c) => c.start < end && start < c.end)) continue;
        if (out.clarifications.length) continue;
        const noun = nounAt(x); const r = noun && free(start, end) ? apply(noun, start, false, false, `${s.slice(from, allToks[l.neg]!.end)} ${s.slice(start, noun.end)}`, from) : 'no';
        if (r === 'done') { consume(start, noun!.end); drop(start, noun!.end); consume(from, allToks[l.neg]!.end); }
        else if (!noun || !need.has(noun.dims[0] ?? '')) problem('negation', r === 'no' ? `"${s.slice(start, end)}" could not be excluded with the rest of the list` : r.why, start, end);
      }
    }

    // "with an X", "having X", "that have an X": the yes rows of a yes/no column, else the rows that have a value
    for (let i = 0; i < allToks.length; i++) {
      const t = allToks[i]!; if (!free(t.start, t.end)) continue;
      const clause = ['that', 'which'].includes(allToks[i - 1]?.t ?? ''); const is = clause && (t.t === 'are' || t.t === 'is');
      if (!(t.t === 'with' || t.t === 'having' || is || (clause && (t.t === 'has' || t.t === 'have')))) continue;
      let k = i + 1; while (allToks[k] && ['a', 'an', 'the', 'any', 'some'].includes(allToks[k]!.t)) k++;
      const n = allToks[k]; if (!n || !open(n)) continue;
      const noun = nounAt(k); if (!noun || valueBeyond(n.start, noun.end)) continue;
      // (0.2.11) "with customer not Acme" says what "customer not Acme" says: the column's name tells whose value is left out, so a row with no customer is
      // counted. With an article it asks for one: "with a customer not Acme" still leaves those rows out
      if (!allToks.slice(i + 1, k).some((x) => ['a', 'an', 'any', 'some'].includes(x.t)) && mentions.some((m) => m.negated && m.from !== undefined && m.from >= noun.end && noun.dims.includes(m.dim) && /^\s*(?:(?:that|which)\s+)?(?:(?:is|are)\s+)?$/.test(s.slice(noun.end, m.from)))) continue;
      // "that are X" says something only about a yes/no column
      if (is && (noun.link || noun.dims.some((d) => { const kind = linker.columnKind(d); if (!kind) need.add(d); return kind?.kind !== 'yesno'; }))) continue;
      const r = apply(noun, n.start, true, false, s.slice(t.start, noun.end), t.start);
      if (r === 'done') { drop(n.start, noun.end); consume(t.start, noun.end); } else if (r !== 'no') { drop(n.start, noun.end); problem('presence', r.why, n.start, noun.end); }
    }
    // (0.2.6) "done tasks", "tasks are done": the name of a yes/no column, where that is its only reading
    for (const f of flagged) {
      if (!f.taken && !free(f.start, f.end)) continue;
      const r = apply({ dims: [f.dim], end: f.end }, f.start, f.yes, false, s.slice(f.start, f.end));
      if (r === 'done') consume(f.start, f.end);
      else if (need.has(f.dim)) consume(f.start, f.end);   // (read again once the column has been looked at)
      else problem('presence', r === 'no' ? `cannot read "${s.slice(f.start, f.end)}": ${dimOf(f.dim).entity}.${dimOf(f.dim).column} is not a yes/no column` : r.why, f.start, f.end);
    }
    // 0.2.4: a bare value only a LINKED table has, where the counted table has its own column of that meaning, is not quietly taken from the linked one
    for (const m of [...mentions]) {
      const E = dimOf(m.dim).entity; if (E === metric.base) continue;
      // the counted table's columns of the same meaning: the same name, or a shared word for it (a column a join ties to this one IS this one)
      const mine = new Set([dimOf(m.dim).column.toLowerCase(), ...dimWords(ont, m.dim)]);
      const own = Object.keys(ont.dimensions).filter((d) => dimOf(d).entity === metric.base && [dimOf(d).column.toLowerCase(), ...dimWords(ont, d)].some((w) => mine.has(w)));
      if (!own.length || own.some((d) => tiedBy(d, m.dim))) continue;
      const linkedOwn = own.filter((d) => linker.has(d));
      if (m.labels.every((l) => linkedOwn.some((d) => linker.lookup(d, l).length))) continue;
      if (namesLinked(m, E, own)) continue;
      const counted = humanize(metric.base); const other = humanize(E); const at = m.from ?? m.cueStart ?? m.start;
      drop(m.start, m.end);
      problem('reading', `"${original(m.text)}" can be read two ways: ${counted} has its own ${dimLabel(ont, own[0]!)}, and "${original(m.text)}" is not one of its values${linkedOwn.length ? ` (known: ${listValues(linkedOwn)})` : ' (they are not listed in the definitions)'}; it is a value of ${m.dim}, the ${dimLabel(ont, m.dim)} of the linked ${other}. For the ${other}'s, name it ("... ${original(m.text)} ${other}"); for the ${counted}'s, use one of its values`, at, m.end);
      // a negation dropped with it would give the opposite of what was asked, also with allowPartial
      if (m.negated) problems.push({ kind: 'negation', message: `the negation before "${original(m.text)}" could not be applied` });
    }
    // a negated value is said once, as what it means (not first as "= value")
    for (const m of mentions.filter((x) => x.negated)) { for (const n of m.notes) { const at = out.interpretation.indexOf(n); if (at >= 0) out.interpretation.splice(at, 1); } m.def.definition = `${m.dim} NOT IN [${m.labels.slice(0, 8).join(', ')}]`; out.interpretation.push(`"not ${m.text}" -> ${m.dim} is none of [${m.labels.join(', ')}] (rows with no value are counted${dimOf(m.dim).entity !== metric.base && !ownJoins(ont, metricId).some((j) => ont.joins![j]!.to === dimOf(m.dim).entity) ? `, and rows with no ${dimOf(m.dim).entity}` : ''})`); }
  }
  if (need.size) out.need = [...need];

  // 6e. "or" and "and" between conditions. A condition is a named value, a "no X" / "with X", a comparison, or the condition a definition's phrase carries
  interface Atom { start: number; end: number; filters: SemanticFilter[]; dim: string; negated: boolean; mention?: Mention }
  const atoms: Atom[] = [
    ...mentions.map((m): Atom => ({ start: m.from ?? m.cueStart ?? m.start, end: m.end, dim: m.dim, negated: !!m.negated, mention: m, filters: [{ dimension: m.dim, op: m.negated ? 'neq' : m.labels.length === 1 ? 'eq' : 'in', value: m.labels.length === 1 ? m.labels[0]! : m.labels }] })),
    ...columnFilters.map((f, i): Atom => ({ ...columnSpans[i]!, dim: f.dimension || f.join!, negated: false, filters: [f] })),
    ...consAtoms.map((c): Atom => ({ start: c.start, end: c.end, dim: c.filters[0]?.dimension ?? '', negated: false, filters: c.filters })),
    ...(phraseAtom ? [{ start: phraseAtom.start, end: phraseAtom.end, dim: phraseAtom.filter.dimension, negated: false, filters: [phraseAtom.filter] }] : []),
  ].sort((a, b) => a.start - b.start);
  const nounStart = new Set(nouns.map((n) => n.start));
  /** nothing between two conditions but words that join them */
  const joined = (a: number, b: number): boolean => allToks.every((t) => t.start < a || t.end > b || nounStart.has(t.start) || (free(t.start, t.end) && (stopped(t) || filled(t) || ['either', 'also', 'both', 'and', 'having', 'are'].includes(t.t))));
  const sides = (t: Tok, others: Array<{ start: number; end: number }> = []): { l?: number; r?: number } => {
    const all = [...atoms.map((x, i) => ({ start: x.start, end: x.end, i })), ...others.map((x) => ({ ...x, i: -1 }))];
    const l = all.filter((x) => x.end <= t.start).sort((a, b) => b.end - a.end)[0]; const r = all.filter((x) => x.start >= t.end).sort((a, b) => a.start - b.start)[0];
    return { ...(l && joined(l.end, t.start) ? { l: l.i } : {}), ...(r && joined(t.end, r.start) ? { r: r.i } : {}) };
  };
  const honoured: Array<[number, number]> = [];
  const chain = atoms.map((_, i) => i); const root = (i: number): number => (chain[i] === i ? i : (chain[i] = root(chain[i]!)));
  let ored = false;
  for (const t of allToks) if (t.t === 'or' && free(t.start, t.end)) {
    const { l, r } = sides(t); if (l === undefined || r === undefined || l < 0 || r < 0) continue;
    chain[root(r)] = root(l); ored = true; honoured.push([t.start, t.end]);
    for (const x of allToks) if (x.t === 'either' && x.end <= atoms[r]!.start) honoured.push([x.start, x.end]);
  }
  let any: SemanticFilter | undefined; const inAny = new Set<number>();
  if (ored) {
    const groups = new Map<number, number[]>(); for (const [i] of atoms.entries()) groups.set(root(i), [...(groups.get(root(i)) ?? []), i]);
    const lists = [...groups.values()].filter((g) => g.length > 1);
    for (const g of lists) {
      const members = g.map((i) => atoms[i]!);
      // "red or blue": several values of one dimension are already one "is one of"
      if (members.every((x) => x.mention && !x.negated && x.dim === members[0]!.dim)) continue;
      const why = lists.length > 1 || g.length !== atoms.length ? '"or" beside another condition can be read two ways; ask one of them at a time'
        : time ? '"or" together with a period can be read two ways'
          : members.some((x) => x.filters.length !== 1) ? '"or" with a "between" is not supported'
            : members.every((x) => x.negated) || members.some((x, i) => x.negated && members.slice(i + 1).some((y) => !y.negated && y.dim === x.dim)) ? 'a negated list joined by "or" can be read two ways (say "not A and not B" for neither)'
              : members.some((x, i) => i > 0 && /(?<![a-z0-9])and(?![a-z0-9])/.test(s.slice(members[i - 1]!.end, x.start))) ? '"or" mixed with "and" can be read two ways' : '';
      if (why) { problem('or', why, members[0]!.end, members[members.length - 1]!.start); loose.push({ start: members[0]!.end, word: 'or' }); continue; }
      any = { dimension: '', op: 'any', value: members.map((x) => x.filters[0]!) }; for (const i of g) inAny.add(i);
      out.interpretation.push(`"or" -> at least one of these holds: ${members.map((x) => `${x.filters[0]!.dimension || x.filters[0]!.join} ${x.filters[0]!.op}`).join(' | ')}`);
    }
  }
  // "and" joins two conditions (or two groups); anywhere else it is not understood
  for (const t of allToks) if ((t.t === 'and' || t.t === 'both') && free(t.start, t.end) && !words.content.has(t.start)) {
    const spans = [...groupSpans.map(([a, b]) => ({ start: a, end: b })), ...metricToks.map((x) => ({ start: x.start, end: x.end })), ...(time && timeSpan ? [{ start: timeSpan[0], end: timeSpan[1] }] : [])];
    if (t.t === 'both') { if (allToks.some((x) => x.t === 'and' && x.start > t.end && sides(x, spans).l !== undefined && sides(x, spans).r !== undefined)) honoured.push([t.start, t.end]); continue; }
    const { l, r } = sides(t, spans); if (l === undefined || r === undefined) continue;
    // "handled by A and handled by B": both at once (nothing) or either? A list after ONE cue ("handled by A and B") means either
    const x = l >= 0 ? atoms[l]!.mention : undefined; const y = r >= 0 ? atoms[r]!.mention : undefined;
    if (x && y && x !== y && x.dim === y.dim && x.cued && y.cued && !x.negated && !y.negated) { problem('operator', `"and" between two separate values of ${x.dim} could mean both at once or either; name them in one list ("A or B")`, t.start, t.end); loose.push({ start: t.start, word: 'and' }); continue; }
    honoured.push([t.start, t.end]);
  }

  // the same without "and": "of type A of type B" is two conditions that cannot both hold, or a list: not ours to choose
  { const cuedAtoms = atoms.map((a, i) => ({ a, i })).filter((x) => x.a.mention?.cued && !x.a.negated);
    for (let k = 1; k < cuedAtoms.length; k++) { const x = cuedAtoms[k - 1]!; const y = cuedAtoms[k]!; if (x.a.dim !== y.a.dim || x.a.mention === y.a.mention || root(x.i) === root(y.i) || x.a.mention!.labels.join() === y.a.mention!.labels.join()) continue;
      if (allToks.some((t) => (t.t === 'or' || t.t === 'and') && t.start >= x.a.end && t.end <= y.a.start)) continue;
      problem('operator', `two separate values of ${x.a.dim} could mean both at once or either; name them in one list ("A or B")`, y.a.mention!.start, y.a.end); } }

  // the filters, in the order the values were found
  const asList = (v: unknown): unknown[] => (Array.isArray(v) ? v : [v]);
  const mentionIn = new Set([...inAny].map((i) => atoms[i]!.mention).filter(Boolean));
  for (const m of mentions) {
    if (mentionIn.has(m)) continue;
    const op = m.negated ? 'neq' : m.labels.length === 1 ? 'eq' : 'in';
    const f = filters.find((x) => x.dimension === m.dim && (m.negated ? x.op === 'neq' : (x.op === 'eq' || x.op === 'in')) && typeof asList(x.value)[0] === 'string');
    if (f) { const all = [...new Set([...asList(f.value), ...m.labels])]; f.value = all; if (!m.negated) f.op = 'in'; }
    else filters.push({ dimension: m.dim, op, value: m.labels.length === 1 ? m.labels[0]! : m.labels });
  }
  const alone = atoms.filter((x, i) => !inAny.has(i) && !x.mention);
  filters.unshift(...alone.filter((x) => consAtoms.some((c) => c.start === x.start)).flatMap((x) => x.filters));
  filters.push(...alone.filter((x) => !consAtoms.some((c) => c.start === x.start)).flatMap((x) => x.filters));
  if (any) filters.push(any);

  // 6f. OPERATORS: a closed list, none ignored. Each must have been implemented where it stands
  {
    const cover = (a: number, b: number): void => { honoured.push([a, b]); };
    for (const t of metricToks) cover(t.start, t.end);
    if (timeSpan && time) cover(timeSpan[0], timeSpan[1]);
    for (const c of consAtoms) cover(c.start, c.end);
    for (const [a, b] of groupSpans) cover(a, b);
    for (const [a, b] of claimed) cover(a, b);
    for (const x of atoms) cover(x.start, x.end);
    for (const c of codes) cover(c.start, c.end);
    for (const [a, b] of dayless) cover(a, b);   // (already said why)
    // "handled by neither A nor B": the cue's words belong to the values that follow it
    for (const cue of cues) for (const m of s.matchAll(new RegExp(`(?<![a-z0-9])${escRe(cue.phrase)}(?![a-z0-9])`, 'g'))) {
      const next = allToks.find((t) => t.start >= m.index! + cue.phrase.length && !(stopped(t) || filled(t) || NEGATORS.has(t.t) || t.t === 'either'));
      if (next && mentions.some((x) => x.start === next.start && cue.dims.includes(x.dim))) cover(m.index!, m.index! + cue.phrase.length);
    }
    const syn = new Set([...metric.synonyms, ...(metric.label ? [metric.label] : [])].flatMap((x) => tokenize(x.toLowerCase())));
    const inside = (a: number, b: number): boolean => honoured.some(([x, y]) => a >= x && b <= y);
    const near = (a: number): boolean => { const k = allToks.findIndex((t) => t.start === a); return metricToks.some((m) => Math.abs(allToks.findIndex((t) => t.start === m.start) - k) <= 3); };
    const startsCondition = (a: number): boolean => { let k = allToks.findIndex((t) => t.start >= a); while (k >= 0 && allToks[k]) { const t = allToks[k]!; if (atoms.some((x) => x.start === t.start || x.mention?.start === t.start)) return true; if (!(stopped(t) || filled(t) || nounStart.has(t.start) || ['the', 'ones', 'those', 'these', 'having'].includes(t.t))) return false; k++; } return false; };
    for (const op of operatorsIn(allToks)) {
      if (op.tokens.every((t) => inside(t.start, t.end))) { for (const t of op.tokens) consume(t.start, t.end); continue; }
      const w = op.word; const prev = allToks[allToks.findIndex((t) => t.start === op.start) - 1]?.t; const next = allToks[allToks.findIndex((t) => t.end === op.end) + 1];
      const ok = op.tokens.some((t) => words.content.has(t.start)) ? false   // (standing where a value stands, it is no operator)
        : (w === 'total' || w === 'sum') ? metric.agg === 'sum' || metric.agg === 'count' || metric.agg === 'count_distinct'
        : (w === 'average' || w === 'mean') ? metric.agg === 'avg'
          // (0.2.7) "... for the west region only": the last word of a question with no negation says nothing more than the conditions before it
          : (w === 'only' || w === 'just') ? !exists && prev !== 'not' && ((!!next && !/^\d/.test(next.t) && startsCondition(op.end)) || (!next && atoms.length + (time ? 1 : 0) > 0 && !allToks.some((t) => NEGATORS.has(t.t))))
            : (w === 'within') ? !!next && startsCondition(op.end)
              : op.tokens.every((t) => syn.has(t.t)) && near(op.start);
      if (ok) { for (const t of op.tokens) consume(t.start, t.end); continue; }
      problems.push({ kind: 'operator', message: `"${w}" is not supported at this place: ignoring it would change what is counted` });
      for (const t of op.tokens) { loose.push({ start: t.start, word: t.t }); consume(t.start, t.end); }
    }
  }

  if (out.clarifications.length) return { ...out, status: 'ambiguous', reason: 'ambiguous_' + out.clarifications[0]!.kind };

  // 7. what was left over: a word counts as used only when the definition it belongs to is part of this query
  const conditionsOf = (list: SemanticFilter[]): SemanticFilter[] => list.flatMap((f) => (f.op === 'any' ? (f.value as SemanticFilter[]) : [f]));
  const usedDims = new Set<string>([...conditionsOf(filters).map((f) => f.dimension).filter(Boolean), ...groupBy, ...(time?.dimension ? [time.dimension] : [])]);
  for (const r of exprRefs(metric.expr)) for (const [id, d] of Object.entries(ont.dimensions)) if (`${d.entity}.${d.column}` === r) usedDims.add(id);
  // a word that names a table counts as used only when that table is the counted one or a condition / group really constrains through it
  const usedEntities = new Set<string>([metric.base, ...exprRefs(metric.expr).map((r) => r.split('.')[0]!), ...[...usedDims].map((d) => dimOf(d).entity), ...conditionsOf(filters).filter((f) => f.join).map((f) => ont.joins![f.join!]!.to), ...(exists ? [ont.metrics[exists.parent]!.base] : [])]);
  const usedWords = new Set<string>([...[...usedDims].flatMap((id) => contentTokens(groupWords(ont, id).join(' '))), ...[...usedEntities].flatMap((e) => entityWordsOf(ont, e))]);
  // "did X approve" says the column "approved by" that the filter uses
  const usedRoots = new Set([...usedDims].flatMap((id) => dateColumnWords(dimOf(id).column).filter((w) => /ed$/.test(w)).map(verbRoot)));
  // "bends where the machine is X": a "where" that only leads into a filter
  for (const t of tokOffsets(view())) if (t.t === 'where') { let j = allToks.findIndex((x) => x.start === t.start) + 1; while (allToks[j] && free(allToks[j]!.start, allToks[j]!.end) && (skippable(allToks[j]!.t) || usedWords.has(stem(allToks[j]!.t)))) j++; const n = allToks[j]; if (n && (mentions.some((m) => m.start === n.start || m.cueStart === n.start) || columnAt.includes(n.start) || cons.some((c) => c.start <= n.start && c.end > n.start))) consume(t.start, t.end); }
  // a small word that stood where a value stands and is none: named, with what there is to ask for
  /** a small word that stood where a condition stands: only what took it uses it */
  const unused = (t: Tok): boolean => !usedWords.has(stem(t.t)) || (namedBy(t.t).length > 0 && (isStored(t.t) || (words.content.has(t.start) && listed(t.t))));
  for (const t of allToks) if (words.content.has(t.start) && free(t.start, t.end) && unused(t)) {
    const unlisted = linker.holders(t.t); const elsewhere = everyValueDim.filter((d) => holds(d, t.t)); const own = valueDims.filter((d) => dimOf(d).entity === metric.base);
    const known = own.length ? `; known values: ${own.map((d) => `${dimLabel(ont, d)}: ${listValues([d])}`).join('; ')}` : '';
    problems.push({ kind: 'value', message: unlisted?.length ? `"${original(t.t)}" is a value of ${unlisted.join(', ')}, whose values the definitions do not list, so it cannot be applied (give that dimension "values": {"sample": true})`
      : !elsewhere.length ? `no such value: "${original(t.t)}" (no definition or value for it)${known}`
      : elsewhere.some((d) => valueDims.includes(d)) ? `"${original(t.t)}" is a value of ${elsewhere.join(', ')} that could not be applied at this place${known}`
      : `"${original(t.t)}" is a value of ${elsewhere.join(', ')}, which metric ${metricId} does not reach${known}` });
  }
  const left = [...tokOffsets(view()).filter((t) => !stopped(t) && !filled(t) && unused(t) && !usedRoots.has(verbRoot(t.t))).map((t) => ({ start: t.start, word: t.t })), ...loose].sort((a, b) => a.start - b.start);
  out.ignored = [...new Set(left.map((x) => x.word))];
  if (out.ignored.length) {
    out.interpretation.push(`ignored words (not part of any definition): ${out.ignored.join(', ')}`);
    if (problems.length) out.problems = problems;
    out.suggestions = nearest(ont, linker, out.ignored, metric.base);
  }
  const read = words.said.filter((w) => !out.ignored.includes(w)); if (read.length) out.interpretation.push(`${read.map((w) => `"${w}"`).join(', ')} read as grammar, not as a condition`);
  if (codeDimsUsed.length) out.codes = codeDimsUsed;
  out.query = { metric: metricId, ...(filters.length ? { filters } : {}), ...(groupBy.length ? { groupBy } : {}), ...(keyed.length ? { keyed } : {}), ...(time ? { time } : {}) };
  if (exists) {
    // "how many depots have parcels …": count the depots that have at least one matching parcel. Only the plain positive reading is certain
    const parent = exists.parent; const P = ont.metrics[parent]!.base; const parentSide = new Set(reachableEntities(ont, parent));
    const why = groupBy.length ? 'a grouping' : time ? 'a period' : any ? '"or"' : allToks.some((t) => NEGATORS.has(t.t) && t.start < exists!.negBefore) ? 'a negation before the linked thing' : allToks.some((t) => t.t === 'only' || t.t === 'just' || t.t === 'all') ? '"only" or "all"' : '';
    if (why) subjectProblem = `counting ${humanize(P)} by their ${humanize(metric.base)} rows is not supported together with ${why}`;
    const mine = filters.filter((f) => f.op !== 'any' && f.dimension && parentSide.has(dimOf(f.dimension).entity)); const theirs = filters.filter((f) => !mine.includes(f));
    out.query = { metric: parent, ...(mine.length ? { filters: mine } : {}), exists: { join: exists.join, metric: metricId, ...(theirs.length ? { filters: theirs } : {}) } };
    out.definitions.unshift({ id: parent, kind: 'metric', definition: metricText(ont, parent) });
    out.interpretation.push(`the counted thing is ${humanize(P)}: those with at least one matching ${humanize(metric.base)}`);
  }
  if (subjectProblem) {
    const words = subject ? allToks.filter((t) => t.start >= subject!.start && t.end <= subject!.end).map((t) => t.t) : [];
    out.ignored = [...new Set([...out.ignored, ...words])]; out.problems = [...(out.problems ?? problems), { kind: 'subject', message: subjectProblem }]; out.suggestions = out.suggestions ?? [];
  }
  if (problems.length && !out.problems) out.problems = problems;
  if (out.problems?.length && !out.ignored.length) out.ignored = ['(an unsupported reading)'];
  return out;
}
