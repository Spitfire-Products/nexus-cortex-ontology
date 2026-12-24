// SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Spitfire-Commercial
// 0.2.7: questions 0.2.6 refused or led to a dead end. Every offered choice is taken; each gives the SQL figure of its reading or asks one more question.
// Invented data only.
import { afterAll, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { account } from '../src/accounting.js';
import { OntologyEngine } from '../src/engine.js';
import { Linker } from '../src/linker.js';
import { GuardedSource } from '../src/source.js';
import type { SemanticFilter } from '../src/types.js';
import { loadOntology } from '../src/ontology.js';
import { SqliteSource, loadSqlite, sqliteAvailable } from '../src/sqlite.js';

const sqlite = await sqliteAvailable();
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ont-027-'));
afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));
interface Db { exec(s: string): void; prepare(s: string): { all(): unknown[] }; close(): void }

const column = (entity: string, name: string, words = name.replace(/_/g, ' ')): unknown => ({ entity, column: name, type: 'string', synonyms: [words], values: { sample: true } });
const inserted = (table: string, columns: string, rows: Array<Array<string | number>>): string => `INSERT INTO ${table} (${columns}) VALUES ${rows.map((r) => `(${r.map((v) => (typeof v === 'string' ? `'${v}'` : v)).join(',')})`).join(',')};`;
const times = (n: number, row: Array<string | number>): Array<Array<string | number>> => Array.from({ length: n }, () => row);

/** two columns spell one word differently: a type "Procedure", a category "procedures" */
const SMALL = [...times(4, ['Procedure', 'procedures']), ...times(8, ['Procedure', 'quality']), ['Form', 'procedures'], ['Work instruction', 'safety']];
const MANY = [...times(5, ['Procedure', 'procedures']), ...times(3, ['Procedure', 'forms']), ...times(2, ['Form', 'forms']), ['Form', 'procedures'], ...times(4, ['Work instruction', 'work instructions'])];
const COUNT = { document_count: { base: 'document', agg: 'count', label: 'number of documents', synonyms: ['number of document', 'document count', 'how many document'] } };
const PROCEDURES = (where: unknown[]): unknown => ({ base: 'document', agg: 'count', label: 'number of procedure documents', synonyms: ['procedures', 'procedure documents'], where });
const OF_TYPE = [{ dimension: 'document.document_type', op: 'eq', value: 'Procedure' }];

async function documents(name: string, rows: Array<Array<string | number>>, definition?: unknown[], category = true): Promise<{ engine: OntologyEngine; count: (where: string) => number }> {
  return open(name, `CREATE TABLE documents (id INTEGER PRIMARY KEY, document_type TEXT, category TEXT, status TEXT);${inserted('documents', 'document_type, category, status', rows.map((r, i) => [...r, i % 3 === 0 ? 'released' : 'draft']))}`, 'documents', {
    version: 1, name, entities: { document: { table: 'documents', primaryKey: 'id', synonyms: ['document', 'documents'] } },
    dimensions: { 'document.document_type': column('document', 'document_type'), ...(category ? { 'document.category': column('document', 'category') } : {}), 'document.status': column('document', 'status') },
    metrics: { ...COUNT, ...(definition ? { document_procedure_count: PROCEDURES(definition) } : {}) },
  });
}
/** a status "done" beside a yes/no column "done" */
async function orders(): Promise<{ engine: OntologyEngine; count: (where: string) => number }> {
  const rows = Array.from({ length: 40 }, (_, i) => [['done', 'held', 'open', 'new'][i % 4 === 0 ? 0 : i % 7 === 0 ? 1 : i % 3 === 0 ? 2 : 3]!, i % 5 < 2 ? 1 : 0]);
  return open('orders', `CREATE TABLE orders (id INTEGER PRIMARY KEY, status TEXT, done INTEGER);${inserted('orders', 'status, done', rows)}`, 'orders', {
    version: 1, name: 'orders', entities: { order: { table: 'orders', primaryKey: 'id', synonyms: ['order', 'orders'] } },
    dimensions: { 'order.status': column('order', 'status'), 'order.done': { entity: 'order', column: 'done', type: 'number', synonyms: ['done'] } },
    metrics: { order_count: { base: 'order', agg: 'count', synonyms: ['orders', 'number of orders'] } },
  });
}
let n = 0;
async function open(name: string, sql: string, table: string, ontology: unknown): Promise<{ engine: OntologyEngine; count: (where: string) => number }> {
  const { DatabaseSync } = await loadSqlite() as unknown as { DatabaseSync: new (p: string, o?: { readOnly?: boolean }) => Db };
  const file = path.join(dir, `${name}-${n++}.sqlite`); const w = new DatabaseSync(file); w.exec(sql); w.close();
  const json = `${file}.json`; fs.writeFileSync(json, JSON.stringify(ontology));
  const db = new DatabaseSync(file, { readOnly: true });
  const engine = new OntologyEngine({ ontology: loadOntology(json), source: await SqliteSource.open(file), now: new Date('2026-12-22T20:00:00Z'), timezone: 'UTC' });
  return { engine, count: (where) => Number((db.prepare(`SELECT count(*) AS n FROM ${table} WHERE ${where}`).all()[0] as { n: number }).n) };
}

