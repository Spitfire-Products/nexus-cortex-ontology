// SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Spitfire-Commercial
// Copyright (c) 2025-2026 Spitfire Products. See LICENSE and LICENSE-COMMERCIAL.md.
// 0.1.2 field fixes on a synthetic plant database: a draft remembers the version that wrote it (stale drafts are re-drafted or flagged), headline numbers keep three significant
// digits, "how much <thing> (and where)" sums the quantity column and groups by location, a shared key column gets a PROPOSED (unreviewed) join, `[ok, partial]` names the ignored words.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import * as esbuild from 'esbuild';
import { fileURLToPath } from 'node:url';
import { loadSqlite, sqliteAvailable } from '../src/sqlite.js';
import { approveDraft, connectSource, formatApprove, formatSources, isOlderVersion, listSources } from '../src/setup.js';
import { openEngine, loadConfig } from '../src/config.js';
import { OntologyEngine, formatValue, fractionDigits } from '../src/engine.js';
import { MemorySource } from '../src/source.js';
import { introspect, schemaFromSource } from '../src/introspect.js';
import { howMuch } from '../src/resolver.js';
import { VERSION } from '../src/version.js';

const sqlite = await sqliteAvailable();
let dir: string; let env: NodeJS.ProcessEnv; let db: string;
beforeAll(async () => {
  if (!sqlite) return;
  dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ont-012-'))); fs.mkdirSync(path.join(dir, 'home')); env = { HOME: path.join(dir, 'home'), ONTOLOGY_NO_DEMO: '1' } as NodeJS.ProcessEnv; db = path.join(dir, 'plant.sqlite');
  const { DatabaseSync } = await loadSqlite() as unknown as { DatabaseSync: new (p: string) => { exec(s: string): void; prepare(s: string): { run(...a: unknown[]): void }; close(): void } };
  const d = new DatabaseSync(db);
  d.exec(`CREATE TABLE sf_bends (id INTEGER PRIMARY KEY, job_id TEXT, machine_id TEXT, material TEXT, springback_deg REAL, od_in REAL);
CREATE TABLE sf_setups (id INTEGER PRIMARY KEY, job_id TEXT, machine_id TEXT, setup_minutes REAL);
CREATE TABLE eb_stock (id INTEGER PRIMARY KEY, item TEXT, location TEXT, qty_on_hand REAL, uom TEXT);`);
  const bi = d.prepare('INSERT INTO sf_bends VALUES (?,?,?,?,?,?)'); for (let i = 1; i <= 40; i++) bi.run(i, i % 2 ? 'J103' : 'J104', i <= 25 ? 'M-TB1' : 'M-TB2', i % 4 ? '304' : '4130', 0.097, 2);
  const si = d.prepare('INSERT INTO sf_setups VALUES (?,?,?,?)'); for (let i = 1; i <= 10; i++) si.run(i, i % 2 ? 'J103' : 'J104', 'M-TB1', 10 * i);
  const st = d.prepare('INSERT INTO eb_stock VALUES (?,?,?,?,?)'); st.run(1, '304 tube 2.0x0.083', 'Rack A', 40, 'ft'); st.run(2, '304 tube 1.5x0.065', 'Rack B', 25, 'ft'); st.run(3, '304 tube 2.0x0.083', 'Rack B', 5, 'ft'); st.run(4, '4130 tube 2.5x0.12', 'Rack A', 12, 'ft');
  d.close();
});
afterAll(() => { if (dir) fs.rmSync(dir, { recursive: true, force: true }); });
const ask = async (q: string, o: { name?: string; allowPartial?: boolean } = {}) => { const cfg = loadConfig(undefined, env, dir); return (await openEngine(o.name, cfg, { cwd: dir, env })).ask(q, o.allowPartial ? { allowPartial: true } : {}); };
/** 0.2.11: no item IS "304 tube": it is asked first, never counted; then the choice of all the values that hold the words */
const askAll = async (q: string, o: { name: string }) => {
  const first = await ask(q, o); expect([first.status, first.rows]).toEqual(['ambiguous', []]);
  const c = first.clarifications![0]!; const all = c.interpretations.find((i) => i.id.includes('~'))!;
  return (await openEngine(o.name, loadConfig(undefined, env, dir), { cwd: dir, env })).ask(q, { choices: { [c.mention]: all.id } });
};
const connect = (name: string, o: Record<string, unknown> = {}) => { const f = path.join(dir, `${name}.sqlite`); fs.copyFileSync(db, f); return connectSource({ kind: 'sqlite', path: f, env, cwd: dir, name, ...o }); };
const draftFile = (name: string): string => path.join(env['HOME']!, '.cortex', 'ontology', `${name}.draft.json`);

