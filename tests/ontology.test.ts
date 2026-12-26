import { describe, it, expect } from 'vitest';
import { loadOntology, validateOntology, OntologyError } from '../src/ontology.js';
import { parseTime } from '../src/time.js';
import { preprocess, normKey, renderSelect, matchesWhere } from '../src/util.js';
import { Linker } from '../src/linker.js';
import { MemorySource } from '../src/source.js';
import { PLANT_ONTOLOGY, buildPlant } from '../src/fixture.js';
import { resolve } from '../src/resolver.js';
import path from 'node:path';

const clone = <T>(x: T): T => JSON.parse(JSON.stringify(x)) as T;
const issues = (o: unknown): string[] => { try { validateOntology(o); return []; } catch (e) { return (e as OntologyError).issues; } };

describe('ontology loader + validator', () => {
  it('loads the shipped example and the in-code plant identically', () => { expect(loadOntology(path.join(import.meta.dirname, '..', 'examples', 'ontology.json'))).toEqual(clone(PLANT_ONTOLOGY)); });
  it('lists every problem with its path, in one pass', () => {
    const o = clone(PLANT_ONTOLOGY) as unknown as Record<string, any>;
    o.entities.part.table = 'bad table'; o.dimensions['part.od_in'].entity = 'ghost'; o.metrics.waste_cost.agg = 'median'; o.metrics.waste_cost.expr = { mul: ['nodot'] };
    o.metrics.waste_cost.joins = ['nope']; o.metrics.waste_cost.time = 'part.material'; o.time.fiscalYearStartMonth = 13; delete o.metrics.waste_qty.synonyms;
    const p = issues(o).join('\n');
    for (const want of ['entities.part.table', 'dimensions.part.od_in.entity: unknown entity "ghost"', 'metrics.waste_cost.agg', 'metrics.waste_cost.expr', 'unknown join "nope"', 'must be a date dimension', 'fiscalYearStartMonth', 'metrics.waste_qty.synonyms']) expect(p).toContain(want);
  });
  it('rejects ontologies that use governance-excluded columns or tables', () => {
    const o = clone(PLANT_ONTOLOGY) as unknown as Record<string, any>; o.dimensions['job.contact'] = { entity: 'job', column: 'contact_email', type: 'string' }; o.entities.operation.table = 'sf_jobs'; o.governance.excludeTables = ['sf_jobs'];
    const p = issues(o).join('\n'); expect(p).toContain('sf_jobs.contact_email is excluded by governance'); expect(p).toContain('is excluded by governance');
  });
  it('rejects non-objects and bad versions', () => { expect(issues(null)[0]).toContain('JSON object'); expect(issues({}).join()).toContain('version'); });
});

describe('time resolution (by code, relative to an injected now)', () => {
  const now = new Date('2026-12-06T12:00:00Z'); const t = (q: string, cfg = PLANT_ONTOLOGY.time) => parseTime(preprocess(q), cfg, now)?.range;
  it('calendar quarters, last/this/previous and counted', () => {
    expect(t('last quarter')).toMatchObject({ from: '2026-07-01', to: '2026-09-30', kind: 'calendar_quarter' });
    expect(t('this quarter')).toMatchObject({ from: '2026-10-01', to: '2026-12-31' });
    // (0.2.12: with a number the period runs from the same day N units ago to today; the previous two are the whole quarters)
    expect(t('last 2 quarters')).toMatchObject({ from: '2026-06-06', to: '2026-12-06', kind: 'rolling_quarters' }); expect(t('previous 2 quarters')).toMatchObject({ from: '2026-04-01', to: '2026-09-30' });
    expect(t('Q1 2026')).toMatchObject({ from: '2026-01-01', to: '2026-03-31' }); expect(t('in q3')).toMatchObject({ from: '2026-07-01' });
  });
  it('fiscal quarters follow the fiscal year start month, and differ from calendar ones', () => {
    expect(t('last fiscal quarter')).toMatchObject({ from: '2026-08-01', to: '2026-10-31', kind: 'fiscal_quarter' });
    expect(t('last quarter', { fiscalYearStartMonth: 2, defaultQuarter: 'fiscal' })).toMatchObject({ from: '2026-08-01', kind: 'fiscal_quarter' });
    expect(t('fiscal q1 2026')).toMatchObject({ from: '2026-02-01', to: '2026-04-30' });
    expect(t('last fiscal year')).toMatchObject({ from: '2025-02-01', to: '2026-01-31' });
  });
  it('months, years, weeks, days, explicit dates, ytd', () => {
    expect(t('last month')).toMatchObject({ from: '2026-11-01', to: '2026-11-30' }); expect(t('in march 2026')).toMatchObject({ from: '2026-03-01', to: '2026-03-31' });
    expect(t('last year')).toMatchObject({ from: '2025-01-01', to: '2025-12-31' }); expect(t('in 2025')).toMatchObject({ from: '2025-01-01', to: '2025-12-31' });
    expect(t('last week')).toMatchObject({ from: '2026-11-23', to: '2026-11-29' }); expect(t('last 30 days')).toMatchObject({ from: '2026-11-07', to: '2026-12-06' });   // 0.2.4: 30 calendar days, today included
    expect(t('between 2026-07-01 and 2026-07-31')).toMatchObject({ from: '2026-07-01', to: '2026-07-31' }); expect(t('year to date')).toMatchObject({ from: '2026-01-01', to: '2026-12-06' });
    expect(t('no time words here')).toBeUndefined();
  });
  it('crosses year boundaries', () => { const jan = new Date('2027-01-15T00:00:00Z'); expect(parseTime('last quarter', undefined, jan)?.range).toMatchObject({ from: '2026-10-01', to: '2026-12-31' }); });
});