/** every path through the offered choices: "" or "id > id" -> the figure, or the status and reason where there is none */
async function walk(engine: OntologyEngine, q: string): Promise<Record<string, unknown>> {
  const out: Record<string, unknown> = {};
  const step = async (choices: Record<string, string>): Promise<void> => {
    const a = await engine.ask(q, Object.keys(choices).length ? { choices } : {}); const key = Object.values(choices).join(' > ');
    if (a.status === 'ok') { out[key] = Object.values(a.rows[0]!).at(-1); return; }
    const c = a.clarifications?.[0];
    if (a.status !== 'ambiguous' || !c || c.mention in choices) { out[key] = `${a.status}/${a.reason ?? ''}`; return; }
    for (const i of c.interpretations) await step({ ...choices, [c.mention]: i.id });
  };
  await step({}); return out;
}
const not = (col: string, ...vs: string[]): string => `(${col} IS NULL OR ${col} NOT IN (${vs.map((v) => `'${v}'`).join(',')}))`;
const T = 'document.document_type=Procedure'; const C = 'document.category=procedures';

describe.runIf(sqlite)('a value two columns spell differently, negated (C1)', () => {
  const NEGATIONS = ['how many documents are not procedures', 'documents that are not procedures', "how many documents that aren't procedures", "how many documents that weren't procedures", 'how many documents excluding procedures', 'how many documents except procedures', 'how many documents other than procedures'];
  for (const [shape, rows] of [['small', SMALL], ['many', MANY]] as const) for (const [kind, definition] of [['without a definition', undefined], ['with a definition "procedures"', OF_TYPE]] as const) {
    it(`${shape} data ${kind}: one question, two choices, each its own figure`, async () => {
      const { engine, count } = await documents(shape, rows, definition ? [...definition] : undefined);
      const want = { [T]: count(not('document_type', 'Procedure')), [C]: count(not('category', 'procedures')) };
      expect(want[T]).not.toBe(want[C]);
      for (const q of NEGATIONS.slice(0, 7)) expect(await walk(engine, q), q).toEqual(want);
      const a = await engine.ask(NEGATIONS[0]!); expect(a.status).toBe('ambiguous'); expect(a.clarifications![0]!.interpretations.map((i) => i.id)).toEqual([T, C]);
    });
  }
  it('a definition chosen by name is its complement; a definition\'s own two words need no choice', async () => {
    const { engine, count } = await documents('named', MANY, OF_TYPE);
    const q = 'how many documents are not procedures'; const other = count(not('document_type', 'Procedure'));
    const a = await engine.ask(q, { choices: { 'documents procedures': 'document_procedure_count' } });
    expect(a.status).toBe('ok'); expect(a.rows[0]!['document_count']).toBe(other); expect(a.interpretation.join(' ')).toContain('the rows of "number of documents" but those of "number of procedure documents"');
    expect(await walk(engine, 'how many documents are not procedure documents')).toEqual({ '': other });
    expect(await walk(engine, 'how many procedures')).toEqual({ '': count("document_type = 'Procedure'") });
  });
  it('a definition of ANOTHER column than the word: its complement and the column value are both offered', async () => {
    const { engine, count } = await documents('other', MANY, [{ dimension: 'document.status', op: 'eq', value: 'released' }], false);
    expect(await walk(engine, 'how many documents are not procedures')).toEqual({ document_count: count(not('document_type', 'Procedure')), document_procedure_count: count(not('status', 'released')) });
  });
  it('a scope the plain count and the definition share stays: the complement is taken inside it', async () => {
    const scope = { dimension: 'document.status', op: 'eq', value: 'released' };
    const { engine, count } = await documents('scoped', MANY, [scope, ...OF_TYPE]);
    engine.ontology.metrics['document_count']!.where = [scope as never];
    const inside = "status = 'released' AND ";
    expect(await walk(engine, 'how many documents are not procedure documents')).toEqual({ '': count(inside + not('document_type', 'Procedure')) });
    expect(await walk(engine, 'how many documents are not procedures')).toEqual({ [T]: count(inside + not('document_type', 'Procedure')), [C]: count(inside + not('category', 'procedures')) });
  });
  it('a wider count beside the scoped one ("including drafts") does not take the complement away', async () => {
    const scope = { dimension: 'document.status', op: 'eq', value: 'released' };
    const { engine, count } = await documents('wider', MANY, [scope, ...OF_TYPE]);
    engine.ontology.metrics['document_count']!.where = [scope as never];
    engine.ontology.metrics['all_count'] = { base: 'document', agg: 'count', synonyms: ['documents including drafts'] };
    expect(await walk(engine, 'how many documents are not procedure documents')).toEqual({ '': count("status = 'released' AND " + not('document_type', 'Procedure')) });
  });
  it('a count narrowed from a narrower count is not the rest of "documents"', async () => {
    const released = { dimension: 'document.status', op: 'eq', value: 'released' };
    const { engine, count } = await documents('narrow', MANY, [released, ...OF_TYPE]);
    engine.ontology.metrics['released_count'] = { base: 'document', agg: 'count', synonyms: ['released documents'], where: [released as never] };
    const a = await engine.ask('how many documents are not procedure documents'); expect(a.status).not.toBe('ok'); expect(a.rows).toEqual([]);
    expect(await walk(engine, 'how many documents are not procedures')).toEqual({ [T]: count(not('document_type', 'Procedure')), [C]: count(not('category', 'procedures')) });
  });
  it('a definition of two conditions of its own has no "not": it is not offered', async () => {
    const { engine, count } = await documents('two', MANY, [...OF_TYPE, { dimension: 'document.status', op: 'eq', value: 'released' }]);
    expect(await walk(engine, 'how many documents are not procedures')).toEqual({ [T]: count(not('document_type', 'Procedure')), [C]: count(not('category', 'procedures')) });
  });
  it('one column holds the word: answered, with the definition or without it', async () => {
    const { engine, count } = await documents('one', MANY, OF_TYPE, false);
    expect(await walk(engine, 'how many documents are not procedures')).toEqual({ '': count(not('document_type', 'Procedure')) });
    expect(await walk(engine, 'how many documents excluding forms')).toEqual({ '': count(not('document_type', 'Form')) });
  });
  it('"not a procedure" beside a category "procedures" asks which', async () => {
    const { engine, count } = await documents('singular', MANY);
    expect(await walk(engine, 'how many documents are not a procedure')).toEqual({ [T]: count(not('document_type', 'Procedure')), [C]: count(not('category', 'procedures')) });
    // (not negated, the exact spelling wins, as before)
    expect(await walk(engine, 'how many procedure documents')).toEqual({ '': count("document_type = 'Procedure'") });
  });
});

