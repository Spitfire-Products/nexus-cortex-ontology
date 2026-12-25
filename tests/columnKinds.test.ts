// SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Spitfire-Commercial
// 0.2.2: what "no X" / "with X" mean is decided by what the column behind X IS (the file, the source's type and values, last its name), never by a guess.
// Invented print-shop data in a hand-written file: expected figures are counted from the rows here, by plain filters.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { OntologyEngine } from '../src/engine.js';
import { MemorySource } from '../src/source.js';
import { validateOntology } from '../src/ontology.js';
import { loadSqlite, sqliteAvailable } from '../src/sqlite.js';
import { loadConfig, openEngine } from '../src/config.js';
import type { Answer, Ontology, Row } from '../src/types.js';

const job = (id: number, laminated: number, signed: string, rush: boolean, approved_by: string | null, colours: number, deposit: number | null, discount: number, status: string, shipped_at: string | null, voided: number | null): Row =>
  ({ id, laminated, signed, rush, approved_by, colours, deposit, discount, status, shipped_at, voided });
// two approvers, one of whose stored values CONTAINS the word "approver"
const jobs: Row[] = [
  job(1, 1, 'Yes', true, 'Head Approver', 0, 10, 0, 'shipped', '2026-03-01', 1),
  job(2, 0, 'no', false, 'Ann Poe', 1, null, 5, 'shipped', '2026-03-02', null),
  job(3, 0, 'No', false, null, 2, 25, 0, 'open', null, null),
  job(4, 0, 'yes', true, 'Ann Poe', 1, null, 0, 'open', null, 1),
  job(5, 1, 'no', false, '', 0, 40, 7, 'open', null, null),
  job(6, 0, 'no', false, 'Head Approver', 2, 15, 0, 'shipped', '2026-04-01', null),
  job(7, 0, 'YES', false, null, 2, null, 0, 'open', null, null),
];
const dim = (column: string, type: 'string' | 'number' | 'date', extra: Record<string, unknown> = {}) => ({ entity: 'job', column, type, synonyms: [column.replace(/_/g, ' ')], ...extra });
const ontology = (): Ontology => ({
  version: 1, name: 'print shop (invented, hand-written)', entities: { job: { table: 'jobs', primaryKey: 'id', synonyms: ['job', 'jobs'] } },
  dimensions: {
    'job.laminated': dim('laminated', 'number'), 'job.signed': dim('signed', 'string', { values: { sample: true } }), 'job.rush': dim('rush', 'number'),
    'job.approved_by': dim('approved_by', 'string', { synonyms: ['approver', 'approved by'], values: { sample: true } }),
    'job.colours': dim('colours', 'number'), 'job.deposit': dim('deposit', 'number'), 'job.discount': dim('discount', 'number'),
    'job.status': dim('status', 'string', { values: { sample: true } }), 'job.shipped_at': dim('shipped_at', 'date'), 'job.voided': dim('voided', 'number'),
  },
  metrics: { job_count: { base: 'job', agg: 'count', synonyms: ['jobs', 'job count'] } },
});
const engine = (patch?: (o: Ontology) => void, source = new MemorySource({ jobs })): OntologyEngine => { const o = ontology(); patch?.(o); return new OntologyEngine({ ontology: validateOntology(o), source }); };
const n = (pred: (r: Row) => boolean): number => jobs.filter(pred).length;
const fig = (a: Answer): unknown => a.rows[0]?.['job_count'];
const blank = (v: unknown): boolean => v === null || v === '';
const is = async (e: OntologyEngine, q: string, want: number, reading?: RegExp): Promise<Answer> => { const a = await e.ask(q); expect(a.status, q).toBe('ok'); expect(fig(a), q).toBe(want); if (reading) expect(a.interpretation.join('\n'), q).toMatch(reading); return a; };
const cannot = async (e: OntologyEngine, q: string, why?: RegExp): Promise<void> => { const a = await e.ask(q); expect(a.status, q).toBe('unanswerable'); expect(a.rows, q).toEqual([]); if (why) expect(a.missing!.join(' '), q).toMatch(why); };

