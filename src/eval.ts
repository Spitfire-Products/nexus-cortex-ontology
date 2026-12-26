// SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Spitfire-Commercial
// Copyright (c) 2025-2026 Spitfire Products. See LICENSE and LICENSE-COMMERCIAL.md.
/**
 * Golden evaluation (skill harness-lever-development: measure, do not eyeball). EXECUTION accuracy = the returned RESULT equals the gold result
 * (never SQL-string match), plus cases where the right behaviour is to ASK (ambiguous), to say "cannot" (unanswerable) or to refuse.
 * golden file: [{ "question", "now"?, "choices"?, "expect": { "status", "value"? | "rows"?, "tolerance"?, "missing"?, "clarifies"?, "time"? } }]
 */
import fs from 'node:fs';
import type { Answer, Row, Trust } from './types.js';
import type { OntologyEngine } from './engine.js';
import type { FetchRecord } from './source.js';
import { ownEntry } from './util.js';

export interface GoldenCase {
  question: string; now?: string; choices?: Record<string, string>;
  expect: { status: Answer['status']; value?: number; rows?: Row[]; tolerance?: number; /** substrings that must each appear in answer.missing */ missing?: string[]; /** mention a clarification must be about */ clarifies?: string; time?: { from: string; to: string };
    /** name of an independently computed expectation, resolved at eval time by an oracle (an `.oracle.mjs` file next to the golden file); never a stored number */ oracle?: string; /** substrings that must appear in the answer's interpretation + summary (e.g. the boundary rule) */ includes?: string[];
    /** 0.2.0: the trust level the answer must report (the lowest among the definitions it used) */ trust?: Trust; /** 0.2.0: `kind:id` entries that must appear in the answer's draftDefinitions */ draft?: string[] };
}
export interface CaseResult { question: string; pass: boolean; category: 'execution' | 'ambiguity' | 'unanswerable' | 'refusal'; got: Answer['status']; why?: string; value?: unknown; engine?: unknown; expected?: unknown; }
export interface EvalReport { /** 0.2.0: in EVERY case (answered or not) the answer's `sources` tables and columns equal what the fetch guard saw for it */ lineage: { pass: number; of: number }; cases: number; execution: { pass: number; of: number }; ambiguity: { pass: number; of: number }; unanswerable: { pass: number; of: number }; refusal: { pass: number; of: number }; results: CaseResult[]; }

