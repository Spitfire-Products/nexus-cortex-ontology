// SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Spitfire-Commercial
// 0.2.9: words of a plain object's prototype ("constructor") in a question, a choice, a query or a file; `internal_error` instead of a throw; the number forms of
// an ordering; a condition after "by <column>"; `try: false` and a date choice; "how do I ..." is a question for content. A small invented job list in SQLite.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as esbuild from 'esbuild';
import { loadSqlite, sqliteAvailable, SqliteSource } from '../src/sqlite.js';
import { INTERNAL_ERROR, OntologyEngine } from '../src/engine.js';
import { openEngine } from '../src/config.js';
import { OntologyError, validateOntology } from '../src/ontology.js';
import { MemorySource } from '../src/source.js';
import { parseOrdering } from '../src/ordering.js';
import type { Answer, DataSource, Ontology, SemanticQuery } from '../src/types.js';

type Db = { exec(s: string): void; prepare(s: string): { all(...a: unknown[]): Array<Record<string, unknown>> }; close(): void };
const sqlite = await sqliteAvailable();
const NOW = new Date('2026-03-18T12:00:00Z');
/** every name a plain object answers to without holding it */
const WORDS = ['constructor', 'prototype', '__proto__', 'toString', 'valueOf', 'hasOwnProperty', 'isPrototypeOf', 'toLocaleString', 'propertyIsEnumerable', '__defineGetter__'];
const read = (w: string): string => w.toLowerCase().replace(/_/g, '');

let dir: string; let dbFile: string; let source: SqliteSource; let db: Db;

// job_number, status, customer, motor, hours, opened_on, due_on
const JOBS: Array<[string, string, string, string, number | null, string | null, string | null]> = [
  ['J-101', 'open', 'Acme', 'three phase', 12, '2026-03-02', '2026-04-01'], ['J-102', 'done', 'Borel', 'single', 30, '2026-03-05', '2026-03-20'],
  ['J-103', 'open', 'Cobb', 'single', 7, '2026-03-10', null], ['J-104', 'held', 'Acme', 'single', null, '2026-03-11', '2026-05-02'],
  ['J-105', 'done', 'Borel', 'three phase', 45, '2026-03-13', '2026-03-28'], ['J-106', 'open', 'Cobb', 'single', 30, '2026-03-17', '2026-04-11'],
  ['J-107', 'open', 'Acme', 'single', 3, '2026-03-18', '2026-03-30'], ['J-108', 'done', 'Acme', 'three phase', 22, '2026-02-03', '2026-02-20'],
  ['J-109', 'held', 'Borel', 'single', 18, '2026-02-12', null], ['J-110', 'open', 'Borel', 'single', 27, '2026-02-19', '2026-03-22'],
  ['J-111', 'done', 'Cobb', 'single', null, '2026-02-26', '2026-03-03'], ['J-112', 'done', 'Acme', 'single', 50, '2025-11-04', '2025-12-01'],
  ['J-113', 'open', 'Cobb', 'three phase', 16, '2025-08-21', '2026-01-09'], ['J-114', 'held', 'Acme', 'single', 9, '2025-03-30', '2025-06-15'],
  ['J-115', 'open', 'Borel', 'single', 30, '2026-01-07', '2026-02-27'], ['J-116', 'done', 'Cobb', 'single', 1, '2026-01-29', '2026-04-30'],
];

beforeAll(async () => {
  if (!sqlite) return;
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ont-029-'));
  dbFile = path.join(dir, 'jobs.db');
  const { DatabaseSync } = (await loadSqlite()) as unknown as { DatabaseSync: new (p: string) => Db };
  db = new DatabaseSync(dbFile);
  const q = (v: string | number | null): string => (v === null ? 'NULL' : typeof v === 'number' ? String(v) : `'${v}'`);
  db.exec(`CREATE TABLE jobs (job_id INTEGER PRIMARY KEY, job_number TEXT, status TEXT, customer TEXT, motor TEXT, hours INTEGER, opened_on TEXT, due_on TEXT);
INSERT INTO jobs VALUES ${JOBS.map((j, i) => `(${[i + 1, ...j].map(q).join(',')})`).join(',')};
CREATE TABLE tags (tag_id INTEGER PRIMARY KEY, label TEXT);
INSERT INTO tags VALUES ${WORDS.map((w, i) => `(${i + 1},'${w}')`).join(',')};`);
  source = await SqliteSource.open(dbFile);
});
afterAll(() => { db?.close(); if (dir) fs.rmSync(dir, { recursive: true, force: true }); });

