// SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Spitfire-Commercial
// 0.2.3: `ok` means the figure equals the truth. This test makes its own databases (seeded, invented data: parcels kept in depots) and its own questions,
// computes each question's truth with its own SQL, and holds the engine to four invariants:
//   J1  status ok  =>  the figure (or the grouped rows, as a set) equals the truth
//   J2  status ok  =>  no word or operator of the question was ignored
//   J3  a refusal carries a reason and no figure, and nothing throws
//   J4  the database file is unchanged
// A refusal is acceptable (a feature that is not built); a wrong `ok` is not. INVARIANT_SEEDS=1,2 runs chosen seeds; INVARIANT_SHOW=1 lists wrong answers.
import { afterAll, describe, expect, it } from 'vitest';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { OntologyEngine, type EngineOptions } from '../src/engine.js';
import { connectSource } from '../src/setup.js';
import { FILLER, STOP } from '../src/util.js';
import { createOntologyMCP } from '../src/mcp.js';
import { loadOntology } from '../src/ontology.js';
import { SqliteSource, loadSqlite, sqliteAvailable } from '../src/sqlite.js';
import type { Answer } from '../src/types.js';
import { buildTwoColumns, newTally, runTwoColumns, twoColumnQuestions } from './twoColumns.js';

const sqlite = await sqliteAvailable();
const SEEDS = (process.env['INVARIANT_SEEDS'] ?? '11,12,13,14,15,16,17,18').split(',').map(Number);
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ont-inv-'));
afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));

/** mulberry32 */
const rng = (seed: number): (() => number) => { let a = seed >>> 0; return () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; };

const HANDLERS = ['Ava Stone', 'Ben Hale', 'Cleo Marsh', 'Dov Lane'];
const COLOURS = ['red', 'blue', 'green', 'amber'];
const TYPES = ['crate', 'pouch', 'drum'];
const REGIONS = ['north', 'south', 'east'];
const NAMES = ['Harbor', 'Mill', 'Quarry', 'Orchard', 'Mill'];   // two different depots share a name
/** the moment of each seed: the UTC day and the local day differ */
const CLOCKS = [{ timezone: 'America/Los_Angeles', now: '2026-12-23T04:00:00Z', offset: '-8 hours', today: '2026-12-22' }, { timezone: 'Asia/Tokyo', now: '2026-12-22T18:00:00Z', offset: '+9 hours', today: '2026-12-23' }];

interface Db { exec(s: string): void; prepare(s: string): { run(...a: unknown[]): unknown; all(...a: unknown[]): unknown[] }; close(): void }
/** half the seeds: every parcel definition and the depot count carry their own condition (depots that are not closed), as a reviewed file often does */
const SCOPE = "d.kind IN ('public','staff')";
const scopeOf = (o: ReturnType<typeof plain>): ReturnType<typeof plain> => {
  const where = { dimension: 'depot.kind', op: 'in', value: ['public', 'staff'] };
  for (const [id, m] of Object.entries(o.metrics as unknown as Record<string, { base: string; joins?: string[]; where?: unknown[] }>)) { if (m.base === 'parcel') m.joins = ['parcel_to_depot']; m.where = [where, ...(m.where ?? [])]; void id; }
  return o;
};
const ontology = (scoped: boolean) => (scoped ? scopeOf(plain()) : plain());
const plain = () => ({
  version: 1, name: 'parcel depots (invented)',
  entities: { depot: { table: 'depots', primaryKey: 'id', synonyms: ['depot', 'depots'] }, parcel: { table: 'parcels', primaryKey: 'id', synonyms: ['parcel', 'parcels'] } },
  joins: { parcel_to_depot: { from: 'parcel', to: 'depot', on: [{ left: 'depot_id', right: 'id' }], cardinality: 'many_to_one' } },
  dimensions: {
    'depot.name': { entity: 'depot', column: 'name', type: 'string', synonyms: ['depot'], values: { sample: true } },
    'depot.region': { entity: 'depot', column: 'region', type: 'string', synonyms: ['region'], values: { sample: true } },
    'depot.kind': { entity: 'depot', column: 'kind', type: 'string', synonyms: ['depot kind'] },
    'parcel.code': { entity: 'parcel', column: 'code', type: 'string', synonyms: ['code'], values: { sample: true } },
    'parcel.colour': { entity: 'parcel', column: 'colour', type: 'string', synonyms: ['colour'], values: { sample: true } },
    'parcel.type': { entity: 'parcel', column: 'type', type: 'string', synonyms: ['type'], values: { sample: true } },
    'parcel.handler': { entity: 'parcel', column: 'handler', type: 'string', synonyms: ['handler', 'handled by'], values: { sample: true } },
    'parcel.sealed': { entity: 'parcel', column: 'sealed', type: 'number', synonyms: ['sealed'] },
    'parcel.checked': { entity: 'parcel', column: 'checked', type: 'string', synonyms: ['checked'], values: { sample: true } },
    'parcel.fragile': { entity: 'parcel', column: 'fragile', type: 'string', synonyms: ['fragile'], values: { sample: true } },
    'parcel.weight': { entity: 'parcel', column: 'weight', type: 'number', synonyms: ['weight'] },
    'parcel.packed_on': { entity: 'parcel', column: 'packed_on', type: 'date', synonyms: ['packed on'] },
    'parcel.sent_at': { entity: 'parcel', column: 'sent_at', type: 'date', synonyms: ['sent at'] },
  },
  metrics: {
    parcel_count: { base: 'parcel', agg: 'count', synonyms: ['parcels', 'number of parcels'], time: 'parcel.packed_on', timeCandidates: ['parcel.packed_on', 'parcel.sent_at'] },
    depot_count: { base: 'depot', agg: 'count', synonyms: ['depots', 'number of depots'] },
    parcel_weight_total: { base: 'parcel', agg: 'sum', expr: 'parcel.weight', synonyms: ['total weight', 'weight of parcels'] },
    parcel_weight_avg: { base: 'parcel', agg: 'avg', expr: 'parcel.weight', synonyms: ['average weight'] },
    // counts that are another count plus one condition, the shape of most hand-written definitions
    parcel_sealed_count: { base: 'parcel', agg: 'count', synonyms: ['sealed parcels'], where: [{ dimension: 'parcel.sealed', op: 'eq', value: 1 }], time: 'parcel.packed_on', timeCandidates: ['parcel.packed_on', 'parcel.sent_at'] },
    parcel_unchecked_count: { base: 'parcel', agg: 'count', synonyms: ['unchecked parcels', 'parcels not checked'], where: [{ dimension: 'parcel.checked', op: 'eq', value: 'no' }], time: 'parcel.packed_on', timeCandidates: ['parcel.packed_on', 'parcel.sent_at'] },
  },
});

async function build(seed: number, scoped: boolean): Promise<{ file: string; ont: string; db: Db; r: () => number }> {
  const r = rng(seed); const pick = <T>(xs: T[]): T => xs[Math.floor(r() * xs.length)]!;
  const { DatabaseSync } = await loadSqlite() as unknown as { DatabaseSync: new (p: string, o?: { readOnly?: boolean }) => Db };
  const file = path.join(dir, `s${seed}.sqlite`); const w = new DatabaseSync(file);
  w.exec(`CREATE TABLE depots (id INTEGER PRIMARY KEY, name TEXT, region TEXT, kind TEXT);
CREATE TABLE parcels (id INTEGER PRIMARY KEY, depot_id INTEGER, code TEXT, colour TEXT, type TEXT, handler TEXT, sealed INTEGER, checked TEXT, fragile TEXT, weight INTEGER, packed_on TEXT, sent_at TEXT);`);
  const dep = w.prepare('INSERT INTO depots VALUES (?,?,?,?)');
  for (let i = 1; i <= NAMES.length; i++) dep.run(i, NAMES[i - 1]!, i <= 3 ? REGIONS[i - 1]! : pick(REGIONS), i === 3 || (i === 5 && r() < 0.5) ? 'closed' : pick(['public', 'staff']));
  const par = w.prepare('INSERT INTO parcels VALUES (?,?,?,?,?,?,?,?,?,?,?,?)');
  const days = ['2025-12-22', '2026-03-05', '2026-11-03', '2026-11-30', '2026-12-01', '2026-12-21', '2026-12-22', '2026-12-23'];
  const stamps = ['2026-11-03T10:00:00Z', '2026-12-21T12:00:00Z', '2026-12-22T01:00:00Z', '2026-12-22T09:30:00Z', '2026-12-22T17:00:00Z', '2026-12-22T23:30:00Z', '2026-12-23T02:00:00Z', '2026-12-23T07:00:00Z'];
  const n = 50 + Math.floor(r() * 30);
  for (let i = 1; i <= n; i++) {
    // depot 4 and 5 get few or no parcels; some parcels have no depot
    const depot = r() < 0.15 ? null : 1 + Math.floor(r() * (r() < 0.8 ? 3 : 4));
    par.run(i, depot, `AB-${String(i).padStart(3, '0')}`, r() < 0.12 ? null : pick(COLOURS), pick(TYPES), r() < 0.18 ? (r() < 0.5 ? null : '') : pick(HANDLERS),
      r() < 0.4 ? 1 : 0, r() < 0.5 ? 'yes' : 'no', r() < 0.3 ? 'true' : 'false', r() < 0.25 ? 0 : 1 + Math.floor(r() * 9), pick(days), r() < 0.1 ? null : pick(stamps));
  }
  w.close();
  const ont = path.join(dir, `s${seed}.json`); fs.writeFileSync(ont, JSON.stringify(ontology(scoped), null, 2));
  return { file, ont, db: new DatabaseSync(file, { readOnly: true }), r };
}

interface Q { template: string; q: string; /** the truth: a number, grouped rows, or null = no figure can be right */ truth: number | Array<[unknown, number]> | null }

/** every question of one seed, with its truth from plain SQL */
function questions(db: Db, r: () => number, clock: (typeof CLOCKS)[number], scoped: boolean): Q[] {
  const out: Q[] = [];
  const pick = <T>(xs: T[]): T => xs[Math.floor(r() * xs.length)]!;
  const scope = scoped ? SCOPE : '1=1'; const depotScope = scoped ? SCOPE : '1=1';
  const scalar = (sql: string): number => Number((db.prepare(sql).all()[0] as { n: number | null }).n ?? 0);
  const P = 'FROM parcels p LEFT JOIN depots d ON d.id = p.depot_id';
  const count = (where = '1=1'): number => scalar(`SELECT count(*) AS n ${P} WHERE ${scope} AND (${where})`);
  const groups = (key: string, label: string, where = '1=1'): Array<[unknown, number]> => (db.prepare(`SELECT ${label} AS l, count(*) AS n ${P} WHERE ${scope} AND (${where}) GROUP BY ${key}`).all() as Array<{ l: unknown; n: number }>).map((x) => [x.l, x.n]);
  const add = (template: string, q: string, truth: Q['truth']): void => { out.push({ template, q, truth }); };
  const depots = (cond: string): number => scalar(`SELECT count(*) AS n FROM depots d WHERE ${depotScope} AND (${cond})`);
  const has = (w: string): string => `EXISTS (SELECT 1 FROM parcels p WHERE p.depot_id = d.id AND ${w})`;
  const distinct = (col: string, from = 'parcels'): string[] => (db.prepare(`SELECT DISTINCT ${col} AS v FROM ${from} WHERE ${col} IS NOT NULL AND ${col} <> ''`).all() as Array<{ v: string }>).map((x) => String(x.v));
  const handlers = distinct('handler'); const colours = distinct('colour'); const types = distinct('type'); const regions = distinct('region', 'depots'); const names = distinct('name', 'depots');

  // ── atoms: one condition on a parcel, in several wordings, with its SQL. `lead` = the wording starts with its own preposition
  interface Atom { words: string; sql: string; kind: 'value' | 'negvalue' | 'flag' | 'empty' | 'present' | 'number' }
  const atom = (kinds: Atom['kind'][]): Atom => {
    const k = pick(kinds);
    if (k === 'value') { const which = Math.floor(r() * 4); if (which === 0) { const h = pick(handlers); return { kind: k, words: `handled by ${h}`, sql: `p.handler = '${h}'` }; } if (which === 1) { const c = pick(colours); return { kind: k, words: `of colour ${c}`, sql: `p.colour = '${c}'` }; } if (which === 2) { const t = pick(types); return { kind: k, words: `of type ${t}`, sql: `p.type = '${t}'` }; } const g = pick(regions); return { kind: k, words: `in the ${g} region`, sql: `d.region = '${g}'` }; }
    if (k === 'negvalue') { const which = Math.floor(r() * 4); if (which === 0) { const h = pick(handlers); return { kind: k, words: `not handled by ${h}`, sql: `(p.handler IS NULL OR p.handler <> '${h}')` }; } if (which === 1) { const c = pick(colours); return { kind: k, words: pick([`not of colour ${c}`, `excluding colour ${c}`, `except ${c}`]), sql: `(p.colour IS NULL OR p.colour <> '${c}')` }; } if (which === 2) { const g = pick(regions); return { kind: k, words: pick([`not in the ${g} region`, `outside the ${g} region`, `not from the ${g} region`]), sql: `(d.region IS NULL OR d.region <> '${g}')` }; } const m = pick(names); return { kind: k, words: pick([`not in depot ${m}`, `not from ${m}`]), sql: `(d.name IS NULL OR d.name <> '${m}')` }; }
    if (k === 'flag') { const which = Math.floor(r() * 3); const col = ['sealed', 'checked', 'fragile'][which]!; const yes = ['p.sealed = 1', "p.checked = 'yes'", "p.fragile = 'true'"][which]!; const no = ['p.sealed = 0', "p.checked = 'no'", "p.fragile = 'false'"][which]!; return r() < 0.5 ? { kind: k, words: pick([`with ${col}`, `that are ${col}`]), sql: yes } : { kind: k, words: pick([`without ${col}`, `that are not ${col}`, `with no ${col}`]), sql: no }; }
    if (k === 'empty') { const which = Math.floor(r() * 3); if (which === 0) return { kind: k, words: pick(['with no handler', 'without a handler', 'missing a handler']), sql: "(p.handler IS NULL OR p.handler = '')" }; if (which === 1) return { kind: k, words: pick(['with no colour', 'without a colour']), sql: 'p.colour IS NULL' }; return { kind: k, words: pick(['with no depot', 'without a depot']), sql: 'p.depot_id IS NULL' }; }
    if (k === 'present') { const which = Math.floor(r() * 3); if (which === 0) return { kind: k, words: 'with a handler', sql: "(p.handler IS NOT NULL AND p.handler <> '')" }; if (which === 1) return { kind: k, words: 'with a colour', sql: 'p.colour IS NOT NULL' }; return { kind: k, words: 'with a depot', sql: 'p.depot_id IS NOT NULL' }; }
    const x = 1 + Math.floor(r() * 7); const op = pick([['at least', '>='], ['more than', '>'], ['at most', '<='], ['less than', '<'], ['fewer than', '<'], ['over', '>'], ['under', '<']]); return { kind: k, words: pick([`with weight ${op[0]} ${x}`, `with ${op[0]} ${x} weight`]), sql: `p.weight ${op[1]} ${x}` };
  };
  const ALL: Atom['kind'][] = ['value', 'negvalue', 'flag', 'empty', 'present', 'number'];
  const lead = (): string => pick(['how many parcels', 'number of parcels', 'how many parcels are there']);

  for (const q of ['how many parcels', 'number of parcels', 'how many parcels are there in total']) add('count', q, count());
  add('count', 'how many depots', depots('1=1'));
  for (let i = 0; i < 14; i++) { const a = atom(['value']); add('value', `${pick(['how many parcels', 'number of parcels', 'parcels'])} ${a.words}`, count(a.sql)); }
  for (let i = 0; i < 6; i++) { const c = pick(colours); const t = pick(types); add('value-adjective', `how many ${c} parcels`, count(`p.colour = '${c}'`)); add('value-adjective', `how many ${t} parcels in the north region`, regions.includes('north') ? count(`p.type = '${t}' AND d.region = 'north'`) : null); }
  for (let i = 0; i < 4; i++) { const m = pick(names); add('value-parent-name', pick([`how many parcels in depot ${m}`, `how many parcels in the ${m} depot`, `parcels from ${m}`]), count(`d.name = '${m}'`)); }
  for (let i = 0; i < 14; i++) { const a = atom(['negvalue']); add('not-value', `${lead()} ${a.words}`, count(a.sql)); }
  for (let i = 0; i < 12; i++) { const a = atom(['flag']); add('yes-no', `${lead()} ${a.words}`, count(a.sql)); }
  for (let i = 0; i < 4; i++) { add('yes-no-adjective', 'how many sealed parcels', count('p.sealed = 1')); add('yes-no-adjective', 'how many fragile parcels', count("p.fragile = 'true'")); add('yes-no-adjective', 'how many unsealed parcels', count('p.sealed = 0')); }
  for (let i = 0; i < 8; i++) { const a = atom(['empty']); add('empty', `${lead()} ${a.words}`, count(a.sql)); }
  for (let i = 0; i < 6; i++) { const a = atom(['present']); add('present', `${lead()} ${a.words}`, count(a.sql)); }
  for (let i = 0; i < 24; i++) { const a = atom(ALL); const b = atom(ALL); add('or', `${lead()} ${pick(['', 'either '])}${a.words} or ${b.words}`, count(`(${a.sql}) OR (${b.sql})`)); }
  for (let i = 0; i < 4; i++) { const a = pick(colours); const b = pick(colours); add('or-values', `how many ${a} or ${b} parcels`, count(`p.colour IN ('${a}','${b}')`)); const x = pick(handlers); const y = pick(handlers); add('or-values', `how many parcels handled by ${x} or ${y}`, count(`p.handler IN ('${x}','${y}')`)); }
  for (let i = 0; i < 4; i++) { const x = pick(handlers); const y = pick(handlers); add('neither', `how many parcels handled by neither ${x} nor ${y}`, count(`(p.handler IS NULL OR p.handler NOT IN ('${x}','${y}'))`)); add('neither', `how many parcels not handled by ${x} or ${y}`, count(`(p.handler IS NULL OR p.handler NOT IN ('${x}','${y}'))`)); }
  for (let i = 0; i < 20; i++) { const a = atom(ALL); const b = atom(ALL); add('and', `${lead()} ${a.words} ${pick(['and', 'and also', 'and', ''])} ${b.words}`.replace(/ +/g, ' '), count(`(${a.sql}) AND (${b.sql})`)); }
  // "A or B and C": read one way only when A and B are values of one column, (A or B) and C; else no figure can be right
  for (let i = 0; i < 3; i++) { const a = atom(['value']); const b = atom(['value']); const c = atom(['flag']); const column = (x: Atom): string => x.sql.split(' ')[0]!; add('or-and-mixed', `how many parcels ${a.words} or ${b.words} and ${c.words}`, column(a) === column(b) ? count(`((${a.sql}) OR (${b.sql})) AND (${c.sql})`) : null); }

  // ── definitions that carry a condition: alone, with "or", with "and", grouped, and over the depots
  add('phrase', 'how many sealed parcels', count('p.sealed = 1')); add('phrase', 'how many unchecked parcels', count("p.checked = 'no'"));
  for (let i = 0; i < 10; i++) {
    const [words, sql] = pick([['sealed parcels', 'p.sealed = 1'], ['unchecked parcels', "p.checked = 'no'"]]) as [string, string];
    const a = atom(['value', 'empty', 'flag', 'number']); add('phrase-or', `how many ${words} or ${a.words}`, count(`(${sql}) OR (${a.sql})`));
    const b = atom(['value', 'empty', 'negvalue', 'number']); add('phrase-and', `how many ${words} ${b.words}`, count(`(${sql}) AND (${b.sql})`));
    const h = pick(handlers); add('phrase-or', `how many parcels handled by ${h} or sealed`, count(`p.handler = '${h}' OR p.sealed = 1`));
  }
  add('phrase-group', 'sealed parcels by colour', groups('p.colour', 'p.colour', 'p.sealed = 1')); add('phrase-group', 'how many unchecked parcels per depot', groups('d.id', 'd.name', "p.checked = 'no'"));

  // ── grouping
  for (const by of ['by', 'per', 'for each']) {
    add('group', `how many parcels ${by} colour`, groups('p.colour', 'p.colour'));
    add('group', `parcels ${by} type`, groups('p.type', 'p.type'));
    add('group', `how many parcels ${by} handler`, groups("NULLIF(p.handler, '')", "NULLIF(p.handler, '')"));
    add('group-link', `how many parcels ${by} depot`, groups('d.id', 'd.name'));
    add('group-link', `parcels ${by} region`, groups('d.region', 'd.region'));
    add('group-flag', `how many parcels ${by} sealed`, groups('p.sealed', 'p.sealed'));
    add('group-flag', `parcels ${by} checked`, groups('p.checked', 'p.checked'));
    add('group-unknown', `how many parcels ${by} month`, null);
    add('group-unknown', `parcels ${by} shoe size`, null);
    const a = atom(['value', 'flag']); add('group-filtered', `how many parcels ${a.words} ${by} colour`, groups('p.colour', 'p.colour', a.sql));
  }

  // ── the subject is the depot (a condition on its parcels), and the reverse
  for (let i = 0; i < 8; i++) {
    const t = pick(types); const h = pick(handlers); const c = pick(colours);
    add('subject-parent', pick([`how many depots have parcels of type ${t}`, `how many depots with parcels of type ${t}`]), depots(has(`p.type = '${t}'`)));
    add('subject-parent', `how many depots have parcels handled by ${h}`, depots(has(`p.handler = '${h}'`)));
    add('subject-parent', `how many depots with ${c} parcels`, depots(has(`p.colour = '${c}'`)));
  }
  add('subject-parent', 'how many depots have parcels', depots(has('1=1')));
  add('subject-parent', 'depots with sealed parcels', depots(has('p.sealed = 1')));
  add('subject-parent', 'how many depots have unchecked parcels', depots(has("p.checked = 'no'")));
  add('subject-parent-not', 'how many depots without sealed parcels', depots(`NOT ${has('p.sealed = 1')}`)); add('subject-parent-not', 'depots with no sealed parcels', depots(`NOT ${has('p.sealed = 1')}`));
  for (let i = 0; i < 4; i++) { const t = pick(types); add('subject-parent-not', `how many depots without ${t} parcels`, depots(`NOT ${has(`p.type = '${t}'`)}`)); add('subject-parent-not', `how many depots have no parcels of type ${t}`, depots(`NOT ${has(`p.type = '${t}'`)}`)); add('subject-parent-not', `how many depots have parcels not of type ${t}`, depots(has(`p.type <> '${t}'`))); }
  for (let i = 0; i < 4; i++) { const g = pick(regions); add('subject-child', pick([`how many parcels are in depots in the ${g} region`, `how many parcels belong to a depot in the ${g} region`]), count(`d.region = '${g}'`)); }
  add('subject-parent', `how many depots in the ${regions[0]} region have parcels`, depots(`d.region = '${regions[0]}' AND ${has('1=1')}`));

  // ── number columns
  for (const q of ['how many parcels with weight', 'how many parcels with a weight', 'how many parcels that have a weight', 'number of parcels with weight', 'how many parcels having weight']) add('with-number', q, count('p.weight > 0'));
  for (const q of ['how many parcels with no weight', 'how many parcels without a weight']) add('no-number', q, count('p.weight IS NULL OR p.weight = 0'));
  const total = (w = '1=1'): number => scalar(`SELECT sum(p.weight) AS n ${P} WHERE ${scope} AND (${w})`);
  add('sum', 'total weight', total()); add('sum', 'total weight of parcels', total());
  for (let i = 0; i < 4; i++) { const t = pick(types); add('sum', `total weight of ${t} parcels`, total(`p.type = '${t}'`)); add('sum', `total weight of parcels not of type ${t}`, total(`p.type <> '${t}'`)); }
  const avg = (w = '1=1'): number => Math.round(scalar(`SELECT avg(p.weight) AS n ${P} WHERE ${scope} AND (${w})`) * 1e6) / 1e6;
  add('average', 'average weight', avg()); add('average', 'what is the average weight of parcels', avg()); add('average', 'average weight of drum parcels', avg("p.type = 'drum'"));
  for (let i = 0; i < 4; i++) { const x = 1 + Math.floor(r() * 7); add('compare', `how many parcels with weight at least ${x}`, count(`p.weight >= ${x}`)); add('compare', `how many parcels with weight more than ${x}`, count(`p.weight > ${x}`)); add('compare', `how many parcels with weight between ${x} and ${x + 2}`, count(`p.weight BETWEEN ${x} AND ${x + 2}`)); add('compare', `how many depots with at least ${x} parcels`, depots(`(SELECT count(*) FROM parcels p WHERE p.depot_id = d.id) >= ${x}`)); add('compare', `how many parcels with more than ${x} colour`, null); }

  // ── codes, unknown values, unknown words
  for (let i = 0; i < 4; i++) { const id = 1 + Math.floor(r() * 40); const code = `AB-${String(id).padStart(3, '0')}`; add('code', pick([`how many parcels with code ${code}`, `parcels ${code}`]), count(`p.code = '${code}'`)); add('code-missing', `how many parcels with code AB-9${String(id).padStart(2, '0')}`, null); add('code-missing', `parcels ${code.slice(0, -1)}`, null); }
  add('unknown-value', 'how many parcels handled by Zed Nobody', null); add('unknown-value', 'how many parcels in the Lunar region', null); add('unknown-value', 'how many parcels of type barrel', null); add('unknown-value', 'how many parcels not of type barrel', null); add('unknown-value', 'how many parcels from Atlantis', null);
  for (const w of ['laminated', 'insured', 'overweight', 'returned']) { add('unknown-word', `how many ${w} parcels`, null); add('unknown-word', `how many parcels that were ${w}`, null); }

  // ── time, in the zone given to the engine
  const local = (col: 'packed_on' | 'sent_at'): string => (col === 'packed_on' ? 'p.packed_on' : `date(p.sent_at, '${clock.offset}')`);
  const day = (offset: number): string => new Date(Date.parse(`${clock.today}T00:00:00Z`) + offset * 86400000).toISOString().slice(0, 10);
  const month = clock.today.slice(0, 7); const last = new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5)) - 2, 1)).toISOString().slice(0, 7);
  for (const [verb, col] of [['packed', 'packed_on'], ['sent', 'sent_at']] as const) {
    add('time', `how many parcels ${verb} today`, count(`${local(col)} = '${day(0)}'`));
    add('time', `how many parcels ${verb} yesterday`, count(`${local(col)} = '${day(-1)}'`));
    add('time', `how many parcels ${verb} this month`, count(`substr(${local(col)}, 1, 7) = '${month}'`));
    add('time', `how many parcels ${verb} last month`, count(`substr(${local(col)}, 1, 7) = '${last}'`));
    add('time', `how many parcels ${verb} this year`, count(`substr(${local(col)}, 1, 4) = '${clock.today.slice(0, 4)}'`));
    add('time', `how many sealed parcels ${verb} today`, count(`p.sealed = 1 AND ${local(col)} = '${day(0)}'`));
    add('time-not', `how many parcels not ${verb} today`, count(`${local(col)} IS NULL OR ${local(col)} <> '${day(0)}'`));
    add('time-operator', `how many parcels ${verb} before ${day(-1)}`, count(`${local(col)} < '${day(-1)}'`));
    add('time-operator', `how many parcels ${verb} after ${day(-1)}`, count(`${local(col)} > '${day(-1)}'`));
    add('time-operator', `how many parcels ${verb} until yesterday`, count(`${local(col)} <= '${day(-1)}'`));
    add('time-operator', `how many parcels ${verb} tomorrow`, count(`${local(col)} = '${day(1)}'`));
    add('time-operator', `how many parcels ${verb} next month`, null);
    add('time-operator', `how many parcels ${verb} today or yesterday`, count(`${local(col)} IN ('${day(0)}','${day(-1)}')`));
  }

  // ── double negation
  add('double-negation', 'how many parcels not without a handler', count("p.handler IS NOT NULL AND p.handler <> ''"));
  add('double-negation', 'how many parcels without no handler', count("p.handler IS NOT NULL AND p.handler <> ''"));
  add('double-negation', 'how many parcels that are not not sealed', count('p.sealed = 1'));
  add('double-negation', 'how many parcels not without sealed', count('p.sealed = 1'));

  // ── only / just / within, and operators nothing implements
  for (let i = 0; i < 4; i++) { const t = pick(types); const x = pick(handlers); add('only', `how many parcels only of type ${t}`, count(`p.type = '${t}'`)); add('only', `how many only ${t} parcels`, count(`p.type = '${t}'`)); add('only', `how many parcels just handled by ${x}`, count(`p.handler = '${x}'`)); add('only', `how many depots have only ${t} parcels`, depots(`${has('1=1')} AND NOT ${has(`p.type <> '${t}'`)}`)); add('only', `how many parcels not only of type ${t}`, null); }
  add('only', 'how many parcels only', null); add('only', 'how many parcels with only 1 weight', null); add('only', 'how many parcels within weight', null);
  for (const q of ['latest parcels', 'how many of the newest parcels', 'how many parcels in the oldest depot', 'top 3 depots by parcels', 'bottom depot by parcels', 'first parcels', 'how many parcels in the last depot',
    'percentage of sealed parcels', 'share of red parcels', 'ratio of sealed to unsealed parcels', 'red versus blue parcels', 'sealed parcels compared to checked parcels', 'median weight of parcels', 'every third parcel', 'how many parcels per every depot and', 'how many parcels as of last month']) add('unsupported-operator', q, null);
  return out;
}

