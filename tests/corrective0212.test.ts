// SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Spitfire-Commercial
// 0.2.12: "no." that means number; a code after a table's noun names that table's record; values that differ only by punctuation; "total" of a column; every choice
// has a question to ask; a definition is named by its words; "in the last N units" runs to today. Every figure is held against this test's own SQL. Invented records.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { loadSqlite, sqliteAvailable, SqliteSource } from '../src/sqlite.js';
import { OntologyEngine } from '../src/engine.js';
import { validateOntology } from '../src/ontology.js';
import { runEval, type GoldenCase } from '../src/eval.js';
import { MemorySource } from '../src/source.js';
import { unitsBefore } from '../src/time.js';
import type { Answer, Row } from '../src/types.js';

type Db = { exec(s: string): void; prepare(s: string): { all(...a: unknown[]): Array<Record<string, unknown>> }; close(): void };
const sqlite = await sqliteAvailable();
const NOW = new Date('2026-12-25T17:00:00Z');
type Cell = string | number | null;
const sqlText = (v: Cell): string => (v === null ? 'NULL' : typeof v === 'number' ? String(v) : `'${v.replace(/'/g, "''")}'`);
const show = (a: Answer): string => `${a.question} -> ${a.status}/${a.reason ?? ''} ${a.summary}`;
const dim = (entity: string, column: string, synonyms: string[], type = 'string'): Record<string, unknown> => ({ entity, column, type, synonyms, ...(type === 'string' ? { values: { sample: true } } : {}) });

const day = (i: number): string => new Date(Date.UTC(2021, 0, 1) + ((i * 137) % 2300) * 86_400_000).toISOString().slice(0, 10);
const TYPES = ['Process', 'Procedure', 'Form', 'Procedure', 'Process', 'Policy'];
const STATUS = ['Approved', 'Not Approved', 'Current', 'Draft', 'Unapproved', 'Published', null];
const PEOPLE = ['Ana', 'Bo', 'Cy', 'Dee', null];
const DOCS: Row[] = Array.from({ length: 90 }, (_, n) => { const i = n + 1; return { id: i, doc_no: `QA-${i}`, title: i === 3 ? 'QA-200' : `Sheet ${i}`, doc_type: TYPES[i % 6]!, status: STATUS[i % 7]!, author: PEOPLE[i % 5]!, publisher: PEOPLE[(i * 3) % 5]!,
  revised_date: i % 11 === 0 ? null : i % 13 === 0 ? 'TBD' : day(i), published_date: day(i + 7), next_review_date: i % 4 === 0 ? `2026-12-${String(1 + (i % 28)).padStart(2, '0')}` : day(i + 40), replaces: i === 5 ? 'QA-300' : i === 9 ? 'QA-8' : null, parent: i === 6 ? 'QA-400' : null }; });
const FORMS: Row[] = Array.from({ length: 30 }, (_, n) => { const i = n + 1; return { id: i, form_no: `AB-${i}`, title: `Form sheet ${i}`, status: STATUS[(i * 2) % 7]!, author: PEOPLE[(i * 2) % 5]!, revised_on: day(i * 3), replaces: i === 2 ? 'AB-28' : i === 4 ? 'AB-90' : null }; });
const PAIRS: Array<[string, string]> = [['A-5', 'A5'], ['B-10', 'B10'], ['C 7', 'C7'], ['D.8', 'D8'], ['E/9', 'E9'], ['F-1', 'F 1'], ['G_2', 'G-2'], ['H-007', 'H-7'], ['J.3', 'J-3'], ['K/4', 'K-4']];
const JOBS: Row[] = Array.from({ length: 140 }, (_, n) => { const i = n + 1; return { id: i, job_no: `J-${i}`, code: ['A-5', 'A5', 'B-10', 'B10'][i % 4]!, grade: ['5', '7', 'x1'][i % 3]!, offset_mm: ((i * 7) % 23) - 11, customer: i % 6 === 0 ? null : ['Acme', 'Borel'][i % 2]!, status: i % 3 ? 'open' : 'held' }; });
const TABLES: Record<string, Row[]> = { documents: DOCS, forms: FORMS, jobs: JOBS };

