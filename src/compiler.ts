// SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Spitfire-Commercial
// Copyright (c) 2025-2026 Spitfire Products. See LICENSE and LICENSE-COMMERCIAL.md.
/**
 * Compiler + validator: SemanticQuery -> ExecutionPlan. The source can only do `SELECT cols FROM t WHERE simple LIMIT n`, so the plan is
 * per-table pushed-down SELECTs + in-code join and aggregation steps. `explain` is the human-readable "SQL" shown with every answer.
 */
import type { DataSource, ExecutionPlan, Expr, FetchStep, FilterOp, JoinStep, Ontology, PlanStep, SemanticQuery, WhereClause } from './types.js';
import type { Linker } from './linker.js';
import { exprRefs, exprText, isExcluded, maxRows } from './ontology.js';
import { joinPath } from './graph.js';
import { validateSemanticQuery } from './planner.js';
import { renderSelect } from './util.js';
import { exclusiveEnd } from './time.js';
import { toMs } from './util.js';

export class PlanRefusal extends Error {
  constructor(public readonly status: 'unanswerable' | 'refused', public readonly reason: string, public readonly missing: string[] = [], message?: string) { super(message ?? `${reason}: ${missing.join(', ')}`); this.name = 'PlanRefusal'; }
}

export async function compile(ont: Ontology, sq: SemanticQuery, source: DataSource, linker: Linker): Promise<ExecutionPlan> {
  const issues = validateSemanticQuery(ont, sq); if (issues.length) throw new PlanRefusal('refused', 'invalid_query', issues);
  const m = ont.metrics[sq.metric]!; const dim = (id: string) => ont.dimensions[id]!;
  const filterDims = (sq.filters ?? []).map((f) => f.dimension); const groupBy = sq.groupBy ?? []; const metricWhere = m.where ?? [];

  // the date a period applies to: the metric's own, or the one of its candidates the question chose
  const timeDim = sq.time?.dimension && m.timeCandidates?.includes(sq.time.dimension) ? sq.time.dimension : m.time;
  // entities and the join path that brings them together
  const extra = new Set<string>([...filterDims, ...groupBy, ...metricWhere.map((w) => w.dimension), ...(sq.time && timeDim ? [timeDim] : [])].map((d) => dim(d).entity));
  const { joins, unreachable } = joinPath(ont, sq.metric, extra); if (unreachable.length) throw new PlanRefusal('refused', 'unreachable_entity', unreachable, `no join path from ${m.base} to ${unreachable.join(', ')}`);
  const order: string[] = [m.base]; for (const jn of joins) { const j = ont.joins![jn]!; if (!order.includes(j.from)) order.push(j.from); if (!order.includes(j.to)) order.push(j.to); }

  // columns each entity must provide
  const cols = new Map<string, Set<string>>(order.map((e) => [e, new Set<string>()])); const need = (e: string, c: string): void => { cols.get(e)?.add(c); };
  const needRef = (r: string): void => { const [e, c] = r.split('.'); need(e!, c!); };
  for (const r of exprRefs(m.expr as Expr | undefined)) needRef(r);
  for (const d of [...filterDims, ...groupBy, ...metricWhere.map((w) => w.dimension), ...(sq.time && timeDim ? [timeDim] : [])]) need(dim(d).entity, dim(d).column);
  for (const jn of joins) { const j = ont.joins![jn]!; for (const o of j.on) { need(j.from, o.left); need(j.to, o.right); } if (j.asof) { need(j.to, j.asof.right); if (j.asof.left) needRef(j.asof.left); } }
  if (!m.expr) need(m.base, ont.entities[m.base]!.primaryKey);

  // is it answerable on THIS source? name exactly what is missing
  const have = new Set(await source.tables()); const missing: string[] = [];
  for (const e of order) {
    const t = ont.entities[e]!.table; const want = [...cols.get(e)!];
    if (!have.has(t)) { missing.push(t, ...want.map((c) => `${t}.${c}`)); continue; }
    const present = new Set(await source.columns(t)); for (const c of want) if (!present.has(c)) missing.push(`${t}.${c}`);
  }
  if (missing.length) throw new PlanRefusal('unanswerable', 'missing_schema', missing, `metric ${sq.metric} needs ${missing.join(', ')}, which this source does not have`);
  for (const e of order) for (const c of cols.get(e)!) if (isExcluded(ont, ont.entities[e]!.table, c)) throw new PlanRefusal('refused', 'excluded_column', [`${ont.entities[e]!.table}.${c}`]);

  // pushed-down filters per entity
  const where = new Map<string, WhereClause[]>(order.map((e) => [e, []])); const push = (d: string, w: Omit<WhereClause, 'col'>): void => { where.get(dim(d).entity)!.push({ col: dim(d).column, ...w }); };
  const local = new Map<string, NonNullable<FetchStep['local']>>();
  const expand = (d: string, op: FilterOp, value: unknown): void => {
    if (op === 'neq' || op === 'empty' || op === 'present') {   // in code: SQL's <> would drop the rows that have no value, and not every backend can ask for those
      const list = op !== 'neq' ? [] : Array.isArray(value) ? value : [value];
      const values = linker.has(d) ? [...new Set(list.map(String).flatMap((l) => linker.rawsFor(d, l)))] : list;
      local.set(dim(d).entity, [...(local.get(dim(d).entity) ?? []), { col: dim(d).column, op, values }]); return;
    }
    if ((op === 'eq' || op === 'in') && linker.has(d) && (op === 'in' ? (value as unknown[]) : [value]).every((v) => typeof v === 'string')) {
      const labels = (op === 'in' ? (value as unknown[]) : [value]).map(String); const raws = [...new Set(labels.flatMap((l) => linker.rawsFor(d, l)))]; push(d, raws.length === 1 ? { op: 'eq', value: raws[0] } : { op: 'in', value: raws });
    } else push(d, { op, value });
  };
  for (const w of metricWhere) expand(w.dimension, w.op, w.value);
  for (const f of sq.filters ?? []) expand(f.dimension, f.op, f.value);
  if (sq.time && timeDim) {
    const fmt = dim(timeDim).format ?? 'iso'; const lo = fmt === 'epoch_ms' ? toMs(sq.time.from) : sq.time.from; const hi = fmt === 'epoch_ms' ? toMs(exclusiveEnd(sq.time)) : exclusiveEnd(sq.time);
    push(timeDim, { op: 'gte', value: lo }); push(timeDim, { op: 'lt', value: hi });
  }

  // steps
  const cap = maxRows(ont) + 1; const steps: PlanStep[] = []; const explain: string[] = [];
  const fetchStep = (e: string): void => {
    const table = ont.entities[e]!.table; const columns = [...cols.get(e)!].sort(); const w = where.get(e)!; const sql = renderSelect(table, columns, w, cap);
    const after = local.get(e);
    steps.push({ kind: 'fetch', entity: e, table, columns, where: w, limit: cap, sql, ...(after ? { local: after } : {}) }); explain.push(`${explain.length + 1}. [pushed down] ${sql}`);
    for (const l of after ?? []) explain.push(`${explain.length + 1}. [in code, after the joins] ${l.op === 'empty' ? `keep rows where ${table}.${l.col} has no value` : l.op === 'present' ? `keep rows where ${table}.${l.col} has a value` : `drop rows where ${table}.${l.col} is one of ${l.values.map((v) => JSON.stringify(v)).join(', ')} (rows with no value are kept)`}`);
  };
  fetchStep(m.base);
  for (const jn of joins) {
    const j = ont.joins![jn]!; fetchStep(j.to);
    const keys = j.on.map((o) => `${j.from}.${o.left} = ${j.to}.${o.right}${o.normalize ? ` (compared after value-linking normalisation of ${o.normalize})` : ''}`).join(' AND ');
    const text = `JOIN ${j.from} -> ${j.to} ON ${keys}${j.asof ? `; AS-OF: latest ${j.to}.${j.asof.right} <= ${j.asof.left ?? 'now (latest overall)'}` : ''} (inner join, in code)`;
    const js: JoinStep = { kind: 'join', join: jn, from: j.from, to: j.to, on: j.on, ...(j.asof ? { asof: j.asof } : {}), text, reportUnmatched: (where.get(j.to) ?? []).length === 0 };
    steps.push(js); explain.push(`${explain.length + 1}. [in code] ${text}`);
  }
  const aggText = `${m.agg.toUpperCase()}(${exprText(m.expr as Expr | undefined)})${groupBy.length ? ` GROUP BY ${groupBy.join(', ')}` : ''}${sq.orderBy ? ` ORDER BY ${sq.orderBy}` : ''}${sq.limit ? ` LIMIT ${sq.limit}` : ''}`;
  steps.push({ kind: 'aggregate', agg: m.agg, ...(m.expr !== undefined ? { expr: m.expr } : {}), groupBy, text: aggText });
  explain.push(`${explain.length + 1}. [in code] ${aggText}`);
  return { metric: sq.metric, base: m.base, steps, explain };
}

/** Defence in depth: re-check a plan before it runs (SELECT-only by construction; allow-listed tables; excluded columns; row cap). */
export function validatePlan(ont: Ontology, plan: ExecutionPlan): string[] {
  const issues: string[] = []; const tables = new Set(Object.values(ont.entities).map((e) => e.table));
  for (const s of plan.steps) if (s.kind === 'fetch') {
    if (!tables.has(s.table)) issues.push(`table ${s.table} is not in the ontology`);
    if (!s.columns.length) issues.push(`fetch of ${s.table} names no columns`);
    for (const c of [...s.columns, ...s.where.map((w) => w.col), ...(s.local ?? []).map((l) => l.col)]) if (isExcluded(ont, s.table, c)) issues.push(`excluded column ${s.table}.${c}`);
    if (s.limit > maxRows(ont) + 1) issues.push(`limit ${s.limit} exceeds the row cap`);
    if (!/^SELECT /.test(s.sql)) issues.push('statement is not a SELECT');
  }
  return issues;
}