describe('value linking', () => {
  it('normalises spellings into one cluster and expands to every stored spelling', async () => {
    expect(normKey('AISI 4130', ['aisi'])).toBe('4130'); expect(normKey('6061-T6', ['t6'])).toBe('6061');
    const data = buildPlant(); const l = new Linker(PLANT_ONTOLOGY); await l.build(new MemorySource(data));
    for (const m of ['4130', 'AISI 4130', '4130 CrMo', '4130 chromoly']) expect(l.lookup('part.material', m).map((c) => c.label)).toEqual(['4130']);
    expect(l.rawsFor('part.material', '4130')).toEqual(expect.arrayContaining(['4130', 'AISI 4130', '4130 CrMo']));
    expect(l.canonical('part.material', '6061-T6')).toBe('6061'); expect(l.canonical('part.material', 'mild steel')).toBe('1018');
    expect(l.lookup('part.material', 'stainless')).toHaveLength(2); expect(l.clusters('job.customer').length).toBe(5);
  });
  it('samples values the ontology did not list, and notes (not throws) when a table is missing', async () => {
    const data = buildPlant(); data['sf_parts']!.push({ part: 'X', material: '2205 duplex', od_in: 1, wall_in: 0.1, piece_length_in: 20 });
    const l = new Linker(PLANT_ONTOLOGY); await l.build(new MemorySource(data)); expect(l.lookup('part.material', '2205 duplex')[0]!.label).toBe('2205 duplex');
    const l2 = new Linker(PLANT_ONTOLOGY); await l2.build(new MemorySource(data).without('sf_jobs')); expect(l2.problems.join()).toContain('job.customer');
  });
});

describe('resolver pieces', () => {
  const data = buildPlant(); const linker = new Linker(PLANT_ONTOLOGY); const now = new Date('2026-12-06T12:00:00Z');
  const ready = linker.build(new MemorySource(data));
  const r = async (q: string) => { await ready; return resolve(q, PLANT_ONTOLOGY, linker, { now }); };
  it('parses numeric ranges: strict, inclusive, between, before-word and unit-only equality', async () => {
    const f = async (q: string) => (await r('waste cost ' + q)).query?.filters?.map((x) => `${x.dimension} ${x.op} ${x.value}`);
    expect(await f('over 2" diameter and below 4" diameter')).toEqual(['part.od_in gt 2', 'part.od_in lt 4']);
    expect(await f('wall thickness at least 0.1 in')).toEqual(['part.wall_in gte 0.1']);
    expect(await f('between 1 and 2 in OD')).toEqual(['part.od_in gte 1', 'part.od_in lte 2']);
    expect(await f('diameter over 3 in')).toEqual(['part.od_in gt 3']);
    expect(await f('1.5 in OD')).toEqual(['part.od_in eq 1.5']);
    expect(await f('under 25.4 mm od')).toEqual(['part.od_in lt 1']);
  });
  it('group-by phrases and ignored words are reported honestly', async () => {
    const a = await r('waste cost per material for each customer last quarter'); expect(a.query?.groupBy).toEqual(['part.material', 'job.customer']);
    for (const q of ['waste cost for every customer last quarter', 'waste cost broken out by customer last quarter', 'waste cost by each customer last quarter']) expect((await r(q)).query?.groupBy, q).toEqual(['job.customer']);
    const b = await r('waste cost of 4130 for the glorious unicorns'); expect(b.interpretation.join()).toContain('ignored words'); expect(b.ignored).toEqual(expect.arrayContaining(['glorious', 'unicorns']));
  });
  it('a dimension from another corner of the schema is unanswerable, not guessed', async () => {
    const a = await r('good parts with wall under 0.1 in'); expect(a.status).toBe('unanswerable'); expect(a.reason).toBe('dimension_not_reachable');
  });
  it('SQL rendering helpers', () => {
    expect(renderSelect('t', ['a', 'b'], [{ col: 'a', op: 'in', value: ['x', "o'k"] }, { col: 'b', op: 'gte', value: 2 }], 5)).toBe(`SELECT "a", "b" FROM "t" WHERE ("a" = 'x' OR "a" = 'o''k') AND "b" >= 2 LIMIT 5`);
    expect(() => renderSelect('t; drop', ['a'])).toThrow(/unsafe/); expect(matchesWhere({ a: null }, { col: 'a', op: 'eq', value: 1 })).toBe(false);
  });
});
