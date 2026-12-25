// SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Spitfire-Commercial
// 0.2.8: a refusal as fields (words, known, try), `not_a_count`, readings for an ambiguous date, and newest / oldest / top N.
// A small invented recipe book in SQLite, made here.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { loadSqlite, sqliteAvailable, SqliteSource } from '../src/sqlite.js';
import { OntologyEngine } from '../src/engine.js';
import { sourcesMatchGuard } from '../src/eval.js';
import { validateOntology } from '../src/ontology.js';
import { replay } from '../src/replay.js';
import type { Answer, DataSource, FetchOptions, Ontology } from '../src/types.js';

type Db = { exec(s: string): void; close(): void };
const sqlite = await sqliteAvailable();
const NOW = new Date('2026-03-18T12:00:00Z');   // a Wednesday: "last week" is 2026-03-09..2026-03-15
let dir: string; let source: SqliteSource; let dbFile: string;

beforeAll(async () => {
  if (!sqlite) return;
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ont-028-'));
  const file = path.join(dir, 'recipes.db'); dbFile = file;
  const { DatabaseSync } = (await loadSqlite()) as unknown as { DatabaseSync: new (p: string) => Db };
  const db = new DatabaseSync(file);
  db.exec(`CREATE TABLE recipes (recipe_id INTEGER PRIMARY KEY, recipe_code TEXT, title TEXT, course TEXT, author TEXT, added_on TEXT, tested_on TEXT, servings INTEGER, is_vegan INTEGER);
CREATE TABLE suppliers (supplier_id INTEGER PRIMARY KEY, name TEXT, town TEXT);
INSERT INTO recipes VALUES (1,'RC-001','Leek soup','soup','Mara','2026-01-05','2026-03-10',4,1),(2,'RC-002','Rye bread','bread','Ilan','2026-02-11',NULL,8,1),
 (3,'RC-003','Plum cake','cake','Mara','2026-03-10','2026-03-12',12,0),(4,'RC-004','Onion soup','soup','Noor','2026-03-11',NULL,6,0),
 (5,'RC-005','Seed loaf','bread','Noor',NULL,'2026-02-20',8,1),(6,'RC-006','Fig tart','cake','Ilan','2025-11-30',NULL,10,0);
INSERT INTO suppliers VALUES (1,'North Mill','Aber'),(2,'Green Yard','Brill');`);
  db.close();
  source = await SqliteSource.open(file);
});
afterAll(() => { if (dir) fs.rmSync(dir, { recursive: true, force: true }); });

