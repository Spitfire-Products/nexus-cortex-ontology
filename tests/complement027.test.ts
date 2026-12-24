// SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Spitfire-Commercial
// 0.2.7: "<noun> that are not <definition>" = the rows of the count the question's NOUN names, but those that meet the definition. The truth of every case
// is written here as SQL of its own and counted by SQLite, apart from the engine. Invented data only.
import { afterAll, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { account } from '../src/accounting.js';
import { OntologyEngine } from '../src/engine.js';
import { Linker } from '../src/linker.js';
import { GuardedSource } from '../src/source.js';
import { loadOntology } from '../src/ontology.js';
import { SqliteSource, loadSqlite, sqliteAvailable } from '../src/sqlite.js';
import type { Answer } from '../src/engine.js';
import type { SemanticQuery } from '../src/types.js';

const sqlite = await sqliteAvailable();
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ont-027c-'));
afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));
interface Db { exec(s: string): void; prepare(s: string): { all(): unknown[] }; close(): void }

/** one condition, written once and read twice: as the ontology's and as SQL */
interface Cond { column: string; op: 'eq' | 'in' | 'neq'; values: string[]; /** a column of the linked table: its dimension and its SQL */ dim?: string; sql?: string }
const list = (vs: string[]): string => vs.map((v) => `'${v}'`).join(',');
const holds = (c: Cond): string => (c.op === 'neq' ? `coalesce(${c.sql ?? c.column} NOT IN (${list(c.values)}), 1)` : `coalesce(${c.sql ?? c.column} IN (${list(c.values)}), 0)`);
const all = (cs: Cond[]): string => (cs.length ? cs.map(holds).join(' AND ') : '1');
const same = (a: Cond, b: Cond): boolean => a.column === b.column && a.op === b.op && a.values.join() === b.values.join();

let seed = 7;
const random = (n: number): number => { seed = (seed * 48271) % 2147483647; return seed % n; };
const pick = <T>(xs: T[]): T => xs[random(xs.length)]!;

async function database(table: string, columns: Record<string, Array<string | null>>, rows: number): Promise<{ file: string; count: (where: string) => number }> {
  const { DatabaseSync } = await loadSqlite() as unknown as { DatabaseSync: new (p: string, o?: { readOnly?: boolean }) => Db };
  const file = path.join(dir, `${table}.sqlite`); const w = new DatabaseSync(file); const names = Object.keys(columns);
  const values = Array.from({ length: rows }, () => `(${names.map((n) => { const v = pick(columns[n]!); return v === null ? 'NULL' : `'${v}'`; }).join(',')})`);
  w.exec(`CREATE TABLE ${table} (id INTEGER PRIMARY KEY, ${names.map((n) => `${n} TEXT`).join(', ')}); INSERT INTO ${table} (${names.join(', ')}) VALUES ${values.join(',')};`); w.close();
  const db = new DatabaseSync(file, { readOnly: true });
  return { file, count: (where) => Number((db.prepare(`SELECT count(*) AS n FROM ${table} WHERE ${where}`).all()[0] as { n: number }).n) };
}

const counting = (entity: string, synonyms: string[], conds: Cond[], time?: string, joins?: string[]): Record<string, unknown> => ({ base: entity, agg: 'count', label: synonyms[0], synonyms, ...(time ? { time } : {}), ...(joins ? { joins } : {}),
  ...(conds.length ? { where: conds.map((c) => ({ dimension: c.dim ?? `${entity}.${c.column}`, op: c.op, value: c.op === 'in' ? c.values : c.values[0] })) } : {}) });
const ontologyOf = (entity: string, table: string, nouns: string[], columns: string[], metrics: Record<string, unknown>, date?: string): unknown => ({
  version: 1, name: table, entities: { [entity]: { table, primaryKey: 'id', synonyms: nouns } },
  dimensions: Object.fromEntries([...columns.map((c) => [`${entity}.${c}`, { entity, column: c, type: 'string', synonyms: [c], values: { sample: true } }]), ...(date ? [[`${entity}.${date}`, { entity, column: date, type: 'date', synonyms: ['opened'] }]] : [])]),
  metrics,
});
let n = 0;
async function open(file: string, ontology: unknown): Promise<OntologyEngine> {
  const json = path.join(dir, `ontology-${n++}.json`); fs.writeFileSync(json, JSON.stringify(ontology));
  return new OntologyEngine({ ontology: loadOntology(json), source: await SqliteSource.open(file), now: new Date('2026-12-22T20:00:00Z'), timezone: 'UTC' });
}

