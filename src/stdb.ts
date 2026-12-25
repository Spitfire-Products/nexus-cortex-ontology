// SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Spitfire-Commercial
// Copyright (c) 2025-2026 Spitfire Products. See LICENSE and LICENSE-COMMERCIAL.md.
/**
 * SpacetimeDB adapter over the HTTP SQL endpoint: POST <host>/v1/database/<db>/sql, body = the SQL text.
 * STDB SQL is `SELECT cols FROM t [WHERE pred] [LIMIT n]` + `COUNT(*)` only, so only simple filters are pushed down; everything else
 * (joins, grouping, SUM/AVG/MIN/MAX) happens in code. READ-ONLY by construction: every statement must be a single SELECT.
 * The bearer token is read at runtime from the SpacetimeDB CLI config and is NEVER logged, returned or put in an error message.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { DataSource, FetchOptions, Row, WhereClause } from './types.js';
import { applyWhere, project, quoted, renderSelect, renderWhere } from './util.js';

export class StdbError extends Error { constructor(public readonly code: 'auth' | 'not_found' | 'bad_query' | 'server' | 'network' | 'refused' | 'decode', message: string) { super(message); this.name = 'StdbError'; } }

/** ~/.config/spacetime/cli.toml -> spacetimedb_token (tiny hand parser; the token never leaves this function except into the Authorization header) */
export function readCliToken(file = path.join(os.homedir(), '.config', 'spacetime', 'cli.toml')): string | undefined {
  try { const m = /^\s*spacetimedb_token\s*=\s*["']([^"']+)["']/m.exec(fs.readFileSync(file, 'utf8')); return m?.[1]; } catch { return undefined; }
}

/** Only a single SELECT statement is ever sent. Throws StdbError('refused') otherwise. */
export function assertSelectOnly(sql: string): string {
  const s = sql.trim().replace(/;\s*$/, '');
  if (!/^select\s/i.test(s)) throw new StdbError('refused', 'only SELECT statements are allowed');
  // (strings and quoted identifiers are not keywords: a column may be named "update"; one pass, so that a quote inside the other is not taken for a start)
  const bare = s.replace(/'(?:[^']|'')*'|"(?:[^"]|"")*"/g, "''");
  if (bare.includes(';')) throw new StdbError('refused', 'multiple statements are not allowed');
  if (/\b(insert|update|delete|drop|alter|create|truncate|grant|revoke|call|exec|execute|replace|attach|pragma)\b/i.test(bare)) throw new StdbError('refused', 'write / DDL keywords are not allowed');
  return s;
}

type AType = { Sum?: { variants: Array<{ name?: unknown; algebraic_type?: AType }> }; Product?: { elements: Array<{ name?: unknown; algebraic_type?: AType }> } } & Record<string, unknown>;
const nameOf = (n: unknown): string | undefined => (typeof n === 'string' ? n : Array.isArray(n) && n[0] === 0 && typeof n[1] === 'string' ? n[1] : n && typeof n === 'object' && 'some' in n ? String((n as { some: unknown }).some) : undefined);

/** Decode one STDB value. With type info Option/Timestamp are decoded exactly; without it the documented Option wire shapes are recognised. */
export function decodeValue(v: unknown, t?: AType): unknown {
  if (t?.Sum) {
    const names = t.Sum.variants.map((x) => nameOf(x.name));
    if (names.length === 2 && names.includes('some') && names.includes('none')) {
      if (Array.isArray(v) && typeof v[0] === 'number') { const vr = t.Sum.variants[v[0]]; if (nameOf(vr?.name) === 'none') return null; return decodeValue(v[1], vr?.algebraic_type); }
      if (v && typeof v === 'object' && 'some' in v) return decodeValue((v as { some: unknown }).some, t.Sum.variants.find((x) => nameOf(x.name) === 'some')?.algebraic_type);
      if (v && typeof v === 'object' && 'none' in v) return null;
    }
    return v;
  }
  if (t?.Product?.elements.length === 1 && nameOf(t.Product.elements[0]!.name) === '__timestamp_micros_since_unix_epoch__') {
    const micros = Array.isArray(v) ? v[0] : v; return typeof micros === 'number' || typeof micros === 'string' ? new Date(Number(micros) / 1000).toISOString() : v;
  }
  if (!t && Array.isArray(v) && v.length === 2) { if (v[0] === 0) return v[1]; if (v[0] === 1 && Array.isArray(v[1]) && v[1].length === 0) return null; }
  return v;
}

/** First statement of an STDB SQL response -> row objects keyed by column name. */
export function decodeResult(json: unknown): { columns: string[]; rows: Row[] } {
  const stmt = Array.isArray(json) ? json[0] : json;
  const elements = (stmt as { schema?: { elements?: Array<{ name?: unknown; algebraic_type?: AType }> } } | undefined)?.schema?.elements;
  const rawRows = (stmt as { rows?: unknown[][] } | undefined)?.rows;
  if (!elements || !Array.isArray(rawRows)) throw new StdbError('decode', 'unexpected response shape (no schema.elements / rows)');
  const columns = elements.map((e, i) => nameOf(e.name) ?? `col${i}`);
  return { columns, rows: rawRows.map((r) => { const o: Row = {}; columns.forEach((c, i) => { o[c] = decodeValue(r[i], elements[i]!.algebraic_type); }); return o; }) };
}

