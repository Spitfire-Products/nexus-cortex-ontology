// SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Spitfire-Commercial
// Copyright (c) 2025-2026 Spitfire Products. See LICENSE and LICENSE-COMMERCIAL.md.
/**
 * Compiler + validator: SemanticQuery -> ExecutionPlan. The source can only do `SELECT cols FROM t WHERE simple LIMIT n`, so the plan is
 * per-table pushed-down SELECTs + in-code join and aggregation steps. `explain` is the human-readable "SQL" shown with every answer.
 */
import type { DataSource, ExecutionPlan, Expr, FilterOp, JoinStep, Ontology, PlanStep, RowTest, SemanticFilter, SemanticQuery, WhereClause } from './types.js';
import type { Linker } from './linker.js';
import { exprRefs, exprText, isExcluded, maxRows, timeoutMs } from './ontology.js';
import { joinPath, ownJoins } from './graph.js';
import { validateSemanticQuery } from './planner.js';
import { renderSelect } from './util.js';
import { exclusiveEnd, isDay, isUtc, storedDay } from './time.js';
import { addDaysIso, cell, ownEntry, toMs } from './util.js';

export class PlanRefusal extends Error {
  constructor(public readonly status: 'unanswerable' | 'refused', public readonly reason: string, public readonly missing: string[] = [], message?: string) { super(message ?? `${reason}: ${missing.join(', ')}`); this.name = 'PlanRefusal'; }
}

/**
 * In UTC a period is pushed down as a comparison of text, which is right only where the text of every stored date-time starts with its UTC day. An offset
 * ("2026-12-21T23:00:00-08:00" is the 22nd) breaks that: read the column around the range and say whether any value there does. A full read cannot tell.
 */
async function textDaysDiffer(source: DataSource, table: string, column: string, from: string, to: string, cap: number, limit: number): Promise<boolean> {
  // (this read happens while the plan is built, so it gets the statement timeout of its own)
  const ctl = new AbortController(); let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<never>((_, rej) => { timer = setTimeout(() => { ctl.abort(); rej(new PlanRefusal('refused', 'timeout', [], `query exceeded the ${limit} ms statement timeout`)); }, limit); });
  const read = source.fetch(table, { columns: [column], where: [{ col: column, op: 'gte', value: from }, { col: column, op: 'lt', value: to }], limit: cap, signal: ctl.signal });
  const rows = await Promise.race([read, late]).finally(() => clearTimeout(timer));
  return rows.length >= cap || rows.some((r) => { const v = cell(r, column); if (typeof v !== 'string' || v === '') return false; /* one that cannot be read is told apart in code too */ return storedDay(v, 'UTC', false) !== v.slice(0, 10); });
}

