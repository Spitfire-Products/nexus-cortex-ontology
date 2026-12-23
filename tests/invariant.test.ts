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
        for (const n of [1, 2, 3]) for (const lead of ['in the last', 'in the past']) add('t-weeks', `how many parcels ${verb} ${lead} ${n} weeks`, count(verb, day(monday - 7 * n), day(monday - 1)));
      }
      const month = (o: number): string => new Date(Date.UTC(Number(today.slice(0, 4)), Number(today.slice(5, 7)) - 1 + o, 1)).toISOString().slice(0, 10);
      const before = new Date(Date.parse(`${month(0)}T00:00:00Z`) - 86400000).toISOString().slice(0, 10);
      add('t-months', 'how many parcels packed last month', count('packed', month(-1), before));
      for (const n of [1, 2, 3]) for (const lead of ['in the last', 'in the past']) add('t-months', `how many parcels packed ${lead} ${n} months`, count('packed', month(-n), before));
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
