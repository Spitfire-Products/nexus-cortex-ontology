// SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Spitfire-Commercial
// Copyright (c) 2025-2026 Spitfire Products. See LICENSE and LICENSE-COMMERCIAL.md.
/** Ontology file loader + validator. Plain JSON (no YAML dependency). Errors list every problem with its path so an admin can fix the file in one pass. */
import fs from 'node:fs';
import type { Expr, Metric, Ontology } from './types.js';
import { isTrust } from './trust.js';
import { ownEntry } from './util.js';

export class OntologyError extends Error {
  constructor(public readonly issues: string[]) { super(`Invalid ontology (${issues.length} problem${issues.length === 1 ? '' : 's'}):\n - ${issues.join('\n - ')}`); this.name = 'OntologyError'; }
}
const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const ID = /^[A-Za-z_][A-Za-z0-9_]*$/;
/** 0.2.9: not a name a plain object can hold safely: a definition is not called so */
const RESERVED = '__proto__';
const AGGS = ['sum', 'avg', 'min', 'max', 'count', 'count_distinct'];
/** 0.2.12: the operators a definition's condition may use */
const OPS = ['eq', 'neq', 'in', 'gt', 'gte', 'lt', 'lte', 'empty', 'present'];

/** every "entity.column" reference inside an expression */
export function exprRefs(e: Expr | undefined): string[] {
  if (e === undefined || typeof e === 'number') return [];
  if (typeof e === 'string') return [e];
  const args = Object.values(e)[0] as Expr[]; return args.flatMap(exprRefs);
}
const exprOk = (e: unknown, path: string, issues: string[]): void => {
  if (typeof e === 'number') return;
  if (typeof e === 'string') { if (!/^[A-Za-z_]\w*\.[A-Za-z_]\w*$/.test(e)) issues.push(`${path}: "${e}" must be a number or an "entity.column" reference`); return; }
  if (isObj(e)) { const k = Object.keys(e); const op = k[0]; if (k.length !== 1 || !['add', 'sub', 'mul', 'div'].includes(op ?? '')) { issues.push(`${path}: expression object must have exactly one of add|sub|mul|div`); return; } const a = (e as Record<string, unknown>)[op!]; if (!Array.isArray(a) || a.length < 2) { issues.push(`${path}.${op}: needs an array of at least 2 operands`); return; } a.forEach((x, i) => exprOk(x, `${path}.${op}[${i}]`, issues)); return; }
  issues.push(`${path}: not a valid expression`);
};

