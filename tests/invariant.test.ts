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
import { OntologyEngine, type EngineOptions } from '../src/engine.js';
import { loadOntology } from '../src/ontology.js';
import { SqliteSource, loadSqlite, sqliteAvailable } from '../src/sqlite.js';
import type { Answer } from '../src/types.js';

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