/** `dates`: how many date columns the recipes declare; `called`: the definitions call the added date "date" */
function book(o: { dates?: 1 | 2; called?: boolean } = {}): Ontology {
  const two = (o.dates ?? 2) === 2;
  return validateOntology({
    version: 1, name: 'recipe-book',
    entities: { recipe: { table: 'recipes', primaryKey: 'recipe_id', synonyms: ['recipe', 'recipes', 'dish', 'dishes'] }, supplier: { table: 'suppliers', primaryKey: 'supplier_id', synonyms: ['supplier', 'suppliers'] } },
    dimensions: {
      'recipe.title': { entity: 'recipe', column: 'title', type: 'string', synonyms: ['title'] },
      'recipe.recipe_code': { entity: 'recipe', column: 'recipe_code', type: 'string', synonyms: ['recipe code'] },
      'recipe.course': { entity: 'recipe', column: 'course', type: 'string', synonyms: ['course'], values: { canonical: { soup: ['soup'], bread: ['bread'], cake: ['cake'] } } },
      'recipe.author': { entity: 'recipe', column: 'author', type: 'string', synonyms: ['author'], values: { sample: true } },
      'recipe.added_on': { entity: 'recipe', column: 'added_on', type: 'date', synonyms: ['added date'] },
      ...(o.called ? { 'recipe.added_day': { entity: 'recipe', column: 'added_on', type: 'string', synonyms: ['date'] } } : {}),
      ...(two ? { 'recipe.tested_on': { entity: 'recipe', column: 'tested_on', type: 'date', synonyms: ['tested date'] } } : {}),
      'recipe.servings': { entity: 'recipe', column: 'servings', type: 'number', synonyms: ['servings'] },
      'recipe.is_vegan': { entity: 'recipe', column: 'is_vegan', type: 'number', synonyms: ['vegan flag'] },
      'supplier.name': { entity: 'supplier', column: 'name', type: 'string', synonyms: ['supplier name'] },
      'supplier.town': { entity: 'supplier', column: 'town', type: 'string', synonyms: ['town'] },
    },
    metrics: {
      recipe_count: { base: 'recipe', agg: 'count', synonyms: ['recipes', 'recipe count'], time: 'recipe.added_on', ...(two ? { timeCandidates: ['recipe.added_on', 'recipe.tested_on'] } : {}) },
      vegan_count: { base: 'recipe', agg: 'count', synonyms: ['vegan recipes', 'recipes ready for tasting'], where: [{ dimension: 'recipe.is_vegan', op: 'eq', value: 1 }], time: 'recipe.added_on' },
      supplier_count: { base: 'supplier', agg: 'count', synonyms: ['suppliers'] },
    },
    governance: { excludeTerms: ['price'] },
  }) as Ontology;
}
const engine = (ont: Ontology = book()): OntologyEngine => new OntologyEngine({ ontology: ont, source, now: NOW, timezone: 'UTC' });
const noFigure = (a: Answer): void => { expect(a.status).not.toBe('ok'); expect(a.rows).toEqual([]); };
const last = (a: Answer): unknown => a.rows[0]?.[a.columns[a.columns.length - 1]!.name];
const titles = (a: Answer): unknown[] => a.rows.map((r) => r['recipe.title']);
/** every suggestion, asked on the same engine, is answered */
async function allAnswered(e: OntologyEngine, a: Answer): Promise<void> {
  for (const t of a.try ?? []) { expect(t.differentQuestion).toBe(true); const got = await e.ask(t.question); expect(got.status, t.question).toBe('ok'); expect(got.partial).toBeUndefined(); }
}

describe.runIf(sqlite)('A: a refusal as fields', () => {
  it('words: unknown, as typed, lower-cased; known; the summary holds no list', async () => {
    const e = engine(); const a = await e.ask('How many Frobnicated recipes'); noFigure(a);
    expect(a.words).toEqual({ unknown: ['frobnicated'], unsupported: [], ambiguous: [] });
    expect(a.known!.metrics).toEqual(['recipes', 'vegan recipes', 'suppliers']); expect(a.known!.definitions).toContain('author');
    expect(a.summary).not.toMatch(/Definitions on|Known metrics/); expect(a.interpretation.join(' ')).toContain('Definitions on recipe');
  });
  it('no metric: the list is in `interpretation`, not in `summary`', async () => {
    const a = await engine().ask('how many gadgets'); noFigure(a); expect(a.reason).toBe('no_metric');
    expect(a.summary).not.toContain('Known metrics'); expect(a.interpretation[0]).toContain('Known metrics'); expect(a.words!.unknown).toEqual(['gadgets']);
  });
  it('words: unsupported (an operator, an excluded term, a period with nothing to date it) and ambiguous (in order)', async () => {
    const e = engine();
    expect((await e.ask('average servings frobnicator')).words).toMatchObject({ unknown: ['frobnicator'], unsupported: ['average', 'servings'] });
    const x = await e.ask('how many price'); expect(x.status).toBe('refused'); expect(x.words!.unsupported).toEqual(['price']); expect(x.try).toBeUndefined();
    const s = await e.ask('how many suppliers last week'); expect(s.reason).toBe('no_time_dimension'); expect(s.words!.unsupported).toEqual(['last', 'week']);
    const d = await e.ask('how many recipes last week'); expect(d.status).toBe('ambiguous'); expect(d.words!.ambiguous).toEqual(['last', 'week']); expect(d.try).toBeUndefined();
  });
  it('readings that can only be refused: the other words are named too', async () => {
    const a = await engine().ask('how many recipes need tasting this month'); noFigure(a); expect(a.reason).toBe('ambiguous_value');
    expect(a.words).toEqual({ unknown: ['need'], unsupported: ['tasting'], ambiguous: ['this', 'month'] });
  });
  it('`try` checks are not audited, are not part of the answer\'s sources, and at most three', async () => {
    const e = engine(); await e.ask('how many recipes'); const lines = e.audit.length; const before = e.guarded.log.length;
    const a = await e.ask('how many frobnicated recipes'); expect(e.audit.length).toBe(lines + 1); expect(a.try!.length).toBeGreaterThan(0); expect(a.try!.length).toBeLessThanOrEqual(3);
    expect(sourcesMatchGuard(a, e.guarded.log.slice(before))).toEqual({ pass: true });
    expect(e.guarded.log.slice(before).some((l) => l.purpose === 'check')).toBe(true);
    await allAnswered(e, a);
  });
  it('a word that is only part of a count\'s phrase offers that count by its whole phrase', async () => {
    const e = engine(); const a = await e.ask('what is ready'); noFigure(a); expect(a.try!.map((t) => t.question)).toContain('how many recipes ready for tasting'); await allAnswered(e, a);
  });
});

