// Test helpers: a neutral synthetic SQLite database (tubes, orders, scrap events, operators) built with the built-in node:sqlite, and a tree snapshot.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { loadSqlite } from '../src/sqlite.js';

export const PLANTED_SECRET = 'PLANTED-SECRET-VALUE-9f3a1c';
type Db = { exec(s: string): void; prepare(s: string): { run(...a: unknown[]): void }; close(): void };

/** tubes(id, material, od_in, wall_in), orders(id, tube_id, qty, ordered_at), scrap_events(id, order_id, reason, qty, unit_cost_usd, scrapped_at), operators(id, name, api_token = a planted secret) */
export async function makeShopDb(file: string, o: { wal?: boolean } = {}): Promise<void> {
  const { DatabaseSync } = (await loadSqlite()) as unknown as { DatabaseSync: new (p: string) => Db };
  const db = new DatabaseSync(file);
  if (o.wal) db.exec('PRAGMA journal_mode=wal');
  db.exec(`CREATE TABLE tubes (id INTEGER PRIMARY KEY, material TEXT, od_in REAL, wall_in REAL);
CREATE TABLE orders (id INTEGER PRIMARY KEY, tube_id INTEGER, qty INTEGER, ordered_at TEXT);
CREATE TABLE scrap_events (id INTEGER PRIMARY KEY, order_id INTEGER, reason TEXT, qty INTEGER, unit_cost_usd REAL, scrapped_at TEXT);
CREATE TABLE operators (id INTEGER PRIMARY KEY, name TEXT, api_token TEXT);`);
  const ins = (t: string, rows: unknown[][]) => { const n = rows[0]!.length; const st = db.prepare(`INSERT INTO ${t} VALUES (${Array(n).fill('?').join(',')})`); for (const r of rows) st.run(...r); };
  ins('tubes', [[1, '4130', 2.5, 0.12], [2, '304', 1.5, 0.065], [3, '6061', 3, 0.125], [4, '4130', 4.5, 0.25]]);
  ins('orders', [[1, 1, 40, '2026-01-05'], [2, 2, 25, '2026-01-20'], [3, 3, 60, '2026-02-02'], [4, 4, 12, '2026-02-18'], [5, 1, 30, '2026-03-03'], [6, 2, 18, '2026-03-21']]);
  ins('scrap_events', [[1, 1, 'dross', 3, 11.5, '2026-01-06'], [2, 1, 'bad_bend', 2, 11.5, '2026-01-08'], [3, 2, 'dross', 4, 7.25, '2026-01-22'], [4, 3, 'material_defect', 5, 9, '2026-02-05'], [5, 4, 'bad_bend', 1, 22, '2026-02-20'], [6, 5, 'dross', 6, 11.5, '2026-03-04'], [7, 6, 'drop_off', 2, 7.25, '2026-03-22'], [8, 3, 'dross', 3, 9, '2026-03-30']]);
  ins('operators', [[1, 'A. Operator', PLANTED_SECRET], [2, 'B. Operator', PLANTED_SECRET + '-2']]);
  db.close();
}

/** every file under `dir` (relative path, size, mtime) — two snapshots being equal means nothing was created, changed or deleted */
export function snapshot(dir: string): string {
  const out: string[] = [];
  const walk = (d: string): void => { for (const e of fs.readdirSync(d, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1))) { const f = path.join(d, e.name); if (e.isDirectory()) { out.push(`${path.relative(dir, f)}/`); walk(f); } else { const s = fs.lstatSync(f); out.push(`${path.relative(dir, f)} ${s.size} ${s.mtimeMs}`); } } };
  walk(dir); return out.join('\n');
}
export const sha = (f: string): string => crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex');
/** every file under `dir` concatenated (for "this value appears nowhere in anything that was written") */
export function allText(dir: string): string {
  const out: string[] = []; const walk = (d: string): void => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const f = path.join(d, e.name); if (e.isDirectory()) walk(f); else out.push(fs.readFileSync(f, 'utf8')); } }; walk(dir); return out.join('\n');
}
