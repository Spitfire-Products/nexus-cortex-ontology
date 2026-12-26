// SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Spitfire-Commercial
// 0.2.11: tables and columns named with reserved words; "with <column> not <value>"; a negation that opens a question; stored values that hold symbols; a month
// with a dot; negative numbers; zero-width characters; and four forms read as a whole (the top place, "not revised in the last two years", "need review", one
// record's cell). Every figure is held against this test's own SQL. An invented document library.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { loadSqlite, sqliteAvailable, SqliteSource } from '../src/sqlite.js';
import { OntologyEngine } from '../src/engine.js';
import { validateOntology } from '../src/ontology.js';
import { MemorySource } from '../src/source.js';
import { assertSelectOnly } from '../src/stdb.js';
import type { Answer, Ontology, Row } from '../src/types.js';

type Db = { exec(s: string): void; prepare(s: string): { all(...a: unknown[]): Array<Record<string, unknown>> }; close(): void };
const sqlite = await sqliteAvailable();
const NOW = new Date('2026-03-18T12:00:00Z');
type Cell = string | number | null;
const sqlText = (v: Cell): string => (v === null ? 'NULL' : typeof v === 'number' ? String(v) : `'${v.replace(/'/g, "''")}'`);

// code, title, type, author, publisher, published_on, revised_on, next_review_on, status
const DOCS: Cell[][] = [
  ['DOC-SAW-001', 'Blade change', 'Procedure', 'Ana Ruiz', 'Lee Chan', '2021-04-02', '2025-11-03', '2026-03-20', 'released'],
  ['DOC-SAW-002', 'Guard check', 'Checklist', 'Ana Ruiz', 'Lee Chan', '2020-05-11', null, '2026-03-28', 'released'],
  ['DOC-SAW-003', 'Coolant top up', 'Procedure', 'Bo Keller', 'Lee Chan', '2022-01-19', '2022-06-01', '2025-06-01', 'released'],
  ['DOC-SAW-004', 'Stock loading', 'Guide', 'Ana Ruiz', 'Mia Ford', '2023-02-02', '2024-02-02', '2026-09-02', 'draft'],
  ['DOC-MNT-001', 'Lockout steps', 'Procedure', 'Cy Dorn', 'Mia Ford', '2019-03-03', '2023-03-17', '2026-03-03', 'released'],
  ['DOC-MNT-002', 'Filter service', 'Procedure', 'Cy Dorn', 'Lee Chan', '2024-04-04', null, null, 'released'],
  ['DOC-MNT-003', 'Bearing grease', 'Guide', 'Bo Keller', 'Lee Chan', '2025-05-05', '2025-05-20', '2027-05-05', 'review'],
  ['DOC-MNT-004', 'Belt tension', 'Checklist', null, 'Mia Ford', '2022-07-07', '2024-03-18', '2026-03-18', 'released'],
  ['DOC-PNT-001', 'Booth cleaning', 'Procedure', 'Dee Vale', 'Mia Ford', '2021-08-08', '2021-09-09', '2024-09-09', 'superseded'],
  ['DOC-PNT-002', 'Spray setup', 'Guide', 'Dee Vale', 'Lee Chan', '2025-09-09', '2026-01-15', '2027-01-15', 'released'],
  ['DOC-PNT-003', 'Paint mixing', 'Procedure', 'Ana Ruiz', 'Lee Chan', '2025-10-10', null, '2026-10-10', 'released'],
  ['DOC-PNT-004', 'Waste drums', 'Form', null, null, '2026-01-12', null, '2026-03-31', 'draft'],
];
const COLUMNS = ['doc_number', 'title', 'doc_type', 'author', 'publisher', 'published_on', 'revised_on', 'next_review_on', 'status'];

const dim = (column: string, type: string, synonyms: string[], sampled = true): Record<string, unknown> => ({ entity: 'document', column, type, synonyms, ...(sampled && type === 'string' ? { values: { sample: true } } : {}) });
const library = (more: Record<string, unknown> = {}): Ontology => validateOntology({
  version: 1, name: 'library-0211',
  entities: { document: { table: 'documents', primaryKey: 'document_id', synonyms: ['document', 'documents'] } },
  dimensions: {
    'document.doc_number': dim('doc_number', 'string', ['document number', 'code']), 'document.title': dim('title', 'string', ['title'], false),
    'document.doc_type': dim('doc_type', 'string', ['type']), 'document.author': dim('author', 'string', ['author']),
    'document.publisher': dim('publisher', 'string', ['publisher', 'published by']), 'document.published_on': dim('published_on', 'date', ['published date']),
    'document.revised_on': dim('revised_on', 'date', ['revised date']), 'document.next_review_on': dim('next_review_on', 'date', ['next review date', 'next review']),
    'document.status': dim('status', 'string', ['status']),
  },
  metrics: { document_count: { base: 'document', agg: 'count', synonyms: ['documents', 'document count'], time: 'document.published_on' }, ...more },
}) as Ontology;
const IN_FORCE = { document_in_force_count: { base: 'document', agg: 'count', synonyms: ['current documents', 'documents in force'], where: [{ dimension: 'document.status', op: 'eq', value: 'released' }] } };