const definitions = (more: Record<string, unknown> = {}): unknown => ({ version: 1, name: 'corrective-0212',
  entities: { document: { table: 'documents', primaryKey: 'id', synonyms: ['document', 'documents'] }, form: { table: 'forms', primaryKey: 'id', synonyms: ['form', 'forms'] }, job: { table: 'jobs', primaryKey: 'id', synonyms: ['job', 'jobs'] } },
  dimensions: { 'document.doc_no': dim('document', 'doc_no', ['document number', 'code']), 'document.title': dim('document', 'title', ['title']), 'document.doc_type': dim('document', 'doc_type', ['type']), 'document.status': dim('document', 'status', ['status']),
    'document.author': dim('document', 'author', ['author']), 'document.publisher': dim('document', 'publisher', ['publisher']), 'document.revised_date': dim('document', 'revised_date', ['revised date'], 'date'), 'document.published_date': dim('document', 'published_date', ['published date'], 'date'),
    'document.next_review_date': dim('document', 'next_review_date', ['next review date'], 'date'), 'document.replaces': dim('document', 'replaces', ['replaces']), 'document.parent': dim('document', 'parent', ['parent']),
    'form.form_no': dim('form', 'form_no', ['form number']), 'form.title': dim('form', 'title', ['title']), 'form.status': dim('form', 'status', ['status']), 'form.author': dim('form', 'author', ['author']), 'form.revised_on': dim('form', 'revised_on', ['revised date'], 'date'), 'form.replaces': dim('form', 'replaces', ['replaces']),
    'job.job_no': dim('job', 'job_no', ['job number']), 'job.code': dim('job', 'code', ['code']), 'job.grade': dim('job', 'grade', ['grade']), 'job.offset_mm': dim('job', 'offset_mm', ['offset', 'offset mm'], 'number'), 'job.customer': dim('job', 'customer', ['customer']), 'job.status': dim('job', 'status', ['status']) },
  metrics: { document_count: { base: 'document', agg: 'count', synonyms: ['documents', 'number of documents'], time: 'document.published_date', timeCandidates: ['document.published_date', 'document.revised_date'] },
    process_count: { base: 'document', agg: 'count', label: 'number of process documents', synonyms: ['processes', 'process documents'], where: [{ dimension: 'document.doc_type', op: 'eq', value: 'Process' }] },
    procedure_count: { base: 'document', agg: 'count', label: 'number of procedure documents', synonyms: ['procedures', 'procedure documents'], where: [{ dimension: 'document.doc_type', op: 'eq', value: 'Procedure' }] },
    conversion_published_count: { base: 'document', agg: 'count', label: 'published documents', synonyms: ['published documents', 'published'], where: [{ dimension: 'document.status', op: 'eq', value: 'Published' }] },
    form_count: { base: 'form', agg: 'count', synonyms: ['forms'], time: 'form.revised_on' }, job_count: { base: 'job', agg: 'count', synonyms: ['jobs'] }, ...more } });

let dir = ''; let db: Db; let e: OntologyEngine; let summed: OntologyEngine; const sources: SqliteSource[] = [];
const create = (file: string, tables: Record<string, Row[]>): Db => {
  const { DatabaseSync } = DB!; const d = new DatabaseSync(file);
  for (const [t, rows] of Object.entries(tables)) { const cols = Object.keys(rows[0]!); d.exec(`CREATE TABLE ${t} (${cols.map((c) => `"${c}" ${typeof rows[0]![c] === 'number' ? 'INTEGER' : 'TEXT'}`).join(', ')}); INSERT INTO ${t} VALUES ${rows.map((r) => `(${cols.map((c) => sqlText(r[c] as Cell)).join(',')})`).join(',')};`); }
  return d;
};
let DB: { DatabaseSync: new (p: string) => Db } | undefined;
const engine = async (file: string, ont: unknown): Promise<OntologyEngine> => { const s = await SqliteSource.open(file); sources.push(s); return new OntologyEngine({ ontology: validateOntology(ont), source: s, now: NOW, timezone: 'UTC' }); };
beforeAll(async () => {
  if (!sqlite) return;
  DB = (await loadSqlite()) as unknown as { DatabaseSync: new (p: string) => Db };
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ont-0212-')); const file = path.join(dir, 'f.db'); db = create(file, TABLES);
  e = await engine(file, definitions()); summed = await engine(file, definitions({ figure_a: { base: 'job', agg: 'sum', expr: 'job.offset_mm', synonyms: ['added up'] } }));
});
afterAll(() => { for (const s of sources) s.close(); db?.close(); if (dir) fs.rmSync(dir, { recursive: true, force: true }); });