describe.runIf(sqlite)('a second two-way word after a choice (C2)', () => {
  it('"not A and B": the reach of "not", then each word\'s column', async () => {
    const { engine, count } = await documents('and', MANY, OF_TYPE);
    const got = await walk(engine, 'how many documents are not procedures and forms');
    const P = { [T]: ['document_type', 'Procedure'], [C]: ['category', 'procedures'] } as const; const F = { 'document.document_type=Form': ['document_type', 'Form'], 'document.category=forms': ['category', 'forms'] } as const;
    const want: Record<string, number> = {};
    for (const [p, [pc, pv]] of Object.entries(P)) for (const [f, [fc, fv]] of Object.entries(F)) {
      want[`scope:all > ${p} > ${f}`] = count(`${not(pc, pv)} AND ${not(fc, fv)}`);
      want[`scope:first > ${p} > ${f}`] = count(`${not(pc, pv)} AND ${fc} = '${fv}'`);
    }
    expect(got).toEqual(want);
  });
  it('"not A or B" across two columns is refused, so only the one-column reading is asked for after the first choice', async () => {
    const { engine, count } = await documents('or', MANY);
    expect(await walk(engine, 'how many documents not procedures or forms')).toEqual({ [`${T} > document.document_type=Form`]: count(not('document_type', 'Procedure', 'Form')), [`${C} > document.category=forms`]: count(not('category', 'procedures', 'forms')) });
    // choices that were not offered give no figure
    const a = await engine.ask('how many documents not procedures or forms', { choices: { procedures: T, forms: 'document.category=forms' } }); expect(a.status).not.toBe('ok'); expect(a.rows).toEqual([]);
  });
  it('"not A or B" with one column each names the rewording, and the rewording works', async () => {
    const { engine, count } = await documents('reword', SMALL);
    const a = await engine.ask('how many documents not form or safety'); expect(a.status).toBe('unanswerable'); expect(a.summary).toContain('Say "not form and not safety" to leave out both');
    expect(await walk(engine, 'how many documents not form and not safety')).toEqual({ '': count(`${not('document_type', 'Form')} AND ${not('category', 'safety')}`) });
  });
});