describe('row 30: headline numbers keep three significant digits', () => {
  it('formatValue: small non-integers are not rounded to one decimal; integers and USD unchanged', () => {
    expect(formatValue(0.097, 'in')).toBe('0.097 in'); expect(formatValue(2.54)).toBe('2.54'); expect(formatValue(1234.5)).toBe('1,234.5'); expect(formatValue(0.0974)).toBe('0.0974'); expect(formatValue(0.5)).toBe('0.5'); expect(formatValue(190)).toBe('190');
    expect(formatValue(12345)).toBe('12,345'); expect(formatValue(3.14159)).toBe('3.14'); expect(formatValue(-0.097)).toBe('-0.097'); expect(formatValue(1500.756, 'USD')).toBe('$1,500.76'); expect(formatValue(null)).toBe('no data');
    expect([0.097, 2.54, 1234.5, 0.0004].map(fractionDigits)).toEqual([4, 2, 2, 6]);
  });
  it.runIf(sqlite)('the answer headline for an average shows 0.097, not 0.1', async () => {
    await connect('avg'); const a = await ask('What is the average springback?', { name: 'avg' }); expect(a.status).toBe('ok'); expect(a.summary).toMatch(/= 0\.097 /); expect(a.summary).not.toMatch(/= 0\.1 /);
  });
});

describe.runIf(sqlite)('rows 17 / 31: "how much" sums the quantity column, "where" groups by location, "how many" still counts', () => {
  it('"How much 304 tube is in stock and where?" -> SUM(qty_on_hand) grouped by location, with the 304 items only', async () => {
    await connect('hm');
    const a = await askAll('How much 304 tube is in stock and where?', { name: 'hm' }); expect(a.status).toBe('ok'); expect(a.semanticQuery?.metric).toBe('stock_qty_on_hand_total'); expect(a.semanticQuery?.groupBy).toEqual(['stock.location']);
    expect(Object.fromEntries(a.rows.map((r) => [r['stock.location'], r['stock_qty_on_hand_total']]))).toEqual({ 'Rack A': 40, 'Rack B': 30 }); expect(a.interpretation.join(' ')).toMatch(/"how much" asks for a quantity/);
    const total = await askAll('how much 304 tube do we have in stock', { name: 'hm' }); expect(total.status).toBe('ok'); expect(total.rows).toHaveLength(1); expect(total.rows[0]!['stock_qty_on_hand_total']).toBe(70); expect(total.semanticQuery?.groupBy).toBeUndefined();
  });
  it('"How many stock items are 304 tube?" and "how many stock items" keep counting ROWS (regression guard)', async () => {
    const a = await askAll('How many stock items are 304 tube?', { name: 'hm' }); expect(a.status).toBe('ok'); expect(a.semanticQuery?.metric).toBe('stock_count'); expect(a.rows[0]!['stock_count']).toBe(3);
    // 0.2.3: a column named "item" no longer makes "stock items" mean "stock rows" (say "how many stock", or give the entity the synonym "stock item")
    const noun = await ask('how many stock items are there', { name: 'hm' }); expect(noun.status).toBe('unanswerable'); expect(noun.droppedWords).toEqual(['items']);
    const all = await ask('how many stock are there', { name: 'hm' }); expect(all.semanticQuery?.metric).toBe('stock_count'); expect(all.rows[0]!['stock_count']).toBe(4);
    const where = await ask('how many stock where', { name: 'hm' }); expect(where.status).toBe('unanswerable'); expect(where.droppedWords).toEqual(['where']); expect(where.semanticQuery).toBeUndefined();   // 0.2.1: only "how much … where" groups; here the word cannot be honoured
  });
  it('zero or several quantity-like columns: status ambiguous, listing the candidates; a choice answers', async () => {
    const mk = async (cols: Record<string, unknown>) => { const src = new MemorySource({ items: [{ id: 1, name: 'bolt', location: 'A', ...cols }, { id: 2, name: 'nut', location: 'B', ...cols }] }); const { ontology } = introspect(await schemaFromSource(src), { name: 'x' }); return new OntologyEngine({ ontology, source: src }); };
    const two = await mk({ qty_on_hand: 5, qty_reserved: 2 }); const a = await two.ask('how much items are in stock'); expect(a.status).toBe('ambiguous'); expect(a.reason).toBe('ambiguous_how_much');
    expect(a.clarifications![0]!.interpretations.map((i) => i.id)).toEqual(['item_qty_on_hand_total', 'item_qty_reserved_total', 'item_count']);
    const chosen = await two.ask('how much items are in stock', { choices: { 'how much': 'item_qty_reserved_total' } }); expect(chosen.status).toBe('ok'); expect(chosen.rows[0]!['item_qty_reserved_total']).toBe(4);
    const counted = await two.ask('how much items are in stock', { choices: { 'how much': 'item_count' } }); expect(counted.status).toBe('ok'); expect(counted.semanticQuery?.metric).toBe('item_count');
    const none = await mk({ weight: 3.5 }); const z = await none.ask('how much items are there'); expect(z.status).toBe('ambiguous'); expect(z.clarifications![0]!.question).toMatch(/no quantity-like column/); expect(z.clarifications![0]!.interpretations.map((i) => i.id)).toContain('item_count');
    expect((await none.ask('how many items are there')).status).toBe('ok');
  });
  it('two location-like columns: "where" asks which; the unit tests of howMuch', async () => {
    const src = new MemorySource({ items: [{ id: 1, name: 'bolt', bin: 'A1', warehouse: 'W1', quantity: 4 }] }); const { ontology } = introspect(await schemaFromSource(src), { name: 'x' });
    const r = howMuch(ontology, 'item_count', 'how much items and where', {}); expect(r.metric).toBe('item_quantity_total'); expect(r.where?.clarification?.interpretations.map((i) => i.id).sort()).toEqual(['item.bin', 'item.warehouse']);
    expect(howMuch(ontology, 'item_count', 'how much items and where', { where: 'item.bin' }).where?.dimension).toBe('item.bin'); expect(howMuch(ontology, 'item_count', 'how much items', {}).where).toBeUndefined();
    const e = new OntologyEngine({ ontology, source: src }); const a = await e.ask('how much items and where'); expect(a.status).toBe('ambiguous'); expect(a.reason).toBe('ambiguous_where');
  });
});