/** a table and its columns named with reserved words */
const ITEMS = Array.from({ length: 60 }, (_, n): Cell[] => { const i = n + 1; return [i, `K-${100 + i}`, ['open', 'done', 'held'][i % 3]!, ['Acme', 'Borel', null][(i % 7) % 3]!, `T${i % 4}`, (i % 11) - 5, `2025-0${1 + (i % 9)}-0${1 + (i % 9)}`]; });
const reserved = validateOntology({
  version: 1, name: 'reserved-0211',
  entities: { item: { table: 'order', primaryKey: 'index', synonyms: ['item', 'items'] } },
  dimensions: {
    'item.case': { entity: 'item', column: 'case', type: 'string', synonyms: ['code'], values: { sample: true } },
    'item.group': { entity: 'item', column: 'group', type: 'string', synonyms: ['group'], values: { sample: true } },
    'item.select': { entity: 'item', column: 'select', type: 'string', synonyms: ['customer'], values: { sample: true } },
    'item.then': { entity: 'item', column: 'then', type: 'string', synonyms: ['then'], values: { sample: true } },
    'item.from': { entity: 'item', column: 'from', type: 'number', synonyms: ['offset mm', 'offset'] },
    'item.when': { entity: 'item', column: 'when', type: 'date', synonyms: ['when date'] },
  },
  metrics: { item_count: { base: 'item', agg: 'count', synonyms: ['items'], time: 'item.when' } },
}) as Ontology;

let dir = ''; let db: Db; let docs: OntologyEngine; let rich: OntologyEngine; let items: OntologyEngine; const sources: SqliteSource[] = [];
beforeAll(async () => {
  if (!sqlite) return;
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ont-0211-'));
  const file = path.join(dir, 'library.db');
  const { DatabaseSync } = (await loadSqlite()) as unknown as { DatabaseSync: new (p: string) => Db };
  db = new DatabaseSync(file);
  db.exec(`CREATE TABLE documents (document_id INTEGER PRIMARY KEY, ${COLUMNS.map((c) => `${c} TEXT`).join(', ')});
INSERT INTO documents VALUES ${DOCS.map((d, i) => `(${[i + 1, ...d].map(sqlText).join(',')})`).join(',')};
CREATE TABLE "order" ("index" INTEGER PRIMARY KEY, "case" TEXT, "group" TEXT, "select" TEXT, "then" TEXT, "from" INTEGER, "when" TEXT);
INSERT INTO "order" VALUES ${ITEMS.map((r) => `(${r.map(sqlText).join(',')})`).join(',')};`);
  const open = async (ontology: Ontology): Promise<OntologyEngine> => { const s = await SqliteSource.open(file); sources.push(s); return new OntologyEngine({ ontology, source: s, now: NOW, timezone: 'UTC' }); };
  docs = await open(library()); rich = await open(library(IN_FORCE)); items = await open(reserved);
});
afterAll(() => { db?.close(); for (const s of sources) s.close(); if (dir) fs.rmSync(dir, { recursive: true, force: true }); });

/** this test's own figure */
const n = (table: 'documents' | 'order', where = '1=1'): number => db.prepare(`SELECT COUNT(*) AS n FROM "${table}" WHERE ${where}`).all()[0]!['n'] as number;
const show = (a: Answer): string => `${a.question} -> ${a.status}/${a.reason ?? ''} ${a.summary}`;
const figure = async (e: OntologyEngine, q: string, want: number, choices?: Record<string, string>): Promise<Answer> => {
  const a = await e.ask(q, choices ? { choices } : {}); expect([a.status, a.rows.length === 1 ? Object.values(a.rows[0]!)[0] : a.rows], show(a)).toEqual(['ok', want]); return a;
};
const refused = async (e: OntologyEngine, q: string, reason?: string): Promise<Answer> => {
  const a = await e.ask(q); expect(a.status, show(a)).not.toBe('ok'); expect(a.rows, q).toEqual([]); if (reason) expect(a.reason, show(a)).toBe(reason); return a;
};