interface Shape { /** date columns the definitions declare */ dates?: 1 | 2; /** a column whose stored values are the ten words */ tags?: boolean; /** a column defined under the name (and synonym) of this word */ defined?: string; }
const spec = (o: Shape = {}): Record<string, unknown> => {
  const two = (o.dates ?? 2) === 2;
  return {
    version: 1, name: 'job-list',
    entities: { job: { table: 'jobs', primaryKey: 'job_id', synonyms: ['job', 'jobs'] }, ...(o.tags ? { tag: { table: 'tags', primaryKey: 'tag_id', synonyms: ['tag', 'tags'] } } : {}) },
    dimensions: Object.fromEntries([
      ['job.job_number', { entity: 'job', column: 'job_number', type: 'string', synonyms: ['job number'] }],
      ['job.status', { entity: 'job', column: 'status', type: 'string', synonyms: ['status'], values: { sample: true } }],
      ['job.customer', { entity: 'job', column: 'customer', type: 'string', synonyms: ['customer'], values: { sample: true } }],
      ['job.motor', { entity: 'job', column: 'motor', type: 'string', synonyms: ['motor'], values: { sample: true } }],
      ['job.hours', { entity: 'job', column: 'hours', type: 'number', synonyms: ['hours'] }],
      ['job.opened_on', { entity: 'job', column: 'opened_on', type: 'date', synonyms: ['opened date'] }],
      ...(two ? [['job.due_on', { entity: 'job', column: 'due_on', type: 'date', synonyms: ['due date'] }]] : []),
      ...(o.tags ? [['tag.label', { entity: 'tag', column: 'label', type: 'string', synonyms: ['label'], values: { sample: true } }]] : []),
      ...(o.defined ? [[o.defined, { entity: 'job', column: 'customer', type: 'string', synonyms: [o.defined], values: { sample: true } }]] : []),
    ] as Array<[string, unknown]>),
    metrics: {
      job_count: { base: 'job', agg: 'count', synonyms: ['jobs', 'job count'], time: 'job.opened_on', ...(two ? { timeCandidates: ['job.opened_on', 'job.due_on'] } : {}) },
      ...(o.tags ? { tag_count: { base: 'tag', agg: 'count', synonyms: ['tags'] } } : {}),
    },
    governance: { excludeTerms: ['salary'] },
  };
};
const book = (o: Shape = {}): Ontology => validateOntology(spec(o)) as Ontology;
const engine = (o: Shape = {}, more: Partial<ConstructorParameters<typeof OntologyEngine>[0]> = {}): OntologyEngine => new OntologyEngine({ ontology: book(o), source, now: NOW, timezone: 'UTC', ...more });
const noFigure = (a: Answer, note?: string): void => { expect(a.status, note).not.toBe('ok'); expect(a.rows, note).toEqual([]); expect(a.reason, note).not.toBe('internal_error'); };
const figure = (a: Answer): unknown => a.rows[0]?.[a.columns[a.columns.length - 1]!.name];
const sql = (text: string): Array<Record<string, unknown>> => db.prepare(text).all();
const count = (where: string): number => Number(sql(`SELECT COUNT(*) AS n FROM jobs WHERE ${where}`)[0]!['n']);

