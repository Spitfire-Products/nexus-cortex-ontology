/**
 * Setup core (detect / connect / approve / remove / sources), the unreviewed marking, directory scoping, ONTOLOGY_READONLY / ONTOLOGY_NO_DEMO and the
 * MCP configuration tools. Every test works in a fresh mkdtemp directory (HOME is injected through `env`); the sqlite files are built here with the
 * built-in node:sqlite (Node >= 22.5, no `sqlite3` binary needed).
 */
import { afterEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { loadConfig, openEngine, pickSource, type OntologyConfig } from '../src/config.js';
import { StdbHttpSource } from '../src/stdb.js';
import { loadSqlite, planSqliteOpen, readSqliteHeader, sqliteAvailable } from '../src/sqlite.js';
import { createOntologyMCP } from '../src/mcp.js';
import { unreviewedWarning } from '../src/util.js';
import { MAIN_Q } from './golden.js';
import { PLANTED_SECRET, allText, makeShopDb, sha, snapshot } from './shopDb.js';
import { SetupError, approveDraft, connectSource, describeScope, detectSources, formatConnect, formatDetect, listSources, removeSource, type ConnectSummary } from '../src/setup.js';

const dirs: string[] = [];
const tmp = (): string => { const d = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ont-setup-'))); dirs.push(d); return d; };
afterEach(() => { for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true }); });
const sqlite = await sqliteAvailable();
const Q = 'what is the total qty of scrap event';
const codeOf = async (p: Promise<unknown>): Promise<string> => { try { await p; return 'no error'; } catch (e) { return e instanceof SetupError ? e.code : `other: ${(e as Error).message}`; } };
/** a project directory with a database in it, and a separate HOME */
async function world(o: { wal?: boolean } = {}) {
  const root = tmp(); const home = path.join(root, 'home'); const proj = path.join(root, 'proj'); fs.mkdirSync(home); fs.mkdirSync(proj);
  const db = path.join(proj, 'shop.db'); await makeShopDb(db, o);
  return { root, home, proj, db, env: { HOME: home } as NodeJS.ProcessEnv, cfgFile: path.join(home, '.cortex', 'ontology.json') };
}

describe.runIf(sqlite)('detectSources', () => {
  it('finds sqlite files by HEADER (a .db text decoy is not one, a renamed database is), skips symlinks, node_modules, .git and dot-directories, and limits depth', async () => {
    const w = await world(); const p = w.proj;
    fs.writeFileSync(path.join(p, 'notes.db'), 'this is just text, not a database '.repeat(40));
    fs.copyFileSync(w.db, path.join(p, 'renamed.dat'));
    fs.symlinkSync(w.db, path.join(p, 'link.db'));
    for (const d of ['node_modules/x', '.git', '.hidden', 'a/b/c', 'a/b/c/d']) fs.mkdirSync(path.join(p, d), { recursive: true });
    for (const f of ['node_modules/x/n.db', '.git/g.db', '.hidden/h.db', 'a/b/c/deep.db', 'a/b/c/d/too-deep.db']) fs.copyFileSync(w.db, path.join(p, f));
    const r = await detectSources(p, { env: w.env });
    const sq = r.candidates.filter((c) => c.kind === 'sqlite').map((c) => c.path).sort();
    expect(sq).toEqual(['a/b/c/deep.db', 'renamed.dat', 'shop.db']);
    expect(r.skipped.symlinks).toBe(1); expect(r.skipped.ignoredDirs).toBeGreaterThanOrEqual(3); expect(r.skipped.notDatabases).toBe(1);
    const shop = r.candidates.find((c) => c.path === 'shop.db')!; expect(shop).toMatchObject({ kind: 'sqlite', connectable: true, tables: 4, walMode: false }); expect(shop.sizeBytes).toBeGreaterThan(0); expect(shop.reason).toMatch(/4 tables/);
    expect(formatDetect(r)).toMatch(/CAN CONNECT/);
  });
  it('opening a WAL database to count its tables creates nothing beside it, and changes nothing', async () => {
    const w = await world({ wal: true }); expect(readSqliteHeader(w.db).wal).toBe(true);
    const before = snapshot(w.proj); const h = sha(w.db);
    const r = await detectSources(w.proj, { env: w.env });
    expect(r.candidates[0]).toMatchObject({ kind: 'sqlite', walMode: true, tables: 4, connectable: true });
    expect(snapshot(w.proj)).toBe(before); expect(sha(w.db)).toBe(h); expect(fs.readdirSync(w.proj)).toEqual(['shop.db']);
  });
  it('reports connection variable NAMES from env files and never a value; they are "found, adapter not available"', async () => {
    const w = await world(); const secret = 'hunter2-PLANTED-PW';
    fs.writeFileSync(path.join(w.proj, '.env'), `# local\nDATABASE_URL=postgres://app:${secret}@db.internal:5432/shop\nPGPASSWORD=${secret}\nexport MYSQL_HOST=localhost\nREPORT_DSN="${secret}"\nAPI_TOKEN=${secret}\nPLAIN=1\n`);
    fs.mkdirSync(path.join(w.proj, 'svc')); fs.writeFileSync(path.join(w.proj, 'svc', '.env.local'), `DB_URL=sqlite:///${secret}\nOTHER=x\n`);
    const r = await detectSources(w.proj, { env: w.env });
    const vars = r.candidates.filter((c) => c.kind === 'connection-variables');
    expect(vars.map((c) => c.path).sort()).toEqual(['.env', 'svc/.env.local']);
    expect(vars.find((c) => c.path === '.env')!.names).toEqual(['DATABASE_URL', 'MYSQL_HOST', 'PGPASSWORD', 'REPORT_DSN']);
    for (const c of vars) { expect(c.connectable).toBe(false); expect(c.reason).toMatch(/found, adapter not available/); }
    const everything = JSON.stringify(r) + formatDetect(r); expect(everything).not.toContain(secret); expect(everything).not.toContain('postgres://'); expect(everything).not.toContain('db.internal');
    expect(everything).not.toMatch(/API_TOKEN|PLAIN/);
  });
  it('reports a SpacetimeDB module marker with the database name a config file states; a Cargo.toml alone is a module without a known name', async () => {
    const w = await world(); fs.rmSync(w.db);
    fs.mkdirSync(path.join(w.proj, 'app')); fs.writeFileSync(path.join(w.proj, 'app', 'spacetime.json'), JSON.stringify({ 'module-path': './spacetimedb', database: 'shop-floor-demo' }));
    fs.mkdirSync(path.join(w.proj, 'other')); fs.writeFileSync(path.join(w.proj, 'other', 'Cargo.toml'), '[package]\nname = "m"\n[dependencies]\nspacetimedb = { version = "2.13" }\n');
    fs.mkdirSync(path.join(w.proj, 'plain')); fs.writeFileSync(path.join(w.proj, 'plain', 'Cargo.toml'), '[package]\nname = "x"\n[dependencies]\nserde = "1"\n');
    const r = await detectSources(w.proj, { env: w.env });
    expect(r.candidates.map((c) => [c.kind, c.path, c.database, c.connectable])).toEqual([['stdb-module', 'app', 'shop-floor-demo', true], ['stdb-module', 'other', undefined, false]]);
    expect(r.candidates[0]!.reason).toMatch(/a SpacetimeDB module is defined here/); expect(r.candidates[1]!.reason).toMatch(/no config file states its database name/);
  });
  it('refuses the filesystem root, the home directory and a missing path; defaults to the working directory', async () => {
    const w = await world();
    expect(await codeOf(detectSources('/', { env: w.env }))).toBe('refused-path'); expect(await codeOf(detectSources(w.home, { env: w.env }))).toBe('refused-path');
    expect(await codeOf(detectSources(path.join(w.root, 'nope'), { env: w.env }))).toBe('bad-path');
    expect((await detectSources(undefined, { env: w.env, cwd: w.proj })).candidates[0]!.path).toBe('shop.db');
  });
  it('a database that is already connected is reported as such and is not offered again', async () => {
    const w = await world(); await connectSource({ kind: 'sqlite', path: w.db, env: w.env, cwd: w.proj });
    const r = await detectSources(w.proj, { env: w.env, cwd: w.proj }); expect(r.candidates[0]).toMatchObject({ connectable: false, connectedAs: 'shop' });
  });
});

