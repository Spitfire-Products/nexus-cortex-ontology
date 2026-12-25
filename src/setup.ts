// SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Spitfire-Commercial
// Copyright (c) 2025-2026 Spitfire Products. See LICENSE and LICENSE-COMMERCIAL.md.
/**
 * SETUP CORE: find candidate data sources in a directory, connect one READ-ONLY (preview first), draft its ontology, approve the draft, list and remove sources,
 * and say which source a question asked from a directory would use. ONE implementation: the CLI (`nexus-ontology detect|connect|approve|remove|sources`), the MCP
 * configuration tools (`data_detect|data_connect|data_approve|data_remove`) and the harness all call these functions.
 *
 * What this module writes, and nothing else: the ontology config file (`~/.cortex/ontology.json`, `$ONTOLOGY_CONFIG`, or `<project>/.cortex/ontology.json`) and the
 * draft ontology files beside it (`ontology/<name>.draft.json`). It never creates, changes or deletes anything in or next to a user's database, and it never reads,
 * prints, logs or stores a secret value: detection reports the NAMES of connection variables only, a connection accepts no credentials (the stdb adapter reads the
 * SpacetimeDB CLI token at run time, as before), and the config file never holds one. Node built-ins only.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { configFiles, isNoDemo, loadConfig, openSource, pickSource, type OntologyConfig, type SourceEntry, type SourceSpec } from './config.js';
import { SCHEMA_ROWS, introspect, schemaFromSource, type SchemaInfo } from './introspect.js';
import { OntologyError, loadOntology, validateOntology } from './ontology.js';
import { SqliteSource, planSqliteOpen, readSqliteHeader, sqliteAvailable } from './sqlite.js';
import { assertSelectOnly } from './stdb.js';
import type { DataSource, Ontology } from './types.js';
import { DRAFTER_VERSION, VERSION } from './version.js';
import { defaultWho, mutateOntology } from './mutate.js';
import { ownEntry } from './util.js';

export type SetupErrorCode = 'bad-argument' | 'bad-path' | 'refused-path' | 'not-sqlite' | 'unsupported' | 'credentials-refused' | 'id-in-use' | 'already-added' | 'too-large' | 'corrupt-config' | 'read-only' | 'not-found' | 'not-a-draft' | 'invalid-draft' | 'draft-exists' | 'source-error' | 'write-failed' | 'no-ontology-file' | 'invalid-proposal' | 'proposal-not-found' | 'proposal-closed' | 'too-many-proposals' | 'not-certified' | 'no-audit';
/** Every failure of this module is one of these: a code to branch on and a message that is ready to show a person. */
export class SetupError extends Error { constructor(readonly code: SetupErrorCode, message: string) { super(message); this.name = 'SetupError'; } }

/** `ONTOLOGY_READONLY=1` (or `true`): the package refuses to change anything — used for sub-agents and headless runs. */
export function isReadOnly(env: NodeJS.ProcessEnv = process.env): boolean { const v = String(env['ONTOLOGY_READONLY'] ?? '').trim().toLowerCase(); return v === '1' || v === 'true'; }
export const needWritable = (env: NodeJS.ProcessEnv, what: string): void => { if (isReadOnly(env)) throw new SetupError('read-only', `The ontology is read-only here (ONTOLOGY_READONLY is set), so it will not ${what}. Run it from your own terminal or session to change the data connections.`); };

export interface Common { cwd?: string; env?: NodeJS.ProcessEnv; }
const homeDir = (env: NodeJS.ProcessEnv): string => /* CORTEX_HOME = the parent of .cortex, as in the harness and the librarian */ env['CORTEX_HOME'] || env['HOME'] || os.homedir();
const canon = (p: string): string => { try { return fs.realpathSync(p); } catch { return path.resolve(p); } };
const foldCase = process.platform === 'win32' || process.platform === 'darwin';
const same = (a: string, b: string): boolean => (foldCase ? a.toLowerCase() === b.toLowerCase() : a === b);
const isInside = (outer: string, inner: string): boolean => { const r = path.relative(outer, inner); return r === '' || (!r.startsWith('..') && !path.isAbsolute(r)); };
const inside = (outer: string, inner: string): boolean => (foldCase ? isInside(outer.toLowerCase(), inner.toLowerCase()) : isInside(outer, inner));

// ---------------------------------------------------------------------------------------------------------------------------------
// path validation (the same refusals the librarian applies to a directory)
// ---------------------------------------------------------------------------------------------------------------------------------
/** What is refused, and why; `validateDir` / `validateDbFile` enforce exactly this. */
export const REFUSED_PATHS: ReadonlyArray<{ what: string; why: string }> = [
  { what: 'a path that does not exist or cannot be read', why: 'there is nothing to look at' },
  { what: 'the filesystem root, your home directory itself, or any directory that contains it (detect only)', why: 'far too broad: pick the folder that holds the data' },
  { what: '~/.ssh, ~/.gnupg, ~/.aws, ~/.kube, ~/.docker, ~/.azure, ~/.password-store, ~/.config/gcloud and ~/.cortex (and anything inside them)', why: 'credentials, keys and the harness\'s own data' },
  { what: 'system directories: /etc /proc /sys /dev /boot /bin /sbin /lib* /run /root /usr/bin /usr/sbin /usr/lib* /var/lib /System /Library/Keychains /private/etc (and inside them); on Windows the Windows, Program Files and ProgramData directories', why: 'not user data, and some hold credentials' },
];
const POSIX_INSIDE = ['/etc', '/proc', '/sys', '/dev', '/boot', '/bin', '/sbin', '/lib', '/lib32', '/lib64', '/libx32', '/run', '/root', '/usr/bin', '/usr/sbin', '/usr/lib', '/usr/lib32', '/usr/lib64', '/usr/libexec', '/usr/local/bin', '/usr/local/sbin', '/var/run', '/var/lib', '/System', '/Library/Keychains', '/private/etc'];
const POSIX_EXACT = ['/usr', '/var', '/opt', '/tmp', '/mnt', '/media', '/srv', '/home', '/Users', '/Volumes', '/Applications', '/Library', '/private', '/private/var', '/private/tmp', '/usr/local', '/usr/share', '/var/log'];
const HOME_SENSITIVE = ['.ssh', '.gnupg', '.aws', '.kube', '.docker', '.azure', '.password-store', path.join('.config', 'gcloud'), '.cortex'];