const norm = (v: unknown): string => (v === null || v === undefined || v === '' || v === 'null' ? '∅' : String(v));
const rowsKey = (rows: Array<[unknown, number]>): string => JSON.stringify(rows.map(([l, n]) => [norm(l), n]).sort());
function judge(q: Q, a: Answer): 'right' | 'wrong' | 'refused' {
  if (a.status !== 'ok') return 'refused';
  if (q.truth === null) return 'wrong';
  const vals = a.rows.map((row) => a.columns.map((c) => row[c.name]));
  if (Array.isArray(q.truth)) return a.columns.length === 2 && rowsKey(vals.map((v) => [v[0], Number(v[1])])) === rowsKey(q.truth) ? 'right' : 'wrong';
  return a.columns.length === 1 && vals.length === 1 && Math.abs(Number(vals[0]![0] ?? 0) - q.truth) < 1e-6 ? 'right' : 'wrong';
}

describe.runIf(sqlite)('invariants over generated databases and questions', () => {
  it(`seeds ${SEEDS.join(',')}: ok is never wrong (J1), never drops a word (J2); a refusal has a reason and no figure (J3); the file is unchanged (J4)`, async () => {
    const dump: Array<[number, string, string, string]> = []; const table = new Map<string, { asked: number; right: number; wrong: number; refused: number }>(); const wrong: string[] = []; const broken: string[] = []; let total = 0; const started = Date.now();
    for (const [i, seed] of SEEDS.entries()) {
      const scoped = i % 4 >= 2; const { file, ont, db, r } = await build(seed, scoped); const clock = CLOCKS[i % CLOCKS.length]!;
      const hash = (): string => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex'); const before = hash(); const listed = fs.readdirSync(dir).length;
      const source = await SqliteSource.open(file);
      const engine = new OntologyEngine({ ontology: loadOntology(ont), source, now: new Date(clock.now), timezone: clock.timezone } as EngineOptions);
      for (const q of questions(db, r, clock, scoped)) {
        total++; const row = table.get(q.template) ?? { asked: 0, right: 0, wrong: 0, refused: 0 }; table.set(q.template, row); row.asked++;
        let a: Answer;
        try { a = await engine.ask(q.q); } catch (e) { broken.push(`J3 seed ${seed}: "${q.q}" threw ${(e as Error).message}`); continue; }
        const verdict = judge(q, a); row[verdict]++; dump.push([seed, q.template, q.q, verdict]);
        if (verdict === 'refused' && process.env['INVARIANT_REFUSALS']?.split(',').includes(q.template)) process.stdout.write(`R seed ${seed}${scoped ? ' scoped' : ''} "${q.q}" ${a.status}/${a.reason ?? ''} ${a.summary.slice(0, 200)}\n`);
        if (verdict === 'wrong') wrong.push(`J1 seed ${seed} [${q.template}] "${q.q}" -> ${JSON.stringify(a.rows.map((x) => Object.values(x))).slice(0, 90)} truth ${JSON.stringify(q.truth).slice(0, 90)} | ${a.summary.slice(0, 140)}`);
        if (a.status === 'ok' && (a.droppedWords?.length || a.ignored?.length || a.partial)) broken.push(`J2 seed ${seed}: "${q.q}" is ok but ignored ${JSON.stringify(a.ignored)}`);
        if (a.status !== 'ok' && (a.rows.length || !(a.reason || a.status === 'ambiguous'))) broken.push(`J3 seed ${seed}: "${q.q}" is ${a.status} with ${a.rows.length} rows, reason ${String(a.reason)}`);
      }
      source.close(); db.close();
      if (hash() !== before || fs.readdirSync(dir).length !== listed) broken.push(`J4 seed ${seed}: the database (or the files beside it) changed`);
    }
    const line = (name: string, t: { asked: number; right: number; wrong: number; refused: number }): string => `${name.padEnd(22)} ${String(t.asked).padStart(5)} ${String(t.right).padStart(8)} ${String(t.wrong).padStart(8)} ${String(t.refused).padStart(8)}  ${Math.round((100 * t.refused) / t.asked)}%`;
    const sum = [...table.values()].reduce((s, t) => ({ asked: s.asked + t.asked, right: s.right + t.right, wrong: s.wrong + t.wrong, refused: s.refused + t.refused }), { asked: 0, right: 0, wrong: 0, refused: 0 });
    process.stdout.write(`\n${'template'.padEnd(22)} asked ok-right ok-WRONG  refused\n${[...table.entries()].map(([k, t]) => line(k, t)).join('\n')}\n${line('TOTAL', sum)}\nseeds ${SEEDS.join(',')}; ${total} questions; ${((Date.now() - started) / 1000).toFixed(1)} s\n`);
    if (process.env['INVARIANT_SHOW']) process.stdout.write(wrong.join('\n') + '\n');
    if (process.env['INVARIANT_DUMP']) fs.writeFileSync(process.env['INVARIANT_DUMP'], JSON.stringify(dump));
    if (SEEDS.length >= 8) expect(total).toBeGreaterThanOrEqual(1200);
    expect(broken.slice(0, 20), `seeds ${SEEDS.join(',')}`).toEqual([]);
    expect(wrong.slice(0, 25), `${wrong.length} wrong "ok" answers; seeds ${SEEDS.join(',')}`).toEqual([]);
  }, 200_000);
});

// ───────────────────────── 0.2.4: the structured path, the "last N days" words, and one column name on two tables ─────────────────────────
type Tally = Map<string, { asked: number; right: number; wrong: number; refused: number }>;
const tally = (t: Tally, template: string, verdict: 'right' | 'wrong' | 'refused'): void => { const row = t.get(template) ?? { asked: 0, right: 0, wrong: 0, refused: 0 }; t.set(template, row); row.asked++; row[verdict]++; };
function report(title: string, t: Tally, broken: string[], wrong: string[]): void {
  const line = (n: string, x: { asked: number; right: number; wrong: number; refused: number }): string => `${n.padEnd(24)} ${String(x.asked).padStart(5)} ${String(x.right).padStart(8)} ${String(x.wrong).padStart(8)} ${String(x.refused).padStart(8)}`;
  const sum = [...t.values()].reduce((s, x) => ({ asked: s.asked + x.asked, right: s.right + x.right, wrong: s.wrong + x.wrong, refused: s.refused + x.refused }), { asked: 0, right: 0, wrong: 0, refused: 0 });
  process.stdout.write(`\n== ${title}\n${'template'.padEnd(24)} asked ok-right ok-WRONG  refused\n${[...t.entries()].map(([k, x]) => line(k, x)).join('\n')}\n${line('TOTAL', sum)}\nbroken invariants: ${broken.length}\n`);
  if (process.env['INVARIANT_SHOW']) process.stdout.write([...new Set(broken.map((b) => b.replace(/seed \d+/, 'seed')))].slice(0, 40).join('\n') + '\n' + wrong.slice(0, 40).join('\n') + '\n');
}

interface Atom { op: string; f: Record<string, unknown>; sql: string; link: boolean }
interface Call { template: string; sq: unknown; truth: Q['truth']; /** the key a refusal has to name */ names?: string }

/** every filter op the engine declares, on the counted table and across the link, with the truth in the generator's own SQL */
function structured(db: Db, r: () => number, clock: (typeof CLOCKS)[number], scoped: boolean): Call[] {
  const out: Call[] = [];
  const pick = <T>(xs: T[]): T => xs[Math.floor(r() * xs.length)]!;
  const scope = scoped ? SCOPE : '1=1'; const scopeO = scoped ? "o.kind IN ('public','staff')" : '1=1';
  const P = 'FROM parcels p LEFT JOIN depots d ON d.id = p.depot_id';
  const scalar = (sql: string): number => Number((db.prepare(sql).all()[0] as { n: number | null }).n ?? 0);
  const count = (w = '1=1'): number => scalar(`SELECT count(*) AS n ${P} WHERE ${scope} AND (${w})`);
  const total = (w = '1=1'): number => scalar(`SELECT sum(p.weight) AS n ${P} WHERE ${scope} AND (${w})`);
  const groups = (key: string, label: string, w = '1=1'): Array<[unknown, number]> => (db.prepare(`SELECT ${label} AS l, count(*) AS n ${P} WHERE ${scope} AND (${w}) GROUP BY ${key}`).all() as Array<{ l: unknown; n: number }>).map((x) => [x.l, x.n]);
  const depots = (w: string): number => scalar(`SELECT count(*) AS n FROM depots d WHERE ${scope} AND (${w})`);
  const distinct = (col: string, from = 'parcels'): string[] => (db.prepare(`SELECT DISTINCT ${col} AS v FROM ${from} WHERE ${col} IS NOT NULL AND ${col} <> ''`).all() as Array<{ v: string }>).map((x) => String(x.v));
  const colours = distinct('colour'); const types = distinct('type'); const handlers = distinct('handler'); const codes = distinct('code'); const regions = distinct('region', 'depots'); const names = distinct('name', 'depots');
  const days = ['2026-11-30', '2026-12-01', '2026-12-21', '2026-12-22'];
  const q = (s: string): string => `'${s}'`; const list = (xs: unknown[]): string => xs.map((x) => (typeof x === 'string' ? q(x) : String(x))).join(',');
  const two = (xs: string[]): string[] => [pick(xs), pick(xs)];
  const blank = (c: string): string => `(${c} IS NULL OR ${c} = '')`;
  const maybe = (f: Record<string, unknown>, extra: Record<string, unknown>): Record<string, unknown> => (r() < 0.5 ? { ...f, ...extra } : f);
  const A = (op: string, dimension: string, value: unknown, sql: string): Atom => ({ op, f: { dimension, op, value }, sql: `(${sql})`, link: dimension.startsWith('depot.') });
  const bare = (op: 'empty' | 'present', dimension: string, sql: string): Atom => ({ op, f: maybe({ dimension, op }, { value: null }), sql: `(${sql})`, link: dimension.startsWith('depot.') });
  /** one random atom of one kind */
  const make: Record<string, () => Atom> = {
    eq: () => pick([() => { const v = pick(colours); return A('eq', 'parcel.colour', v, `p.colour = ${q(v)}`); }, () => { const v = pick(types); return A('eq', 'parcel.type', v, `p.type = ${q(v)}`); }, () => { const v = pick(handlers); return A('eq', 'parcel.handler', v, `p.handler = ${q(v)}`); }, () => { const v = pick(codes); return A('eq', 'parcel.code', v, `p.code = ${q(v)}`); }, () => { const v = pick([0, 1]); return A('eq', 'parcel.sealed', v, `p.sealed = ${v}`); }, () => { const v = 1 + Math.floor(r() * 8); return A('eq', 'parcel.weight', v, `p.weight = ${v}`); }, () => { const v = pick(days); return A('eq', 'parcel.packed_on', v, `p.packed_on = ${q(v)}`); }])(),
    'eq-bool': () => { const v = r() < 0.5; return pick([() => A('eq', 'parcel.sealed', v, `p.sealed = ${v ? 1 : 0}`), () => A('eq', 'parcel.checked', v, `p.checked = ${q(v ? 'yes' : 'no')}`), () => A('eq', 'parcel.fragile', v, `p.fragile = ${q(v ? 'true' : 'false')}`), () => A('in', 'parcel.sealed', [v], `p.sealed = ${v ? 1 : 0}`)])(); },
    'neq-bool': () => { const v = r() < 0.5; return pick([() => A('neq', 'parcel.sealed', v, `p.sealed IS NULL OR p.sealed <> ${v ? 1 : 0}`), () => A('neq', 'parcel.fragile', v, `p.fragile IS NULL OR p.fragile <> ${q(v ? 'true' : 'false')}`)])(); },
    in: () => pick([() => { const v = two(colours); return A('in', 'parcel.colour', v, `p.colour IN (${list(v)})`); }, () => { const v = [pick(types)]; return A('in', 'parcel.type', v, `p.type IN (${list(v)})`); }, () => { const v = [1, 2, 3]; return A('in', 'parcel.weight', v, `p.weight IN (${list(v)})`); }])(),
    neq: () => pick([() => { const v = pick(colours); return A('neq', 'parcel.colour', v, `p.colour IS NULL OR p.colour <> ${q(v)}`); }, () => { const v = two(handlers); return A('neq', 'parcel.handler', v, `p.handler IS NULL OR p.handler NOT IN (${list(v)})`); }, () => A('neq', 'parcel.sealed', 1, 'p.sealed IS NULL OR p.sealed <> 1'), () => { const v = [1, 2]; return A('neq', 'parcel.weight', v, `p.weight IS NULL OR p.weight NOT IN (1,2)`); }])(),
    empty: () => pick([() => bare('empty', 'parcel.handler', blank('p.handler')), () => bare('empty', 'parcel.colour', blank('p.colour')), () => bare('empty', 'parcel.sent_at', 'p.sent_at IS NULL'), () => bare('empty', 'parcel.weight', 'p.weight IS NULL')])(),
    present: () => pick([() => bare('present', 'parcel.handler', `NOT ${blank('p.handler')}`), () => bare('present', 'parcel.colour', `NOT ${blank('p.colour')}`), () => bare('present', 'parcel.sent_at', 'p.sent_at IS NOT NULL')])(),
    gt: () => { const v = Math.floor(r() * 8); return pick([() => A('gt', 'parcel.weight', v, `p.weight > ${v}`), () => A('gt', 'parcel.packed_on', '2026-12-01', `p.packed_on > '2026-12-01'`)])(); },
    gte: () => { const v = Math.floor(r() * 8); return pick([() => A('gte', 'parcel.weight', v, `p.weight >= ${v}`), () => A('gte', 'parcel.packed_on', '2026-12-01', `p.packed_on >= '2026-12-01'`)])(); },
    lt: () => { const v = 1 + Math.floor(r() * 8); return pick([() => A('lt', 'parcel.weight', v, `p.weight < ${v}`), () => A('lt', 'parcel.packed_on', '2026-12-01', `p.packed_on < '2026-12-01'`)])(); },
    lte: () => { const v = Math.floor(r() * 8); return pick([() => A('lte', 'parcel.weight', v, `p.weight <= ${v}`), () => A('lte', 'parcel.packed_on', '2026-12-01', `p.packed_on <= '2026-12-01'`)])(); },
    'eq-link': () => pick([() => { const v = pick(regions); return A('eq', 'depot.region', v, `d.region = ${q(v)}`); }, () => { const v = pick(names); return A('eq', 'depot.name', v, `d.name = ${q(v)}`); }, () => A('eq', 'depot.kind', 'closed', `d.kind = 'closed'`)])(),
    'in-link': () => { const v = two(regions); return A('in', 'depot.region', v, `d.region IN (${list(v)})`); },
    'neq-link': () => pick([() => { const v = pick(regions); return A('neq', 'depot.region', v, `d.region IS NULL OR d.region <> ${q(v)}`); }, () => { const v = pick(names); return A('neq', 'depot.name', v, `d.name IS NULL OR d.name <> ${q(v)}`); }])(),
    'empty-link': () => bare('empty', 'depot.region', blank('d.region')),
    'present-link': () => bare('present', 'depot.region', `NOT ${blank('d.region')}`),
    linked: () => ({ op: 'linked', f: maybe(maybe({ op: 'linked', join: 'parcel_to_depot' }, { dimension: '' }), { value: null }), sql: '(d.id IS NOT NULL)', link: true }),
    unlinked: () => ({ op: 'unlinked', f: maybe(maybe({ op: 'unlinked', join: 'parcel_to_depot' }, { dimension: '' }), { value: null }), sql: '(d.id IS NULL)', link: true }),
  };
  const kinds = Object.keys(make);
  const atom = (ks: string[] = kinds): Atom => make[pick(ks)]!();
  const anyOf = (n = 2): { f: Record<string, unknown>; sql: string } => { const xs = Array.from({ length: n }, () => atom()); return { f: maybe({ op: 'any', value: xs.map((x) => x.f) }, { dimension: '' }), sql: `(${xs.map((x) => x.sql).join(' OR ')})` }; };
  const add = (template: string, sq: unknown, truth: Q['truth']): void => { out.push({ template, sq, truth }); };
  const M = 'parcel_count';

  for (const k of kinds) for (let i = 0; i < 4; i++) { const a = make[k]!(); add(`s-${k}`, { metric: M, filters: [a.f] }, count(a.sql)); }
  for (let i = 0; i < 20; i++) { const a = atom(); const b = atom(); add('s-and', { metric: M, filters: [a.f, b.f] }, count(`${a.sql} AND ${b.sql}`)); }
  for (let i = 0; i < 30; i++) { const x = anyOf(2 + (i % 2)); add('s-any', { metric: M, filters: [x.f] }, count(x.sql)); }
  for (const k of kinds) { const a = make[k]!(); const b = atom(); add('s-any-each', { metric: M, filters: [{ op: 'any', value: [a.f, b.f] }] }, count(`${a.sql} OR ${b.sql}`)); }
  for (let i = 0; i < 10; i++) { const x = anyOf(); const a = atom(); add('s-any-and', { metric: M, filters: [a.f, x.f] }, count(`${a.sql} AND ${x.sql}`)); }
  for (let i = 0; i < 12; i++) { const a = atom(); add('s-sum', { metric: 'parcel_weight_total', filters: [a.f] }, total(a.sql)); }
  // the counted table is the depot
  for (let i = 0; i < 12; i++) { const a = atom(['eq-link', 'in-link', 'neq-link', 'empty-link', 'present-link']); add('s-parent', { metric: 'depot_count', filters: [a.f] }, depots(a.sql)); }
  const have = (child: string, childSql: string, w = '1=1'): number => scalar(`SELECT count(*) AS n FROM depots o WHERE ${scopeO} AND (${w}) AND EXISTS (SELECT 1 ${P} WHERE p.depot_id = o.id AND ${scope} AND ${child === 'parcel_sealed_count' ? 'p.sealed = 1' : '1=1'} AND (${childSql}))`);
  const exists = (child: string, filters?: unknown[]): Record<string, unknown> => ({ join: 'parcel_to_depot', metric: child, ...(filters ? { filters } : {}) });
  for (const k of kinds) { const a = make[k]!(); add('s-exists', { metric: 'depot_count', exists: exists(M, [a.f]) }, have(M, a.sql)); }
  for (let i = 0; i < 10; i++) { const x = anyOf(); add('s-exists-any', { metric: 'depot_count', exists: exists(M, [x.f]) }, have(M, x.sql)); }
  for (let i = 0; i < 6; i++) { const a = atom(); add('s-exists-phrase', { metric: 'depot_count', exists: exists('parcel_sealed_count', [a.f]) }, have('parcel_sealed_count', a.sql)); }
  add('s-exists', { metric: 'depot_count', exists: exists(M) }, have(M, '1=1'));
  for (let i = 0; i < 6; i++) { const a = atom(); const v = pick(regions); add('s-exists-parent', { metric: 'depot_count', filters: [{ dimension: 'depot.region', op: 'eq', value: v }], exists: exists(M, [a.f]) }, have(M, a.sql, `o.region = '${v}'`)); }
  // groups, by name and by key
  for (let i = 0; i < 6; i++) {
    const a = atom();
    add('s-group', { metric: M, filters: [a.f], groupBy: ['parcel.colour'] }, groups('p.colour', 'p.colour', a.sql));
    add('s-group-link', { metric: M, filters: [a.f], groupBy: ['depot.region'] }, groups('d.region', 'd.region', a.sql));
    add('s-group-link', { metric: M, filters: [a.f], groupBy: ['depot.name'] }, groups('d.name', 'd.name', a.sql));
    add('s-keyed', { metric: M, filters: [a.f], groupBy: ['depot.name'], keyed: ['depot.name'] }, groups('d.id', 'd.name', a.sql));
  }
  // a period, on either date column, with and without kind / label
  const local = (c: string): string => (c === 'packed_on' ? 'p.packed_on' : `date(p.sent_at, '${clock.offset}')`);
  for (let i = 0; i < 8; i++) {
    const c = i % 2 ? 'sent_at' : 'packed_on'; const from = pick(['2026-11-01', '2026-12-01', '2026-12-21']); const to = pick(['2026-12-21', '2026-12-22', '2026-12-23']);
    const time = { from, to, ...(c === 'sent_at' ? { dimension: 'parcel.sent_at' } : {}), ...(i % 4 < 2 ? { kind: 'explicit', label: 'explicit range' } : {}) };
    add('s-time', { metric: M, time }, count(`${local(c)} BETWEEN '${from}' AND '${to}'`));
  }

  // a call that lacks what its op needs, or names what is not there: a refusal with a reason, never a crash
  const ok = { dimension: 'parcel.colour', op: 'eq', value: colours[0] };
  const bad: unknown[] = [
    ...['eq', 'in', 'neq', 'gt', 'gte', 'lt', 'lte'].map((op) => ({ metric: M, filters: [{ dimension: 'parcel.weight', op }] })),
    { metric: M, filters: [{ dimension: 'parcel.weight', op: 'in', value: 3 }] },
    ...['linked', 'unlinked'].flatMap((op) => [{ metric: M, filters: [{ op }] }, { metric: M, filters: [{ op, join: 'no_such_join' }] }, { metric: 'depot_count', filters: [{ op, join: 'parcel_to_depot' }] }, { metric: M, filters: [{ op: 'any', value: [ok, { op }] }] }]),
    { metric: M, filters: [{ op: 'any' }] }, { metric: M, filters: [{ op: 'any', value: [ok] }] }, { metric: M, filters: [{ op: 'any', value: [ok, { op: 'any', value: [ok, ok] }] }] },
    { metric: M, filters: [{ op: 'any', value: [ok, null] }] }, { metric: M, filters: [{ op: 'any', value: [ok, { op: 'eq', value: 1 }] }] }, { metric: M, filters: [{ op: 'any', value: [ok, { dimension: 'parcel.colour', op: 'eq' }] }] },
    { metric: M, filters: [{ op: 'eq', value: 'x' }] }, { metric: M, filters: [{ dimension: 'parcel.colour', value: 'x' }] }, { metric: M, filters: [{ dimension: 'parcel.colour', op: 'like', value: 'x' }] },
    { metric: M, filters: [{ op: 'empty' }] }, { metric: M, filters: [{ op: 'present' }] }, { metric: M, filters: [{ dimension: 'parcel.nothing', op: 'eq', value: 'x' }] }, { metric: M, filters: [{ dimension: 'toString', op: 'empty' }] },
    { metric: M, filters: [null] }, { metric: M, filters: ok }, { metric: M, groupBy: 'parcel.colour' }, { metric: M, keyed: ['depot.name'] }, { metric: 'constructor' }, {}, null,
    { metric: 'depot_count', exists: {} }, { metric: 'depot_count', exists: { join: 'parcel_to_depot' } }, { metric: 'depot_count', exists: { metric: M } }, { metric: M, exists: { join: 'parcel_to_depot', metric: M } },
    { metric: 'depot_count', exists: { join: 'parcel_to_depot', metric: M, filters: [{ dimension: 'parcel.colour', op: 'eq' }] } },
    { metric: 'depot_count', time: { from: '2026-12-01', to: '2026-12-02' } }, { metric: M, time: { from: '2026-12-02', to: '2026-12-01' } }, { metric: M, time: { from: '2026-12-01', to: '2026-12-02', zone: 'Mars/Olympus' } },
    { metric: 'parcel_weight_total', time: { from: '2026-12-01', to: '2026-12-02', dimension: 'parcel.sent_at' } }, { metric: M, limit: 0 },
  ];
  for (const sq of bad) add('s-missing-or-invalid', sq, null);

  // a key the engine does not read (misspelled, unknown, or meaningless for its op) is a refusal that names it, never an answer without it
  const c = colours[0]!; const day = { from: '2026-12-01', to: '2026-12-02' };
  const f = (extra: Record<string, unknown>): Record<string, unknown> => ({ metric: M, filters: [{ ...ok, ...extra }] });
  const extras: Array<[string, unknown]> = [
    ...['filter', 'Filters', 'where', 'groupby', 'group_by', 'group', 'orderby', 'order_by', 'Limit', 'times', 'date', 'exist', 'key'].map((k): [string, unknown] => [k, { metric: M, [k]: k === 'filter' || k === 'Filters' || k === 'where' ? [ok] : k.toLowerCase().startsWith('group') ? ['parcel.colour'] : 1 }]),
    ...['Dimension', 'field', 'column', 'values', 'val', 'operator', 'negate', 'not'].map((k): [string, unknown] => [k, f({ [k]: c })]),
    ['join', f({ join: 'parcel_to_depot' })],
    ['value', { metric: M, filters: [{ op: 'linked', join: 'parcel_to_depot', value: 'Harbor' }] }], ['value', { metric: M, filters: [{ dimension: 'parcel.handler', op: 'empty', value: 'x' }] }],
    ['dimension', { metric: M, filters: [{ op: 'unlinked', join: 'parcel_to_depot', dimension: 'depot.region' }] }], ['dimension', { metric: M, filters: [{ op: 'any', dimension: 'parcel.colour', value: [ok, ok] }] }],
    ['negate', { metric: M, filters: [{ op: 'any', value: [ok, { ...ok, negate: true }] }] }], ['values', { metric: M, filters: [{ op: 'any', value: [ok, ok], values: [c] }] }],
    ...['start', 'end', 'From', 'timezone', 'zon', 'field'].map((k): [string, unknown] => [k, { metric: M, time: { ...day, [k]: 'UTC' } }]),
    ['desc', { metric: M, groupBy: [{ dimension: 'parcel.colour', desc: true }] }], ['dimension', { metric: M, groupBy: [{ dimension: 'parcel.colour' }] }], ['dimension', { metric: M, groupBy: ['depot.name'], keyed: [{ dimension: 'depot.name' }] }],
    ...['filter', 'where', 'on', 'groupBy'].map((k): [string, unknown] => [k, { metric: 'depot_count', exists: { join: 'parcel_to_depot', metric: M, [k]: [ok] } }]),
    ['field', { metric: 'depot_count', exists: { join: 'parcel_to_depot', metric: M, filters: [{ ...ok, field: c }] } }],
    ['time', { metric: M, time: false }], ['exists', { metric: 'depot_count', exists: false }],
  ];
  for (const [key, sq] of extras) out.push({ template: 's-unknown-key', sq, truth: null, names: key });
  return out;
}

describe.runIf(sqlite)('invariants over the structured path (data_sql, nexus-ontology query)', () => {
  it('every op, on the counted table and across the link: never a throw, ok is the truth, a bad call is refused with a reason, the MCP schema takes every good call', async () => {
    const t: Tally = new Map(); const broken: string[] = []; const wrong: string[] = [];
    for (const [i, seed] of SEEDS.entries()) {
      const scoped = i % 4 >= 2; const { file, ont, db, r } = await build(seed + 1000, scoped); const clock = CLOCKS[i % CLOCKS.length]!;
      const source = await SqliteSource.open(file);
      const engine = new OntologyEngine({ ontology: loadOntology(ont), source, now: new Date(clock.now), timezone: clock.timezone } as EngineOptions);
      const server = createOntologyMCP(undefined, async () => engine, { readOnly: true }); const client = new Client({ name: 't', version: '0' });
      const [a, b] = InMemoryTransport.createLinkedPair(); await Promise.all([server.connect(a), client.connect(b)]);
      const schema = (await client.listTools()).tools.find((x) => x.name === 'data_sql')!.inputSchema as any;
      const required: string[] = schema.properties.semantic_query.properties.filters.items.required ?? [];
      for (const c of structured(db, r, clock, scoped)) {
        const said = JSON.stringify(c.sq); const at = `seed ${seed} [${c.template}] ${said}`;
        let ans: Answer | undefined;
        try { ans = await engine.run(c.sq as never); } catch (e) { broken.push(`throw ${at}: ${(e as Error).message}`); tally(t, c.template, 'refused'); }
        if (ans) {
          const verdict = judge({ template: c.template, q: said, truth: c.truth }, ans); tally(t, c.template, verdict);
          if (verdict === 'wrong') wrong.push(`${at} -> ${JSON.stringify(ans.rows.map((x) => Object.values(x))).slice(0, 80)} truth ${JSON.stringify(c.truth).slice(0, 80)}`);
          if (ans.status !== 'ok' && (ans.rows.length || !ans.reason || ans.reason === 'source_error')) broken.push(`refusal without a proper reason (${String(ans.reason)}) ${at}: ${ans.summary.slice(0, 120)}`);
          if (c.names && ans.status !== 'ok' && !ans.summary.includes(c.names)) broken.push(`the refusal does not name "${c.names}" ${at}: ${ans.summary.slice(0, 160)}`);
          if (ans.definitionsUsed.some((d) => !d.id || /undefined/.test(d.definition))) broken.push(`empty or undefined definition ${at}: ${JSON.stringify(ans.definitionsUsed).slice(0, 160)}`);
        }
        if (c.truth !== null) {
          const missing = required.filter((k) => ((c.sq as any).filters ?? []).some((f: any) => !(k in f)));
          if (missing.length) broken.push(`the declared schema requires ${missing.join(',')} ${at}`);
        }
        if (c.sq === null) continue;
        const res = await client.callTool({ name: 'data_sql', arguments: { semantic_query: c.sq as never } }).catch((e: Error) => ({ isError: true, content: [{ type: 'text', text: e.message }] }));
        const text = (res.content as Array<{ text: string }>)[0]!.text;
        if (/Cannot read|is not a function|TypeError/.test(text)) broken.push(`mcp crash ${at}: ${text.slice(0, 120)}`);
        else if (c.truth === null) {
          if (!res.isError && (JSON.parse(text) as Answer).status === 'ok') broken.push(`mcp answers ok to a bad call ${at}: ${JSON.stringify((JSON.parse(text) as Answer).rows).slice(0, 80)}`);
          else if (c.names && !text.includes(c.names) && !/semantic_query.*(groupBy|keyed)/s.test(text)) broken.push(`mcp refusal does not name "${c.names}" ${at}: ${text.slice(0, 160)}`);
        } else {
          if (res.isError) broken.push(`mcp rejects a good call ${at}: ${text.slice(0, 140)}`);
          else if (ans && JSON.stringify((JSON.parse(text) as Answer).rows) !== JSON.stringify(ans.rows)) broken.push(`mcp answers differently from run() ${at}`);
        }
      }
      // the arguments of the tool itself: a query key beside `semantic_query`, or a misspelled `source`, is not dropped either
      for (const extra of [{ filters: [{ dimension: 'parcel.colour', op: 'eq', value: 'red' }] }, { sources: 'other' }]) {
        const res = await client.callTool({ name: 'data_sql', arguments: { semantic_query: { metric: 'parcel_count' }, ...extra } }).catch((e: Error) => ({ isError: true, content: [{ type: 'text', text: e.message }] }));
        if (!res.isError) broken.push(`mcp drops the argument ${Object.keys(extra)[0]} (seed ${seed})`);
      }
      // the declared schema says so wherever the engine refuses an unknown key
      const q = schema.properties.semantic_query;
      for (const [where, at] of Object.entries({ arguments: schema, semantic_query: q, filter: q.properties.filters.items, time: q.properties.time, exists: q.properties.exists, 'exists filter': q.properties.exists.properties.filters.items })) {
        const node = (at as { $ref?: string }).$ref ? (at as { $ref: string }).$ref.split('/').slice(1).reduce((n: any, k) => n[k], schema) : (at as any);
        if (node.additionalProperties !== false) broken.push(`the schema allows additional properties: ${where} (seed ${seed})`);
      }
      await client.close(); source.close(); db.close();
    }
    report('structured path', t, broken, wrong);
    expect(broken.slice(0, 20)).toEqual([]);
    expect(wrong.slice(0, 20), `${wrong.length} wrong "ok" answers`).toEqual([]);
  }, 200_000);
});