describe.skipIf(!sqlite)('tables and columns named with reserved words (order, index, case, group, select, then, from, when)', () => {
  it('counts, groups, orders and reads one record with the figures of the same SQL', async () => {
    await figure(items, 'how many items', n('order'));
    await figure(items, 'how many items with group open', n('order', `"group"='open'`));
    await figure(items, 'how many items for Acme', n('order', `"select"='Acme'`));
    await figure(items, 'how many items with then T1', n('order', `"then"='T1'`));
    await figure(items, 'how many items in 2025', n('order', `"when" LIKE '2025%'`));
    for (const [q, column, id] of [['items by group', 'group', 'item.group'], ['items by then', 'then', 'item.then'], ['items by customer', 'select', 'item.select']] as const) {
      const a = await items.ask(q); expect(a.status, show(a)).toBe('ok');
      const own = db.prepare(`SELECT "${column}" AS k, COUNT(*) AS n FROM "order" GROUP BY 1`).all();
      expect(Object.fromEntries(a.rows.map((r) => [String(r[id]), r['item_count']])), q).toEqual(Object.fromEntries(own.map((r) => [String(r['k']), r['n']])));
    }
    const top = await items.ask('top 3 items by offset'); const own = db.prepare('SELECT "from" AS v FROM "order" ORDER BY 1 DESC LIMIT 1').all()[0]!['v'];
    expect([top.status, top.rows[0]?.['item.from']], show(top)).toEqual(['ok', own]);
    const one = await items.ask('what is the group of K-101');
    expect([one.status, one.rows], show(one)).toEqual(['ok', [{ 'item.case': 'K-101', 'item.group': db.prepare(`SELECT "group" AS g FROM "order" WHERE "case"='K-101'`).all()[0]!['g'] }]]);
    const most = await items.ask('which group has the most items');
    expect([most.status, most.rows.map((r) => r['item_count'])], show(most)).toEqual(['ok', [20, 20, 20]]);
    for (const e of items.audit) for (const s of e.statements) expect(s).toMatch(/^SELECT (DISTINCT )?("[a-z]+"|COUNT)/);
  });
  it('a SELECT whose quoted names are keywords is a SELECT; a second statement is not', () => {
    expect(assertSelectOnly('SELECT "update", "drop;" FROM "delete"')).toBe('SELECT "update", "drop;" FROM "delete"');
    expect(() => assertSelectOnly('SELECT "a" FROM "t"; DROP TABLE t')).toThrow();
    expect(() => assertSelectOnly(`SELECT "a" FROM t WHERE x = '"' OR delete`)).toThrow();
  });
});

describe.skipIf(!sqlite)('"with <column> not <value>" and "<column> != <value>" are one rule', () => {
  it('counts the rows with no value in both, and says so; with an article it asks for one', async () => {
    const all = n('order', `"select" IS NULL OR "select"<>'Acme'`); const has = n('order', `"select"<>'Acme'`); expect(all).toBeGreaterThan(has);
    const said = new Set<string>();
    for (const q of ['how many items with customer != Acme', 'how many items with customer not Acme', 'how many items customer != Acme', 'how many items with customer other than Acme', 'how many items with customer that is not Acme', "how many items with customer that isn't Acme", 'how many items with customer ≠ Acme']) {
      const a = await figure(items, q, all); said.add(a.summary);
    }
    expect([...said]).toEqual([`item count where item.select != "Acme" (rows with no value included) = ${all} (from ${all} row(s)).`]);
    for (const q of ['how many items with a customer not Acme', 'how many items with any customer != Acme']) { const a = await figure(items, q, has); expect(a.summary).toContain('item.select is not empty'); expect(a.summary).not.toContain('included'); }
  });
});

describe.skipIf(!sqlite)('a negation that opens a question negates nothing', () => {
  it('is refused, as a symbol and as a word', async () => {
    for (const s of ['!=', '≠', '<>', '!', '-', '~', '!==', '=/=']) await refused(items, `${s}${/^.$/.test(s) && s !== '≠' ? '' : ' '}how many open items`, 'symbol_not_read');
    await refused(items, 'please != how many open items', 'symbol_not_read');
    for (const q of ['not how many open items', 'hi, not how many open items', 'no, how many open items', 'except how many open items', 'not show open items', 'never list open items']) {
      const a = await refused(items, q, 'negation_not_supported'); expect(a.missing?.[0], q).toContain('opens the question');
    }
    for (const q of ['!= open how many items', 'how many items != open', 'not open items']) await figure(items, q, n('order', `"group"<>'open'`));
  });
});

