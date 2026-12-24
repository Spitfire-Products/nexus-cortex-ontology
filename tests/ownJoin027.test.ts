// SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Spitfire-Commercial
// 0.2.7: the rows of a count are fixed by the count itself. A join its own definition goes through keeps its rows whatever the question excludes; only a join
// that the question's negated condition alone brings in keeps the rows with no partner. So a negation never makes a count bigger than the count. The truth of
// every case is SQL written here, apart from the engine. Invented data only.
import { afterAll, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { OntologyEngine } from '../src/engine.js';
import { loadOntology } from '../src/ontology.js';
import { SqliteSource, loadSqlite, sqliteAvailable } from '../src/sqlite.js';

const sqlite = await sqliteAvailable();
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ont-027j-'));
afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));
interface Db { exec(s: string): void; prepare(s: string): { all(): unknown[] }; close(): void }

let seed = 11;
const random = (n: number): number => { seed = (seed * 48271) % 2147483647; return seed % n; };
const pick = <T>(xs: T[]): T => xs[random(xs.length)]!;
const lit = (v: string | number | null): string => (v === null ? 'NULL' : typeof v === 'number' ? String(v) : `'${v}'`);

/** parcels -> depots (the count's own join), parcels -> couriers (a second one); `partnerless` rows have no depot / courier, `nulls` puts NULL in their columns */
async function world(name: string, partnerless: boolean, nulls: boolean): Promise<{ file: string; count: (where: string) => number }> {
  const { DatabaseSync } = await loadSqlite() as unknown as { DatabaseSync: new (p: string, o?: { readOnly?: boolean }) => Db };
  const file = path.join(dir, `${name}.sqlite`); const w = new DatabaseSync(file);
  w.exec('CREATE TABLE depots (id INTEGER PRIMARY KEY, region TEXT, tier TEXT); CREATE TABLE couriers (id INTEGER PRIMARY KEY, vehicle TEXT); CREATE TABLE parcels (id INTEGER PRIMARY KEY, shape TEXT, depot_id INTEGER, courier_id INTEGER);');
  const rows = (table: string, columns: string, list: Array<Array<string | number | null>>): void => w.exec(`INSERT INTO ${table} (${columns}) VALUES ${list.map((r) => `(${r.map(lit).join(',')})`).join(',')};`);
  const region = ['north', 'south', 'overseas', 'north', ...(nulls ? [null] : [])]; const tier = ['gold', 'silver', ...(nulls ? [null] : [])];
  rows('depots', 'id, region, tier', Array.from({ length: 12 }, (_, i) => [i + 1, region[i % region.length]!, tier[(i + (i >> 2)) % tier.length]!]));
  rows('couriers', 'id, vehicle', Array.from({ length: 6 }, (_, i) => [i + 1, ['van', 'bike', nulls ? null : 'van'][i % 3]!]));
  const partner = (n: number): number | null => (partnerless && random(5) === 0 ? (random(2) ? null : 99) : 1 + random(n));
  rows('parcels', 'shape, depot_id, courier_id', Array.from({ length: 160 }, () => [pick(['crate', 'tube', ...(nulls ? [null] : [])]), partner(12), partner(6)]));
  w.close();
  const db = new DatabaseSync(file, { readOnly: true });
  return { file, count: (where) => Number((db.prepare(`SELECT count(*) AS n FROM parcels p LEFT JOIN depots d ON d.id = p.depot_id LEFT JOIN couriers c ON c.id = p.courier_id WHERE ${where}`).all()[0] as { n: number }).n) };
}

interface Cond { dim: string; sql: string; op: 'eq' | 'in' | 'neq'; values: string[] }
const holds = (c: Cond): string => { const list = c.values.map(lit).join(','); return c.op === 'neq' ? `coalesce(${c.sql} NOT IN (${list}), 1)` : `coalesce(${c.sql} IN (${list}), 0)`; };
/** the SQL of a count asked alone: its own join wants a partner, then its conditions */
const rowsOf = (conds: Cond[], joined: boolean): string => [joined ? 'd.id IS NOT NULL' : '1', ...conds.map(holds)].join(' AND ');