/** rows on every day around today, so that a range one day too long or too short shows */
async function buildDays(seed: number, today: string): Promise<{ file: string; ont: string; db: Db }> {
  const r = rng(seed); const { DatabaseSync } = await loadSqlite() as unknown as { DatabaseSync: new (p: string, o?: { readOnly?: boolean }) => Db };
  const file = path.join(dir, `days${seed}.sqlite`); const w = new DatabaseSync(file);
  w.exec(`CREATE TABLE depots (id INTEGER PRIMARY KEY, name TEXT, region TEXT, kind TEXT);
CREATE TABLE parcels (id INTEGER PRIMARY KEY, depot_id INTEGER, code TEXT, colour TEXT, type TEXT, handler TEXT, sealed INTEGER, checked TEXT, fragile TEXT, weight INTEGER, packed_on TEXT, sent_at TEXT);`);
  w.prepare('INSERT INTO depots VALUES (?,?,?,?)').run(1, 'Harbor', 'north', 'public');
  w.exec('ALTER TABLE parcels ADD COLUMN scanned_ms INTEGER; ALTER TABLE parcels ADD COLUMN sent_ms INTEGER;');
  const par = w.prepare('INSERT INTO parcels VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)'); let id = 0;
  /** one instant, written one of the ways ISO 8601 and databases write it */
  const written = (ms: number): string => {
    const at = (hours: number): string => new Date(ms + hours * 3_600_000).toISOString().slice(0, 19);
    const ways = [`${at(0)}Z`, `${at(0)}.000Z`, `${at(0)}+00:00`, `${at(5.5)}+05:30`, `${at(-8)}-08:00`, `${at(13)}+13:00`, `${at(0).replace('T', ' ')}`, `${at(0).replace('T', ' ')}+00`, `${at(9)}+09`];
    return ways[Math.floor(r() * ways.length)]!;
  };
  for (let offset = -130; offset <= 3; offset++) {
    const day = new Date(Date.parse(`${today}T00:00:00Z`) + offset * 86400000).toISOString().slice(0, 10);
    for (let n = 1 + Math.floor(r() * 3); n > 0; n--) {
      // (no instants before the last change of summer time: the truth below is written with one fixed offset)
      // the first and the last moment of a day turn up often
      const hour = [0, 23, 12][Math.floor(r() * 3)]!; const ms = offset > -50 ? Date.parse(`${day}T00:30:00Z`) + (r() < 0.6 ? hour : Math.floor(r() * 24)) * 3_600_000 : null; id++;
      par.run(id, 1, `AB-${id}`, 'red', 'crate', 'Ava Stone', r() < 0.5 ? 1 : 0, 'yes', 'false', 1, day, ms === null ? null : written(ms), ms, ms);
    }
  }
  const o = plain(); (o.dimensions as Record<string, unknown>)['parcel.scanned_ms'] = { entity: 'parcel', column: 'scanned_ms', type: 'date', format: 'epoch_ms', synonyms: ['scanned ms'] };
  w.close(); const ont = path.join(dir, `days${seed}.json`); fs.writeFileSync(ont, JSON.stringify(o, null, 2));
  return { file, ont, db: new DatabaseSync(file, { readOnly: true }) };
}

describe.runIf(sqlite)('invariants over "the last N days / weeks / months"', () => {
  it('N days are the N calendar days that end today in the zone; the answer states the range and the zone', async () => {
    const t: Tally = new Map(); const broken: string[] = []; const wrong: string[] = [];
    const clocks = [...CLOCKS, { timezone: 'UTC', now: '2026-12-23T04:00:00Z', offset: '+0 hours', today: '2026-12-23' }];
    for (const [i, seed] of SEEDS.entries()) {
      const clock = clocks[i % clocks.length]!; const today = clock.today; const { file, ont, db } = await buildDays(seed, today);
      const source = await SqliteSource.open(file);
      const engine = new OntologyEngine({ ontology: loadOntology(ont), source, now: new Date(clock.now), timezone: clock.timezone } as EngineOptions);
      const day = (o: number): string => new Date(Date.parse(`${today}T00:00:00Z`) + o * 86400000).toISOString().slice(0, 10);
      const local = (c: string): string => (c === 'packed' ? 'packed_on' : `date(sent_ms / 1000, 'unixepoch', '${clock.offset}')`);
      const count = (c: string, from: string, to: string): number => Number((db.prepare(`SELECT count(*) AS n FROM parcels WHERE ${local(c)} BETWEEN '${from}' AND '${to}'`).all()[0] as { n: number }).n);
      const qs: Array<{ template: string; q: string; truth: number | null }> = [];
      const add = (template: string, q: string, truth: number | null): void => { qs.push({ template, q, truth }); };
      for (const verb of ['packed', 'sent']) {
        for (const n of [1, 2, 7, 30]) {
          const truth = count(verb, day(1 - n), day(0)); const unit = n === 1 ? 'day' : 'days';
          for (const lead of ['in the last', 'in the past', 'over the past', 'within the last', 'during the last']) add(`t-days-${n}`, `how many parcels ${verb} ${lead} ${n} ${unit}`, truth);
        }
        add('t-days-7', `how many parcels ${verb} in the last seven days`, count(verb, day(-6), day(0)));
        for (const q of ['last day', 'in the last day', 'in the past day', 'over the past day', 'in the last days']) add('t-bare-day', `how many parcels ${verb} ${q}`, null);
        add('t-previous', `how many parcels ${verb} previous day`, count(verb, day(-1), day(-1)));
        add('t-previous', `how many parcels ${verb} in the previous 7 days`, count(verb, day(-7), day(-1)));
        add('t-today', `how many parcels ${verb} today`, count(verb, day(0), day(0)));
        add('t-today', `how many parcels ${verb} yesterday`, count(verb, day(-1), day(-1)));
        const monday = -((new Date(`${today}T00:00:00Z`).getUTCDay() + 6) % 7);
        add('t-weeks', `how many parcels ${verb} last week`, count(verb, day(monday - 7), day(monday - 1)));
        // (0.2.12: a numbered period runs from the same day N units ago to today; the previous N are whole weeks)
        for (const n of [1, 2, 3]) { for (const lead of ['in the last', 'in the past']) add('t-weeks', `how many parcels ${verb} ${lead} ${n} weeks`, count(verb, day(-7 * n), day(0))); add('t-weeks', `how many parcels ${verb} in the previous ${n} weeks`, count(verb, day(monday - 7 * n), day(monday - 1))); }
      }
      const month = (o: number): string => new Date(Date.UTC(Number(today.slice(0, 4)), Number(today.slice(5, 7)) - 1 + o, 1)).toISOString().slice(0, 10);
      const before = new Date(Date.parse(`${month(0)}T00:00:00Z`) - 86400000).toISOString().slice(0, 10);
      add('t-months', 'how many parcels packed last month', count('packed', month(-1), before));
      const sameDay = (n: number): string => { const first = month(-n); const last = new Date(Date.parse(`${month(1 - n)}T00:00:00Z`) - 86400000).getUTCDate(); return `${first.slice(0, 8)}${String(Math.min(Number(today.slice(8)), last)).padStart(2, '0')}`; };
      for (const n of [1, 2, 3]) { for (const lead of ['in the last', 'in the past']) add('t-months', `how many parcels packed ${lead} ${n} months`, count('packed', sameDay(n), today)); add('t-months', `how many parcels packed in the previous ${n} months`, count('packed', month(-n), before)); }
      add('t-huge', 'how many parcels packed in the last 999999999 days', null);
      // a day named in the question, on the date column and on the column of date-times
      for (const verb of ['packed', 'sent']) {
        const n = (w: string): number => Number((db.prepare(`SELECT count(*) AS n FROM parcels WHERE ${w}`).all()[0] as { n: number }).n); const L = local(verb);
        for (const d of [day(0), day(-1), day(-7)]) {
          add('t-on-date', `how many parcels ${verb} on ${d}`, count(verb, d, d)); add('t-on-date', `how many parcels ${verb} ${d}`, count(verb, d, d));
          add('t-before-after', `how many parcels ${verb} before ${d}`, n(`${L} < '${d}'`)); add('t-before-after', `how many parcels ${verb} after ${d}`, n(`${L} > '${d}'`)); add('t-before-after', `how many parcels ${verb} until ${d}`, n(`${L} <= '${d}'`));
          add('t-since', `how many parcels ${verb} since ${d}`, count(verb, d, today));
        }
        add('t-between', `how many parcels ${verb} between ${day(-7)} and ${day(-1)}`, count(verb, day(-7), day(-1))); add('t-between', `how many parcels ${verb} between ${day(0)} and ${day(0)}`, count(verb, day(0), day(0)));
      }
      for (const q of qs) {
        const at = `seed ${seed} [${q.template}] "${q.q}"`;
        let ans: Answer;
        try { ans = await engine.ask(q.q); } catch (e) { broken.push(`throw ${at}: ${(e as Error).message}`); tally(t, q.template, 'refused'); continue; }
        const verdict = judge(q, ans); tally(t, q.template, verdict);
        if (verdict === 'wrong') wrong.push(`${at} -> ${JSON.stringify(ans.rows.map((x) => Object.values(x)))} truth ${q.truth} | ${ans.summary.slice(0, 160)}`);
        if (ans.status !== 'ok' && (ans.rows.length || !(ans.reason || ans.status === 'ambiguous'))) broken.push(`refusal without a reason ${at}`);
        // (a calendar month in UTC keeps its 0.1.x line, without a zone)
        if (ans.status === 'ok' && ans.interpretedTime && !(clock.timezone === 'UTC' && !/day|week/.test(ans.interpretedTime.kind))) {
          const said = ans.interpretation.filter((l) => l.startsWith('time ')).join(' | '); const tm = ans.interpretedTime;
          if (!said.includes(`${tm.from}..${tm.to}`) || !said.includes(clock.timezone)) broken.push(`the interpretation does not state range and zone ${at}: ${said}`);
          if (/^t-days/.test(q.template) && !said.includes('today included')) broken.push(`no "today included" ${at}: ${said}`);
        }
      }
      // the structured path: a condition on a date column is about whole days of the zone; a period too
      const n = (w: string): number => Number((db.prepare(`SELECT count(*) AS n FROM parcels WHERE ${w}`).all()[0] as { n: number }).n);
      const calls: Array<{ template: string; sq: unknown; truth: number | null }> = [];
      for (const [dim, L] of [['parcel.packed_on', 'packed_on'], ['parcel.sent_at', local('sent')], ['parcel.scanned_ms', local('sent')]] as const) {
        const q1 = (template: string, filters: unknown[], truth: number | null): void => { calls.push({ template, sq: { metric: 'parcel_count', filters }, truth }); };
        const F = (op: string, value: unknown): unknown => ({ dimension: dim, op, value });
        for (const d of [day(0), day(-1), day(-7), day(1)]) {
          q1('d-eq', [F('eq', d)], n(`${L} = '${d}'`)); q1('d-neq', [F('neq', d)], n(`${L} IS NULL OR ${L} <> '${d}'`));
          q1('d-before-after', [F('lt', d)], n(`${L} < '${d}'`)); q1('d-before-after', [F('lte', d)], n(`${L} <= '${d}'`)); q1('d-before-after', [F('gt', d)], n(`${L} > '${d}'`)); q1('d-before-after', [F('gte', d)], n(`${L} >= '${d}'`));
        }
        q1('d-between', [F('gte', day(-7)), F('lte', day(-1))], n(`${L} BETWEEN '${day(-7)}' AND '${day(-1)}'`)); q1('d-between', [F('gte', day(0)), F('lte', day(0))], n(`${L} = '${day(0)}'`));
        q1('d-in', [F('in', [day(0), day(-7)])], n(`${L} IN ('${day(0)}','${day(-7)}')`)); q1('d-any', [{ op: 'any', value: [F('eq', day(0)), F('lt', day(-30))] }], n(`${L} = '${day(0)}' OR ${L} < '${day(-30)}'`));
        for (const bad of ['yesterday', '2026-02-30', '2026-13-01', '2026-12', `${day(0)}T09:00:00Z`]) q1('d-not-a-day', [F('eq', bad)], null);
      }
      for (const [from, to] of [[day(0), day(0)], [day(-7), day(-1)], [day(-1), day(0)]] as const) for (const [dimension, L] of [['parcel.packed_on', 'packed_on'], ['parcel.sent_at', local('sent')]] as const) calls.push({ template: 'd-period', sq: { metric: 'parcel_count', time: { from, to, dimension } }, truth: n(`${L} BETWEEN '${from}' AND '${to}'`) });
      calls.push({ template: 'd-not-a-day', sq: { metric: 'parcel_count', time: { from: '2026-02-30', to: '2026-03-02' } }, truth: null });
      for (const c of calls) {
        const at = `seed ${seed} ${clock.timezone} [${c.template}] ${JSON.stringify(c.sq)}`;
        let ans: Answer;
        try { ans = await engine.run(c.sq as never); } catch (e) { broken.push(`throw ${at}: ${(e as Error).message}`); tally(t, c.template, 'refused'); continue; }
        const verdict = judge({ template: c.template, q: at, truth: c.truth }, ans); tally(t, c.template, verdict);
        if (verdict === 'wrong') wrong.push(`${at} -> ${JSON.stringify(ans.rows.map((x) => Object.values(x)))} truth ${c.truth}`);
        if (ans.status !== 'ok' && (!ans.reason || ans.reason === 'source_error')) broken.push(`refusal without a proper reason (${String(ans.reason)}) ${at}: ${ans.summary.slice(0, 140)}`);
      }
      source.close(); db.close();
    }
    report('time', t, broken, wrong);
    expect(broken.slice(0, 20)).toEqual([]);
    expect(wrong.slice(0, 20), `${wrong.length} wrong "ok" answers`).toEqual([]);
  }, 200_000);
});

/**
 * Both tables have a column of the same meaning with different values: depot.status (active, closed, hold) and parcel.status (queued, shipped, hold); both have a name.
 * Three shapes: the same column name; another column name with the shared synonym; the parcel's column with no value list.
 */
async function buildSame(seed: number, shape: number): Promise<{ file: string; ont: string; db: Db; column: string; title: string }> {
  const r = rng(seed); const pick = <T>(xs: T[]): T => xs[Math.floor(r() * xs.length)]!;
  const { DatabaseSync } = await loadSqlite() as unknown as { DatabaseSync: new (p: string, o?: { readOnly?: boolean }) => Db };
  const file = path.join(dir, `same${seed}.sqlite`); const w = new DatabaseSync(file); const column = shape === 1 ? 'state' : 'status'; const title = shape === 1 ? 'title' : 'name';
  w.exec(`CREATE TABLE depots (id INTEGER PRIMARY KEY, ${title} TEXT, ${column} TEXT); CREATE TABLE parcels (id INTEGER PRIMARY KEY, depot_id INTEGER, ${title} TEXT, status TEXT);`);
  const dep = w.prepare('INSERT INTO depots VALUES (?,?,?)'); for (const [i, n] of ['Harbor', 'Mill', 'Quarry', 'Orchard'].entries()) dep.run(i + 1, n, ['active', 'closed', 'hold', 'active'][i]!);
  const par = w.prepare('INSERT INTO parcels VALUES (?,?,?,?)'); for (let i = 1; i <= 60; i++) par.run(i, r() < 0.1 ? null : 1 + Math.floor(r() * 4), pick(['Kite', 'Lark', 'Wren']), r() < 0.1 ? null : pick(['queued', 'shipped', 'hold']));
  w.close();
  const values = { values: { sample: true } };
  const o = {
    version: 1, name: 'depots and parcels (invented)',
    entities: { depot: { table: 'depots', primaryKey: 'id', synonyms: ['depot', 'depots'] }, parcel: { table: 'parcels', primaryKey: 'id', synonyms: ['parcel', 'parcels'] } },
    joins: { parcel_to_depot: { from: 'parcel', to: 'depot', on: [{ left: 'depot_id', right: 'id' }], cardinality: 'many_to_one' } },
    dimensions: {
      'depot.name': { entity: 'depot', column: title, type: 'string', synonyms: ['depot'], ...values },
      [`depot.${column}`]: { entity: 'depot', column, type: 'string', synonyms: ['status', 'depot status'], ...values },
      'parcel.name': { entity: 'parcel', column: title, type: 'string', synonyms: ['parcel name', ...(shape === 1 ? ['name'] : [])], ...values },
      'parcel.status': { entity: 'parcel', column: 'status', type: 'string', synonyms: ['status', 'parcel status'], ...(shape === 2 ? {} : values) },
    },
    metrics: { parcel_count: { base: 'parcel', agg: 'count', synonyms: ['parcels', 'number of parcels'] }, depot_count: { base: 'depot', agg: 'count', synonyms: ['depots', 'number of depots'] } },
  };
  const ont = path.join(dir, `same${seed}.json`); fs.writeFileSync(ont, JSON.stringify(o, null, 2));
  return { file, ont, db: new DatabaseSync(file, { readOnly: true }), column, title };
}

describe.runIf(sqlite)('invariants over one column name on two tables', () => {
  it('a bare value only the linked table has is not answered with it; naming the linked thing still is', async () => {
    const t: Tally = new Map(); const broken: string[] = []; const wrong: string[] = [];
    for (const [i, seed] of SEEDS.entries()) {
      const { file, ont, db, column, title } = await buildSame(seed, i % 3);
      const source = await SqliteSource.open(file); const engine = new OntologyEngine({ ontology: loadOntology(ont), source, timezone: 'UTC' } as EngineOptions);
      const n = (w: string): number => Number((db.prepare(`SELECT count(*) AS n FROM parcels p LEFT JOIN depots d ON d.id = p.depot_id WHERE ${w}`).all()[0] as { n: number }).n);
      const has = (dw: string, pw = '1=1'): number => Number((db.prepare(`SELECT count(*) AS n FROM depots d WHERE ${dw} AND EXISTS (SELECT 1 FROM parcels p WHERE p.depot_id = d.id AND ${pw})`).all()[0] as { n: number }).n);
      const D = `d.${column}`; const qs: Array<{ template: string; q: string; truth: number | null }> = [];
      const add = (template: string, q: string, truth: number | null): void => { qs.push({ template, q, truth }); };
      for (const v of ['queued', 'shipped']) {
        add('c-child-value', `how many ${v} parcels`, n(`p.status = '${v}'`)); add('c-child-value', `how many parcels ${v}`, n(`p.status = '${v}'`)); add('c-child-value', `how many parcels with status ${v}`, n(`p.status = '${v}'`));
        add('c-child-value', `how many parcels not ${v}`, n(`p.status IS NULL OR p.status <> '${v}'`));
      }
      for (const v of ['active', 'closed']) {
        for (const q of [`how many ${v} parcels`, `how many parcels ${v}`, `${v} parcels`, `number of ${v} parcels`, `how many parcels with status ${v}`, `how many parcels that are ${v}`, `how many parcels not ${v}`, `how many parcels except ${v}`, `how many ${v} or queued parcels`, `how many parcels in ${v}`, `how many ${v} parcels in depot Harbor`]) add('c-parent-value-bare', q, null);
        for (const q of [`how many parcels in ${v} depots`, `parcels of ${v} depots`, `how many parcels from ${v} depots`, `how many parcels in depots that are ${v}`, `how many parcels in ${v} depot`, `how many parcels with depot status ${v}`, `how many parcels whose depot is ${v}`, `how many parcels in depots which are currently ${v}`, `how many parcels that belong to an ${v} depot`]) add('c-parent-named', q, n(`${D} = '${v}'`));
        for (const q of [`how many parcels ${v} in depots`, `how many parcels with ${v} status`, `how many ${v} status parcels`]) add('c-parent-value-bare', q, null);
        add('c-parent-named', `how many parcels not in ${v} depots`, n(`${D} IS NULL OR ${D} <> '${v}'`));
        add('c-parent-named', `how many queued parcels in ${v} depots`, n(`p.status = 'queued' AND ${D} = '${v}'`));
        add('c-parent-subject', `how many ${v} depots have parcels`, has(`${D} = '${v}'`));
        add('c-parent-subject', `how many ${v} depots have queued parcels`, has(`${D} = '${v}'`, `p.status = 'queued'`));
        add('c-parent-subject-bare', `how many depots have ${v} parcels`, null);
        add('c-counted-depot', `how many ${v} depots`, Number((db.prepare(`SELECT count(*) AS n FROM depots d WHERE ${D} = '${v}'`).all()[0] as { n: number }).n));
      }
      add('c-parent-named', 'how many parcels in active or closed depots', n(`${D} IN ('active','closed')`));
      add('c-parent-named', 'how many parcels in depots that are closed or active', n(`${D} IN ('active','closed')`));
      // after another thing's name the clause may be the parcels' own
      add('c-parent-value-bare', 'how many parcels in depot Harbor that are active', null);
      add('c-parent-value-bare', 'how many active parcels in active depots', null);
      add('c-both', 'how many hold parcels', n(`p.status = 'hold'`)); add('c-both', 'how many parcels on hold', n(`p.status = 'hold'`)); add('c-both', 'how many parcels in hold depots', n(`${D} = 'hold'`));
      for (const q of ['how many parcels in Harbor', 'how many parcels from Harbor', 'how many parcels in the Harbor depot', 'parcels in depot Harbor', 'how many parcels for Harbor', 'how many parcels at Harbor', 'how many Harbor parcels']) add('c-parent-name', q, n(`d.${title} = 'Harbor'`));
      for (const q of ['how many parcels not in Harbor', 'how many parcels are not in Harbor', 'parcels not from Harbor']) add('c-parent-name', q, n(`d.${title} IS NULL OR d.${title} <> 'Harbor'`));
      add('c-parent-value-bare', 'how many parcels with name Harbor', null);
      add('c-child-name', 'how many parcels in Kite', n(`p.${title} = 'Kite'`)); add('c-child-name', 'how many Kite parcels', n(`p.${title} = 'Kite'`));
      for (const q of qs) {
        const at = `seed ${seed} shape ${i % 3} [${q.template}] "${q.q}"`;
        let ans: Answer;
        try { ans = await engine.ask(q.q); } catch (e) { broken.push(`throw ${at}: ${(e as Error).message}`); tally(t, q.template, 'refused'); continue; }
        const verdict = judge(q, ans); tally(t, q.template, verdict);
        if (verdict === 'wrong') wrong.push(`${at} -> ${JSON.stringify(ans.rows.map((x) => Object.values(x)))} truth ${q.truth} | ${ans.summary.slice(0, 160)}`);
        if (verdict === 'refused' && process.env['INVARIANT_REFUSALS']?.split(',').includes(q.template)) process.stdout.write(`R ${at} ${ans.status}/${ans.reason ?? ''} ${ans.summary.slice(0, 200)}\n`);
        if (ans.status !== 'ok' && (ans.rows.length || !(ans.reason || ans.status === 'ambiguous'))) broken.push(`refusal without a reason ${at}`);
      }
      source.close(); db.close();
    }
    report('one column name on two tables', t, broken, wrong);
    expect(broken.slice(0, 20)).toEqual([]);
    expect(wrong.slice(0, 20), `${wrong.length} wrong "ok" answers`).toEqual([]);
  }, 200_000);
});

// ───────────────────────── 0.2.5: every grammar word as a value; stray MCP arguments; empty lists and unreadable dates ─────────────────────────
/** every word the engine may skip as grammar, read from the engine's own lists, plus the two that left them in 0.2.5 */
const WORDS = [...new Set([...STOP, ...FILLER, 'existing', 'overall'])];
type Where = 'counted' | 'linked' | 'nowhere';

/** a database where `w` is a value of the counted table's column, only of the linked table's, or of none */
async function buildWord(n: number, w: string, at: Where): Promise<{ file: string; ont: string; db: Db }> {
  const { DatabaseSync } = await loadSqlite() as unknown as { DatabaseSync: new (p: string, o?: { readOnly?: boolean }) => Db };
  const file = path.join(dir, `w${n}.sqlite`); const d = new DatabaseSync(file);
  d.exec('CREATE TABLE depots (id INTEGER PRIMARY KEY, mode TEXT); CREATE TABLE parcels (id INTEGER PRIMARY KEY, depot_id INTEGER, status TEXT, kind TEXT, colour TEXT);');
  const dep = d.prepare('INSERT INTO depots VALUES (?,?)'); ['public', 'staff', at === 'linked' ? w : 'public'].forEach((m, i) => dep.run(i + 1, m));
  const par = d.prepare('INSERT INTO parcels VALUES (?,?,?,?,?)');
  d.exec('BEGIN');
  for (let i = 1; i <= 24; i++) par.run(i, i % 11 === 0 ? null : 1 + (i % 3), i % 7 === 0 ? null : at === 'counted' && i % 4 === 1 ? w : i % 2 ? 'open' : 'closed', i % 3 ? 'crate' : 'drum', i % 5 < 2 ? 'red' : 'blue');
  d.exec('COMMIT'); d.close();
  const values = { values: { sample: true } };
  const o = {
    version: 1, name: 'parcels (invented)',
    entities: { depot: { table: 'depots', primaryKey: 'id', synonyms: ['depot', 'depots'] }, parcel: { table: 'parcels', primaryKey: 'id', synonyms: ['parcel', 'parcels'] } },
    joins: { parcel_to_depot: { from: 'parcel', to: 'depot', on: [{ left: 'depot_id', right: 'id' }], cardinality: 'many_to_one' } },
    dimensions: {
      'depot.mode': { entity: 'depot', column: 'mode', type: 'string', synonyms: ['depot mode'], ...values },
      'parcel.status': { entity: 'parcel', column: 'status', type: 'string', synonyms: ['status'], ...values },
      'parcel.kind': { entity: 'parcel', column: 'kind', type: 'string', synonyms: ['type'], ...values },
      'parcel.colour': { entity: 'parcel', column: 'colour', type: 'string', synonyms: ['colour'], ...values },
    },
    metrics: { parcel_count: { base: 'parcel', agg: 'count', synonyms: ['parcels', 'number of parcels'] } },
  };
  const ont = path.join(dir, `w${n}.json`); fs.writeFileSync(ont, JSON.stringify(o));
  return { file, ont, db: new DatabaseSync(file, { readOnly: true }) };
}