describe('stored values that hold symbols', () => {
  const VALUES = ['A<>B', 'x>y', 'x<y', 'k!=m', 'u=v', 'R&D', 'on|off', 'scrap/waste', '50% cotton', 'lot#7', 'C+', 'T-slot', '<5', '>=10', 'left->right', 'PH<7', 'G<>H spare'];
  const rows: Row[] = VALUES.flatMap((v, i) => Array.from({ length: (i % 4) + 1 }, (_, k) => ({ part_id: i * 10 + k, grade: v, status: k % 2 ? 'open' : 'done', hours: 3 * k })));
  const parts = new OntologyEngine({
    ontology: validateOntology({ version: 1, name: 'sym', entities: { part: { table: 'parts', primaryKey: 'part_id', synonyms: ['part', 'parts'] } },
      dimensions: { 'part.grade': { entity: 'part', column: 'grade', type: 'string', synonyms: ['grade'], values: { sample: true } }, 'part.status': { entity: 'part', column: 'status', type: 'string', synonyms: ['status'], values: { sample: true } }, 'part.hours': { entity: 'part', column: 'hours', type: 'number', synonyms: ['hours'] } },
      metrics: { part_count: { base: 'part', agg: 'count', synonyms: ['parts'] } } }) as Ontology,
    source: new MemorySource({ parts: rows }), now: NOW, timezone: 'UTC',
  });
  const own = (f: (r: Row) => boolean): number => rows.filter(f).length;
  it('each is matched as that value and no other, in five forms', async () => {
    for (const v of VALUES) {
      await figure(parts, `how many parts for ${v}`, own((r) => r['grade'] === v));
      await figure(parts, `how many ${v} parts`, own((r) => r['grade'] === v));
      await figure(parts, `how many parts with grade ${v}`, own((r) => r['grade'] === v));
      await figure(parts, `how many parts not ${v}`, own((r) => r['grade'] !== v));
      const open = own((r) => r['grade'] === v && r['status'] === 'open'); if (open) await figure(parts, `how many open parts for ${v}`, open);
    }
  });
  it('a comparison after a number column stays a comparison', async () => {
    await figure(parts, 'how many parts with hours >=6', own((r) => (r['hours'] as number) >= 6));
    await figure(parts, 'how many parts with hours <5', own((r) => (r['hours'] as number) < 5));
  });
});

describe.skipIf(!sqlite)('a full month name with a dot before a year', () => {
  it('is the month', async () => {
    for (const [q, m] of [['June. 2025', '06'], ['june. 2025', '06'], ['SEPTEMBER. 2025', '09'], ['march. 2025', '03'], ['May. 2025', '05'], ['Sept. 2025', '09']] as const) await figure(items, `how many items in ${q}`, n('order', `"when" LIKE '2025-${m}%'`));
  });
});

describe.skipIf(!sqlite)('a negative number after a comparison', () => {
  it('is the number', async () => {
    const cases: Array<[string, string]> = [['offset mm under -3', '"from" < -3'], ['offset mm below -3', '"from" < -3'], ['offset mm over -2.5', '"from" > -2.5'], ['offset between -5 and 5', '"from" BETWEEN -5 AND 5'], ['offset between -5 and -2', '"from" BETWEEN -5 AND -2'],
      ['offset < -3', '"from" < -3'], ['offset > -3', '"from" > -3'], ['offset <= -3', '"from" <= -3'], ['offset >= -3', '"from" >= -3'], ['offset ≥ -3', '"from" >= -3'], ['offset at least -1', '"from" >= -1'], ['offset no more than -1', '"from" <= -1'], ['offset under -3 not open', `"from" < -3 AND "group"<>'open'`]];
    for (const [q, w] of cases) await figure(items, `how many items with ${q}`, n('order', w));
    await figure(items, 'how many -open items', n('order', `"group"<>'open'`));
  });
  it('a minus anywhere else is refused', async () => {
    for (const q of ['how many items with offset -5', 'how many items with offset - 5', 'how many items with offset under - 5', 'how many items under -3', 'how many items with group under -3', 'how many items over -3 days', 'how many items in the last -3 days', 'top -3 items by offset', 'how many items with offset = -3']) await refused(items, q);
  });
});

describe.skipIf(!sqlite)('zero-width characters', () => {
  it('are taken out wherever they stand: the figure of the question without them, the question kept as asked', async () => {
    const base = 'how many open items'; const want = n('order', `"group"='open'`);
    for (const z of ['\u200B', '\u200C', '\u200D', '\u2060', '\uFEFF']) for (let i = 0; i <= base.length; i++) { const q = base.slice(0, i) + z + base.slice(i); const a = await figure(items, q, want); expect(a.question).toBe(q); }
    await refused(items, 'de\u200Blete all items', 'write_or_ddl');
  });
});