describe.runIf(sqlite)('connectSource', () => {
  it('a dry run writes NOTHING (no config, no draft, no directory) and returns the full summary', async () => {
    const w = await world(); const homeBefore = snapshot(w.root); const h = sha(w.db);
    const s = await connectSource({ kind: 'sqlite', path: w.db, env: w.env, cwd: w.proj, dryRun: true });
    expect(snapshot(w.root)).toBe(homeBefore); expect(sha(w.db)).toBe(h); expect(fs.existsSync(path.join(w.home, '.cortex'))).toBe(false);
    expect(s).toMatchObject({ name: 'shop', kind: 'sqlite', dryRun: true, scope: 'global', reviewed: false, becomesDefault: true, drafted: { entities: 4 } });
    expect(s.tables.map((t) => t.name).sort()).toEqual(['operators', 'orders', 'scrap_events', 'tubes']); expect(s.drafted.metrics).toBeGreaterThan(4); expect(s.drafted.joins).toBeGreaterThanOrEqual(2);
    expect(s.excludedColumns).toEqual(['operators.api_token']); expect(s.reviewNotes.length).toBeGreaterThan(0);
    expect(s.draftFile).toBe(path.join(w.home, '.cortex', 'ontology', 'shop.draft.json')); expect(s.configFile).toBe(w.cfgFile);
    expect(s.access.check).toMatch(/identical before and after/); const text = formatConnect(s); expect(text).toMatch(/Preview \(nothing written\)/); expect(text).toMatch(/UNREVIEWED/);
    expect(JSON.stringify(s) + text).not.toContain(PLANTED_SECRET);
  });
  it('connects for real: the draft and the config are written, the config entry carries reviewed:false, addedAt and root, and no secret value lands anywhere', async () => {
    const w = await world(); const h = sha(w.db); const dirBefore = snapshot(w.proj);
    const s = await connectSource({ kind: 'sqlite', path: w.db, env: w.env, cwd: w.proj, now: new Date('2026-12-10T12:00:00Z') });
    const cfg = JSON.parse(fs.readFileSync(w.cfgFile, 'utf8'));
    expect(cfg).toEqual({ sources: { shop: { source: { type: 'sqlite', path: w.db }, ontology: s.draftFile, reviewed: false, addedAt: '2026-12-10T12:00:00.000Z', root: w.proj } }, default: 'shop' });
    const draft = JSON.parse(fs.readFileSync(s.draftFile, 'utf8')); expect(draft.name).toBe('shop'); expect(draft.governance.excludeColumns).toEqual(['operators.api_token']);
    expect(allText(w.home)).not.toContain(PLANTED_SECRET); expect(JSON.stringify(s)).not.toContain(PLANTED_SECRET);
    expect(sha(w.db)).toBe(h); expect(snapshot(w.proj)).toBe(dirBefore);   // the database and its directory are untouched
    expect(fs.readdirSync(path.join(w.home, '.cortex')).sort()).toEqual(['ontology', 'ontology.json']);   // no lock or temp file is left behind
  });
  it('never reads the VALUES of a secret-looking column (the sampler does not select it)', async () => {
    const w = await world(); const fetched: string[] = [];
    await connectSource({ kind: 'sqlite', path: w.db, env: w.env, cwd: w.proj, dryRun: true, open: async (spec) => {
      const { SqliteSource } = await import('../src/sqlite.js'); const inner = await SqliteSource.open((spec as { path: string }).path);
      return { kind: 'sqlite', tables: () => inner.tables(), columns: (t) => inner.columns(t), fetch: async (t, o) => { fetched.push(...(o?.columns ?? ['*'])); return inner.fetch(t, o); }, close: () => inner.close() } as never;
    } });
    expect(fetched.length).toBeGreaterThan(5); expect(fetched).not.toContain('api_token');
  });
  it('preserves unknown keys and the other sources of an existing config; the existing default stays', async () => {
    const w = await world(); fs.mkdirSync(path.dirname(w.cfgFile), { recursive: true });
    const hand = { custom: { keep: [1, 2] }, planner: { type: 'rules' }, auditFile: '/x/audit.jsonl', sources: { hand: { source: { type: 'fixture' }, ontology: 'hand.json', note: 'mine' }, other: { source: { type: 'sqlite', path: '/x/o.db' } } }, default: 'other' };
    fs.writeFileSync(w.cfgFile, JSON.stringify(hand));
    const s = await connectSource({ kind: 'sqlite', path: w.db, env: w.env, cwd: w.proj, name: 'plant' });
    expect(s.becomesDefault).toBe(false); const cfg = JSON.parse(fs.readFileSync(w.cfgFile, 'utf8'));
    expect(cfg.custom).toEqual(hand.custom); expect(cfg.planner).toEqual(hand.planner); expect(cfg.auditFile).toBe(hand.auditFile); expect(cfg.default).toBe('other');
    expect(cfg.sources.hand).toEqual(hand.sources.hand); expect(cfg.sources.other).toEqual(hand.sources.other); expect(Object.keys(cfg.sources)).toEqual(['hand', 'other', 'plant']);
  });
  it('a corrupt config is refused and left byte-for-byte untouched; nothing is written (no draft, no lock)', async () => {
    const w = await world(); fs.mkdirSync(path.dirname(w.cfgFile), { recursive: true });
    for (const bad of ['{ not json', '[]', '{"sources": []}', '{"sources": "x"}']) {
      fs.writeFileSync(w.cfgFile, bad); const before = snapshot(w.home);
      expect(await codeOf(connectSource({ kind: 'sqlite', path: w.db, env: w.env, cwd: w.proj }))).toBe('corrupt-config');
      expect(await codeOf(connectSource({ kind: 'sqlite', path: w.db, env: w.env, cwd: w.proj, dryRun: true }))).toBe('corrupt-config');
      expect(fs.readFileSync(w.cfgFile, 'utf8')).toBe(bad); expect(snapshot(w.home)).toBe(before);
    }
  });
  it('the new source becomes the default over the built-in demo (no config, an empty config, or a fixture default); an existing real default is kept', async () => {
    const w = await world(); expect(loadConfig(undefined, w.env, w.proj).default).toBe('demo');
    await connectSource({ kind: 'sqlite', path: w.db, env: w.env, cwd: w.proj });
    expect(loadConfig(undefined, w.env, w.proj).default).toBe('shop'); expect(listSources({ env: w.env, cwd: w.proj }).sources.map((x) => [x.name, x.default])).toEqual([['shop', true]]);
    const w2 = await world(); fs.mkdirSync(path.dirname(w2.cfgFile), { recursive: true }); fs.writeFileSync(w2.cfgFile, JSON.stringify({ sources: { demo: { source: { type: 'fixture' } } }, default: 'demo' }));
    await connectSource({ kind: 'sqlite', path: w2.db, env: w2.env, cwd: w2.proj }); expect(JSON.parse(fs.readFileSync(w2.cfgFile, 'utf8')).default).toBe('shop');
    const w3 = await world(); fs.mkdirSync(path.dirname(w3.cfgFile), { recursive: true }); fs.writeFileSync(w3.cfgFile, JSON.stringify({ sources: {} }));
    await connectSource({ kind: 'sqlite', path: w3.db, env: w3.env, cwd: w3.proj }); expect(JSON.parse(fs.readFileSync(w3.cfgFile, 'utf8')).default).toBe('shop');
  });
  it('project scope writes <cwd>/.cortex/ontology.json and the draft beside it (and says it replaces the global config)', async () => {
    const w = await world(); const s = await connectSource({ kind: 'sqlite', path: w.db, env: w.env, cwd: w.proj, scope: 'project' });
    expect(s.configFile).toBe(path.join(w.proj, '.cortex', 'ontology.json')); expect(fs.existsSync(path.join(w.proj, '.cortex', 'ontology', 'shop.draft.json'))).toBe(true);
    expect(fs.existsSync(path.join(w.home, '.cortex'))).toBe(false); expect(s.notes.join(' ')).toMatch(/project config replaces the global one/);
  });
  it('ONTOLOGY_CONFIG decides the global config file, and the drafts go beside it', async () => {
    const w = await world(); const cfg = path.join(w.root, 'cfgdir', 'my.json'); const s = await connectSource({ kind: 'sqlite', path: w.db, env: { ...w.env, ONTOLOGY_CONFIG: cfg }, cwd: w.proj });
    expect(s.configFile).toBe(cfg); expect(s.draftFile).toBe(path.join(w.root, 'cfgdir', 'ontology', 'shop.draft.json')); expect(fs.existsSync(cfg)).toBe(true); expect(fs.existsSync(w.cfgFile)).toBe(false);
  });
  it('names: derived from the file (and made unique), explicit names are validated, the same database cannot be connected twice, an existing draft is never overwritten', async () => {
    const w = await world(); const second = path.join(w.proj, 'shop.sqlite'); fs.copyFileSync(w.db, second);
    expect((await connectSource({ kind: 'sqlite', path: w.db, env: w.env, cwd: w.proj })).name).toBe('shop');
    expect(await codeOf(connectSource({ kind: 'sqlite', path: w.db, env: w.env, cwd: w.proj }))).toBe('already-added');
    expect((await connectSource({ kind: 'sqlite', path: second, env: w.env, cwd: w.proj })).name).toBe('shop-2');
    const third = path.join(w.proj, 'copy.db'); fs.copyFileSync(w.db, third);
    expect(await codeOf(connectSource({ kind: 'sqlite', path: third, env: w.env, cwd: w.proj, name: 'Bad Name!' }))).toBe('bad-argument');
    expect(await codeOf(connectSource({ kind: 'sqlite', path: third, env: w.env, cwd: w.proj, name: 'shop' }))).toBe('id-in-use');
    await removeSource('shop-2', { env: w.env, cwd: w.proj });   // the draft stays on disk …
    expect(await codeOf(connectSource({ kind: 'sqlite', path: second, env: w.env, cwd: w.proj, name: 'shop-2' }))).toBe('draft-exists');   // … and is never overwritten
  });
  it('refusals: missing file, a directory, a .db text decoy, a system path, a URL/connection string (without echoing it), another kind, credential arguments', async () => {
    const w = await world(); const run = (o: Record<string, unknown>) => codeOf(connectSource({ env: w.env, cwd: w.proj, ...o } as never));
    expect(await run({ kind: 'sqlite', path: path.join(w.proj, 'nope.db') })).toBe('bad-path'); expect(await run({ kind: 'sqlite', path: w.proj })).toBe('bad-path'); expect(await run({ kind: 'sqlite' })).toBe('bad-path');
    fs.writeFileSync(path.join(w.proj, 'decoy.db'), 'just text '.repeat(100)); expect(await run({ kind: 'sqlite', path: path.join(w.proj, 'decoy.db') })).toBe('not-sqlite');
    if (fs.existsSync('/etc/passwd')) expect(await run({ kind: 'sqlite', path: '/etc/passwd' })).toBe('refused-path');
    fs.mkdirSync(path.join(w.home, '.ssh')); fs.copyFileSync(w.db, path.join(w.home, '.ssh', 'x.db')); expect(await run({ kind: 'sqlite', path: path.join(w.home, '.ssh', 'x.db') })).toBe('refused-path');
    const url = 'postgres://app:S3cretPw@db.internal/shop'; let msg = ''; try { await connectSource({ kind: 'sqlite', path: url, env: w.env, cwd: w.proj }); } catch (e) { msg = (e as Error).message; }
    expect(msg).toMatch(/connection URL/); expect(msg).not.toContain('S3cretPw'); expect(msg).not.toContain('db.internal');
    expect(await run({ kind: 'postgres', path: w.db })).toBe('unsupported'); expect(await run({})).toBe('bad-argument');
    for (const k of ['token', 'password', 'connectionString', 'dsn', 'url', 'apiKey']) expect(await run({ kind: 'stdb', database: 'x', [k]: 'abc' }), k).toBe('credentials-refused');
    expect(await run({ kind: 'stdb', database: 'x', host: 'https://u:pw@h.example' })).toBe('credentials-refused'); expect(await run({ kind: 'stdb', database: 'bad name' })).toBe('bad-argument');
    expect(await run({ kind: 'stdb', database: 'postgres://u:pw@h/db' })).toBe('bad-argument'); expect(await run({ kind: 'stdb', database: 'x', host: 'ftp://h' })).toBe('bad-argument'); expect(await run({ kind: 'stdb', database: 'x', path: w.db })).toBe('bad-argument');
    expect(await run({ kind: 'stdb', database: 'x', tables: ['ok', 'drop table'] })).toBe('bad-argument');
  });
  it('READ-ONLY PROOF (rollback journal): connect + queries leave the database and its directory identical', async () => {
    const w = await world(); const before = snapshot(w.proj); const h = sha(w.db);
    await connectSource({ kind: 'sqlite', path: w.db, env: w.env, cwd: w.proj });
    const eng = await openEngine(undefined, loadConfig(undefined, w.env, w.proj), { cwd: w.proj }); expect((await eng.ask(Q)).status).toBe('ok');
    expect(snapshot(w.proj)).toBe(before); expect(sha(w.db)).toBe(h);
  });
  it('READ-ONLY PROOF (WAL at rest): the old plain read-only open WOULD create -shm/-wal files; the adapter does not', async () => {
    const w = await world({ wal: true }); const before = snapshot(w.proj); const h = sha(w.db);
    expect(planSqliteOpen(w.db)).toEqual({ ok: true, immutable: true, wal: true });
    await connectSource({ kind: 'sqlite', path: w.db, env: w.env, cwd: w.proj });
    const eng = await openEngine(undefined, loadConfig(undefined, w.env, w.proj), { cwd: w.proj }); expect((await eng.ask(Q)).status).toBe('ok');
    expect(snapshot(w.proj)).toBe(before); expect(sha(w.db)).toBe(h); expect(fs.readdirSync(w.proj)).toEqual(['shop.db']);
    // the contrast: the previous adapter behaviour (readOnly flag only) leaves -shm and -wal behind
    const { DatabaseSync } = (await loadSqlite()) as unknown as { DatabaseSync: new (p: string, o?: { readOnly?: boolean }) => { prepare(s: string): { all(): unknown[] }; close(): void } };
    const old = new DatabaseSync(w.db, { readOnly: true }); old.prepare('SELECT count(*) FROM tubes').all(); old.close();
    expect(fs.readdirSync(w.proj).sort()).toEqual(['shop.db', 'shop.db-shm', 'shop.db-wal']);
  });
  it('a WAL database in use by an application (-wal and -shm present) is read without creating or changing any file', async () => {
    const w = await world({ wal: true }); const { DatabaseSync } = (await loadSqlite()) as unknown as { DatabaseSync: new (p: string) => { exec(s: string): void; close(): void } };
    const writer = new DatabaseSync(w.db); writer.exec('INSERT INTO tubes VALUES (9, \'304\', 2, 0.1)');   // opens the WAL: -wal and -shm now exist
    try {
      expect(fs.readdirSync(w.proj).sort()).toEqual(['shop.db', 'shop.db-shm', 'shop.db-wal']); expect(planSqliteOpen(w.db)).toEqual({ ok: true, immutable: false, wal: true });
      const h = sha(w.db); const s = await connectSource({ kind: 'sqlite', path: w.db, env: w.env, cwd: w.proj, dryRun: true });
      // (a reader takes its read lock in the shared-memory file, so -shm may be touched in place; what matters: no file appears or disappears, the database file is identical)
      expect(s.tables.length).toBe(4); expect(fs.readdirSync(w.proj).sort()).toEqual(['shop.db', 'shop.db-shm', 'shop.db-wal']); expect(sha(w.db)).toBe(h);
    } finally { writer.close(); }
  });
  it('a WAL database with only one of -wal / -shm (an unclean close) is refused, with the reason, and nothing is created', async () => {
    const w = await world({ wal: true }); fs.writeFileSync(`${w.db}-wal`, 'x'.repeat(64)); const before = snapshot(w.proj);
    expect(planSqliteOpen(w.db).ok).toBe(false); let msg = ''; try { await connectSource({ kind: 'sqlite', path: w.db, env: w.env, cwd: w.proj }); } catch (e) { expect((e as SetupError).code).toBe('source-error'); msg = (e as Error).message; }
    expect(msg).toMatch(/did not close it cleanly/); expect(snapshot(w.proj)).toBe(before); expect(fs.existsSync(path.join(w.home, '.cortex'))).toBe(false);
    const d = await detectSources(w.proj, { env: w.env }); expect(d.candidates[0]).toMatchObject({ connectable: false }); expect(d.candidates[0]!.reason).toMatch(/cannot be opened safely/); expect(snapshot(w.proj)).toBe(before);
  });
  it('too many tables need an explicit list; `tables` narrows the draft', async () => {
    const w = await world(); const s = await connectSource({ kind: 'sqlite', path: w.db, env: w.env, cwd: w.proj, dryRun: true, tables: 'tubes,orders,missing' });
    expect(s.tables.map((t) => t.name).sort()).toEqual(['orders', 'tubes']); expect(s.notes.join(' ')).toMatch(/"missing" was asked for but does not exist/);
    expect(await codeOf(connectSource({ kind: 'sqlite', path: w.db, env: w.env, cwd: w.proj, dryRun: true, tables: ['missing'] }))).toBe('bad-argument');
  });
  it('a failed config write removes the draft it just wrote', async () => {
    const w = await world(); fs.mkdirSync(path.dirname(w.cfgFile), { recursive: true }); fs.mkdirSync(`${w.cfgFile}.lock`);   // a directory where the lock file must go: cannot lock
    expect(await codeOf(connectSource({ kind: 'sqlite', path: w.db, env: w.env, cwd: w.proj }))).toBe('write-failed');
    expect(fs.existsSync(path.join(w.home, '.cortex', 'ontology', 'shop.draft.json'))).toBe(false); expect(fs.existsSync(w.cfgFile)).toBe(false);
  }, 20_000);   // the lock is waited for 5 s, which is the runner's own default limit
});