describe.runIf(sqlite)('a status that is also a yes/no column (C3)', () => {
  const STATUS = 'order.status=done';
  it('"not done or held": the one reading that can be counted is asked for, said in words', async () => {
    const { engine, count } = await orders(); const neither = count(not('status', 'done', 'held'));
    for (const q of ['how many orders not done or held', "how many orders that weren't done or held", 'how many orders not held or done', 'how many orders not in done or held']) {
      const a = await engine.ask(q); expect(a.status, q).toBe('ambiguous'); expect(a.rows, q).toEqual([]);
      const c = a.clarifications![0]!; expect(c.interpretations.map((i) => i.id), q).toEqual([STATUS]);
      expect(c.question, q).toContain('only one of the readings can be counted'); expect(c.question, q).toMatch(/Counted as: orders whose status is neither (done nor held|held nor done)\./);
      expect(await walk(engine, q), q).toEqual({ [STATUS]: neither });
    }
  });
  it('"excluding done or held" keeps both readings; "held done" keeps the column', async () => {
    const { engine, count } = await orders();
    expect(await walk(engine, 'how many orders excluding done or held')).toEqual({ [STATUS]: count(not('status', 'done', 'held')), 'order.done=yes': count(`done = 0 AND ${not('status', 'held')}`) });
    expect(await walk(engine, 'how many held done orders')).toEqual({ 'order.done=yes': count("status = 'held' AND done = 1") });
  });
});

describe.runIf(sqlite)('a trailing "only", and the suggested question', () => {
  it('"... only" at the end of a question with a condition says nothing more; with a negation it is still refused', async () => {
    const { engine, count } = await documents('only', MANY);
    expect(await walk(engine, 'how many documents of document type form only')).toEqual({ '': count("document_type = 'Form'") });
    expect((await engine.ask('how many documents not of document type form only')).status).toBe('unanswerable');
    expect((await engine.ask('how many documents only')).status).toBe('unanswerable');
  });
  it('a suggested question has a field of its own and gets its reading', async () => {
    const { engine, count } = await orders();
    const a = await engine.ask('how many done orders'); const asks = a.clarifications![0]!.interpretations.map((i) => i.ask);
    expect(asks).toEqual(['how many orders with status done', 'how many orders with done yes']);
    expect(await walk(engine, asks[0]!)).toEqual({ '': count("status = 'done'") }); expect(await walk(engine, asks[1]!)).toEqual({ '': count('done = 1') });
  });
});

describe.runIf(sqlite)('the accounting check against hand-made wrong plans', () => {
  it('a negation the plan does not make is a mismatch: after "a", later in an "or" list, and for a definition', async () => {
    const { engine } = await documents('veto', MANY, OF_TYPE);
    const linker = new Linker(engine.ontology); const file = path.join(dir, fs.readdirSync(dir).find((f) => f.startsWith('veto-') && f.endsWith('.sqlite'))!);
    await linker.build(new GuardedSource(await SqliteSource.open(file), engine.ontology));
    const kind = (question: string, filters: SemanticFilter[], choices?: Record<string, string>): string => { const v = account({ question, ontology: engine.ontology, linker, query: { metric: 'document_count', filters }, ...(choices ? { choices } : {}) }); return v.ok ? 'ok' : v.kind; };
    const is = (dimension: string, value: string): SemanticFilter => ({ dimension, op: 'eq', value }); const isNot = (dimension: string, value: string | string[]): SemanticFilter => ({ dimension, op: 'neq', value });
    const d = 'document.document_type';
    expect(kind('how many documents are not a procedure', [is(d, 'Procedure')], { procedure: T })).toBe('internal_mismatch');
    expect(kind('how many documents are not a procedure', [isNot(d, 'Procedure')], { procedure: T })).toBe('ok');
    expect(kind('how many documents not form or procedures', [isNot(d, 'Form'), is(d, 'Procedure')], { procedures: T })).not.toBe('ok');
    const chosen = { 'documents procedures': 'document_procedure_count' };
    expect(kind('how many documents are not procedures', [], chosen)).toBe('internal_mismatch');
    expect(kind('how many documents are not procedures', [is(d, 'Procedure')], chosen)).toBe('internal_mismatch');
    expect(kind('how many documents are not procedures', [isNot(d, 'Form')], chosen)).not.toBe('ok');
    expect(kind('how many documents are not procedures', [isNot(d, 'Procedure')], chosen)).toBe('ok');
    // (the complement without the definition chosen by name is one of two readings)
    expect(kind('how many documents are not procedures', [isNot(d, 'Procedure')])).toBe('ambiguous');
  });
});