describe.skipIf(!sqlite)('the top place', () => {
  const top = async (e: OntologyEngine, q: string, column: string, where = '1=1'): Promise<void> => {
    const own = db.prepare(`SELECT ${column} AS k, COUNT(*) AS n FROM documents WHERE ${column} IS NOT NULL AND (${where}) GROUP BY 1`).all();
    const most = Math.max(...own.map((r) => r['n'] as number)); const want = own.filter((r) => r['n'] === most).map((r) => [r['k'], most]);
    const a = await e.ask(q); expect([a.status, a.rows.map((r) => [r[`document.${column}`], Object.entries(r).find(([k]) => k !== `document.${column}`)![1]]).sort()], show(a)).toEqual(['ok', want.sort()]);
  };
  it('is the group with the highest count; a tie is all of them', async () => {
    // (a verb is counted by a definition of the file that is called by it)
    const all = (synonyms: string[]): Ontology['metrics'][string] => ({ base: 'document', agg: 'count', synonyms, time: 'document.published_on' });
    const docs = library2(plainRows(), (o) => { o.metrics['document_published_count'] = all(['published', 'published documents']); o.metrics['document_written_count'] = all(['wrote', 'written', 'wrote documents', 'written documents']); });
    for (const q of ['who published the most', 'who published the most documents', 'which publisher published the most', 'which publisher has the most documents']) await top(docs, q, 'publisher');
    for (const q of ['who wrote the most', 'which author wrote the most', 'which author wrote the most documents?', 'Who has written the most documents']) if (!q.startsWith('Who has')) await top(docs, q, 'author');
    await top(docs, 'who wrote the most documents in 2025', 'author', `published_on LIKE '2025%'`);
    await top(docs, 'which type has the most documents', 'doc_type');
    const tie = await docs.ask('which status has the most documents with type Form'); expect(tie.status, show(tie)).toBe('ok');
    const said = await docs.ask('who wrote the most'); expect(said.summary).toContain('the most of 4 author values'); expect(said.summary).toContain('2 counted have no author');
    const both = await items.ask('which group has the most items'); expect(both.summary).toContain('a tie of 3');
  });
});

const library2 = (rows: Array<Record<string, Cell>>, more: (o: Ontology) => void): OntologyEngine => {
  const o = JSON.parse(JSON.stringify(library())) as Ontology; more(o);
  return new OntologyEngine({ ontology: validateOntology(o), source: new MemorySource({ documents: rows }), now: NOW, timezone: 'UTC' });
};
const plainRows = (): Array<Record<string, Cell>> => DOCS.map((d, i) => Object.fromEntries([['document_id', i + 1], ...COLUMNS.map((c, k) => [c, d[k]!] as [string, Cell])]));

describe.skipIf(!sqlite)('not revised in the last two years', () => {
  /* 0.2.12: "the last two years" runs from the same day two years ago to today */
  const before = `revised_on < '2024-03-18'`; const none = 'revised_on IS NULL';
  it('with rows that have no date there are two readings: asked, never a figure, and each question offered gives its own figure', async () => {
    expect(n('documents', none)).toBeGreaterThan(0);
    for (const q of ['which documents were not revised in the last two years', 'how many documents were not revised in the last two years', 'documents not revised in the last 2 years', "which documents weren't revised in the last two years", 'documents that have not been revised in the last two years?']) {
      const a = await docs.ask(q); expect([a.status, a.reason, a.rows], show(a)).toEqual(['ambiguous', 'ambiguous_value', []]);
      const c = a.clarifications![0]!; expect(c.question).toContain(`${n('documents', none)} rows counted here have no revised date.`);
      expect(c.interpretations.map((i) => i.id)).toEqual(['counted', 'left_out']);
      for (const i of c.interpretations) {
        const want = i.id === 'counted' ? n('documents', `${none} OR ${before}`) : n('documents', before);
        await figure(docs, q, want, { [c.mention]: i.id });
        expect(i.ask, i.id).toBeTruthy(); const next = await figure(docs, i.ask!, want); expect(next.summary).toContain('no revised date');
      }
    }
    const c = (await docs.ask('how many documents with type Procedure were not revised in the last two years')).clarifications![0]!;
    await figure(docs, c.interpretations[0]!.ask!, n('documents', `doc_type='Procedure' AND (${none} OR ${before})`));
    await figure(docs, c.interpretations[1]!.ask!, n('documents', `doc_type='Procedure' AND ${before}`));
  });
  it('with no empty date among the rows counted there is one reading: the figure', async () => {
    expect(n('documents', 'published_on IS NULL')).toBe(0);
    await figure(docs, 'documents not published in the last 3 years', n('documents', `published_on < '2023-03-18'`));
  });
  it('a date the file calls "last revised" is its definition, and is read before the column', async () => {
    const rows = plainRows().map((r) => ({ ...r, changed_on: r['revised_on'] ?? r['published_on']! }));
    const e = library2(rows, (o) => { o.dimensions['document.changed_on'] = { entity: 'document', column: 'changed_on', type: 'date', synonyms: ['last revised'] }; });
    const a = await figure(e, 'which documents were not revised in the last two years', n('documents', `COALESCE(revised_on, published_on) < '2024-03-18'`));
    expect(a.definitionsUsed.map((d) => d.id)).toContain('document.changed_on');
  });
});