describe('connectSource (stdb, through a stand-in HTTP endpoint)', () => {
  const TOKEN = 'stdb-token-PLANTED-77';
  const col = (n: string) => ({ name: { some: n }, algebraic_type: {} });
  const stdbFetch = (log: string[]): typeof fetch => (async (url: string, init?: RequestInit) => {
    const u = String(url);
    if (u.includes('/schema')) return new Response(JSON.stringify({ tables: [{ name: 'orders' }, { name: 'vault_entries' }] }), { status: 200 });
    const sql = String(init?.body); log.push(sql); const t = /FROM "?(\w+)"?/.exec(sql)![1]!;
    const cols = t === 'orders' ? ['id', 'qty', 'placed_at'] : ['id', 'api_key'];
    const rows = /LIMIT 0$/.test(sql) ? [] : t === 'orders' ? [[1, 4, '2026-02-01T00:00:00Z'], [2, 6, '2026-02-03T00:00:00Z']] : [[1, 'k']];
    return new Response(JSON.stringify([{ schema: { elements: cols.map(col) }, rows }]), { status: 200 });
  }) as never;
  it('connects a database by name: only SELECT statements are sent, no token is ever stored, and the entry has no root', async () => {
    const root = tmp(); const home = path.join(root, 'h'); fs.mkdirSync(home); const log: string[] = []; const env = { HOME: home };
    const open = async (spec: unknown) => new StdbHttpSource({ database: (spec as { database: string }).database, token: TOKEN, fetchImpl: stdbFetch(log) });
    const dry = await connectSource({ kind: 'stdb', database: 'shop-floor-demo', host: 'https://stdb.example.test/', env, cwd: root, dryRun: true, open: open as never });
    expect(fs.existsSync(path.join(home, '.cortex'))).toBe(false); expect(dry.where).toBe('shop-floor-demo@https://stdb.example.test'); expect(dry.access.check).toMatch(/every one a single SELECT/);
    expect(dry.tables.map((t) => t.name).sort()).toEqual(['orders', 'vault_entries']); expect(dry.excludedColumns).toEqual(['vault_entries.api_key']);
    const s = await connectSource({ kind: 'stdb', database: 'shop-floor-demo', host: 'https://stdb.example.test/', tables: ['orders'], env, cwd: root, open: open as never });
    expect(log.length).toBeGreaterThan(0); for (const q of log) expect(q).toMatch(/^SELECT /);
    expect(log.some((q) => /\bapi_key\b/.test(q))).toBe(false);   // the secret-looking column is never selected
    const cfg = JSON.parse(fs.readFileSync(path.join(home, '.cortex', 'ontology.json'), 'utf8'));
    expect(cfg.sources[s.name]).toMatchObject({ source: { type: 'stdb', database: 'shop-floor-demo', host: 'https://stdb.example.test', tables: ['orders'] }, reviewed: false });
    expect(cfg.sources[s.name].root).toBeUndefined(); expect(allText(home)).not.toContain(TOKEN); expect(JSON.stringify([dry, s])).not.toContain(TOKEN);
    expect(await codeOf(connectSource({ kind: 'stdb', database: 'shop-floor-demo', host: 'https://stdb.example.test', env, cwd: root, open: open as never }))).toBe('already-added');
  });
  it('an unreachable or unauthorised database is a clear source-error without the token, and writes nothing', async () => {
    const root = tmp(); const home = path.join(root, 'h'); fs.mkdirSync(home);
    const open = async () => new StdbHttpSource({ database: 'x', token: TOKEN, fetchImpl: (async () => new Response('nope', { status: 401 })) as never, tables: ['orders'] });
    let msg = ''; try { await connectSource({ kind: 'stdb', database: 'x', env: { HOME: home }, cwd: root, open: open as never }); } catch (e) { expect((e as SetupError).code).toBe('source-error'); msg = (e as Error).message; }
    expect(msg).not.toContain(TOKEN); expect(fs.readdirSync(home)).toEqual([]);
  });
});

