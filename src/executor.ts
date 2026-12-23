// SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Spitfire-Commercial
// Copyright (c) 2025-2026 Spitfire Products. See LICENSE and LICENSE-COMMERCIAL.md.
/** Executor: runs an ExecutionPlan over a DataSource. The source only filters; joins (inner, key-based, optional as-of), grouping and SUM/AVG/MIN/MAX/COUNT happen here, in code. */
import type { AggStep, DataSource, Expr, JoinStep, Ontology, Row } from './types.js';
import type { Linker } from './linker.js';
import { PlanRefusal } from './compiler.js';
import { maxRows, timeoutMs } from './ontology.js';
import { toMs } from './util.js';

export interface GroupResult { key: unknown[]; value: number | null; n: number; }
export interface ExecResult { groups: GroupResult[]; warnings: string[]; fetched: Record<string, number>; rowsJoined: number; }

export function evalExpr(e: Expr, row: Row): number | null {
  if (typeof e === 'number') return e;
  if (typeof e === 'string') { const v = row[e]; if (v === null || v === undefined || v === '') return null; const n = Number(v); return Number.isFinite(n) ? n : null; }
  const [op, args] = Object.entries(e)[0] as [string, Expr[]]; let acc: number | null = null;
  for (const [i, a] of args.entries()) {
    const v = evalExpr(a, row); if (v === null) return null; if (i === 0) { acc = v; continue; }
    acc = op === 'add' ? acc! + v : op === 'sub' ? acc! - v : op === 'mul' ? acc! * v : v === 0 ? null : acc! / v; if (acc === null) return null;
  }
  return acc;
}
const keyOf = (v: unknown): string | undefined => (v === null || v === undefined ? undefined : typeof v === 'number' ? `n:${v}` : `s:${String(v)}`);

function join(left: Row[], right: Row[], s: JoinStep, linker: Linker): { rows: Row[]; unmatched: number } {
  const norm = (o: { normalize?: string }, v: unknown): string | undefined => (o.normalize ? keyOf(linker.canonical(o.normalize, v)) : keyOf(v));
  const buckets = new Map<string, Row[]>();
  for (const r of right) { const parts = s.on.map((o) => norm(o, r[`${s.to}.${o.right}`])); if (parts.some((p) => p === undefined)) continue; const k = parts.join('|'); const b = buckets.get(k); if (b) b.push(r); else buckets.set(k, [r]); }
  const out: Row[] = []; let unmatched = 0;
  for (const l of left) {
    const parts = s.on.map((o) => norm(o, l[`${s.from}.${o.left}`])); const hit = parts.some((p) => p === undefined) ? undefined : buckets.get(parts.join('|'));
    if (!hit?.length) { unmatched++; continue; }
    if (s.asof) {
      const col = `${s.to}.${s.asof.right}`; const at = s.asof.left ? toMs(l[s.asof.left]) : Infinity; let best: Row | undefined; let bestT = -Infinity;
      for (const r of hit) { const t = toMs(r[col]); if (Number.isNaN(t) || t > at) continue; if (t > bestT) { best = r; bestT = t; } }
      if (!best) { unmatched++; continue; } out.push({ ...l, ...best });
    } else for (const r of hit) out.push({ ...l, ...r });
  }
  return { rows: out, unmatched };
}