interface End { choices: Record<string, string>; answer: Answer }
/** every path through the offered choices, to its last answer */
async function walk(engine: OntologyEngine, q: string): Promise<End[]> {
  const out: End[] = [];
  const step = async (choices: Record<string, string>): Promise<void> => {
    const answer = await engine.ask(q, Object.keys(choices).length ? { choices } : {}); const c = answer.clarifications?.[0];
    if (answer.status !== 'ambiguous' || !c || c.mention in choices) { out.push({ choices, answer }); return; }
    for (const i of c.interpretations) await step({ ...choices, [c.mention]: i.id });
  };
  await step({}); return out;
}
const figure = (a: Answer): unknown => Object.values(a.rows[0]!).at(-1);
/** "" or "id > id" -> the figure, or the status and reason where there is none */
const figures = async (engine: OntologyEngine, q: string): Promise<Record<string, unknown>> => Object.fromEntries((await walk(engine, q)).map(({ choices, answer: a }) => [Object.values(choices).join(' > '), a.status === 'ok' ? figure(a) : `${a.status}/${a.reason ?? ''}`]));
const REFUSED = { '': 'unanswerable/negation_not_supported' };

const LIVE: Cond = { column: 'state', op: 'neq', values: ['archived'] };
const CONTROLLED: Cond = { column: 'kind', op: 'in', values: ['SOP', 'POL'] };
const SOP: Cond = { column: 'kind', op: 'eq', values: ['SOP'] };
const COLUMNS = { kind: ['SOP', 'POL', 'FRM', 'REC', null], state: ['reviewed', 'archived', 'new', null] };
const DOC = 'document';