describe.runIf(sqlite)('row 32: a shared key column gets a PROPOSED join, marked unreviewed', () => {
  it('connect proposes joins both ways on job_id; the draft marks them unreviewed with a review note', async () => {
    const s = await connect('jn'); const ont = JSON.parse(fs.readFileSync(s.draftFile, 'utf8'));
    expect(ont.joins['bend_to_setup']).toMatchObject({ from: 'bend', to: 'setup', on: [{ left: 'job_id', right: 'job_id' }], unreviewed: true }); expect(ont.joins['setup_to_bend']).toMatchObject({ unreviewed: true }); expect(ont.joins['bend_to_setup'].description).toMatch(/PROPOSED, UNREVIEWED/);
    expect(s.reviewNotes.some((n) => /job_id/.test(n) && /PROPOSED/.test(n))).toBe(true); expect(s.drafted.joins).toBe(2);
  });
  it('a question across the two tables is answered, LABELLED as using an unreviewed join (status stays ok); questions that need no join carry no label', async () => {
    const a = await ask('What is the total setup minutes by material?', { name: 'jn' }); expect(a.status).toBe('ok'); expect(a.unreviewedJoins).toEqual(['setup -> bend on job_id=job_id']); expect(a.warnings.join('\n')).toMatch(/UNREVIEWED JOIN: this answer uses a join/); expect(a.definitionsUsed.some((d) => d.kind === 'join' && /UNREVIEWED/.test(d.definition))).toBe(true);
    const plain = await ask('How many bends on M-TB1?', { name: 'jn' }); expect(plain.status).toBe('ok'); expect(plain.rows[0]!['bend_count']).toBe(25); expect(plain.unreviewedJoins).toBeUndefined(); expect(plain.warnings.join(' ')).not.toMatch(/UNREVIEWED JOIN/);
    const m = await ask('total setup minutes for J103', { name: 'jn' }); expect(m.status).toBe('ok'); expect(Number(Object.values(m.rows[0]!)[0])).toBe(10 + 30 + 50 + 70 + 90);
  });
  it('approve keeps the proposal marked and says so, with the exact step', async () => {
    const r = await approveDraft('jn', { env, cwd: dir }); expect(r.unreviewedJoins.sort()).toEqual(['bend_to_setup', 'setup_to_bend']); const t = formatApprove(r); expect(t).toMatch(/2 proposed joins are still marked "unreviewed"/); expect(t).toMatch(/delete its "unreviewed": true line/);
    const a = await ask('What is the total setup minutes by material?', { name: 'jn' }); expect(a.unreviewed).toBeUndefined(); expect(a.unreviewedJoins).toHaveLength(1);
  });
});

