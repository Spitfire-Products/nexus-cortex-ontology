// SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Spitfire-Commercial
// Copyright (c) 2025-2026 Spitfire Products. See LICENSE and LICENSE-COMMERCIAL.md.
/** Executor: runs an ExecutionPlan over a DataSource. The source only filters; joins (inner, key-based, optional as-of), grouping and SUM/AVG/MIN/MAX/COUNT happen here, in code. */
import type { AggStep, DataSource, ExecutionPlan, Expr, JoinStep, Ontology, Row, RowTest } from './types.js';
import { storedDay } from './time.js';
import type { Linker } from './linker.js';
import { PlanRefusal } from './compiler.js';
import { maxRows, timeoutMs } from './ontology.js';
import { cell, ownEntry, toMs } from './util.js';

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
    if (!hit?.length) { unmatched++; if (s.outer) out.push(l); continue; }
    if (s.asof) {
      const col = `${s.to}.${s.asof.right}`; const at = s.asof.left ? toMs(l[s.asof.left]) : Infinity; let best: Row | undefined; let bestT = -Infinity;
      for (const r of hit) { const t = toMs(r[col]); if (Number.isNaN(t) || t > at) continue; if (t > bestT) { best = r; bestT = t; } }
      if (!best) { unmatched++; if (s.outer) out.push(l); continue; } out.push({ ...l, ...best });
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
  const acc = new Map<string, { key: unknown[]; sum: number; n: number; min: number; max: number; distinct: Set<unknown>; /** per key position: a row had "" there / a row had NULL there */ text: boolean[]; nil: boolean[] }>(); let nullSkipped = 0;
  const dimCol = (d: string): string => `${ont.dimensions[d]!.entity}.${ont.dimensions[d]!.column}`;
  for (const r of rows) {
    // no value (null or "") is one group of its own, shown as "" when the source holds only that; a keyed group is told apart by its entity's key, so that two things of one name stay two
    const key = s.groupBy.map((d) => { const v = r[dimCol(d)]; return bandOf(ont, d, v) ?? (blank(v) ? null : linker.has(d) ? linker.canonical(d, v) : v); }); const k = JSON.stringify([key, s.groupBy.map((d) => (ownEntry(s.keys, d) ? r[ownEntry(s.keys, d)!] ?? null : null))]);
    let a = acc.get(k); if (!a) { a = { key, sum: 0, n: 0, min: Infinity, max: -Infinity, distinct: new Set(), text: [], nil: [] }; acc.set(k, a); }
    s.groupBy.forEach((d, i) => { const v = r[dimCol(d)]; if (v === '') a!.text[i] = true; else if (v === null || v === undefined) a!.nil[i] = true; });
    if (s.agg === 'count' && s.expr === undefined) { a.n++; continue; }
    if (s.agg === 'count_distinct') { const v = typeof s.expr === 'string' ? r[s.expr] : evalExpr(s.expr as Expr, r); if (v !== null && v !== undefined) { a.distinct.add(v); a.n++; } else nullSkipped++; continue; }
    const v = evalExpr(s.expr as Expr, r); if (v === null) { nullSkipped++; continue; }
    a.n++; a.sum += v; if (v < a.min) a.min = v; if (v > a.max) a.max = v;
  }
  if (!acc.size && !s.groupBy.length) acc.set('[]', { key: [], sum: 0, n: 0, min: Infinity, max: -Infinity, distinct: new Set(), text: [], nil: [] });
  const round = (x: number): number => Math.round(x * 1e6) / 1e6;
  const groups = [...acc.values()].map((a): GroupResult => ({ key: a.key.map((v, i) => (v === null && a.text[i] && !a.nil[i] ? '' : v)), n: a.n, value: s.agg === 'sum' ? round(a.sum) : s.agg === 'count' ? a.n : s.agg === 'count_distinct' ? a.distinct.size : !a.n ? null : s.agg === 'avg' ? round(a.sum / a.n) : s.agg === 'min' ? a.min : a.max }));
  return { groups, nullSkipped };
}