describe.runIf(sqlite)('B: not_a_count', () => {
  const content = ['what heat for the rye starter', 'how do I knead dough', 'why does the crust split', 'can I freeze a custard', 'show me the gratin recipe',
    'open the gratin dish', 'which recipes mention saffron', 'recipes about fermentation', 'which dishes use cardamom pods', 'where is the sourdough starter'];
  const counting = ['how many recipes', 'how many frobnicated recipes', 'how many gadgets', 'count the gadgets', 'number of crimson dishes',
    'list frobnicated recipes', 'total gadgets', 'top gadgets', 'recipes per gadget', 'show me frobnicated recipes'];
  it('ten content questions: not_a_count, the unknown words, no list and no suggestion', async () => {
    const e = engine(); const got: string[] = [];
    for (const q of content) {
      const a = await e.ask(q); noFigure(a); got.push(`${q}: ${a.reason}`);
      if (a.reason !== 'not_a_count') continue;
      expect(a.words!.unknown.length, q).toBeGreaterThan(0); expect(a.known).toBeUndefined(); expect(a.try).toBeUndefined();
      expect(a.summary).toContain('text search'); expect([a.summary, ...a.interpretation].join(' ')).not.toMatch(/Definitions on|Known metrics/);
    }
    expect(got).toEqual(content.map((q) => `${q}: not_a_count`));
  });
  it('ten counting questions: none is taken for content', async () => {
    const e = engine(); for (const q of counting) expect((await e.ask(q)).reason, q).not.toBe('not_a_count');
  });
  it('a question that names a column, a value or a record code is not content', async () => {
    const e = engine();
    for (const q of ['frobnicated recipes by Mara', 'what is the servings of the gratin', 'what about RC-001', 'what happened last week']) expect((await e.ask(q)).reason, q).not.toBe('not_a_count');
  });
});