describe.runIf(sqlite)('invariants over every word of FILLER and STOP', () => {
  it('a word that is a value is applied or refused, never dropped; skipped as grammar only where said', async () => {
    const t: Tally = new Map(); const broken: string[] = []; const wrong: string[] = []; let n = 0;
    const only = process.env['INVARIANT_WORDS']?.split(',');
    for (const w of WORDS) for (const at of ['counted', 'linked', 'nowhere'] as Where[]) {
      if (only && !only.includes(w)) continue;
      const { file, ont, db } = await buildWord(++n, w, at);
      const source = await SqliteSource.open(file); const engine = new OntologyEngine({ ontology: loadOntology(ont), source, timezone: 'UTC' } as EngineOptions);
      const num = (where: string): number => Number((db.prepare(`SELECT count(*) AS n FROM parcels p LEFT JOIN depots d ON d.id = p.depot_id WHERE ${where}`).all()[0] as { n: number }).n);
      const col = at === 'linked' ? 'd.mode' : 'p.status'; const lit = `'${w}'`;
      const is = `${col} = ${lit}`; const not = `(${col} IS NULL OR ${col} <> ${lit})`; const RED = "p.colour = 'red'";
      /** position, question, the other conditions of the question, negated */
      const qs: Array<[string, string, string, boolean]> = [
        ['adjective', `how many ${w} parcels`, '1=1', false], ['adjective', `number of ${w} parcels`, '1=1', false],
        ['after-cue', `how many parcels with status ${w}`, '1=1', false], ['after-cue', `how many parcels of type ${w}`, '1=1', false], ['after-cue', `parcels named ${w}`, '1=1', false],
        ['predicate', `how many parcels that are ${w}`, '1=1', false], ['predicate', `parcels which were ${w}`, '1=1', false], ['predicate', `how many parcels are ${w}`, '1=1', false],
        ['final-after-aux', `how many parcels were ${w}`, '1=1', false], ['final-after-aux', `how many parcels have been ${w}`, '1=1', false],
        ['negated', `how many parcels not ${w}`, '1=1', true], ['negated', `how many parcels that are not ${w}`, '1=1', true],
        ['second-condition', `how many ${w} parcels of colour red`, RED, false], ['second-condition', `how many red parcels with status ${w}`, RED, false], ['second-condition', `how many red parcels were ${w}`, RED, false], ['second-condition', `how many parcels that are ${w} with colour red`, RED, false],
      ];
      // plain grammar around the same word: it must not become a condition
      const plainQs = ['how many parcels', 'how many parcels are there', 'number of parcels', 'how many parcels do we have', 'show me the number of parcels', 'how many of the parcels do we have in total'];
      for (const [position, q, other, negated] of qs) {
        const template = `w-${position}${at === 'nowhere' ? '-novalue' : at === 'linked' ? '-linked' : ''}`; const atq = `[${template}] "${q}"`;
        let a: Answer;
        try { a = await engine.ask(q); } catch (e) { broken.push(`throw ${atq}: ${(e as Error).message}`); tally(t, template, 'refused'); continue; }
        if (a.status !== 'ok') { tally(t, template, 'refused'); if (a.rows.length || !(a.reason || a.status === 'ambiguous')) broken.push(`refusal without a reason ${atq}`); continue; }
        const got = Number(Object.values(a.rows[0] ?? {})[0]);
        const applied = JSON.stringify(a.semanticQuery?.filters ?? []).includes(JSON.stringify(w));
        const said = a.interpretation.some((l) => l.includes(`"${w}"`) && l.includes('grammar'));
        // "are there" / "were there" is the existential idiom even where a column holds "there": the total, and the answer must say how the word was read
        const existential = w === 'there' && /\bparcels (are|were) there$/.test(q);
        const right = at === 'nowhere' || existential ? !applied && said && got === num(other) : applied && got === num(`(${negated ? not : is}) AND (${other})`);
        tally(t, template, right ? 'right' : 'wrong');
        if (!right) wrong.push(`${atq} -> ${got}${applied ? ' applied' : ''}${said ? ' said' : ''}; value: ${num(`(${negated ? not : is}) AND (${other})`)} all: ${num(other)} | ${a.summary.slice(0, 120)}`);
      }
      for (const q of plainQs) {
        const template = `w-plain${at === 'nowhere' ? '-novalue' : ''}`;
        const a = await engine.ask(q);
        if (a.status !== 'ok') { tally(t, template, 'refused'); continue; }
        const right = Number(Object.values(a.rows[0] ?? {})[0]) === num('1=1') && !a.semanticQuery?.filters?.length;
        tally(t, template, right ? 'right' : 'wrong'); if (!right) wrong.push(`[${template} ${at}] value "${w}": "${q}" -> ${a.summary.slice(0, 120)}`);
      }
      source.close(); db.close(); fs.rmSync(file); fs.rmSync(ont);
    }
    report('grammar words as values', t, broken, wrong);
    if (process.env['INVARIANT_SHOW']) process.stdout.write(wrong.join('\n') + '\n');
    if (process.env['INVARIANT_DUMP_WORDS']) fs.writeFileSync(process.env['INVARIANT_DUMP_WORDS'], JSON.stringify({ broken, wrong }, null, 1));
    expect(broken.slice(0, 20)).toEqual([]);
    expect(wrong.slice(0, 20), `${wrong.length} wrong "ok" answers`).toEqual([]);
  }, 200_000);
});

describe.runIf(sqlite)('invariants over the arguments of every MCP tool', () => {
  it('a stray argument at the top level is never dropped: an error that names it, and nothing runs', async () => {
    const t: Tally = new Map(); const broken: string[] = [];
    const home = fs.mkdtempSync(path.join(dir, 'home-')); const env = { HOME: home, ONTOLOGY_NO_DEMO: '1', ONTOLOGY_NO_AUDIT: '1' } as NodeJS.ProcessEnv;
    const { file } = await buildWord(90_001, 'open', 'counted');
    await connectSource({ kind: 'sqlite', path: file, env, cwd: home, name: 'strays' });
    const other = path.join(dir, 'other.sqlite'); fs.copyFileSync(file, other);
    const server = createOntologyMCP(undefined, undefined, { env, readOnly: false }); const client = new Client({ name: 't', version: '0' });
    const [a, b] = InMemoryTransport.createLinkedPair(); await Promise.all([server.connect(a), client.connect(b)]);
    const tools = (await client.listTools()).tools;
    /** the real arguments of each tool: without the stray one, each call is a good one */
    const real: Record<string, Record<string, unknown>> = {
      data_describe: { source: 'strays' }, data_query: { question: 'how many parcels', source: 'strays' }, data_sql: { semantic_query: { metric: 'parcel_count' }, source: 'strays' },
      data_proposals: { source: 'strays' }, data_detect: { dir: fs.mkdtempSync(path.join(dir, 'look-')) }, data_propose: { kind: 'add_synonym', target: 'metric:parcel_count', change: { synonym: 'packets' }, reason: 'a word the user used', source: 'strays' },
      data_connect: { kind: 'sqlite', path: other, name: 'again', dry_run: true }, data_approve: { name: 'strays' }, data_remove: { name: 'strays' },
    };
    const strays: Array<[string, unknown]> = [['filters', [{ dimension: 'parcel.status', op: 'eq', value: 'open' }]], ['filter', { dimension: 'parcel.status', op: 'eq', value: 'open' }], ['filtres', []], ['time', { from: '2026-12-01', to: '2026-12-02' }], ['groupBy', ['parcel.colour']], ['timezone', 'UTC'], ['zzz_unrelated', 1], ['sources', 'strays'], ['semantic_querry', {}], ['Question', 'x']];
    expect(tools.map((x) => x.name).sort()).toEqual(Object.keys(real).sort());
    for (const tool of tools) if ((tool.inputSchema as { additionalProperties?: unknown }).additionalProperties !== false) broken.push(`tools/list: ${tool.name} does not say additionalProperties: false`);
    // the destructive tool last, so that the others have their source
    for (const name of Object.keys(real)) for (const [key, value] of strays) {
      const res = await client.callTool({ name, arguments: { ...real[name], [key]: value } }).catch((e: Error) => ({ isError: true, content: [{ type: 'text', text: e.message }] }));
      const text = (res.content as Array<{ text: string }>)[0]!.text;
      const okStatus = !res.isError; tally(t, `m-${name}`, okStatus ? 'wrong' : 'refused');
      if (okStatus) broken.push(`mcp ${name} drops "${key}": ${text.slice(0, 100)}`); else if (!text.includes(key)) broken.push(`mcp ${name} does not name "${key}": ${text.slice(0, 160)}`);
    }
    // the good calls still answer, and no stray call did anything (the source is still there for data_remove)
    for (const name of Object.keys(real)) {
      if (name === 'data_propose') continue;
      const res = await client.callTool({ name, arguments: real[name]! });
      if (res.isError) broken.push(`mcp ${name} refuses its good call: ${(res.content as Array<{ text: string }>)[0]!.text.slice(0, 160)}`);
    }
    await client.close();
    report('MCP tool arguments', t, broken, []);
    expect(broken.slice(0, 20)).toEqual([]);
  }, 200_000);
});

describe.runIf(sqlite)('invariants over empty lists and stored dates nobody can read', () => {
  const unreadable = ['unknown', '12/05/2026', 'Dec 5 2026', '2026-02-30', '2026-13-01', '2026-12', 'n/a'];
  const readable = ['2026-12-01', '2026-12-05', '2026-12-05T10:00:00Z', '2026-12-21 08:30:00', '2026-11-30T12:00:00+00', '2025-06-06'];
  async function buildBad(n: number, bad: boolean): Promise<{ file: string; ont: string; db: Db; badCount: number }> {
    const r = rng(n); const pick = <T>(xs: T[]): T => xs[Math.floor(r() * xs.length)]!;
    const { DatabaseSync } = await loadSqlite() as unknown as { DatabaseSync: new (p: string, o?: { readOnly?: boolean }) => Db };
    const file = path.join(dir, `bad${n}.sqlite`); const w = new DatabaseSync(file);
    w.exec('CREATE TABLE depots (id INTEGER PRIMARY KEY, mode TEXT, opened TEXT); CREATE TABLE parcels (id INTEGER PRIMARY KEY, depot_id INTEGER, colour TEXT, weight INTEGER, sealed INTEGER, packed_on TEXT, scanned_ms INTEGER);');
    w.prepare('INSERT INTO depots VALUES (?,?,?)').run(1, 'public', '2026-12-01');
    const par = w.prepare('INSERT INTO parcels VALUES (?,?,?,?,?,?,?)'); let badCount = 0;
    for (let i = 1; i <= 80; i++) { const isBad = bad && r() < 0.3; if (isBad) badCount++; const value = isBad ? pick(unreadable) : r() < 0.08 ? (r() < 0.5 ? null : '') : pick(readable); par.run(i, 1, pick(['red', 'blue']), 1 + Math.floor(r() * 5), i % 2, value, Date.parse('2026-12-05T12:00:00Z')); }
    w.close();
    const o = {
      version: 1, name: 'dated parcels (invented)',
      entities: { depot: { table: 'depots', primaryKey: 'id', synonyms: ['depot', 'depots'] }, parcel: { table: 'parcels', primaryKey: 'id', synonyms: ['parcel', 'parcels'] } },
      joins: { parcel_to_depot: { from: 'parcel', to: 'depot', on: [{ left: 'depot_id', right: 'id' }], cardinality: 'many_to_one' } },
      dimensions: {
        'depot.mode': { entity: 'depot', column: 'mode', type: 'string', synonyms: ['mode'], values: { sample: true } }, 'depot.opened': { entity: 'depot', column: 'opened', type: 'date', synonyms: ['opened'] },
        'parcel.colour': { entity: 'parcel', column: 'colour', type: 'string', synonyms: ['colour'], values: { sample: true } }, 'parcel.weight': { entity: 'parcel', column: 'weight', type: 'number', synonyms: ['weight'] },
        'parcel.sealed': { entity: 'parcel', column: 'sealed', type: 'number', synonyms: ['sealed'] }, 'parcel.packed_on': { entity: 'parcel', column: 'packed_on', type: 'date', synonyms: ['packed on'] },
        'parcel.scanned_ms': { entity: 'parcel', column: 'scanned_ms', type: 'date', format: 'epoch_ms', synonyms: ['scanned ms'] },
      },
      metrics: { parcel_count: { base: 'parcel', agg: 'count', synonyms: ['parcels', 'number of parcels'], time: 'parcel.packed_on' } },
    };
    const ont = path.join(dir, `bad${n}.json`); fs.writeFileSync(ont, JSON.stringify(o));
    return { file, ont, db: new DatabaseSync(file, { readOnly: true }), badCount };
  }
  it('`in []` matches nothing on every column kind; dates that cannot be read are left out and the answer says how many', async () => {
    const t: Tally = new Map(); const broken: string[] = []; const wrong: string[] = [];
    for (const [i, seed] of SEEDS.entries()) {
      const bad = i % 4 !== 3; const zone = i % 2 ? 'Asia/Tokyo' : 'UTC';
      const { file, ont, db, badCount } = await buildBad(seed + 2000, bad);
      const source = await SqliteSource.open(file); const engine = new OntologyEngine({ ontology: loadOntology(ont), source, now: new Date('2026-12-23T04:00:00Z'), timezone: zone } as EngineOptions);
      // the truth: the readable values only, as days of the zone
      const rows = db.prepare('SELECT packed_on AS v FROM parcels').all() as Array<{ v: string | null }>;
      const dayOf = (v: string | null): string | undefined => (v === null || !readable.includes(v) ? undefined : v.length === 10 ? v : new Date(Date.parse(`${v.slice(0, 10)}T${v.slice(11, 19)}Z`) + (zone === 'UTC' ? 0 : 9 * 3_600_000)).toISOString().slice(0, 10));
      const count = (f: (day: string) => boolean): number => rows.filter((x) => { const d = dayOf(x.v); return d !== undefined && f(d); }).length;
      const noteOf = (a: Answer): string => a.warnings.filter((x) => x.includes('packed_on') && /readable date/.test(x)).join(' ');
      const check = (template: string, at: string, a: Answer, truth: number, dated: boolean): void => {
        const got = Number(Object.values(a.rows[0] ?? {})[0]); const note = noteOf(a);
        const right = a.status === 'ok' && got === truth && (dated && badCount ? note.includes(`${badCount} `) : !note);
        tally(t, template, a.status !== 'ok' ? 'refused' : right ? 'right' : 'wrong');
        if (!right) wrong.push(`seed ${seed} ${zone} [${template}] ${at} -> ${a.status}/${a.reason ?? ''} ${got} truth ${truth}; bad ${badCount}; note "${note.slice(0, 80)}" | ${a.summary.slice(0, 120)}`);
      };
      for (const dimension of ['parcel.packed_on', 'parcel.scanned_ms', 'depot.opened', 'parcel.colour', 'parcel.weight', 'parcel.sealed', 'depot.mode']) {
        const run = async (filters: unknown[], truth: number, template: string): Promise<void> => check(template, JSON.stringify(filters), await engine.run({ metric: 'parcel_count', filters } as never), truth, dimension === 'parcel.packed_on');
        await run([{ dimension, op: 'in', value: [] }], 0, 'in-empty');
        await run([{ op: 'any', value: [{ dimension, op: 'in', value: [] }, { dimension: 'parcel.colour', op: 'eq', value: 'red' }] }], Number((db.prepare("SELECT count(*) AS n FROM parcels WHERE colour = 'red'").all()[0] as { n: number }).n), 'in-empty-any');
      }
      for (const [from, to] of [['2026-12-01', '2026-12-31'], ['2026-12-05', '2026-12-05'], ['2025-01-01', '2026-12-31']] as const) {
        check('dated-period', `${from}..${to}`, await engine.run({ metric: 'parcel_count', time: { from, to } } as never), count((d) => d >= from && d <= to), true);
        check('dated-filter', `${from}..${to}`, await engine.run({ metric: 'parcel_count', filters: [{ dimension: 'parcel.packed_on', op: 'gte', value: from }, { dimension: 'parcel.packed_on', op: 'lte', value: to }] } as never), count((d) => d >= from && d <= to), true);
      }
      check('dated-question', 'this month', await engine.ask('how many parcels this month'), count((d) => d.startsWith('2026-12')), true);
      check('dated-question', 'this year', await engine.ask('how many parcels in 2026'), count((d) => d.startsWith('2026')), true);
      check('undated-question', 'all', await engine.ask('how many parcels'), rows.length, false);
      source.close(); db.close();
    }
    report('empty lists and unreadable dates', t, broken, wrong);
    if (process.env['INVARIANT_SHOW']) process.stdout.write(wrong.slice(0, 30).join('\n') + '\n');
    expect(wrong.slice(0, 20), `${wrong.length} wrong "ok" answers`).toEqual([]);
  }, 200_000);
});

// ───────────────────────── 0.2.6: list words as NAMES as well as values, multi-word values, codes before time phrases; one figure only for one reading ─────────────────────────
/** yes/no column names, other column names and synonyms that are (or look like) words of the grammar lists */
const FLAGS_1 = ['done', 'made', 'now', 'need', 'will', 'us', 'so', 'new'];
const FLAGS_2 = ['all', 'any', 'total', 'open', 'me', 'as', 'to', 'in'];
const TEXTS = ['me', 'to', 'in', 'all', 'any', 'total', 'as', 'so'];
const SYNS = ['us', 'made', 'now', 'done', 'will', 'new', 'need', 'open'];
const CODES = ['IN', 'IT', 'ME', 'OR', 'AT', 'BY', 'TO', 'US', 'DE'];
const PHRASES = ['to do', 'on hold', 'as is', 'all clear'];
/** adverbs and determiners that may close a sentence as grammar; participles and verbs that may be the sentence's own verb */
const CLOSERS = new Set(['now', 'currently', 'ever', 'so', 'far', 'also', 'altogether', 'all', 'any', 'total']);
const LEAD_WORDS = new Set(['in', 'for', 'from', 'on', 'of']);
const VERBS = new Set(['done', 'made', 'got', 'need', 'get', 'find', 'want', 'know', 'show', 'give', 'list']);
type Verdict = 'right' | 'wrong' | 'ambiguous' | 'refused';
type Grid = Map<string, Record<Verdict | 'asked', number>>;
const mark = (g: Grid, template: string, v: Verdict): void => { const row = g.get(template) ?? { asked: 0, right: 0, wrong: 0, ambiguous: 0, refused: 0 }; g.set(template, row); row.asked++; row[v]++; };
function gridReport(title: string, g: Grid, broken: string[], wrong: string[]): void {
  const line = (n: string, x: Record<Verdict | 'asked', number>): string => `${n.padEnd(24)} ${String(x.asked).padStart(5)} ${String(x.right).padStart(8)} ${String(x.wrong).padStart(8)} ${String(x.ambiguous).padStart(9)} ${String(x.refused).padStart(8)}`;
  const sum = [...g.values()].reduce((s, x) => ({ asked: s.asked + x.asked, right: s.right + x.right, wrong: s.wrong + x.wrong, ambiguous: s.ambiguous + x.ambiguous, refused: s.refused + x.refused }), { asked: 0, right: 0, wrong: 0, ambiguous: 0, refused: 0 });
  process.stdout.write(`\n== ${title}\n${'template'.padEnd(24)} asked ok-right ok-WRONG ambiguous  refused\n${[...g.entries()].map(([k, x]) => line(k, x)).join('\n')}\n${line('TOTAL', sum)}\nbroken invariants: ${broken.length}\n`);
  if (process.env['INVARIANT_SHOW']) process.stdout.write([...broken.slice(0, 20), ...wrong.slice(0, 60)].join('\n') + '\n');
}
type Figure = number | Array<[unknown, number]>;
const figureOf = (a: Answer): Figure => (a.columns.length === 2 ? a.rows.map((x) => [x[a.columns[0]!.name], Number(x[a.columns[1]!.name])] as [unknown, number]) : Number(Object.values(a.rows[0] ?? {})[0] ?? 0));
const sameFigure = (x: Figure, y: Figure): boolean => (Array.isArray(x) || Array.isArray(y) ? Array.isArray(x) && Array.isArray(y) && rowsKey(x) === rowsKey(y) : Math.abs(x - y) < 1e-6);
/** `ok` is right only when there is exactly ONE reading and the figure is its figure (null = a reading that gives no figure) */
function verdictOf(a: Answer, readings: Array<Figure | null>): Verdict {
  if (a.status === 'ambiguous') return 'ambiguous';
  if (a.status !== 'ok') return 'refused';
  return readings.length === 1 && readings[0] !== null && sameFigure(figureOf(a), readings[0]!) ? 'right' : 'wrong';
}

interface Lists { file: string; ont: string; db: Db; f1: string; f2: string; text: string; syn: string; state: string[] }
async function buildLists(seed: number, i: number): Promise<Lists> {
  const r = rng(seed + 7000); const pick = <T>(xs: T[]): T => xs[Math.floor(r() * xs.length)]!;
  const { DatabaseSync } = await loadSqlite() as unknown as { DatabaseSync: new (p: string, o?: { readOnly?: boolean }) => Db };
  const file = path.join(dir, `l${seed}.sqlite`); const w = new DatabaseSync(file);
  const f1 = FLAGS_1[i % 8]!; const f2 = FLAGS_2[i % 8]!;
  let text = TEXTS[(i + 3) % 8]!; if (text === f1 || text === f2) text = TEXTS[(i + 4) % 8]!;
  let syn = SYNS[(i + 5) % 8]!; if (syn === f1 || syn === f2 || syn === text) syn = SYNS[(i + 6) % 8]!;
  const state = [...new Set(['open', 'held', 'done', 'made', 'now', ...PHRASES, f1, f2, text, syn, 'do'])].filter((x) => !['in', 'me', 'to'].includes(x));
  w.exec(`CREATE TABLE sites (id INTEGER PRIMARY KEY, mode TEXT); CREATE TABLE events (id INTEGER PRIMARY KEY, site_id INTEGER, state TEXT, country TEXT, "${f1}" TEXT, "${f2}" INTEGER, "${text}" TEXT, tag TEXT, amount INTEGER, created_at TEXT);`);
  const site = w.prepare('INSERT INTO sites VALUES (?,?)'); ['public', 'staff', 'public'].forEach((m, k) => site.run(k + 1, m));
  const ev = w.prepare('INSERT INTO events VALUES (?,?,?,?,?,?,?,?,?,?)');
  const days = ['2026-11-03', '2026-11-30', '2026-12-01', '2026-12-17', '2026-12-21', '2026-12-22'];
  w.exec('BEGIN');
  for (let k = 1; k <= 260; k++) ev.run(k, 1 + (k % 3), k % 13 === 0 ? null : pick(state), k % 17 === 0 ? null : pick(CODES), pick(['yes', 'no']), pick([0, 1]), pick(['x1', 'x2']), pick(['alpha', 'beta']), 1 + Math.floor(r() * 50), pick(days));
  w.exec('COMMIT'); w.close();
  const values = { values: { sample: true } };
  const o = {
    version: 1, name: 'events (invented)',
    entities: { site: { table: 'sites', primaryKey: 'id', synonyms: ['site', 'sites'] }, event: { table: 'events', primaryKey: 'id', synonyms: ['event', 'events'] } },
    joins: { event_to_site: { from: 'event', to: 'site', on: [{ left: 'site_id', right: 'id' }], cardinality: 'many_to_one' } },
    dimensions: {
      'site.mode': { entity: 'site', column: 'mode', type: 'string', synonyms: ['mode'], ...values },
      'event.state': { entity: 'event', column: 'state', type: 'string', synonyms: ['state'], ...values },
      'event.country': { entity: 'event', column: 'country', type: 'string', synonyms: ['country'], ...values },
      [`event.${f1}`]: { entity: 'event', column: f1, type: 'string', synonyms: [f1], ...values },
      [`event.${f2}`]: { entity: 'event', column: f2, type: 'number', synonyms: [f2] },
      [`event.${text}`]: { entity: 'event', column: text, type: 'string', synonyms: [text], ...values },
      'event.tag': { entity: 'event', column: 'tag', type: 'string', synonyms: ['tag', syn], ...values },
      'event.amount': { entity: 'event', column: 'amount', type: 'number', synonyms: ['amount'] },
      'event.created_at': { entity: 'event', column: 'created_at', type: 'date', synonyms: ['created at'] },
    },
    metrics: {
      event_count: { base: 'event', agg: 'count', synonyms: ['events', 'number of events'], time: 'event.created_at' },
      amount_total: { base: 'event', agg: 'sum', expr: 'event.amount', synonyms: ['total amount', 'amount of events'], time: 'event.created_at' },
    },
  };
  const ont = path.join(dir, `l${seed}.json`); fs.writeFileSync(ont, JSON.stringify(o));
  return { file, ont, db: new DatabaseSync(file, { readOnly: true }), f1, f2, text, syn, state };
}

/** every question of one seed with every READING the generator knows for it */
function listQuestions(b: Lists): Array<{ template: string; q: string; readings: Array<Figure | null> }> {
  const out: Array<{ template: string; q: string; readings: Array<Figure | null> }> = [];
  const num = (w: string, agg = 'count(*)'): number => Number((b.db.prepare(`SELECT ${agg} AS n FROM events WHERE ${w}`).all()[0] as { n: number | null }).n ?? 0);
  const by = (w: string): Array<[unknown, number]> => (b.db.prepare(`SELECT country AS l, count(*) AS n FROM events WHERE ${w} GROUP BY country`).all() as Array<{ l: unknown; n: number }>).map((x) => [x.l, x.n]);
  const yesterday = "created_at = '2026-12-21'"; const today = "created_at = '2026-12-22'"; const lastMonth = "created_at BETWEEN '2026-11-01' AND '2026-11-30'"; const week = "created_at BETWEEN '2026-12-16' AND '2026-12-22'"; const month = "created_at BETWEEN '2026-12-01' AND '2026-12-31'";
  const ofState = (w: string): string[] => (b.state.includes(w) ? [`coalesce(state,'') = '${w}'`] : []);
  const ofCountry = (w: string): string[] => (CODES.includes(w.toUpperCase()) ? [`coalesce(country,'') = '${w.toUpperCase()}'`] : []);
  const flag = (w: string): string[] => (w === b.f1 ? [`"${b.f1}" = 'yes'`] : w === b.f2 ? [`"${b.f2}" = 1`] : []);
  /** a name that is no condition by itself */
  const named = (w: string): boolean => (STOP.has(w) || FILLER.has(w)) && (w === b.text || w === b.syn);
  const words = [...new Set([b.f1, b.f2, b.text, b.syn, 'done', 'made', 'now', 'all', 'any', 'total', ...PHRASES, ...CODES.map((c) => c.toLowerCase())])];
  for (const w of words) {
    const values = [...ofState(w), ...ofCountry(w)]; const flags = flag(w); const conds = [...values, ...flags];
    /** the readings of a word at a position where a condition can stand: one per column that holds it, one per yes/no column named so, one more when it is also the name of another column, one more where it may be grammar */
    const read = (other: string, grammar: boolean, figure: (where: string) => Figure = (x) => num(x), neg = false): Array<Figure | null> => [
      ...conds.map((c) => figure(`(${neg ? `NOT (${c})` : c}) AND (${other})`)),
      ...(values.length && named(w) ? [null] : []),
      ...(grammar ? [figure(other)] : []),
    ];
    const add = (template: string, q: string, readings: Array<Figure | null>): void => { out.push({ template, q, readings }); };
    add('n-before', `how many ${w} events`, read('1=1', w === 'total'));
    add('n-after', `how many events ${w}`, read('1=1', CLOSERS.has(w)));
    add('n-thatare', `how many events that are ${w}`, read('1=1', false));
    add('n-are', `how many events are ${w}`, read('1=1', false));
    add('n-were', `how many events were ${w}`, read('1=1', w === 'total'));
    add('n-not', `how many events not ${w}`, read('1=1', false, (x) => num(x), true));
    add('n-have-we', `how many events have we ${w}`, read('1=1', VERBS.has(w) || CLOSERS.has(w)));
    // ("alpha <synonym of tag>" is the form "value + the column's name": left to the cue reader when the synonym is no list word)
    if (w !== b.syn || STOP.has(w) || FILLER.has(w)) add('n-trailing', `how many events with tag alpha ${w}`, read("tag = 'alpha'", CLOSERS.has(w)));
    add('n-before-yesterday', `how many ${w} events yesterday`, read(yesterday, w === 'total'));
    add('n-after-this-month', `how many events ${w} this month`, LEAD_WORDS.has(w) ? [num(month)] : read(month, CLOSERS.has(w)));
    add('n-by', `how many ${w} events by country`, read('1=1', w === 'total', by));
    add('n-total-of', `total amount of ${w} events`, read('1=1', w === 'total' || w === 'all' || w === 'any', (x) => num(x, 'sum(amount)')));
    // after its cue the word names that column's value and nothing else
    add('n-cue-state', `how many events with state ${w}`, ofState(w).map((c) => num(c)));
    add('n-cue-state-time', `how many events with state ${w} last month`, ofState(w).map((c) => num(`${c} AND ${lastMonth}`)));
    add('n-cue-state-not', `how many events without state ${w}`, ofState(w).map((c) => num(`NOT (${c})`)));
    if (CODES.includes(w.toUpperCase())) {
      const c = `coalesce(country,'') = '${w.toUpperCase()}'`;
      add('n-cue-country', `how many events with country ${w}`, [num(c)]);
      add('n-code-today', `how many events in ${w} today`, read(today, false));
      add('n-code-from-month', `how many events from ${w} last month`, read(lastMonth, false));
      add('n-code-7-days', `how many events in ${w} in the last 7 days`, read(week, false));
      add('n-code-yesterday', `how many events in ${w} yesterday`, read(yesterday, false));
    }
  }
  const all = num('1=1');
  const plain = (template: string, q: string, value: string): void => { out.push({ template, q, readings: [all, ...[...ofState(value), ...ofCountry(value), ...flag(value)].map((c) => num(c))] }); };
  for (const q of ['how many events', 'number of events']) out.push({ template: 'n-plain', q, readings: [all] });
  out.push({ template: 'n-plain', q: 'how many events do we have', readings: [all] });
  out.push({ template: 'n-plain', q: 'show me how many events there are', readings: [all] });
  plain('n-plain-idiom', 'how many events in total', 'total'); plain('n-plain-idiom', 'how many events all in all', 'all');
  out.push({ template: 'n-plain', q: 'can you tell me how many events we got', readings: [all] });
  return out;
}

