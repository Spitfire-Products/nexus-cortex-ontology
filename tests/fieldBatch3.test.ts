// SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Spitfire-Commercial
// Copyright (c) 2025-2026 Spitfire Products. See LICENSE and LICENSE-COMMERCIAL.md.
// Second-install field reports (2026-12-11), a synthetic plant database: a filter word that was dropped must not read as a plain [ok]; code-like text columns (machine_id) are value-linked;
// "304 tube" finds the stock items that contain those words; numeric measures get average / minimum / maximum; connect labels column counts and says why no join was drafted.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { loadSqlite, sqliteAvailable } from '../src/sqlite.js';
import { approveDraft, connectSource, formatConnect } from '../src/setup.js';
import { openEngine, loadConfig } from '../src/config.js';

const sqlite = await sqliteAvailable();
let dir: string; let env: NodeJS.ProcessEnv; let db: string;
beforeAll(async () => {
  if (!sqlite) return;
  dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ont-b3-'))); fs.mkdirSync(path.join(dir, 'home')); env = { HOME: path.join(dir, 'home'), ONTOLOGY_NO_DEMO: '1' } as NodeJS.ProcessEnv; db = path.join(dir, 'plant.sqlite');
  const { DatabaseSync } = await loadSqlite() as unknown as { DatabaseSync: new (p: string) => { exec(s: string): void; prepare(s: string): { run(...a: unknown[]): void }; close(): void } };
  const d = new DatabaseSync(db);
  d.exec(`CREATE TABLE sf_bends (id INTEGER PRIMARY KEY, job_id TEXT, machine_id TEXT, material TEXT, springback_deg REAL, od_in REAL, wall_in REAL);
CREATE TABLE sf_setups (id INTEGER PRIMARY KEY, job_id TEXT, machine_id TEXT, setup_minutes REAL);
CREATE TABLE eb_stock (id INTEGER PRIMARY KEY, item TEXT, location TEXT, qty_on_hand REAL, uom TEXT);`);
  const bi = d.prepare('INSERT INTO sf_bends VALUES (?,?,?,?,?,?,?)'); for (let i = 1; i <= 40; i++) bi.run(i, i % 2 ? 'J103' : 'J104', i <= 25 ? 'M-TB1' : 'M-TB2', i % 3 ? '304' : '4130', 2 + (i % 5), 2, 0.083);
  const si = d.prepare('INSERT INTO sf_setups VALUES (?,?,?,?)'); for (let i = 1; i <= 10; i++) si.run(i, i % 2 ? 'J103' : 'J104', 'M-TB1', 10 * i);
  const st = d.prepare('INSERT INTO eb_stock VALUES (?,?,?,?,?)'); st.run(1, '304 tube 2.0x0.083', 'Rack A', 40, 'ft'); st.run(2, '304 tube 1.5x0.065', 'Rack B', 25, 'ft'); st.run(3, '4130 tube 2.5x0.12', 'Rack A', 12, 'ft'); st.run(4, '6061 plate', 'Bin 7', 9, 'ea');
  d.close();
});
afterAll(() => { if (dir) fs.rmSync(dir, { recursive: true, force: true }); });
const ask = async (q: string) => { const cfg = loadConfig(undefined, env, dir); return (await openEngine(undefined, cfg, { cwd: dir })).ask(q); };