describe.runIf(sqlite)('C: an ambiguous date offers its readings', () => {
  it('two date columns: one choice per column, named as the definitions call it, with the reworded question; nothing picked', async () => {
    const e = engine(); const a = await e.ask('recipes changed last week'); noFigure(a); expect(a.status).toBe('ambiguous'); expect(a.reason).toBe('ambiguous_time');
    const i = a.clarifications![0]!.interpretations; expect(i.map((x) => x.id)).toEqual(['recipe.added_on', 'recipe.tested_on']);
    expect(i.map((x) => x.label.split(';')[0])).toEqual(['added date', 'tested date']); expect(i.map((x) => x.ask)).toEqual(['recipes added last week', 'recipes tested last week']);
    for (const [k, n] of [[0, 2], [1, 2]] as const) {
      const chosen = await e.ask('recipes changed last week', { choices: { time: i[k]!.id } }); expect(chosen.status).toBe('ok'); expect(last(chosen)).toBe(n);
      expect(chosen.interpretation.join(' ')).toContain('"changed" -> read as the');
      expect(last(await e.ask(i[k]!.ask!))).toBe(n);
    }
  });
  it('a negation, or a word nothing knows, still refuses with a date chosen', async () => {
    const e = engine(); const choices = { time: 'recipe.added_on' };
    for (const q of ['recipes not changed last week', 'recipes never updated last week', 'recipes frobnicated last week', 'recipes changed frobnicator last week']) noFigure(await e.ask(q, { choices }));
  });
  it('one date column: a period is answered; a change word is still not understood', async () => {
    const e = engine(book({ dates: 1 })); const a = await e.ask('how many recipes last week'); expect(a.status).toBe('ok'); expect(last(a)).toBe(2);
    const c = await e.ask('how many recipes changed last week'); noFigure(c); expect(c.words!.unknown).toEqual(['changed']);
    expect(c.try![0]).toEqual({ question: 'how many recipes last week', leftOut: ['changed'], differentQuestion: true }); await allAnswered(e, c);
  });
});