describe.runIf(sqlite)('the unreviewed marking, approve and remove', () => {
  it('end to end: detect, connect (dry run then real), ask: ok WITH the unreviewed warning; approve: the warning is gone', async () => {
    const w = await world(); const cwd = w.proj;
    const found = await detectSources(cwd, { env: w.env, cwd }); expect(found.candidates[0]).toMatchObject({ kind: 'sqlite', connectable: true });
    const dry = await connectSource({ kind: 'sqlite', path: w.db, env: w.env, cwd, dryRun: true }); expect(fs.existsSync(dry.draftFile)).toBe(false);
    const s = await connectSource({ kind: 'sqlite', path: w.db, env: w.env, cwd });
    const ask = async () => (await openEngine(undefined, loadConfig(undefined, w.env, cwd), { cwd })).ask(Q);
    const a = await ask(); expect(a.status).toBe('ok'); expect(a.rows[0]!['scrap_event_qty_total']).toBe(26);
    expect(a.unreviewed).toBe(true); expect(a.warnings[0]).toBe(unreviewedWarning('shop')); expect(a.warnings[0]).toBe('These definitions were drafted automatically and have not been reviewed; treat the figures as provisional (approve with: nexus-ontology approve shop).');
    expect(a.warnings.filter((x) => x === a.warnings[0]).length).toBe(1);
    const desc = await (await openEngine(undefined, loadConfig(undefined, w.env, cwd), { cwd })).describe(); expect(desc).toMatchObject({ unreviewed: true, sourceName: 'shop' });
    const amb = await (await openEngine(undefined, loadConfig(undefined, w.env, cwd), { cwd })).ask('what is the airspeed of a swallow'); expect(amb.status).not.toBe('ok'); expect(amb.unreviewed).toBe(true);   // every answer from an unreviewed source says so
    const ap = await approveDraft('shop', { env: w.env, cwd, now: new Date('2026-12-11T00:00:00Z') });
    expect(ap).toMatchObject({ name: 'shop', alreadyApproved: false, reviewedAt: '2026-12-11T00:00:00.000Z', configFile: w.cfgFile }); expect(ap.counts.entities).toBe(4);
    const cfg = JSON.parse(fs.readFileSync(w.cfgFile, 'utf8')); expect(cfg.sources.shop).toMatchObject({ reviewed: true, reviewedAt: '2026-12-11T00:00:00.000Z', root: w.proj }); expect(cfg.sources.shop.ontology).toBe(s.draftFile);
    const b = await ask(); expect(b.status).toBe('ok'); expect(b.unreviewed).toBeUndefined(); expect(b.warnings.join(' ')).not.toMatch(/drafted automatically/); expect(b.rows).toEqual(a.rows);
    const again = await approveDraft('shop', { env: w.env, cwd }); expect(again.alreadyApproved).toBe(true);
  });
  it('approve re-validates the draft: an invalid edit is refused (the problems named, the config unchanged); a valid edit is approved', async () => {
    const w = await world(); const s = await connectSource({ kind: 'sqlite', path: w.db, env: w.env, cwd: w.proj }); const good = fs.readFileSync(s.draftFile, 'utf8'); const cfgBefore = fs.readFileSync(w.cfgFile, 'utf8');
    const draft = JSON.parse(good); draft.metrics.scrap_event_qty_total.expr = 'nope.qty'; draft.metrics.orders_bad = { base: 'ghost', agg: 'sum', synonyms: [] }; fs.writeFileSync(s.draftFile, JSON.stringify(draft));
    let msg = ''; try { await approveDraft('shop', { env: w.env, cwd: w.proj }); } catch (e) { expect((e as SetupError).code).toBe('invalid-draft'); msg = (e as Error).message; }
    expect(msg).toMatch(/NOT approved/); expect(msg).toMatch(/metrics\.scrap_event_qty_total\.expr: unknown entity in "nope\.qty"/); expect(msg).toMatch(/metrics\.orders_bad\.base: unknown entity "ghost"/); expect(fs.readFileSync(w.cfgFile, 'utf8')).toBe(cfgBefore);
    fs.writeFileSync(s.draftFile, '{ broken'); expect(await codeOf(approveDraft('shop', { env: w.env, cwd: w.proj }))).toBe('invalid-draft');
    fs.rmSync(s.draftFile); expect(await codeOf(approveDraft('shop', { env: w.env, cwd: w.proj }))).toBe('invalid-draft');
    const edited = JSON.parse(good); edited.description = 'Reviewed by hand'; edited.metrics.scrap_event_qty_total.label = 'pieces scrapped'; fs.writeFileSync(s.draftFile, JSON.stringify(edited, null, 2));
    expect((await approveDraft('shop', { env: w.env, cwd: w.proj })).alreadyApproved).toBe(false); expect(JSON.parse(fs.readFileSync(w.cfgFile, 'utf8')).sources.shop.reviewed).toBe(true);
  });
  it('approve: an unknown name and a hand-written source (no review state) are refused', async () => {
    const w = await world(); fs.mkdirSync(path.dirname(w.cfgFile), { recursive: true }); fs.writeFileSync(w.cfgFile, JSON.stringify({ sources: { hand: { source: { type: 'fixture' } } }, default: 'hand' }));
    expect(await codeOf(approveDraft('hand', { env: w.env, cwd: w.proj }))).toBe('not-a-draft'); expect(await codeOf(approveDraft('nope', { env: w.env, cwd: w.proj }))).toBe('not-found'); expect(await codeOf(approveDraft('', { env: w.env, cwd: w.proj }))).toBe('bad-argument');
  });
  it('remove: unregisters, reassigns the default, keeps the draft unless asked, never touches the database, and never brings the demo back', async () => {
    const w = await world(); const h = sha(w.db); const before = snapshot(w.proj);
    const a = await connectSource({ kind: 'sqlite', path: w.db, env: w.env, cwd: w.proj }); const copy = path.join(w.proj, 'second.db'); fs.copyFileSync(w.db, copy); const b = await connectSource({ kind: 'sqlite', path: copy, env: w.env, cwd: w.proj });
    expect(JSON.parse(fs.readFileSync(w.cfgFile, 'utf8')).default).toBe(a.name);
    const r1 = await removeSource(a.name, { env: w.env, cwd: w.proj }); expect(r1).toMatchObject({ name: 'shop', draftDeleted: false, newDefault: 'second', remaining: ['second'] }); expect(fs.existsSync(a.draftFile)).toBe(true);
    const r2 = await removeSource('second', { env: w.env, cwd: w.proj, deleteDraft: true }); expect(r2).toMatchObject({ draftDeleted: true, remaining: [] }); expect(r2.newDefault).toBeUndefined(); expect(fs.existsSync(b.draftFile)).toBe(false);
    const cfg = JSON.parse(fs.readFileSync(w.cfgFile, 'utf8')); expect(cfg).toEqual({ sources: {} });
    expect(loadConfig(undefined, w.env, w.proj)).toEqual({ sources: {} });   // the file exists, so the built-in demo does not come back
    expect(sha(w.db)).toBe(h); expect(snapshot(w.proj).split('\n').filter((l) => !l.startsWith('second.db'))).toEqual(before.split('\n')); expect(await codeOf(removeSource('shop', { env: w.env, cwd: w.proj }))).toBe('not-found');
  });
  it('remove deletes only drafts that connect wrote (inside the ontology/ folder beside the config), never a hand-written ontology file', async () => {
    const w = await world(); fs.mkdirSync(path.dirname(w.cfgFile), { recursive: true }); const mine = path.join(w.home, 'my-ontology.json'); fs.writeFileSync(mine, '{}');
    fs.writeFileSync(w.cfgFile, JSON.stringify({ sources: { hand: { source: { type: 'fixture' }, ontology: mine } }, default: 'hand' }));
    const r = await removeSource('hand', { env: w.env, cwd: w.proj, deleteDraft: true }); expect(r.draftDeleted).toBe(false); expect(fs.existsSync(mine)).toBe(true);
  });
  it('ONTOLOGY_READONLY refuses connect (even a dry run), approve and remove; detect and sources still work', async () => {
    const w = await world(); const ro = { ...w.env, ONTOLOGY_READONLY: '1' }; await connectSource({ kind: 'sqlite', path: w.db, env: w.env, cwd: w.proj });
    expect(await codeOf(connectSource({ kind: 'sqlite', path: w.db, env: ro, cwd: w.proj, dryRun: true }))).toBe('read-only'); expect(await codeOf(approveDraft('shop', { env: ro, cwd: w.proj }))).toBe('read-only'); expect(await codeOf(removeSource('shop', { env: ro, cwd: w.proj }))).toBe('read-only');
    expect((await detectSources(w.proj, { env: ro })).candidates.length).toBe(1); expect(listSources({ env: ro, cwd: w.proj }).sources.length).toBe(1);
    for (const v of ['true', 'TRUE', '1']) expect(await codeOf(removeSource('shop', { env: { ...w.env, ONTOLOGY_READONLY: v }, cwd: w.proj }))).toBe('read-only'); expect(await codeOf(removeSource('nope', { env: { ...w.env, ONTOLOGY_READONLY: '0' }, cwd: w.proj }))).toBe('not-found');
  });
});

