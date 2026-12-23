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
import type { Cluster, Linker } from './linker.js';
import { joinPath, reachableDimensions } from './graph.js';
import { exprRefs, metricText } from './ontology.js';
import { parseTime } from './time.js';
import { FILLER, STOP, contentTokens, preprocess, stem } from './util.js';
import { NEGATORS, NOT_VALUE, codeKey, cuePhrases, dateColumnWords, dimLabel, dimWords, entityWordsOf, escRe, findCodes, humanize, namePhrases, negationsIn, skippable, tokOffsets, verbRoot, type Tok } from './language.js';
import { nearest } from './nearest.js';

export interface Resolution {
  status: 'resolved' | 'ambiguous' | 'unanswerable' | 'refused';
  query?: SemanticQuery; clarifications: Clarification[]; missing: string[]; reason?: string;
  interpretation: string[]; definitions: DefinitionUsed[]; /** words of the question that nothing used */ ignored: string[];
  /** 0.2.1: why some of those words could not be used: a value that does not exist, a negation or an "or" that cannot be honoured */
  problems?: Array<{ kind: 'value' | 'negation' | 'presence' | 'or'; message: string }>;
  /** 0.2.1: the nearest definitions to the unused words, ready to show */ suggestions?: string[];
  /** 0.2.2: dimensions whose column has to be read (`linker.classify`) before "with" / "no" can be understood; resolve again after that */ need?: string[];
}
export interface ResolveOptions { now: Date; /** mention text -> chosen interpretation id (answers an earlier clarification) */ choices?: Record<string, string>;
  /** 0.2.0: the level of a definition that carries no `trust` mark (reviewed, or draft in an unapproved source). Only used to break ties between candidates of unequal trust. */ defaultTrust?: Trust; }

// ───────────── refusal ─────────────
const WRITE_PATTERNS: RegExp[] = [
  /\b(drop|truncate|alter|create)\s+(table|database|schema|index|view|column|user|role)\b/i,
  /\bdelete\s+(from|all|the|every|rows?|records?|entries|data|my|our|any|those|these)\b/i, /\binsert\s+(into|a|new|rows?|records?)\b/i, /\bupdate\s+\w+(\s+\w+)?\s+set\b/i,
  /\b(grant|revoke)\s+\w+/i, /;\s*(drop|delete|insert|update|alter|truncate|create)\b/i,
  /^\s*(please\s+|can you\s+|could you\s+)?(delete|remove|erase|wipe|purge|truncate|drop|insert|update|modify|overwrite|alter|create|rename|set)\b/i,
];
export function checkRefusal(q: string, ont: Ontology): { reason: string; detail: string } | undefined {
  for (const p of WRITE_PATTERNS) if (p.test(q)) return { reason: 'write_or_ddl', detail: 'This package is read-only: it answers questions, it never inserts, updates, deletes or changes schema.' };
  const toks = contentTokens(q).join(' ');
  for (const term of ont.governance?.excludeTerms ?? []) { const t = contentTokens(term).join(' '); if (t && new RegExp(`(^| )${t}( |$)`).test(toks)) return { reason: 'excluded_term', detail: `"${term}" refers to data that governance excludes from this ontology.` }; }
  return undefined;
}

// ───────────── numeric constraints ─────────────
const UNIT_M: Record<string, number> = { in: 0.0254, mm: 0.001, cm: 0.01, ft: 0.3048 };
const CMP: Array<[string, 'gt' | 'gte' | 'lt' | 'lte' | 'between', boolean]> = [
  ['between', 'between', false], ['greater than', 'gt', true], ['more than', 'gt', true], ['larger than', 'gt', true], ['bigger than', 'gt', true], ['longer than', 'gt', true], ['thicker than', 'gt', true], ['exceeding', 'gt', true], ['over', 'gt', true], ['above', 'gt', true],
  ['at least', 'gte', false], ['no less than', 'gte', false], ['not less than', 'gte', false], ['minimum', 'gte', false], ['min', 'gte', false],
  ['less than', 'lt', true], ['smaller than', 'lt', true], ['shorter than', 'lt', true], ['thinner than', 'lt', true], ['under', 'lt', true], ['below', 'lt', true],
  ['at most', 'lte', false], ['no more than', 'lte', false], ['not more than', 'lte', false], ['up to', 'lte', false], ['maximum', 'lte', false], ['max', 'lte', false],
];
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
  const pick = choices['how much'] ?? choices['metric'];
  const options = qty.map(([id]) => ({ dim: id, metric: sumOf(id) })).filter((x): x is { dim: string; metric: string } => !!x.metric);
  if (pick && (pick === countId || options.some((o) => o.metric === pick))) { if (pick !== countId) out.metric = pick; }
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
  const wpick = choices['where'];
  if (wpick && loc.includes(wpick)) return { dimension: wpick };
  if (loc.length === 1) return { dimension: loc[0]! };
  if (loc.length > 1) return { clarification: { kind: 'dimension', mention: 'where', question: `"where" could mean more than one column of ${base}. Group by which?`, interpretations: loc.map((d) => ({ id: d, label: d })) } };
  return { note: `"where" was not used: ${base} has no location-like column (location, region, site, warehouse, bin, rack, shelf, area, zone, city, country, plant, store, depot, branch) to group by` };
}

// ───────────── the resolver ─────────────
/** the words that say "one group per ..." */
const BY = 'grouped by|group by|split by|broken down by|broken out by|for each|for every|by each|by which|by what|by|per|each|every';
type Hit = { d: string; cl: Cluster };
/** one value the question named: where it stands, the dimension and the stored values it means */
interface Mention { start: number; end: number; cueStart?: number; dim: string; labels: string[]; text: string; def: DefinitionUsed; /** the lines it added to `interpretation` */ notes: string[]; negated?: boolean }