const column = (entity: string, name: string): unknown => ({ entity, column: name, type: 'string', synonyms: [name], values: { sample: true } });
let n = 0;
async function open(file: string, metrics: Record<string, unknown>): Promise<OntologyEngine> {
  const ontology = { version: 1, name: 'parcels', entities: { parcel: { table: 'parcels', primaryKey: 'id', synonyms: ['parcel', 'parcels'] }, depot: { table: 'depots', primaryKey: 'id', synonyms: ['depot', 'depots'] }, courier: { table: 'couriers', primaryKey: 'id', synonyms: ['courier', 'couriers'] } },
    joins: { parcel_depot: { from: 'parcel', to: 'depot', on: [{ left: 'depot_id', right: 'id' }], cardinality: 'many_to_one' }, parcel_courier: { from: 'parcel', to: 'courier', on: [{ left: 'courier_id', right: 'id' }], cardinality: 'many_to_one' } },
    dimensions: { 'parcel.shape': column('parcel', 'shape'), 'depot.region': column('depot', 'region'), 'depot.tier': column('depot', 'tier'), 'courier.vehicle': column('courier', 'vehicle') }, metrics };
  const json = path.join(dir, `ontology-${n++}.json`); fs.writeFileSync(json, JSON.stringify(ontology));
  return new OntologyEngine({ ontology: loadOntology(json), source: await SqliteSource.open(file), now: new Date('2026-12-22T20:00:00Z'), timezone: 'UTC' });
}
const counting = (synonyms: string[], conds: Cond[], declared: boolean): unknown => ({ base: 'parcel', agg: 'count', label: synonyms[0], synonyms, ...(declared ? { joins: ['parcel_depot'] } : {}),
  ...(conds.length ? { where: conds.map((c) => ({ dimension: c.dim, op: c.op, value: c.op === 'in' ? c.values : c.values[0] })) } : {}) });
const figure = async (engine: OntologyEngine, q: string): Promise<number | string> => { const a = await engine.ask(q); return a.status === 'ok' ? Number(Object.values(a.rows[0]!).at(-1)) : `${a.status}/${a.reason ?? ''}: ${a.summary}`; };

const REGION = (op: Cond['op'], ...values: string[]): Cond => ({ dim: 'depot.region', sql: 'd.region', op, values });
const TIER = (op: Cond['op'], ...values: string[]): Cond => ({ dim: 'depot.tier', sql: 'd.tier', op, values });
const SHAPE = (op: Cond['op'], ...values: string[]): Cond => ({ dim: 'parcel.shape', sql: 'p.shape', op, values });