describe.runIf(sqlite)('invariants over list words as names and values', () => {
  it('a figure only for one reading, and it is that reading\'s figure', async () => {
    const g: Grid = new Map(); const broken: string[] = []; const wrong: string[] = []; const dump: unknown[] = []; const suggested = { asked: 0, answered: 0 };
    for (const [i, seed] of SEEDS.entries()) {
      const b = await buildLists(seed, i);
      const source = await SqliteSource.open(b.file); const engine = new OntologyEngine({ ontology: loadOntology(b.ont), source, now: new Date('2026-12-22T20:00:00Z'), timezone: 'UTC' } as EngineOptions);
      for (const q of listQuestions(b)) {
        const at = `seed ${seed} (flags ${b.f1}/${b.f2}, text ${b.text}, synonym ${b.syn}) [${q.template}] "${q.q}"`;
        let a: Answer;
        try { a = await engine.ask(q.q); } catch (e) { broken.push(`throw ${at}: ${(e as Error).message}`); mark(g, q.template, 'refused'); continue; }
        const verdict = verdictOf(a, q.readings); mark(g, q.template, verdict); dump.push({ at, verdict, readings: q.readings.length, status: a.status, reason: a.reason, summary: a.summary.slice(0, 300), interpretation: a.interpretation });
        if (verdict === 'wrong') wrong.push(`${at} -> ${JSON.stringify(figureOf(a)).slice(0, 80)} readings ${JSON.stringify(q.readings).slice(0, 80)} | ${a.interpretation.join(' ; ').slice(0, 150)}`);
        if (a.status !== 'ok' && (a.rows.length || !(a.reason || a.status === 'ambiguous'))) broken.push(`refusal without a reason ${at}`);
        // (0.2.7: a choice that can only be refused is not offered; where one reading is left it is asked for, never given unasked)
        if (a.status === 'ambiguous' && !a.clarifications?.every((c) => c.interpretations.length >= 2 || (c.interpretations.length === 1 && c.question.includes('only one of the readings can be counted')))) broken.push(`ambiguous without two readings ${at}`);
        if (a.status === 'ambiguous' && a.clarifications?.[0]?.question.includes('more than one way')) for (const c of a.clarifications[0].interpretations) {
          const next = /ask: (.+)$/.exec(c.label)?.[1]; if (!next || c.id.startsWith('metric:')) continue;
          const again = await engine.ask(next);
          const back = again.status === 'ambiguous' && again.clarifications?.some((x) => x.mention === a.clarifications![0]!.mention && x.question.includes('more than one way'));
          const figure = again.status === 'ok' && q.readings.some((f) => f !== null && sameFigure(figureOf(again), f));
          suggested.asked++; if (figure) suggested.answered++;
          if (back || (again.status === 'ok' && !figure && !/by \S+$/.test(next))) broken.push(`suggested question of ${c.id} does not get its reading ${at}: "${next}" -> ${again.status} ${again.summary.slice(0, 120)}`);
        }
      }
      source.close(); b.db.close(); fs.rmSync(b.file); fs.rmSync(b.ont);
    }
    gridReport('list words as names and values', g, broken, wrong);
    process.stdout.write(`suggested questions asked: ${suggested.asked}, answered with a reading's figure: ${suggested.answered}\n`);
    if (process.env['INVARIANT_DUMP_LISTS']) fs.writeFileSync(process.env['INVARIANT_DUMP_LISTS'], JSON.stringify(dump));
    expect(broken.slice(0, 20)).toEqual([]);
    expect(wrong.slice(0, 20), `${wrong.length} wrong "ok" answers`).toEqual([]);
  }, 250_000);
});

/** the questions a validation pass found wrong, on small fixed databases; `null` = no figure can be right (two readings, or none); `answer` = the figure must be given */
interface Fixed { db: string; q: string; where: string | null; agg?: string; by?: string; answer?: boolean }
async function buildFixed(name: string): Promise<{ file: string; ont: string; db: Db; from: string }> {
  const { DatabaseSync } = await loadSqlite() as unknown as { DatabaseSync: new (p: string, o?: { readOnly?: boolean }) => Db };
  const file = path.join(dir, `fx-${name}.sqlite`); const w = new DatabaseSync(file);
  const values = { values: { sample: true } };
  const text = (entity: string, column: string, synonyms: string[] = [column.replace(/_/g, ' ')]): [string, unknown] => [`${entity}.${column}`, { entity, column, type: 'string', synonyms, ...values }];
  const entity = (table: string, one: string): unknown => ({ table, primaryKey: 'id', synonyms: [one, `${one}s`] });
  const count = (base: string): unknown => ({ label: `number of ${base}s`, base, agg: 'count', synonyms: [`${base}s`, `number of ${base}s`, `${base} count`] });
  const insert = (table: string, rows: unknown[][]): void => { const p = w.prepare(`INSERT INTO ${table} VALUES (${rows[0]!.map(() => '?').join(',')})`); for (const x of rows) p.run(...x); };
  const n = (len: number): number[] => Array.from({ length: len }, (_, k) => k + 1);
  let o: Record<string, unknown>; let from = '';
  w.exec('BEGIN');
  if (name === 'both' || name === 'flag' || name === 'value') {
    w.exec('CREATE TABLE tasks (id INTEGER PRIMARY KEY, title TEXT, status TEXT, done TEXT)');
    insert('tasks', n(23).map((k) => [k, `T${k}`, name === 'flag' ? 'open' : ['done', 'open', 'open', 'done', 'held'][k % 5], name === 'value' ? 'x' : k % 3 === 0 ? 'yes' : 'no']));
    o = { entities: { task: entity('tasks', 'task') }, joins: {}, dimensions: Object.fromEntries([text('task', 'title'), text('task', 'status'), ...(name === 'value' ? [] : [text('task', 'done')])]), metrics: { task_count: count('task') } }; from = 'FROM tasks';
  } else if (name.startsWith('col-')) {
    const word = name.slice(4);
    w.exec(`CREATE TABLE parcels (id INTEGER PRIMARY KEY, code TEXT, "${word}" TEXT)`);
    insert('parcels', n(16).map((k) => [k, [word, 'aa', 'bb'][k % 3], ['x', 'y'][k % 2]]));
    o = { entities: { parcel: entity('parcels', 'parcel') }, joins: {}, dimensions: Object.fromEntries([text('parcel', 'code'), text('parcel', word)]), metrics: { parcel_count: count('parcel') } }; from = 'FROM parcels';
  } else if (name === 'unit') {
    w.exec('CREATE TABLE orders (id INTEGER PRIMARY KEY, status TEXT, show_date TEXT, made_in TEXT)');
    insert('orders', n(30).map((k) => [k, ['made', 'show', 'list', 'need', 'open'][k % 5], '2026-12-01', ['US', 'IT'][k % 2]]));
    o = { entities: { order: entity('orders', 'order') }, joins: {}, dimensions: Object.fromEntries([text('order', 'status'), text('order', 'made_in')]), metrics: { order_count: count('order') } }; from = 'FROM orders';
  } else if (name === 'phrases') {
    w.exec('CREATE TABLE tasks (id INTEGER PRIMARY KEY, status TEXT)');
    const v = [...n(7).map(() => 'in progress'), ...n(5).map(() => 'on hold'), ...n(4).map(() => 'to do'), ...n(9).map(() => 'done'), ...n(3).map(() => 'all clear'), ...n(2).map(() => 'as is')];
    insert('tasks', v.map((x, k) => [k + 1, x]));
    o = { entities: { task: entity('tasks', 'task') }, joins: {}, dimensions: Object.fromEntries([text('task', 'status')]), metrics: { task_count: count('task') } }; from = 'FROM tasks';
  } else if (name === 'events') {
    w.exec('CREATE TABLE sites (id INTEGER PRIMARY KEY, title TEXT, status TEXT); CREATE TABLE events (id INTEGER PRIMARY KEY, site_id INTEGER, status TEXT, done TEXT, at TEXT)');
    insert('sites', n(6).map((k) => [k, `S${k}`, ['live', 'live', 'shut', 'shut', 'live', null][k - 1]]));
    insert('events', n(90).map((k) => [k, k % 11 === 0 ? null : 1 + (k % 6), ['done', 'open', 'held', null][k % 4], k % 3 === 0 ? 'yes' : 'no', ['2026-12-22', '2026-12-18', '2026-11-05'][k % 3]]));
    o = { entities: { site: entity('sites', 'site'), event: entity('events', 'event') }, joins: { event_to_site: { from: 'event', to: 'site', on: [{ left: 'site_id', right: 'id' }], cardinality: 'many_to_one' } },
      dimensions: { ...Object.fromEntries([text('site', 'title'), text('site', 'status'), text('event', 'status'), text('event', 'done')]), 'event.at': { entity: 'event', column: 'at', type: 'date', synonyms: ['at'] } },
      metrics: { site_count: count('site'), event_count: { ...(count('event') as object), time: 'event.at' } } };
    from = 'FROM events e LEFT JOIN sites s ON s.id = e.site_id';
  } else if (name === 'shop') {
    w.exec('CREATE TABLE customers (id INTEGER PRIMARY KEY, segment TEXT); CREATE TABLE orders (id INTEGER PRIMARY KEY, customer_id INTEGER, status TEXT, country TEXT, priority TEXT, amount INTEGER, created_at TEXT)');
    insert('customers', ['IT', 'HR', 'new', 'old', 'HR'].map((x, k) => [k + 1, x]));
    insert('orders', n(120).map((k) => [k, k % 9 === 0 ? null : 1 + (k % 5), ['done', 'open', 'new', 'made', 'to do', 'held', null][k % 7], ['IN', 'US', 'DE', ''][k % 4], ['now', 'later', 'all'][k % 3], 10 + (k % 8), ['2026-12-22', '2026-12-21', '2026-12-05', '2026-11-15'][k % 5 % 4]]));
    o = { entities: { customer: entity('customers', 'customer'), order: entity('orders', 'order') }, joins: { order_to_customer: { from: 'order', to: 'customer', on: [{ left: 'customer_id', right: 'id' }], cardinality: 'many_to_one' } },
      dimensions: { ...Object.fromEntries([text('customer', 'segment'), text('order', 'status'), text('order', 'country'), text('order', 'priority')]), 'order.amount': { entity: 'order', column: 'amount', type: 'number', synonyms: ['amount'] }, 'order.created_at': { entity: 'order', column: 'created_at', type: 'date', synonyms: ['created at'] } },
      metrics: { customer_count: count('customer'), order_count: { ...(count('order') as object), time: 'order.created_at' }, amount_total: { base: 'order', agg: 'sum', expr: 'order.amount', synonyms: ['total amount', 'amount of orders'], time: 'order.created_at' } } };
    from = 'FROM orders o LEFT JOIN customers c ON c.id = o.customer_id';
  } else {
    w.exec('CREATE TABLE departments (id INTEGER PRIMARY KEY, name TEXT); CREATE TABLE documents (id INTEGER PRIMARY KEY, department_id INTEGER, status TEXT, approved_on TEXT)');
    insert('departments', ['Sales', 'Finance', 'Quality'].map((x, k) => [k + 1, x]));
    insert('documents', n(40).map((k) => [k, k % 7 === 0 ? null : 1 + (k % 3), ['draft', 'in force'][k % 2], ['2026-12-15', '2026-12-16', '2026-11-02', null][k % 4]]));
    o = { entities: { department: entity('departments', 'department'), document: entity('documents', 'document') }, joins: { document_to_department: { from: 'document', to: 'department', on: [{ left: 'department_id', right: 'id' }], cardinality: 'many_to_one' } },
      dimensions: { 'department.name': { entity: 'department', column: 'name', type: 'string', synonyms: ['department'], ...values }, ...Object.fromEntries([text('document', 'status')]), 'document.approved_on': { entity: 'document', column: 'approved_on', type: 'date', synonyms: ['approved on'] } },
      metrics: { department_count: count('department'), document_count: { ...(count('document') as object), time: 'document.approved_on' } } };
    from = 'FROM documents x LEFT JOIN departments p ON p.id = x.department_id';
  }
  w.exec('COMMIT'); w.close();
  const ont = path.join(dir, `fx-${name}.json`); fs.writeFileSync(ont, JSON.stringify({ version: 1, name: `${name} (invented)`, ...o }));
  return { file, ont, db: new DatabaseSync(file, { readOnly: true }), from };
}

function fixedQuestions(): Fixed[] {
  const out: Fixed[] = [];
  const add = (db: string, q: string, where: string | null, more: Partial<Fixed> = {}): void => { out.push({ db, q, where, ...more }); };
  // a status value 'done' AND a yes/no column named done
  for (const q of ['how many done tasks', 'how many tasks done', 'how many tasks are done', 'how many tasks that are done', 'how many tasks were done', 'how many tasks have been done', 'how many tasks not done']) add('both', q, null);
  add('both', 'how many tasks with status done', "status = 'done'", { answer: true }); add('both', 'how many tasks', '1=1', { answer: true });
  // only the yes/no column
  for (const q of ['how many done tasks', 'how many tasks done', 'how many tasks are done', 'how many tasks that are done', 'how many tasks were done', 'how many tasks have been done']) add('flag', q, "done = 'yes'", { answer: true });
  add('flag', 'how many tasks not done', "done = 'no'", { answer: true }); add('flag', 'how many done tasks by title', "done = 'yes'", { by: 'title' }); add('flag', 'how many tasks', '1=1', { answer: true });
  // only the value
  for (const q of ['how many done tasks', 'how many tasks done', 'how many tasks are done', 'how many tasks that are done', 'how many tasks were done', 'how many tasks have been done', 'how many tasks with status done']) add('value', q, "status = 'done'", { answer: true });
  add('value', 'how many tasks not done', "status IS NULL OR status <> 'done'", { answer: true });
  // a column NAMED by a list word that is a value of another column
  for (const w of ['as', 'made', 'need', 'now', 'so', 'us', 'will', 'it', 'all', 'show']) {
    for (const q of [`how many ${w} parcels`, `how many parcels that are ${w}`, `how many parcels were ${w}`]) add(`col-${w}`, q, null);
    add(`col-${w}`, `how many parcels with code ${w}`, `code = '${w}'`, { answer: true }); add(`col-${w}`, 'how many parcels', '1=1', { answer: true });
  }
  // a unit-like suffix is no part of a text column's name
  add('unit', 'how many made orders', "status = 'made'", { answer: true }); add('unit', 'how many orders that are made', "status = 'made'", { answer: true }); add('unit', 'how many need orders', "status = 'need'", { answer: true });
  // several words are one value, before the noun as after it
  for (const v of ['in progress', 'on hold', 'to do', 'all clear', 'as is']) {
    add('phrases', `how many ${v} tasks`, `status = '${v}'`, { answer: true }); add('phrases', `how many tasks ${v}`, `status = '${v}'`, { answer: true }); add('phrases', `how many tasks with status ${v}`, `status = '${v}'`, { answer: true });
    add('phrases', `number of ${v} tasks`, `status = '${v}'`, { answer: true }); add('phrases', `how many tasks not ${v}`, `status <> '${v}'`, { answer: true });
  }
  add('phrases', 'how many in progress and on hold tasks', "status IN ('in progress','on hold')"); add('phrases', 'how many to do or done tasks', "status IN ('to do','done')");
  // a flag and a value of the same name on the counted table, and on a table the question does not count
  for (const q of ['how many done events', 'how many events done', 'how many events that are done', 'how many events were done', 'how many events not done', 'how many done events today', 'how many done events in the last 7 days']) add('events', q, null);
  for (const q of ['how many done sites', 'how many sites with status done', 'how many sites that are done', 'how many sites done', 'how many sites are done', 'how many sites were done', 'how many sites have been done', 'how many sites not done', 'how many sites without status done',
    'how many sites with no status done', 'show me the done sites', 'how many done sites are there', 'number of done sites', 'how many done sites today', 'how many done sites by status', 'how many done live sites', 'how many live sites done']) add('events', q, null);
  add('events', 'how many events with status done', "e.status = 'done'", { answer: true }); add('events', 'how many events', '1=1', { answer: true });
  // codes before time phrases; multi-word values; the sentence's own words
  const IN = "o.country = 'IN'"; const today = "o.created_at = '2026-12-22'"; const nov = "o.created_at BETWEEN '2026-11-01' AND '2026-11-30'"; const week = "o.created_at BETWEEN '2026-12-16' AND '2026-12-22'"; const dec = "o.created_at BETWEEN '2026-12-01' AND '2026-12-31'";
  for (const p of ['from', 'in', 'for']) { add('shop', `how many orders ${p} IN last month`, `${IN} AND ${nov}`, { answer: true }); add('shop', `how many orders ${p} IN today`, `${IN} AND ${today}`, { answer: true }); }
  add('shop', 'how many orders in IN this month', `${IN} AND ${dec}`, { answer: true }); add('shop', 'how many orders in IN in the last 7 days', `${IN} AND ${week}`, { answer: true }); add('shop', 'how many orders in IN yesterday', `${IN} AND o.created_at = '2026-12-21'`, { answer: true });
  add('shop', 'how many orders with country IN last month', `${IN} AND ${nov}`, { answer: true }); add('shop', 'total amount in IN last month', `${IN} AND ${nov}`, { agg: 'sum(o.amount)', answer: true });
  const todo = "o.status = 'to do'";
  for (const q of ['how many to do orders', 'how many orders to do', 'how many orders that are to do', 'how many orders with status to do', 'number of to do orders', 'count of to do orders']) add('shop', q, todo, { answer: true });
  add('shop', 'how many orders not to do', "o.status IS NULL OR o.status <> 'to do'"); add('shop', 'how many to do orders yesterday', `${todo} AND o.created_at = '2026-12-21'`, { answer: true }); add('shop', 'how many to do orders this month', `${todo} AND ${dec}`, { answer: true });
  add('shop', 'how many to do orders by country', todo, { by: 'o.country', answer: true }); add('shop', 'total amount of to do orders', todo, { agg: 'sum(o.amount)', answer: true }); add('shop', 'how many to do orders in US', `${todo} AND o.country = 'US'`, { answer: true });
  for (const q of ['how many orders all in all', 'how many orders not done now', 'how many orders have we made', 'how many done orders now']) add('shop', q, null);
  add('shop', 'how many HR customers orders', "c.segment = 'HR'"); add('shop', 'how many old customers orders', "c.segment = 'old'"); add('shop', 'can you tell me how many orders we got', '1=1', { answer: true });
  add('shop', 'how many orders do we have', '1=1', { answer: true }); add('shop', 'how many orders', '1=1', { answer: true });
  // plain questions that were refused
  add('documents', 'how many documents except those in Sales', "p.name IS NULL OR p.name <> 'Sales'", { answer: true }); add('documents', 'how many documents got approved last week', "x.approved_on BETWEEN '2026-12-14' AND '2026-12-20'", { answer: true });
  return out;
}

describe.runIf(sqlite)('the questions a validation pass found wrong', () => {
  it('each is answered with its figure, asked back, or refused; the clear ones are answered', async () => {
    const g: Grid = new Map(); const broken: string[] = []; const wrong: string[] = []; const silent: string[] = [];
    const questions = fixedQuestions();
    for (const name of [...new Set(questions.map((x) => x.db))]) {
      const b = await buildFixed(name);
      const source = await SqliteSource.open(b.file); const engine = new OntologyEngine({ ontology: loadOntology(b.ont), source, now: new Date('2026-12-22T20:00:00Z'), timezone: 'UTC' } as EngineOptions);
      for (const f of questions.filter((x) => x.db === name)) {
        const agg = f.agg ?? 'count(*)';
        const truth: Figure | null = f.where === null ? null : f.by ? (b.db.prepare(`SELECT ${f.by} AS l, ${agg} AS n ${b.from} WHERE ${f.where} GROUP BY ${f.by}`).all() as Array<{ l: unknown; n: number }>).map((x) => [x.l, x.n]) : Number((b.db.prepare(`SELECT ${agg} AS n ${b.from} WHERE ${f.where}`).all()[0] as { n: number }).n);
        const at = `[${name}] "${f.q}"`;
        let a: Answer;
        try { a = await engine.ask(f.q); } catch (e) { broken.push(`throw ${at}: ${(e as Error).message}`); mark(g, `f-${name.replace(/^col-.*/, 'column')}`, 'refused'); continue; }
        const verdict = verdictOf(a, [truth]); mark(g, `f-${name.replace(/^col-.*/, 'column')}`, verdict);
        if (verdict === 'wrong') wrong.push(`${at} -> ${JSON.stringify(figureOf(a)).slice(0, 80)} truth ${JSON.stringify(truth).slice(0, 80)} | ${a.interpretation.join(' ; ').slice(0, 150)}`);
        if (f.answer && verdict !== 'right') silent.push(`${at} -> ${a.status}/${a.reason ?? ''} ${a.summary.slice(0, 140)}`);
      }
      source.close(); b.db.close();
    }
    gridReport('validation-pass questions', g, broken, wrong);
    if (process.env['INVARIANT_SHOW']) process.stdout.write('NOT ANSWERED\n' + silent.join('\n') + '\n');
    expect(broken).toEqual([]);
    expect(wrong, `${wrong.length} wrong "ok" answers`).toEqual([]);
    expect(silent, `${silent.length} clear questions not answered`).toEqual([]);
  }, 200_000);
});

// ───────────── 0.2.6: choices, suggested questions, capital codes, and the words one phrase can mean two things with ─────────────
const CODE_LIST = ['AT', 'IN', 'ON', 'TO', 'OF', 'AS', 'IS', 'DO', 'BE', 'AM', 'NO', 'OR', 'BY', 'US', 'IT', 'DE', 'FR'];
/** statuses that are also a column's name, a definition's label, or start with a negation */
const STATES = ['open', 'held', 'new', 'done', 'to do', 'not done', 'no show', 'non conforming', 'on hold', 'made'];
async function buildReadings(seed: number): Promise<{ file: string; ont: string; db: Db }> {
  const r = rng(seed); const pick = <T>(xs: T[]): T => xs[Math.floor(r() * xs.length)]!;
  const { DatabaseSync } = await loadSqlite() as unknown as { DatabaseSync: new (p: string, o?: { readOnly?: boolean }) => Db };
  const file = path.join(dir, `r${seed}.sqlite`); const w = new DatabaseSync(file);
  w.exec('CREATE TABLE orders (id INTEGER PRIMARY KEY, status TEXT, country TEXT, done TEXT, to_do TEXT, on_hold TEXT, stage TEXT)');
  const ins = w.prepare('INSERT INTO orders VALUES (?,?,?,?,?,?,?)'); const yn = (p: number): string => (r() < p ? 'yes' : 'no');
  w.exec('BEGIN');
  for (let i = 1; i <= 400; i++) ins.run(i, i <= STATES.length ? STATES[i - 1]! : pick(STATES), i <= CODE_LIST.length ? CODE_LIST[i - 1]! : r() < 0.08 ? null : pick(CODE_LIST), yn(0.35), yn(0.2), yn(0.3), pick(['cut', 'weld', 'ship']));
  w.exec('COMMIT'); w.close();
  const col = (column: string) => ({ entity: 'order', column, type: 'string', synonyms: [column.replace(/_/g, ' ')], values: { sample: true } });
  const ont = path.join(dir, `r${seed}.json`);
  fs.writeFileSync(ont, JSON.stringify({ version: 1, name: 'readings (invented)', entities: { order: { table: 'orders', primaryKey: 'id', synonyms: ['order', 'orders'] } }, joins: {},
    dimensions: Object.fromEntries(['status', 'country', 'done', 'to_do', 'on_hold', 'stage'].map((c) => [`order.${c}`, col(c)])),
    metrics: { order_count: { label: 'number of orders', base: 'order', agg: 'count', synonyms: ['orders', 'number of orders'] },
      made_count: { label: 'made jobs', base: 'order', agg: 'count', synonyms: ['made'], where: [{ dimension: 'order.stage', op: 'eq', value: 'weld' }] } } }));
  return { file, ont, db: new DatabaseSync(file, { readOnly: true }) };
}
/** what a reading id means as SQL; `negated` = a negation stands before the word */
function readingSql(id: string, negated: boolean): string {
  if (id === 'grammar') return '1=1';
  if (id.startsWith('metric:') || id === 'made_count') return "stage = 'weld'";
  if (id === 'order_count') return "status = 'made'";   // (the metric was chosen; "made" then has one reading left, the status)
  const m = /^(not:)?order\.([a-z_]+)=(.*)$/.exec(id); if (!m) return '0=1';
  const column = m[2]!; const v = m[3]!; const no = !!m[1] || negated;
  if ((v === 'yes' || v === 'no') && column !== 'status') return `${column} = '${no ? (v === 'yes' ? 'no' : 'yes') : v}'`;
  return no ? `NOT coalesce(${column} = '${v}', 0)` : `${column} = '${v}'`;
}
interface R { template: string; q: string; /** the conditions a direct figure may answer (none: it must not answer directly) */ direct: string[]; /** the words that may be asked back: whether a negation stands before them */ parts?: Record<string, boolean>; /** the other conditions */ rest?: string }
function readingQuestions(seed: number): R[] {
  const r = rng(seed * 7); const out: R[] = []; const pickSome = <T>(xs: T[], n: number): T[] => [...xs].sort(() => r() - 0.5).slice(0, n);
  const add = (template: string, q: string, direct: string[], parts: Record<string, boolean> = {}, rest = '1=1'): void => { out.push({ template, q, direct, parts, rest }); };
  for (const cc of pickSome(CODE_LIST, 7)) {
    const c = `country = '${cc}'`; const lc = cc.toLowerCase(); void lc;
    add('r-code-after', `how many open ${cc} orders`, [`${c} AND status = 'open'`], {}, c);
    add('r-code-after', `how many held ${cc} orders`, [`${c} AND status = 'held'`], {}, c);
    add('r-code-before', `how many ${cc} orders that are held`, [`${c} AND status = 'held'`], {}, c);
    add('r-code-alone', `how many ${cc} orders`, [c], {}, c);
    add('r-code-cue', `how many open orders with country ${cc}`, [`${c} AND status = 'open'`], {}, `${c} AND status = 'open'`);
    add('r-code-flag', `how many done ${cc} orders`, [], { done: false }, c);
    add('r-code-end', `how many held orders in ${cc}`, [`${c} AND status = 'held'`], {}, c);
  }
  // a value of one column and the name of a yes/no column
  for (const q of ['how many done orders', 'how many orders done', 'how many orders that are done']) add('r-flag-value', q, [], { done: false });
  add('r-flag-value', 'how many orders not done', [], { done: true, 'not done': false });
  add('r-flag-value', 'how many held done orders', [], { done: false }, "status = 'held'");
  add('r-flag-value', 'how many weld done orders', [], { done: false }, "stage = 'weld'");
  add('r-flag-value', 'how many orders with status done', ["status = 'done'"]);
  add('r-flag-value', 'how many orders with done yes', ["done = 'yes'"]);
  // a yes/no column named like a value of several words
  for (const [v, column] of [['to do', 'to_do'], ['on hold', 'on_hold']] as const) {
    add('r-multi-name', `how many ${v} orders`, [], { [v]: false }); add('r-multi-name', `how many orders ${v}`, [], { [v]: false });
    add('r-multi-name', `how many orders not ${v}`, [], { [v]: true });
    add('r-multi-name', `how many orders with status ${v}`, [`status = '${v}'`]);
    add('r-multi-name', `how many orders with ${column.replace('_', ' ')} yes`, [`${column} = 'yes'`]);
  }
  // a definition whose label holds a value of another column
  for (const q of ['how many made orders', 'how many orders made']) add('r-definition', q, [], { made: false });
  add('r-definition', 'how many orders with status made', ["status = 'made'"]);
  add('r-definition', 'how many orders with status made and done yes', ["status = 'made' AND done = 'yes'"]);
  // values that start with a negation
  for (const v of ['not done', 'no show', 'non conforming']) {
    add('r-negative-value', `how many ${v} orders`, v === 'not done' ? [] : [`status = '${v}'`], { [v]: false });
    add('r-negative-value', `how many orders ${v}`, v === 'not done' ? [] : [`status = '${v}'`], { [v]: false });
    add('r-negative-value', `how many orders with status ${v}`, [`status = '${v}'`]);
    add('r-negative-value', `how many orders without status ${v}`, [`NOT coalesce(status = '${v}', 0)`]);
  }
  // ordinary questions
  for (const q of ['how many orders', 'orders in total', 'show me all orders', 'how many orders do we have', 'please give me the number of orders', 'can you tell me how many orders we got', 'how many orders are there']) add('r-plain', q, ['1=1']);
  add('r-plain', 'how many open orders', ["status = 'open'"]); add('r-plain', 'how many open orders by country', []);
  return out;
}

