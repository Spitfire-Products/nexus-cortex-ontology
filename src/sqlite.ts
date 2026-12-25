// SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Spitfire-Commercial
// Copyright (c) 2025-2026 Spitfire Products. See LICENSE and LICENSE-COMMERCIAL.md.
/** SQLite adapter over the built-in `node:sqlite` (Node >= 22.5; no native dependency). Opened READ-ONLY and without side effects; only parameterised SELECTs with validated identifiers. */
import fs from 'node:fs';
import { pathToFileURL } from 'node:url';
import type { DataSource, FetchOptions, Row, WhereClause } from './types.js';
import { ident } from './util.js';

interface Db { prepare(sql: string): { all(...p: unknown[]): unknown[] }; exec(sql: string): void; close(): void; }
const SQLITE = 'node:sqlite'; // variable specifier: the module only exists on Node >= 22.5, and old @types/node do not know it
const SYM: Record<string, string> = { eq: '=', neq: '<>', gt: '>', gte: '>=', lt: '<', lte: '<=' };

/** 0.2.11: every identifier is quoted, so that a reserved word can name a table or column. Backticks, not "…": SQLite reads an unknown "name" as the TEXT 'name' instead of failing */
const q = (s: string): string => `\`${ident(s)}\``;

/** process.getBuiltinModule (Node >= 22.3) sidesteps bundler/test-runner resolution of the newer `node:sqlite` builtin; plain import is the fallback */
export async function loadSqlite(): Promise<{ DatabaseSync: new (p: string, o?: { readOnly?: boolean }) => Db }> {
  // Node prints "ExperimentalWarning: SQLite is an experimental feature" on the FIRST load of the builtin; in a terminal UI that line lands in the
  // middle of the screen. Only that one warning is dropped, only while the module loads; every other warning passes through untouched.
  const emit = process.emitWarning;
  process.emitWarning = ((w: string | Error, ...rest: unknown[]): void => {
    if (/SQLite is an experimental feature/i.test(typeof w === 'string' ? w : w?.message ?? '')) return;
    (emit as (...a: unknown[]) => void).call(process, w, ...rest);
  }) as typeof process.emitWarning;
  try {
    const g = (process as unknown as { getBuiltinModule?: (id: string) => unknown }).getBuiltinModule; const m = g?.call(process, SQLITE); if (m) return m as never;
    return (await import(SQLITE)) as never;
  } finally { process.emitWarning = emit; }
}
export async function sqliteAvailable(): Promise<boolean> { try { await loadSqlite(); return true; } catch { return false; } }

/** the first 16 bytes of every SQLite 3 database file */
export const SQLITE_MAGIC = 'SQLite format 3\0';
export interface SqliteHeader { isSqlite: boolean; /** header bytes 18/19 are both 2: the database is in WAL journal mode */ wal: boolean; size: number; }
/** Read the 100-byte database header (and nothing else). Never throws: an unreadable / short / foreign file is `isSqlite: false`. */
export function readSqliteHeader(file: string): SqliteHeader {
  let fd = -1;
  try {
    fd = fs.openSync(file, 'r'); const size = fs.fstatSync(fd).size; const b = Buffer.alloc(100); const n = fs.readSync(fd, b, 0, 100, 0);
    if (n < 100 || b.subarray(0, 16).toString('latin1') !== SQLITE_MAGIC) return { isSqlite: false, wal: false, size };
    return { isSqlite: true, wal: b[18] === 2 && b[19] === 2, size };
  } catch { return { isSqlite: false, wal: false, size: 0 }; } finally { if (fd >= 0) try { fs.closeSync(fd); } catch { /* */ } }
}

export type SqliteOpenPlan = { ok: true; /** open through the URI `?mode=ro&immutable=1` (no locking, no -shm/-wal) */ immutable: boolean; wal: boolean } | { ok: false; reason: string };
const sizeOf = (f: string): number => { try { return fs.statSync(f).size; } catch { return -1; } };
/**
 * HOW A FILE IS OPENED, and why (verified against node:sqlite on Node 22): `new DatabaseSync(file, { readOnly: true })` creates nothing for a
 * rollback-journal database, but for a database in WAL mode it CREATES `<file>-shm` and `<file>-wal` next to it and leaves them there. This plan
 * decides, without opening anything, how to avoid that:
 *  - not WAL: the plain read-only open (creates nothing);
 *  - WAL with neither `-wal` nor `-shm` beside it (or an empty `-wal` and no `-shm`): the database is at rest, so it is opened through the
 *    `file:…?mode=ro&immutable=1` URI, which uses no shared-memory file at all;
 *  - WAL with BOTH `-wal` and `-shm` (an application has it open): the plain read-only open — both files already exist, so nothing is created;
 *  - WAL with exactly one of them (a crashed or half-closed writer): REFUSED — opening would create the other file, or (immutable) miss unmerged writes.
 */