describe.runIf(sqlite)('F46: a word an object inherits is a word like any other', () => {
  it('the crash on npm: "how many jobs by constructor" refuses and names the word', async () => {
    const a = await engine().ask('how many jobs by constructor'); noFigure(a); expect(a.words!.unknown).toContain('constructor');
  });
  it('ten words in the question forms: no throw, no figure, the word is unknown', async () => {
    const e = engine(); const bad: string[] = []; let asked = 0;
    for (const w of WORDS) {
      const forms = [`how many jobs by ${w}`, `how many ${w}`, `${w} jobs last month`, `top 3 jobs by ${w}`, `newest ${w}`, `how do I ${w}`, `how many jobs with status ${w}`, `how many ${w} jobs`, `top ${w} jobs`, `latest 3 ${w}`];
      for (const q of forms) {
        asked++; const a = await e.ask(q);
        if (a.status === 'ok' || a.rows.length || a.reason === 'internal_error' || !a.words!.unknown.includes(read(w))) bad.push(`${q} -> ${a.status} ${a.reason} ${JSON.stringify(a.words)} ${a.warnings.join(' ')}`);
      }
    }
    expect(bad).toEqual([]); expect(asked).toBe(100);
  });
  it('ten words as a `choices` key and as a chosen value: no throw, and no figure the question did not ask for', async () => {
    const e = engine(); const bad: string[] = [];
    for (const w of WORDS) {
      const cases: Array<[string, Record<string, string>]> = [
        [`how many jobs by ${w}`, Object.fromEntries([[w, 'job.status']])], [`how many ${w}`, Object.fromEntries([[w, `job.status=${w}`]])],
        ['newest job', { newest: w }], ['newest job', Object.fromEntries([[w, w]])], [`how many jobs with status ${w}`, Object.fromEntries([[w, w]])],
        ['how many jobs last month', { time: w }], [`how much ${w}`, { 'how much': w, metric: w }], [`how many jobs by ${w}`, { metric: w, where: w }],
      ];
      for (const [q, choices] of cases) { const a = await e.ask(q, { choices }); if (a.status === 'ok' || a.rows.length || a.reason === 'internal_error') bad.push(`${q} ${JSON.stringify(choices)} -> ${a.status} ${a.reason} ${a.warnings.join(' ')}`); }
      // a choice that has nothing to do with the question changes nothing
      const plain = await e.ask('how many jobs', { choices: Object.fromEntries([[w, w]]) }); expect(figure(plain), w).toBe(JOBS.length);
    }
    expect(bad).toEqual([]);
  });
  it('ten words that ARE stored values: answered where they are defined, offered in `try`, chosen where two columns hold them', async () => {
    const e = engine({ tags: true });
    for (const w of WORDS) {
      for (const q of [`how many tags with label ${w}`, `how many ${w} tags`, `how do I ${w}`, `newest ${w}`, `top 3 tags by ${w}`, `${w} tags last month`]) {
        const a = await e.ask(q); expect(a.reason, q).not.toBe('internal_error'); if (a.status === 'ok') expect(figure(a), q).toBe(1);
      }
    }
    const a = await e.ask('how many tags with label constructor'); expect(figure(a)).toBe(1);
    // the word as a candidate of `try`
    const t = await e.ask('how many frobnicated constructor tags'); noFigure(t); expect(t.try!.map((x) => x.question)).toContain('how many constructor tags');
  });
  it('a value named constructor in two columns is asked back and then chosen', async () => {
    const data = { things: [{ id: 1, a: 'constructor', b: 'x' }, { id: 2, a: 'y', b: 'constructor' }, { id: 3, a: 'constructor', b: 'z' }] };
    const ont = validateOntology({ version: 1, name: 't', entities: { thing: { table: 'things', primaryKey: 'id', synonyms: ['thing', 'things'] } },
      dimensions: { 'thing.a': { entity: 'thing', column: 'a', type: 'string', synonyms: ['alpha'], values: { sample: true } }, 'thing.b': { entity: 'thing', column: 'b', type: 'string', synonyms: ['beta'], values: { sample: true } } },
      metrics: { thing_count: { base: 'thing', agg: 'count', synonyms: ['things'] } } }) as Ontology;
    const e = new OntologyEngine({ ontology: ont, source: new MemorySource(data), now: NOW });
    const asked = await e.ask('how many constructor things'); expect(asked.status).toBe('ambiguous'); expect(asked.clarifications![0]!.interpretations.map((i) => i.id)).toEqual(['thing.a=constructor', 'thing.b=constructor']);
    expect(figure(await e.ask('how many constructor things', { choices: { constructor: 'thing.a=constructor' } }))).toBe(2);
    expect(figure(await e.ask('how many constructor things', { choices: { constructor: 'thing.b=constructor' } }))).toBe(1);
  });
  it('ten words as ids of a structured query: a refusal that names the id', async () => {
    const e = engine();
    for (const w of WORDS) {
      const queries: unknown[] = [{ metric: w }, { metric: 'job_count', groupBy: [w] }, { metric: 'job_count', filters: [{ dimension: w, op: 'eq', value: 'x' }] },
        { metric: 'job_count', filters: [{ op: 'linked', join: w }] }, { metric: 'job_count', exists: { join: w, metric: w } }, { metric: 'job_count', time: { dimension: w, from: '2026-01-01', to: '2026-02-01' } },
        { metric: 'job_count', filters: [{ dimension: 'job.status', op: w, value: 'x' }] }, { metric: 'job_count', orderBy: w }];
      for (const q of queries) { const a = await e.run(q as SemanticQuery); expect([a.status, a.reason], `${w} ${JSON.stringify(q)}`).toEqual(['refused', 'invalid_query']); if (!/"(linked|exists|orderBy)"/.test(JSON.stringify(q))) expect(a.summary).toContain(w); }
      const v = await e.run({ metric: 'job_count', filters: [{ dimension: 'job.status', op: 'eq', value: w }] }); expect(figure(v), w).toBe(0);
    }
  });
  it('a definitions file that DEFINES a column of such a name answers by it; `__proto__` is refused as a name', async () => {
    for (const w of WORDS) {
      if (w === '__proto__') { expect(() => validateOntology(JSON.parse(JSON.stringify(spec({ defined: 'zz' })).replace(/"zz":/g, '"__proto__":')))).toThrow(OntologyError); continue; }
      const e = engine({ defined: w }); const a = await e.ask(`how many jobs by ${w}`); expect(a.reason, w).not.toBe('internal_error');
      expect([a.status, a.rows.length], w).toEqual(['ok', 3]); expect(a.columns[0]!.name).toBe(w);
      const r = await e.run({ metric: 'job_count', groupBy: [w], keyed: [w] }); expect(r.status, w).toBe('ok'); expect(r.explain.join(' ')).not.toContain('function');
    }
  });
  it('a reference to what a file does not define is named when the file is loaded', () => {
    for (const w of ['__proto__', 'constructor', 'toString']) {
      const base = spec() as { metrics: Record<string, Record<string, unknown>>; dimensions: Record<string, unknown> };
      for (const patch of [{ base: w }, { time: w }, { joins: [w] }, { where: [{ dimension: w, op: 'eq', value: 1 }] }, { timeCandidates: [w] }, { agg: 'sum', expr: `${w}.hours` }]) {
        const bad = { ...base, metrics: { job_count: { ...base.metrics['job_count'], ...patch } } };
        expect(() => validateOntology(bad), `${w} ${JSON.stringify(patch)}`).toThrow(OntologyError);
      }
    }
  });
  it('a source of this name is unknown, not a TypeError; a memory table of this name does not exist', async () => {
    for (const w of WORDS) {
      await expect(openEngine(w, { sources: {} })).rejects.toThrow(/unknown data source/);
      await expect(new MemorySource({}).fetch(w)).rejects.toThrow(/no such table/);
    }
  });
  it('the CLI: a refusal and its exit code, never `error:`', async () => {
    const cli = path.join(dir, 'cli.mjs'); const config = path.join(dir, 'config.json'); const home = path.join(dir, 'home'); fs.mkdirSync(home, { recursive: true });
    fs.writeFileSync(path.join(dir, 'ont.json'), JSON.stringify(spec()));
    fs.writeFileSync(config, JSON.stringify({ sources: { t: { ontology: 'ont.json', source: { type: 'sqlite', path: dbFile }, audit: false } }, default: 't' }));
    await esbuild.build({ entryPoints: [path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'src', 'cli.ts')], outfile: cli, bundle: true, platform: 'node', format: 'esm', target: 'node22', logLevel: 'silent', banner: { js: 'import { createRequire as __cr } from "node:module"; const require = __cr(import.meta.url);' } });
    const env = { PATH: process.env['PATH'] ?? '', HOME: home, CORTEX_HOME: home, TZ: 'UTC', NODE_NO_WARNINGS: '1' };
    const go = (args: string[]) => spawnSync(process.execPath, [cli, ...args, '--config', config], { cwd: dir, env, encoding: 'utf8', timeout: 30000 });
    for (const args of [['ask', 'how many jobs by constructor'], ['ask', 'how many jobs by constructor', '--choose', 'constructor=job.status'], ['ask', 'newest job', '--choose', 'newest=toString'], ['ask', 'how many constructor', '--choose', '__proto__=x', '--json']]) {
      const r = go(args); expect(r.status, args.join(' ')).toBe(1); expect(r.stderr.split('\n').filter((l) => l && !l.includes('was not applied'))).toEqual([]);   // (0.2.12: a choice that was never offered is said there) expect(r.stdout).toMatch(/unanswerable|ambiguous/); expect(r.stdout).not.toContain('internal_error');
    }
    const src = go(['ask', 'how many jobs', '--source', 'constructor']); expect(src.status).toBe(1); expect(src.stderr).toContain('unknown data source "constructor"');
  }, 60000);
});