const n = (table: string, where: string): number => Number(db.prepare(`SELECT count(*) AS n FROM ${table} WHERE ${where}`).all()[0]!['n']);
const value = (a: Answer): unknown => Object.values(a.rows[0] ?? {}).at(-1);
const figure = async (q: string, want: number, eng = e, choices?: Record<string, string>): Promise<Answer> => { const a = await eng.ask(q, choices ? { choices } : {}); expect([a.status, value(a)], show(a)).toEqual(['ok', want]); return a; };
const none = async (q: string, says?: string, eng = e): Promise<Answer> => { const a = await eng.ask(q); expect(a.status, show(a)).not.toBe('ok'); expect(a.rows, show(a)).toEqual([]); if (says) expect(a.summary, show(a)).toContain(says); return a; };

describe.skipIf(!sqlite)('"no." that means number', () => {
  it('after a noun or a column word and before a code it is dropped, never read as "not"', async () => {
    const one = n('forms', "form_no='AB-1'"); expect(one).toBe(1);
    for (const q of ['how many forms no. AB-1', 'how many forms No. AB-1', 'how many forms no AB-1', 'forms with form no AB-1', 'how many forms nr AB-1', 'how many forms nr. AB-1', 'how many forms #AB-1', 'how many forms # AB-1']) {
      const a = await figure(q, one); expect(a.question, show(a)).toBe(q); expect(a.interpretation[0], show(a)).toContain('read as a number');
    }
    for (const word of ['no', 'no.', 'nr.', '#']) await figure(`is form ${word} AB-1 current`, n('forms', "form_no='AB-1' AND status='Current'"));
    await figure('who wrote form no. AB-4', 0).catch(() => undefined);
    const who = await e.ask('who wrote form no. AB-4'); expect([who.status, who.rows[0]?.['form.author']], show(who)).toEqual(['ok', FORMS[3]!['author']]);
  });
  it('"no" before a column name is still the empty rows; "not" is still not', async () => {
    await figure('jobs with no customer', n('jobs', 'customer IS NULL'));
    await figure('how many jobs with grade not 5', n('jobs', "grade IS NULL OR grade<>'5'"));
  });
  it('after a column whose values hold the number both readings are asked, and each gives its own figure', async () => {
    const a = await none('how many jobs with grade no 5'); expect(a.clarifications![0]!.interpretations.map((i) => i.id), show(a)).toEqual(['number', 'negation']);
    const [number, negation] = a.clarifications![0]!.interpretations; const five = n('jobs', "grade='5'"); const rest = n('jobs', "grade IS NULL OR grade<>'5'");
    for (const [i, want] of [[number!, five], [negation!, rest]] as const) { await figure(i.ask!, want); await figure('how many jobs with grade no 5', want, e, { 'no 5': i.id }); }
  });
  it('a bare number straight after a noun gives no figure, neither the "not" one nor another column\'s', async () => {
    for (const q of ['how many jobs no 5', 'how many jobs no. 7', 'how many jobs nr 5', 'how many jobs #5']) await none(q);
  });
});