describe.runIf(sqlite)('a count through a join of its own keeps its rows', () => {
  it('"not north", "excluding", "not <definition>" and a value the count already leaves out', async () => {
    const db = await world('four', true, true);
    const home = [REGION('neq', 'overseas')];
    const engine = await open(db.file, { home_count: counting(['parcels'], home, true), north_count: counting(['north parcels'], [REGION('eq', 'north')], true) });
    const all = rowsOf(home, true); const rest = db.count(`${all} AND coalesce(d.region <> 'north', 1)`);
    expect(db.count("d.id IS NULL")).toBeGreaterThan(0);
    expect(await figure(engine, 'how many parcels')).toBe(db.count(all));
    for (const q of ['how many parcels that are not north parcels', 'how many parcels excluding north parcels', 'how many parcels not north', 'how many parcels excluding north']) expect(await figure(engine, q), q).toBe(rest);
    expect(await figure(engine, 'how many parcels that are not overseas parcels')).toBe(db.count(all));
    const a = await engine.ask('how many parcels not north'); expect(a.interpretation.join(' ')).not.toContain('rows with no depot'); expect(a.explain.join(' ')).toContain('inner join');
  });
  it('a join the question alone brings in still keeps the rows with no partner; "no depot" over the count\'s own join is nothing', async () => {
    const db = await world('alone', true, true);
    const engine = await open(db.file, { parcel_count: counting(['parcels'], [], false) });
    expect(await figure(engine, 'how many parcels not north')).toBe(db.count("coalesce(d.region <> 'north', 1)"));
    expect((await engine.ask('how many parcels not north')).interpretation.join(' ')).toContain('rows with no depot');
    const own = await open(db.file, { parcel_count: counting(['parcels'], [], true) });
    expect(await figure(own, 'how many parcels')).toBe(db.count('d.id IS NOT NULL'));
    expect(await figure(own, 'how many parcels not north')).toBe(db.count("d.id IS NOT NULL AND coalesce(d.region <> 'north', 1)"));
    const none = await figure(own, 'how many parcels without a depot'); if (typeof none === 'number') expect(none).toBe(0);
    const van = await figure(own, 'how many parcels not van'); expect(van).toBe(db.count("d.id IS NOT NULL AND coalesce(c.vehicle <> 'van', 1)"));
  });

  it('generated: every figure is the SQL of the count and the condition inside it, and no negation is bigger than the count', async () => {
    const worlds = [await world('pn', true, true), await world('p', true, false), await world('n', false, true), await world('plain', false, false)];
    const own: Cond[][] = [[REGION('eq', 'north')], [REGION('neq', 'overseas')], [REGION('in', 'north', 'south')], [TIER('eq', 'gold')], [TIER('neq', 'silver')], [REGION('neq', 'overseas'), TIER('eq', 'gold')]];
    const asked: Array<[string, string]> = [['north', 'd.region'], ['south', 'd.region'], ['overseas', 'd.region'], ['gold', 'd.tier'], ['silver', 'd.tier'], ['van', 'c.vehicle'], ['bike', 'c.vehicle'], ['crate', 'p.shape'], ['tube', 'p.shape']];
    const tally = { cases: 0, figures: 0, invariant: 0, positiveRefused: 0, ownJoin: 0, noOwnJoin: 0 }; const wrong: string[] = [];
    for (let k = 0; k < 240; k++) {
      const db = worlds[k % 4]!;
      // the count: a condition on the joined table (its join declared or not), a declared join with no condition, or no join of its own
      const kind = (['declared', 'undeclared', 'declared-bare', 'none'] as const)[(k >> 2) % 4]!;
      const conds = [...(kind === 'declared' || kind === 'undeclared' ? pick(own) : []), ...(random(3) === 0 ? [pick([SHAPE('eq', 'crate'), SHAPE('neq', 'tube')])] : [])];
      const joined = kind !== 'none';
      const engine = await open(db.file, { parcel_count: counting(['parcels'], conds, kind === 'declared' || kind === 'declared-bare') });
      const [value, sql] = pick(asked); const word = pick(['not', 'excluding', 'that are not']);
      const set = rowsOf(conds, joined); tally.cases++; if (joined) tally.ownJoin++; else tally.noOwnJoin++;
      const at = `${k} (${kind}) ${word} ${value} / ${set}`;
      const whole = await figure(engine, 'how many parcels'); const less = await figure(engine, `how many parcels ${word} ${value}`); const only = await figure(engine, `how many ${value} parcels`);
      const same = (got: number | string, truth: number, what: string): void => { if (got !== truth) wrong.push(`${at}: ${what} ${got}, truth ${truth}`); else tally.figures++; };
      same(whole, db.count(set), 'the count');
      same(less, db.count(`${set} AND coalesce(${sql} <> '${value}', 1)`), 'without');
      if (typeof only === 'number') {
        same(only, db.count(`${set} AND coalesce(${sql} = '${value}', 0)`), 'with');
        tally.invariant++;
        if (!(typeof less === 'number' && typeof whole === 'number' && less <= whole && less + only === whole)) wrong.push(`${at}: ${less} + ${only} against ${whole}`);
      } else tally.positiveRefused++;
    }
    process.stdout.write(`own join, generated: ${JSON.stringify(tally)} wrong ${wrong.length}\n`);
    expect(wrong.slice(0, 6)).toEqual([]);
    expect(tally.cases).toBeGreaterThanOrEqual(200);
    expect(tally.invariant).toBeGreaterThanOrEqual(200);
  }, 200_000);
});