/** 0.2.0 trust marks, wherever they occur: `trust` is certified|reviewed|draft; `certifiedBy` / `certifiedAt` are strings. */
function trustOk(d: Record<string, unknown>, path: string, issues: string[]): void {
  if (d.trust !== undefined && !isTrust(d.trust)) issues.push(`${path}.trust: must be certified|reviewed|draft`);
  for (const k of ['certifiedBy', 'certifiedAt']) if (d[k] !== undefined && typeof d[k] !== 'string') issues.push(`${path}.${k}: must be a string`);
}
export function validateOntology(raw: unknown): Ontology {
  const issues: string[] = [];
  if (!isObj(raw)) throw new OntologyError(['top level must be a JSON object']);
  if (raw.version !== 1) issues.push('version: must be 1');
  if (raw.revision !== undefined && !(Number.isInteger(raw.revision) && (raw.revision as number) >= 0)) issues.push('revision: must be an integer >= 0');
  if (typeof raw.name !== 'string' || !raw.name) issues.push('name: required string');
  const ents = isObj(raw.entities) ? raw.entities : (issues.push('entities: required object'), {});
  const joins = raw.joins === undefined ? {} : isObj(raw.joins) ? raw.joins : (issues.push('joins: must be an object'), {});
  const dims = isObj(raw.dimensions) ? raw.dimensions : (issues.push('dimensions: required object'), {});
  const mets = isObj(raw.metrics) ? raw.metrics : (issues.push('metrics: required object'), {});
  const gov = isObj(raw.governance) ? raw.governance : {};
  const excludedCols = new Set<string>(Array.isArray(gov.excludeColumns) ? (gov.excludeColumns as string[]) : []);
  const excludedTables = new Set<string>(Array.isArray(gov.excludeTables) ? (gov.excludeTables as string[]) : []);
  for (const c of excludedCols) if (!/^\w+\.\w+(?: \w+)*$/.test(c)) issues.push(`governance.excludeColumns: "${c}" must be "table.column"`);
  const tableOf = (ent: string): string | undefined => { const e = ownEntry(ents, ent); return isObj(e) ? (e as { table?: string }).table : undefined; };
  const colAllowed = (ent: string, col: string, path: string): void => { const t = tableOf(ent); if (t && excludedCols.has(`${t}.${col}`)) issues.push(`${path}: column ${t}.${col} is excluded by governance`); };
  const refOk = (ref: string, path: string): void => { const [e, c] = ref.split('.'); if (!e || !c || !isObj(ownEntry(ents, e))) { issues.push(`${path}: unknown entity in "${ref}"`); return; } colAllowed(e, c, path); };

  for (const [kind, all] of [['entities', ents], ['joins', joins], ['dimensions', dims], ['metrics', mets]] as const) if (Object.prototype.hasOwnProperty.call(all, RESERVED)) issues.push(`${kind}.${RESERVED}: that name cannot be used`);
  for (const [id, e] of Object.entries(ents)) {
    const p = `entities.${id}`; if (!ID.test(id)) issues.push(`${p}: id must be an identifier`);
    if (!isObj(e)) { issues.push(`${p}: must be an object`); continue; }
    trustOk(e, p, issues);
    if (typeof e.table !== 'string' || !ID.test(e.table)) issues.push(`${p}.table: required identifier`); else if (excludedTables.has(e.table)) issues.push(`${p}.table: ${e.table} is excluded by governance`);
    if (typeof e.primaryKey !== 'string') issues.push(`${p}.primaryKey: required`); else for (const pk of e.primaryKey.split(',')) colAllowed(id, pk.trim(), `${p}.primaryKey`);
  }
  for (const [id, j] of Object.entries(joins)) {
    const p = `joins.${id}`; if (!isObj(j)) { issues.push(`${p}: must be an object`); continue; }
    trustOk(j, p, issues);
    for (const side of ['from', 'to'] as const) if (typeof j[side] !== 'string' || !isObj(ownEntry(ents, j[side]))) issues.push(`${p}.${side}: unknown entity "${String(j[side])}"`);
    if (!Array.isArray(j.on) || !j.on.length) { issues.push(`${p}.on: needs at least one {left,right} key pair`); continue; }
    (j.on as Array<Record<string, unknown>>).forEach((o, i) => { if (typeof o?.left !== 'string' || typeof o?.right !== 'string') { issues.push(`${p}.on[${i}]: needs left and right column names`); return; } colAllowed(j.from as string, o.left, `${p}.on[${i}].left`); colAllowed(j.to as string, o.right, `${p}.on[${i}].right`); if (o.normalize !== undefined && (typeof o.normalize !== 'string' || !isObj(ownEntry(dims, o.normalize)))) issues.push(`${p}.on[${i}].normalize: unknown dimension "${String(o.normalize)}"`); });
    if (isObj(j.asof)) { if (typeof j.asof.right !== 'string') issues.push(`${p}.asof.right: required column`); if (j.asof.left !== undefined) refOk(String(j.asof.left), `${p}.asof.left`); }
  }
  for (const [id, d] of Object.entries(dims)) {
    const p = `dimensions.${id}`; if (!isObj(d)) { issues.push(`${p}: must be an object`); continue; }
    trustOk(d, p, issues);
    if (typeof d.entity !== 'string' || !isObj(ownEntry(ents, d.entity))) { issues.push(`${p}.entity: unknown entity "${String(d.entity)}"`); continue; }
    if (typeof d.column !== 'string') issues.push(`${p}.column: required`); else colAllowed(d.entity, d.column, p);
    if (!['string', 'number', 'date'].includes(String(d.type))) issues.push(`${p}.type: must be string|number|date`);
    if (d.type === 'number' && d.unit !== undefined && typeof d.unit !== 'string') issues.push(`${p}.unit: must be a string`);
  }
  for (const [id, m] of Object.entries(mets)) {
    const p = `metrics.${id}`; if (!isObj(m)) { issues.push(`${p}: must be an object`); continue; }
    trustOk(m, p, issues);
    if (typeof m.base !== 'string' || !isObj(ownEntry(ents, m.base))) issues.push(`${p}.base: unknown entity "${String(m.base)}"`);
    if (!AGGS.includes(String(m.agg))) issues.push(`${p}.agg: must be one of ${AGGS.join('|')}`);
    if (m.agg !== 'count' && m.expr === undefined) issues.push(`${p}.expr: required for agg ${String(m.agg)}`);
    if (m.expr !== undefined) { exprOk(m.expr, `${p}.expr`, issues); for (const r of exprRefs(m.expr as Expr)) refOk(r, `${p}.expr`); }
    if (!Array.isArray(m.synonyms) || !m.synonyms.length) issues.push(`${p}.synonyms: at least one phrase`);
    for (const jn of (Array.isArray(m.joins) ? m.joins : []) as string[]) if (!isObj(ownEntry(joins, jn))) issues.push(`${p}.joins: unknown join "${jn}"`);
    for (const [i, w] of ((Array.isArray(m.where) ? m.where : []) as Array<Record<string, unknown>>).entries()) {
      if (!isObj(ownEntry(dims, String(w.dimension)))) issues.push(`${p}.where[${i}]: unknown dimension "${String(w.dimension)}"`);
      if (!OPS.includes(String(w.op))) issues.push(`${p}.where[${i}].op: unknown filter operator "${String(w.op)}" (one of ${OPS.join('|')})`);
    }
    if (m.time !== undefined && !(isObj(ownEntry(dims, String(m.time))) && (ownEntry(dims, String(m.time)) as { type?: string }).type === 'date')) issues.push(`${p}.time: "${String(m.time)}" must be a date dimension`);
  }
  for (const [id, m] of Object.entries(mets)) if (isObj(m) && m.timeCandidates !== undefined && !(Array.isArray(m.timeCandidates) && (m.timeCandidates as unknown[]).every((d) => isObj(ownEntry(dims, String(d))) && (ownEntry(dims, String(d)) as { type?: string }).type === 'date'))) issues.push(`metrics.${id}.timeCandidates: must be a list of date dimensions`);
  const t = isObj(raw.time) ? raw.time : {};
  if (t.fiscalYearStartMonth !== undefined && !(Number.isInteger(t.fiscalYearStartMonth) && (t.fiscalYearStartMonth as number) >= 1 && (t.fiscalYearStartMonth as number) <= 12)) issues.push('time.fiscalYearStartMonth: integer 1-12');
  if (t.defaultQuarter !== undefined && !['calendar', 'fiscal'].includes(String(t.defaultQuarter))) issues.push('time.defaultQuarter: calendar|fiscal');
  if (issues.length) throw new OntologyError(issues);
  return raw as unknown as Ontology;
}
export function loadOntology(file: string): Ontology {
  let raw: unknown; try { raw = JSON.parse(fs.readFileSync(file, 'utf8')); } catch (e) { throw new OntologyError([`${file}: ${(e as Error).message}`]); }
  return validateOntology(raw);
}