describe.runIf(sqlite)('D: newest, oldest, top N', () => {
  it('one date column: the rows, and the column is said', async () => {
    const e = engine(book({ dates: 1 }));
    const n = await e.ask('what is the newest recipe'); expect(n.status).toBe('ok'); expect(titles(n)).toEqual(['Onion soup']); expect(n.rows[0]!['recipe.added_on']).toBe('2026-03-11');
    expect(n.interpretation.join(' ')).toContain('ordered by added date (the one date column), latest first'); expect(n.summary).toContain('1 row(s) have no added date');
    expect(n.sources!.columns).toContain('recipes.added_on');
    expect(titles(await e.ask('oldest recipe'))).toEqual(['Fig tart']); expect(titles(await e.ask('Which recipe is the oldest?'))).toEqual(['Fig tart']);
    expect(titles(await e.ask('top 2 recipes by date'))).toEqual(['Onion soup', 'Plum cake']); expect(titles(await e.ask('2 newest recipes'))).toEqual(['Onion soup', 'Plum cake']);
    expect(titles(await e.ask('newest soup recipe'))).toEqual(['Onion soup']); expect(titles(await e.ask('newest recipe by author'))).toEqual([]);
  });
  it('the answer carries, as fields, the column ordered by and how many counted rows hold no value in it', async () => {
    const one = engine(book({ dates: 1 }));
    expect((await one.ask('newest recipe')).ordering).toEqual({ by: 'recipe.added_on', rowsWithoutValue: 1, rowsTotal: 6 });
    expect((await one.ask('top 2 recipes by servings')).ordering).toEqual({ by: 'recipe.servings', rowsWithoutValue: 0, rowsTotal: 6 });
    expect((await engine().ask('oldest recipe by tested date')).ordering).toEqual({ by: 'recipe.tested_on', rowsWithoutValue: 3, rowsTotal: 6 });
    const none = await engine().ask('newest Ilan recipe by tested date'); expect(none.ordering).toEqual({ by: 'recipe.tested_on', rowsWithoutValue: 2, rowsTotal: 2 });
    expect((await one.ask('how many recipes')).ordering).toBeUndefined(); expect((await engine().ask('newest recipe')).ordering).toBeUndefined();
  });
  it('the query an answer shows is one `run` takes', async () => {
    const e = engine(book({ dates: 1 })); const a = await e.ask('newest recipe'); expect((await e.run(a.semanticQuery!)).status).toBe('ok');
  });
  it('two date columns: the column the definitions call "date" is used; else the person chooses', async () => {
    const called = await engine(book({ called: true })).ask('newest recipe'); expect(titles(called)).toEqual(['Onion soup']); expect(called.interpretation.join(' ')).toContain('the column the definitions call "date"');
    const e = engine(); const a = await e.ask('newest recipe'); noFigure(a); expect(a.status).toBe('ambiguous'); expect(a.words!.ambiguous).toEqual(['newest']);
    expect(a.clarifications![0]!.interpretations.map((x) => [x.id, x.label, x.ask])).toEqual([['recipe.added_on', 'added date', 'newest recipe by added date'], ['recipe.tested_on', 'tested date', 'newest recipe by tested date']]);
    expect(titles(await e.ask('newest recipe', { choices: { newest: 'recipe.tested_on' } }))).toEqual(['Plum cake']);
    expect(titles(await e.ask('newest recipe by tested date'))).toEqual(['Plum cake']);
  });
  it('"3 latest recipes" with two date columns: every offered wording keeps the number and is answered', async () => {
    const e = engine(); const a = await e.ask('3 latest recipes'); noFigure(a); expect(a.status).toBe('ambiguous');
    const i = a.clarifications![0]!.interpretations; expect(i.map((x) => x.ask)).toEqual(['3 latest recipes by added date', '3 latest recipes by tested date']);
    for (const x of i) { const r = await e.ask(x.ask!); expect(r.status, x.ask).toBe('ok'); expect(r.ordering!.by, x.ask).toBe(x.id); }
    const one = await e.ask('2 oldest recipes'); for (const x of one.clarifications![0]!.interpretations) { expect(x.ask!.startsWith('2 oldest recipes by ')).toBe(true); expect((await e.ask(x.ask!)).status, x.ask).toBe('ok'); }
  });
  it('top N with several columns offers dates and numbers, never a yes/no column; ties are all listed', async () => {
    const e = engine(book({ dates: 1 })); const a = await e.ask('top 2 recipes'); expect(a.status).toBe('ambiguous');
    expect(a.clarifications![0]!.interpretations.map((x) => x.id)).toEqual(['recipe.added_on', 'recipe.servings']);
    for (const i of a.clarifications![0]!.interpretations) expect((await e.ask(i.ask!)).status, i.ask).toBe('ok');
    const t = await e.ask('top 3 recipes', { choices: { 'top 3': 'recipe.servings' } }); expect(titles(t)).toEqual(['Plum cake', 'Fig tart', 'Rye bread', 'Seed loaf']); expect(t.warnings.join(' ')).toContain('4 rows are listed, not 3');
    expect(titles(await e.ask('bottom 1 recipes by servings'))).toEqual(['Leek soup']);
  });
  it('no column to order by: the refusal stays and names the word', async () => {
    const e = engine();
    for (const [q, w] of [['newest supplier', 'newest'], ['top 5 suppliers', 'top'], ['which recipe is the longest', 'longest'], ['average recipe', 'average'], ['newest frobnicated recipe', 'newest']] as const) {
      const a = await e.ask(q); noFigure(a); expect(a.status, q).toBe('unanswerable'); expect(a.words!.unsupported, q).toContain(w);
    }
  });
  it('no row holds a value to order by: refused, and the ordering word is named', async () => {
    const a = await engine(book({ dates: 1 })).ask('newest bread recipe'); expect(a.status).toBe('ok'); expect(titles(a)).toEqual(['Rye bread']);
    const none = await engine().ask('newest Ilan recipe by tested date'); noFigure(none); expect(none.reason).toBe('no_value_to_order'); expect(none.words!.unsupported).toEqual(['newest']);
  });
  it('no number of rows said, or a word of a definition\'s own phrase: not an ordering', async () => {
    const e = engine(book({ dates: 1 })); noFigure(await e.ask('newest recipes'));
    const ont = book({ dates: 1 }); ont.metrics['recipe_count']!.synonyms.push('latest recipes'); const own = await engine(ont).ask('latest recipes'); expect(own.status).toBe('ok'); expect(last(own)).toBe(6);
  });
});