describe.runIf(sqlite)('invariants over choices and suggested questions', () => {
  it('every choice and every suggested question gets its own reading or no figure', async () => {
    const g: Grid = new Map(); const broken: string[] = []; const wrong: string[] = [];
    const tally = { choices: 0, right: 0, ambiguous: 0, refused: 0, mismatch: 0, asks: 0, asked: 0 };
    for (const seed of SEEDS.slice(0, 4)) {
      const b = await buildReadings(seed);
      const source = await SqliteSource.open(b.file); const engine = new OntologyEngine({ ontology: loadOntology(b.ont), source, now: new Date('2026-12-22T20:00:00Z'), timezone: 'UTC' } as EngineOptions);
      const num = (where: string): number => Number((b.db.prepare(`SELECT count(*) AS n FROM orders WHERE ${where}`).all()[0] as { n: number }).n);
      for (const q of readingQuestions(seed)) {
        const at = `seed ${seed} [${q.template}] "${q.q}"`;
        const a = await engine.ask(q.q);
        const direct = q.q.endsWith('by country') ? null : q.direct.map(num);
        const verdict = direct === null ? (a.status === 'ok' ? 'right' : a.status === 'ambiguous' ? 'ambiguous' : 'refused') : verdictOf(a, direct);
        mark(g, q.template, verdict);
        if (verdict === 'wrong') wrong.push(`${at} -> ${JSON.stringify(figureOf(a))} direct ${JSON.stringify(direct)} | ${a.interpretation.join(' ; ').slice(0, 150)}`);
        // every choice of every ask-back
        const walk = async (x: Answer, choices: Record<string, string>, where: string[], depth: number): Promise<void> => {
          if (x.status !== 'ambiguous' || depth > 2) return;
          const c = x.clarifications![0]!; const negated = q.parts?.[c.mention] ?? false;
          for (const i of c.interpretations) {
            const next = { ...choices, [c.mention]: i.id }; const conds = [...where, readingSql(i.id, negated)];
            const truth = num(conds.map((w) => `(${w})`).join(' AND '));
            const got = await engine.ask(q.q, { choices: next }); tally.choices++;
            if (got.status === 'ok') { if (got.rows.length && sameFigure(figureOf(got), truth)) tally.right++; else wrong.push(`${at} choices ${JSON.stringify(next)} -> ${JSON.stringify(figureOf(got))} truth ${truth} | ${got.interpretation.join(' ; ').slice(0, 150)}`); }
            else if (got.status === 'ambiguous') { tally.ambiguous++; if (got.clarifications![0]!.mention in next) broken.push(`choice ${i.id} is asked again ${at}`); else await walk(got, next, conds, depth + 1); }
            else if (got.reason === 'internal_mismatch') { tally.mismatch++; if (process.env['INVARIANT_SHOW']) process.stdout.write(`mismatch ${at} ${JSON.stringify(next)}: ${got.summary.slice(0, 200)}\n`); } else { tally.refused++; if (process.env['INVARIANT_SHOW']) process.stdout.write(`refused choice ${at} ${JSON.stringify(next)}: ${got.summary.slice(0, 160)}\n`); }
            // the question offered for this reading (one word asked back only: it is then the whole reading)
            const ask = /; ask: (.+)$/.exec(i.label)?.[1];
            if (ask && x.clarifications!.length === 1 && depth === 0) {
              tally.asks++; const again = await engine.ask(ask);
              const want = num(conds.map((w) => `(${w})`).join(' AND '));
              if (again.status === 'ok' && /\bby \S+$/.test(ask)) tally.asked++;
              else if (again.status === 'ok' && sameFigure(figureOf(again), want)) tally.asked++;
              else broken.push(`suggested question of ${i.id} does not get its reading ${at}: "${ask}" -> ${again.status} ${JSON.stringify(figureOf(again))} truth ${want}`);
            }
          }
        };
        await walk(a, {}, [q.rest ?? '1=1'], 0);
      }
      source.close(); b.db.close(); fs.rmSync(b.file); fs.rmSync(b.ont);
    }
    gridReport('choices and suggested questions', g, broken, wrong);
    process.stdout.write(`choices: ${tally.choices} given, ${tally.right} right, ${tally.ambiguous} asked further, ${tally.mismatch} internal_mismatch, ${tally.refused} refused; suggested questions: ${tally.asks} offered, ${tally.asked} get their reading\n`);
    if (process.env['INVARIANT_SHOW']) process.stdout.write([...wrong.slice(0, 40), ...broken.slice(0, 40)].join('\n') + '\n');
    expect(broken.slice(0, 20)).toEqual([]);
    expect(wrong.slice(0, 20), `${wrong.length} wrong figures`).toEqual([]);
  }, 250_000);
});

// ───────────── 0.2.6: the second validation pass before release, every wrong row as a fixed list (invented fixtures) ─────────────
/** `where` = the SQL of the only figure that may come back (null: no figure); `choose` = the word and the reading picked; `answer` = the figure must be given */
type Row6 = [db: string, q: string, where: string | null, choose?: [string, string] | null, answer?: boolean];
const PASS2: Row6[] = [
  ['flagno', 'how many done AT orders', "done = 'yes' AND country = 'AT'", null, true],
  ['vals', 'how many done tasks', "done = 'yes'", ['done', 'task.done=yes'], true],
  ['vals', 'how many tasks that are done', "status = 'done'", ['done', 'task.status=done'], true],
  ['vals', 'how many open tasks', 'open = 1', ['open', 'task.open=yes'], true],
  ['vals', 'how many tasks that are open', "status = 'open'", ['open', 'task.status=open'], true],
  ['vals', 'how many tasks not open', "NOT coalesce(status = 'open', 0)", ['open', 'task.status=open'], true],
  ['vals', 'how many done open tasks', null, ['done', 'task.done=yes']],
  ['vals', 'how many done high priority tasks', "done = 'yes' AND priority = 'high'", ['done', 'task.done=yes'], true],
  ['vals', 'how many tasks with open flag yes', null, ['open', 'task.status=open']],
  ['vals', 'how many tasks that are not on hold or done', null, ['done', 'task.done=yes']],
  ['vals', 'how many in progress and done tasks', "status = 'in progress' AND done = 'yes'", ['done', 'task.done=yes']],
  ['mcols', 'how many to do tasks', null], ['mcols', 'how many tasks to do', null],
  ['mcols', 'how many tasks with status to do', "status = 'to do'", null, true],
  ['newopen', 'how many tickets that are open', "status = 'open'", ['open', 'ticket.status=open'], true],
  ['newopen', 'how many tickets that are open', "kind = 'open'", ['open', 'ticket.kind=open'], true],
  ['newopen', 'how many tickets not open', "NOT coalesce(status = 'open', 0)", ['open', 'ticket.status=open'], true],
  ['newopen', 'how many tickets not open', "NOT coalesce(kind = 'open', 0)", ['open', 'ticket.kind=open'], true],
  ['syn', 'how many done jobs', "completed = 'yes'", ['done', 'job.completed=yes'], true],
  ['syn', 'how many jobs that are done', "status = 'done'", ['done', 'job.status=done'], true],
  ['syn', 'how many jobs done', "completed = 'yes'", ['done', 'job.completed=yes'], true],
  ['syn', 'how many jobs are done', "completed = 'yes'", ['done', 'job.completed=yes'], true],
  ['syn', 'how many jobs were done', "completed = 'yes'", ['done', 'job.completed=yes'], true],
  ['syn', 'how many jobs not done', "NOT coalesce(status = 'done', 0)", ['done', 'job.status=done'], true],
  ['syn', 'how many made jobs', "completed = 'yes'", ['made', 'job.completed=yes'], true],
  ['syn', 'how many jobs made', "completed = 'yes'", ['made', 'job.completed=yes'], true],
  ['syn', 'how many cut jobs done', "completed = 'yes' AND stage = 'cut'", ['done', 'job.completed=yes'], true],
  ['defs', 'how many made jobs', "status = 'made'", ['made', 'job.status=made']],
  ['defs', 'how many jobs made', "status = 'made'", ['made', 'job.status=made']],
  ['defs', 'how many jobs we made', "status = 'made'", ['made', 'job.status=made']],
  // the definition whose label holds the word
  ['defs', 'how many jobs with status made', "status = 'made'", null, true], ['defs', 'how many made jobs', "stage = 'weld'", null, true], ['defs', 'how many made jobs', "stage = 'weld'", ['made', 'metric:made_count'], true],
  // capital codes that are also small words, after another condition
  ...['AT', 'IN', 'ON', 'TO', 'OF', 'AS', 'IS', 'DO', 'BE', 'AM'].flatMap((cc): Row6[] => ['open', 'held'].map((s): Row6 => ['codes', `how many ${s} ${cc} orders`, `status = '${s}' AND country = '${cc}'`, null, true])),
  // a value that starts with a negation is not taken without asking
  ['vals', 'how many tasks not done', null],
];
const TABLE6: Record<string, string> = { flagno: 'orders', vals: 'tasks', mcols: 'tasks', newopen: 'tickets', syn: 'jobs', defs: 'jobs', codes: 'orders' };
async function buildPass2(name: string): Promise<{ file: string; ont: string; db: Db }> {
  const { DatabaseSync } = await loadSqlite() as unknown as { DatabaseSync: new (p: string, o?: { readOnly?: boolean }) => Db };
  const file = path.join(dir, `p2-${name}.sqlite`); const w = new DatabaseSync(file); const table = TABLE6[name]!; const one = table.replace(/s$/, '');
  const yn = (b: boolean): string => (b ? 'yes' : 'no'); const n = (len: number): number[] => Array.from({ length: len }, (_, k) => k + 1); const at = <T>(xs: T[], i: number): T => xs[i % xs.length]!;
  let columns: string[]; let rows: unknown[][];
  if (name === 'flagno') { columns = ['status', 'country', 'done']; rows = n(91).map((i) => [at(['open', 'held', 'new'], i), at(['NO', 'DE', 'US', 'IT', 'NO', 'DE', 'AT'], i), yn(i % 5 < 2)]); }
  else if (name === 'vals') { columns = ['status', 'priority', 'done', 'open'];
    const states = ([['done', 9], ['not done', 7], ['open', 6], ['new', 5], ['to do', 4], ['in progress', 11], ['on hold', 3], ['no show', 8], ['now', 2], ['all', 13], ['total', 12], ['made', 10], ['held', 14]] as Array<[string, number]>).flatMap(([v, k]) => Array<string>(k).fill(v));
    rows = states.map((v, i) => [v, at(['high', 'low', 'now', 'new'], i), yn(i % 3 === 0), i % 4 === 1 ? 1 : 0]); }
  else if (name === 'mcols') { columns = ['status', 'to_do', 'not_done', 'all_clear', 'on_hold']; rows = n(74).map((i) => [at(['to do', 'on hold', 'done', 'open', 'all clear'], i), yn(i % 7 === 0), yn(i % 6 === 0), yn(i % 4 === 0), yn(i % 9 === 0)]); }
  else if (name === 'newopen') { columns = ['status', 'kind', 'new', 'open']; rows = n(67).map((i) => [at(['new', 'open', 'held', 'closed'], i), at(['bug', 'new', 'open'], i), ['xx', 'yy', 'bug'][i % 5 ? i % 3 : 0], yn(i % 7 === 0)]); }
  else if (name === 'syn') { columns = ['status', 'stage', 'completed']; rows = n(57).map((i) => [at(['done', 'open', 'held', 'made'], i), at(['cut', 'weld', 'held'], i), yn([1, 2, 3].includes(i % 5) && i % 2 === 1)]); }
  else if (name === 'defs') { columns = ['status', 'stage']; rows = n(83).map((i) => [at(['done', 'open', 'now', 'held', 'made'], i), i % 11 ? at(['ship', 'cut', 'weld', 'cut'], i) : 'ship']); }
  else { columns = ['status', 'country']; rows = [];
    ['AT', 'IN', 'ON', 'TO', 'BY', 'OF', 'AS', 'IS', 'IT', 'US', 'ME', 'NO', 'OR', 'AN', 'SO', 'DO', 'BE', 'AM', 'WE', 'DE'].forEach((cc, i) => { for (let k = 0; k < 2 + (i % 5); k++) rows.push([at(['open', 'held', 'new'], i + k), cc]); });
    for (let k = 0; k < 30; k++) rows.push([at(['open', 'held', 'new'], k), 'FR']); }
  w.exec(`CREATE TABLE ${table} (id INTEGER PRIMARY KEY, ${columns.map((c) => `"${c}" ${name === 'vals' && c === 'open' ? 'INTEGER' : 'TEXT'}`).join(', ')})`);
  const put = w.prepare(`INSERT INTO ${table} VALUES (${['id', ...columns].map(() => '?').join(',')})`); w.exec('BEGIN'); rows.forEach((x, k) => put.run(k + 1, ...x)); w.exec('COMMIT'); w.close();
  const synonyms: Record<string, string[]> = name === 'syn' ? { stage: ['stage', 'now'], completed: ['completed', 'done', 'made'] } : name === 'vals' ? { open: ['open', 'open flag'] } : {};
  const dimensions = Object.fromEntries(columns.map((c) => [`${one}.${c}`, { entity: one, column: c, type: name === 'vals' && c === 'open' ? 'number' : 'string', synonyms: synonyms[c] ?? [c.replace(/_/g, ' ')], ...(name === 'vals' && c === 'open' ? {} : { values: { sample: true } }) }]));
  const stage = (label: string, synonym: string, value: string): unknown => ({ label, base: 'job', agg: 'count', synonyms: [synonym], where: [{ dimension: 'job.stage', op: 'eq', value }] });
  const metrics = { [`${one}_count`]: { label: `number of ${table}`, base: one, agg: 'count', synonyms: [`number of ${one}`, `${one} count`, `how many ${one}`] },
    ...(name === 'defs' ? { done_count: stage('done', 'done', 'ship'), now_count: stage('now', 'now', 'cut'), made_count: stage('made jobs', 'made', 'weld') } : {}) };
  const ont = path.join(dir, `p2-${name}.json`); fs.writeFileSync(ont, JSON.stringify({ version: 1, name: `${name} (invented)`, entities: { [one]: { table, primaryKey: 'id', synonyms: [one, table] } }, joins: {}, dimensions, metrics }));
  return { file, ont, db: new DatabaseSync(file, { readOnly: true }) };
}

describe.runIf(sqlite)('the second validation pass before release', () => {
  it('each question gets the figure of the reading asked for, or none', async () => {
    const g: Grid = new Map(); const wrong: string[] = []; const silent: string[] = [];
    for (const name of [...new Set(PASS2.map((x) => x[0]))]) {
      const b = await buildPass2(name);
      const source = await SqliteSource.open(b.file); const engine = new OntologyEngine({ ontology: loadOntology(b.ont), source, now: new Date('2026-12-22T20:00:00Z'), timezone: 'UTC' } as EngineOptions);
      for (const [, q, where, choose, answer] of PASS2.filter((x) => x[0] === name)) {
        const truth = where === null ? null : Number((b.db.prepare(`SELECT count(*) AS n FROM ${TABLE6[name]} WHERE ${where}`).all()[0] as { n: number }).n);
        const a = await engine.ask(q, choose ? { choices: { [choose[0]]: choose[1] } } : {});
        const at = `[${name}] "${q}"${choose ? ` + ${choose[1]}` : ''}`; const verdict = verdictOf(a, [truth]); mark(g, `p2-${name}`, verdict);
        if (verdict === 'wrong') wrong.push(`${at} -> ${JSON.stringify(figureOf(a))} truth ${truth} | ${a.interpretation.join(' ; ').slice(0, 150)}`);
        if (answer && verdict !== 'right') silent.push(`${at} -> ${a.status}/${a.reason ?? ''} ${a.summary.slice(0, 160)}`);
      }
      source.close(); b.db.close(); fs.rmSync(b.file); fs.rmSync(b.ont);
    }
    gridReport('second validation pass', g, [], wrong);
    if (process.env['INVARIANT_SHOW']) process.stdout.write('NOT ANSWERED\n' + silent.join('\n') + '\n');
    expect(wrong, `${wrong.length} wrong "ok" answers`).toEqual([]);
    expect(silent, `${silent.length} clear questions not answered`).toEqual([]);
  }, 200_000);
});

// ───────────── 0.2.6, third pass: lists after a negation, limiting words that are stored values, suggested questions (invented rows) ─────────────
const EX = ['excluding', 'except', 'without', 'except for', 'other than'];
const LIMITS = ['only', 'just', 'all', 'other', 'both'];
const NOVEMBER = "o.created_at >= '2026-11-01' AND o.created_at < '2026-12-01'";
async function buildNegated(seed: number): Promise<{ file: string; ont: string; db: Db }> {
  const { DatabaseSync } = await loadSqlite() as unknown as { DatabaseSync: new (p: string, o?: { readOnly?: boolean }) => Db };
  const file = path.join(dir, `neg-${seed}.sqlite`); const w = new DatabaseSync(file); const r = rng(seed * 131);
  const pick = <T>(xs: T[]): T => xs[Math.floor(r() * xs.length)]!;
  w.exec('CREATE TABLE customers (id INTEGER PRIMARY KEY, state TEXT)'); w.exec('CREATE TABLE orders (id INTEGER PRIMARY KEY, customer_id INTEGER, status TEXT, stage TEXT, depot TEXT, channel TEXT, priority TEXT, country TEXT, done TEXT, paid TEXT, amount INTEGER, qty INTEGER, created_at TEXT)');
  w.exec('BEGIN');
  for (let i = 1; i <= 40; i++) w.prepare('INSERT INTO customers VALUES (?,?)').run(i, pick(['OR', 'ME', 'IN', 'TX', 'CA']));
  const put = w.prepare('INSERT INTO orders VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)');
  for (let i = 1; i <= 800; i++) put.run(i, 1 + Math.floor(r() * 40), pick(['open', 'held', 'done', 'in progress', 'closed']), pick(['only', 'just', 'all', 'other', 'both', 'final', 'over']), pick(['north', 'south', 'east']), pick(['web', 'phone', 'walk in']), pick(['high', 'low', 'normal']),
    pick(['AT', 'IN', 'NO', 'OR', 'IT', 'ME', 'US', 'DE']), pick(['yes', 'no']), pick(['yes', 'no', 'no']), 1 + Math.floor(r() * 300), 1 + Math.floor(r() * 8), `2026-${pick(['11', '12', '12'])}-${String(1 + Math.floor(r() * 22)).padStart(2, '0')}T15:00:00Z`);
  w.exec('COMMIT'); w.close();
  const col = (c: string): unknown => ({ entity: 'order', column: c, type: 'string', synonyms: [c], values: { sample: true } });
  const dimensions = { ...Object.fromEntries(['status', 'stage', 'depot', 'channel', 'priority', 'country', 'done', 'paid'].map((c) => [`order.${c}`, col(c)])),
    'order.amount': { entity: 'order', column: 'amount', type: 'number', synonyms: ['amount'] }, 'order.qty': { entity: 'order', column: 'qty', type: 'number', synonyms: ['qty'] },
    'order.created_at': { entity: 'order', column: 'created_at', type: 'date', synonyms: ['created at'] }, 'customer.state': { entity: 'customer', column: 'state', type: 'string', synonyms: ['state'], values: { sample: true } } };
  const ont = path.join(dir, `neg-${seed}.json`);
  fs.writeFileSync(ont, JSON.stringify({ version: 1, name: 'orders (invented)', entities: { order: { table: 'orders', primaryKey: 'id', synonyms: ['order', 'orders'] }, customer: { table: 'customers', primaryKey: 'id', synonyms: ['customer', 'customers'] } },
    joins: { 'order.customer': { from: 'order', to: 'customer', on: [{ left: 'customer_id', right: 'id' }] } }, dimensions, metrics: { order_count: { label: 'number of orders', base: 'order', agg: 'count', synonyms: ['orders', 'number of orders'], time: 'order.created_at' } } }));
  return { file, ont, db: new DatabaseSync(file, { readOnly: true }) };
}
const FROM = 'FROM orders o LEFT JOIN customers c ON c.id = o.customer_id';
const ITEM: Record<string, string> = { north: "o.depot='north'", south: "o.depot='south'", web: "o.channel='web'", high: "o.priority='high'", held: "o.status='held'", AT: "o.country='AT'", paid: "o.paid='yes'", final: "o.stage='final'" };
const LISTS: string[][] = [['north', 'web'], ['high', 'web'], ['held', 'north'], ['paid', 'north'], ['web', 'paid'], ['north', 'south'], ['AT', 'web'], ['final', 'high'], ['high', 'web', 'north'], ['held', 'paid', 'web']];
const neither = (xs: string[]): string => xs.map((x) => `NOT coalesce(${ITEM[x]},0)`).join(' AND ');
const joinList = (xs: string[], c: string): string => (c === ',' ? xs.join(', ') : xs.length === 2 ? `${xs[0]} ${c} ${xs[1]}` : `${xs[0]}, ${xs[1]} ${c} ${xs[2]}`);
/** a question and the SQL conditions of its ONE reading (`direct` empty = it has two, and no figure may come back unasked) */
interface NQ { template: string; q: string; direct: string | null; by?: boolean; ids?: Record<string, string> }
function negatedQuestions(seed: number): NQ[] {
  const r = rng(seed * 7); const out: NQ[] = [];
  const pick = <T>(xs: T[]): T => xs[Math.floor(r() * xs.length)]!;
  for (const items of LISTS) for (const c of ['and', ',', 'or', 'nor']) {
    const neg = pick(EX); const tail = pick(['', '', ' by depot', ' last month']);
    const where = `${neither(items)}${tail === ' last month' ? ` AND ${NOVEMBER}` : ''}`;
    out.push({ template: `${c === ',' ? 'comma' : c} list excluded`, q: `how many orders ${neg} ${joinList(items, c)}${tail}`, direct: where, ...(tail === ' by depot' ? { by: true } : {}) });
  }
  for (const items of LISTS) for (const c of ['and', ',', 'or', 'nor']) {
    const neg = pick(['not', 'no']); const list = joinList(items, c);
    const two = c === 'and' || c === ',';
    out.push({ template: `plain ${neg} ${c === ',' ? 'comma' : c}`, q: `how many orders ${neg} ${list}`, direct: two ? null : neither(items),
      ids: { 'scope:all': neither(items), 'scope:first': `${neither(items.slice(0, 1))} AND ${items.slice(1).map((x) => ITEM[x]).join(' AND ')}` } });
  }
  for (const items of LISTS) {
    out.push({ template: 'negator repeated', q: `how many orders not ${items.join(' and not ')}`, direct: neither(items) });
    out.push({ template: 'negator repeated', q: `how many orders that are not ${items.join(' and not ')}`, direct: neither(items) });
  }
  for (const [a, b] of [['AT', 'DE'], ['DE', 'AT'], ['AT', 'IT']]) out.push({ template: 'negator repeated', q: `how many orders not in ${a} and not in ${b}`, direct: `NOT coalesce(o.country='${a}',0) AND NOT coalesce(o.country='${b}',0)` });
  return out;
}

describe.runIf(sqlite)('invariants over lists after a negation and limiting words', () => {
  it('ok is the one reading; a choice keeps the negation; a suggested question is its reading', async () => {
    const g: Grid = new Map(); const wrong: string[] = []; const broken: string[] = []; let asks = 0; let choicesRight = 0;
    for (const seed of SEEDS.slice(0, 2)) {
      const b = await buildNegated(seed);
      const source = await SqliteSource.open(b.file); const engine = new OntologyEngine({ ontology: loadOntology(b.ont), source, now: new Date('2026-12-22T20:00:00Z'), timezone: 'UTC' } as EngineOptions);
      const truth = (where: string, by?: boolean): Figure => (by
        ? (b.db.prepare(`SELECT o.depot AS l, count(*) AS n ${FROM} WHERE ${where} GROUP BY 1`).all() as Array<{ l: unknown; n: number }>).map((x) => [x.l, Number(x.n)] as [unknown, number])
        : Number((b.db.prepare(`SELECT count(*) AS n ${FROM} WHERE ${where}`).all()[0] as { n: number }).n));
      /** every choice of an ask-back, and every question it suggests, gets its reading or no figure */
      const walk = async (at: string, q: string, a: Answer, want: (mention: string, id: string) => string | undefined): Promise<void> => {
        if (a.status !== 'ambiguous') return;
        const c = a.clarifications![0]!;
        for (const i of c.interpretations) {
          const where = want(c.mention, i.id); if (where === undefined) continue;
          const got = await engine.ask(q, { choices: { [c.mention]: i.id } });
          if (got.status === 'ok') { if (sameFigure(figureOf(got), truth(where))) choicesRight++; else wrong.push(`${at} choice ${i.id} -> ${JSON.stringify(figureOf(got))} truth ${JSON.stringify(truth(where))}`); }
          const ask = /; ask: (.+)$/.exec(i.label)?.[1];
          if (ask) { asks++; const again = await engine.ask(ask); if (again.status !== 'ok' || !sameFigure(figureOf(again), truth(where))) broken.push(`${at}: the question suggested for ${i.id} "${ask}" -> ${again.status} ${JSON.stringify(figureOf(again))}, its reading is ${JSON.stringify(truth(where))}`); }
        }
      };
      for (const q of negatedQuestions(seed)) {
        const at = `seed ${seed} "${q.q}"`; const a = await engine.ask(q.q);
        const verdict = verdictOf(a, [q.direct === null ? null : truth(q.direct, q.by)]); mark(g, q.template, verdict);
        if (verdict === 'wrong') wrong.push(`${at} -> ${JSON.stringify(figureOf(a))} | ${a.interpretation.join(' ; ').slice(0, 160)}`);
        await walk(at, q.q, a, (_m, id) => q.ids?.[id]);
      }
      // a choice for an item inside a list keeps the negation (the yes/no reading and the status reading of "done")
      const done: Record<string, string> = { 'order.status=done': "NOT coalesce(o.status='done',0)", 'order.done=yes': "coalesce(o.done,'') = 'no'" };
      for (const [neg, list, other] of [['excluding', 'held and done', 'held'], ['excluding', 'done and north', 'north'], ['except', 'web, done', 'web'], ['without', 'north or done', 'north'], ['other than', 'high and done', 'high']]) {
        const q = `how many orders ${neg} ${list}`; const at = `seed ${seed} "${q}"`;
        const a = await engine.ask(q); mark(g, 'choice inside a list', verdictOf(a, [null, null]));
        for (const id of Object.keys(done)) {
          const got = await engine.ask(q, { choices: { done: id } }); const want = truth(`NOT coalesce(${ITEM[other!]},0) AND ${done[id]}`);
          mark(g, 'choice inside a list', got.status === 'ok' ? (sameFigure(figureOf(got), want) ? 'right' : 'wrong') : got.status === 'ambiguous' ? 'ambiguous' : 'refused');
          if (got.status !== 'ok' || !sameFigure(figureOf(got), want)) wrong.push(`${at} choice ${id} -> ${got.status} ${JSON.stringify(figureOf(got))} truth ${JSON.stringify(want)} | ${got.summary.slice(0, 160)}`);
        }
        await walk(at, q, a, (_m, id) => (done[id] ? `NOT coalesce(${ITEM[other!]},0) AND ${done[id]}` : undefined));
      }
      // a limiting word that a column holds: two readings, in every position
      for (const w of LIMITS) for (const [x, y] of [['north', ITEM['north']!], ['web', ITEM['web']!], ['open', "o.status='open'"]] as Array<[string, string]>) {
        for (const q of [`how many ${w} ${x} orders`, `how many orders ${w} ${x}`, `how many ${x} orders ${w}`, `how many orders that are ${w} ${x}`]) {
          const at = `seed ${seed} "${q}"`; const a = await engine.ask(q); const both = `o.stage='${w}' AND ${y}`;
          // ("all" is the sentence's own in "all north orders" and at its end: the figure may then be the plain one, which the answer says)
          const verdict = verdictOf(a, w === 'all' ? [truth(y)] : [truth(both), truth(y)]); mark(g, `limiting word ${w}`, verdict);
          if (verdict === 'wrong') wrong.push(`${at} -> ${JSON.stringify(figureOf(a))} | ${a.interpretation.join(' ; ').slice(0, 160)}`);
          if (w !== 'all') await walk(at, q, a, (m, id) => (m !== w ? undefined : id === 'grammar' ? y : id === `order.stage=${w}` ? both : undefined));
        }
        const cued = `how many ${x} orders with stage ${w}`; const c = await engine.ask(cued); const v = verdictOf(c, [truth(`o.stage='${w}' AND ${y}`)]); mark(g, 'limiting word, cued', v);
        if (v === 'wrong') wrong.push(`seed ${seed} "${cued}" -> ${JSON.stringify(figureOf(c))}`);
      }
      source.close(); b.db.close(); fs.rmSync(b.file); fs.rmSync(b.ont);
    }
    gridReport('lists after a negation, limiting words', g, broken, wrong);
    process.stdout.write(`choices right: ${choicesRight}; suggested questions: ${asks} offered, ${asks - broken.length} are their reading\n`);
    if (process.env['INVARIANT_SHOW']) process.stdout.write([...wrong.slice(0, 40), ...broken.slice(0, 20)].join('\n') + '\n');
    expect(broken.slice(0, 20)).toEqual([]);
    expect(wrong.slice(0, 20), `${wrong.length} wrong figures`).toEqual([]);
  }, 250_000);
});