describe('a yes/no column is known by its values, whatever it is called', () => {
  it('0/1 under a plain name: without / no / not / with', async () => {
    const e = engine();
    for (const q of ['how many jobs without a laminated', 'how many jobs with no laminated', 'jobs that are not laminated', 'how many non-laminated jobs', 'jobs excluding laminated']) await is(e, q, n((r) => r['laminated'] === 0), /job\.laminated is false \(yes\/no column, read from the data\)/);
    for (const q of ['how many jobs with laminated', 'jobs that have a laminated']) await is(e, q, n((r) => r['laminated'] === 1), /job\.laminated is true/);
  });
  it('yes / no text in any case', async () => {
    const e = engine();
    await is(e, 'how many jobs not signed', n((r) => String(r['signed']).toLowerCase() === 'no'), /job\.signed is false/);
    await is(e, 'how many jobs with signed', n((r) => String(r['signed']).toLowerCase() === 'yes'), /job\.signed is true/);
  });
  it('booleans; and only "yes" beside empty values reads empty as no, and says so', async () => {
    const e = engine();
    await is(e, 'jobs without rush', n((r) => r['rush'] === false)); await is(e, 'jobs with rush', n((r) => r['rush'] === true));
    await is(e, 'jobs without voided', n((r) => r['voided'] === null), /only "yes" and empty are stored/); await is(e, 'jobs with voided', n((r) => r['voided'] === 1));
  });
  it('is asked once per column per engine, and is not part of the citation', async () => {
    const src = new MemorySource({ jobs }) as MemorySource & { distinct: (t: string, c: string, l: number) => Promise<unknown[]> }; const asked: string[] = [];
    src.distinct = async (_t, c, l) => { asked.push(c); return [...new Set(jobs.map((r) => r[c]))].slice(0, l); };
    const e = engine(undefined, src); await is(e, 'jobs without laminated', 5); const a = await is(e, 'jobs with laminated', 2);
    expect(asked).toEqual(['laminated']); expect(a.sources!.columns).toEqual(['jobs.id', 'jobs.laminated']); expect(e.audit[0]!.statements.join('\n')).toMatch(/SELECT DISTINCT "laminated" FROM "jobs" LIMIT 12/);
  });
});

describe('"no <dimension>" is an empty column, "not <value>" is every other value', () => {
  it('with no approver = the empty ones (two approvers, one stored as "Head Approver")', async () => {
    const e = engine(); const empty = n((r) => blank(r['approved_by']));
    for (const q of ['how many jobs with no approver', 'jobs without an approver', 'jobs missing an approver', 'jobs where the approver is not set', 'jobs that do not have an approver']) {
      const a = await is(e, q, empty, /job\.approved_by is empty/); expect(a.semanticQuery!.filters, q).toEqual([{ dimension: 'job.approved_by', op: 'empty', value: null }]);
    }
  });
  it('with an approver = the non-empty ones; not approved by A = B and the unapproved, and the line says empties are counted', async () => {
    await is(engine(), 'jobs not approved by Ann Poe', n((r) => r['approved_by'] !== 'Ann Poe'), /job\.approved_by is none of \[Ann Poe\] \(rows with no value are counted\)/);
    await is(engine(), 'jobs not approved by Head Approver', n((r) => r['approved_by'] !== 'Head Approver'), /none of \[Head Approver\]/);
    for (const q of ['how many jobs with an approver', 'jobs with approver', 'jobs having an approver']) await is(engine(), q, n((r) => !blank(r['approved_by'])), /job\.approved_by is not empty/);
  });
  it('a dimension name that starts like a value is still the dimension ("without a shipped at")', async () => {
    const e = engine(); await is(e, 'jobs without a shipped at', n((r) => r['shipped_at'] === null), /job\.shipped_at is empty/); await is(e, 'jobs with a shipped at', n((r) => r['shipped_at'] !== null));
    await is(e, 'jobs not shipped', n((r) => r['status'] !== 'shipped'), /job\.status is none of \[shipped\]/);
  });
});