describe.skipIf(!sqlite)('a code after a noun names that table\'s record', () => {
  const ELSEWHERE: Array<[string, string]> = [['QA-300', 'replaces'], ['QA-200', 'title'], ['QA-400', 'parent']];
  it('a code that only stands in another column is refused, with where it stands', async () => {
    let asked = 0;
    for (const [code, column] of ELSEWHERE) for (const q of [`is document ${code} current`, `is the document ${code} approved`, `how many documents ${code}`, `how many current document ${code}`, `how many document ${code} published documents`, `is ${code} current`, `is ${code.toLowerCase()} approved`, `how many approved documents ${code}`, `documents ${code}`]) {
      const a = await e.ask(q); asked++; expect([a.status === 'ok', a.rows], show(a)).toEqual([false, []]);
      if (/ document(?:s)? /i.test(q) && /^(?:is (?:the )?document|how many documents|documents) /.test(q)) expect(a.summary, show(a)).toContain(`it stands in the column ${column} of 1 document`);
    }
    expect(asked).toBe(27);
    const a = await e.ask('is document QA-300 current'); expect(a.summary).toContain('"QA-300" is no document\'s own document number');
  });
  it('the rows said to hold the code are those that hold it as written', async () => {
    await none('how many jobs A-5', `it stands in the column code of ${n('jobs', "code='A-5'")} jobs`);
  });
  it('the column named in words is the person\'s own reading; a record that is there is read', async () => {
    await figure('which documents replace QA-300', n('documents', "replaces='QA-300'"));
    await figure('documents with replaces QA-300', n('documents', "replaces='QA-300'"));
    await figure('how many documents QA-1', n('documents', "doc_no='QA-1'"));
    await figure('is document QA-2 current', n('documents', "doc_no='QA-2' AND status='Current'"));
    const a = await e.ask('how many documents QA-300'); expect(a.try?.map((t) => t.question), show(a)).toEqual(['which documents replace QA-300']);
    await figure(a.try![0]!.question, n('documents', "replaces='QA-300'"));
  });
});

describe.skipIf(!sqlite)('two stored values that differ only in punctuation are two values', () => {
  it('a value written as stored is read alone; another spelling of both is asked (10 pairs)', async () => {
    const rows: Row[] = PAIRS.flatMap(([a, b]) => [{ code: a }, { code: a }, { code: a }, { code: b }]).map((r, i) => ({ id: i + 1, ...r }));
    const file = path.join(dir, 'pairs.db'); const d = create(file, { parts: rows });
    const eng = await engine(file, { version: 1, name: 'pairs', entities: { part: { table: 'parts', primaryKey: 'id', synonyms: ['part', 'parts'] } }, dimensions: { 'part.code': dim('part', 'code', ['code']) }, metrics: { part_count: { base: 'part', agg: 'count', synonyms: ['parts'] } } });
    let read = 0;
    for (const [a, b] of PAIRS) for (const [v, want] of [[a, 3], [b, 1]] as const) {
      const got = await eng.ask(`how many parts with code ${v}`);
      // (a spelling that the word readers cannot take apart is asked or refused, never counted with the other one)
      if (got.status === 'ok') { expect(value(got), show(got)).toBe(want); expect(got.summary, show(got)).toContain(`"${v}"`); read++; }
    }
    expect(read).toBeGreaterThanOrEqual(16);
    const asked = await eng.ask('how many parts with code G/2'); expect([asked.status, asked.clarifications?.[0]?.interpretations.map((i) => i.id).sort()], show(asked)).toEqual(['ambiguous', ['part.code=G-2', 'part.code=G_2']]);
    // (a leading zero is no punctuation: "H-007" is another value, not a spelling of "H-7")
    await figure('how many parts with code H_7', 1, eng);
    const two = await eng.ask('how many parts with code A_5'); expect([two.status, two.clarifications?.[0]?.interpretations.map((i) => i.id)], show(two)).toEqual(['ambiguous', ['part.code=A-5', 'part.code=A5']]);
    d.close();
  });
});