describe('directory scoping of the default source', () => {
  const entry = (root?: string) => ({ source: { type: 'fixture' as const }, ...(root ? { root } : {}) });
  it('matrix: nearest root containing the cwd, else the configured default, else the first source; the cwd is injectable', () => {
    const base = tmp(); const A = path.join(base, 'a'); const B = path.join(A, 'sub'); const X = path.join(base, 'x'); for (const d of [A, B, X, path.join(B, 'deep'), path.join(base, 'other')]) fs.mkdirSync(d, { recursive: true });
    const cfg: OntologyConfig = { sources: { dflt: entry(), a: entry(A), b: entry(B), x: entry(X) }, default: 'dflt' };
    expect(pickSource(cfg, path.join(B, 'deep'))).toEqual({ name: 'b', reason: 'directory' });   // nearest first
    expect(pickSource(cfg, B).name).toBe('b'); expect(pickSource(cfg, A).name).toBe('a'); expect(pickSource(cfg, X).name).toBe('x');
    expect(pickSource(cfg, path.join(base, 'other'))).toEqual({ name: 'dflt', reason: 'default' }); expect(pickSource(cfg, base).name).toBe('dflt');
    expect(pickSource({ sources: { a: entry(A), b: entry(B) } }, base)).toEqual({ name: 'a', reason: 'first' });   // no default: the first
    expect(pickSource({ sources: {} }, base)).toEqual({ name: undefined, reason: 'none' });
    const prefix = path.join(base, 'a-not-inside'); fs.mkdirSync(prefix); expect(pickSource(cfg, prefix).name).toBe('dflt');   // a sibling that merely shares a name prefix is not inside
    if (process.platform !== 'win32') { const link = path.join(base, 'link-to-b'); fs.symlinkSync(B, link); expect(pickSource(cfg, link).name).toBe('b'); }   // a symlinked cwd resolves to its real folder
  });
  it('legacy configs (no root anywhere) behave exactly as before: default, else first; an unknown default is still an error', async () => {
    const cfg: OntologyConfig = { sources: { one: { source: { type: 'fixture' } }, two: { source: { type: 'fixture' } } } };
    expect(pickSource(cfg, '/anywhere').name).toBe('one'); expect(pickSource({ ...cfg, default: 'two' }, '/anywhere').name).toBe('two');
    await expect(openEngine(undefined, { ...cfg, default: 'ghost' })).rejects.toThrow(/unknown data source "".*configured: one, two/);
    const e = await openEngine(undefined, { sources: { demo: { source: { type: 'fixture' } } }, default: 'demo' }); const a = await e.ask(MAIN_Q);
    expect(a.status).toBe('ok'); expect(a.unreviewed).toBeUndefined(); expect(a.warnings.join(' ')).not.toMatch(/drafted automatically/); expect('unreviewed' in a).toBe(false);
    expect('unreviewed' in (await e.describe())).toBe(false);
    const hand = await openEngine('demo', { sources: { demo: { source: { type: 'fixture' }, reviewed: true } } }); expect((await hand.ask(MAIN_Q)).unreviewed).toBeUndefined();   // reviewed:true marks nothing either
  });
  it('listSources / describeScope say which source a question from a directory uses, and why', async () => {
    const w = await world(); if (!sqlite) return; const other = path.join(w.root, 'other'); fs.mkdirSync(other);
    await connectSource({ kind: 'sqlite', path: w.db, env: w.env, cwd: w.proj });
    const inScope = describeScope(w.proj, { env: w.env }); expect(inScope).toMatchObject({ source: 'shop', reason: 'directory' }); expect(inScope.message).toMatch(/its folder contains this directory/);
    expect(describeScope(other, { env: w.env })).toMatchObject({ source: 'shop', reason: 'default' });
    const l = listSources({ env: w.env, cwd: w.proj }); expect(l.configFile).toBe(w.cfgFile); expect(l.sources[0]).toMatchObject({ name: 'shop', kind: 'sqlite', reviewed: false, default: true, inScope: true, where: w.db });
    expect(listSources({ env: w.env, cwd: other }).sources[0]!.inScope).toBe(false);
  });
});