describe.runIf(sqlite)('draft quality and honest answers', () => {
  it('connect: column counts are labelled, and the note says why no join was drafted for a shared job_id', async () => {
    const dry = await connectSource({ kind: 'sqlite', path: db, env, cwd: dir, dryRun: true }); const t = formatConnect(dry);
    expect(t).toMatch(/sf_bends \(7 columns\)/); expect(t).not.toMatch(/sf_bends \(7\)[,\n]/);
    const joinNote = dry.reviewNotes.find((n) => /job_id/.test(n) && /PROPOSED/.test(n)); expect(joinNote).toMatch(/sf_bends, sf_setups/); expect(joinNote).toMatch(/"unreviewed": true/);   // 0.1.2: the join is proposed (it used to be only explained)
  });
  it('numeric measures get average / minimum / maximum metrics', async () => {
    const s = await connectSource({ kind: 'sqlite', path: db, env, cwd: dir, name: 'plant' }); const ont = JSON.parse(fs.readFileSync(s.draftFile, 'utf8'));
    for (const m of ['bend_springback_deg_avg', 'bend_springback_deg_min', 'bend_springback_deg_max', 'bend_od_in_avg']) expect(ont.metrics[m], m).toBeTruthy();
    expect(ont.metrics['bend_springback_deg_avg'].agg).toBe('avg'); expect(ont.metrics['bend_springback_deg_avg'].synonyms).toEqual(expect.arrayContaining(['average springback deg', 'average springback']));
    await approveDraft('plant', { env, cwd: dir });
  });
  it('"average springback for 304" answers with an average (no longer: missing a metric definition)', async () => {
    const a = await ask('What is the average springback for 304?'); expect(a.status).toBe('ok'); expect(a.semanticQuery?.metric).toBe('bend_springback_deg_avg');
    expect(a.semanticQuery?.filters?.some((f) => f.dimension === 'bend.material')).toBe(true);
    // 0.2.1: "tube" means nothing for bends here (it is a word of the stock items): no figure until it is used
    const t = await ask('What is the average springback for 304 tube?'); expect(t.status).toBe('unanswerable'); expect(t.droppedWords).toEqual(['tube']); expect(t.rows).toEqual([]);
  });
  it('machine_id (a code column) is value-linked: "M-TB1" filters, and the figure is the real count', async () => {
    const a = await ask('How many bends on M-TB1?'); expect(a.status).toBe('ok'); expect(a.rows[0]!['bend_count']).toBe(25); expect(a.interpretation.join(' ')).toMatch(/machine_id = M-TB1/);
    expect((await ask('how many bends on M-TB2')).rows[0]!['bend_count']).toBe(15);
    const m = await ask('total setup minutes for J103'); expect(m.status).toBe('ok'); expect(Number(Object.values(m.rows[0]!)[0])).toBe(10 + 30 + 50 + 70 + 90);
  });
  it('a word that is dropped is not answered (0.2.1); allowPartial gives the figure, marked PARTIAL, with the words', async () => {
    const a = await ask('How many bends were stamped on M-TB1?'); expect(a.status).toBe('unanswerable'); expect(a.rows).toEqual([]); expect(a.droppedWords).toEqual(['stamped']); expect(a.ignored).not.toContain('tb1');
    const p = await (await openEngine(undefined, loadConfig(undefined, env, dir), { cwd: dir })).ask('How many bends were stamped on M-TB1?', { allowPartial: true });
    expect(p.status).toBe('ok'); expect(p.rows[0]!['bend_count']).toBe(25); expect(p.partial).toBe(true); expect(p.ignored).toEqual(['stamped']);
    expect(p.warnings.join(' ')).toMatch(/not used by any definition: stamped/); const clean = await ask('How many bends on M-TB1?'); expect(clean.partial).toBeUndefined();
  });
  it('a partial value ("304 tube") matches every stock item containing those words, as one IN filter', async () => {
    // 0.2.11: asked first (no item IS "304 tube"); the choice of all that hold the words is the one IN filter
    const part = await ask('How many stock items are 304 tube?'); expect([part.status, part.rows]).toEqual(['ambiguous', []]);
    const c = part.clarifications![0]!; const all = c.interpretations.find((i) => i.id.includes('~'))!;
    const cfg = loadConfig(undefined, env, dir); const a = await (await openEngine(undefined, cfg, { cwd: dir })).ask('How many stock items are 304 tube?', { choices: { [c.mention]: all.id } }); expect(a.status).toBe('ok'); expect(a.rows[0]!['stock_count']).toBe(2); expect(a.interpretation.join(' ')).toMatch(/"304 tube" -> stock\.item/); expect(a.interpretation.join(' ')).toMatch(/containing/);
    expect(a.partial).toBeUndefined();
  });
});