export function planSqliteOpen(file: string): SqliteOpenPlan {
  const h = readSqliteHeader(file); if (!h.isSqlite || !h.wal) return { ok: true, immutable: false, wal: false };
  const walSize = sizeOf(`${file}-wal`); const shmSize = sizeOf(`${file}-shm`);
  if (walSize >= 0 && shmSize >= 0) return { ok: true, immutable: false, wal: true };
  if (shmSize < 0 && (walSize <= 0)) return { ok: true, immutable: true, wal: true };
  return { ok: false, reason: `${file} is in WAL mode and has a ${walSize >= 0 ? 'write-ahead log (-wal) but no shared-memory file (-shm)' : 'shared-memory file (-shm) but no write-ahead log (-wal)'} beside it, which means an application did not close it cleanly. Opening it would create files next to your database or miss recent writes, so it is refused. Close the application that uses it (or work on a copy), then try again.` };
}

export class SqliteSource implements DataSource {
  readonly kind = 'sqlite';
  private constructor(private readonly db: Db) {}
  /** open an existing database file read-only (the safe default; see planSqliteOpen — nothing is created next to it), or wrap an already-open DatabaseSync (tests build an in-memory one) */
  static async open(fileOrDb: string | Db): Promise<SqliteSource> {
    if (typeof fileOrDb !== 'string') return new SqliteSource(fileOrDb);
    const { DatabaseSync } = await loadSqlite();
    const plan = planSqliteOpen(fileOrDb); if (!plan.ok) throw new Error(plan.reason);
    const db = new DatabaseSync(plan.immutable ? `${pathToFileURL(fs.realpathSync(fileOrDb)).href}?mode=ro&immutable=1` : fileOrDb, { readOnly: true });
    try { db.exec('PRAGMA query_only = 1'); } catch (e) { db.close(); throw e; }   // belt and braces: even a future change of the open flags could not let a statement write
    return new SqliteSource(db);
  }
  async tables(): Promise<string[]> { return (this.db.prepare("SELECT name FROM sqlite_master WHERE type IN ('table','view') AND name NOT LIKE 'sqlite_%'").all() as Array<{ name: string }>).map((r) => r.name); }
  async count(table: string): Promise<number> { return Number((this.db.prepare(`SELECT COUNT(*) AS n FROM ${q(table)}`).all() as Array<{ n: unknown }>)[0]!.n); }
  async columns(table: string): Promise<string[]> { return (this.db.prepare(`PRAGMA table_info(${q(table)})`).all() as Array<{ name: string }>).map((r) => r.name); }
  async distinct(table: string, column: string, limit: number): Promise<unknown[]> {
    const c = q(column); return (this.db.prepare(`SELECT DISTINCT ${c} AS v FROM ${q(table)} ORDER BY ${c} LIMIT ${Math.max(1, Math.floor(limit))}`).all() as Array<{ v: unknown }>).map((r) => r.v);
  }
  async columnType(table: string, column: string): Promise<string | undefined> { return (this.db.prepare(`PRAGMA table_info(${q(table)})`).all() as Array<{ name: string; type?: string }>).find((r) => r.name === column)?.type || undefined; }
  async fetch(table: string, opts: FetchOptions = {}): Promise<Row[]> {
    const params: unknown[] = []; const conds = (opts.where ?? []).map((w: WhereClause) => {
      const c = q(w.col);
      if (w.op === 'in') { const vs = w.value as unknown[]; if (!vs.length) return '0'; params.push(...vs); return `${c} IN (${vs.map(() => '?').join(',')})`; }
      params.push(w.value); return `${c} ${SYM[w.op]} ?`;
    });
    const cols = opts.columns?.length ? opts.columns.map(q).join(', ') : '*';
    const sql = `SELECT ${cols} FROM ${q(table)}${conds.length ? ' WHERE ' + conds.join(' AND ') : ''}${opts.limit !== undefined ? ` LIMIT ${Math.max(0, Math.floor(opts.limit))}` : ''}`;
    return this.db.prepare(sql).all(...params) as Row[];
  }
  close(): void { this.db.close(); }
}