const blank = (v: unknown): boolean => v === null || v === undefined || v === '';
const YES = new Set(['true', '1', 'yes', 'y', 't']); const NO = new Set(['false', '0', 'no', 'n', 'f']);
const yesNo = (v: unknown): boolean | undefined => { const w = String(v).trim().toLowerCase(); return YES.has(w) ? true : NO.has(w) ? false : undefined; };
/** a condition's value against a stored one; a boolean on either side means yes / no, however the other side writes it */
const same = (x: unknown, v: unknown): boolean => (typeof x === 'boolean' || typeof v === 'boolean' ? yesNo(x) !== undefined && yesNo(x) === yesNo(v) : String(x) === String(v));
/** does a joined row pass a condition? */
export function passes(row: Row, t: RowTest): boolean {
  if (t.op === 'any') return t.tests.some((x) => passes(row, x));
  const v = row[t.col];
  if (t.op === 'empty') return blank(v); if (t.op === 'present') return !blank(v);
  if (t.op === 'day') {
    const day = blank(v) ? undefined : storedDay(v, t.zone, !!t.epoch); if (day === undefined) return t.cmp === 'neq';
    const d = t.values[0]!; const listed = t.values.includes(day);
    return t.cmp === 'eq' || t.cmp === 'in' ? listed : t.cmp === 'neq' ? !listed : t.cmp === 'gt' ? day > d : t.cmp === 'gte' ? day >= d : t.cmp === 'lt' ? day < d : day <= d;
  }
  if (t.op === 'neq') return blank(v) || !t.values.some((x) => same(x, v));
  if (blank(v)) return false;
  if (t.op === 'days') { const day = storedDay(v, t.zone, !!t.epoch); return day !== undefined && day >= t.values[0] && day <= t.values[1]; }
  if (t.op === 'eq' || t.op === 'in') return t.values.some((x) => same(x, v));
  const x = t.values[0]; const a = typeof x === 'number' ? Number(v) : String(v); const b = typeof x === 'number' ? x : String(x);
  return t.op === 'gt' ? a > b : t.op === 'gte' ? a >= b : t.op === 'lt' ? a < b : a <= b;
}

export async function execute(ont: Ontology, plan: ExecutionPlan, source: DataSource, linker: Linker): Promise<ExecResult> {
  const ctl = new AbortController(); const limit = timeoutMs(ont); let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, rej) => { timer = setTimeout(() => { ctl.abort(); rej(new PlanRefusal('refused', 'timeout', [], `query exceeded the ${limit} ms statement timeout`)); }, limit); });
  const run = async (p: ExecutionPlan, warnings: string[], fetched: Record<string, number>): Promise<{ rows: Row[]; joined: number; agg: AggStep }> => {
    const pending = new Map<string, Row[]>(); let rows: Row[] = []; let joined = 0;
    for (const s of p.steps) {
      if (s.kind === 'fetch') {
        const raw = await source.fetch(s.table, { columns: s.columns, where: s.where, limit: s.limit, signal: ctl.signal });
        if (raw.length > maxRows(ont)) throw new PlanRefusal('refused', 'row_cap', [s.table], `${s.table} returned more than the ${maxRows(ont)}-row cap; add filters`);
        fetched[s.table] = raw.length;
        const pre = raw.map((r) => { const o: Row = {}; for (const c of s.columns) o[`${s.entity}.${c}`] = cell(r, c); return o; });
        if (s.entity === p.base) rows = pre; else pending.set(s.entity, pre);
      } else if (s.kind === 'join') {
        const r = join(rows, pending.get(s.to) ?? [], s, linker); rows = r.rows; joined = rows.length;
        if (r.unmatched && s.reportUnmatched) warnings.push(`${r.unmatched} ${s.from} row(s) had no matching ${s.to} row (join dropped them) - check the ${s.to} data for gaps`);
        else if (r.unmatched && s.asof && !s.outer) warnings.push(`${r.unmatched} ${s.from} row(s) had no ${s.to} row effective on or before their date`);
      } else if (s.kind === 'test') {
        rows = rows.filter((r) => s.tests.every((t) => passes(r, t))); if (joined) joined = rows.length;
      } else if (s.kind === 'exists') {
        const inner = await run(s.plan, warnings, fetched); const have = new Set(inner.rows.map((r) => keyOf(r[s.refer])).filter((x) => x !== undefined));
        rows = rows.filter((r) => { const k = keyOf(r[s.key]); return k !== undefined && have.has(k); }); if (joined) joined = rows.length;
      } else return { rows, joined, agg: s };
    }
    throw new Error('plan has no aggregate step');
  };
  const whole = async (): Promise<ExecResult> => {
    const warnings: string[] = []; const fetched: Record<string, number> = {};
    const { rows, joined, agg } = await run(plan, warnings, fetched);
    const a = aggregate(rows, agg, linker, ont); if (a.nullSkipped) warnings.push(`${a.nullSkipped} row(s) had a missing/non-numeric value in the metric expression and were skipped`);
    return { groups: a.groups, warnings, fetched, rowsJoined: plan.steps.some((s) => s.kind === 'test' || s.kind === 'exists') ? rows.length : joined || rows.length };
  };
  try { return await Promise.race([whole(), timeout]); } finally { clearTimeout(timer); }
}