describe('ONTOLOGY_NO_DEMO', () => {
  it('with no config file: zero sources (loadConfig), unless the demo is allowed (the default, by hand) — which is unchanged', () => {
    const root = tmp(); expect(loadConfig(undefined, { HOME: root, ONTOLOGY_NO_DEMO: '1' }, root)).toEqual({ sources: {} });
    expect(loadConfig(undefined, { HOME: root, ONTOLOGY_NO_DEMO: 'true' }, root)).toEqual({ sources: {} });
    expect(loadConfig(undefined, { HOME: root }, root)).toEqual({ sources: { demo: { source: { type: 'fixture' } } }, default: 'demo' });
    expect(loadConfig(undefined, { HOME: root, ONTOLOGY_NO_DEMO: '0' }, root).default).toBe('demo');
    expect(listSources({ env: { HOME: root, ONTOLOGY_NO_DEMO: '1' }, cwd: root })).toMatchObject({ sources: [], demo: false }); expect(listSources({ env: { HOME: root }, cwd: root })).toMatchObject({ demo: true });
  });
  it('a config file still wins over the switch', async () => {
    const root = tmp(); fs.mkdirSync(path.join(root, '.cortex')); fs.writeFileSync(path.join(root, '.cortex', 'ontology.json'), JSON.stringify({ sources: { demo: { source: { type: 'fixture' } } }, default: 'demo' }));
    expect(loadConfig(undefined, { HOME: root, ONTOLOGY_NO_DEMO: '1' }, root).default).toBe('demo');
  });
});

