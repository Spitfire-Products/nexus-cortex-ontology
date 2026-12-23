// SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Spitfire-Commercial
// 0.2.1, item 7: drafting. Invented loans / members data: dates typed from every row, two date columns are not decided silently, a join whose keys never
// meet is marked, no averages of yes/no, the connect note only when true, and a hand-written file is never drafted over.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { loadSqlite, sqliteAvailable } from '../src/sqlite.js';
import { connectSource, formatConnect } from '../src/setup.js';
import { loadConfig, openEngine } from '../src/config.js';

const sqlite = await sqliteAvailable();
let dir: string; let env: NodeJS.ProcessEnv; let db: string;
beforeAll(async () => {
  if (!sqlite) return;
  dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ont-draft-'))); fs.mkdirSync(path.join(dir, 'home')); env = { HOME: path.join(dir, 'home'), ONTOLOGY_NO_DEMO: '1' }; db = path.join(dir, 'lib.sqlite');
  const { DatabaseSync } = await loadSqlite() as unknown as { DatabaseSync: new (p: string) => { exec(s: string): void; prepare(s: string): { run(...a: unknown[]): void }; close(): void } };
  const d = new DatabaseSync(db);
  d.exec(`CREATE TABLE members (member_id TEXT PRIMARY KEY, city TEXT);
CREATE TABLE loans (id INTEGER PRIMARY KEY, member_id TEXT, borrowed_on TEXT, returned_on TEXT, renewed INTEGER, fee_qty INTEGER);`);
  d.prepare('INSERT INTO members VALUES (?,?)').run('M1', 'Leeds'); d.prepare('INSERT INTO members VALUES (?,?)').run('M2', 'York');
  const ins = d.prepare('INSERT INTO loans VALUES (?,?,?,?,?,?)');
  // the first 40 rows have no dates at all; the member ids of the loans ("X…") never meet those of members
  for (let i = 1; i <= 40; i++) ins.run(i, 'X1', null, null, i % 2, i % 2);
  for (let i = 41; i <= 50; i++) ins.run(i, 'X2', '2026-03-05', i <= 44 ? '2026-12-02' : null, 0, 1);
  d.close();
});
afterAll(() => { if (dir) fs.rmSync(dir, { recursive: true, force: true }); });
const fresh = (name: string): { env: NodeJS.ProcessEnv; home: string } => { const home = path.join(dir, name); fs.mkdirSync(home, { recursive: true }); return { home, env: { ...env, HOME: home } }; };
const draftOf = async (name: string) => { const w = fresh(name); const file = path.join(dir, `${name}.sqlite`); fs.copyFileSync(db, file); const r = await connectSource({ kind: 'sqlite', path: file, env: w.env, cwd: w.home, name }); return { ...w, r, ont: JSON.parse(fs.readFileSync(r.draftFile, 'utf8')) as { dimensions: Record<string, { type: string; format?: string }>; metrics: Record<string, { time?: string; timeCandidates?: string[] }>; joins?: Record<string, { unreviewed?: true }> } }; };
const ask = async (w: { env: NodeJS.ProcessEnv; home: string }, q: string, choices?: Record<string, string>) => (await openEngine(undefined, loadConfig(undefined, w.env, w.home), { cwd: w.home, env: w.env })).ask(q, choices ? { choices } : {});

