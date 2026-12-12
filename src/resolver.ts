// SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Spitfire-Commercial
// Copyright (c) 2025-2026 Spitfire Products. See LICENSE and LICENSE-COMMERCIAL.md.
/**
 * Resolver (deterministic, no model): business words -> ontology objects.
 * Order: refusal check -> time phrase -> metric (synonym match, most specific wins, ties are AMBIGUITY) -> numeric ranges with units
 * -> group-by phrases -> value linking. A mention that fits two definitions yields a clarification, never a guess.
 */
import type { Clarification, DefinitionUsed, Ontology, SemanticFilter, SemanticQuery } from './types.js';
import type { Linker } from './linker.js';
import { reachableDimensions } from './graph.js';
import { metricText } from './ontology.js';
import { parseTime } from './time.js';
import { STOP, contentTokens, preprocess, stem } from './util.js';

export interface Resolution {
  status: 'resolved' | 'ambiguous' | 'unanswerable' | 'refused';
  query?: SemanticQuery; clarifications: Clarification[]; missing: string[]; reason?: string;
  interpretation: string[]; definitions: DefinitionUsed[]; ignored: string[];
}
export interface ResolveOptions { now: Date; /** mention text -> chosen interpretation id (answers an earlier clarification) */ choices?: Record<string, string>; }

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

// ───────────── tokens with offsets ─────────────
interface Tok { t: string; start: number; end: number; }
const tokOffsets = (s: string): Tok[] => [...s.matchAll(/[a-z0-9]+(?:\.[0-9]+)?/g)].map((m) => ({ t: m[0], start: m.index!, end: m.index! + m[0].length }));
const humanize = (s: string): string => s.replace(/_/g, ' ');

// ───────────── numeric constraints ─────────────
const UNIT_M: Record<string, number> = { in: 0.0254, mm: 0.001, cm: 0.01, ft: 0.3048 };
const CMP: Array<[string, 'gt' | 'gte' | 'lt' | 'lte' | 'between', boolean]> = [
  ['between', 'between', false], ['greater than', 'gt', true], ['more than', 'gt', true], ['larger than', 'gt', true], ['bigger than', 'gt', true], ['longer than', 'gt', true], ['thicker than', 'gt', true], ['exceeding', 'gt', true], ['over', 'gt', true], ['above', 'gt', true],
  ['at least', 'gte', false], ['no less than', 'gte', false], ['not less than', 'gte', false], ['minimum', 'gte', false], ['min', 'gte', false],
  ['less than', 'lt', true], ['smaller than', 'lt', true], ['shorter than', 'lt', true], ['thinner than', 'lt', true], ['under', 'lt', true], ['below', 'lt', true],
  ['at most', 'lte', false], ['no more than', 'lte', false], ['not more than', 'lte', false], ['up to', 'lte', false], ['maximum', 'lte', false], ['max', 'lte', false],
];
interface Constraint { start: number; end: number; op: 'gt' | 'gte' | 'lt' | 'lte' | 'between' | 'eq'; word: string; strict: boolean; a: number; b?: number; unit?: string; dimWord?: string; dims?: string[]; }
const escRe = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

function dimWords(ont: Ontology, id: string): string[] { const d = ont.dimensions[id]!; return [...(d.synonyms ?? []), ...(d.bands ? [] : [humanize(d.column).replace(/ (in|mm|cm|ft)$/, '')])].map((x) => x.toLowerCase()); }