describe.skipIf(!sqlite)('"total <number column>" is never a number of rows', () => {
  const questions = ['total offset of jobs with offset under 5', 'total offset mm of open jobs', 'what is the total offset of jobs', 'sum of offset of jobs', 'offset total of jobs', 'total of the offset for jobs with status held'];
  it('with no sum over the column it is refused, naming "total"', async () => {
    for (const q of questions) await none(q, '"total"');
  });
  it('with a sum of your own over it, that sum is given and named', async () => {
    const sum = (w: string): number => Number(db.prepare(`SELECT sum(offset_mm) AS n FROM jobs WHERE ${w}`).all()[0]!['n']);
    for (const [q, w] of [[questions[0]!, 'offset_mm<5'], [questions[1]!, "status='open'"], [questions[2]!, '1'], [questions[3]!, '1']] as const) { const a = await figure(q, sum(w), summed); expect(a.summary, show(a)).toContain('is the sum of offset_mm'); }
  });
  it('where the sum\'s own name ties with the count, it is asked, and no choice gives a number of rows', async () => {
    const eng = await engine(path.join(dir, 'f.db'), definitions({ offset_sum: { base: 'job', agg: 'sum', expr: 'job.offset_mm', synonyms: ['offset added up'] } }));
    const q = questions[0]!; const a = await none(q, undefined, eng); await figure(q, Number(db.prepare('SELECT sum(offset_mm) AS n FROM jobs WHERE offset_mm<5').all()[0]!['n']), eng, { [a.clarifications![0]!.mention]: 'offset_sum' });
    const b = await eng.ask(q, { choices: { [a.clarifications![0]!.mention]: 'job_count' } }); expect([b.status === 'ok', b.rows], show(b)).toEqual([false, []]);
  });
  it('a count of rows with a condition on such a column is still a count', async () => {
    await figure('how many jobs with total offset under 5', n('jobs', 'offset_mm<5')); await figure('total jobs', JOBS.length);
  });
});

describe.skipIf(!sqlite)('every choice has a question to ask', () => {
  it('asking it gives what choosing gives, never a symbol refusal and never the same choices (400 questions that end in choices)', async () => {
    const nouns = ['documents', 'forms', 'jobs']; const words = ['approved', 'not approved', 'published', 'current', 'draft', 'unapproved', 'need review this month', 'need review'];
    const conditions = ['', ' by Ana', ' with status not approved', ' with type Procedure', ' by publisher', ' last month', ' this year', ' in the last two years', ' QA-1', ' AB-28'];
    const questions = new Set<string>();
    for (const x of nouns) for (const w of words) for (const c of conditions) questions.add(w.startsWith('need') ? `how many ${x} ${w}${c}` : `how many ${w} ${x}${c}`);
    for (const code of ['AB-28', 'AB-2', 'QA-8', 'QA-9', 'A-5', 'A_5']) for (const q of ['how many forms CODE', 'how many documents with code CODE', 'who wrote CODE', 'how many documents CODE', 'forms with CODE', 'how many jobs CODE', 'status of CODE', 'who is the author of CODE']) questions.add(q.replace('CODE', code));
    for (const m of ['revised', 'published', 'reviewed']) for (const x of ['documents', 'forms']) for (const p of ['in the last two years', 'in the last 3 months', 'last month', 'this year', 'in 2024']) { questions.add(`how many ${x} ${m} ${p}`); questions.add(`how many ${x} not ${m} ${p}`); }
    for (const x of ['approved', 'unapproved', 'not approved', 'current', 'published']) for (let i = 1; i <= 8; i++) questions.add(`is QA-${i} ${x}`);
    for (const x of ['processes are not procedures', 'documents that are not procedures', 'jobs with grade no 5', 'jobs with grade no 7', 'documents with status approved', 'documents approved']) for (const lead of ['how many', 'number of', 'count of']) questions.add(`${lead} ${x}`);
    for (const lead of ['how many documents', 'number of documents', 'count of documents']) for (const p of ['last month', 'this year', 'last year', 'in 2024', 'in 2025', 'today', 'in the last two years', 'in the last 3 months', 'last quarter', 'in the last 6 weeks', 'in march', 'in q3']) {
      for (const c of ['', ' by Ana', ' by Bo', ' by Cy', ' by Dee', ' with status approved', ' with status draft', ' with status not approved', ' with type Procedure', ' with type Process', ' with type Form', ' with type Policy', ' per type', ' per status', ' without author', ' with status current', ' with no publisher', ' with status published']) questions.add(`${lead}${c} ${p}`);
    }
    let ended = 0; let choices = 0;
    const sig = (a: Answer): string => JSON.stringify([a.status, a.rows, a.clarifications?.map((c) => [c.mention, c.interpretations.map((i) => i.id)])]);
    for (const q of questions) {
      const a = await e.ask(q); if (a.status !== 'ambiguous') continue; ended++;
      for (const c of a.clarifications!) for (const i of c.interpretations) {
        choices++; expect(typeof i.ask === 'string' && i.ask.trim().length > 0, `${q} ${i.id}`).toBe(true); expect(i.ask!.toLowerCase(), q).not.toBe(q.toLowerCase());
        const b = await e.ask(i.ask!); expect(b.reason, `${q} :: ${i.ask} ${b.summary}`).not.toBe('symbol_not_read'); expect(sig(b), `${q} :: ${i.ask}`).not.toBe(sig(a));
        // (the verdict of a yes / no stands under the words asked, so only the values are compared)
        const chosen = await e.ask(q, { choices: { [c.mention]: i.id } }); if (b.status === 'ok' && chosen.status === 'ok') expect(b.rows.map((r) => Object.values(r).at(-1)), `${q} :: ${i.ask}`).toEqual(chosen.rows.map((r) => Object.values(r).at(-1)));
        if (i.ask!.includes(', reading "')) expect(sig(b), `${q} :: ${i.ask}`).toBe(sig(chosen));
      }
    }
    expect([ended >= 400, choices >= 800], `${questions.size} questions, ${ended} ended in choices, ${choices} choices`).toEqual([true, true]);
  }, 200_000);
  it('a reading that is not offered for the question is not taken from its words', async () => {
    for (const q of ['how many documents, reading "review" as next review date in 2026-12-01 to 2026-12-31', 'how many documents need review this month, reading "review" as something else']) await none(q);
  });
});