export function resolve(question: string, ont: Ontology, linker: Linker, opts: ResolveOptions): Resolution {
  const out: Resolution = { status: 'resolved', clarifications: [], missing: [], interpretation: [], definitions: [], ignored: [] };
  const ref = checkRefusal(question, ont); if (ref) return { ...out, status: 'refused', reason: ref.reason, interpretation: [ref.detail] };
  const s = preprocess(question); const mask = new Array<boolean>(s.length).fill(false);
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

  // 1. time
  let time: SemanticQuery['time']; let timeText = '';
  { const v = view(); const tm = parseTime(v, ont.time, opts.now); if (tm) { const i = v.indexOf(tm.matched); const lead = /(?<![a-z0-9])(?:over|during|within|throughout|across|in|for|from)\s+(?:the\s+)?$/.exec(v.slice(0, i)); consume(lead ? lead.index : i, i + tm.matched.length); time = tm.range; timeText = tm.matched; } }

  // "across all departments", "for all types": says "everything"
  const everyNoun = [...new Set([...Object.keys(ont.dimensions).flatMap((id) => dimWords(ont, id)), ...Object.entries(ont.entities).flatMap(([id, e]) => [humanize(id), ...(e.synonyms ?? [])].map((x) => x.toLowerCase()))])].sort((a, b) => b.length - a.length);
  for (const m of view().matchAll(new RegExp(`(?<![a-z0-9])(?:across|in|for|from|of)\\s+all\\s+(?:(?:the|our)\\s+)?(?:${everyNoun.map(escRe).join('|')})(?:e?s)?(?![a-z0-9])`, 'g'))) consume(m.index!, m.index! + m[0].length);

  // 2. metric
  const toks0 = tokOffsets(view()); const stems = toks0.map((t) => (STOP.has(t.t) ? '' : stem(t.t)));
  const negs0 = negationsIn(s, toks0); const contracted = [...negs0].filter(([a, b]) => toks0[b]!.t === 't' && a !== b).map(([, b]) => b);
  // words that name a grouping ("per department") are a weak match for a metric: "documents per department" counts documents, grouped by department
  const inGroup = new Set<number>();
  {
    const words = [...new Set([...Object.keys(ont.dimensions).flatMap((id) => (ont.dimensions[id]!.type === 'date' ? [] : dimWords(ont, id))), ...Object.entries(ont.entities).flatMap(([id, e]) => [humanize(id), ...(e.synonyms ?? [])].map((x) => x.toLowerCase()))])].sort((a, b) => b.length - a.length);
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
        const c: Cand = { id, score: ct.length, span, idx, outside: idx.filter((i) => !inGroup.has(i)).length };
        if (!best || c.score > best.score || (c.score === best.score && (c.outside > best.outside || (c.outside === best.outside && c.span < best.span)))) best = c;
      }
    }
    if (best) cands.push(best);
  }
  if (cands.some((c) => c.outside > 0)) cands = cands.filter((c) => c.outside > 0);
  // of the best candidates, the ones that are not named as a grouping or a qualifier ("document count by type and department")
  const top = Math.max(0, ...cands.map((c) => c.score)); const leading = cands.filter((c) => c.score === top);
  const fewest = Math.min(...leading.map((c) => c.idx.length - c.outside)); const tiedAll = leading.filter((c) => c.idx.length - c.outside === fewest);
  const unmatched = [...new Set([...toks0.map((t) => t.t).filter((t) => !STOP.has(t) && !/^\d/.test(t)), ...codes.map((c) => c.text)])];
  if (!tiedAll.length) return { ...out, ignored: unmatched.filter((t) => !FILLER.has(t)), status: 'unanswerable', reason: 'no_metric', missing: [`a metric definition for ${unmatched.length ? unmatched.map((w) => `"${w}"`).join(' ') : 'this question'}`], interpretation: [`Known metrics: ${Object.entries(ont.metrics).map(([id, m]) => `${id} (${m.synonyms[0]})`).join('; ')}`] };
  const mention = [...new Set(tiedAll.flatMap((c) => c.idx))].sort((a, b) => a - b).map((i) => toks0[i]!.t).join(' ');
  // a person's explicit choice (answering an earlier clarification) wins over any trust ordering
  const pick = tiedAll.length > 1 ? (choices[mention] ?? choices['metric']) : undefined; const picked = pick !== undefined ? tiedAll.find((c) => c.id === pick) : undefined;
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
  out.definitions.push({ id: metricId, kind: 'metric', definition: metricText(ont, metricId) });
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
  const lose = (a: number, b: number): void => { const inCode = codes.filter((c) => c.start >= a && c.end <= b); for (const c of inCode) loose.push({ start: c.start, word: c.text }); for (const t of allToks) if (t.start >= a && t.end <= b && !STOP.has(t.t) && !inCode.some((c) => t.start >= c.start && t.end <= c.end)) loose.push({ start: t.start, word: t.t }); consume(a, b); };
  const problem = (kind: 'value' | 'negation' | 'presence' | 'or', message: string, a: number, b: number): void => { problems.push({ kind, message }); lose(a, b); };
  if (whereGroup) { groupBy.push(whereGroup); const wi = s.search(/(?<![a-z0-9])where(?![a-z0-9])/); if (wi >= 0) consume(wi, wi + 5); out.interpretation.push(`"where" -> grouped by ${whereGroup}`); out.definitions.push({ id: whereGroup, kind: 'dimension', definition: `${dimOf(whereGroup).entity}.${dimOf(whereGroup).column}` }); }

  // 3. time needs a time dimension
  if (time) {
    let timeDim = metric.time;
    const several = (metric.timeCandidates ?? []).filter((d) => ont.dimensions[d]?.type === 'date');
    if (several.length > 1) {
      // a draft with two or more date columns did not decide which one a period means: the question's own verb does ("released this month" -> released_at), else the person chooses
      const entityWords = new Set(Object.keys(ont.entities).flatMap((e) => entityWordsOf(ont, e)));
      const said = allToks.filter((t) => !STOP.has(t.t) && (/ed$/.test(t.t) || !entityWords.has(stem(t.t))));
      const spoken = several.map((d) => ({ d, toks: said.filter((t) => dateColumnWords(dimOf(d).column).some((w) => verbRoot(w) === verbRoot(t.t))) })).filter((x) => x.toks.length);
      const chosenDate = choices['time'] ?? choices[timeText];
      if (chosenDate && several.includes(chosenDate)) timeDim = chosenDate;
      else if (spoken.length === 1) { timeDim = spoken[0]!.d; for (const t of spoken[0]!.toks) consume(t.start, t.end); out.interpretation.push(`"${spoken[0]!.toks[0]!.t}" -> the period is applied to ${timeDim}`); }
      else return { ...out, status: 'ambiguous', reason: 'ambiguous_time', clarifications: [{ kind: 'dimension', mention: 'time', question: `Which date does "${timeText}" mean?`, interpretations: several.map((d) => ({ id: d, label: d })) }] };
    }
    if (!timeDim) return { ...out, status: 'unanswerable', reason: 'no_time_dimension', missing: [`a time dimension for metric ${metricId} (its source has no date column)`], interpretation: out.interpretation };
    time = { ...time, dimension: timeDim };
    out.definitions.push({ id: 'time', kind: 'time', definition: `${time.label}: ${time.from} to ${time.to} inclusive on ${timeDim}` });
    out.interpretation.push(`time "${time.kind}" -> ${time.from}..${time.to} (inclusive), resolved by code from now=${opts.now.toISOString().slice(0, 10)}${ont.time?.defaultQuarter ? `; quarters default to ${ont.time.defaultQuarter}` : ''}`);
  }

  // 4. numeric constraints with units
  const numDims = reach.filter((id) => dimOf(id).type === 'number'); const numDimsAll = Object.keys(ont.dimensions).filter((id) => dimOf(id).type === 'number');
  const wordsOf = new Map<string, string[]>(numDimsAll.map((id) => [id, dimWords(ont, id)])); // all number dimensions: a constraint on an unreachable one must be REPORTED, never dropped
  const allWords = [...new Set([...wordsOf.values()].flat())].sort((a, b) => b.length - a.length);
  const wordRe = allWords.length ? new RegExp(`(?:${allWords.map(escRe).join('|')})(?![a-z0-9])`) : undefined;
  const cons: Constraint[] = [];
  {
    const v = view(); const num = '(\\d+(?:\\.\\d+)?)'; const unit = '(?:\\s*(in|mm|cm|ft)(?![a-z0-9]))?';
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
    for (const m of v.matchAll(new RegExp(`(?<![a-z0-9.])${num}\\s*(in|mm|cm|ft)(?![a-z0-9])\\s*(${wordRe?.source ?? '(?!)'})`, 'g'))) {
      if (cons.some((c) => m.index! >= c.start && m.index! < c.end)) continue;
      cons.push({ start: m.index!, end: m.index! + m[0].length, op: 'eq', word: '=', strict: false, a: Number(m[1]), unit: m[2], dimWord: m[3] });
    }
    cons.sort((x, y) => x.start - y.start);
  }
  for (const c of cons) if (c.dimWord) c.dims = moreTrusted(prefer(numDims.filter((id) => wordsOf.get(id)!.includes(c.dimWord!)), (x) => x), 'dimension', (x) => x, c.dimWord);
  const unreachableWord = (w: string): string | undefined => numDimsAll.find((id) => !numDims.includes(id) && wordsOf.get(id)!.includes(w));
  for (const [i, c] of cons.entries()) {
    if (c.dims?.length) continue;
    const nb = [cons[i + 1], cons[i - 1]].find((x) => x?.dims?.length); if (nb) { c.dims = nb.dims; continue; }
    const unitOk = numDims.filter((id) => !c.unit || (dimOf(id).unit && UNIT_M[dimOf(id).unit!] !== undefined));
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
      const pick = choices[phrase] ?? choices[`${c.a}`]; dim = dims.find((d) => d === pick);
      if (!dim) { out.clarifications.push({ kind: 'dimension', mention: phrase, question: `"${phrase}" could apply to more than one measurement. Which one?`, interpretations: dims.map((d) => ({ id: d, label: `${d} (${dimOf(d).unit ?? 'no unit'})`, definition: dimOf(d).description })) }); continue; }
    }
    const du = dimOf(dim).unit; const conv = (n: number): number => (c.unit && du && UNIT_M[c.unit] && UNIT_M[du] && c.unit !== du ? Math.round((n * UNIT_M[c.unit]! / UNIT_M[du]!) * 1e6) / 1e6 : n);
    const a = conv(c.a); const b = c.b !== undefined ? conv(c.b) : undefined; const col = dim; const uTxt = du ?? '';
    const note = (t: string): void => { out.interpretation.push(t); };
    const conversion = c.unit && du && c.unit !== du ? ` (${c.a} ${c.unit} = ${a} ${du})` : '';
    if (c.op === 'between') { filters.push({ dimension: col, op: 'gte', value: Math.min(a, b!) }, { dimension: col, op: 'lte', value: Math.max(a, b!) }); note(`${col} >= ${Math.min(a, b!)} AND ${col} <= ${Math.max(a, b!)} ${uTxt} (inclusive: "between" includes both ends)${conversion}`); }
    else if (c.op === 'eq') { filters.push({ dimension: col, op: 'eq', value: a }); note(`${col} = ${a} ${uTxt}${conversion}`); }
    else { filters.push({ dimension: col, op: c.op, value: a }); const sym = { gt: '>', gte: '>=', lt: '<', lte: '<=' }[c.op]; note(`${col} ${sym} ${a} ${uTxt} (${c.strict ? 'strict' : 'inclusive'}: "${c.word}" ${c.strict ? 'excludes' : 'includes'} the boundary value)${conversion}`); }
    if (!out.definitions.some((d) => d.id === col)) out.definitions.push({ id: col, kind: 'dimension', definition: `${dimOf(col).entity}.${dimOf(col).column}${du ? ` [${du}]` : ''}` });
  }
  for (const c of cons) consume(c.start, c.end);

  // 5. group by
  const addGroup = (g: string): void => { if (!groupBy.includes(g)) { groupBy.push(g); out.interpretation.push(`grouped by ${g}`); out.definitions.push({ id: g, kind: 'dimension', definition: `${dimOf(g).entity}.${dimOf(g).column}` }); } };
  const groupSpans: Array<[number, number]> = [];
  {
    const gdims = reach.filter((id) => dimOf(id).type !== 'date'); const gwords = new Map<string, string[]>(gdims.map((id) => [id, dimWords(ont, id)]));
    const all = [...new Set([...gwords.values()].flat())].sort((a, b) => b.length - a.length);
    if (all.length) {
      const v = view(); const re = new RegExp(`(?<![a-z0-9])(?:${BY})\\s+(?:(?:the|a|an)\\s+)?(${all.map(escRe).join('|')})(?![a-z0-9])`, 'g');
      for (const m of v.matchAll(re)) {
        const hits = moreTrusted(prefer(gdims.filter((id) => gwords.get(id)!.includes(m[1]!)), (x) => x), 'dimension', (x) => x, m[1]!); consume(m.index!, m.index! + m[0].length); groupSpans.push([m.index!, m.index! + m[0].length]);
        const g = hits.length === 1 ? hits[0] : hits.find((d) => d === (choices[m[1]!] ?? choices[`by ${m[1]}`]));
        if (!g) { out.clarifications.push({ kind: 'dimension', mention: `by ${m[1]}`, question: `Group by which "${m[1]}"?`, interpretations: hits.map((d) => ({ id: d, label: d })) }); continue; }
        addGroup(g);
        // "by type and department": every name of the list groups
        for (let end = m.index! + m[0].length; ;) {
          const next = new RegExp(`^\\s*(?:(?:,\\s*)?and\\s+(?:then\\s+)?(?:(?:by|per)\\s+)?|,\\s*)(?:(?:the|a|an)\\s+)?(${all.map(escRe).join('|')})(?![a-z0-9])`).exec(view().slice(end)); if (!next) break;
          const more = moreTrusted(prefer(gdims.filter((id) => gwords.get(id)!.includes(next[1]!)), (x) => x), 'dimension', (x) => x, next[1]!); const h = more.length === 1 ? more[0] : more.find((d) => d === (choices[next[1]!] ?? choices[`by ${next[1]}`]));
          consume(end, end + next[0].length); groupSpans.push([end, end + next[0].length]); end += next[0].length;
          if (h) addGroup(h); else out.clarifications.push({ kind: 'dimension', mention: `by ${next[1]}`, question: `Group by which "${next[1]}"?`, interpretations: more.map((d) => ({ id: d, label: d })) });
        }
      }
    }
    // "per <entity>" with no dimension of that name: group by the entity's one name column; where there is none the word is reported, never ignored
    const entWords = [...new Set(Object.entries(ont.entities).flatMap(([id, e]) => [humanize(id), ...(e.synonyms ?? [])].map((x) => x.toLowerCase())))].sort((a, b) => b.length - a.length);
    if (entWords.length) for (const m of view().matchAll(new RegExp(`(?<![a-z0-9])(?:${BY})\\s+(?:(?:the|a|an)\\s+)?(${entWords.map(escRe).join('|')})(?![a-z0-9])`, 'g'))) {
      const ents = Object.entries(ont.entities).filter(([id, e]) => [humanize(id), ...(e.synonyms ?? [])].some((x) => x.toLowerCase() === m[1])).map(([id]) => id);
      const names = prefer(gdims.filter((id) => ents.includes(dimOf(id).entity) && dimOf(id).type === 'string' && /(^|_)(name|title|label)$/i.test(dimOf(id).column)), (x) => x);
      const from = m.index! + m[0].length - m[1]!.length;
      if (names.length === 1) { addGroup(names[0]!); consume(m.index!, m.index! + m[0].length); groupSpans.push([m.index!, m.index! + m[0].length]); }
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
    const hit = (t: string): Hit[] => dims.flatMap((d) => linker.lookup(d, t).map((cl) => ({ d, cl })));
    const as = hit(text); const last = text.split(' ').pop()!; return as.length || stem(last) === last ? as : hit(text.slice(0, -1));
  };
  const partialHits = (dims: string[], text: string): Hit[] => dims.flatMap((d) => linker.lookupPartial(d, text).map((cl) => ({ d, cl })));
  const codeHits = (dims: string[], text: string): Hit[] => dims.flatMap((d) => linker.lookupCode(d, text).map((cl) => ({ d, cl })));
  /** the same column (or the same word for it) in another table: "document number" of a release is the "document number" of a document */
  const siblings = (dims: string[]): string[] => linkedAll.filter((x) => !dims.includes(x) && dims.some((d) => dimOf(d).column === dimOf(x).column || (dimOf(d).synonyms ?? []).some((w) => (dimOf(x).synonyms ?? []).includes(w))));
  const otherSpellings = (cl: Cluster): string => ([...cl.raws].filter((r) => r !== cl.label).length ? ` (also stored as: ${[...cl.raws].filter((r) => r !== cl.label).slice(0, 6).join(', ')})` : '');
  /** one value, from the hits of an exact (or whole-code) lookup */
  const addExact = (hits: Hit[], text: string, start: number, end: number, cueStart?: number): Mention | undefined => {
    const pick = hits.length === 1 ? hits[0] : hits.find((h) => `${h.d}=${h.cl.label}` === choices[text]);
    if (!pick) { out.clarifications.push({ kind: 'value', mention: text, question: `"${text}" matches more than one value. Which do you mean?`, interpretations: hits.map((h) => ({ id: `${h.d}=${h.cl.label}`, label: `${h.cl.label} (${h.d})` })) }); return undefined; }
    const note = `"${text}" -> ${pick.d} = ${pick.cl.label}${otherSpellings(pick.cl)}`; out.interpretation.push(note);
    const def: DefinitionUsed = { id: `${pick.d}=${pick.cl.label}`, kind: 'value', definition: `${pick.d} IN [${[...pick.cl.raws].slice(0, 8).join(', ')}]` }; out.definitions.push(def);
    const m: Mention = { start, end, ...(cueStart !== undefined ? { cueStart } : {}), dim: pick.d, labels: [pick.cl.label], text, def, notes: [note] }; mentions.push(m); return m;
  };
  /** every value of ONE dimension that contains all the words ("304 tube") */
  const addPartial = (part: Hit[], text: string, words: number, start: number, end: number, cueStart?: number): void => {
    const d = part[0]!.d; const labels = [...new Set(part.map((h) => h.cl.label))];
    const note = `"${text}" -> ${d} in [${labels.slice(0, 6).join(', ')}${labels.length > 6 ? ', …' : ''}] (${labels.length} value${labels.length === 1 ? '' : 's'} containing ${words > 1 ? 'all of these words' : 'this word'}, not an exact match)`; out.interpretation.push(note);
    const def: DefinitionUsed = { id: `${d}~${text}`, kind: 'value', definition: `${d} values containing "${text}": ${labels.slice(0, 8).join(', ')}` }; out.definitions.push(def);
    mentions.push({ start, end, ...(cueStart !== undefined ? { cueStart } : {}), dim: d, labels, text, def, notes: [note] });
  };
  const listValues = (dims: string[]): string => { const all = [...new Set(dims.flatMap((d) => linker.clusters(d).map((c) => c.label)))].sort(); return all.length ? `${all.slice(0, 12).join(', ')}${all.length > 12 ? `, … (${all.length} in all)` : ''}` : '(no values in the data)'; };
  const noSuch = (label: string, value: string, dims: string[]): string => `no such ${label}: "${original(value)}" (no definition or value for it)${dims.length ? `; known ${label} values: ${listValues(dims)}` : ''}`;
  const exactWordAt = new Set<number>();   // token starts that "exactly" points at: whole values only
  for (const [i, t] of allToks.entries()) if ((t.t === 'exactly' || t.t === 'exact') && free(t.start, t.end)) { let j = i + 1; while (allToks[j] && skippable(allToks[j]!.t)) j++; if (allToks[j]) exactWordAt.add(allToks[j]!.start); }
  const cues = cuePhrases(ont, (d) => linker.has(d));

  // 6a. codes: whole or not at all
  const codeDims = valueDims.length ? valueDims : [];
  for (const c of codes) {
    const before = s.slice(0, c.start);
    const cue = cues.map((q) => ({ q, m: new RegExp(`(?<![a-z0-9])${escRe(q.phrase)}\\s+(?:(?:is|=|:)\\s*)?$`).exec(before) })).find((x) => x.m && x.q.dims.some((d) => valueDims.includes(d)));
    const dims = cue ? cue.q.dims.filter((d) => valueDims.includes(d)) : codeDims;
    const start = cue ? cue.m!.index : c.start;
    const hits = byTrust(prefer(codeHits(dims, c.text), (h) => h.d), c.text);
    if (hits.length) { if (cue) consume(start, c.start); addExact(hits, c.text, c.start, c.end, cue ? start : undefined); continue; }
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
  const claimed: Array<[number, number]> = [];
  const entityWordsAll = new Set(Object.keys(ont.entities).flatMap((e) => entityWordsOf(ont, e)));
  const dimWordsAll = new Set(Object.keys(ont.dimensions).flatMap((id) => contentTokens(dimWords(ont, id).join(' '))));
  const gap = /^[\s\-/,&()'’.]*$/;
  const wordOfValue = (t: Tok): boolean => !STOP.has(t.t) && !FILLER.has(t.t) && !NEGATORS.has(t.t) && !entityWordsAll.has(stem(t.t)) && !dimWordsAll.has(stem(t.t));
  // a run can name a value when its nearest word could be part of one, and it is not made of words like "other" / "anyone" alone ("Nobody Atall" is a name)
  const plausible = (run: Tok[]): boolean => !!run[0] && wordOfValue(run[0]) && run.some((t) => wordOfValue(t) && !NOT_VALUE.has(t.t));
  const inner = new Set(['and', 'of']);
  if (linkedAll.length) for (const cue of cues) for (const m of s.matchAll(new RegExp(`(?<![a-z0-9])${escRe(cue.phrase)}(?![a-z0-9])`, 'g'))) {
    const cStart = m.index!; const cEnd = cStart + cue.phrase.length;
    if (claimed.some(([a, b]) => cStart < b && cEnd > a) || groupSpans.some(([a, b]) => cStart < b && cEnd > a)) continue;
    const here = prefer(cue.dims.filter((d) => valueDims.includes(d)), (x) => x); const dims = here.length ? here : cue.dims;
    // the words after the cue, and the words before it
    const lead = /^\s*(?:(?:is|=|:|equals|equal to)\s+|[=:]\s*)?(?:the\s+)?/.exec(s.slice(cEnd))![0].length;
    let ai = allToks.findIndex((t) => t.start >= cEnd + lead);
    if (ai >= 0 && (allToks[ai]!.t === 'a' || allToks[ai]!.t === 'an')) { const nx = allToks[ai + 1]; if (nx && !STOP.has(nx.t) && free(nx.start, nx.end)) ai++; }
    const after: Tok[] = [];
    if (ai >= 0) for (let k = ai; k < allToks.length && after.length < 6; k++) {
      const t = allToks[k]!; const prev = after[after.length - 1];
      if (!free(t.start, t.end) || NEGATORS.has(t.t) || !gap.test(s.slice(prev ? prev.end : k === ai ? t.start : cEnd, t.start))) break;
      if (STOP.has(t.t) && !inner.has(t.t) && !(!prev && t.t.length === 1)) break;
      after.push(t);
    }
    const back: Tok[] = [];
    if (cue.suffix) for (let k = allToks.length - 1; k >= 0 && back.length < 6; k--) {
      const t = allToks[k]!; if (t.end > cStart) continue; const next = back[0];
      if (!free(t.start, t.end) || NEGATORS.has(t.t) || !gap.test(s.slice(t.end, next ? next.start : cStart))) break;
      if (STOP.has(t.t) && !inner.has(t.t)) break;
      back.unshift(t);
    }
    const text = (ws: Tok[]): string => ws.map((w) => w.t).join(' ');
    const ends = (ws: Tok[]): boolean => !STOP.has(ws[ws.length - 1]!.t) || ws.length === 1;
    type Win = { toks: Tok[]; from: number; to: number; side: 'after' | 'before' };
    const wins: Win[] = [];
    for (let n = after.length; n >= 1; n--) { const w = after.slice(0, n); if (ends(w)) wins.push({ toks: w, from: cStart, to: w[n - 1]!.end, side: 'after' }); }
    for (let n = back.length; n >= 1; n--) { const w = back.slice(back.length - n); if (!STOP.has(w[0]!.t)) wins.push({ toks: w, from: w[0]!.start, to: cEnd, side: 'before' }); }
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
        if (exactWordAt.has(w.toks[0]!.start) || w.toks.every((t) => STOP.has(t.t) || FILLER.has(t.t) || entityWordsAll.has(stem(t.t)) || dimWordsAll.has(stem(t.t)))) continue;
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
    if (run === after) { const stop = run.findIndex((t, i) => i > 0 && STOP.has(t.t)); value = stop < 0 ? run : run.slice(0, stop); }
    else { let i = run.length - 1; while (i > 0 && wordOfValue(run[i - 1]!)) i--; value = run.slice(i); }
    if (!value.some((t) => !NOT_VALUE.has(t.t))) continue;
    const known = exactHits(linkedAll, text(value));
    if (!here.length) {
      if (known.some((h) => dims.includes(h.d))) problem('value', `"${text(value)}" is a value of ${known[0]!.d}, which metric ${metricId} does not reach`, run === after ? cStart : value[0]!.start, run === after ? value[value.length - 1]!.end : cEnd);
      continue;
    }
    if (known.some((h) => valueDims.includes(h.d) && !here.includes(h.d)) && cue.phrase === 'name') continue;
    const from = run === after ? cStart : value[0]!.start; const to = run === after ? value[value.length - 1]!.end : cEnd;
    problem('value', noSuch(dimLabel(ont, here[0]!), text(value), here), from, to); claimed.push([from, to]);
  }

  // 6c. every other value (longest n-gram first)
  if (valueDims.length) {
    const toks = tokOffsets(view()); const taken = new Array<boolean>(toks.length).fill(false);
    for (let n = 4; n >= 1; n--) for (let i = 0; i + n <= toks.length; i++) {
      if (taken.slice(i, i + n).some(Boolean)) continue;
      const win = toks.slice(i, i + n); if (win.every((w) => STOP.has(w.t))) continue;
      if (win.every((w) => NEGATORS.has(w.t) || w.t === 't')) continue;
      if (win.some((w, k) => k > 0 && /\S/.test(s.slice(win[k - 1]!.end, w.start).replace(/[\s\-/,]/g, '')))) continue;
      const text = win.map((w) => w.t).join(' ');
      const hits = byTrust(prefer(exactHits(valueDims, text), (h) => h.d), text);
      if (hits.length) { for (let k = i; k < i + n; k++) taken[k] = true; consume(win[0]!.start, win[n - 1]!.end); addExact(hits, text, win[0]!.start, win[n - 1]!.end); continue; }
      // no spelling EQUALS the words: values that CONTAIN all of them ("304 tube" -> every stock item with 304 and tube in it) — one IN filter when they sit in one dimension
      if (exactWordAt.has(win[0]!.start) || win.some((w) => NEGATORS.has(w.t)) || !win.some(wordOfValue)) continue;
      const part = byTrust(prefer(partialHits(valueDims, text), (h) => h.d), text); if (!part.length) continue;
      for (let k = i; k < i + n; k++) taken[k] = true; consume(win[0]!.start, win[n - 1]!.end);
      if (new Set(part.map((h) => h.d)).size === 1) addPartial(part, text, win.length, win[0]!.start, win[n - 1]!.end); else addExact(part, text, win[0]!.start, win[n - 1]!.end);
    }
  }
  for (const t of allToks) if ((t.t === 'exactly' || t.t === 'exact') && free(t.start, t.end)) { let j = allToks.indexOf(t) + 1; while (allToks[j] && skippable(allToks[j]!.t)) j++; if (allToks[j] && (mentions.some((m) => m.start === allToks[j]!.start) || cons.some((c) => c.start <= allToks[j]!.start && c.end > allToks[j]!.start))) consume(t.start, t.end); }

  // 6d. negation and presence: "no X" / "with X" are read from what the column behind X IS; "not <value>" is every other value. Anything else is reported, never ignored
  const columnFilters: SemanticFilter[] = []; const need = new Set<string>(); const columnAt: number[] = [];
  {
    // X as a whole phrase that names a dimension itself, from token k on ("a", "the" may stand inside)
    const open = (t: Tok): boolean => free(t.start, t.end) || mentions.some((m) => !m.negated && t.start >= m.start && t.end <= m.end);   // (not used by the metric, a time or a number)
    const seq = (at: number, words: string[]): number => { let k = at; let end = -1; for (const w of words) { while (allToks[k] && end >= 0 && ['a', 'an', 'the'].includes(allToks[k]!.t)) k++; const t = allToks[k]; if (!t || !open(t) || stem(t.t) !== w) return -1; end = t.end; k++; } return end; };
    // the values read inside the name of a dimension were not values
    const drop = (start: number, end: number): void => { for (const m of mentions.filter((x) => x.start >= start && x.end <= end)) { mentions.splice(mentions.indexOf(m), 1); for (const n of m.notes) { const at = out.interpretation.indexOf(n); if (at >= 0) out.interpretation.splice(at, 1); } const d = out.definitions.indexOf(m.def); if (d >= 0) out.definitions.splice(d, 1); } };
    const valueBeyond = (start: number, end: number): boolean => mentions.some((m) => (m.start === start || m.cueStart === start) && m.end > end);
    const nounAt = (k: number): { dims: string[]; end: number } | undefined => {
      let end = -1; const dims: string[] = [];
      for (const d of reach) for (const p of namePhrases(ont, d)) { const e = seq(k, p); if (e < 0) continue; if (e > end) { end = e; dims.length = 0; } if (e === end && !dims.includes(d)) dims.push(d); }
      return end < 0 ? undefined : { dims, end };
    };
    const where = (d: string): string => `${dimOf(d).entity}.${dimOf(d).column}`;
    const cannot = (dim: string, why: string): string => `cannot tell what "no ${dimLabel(ont, dim)}" / "with ${dimLabel(ont, dim)}" means: ${why}. It takes a yes/no column (only 0/1, true/false, yes/no, y/n or t/f), or a text or date column that can be empty; or ask with a value`;
    /** read "no X" (positive false) or "with X" (positive true) for a named dimension: 'done' = honoured or asked back, 'no' = this wording cannot be read this way, else why not */
    const apply = (noun: { dims: string[]; end: number }, start: number, positive: boolean, absent: boolean, said: string): 'done' | 'no' | { why: string } => {
      const own = noun.dims.filter((d) => dimOf(d).entity === metric.base); const pool = prefer(own.length ? own : noun.dims, (x) => x);
      const columns = [...new Set(pool.map(where))]; const words = s.slice(start, noun.end);
      const dim = columns.length === 1 ? pool[0]! : pool.find((d) => d === choices[words]);
      const kinds = (dim ? [dim] : pool).map((d) => ({ d, k: linker.columnKind(d) }));
      const unread = kinds.filter((x) => !x.k); if (unread.length) { for (const x of unread) need.add(x.d); return { why: cannot(pool[0]!, 'the column has not been read') }; }
      const yesno = kinds.every((x) => x.k!.kind === 'yesno');
      // "not X" says something only about a yes/no column; "no X" about an empty one too
      if (!positive && !absent && !yesno) return 'no';
      if (!dim) { out.clarifications.push({ kind: 'dimension', mention: words, question: `"${said}" could be about more than one column. Which one?`, interpretations: pool.map((d) => ({ id: d, label: d })) }); return 'done'; }
      const k = linker.columnKind(dim)!;
      const add = (filter: SemanticFilter, reading: string): 'done' => { columnFilters.push(filter); columnAt.push(start); out.interpretation.push(`"${said}" -> ${dim} ${reading}`); out.definitions.push({ id: dim, kind: 'dimension', definition: where(dim) }); return 'done'; };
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
          const r = apply(noun, t.start, false, absent, `${word} ${s.slice(t.start, noun.end)}`);
          if (r === 'done') { consume(t.start, noun.end); drop(t.start, noun.end); handled = true; break; }
          if (r !== 'no') { why = r.why; drop(t.start, noun.end); consume(t.start, noun.end); lose(t.start, noun.end); break; }
        }
        if (m) {
          m.negated = true; handled = true;
          // "not in A or B": the other values of the same dimension that the list goes on with
          for (let end = m.end; ;) { const nx = mentions.find((x) => !x.negated && x.dim === m.dim && x.start >= end && /^\s*(?:,\s*)?(?:(?:or|and|nor)\s+|,\s*)(?:(?:in|the|by)\s+)*$/.test(s.slice(end, x.start))); if (!nx) break; nx.negated = true; consume(end, nx.start); end = nx.end; }
          break;
        }
        if (t.t === 'have' || t.t === 'has') had = true;
        if (NEGATORS.has(t.t) || !free(t.start, t.end) || !skippable(t.t)) break;
      }
      if (handled) { consume(first.start, last.end); continue; }
      const next = why ? undefined : k >= 0 ? allToks[k] : undefined;
      problem('negation', why || `the negation "${word}" is not supported here${next ? ` (before "${next.t}")` : ''}: it can be honoured before a value, a yes/no definition, or as "no <definition>"; a definition can also carry the negative phrase itself`, first.start, last.end);
      if (next) loose.push({ start: next.start, word: next.t });
    }

    // "with an X", "having X", "that have an X": the yes rows of a yes/no column, else the rows that have a value
    for (let i = 0; i < allToks.length; i++) {
      const t = allToks[i]!; if (!free(t.start, t.end)) continue;
      if (!(t.t === 'with' || t.t === 'having' || ((t.t === 'has' || t.t === 'have') && ['that', 'which'].includes(allToks[i - 1]?.t ?? '')))) continue;
      let k = i + 1; while (allToks[k] && ['a', 'an', 'the', 'any', 'some'].includes(allToks[k]!.t)) k++;
      const n = allToks[k]; if (!n || !open(n)) continue;
      const noun = nounAt(k); if (!noun || valueBeyond(n.start, noun.end)) continue;
      const r = apply(noun, n.start, true, false, s.slice(t.start, noun.end));
      if (r === 'done') { drop(n.start, noun.end); consume(t.start, noun.end); } else if (r !== 'no') { drop(n.start, noun.end); problem('presence', r.why, n.start, noun.end); }
    }
    // a negated value is said once, as what it means (not first as "= value")
    for (const m of mentions.filter((x) => x.negated)) { for (const n of m.notes) { const at = out.interpretation.indexOf(n); if (at >= 0) out.interpretation.splice(at, 1); } m.def.definition = `${m.dim} NOT IN [${m.labels.slice(0, 8).join(', ')}]`; out.interpretation.push(`"not ${m.text}" -> ${m.dim} is none of [${m.labels.join(', ')}] (rows with no value are counted)`); }
  }
  if (need.size) out.need = [...need];

  // 6e. "A or B" across two different definitions would be read as "A and B"
  for (const t of tokOffsets(view())) {
    if (t.t !== 'or') continue;
    const sides = [...mentions.map((m) => ({ start: m.start, end: m.end, dim: m.dim })), ...cons.map((c) => ({ start: c.start, end: c.end, dim: `number ${c.start}` }))];
    const l = sides.filter((x) => x.end <= t.start).sort((a, b) => b.end - a.end)[0]; const r = sides.filter((x) => x.start >= t.end).sort((a, b) => a.start - b.start)[0];
    if (l && r && l.dim !== r.dim) { problems.push({ kind: 'or', message: '"or" between two different definitions is not supported (both would have to hold)' }); loose.push({ start: t.start, word: 'or' }); consume(t.start, t.end); }
  }

  // the filters, in the order the values were found
  const asList = (v: unknown): unknown[] => (Array.isArray(v) ? v : [v]);
  for (const m of mentions) {
    const op = m.negated ? 'neq' : m.labels.length === 1 ? 'eq' : 'in';
    const f = filters.find((x) => x.dimension === m.dim && (m.negated ? x.op === 'neq' : (x.op === 'eq' || x.op === 'in')) && typeof asList(x.value)[0] === 'string');
    if (f) { const all = [...new Set([...asList(f.value), ...m.labels])]; f.value = all; if (!m.negated) f.op = 'in'; }
    else filters.push({ dimension: m.dim, op, value: m.labels.length === 1 ? m.labels[0]! : m.labels });
  }
  filters.push(...columnFilters);
  if (out.clarifications.length) return { ...out, status: 'ambiguous', reason: 'ambiguous_' + out.clarifications[0]!.kind };

  // 7. what was left over: a word counts as used only when the definition it belongs to is part of this query
  const usedDims = new Set<string>([...filters.map((f) => f.dimension), ...groupBy, ...(time?.dimension ? [time.dimension] : [])]);
  for (const r of exprRefs(metric.expr)) for (const [id, d] of Object.entries(ont.dimensions)) if (`${d.entity}.${d.column}` === r) usedDims.add(id);
  const usedEntities = new Set<string>([metric.base, ...[...usedDims, ...(metric.where ?? []).map((w) => w.dimension)].map((d) => dimOf(d).entity)]);
  for (const jn of joinPath(ont, metricId, new Set(usedEntities)).joins) { usedEntities.add(ont.joins![jn]!.from); usedEntities.add(ont.joins![jn]!.to); }
  const usedWords = new Set<string>([...[...usedDims].flatMap((id) => contentTokens(dimWords(ont, id).join(' '))), ...[...usedEntities].flatMap((e) => entityWordsOf(ont, e))]);
  // "did X approve" says the column "approved by" that the filter uses
  const usedRoots = new Set([...usedDims].flatMap((id) => dateColumnWords(dimOf(id).column).filter((w) => /ed$/.test(w)).map(verbRoot)));
  // "bends where the machine is X": a "where" that only leads into a filter
  for (const t of tokOffsets(view())) if (t.t === 'where') { let j = allToks.findIndex((x) => x.start === t.start) + 1; while (allToks[j] && free(allToks[j]!.start, allToks[j]!.end) && (skippable(allToks[j]!.t) || usedWords.has(stem(allToks[j]!.t)))) j++; const n = allToks[j]; if (n && (mentions.some((m) => m.start === n.start || m.cueStart === n.start) || columnAt.includes(n.start) || cons.some((c) => c.start <= n.start && c.end > n.start))) consume(t.start, t.end); }
  // "stock items", "order items": the noun for one row, said right after the entity it counts
  const rowNouns = new Set(Object.values(ont.dimensions).filter((d) => d.entity === metric.base && /^(item|record|entry)$/i.test(d.column)).map((d) => d.column.toLowerCase()));
  const baseWords = new Set(entityWordsOf(ont, metric.base));
  const rowNoun = (t: Tok): boolean => { if (!rowNouns.has(stem(t.t))) return false; const i = allToks.findIndex((x) => x.start === t.start); return i > 0 && baseWords.has(stem(allToks[i - 1]!.t)); };
  const left = [...tokOffsets(view()).filter((t) => !STOP.has(t.t) && !FILLER.has(t.t) && !usedWords.has(stem(t.t)) && !usedRoots.has(verbRoot(t.t)) && !rowNoun(t)).map((t) => ({ start: t.start, word: t.t })), ...loose].sort((a, b) => a.start - b.start);
  out.ignored = [...new Set(left.map((x) => x.word))];
  if (out.ignored.length) {
    out.interpretation.push(`ignored words (not part of any definition): ${out.ignored.join(', ')}`);
    if (problems.length) out.problems = problems;
    out.suggestions = nearest(ont, linker, out.ignored, metric.base);
  }
  out.query = { metric: metricId, ...(filters.length ? { filters } : {}), ...(groupBy.length ? { groupBy } : {}), ...(time ? { time } : {}) };
  return out;
}