// the third validation pass, row by row: 'all' = every item of the list is excluded; 'ask' = two readings, asked back; 'only' = the word or grammar, asked back
const PASS3: Array<['all' | 'ask' | 'only', string, string]> = [
  ["all", "how many orders excluding north and web", "not coalesce(depot='north',0) and not coalesce(channel='web',0)"],
  ["all", "how many orders excluding web and north", "not coalesce(channel='web',0) and not coalesce(depot='north',0)"],
  ["all", "how many orders excluding high and web", "not coalesce(priority='high',0) and not coalesce(channel='web',0)"],
  ["all", "how many orders excluding north and high", "not coalesce(depot='north',0) and not coalesce(priority='high',0)"],
  ["all", "how many orders excluding held and north", "not coalesce(status='held',0) and not coalesce(depot='north',0)"],
  ["all", "how many orders excluding north and held", "not coalesce(depot='north',0) and not coalesce(status='held',0)"],
  ["all", "how many orders excluding web and final", "not coalesce(channel='web',0) and not coalesce(stage='final',0)"],
  ["all", "how many orders excluding paid and north", "not coalesce(paid='yes',0) and not coalesce(depot='north',0)"],
  ["all", "how many orders excluding paid and web", "not coalesce(paid='yes',0) and not coalesce(channel='web',0)"],
  ["all", "how many orders excluding high and held", "not coalesce(priority='high',0) and not coalesce(status='held',0)"],
  ["all", "how many orders excluding AT and web", "not coalesce(country='AT',0) and not coalesce(channel='web',0)"],
  ["all", "how many orders excluding web and AT", "not coalesce(channel='web',0) and not coalesce(country='AT',0)"],
  ["all", "how many orders excluding final and high", "not coalesce(stage='final',0) and not coalesce(priority='high',0)"],
  ["all", "how many orders excluding north, web", "not coalesce(depot='north',0) and not coalesce(channel='web',0)"],
  ["all", "how many orders excluding web, north", "not coalesce(channel='web',0) and not coalesce(depot='north',0)"],
  ["all", "how many orders excluding high, web", "not coalesce(priority='high',0) and not coalesce(channel='web',0)"],
  ["all", "how many orders excluding north, high", "not coalesce(depot='north',0) and not coalesce(priority='high',0)"],
  ["all", "how many orders excluding held, north", "not coalesce(status='held',0) and not coalesce(depot='north',0)"],
  ["all", "how many orders excluding north, held", "not coalesce(depot='north',0) and not coalesce(status='held',0)"],
  ["all", "how many orders excluding web, final", "not coalesce(channel='web',0) and not coalesce(stage='final',0)"],
  ["all", "how many orders excluding high, held", "not coalesce(priority='high',0) and not coalesce(status='held',0)"],
  ["all", "how many orders excluding web, AT", "not coalesce(channel='web',0) and not coalesce(country='AT',0)"],
  ["all", "how many orders excluding final, high", "not coalesce(stage='final',0) and not coalesce(priority='high',0)"],
  ["all", "how many orders except north and web", "not coalesce(depot='north',0) and not coalesce(channel='web',0)"],
  ["all", "how many orders except web and north", "not coalesce(channel='web',0) and not coalesce(depot='north',0)"],
  ["all", "how many orders except high and web", "not coalesce(priority='high',0) and not coalesce(channel='web',0)"],
  ["all", "how many orders except north and high", "not coalesce(depot='north',0) and not coalesce(priority='high',0)"],
  ["all", "how many orders except held and north", "not coalesce(status='held',0) and not coalesce(depot='north',0)"],
  ["all", "how many orders except north and held", "not coalesce(depot='north',0) and not coalesce(status='held',0)"],
  ["all", "how many orders except web and final", "not coalesce(channel='web',0) and not coalesce(stage='final',0)"],
  ["all", "how many orders except paid and north", "not coalesce(paid='yes',0) and not coalesce(depot='north',0)"],
  ["all", "how many orders except paid and web", "not coalesce(paid='yes',0) and not coalesce(channel='web',0)"],
  ["all", "how many orders except high and held", "not coalesce(priority='high',0) and not coalesce(status='held',0)"],
  ["all", "how many orders except AT and web", "not coalesce(country='AT',0) and not coalesce(channel='web',0)"],
  ["all", "how many orders except web and AT", "not coalesce(channel='web',0) and not coalesce(country='AT',0)"],
  ["all", "how many orders except final and high", "not coalesce(stage='final',0) and not coalesce(priority='high',0)"],
  ["all", "how many orders except north, web", "not coalesce(depot='north',0) and not coalesce(channel='web',0)"],
  ["all", "how many orders except web, north", "not coalesce(channel='web',0) and not coalesce(depot='north',0)"],
  ["all", "how many orders except high, web", "not coalesce(priority='high',0) and not coalesce(channel='web',0)"],
  ["all", "how many orders except north, high", "not coalesce(depot='north',0) and not coalesce(priority='high',0)"],
  ["all", "how many orders except held, north", "not coalesce(status='held',0) and not coalesce(depot='north',0)"],
  ["all", "how many orders except north, held", "not coalesce(depot='north',0) and not coalesce(status='held',0)"],
  ["all", "how many orders except web, final", "not coalesce(channel='web',0) and not coalesce(stage='final',0)"],
  ["all", "how many orders except high, held", "not coalesce(priority='high',0) and not coalesce(status='held',0)"],
  ["all", "how many orders except web, AT", "not coalesce(channel='web',0) and not coalesce(country='AT',0)"],
  ["all", "how many orders except final, high", "not coalesce(stage='final',0) and not coalesce(priority='high',0)"],
  ["all", "how many orders without north and web", "not coalesce(depot='north',0) and not coalesce(channel='web',0)"],
  ["all", "how many orders without web and north", "not coalesce(channel='web',0) and not coalesce(depot='north',0)"],
  ["all", "how many orders without high and web", "not coalesce(priority='high',0) and not coalesce(channel='web',0)"],
  ["all", "how many orders without north and high", "not coalesce(depot='north',0) and not coalesce(priority='high',0)"],
  ["all", "how many orders without held and north", "not coalesce(status='held',0) and not coalesce(depot='north',0)"],
  ["all", "how many orders without north and held", "not coalesce(depot='north',0) and not coalesce(status='held',0)"],
  ["all", "how many orders without web and final", "not coalesce(channel='web',0) and not coalesce(stage='final',0)"],
  ["all", "how many orders without paid and north", "not coalesce(paid='yes',0) and not coalesce(depot='north',0)"],
  ["all", "how many orders without paid and web", "not coalesce(paid='yes',0) and not coalesce(channel='web',0)"],
  ["all", "how many orders without high and held", "not coalesce(priority='high',0) and not coalesce(status='held',0)"],
  ["all", "how many orders without AT and web", "not coalesce(country='AT',0) and not coalesce(channel='web',0)"],
  ["all", "how many orders without web and AT", "not coalesce(channel='web',0) and not coalesce(country='AT',0)"],
  ["all", "how many orders without final and high", "not coalesce(stage='final',0) and not coalesce(priority='high',0)"],
  ["all", "how many orders without north, web", "not coalesce(depot='north',0) and not coalesce(channel='web',0)"],
  ["all", "how many orders without web, north", "not coalesce(channel='web',0) and not coalesce(depot='north',0)"],
  ["all", "how many orders without high, web", "not coalesce(priority='high',0) and not coalesce(channel='web',0)"],
  ["all", "how many orders without north, high", "not coalesce(depot='north',0) and not coalesce(priority='high',0)"],
  ["all", "how many orders without held, north", "not coalesce(status='held',0) and not coalesce(depot='north',0)"],
  ["all", "how many orders without north, held", "not coalesce(depot='north',0) and not coalesce(status='held',0)"],
  ["all", "how many orders without web, final", "not coalesce(channel='web',0) and not coalesce(stage='final',0)"],
  ["all", "how many orders without high, held", "not coalesce(priority='high',0) and not coalesce(status='held',0)"],
  ["all", "how many orders without web, AT", "not coalesce(channel='web',0) and not coalesce(country='AT',0)"],
  ["all", "how many orders without final, high", "not coalesce(stage='final',0) and not coalesce(priority='high',0)"],
  ["ask", "how many orders not north and web", "not coalesce(depot='north',0) and not coalesce(channel='web',0)"],
  ["ask", "how many orders not web and north", "not coalesce(channel='web',0) and not coalesce(depot='north',0)"],
  ["ask", "how many orders not high and web", "not coalesce(priority='high',0) and not coalesce(channel='web',0)"],
  ["ask", "how many orders not north and high", "not coalesce(depot='north',0) and not coalesce(priority='high',0)"],
  ["ask", "how many orders not held and north", "not coalesce(status='held',0) and not coalesce(depot='north',0)"],
  ["ask", "how many orders not north and held", "not coalesce(depot='north',0) and not coalesce(status='held',0)"],
  ["ask", "how many orders not web and final", "not coalesce(channel='web',0) and not coalesce(stage='final',0)"],
  ["ask", "how many orders not paid and north", "not coalesce(paid='yes',0) and not coalesce(depot='north',0)"],
  ["ask", "how many orders not paid and web", "not coalesce(paid='yes',0) and not coalesce(channel='web',0)"],
  ["ask", "how many orders not high and held", "not coalesce(priority='high',0) and not coalesce(status='held',0)"],
  ["ask", "how many orders not AT and web", "not coalesce(country='AT',0) and not coalesce(channel='web',0)"],
  ["ask", "how many orders not web and AT", "not coalesce(channel='web',0) and not coalesce(country='AT',0)"],
  ["ask", "how many orders not final and high", "not coalesce(stage='final',0) and not coalesce(priority='high',0)"],
  ["ask", "how many orders not north, web", "not coalesce(depot='north',0) and not coalesce(channel='web',0)"],
  ["ask", "how many orders not web, north", "not coalesce(channel='web',0) and not coalesce(depot='north',0)"],
  ["ask", "how many orders not high, web", "not coalesce(priority='high',0) and not coalesce(channel='web',0)"],
  ["ask", "how many orders not north, high", "not coalesce(depot='north',0) and not coalesce(priority='high',0)"],
  ["ask", "how many orders not held, north", "not coalesce(status='held',0) and not coalesce(depot='north',0)"],
  ["ask", "how many orders not north, held", "not coalesce(depot='north',0) and not coalesce(status='held',0)"],
  ["ask", "how many orders not web, final", "not coalesce(channel='web',0) and not coalesce(stage='final',0)"],
  ["ask", "how many orders not high, held", "not coalesce(priority='high',0) and not coalesce(status='held',0)"],
  ["ask", "how many orders not web, AT", "not coalesce(channel='web',0) and not coalesce(country='AT',0)"],
  ["ask", "how many orders not final, high", "not coalesce(stage='final',0) and not coalesce(priority='high',0)"],
  ["all", "how many orders except for north and web", "not coalesce(depot='north',0) and not coalesce(channel='web',0)"],
  ["all", "how many orders except for web and north", "not coalesce(channel='web',0) and not coalesce(depot='north',0)"],
  ["all", "how many orders except for high and web", "not coalesce(priority='high',0) and not coalesce(channel='web',0)"],
  ["all", "how many orders except for north and high", "not coalesce(depot='north',0) and not coalesce(priority='high',0)"],
  ["all", "how many orders except for held and north", "not coalesce(status='held',0) and not coalesce(depot='north',0)"],
  ["all", "how many orders except for north and held", "not coalesce(depot='north',0) and not coalesce(status='held',0)"],
  ["all", "how many orders except for web and final", "not coalesce(channel='web',0) and not coalesce(stage='final',0)"],
  ["all", "how many orders except for paid and north", "not coalesce(paid='yes',0) and not coalesce(depot='north',0)"],
  ["all", "how many orders except for paid and web", "not coalesce(paid='yes',0) and not coalesce(channel='web',0)"],
  ["all", "how many orders except for high and held", "not coalesce(priority='high',0) and not coalesce(status='held',0)"],
  ["all", "how many orders except for web and AT", "not coalesce(channel='web',0) and not coalesce(country='AT',0)"],
  ["all", "how many orders except for final and high", "not coalesce(stage='final',0) and not coalesce(priority='high',0)"],
  ["all", "how many orders except for north, web", "not coalesce(depot='north',0) and not coalesce(channel='web',0)"],
  ["all", "how many orders except for web, north", "not coalesce(channel='web',0) and not coalesce(depot='north',0)"],
  ["all", "how many orders except for high, web", "not coalesce(priority='high',0) and not coalesce(channel='web',0)"],
  ["all", "how many orders except for north, high", "not coalesce(depot='north',0) and not coalesce(priority='high',0)"],
  ["all", "how many orders except for held, north", "not coalesce(status='held',0) and not coalesce(depot='north',0)"],
  ["all", "how many orders except for north, held", "not coalesce(depot='north',0) and not coalesce(status='held',0)"],
  ["all", "how many orders except for web, final", "not coalesce(channel='web',0) and not coalesce(stage='final',0)"],
  ["all", "how many orders except for high, held", "not coalesce(priority='high',0) and not coalesce(status='held',0)"],
  ["all", "how many orders except for web, AT", "not coalesce(channel='web',0) and not coalesce(country='AT',0)"],
  ["all", "how many orders except for final, high", "not coalesce(stage='final',0) and not coalesce(priority='high',0)"],
  ["all", "how many orders other than north and web", "not coalesce(depot='north',0) and not coalesce(channel='web',0)"],
  ["all", "how many orders other than web and north", "not coalesce(channel='web',0) and not coalesce(depot='north',0)"],
  ["all", "how many orders other than high and web", "not coalesce(priority='high',0) and not coalesce(channel='web',0)"],
  ["all", "how many orders other than north and high", "not coalesce(depot='north',0) and not coalesce(priority='high',0)"],
  ["all", "how many orders other than held and north", "not coalesce(status='held',0) and not coalesce(depot='north',0)"],
  ["all", "how many orders other than north and held", "not coalesce(depot='north',0) and not coalesce(status='held',0)"],
  ["all", "how many orders other than web and final", "not coalesce(channel='web',0) and not coalesce(stage='final',0)"],
  ["all", "how many orders other than paid and north", "not coalesce(paid='yes',0) and not coalesce(depot='north',0)"],
  ["all", "how many orders other than paid and web", "not coalesce(paid='yes',0) and not coalesce(channel='web',0)"],
  ["all", "how many orders other than high and held", "not coalesce(priority='high',0) and not coalesce(status='held',0)"],
  ["all", "how many orders other than AT and web", "not coalesce(country='AT',0) and not coalesce(channel='web',0)"],
  ["all", "how many orders other than web and AT", "not coalesce(channel='web',0) and not coalesce(country='AT',0)"],
  ["all", "how many orders other than final and high", "not coalesce(stage='final',0) and not coalesce(priority='high',0)"],
  ["all", "how many orders other than north, web", "not coalesce(depot='north',0) and not coalesce(channel='web',0)"],
  ["all", "how many orders other than web, north", "not coalesce(channel='web',0) and not coalesce(depot='north',0)"],
  ["all", "how many orders other than high, web", "not coalesce(priority='high',0) and not coalesce(channel='web',0)"],
  ["all", "how many orders other than north, high", "not coalesce(depot='north',0) and not coalesce(priority='high',0)"],
  ["all", "how many orders other than held, north", "not coalesce(status='held',0) and not coalesce(depot='north',0)"],
  ["all", "how many orders other than north, held", "not coalesce(depot='north',0) and not coalesce(status='held',0)"],
  ["all", "how many orders other than web, final", "not coalesce(channel='web',0) and not coalesce(stage='final',0)"],
  ["all", "how many orders other than high, held", "not coalesce(priority='high',0) and not coalesce(status='held',0)"],
  ["all", "how many orders other than web, AT", "not coalesce(channel='web',0) and not coalesce(country='AT',0)"],
  ["all", "how many orders other than final, high", "not coalesce(stage='final',0) and not coalesce(priority='high',0)"],
  ["only", "how many only north orders", "o.depot='north'"],
  ["only", "how many orders only north", "o.depot='north'"],
  ["only", "how many orders that are only north", "o.depot='north'"],
  ["only", "how many north orders only", "o.depot='north'"],
  ["only", "how many only open orders", "o.status='open'"],
  ["only", "how many orders only open", "o.status='open'"],
  ["only", "how many orders that are only open", "o.status='open'"],
  ["only", "how many open orders only", "o.status='open'"],
  ["only", "how many only web orders", "o.channel='web'"],
  ["only", "how many orders only web", "o.channel='web'"],
  ["only", "how many orders that are only web", "o.channel='web'"],
  ["only", "how many web orders only", "o.channel='web'"],
  ["only", "how many only high orders", "o.priority='high'"],
  ["only", "how many orders only high", "o.priority='high'"],
  ["only", "how many orders that are only high", "o.priority='high'"],
  ["only", "how many high orders only", "o.priority='high'"],
  ["only", "how many orders only in north", "o.depot='north'"],
  ["only", "how many open orders only today", "(o.status='open' and date(o.created_at,'-8 hours')='2026-12-22')"],
  ["only", "how many orders only not north", "(not o.depot='north')"],
];
/** the ordinary questions the earlier build asked back or refused: answered again (SQL), or still asked back because the data holds a second reading (null) */
const COST3: Array<[string, string | null]> = [
  ...([['north south', "o.depot IN ('north','south')"], ['open held', "o.status IN ('open','held')"], ['open closed', "o.status IN ('open','closed')"], ['web phone', "o.channel IN ('web','phone')"], ['high low', "o.priority IN ('high','low')"]] as Array<[string, string]>)
    .flatMap(([x, w]): Array<[string, string]> => [[`how many ${x} orders`, w], [`how many orders are ${x}`, w]]),
  ['how many AT DE orders', "o.country IN ('AT','DE')"], ['how many AT, DE orders', "o.country IN ('AT','DE')"], ['how many north south or east orders', "o.depot IN ('north','south','east')"],
  ['how many high orders with amount over 100', "o.priority='high' AND o.amount > 100"], ['how many orders with amount over 100 and qty under 3', 'o.amount > 100 AND o.qty < 3'],
  ['how many orders with amount over 100 and qty more than 5', 'o.amount > 100 AND o.qty > 5'], ['how many orders with amount over 100 or qty more than 5', 'o.amount > 100 OR o.qty > 5'],
  ['how many orders with qty over 3 except north', "o.qty > 3 AND NOT coalesce(o.depot='north',0)"],
  ['how many orders AT the north depot', null],   // the country column holds AT: the code or the preposition
  ['how many orders IN the north depot', null],   // two columns hold IN
  ['how many only over orders', null],            // a column holds "only" and "over"
];

describe.runIf(sqlite)('the third validation pass before release', () => {
  it('each row gets the figure of its one reading or is asked back; ordinary questions are answered', async () => {
    const b = await buildNegated(5); const wrong: string[] = []; const g: Grid = new Map();
    const source = await SqliteSource.open(b.file); const engine = new OntologyEngine({ ontology: loadOntology(b.ont), source, now: new Date('2026-12-23T07:55:00Z'), timezone: 'America/Los_Angeles' } as EngineOptions);
    const num = (where: string): number => Number((b.db.prepare(`SELECT count(*) AS n ${FROM} WHERE ${where}`).all()[0] as { n: number }).n);
    const day = (w: string): string => w.replace(/date\(o\.created_at,'-8 hours'\)/g, "date(o.created_at,'-8 hours')");
    for (const [kind, q, where] of PASS3) {
      const a = await engine.ask(q); const want = num(day(where));
      const good = kind === 'all' ? a.status === 'ok' && sameFigure(figureOf(a), want) : a.status === 'ambiguous';
      mark(g, `pass 3 ${kind}`, a.status === 'ok' ? (good ? 'right' : 'wrong') : a.status === 'ambiguous' ? 'ambiguous' : 'refused');
      if (!good) wrong.push(`"${q}" -> ${a.status} ${a.status === 'ok' ? JSON.stringify(figureOf(a)) : a.summary.slice(0, 150)}; reading ${want}`);
      if (kind === 'only' && good) { const c = a.clarifications![0]!; const got = await engine.ask(q, { choices: { [c.mention]: 'grammar' } }); if (got.status !== 'ok' || !sameFigure(figureOf(got), want)) wrong.push(`"${q}" read as grammar -> ${got.status} ${JSON.stringify(figureOf(got))}, truth ${want}`); }
    }
    for (const [q, where] of COST3) {
      const a = await engine.ask(q); const good = where === null ? a.status !== 'ok' : a.status === 'ok' && sameFigure(figureOf(a), num(where));
      mark(g, 'cost rows', a.status === 'ok' ? (good ? 'right' : 'wrong') : a.status === 'ambiguous' ? 'ambiguous' : 'refused');
      if (!good) wrong.push(`"${q}" -> ${a.status} ${a.status === 'ok' ? JSON.stringify(figureOf(a)) : a.summary.slice(0, 150)}`);
    }
    // the yes/no and the status reading of "done" after "excluding"; the suggested questions of "weren't done or held"
    for (const [id, where] of [['order.done=yes', "o.done='no' AND o.status<>'held'"], ['order.status=done', "o.status NOT IN ('done','held')"]] as Array<[string, string]>) {
      const a = await engine.ask('how many orders excluding held and done', { choices: { done: id } });
      if (a.status !== 'ok' || !sameFigure(figureOf(a), num(where))) wrong.push(`excluding held and done + ${id} -> ${a.status} ${JSON.stringify(figureOf(a))}, truth ${num(where)}`);
    }
    const broken = await engine.ask("how many orders that weren't or held with status done");
    if (broken.status === 'ok') wrong.push(`a negation joined to nothing was answered: ${JSON.stringify(figureOf(broken))}`);
    const offered = await engine.ask("how many orders that weren't done or held");
    for (const i of offered.clarifications?.[0]?.interpretations ?? []) if (/or held/.test(/; ask: (.+)$/.exec(i.label)?.[1] ?? '')) wrong.push(`a broken suggestion is printed: ${i.label}`);
    source.close(); b.db.close(); fs.rmSync(b.file); fs.rmSync(b.ont);
    gridReport('third validation pass', g, [], wrong);
    if (process.env['INVARIANT_SHOW']) process.stdout.write(wrong.slice(0, 40).join('\n') + '\n');
    expect(wrong.slice(0, 20), `${wrong.length} rows not as expected`).toEqual([]);
  }, 250_000);
});

// reviewed definitions whose synonym equals a value of one column, a value of two, a phrase with a small word and a value, a phrase with another column's value
async function buildPhrases(seed: number): Promise<{ file: string; ont: string; db: Db }> {
  const file = path.join(dir, `phr-${seed}.sqlite`); const ont = path.join(dir, `phr-${seed}.json`); const r = rng(seed);
  const { DatabaseSync } = await loadSqlite() as unknown as { DatabaseSync: new (p: string) => Db };
  const db = new DatabaseSync(file); const pick = (xs: string[]): string => xs[Math.floor(r() * xs.length)]!;
  db.exec('CREATE TABLE parcels (id INTEGER PRIMARY KEY, kind TEXT, shape TEXT, state TEXT, via TEXT, stamp TEXT)');
  const add = db.prepare('INSERT INTO parcels (kind, shape, state, via, stamp) VALUES (?, ?, ?, ?, ?)');
  for (let i = 0; i < 90; i++) add.run(pick(['Crate', 'Box', 'Drum']), pick(['crates', 'tubes', 'bags']), pick(['sealed', 'open', 'held']), pick(['in', 'road', 'desk']), pick(['yes', 'no', '']));
  const text = (column: string) => ({ entity: 'parcel', column, type: 'string', synonyms: [column], values: { sample: true } });
  const def = (label: string, synonyms: string[], column: string, value: string) => ({ label, base: 'parcel', agg: 'count', synonyms, where: [{ dimension: `parcel.${column}`, op: 'eq', value }] });
  fs.writeFileSync(ont, JSON.stringify({ version: 1, name: 'invented phrases', entities: { parcel: { table: 'parcels', primaryKey: 'id', synonyms: ['parcel', 'parcels'] } }, joins: {},
    dimensions: Object.fromEntries(['kind', 'shape', 'state', 'via', 'stamp'].map((c) => [`parcel.${c}`, text(c)])),
    metrics: {
      parcel_count: { label: 'number of parcels', base: 'parcel', agg: 'count', synonyms: ['parcels'] },
      held_count: def('parcels on hold', ['held'], 'stamp', 'yes'),
      crate_count: def('number of crate parcels', ['crates', 'crate parcels'], 'kind', 'Crate'),
      desk_count: def('parcels taken in by a desk', ['taken in by a desk', 'parcels taken in by a desk'], 'stamp', 'no'),
      road_count: def('parcels sent by road', ['sent by road', 'parcels sent by road'], 'stamp', 'yes'),
    } }));
  return { file, ont, db };
}

describe.runIf(sqlite)('invariants over definitions that name a phrase of values', () => {
  it('ok is the definition without a cue and the column with one; else it is asked back or refused', async () => {
    const g: Grid = new Map(); const wrong: string[] = [];
    // [phrase, the definition's SQL, the cue form, the cue's SQL, template]
    const cases: Array<[string, string, string, string, string]> = [
      ['held', "stamp='yes'", 'with state held', "state='held'", 'a: value of one column'],
      ['crates', "kind='Crate'", 'with shape crates', "shape='crates'", 'b: value of two columns'],
      ['crate parcels', "kind='Crate'", 'with shape crate', "shape='crates'", 'b: value of two columns'],   // (the value in the singular after the cue)
      ['parcels taken in by a desk', "stamp='no'", 'with via desk', "via='desk'", 'c: small word and value'],
      ['parcels sent by road', "stamp='yes'", 'with via road', "via='road'", 'd: another column value'],
    ];
    for (const seed of SEEDS) {
      const b = await buildPhrases(seed); const source = await SqliteSource.open(b.file); const engine = new OntologyEngine({ ontology: loadOntology(b.ont), source } as EngineOptions);
      const num = (where: string): number => Number((b.db.prepare(`SELECT count(*) AS n FROM parcels WHERE ${where}`).all()[0] as { n: number }).n);
      for (const [phrase, def, cue, col, template] of cases) {
        const noun = phrase.includes('parcels') ? phrase : `${phrase} parcels`; const open = "state='open'";
        const asked: Array<[string, string, Array<number | null>]> = [
          ['plain', `how many ${phrase}`, [num(def)]],
          ['plain, with a condition', `how many ${phrase} with state open`, [num(`${def} AND ${open}`)]],
          ['cue', `how many parcels ${cue}`, [num(col)]],
          ['negated', `how many parcels not ${phrase}`, [num(`NOT (${def})`)]],
          ['limiting word', `how many only ${noun}`, [num(def)]],
          ['excluded list', `how many parcels excluding ${phrase} and tubes`, [num(`NOT (${def}) AND shape<>'tubes'`)]],
        ];
        for (const [form, q, readings] of asked) {
          const a = await engine.ask(q); const v = verdictOf(a, readings); mark(g, `${template.slice(0, 2)} ${form}`, v);
          if (v === 'wrong') wrong.push(`seed ${seed} "${q}" -> ${JSON.stringify(figureOf(a))}, reading ${readings} | ${a.interpretation.join(' ; ').slice(0, 160)}`);
        }
      }
      source.close(); b.db.close(); fs.rmSync(b.file); fs.rmSync(b.ont);
    }
    gridReport('definitions that name a phrase of values', g, [], wrong);
    if (process.env['INVARIANT_SHOW']) process.stdout.write(wrong.slice(0, 40).join('\n') + '\n');
    expect(wrong.slice(0, 20), `${wrong.length} wrong figures`).toEqual([]);
    for (const [name, row] of g) if (name.endsWith(' plain')) expect([name, row.right]).toEqual([name, row.asked]);
  }, 250_000);

  it('"of" is part of a phrase: a definition "total of parcels" is not what "total parcels" says', async () => {
    const b = await buildPhrases(11); const o = JSON.parse(fs.readFileSync(b.ont, 'utf8')) as { metrics: Record<string, unknown> };
    o.metrics['desk_total'] = { label: 'desk total', base: 'parcel', agg: 'count', synonyms: ['total of parcels'], where: [{ dimension: 'parcel.via', op: 'eq', value: 'desk' }] };
    fs.writeFileSync(b.ont, JSON.stringify(o));
    const source = await SqliteSource.open(b.file); const engine = new OntologyEngine({ ontology: loadOntology(b.ont), source } as EngineOptions);
    const count = (where: string): number => Number((b.db.prepare(`SELECT count(*) AS n FROM parcels WHERE ${where}`).all()[0] as { n: number }).n);
    const short = await engine.ask('how many total parcels'); expect(short.status === 'ok' ? figureOf(short) : count('1')).toBe(count('1'));
    const whole = await engine.ask('how many total of parcels'); expect([whole.status, figureOf(whole)]).toEqual(['ok', count("via='desk'")]);
    source.close(); b.db.close(); fs.rmSync(b.file); fs.rmSync(b.ont);
  }, 60_000);
});