const close = (a: unknown, b: unknown, tol: number): boolean => (typeof a === 'number' && typeof b === 'number' ? Math.abs(a - b) <= Math.max(tol, 1e-9 * Math.abs(b)) : a === b);
const rowMatches = (got: Row, want: Row, tol: number): boolean => Object.entries(want).every(([k, v]) => close(got[k], v, tol));
/** 0.2.0: does the citation of an answer (`sources`) equal what the fetch guard actually saw for it? The one-time value-spelling sample of an engine's first question is not part of the answer's own queries. */
export function sourcesMatchGuard(a: Answer, log: readonly FetchRecord[]): { pass: boolean; why?: string } {
  const s = a.sources; if (!s) return { pass: false, why: 'the answer has no `sources`' };
  if (!/^[0-9a-f]{64}$/.test(s.ontologyHash) || !Number.isInteger(s.ontologyRevision)) return { pass: false, why: 'sources carries no revision / hash' };
  const mine = log.filter((l) => l.purpose === 'answer'); const tables = [...new Set(mine.map((l) => l.table))].sort(); const columns = [...new Set(mine.flatMap((l) => l.columns.map((c) => `${l.table}.${c}`)))].sort();
  if (JSON.stringify(tables) !== JSON.stringify(s.tables)) return { pass: false, why: `sources.tables ${JSON.stringify(s.tables)} != guard ${JSON.stringify(tables)}` };
  if (JSON.stringify(columns) !== JSON.stringify(s.columns)) return { pass: false, why: `sources.columns ${JSON.stringify(s.columns)} != guard ${JSON.stringify(columns)}` };
  return { pass: true };
}
export function checkCase(c: GoldenCase, a: Answer): { pass: boolean; why?: string } {
  const e = c.expect; const tol = e.tolerance ?? 0.005;
  if (e.trust !== undefined && a.trust !== e.trust) return { pass: false, why: `trust ${String(a.trust)} != ${e.trust}` };
  for (const d of e.draft ?? []) if (!(a.draftDefinitions ?? []).includes(d)) return { pass: false, why: `draftDefinitions lacks ${d}: ${JSON.stringify(a.draftDefinitions)}` };
  if (a.status !== e.status) return { pass: false, why: `expected status ${e.status}, got ${a.status} (${a.summary.slice(0, 120)})` };
  if (e.includes?.length) { const hay = [...a.interpretation, a.summary].join('\n'); for (const m of e.includes) if (!hay.includes(m)) return { pass: false, why: `answer does not state: ${m}` }; }
  if (e.status === 'ok') {
    if (e.time && (a.interpretedTime?.from !== e.time.from || a.interpretedTime?.to !== e.time.to)) return { pass: false, why: `time ${JSON.stringify(a.interpretedTime)} != ${JSON.stringify(e.time)}` };
    if (e.value !== undefined) { const col = a.columns[a.columns.length - 1]?.name ?? ''; const v = a.rows[0]?.[col]; return a.rows.length === 1 && close(v, e.value, tol) ? { pass: true } : { pass: false, why: `value ${String(v)} != ${e.value}` }; }
    if (e.rows) { const left = [...a.rows]; if (left.length !== e.rows.length) return { pass: false, why: `${left.length} rows, expected ${e.rows.length}` }; for (const w of e.rows) { const i = left.findIndex((g) => rowMatches(g, w, tol)); if (i < 0) return { pass: false, why: `missing row ${JSON.stringify(w)}` }; left.splice(i, 1); } }
  }
  if (e.status === 'unanswerable') for (const m of e.missing ?? []) if (!(a.missing ?? []).some((x) => x.includes(m))) return { pass: false, why: `missing list lacks ${m}: ${JSON.stringify(a.missing)}` };
  if (e.status === 'ambiguous' && e.clarifies && !(a.clarifications ?? []).some((x) => x.mention === e.clarifies)) return { pass: false, why: `no clarification about "${e.clarifies}"` };
  return { pass: true };
}
export type Oracle = (name: string) => Promise<{ value?: number; rows?: Row[] }>;
export async function runEval(engine: OntologyEngine, cases: GoldenCase[], oracle?: Oracle): Promise<EvalReport> {
  const rep: EvalReport = { lineage: { pass: 0, of: 0 }, cases: cases.length, execution: { pass: 0, of: 0 }, ambiguity: { pass: 0, of: 0 }, unanswerable: { pass: 0, of: 0 }, refusal: { pass: 0, of: 0 }, results: [] };
  for (const c of cases) {
    // 0.2.12: a case that says nothing to expect is its own error line; the others still run
    if (!c || typeof c.question !== 'string' || !c.expect || typeof c.expect !== 'object') {
      rep.execution.of++; rep.results.push({ question: String(c?.question ?? '(no question)'), pass: false, category: 'execution', got: 'refused', why: 'malformed golden case: it needs a "question" and an "expect" with a "status"; it was not run' }); continue;
    }
    engine.setNow(c.now ? new Date(c.now) : undefined);
    const before = engine.guarded.log.length; const a = await engine.ask(c.question, c.choices ? { choices: c.choices } : {}); const lin = sourcesMatchGuard(a, engine.guarded.log.slice(before));
    let cc = c; let expected: unknown;
    if (c.expect.oracle) { if (!oracle) throw new Error(`case "${c.question}" needs an oracle (--oracle FILE)`); const o = await oracle(c.expect.oracle); expected = o.rows ?? o.value; cc = { ...c, expect: { ...c.expect, ...(o.value !== undefined ? { value: o.value } : {}), ...(o.rows ? { rows: o.rows } : {}) } }; }
    let r = checkCase(cc, a); rep.lineage.of++; if (lin.pass) rep.lineage.pass++; else if (r.pass) r = { pass: false, why: `lineage: ${lin.why}` };
    const category = ownEntry({ ok: 'execution', ambiguous: 'ambiguity', unanswerable: 'unanswerable', refused: 'refusal' } as const, c.expect.status); if (!category) throw new Error(`case "${c.question}": unknown expected status "${String(c.expect.status)}"`);
    rep[category].of++; if (r.pass) rep[category].pass++;
    rep.results.push({ question: c.question, pass: r.pass, category, got: a.status, ...(r.why ? { why: r.why } : {}), value: a.rows[0] ? Object.values(a.rows[0]).pop() : undefined, engine: a.rows.length > 1 || a.columns.length > 1 ? a.rows : a.rows[0] ? Object.values(a.rows[0]).pop() : a.status, ...(expected !== undefined ? { expected } : {}) });
  }
  engine.setNow(undefined); return rep;
}
export const loadGolden = (file: string): GoldenCase[] => JSON.parse(fs.readFileSync(file, 'utf8')) as GoldenCase[];
export const formatReport = (r: EvalReport): string => [`cases=${r.cases} execution-accuracy=${r.execution.pass}/${r.execution.of} ambiguity-asked=${r.ambiguity.pass}/${r.ambiguity.of} unanswerable-named=${r.unanswerable.pass}/${r.unanswerable.of} refusals=${r.refusal.pass}/${r.refusal.of} sources-equal-guard=${r.lineage.pass}/${r.lineage.of}`, ...r.results.filter((x) => !x.pass).map((x) => `FAIL [${x.category}] ${x.question.slice(0, 80)} -> ${x.why}`)].join('\n');

/** side-by-side table: question | engine result | independent result | match (only cases that have an independent expectation) */
export function formatTable(r: EvalReport): string {
  const cell = (v: unknown): string => (typeof v === 'number' ? String(Math.round(v * 1e4) / 1e4) : Array.isArray(v) ? v.map((x) => Object.values(x as Row).map((y) => (typeof y === 'number' ? Math.round(y * 1e4) / 1e4 : String(y))).join('=')).join('; ') : String(v));
  return r.results.map((x) => `${x.pass ? 'MATCH' : 'DIFF '} | ${x.question.slice(0, 70)} | engine: ${x.category === 'execution' ? cell(x.engine) : x.got} | independent: ${x.expected !== undefined ? cell(x.expected) : '(expects ' + x.category + ')'}`).join('\n');
}