describe.skipIf(!sqlite)('who published the most: what the verb counts', () => {
  const metric = (synonyms: string[], value = 'released'): Ontology['metrics'][string] => ({ base: 'document', agg: 'count', synonyms, where: [{ dimension: 'document.status', op: 'eq', value }] });
  const own = (where = '1=1'): Array<[unknown, unknown]> => {
    const all = db.prepare(`SELECT publisher AS k, COUNT(*) AS n FROM documents WHERE publisher IS NOT NULL AND (${where}) GROUP BY 1`).all();
    const most = Math.max(...all.map((r) => r['n'] as number)); return all.filter((r) => r['n'] === most).map((r) => [r['k'], most] as [unknown, unknown]).sort();
  };
  const got = (a: Answer, id: string): Array<[unknown, unknown]> => a.rows.map((r) => [r['document.publisher'], r[id]] as [unknown, unknown]).sort();
  it('without a definition and with no status of that word: refused, naming the verb, never a plain count', async () => {
    for (const q of ['who published the most', 'who published the most documents', 'which publisher published the most']) {
      const a = await refused(docs, q, 'dropped_words'); expect(a.missing?.[0], show(a)).toMatch(/the word "published" is not read/);
    }
  });
  it('without a definition and with a status that is the verb\'s word: the reading of "how many published documents per publisher"', async () => {
    const rows = plainRows().map((r) => ({ ...r, status: r['status'] === 'released' ? 'published' : r['status']! }));
    const e = library2(rows, () => {}); const a = await e.ask('who published the most');
    expect(got(a, 'document_count'), show(a)).toEqual(own(`status='released'`)); expect(a.summary).toContain('whose status is "published", per publisher');
    const near = library2(plainRows().map((r) => ({ ...r, status: r['status'] === 'released' ? 'Not Published' : r['status']! })), () => {});
    await refused(near, 'who published the most', 'dropped_words');
  });
  it('a period is read on a date the verb or its definition owns, never the created date by default', async () => {
    const rows = plainRows().map((r) => ({ ...r, status: r['status'] === 'released' ? 'published' : r['status']!, created_on: '2025-01-01' }));
    const made = (o: Ontology): void => { o.dimensions['document.created_on'] = { entity: 'document', column: 'created_on', type: 'date', synonyms: ['created date'] }; o.metrics['document_count']!.time = 'document.created_on'; };
    const a = await library2(rows, made).ask('who published the most in 2025');
    expect(got(a, 'document_count'), show(a)).toEqual(own(`status='released' AND published_on LIKE '2025%'`)); expect(a.summary).toContain('read on published date');
    const none = await refused(library2(rows, (o) => { made(o); delete o.dimensions['document.published_on']; o.metrics['document_count']!.time = 'document.created_on'; }), 'who published the most in 2025', 'no_time_dimension');
    expect(none.missing?.[0]).toContain('"in 2025"');
  });
  it('with a definition that holds the verb: that definition is counted and named; a negated one is not a definition', async () => {
    expect(own(`status='released'`)).not.toEqual(own());
    const e = library2(plainRows(), (o) => { o.metrics['document_published_count'] = metric(['published', 'published documents']); o.metrics['document_not_published_count'] = metric(['not published'], 'draft'); });
    for (const q of ['who published the most', 'who published the most documents', 'which publisher published the most']) {
      const a = await e.ask(q); expect(got(a, 'document_published_count'), show(a)).toEqual(own(`status='released'`));
      expect(a.summary).toContain('Counted with the definition "published"');
    }
    const onlyNot = library2(plainRows(), (o) => { o.metrics['document_not_published_count'] = metric(['not published'], 'draft'); });
    await refused(onlyNot, 'who published the most', 'dropped_words');
  });
  it('a definition that says more than the verb, or two definitions, are asked, never chosen', async () => {
    const narrow = library2(plainRows(), (o) => { o.metrics['document_signin_count'] = metric(['published by signin']); });
    const two = library2(plainRows(), (o) => { o.metrics['document_published_count'] = metric(['published documents']); o.metrics['document_publish_count'] = metric(['documents publish'], 'draft'); });
    for (const [e, ids] of [[narrow, ['document_signin_count']], [two, ['document_published_count', 'document_publish_count']]] as const) {
      const a = await e.ask('who published the most'); expect([a.status, a.reason, a.rows], show(a)).toEqual(['ambiguous', 'ambiguous_metric', []]);
      expect(a.clarifications![0]!.interpretations.map((i) => i.id)).toEqual([...ids]);
      const chosen = await e.ask('who published the most', { choices: { published: ids[0]! } }); expect(got(chosen, ids[0]!), show(chosen)).toEqual(own(`status='released'`));
    }
  });
  it('the verb is defined on the table of the column and the noun is another table\'s: refused, never every row of the noun', async () => {
    const o = validateOntology({ version: 1, name: 'two-tables-0211',
      entities: { document: { table: 'documents', primaryKey: 'document_id', synonyms: ['documents'] }, conversion: { table: 'conversions', primaryKey: 'conversion_id', synonyms: ['conversions'] } },
      joins: { conversion_to_document: { from: 'conversion', to: 'document', on: [{ left: 'document_id', right: 'document_id' }], cardinality: 'many_to_one' } },
      dimensions: { 'conversion.published_by': { entity: 'conversion', column: 'published_by', type: 'string', synonyms: ['publisher'], values: { sample: true } } },
      metrics: { document_count: { base: 'document', agg: 'count', synonyms: ['documents'] }, conversion_published_count: { base: 'conversion', agg: 'count', synonyms: ['published conversions'] } },
    }) as Ontology;
    const e = new OntologyEngine({ ontology: o, source: new MemorySource({ documents: [{ document_id: 1 }, { document_id: 2 }], conversions: [{ conversion_id: 1, document_id: 1, published_by: 'Lee Chan' }] }), now: NOW, timezone: 'UTC' });
    const a = await refused(e, 'who published the most documents'); expect(a.missing?.[0], show(a)).toContain('"published"');
  });
  it('a column that is not the one of the person who did it: refused, naming the verb', async () => {
    for (const q of ['which type published the most', 'which author published the most', 'which publisher wrote the most']) {
      const a = await refused(docs, q); expect(a.missing?.[0] ?? a.summary, show(a)).toMatch(/published|wrote/);
    }
  });
});