describe.runIf(sqlite)('internal_error: the engine never throws at its caller', () => {
  const boom = (e: OntologyEngine): void => { (e as unknown as { read: () => never }).read = () => { throw new TypeError('boom in the reading'); }; };
  it('`ask`: refused, the sentence, the message in warnings, no figure; written to the audit', async () => {
    const e = engine(); boom(e); const a = await e.ask('how many jobs');
    expect([a.status, a.reason, a.summary]).toEqual(['refused', 'internal_error', INTERNAL_ERROR]); expect(a.warnings).toContain('boom in the reading'); expect(a.rows).toEqual([]); expect(a.try).toBeUndefined();
    expect(e.audit.map((l) => l.reason)).toEqual(['internal_error']);
  });
  it('an ordering whose reading fails is not called a failure of the data source', async () => {
    const e = engine(); boom(e); expect((await e.ask('newest job')).reason).toBe('internal_error');
  });
  it('also where the audit itself cannot be written, and for a question that is no string', async () => {
    const e = engine({}, { now: () => { throw new Error('the clock failed'); } }); const a = await e.ask('how many jobs');
    expect([a.status, a.reason]).toEqual(['refused', 'internal_error']); expect(a.warnings).toEqual(['the clock failed']);
    const b = await engine().ask(undefined as unknown as string); expect([b.status, b.reason, b.rows]).toEqual(['refused', 'internal_error', []]);
  });
  it('`run`: the same', async () => {
    const q = { metric: 'job_count', get filters(): never { throw new Error('a query that cannot be read'); } };
    const a = await engine().run(q as unknown as SemanticQuery); expect([a.status, a.reason, a.summary]).toEqual(['refused', 'internal_error', INTERNAL_ERROR]); expect(a.warnings.join(' ')).toContain('a query that cannot be read');
  });
  it('a source that fails stays `source_error`', async () => {
    const failing: DataSource = { kind: 'sqlite', tables: () => source.tables(), columns: (t) => source.columns(t), fetch: async () => { throw new TypeError('fetch failed'); } };
    for (const q of ['how many jobs', 'newest job']) expect((await new OntologyEngine({ ontology: book({ dates: 1 }), source: failing, now: NOW }).ask(q)).reason, q).toBe('source_error');
  });
});