function refusalFor(real: string, homes: string[], isDir: boolean): string | null {
  if (path.parse(real).root === real) return 'that is the filesystem root.';
  if (isDir) for (const h of homes) {
    if (same(h, real)) return 'that is your home directory itself: too broad and full of private files. Pick a folder inside it.';
    if (inside(real, h)) return 'that directory contains your home directory: too broad.';
  }
  const underHome = homes.some((h) => inside(h, real));
  for (const h of homes) for (const s of HOME_SENSITIVE) { if (inside(path.join(h, s), real)) return `${path.join('~', s)} holds credentials or the harness's own data; it is never used as a data source.`; }
  if (process.platform === 'win32') {
    const win = [process.env['SystemRoot'], process.env['ProgramFiles'], process.env['ProgramFiles(x86)'], process.env['ProgramData']].filter((x): x is string => !!x);
    for (const w of win) if (inside(w, real)) return `${w} is a system directory.`;
    return null;
  }
  if (!underHome) {
    if (isDir) for (const d of POSIX_EXACT) if (same(d, real)) return `${d} is a system directory that holds everything under it: pick the specific folder instead.`;
    for (const d of POSIX_INSIDE) if (inside(d, real)) return `${d} is a system directory, not user data.`;
  }
  return null;
}
const homesOf = (env: NodeJS.ProcessEnv): string[] => [...new Set([canon(homeDir(env)), canon(os.homedir())])];
function resolveInput(input: unknown, what: string, cwd: string, env: NodeJS.ProcessEnv): { abs: string; real: string } {
  if (typeof input !== 'string' || !input.trim()) throw new SetupError('bad-path', `${what} is required.`);
  let p = input.trim(); if (p.includes('\0') || p.length > 4096) throw new SetupError('bad-path', 'That is not a usable path.');
  if (/^[A-Za-z][A-Za-z0-9+.-]*:\/\//.test(p)) throw new SetupError('credentials-refused', 'That looks like a connection URL, not a file path. A connection string is never accepted (it may hold a password); only a SQLite file path or a SpacetimeDB database name can be connected.');
  if (p === '~' || p.startsWith('~/') || p.startsWith('~' + path.sep)) p = path.join(homeDir(env), p.slice(1));
  const abs = path.resolve(cwd, p);
  try { return { abs, real: fs.realpathSync(abs) }; } catch (e) { throw new SetupError('bad-path', (e as NodeJS.ErrnoException).code === 'ENOENT' ? `${abs} does not exist.` : `${abs} cannot be read (${(e as NodeJS.ErrnoException).code ?? 'error'}).`); }
}
/** Resolve and validate a directory to look in. Returns its REAL path or throws a SetupError. */
export function validateDir(input: unknown, o: Common = {}): string {
  const env = o.env ?? process.env; const { real } = resolveInput(input, 'A directory path', o.cwd ?? process.cwd(), env);
  let st: fs.Stats; try { st = fs.statSync(real); } catch { throw new SetupError('bad-path', `${real} cannot be read.`); }
  if (!st.isDirectory()) throw new SetupError('bad-path', `${real} is not a directory.`);
  try { fs.accessSync(real, fs.constants.R_OK | fs.constants.X_OK); fs.readdirSync(real); } catch { throw new SetupError('bad-path', `${real} is not readable by this user.`); }
  const why = refusalFor(real, homesOf(env), true); if (why) throw new SetupError('refused-path', `Refusing ${real}: ${why}`);
  return real;
}
/** Resolve and validate a SQLite file: exists, a regular file (a symlink to one is followed and its target is what is checked), carries the SQLite header, not in a refused place. Returns the REAL path. */
export function validateDbFile(input: unknown, o: Common = {}): { real: string; wal: boolean; size: number } {
  const env = o.env ?? process.env; const { real } = resolveInput(input, 'The path of the SQLite file', o.cwd ?? process.cwd(), env);
  let st: fs.Stats; try { st = fs.statSync(real); } catch { throw new SetupError('bad-path', `${real} cannot be read.`); }
  if (!st.isFile()) throw new SetupError('bad-path', `${real} is not a regular file${st.isDirectory() ? ' (it is a directory; give the database file itself, or use detect on the directory)' : ''}.`);
  const why = refusalFor(real, homesOf(env), false); if (why) throw new SetupError('refused-path', `Refusing ${real}: ${why}`);
  try { fs.accessSync(real, fs.constants.R_OK); } catch { throw new SetupError('bad-path', `${real} is not readable by this user.`); }
  const h = readSqliteHeader(real);
  if (!h.isSqlite) throw new SetupError('not-sqlite', `${real} is not a SQLite database (its first bytes are not "SQLite format 3"); the extension does not matter, the header does.`);
  return { real, wal: h.wal, size: h.size };
}

// ---------------------------------------------------------------------------------------------------------------------------------
// the config file: read, lock, write atomically (a corrupt file is never touched)
// ---------------------------------------------------------------------------------------------------------------------------------
type ConfigDoc = Record<string, unknown> & { sources?: Record<string, SourceEntry>; default?: string };
/** The parsed file, `undefined` when it does not exist; a file that exists but is not a JSON object (or whose `sources` is not an object) is CORRUPT and is never touched. */
function readConfigDoc(file: string): ConfigDoc | undefined {
  let text: string;
  try { text = fs.readFileSync(file, 'utf8'); } catch (e) { if ((e as NodeJS.ErrnoException).code === 'ENOENT') return undefined; throw new SetupError('corrupt-config', `Cannot read ${file} (${(e as NodeJS.ErrnoException).code ?? 'error'}); nothing was changed.`); }
  let doc: unknown; try { doc = JSON.parse(text); } catch (e) { throw new SetupError('corrupt-config', `${file} is not valid JSON (${(e as Error).message}); it was left untouched. Fix or move it, then try again.`); }
  if (!doc || typeof doc !== 'object' || Array.isArray(doc)) throw new SetupError('corrupt-config', `${file} is not a JSON object; it was left untouched.`);
  const d = doc as ConfigDoc; if (d.sources !== undefined && (!d.sources || typeof d.sources !== 'object' || Array.isArray(d.sources))) throw new SetupError('corrupt-config', `${file} has a "sources" value that is not an object; it was left untouched.`);
  return d;
}
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
/** A small cross-process lock (an exclusive lock file next to the config; one older than 30 s is treated as abandoned). */
export async function withLock<T>(file: string, fn: () => T | Promise<T>): Promise<T> {
  const lock = file + '.lock'; fs.mkdirSync(path.dirname(file), { recursive: true });
  let fd = -1; const until = Date.now() + 5000;
  for (;;) {
    try { fd = fs.openSync(lock, 'wx'); break; } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw new SetupError('write-failed', `Cannot lock ${file} (${(e as NodeJS.ErrnoException).code ?? 'error'}).`);
      try { if (Date.now() - fs.statSync(lock).mtimeMs > 30_000) { fs.unlinkSync(lock); continue; } } catch { continue; }
      if (Date.now() > until) throw new SetupError('write-failed', `${file} is being changed by another process (lock ${lock}); try again in a moment.`);
      await sleep(25);
    }
  }
  try { return await fn(); } finally { try { fs.closeSync(fd); } catch { /* */ } try { fs.unlinkSync(lock); } catch { /* */ } }
}
/** Atomic write: a temp file in the same directory, fsynced, then renamed over the target (a symlinked file — a dotfile manager — is written THROUGH, not replaced). */
export function writeAtomic(file: string, doc: unknown): void {
  let target = file; try { if (fs.lstatSync(file).isSymbolicLink()) target = fs.realpathSync(file); } catch { /* new file */ }
  const tmp = `${target}.tmp-${process.pid}-${Math.random().toString(36).slice(2, 8)}`;
  try {
    const fd = fs.openSync(tmp, 'w', 0o644);
    try { fs.writeFileSync(fd, JSON.stringify(doc, null, 2) + '\n'); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
    fs.renameSync(tmp, target);
  } catch (e) { try { fs.unlinkSync(tmp); } catch { /* */ } throw new SetupError('write-failed', `Could not write ${file} (${(e as NodeJS.ErrnoException).code ?? (e as Error).message}); nothing was changed.`); }
}
/** Read-modify-write under the lock. Unknown top-level keys and every source `mutate` does not touch are kept as they were parsed. */
async function updateConfig(file: string, mutate: (doc: ConfigDoc, existed: boolean) => ConfigDoc | null): Promise<boolean> {
  return withLock(file, () => { const cur = readConfigDoc(file); const next = mutate(cur ?? {}, cur !== undefined); if (!next) return false; writeAtomic(file, next); return true; });
}

/** Where a connection is registered: the GLOBAL config (`$ONTOLOGY_CONFIG`, else ~/.cortex/ontology.json) or, with scope 'project', `<project>/.cortex/ontology.json` (the file the package reads when you work from that directory). Drafts live in `ontology/` beside it. */
export type ConfigScope = 'global' | 'project';
export function configTarget(scope: ConfigScope, o: Common = {}): { file: string; draftDir: string } {
  const env = o.env ?? process.env; const cwd = o.cwd ?? process.cwd();
  const file = scope === 'project' ? path.join(canon(cwd), '.cortex', 'ontology.json') : (env['ONTOLOGY_CONFIG'] ? path.resolve(cwd, env['ONTOLOGY_CONFIG']) : path.join(homeDir(env), '.cortex', 'ontology.json'));
  return { file, draftDir: path.join(path.dirname(file), 'ontology') };
}

// ---------------------------------------------------------------------------------------------------------------------------------
// detectSources
// ---------------------------------------------------------------------------------------------------------------------------------
export const DETECT_MAX_DEPTH = 3;
export const DETECT_MAX_ENTRIES = 20_000;
const MAX_ENV_BYTES = 256 * 1024;
const DB_EXT = /\.(db|db3|sqlite|sqlite3|sdb)$/i;
/** Connection-variable NAMES worth reporting (the values are never kept): DATABASE_URL, *_DSN, PG*, POSTGRES_*, MYSQL_*, MONGO*. */
const CONN_NAME = /^(?:[A-Z0-9_]*DATABASE_URL|DB_URL|DB_CONNECTION_STRING|[A-Z0-9_]*_DSN|DSN|PG(?:HOST|PORT|USER|PASSWORD|DATABASE|SERVICE|URL|SSLMODE)|PG_[A-Z0-9_]+|POSTGRES_[A-Z0-9_]+|POSTGRESQL_[A-Z0-9_]+|MYSQL_[A-Z0-9_]+|MONGO(?:DB)?_(?:URI|URL)|REDIS_URL)$/;
const ENV_LINE = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=/;
const SAFE_DB_NAME = /^[A-Za-z0-9_-]{1,128}$/;

export interface SourceCandidate {
  kind: 'sqlite' | 'stdb-module' | 'connection-variables';
  /** relative to the directory that was searched ('.' = that directory) */
  path: string;
  connectable: boolean; reason: string;
  sizeBytes?: number; walMode?: boolean;
  /** sqlite only: the number of tables and views, when the file could be opened read-only without side effects */
  tables?: number;
  /** stdb-module only: the database name a config file states, when one does */
  database?: string;
  /** connection-variables only: the NAMES found (never the values) */
  names?: string[];
  /** already registered as this source */
  connectedAs?: string;
}
export interface DetectResult {
  dir: string; candidates: SourceCandidate[];
  scanned: { directories: number; files: number; truncated: boolean };
  skipped: { symlinks: number; ignoredDirs: number; /** files named like a database but without the SQLite header (a decoy, an empty or a foreign file) */ notDatabases: number };
  message: string;
}
export interface DetectOptions extends Common { maxDepth?: number; maxEntries?: number; }

const rel = (root: string, p: string): string => path.relative(root, p) || '.';
function findDatabaseName(v: unknown, depth = 0): string | undefined {
  if (depth > 4 || !v || typeof v !== 'object') return undefined;
  if (Array.isArray(v)) { for (const x of v) { const r = findDatabaseName(x, depth + 1); if (r) return r; } return undefined; }
  const o = v as Record<string, unknown>;
  for (const k of ['database', 'database-name', 'database_name', 'db']) if (typeof o[k] === 'string' && SAFE_DB_NAME.test(o[k] as string)) return o[k] as string;
  for (const x of Object.values(o)) { const r = findDatabaseName(x, depth + 1); if (r) return r; }
  return undefined;
}
const readSmall = (file: string, max: number): string | undefined => {
  try { const st = fs.statSync(file); if (!st.isFile() || st.size > max) return undefined; return fs.readFileSync(file, 'utf8'); } catch { return undefined; }
};
/** Which sources are already registered (best effort: a config that cannot be read simply registers nothing here). */
function registered(o: Common): { sqlite: Map<string, string>; stdb: Map<string, string> } {
  const sqlite = new Map<string, string>(); const stdb = new Map<string, string>();
  try {
    const cfg = loadConfig(undefined, o.env ?? process.env, o.cwd ?? process.cwd());
    for (const [n, e] of Object.entries(cfg.sources ?? {})) { if (e.source?.type === 'sqlite') sqlite.set(canon(e.source.path), n); else if (e.source?.type === 'stdb') stdb.set(e.source.database, n); }
  } catch { /* unreadable config: nothing registered as far as detection can tell */ }
  return { sqlite, stdb };
}

/**
 * Look in a directory for data sources WITHOUT connecting to anything and without reading a secret value. Depth is limited (default 3), symlinks are never
 * followed, `node_modules`, `.git` and every other dot-directory are skipped. Reports: SQLite files (by the file HEADER, not the extension; the table count only
 * when the existing read-only adapter can open the file without creating anything beside it — see planSqliteOpen), SpacetimeDB module markers
 * (`spacetime.json`, a Cargo.toml that depends on spacetimedb) with the database name when a config file states it, and the NAMES of connection variables
 * in `.env`-style files. Only sqlite and stdb can be connected; a variable such as DATABASE_URL is reported as "found, adapter not available".
 */
export async function detectSources(dir?: string, o: DetectOptions = {}): Promise<DetectResult> {
  const env = o.env ?? process.env; const cwd = o.cwd ?? process.cwd();
  const root = validateDir(dir ?? cwd, { cwd, env });
  const maxDepth = o.maxDepth ?? DETECT_MAX_DEPTH; const maxEntries = o.maxEntries ?? DETECT_MAX_ENTRIES;
  const reg = registered({ cwd, env }); const canOpen = await sqliteAvailable();
  const scanned = { directories: 0, files: 0, truncated: false }; const skipped = { symlinks: 0, ignoredDirs: 0, notDatabases: 0 };
  const candidates: SourceCandidate[] = []; const stdbDirs = new Map<string, SourceCandidate>(); let opened = 0;
  const stdbAt = (d: string): SourceCandidate => {
    let c = stdbDirs.get(d); if (!c) { c = { kind: 'stdb-module', path: rel(root, d), connectable: false, reason: '' }; stdbDirs.set(d, c); candidates.push(c); } return c;
  };
  const queue: Array<{ dir: string; depth: number }> = [{ dir: root, depth: 0 }]; let seen = 0;
  while (queue.length) {
    const { dir: d, depth } = queue.shift()!; scanned.directories++;
    let entries: fs.Dirent[]; try { entries = fs.readdirSync(d, { withFileTypes: true }); } catch { continue; }
    entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    for (const e of entries) {
      if (++seen > maxEntries) { scanned.truncated = true; break; }
      const full = path.join(d, e.name);
      if (e.isSymbolicLink()) { skipped.symlinks++; continue; }
      if (e.isDirectory()) { if (e.name === 'node_modules' || e.name.startsWith('.')) { skipped.ignoredDirs++; continue; } if (depth < maxDepth) queue.push({ dir: full, depth: depth + 1 }); continue; }
      if (!e.isFile()) continue;
      scanned.files++;
      // --- environment files: NAMES only
      if (e.name === '.env' || e.name.startsWith('.env.') || e.name.endsWith('.env')) {
        const text = readSmall(full, MAX_ENV_BYTES); if (text === undefined) continue;
        const names = new Set<string>(); for (const line of text.split(/\r?\n/)) { const m = ENV_LINE.exec(line); if (m && CONN_NAME.test(m[1]!)) names.add(m[1]!); }
        if (names.size) candidates.push({ kind: 'connection-variables', path: rel(root, full), connectable: false, names: [...names].sort(), reason: 'found, adapter not available: only SQLite files and SpacetimeDB databases can be connected (the values were not read into this report)' });
        continue;
      }
      // --- SpacetimeDB markers
      if (e.name === 'spacetime.json' || e.name === 'spacetime.local.json') {
        const c = stdbAt(d); const text = readSmall(full, 256 * 1024); let name: string | undefined;
        if (text !== undefined) { try { name = findDatabaseName(JSON.parse(text)); } catch { try { name = findDatabaseName(JSON.parse(text.replace(/^\s*\/\/.*$/gm, ''))); } catch { /* not plain JSON */ } } }
        if (name && !c.database) c.database = name; continue;
      }
      if (e.name === 'Cargo.toml') {
        const text = readSmall(full, 64 * 1024); if (text !== undefined && /^\s*spacetimedb\s*=|^\s*\[dependencies\.spacetimedb\]/m.test(text)) stdbAt(d); continue;
      }
      // --- SQLite files, by header
      let size = -1; try { size = fs.statSync(full).size; } catch { continue; }
      if (size < 512) { if (DB_EXT.test(e.name)) skipped.notDatabases++; continue; }
      const h = readSqliteHeader(full);
      if (!h.isSqlite) { if (DB_EXT.test(e.name)) skipped.notDatabases++; continue; }
      const real = canon(full); const c: SourceCandidate = { kind: 'sqlite', path: rel(root, full), connectable: false, reason: '', sizeBytes: size, walMode: h.wal };
      const already = reg.sqlite.get(real);
      if (already) { c.connectable = false; c.connectedAs = already; c.reason = `already connected as "${already}"`; candidates.push(c); continue; }
      const refusal = refusalFor(real, homesOf(env), false);
      if (refusal) { c.reason = `not connectable: ${refusal}`; candidates.push(c); continue; }
      if (!canOpen) { c.reason = 'a SQLite database, but this Node.js has no built-in SQLite (needs Node 22.5 or newer), so it cannot be connected'; candidates.push(c); continue; }
      const plan = planSqliteOpen(full);
      if (!plan.ok) { c.reason = `a SQLite database that cannot be opened safely: ${plan.reason}`; candidates.push(c); continue; }
      if (opened < 50) {   // the read-only adapter creates nothing beside the file (see planSqliteOpen), so it may be opened here just to count tables
        opened++; try { const src = await SqliteSource.open(full); try { c.tables = (await src.tables()).length; } finally { src.close(); } } catch { /* busy or damaged: reported without a count */ }
      }
      c.connectable = true;
      c.reason = `SQLite database${c.tables !== undefined ? ` with ${c.tables} table${c.tables === 1 ? '' : 's'}/view${c.tables === 1 ? '' : 's'}` : ''}${h.wal ? ' (WAL mode)' : ''}; can be connected read-only`;
      candidates.push(c);
    }
    if (scanned.truncated) break;
  }
  for (const c of stdbDirs.values()) {
    const dbName = c.database;
    if (dbName && reg.stdb.has(dbName)) { c.connectable = false; c.connectedAs = reg.stdb.get(dbName)!; c.reason = `a SpacetimeDB module is defined here; its database "${dbName}" is already connected as "${c.connectedAs}"`; }
    else if (dbName) { c.connectable = true; c.reason = `a SpacetimeDB module is defined here; its config names the database "${dbName}" (connect it with kind stdb; the SpacetimeDB CLI login supplies access, no password is needed here)`; }
    else { c.connectable = false; c.reason = 'a SpacetimeDB module is defined here, but no config file states its database name: ask the user which published database to connect'; }
  }
  const order = { sqlite: 0, 'stdb-module': 1, 'connection-variables': 2 } as const;
  candidates.sort((a, b) => order[a.kind] - order[b.kind] || (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  const n = candidates.filter((c) => c.connectable).length;
  const message = candidates.length ? `Found ${candidates.length} candidate${candidates.length === 1 ? '' : 's'} in ${root} (${n} can be connected). Nothing was connected or changed.` : `No data sources found in ${root} (looked ${maxDepth} levels deep; ${scanned.files} files). Nothing was connected or changed.`;
  return { dir: root, candidates, scanned, skipped, message };
}

// ---------------------------------------------------------------------------------------------------------------------------------
// connectSource
// ---------------------------------------------------------------------------------------------------------------------------------
export const MAX_TABLES = 200;
const NAME_RE = /^[a-z0-9][a-z0-9._-]{0,62}$/;
const IDENT = /^[A-Za-z_]\w*$/;
/** Names no connection may be given: a credential never travels as an argument, in a config file, in a summary or in a log. */
const CREDENTIAL_KEYS = /^(token|password|passwd|secret|credential|credentials|apikey|api_key|key|dsn|connectionstring|connection_string|connection-string|url|uri|authorization|bearer)$/i;

export interface ConnectOptions extends Common {
  name?: string; kind: 'sqlite' | 'stdb';
  /** sqlite: the database file */ path?: string;
  /** stdb: the published database name */ database?: string; /** stdb: http(s) base URL; omitted = the default host */ host?: string;
  /** restrict the ontology (and, for stdb, the source) to these tables */ tables?: string[] | string;
  /** 'global' (default) or 'project' (<cwd>/.cortex/ontology.json) */ scope?: ConfigScope;
  /** Preview only: validate, open read-only, draft; write NOTHING */ dryRun?: boolean;
  now?: Date;
  /** test seam: how a source spec is opened (default: the package's own adapters) */ open?: (spec: SourceSpec) => Promise<DataSource>;
}
export interface ConnectSummary {
  name: string; kind: 'sqlite' | 'stdb'; where: string; scope: ConfigScope; dryRun: boolean;
  configFile: string; draftFile: string;
  tables: Array<{ name: string; columns: number }>;
  drafted: { entities: number; dimensions: number; metrics: number; joins: number };
  /** `table.column` NAMES the draft excludes because they look like credentials (their values were never read) */
  excludedColumns: string[]; skippedTables: string[]; reviewNotes: string[];
  becomesDefault: boolean; reviewed: false;
  /** what was done to prove nothing was written to the source */
  access: { mode: 'read-only'; method: string; check: string };
  notes: string[];
}
export interface ConnectResult extends ConnectSummary { }

const parseTables = (t: string[] | string | undefined): string[] | undefined => {
  if (t === undefined || t === null) return undefined;
  const list = (Array.isArray(t) ? t : String(t).split(',')).map((x) => String(x).trim()).filter(Boolean);
  for (const x of list) if (!IDENT.test(x)) throw new SetupError('bad-argument', `"${x}" is not a usable table name (letters, digits and _; it must not start with a digit).`);
  return list.length ? [...new Set(list)] : undefined;
};
const kebab = (s: string): string => s.normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40).replace(/-+$/g, '') || 'data';
function normalizeHost(host: string | undefined): string | undefined {
  if (host === undefined || host === null || String(host).trim() === '') return undefined;
  let u: URL; try { u = new URL(String(host).trim()); } catch { throw new SetupError('bad-argument', 'The host is not a URL (use something like https://maincloud.spacetimedb.com).'); }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') throw new SetupError('bad-argument', 'The host must be an http:// or https:// URL.');
  if (u.username || u.password) throw new SetupError('credentials-refused', 'The host URL must not carry a user name or password. Credentials are never stored here: the SpacetimeDB CLI login supplies access at run time.');
  if (u.search || u.hash) throw new SetupError('bad-argument', 'The host must be a plain base URL (no query string or fragment).');
  return `${u.protocol}//${u.host}${u.pathname.replace(/\/+$/, '')}`;
}
const siblings = (file: string): string => { const dir = path.dirname(file); const base = path.basename(file); try { return fs.readdirSync(dir).filter((n) => n === base || n.startsWith(base + '-') || n.startsWith(base + '.')).sort().join('\n'); } catch { return ''; } };
const fingerprint = (file: string): string => { try { const s = fs.statSync(file); return `${s.size}:${s.mtimeMs}:${s.ino}`; } catch { return 'gone'; } };
// (`id` is NOT excluded: a text column such as machine_id / job_id with a few distinct values is a CODE people say in questions ("M-TB1", "J103"); the cardinality cap below keeps real keys out)
const NOT_CATEGORICAL = /(^|_)(uuid|guid|hash|token|url|uri|path|email|phone|address|description|notes?|comments?|message|body|text|content|title|json|payload)$/i;
export const CATEGORICAL_MAX_VALUES = 40;
/** Give low-cardinality string dimensions `values: { sample: true }` so the value linker can resolve words like "west" (exported for tests). */
export async function markCategoricalDimensions(source: DataSource, ont: Ontology, notes: string[]): Promise<void> {
  let probed = 0;
  for (const [id, d] of Object.entries(ont.dimensions)) {
    if (d.type !== 'string' || d.values || NOT_CATEGORICAL.test(d.column)) continue;
    if (++probed > 30) break;
    const table = ont.entities[d.entity]?.table; if (!table) continue;
    try {
      const rows = await source.fetch(table, { columns: [d.column], limit: 2000 });
      const seen = new Set<string>(); let longest = 0;
      for (const r of rows) { const v = r[d.column]; if (v === null || v === undefined || v === '') continue; const t = String(v); seen.add(t); if (t.length > longest) longest = t.length; if (seen.size > CATEGORICAL_MAX_VALUES) break; }
      if (seen.size >= 1 && seen.size <= CATEGORICAL_MAX_VALUES && longest <= 60) { d.values = { sample: true }; notes.push(`${id}: ${seen.size} distinct value${seen.size === 1 ? '' : 's'} seen — value words (e.g. "${[...seen][0]}") are matched against this column`); }
    } catch { /* a column that cannot be read stays unmarked */ }
  }
}

/** A drafted join whose key values never meet in the data is a guess that is probably wrong: it is marked unreviewed, so an answer that uses it says so (exported for tests). */
export async function markUnmatchedJoins(source: DataSource, ont: Ontology, notes: string[]): Promise<void> {
  const values = async (entity: string, column: string): Promise<Set<string>> => {
    const rows = await source.fetch(ont.entities[entity]!.table, { columns: [column], limit: SCHEMA_ROWS });
    return new Set(rows.map((r) => r[column]).filter((v) => v !== null && v !== undefined && v !== '').map(String));
  };
  for (const [id, j] of Object.entries(ont.joins ?? {})) {
    if (j.unreviewed || j.on.length !== 1) continue;
    try {
      const { left, right } = j.on[0]!; const l = await values(j.from, left); if (!l.size) continue; const r = await values(j.to, right); if (!r.size) continue;
      if ([...l].some((v) => r.has(v))) continue;
      j.unreviewed = true; j.description = `${j.description ?? id}. UNREVIEWED: no value of ${j.from}.${left} is found in ${j.to}.${right}, so this join matches no row. Fix or delete it; when it is right, delete the line "unreviewed": true.`;
      notes.push(`${id}: no value of ${j.from}.${left} is found in ${j.to}.${right} (0 rows match): the join is marked "unreviewed": true`);
    } catch { /* a column that cannot be read: the join stays as drafted */ }
  }
}

const cleanTable = (s: SchemaInfo, notes: string[]): SchemaInfo => {
  const out: SchemaInfo = { tables: [] };
  for (const t of s.tables) {
    if (!IDENT.test(t.name)) { notes.push(`table "${t.name}" has a name the engine cannot use safely (letters, digits and _ only) and was left out`); continue; }
    const cols = t.columns.filter((c) => IDENT.test(c.name)); if (cols.length !== t.columns.length) notes.push(`${t.name}: ${t.columns.length - cols.length} column(s) with unusable names were left out`);
    out.tables.push({ ...t, columns: cols });
  }
  return out;
};

/**
 * Connect a data source READ-ONLY and draft its ontology. Validates (sqlite: the file exists, is a regular file, has the SQLite header, is not in a refused place;
 * stdb: a database name and an http(s) host — NO credentials are accepted anywhere), opens it read-only, introspects the schema, drafts an ontology (secret-looking
 * columns excluded, their values never read), and — unless `dryRun` — writes the draft to `<config dir>/ontology/<name>.draft.json` and registers the source in the
 * config with `reviewed: false`. `dryRun: true` writes NOTHING. The first source in a config that has none, or whose default is the built-in demo, becomes the default.
 */
export async function connectSource(o: ConnectOptions): Promise<ConnectResult> {
  const env = o.env ?? process.env; const cwd = o.cwd ?? process.cwd();
  needWritable(env, 'connect a data source');
  for (const k of Object.keys(o as unknown as Record<string, unknown>)) if (CREDENTIAL_KEYS.test(k)) throw new SetupError('credentials-refused', `"${k}" cannot be given: credentials are never accepted here, stored in the config, or put in a chat. For SpacetimeDB the CLI login (spacetime login) supplies access at run time; for a SQLite file the file permissions do.`);
  if (o.kind !== 'sqlite' && o.kind !== 'stdb') throw new SetupError(o.kind === undefined ? 'bad-argument' : 'unsupported', o.kind === undefined ? 'Say what to connect: kind "sqlite" (with a file path) or "stdb" (with a database name).' : `"${String(o.kind)}" cannot be connected: only sqlite files and SpacetimeDB (stdb) databases have adapters. A DATABASE_URL-style connection (Postgres, MySQL, …) is not supported yet.`);
  const scope: ConfigScope = o.scope === 'project' ? 'project' : 'global';
  const only = parseTables(o.tables);
  const { file: configFile, draftDir } = configTarget(scope, { cwd, env });
  const existing = readConfigDoc(configFile);   // a corrupt config fails HERE, before anything is opened or written

  // ---- validate + derive the spec
  let spec: SourceSpec; let where: string; let entryRoot: string | undefined; let method = ''; let baseName: string; let access: ConnectSummary['access'];
  let fileGuard: { file: string; before: { sib: string; fp: string } } | undefined;
  if (o.kind === 'sqlite') {
    if (o.database !== undefined || o.host !== undefined) throw new SetupError('bad-argument', 'A sqlite connection takes a file path only (no database or host).');
    const v = validateDbFile(o.path, { cwd, env });
    if (!(await sqliteAvailable())) throw new SetupError('unsupported', 'This Node.js has no built-in SQLite (it needs Node 22.5 or newer), so a SQLite file cannot be connected.');
    const plan = planSqliteOpen(v.real); if (!plan.ok) throw new SetupError('source-error', plan.reason);
    spec = { type: 'sqlite', path: v.real }; where = v.real; entryRoot = path.dirname(v.real); baseName = path.basename(v.real).replace(/\.[^.]*$/, '');
    method = plan.immutable ? 'opened read-only through the immutable URI (a WAL-mode database at rest: no -shm/-wal files are created)' : plan.wal ? 'opened read-only (WAL-mode database in use: its -wal/-shm files already exist)' : 'opened read-only (SQLITE_OPEN_READONLY) with PRAGMA query_only';
    fileGuard = { file: v.real, before: { sib: siblings(v.real), fp: fingerprint(v.real) } };
    access = { mode: 'read-only', method, check: 'pending' };
  } else {
    if (o.path !== undefined) throw new SetupError('bad-argument', 'A stdb connection takes a database name (and optionally a host), not a file path.');
    const db = String(o.database ?? '').trim(); if (!db) throw new SetupError('bad-argument', 'A SpacetimeDB database name is required (for example "my-database").');
    if (!SAFE_DB_NAME.test(db)) throw new SetupError('bad-argument', 'That is not a usable database name (letters, digits, - and _; at most 128 characters). A connection string is never accepted.');
    const host = normalizeHost(o.host);
    spec = { type: 'stdb', database: db, ...(host ? { host } : {}), ...(only ? { tables: only } : {}) }; where = `${db}@${host ?? 'https://maincloud.spacetimedb.com'}`; baseName = db;
    method = 'HTTP SQL endpoint, single SELECT statements only (anything else is refused before it is sent); the SpacetimeDB CLI token is read at run time and never stored';
    access = { mode: 'read-only', method, check: 'pending' };
  }

  // ---- name (unique against the config) and the "already connected" check
  const sources = existing?.sources ?? {};
  for (const [n, e] of Object.entries(sources)) {
    if (spec.type === 'sqlite' && e.source?.type === 'sqlite' && same(canon(e.source.path), spec.path)) throw new SetupError('already-added', `${spec.path} is already connected as "${n}". Remove it first to connect it again.`);
    if (spec.type === 'stdb' && e.source?.type === 'stdb' && e.source.database === spec.database && (e.source.host ?? '') === (spec.host ?? '')) throw new SetupError('already-added', `${spec.database} is already connected as "${n}". Remove it first to connect it again.`);
  }
  let name: string;
  const draftTaken = (n: string): boolean => fs.existsSync(path.join(draftDir, `${n}.draft.json`));
  if (o.name !== undefined && String(o.name).trim()) {
    name = String(o.name).trim().toLowerCase();
    if (!NAME_RE.test(name)) throw new SetupError('bad-argument', `"${o.name}" is not a usable name (letters, digits, . _ - ; at most 63 characters).`);
    if (ownEntry(sources, name)) throw new SetupError('id-in-use', `The name "${name}" is already used by another source; choose another name.`);
    if (draftTaken(name)) throw new SetupError('draft-exists', `A draft file for "${name}" already exists (${path.join(draftDir, `${name}.draft.json`)}). Delete it or choose another name; it is never overwritten.`);
  } else {
    const b = kebab(baseName); name = b; for (let n = 2; ownEntry(sources, name) || draftTaken(name); n++) name = `${b}-${n}`;
  }
  const draftFile = path.join(draftDir, `${name}.draft.json`);

  // ---- open READ-ONLY, introspect, draft
  const notes: string[] = [];
  let source: DataSource | undefined;
  let schema: SchemaInfo; let drafted: ReturnType<typeof introspect>;
  try {
    try { source = await (o.open ?? (async (s) => (await openSource(s)).source))(spec); } catch (e) { throw new SetupError('source-error', `Could not open the data source read-only: ${(e as Error).message}`); }
    let all: string[]; try { all = await source.tables(); } catch (e) { throw new SetupError('source-error', `Could not list the tables: ${(e as Error).message}`); }
    const chosen = only ? all.filter((t) => only.includes(t)) : all.filter((t) => !t.startsWith('sqlite_'));
    if (only) for (const t of only) if (!all.includes(t)) notes.push(`table "${t}" was asked for but does not exist in the source`);
    if (chosen.length > MAX_TABLES) throw new SetupError('too-large', `The source has ${chosen.length} tables (limit ${MAX_TABLES}). Name the tables to include (tables: ["orders", "customers"]) so the draft stays reviewable.`);
    if (!chosen.length) throw new SetupError('bad-argument', only ? 'None of the named tables exists in the source.' : 'The source has no tables to describe.');
    try { schema = cleanTable(await schemaFromSource(source, undefined, chosen), notes); } catch (e) { throw new SetupError('source-error', `Could not read the schema: ${(e as Error).message}`); }
    if (!schema.tables.length) throw new SetupError('bad-argument', 'No table has a name and columns the engine can use.');
    drafted = introspect(schema, { name });
    // Value words ("orders for the WEST region"): a drafted dimension knows its column, not the values in it, so "west" was dropped as an
    // ignored word and the answer covered every row. Mark the string columns that hold a SMALL set of values (categories, statuses,
    // regions, customers) for value sampling; ids, free text and anything large stay unmarked. Bounded: 30 columns, 2,000 rows each.
    await markCategoricalDimensions(source, drafted.ontology, drafted.report.reviewNotes);
    await markUnmatchedJoins(source, drafted.ontology, drafted.report.reviewNotes);
    try { validateOntology(JSON.parse(JSON.stringify(drafted.ontology))); } catch (e) { throw new SetupError('source-error', `The drafted ontology did not validate (${(e as Error).message}); nothing was written.`); }
    if (!Object.keys(drafted.ontology.entities).length) throw new SetupError('source-error', 'No table could be described (every table was skipped); nothing was written.');
    // ---- the read-only proof
    if (fileGuard) {
      const after = { sib: siblings(fileGuard.file), fp: fingerprint(fileGuard.file) };
      if (after.sib !== fileGuard.before.sib || after.fp !== fileGuard.before.fp) throw new SetupError('write-failed', `The database or the files beside it changed while it was being read (${fileGuard.file}). Nothing was written; this should never happen, please report it.`);
      access.check = 'verified: the database file (size, modification time) and the files beside it are identical before and after reading';
    } else {
      const sent = (source as unknown as { statements?: string[] }).statements;
      if (Array.isArray(sent)) { for (const s of sent) assertSelectOnly(s); access.check = `verified: ${sent.length} statement${sent.length === 1 ? '' : 's'} sent, every one a single SELECT`; }
      else access.check = 'every statement goes through the SELECT-only adapter';
    }
  } finally { try { (source as unknown as { close?: () => void } | undefined)?.close?.(); } catch { /* */ } }

  const { report } = drafted;
  const excluded = (drafted.ontology.governance?.excludeColumns ?? []).slice().sort();
  // ---- default?
  const cur = existing?.default; const curEntry = cur ? ownEntry(sources, cur) : undefined;
  const becomesDefault = !existing || !cur || !curEntry || curEntry.source?.type === 'fixture';
  // the file that answers from here AFTER this connect has written its own (the one being written counts as there)
  const real = (f: string): string => path.join(canon(path.dirname(f)), path.basename(f));
  const effective = configFiles(env, cwd).find((f) => { if (same(real(f), real(configFile))) return true; try { return fs.statSync(f).isFile(); } catch { return false; } });
  if (effective && !same(real(effective), real(configFile))) notes.push(`NOTE: ${effective} is read before ${configFile} and replaces it while you work here (the package reads the first config file it finds); this source is not visible from there until it is added to that file.`);
  if (scope === 'project' && !env['ONTOLOGY_CONFIG']) notes.push(`NOTE: a project config replaces the global one while you work in ${canon(cwd)} (the package reads the first config file it finds).`);

  const summary: ConnectSummary = {
    name, kind: o.kind, where, scope, dryRun: o.dryRun === true, configFile, draftFile,
    tables: schema.tables.map((t) => ({ name: t.name, columns: t.columns.length })),
    drafted: { entities: report.entities, dimensions: report.dimensions, metrics: report.metrics, joins: report.joins },
    excludedColumns: excluded, skippedTables: report.skippedTables, reviewNotes: report.reviewNotes, becomesDefault, reviewed: false, access, notes,
  };
  if (o.dryRun) return summary;

  // ---- write: the draft first, then the config (the draft is removed again if the config cannot be written)
  if (fs.existsSync(draftFile)) throw new SetupError('draft-exists', `A draft file already exists at ${draftFile}; it is never overwritten.`);
  fs.mkdirSync(draftDir, { recursive: true });
  writeAtomic(draftFile, drafted.ontology);
  const entry: SourceEntry = { source: spec, ontology: draftFile, reviewed: false, addedAt: (o.now ?? new Date()).toISOString(), ...(entryRoot ? { root: entryRoot } : {}) };
  try {
    await updateConfig(configFile, (doc, existed) => {
      const list = (doc.sources ?? {}) as Record<string, SourceEntry>;
      if (ownEntry(list, name)) throw new SetupError('id-in-use', `The name "${name}" was just taken in ${configFile}; try again.`);
      const curDefault = doc.default; const makeDefault = !existed || !curDefault || !ownEntry(list, curDefault) || ownEntry(list, curDefault)!.source?.type === 'fixture';
      return { ...doc, sources: { ...list, [name]: entry }, ...(makeDefault ? { default: name } : {}) };
    });
  } catch (e) { try { fs.unlinkSync(draftFile); } catch { /* */ } throw e; }
  return summary;
}

// ---------------------------------------------------------------------------------------------------------------------------------
// drafts made by an older package version (0.1.2): re-draft an UNREVIEWED one, warn about an APPROVED one, never overwrite a reviewed file
// ---------------------------------------------------------------------------------------------------------------------------------
/** Is version `v` (x.y.z, a pre-release tail is ignored) older than `cur`? An absent or unreadable version (a draft made before 0.1.2, which recorded none) is older. */
export function isOlderVersion(v: string | null | undefined, cur: string = DRAFTER_VERSION): boolean {
  const parse = (x: string): number[] | null => { const m = /^(\d+)\.(\d+)\.(\d+)/.exec(x.trim()); return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null; };
  const a = v ? parse(v) : null; const b = parse(cur); if (!a) return true; if (!b) return false;
  for (let i = 0; i < 3; i++) if (a[i]! !== b[i]!) return a[i]! < b[i]!;
  return false;
}
/** a draft from before `draftedBy` existed (0.1.0 / 0.1.1): it carries the sentence `introspect` writes into the description */
function looksDrafted(file: string): boolean { try { return String((JSON.parse(fs.readFileSync(file, 'utf8')) as { description?: unknown }).description ?? '').startsWith('DRAFT generated by nexus-ontology'); } catch { return false; } }
/** The package version recorded in a draft file (`draftedBy`), null when the file has none or cannot be read. */
export function draftedByOf(file: string): string | null { try { const j = JSON.parse(fs.readFileSync(file, 'utf8')) as { draftedBy?: unknown }; return typeof j.draftedBy === 'string' ? j.draftedBy : null; } catch { return null; } }
const draftedText = (by: string | null): string => (by ? `version ${by}` : 'an earlier version (the file records none)');
/** The one line for a draft that predates this package version and must not be overwritten (it was approved, or the package may not write here). */
export const staleDraftNotice = (name: string, by: string | null): string => `The definitions for "${name}" were drafted by ${draftedText(by)}; this is ${VERSION}. To pick up the new defaults: nexus-ontology remove ${name} --delete-draft, re-run \`nexus-ontology connect …\` (the connect command that registered it; see \`nexus-ontology sources\`), review and approve it again. Until then the old definitions are used as they are.`;

/** Draft an ontology from a live source the way `connect` does (tables, schema, categorical dimensions), without touching the config. */
export async function draftOntologyFrom(source: DataSource, name: string, only?: readonly string[]): Promise<Ontology> {
  const all = await source.tables(); const chosen = only?.length ? all.filter((t) => only.includes(t)) : all.filter((t) => !t.startsWith('sqlite_'));
  if (!chosen.length) throw new Error('the source has no tables to describe');
  const schema = cleanTable(await schemaFromSource(source, undefined, chosen), []);
  const drafted = introspect(schema, { name }); await markCategoricalDimensions(source, drafted.ontology, drafted.report.reviewNotes); await markUnmatchedJoins(source, drafted.ontology, drafted.report.reviewNotes);
  validateOntology(JSON.parse(JSON.stringify(drafted.ontology))); if (!Object.keys(drafted.ontology.entities).length) throw new Error('no table could be described');
  return drafted.ontology;
}

export interface StaleDraftResult { /** said on EVERY answer (a warning field; the status is untouched) */ notice?: string; /** said on the first answer only */ once?: string; redrafted?: boolean; backup?: string }
/**
 * A source registered by `connect` (its config entry has a `reviewed` flag) whose draft file was written by an older package version (or records none):
 *  - UNREVIEWED draft: nobody has approved it, so it is re-drafted from the live source (read-only, same code as `connect`) and the previous file is KEPT beside it as
 *    `<draft>.<version|unversioned>.bak` (a hand edit is never lost). One line says so (`once`). If it cannot be re-drafted (source down, package read-only) the old
 *    draft stays in use and the line says how to redo it.
 *  - APPROVED draft: NEVER overwritten (a person reviewed it). A notice (on every answer) says how to pick up the new defaults.
 * A hand-written source (no `reviewed` flag) or a current draft: nothing happens.
 */
export async function refreshStaleDraft(name: string, entry: SourceEntry, o: Common & { open?: (spec: SourceSpec) => Promise<DataSource> } = {}): Promise<StaleDraftResult> {
  const file = entry.ontology; if (typeof entry.reviewed !== 'boolean' || !file) return {};
  const by = draftedByOf(file); if (!isOlderVersion(by)) return {};
  const env = o.env ?? process.env;
  if (entry.reviewed === true) return { notice: staleDraftNotice(name, by) };
  // 0.2.1: a file with no `draftedBy` that does not read like a draft of 0.1.0 / 0.1.1 was written by a person: it is NEVER re-drafted over
  if (by === null && !looksDrafted(file)) return { notice: `"${name}" is marked "reviewed": false, but ${file} records no "draftedBy" and does not look like a draft this package wrote, so it was NOT re-drafted. If you wrote it by hand, remove "reviewed" from the source's entry in the config (or run: nexus-ontology approve ${name}). If it is an old draft and you want a new one, add "draftedBy": "0.1.0" to the file.` };
  // 0.2.0: a draft a person has changed (an accepted proposal, a certification: `revision` > 0) is never re-drafted over their work
  try { if ((JSON.parse(fs.readFileSync(file, 'utf8')) as { revision?: number }).revision) return { notice: staleDraftNotice(name, by) }; } catch { /* fall through to the normal path */ }
  if (isReadOnly(env)) return { notice: `The unreviewed draft for "${name}" was made by ${draftedText(by)}; this is ${VERSION}, but the package is read-only here (ONTOLOGY_READONLY), so it was not re-drafted. Run any question from your own terminal (nexus-ontology ask "…") and it is re-drafted, or: nexus-ontology remove ${name} --delete-draft, then connect again.` };
  let source: DataSource | undefined;
  try {
    const old = JSON.parse(fs.readFileSync(file, 'utf8')) as Ontology;
    source = await (o.open ?? (async (spec) => (await openSource(spec)).source))(entry.source);
    const ont = await draftOntologyFrom(source, typeof old.name === 'string' && old.name ? old.name : name, entry.source.type === 'stdb' ? entry.source.tables : undefined);
    const backup = `${file}.${by ?? 'unversioned'}.bak`; fs.copyFileSync(file, backup);
    writeAtomic(file, ont);
    return { redrafted: true, backup, once: `The unreviewed draft for "${name}" was made by ${draftedText(by)}; it was re-drafted from the live source with ${VERSION} because it had not been approved (the previous file is kept as ${backup}). Look at the new draft, then: nexus-ontology approve ${name}.` };
  } catch (e) {
    return { notice: `The unreviewed draft for "${name}" was made by ${draftedText(by)} and could not be re-drafted now (${(e as Error).message}); the old draft is still in use. To redo it: nexus-ontology remove ${name} --delete-draft, then connect again.` };
  } finally { try { (source as unknown as { close?: () => void } | undefined)?.close?.(); } catch { /* */ } }
}

// ---------------------------------------------------------------------------------------------------------------------------------
// find a source in the config files, approve, remove, list, scope
// ---------------------------------------------------------------------------------------------------------------------------------
export interface Located { file: string; doc: ConfigDoc; entry: SourceEntry }
/** The config file that holds source `name`, its parsed document and its entry (case-insensitive name); a SetupError `not-found` naming the known sources otherwise. */
export function locate(name: string, o: Common): Located {
  const env = o.env ?? process.env; const cwd = o.cwd ?? process.cwd(); const want = String(name ?? '').trim(); if (!want) throw new SetupError('bad-argument', 'A source name is required.');
  const known: string[] = [];
  for (const f of configFiles(env, cwd)) {
    const doc = readConfigDoc(f); if (!doc) continue;
    const key = Object.keys(doc.sources ?? {}).find((k) => k === want || k.toLowerCase() === want.toLowerCase());
    if (key) return { file: f, doc, entry: doc.sources![key]! };
    known.push(...Object.keys(doc.sources ?? {}));
  }
  throw new SetupError('not-found', `No data source "${want}" is configured. Known: ${known.join(', ') || '(none)'}.`);
}
const keyOf = (doc: ConfigDoc, name: string): string => Object.keys(doc.sources ?? {}).find((k) => k === name || k.toLowerCase() === name.toLowerCase()) ?? name;

export interface ApproveSummary { name: string; configFile: string; ontologyFile: string; alreadyApproved: boolean; reviewedAt: string; /** 0.2.0: the ontology's revision after the approval (it counts as a change: the default trust of its definitions rose from draft to reviewed) */ revision?: number; counts: { entities: number; dimensions: number; metrics: number; joins: number }; /** joins the draft PROPOSED (`unreviewed: true`) that approving leaves marked: answers that use one still say so until the line is deleted */ unreviewedJoins: string[] }
/** Mark a drafted source as reviewed. The draft file may have been edited first: it is validated again and an invalid one is refused, naming the problems. */
export async function approveDraft(name: string, o: Common & { now?: Date; by?: string } = {}): Promise<ApproveSummary> {
  const env = o.env ?? process.env; needWritable(env, 'approve a draft');
  const { file, doc, entry } = locate(name, o); const key = keyOf(doc, name);
  const ontFile = entry.ontology ? path.resolve(path.dirname(file), entry.ontology) : '';
  if (entry.reviewed === undefined) throw new SetupError('not-a-draft', `"${key}" has no review state (it was written by hand, not drafted by connect), so there is nothing to approve.`);
  if (!ontFile) throw new SetupError('invalid-draft', `"${key}" has no ontology file configured.`);
  let ont; try { ont = loadOntology(ontFile); } catch (e) { throw new SetupError('invalid-draft', e instanceof OntologyError ? `The ontology file ${ontFile} is not valid, so "${key}" was NOT approved. Fix these and try again:\n - ${e.issues.join('\n - ')}` : `The ontology file ${ontFile} cannot be read (${(e as Error).message}), so "${key}" was NOT approved.`); }
  const counts = { entities: Object.keys(ont.entities).length, dimensions: Object.keys(ont.dimensions).length, metrics: Object.keys(ont.metrics).length, joins: Object.keys(ont.joins ?? {}).length };
  const unreviewedJoins = Object.entries(ont.joins ?? {}).filter(([, j]) => j.unreviewed).map(([id]) => id);
  if (entry.reviewed === true) return { name: key, configFile: file, ontologyFile: ontFile, alreadyApproved: true, reviewedAt: entry.reviewedAt ?? '', counts, unreviewedJoins };
  const at = (o.now ?? new Date()).toISOString();
  await updateConfig(file, (d) => {
    const cur = d.sources?.[key]; if (!cur) throw new SetupError('not-found', `"${key}" is no longer in ${file}.`);
    return { ...d, sources: { ...d.sources, [key]: { ...cur, reviewed: true, reviewedAt: at } } };
  });
  // 0.2.0: an approval is a change of the definitions' standing: the revision counts it and the changelog says who approved (best effort: the approval itself has happened)
  let revision: number | undefined;
  try { revision = (await mutateOntology(ontFile, { who: o.by ?? defaultWho(env), what: `approve draft "${key}"`, detail: { action: 'approve', source: key }, now: o.now ?? new Date() }, () => undefined)).revisionAfter; } catch { /* the revision stays as it was */ }
  return { name: key, configFile: file, ontologyFile: ontFile, alreadyApproved: false, reviewedAt: at, ...(revision !== undefined ? { revision } : {}), counts, unreviewedJoins };
}

export interface RemoveSummary { name: string; configFile: string; draftDeleted: boolean; newDefault?: string; remaining: string[] }
/** Unregister a source. NEVER touches the database. With `deleteDraft` the draft file that `connect` wrote is deleted too (only a file inside the `ontology/` folder beside the config). */
export async function removeSource(name: string, o: Common & { deleteDraft?: boolean } = {}): Promise<RemoveSummary> {
  const env = o.env ?? process.env; needWritable(env, 'remove a data source');
  const { file, doc, entry } = locate(name, o); const key = keyOf(doc, name);
  let newDefault: string | undefined; let remaining: string[] = [];
  await updateConfig(file, (d) => {
    const list = { ...(d.sources ?? {}) }; if (!list[key]) throw new SetupError('not-found', `"${key}" is no longer in ${file}.`); delete list[key];
    remaining = Object.keys(list); const next: ConfigDoc = { ...d, sources: list };
    if (d.default === key) { if (remaining[0]) { next.default = remaining[0]; newDefault = remaining[0]; } else delete next.default; }
    return next;
  });
  let draftDeleted = false;
  if (o.deleteDraft && entry.ontology) {
    const f = path.resolve(path.dirname(file), entry.ontology); const dir = path.join(path.dirname(file), 'ontology');
    if (path.dirname(f) === dir && f.endsWith('.draft.json')) { try { fs.rmSync(f, { force: true }); draftDeleted = true; } catch { /* left in place */ } }
  }
  return { name: key, configFile: file, draftDeleted, ...(newDefault ? { newDefault } : {}), remaining };
}

export interface SourceListing {
  name: string; kind: string; where: string; reviewed: boolean | null; default: boolean; inScope: boolean; /** every connection is opened read-only: the package has no way to write to a source */ readOnly: true; root?: string; addedAt?: string; ontology?: string;
  /** the package version that wrote the draft (`connect` drafts only; null = recorded none, i.e. made before 0.1.2) */ draftedBy?: string | null;
  /** present when the draft predates this package version: what will happen / what to do (a single line) */ definitionsNote?: string;
}
export interface SourcesResult { configFile: string | null; demo: boolean; sources: SourceListing[]; scope: { cwd: string; source: string | null; reason: 'directory' | 'default' | 'first' | 'none' }; message: string }
const whereOf = (s: SourceSpec | undefined): string => (!s ? '?' : s.type === 'sqlite' ? s.path : s.type === 'stdb' ? `${s.database}@${s.host ?? 'https://maincloud.spacetimedb.com'}` : s.type === 'multi' ? `${s.parts?.length ?? 0} parts` : 'built-in demo data');
/** The configured sources (from the config file the package would read), which one a question from `cwd` would use, and why. Read-only: allowed under ONTOLOGY_READONLY. */
export function listSources(o: Common = {}): SourcesResult {
  const env = o.env ?? process.env; const cwd = o.cwd ?? process.cwd();
  const file = configFiles(env, cwd).find((f) => { try { return fs.statSync(f).isFile(); } catch { return false; } }) ?? null;
  const cfg: OntologyConfig = loadConfig(undefined, env, cwd); const pick = pickSource(cfg, cwd);
  const here = canon(cwd);
  const sources: SourceListing[] = Object.entries(cfg.sources ?? {}).map(([name, e]) => ({
    name, kind: e.source?.type ?? '?', where: whereOf(e.source), reviewed: typeof e.reviewed === 'boolean' ? e.reviewed : null, default: cfg.default === name, readOnly: true,
    inScope: !!e.root && inside(canon(e.root), here), ...(e.root ? { root: e.root } : {}), ...(e.addedAt ? { addedAt: e.addedAt } : {}), ...(e.ontology ? { ontology: e.ontology } : {}),
    ...(typeof e.reviewed === 'boolean' && e.ontology ? (() => { const by = draftedByOf(e.ontology); return { draftedBy: by, ...(isOlderVersion(by) && (by !== null || e.reviewed || looksDrafted(e.ontology!)) ? { definitionsNote: e.reviewed ? staleDraftNotice(name, by) : `The unreviewed draft was made by ${draftedText(by)}; this is ${VERSION}. It is re-drafted from the live source on the next question (the old file is kept as a .bak beside it).` } : {}) }; })() : {}),
  }));
  const demo = !file && !isNoDemo(env);
  const message = !sources.length ? (demo ? 'No data source is configured.' : 'No data source is connected yet.')
    : pick.reason === 'directory' ? `From ${cwd}, a question uses "${pick.name}" (its folder contains this directory).`
      : pick.reason === 'default' ? `From ${cwd}, a question uses the default source "${pick.name}".` : `From ${cwd}, a question uses "${pick.name}" (the first source; no default is set).`;
  return { configFile: file, demo, sources: demo ? [{ name: 'demo', kind: 'fixture', where: 'built-in synthetic demo data', reviewed: null, default: true, readOnly: true, inScope: false }] : sources, scope: { cwd, source: demo ? 'demo' : pick.name ?? null, reason: demo ? 'default' : pick.reason }, message: demo ? 'No config file: only the built-in synthetic demo exists (it is never offered to the agent). Connect your own: nexus-ontology connect --sqlite <file> | --stdb <database>.' : message };
}
/** What a question asked from `cwd` would use. Same data as listSources().scope with a sentence. */
export function describeScope(cwd: string = process.cwd(), o: Common = {}): SourcesResult['scope'] & { message: string } { const r = listSources({ ...o, cwd }); return { ...r.scope, message: r.message }; }

// ---------------------------------------------------------------------------------------------------------------------------------
// presentation (the CLI and the MCP tools show the same few lines)
// ---------------------------------------------------------------------------------------------------------------------------------
const kb = (n: number): string => (n >= 1024 * 1024 ? `${(n / 1024 / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`);
export function formatDetect(r: DetectResult): string {
  const L = [r.message];
  for (const c of r.candidates) {
    const tag = c.connectable ? 'CAN CONNECT' : c.kind === 'connection-variables' ? 'NOT SUPPORTED' : 'cannot connect';
    L.push(`  [${tag}] ${c.kind} ${c.path}${c.sizeBytes ? ` (${kb(c.sizeBytes)})` : ''}`, `      ${c.reason}${c.names ? `: ${c.names.join(', ')}` : ''}`);
  }
  if (r.skipped.notDatabases) L.push(`  (${r.skipped.notDatabases} file${r.skipped.notDatabases === 1 ? '' : 's'} named like a database but without the SQLite header ${r.skipped.notDatabases === 1 ? 'was' : 'were'} ignored)`);
  return L.join('\n');
}
export function formatConnect(s: ConnectSummary): string {
  const L = [s.dryRun ? `Preview (nothing written): "${s.name}" would connect ${s.kind} ${s.where}` : `Connected "${s.name}" (${s.kind}) ${s.where}`,
    `  ${s.tables.length} table${s.tables.length === 1 ? '' : 's'}: ${s.tables.slice(0, 12).map((t) => `${t.name} (${t.columns} column${t.columns === 1 ? '' : 's'})`).join(', ')}${s.tables.length > 12 ? `, … +${s.tables.length - 12}` : ''}`,
    `  drafted ontology: ${s.drafted.entities} entities, ${s.drafted.dimensions} dimensions, ${s.drafted.metrics} metrics, ${s.drafted.joins} joins`,
    `  ${s.excludedColumns.length} secret-looking column${s.excludedColumns.length === 1 ? '' : 's'} excluded${s.excludedColumns.length ? ': ' + s.excludedColumns.slice(0, 10).join(', ') : ''} (their values are never read)`,
    `  access: read-only. ${s.access.method}. ${s.access.check}`,
    `  ${s.dryRun ? 'would write' : 'wrote'} the draft ontology ${s.draftFile}`, `  ${s.dryRun ? 'would register in' : 'registered in'} ${s.configFile} (${s.scope})${s.becomesDefault ? ' as the default source' : ''}`];
  if (s.skippedTables.length) L.push(`  skipped tables: ${s.skippedTables.join(', ')}`);
  if (s.reviewNotes.length) L.push('  review notes:', ...s.reviewNotes.slice(0, 25).map((n) => `    - ${n}`), ...(s.reviewNotes.length > 25 ? [`    … +${s.reviewNotes.length - 25} more (all of them are in the draft's report: nexus-ontology introspect)`] : []));
  for (const n of s.notes) L.push(`  ${n}`);
  L.push(s.dryRun ? `  The draft is usable at once, but every answer from it says its definitions are UNREVIEWED until you approve it (nexus-ontology approve ${s.name}).` : `  Answers from "${s.name}" are marked UNREVIEWED until you approve the draft (edit ${s.draftFile} first if you like, then: nexus-ontology approve ${s.name}).`);
  L.push(s.dryRun ? '  Next: run it again without --dry-run to connect for real.' : `  Next: 1. look at the draft (${s.draftFile})  2. nexus-ontology approve ${s.name}  3. ask: nexus-ontology ask "<question>"   (from the harness: cortex data "<question>")`);
  return L.join('\n');
}
export function formatApprove(s: ApproveSummary): string { return s.alreadyApproved ? `"${s.name}" is already approved${s.reviewedAt ? ` (${s.reviewedAt})` : ''}.` : `Approved "${s.name}": ${s.counts.entities} entities, ${s.counts.dimensions} dimensions, ${s.counts.metrics} metrics, ${s.counts.joins} joins from ${s.ontologyFile}. Answers from it are no longer marked unreviewed.${s.unreviewedJoins.length ? ` ${s.unreviewedJoins.length} proposed join${s.unreviewedJoins.length === 1 ? ' is' : 's are'} still marked "unreviewed" in the draft (${s.unreviewedJoins.join(', ')}): answers that use one say so until you delete its "unreviewed": true line.` : ''} Ask with: nexus-ontology ask "<question>"   (from the harness: cortex data "<question>").`; }
export function formatRemove(s: RemoveSummary): string { return `Removed "${s.name}" from ${s.configFile}${s.draftDeleted ? ' and deleted its draft file' : ''}. The database itself was not touched.${s.newDefault ? ` The default source is now "${s.newDefault}".` : ''}${s.remaining.length ? '' : ' No sources remain.'}`; }
export function formatSources(r: SourcesResult): string {
  const flags = (s: SourceListing): string => [s.default ? 'default' : '', s.reviewed === false ? 'UNREVIEWED draft' : s.reviewed === true ? 'reviewed' : 'hand-written (no review state)', 'read-only', s.inScope ? 'in scope here' : ''].filter(Boolean).join(' · ');
  const L = [r.message, ...r.sources.map((s) => `  ${s.default ? '*' : ' '} ${s.name}  ${s.kind}  ${s.where}  [${flags(s)}]`), ...(r.configFile ? [`  config: ${r.configFile}`] : [])];
  if (!r.sources.length || (r.demo && r.sources.length === 1)) L.push('Next: nexus-ontology detect [dir]   to look for databases, then: nexus-ontology connect --sqlite <file> | --stdb <database>   (from the harness: cortex ontology connect …)');
  for (const s of r.sources.filter((x) => x.definitionsNote)) L.push(`Note: ${s.definitionsNote}`);
  for (const s of r.sources.filter((x) => x.reviewed === false)) L.push(`Next: look at the draft${s.ontology ? ` (${s.ontology})` : ''}, then: nexus-ontology approve ${s.name}   (answers from "${s.name}" say UNREVIEWED until then)`);
  return L.join('\n');
}