describe.skipIf(!sqlite)('a definition is named by its words, and a choice says what it counts', () => {
  it('the top place names the definition by its label', async () => {
    const a = await e.ask('who published the most'); expect(a.status, show(a)).toBe('ok');
    expect(a.summary).toContain('Counted with the definition "published documents"'); expect(a.summary).not.toContain('conversion_published_count'); expect(a.definitionsUsed[0]!.id).toBe('conversion_published_count');
  });
  it('a choice under "not" is labelled by what is counted', async () => {
    const a = await e.ask('how many processes are not procedures'); const i = a.clarifications![0]!.interpretations[0]!;
    expect(i.label, show(a)).toContain('number of process documents whose type is not Procedure');
    await figure(i.ask!, n('documents', "doc_type='Process'"));
  });
});

describe.skipIf(!sqlite)('"in the last N units" runs from the same day N units ago to today', () => {
  it('both dates are said; previous, prior and a word without a number are whole periods', async () => {
    const count = (from: string, to: string): number => n('forms', `revised_on >= '${from}' AND revised_on <= '${to}'`);
    for (const [words, from] of [['in the last two years', '2024-12-25'], ['in the past 24 months', '2024-12-25'], ['within the last 8 quarters', '2024-12-25'], ['during the last 104 weeks', '2024-12-27'], ['over the last 1 year', '2025-12-25']] as const) {
      const a = await figure(`how many forms ${words}`, count(from, '2026-12-25')); expect(a.interpretedTime, show(a)).toMatchObject({ from, to: '2026-12-25' }); expect(a.interpretedTime!.label).toContain('today included'); expect(a.summary).toContain('(today included)'); expect(a.summary).not.toMatch(/calendar_|rolling_/);
    }
    for (const [words, from, to] of [['in the previous two years', '2024-01-01', '2025-12-31'], ['in the prior 2 years', '2024-01-01', '2025-12-31'], ['last year', '2025-01-01', '2025-12-31'], ['in the last month', '2026-11-01', '2026-11-30'], ['in the last two calendar years', '2024-01-01', '2025-12-31']] as const) {
      const a = await figure(`how many forms ${words}`, count(from, to)); expect(a.summary).not.toMatch(/calendar_/);
    }
  });
  it('a day a month does not have is the last day of that month; a leap day and a year end', () => {
    expect([unitsBefore('2026-03-31', 'month', 1), unitsBefore('2024-02-29', 'year', 1), unitsBefore('2028-02-29', 'year', 4), unitsBefore('2026-05-31', 'quarter', 1), unitsBefore('2026-01-05', 'week', 2), unitsBefore('2026-01-31', 'month', 2)])
      .toEqual(['2026-02-28', '2023-02-28', '2024-02-29', '2026-02-28', '2025-12-22', '2025-11-30']);
  });
  it('the negated form is the complement over the rows with a readable date (200 sets of dates)', async () => {
    const NOWS = ['2026-12-25', '2026-03-31', '2024-02-29', '2025-02-28', '2025-12-31', '2026-01-01', '2026-05-31', '2028-02-29']; const UNITS = ['week', 'month', 'quarter', 'year'] as const;
    let seed = 7; const rnd = (k: number): number => { seed = (seed * 48271) % 2147483647; return seed % k; };
    const shift = (d: string, k: number): string => new Date(Date.parse(`${d}T00:00:00Z`) + k * 86_400_000).toISOString().slice(0, 10);
    let sets = 0; let later = 0;
    for (let s = 0; s < 200; s++) {
      const today = NOWS[s % NOWS.length]!; const unit = UNITS[rnd(4)]!; const count = 1 + rnd(5); const from = unitsBefore(today, unit, count);
      const dates: Array<string | null> = [from, shift(from, -1), shift(from, 1), today, shift(today, -1), ...(s % 3 ? [shift(today, 1 + rnd(400))] : []), ...(s % 4 ? [null] : []), ...(s % 5 ? [] : ['TBD', ' '])];
      for (let k = rnd(20); k > 0; k--) dates.push(shift(today, -rnd(2500)));
      const eng = new OntologyEngine({ ontology: validateOntology({ version: 1, name: 'sets', entities: { document: { table: 'docs', primaryKey: 'id', synonyms: ['document', 'documents'] } },
        dimensions: { 'document.revised_on': dim('document', 'revised_on', ['revised date'], 'date') }, metrics: { document_count: { base: 'document', agg: 'count', synonyms: ['documents'], time: 'document.revised_on' } } }),
        source: new MemorySource({ docs: dates.map((d, i) => ({ id: i + 1, revised_on: d })) }), now: new Date(`${today}T12:00:00Z`), timezone: 'UTC' });
      const words = `in the last ${count} ${unit}s`; const readable = dates.filter((d): d is string => !!d && /^\d{4}-\d{2}-\d{2}$/.test(d));
      const inside = readable.filter((d) => d >= from && d <= today).length;
      const yes = await eng.ask(`how many documents revised ${words}`); expect([yes.status, value(yes)], `${today} ${show(yes)}`).toEqual(['ok', inside]);
      let no = await eng.ask(`how many documents not revised ${words}`);
      if (no.status === 'ambiguous') no = await eng.ask(no.clarifications![0]!.interpretations[1]!.ask!);
      expect([no.status, value(no)], `${today} from ${from} ${show(no)} ${dates.join(' ')}`).toEqual(['ok', readable.length - inside]);
      if (readable.some((d) => d > today)) { later++; expect(no.summary).toContain('after today'); }
      if (dates.includes('TBD')) expect(no.summary).toContain('cannot be read as a date');
      sets++;
    }
    expect([sets, later > 50]).toEqual([200, true]);
  }, 200_000);
  it('the question about rows with no date counts the unreadable ones too and names no table', async () => {
    const a = await none('how many documents not revised in the last two years'); const q = a.clarifications![0]!.question;
    expect(q).toContain(`${n('documents', 'revised_date IS NULL')} rows counted here have no revised date.`);
    expect(q).toContain(`${n('documents', "revised_date='TBD'")} rows hold a revised date that cannot be read as a date: they are not counted in either choice.`);
    expect(a.summary).not.toContain('documents.revised_date');
  });
});