describe.runIf(sqlite)('the number forms of an ordering', () => {
  const pairs: Array<[string, string]> = [
    ['latest 3 jobs', '3 latest jobs'], ['the newest 5 jobs', '5 newest jobs'], ['give me the newest 5 jobs', 'give me 5 newest jobs'], ['three latest jobs', '3 latest jobs'],
    ['top three jobs by hours', 'top 3 jobs by hours'], ['bottom two jobs by hours', 'bottom 2 jobs by hours'], ['oldest 4 jobs', '4 oldest jobs'], ['earliest 2 jobs', '2 earliest jobs'],
    ['most recent 3 jobs', '3 most recent jobs'], ['the three most recent jobs', '3 most recent jobs'], ['one latest job', '1 latest job'], ['latest one job', '1 latest job'],
    ['two newest jobs', '2 newest jobs'], ['newest two jobs', '2 newest jobs'], ['four oldest jobs', '4 oldest jobs'], ['oldest five jobs', '5 oldest jobs'],
    ['six latest jobs', '6 latest jobs'], ['latest seven jobs', '7 latest jobs'], ['eight newest jobs', '8 newest jobs'], ['newest nine jobs', '9 newest jobs'],
    ['ten latest jobs', '10 latest jobs'], ['latest eleven jobs', '11 latest jobs'], ['twelve oldest jobs', '12 oldest jobs'], ['latest 12 jobs', '12 latest jobs'],
    ['top twelve jobs by hours', 'top 12 jobs by hours'], ['show me the latest 3 open jobs', 'show me 3 latest open jobs'], ['what are the three newest jobs for Acme', '3 newest jobs for Acme'],
    ['list the newest 3 jobs this month', '3 newest jobs this month'], ['top five open jobs by hours', 'top 5 open jobs by hours'], ['latest 2 jobs with status done', '2 latest jobs with status done'],
    ['newest 4 jobs by hours', '4 newest jobs by hours'], ['top one job by opened date', 'top 1 job by opened date'],
  ];
  it(`${pairs.length} pairs: the same rows, the same ordering, the same status`, async () => {
    expect(pairs.length).toBeGreaterThanOrEqual(30);
    const e = engine({ dates: 1 }); let answered = 0;
    for (const [form, plain] of pairs) {
      const a = await e.ask(form); const b = await e.ask(plain);
      expect([a.status, a.reason, a.rows, a.ordering], form).toEqual([b.status, b.reason, b.rows, b.ordering]); if (a.status === 'ok') { answered++; expect(a.rows.length, form).toBeGreaterThan(0); }
    }
    expect(answered).toBe(pairs.length);
  });
  it('with two date columns both forms are asked back alike, and the offered wording is answered', async () => {
    const e = engine(); const a = await e.ask('latest 3 jobs'); const b = await e.ask('3 latest jobs');
    expect([a.status, a.clarifications]).toEqual([b.status, b.clarifications]); expect(a.status).toBe('ambiguous');
    for (const i of a.clarifications![0]!.interpretations) expect((await e.ask(i.ask!)).status, i.ask).toBe('ok');
    const t = await e.ask('top three jobs'); expect(t.clarifications![0]!.mention).toBe('top 3');
    expect((await e.ask('top three jobs', { choices: { 'top 3': 'job.hours' } })).status).toBe('ok');
  });
  it('nothing else widens: a stored or defined phrase, a unit, a span and thirteen stay as written', async () => {
    const ont = book({ dates: 1 }); const holds = (p: string): boolean => p === 'three phase';
    for (const q of ['top three phase jobs', 'latest 2 in jobs', 'latest 3 months jobs', 'latest 2 weeks of jobs', 'thirteen latest jobs', 'top thirteen jobs by hours', 'latest thirteen jobs'])
      expect(parseOrdering(q, ont, holds)?.n, q).toBeUndefined();
    const e = engine({ dates: 1 });
    for (const q of ['top three phase jobs by hours', 'latest three phase jobs', 'latest 3 months jobs', 'thirteen latest jobs']) noFigure(await e.ask(q), q);
  });
});