// ───────────── helpers over a validated ontology ─────────────
export const DEFAULT_MAX_ROWS = 100_000; export const DEFAULT_TIMEOUT_MS = 30_000;
export const maxRows = (o: Ontology): number => o.governance?.maxRows ?? DEFAULT_MAX_ROWS;
export const timeoutMs = (o: Ontology): number => o.governance?.timeoutMs ?? DEFAULT_TIMEOUT_MS;
export const entityTable = (o: Ontology, ent: string): string => o.entities[ent]!.table;
export function isExcluded(o: Ontology, table: string, column?: string): boolean {
  const g = o.governance; if (!g) return false;
  if (g.excludeTables?.includes(table)) return true;
  return column !== undefined && !!g.excludeColumns?.includes(`${table}.${column}`);
}
/** One-line human definition of a metric (shown as the "definition used"). */
export function exprText(e: Expr | undefined): string {
  if (e === undefined) return '*'; if (typeof e !== 'object') return String(e);
  const [op, args] = Object.entries(e)[0] as [string, Expr[]]; const sym = { add: '+', sub: '-', mul: '*', div: '/' }[op]!;
  return '(' + args.map(exprText).join(` ${sym} `) + ')';
}
export function metricText(o: Ontology, id: string): string {
  const m: Metric = o.metrics[id]!; const parts = [`${m.agg.toUpperCase()}(${exprText(m.expr)})`, `over ${m.base}`];
  if (m.joins?.length) parts.push('via ' + m.joins.map((j) => { const d = o.joins![j]!; return `${d.from}->${d.to}`; }).join(', '));
  if (m.where?.length) parts.push('where ' + m.where.map((w) => `${w.dimension} ${w.op === 'in' ? 'IN' : '='} ${JSON.stringify(w.value)}`).join(' AND '));
  if (m.unit) parts.push(`[${m.unit}]`); return parts.join(' ');
}