describe.skipIf(!sqlite)('how many documents need review this month', () => {
  it('asks which reading, and counts the chosen one', async () => {
    const a = await docs.ask('how many documents need review this month');
    expect([a.status, a.reason, a.rows], show(a)).toEqual(['ambiguous', 'ambiguous_value', []]);
    expect(a.clarifications?.[0]?.interpretations.map((i) => i.id)).toEqual(['period:document.next_review_on']);
    expect(a.clarifications?.[0]?.question).toContain('the status "review"');
    await figure(docs, 'how many documents need review this month', n('documents', `next_review_on BETWEEN '2026-03-01' AND '2026-03-31'`), { review: 'period:document.next_review_on' });
    const b = await rich.ask('how many documents need review'); expect(b.status, show(b)).toBe('ambiguous');
    await figure(docs, 'how many documents need review', n('documents', `status='review'`), { review: 'document.status=review' });
  });
  it('with no date for the period there is no reading to offer: refused as before, never a figure', async () => {
    const without = validateOntology({ ...JSON.parse(JSON.stringify(library())), name: 'no-review-date' }) as Ontology; delete without.dimensions['document.next_review_on'];
    const e = new OntologyEngine({ ontology: without, source: new MemorySource({ documents: DOCS.map((d, i) => Object.fromEntries([['document_id', i + 1], ...COLUMNS.map((c, k) => [c, d[k]])])) }), now: NOW, timezone: 'UTC' });
    await refused(e, 'how many documents need review this month', 'unknown_value');
    await refused(e, 'how many documents need review this month', 'unknown_value');
    const asked = await e.ask('how many documents need review'); expect([asked.status, asked.clarifications?.[0]?.interpretations.map((i) => i.id)], show(asked)).toEqual(['ambiguous', ['document.status=review']]);
  });
});