describe.runIf(sqlite)('a condition after "by <column>"', () => {
  const march = "opened_on >= '2026-03-01' AND opened_on <= '2026-03-31'"; const feb = "opened_on >= '2026-02-01' AND opened_on <= '2026-02-28'";
  // [condition as said, the same condition in SQL]
  const conditions: Array<[string, string]> = [
    ['this month', march], ['last month', feb], ['last week', "opened_on BETWEEN '2026-03-09' AND '2026-03-15'"], ['this year', "opened_on BETWEEN '2026-01-01' AND '2026-12-31'"],
    ['in 2025', "opened_on BETWEEN '2025-01-01' AND '2025-12-31'"], ['today', "opened_on = '2026-03-18'"], ['yesterday', "opened_on = '2026-03-17'"], ['in the last 30 days', "opened_on BETWEEN '2026-02-17' AND '2026-03-18'"],
    ['for Acme', "customer = 'Acme'"], ['with status open', "status = 'open'"], ['with customer Borel', "customer = 'Borel'"], ['that are done', "status = 'done'"],
    ['without status done', "status <> 'done'"], ['for Acme this month', `customer = 'Acme' AND ${march}`], ['with status open last month', `status = 'open' AND ${feb}`],
  ];
  const nameOf = (r: Record<string, unknown>): string => String(r['job.job_number']);
  /** what the data says: the first n by the column, ties of the last place listed too */
  const oracle = (column: string, where: string, n: number, direction: 'ASC' | 'DESC') => {
    const all = sql(`SELECT job_number, ${column} AS v FROM jobs WHERE ${where} AND ${column} IS NOT NULL ORDER BY ${column} ${direction}, job_number`);
    const lastValue = all[Math.min(n, all.length) - 1]?.['v'];
    return { rows: all.filter((r, i) => i < n || r['v'] === lastValue).map((r) => String(r['job_number'])), rowsTotal: count(where), rowsWithoutValue: count(`${where} AND ${column} IS NULL`) };
  };
  it('30 questions and more: the rows, rowsTotal and rowsWithoutValue the data gives', async () => {
    const e = engine({ dates: 1 }); let checked = 0;
    for (const [said, where] of conditions) {
      const plain = await e.ask(`how many jobs ${said}`); expect(figure(plain), said).toBe(count(where));
      for (const [q, column, n, direction] of [
        [`top 4 jobs by hours ${said}`, 'hours', 4, 'DESC'], [`bottom 2 jobs by hours ${said}`, 'hours', 2, 'ASC'], [`oldest job by opened date ${said}`, 'opened_on', 1, 'ASC'],
      ] as const) {
        const want = oracle(column, where, n, direction); const a = await e.ask(q);
        if (!want.rows.length) { noFigure(a, q); continue; }
        expect(a.status, `${q}: ${a.summary}`).toBe('ok'); checked++;
        expect(a.rows.map(nameOf), q).toEqual(want.rows); expect(a.ordering, q).toEqual({ by: column === 'hours' ? 'job.hours' : 'job.opened_on', rowsWithoutValue: want.rowsWithoutValue, rowsTotal: want.rowsTotal });
      }
    }
    expect(checked).toBeGreaterThanOrEqual(30);
  });
  it('the other forms: a number word, the number after the word, "which ... is newest", an earlier "by", two date columns with a choice', async () => {
    const e = engine({ dates: 1 }); const top = await e.ask('top 4 jobs by hours this month');
    for (const q of ['top four jobs by hours this month', 'give me the top 4 jobs by hours this month?', 'top 4 jobs by the hours this month']) expect((await e.ask(q)).rows, q).toEqual(top.rows);
    expect((await e.ask('latest 3 jobs by hours for Acme')).rows.map(nameOf)).toEqual(oracle('hours', "customer = 'Acme'", 3, 'DESC').rows);
    expect((await e.ask('which job by hours this month is newest')).rows.map(nameOf)).toEqual(oracle('hours', march, 1, 'DESC').rows);
    const two = engine(); expect((await two.ask('top 3 jobs by hours in 2025')).status).not.toBe('ok');
    const chosen = await two.ask('top 3 jobs by hours in 2025', { choices: { time: 'job.due_on' } }); expect(chosen.rows.map(nameOf)).toEqual(oracle('hours', "due_on BETWEEN '2025-01-01' AND '2025-12-31'", 3, 'DESC').rows);
    const asked = await two.ask('latest job by date for Acme'); expect(asked.status).toBe('ambiguous');
    for (const i of asked.clarifications![0]!.interpretations) expect((await two.ask(i.ask!)).status, i.ask).toBe('ok');
  });
  it('what follows is not understood, or is no condition: refused, no rows', async () => {
    const e = engine({ dates: 1 });
    for (const q of ['top 3 jobs by hours this blorp', 'top 3 jobs by hours in reverse', 'top 3 jobs by hours ascending', 'top 3 jobs by hours lowest first', 'top 3 jobs by hours and status', 'top 3 jobs by hours and this month',
      'top 3 jobs by hours per customer', 'top 3 jobs by hours by customer', 'top 3 jobs by hours open', 'top 3 jobs by hours worked this month', 'top 3 jobs by opened date added this month', 'top 3 jobs by date opened in 2025',
      'top 3 jobs by hours for Zebulon', 'top 3 jobs by hours with a smile', 'top 3 jobs by blorp this month', 'newest jobs by hours this month', 'top 3 jobs by hours without nuts', 'average hours by hours this month']) noFigure(await e.ask(q), q);
  });
});