describe.runIf(sqlite)('what connect drafts', () => {
  it('a date column whose first rows are empty is still a text date (it was typed epoch_ms and every period said 0)', async () => {
    const w = await draftOf('dates');
    expect(w.ont.dimensions['loan.borrowed_on']).toMatchObject({ type: 'date' }); expect(w.ont.dimensions['loan.borrowed_on']!.format).toBeUndefined();
    const a = await ask(w, 'how many loans borrowed in 2026'); expect(a.status).toBe('ok'); expect(a.rows[0]!['loan_count']).toBe(10);
  });
  it('two date columns: the verb chooses, else the question is asked (and a choice answers)', async () => {
    const w = await draftOf('two');
    expect(w.ont.metrics['loan_count']!.timeCandidates).toEqual(['loan.borrowed_on', 'loan.returned_on']);
    const ret = await ask(w, 'how many loans returned this month'); expect(ret.status).toBe('ok'); expect(ret.rows[0]!['loan_count']).toBe(4); expect(ret.semanticQuery!.time!.dimension).toBe('loan.returned_on'); expect(ret.sources!.columns).toContain('loans.returned_on');
    const amb = await ask(w, 'how many loans in 2026'); expect(amb.status).toBe('ambiguous'); expect(amb.reason).toBe('ambiguous_time'); expect(amb.clarifications![0]!.interpretations.map((i) => i.id)).toEqual(['loan.borrowed_on', 'loan.returned_on']);
    const chosen = await ask(w, 'how many loans in 2026', { time: 'loan.borrowed_on' }); expect(chosen.status).toBe('ok'); expect(chosen.rows[0]!['loan_count']).toBe(10);
  });
  it('a join whose values never meet is marked unreviewed', async () => {
    const w = await draftOf('joins'); expect(w.ont.joins!['loan_to_member']!.unreviewed).toBe(true); expect(w.r.reviewNotes.join('\n')).toMatch(/no value of loan\.member_id is found in member\.member_id/);
  });
  it('a yes/no column gets no total, average, minimum or maximum; a quantity of 0s and 1s keeps them', async () => {
    const w = await draftOf('flags');
    expect(Object.keys(w.ont.metrics).filter((m) => m.startsWith('loan_renewed'))).toEqual([]); expect(w.ont.dimensions['loan.renewed']).toMatchObject({ type: 'number' });
    expect(Object.keys(w.ont.metrics)).toEqual(expect.arrayContaining(['loan_fee_qty_total', 'loan_fee_qty_avg']));
    expect((await ask(w, 'how many loans not renewed')).rows[0]!['loan_count']).toBe(30);
  });
});

describe.runIf(sqlite)('the connect note about another config', () => {
  it('is printed only when it is true after the write (not when ONTOLOGY_CONFIG names the new file; yes when a project config comes first)', async () => {
    const w = fresh('note'); fs.mkdirSync(path.join(w.home, '.cortex'), { recursive: true }); fs.writeFileSync(path.join(w.home, '.cortex', 'ontology.json'), '{"sources":{}}');
    const named = path.join(w.home, 'srv', 'a.json'); const r = await connectSource({ kind: 'sqlite', path: db, env: { ...w.env, ONTOLOGY_CONFIG: named }, cwd: w.home, name: 'n' });
    expect(formatConnect(r)).not.toMatch(/is read before/); expect(r.configFile).toBe(named);
    const w2 = fresh('note2'); const proj = path.join(w2.home, 'proj'); fs.mkdirSync(path.join(proj, '.cortex'), { recursive: true }); fs.writeFileSync(path.join(proj, '.cortex', 'ontology.json'), '{"sources":{}}');
    const r2 = await connectSource({ kind: 'sqlite', path: db, env: w2.env, cwd: proj, name: 'n2', dryRun: true }); expect(formatConnect(r2)).toMatch(/is read before .* and replaces it/);
  });
});

describe.runIf(sqlite)('a hand-written file under "reviewed": false', () => {
  it('is never drafted over; the answer says how to mark it', async () => {
    const w = fresh('hand'); const file = path.join(w.home, 'mine.json');
    const text = JSON.stringify({ version: 1, name: 'mine', description: 'written by hand', entities: { loan: { table: 'loans', primaryKey: 'id', synonyms: ['loans'] } }, dimensions: {}, metrics: { loan_count: { base: 'loan', agg: 'count', synonyms: ['loans'] } } }, null, 2);
    fs.writeFileSync(file, text); fs.mkdirSync(path.join(w.home, '.cortex'));
    fs.writeFileSync(path.join(w.home, '.cortex', 'ontology.json'), JSON.stringify({ sources: { mine: { source: { type: 'sqlite', path: db }, ontology: file, reviewed: false } } }));
    const a = await ask(w, 'how many loans'); expect(a.status).toBe('ok'); expect(a.rows[0]!['loan_count']).toBe(50);
    expect(fs.readFileSync(file, 'utf8')).toBe(text); expect(fs.readdirSync(w.home).filter((f) => f.endsWith('.bak'))).toEqual([]);
    expect(a.warnings.join(' ')).toMatch(/was NOT re-drafted.*remove "reviewed".*add "draftedBy"/);
  });
});