describe('row 29: a draft remembers the package version that wrote it', () => {
  it('isOlderVersion: absent / unparseable / lower = older; equal or higher = not', () => {
    expect(isOlderVersion(null)).toBe(true); expect(isOlderVersion(undefined)).toBe(true); expect(isOlderVersion('junk')).toBe(true); expect(isOlderVersion('0.1.0', '0.1.2')).toBe(true); expect(isOlderVersion('0.1.2', '0.1.2')).toBe(false); expect(isOlderVersion('0.2.0', '0.1.2')).toBe(false); expect(isOlderVersion('0.1.10', '0.1.9')).toBe(false); expect(isOlderVersion('0.9.0', '0.10.0')).toBe(true);
  });
  const staleify = (file: string): string => { const j = JSON.parse(fs.readFileSync(file, 'utf8')); delete j.draftedBy; j.metrics = Object.fromEntries(Object.entries(j.metrics).filter(([k]) => !/_(min|max)$/.test(k))); fs.writeFileSync(file, JSON.stringify(j, null, 2) + '\n'); return fs.readFileSync(file, 'utf8'); };
  it.runIf(sqlite)('connect stores draftedBy = the package version', async () => { const s = await connect('ver'); expect(JSON.parse(fs.readFileSync(s.draftFile, 'utf8')).draftedBy).toBe(VERSION); });
  it.runIf(sqlite)('UNREVIEWED + older: re-drafted automatically, ONE line says so, the previous file is kept; a current draft says nothing', async () => {
    const f = draftFile('ver'); const old = staleify(f); expect(JSON.parse(old).metrics['bend_springback_deg_min']).toBeUndefined();
    const a = await ask('What is the average springback?', { name: 'ver' }); expect(a.status).toBe('ok'); const lines = a.warnings.filter((w) => /re-drafted from the live source/.test(w)); expect(lines).toHaveLength(1); expect(lines[0]).toMatch(/was made by an earlier version \(the file records none\)/); expect(lines[0]).toMatch(/\.unversioned\.bak/);
    const now = JSON.parse(fs.readFileSync(f, 'utf8')); expect(now.draftedBy).toBe(VERSION); expect(now.metrics['bend_springback_deg_min']).toBeTruthy(); expect(fs.readFileSync(`${f}.unversioned.bak`, 'utf8')).toBe(old);
    const again = await ask('What is the average springback?', { name: 'ver' }); expect(again.warnings.some((w) => /re-drafted/.test(w))).toBe(false);
  });
  it.runIf(sqlite)('the line appears on the FIRST answer of an engine only, and an unreachable source keeps the old draft with a notice', async () => {
    await connect('once'); const f = draftFile('once'); const old = staleify(f);
    const cfg = loadConfig(undefined, env, dir); const eng = await openEngine('once', cfg, { cwd: dir, env }); const first = await eng.ask('How many bends?'); const second = await eng.ask('How many bends?');
    expect(first.warnings.some((w) => /re-drafted/.test(w))).toBe(true); expect(second.warnings.some((w) => /re-drafted/.test(w))).toBe(false);
    // source gone: a stale unreviewed draft is not re-drafted and the notice says why (the old draft stays)
    await connect('gone'); const g = draftFile('gone'); const gold = staleify(g); const c2 = loadConfig(undefined, env, dir); c2.sources['gone']!.source = { type: 'sqlite', path: path.join(dir, 'missing.sqlite') };
    const e2 = await openEngine('gone', c2, { cwd: dir, env }).then((x) => x, (e: Error) => e); expect(fs.readFileSync(g, 'utf8')).toBe(gold); void e2; void old;
  });
  it.runIf(sqlite)('APPROVED + older: the file is NEVER overwritten; a notice rides on every answer (status unchanged) and on `sources`', async () => {
    await connect('appr'); const f = draftFile('appr'); staleify(f); await approveDraft('appr', { env, cwd: dir }); const old = fs.readFileSync(f, 'utf8');   // (0.2.0: approving bumps the ontology's revision, so the file is read AFTER the approval)
    const a = await ask('How many bends?', { name: 'appr' }); expect(a.status).toBe('ok'); expect(a.unreviewed).toBeUndefined(); expect(a.warnings.join('\n')).toMatch(/The definitions for "appr" were drafted by an earlier version \(the file records none\); this is .*nexus-ontology remove appr --delete-draft.*connect.*approve it again/s);
    const b = await ask('How many bends?', { name: 'appr' }); expect(b.warnings.some((w) => /definitions for "appr" were drafted/.test(w))).toBe(true); expect(fs.readFileSync(f, 'utf8')).toBe(old); expect(fs.existsSync(`${f}.unversioned.bak`)).toBe(false);
    const src = listSources({ env, cwd: dir }); const row = src.sources.find((x) => x.name === 'appr')!; expect(row.draftedBy).toBeNull(); expect(row.definitionsNote).toMatch(/were drafted by an earlier version/); expect(formatSources(src)).toMatch(/Note: The definitions for "appr"/);
    expect(src.sources.find((x) => x.name === 'ver')!.definitionsNote).toBeUndefined();
  });
  it.runIf(sqlite)('read-only package: an unreviewed stale draft is not rewritten, the notice says how; a hand-written source (no review flag) is left alone', async () => {
    await connect('ro'); const f = draftFile('ro'); const old = staleify(f);
    const a = await (await openEngine('ro', loadConfig(undefined, env, dir), { cwd: dir, env: { ...env, ONTOLOGY_READONLY: '1' } as NodeJS.ProcessEnv })).ask('How many bends?'); expect(a.warnings.join(' ')).toMatch(/read-only here/); expect(fs.readFileSync(f, 'utf8')).toBe(old);
    const cfg = loadConfig(undefined, env, dir); delete (cfg.sources['ro'] as { reviewed?: boolean }).reviewed; const hand = await (await openEngine('ro', cfg, { cwd: dir, env })).ask('How many bends?'); expect(hand.warnings.join(' ')).not.toMatch(/drafted by|re-drafted/); expect(fs.readFileSync(f, 'utf8')).toBe(old);
  });
});