// ───────────── 0.2.6: a choice for an item inside a negated list keeps the negation, whatever kind of word the item is ─────────────
const SMALL_CODES = ['OR', 'IN', 'AT', 'NO', 'ON', 'TO'];
async function buildScoped(seed: number): Promise<{ file: string; ont: string; db: Db }> {
  const r = rng(seed * 13 + 5); const pick = <T>(xs: T[]): T => xs[Math.floor(r() * xs.length)]!;
  const { DatabaseSync } = await loadSqlite() as unknown as { DatabaseSync: new (p: string, o?: { readOnly?: boolean }) => Db };
  const file = path.join(dir, `s${seed}.sqlite`); const w = new DatabaseSync(file);
  w.exec('CREATE TABLE customers (id INTEGER PRIMARY KEY, state TEXT)');
  w.exec('CREATE TABLE orders (id INTEGER PRIMARY KEY, customer_id INTEGER, channel TEXT, depot TEXT, status TEXT, stage TEXT, priority TEXT, done TEXT, to_do TEXT, country TEXT, amount INTEGER, packed_on TEXT)');
  const codes = [...SMALL_CODES, 'DE', 'FR'];
  w.exec('BEGIN');
  const cus = w.prepare('INSERT INTO customers VALUES (?,?)'); for (let i = 1; i <= 60; i++) cus.run(i, i <= codes.length ? codes[i - 1]! : pick(codes));
  const ins = w.prepare('INSERT INTO orders VALUES (?,?,?,?,?,?,?,?,?,?,?,?)'); const yn = (p: number): string => (r() < p ? 'yes' : 'no');
  const states = ['open', 'held', 'new', 'done', 'to do', 'not done'];
  for (let i = 1; i <= 600; i++) ins.run(i, r() < 0.05 ? null : 1 + Math.floor(r() * 60), pick(['web', 'shop', 'phone']), pick(['north', 'south', 'east']), i <= states.length ? states[i - 1]! : pick(states), pick(['cut', 'weld', 'ship']), pick(['only', 'high', 'low']), yn(0.35), yn(0.25), i <= codes.length ? codes[i - 1]! : r() < 0.08 ? null : pick(codes), 1 + Math.floor(r() * 300), pick(['2026-11-03', '2026-11-28', '2026-12-22', '2026-12-05', '2026-10-09']));
  w.exec('COMMIT'); w.close();
  const col = (entity: string, column: string) => ({ entity, column, type: 'string', synonyms: [column.replace(/_/g, ' ')], values: { sample: true } });
  const ont = path.join(dir, `s${seed}.json`);
  fs.writeFileSync(ont, JSON.stringify({ version: 1, name: 'scoped (invented)', entities: { order: { table: 'orders', primaryKey: 'id', synonyms: ['order', 'orders'] }, customer: { table: 'customers', primaryKey: 'id', synonyms: ['customer', 'customers'] } },
    joins: { order_customer: { from: 'order', to: 'customer', on: [{ left: 'customer_id', right: 'id' }] } },
    dimensions: { ...Object.fromEntries(['channel', 'depot', 'status', 'stage', 'priority', 'done', 'to_do', 'country'].map((c) => [`order.${c}`, col('order', c)])), 'customer.state': col('customer', 'state'), 'order.amount': { entity: 'order', column: 'amount', type: 'number', synonyms: ['amount'] }, 'order.packed_on': { entity: 'order', column: 'packed_on', type: 'date', synonyms: ['packed on'] } },
    metrics: { order_count: { label: 'number of orders', base: 'order', agg: 'count', synonyms: ['orders', 'number of orders'], time: 'order.packed_on' },
      made_count: { label: 'made jobs', base: 'order', agg: 'count', synonyms: ['made'], where: [{ dimension: 'order.stage', op: 'eq', value: 'weld' }] } } }));
  return { file, ont, db: new DatabaseSync(file, { readOnly: true }) };
}
const SCOPED_FROM = 'FROM orders o LEFT JOIN customers c ON c.id = o.customer_id';
const PLAIN_ITEM: Record<string, string> = { web: "o.channel='web'", north: "o.depot='north'", held: "o.status='held'" };
const notSql = (x: string): string => `NOT coalesce((${x}),0)`;
/** what a chosen reading id says, inside a negation or not; undefined = not a condition of its own here */
function scopedReading(id: string, negated: boolean): string | undefined {
  if (id === 'grammar') return '1=1';
  if (id.startsWith('metric:')) return negated ? notSql("o.stage='weld'") : "o.stage='weld'";
  const m = /^(not:)?(order|customer)\.([a-z_]+)=(.*)$/.exec(id); if (!m) return undefined;
  const column = `${m[2] === 'order' ? 'o' : 'c'}.${m[3]}`; const v = m[4]!;
  if ((v === 'yes' || v === 'no') && m[3] !== 'status') return `${column}='${negated && v === 'yes' ? 'no' : v}'`;
  return m[1] || negated ? notSql(`${column}='${v}'`) : `${column}='${v}'`;
}
interface SQ { template: string; q: string; before: string[]; after: string[]; word: string; /** every item excluded; else the two readings of "not … and …" */ all: boolean; /** where the word stands among the items */ at: number }
function scopedQuestions(seed: number): SQ[] {
  const r = rng(seed * 11 + 3); const out: SQ[] = [];
  const pick = <T>(xs: T[]): T => xs[Math.floor(r() * xs.length)]!;
  const excluding = ['excluding', 'except', 'without', 'other than'];
  const words = [...SMALL_CODES.flatMap((c) => [c, c.toLowerCase()]), 'done', 'to do', 'not done', 'only', 'made'];
  const join = (xs: string[], c: string): string => (c === ',' ? (xs.length === 2 ? `${xs[0]}, ${xs[1]}` : `${xs.slice(0, -1).join(', ')} and ${xs.at(-1)}`) : c === 'and' && xs.length > 2 ? `${xs.slice(0, -1).join(', ')} and ${xs.at(-1)}` : xs.join(` ${c} `));
  for (const word of words) {
    const code = SMALL_CODES.includes(word.toUpperCase()) && word.length === 2;
    for (const size of [2, 3]) for (let at = 0; at < size; at++) {
      if (!code && r() < 0.6) continue; if (code && r() < 0.45) continue;
      const others = size === 2 ? [pick(['web', 'north', 'held'])] : ['web', 'north'];
      const items = [...others.slice(0, at), word, ...others.slice(at)]; const c = pick(['and', 'and', ',', 'or']);
      const neg = pick(excluding);
      out.push({ template: `${neg === 'other than' ? 'other than' : 'excluding-type'} ${code ? (word === word.toUpperCase() ? 'CODE' : 'code, small') : word}`, q: `how many orders ${neg} ${join(items, c)}`, before: items.slice(0, at), after: items.slice(at + 1), word, all: true, at });
      if (c !== 'or' && r() < 0.7) out.push({ template: `plain not ${code ? (word === word.toUpperCase() ? 'CODE' : 'code, small') : word}`, q: `how many orders not ${join(items, c)}`, before: items.slice(0, at), after: items.slice(at + 1), word, all: false, at });
    }
    const other = pick(['web', 'north']);
    out.push({ template: 'repeated negator', q: `how many orders not ${other} and not ${word}`, before: [other], after: [], word, all: true, at: 1 });
    out.push({ template: 'repeated excluding', q: `how many orders excluding ${other} and excluding ${word}`, before: [other], after: [], word, all: true, at: 1 });
    out.push({ template: 'one item', q: `how many orders ${pick([...excluding, 'not'])} ${word}`, before: [], after: [], word, all: true, at: 0 });
    out.push({ template: 'one item, small words between', q: `how many orders ${pick(['excluding the', 'not in', 'not in the', 'except in'])} ${word}`, before: [], after: [], word, all: true, at: 0 });
  }
  return out;
}
/** the validation loop's 38 rows (its own fixture there; here the same words over this one) */
const LOOP38: Array<[string, string[], string]> = ['excluding', 'except', 'without', 'other than', 'not'].flatMap((neg) => ([['web and OR', ['web']], ['north and OR', ['north']], ['web, north and OR', ['web', 'north']], ['web, OR', ['web']]] as Array<[string, string[]]>)
  .filter(([items]) => neg !== 'not' || items !== 'web, north and OR').flatMap(([items, others]) => ['order.country', 'customer.state'].map((d): [string, string[], string] => [`how many orders ${neg} ${items}`, others, `${d}=OR`])));

describe.runIf(sqlite)('invariants over a choice for an item inside a negated list', () => {
  it('a small-word code only ONE column holds is an item like any other: "not A and B" is asked back, "excluding A and B" excludes both', async () => {
    const b = await buildScoped(11);
    const o = JSON.parse(fs.readFileSync(b.ont, 'utf8')) as { dimensions: Record<string, unknown> }; delete o.dimensions['customer.state']; fs.writeFileSync(b.ont, JSON.stringify(o));
    const source = await SqliteSource.open(b.file); const engine = new OntologyEngine({ ontology: loadOntology(b.ont), source, now: new Date('2026-12-22T20:00:00Z'), timezone: 'UTC' } as EngineOptions);
    const num = (where: string): number => Number((b.db.prepare(`SELECT count(*) AS n ${SCOPED_FROM} WHERE ${where}`).all()[0] as { n: number }).n);
    const wrong: string[] = [];
    for (const code of SMALL_CODES) for (const items of [`held and ${code}`, `held, ${code}`, `${code} and held`, `web, held and ${code}`]) {
      const parts = items.split(/, | and /).map((w) => PLAIN_ITEM[w] ?? `o.country='${w}'`);
      const all = num(parts.map(notSql).join(' AND ')); const first = num([notSql(parts[0]!), ...parts.slice(1)].join(' AND '));
      for (const neg of ['excluding', 'except', 'without', 'other than']) {
        const q = `how many orders ${neg} ${items}`; const a = await engine.ask(q);
        if (a.status !== 'ok' || figureOf(a) !== all) wrong.push(`"${q}" -> ${a.status} ${JSON.stringify(figureOf(a))}, truth ${all}`);
      }
      const q = `how many orders not ${items}`; const a = await engine.ask(q);
      if (a.status !== 'ambiguous') { wrong.push(`"${q}" -> ${a.status} ${JSON.stringify(figureOf(a))}, to be asked back (${all} or ${first})`); continue; }
      const c = a.clarifications![0]!;
      for (const [id, want] of [['scope:all', all], ['scope:first', first]] as Array<[string, number]>) {
        const got = await engine.ask(q, { choices: { [c.mention]: id } });
        if (got.status !== 'ok' || figureOf(got) !== want) wrong.push(`"${q}" ${id} -> ${got.status} ${JSON.stringify(figureOf(got))}, truth ${want} | ${got.summary.slice(0, 120)}`);
      }
    }
    source.close(); b.db.close(); fs.rmSync(b.file); fs.rmSync(b.ont);
    expect(wrong.slice(0, 20), `${wrong.length} rows`).toEqual([]);
  }, 120_000);
  it('ok is the chosen reading inside its scope; else asked, internal_mismatch or refused', async () => {
    const g: Grid = new Map(); const wrong: string[] = []; const broken: string[] = []; let asks = 0; let loopRows = 0;
    const tally = { asked: 0, right: 0, wrong: 0, ambiguous: 0, mismatch: 0, refused: 0 };
    for (const seed of SEEDS.slice(0, 3)) {
      const b = await buildScoped(seed);
      const source = await SqliteSource.open(b.file); const engine = new OntologyEngine({ ontology: loadOntology(b.ont), source, now: new Date('2026-12-22T20:00:00Z'), timezone: 'UTC' } as EngineOptions);
      const num = (conds: string[]): number => Number((b.db.prepare(`SELECT count(*) AS n ${SCOPED_FROM} WHERE ${conds.map((w) => `(${w})`).join(' AND ')}`).all()[0] as { n: number }).n);
      /** the figures the reading `choices` allows; scope: which items the negation reaches */
      const allowed = (x: SQ, choices: Record<string, string>): number[] => {
        // (the stored value "not done" holds "not done" as one phrase wherever it stands: a choice for it is keyed by the phrase)
        const phrase = choices['not done'];
        // (the last question answered is about the whole list: its mention is the longest)
        const listScope = Object.entries(choices).filter(([, v]) => v.startsWith('scope:')).sort((a, b) => b[0].length - a[0].length)[0]?.[1];
        if (phrase) {
          // excluded: right after an excluding word or a "not" of its own, or a later item of an excluding word's list
          const under = /(excluding|except|without|other than|except in|excluding the) not done| not not done/.test(x.q) || /^how many orders (excluding|except|without|other than)\b.*( and|,| or) not done/.test(x.q);
          const cond = phrase === 'grammar' ? '1=1' : phrase === 'order.status=not done' ? (under ? notSql("o.status='not done'") : "o.status='not done'") : scopedReading(phrase, false)!;
          const rest = [...x.before, ...(x.word === 'done' || x.word === 'not done' ? [] : [x.word]), ...x.after];
          return [num([...rest.map((w, i) => (i === 0 || listScope !== 'scope:first' ? notSql(PLAIN_ITEM[w] ?? '0=1') : PLAIN_ITEM[w] ?? '0=1')), cond])];
        }
        const id = choices[x.word.toLowerCase()]; const scope = listScope;
        const scopes = x.all ? ['all'] : scope === 'scope:all' ? ['all'] : scope === 'scope:first' ? ['first'] : ['all', 'first'];
        // every reading of the words that no choice has settled
        const readings = (w: string): string[] => (PLAIN_ITEM[w] ? [] : w.length === 2 && SMALL_CODES.includes(w.toUpperCase()) ? [`order.country=${w.toUpperCase()}`, `customer.state=${w.toUpperCase()}`] : w === 'only' ? ['order.priority=only'] : w === 'made' ? ['metric:made_count'] : w === 'done' ? ['order.status=done', 'order.done=yes'] : w === 'to do' ? ['order.status=to do', 'order.to_do=yes'] : ['order.status=not done', 'not:order.status=done', 'order.done=no']);
        const out: number[] = [];
        for (const sc of scopes) {
          const excluded = (i: number): boolean => sc === 'all' || i === 0;
          for (const rid of id ? [id] : readings(x.word)) {
            const items = [...x.before, x.word, ...x.after]; if (items.length === 1 && rid === 'grammar') continue;
            const conds = items.map((w, i) => (i === x.at ? scopedReading(rid, excluded(i))! : excluded(i) ? notSql(PLAIN_ITEM[w]!) : PLAIN_ITEM[w]!));
            out.push(num(conds));
          }
        }
        return out;
      };
      for (const x of scopedQuestions(seed)) {
        const at = `seed ${seed} [${x.template}] "${x.q}"`;
        const walk = async (a: Answer, choices: Record<string, string>, depth: number): Promise<void> => {
          if (a.status !== 'ambiguous' || depth > 2) return;
          const c = a.clarifications![0]!;
          for (const i of c.interpretations) {
            const next = { ...choices, [c.mention]: i.id }; const got = await engine.ask(x.q, { choices: next }); tally.asked++;
            const how = `${at} ${JSON.stringify(next)}`;
            if (got.status === 'ok') {
              const want = allowed(x, next);
              if (got.rows.length && want.includes(figureOf(got) as number)) { tally.right++; mark(g, x.template, 'right'); } else { tally.wrong++; mark(g, x.template, 'wrong'); wrong.push(`${how} -> ${JSON.stringify(figureOf(got))}, truth ${want.join(' or ')} | ${got.interpretation.join(' ; ').slice(0, 170)}`); }
            } else if (got.status === 'ambiguous') { tally.ambiguous++; mark(g, x.template, 'ambiguous'); if (got.clarifications![0]!.mention in next) broken.push(`asked again ${how}`); else await walk(got, next, depth + 1); }
            else { if (got.reason === 'internal_mismatch') tally.mismatch++; else tally.refused++; mark(g, x.template, 'refused'); }
            const ask = /; ask: (.+)$/.exec(i.label)?.[1];
            if (ask && depth === 0 && a.clarifications!.length === 1) { asks++; const again = await engine.ask(ask); const want = allowed(x, next); if (again.status !== 'ok' || !want.includes(figureOf(again) as number)) broken.push(`${how}: suggested "${ask}" -> ${again.status} ${JSON.stringify(figureOf(again))}, truth ${want.join(' or ')}`); }
          }
        };
        const a = await engine.ask(x.q);
        if (a.status === 'ok') { const want = allowed(x, {}); const v: Verdict = want.includes(figureOf(a) as number) ? 'right' : 'wrong'; mark(g, x.template, v); if (v === 'wrong') wrong.push(`${at} (no choice) -> ${JSON.stringify(figureOf(a))}, truth ${want.join(' or ')} | ${a.interpretation.join(' ; ').slice(0, 170)}`); }
        await walk(a, {}, 0);
      }
      // the loop's rows, each choice given directly
      for (const [q, others, id] of LOOP38) {
        const got = await engine.ask(q, { choices: { or: id, ...(q.includes(' not ') ? {} : {}) } });
        const want = num([...others.map((w) => notSql(PLAIN_ITEM[w]!)), scopedReading(id, true)!]);
        // (a plain "not … and …" list has a second question: its scope)
        const full = got.status === 'ambiguous' ? await engine.ask(q, { choices: { or: id, [got.clarifications![0]!.mention]: 'scope:all' } }) : got;
        loopRows++;
        const v: Verdict = full.status === 'ok' ? (sameFigure(figureOf(full), want) ? 'right' : 'wrong') : full.status === 'ambiguous' ? 'ambiguous' : 'refused';
        mark(g, "the loop's rows", v);
        if (v !== 'right') wrong.push(`seed ${seed} [loop] "${q}" ${id} -> ${full.status} ${JSON.stringify(figureOf(full))}, truth ${want} | ${full.summary.slice(0, 140)}`);
      }
      source.close(); b.db.close(); fs.rmSync(b.file); fs.rmSync(b.ont);
    }
    gridReport('a choice inside a negated list', g, broken, wrong);
    process.stdout.write(`choices inside a list: ${tally.asked} given, ${tally.right} ok-right, ${tally.wrong} ok-WRONG, ${tally.ambiguous} asked further, ${tally.mismatch} internal_mismatch, ${tally.refused} refused; suggested questions: ${asks} offered, ${broken.length} broken; loop rows: ${loopRows}\n`);
    if (process.env['INVARIANT_SHOW']) process.stdout.write([...wrong.slice(0, 60), ...broken.slice(0, 25)].join('\n') + '\n');
    expect(broken.slice(0, 20)).toEqual([]);
    expect(wrong.slice(0, 20), `${wrong.length} wrong figures`).toEqual([]);
  }, 270_000);
});

// ───────────── 0.2.6: after an excluding word everything is left out, however the item is wrapped ─────────────
const EXCL_WORDS = ['excluding', 'except', 'except for', 'without', 'other than', 'apart from', 'aside from', 'but not', 'not counting', 'leaving out'];
const WRAPS: Array<(x: string) => string> = [(x) => x, (x) => `${x} orders`, (x) => `orders from ${x}`, (x) => `those from ${x}`, (x) => `the ones in ${x}`, (x) => `also from ${x}`, (x) => `orders that are ${x}`, (x) => `those with ${x}`];
const JOINS = [' and ', ' and ', ' or ', ', ', ' & ', ' and also ', ' plus ', ' as well as ', ' along with ', '/', ' '];
interface WQ { template: string; q: string; items: string[]; by?: boolean; /** holds a period or a comparison: never answered */ never?: boolean }
function wrappedQuestions(seed: number): WQ[] {
  const r = rng(seed * 17 + 1); const out: WQ[] = [];
  const pick = <T>(xs: T[]): T => xs[Math.floor(r() * xs.length)]!;
  const second = ['web', 'north', 'held', 'OR', 'IN', 'AT', 'TO', 'DE', 'or', 'done', 'to do'];
  for (const w of WRAPS) for (const item of second) {
    const neg = pick(r() < 0.6 ? ['excluding', 'except', 'without', 'other than'] : EXCL_WORDS); const join = pick(JOINS); const by = r() < 0.12;
    const first = pick(['web', 'north'].filter((x) => x !== item)); const head = pick(WRAPS.slice(0, 2))(first);
    out.push({ template: `wrap ${WRAPS.indexOf(w)}`, q: `how many orders ${neg} ${head}${join}${w(item)}${by ? ' by depot' : ''}`, items: [first, item], by });
    if (r() < 0.35) out.push({ template: 'wrapped item first', q: `how many orders ${neg} ${w(item)}${pick([' and ', ' or '])}${first}`, items: [item, first] });
  }
  for (const w of [...WRAPS, (x: string) => `${x}`]) for (const never of ['last month', 'today', 'amount over 100', 'over 100']) {
    if (r() < 0.45) continue;
    const neg = pick(r() < 0.6 ? ['excluding', 'except', 'without', 'other than'] : EXCL_WORDS);
    out.push({ template: /\d/.test(never) ? 'comparison after' : 'period after', q: `how many orders ${neg} web${pick([...JOINS, ' of ', ' in ', ' from '])}${w(never)}`, items: ['web'], never: true });
  }
  return out;
}

describe.runIf(sqlite)('invariants over everything after an excluding word', () => {
  it('ok is none of the items; else refused or asked back; never a positive reading', async () => {
    const g: Grid = new Map(); const wrong: string[] = []; const tally = { asked: 0, right: 0, wrong: 0, refused: 0, ambiguous: 0 };
    for (const seed of SEEDS.slice(0, 2)) {
      const b = await buildScoped(seed);
      const source = await SqliteSource.open(b.file); const engine = new OntologyEngine({ ontology: loadOntology(b.ont), source, now: new Date('2026-12-22T20:00:00Z'), timezone: 'UTC' } as EngineOptions);
      const sql = (w: string, id?: string): string[] => (PLAIN_ITEM[w] ? [PLAIN_ITEM[w]!] : w === 'done' ? (id === 'order.done=yes' ? ["o.done='yes'"] : id ? ["o.status='done'"] : ["o.status='done'", "o.done='yes'"])
        : w === 'to do' ? (id === 'order.to_do=yes' ? ["o.to_do='yes'"] : id ? ["o.status='to do'"] : ["o.status='to do'", "o.to_do='yes'"])
          : id?.startsWith('order.country=') ? [`o.country='${w.toUpperCase()}'`] : id?.startsWith('customer.state=') ? [`c.state='${w.toUpperCase()}'`] : [`o.country='${w.toUpperCase()}'`, `c.state='${w.toUpperCase()}'`]);
      const none = (x: WQ, choices: Record<string, string>): Figure[] => {
        let alts: string[][] = [[]];
        for (const w of x.items) alts = alts.flatMap((a) => sql(w, choices[w.toLowerCase()]).map((c) => [...a, notSql(c)]));
        return alts.map((a) => (x.by ? (b.db.prepare(`SELECT o.depot AS l, count(*) AS n ${SCOPED_FROM} WHERE ${a.join(' AND ')} GROUP BY 1`).all() as Array<{ l: unknown; n: number }>).map((y) => [y.l, Number(y.n)] as [unknown, number])
          : Number((b.db.prepare(`SELECT count(*) AS n ${SCOPED_FROM} WHERE ${a.join(' AND ')}`).all()[0] as { n: number }).n)));
      };
      for (const x of wrappedQuestions(seed)) {
        const at = `seed ${seed} "${x.q}"`;
        const judge = (got: Answer, choices: Record<string, string>): void => {
          tally.asked++;
          if (got.status === 'ok') {
            const ok = !x.never && none(x, choices).some((f) => sameFigure(figureOf(got), f));
            if (ok) { tally.right++; mark(g, x.template, 'right'); } else { tally.wrong++; mark(g, x.template, 'wrong'); wrong.push(`${at} ${JSON.stringify(choices)} -> ${JSON.stringify(figureOf(got)).slice(0, 80)}${x.never ? ' (never to be answered)' : `, truth ${JSON.stringify(none(x, choices)).slice(0, 80)}`} | ${got.interpretation.join(' ; ').slice(0, 130)}`); }
          } else if (got.status === 'ambiguous') { tally.ambiguous++; mark(g, x.template, 'ambiguous'); } else { tally.refused++; mark(g, x.template, 'refused'); }
        };
        const walk = async (a: Answer, choices: Record<string, string>, depth: number): Promise<void> => {
          if (a.status !== 'ambiguous' || depth > 2) return;
          const c = a.clarifications![0]!;
          for (const i of c.interpretations) { if (c.mention in choices) break; const next = { ...choices, [c.mention]: i.id }; const got = await engine.ask(x.q, { choices: next }); judge(got, next); await walk(got, next, depth + 1); }
        };
        const a = await engine.ask(x.q); judge(a, {}); await walk(a, {}, 0);
        const part = await engine.ask(x.q, { allowPartial: true });
        if (part.status === 'ok' && (x.never || !none(x, {}).some((f) => sameFigure(figureOf(part), f)))) wrong.push(`${at} allowPartial -> ${JSON.stringify(figureOf(part)).slice(0, 80)} | ${part.interpretation.join(' ; ').slice(0, 130)}`);
      }
      // the validation pass's rows, the same words over this fixture
      const num = (w: string): number => Number((b.db.prepare(`SELECT count(*) AS n ${SCOPED_FROM} WHERE ${w}`).all()[0] as { n: number }).n);
      const both = num(`${notSql("o.channel='web'")} AND ${notSql("o.country='AT'")}`);
      for (const q of ['how many orders excluding web orders and orders from AT', 'how many orders excluding web and those from AT', 'how many orders excluding web and also from AT', 'how many orders excluding web and from AT', 'how many orders except web and also orders from AT']) {
        let a = await engine.ask(q); if (a.status === 'ambiguous') a = await engine.ask(q, { choices: { at: 'order.country=AT' } });   // (AT is a value of two columns here)
        if (a.status !== 'ok' || figureOf(a) !== both) wrong.push(`seed ${seed} "${q}" -> ${a.status} ${JSON.stringify(figureOf(a))}, truth ${both} | ${a.summary.slice(0, 160)}`);
      }
      for (const [q, w] of [['how many orders excluding web and orders that are high', "o.priority='high'"], ['how many orders excluding web and those from held', "o.status='held'"]]) {
        const a = await engine.ask(q!); const want = num(`${notSql("o.channel='web'")} AND ${notSql(w!)}`); if (a.status === 'ok' && figureOf(a) !== want) wrong.push(`seed ${seed} "${q}" -> ${JSON.stringify(figureOf(a))}, truth ${want}`);
      }
      for (const q of ['how many orders excluding web and those from last month', 'how many orders excluding web and orders from last month', 'how many orders excluding web and also the orders of last month', 'how many orders excluding web and those from today', 'how many orders excluding web, last month', 'how many orders excluding web last month', 'how many orders excluding web/last month']) {
        const a = await engine.ask(q); if (a.status === 'ok') wrong.push(`seed ${seed} "${q}" -> ${JSON.stringify(figureOf(a))}, to be refused`);
      }
      const working = await engine.ask('how many orders last month excluding web'); const w = num(`${notSql("o.channel='web'")} AND o.packed_on LIKE '2026-11%'`);
      if (working.status !== 'ok' || figureOf(working) !== w) wrong.push(`seed ${seed}: the working form -> ${working.status} ${JSON.stringify(figureOf(working))}, truth ${w} | ${working.summary.slice(0, 160)}`);
      source.close(); b.db.close(); fs.rmSync(b.file); fs.rmSync(b.ont);
    }
    gridReport('everything after an excluding word', g, [], wrong);
    process.stdout.write(`after an excluding word: ${tally.asked} asked, ${tally.right} ok-right, ${tally.wrong} ok-WRONG, ${tally.ambiguous} ambiguous, ${tally.refused} refused\n`);
    if (process.env['INVARIANT_SHOW']) process.stdout.write(wrong.slice(0, 50).join('\n') + '\n');
    expect(wrong.slice(0, 20), `${wrong.length} wrong figures`).toEqual([]);
  }, 270_000);
});

// 0.2.7: a value two columns spell differently, a definition named like it, a second two-way word after a choice, "not A or B": every offered choice is taken
describe.runIf(sqlite)('invariants over two columns that spell one word differently', () => {
  it('every choice gives its reading\'s figure or asks again; none is a dead end', async () => {
    const tally = newTally();
    const { DatabaseSync } = await loadSqlite() as unknown as { DatabaseSync: new (p: string, o?: { readOnly?: boolean }) => Db };
    for (const seed of [1, 2, 3, 4, 5, 6, 7, 8]) {
      const file = path.join(dir, `two${seed}.sqlite`); const w = new DatabaseSync(file);
      const b = buildTwoColumns(seed, w); w.close(); const ont = path.join(dir, `two${seed}.json`); fs.writeFileSync(ont, JSON.stringify(b.ontology));
      const db = new DatabaseSync(file, { readOnly: true }); const source = await SqliteSource.open(file);
      const engine = new OntologyEngine({ ontology: loadOntology(ont), source, now: new Date('2026-12-22T20:00:00Z'), timezone: 'UTC' } as EngineOptions);
      await runTwoColumns(engine, db, twoColumnQuestions(seed, b.shelf), `seed ${seed}`, tally);
      source.close(); db.close(); fs.rmSync(file); fs.rmSync(ont);
    }
    process.stdout.write(`two columns: ${tally.questions} questions, ${tally.asks} asks, ${tally.ok} ok, ${tally.asked} asked back, ${tally.wrong.length} WRONG, ${tally.deadEnds.length} dead ends, ${tally.refusedQuestions.length} questions refused\n`);
    expect(tally.asks).toBeGreaterThanOrEqual(600);
    expect(tally.wrong.slice(0, 20), `${tally.wrong.length} wrong figures`).toEqual([]);
    expect(tally.deadEnds.slice(0, 20), `${tally.deadEnds.length} dead ends`).toEqual([]);
    // (refused only where nothing can be counted: a definition of two conditions has no "not", and "how many are not procedures" without one names no thing)
    expect(tally.refusedQuestions.filter((q) => !/no procedures documents|how many are not procedures/.test(q))).toEqual([]);
  }, 270_000);
});