describe.runIf(sqlite)('try: false and the date choices', () => {
  const counting = (): { source: DataSource; calls: string[] } => {
    const calls: string[] = [];
    return { calls, source: { kind: 'sqlite', tables: () => { calls.push('tables'); return source.tables(); }, columns: (t) => { calls.push('columns'); return source.columns(t); }, fetch: (t, o) => { calls.push('fetch'); return source.fetch(t, o); },
      distinct: (t, c, n) => { calls.push('distinct'); return source.distinct!(t, c, n); }, count: (t) => { calls.push('count'); return source.count!(t); } } };
  };
  const ask = async (opts: { try?: boolean }): Promise<{ a: Answer; calls: string[] }> => {
    const c = counting(); const e = new OntologyEngine({ ontology: book(), source: c.source, now: NOW, timezone: 'UTC' });
    await e.ask('how many jobs'); c.calls.length = 0; const a = await e.ask('how many jobs last month', opts); return { a, calls: c.calls };
  };
  it('the same choices, without a reworded question, and no statement for a wording', async () => {
    const on = await ask({}); const off = await ask({ try: false });
    expect(off.a.status).toBe('ambiguous'); expect(off.a.clarifications![0]!.interpretations.map((i) => i.id)).toEqual(on.a.clarifications![0]!.interpretations.map((i) => i.id));
    expect(on.a.clarifications![0]!.interpretations.every((i) => !!i.ask)).toBe(true);
    // (0.2.12: every choice has an `ask`; with no wording checked it is the question with the reading named, which costs no statement)
    expect(off.a.clarifications![0]!.interpretations.map((i) => [i.ask, i.label])).toEqual([['how many jobs last month, reading "time" as opened date', 'opened date'], ['how many jobs last month, reading "time" as due date', 'due date']]);
    // exactly what the 0.2.7 sources made for this question on a database and definitions of this shape: for each of the two choices, proven countable,
    // the schema (the tables, the columns of one table) and the read of the date column that says whether its text starts with the day
    const tally = (calls: string[]): Record<string, number> => calls.reduce<Record<string, number>>((t, c) => ({ ...t, [c]: (t[c] ?? 0) + 1 }), {});
    expect(tally(off.calls)).toEqual({ tables: 2, columns: 2, fetch: 2 }); expect(on.calls.length).toBeGreaterThan(off.calls.length);
  });
});