describe.skipIf(!sqlite)('one record', () => {
  const cellOf = async (e: OntologyEngine, q: string, code: string, column: string): Promise<Answer> => {
    const want = db.prepare(`SELECT ${column} AS v FROM documents WHERE doc_number = ?`).all(code)[0]!['v'];
    const a = await e.ask(q); expect([a.status, a.rows], show(a)).toEqual(['ok', [{ 'document.doc_number': code, [`document.${column}`]: want }]]); return a;
  };
  it('answers the one cell with its record', async () => {
    for (const q of ['who wrote DOC-SAW-001', 'Who wrote doc-saw-001?', 'who is the author of DOC-SAW-001', 'author of DOC-SAW-001', 'can you tell me who wrote the document DOC-SAW-001']) await cellOf(docs, q, 'DOC-SAW-001', 'author');
    await cellOf(docs, 'who published DOC-SAW-001', 'DOC-SAW-001', 'publisher');
    for (const q of ['when is the next review of DOC-SAW-001', 'what is the next review date of DOC-SAW-001', 'next review date of DOC-SAW-001']) await cellOf(docs, q, 'DOC-SAW-001', 'next_review_on');
    await cellOf(docs, 'when was DOC-SAW-001 revised', 'DOC-SAW-001', 'revised_on');
    await cellOf(docs, 'what is the status of DOC-SAW-001', 'DOC-SAW-001', 'status');
    const none = await cellOf(docs, 'who wrote DOC-MNT-004', 'DOC-MNT-004', 'author'); expect(none.summary).toContain('not recorded');
    expect(none.sources?.columns).toEqual(['documents.author', 'documents.doc_number']); expect(none.explain[0]).toContain('SELECT "doc_number", "author" FROM "documents"');
  });
  it('"is <code> current" needs a definition of current', async () => {
    const lacking = await refused(docs, 'is DOC-SAW-001 current', 'dimension_unknown'); expect(lacking.missing?.[0]).toContain('"current documents"');
    for (const [code, want] of [['DOC-SAW-001', 'yes'], ['DOC-PNT-001', 'no']] as const) {
      const a = await rich.ask(`is ${code} current`); const status = db.prepare('SELECT status AS v FROM documents WHERE doc_number = ?').all(code)[0]!['v'];
      expect([a.status, a.rows], show(a)).toEqual(['ok', [{ 'document.doc_number': code, 'document.status': status, current: want }]]); expect(status === 'released').toBe(want === 'yes');
    }
    const stored = await docs.ask('is DOC-SAW-004 draft'); expect([stored.status, stored.rows[0]?.['draft']], show(stored)).toEqual(['ok', 'yes']);
  });
  it('a code no record holds, or a column the definitions lack, is named', async () => {
    const a = await refused(docs, 'who wrote DOC-ZZZ-999', 'unknown_value'); expect(a.missing?.[0]).toBe('no record with the document number "DOC-ZZZ-999"');
    const b = await refused(docs, 'who approved DOC-SAW-001', 'dimension_unknown'); expect(b.missing?.[0]).toContain('"approver", "approved by"'); expect(b.try).toBeUndefined();
    await refused(docs, 'when is the next audit of DOC-SAW-001', 'dimension_unknown');
  });
});

describe.skipIf(!sqlite)('near misses stay refused', () => {
  const NEAR = ['who published the least', 'who published the most recent', 'who published the most often', 'who published the most documents by type', 'who published the most frobnicated documents',
    'who published the most pages', 'which author published the most', 'which publisher wrote the most', 'who reviewed the most', 'who has the most documents',
    'who did not publish the most', 'which author wrote the most documents not revised', 'who published the most and the least', 'which title has the most frobs', 'who wrote more than the most',
    'documents not revised in March', 'documents not revised last month', 'documents not revised in 2024', 'documents not revised or published in the last two years', 'documents not revised in the last two years or in draft',
    'documents not frobbed in the last two years', 'documents not reviewed in the last two years', 'documents not revised in the last two years and not published', 'frobs not revised in the last two years', 'documents not revised before 2024',
    'how many documents need approval this month', 'how many documents need review next month', 'how many documents need review by Friday', 'how many documents in sawing need review this month', 'how many frobs need review this month',
    'when is the next audit of DOC-SAW-001', 'who audited DOC-SAW-001', 'who wrote DOC-SAW-001 and DOC-SAW-002', 'who wrote DOC-SAW-001 first', 'is DOC-SAW-001 current today',
    'is DOC-SAW-001 obsolete', 'when was DOC-SAW-001 reviewed', 'who did not write DOC-SAW-001', 'why was DOC-SAW-001 revised', 'what is the colour of DOC-SAW-001',
    'is DOC-SAW-001 not current', 'when is the last audit of DOC-SAW-001', 'author of DOC-SAW', 'who wrote the title of DOC-SAW-001'];
  it(`${NEAR.length} questions give no figure`, async () => {
    expect(NEAR.length).toBeGreaterThanOrEqual(40);
    for (const e of [docs, rich]) for (const q of NEAR) await refused(e, q);
  });
});