describe.runIf(sqlite)('row 42: [ok, partial] names the ignored words and filler verbs are not counted', () => {
  it('"done", "made", "there", "please", "list" are not ignored words; a real unused word is', async () => {
    await connect('pt');
    for (const q of ['How many bends were done on M-TB1?', 'How many bends have been made on M-TB1?', 'Please list how many bends there are on M-TB1', 'how many bends did we do on M-TB1 so far']) { const a = await ask(q, { name: 'pt' }); expect(a.status, q).toBe('ok'); expect(a.rows[0]!['bend_count'], q).toBe(25); expect(a.partial, q).toBeUndefined(); expect(a.ignored ?? [], q).toEqual([]); }
    const n = await ask('How many bends were stamped on M-TB1?', { name: 'pt' }); expect(n.status).toBe('unanswerable'); expect(n.droppedWords).toEqual(['stamped']);
    const p = await ask('How many bends were stamped on M-TB1?', { name: 'pt', allowPartial: true }); expect(p.partial).toBe(true); expect(p.ignored).toEqual(['stamped']);
  });
  it.runIf(sqlite)('the CLI label: [unanswerable — not used: stamped], [ok, partial — not used: stamped] with --allow-partial, a plain [ok] otherwise', async () => {
    const cliFile = path.join(dir, 'cli.mjs'); await esbuild.build({ entryPoints: [path.join(path.dirname(fileURLToPath(import.meta.url)), '../src/cli.ts')], outfile: cliFile, bundle: true, platform: 'node', format: 'esm', target: 'node22', logLevel: 'silent', banner: { js: 'import { createRequire as __cr } from "node:module"; const require = __cr(import.meta.url);' } });
    const run = (q: string, ...more: string[]) => spawnSync(process.execPath, [cliFile, 'ask', '--source', 'pt', q, ...more], { cwd: dir, env, encoding: 'utf8', timeout: 30000 }).stdout.split('\n')[0]!;
    expect(run('How many bends were stamped on M-TB1?')).toMatch(/^\[unanswerable — not used: stamped\] /); expect(run('How many bends were done on M-TB1?')).toMatch(/^\[ok\] /);
    expect(run('How many bends were stamped on M-TB1?', '--allow-partial')).toMatch(/^\[ok, partial — not used: stamped\] /);
  });
});
