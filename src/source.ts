// SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Spitfire-Commercial
// Copyright (c) 2025-2026 Spitfire Products. See LICENSE and LICENSE-COMMERCIAL.md.
/** DataSource adapters that need no I/O (memory) and the guard that enforces governance on every fetch. */
import type { DataSource, FetchOptions, Ontology, Row } from './types.js';
import { applyWhere, project, renderSelect } from './util.js';
import { isExcluded, maxRows } from './ontology.js';

export type { DataSource, FetchOptions } from './types.js';

const isBlank = (v: unknown): boolean => v === null || v === undefined || v === '';
/** how many rows a source without its own `distinct` is read for; a longer column cannot be told */
const DISTINCT_ROWS = 100_000;
/** the distinct values of a column, "no value" first, at most `limit`: the source's own query, else the column read whole */
export async function distinctOf(source: DataSource, table: string, column: string, limit: number, maxRead: number = DISTINCT_ROWS): Promise<unknown[]> {
  if (source.distinct) return source.distinct(table, column, limit);
  const rows = await source.fetch(table, { columns: [column], limit: maxRead + 1 }); if (rows.length > maxRead) throw new Error(`the column holds more than ${maxRead} rows, too many to read for this check`);
  const seen = [...new Set(rows.map((r) => r[column]))]; return [...seen.filter(isBlank), ...seen.filter((v) => !isBlank(v))].slice(0, limit);
}

/** In-memory tables (arrays of row objects): tests, fixtures, small exports. */
export class MemorySource implements DataSource {
  readonly kind = 'memory';
  constructor(private readonly data: Record<string, Row[]>, private readonly schema: Record<string, string[]> = {}) {}
  async tables(): Promise<string[]> { return Object.keys(this.data); }
  async columns(table: string): Promise<string[]> {
    if (this.schema[table]) return this.schema[table]!; const rows = this.data[table]; if (!rows) throw new Error(`no such table: ${table}`);
    const s = new Set<string>(); for (const r of rows.slice(0, 200)) for (const k of Object.keys(r)) s.add(k); return [...s];
  }
  async fetch(table: string, opts: FetchOptions = {}): Promise<Row[]> {
    const rows = this.data[table]; if (!rows) throw new Error(`no such table: ${table}`);
    let out = applyWhere(rows, opts.where); if (opts.limit !== undefined) out = out.slice(0, opts.limit); return out.map((r) => project(r, opts.columns));
  }
  /** a copy without some tables (used to exercise the UNANSWERABLE path) */
  without(...tables: string[]): MemorySource { const d = { ...this.data }; for (const t of tables) delete d[t]; return new MemorySource(d); }
}

export interface FetchRecord { table: string; columns: string[]; sql: string; rows: number; /** 0.2.0: `answer` = a statement of the question's own plan; `values` = the one-time sampling of value spellings (an engine's first question). `sources` of an answer cites the first kind. */ purpose: 'answer' | 'values'; }
/**
 * Wraps any source: refuses excluded tables/columns, refuses `SELECT *` (explicit columns only), refuses tables outside the ontology allow-list,
 * and keeps a log of every fetch (the audit trail + the proof that an excluded column was never selected).
 */
export class GuardedSource implements DataSource {
  readonly kind: string; readonly log: FetchRecord[] = []; /** what the next fetches are for (the engine sets 'values' while it samples spellings) */ purpose: 'answer' | 'values' = 'answer'; private readonly allowed: Map<string, Set<string>>;
  constructor(private readonly inner: DataSource, private readonly ont: Ontology) {
    this.kind = inner.kind; this.allowed = new Map();
    for (const e of Object.values(ont.entities)) if (!this.allowed.has(e.table)) this.allowed.set(e.table, new Set());
    const add = (ent: string, col: string): void => { this.allowed.get(ont.entities[ent]!.table)?.add(col); };
    for (const e of Object.entries(ont.entities)) for (const pk of e[1].primaryKey.split(',')) add(e[0], pk.trim());
    for (const d of Object.values(ont.dimensions)) add(d.entity, d.column);
    for (const j of Object.values(ont.joins ?? {})) { for (const o of j.on) { add(j.from, o.left); add(j.to, o.right); } if (j.asof) add(j.to, j.asof.right); }
    const refs = (e: unknown): string[] => (typeof e === 'string' ? [e] : e && typeof e === 'object' ? Object.values(e)[0]!.flatMap(refs) : []) as string[];
    for (const m of Object.values(ont.metrics)) for (const r of refs(m.expr)) { const [en, c] = r.split('.'); if (en && c && ont.entities[en]) add(en, c); }
    for (const j of Object.values(ont.joins ?? {})) if (j.asof?.left) { const [en, c] = j.asof.left.split('.'); if (en && c && ont.entities[en]) add(en, c); }
  }
  tables(): Promise<string[]> { return this.inner.tables().then((t) => t.filter((x) => this.allowed.has(x) && !isExcluded(this.ont, x))); }
  async columns(table: string): Promise<string[]> { this.check(table); return (await this.inner.columns(table)).filter((c) => !isExcluded(this.ont, table, c)); }
  private check(table: string, cols: string[] = []): void {
    if (!this.allowed.has(table)) throw new Error(`refused: table ${table} is not in the ontology allow-list`);
    if (isExcluded(this.ont, table)) throw new Error(`refused: table ${table} is excluded by governance`);
    for (const c of cols) { if (isExcluded(this.ont, table, c)) throw new Error(`refused: column ${table}.${c} is excluded by governance`); if (!this.allowed.get(table)!.has(c)) throw new Error(`refused: column ${table}.${c} is not used by the ontology`); }
  }
  /** 0.2.2: the check of what a column holds (governed like every fetch, logged as a `values` statement) */
  async distinct(table: string, column: string, limit: number): Promise<unknown[]> {
    this.check(table, [column]); const values = await distinctOf(this.inner, table, column, limit, maxRows(this.ont));
    this.log.push({ table, columns: [column], sql: `SELECT DISTINCT ${column} FROM ${table} LIMIT ${limit}`, rows: values.length, purpose: 'values' }); return values;
  }
  async columnType(table: string, column: string): Promise<string | undefined> { this.check(table, [column]); return this.inner.columnType?.(table, column); }
  async fetch(table: string, opts: FetchOptions = {}): Promise<Row[]> {
    if (!opts.columns?.length) throw new Error('refused: fetch must name its columns (no SELECT *)');
    this.check(table, [...opts.columns, ...(opts.where ?? []).map((w) => w.col)]);
    const rows = await this.inner.fetch(table, opts);
    this.log.push({ table, columns: [...opts.columns], sql: renderSelect(table, opts.columns, opts.where, opts.limit), rows: rows.length, purpose: this.purpose }); return rows;
  }
}