export interface StdbOptions {
  database: string; host?: string; /** explicit token (tests); default: read from the CLI config at first use */ token?: string; tokenFile?: string;
  fetchImpl?: typeof fetch; /** table allow-list (otherwise the /schema endpoint is tried) */ tables?: string[]; maxPushedIn?: number;
}

export class StdbHttpSource implements DataSource {
  readonly kind = 'stdb-http'; readonly statements: string[] = [];
  private colCache = new Map<string, string[]>();
  constructor(private readonly o: StdbOptions) { if (!/^[A-Za-z0-9_-]+$/.test(o.database)) throw new StdbError('refused', 'unsafe database name'); }
  private get base(): string { return `${(this.o.host ?? 'https://maincloud.spacetimedb.com').replace(/\/$/, '')}/v1/database/${encodeURIComponent(this.o.database)}`; }
  private headers(): Record<string, string> {
    const token = this.o.token ?? readCliToken(this.o.tokenFile); const h: Record<string, string> = { 'Content-Type': 'text/plain' };
    if (token) h['Authorization'] = `Bearer ${token}`; return h;
  }
  /** run ONE select statement; returns decoded rows */
  async sql(text: string): Promise<{ columns: string[]; rows: Row[] }> {
    const sql = assertSelectOnly(text); this.statements.push(sql);
    let res: Response;
    try { res = await (this.o.fetchImpl ?? fetch)(`${this.base}/sql`, { method: 'POST', headers: this.headers(), body: sql }); }
    catch (e) { throw new StdbError('network', `request failed: ${(e as Error).message}`); }
    const body = await res.text();
    if (!res.ok) {
      const msg = body.slice(0, 300).replace(/\s+/g, ' ');
      if (res.status === 401 || res.status === 403) throw new StdbError('auth', `not authorised for ${this.o.database} (HTTP ${res.status})`);
      if (res.status === 404) throw new StdbError('not_found', `database ${this.o.database} not found (HTTP 404)`);
      if (res.status >= 500) throw new StdbError('server', `server error (HTTP ${res.status}): ${msg}`);
      throw new StdbError('bad_query', `query rejected (HTTP ${res.status}): ${msg}`);
    }
    let json: unknown; try { json = JSON.parse(body); } catch { throw new StdbError('decode', 'response was not JSON'); }
    return decodeResult(json);
  }
  async count(table: string, where: WhereClause[] = []): Promise<number> {
    const w = where.length ? ' WHERE ' + where.map(renderWhere).join(' AND ') : '';
    const r = await this.sql(`SELECT COUNT(*) AS n FROM ${quoted(table)}${w}`); return Number(r.rows[0]?.['n'] ?? Object.values(r.rows[0] ?? {})[0] ?? 0);
  }
  async tables(): Promise<string[]> {
    if (this.o.tables) return this.o.tables;
    let res: Response; try { res = await (this.o.fetchImpl ?? fetch)(`${this.base}/schema?version=9`, { headers: this.headers() }); } catch (e) { throw new StdbError('network', (e as Error).message); }
    if (!res.ok) throw new StdbError('server', `could not list tables (HTTP ${res.status}); pass an explicit table list`);
    const j = (await res.json()) as { tables?: Array<{ name?: string }> }; return (j.tables ?? []).map((t) => t.name).filter((n): n is string => !!n);
  }
  async columns(table: string): Promise<string[]> {
    const hit = this.colCache.get(table); if (hit) return hit;
    const r = await this.sql(`SELECT * FROM ${quoted(table)} LIMIT 0`); this.colCache.set(table, r.columns); return r.columns;
  }
  /** columns the server refused a literal for (Option<T> columns: STDB cannot compare them with a plain literal) — never pushed down again */
  private noPush = new Map<string, Set<string>>();
  async fetch(table: string, opts: FetchOptions = {}): Promise<Row[]> {
    const maxIn = this.o.maxPushedIn ?? 100; const all = opts.where ?? [];
    const skip = this.noPush.get(table) ?? new Set<string>();
    let pushed = all.filter((w) => w.op !== 'neq' && !skip.has(w.col) && !(w.op === 'in' && (w.value as unknown[]).length > maxIn));
    for (let attempt = 0; ; attempt++) {
      const everythingPushed = pushed.length === all.length;
      const sql = renderSelect(table, opts.columns, pushed, everythingPushed ? opts.limit : undefined);
      try {
        const { rows } = await this.sql(sql);
        let out = applyWhere(rows, all); if (opts.limit !== undefined) out = out.slice(0, opts.limit); return out.map((r) => project(r, opts.columns));
      } catch (e) {
        // "The literal expression `X` cannot be parsed as type `(some: U64 | none: ())`": the column is Option<T>. Find the clause, stop pushing it, retry (the full WHERE is still applied in code).
        const lit = e instanceof StdbError && e.code === 'bad_query' ? /literal expression `([^`]+)` cannot be parsed as type `\(some:/.exec(e.message)?.[1] : undefined;
        const bad = lit === undefined ? undefined : pushed.find((w) => [w.value].flat().some((v) => String(v) === lit));
        if (!bad || attempt >= 4) throw e;
        (this.noPush.get(table) ?? this.noPush.set(table, new Set()).get(table)!).add(bad.col);
        pushed = pushed.filter((w) => w.col !== bad.col);
      }
    }
  }
}