describe('MCP tools', () => {
  async function client(env: NodeJS.ProcessEnv) {
    const server = createOntologyMCP(undefined, undefined, { env }); const [a, b] = InMemoryTransport.createLinkedPair(); const c = new Client({ name: 't', version: '0' }); await Promise.all([server.connect(a), c.connect(b)]);
    const call = async (name: string, args: Record<string, unknown> = {}) => { const r = await c.callTool({ name, arguments: args }); const t = (r.content as Array<{ text: string }>)[0]!.text; let j: any; try { j = JSON.parse(t); } catch { j = undefined; } return { error: r.isError === true, text: t, j }; };
    return { c, call, names: async () => (await c.listTools()).tools.map((t) => t.name).sort(), tools: async () => (await c.listTools()).tools };
  }
  it('lists the three question tools, data_detect, and the three configuration tools; with ONTOLOGY_READONLY=1 the configuration tools do not exist', async () => {
    const root = tmp(); const all = await client({ HOME: root }); expect(await all.names()).toEqual(['data_approve', 'data_connect', 'data_describe', 'data_detect', 'data_proposals', 'data_propose', 'data_query', 'data_remove', 'data_sql']); await all.c.close();
    for (const v of ['1', 'true']) { const ro = await client({ HOME: root, ONTOLOGY_READONLY: v }); expect(await ro.names()).toEqual(['data_describe', 'data_detect', 'data_proposals', 'data_query', 'data_sql']); await ro.c.close(); }
    const off = await client({ HOME: root, ONTOLOGY_READONLY: '0' }); expect((await off.names()).length).toBe(9); await off.c.close();
    const forced = createOntologyMCP(undefined, undefined, { readOnly: true, env: {} }); const [a, b] = InMemoryTransport.createLinkedPair(); const c = new Client({ name: 't', version: '0' }); await Promise.all([forced.connect(a), c.connect(b)]); expect((await c.listTools()).tools.length).toBe(5); await c.close();
  });
  it('the descriptions tell the model: never connect without the user\'s yes, dry run first, never ask for a password, drafts are provisional', async () => {
    const t = Object.fromEntries((await (await client({ HOME: tmp() })).tools()).map((x) => [x.name, x.description ?? '']));
    expect(t['data_connect']).toMatch(/NEVER connect without the user's explicit yes/); expect(t['data_connect']).toMatch(/dry_run: true/); expect(t['data_connect']).toMatch(/Never ask the user to paste a password or connection string/); expect(t['data_connect']).toMatch(/provisional/);
    expect(t['data_detect']).toMatch(/only looks/); expect(t['data_detect']).toMatch(/never reads or returns a secret value/); expect(t['data_approve']).toMatch(/user has looked at the draft/); expect(t['data_remove']).toMatch(/never touches the database/);
    expect(t['data_query']).toMatch(/unreviewed: true/);
  });
  it('NO_DEMO with no config: every question tool answers unanswerable with a reason that sends the agent to data_detect / data_connect — never demo figures', async () => {
    const root = tmp(); const m = await client({ HOME: root, ONTOLOGY_NO_DEMO: '1' });
    for (const [tool, args] of [['data_query', { question: MAIN_Q }], ['data_sql', { semantic_query: { metric: 'waste_cost' } }], ['data_describe', {}]] as const) {
      const r = await m.call(tool, args as never); expect(r.j.status, tool).toBe('unanswerable'); expect(r.j.reason).toBe('no_data_source'); expect(r.j.summary).toMatch(/data_detect/); expect(r.j.summary).toMatch(/data_connect/); expect(r.j.summary).toMatch(/dry_run: true/); expect(r.j.rows).toEqual([]);
      expect(r.text).not.toMatch(/waste_cost|4130|\$[0-9]/);
    }
    const ro = await client({ HOME: root, ONTOLOGY_NO_DEMO: '1', ONTOLOGY_READONLY: '1' }); const r = await ro.call('data_query', { question: MAIN_Q }); expect(r.j.status).toBe('unanswerable'); expect(r.j.summary).toMatch(/not available here \(read-only\)/); expect(r.j.summary).not.toMatch(/data_connect/);
  });
  it('without NO_DEMO and without a config the demo answers exactly as before (by-hand behaviour unchanged)', async () => {
    const m = await client({ HOME: tmp() }); const r = await m.call('data_query', { question: MAIN_Q }); expect(r.j.status).toBe('ok'); expect(r.j.unreviewed).toBeUndefined();
  });
  it.runIf(sqlite)('a fresh install end to end through the tools: detect, dry run (writes nothing), connect, ask (unreviewed), approve, ask (clean), remove (no demo afterwards)', async () => {
    const w = await world(); const m = await client({ ...w.env, ONTOLOGY_NO_DEMO: '1' }); const homeBefore = snapshot(w.home);
    const det = await m.call('data_detect', { dir: w.proj }); expect(det.j.candidates[0]).toMatchObject({ kind: 'sqlite', connectable: true, path: 'shop.db' }); expect(det.j.next).toMatch(/only if they say so/); expect(snapshot(w.home)).toBe(homeBefore);
    const dry = await m.call('data_connect', { kind: 'sqlite', path: w.db, dry_run: true }); expect(dry.j.dryRun).toBe(true); expect(dry.j.next).toMatch(/ask before connecting for real/); expect(snapshot(w.home)).toBe(homeBefore);
    expect((await m.call('data_query', { question: Q })).j.reason).toBe('no_data_source');   // still nothing connected
    const real = await m.call('data_connect', { kind: 'sqlite', path: w.db }); expect(real.error).toBe(false); expect(real.j.dryRun).toBe(false); expect(real.j.next).toMatch(/unreviewed/); expect(JSON.stringify(real.j)).not.toContain(PLANTED_SECRET);
    const q1 = await m.call('data_query', { question: Q }); expect(q1.j.status).toBe('ok'); expect(q1.j.unreviewed).toBe(true); expect(q1.j.warnings[0]).toMatch(/provisional/);
    const d1 = await m.call('data_describe', {}); expect(d1.j.unreviewed).toBe(true); expect(d1.j.metrics.length).toBeGreaterThan(4);
    expect((await m.call('data_approve', { name: 'nope' })).error).toBe(true);
    const ap = await m.call('data_approve', { name: 'shop' }); expect(ap.error).toBe(false); expect(ap.j.summary).toMatch(/Approved "shop"/);
    const q2 = await m.call('data_query', { question: Q }); expect(q2.j.status).toBe('ok'); expect(q2.j.unreviewed).toBeUndefined(); expect(q2.j.warnings.join(' ')).not.toMatch(/drafted automatically/);
    const rm = await m.call('data_remove', { name: 'shop', delete_draft: true }); expect(rm.j.draftDeleted).toBe(true); expect(rm.j.summary).toMatch(/database itself was not touched/);
    expect((await m.call('data_query', { question: Q })).j.reason).toBe('no_data_source'); expect(fs.existsSync(w.db)).toBe(true); await m.c.close();
  });
  it('tool errors come back as text the model can use (isError), including a credential argument being refused', async () => {
    const m = await client({ HOME: tmp(), ONTOLOGY_NO_DEMO: '1' });
    const r = await m.call('data_connect', { kind: 'sqlite', path: 'postgres://u:pw@h/db' }); expect(r.error).toBe(true); expect(r.text).toMatch(/connection URL/); expect(r.text).not.toContain('pw@h');
    const s = await m.call('data_connect', { kind: 'stdb', database: 'bad name' }); expect(s.error).toBe(true);
  });
});

describe.runIf(sqlite)('formatting', () => {
  it('formatConnect names the draft, the review step and the read-only proof', async () => {
    const w = await world(); const s: ConnectSummary = await connectSource({ kind: 'sqlite', path: w.db, env: w.env, cwd: w.proj }); const t = formatConnect(s);
    expect(t).toMatch(/Connected "shop" \(sqlite\)/); expect(t).toMatch(/access: read-only/); expect(t).toMatch(/nexus-ontology approve shop/); expect(t).toMatch(/registered in .*ontology\.json \(global\) as the default source/);
  });
});