describe('where nobody can tell, no figure', () => {
  it('a number that is never empty, or holds 0 beside empty, has no "no X"; one that is empty and never 0 has', async () => {
    const e = engine();
    await cannot(e, 'jobs without colours', /job\.colours holds numbers, and 0 may mean none/); await cannot(e, 'jobs without a discount', /0 may mean none/);
    await is(e, 'jobs with colours', n((r) => (r['colours'] as number) > 0), /job\.colours is greater than 0/);   // 0.2.3: having some = above 0
    await is(e, 'jobs without a deposit', n((r) => r['deposit'] === null), /job\.deposit is empty/);
    expect((await e.ask('jobs without colours')).reason).toBe('negation_not_supported');
  });
  it('promised yes/no by the file or the name, holding something else', async () => {
    await cannot(engine((o) => { o.dimensions['job.colours']!.values = { canonical: { '0': [], '1': [] } }; }), 'jobs without colours', /declared by its values to be a yes\/no column but holds other values/);
    await cannot(engine((o) => { o.dimensions['job.colours']!.synonyms = ['colours', 'colour flag']; }), 'jobs without colours', /named like a yes\/no column but holds other values/);
    await cannot(engine((o) => { o.dimensions['job.signed']!.values = { sample: true }; }, new MemorySource({ jobs: jobs.map((r) => (r['id'] === 1 ? { ...r, signed: 'maybe' } : r)) })), 'jobs without signed', /yes\/no words beside other values/);
  });
  it('a source that refuses the check', async () => {
    const src = new MemorySource({ jobs }) as MemorySource & { distinct: () => Promise<unknown[]> }; src.distinct = async () => { throw new Error('not allowed'); };
    for (const q of ['jobs without laminated', 'jobs with no approver', 'jobs with an approver']) await cannot(engine(undefined, src), q, /the source did not answer the check .*not allowed/);
  });
});

describe('one stored letter or a lone "1" in text does not make a column yes/no', () => {
  const items = [{ id: 1, grade: 'F', answer: 'Y', mark: '1', reply: 'yes', hazard: 'N' }, { id: 2, grade: null, answer: 'N', mark: null, reply: null, hazard: null }, { id: 3, grade: 'F', answer: 'y', mark: '1', reply: null, hazard: 'N' }];
  const shop = (patch?: (dims: Record<string, Record<string, unknown>>) => void): OntologyEngine => {
    const dims: Record<string, Record<string, unknown>> = Object.fromEntries(['grade', 'answer', 'mark', 'reply', 'hazard'].map((c) => [`item.${c}`, { entity: 'item', column: c, type: 'string', synonyms: [c] }])); patch?.(dims);
    return new OntologyEngine({ ontology: validateOntology({ version: 1, name: 't', entities: { item: { table: 'items', primaryKey: 'id', synonyms: ['item', 'items'] } }, dimensions: dims, metrics: { item_count: { base: 'item', agg: 'count', synonyms: ['items'] } } }), source: new MemorySource({ items }) });
  };
  const got = async (e: OntologyEngine, q: string): Promise<unknown> => { const a = await e.ask(q); expect(a.status, q).toBe('ok'); return a.rows[0]!['item_count']; };
  it('only "F": "with a grade" / "without a grade" are not read as yes / no', async () => {
    for (const q of ['items with a grade', 'items without a grade', 'items with no grade']) await cannot(shop(), q, /holds only "F", and one value does not say whether it is a yes\/no column/);
    expect((await shop().ask('items without a grade')).reason).toBe('negation_not_supported');
  });
  it('"Y" and "N" are both there: yes / no; a lone "yes" is a whole word and is enough', async () => {
    const e = shop(); expect(await got(e, 'items with an answer')).toBe(2); expect(await got(e, 'items without an answer')).toBe(1); expect(await got(e, 'items with a reply')).toBe(1);
    await cannot(e, 'items without a grade');
  });
  it('a lone "1" in a text column, a lone "N": the file or the name must say it', async () => {
    await cannot(shop(), 'items without a mark', /holds only "1"/); await cannot(shop(), 'items without a hazard', /holds only "N"/);
    expect(await got(shop((d) => { d['item.mark']!['values'] = { canonical: { '0': [], '1': [] } }; }), 'items without a mark')).toBe(1);   // only the yes value and empty: empty is no
    expect(await got(shop((d) => { d['item.hazard']!['synonyms'] = ['hazard', 'hazard flag']; }), 'items without a hazard')).toBe(2);   // the rows that say "N"
  });
});