export async function compile(ont: Ontology, sq: SemanticQuery, source: DataSource, linker: Linker, keep: string[] = [], /** the zone whose days a condition on a date column means */ zone: string = 'UTC', /** 0.2.8: a date column of the counted table that the engine reads to ORDER the rows ("newest"): the one date a group may hold */ orderedBy?: string,
  /** 0.2.8: read no row while planning: conditions on days are tested in code (a check of a rewording only needs to know that a plan exists) */ planOnly = false): Promise<ExecutionPlan> {
  const issues = validateSemanticQuery(ont, orderedBy ? { ...sq, groupBy: sq.groupBy?.filter((g) => g !== orderedBy) } : sq); if (issues.length) throw new PlanRefusal('refused', 'invalid_query', issues);
  const m = ont.metrics[sq.metric]!; const dim = (id: string) => ont.dimensions[id]!; const all = ont.joins ?? {};
  const top = sq.filters ?? []; const flat = top.flatMap((f) => (f.op === 'any' ? (f.value as SemanticFilter[]) : [f]));
  const linkOf = (f: SemanticFilter) => (f.op === 'linked' || f.op === 'unlinked' ? all[f.join!]! : undefined);
  const filterDims = flat.filter((f) => !linkOf(f)).map((f) => f.dimension); const linked = flat.flatMap((f) => (linkOf(f) ? [f.join!] : []));
  const groupBy = sq.groupBy ?? []; const metricWhere = m.where ?? [];

  // the date a period applies to: the metric's own, or the one of its candidates the question chose
  const timeDim = sq.time?.dimension && m.timeCandidates?.includes(sq.time.dimension) ? sq.time.dimension : m.time;
  // entities and the join path that brings them together (the metric's own conditions first: their path is then the one the metric alone takes)
  const extra = new Set<string>([...[...metricWhere.map((w) => w.dimension), ...filterDims, ...groupBy, ...(sq.time && timeDim ? [timeDim] : [])].map((d) => dim(d).entity), ...linked.map((j) => all[j]!.to)]);
  const { joins, unreachable } = joinPath(ont, sq.metric, extra); if (unreachable.length) throw new PlanRefusal('refused', 'unreachable_entity', unreachable, `no join path from ${m.base} to ${unreachable.join(', ')}`);
  for (const j of linked) if (!joins.includes(j)) joins.push(j);
  const order: string[] = [m.base]; for (const jn of joins) { const j = all[jn]!; if (!order.includes(j.from)) order.push(j.from); if (!order.includes(j.to)) order.push(j.to); }

  // a row must not vanish because it has no partner over a join the QUESTION brings in: where a condition can be true of "nothing" (not X, empty, or,
  // unlinked), and for groups and link tests, that join keeps it. 0.2.7: a join of the metric's OWN definition (`ownJoins`) is never loosened: the rows of a
  // count are fixed by the count itself, and what the question adds is applied inside them (a negation can never make a count bigger than the count).
  const absent = new Set<string>([
    ...top.filter((f) => f.op === 'neq' || f.op === 'empty').map((f) => dim(f.dimension).entity),
    ...top.filter((f) => f.op === 'any').flatMap((f) => (f.value as SemanticFilter[]).map((x) => (linkOf(x) ? linkOf(x)!.to : dim(x.dimension).entity))),
    ...top.filter((f) => f.op === 'unlinked').map((f) => all[f.join!]!.to),
  ]);
  const optional = new Set<string>([...linked.map((j) => all[j]!.to), ...groupBy.map((d) => dim(d).entity)]);
  absent.delete(m.base); optional.delete(m.base);
  const outer = new Set<string>(); const own = new Set(ownJoins(ont, sq.metric)); const want = new Set([...absent, ...optional]);
  for (let grew = true; grew;) { grew = false; for (const jn of joins) { const j = all[jn]!; if (!outer.has(jn) && !own.has(jn) && (want.has(j.to) || joins.some((o) => outer.has(o) && all[o]!.from === j.to))) { outer.add(jn); grew = true; } } }
  const loose = new Set([...outer].map((jn) => all[jn]!.to));

  // columns each entity must provide
  const cols = new Map<string, Set<string>>(order.map((e) => [e, new Set<string>()])); const need = (e: string, c: string): void => { cols.get(e)?.add(c); };
  const needRef = (r: string): void => { const [e, c] = r.split('.'); need(e!, c!); };
  for (const r of exprRefs(m.expr as Expr | undefined)) needRef(r);
  for (const d of [...filterDims, ...groupBy, ...metricWhere.map((w) => w.dimension), ...(sq.time && timeDim ? [timeDim] : [])]) need(dim(d).entity, dim(d).column);
  for (const jn of joins) { const j = all[jn]!; for (const o of j.on) { need(j.from, o.left); need(j.to, o.right); } if (j.asof) { need(j.to, j.asof.right); if (j.asof.left) needRef(j.asof.left); } }
  if (!m.expr) need(m.base, ont.entities[m.base]!.primaryKey);
  const keys: Record<string, string> = {}; for (const d of sq.keyed ?? []) { const e = dim(d).entity; const pk = ont.entities[e]!.primaryKey.split(',')[0]!.trim(); need(e, pk); keys[d] = `${e}.${pk}`; }
  for (const r of keep) needRef(r);
  if (sq.exists) need(m.base, all[sq.exists.join]!.on[0]!.right);

  // is it answerable on THIS source? name exactly what is missing
  const have = new Set(await source.tables()); const missing: string[] = [];
  for (const e of order) {
    const t = ont.entities[e]!.table; const want = [...cols.get(e)!];
    if (!have.has(t)) { missing.push(t, ...want.map((c) => `${t}.${c}`)); continue; }
    const present = new Set(await source.columns(t)); for (const c of want) if (!present.has(c)) missing.push(`${t}.${c}`);
  }
  if (missing.length) throw new PlanRefusal('unanswerable', 'missing_schema', missing, `metric ${sq.metric} needs ${missing.join(', ')}, which this source does not have`);
  for (const e of order) for (const c of cols.get(e)!) if (isExcluded(ont, ont.entities[e]!.table, c)) throw new PlanRefusal('refused', 'excluded_column', [`${ont.entities[e]!.table}.${c}`]);

  // conditions: pushed down where the backend can do them, else tested on the joined rows
  const where = new Map<string, WhereClause[]>(order.map((e) => [e, []])); const tests: RowTest[] = [];
  const push = (d: string, w: Omit<WhereClause, 'col'>): void => { where.get(dim(d).entity)!.push({ col: dim(d).column, ...w }); };
  const stored = (d: string, list: unknown[]): unknown[] => (linker.has(d) && list.every((v) => typeof v === 'string') ? [...new Set(list.flatMap((l) => linker.rawsFor(d, l as string)))] : list);
  const asTest = (f: SemanticFilter): RowTest => {
    const j = linkOf(f); if (j) return { col: `${j.to}.${j.on[0]!.right}`, op: f.op === 'linked' ? 'present' : 'empty', values: [] };
    const col = `${dim(f.dimension).entity}.${dim(f.dimension).column}`; const op = f.op as Exclude<FilterOp, 'any' | 'linked' | 'unlinked'>;
    const days = Array.isArray(f.value) ? f.value : [f.value];
    if (op !== 'empty' && op !== 'present' && dim(f.dimension).type === 'date' && days.every(isDay)) return { col, op: 'day', cmp: op, values: days, zone: dayZone, ...(dim(f.dimension).format === 'epoch_ms' ? { epoch: true } : {}) };
    return { col, op, values: op === 'empty' || op === 'present' ? [] : stored(f.dimension, Array.isArray(f.value) ? f.value : [f.value]) };
  };
  const dayZone = sq.time?.zone ?? zone;
  /** what the source can leave out before the days are compared in code: two days of margin, for any zone or offset */
  const pushDays = (d: string, cmp: string, days: string[]): void => {
    if (!days.length) return;   // an empty list matches nothing: the test in code says so
    const sorted = [...days].sort(); const bound = (day: string, n: number): string | number => (dim(d).format === 'epoch_ms' ? toMs(addDaysIso(day, n)) : addDaysIso(day, n));
    if (['eq', 'in', 'gt', 'gte'].includes(cmp)) push(d, { op: 'gte', value: bound(sorted[0]!, cmp === 'gt' ? -1 : -2) });
    if (['eq', 'in', 'lt', 'lte'].includes(cmp)) push(d, { op: 'lt', value: bound(sorted[sorted.length - 1]!, cmp === 'lt' ? 2 : 3) });
  };
  const apply = (f: SemanticFilter): void => {
    if (f.op === 'any') { tests.push({ op: 'any', tests: (f.value as SemanticFilter[]).map(asTest) }); return; }
    if (!linkOf(f) && dim(f.dimension).type === 'date') { const t = asTest(f); if (t.op === 'day') { tests.push(t); if (!loose.has(dim(f.dimension).entity)) pushDays(f.dimension, t.cmp, t.values); return; } }
    // in code: SQL's <> would drop the rows that have no value, and a condition on a table joined "if there is one" must be asked after the join
    // a boolean is not a value every backend can bind, and a yes may be stored as 1, "yes" or "true": compared in code (SpacetimeDB has a boolean type of its own)
    const bool = source.kind !== 'stdb' && (Array.isArray(f.value) ? f.value : [f.value]).some((v) => typeof v === 'boolean');
    if (bool || f.op === 'neq' || f.op === 'empty' || f.op === 'present' || linkOf(f) || loose.has(dim(f.dimension).entity)) { tests.push(asTest(f)); return; }
    const d = f.dimension; const op = f.op as WhereClause['op'];
    if ((op === 'eq' || op === 'in') && linker.has(d) && (op === 'in' ? (f.value as unknown[]) : [f.value]).every((v) => typeof v === 'string')) {
      const raws = stored(d, op === 'in' ? (f.value as unknown[]) : [f.value]); push(d, raws.length === 1 ? { op: 'eq', value: raws[0] } : { op: 'in', value: raws });
    } else push(d, { op, value: f.value });
  };
  for (const w of metricWhere) apply({ dimension: w.dimension, op: w.op, value: w.value });
  for (const f of top) apply(f);
  if (sq.time && timeDim) {
    const fmt = dim(timeDim).format ?? 'iso'; const zone = sq.time.zone ?? 'UTC';
    const inCode = !isUtc(zone) || loose.has(dim(timeDim).entity) || (fmt !== 'epoch_ms' && (planOnly || await textDaysDiffer(source, ont.entities[dim(timeDim).entity]!.table, dim(timeDim).column, addDaysIso(sq.time.from, -2), addDaysIso(exclusiveEnd(sq.time), 2), maxRows(ont) + 1, timeoutMs(ont))));
    // another zone than UTC: ask for two days more on each side and keep the rows whose day in that zone is in the range
    const from = inCode ? addDaysIso(sq.time.from, -2) : sq.time.from; const to = inCode ? addDaysIso(exclusiveEnd(sq.time), 2) : exclusiveEnd(sq.time);
    if (!loose.has(dim(timeDim).entity)) { push(timeDim, { op: 'gte', value: fmt === 'epoch_ms' ? toMs(from) : from }); push(timeDim, { op: 'lt', value: fmt === 'epoch_ms' ? toMs(to) : to }); }
    if (inCode) tests.push({ col: `${dim(timeDim).entity}.${dim(timeDim).column}`, op: 'days', values: [sq.time.from, sq.time.to], zone, ...(fmt === 'epoch_ms' ? { epoch: true } : {}) });
  }

  // steps
  const cap = maxRows(ont) + 1; const steps: PlanStep[] = []; const explain: string[] = [];
  const fetchStep = (e: string): void => {
    const table = ont.entities[e]!.table; const columns = [...cols.get(e)!].sort(); const w = where.get(e)!; const sql = renderSelect(table, columns, w, cap);
    steps.push({ kind: 'fetch', entity: e, table, columns, where: w, limit: cap, sql }); explain.push(`${explain.length + 1}. [pushed down] ${sql}`);
  };
  fetchStep(m.base);
  for (const jn of joins) {
    const j = all[jn]!; fetchStep(j.to);
    const on = j.on.map((o) => `${j.from}.${o.left} = ${j.to}.${o.right}${o.normalize ? ` (compared after value-linking normalisation of ${o.normalize})` : ''}`).join(' AND ');
    const isOuter = outer.has(jn);
    const text = `JOIN ${j.from} -> ${j.to} ON ${on}${j.asof ? `; AS-OF: latest ${j.to}.${j.asof.right} <= ${j.asof.left ?? 'now (latest overall)'}` : ''} (${isOuter ? `left join: a ${j.from} with no ${j.to} is kept` : 'inner join'}, in code)`;
    const js: JoinStep = { kind: 'join', join: jn, from: j.from, to: j.to, on: j.on, ...(j.asof ? { asof: j.asof } : {}), text, reportUnmatched: !isOuter && (where.get(j.to) ?? []).length === 0, ...(isOuter ? { outer: true } : {}) };
    steps.push(js); explain.push(`${explain.length + 1}. [in code] ${text}`);
  }
  const table = (col: string): string => `${ont.entities[col.split('.')[0]!]!.table}.${col.split('.')[1]}`;
  const say = (t: RowTest): string => {
    if (t.op === 'any') return `any of: ${t.tests.map(say).join('; or ')}`;
    if (t.op === 'days') return `the day of ${table(t.col)} in ${t.zone} is ${t.values[0]}..${t.values[1]}`;
    if (t.op === 'day') return `the day of ${table(t.col)} in ${t.zone} is ${({ eq: '', in: 'one of ', neq: 'none of ', gt: 'after ', gte: 'on or after ', lt: 'before ', lte: 'on or before ' })[t.cmp]}${t.values.join(', ')}${t.cmp === 'neq' ? ' (or it has no value)' : ''}`;
    if (t.op === 'empty') return `${table(t.col)} has no value`; if (t.op === 'present') return `${table(t.col)} has a value`;
    const list = t.values.map((v) => JSON.stringify(v)).join(', ');
    if (t.op === 'neq') return `${table(t.col)} is none of ${list} (or has no value)`;
    return `${table(t.col)} ${({ eq: '=', in: 'is one of', gt: '>', gte: '>=', lt: '<', lte: '<=' })[t.op]} ${list}`;
  };
  if (tests.length) {
    steps.push({ kind: 'test', tests });
    for (const t of tests) explain.push(`${explain.length + 1}. [in code, after the joins] ${t.op === 'neq' ? `drop rows where ${table(t.col)} is one of ${t.values.map((v) => JSON.stringify(v)).join(', ')} (rows with no value are kept)` : `keep rows where ${say(t)}`}`);
  }
  if (sq.exists) {
    const j = all[sq.exists.join]!; const refer = `${j.from}.${j.on[0]!.left}`; const key = `${j.to}.${j.on[0]!.right}`;
    const plan = await compile(ont, { metric: sq.exists.metric, ...(sq.exists.filters ? { filters: sq.exists.filters } : {}) }, source, linker, [refer], dayZone);
    steps.push({ kind: 'exists', key, refer, plan }); explain.push(`${explain.length + 1}. [in code] keep ${j.to} rows that have at least one matching ${j.from}:`, ...plan.explain.slice(0, -1).map((x) => `     ${x}`));
  }
  const aggText = `${m.agg.toUpperCase()}(${exprText(m.expr as Expr | undefined)})${groupBy.length ? ` GROUP BY ${groupBy.map((d) => (ownEntry(keys, d) ? `${ownEntry(keys, d)} (shown as ${d})` : d)).join(', ')}` : ''}${sq.orderBy ? ` ORDER BY ${sq.orderBy}` : ''}${sq.limit ? ` LIMIT ${sq.limit}` : ''}`;
  steps.push({ kind: 'aggregate', agg: m.agg, ...(m.expr !== undefined ? { expr: m.expr } : {}), groupBy, text: aggText, ...(Object.keys(keys).length ? { keys } : {}) });
  explain.push(`${explain.length + 1}. [in code] ${aggText}`);
  return { metric: sq.metric, base: m.base, steps, explain };
}

/** every step of a plan, the steps of the plans inside it too */
export const allSteps = (plan: ExecutionPlan): PlanStep[] => plan.steps.flatMap((s) => (s.kind === 'exists' ? [s, ...allSteps(s.plan)] : [s]));

/** Defence in depth: re-check a plan before it runs (SELECT-only by construction; allow-listed tables; excluded columns; row cap). */
export function validatePlan(ont: Ontology, plan: ExecutionPlan): string[] {
  const issues: string[] = []; const tables = new Set(Object.values(ont.entities).map((e) => e.table));
  for (const s of allSteps(plan)) if (s.kind === 'fetch') {
    if (!tables.has(s.table)) issues.push(`table ${s.table} is not in the ontology`);
    if (!s.columns.length) issues.push(`fetch of ${s.table} names no columns`);
    for (const c of [...s.columns, ...s.where.map((w) => w.col)]) if (isExcluded(ont, s.table, c)) issues.push(`excluded column ${s.table}.${c}`);
    if (s.limit > maxRows(ont) + 1) issues.push(`limit ${s.limit} exceeds the row cap`);
    if (!/^SELECT /.test(s.sql)) issues.push('statement is not a SELECT');
  }
  return issues;
}