/** the sqlite source behind a delay: every statement is counted, and how many ran at once */
function slow(delay: () => number | Promise<void>): DataSource & { statements: number; most: number } {
  let running = 0;
  const run = async <T>(table: string, f: () => Promise<T>): Promise<T> => {
    stub.statements++; running++; stub.most = Math.max(stub.most, running);
    try { const ms = delay(); if (typeof ms === 'number' && ms) await new Promise((r) => setTimeout(r, table === 'suppliers' ? ms * 2 : ms)); return await f(); } finally { running--; }
  };
  const stub = {
    kind: 'sqlite', statements: 0, most: 0, tables: () => source.tables(), columns: (t: string) => source.columns(t), columnType: (t: string, c: string) => source.columnType(t, c),
    fetch: (t: string, o?: FetchOptions) => run(t, () => source.fetch(t, o)), distinct: (t: string, c: string, n: number) => run(t, () => source.distinct(t, c, n)), count: (t: string) => run(t, () => source.count(t)),
  };
  return stub;
}
const onSource = (s: DataSource, more: Partial<ConstructorParameters<typeof OntologyEngine>[0]> = {}): OntologyEngine => new OntologyEngine({ ontology: book(), source: s, now: NOW, timezone: 'UTC', ...more });
const checks = (e: OntologyEngine): number => e.guarded.log.filter((l) => l.purpose === 'check').length;

describe.runIf(sqlite)('the checks behind `try` are few, bounded and can be switched off', () => {
  const Q = 'how many recipes need tasting this month';
  it('a check reads no rows: it counts the tables of the plan', async () => {
    const e = engine(); const a = await e.ask('how many frobnicated recipes'); expect(a.try!.length).toBe(1);
    expect(e.guarded.log.filter((l) => l.purpose === 'check').map((l) => l.sql)).toEqual(['SELECT COUNT(*) FROM "recipes"']);
  });
  it('at most three candidates are checked', async () => {
    const e = engine(); await e.ask(Q); expect(checks(e)).toBeGreaterThan(0); expect(checks(e)).toBeLessThanOrEqual(3);
  });
  it('a table above the row cap: the question would be refused, so it is not suggested', async () => {
    const ont = book(); ont.governance = { ...ont.governance, maxRows: 3 }; const a = await engine(ont).ask('how many frobnicated recipes'); noFigure(a); expect(a.try).toBeUndefined();
  });
  it('`try: false` (per question or for the engine) makes no statement beyond the question\'s own', async () => {
    const sources = [slow(() => 0), slow(() => 0), slow(() => 0)];
    const engines = [onSource(sources[0]!), onSource(sources[1]!), onSource(sources[2]!, { try: false })];
    for (const e of engines) await e.ask('how many recipes');
    const before = sources.map((s) => s.statements);
    const on = await engines[0]!.ask(Q); const off = await engines[1]!.ask(Q, { try: false }); const never = await engines[2]!.ask(Q);
    expect(on.try!.length).toBeGreaterThan(0); expect(off.try).toBeUndefined(); expect(never.try).toBeUndefined();
    const made = sources.map((s, i) => s.statements - before[i]!); expect(made[1]).toBe(made[2]); expect(made[0]! - made[1]!).toBe(checks(engines[0]!)); expect(checks(engines[0]!)).toBeGreaterThan(0);
    expect(checks(engines[1]!) + checks(engines[2]!)).toBe(0); expect(off.words).toEqual(on.words); expect(off.summary).toBe(on.summary);
  });
  it('a slow source spends the budget: the refusal returns within it plus one statement, and only what was checked is offered', async () => {
    let ms = 0; const s = slow(() => ms); const e = onSource(s); await e.ask('how many recipes'); ms = 400;
    const from = s.statements; const t = Date.now(); const a = await e.ask('how many frobnicated recipes need tasting', { tryBudgetMs: 100 }); const took = Date.now() - t;
    noFigure(a); expect(s.statements - from).toBe(1); expect(checks(e)).toBe(1); expect(took).toBeLessThan(100 + 400 + 250);
    expect((a.try ?? []).length).toBeLessThanOrEqual(1); ms = 0; await allAnswered(e, a);
    const none = await e.ask(Q, { tryBudgetMs: 0 }); expect(none.try).toBeUndefined(); expect(none.known).toBeDefined();
  });
});