describe.runIf(sqlite)('the noun\'s count is what the complement is taken from', () => {
  const setup = async (table: string, nouns: string[], counts: Record<string, [string[], Cond[]]>): Promise<{ engine: OntologyEngine; count: (where: string) => number }> => {
    const db = await database(table, COLUMNS, 320);
    const metrics = Object.fromEntries(Object.entries(counts).map(([id, [synonyms, conds]]) => [id, counting(DOC, synonyms, conds)]));
    return { engine: await open(db.file, ontologyOf(DOC, table, nouns, Object.keys(COLUMNS), metrics)), count: db.count };
  };

  it('a count of live documents named "documents", a count of all of them, and "controlled documents" over any state', async () => {
    const { engine, count } = await setup('library', ['document', 'documents'], { live_count: [['documents'], [LIVE]], all_count: [['all documents'], []], controlled_count: [['controlled documents'], [CONTROLLED]] });
    const truth = count(`${holds(LIVE)} AND NOT ${holds(CONTROLLED)}`);
    expect(truth).not.toBe(count(`NOT ${holds(CONTROLLED)}`));
    for (const q of ['how many documents that are not controlled documents', 'how many documents excluding controlled documents', 'how many documents not controlled documents', 'documents that are not controlled documents']) {
      expect(await figures(engine, q), q).toEqual({ '': truth });
    }
    const a = await engine.ask('how many documents that are not controlled documents'); expect(a.semanticQuery!.metric).toBe('live_count');
    expect(a.interpretation.join(' ')).toContain('the rows of "documents" but those of "controlled documents": document.kind is not SOP, POL');
    expect(await figures(engine, 'how many documents')).toEqual({ '': count(holds(LIVE)) });
    // whatever else the question says of "all documents", no figure lacks what the count it names asks for
    for (const q of ['how many all documents that are not controlled documents', 'how many non controlled documents']) for (const { choices, answer } of await walk(engine, q)) {
      if (answer.status !== 'ok') continue;
      const id = answer.semanticQuery!.metric; expect(['live_count', 'all_count'], `${q} ${JSON.stringify(choices)}`).toContain(id);
      expect(figure(answer), `${q} ${JSON.stringify(choices)}`).toBe(count(`${id === 'live_count' ? holds(LIVE) : '1'} AND NOT ${holds(CONTROLLED)}`));
    }
    expect((await engine.ask('how many documents that are not all documents')).status).not.toBe('ok');
    const self = await engine.ask('how many documents that are not documents'); expect(self.status).not.toBe('ok'); expect(self.rows).toEqual([]);
  });

  it('two nouns naming two counts, "procedures" and "live procedures"', async () => {
    const { engine, count } = await setup('archive', ['document', 'documents', 'file', 'files'], { live_count: [['documents'], [LIVE]], file_count: [['files'], []], procedure_total: [['procedures'], [SOP]], live_procs: [['live procedures'], [LIVE, SOP]] });
    const live = count(`${holds(LIVE)} AND NOT ${holds(SOP)}`); const files = count(`NOT ${holds(SOP)}`);
    const got = await figures(engine, 'how many documents that are not procedures');
    expect(got['procedure_total']).toBe(live);
    // (the other choice of that question reads "procedures" as nothing to leave out: it is not offered as a figure of all documents)
    expect(Object.values(got)).not.toContain(files);
    expect(await figures(engine, 'how many documents that are not live procedures')).toEqual({ '': live });
    expect((await figures(engine, 'how many files that are not procedures'))['procedure_total']).toBe(files);
    // two conditions of its own beyond "files": no figure, from no other count
    for (const q of ['how many files that are not live procedures', 'files not live procedures', 'how many files excluding live procedures']) expect(await figures(engine, q), q).toEqual({ '': expect.stringMatching(/^unanswerable\//) });
    const a = await engine.ask('how many files that are not live procedures'); expect(a.summary).toContain('is not supported before "live procedures": that definition has 2 conditions of its own beyond "files"');
    expect(await figures(engine, 'how many files')).toEqual({ '': count('1') });
  });

  it('a definition that is the noun\'s count or wider leaves nothing: said, not counted', async () => {
    const { engine } = await setup('empty', ['document', 'documents'], { sop_count: [['documents'], [LIVE, SOP]], live_count: [['live items'], [LIVE]], all_count: [['every item'], []] });
    const a = await engine.ask('how many documents that are not live items'); expect(a.status).toBe('unanswerable'); expect(a.rows).toEqual([]);
    expect(a.summary).toContain('leaves nothing to count: every row of "documents" already meets "live items"');
  });

  it('the noun alone is two counts: the negated question asks the same way first, then answers from the one chosen', async () => {
    const { engine, count } = await setup('two_counts', ['document', 'documents'], { live_count: [['documents'], [LIVE]], all_count: [['documents'], []], controlled_count: [['controlled documents'], [CONTROLLED]] });
    const alone = await engine.ask('how many documents'); expect(alone.status).toBe('ambiguous');
    const a = await engine.ask('how many documents that are not controlled documents'); expect(a.status).toBe('ambiguous'); expect(a.rows).toEqual([]);
    expect(a.clarifications![0]!.mention).toBe(alone.clarifications![0]!.mention);
    expect(await figures(engine, 'how many documents that are not controlled documents')).toEqual({ live_count: count(`${holds(LIVE)} AND NOT ${holds(CONTROLLED)}`), all_count: count(`NOT ${holds(CONTROLLED)}`) });
  });

  it('a value chosen instead of a definition, with no noun in the question: the table\'s own noun is counted', async () => {
    const table = 'tagged'; const db = await database(table, { ...COLUMNS, category: ['procedures', 'forms'] }, 200);
    const engine = await open(db.file, ontologyOf(DOC, table, ['document', 'documents'], ['kind', 'state', 'category'], { live_count: counting(DOC, ['documents'], [LIVE]), all_count: counting(DOC, ['all documents'], []), procedure_total: counting(DOC, ['procedures'], [SOP]) }));
    const other = db.count(`${holds(LIVE)} AND coalesce(category <> 'procedures', 1)`);
    expect((await figures(engine, 'how many documents are not procedures'))['live_count']).toBe(other);
    const a = await engine.ask('how many are not procedures', { choices: { procedures: `${DOC}.category=procedures` } });
    expect(a.status).toBe('ok'); expect(a.semanticQuery!.metric).toBe('live_count'); expect(figure(a)).toBe(other);
  });

  it('a noun that only a count knows ("records") is the base; a definition over a join the base lacks has no "not"', async () => {
    const { engine, count } = await setup('records_kept', ['document', 'documents'], { live_count: [['documents'], [LIVE]], record_count: [['records'], []], controlled_count: [['controlled documents'], [CONTROLLED]] });
    expect(await figures(engine, 'how many records that are not controlled documents')).toEqual({ '': count(`NOT ${holds(CONTROLLED)}`) });
    expect(await figures(engine, 'how many are not controlled documents')).toEqual({ '': count(`${holds(LIVE)} AND NOT ${holds(CONTROLLED)}`) });
    const db = await database('filed', { ...COLUMNS, shelf: ['1', '2', '3', null] }, 90);
    const { DatabaseSync } = await loadSqlite() as unknown as { DatabaseSync: new (p: string) => Db };
    const w = new DatabaseSync(db.file); w.exec("CREATE TABLE shelves (id TEXT PRIMARY KEY, room TEXT); INSERT INTO shelves VALUES ('1','cellar'), ('2','attic'), ('3','cellar');"); w.close();
    const joined = ontologyOf(DOC, 'filed', ['document', 'documents'], Object.keys(COLUMNS), { all_count: counting(DOC, ['documents'], []) }) as { entities: Record<string, unknown>; joins?: unknown; dimensions: Record<string, unknown>; metrics: Record<string, unknown> };
    joined.entities['shelf'] = { table: 'shelves', primaryKey: 'id', synonyms: ['shelves'] };
    joined.joins = { document_shelf: { from: DOC, to: 'shelf', on: [{ left: 'shelf', right: 'id' }], cardinality: 'many_to_one' } };
    joined.dimensions['shelf.room'] = { entity: 'shelf', column: 'room', type: 'string', synonyms: ['room'], values: { sample: true } };
    joined.metrics['cellar_count'] = { base: DOC, agg: 'count', synonyms: ['cellar documents'], joins: ['document_shelf'], where: [{ dimension: 'shelf.room', op: 'eq', value: 'cellar' }] };
    const lacking = await open(db.file, joined);
    expect(await figures(lacking, 'how many documents that are not cellar documents')).toEqual(REFUSED);
    (joined.metrics['all_count'] as { joins?: string[] }).joins = ['document_shelf'];
    const having = await open(db.file, joined);
    // (the count goes through the join itself: a document with no shelf is not one of its rows)
    expect(await figures(having, 'how many documents that are not cellar documents')).toEqual({ '': db.count("shelf IS NOT NULL AND coalesce(shelf NOT IN ('1','3'), 1)") });
  });

  it('the accounting check takes the shape only for the noun\'s count and the one condition beyond it', async () => {
    const { engine } = await setup('veto', ['document', 'documents'], { live_count: [['documents'], [LIVE]], all_count: [['all documents'], []], controlled_count: [['controlled documents'], [CONTROLLED]] });
    const linker = new Linker(engine.ontology); await linker.build(new GuardedSource(await SqliteSource.open(path.join(dir, 'veto.sqlite')), engine.ontology));
    const question = 'how many documents that are not controlled documents';
    const ok = (query: SemanticQuery): boolean => account({ question, ontology: engine.ontology, linker, query }).ok;
    const not = (value: string[]) => [{ dimension: 'document.kind', op: 'neq' as const, value }];
    expect(ok({ metric: 'live_count', filters: not(['SOP', 'POL']) })).toBe(true);
    expect(ok({ metric: 'all_count', filters: not(['SOP', 'POL']) })).toBe(false);
    expect(ok({ metric: 'live_count', filters: not(['SOP']) })).toBe(false);
    expect(ok({ metric: 'live_count' })).toBe(false);
  });
});

describe.runIf(sqlite)('generated: a noun\'s count, a definition, direct and through a choice, with and without a period', () => {
  const MONTH = ["opened_at >= '2026-11-01'", "opened_at < '2026-12-01'"].join(' AND ');
  const POOL: Cond[] = [
    { column: 'state', op: 'neq', values: ['archived'] }, { column: 'state', op: 'eq', values: ['open'] }, { column: 'kind', op: 'in', values: ['A', 'B'] }, { column: 'kind', op: 'eq', values: ['C'] },
    { column: 'zone', op: 'in', values: ['north', 'south'] }, { column: 'zone', op: 'eq', values: ['east'] }, { column: 'tier', op: 'eq', values: ['gold'] },
    ...([['floor', 'eq', ['ground']], ['floor', 'neq', ['attic']], ['wing', 'in', ['left', 'right']], ['wing', 'eq', ['left']]] as const).map(([column, op, values]) => ({ column, op, values: [...values], dim: `desk.${column}`, sql: `(SELECT ${column} FROM desks x WHERE x.id = desk)` })),
  ];
  const DESK = ['ticket_desk'];
  const linked = (cs: Cond[]): boolean => cs.some((c) => c.dim);
  const some = (from: Cond[], k: number, taken: Cond[] = []): Cond[] => { const out: Cond[] = []; while (out.length < k) { const c = pick(from); if (![...out, ...taken].some((x) => x.column === c.column)) out.push(c); else if (from.every((x) => [...out, ...taken].some((y) => y.column === x.column))) break; } return out; };
  /** a definition of 1 to 3 conditions that shares none, some or all of the base's */
  const definition = (base: Cond[]): Cond[] => {
    const size = 1 + random(3); const mode = base.length ? random(3) : 0;
    const shared = mode === 0 ? [] : mode === 1 ? base.slice(0, 1) : base.slice(0, size);
    const own = some(POOL.filter((c) => !base.some((b) => same(b, c))), Math.max(0, size - shared.length), shared);
    return [...shared, ...own];
  };

  it('every figure is the noun\'s count without the one extra condition; nothing else is given', async () => {
    const db = await database('tickets', { kind: ['A', 'B', 'C', 'D', null], state: ['open', 'closed', 'archived', null], zone: ['north', 'south', 'east', 'west', null], tier: ['gold', 'plain', null],
      queue: ['escalations', 'general', null], desk: ['1', '2', '3', '4', '5', '6', '99', null], opened_at: ['2026-10-05', '2026-11-02', '2026-11-17', '2026-11-30', '2026-12-03', null] }, 500);
    const { DatabaseSync } = await loadSqlite() as unknown as { DatabaseSync: new (p: string) => Db };
    const w = new DatabaseSync(db.file); w.exec("CREATE TABLE desks (id TEXT PRIMARY KEY, floor TEXT, wing TEXT); INSERT INTO desks VALUES ('1','ground','left'), ('2','ground','right'), ('3','attic','left'), ('4',NULL,'back'), ('5','first',NULL), ('6','ground','back');"); w.close();
    const tally = { triples: 0, joinedBases: 0, bareJoins: 0, asked: 0, answered: 0, afterAChoice: 0, ambiguous: 0, refused: 0 }; const wrong: string[] = []; const missed: string[] = [];
    for (let k = 0; k < 220; k++) {
      const scopes = { tickets: some(POOL, random(3)), cases: some(POOL, random(3)) };
      const gold = definition(scopes.tickets); const escalated = definition(scopes.cases);
      // a count with a condition on the linked table goes through a join of its own; now and then one declares the join and has no condition there
      const joins = { tickets: linked(scopes.tickets) || random(6) === 0, cases: linked(scopes.cases) || random(6) === 0 };
      const count = (synonyms: string[], conds: Cond[], joined: boolean): unknown => counting('ticket', synonyms, conds, 'ticket.opened_at', joined ? DESK : undefined);
      const ontology = ontologyOf('ticket', 'tickets', ['ticket', 'tickets', 'case', 'cases'], ['kind', 'state', 'zone', 'tier', 'queue'], {
        ticket_count: count(['tickets'], scopes.tickets, joins.tickets), case_count: count(['cases'], scopes.cases, joins.cases),
        gold_count: count(['gold tickets'], gold, linked(gold)), escalation_count: count(['escalations'], escalated, linked(escalated)),
      }, 'opened_at') as { entities: Record<string, unknown>; joins?: unknown; dimensions: Record<string, unknown> };
      ontology.entities['desk'] = { table: 'desks', primaryKey: 'id', synonyms: ['desks'] };
      ontology.joins = { ticket_desk: { from: 'ticket', to: 'desk', on: [{ left: 'desk', right: 'id' }], cardinality: 'many_to_one' } };
      for (const c of ['floor', 'wing']) ontology.dimensions[`desk.${c}`] = { entity: 'desk', column: c, type: 'string', synonyms: [c], values: { sample: true } };
      const engine = await open(db.file, ontology);
      for (const noun of ['tickets', 'cases'] as const) for (const [phrase, id, conds] of [['gold tickets', 'gold_count', gold], ['escalations', 'escalation_count', escalated]] as const) {
        tally.triples++;
        const base = scopes[noun]; const extra = conds.filter((c) => !base.some((b) => same(b, c)));
        // the rows of the noun's count asked alone: its own join wants a partner
        const joined = joins[noun]; const rows = joined ? `desk IN (SELECT id FROM desks) AND ${all(base)}` : all(base);
        if (joined) { tally.joinedBases++; if (!linked(base)) tally.bareJoins++; }
        const complement = extra.length === 1 && extra[0]!.op !== 'neq' && (!extra[0]!.dim || joined) ? `${rows} AND NOT ${holds(extra[0]!)}` : undefined;
        for (const period of ['', ' last month']) {
          const q = `how many ${noun} that are not ${phrase}${period}`; const when = period ? ` AND ${MONTH}` : '';
          const whole = await engine.ask(`how many ${noun}${period}`); expect(whole.status === 'ok' && figure(whole), `${k} how many ${noun}${period}: ${whole.summary}`).toBe(db.count(rows + when));
          for (const { choices, answer } of await walk(engine, q)) {
            tally.asked++;
            const chosen = Object.values(choices); const at = `${k} ${q} ${JSON.stringify(choices)} base=${all(base)} def=${all(conds)}`;
            // (the other reading of "escalations" is the queue of that name)
            // (chosen: the queue of that name, or the noun's count, after which the word is read as that queue)
            const value = chosen.includes('ticket.queue=escalations') || chosen.some((c) => c === 'ticket_count' || c === 'case_count');
            const truth = value ? `${rows} AND coalesce(queue <> 'escalations', 1)` : complement;
            if (answer.status === 'ok') {
              tally.answered++; if (chosen.length) tally.afterAChoice++;
              if (!truth || answer.semanticQuery!.metric !== `${noun === 'tickets' ? 'ticket' : 'case'}_count` || figure(answer) !== db.count(truth + when)) wrong.push(`${at} -> ${String(figure(answer))} (${answer.semanticQuery!.metric}), truth ${truth ? db.count(truth + when) : 'none'}`);
              if (!value && !extra.length) wrong.push(`${at}: nothing is left, a figure was given`);
              if (Number(figure(answer)) > Number(figure(whole))) wrong.push(`${at}: more than the count itself`);
            } else {
              if (answer.status === 'ambiguous') tally.ambiguous++; else tally.refused++;
              expect(answer.rows, at).toEqual([]);
              if (complement && id === 'gold_count') missed.push(`${at} -> ${answer.status} ${answer.summary}`);
            }
          }
        }
      }
    }
    process.stdout.write(`complement, generated: ${JSON.stringify(tally)} wrong ${wrong.length} missed ${missed.length}\n`);
    expect(wrong.slice(0, 5)).toEqual([]);
    expect(missed.slice(0, 5)).toEqual([]);
    expect(tally.triples).toBeGreaterThanOrEqual(300);
    expect(tally.answered).toBeGreaterThan(300);
  }, 220_000);
});

describe.runIf(sqlite)('"not A or in the B": the second item stays under the negation', () => {
  it('answers as "not A or B" does: neither, or refused over two columns; never a positive condition', async () => {
    const db = await database('jobs_list', { kind: ['Memo', 'Form', 'Procedure', null], status: ['draft', 'approved', 'done', 'held', null], done: ['yes', 'no', null] }, 300);
    const engine = await open(db.file, ontologyOf(DOC, 'jobs_list', ['document', 'documents'], ['kind', 'status', 'done'], { document_count: counting(DOC, ['documents'], []) }));
    const neither = (a: string, b: string): number => db.count(`coalesce(status NOT IN ('${a}','${b}'), 1)`);
    for (const wrap of ['', 'in ', 'in the ', 'a ', 'the ']) {
      const q = `how many documents not held or ${wrap}draft`;
      expect(await figures(engine, q), q).toEqual({ '': neither('held', 'draft') });
      const two = `how many documents not held or ${wrap}done`;
      expect(await figures(engine, two), two).toEqual({ 'document.status=done': neither('held', 'done') });
      const columns = `how many documents not memo or ${wrap}draft`;
      for (const [, v] of Object.entries(await figures(engine, columns))) expect(v, columns).toMatch(/^unanswerable\//);
    }
    // ("and in the …" adds a condition, as before)
    expect(await figures(engine, 'how many documents not held and in the draft')).toEqual({ '': db.count("status = 'draft'") });
  });
});