/** label of the band a numeric value falls in (undefined when the dimension has no bands) */
export function bandOf(ont: Ontology, dim: string, v: unknown): string | undefined {
  const b = ont.dimensions[dim]?.bands; if (!b) return undefined; const n = v === null || v === undefined || v === '' ? NaN : Number(v);
  if (Number.isFinite(n)) for (const r of b.ranges) if ((r.gte === undefined || n >= r.gte) && (r.lt === undefined || n < r.lt)) return r.label;
  return b.other ?? 'other';
}
function aggregate(rows: Row[], s: AggStep, linker: Linker, ont: Ontology): { groups: GroupResult[]; nullSkipped: number } {
  const acc = new Map<string, { key: unknown[]; sum: number; n: number; min: number; max: number; distinct: Set<unknown> }>(); let nullSkipped = 0;
  const dimCol = (d: string): string => `${ont.dimensions[d]!.entity}.${ont.dimensions[d]!.column}`;
  for (const r of rows) {
    const key = s.groupBy.map((d) => bandOf(ont, d, r[dimCol(d)]) ?? (linker.has(d) ? linker.canonical(d, r[dimCol(d)]) : r[dimCol(d)])); const k = JSON.stringify(key);
    let a = acc.get(k); if (!a) { a = { key, sum: 0, n: 0, min: Infinity, max: -Infinity, distinct: new Set() }; acc.set(k, a); }
    if (s.agg === 'count' && s.expr === undefined) { a.n++; continue; }
    if (s.agg === 'count_distinct') { const v = typeof s.expr === 'string' ? r[s.expr] : evalExpr(s.expr as Expr, r); if (v !== null && v !== undefined) { a.distinct.add(v); a.n++; } else nullSkipped++; continue; }
    const v = evalExpr(s.expr as Expr, r); if (v === null) { nullSkipped++; continue; }
    a.n++; a.sum += v; if (v < a.min) a.min = v; if (v > a.max) a.max = v;
  }
  if (!acc.size && !s.groupBy.length) acc.set('[]', { key: [], sum: 0, n: 0, min: Infinity, max: -Infinity, distinct: new Set() });
  const round = (x: number): number => Math.round(x * 1e6) / 1e6;
  const groups = [...acc.values()].map((a): GroupResult => ({ key: a.key, n: a.n, value: s.agg === 'sum' ? round(a.sum) : s.agg === 'count' ? a.n : s.agg === 'count_distinct' ? a.distinct.size : !a.n ? null : s.agg === 'avg' ? round(a.sum / a.n) : s.agg === 'min' ? a.min : a.max }));
  return { groups, nullSkipped };
}

export async function execute(ont: Ontology, plan: import('./types.js').ExecutionPlan, source: DataSource, linker: Linker): Promise<ExecResult> {
  const ctl = new AbortController(); const limit = timeoutMs(ont); let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, rej) => { timer = setTimeout(() => { ctl.abort(); rej(new PlanRefusal('refused', 'timeout', [], `query exceeded the ${limit} ms statement timeout`)); }, limit); });
  const run = async (): Promise<ExecResult> => {
    const warnings: string[] = []; const fetched: Record<string, number> = {}; const pending = new Map<string, Row[]>(); let rows: Row[] = []; let joined = 0;
    // "is none of" / "has no value": applied to the joined rows, so that the join's own report of unmatched rows stays about the data
    const later: Array<{ col: string; op: 'neq' | 'empty' | 'present'; values: unknown[] }> = []; const blank = (v: unknown): boolean => v === null || v === undefined || v === '';
    for (const s of plan.steps) {
      if (s.kind === 'fetch') {
        const raw = await source.fetch(s.table, { columns: s.columns, where: s.where, limit: s.limit, signal: ctl.signal });
        if (raw.length > maxRows(ont)) throw new PlanRefusal('refused', 'row_cap', [s.table], `${s.table} returned more than the ${maxRows(ont)}-row cap; add filters`);
        fetched[s.table] = raw.length; for (const l of s.local ?? []) later.push({ ...l, col: `${s.entity}.${l.col}` });
        const pre = raw.map((r) => { const o: Row = {}; for (const c of s.columns) o[`${s.entity}.${c}`] = r[c]; return o; });
        if (s.entity === plan.base) rows = pre; else pending.set(s.entity, pre);
      } else if (s.kind === 'join') {
        const r = join(rows, pending.get(s.to) ?? [], s, linker); rows = r.rows; joined = rows.length;
        if (r.unmatched && s.reportUnmatched) warnings.push(`${r.unmatched} ${s.from} row(s) had no matching ${s.to} row (join dropped them) - check the ${s.to} data for gaps`);
        else if (r.unmatched && s.asof) warnings.push(`${r.unmatched} ${s.from} row(s) had no ${s.to} row effective on or before their date`);
      } else {
        if (later.length) { rows = rows.filter((r) => later.every((l) => (l.op === 'empty' ? blank(r[l.col]) : l.op === 'present' ? !blank(r[l.col]) : blank(r[l.col]) || !l.values.some((v) => String(v) === String(r[l.col]))))); if (joined) joined = rows.length; }
        const a = aggregate(rows, s, linker, ont); if (a.nullSkipped) warnings.push(`${a.nullSkipped} row(s) had a missing/non-numeric value in the metric expression and were skipped`);
        return { groups: a.groups, warnings, fetched, rowsJoined: later.length ? rows.length : joined || rows.length };
      }
    }
    throw new Error('plan has no aggregate step');
  };
  try { return await Promise.race([run(), timeout]); } finally { clearTimeout(timer); }
}