describe.runIf(sqlite)('two requests at once on one engine', () => {
  it('each answer and each audit line holds exactly its own statements, and each replays', async () => {
    const ont = book(); ont.dimensions['recipe.recipe_code']!.values = { sample: true };
    const REFUSED = 'how many frobnicated recipes'; const OUTSIDE = 'how many vegan recipes RC-004'; const ANSWERED = 'how many suppliers';
    const ontFile = path.join(dir, 'book.ontology.json'); const auditFile = path.join(dir, 'book.audit.jsonl'); const cfgFile = path.join(dir, 'config.json');
    fs.writeFileSync(ontFile, JSON.stringify(ont)); fs.writeFileSync(cfgFile, JSON.stringify({ sources: { book: { source: { type: 'sqlite', path: dbFile }, ontology: ontFile, timezone: 'UTC' } }, default: 'book', auditFile }));
    const warmed = async (more: Partial<ConstructorParameters<typeof OntologyEngine>[0]> = {}, delay = () => 0): Promise<{ e: OntologyEngine; s: ReturnType<typeof slow> }> => {
      const s = slow(delay); const e = onSource(s, { ontology: validateOntology(ont) as Ontology, ...more }); await e.ask('how many recipes', { try: false }); return { e, s };
    };
    /** the question alone: its statements and its sources */
    const alone = async (q: string): Promise<{ a: Answer; statements: string[] }> => { const { e } = await warmed(); const a = await e.ask(q); return { a, statements: e.audit[e.audit.length - 1]!.statements }; };
    const solo = [await alone(REFUSED), await alone(OUTSIDE), await alone(ANSWERED)];
    let ms = 0; const { e, s } = await warmed({ auditFile, sourceName: 'book' }, () => ms); ms = 15; const from = e.guarded.log.length;
    const got = await Promise.all([e.ask(REFUSED, { tryBudgetMs: 5000 }), e.ask(OUTSIDE), e.ask(ANSWERED)]);
    expect(s.most).toBeGreaterThan(1);   // (the three really overlapped)
    expect(got.map((a) => `${a.status} ${a.reason ?? ''}`)).toEqual(['unanswerable dropped_words', 'unanswerable outside_definition', 'ok ']);
    expect(got[0]!.try!.length).toBeGreaterThan(0); expect(e.guarded.log.slice(from).some((l) => l.purpose === 'check')).toBe(true);
    for (const [i, q] of [REFUSED, OUTSIDE, ANSWERED].entries()) {
      const line = e.audit.find((l) => l.question === q)!;
      expect(line.statements, q).toEqual(solo[i]!.statements); expect(got[i]!.sources, q).toEqual(solo[i]!.a.sources);
      const again = await replay('book', line.id!, { env: { HOME: dir, ONTOLOGY_CONFIG: cfgFile }, cwd: dir }); expect(again.sameResult, q).toBe(true);
    }
    expect(got[0]!.sources!.tables).toEqual([]); expect(got[1]!.sources!.tables).toEqual(['recipes']); expect(got[2]!.sources!.tables).toEqual(['suppliers']);
  });
});

describe.runIf(sqlite)('E: a part nothing knows', () => {
  it('stays a refusal; the question without it is offered as a different question and not run as the answer', async () => {
    const e = engine(); const a = await e.ask('how many recipes are there in plumbing'); noFigure(a); expect(a.words!.unknown).toEqual(['plumbing']); expect(a.semanticQuery).toBeUndefined();
    expect(a.try![0]).toEqual({ question: 'how many recipes are there', leftOut: ['plumbing'], differentQuestion: true }); await allAnswered(e, a);
  });
  it('a negation that hung on the unknown word goes with it, and is listed', async () => {
    const e = engine(); const a = await e.ask('how many recipes without frobnication'); noFigure(a);
    for (const t of a.try ?? []) expect(t.leftOut, t.question).toContain('frobnication');
    expect(a.try![0]!.leftOut).toEqual(['without', 'frobnication']); await allAnswered(e, a);
  });
});