describe.skipIf(!sqlite)('the smaller points', () => {
  it('one word with its negation as a prefix is asked in a yes / no, as "not approved" is', async () => {
    for (const [word, i] of [['unapproved', 4], ['unapproved', 1], ['unapproved', 3]] as const) {
      const a = await none(`is QA-${i} ${word}`); expect(a.clarifications![0]!.interpretations.map((x) => x.id), show(a)).toEqual(['document.status=Unapproved', 'not:document.status=Approved']);
    }
    await figure('how many unapproved documents', n('documents', "status='Unapproved'"));
  });
  it('a choice that was never offered is reported, and the answer is unchanged', async () => {
    const plain = await e.ask('who wrote form AB-7'); const forced = await e.ask('who wrote form AB-7', { choices: { 'AB-7': 'document' } });
    expect([forced.status, forced.rows, forced.summary]).toEqual([plain.status, plain.rows, plain.summary]);
    expect(forced.choicesNotApplied).toEqual(['The choice "AB-7=document" was not applied: this question offered no such choice. The answer is the one without it.']);
    expect(plain.choicesNotApplied).toBeUndefined();
    const a = await e.ask('how many documents need review this month'); const used = await e.ask('how many documents need review this month', { choices: { review: a.clarifications![0]!.interpretations[0]!.id } });
    expect([used.status, used.choicesNotApplied], show(used)).toEqual(['ok', undefined]);
  });
  it('an offered stored value with a space around it is offered without it, and accepted', async () => {
    const eng = new OntologyEngine({ ontology: validateOntology({ version: 1, name: 'space', entities: { document: { table: 'docs', primaryKey: 'id', synonyms: ['document', 'documents'] } },
      dimensions: { 'document.code': dim('document', 'code', ['code']), 'document.status': dim('document', 'status', ['status']) }, metrics: { document_count: { base: 'document', agg: 'count', synonyms: ['documents'] } } }),
      source: new MemorySource({ docs: [{ id: 1, code: 'AB-1', status: 'Approved' }, { id: 2, code: 'AB-2', status: ' Not Approved ' }] }), now: NOW, timezone: 'UTC' });
    const a = await eng.ask('is AB-2 not approved'); const first = a.clarifications![0]!.interpretations[0]!;
    expect(first.ask).toBe('is the status of document AB-2 the stored value "Not Approved"');
    const b = await eng.ask(first.ask!); expect([b.status, value(b)], show(b)).toEqual(['ok', 'yes']);
  });
  it('a column of a linked table whose name holds a space is quoted through a join', async () => {
    const file = path.join(dir, 'space.db'); const d = create(file, { places: [{ 'place id': 1, 'region name': 'north' }, { 'place id': 2, 'region name': 'south' }], items: [{ id: 1, place: 1 }, { id: 2, place: 1 }, { id: 3, place: 2 }] });
    const eng = await engine(file, { version: 1, name: 'sp', entities: { item: { table: 'items', primaryKey: 'id', synonyms: ['item', 'items'] }, place: { table: 'places', primaryKey: 'place id', synonyms: ['place', 'places'] } },
      joins: { item_place: { from: 'item', to: 'place', on: [{ left: 'place', right: 'place id' }], cardinality: 'many_to_one' } },
      dimensions: { 'place.region': dim('place', 'region name', ['region']) }, metrics: { item_count: { base: 'item', agg: 'count', synonyms: ['items'] } } });
    const a = await eng.ask('how many items per region'); expect([a.status, a.rows.map((r) => [r['place.region'], r['item_count']])], show(a)).toEqual(['ok', [['north', 2], ['south', 1]]]);
    await figure('how many items in north', 2, eng); d.close();
  });
  it('an unknown operator in a definition\'s condition is refused when the file is read, by name', () => {
    expect(() => validateOntology(definitions({ bad: { base: 'job', agg: 'count', synonyms: ['bad jobs'], where: [{ dimension: 'job.status', op: 'ne', value: 'held' }] } }))).toThrow(/unknown filter operator "ne"/);
  });
  it('a golden case with nothing to expect is its own error line', async () => {
    const r = await runEval(e, [{ question: 'how many jobs' } as unknown as GoldenCase, { question: 'how many jobs', expect: { status: 'ok', value: JOBS.length } }]);
    expect([r.cases, r.results.map((x) => x.pass)]).toEqual([2, [false, true]]); expect(r.results[0]!.why).toContain('malformed golden case');
  });
});