describe.runIf(sqlite)('F47: "how do I ..." is a question for content', () => {
  const content = ['how do I open a job', 'how do I close a job', 'how to open a job', 'how can I open jobs', 'how should I hold a job', 'what is the procedure to close a job', "what's the procedure for held jobs",
    'where do I see open jobs', 'who do I call about open jobs', 'how do I mark a job done', 'Please, how do I open a job?', 'hi how to reopen done jobs', 'how do I add a customer', 'how do I open a job for Acme',
    'how to set hours on a job', 'how do I see all open jobs', 'how should open jobs be filed', 'where do I enter hours', 'who do I ask about held jobs', 'how can I find Borel jobs', 'how do I get the newest job',
    'how do I list open jobs', 'how to print a job', 'how do I delete a job', 'how to create an open job', 'how to open a job with status open', 'how do I move a job to done', 'HOW DO I OPEN A JOB',
    'how do I open the oldest jobs', '"how to open a job"', 'how do I knead a job'];
  const counting = ['how many open jobs do I have', 'how do the open jobs split by customer', 'how many jobs do I need to open', 'how many jobs do I have to close', 'how many open jobs', 'count the open jobs',
    'number of open jobs for Acme', 'how do I find the number of open jobs', 'how to count open jobs', 'how can I get a count of held jobs', 'where do I stand on open jobs this month', 'how do I open a job last month',
    'who do I have open jobs for today', 'how can I see open jobs in 2025', 'who do I owe for job J-101', 'how to read J-105', 'how should the total of open jobs look', 'can you tell me how many open jobs there are',
    'I want to know how many jobs are open', 'open jobs, how many do I have', 'how much open jobs do I have', 'how are open jobs split by customer', 'how many jobs where I do the work', 'jobs that are open',
    'open jobs for Acme', 'what is the number of held jobs', 'where are the open jobs', 'who has open jobs', 'how do open jobs compare by customer', 'do I have open jobs', 'what jobs are open', 'how many how-to jobs are open'];
  it(`${content.length} content questions: not_a_count, no figure, no suggestion`, async () => {
    const e = engine(); expect(content.length).toBeGreaterThanOrEqual(30);
    for (const q of content) { const a = await e.ask(q); expect([a.status, a.reason, a.rows], q).toEqual(['unanswerable', 'not_a_count', []]); expect(a.summary, q).toContain('text search'); expect(a.try).toBeUndefined(); expect(a.known).toBeUndefined(); expect(a.words!.unknown.length + a.words!.unsupported.length, q).toBeGreaterThan(0); }
  });
  it('also with `choices`, `allowPartial`, and before anything is read', async () => {
    const e = engine(); await e.ask('how many jobs'); const before = e.guarded.log.length;
    const a = await e.ask('how do I open a job', { allowPartial: true, choices: { open: 'job.status=open' } }); expect(a.reason).toBe('not_a_count'); expect(e.guarded.log.length).toBe(before);
    expect(a.words).toEqual({ unknown: [], unsupported: ['how', 'do', 'i'], ambiguous: [] });
  });
  it(`${counting.length} counting questions of odd wording are not filed as content`, async () => {
    const e = engine({ dates: 1 }); expect(counting.length).toBeGreaterThanOrEqual(30);
    for (const q of counting) expect((await e.ask(q)).reason, q).not.toBe('not_a_count');
    expect(figure(await e.ask('how many open jobs do I have'))).toBe(count("status = 'open'"));
    expect((await e.ask('how do the open jobs split by customer')).status).toBe((await e.ask('open jobs by customer')).status);
  });
  it('a write and an excluded term keep their refusals', async () => {
    const e = engine(); expect((await e.ask('how to delete all jobs')).reason).toBe('write_or_ddl'); expect((await e.ask('how do I see a salary')).reason).toBe('excluded_term');
  });
});