// ───────────── the resolver ─────────────
export function resolve(question: string, ont: Ontology, linker: Linker, opts: ResolveOptions): Resolution {
  const out: Resolution = { status: 'resolved', clarifications: [], missing: [], interpretation: [], definitions: [], ignored: [] };
  const ref = checkRefusal(question, ont); if (ref) return { ...out, status: 'refused', reason: ref.reason, interpretation: [ref.detail] };
  const s = preprocess(question); const mask = new Array<boolean>(s.length).fill(false);
  const consume = (a: number, b: number): void => { for (let i = Math.max(0, a); i < Math.min(s.length, b); i++) mask[i] = true; };
  const view = (): string => [...s].map((c, i) => (mask[i] ? ' ' : c)).join('');
  const choices = opts.choices ?? {};

  // 1. time
  let time: SemanticQuery['time'];
  { const v = view(); const tm = parseTime(v, ont.time, opts.now); if (tm) { const i = v.indexOf(tm.matched); consume(i, i + tm.matched.length); time = tm.range; } }

  // 2. metric
  const toks0 = tokOffsets(view()); const stems = toks0.map((t) => (STOP.has(t.t) ? '' : stem(t.t)));
  interface Cand { id: string; score: number; span: number; idx: number[]; }
  const cands: Cand[] = [];
  for (const [id, m] of Object.entries(ont.metrics)) {
    let best: Cand | undefined;
    for (const syn of [...m.synonyms, humanize(id), ...(m.label ? [m.label] : [])]) {
      const ct = contentTokens(syn); if (!ct.length) continue;
      const pos = ct.map((c) => stems.flatMap((x, i) => (x === c ? [i] : []))); if (pos.some((p) => !p.length)) continue;
      for (const a of pos[0]!) {
        const used = new Set<number>([a]); const idx = [a]; let ok = true;
        for (let k = 1; k < ct.length; k++) { const near = pos[k]!.filter((p) => !used.has(p)).sort((x, y) => Math.abs(x - a) - Math.abs(y - a))[0]; if (near === undefined) { ok = false; break; } used.add(near); idx.push(near); }
        if (!ok) continue; const span = Math.max(...idx) - Math.min(...idx) + 1; if (span > ct.length + 3) continue;
        const c: Cand = { id, score: ct.length, span, idx }; if (!best || c.score > best.score || (c.score === best.score && c.span < best.span)) best = c;
      }
    }
    if (best) cands.push(best);
  }
  const top = Math.max(0, ...cands.map((c) => c.score)); const tied = cands.filter((c) => c.score === top);
  const unmatched = [...new Set(toks0.map((t) => t.t).filter((t) => !STOP.has(t) && !/^\d/.test(t) && !['tube', 'tubes', 'part', 'parts', 'what', 'was', 'were'].includes(t)))];
  if (!tied.length) return { ...out, status: 'unanswerable', reason: 'no_metric', missing: [`a metric definition for ${unmatched.length ? unmatched.map((w) => `"${w}"`).join(' ') : 'this question'}`], interpretation: [`Known metrics: ${Object.entries(ont.metrics).map(([id, m]) => `${id} (${m.synonyms[0]})`).join('; ')}`] };
  const mention = [...new Set(tied.flatMap((c) => c.idx))].sort((a, b) => a - b).map((i) => toks0[i]!.t).join(' ');
  let chosen: Cand | undefined = tied.length === 1 ? tied[0] : undefined;
  if (!chosen) {
    const pick = choices[mention] ?? choices['metric']; chosen = tied.find((c) => c.id === pick);
    if (!chosen) out.clarifications.push({ kind: 'metric', mention, question: `"${mention}" can mean more than one thing here. Which do you want?`, interpretations: tied.map((c) => ({ id: c.id, label: ont.metrics[c.id]!.label ?? humanize(c.id), definition: metricText(ont, c.id) })) });
  }
  if (!chosen) return { ...out, status: 'ambiguous', reason: 'ambiguous_metric' };
  const metricId = chosen.id; const metric = ont.metrics[metricId]!;
  for (const i of chosen.idx) consume(toks0[i]!.start, toks0[i]!.end);
  out.definitions.push({ id: metricId, kind: 'metric', definition: metricText(ont, metricId) });
  if (tied.length > 1) out.interpretation.push(`"${mention}" interpreted as metric ${metricId} (your choice)`);
  const others = cands.filter((c) => c.id !== metricId && !tied.some((t) => t.id === c.id)); if (others.length) out.interpretation.push(`also matched but not used (one metric per question): ${others.map((c) => c.id).join(', ')}`);

  const reach = reachableDimensions(ont, metricId); const dimOf = (id: string) => ont.dimensions[id]!;
  const filters: SemanticFilter[] = []; const groupBy: string[] = [];

  // 3. time needs a time dimension
  if (time) {
    if (!metric.time) return { ...out, status: 'unanswerable', reason: 'no_time_dimension', missing: [`a time dimension for metric ${metricId} (its source has no date column)`], interpretation: out.interpretation };
    time = { ...time, dimension: metric.time };
    out.definitions.push({ id: 'time', kind: 'time', definition: `${time.label}: ${time.from} to ${time.to} inclusive on ${metric.time}` });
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
  for (const c of cons) if (c.dimWord) c.dims = numDims.filter((id) => wordsOf.get(id)!.includes(c.dimWord!));
  const unreachableWord = (w: string): string | undefined => numDimsAll.find((id) => !numDims.includes(id) && wordsOf.get(id)!.includes(w));
  for (const [i, c] of cons.entries()) {
    if (c.dims?.length) continue;
    const nb = [cons[i + 1], cons[i - 1]].find((x) => x?.dims?.length); if (nb) { c.dims = nb.dims; continue; }
    const unitOk = numDims.filter((id) => !c.unit || (dimOf(id).unit && UNIT_M[dimOf(id).unit!] !== undefined));
    c.dims = unitOk;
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
  {
    const gdims = reach.filter((id) => dimOf(id).type !== 'date'); const gwords = new Map<string, string[]>(gdims.map((id) => [id, dimWords(ont, id)]));
    const all = [...new Set([...gwords.values()].flat())].sort((a, b) => b.length - a.length);
    if (all.length) {
      const v = view(); const re = new RegExp(`(?<![a-z0-9])(?:grouped by|group by|split by|broken down by|broken out by|for each|for every|by each|by|per|each|every)\\s+(${all.map(escRe).join('|')})(?![a-z0-9])`, 'g');
      for (const m of v.matchAll(re)) {
        const hits = gdims.filter((id) => gwords.get(id)!.includes(m[1]!)); consume(m.index!, m.index! + m[0].length);
        let g = hits.length === 1 ? hits[0] : hits.find((d) => d === (choices[m[1]!] ?? choices[`by ${m[1]}`]));
        if (!g) { out.clarifications.push({ kind: 'dimension', mention: `by ${m[1]}`, question: `Group by which "${m[1]}"?`, interpretations: hits.map((d) => ({ id: d, label: d })) }); continue; }
        if (!groupBy.includes(g)) { groupBy.push(g); out.interpretation.push(`grouped by ${g}`); out.definitions.push({ id: g, kind: 'dimension', definition: `${dimOf(g).entity}.${dimOf(g).column}` }); }
      }
    }
  }

  // 6. value linking (longest n-gram first)
  const valueDims = reach.filter((id) => linker.has(id));
  if (valueDims.length) {
    const toks = tokOffsets(view()); const taken = new Array<boolean>(toks.length).fill(false);
    for (let n = 4; n >= 1; n--) for (let i = 0; i + n <= toks.length; i++) {
      if (taken.slice(i, i + n).some(Boolean)) continue;
      const win = toks.slice(i, i + n); if (win.every((w) => STOP.has(w.t))) continue;
      if (win.some((w, k) => k > 0 && /\S/.test(s.slice(win[k - 1]!.end, w.start).replace(/[\s\-/,]/g, '')))) continue;
      const text = win.map((w) => w.t).join(' ');
      let hits = valueDims.flatMap((d) => linker.lookup(d, text).map((cl) => ({ d, cl })));
      if (!hits.length) {   // no spelling EQUALS the words: values that CONTAIN all of them ("304 tube" -> every stock item with 304 and tube in it) — one IN filter when they sit in one dimension
        const part = valueDims.flatMap((d) => linker.lookupPartial(d, text).map((cl) => ({ d, cl }))); if (!part.length) continue;
        if (new Set(part.map((h) => h.d)).size === 1) {
          const d = part[0]!.d; const labels = [...new Set(part.map((h) => h.cl.label))];
          for (let k = i; k < i + n; k++) taken[k] = true; consume(win[0]!.start, win[n - 1]!.end);
          const f = filters.find((x) => x.dimension === d && (x.op === 'eq' || x.op === 'in') && typeof (Array.isArray(x.value) ? x.value[0] : x.value) === 'string');
          if (f) { f.value = [...new Set([...(Array.isArray(f.value) ? f.value : [f.value]), ...labels])]; f.op = 'in'; } else filters.push({ dimension: d, op: labels.length === 1 ? 'eq' : 'in', value: labels.length === 1 ? labels[0]! : labels });
          out.interpretation.push(`"${text}" -> ${d} in [${labels.slice(0, 6).join(', ')}${labels.length > 6 ? ', …' : ''}] (${labels.length} value${labels.length === 1 ? '' : 's'} containing ${win.length > 1 ? 'all of these words' : 'this word'}, not an exact match)`);
          out.definitions.push({ id: `${d}~${text}`, kind: 'value', definition: `${d} values containing "${text}": ${labels.slice(0, 8).join(', ')}` });
          continue;
        }
        hits = part;
      }
      for (let k = i; k < i + n; k++) taken[k] = true; consume(win[0]!.start, win[n - 1]!.end);
      let pick = hits.length === 1 ? hits[0] : hits.find((h) => `${h.d}=${h.cl.label}` === choices[text]);
      if (!pick) { out.clarifications.push({ kind: 'value', mention: text, question: `"${text}" matches more than one value. Which do you mean?`, interpretations: hits.map((h) => ({ id: `${h.d}=${h.cl.label}`, label: `${h.cl.label} (${h.d})` })) }); continue; }
      const f = filters.find((x) => x.dimension === pick!.d && (x.op === 'eq' || x.op === 'in') && typeof (Array.isArray(x.value) ? x.value[0] : x.value) === 'string');
      if (f) { f.value = [...new Set([...(Array.isArray(f.value) ? f.value : [f.value]), pick.cl.label])]; f.op = 'in'; }
      else filters.push({ dimension: pick.d, op: 'eq', value: pick.cl.label });
      out.interpretation.push(`"${text}" -> ${pick.d} = ${pick.cl.label}${[...pick.cl.raws].filter((r) => r !== pick!.cl.label).length ? ` (also stored as: ${[...pick.cl.raws].filter((r) => r !== pick!.cl.label).slice(0, 6).join(', ')})` : ''}`);
      out.definitions.push({ id: `${pick.d}=${pick.cl.label}`, kind: 'value', definition: `${pick.d} IN [${[...pick.cl.raws].slice(0, 8).join(', ')}]` });
    }
  }
  if (out.clarifications.length) return { ...out, status: 'ambiguous', reason: 'ambiguous_' + out.clarifications[0]!.kind };

  // 7. what was left over
  const entityWords = new Set(Object.values(ont.entities).flatMap((e) => contentTokens([e.table, ...(e.synonyms ?? [])].join(' '))));
  const dimWordSet = new Set(Object.keys(ont.dimensions).flatMap((id) => contentTokens(dimWords(ont, id).join(' '))));
  out.ignored = [...new Set(tokOffsets(view()).map((t) => t.t).filter((t) => !STOP.has(t) && !/^\d/.test(t) && !entityWords.has(stem(t)) && !dimWordSet.has(stem(t)) && !['tube', 'tubes', 'part', 'parts', 'cost', 'costs'].includes(t)))];
  if (out.ignored.length) out.interpretation.push(`ignored words (not part of any definition): ${out.ignored.join(', ')}`);
  out.query = { metric: metricId, ...(filters.length ? { filters } : {}), ...(groupBy.length ? { groupBy } : {}), ...(time ? { time } : {}) };
  return out;
}