const sqlite = await sqliteAvailable();
let dir: string;
beforeAll(async () => {
  if (!sqlite) return;
  dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ont-kinds-')));
  const { DatabaseSync } = await loadSqlite() as unknown as { DatabaseSync: new (p: string) => { exec(s: string): void; prepare(s: string): { run(...a: unknown[]): void }; close(): void } };
  const d = new DatabaseSync(path.join(dir, 'shop.sqlite'));
  d.exec('CREATE TABLE orders (id INTEGER PRIMARY KEY, gift INTEGER, paid BOOLEAN, sealed BOOLEAN)');
  const ins = d.prepare('INSERT INTO orders VALUES (?,?,?,?)'); for (let i = 1; i <= 37; i++) ins.run(i, i % 5 === 0 ? 1 : 0, i % 2, null);
  d.close();
  const dims = Object.fromEntries(['gift', 'paid', 'sealed'].map((c) => [`order.${c}`, { entity: 'order', column: c, type: 'number', synonyms: [c] }]));
  fs.writeFileSync(path.join(dir, 'hand.json'), JSON.stringify({ version: 1, draftedBy: '0.2.0', name: 'orders', entities: { order: { table: 'orders', primaryKey: 'id', synonyms: ['order', 'orders'] } }, dimensions: dims, metrics: { order_count: { base: 'order', agg: 'count', synonyms: ['orders'] } } }));
  fs.writeFileSync(path.join(dir, 'c.json'), JSON.stringify({ sources: { s: { source: { type: 'sqlite', path: path.join(dir, 'shop.sqlite') }, ontology: path.join(dir, 'hand.json'), reviewed: true } } }));
});
afterAll(() => { if (dir) fs.rmSync(dir, { recursive: true, force: true }); });

describe.runIf(sqlite)('a reviewed file written by 0.2.0 over SQLite (the case the published 0.2.1 answered 0)', () => {
  const open = async () => { const env = { HOME: dir, ONTOLOGY_CONFIG: path.join(dir, 'c.json'), ONTOLOGY_READONLY: '1' }; return openEngine('s', loadConfig(undefined, env, dir), { cwd: dir, env }); };
  it('without a gift / with no gift = the rows at 0', async () => {
    const e = await open();
    for (const [q, want] of [['how many orders without a gift', 30], ['how many orders with no gift', 30], ['how many orders that are not a gift', 30], ['how many orders with a gift', 7]] as const) { const a = await e.ask(q); expect(a.status, q).toBe('ok'); expect(a.rows[0]!['order_count'], q).toBe(want); }
  });
  it('a BOOLEAN column: its values decide; with no value stored nobody can tell', async () => {
    const e = await open();
    expect((await e.ask('how many orders without paid')).rows[0]!['order_count']).toBe(18);
    const a = await e.ask('how many orders without sealed'); expect(a.status).toBe('unanswerable'); expect(a.missing!.join(' ')).toMatch(/order\.sealed is typed as a yes\/no column but holds no value/);
  });
});
