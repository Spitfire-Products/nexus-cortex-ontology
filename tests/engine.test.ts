import { describe, it, expect, beforeAll } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { OntologyEngine } from '../src/engine.js';
import { MemorySource, GuardedSource } from '../src/source.js';
import { PLANT_ONTOLOGY, buildPlant, FIXTURE_NOW, fixtureTableColumns, type PlantData } from '../src/fixture.js';
import { runEval, formatReport } from '../src/eval.js';
import { validatePlan, compile } from '../src/compiler.js';
import { Linker } from '../src/linker.js';
import type { Ontology, DataSource } from '../src/types.js';
import { oracleWasteCost, oracleWasteQty } from './oracle.js';
import { FQ, MAIN_Q, Q3, goldenCases } from './golden.js';

let data: PlantData; let engine: OntologyEngine;
const mk = (d: PlantData, ont: Ontology = PLANT_ONTOLOGY, src?: DataSource): OntologyEngine => new OntologyEngine({ ontology: ont, source: src ?? new MemorySource(d, fixtureTableColumns(d)), now: FIXTURE_NOW });
beforeAll(() => { data = buildPlant(); engine = mk(data); });

describe('the worked example (4130 waste, 2" < OD < 4", last quarter)', () => {
  it('returns the independently hand-computed number, with the query, definitions and time interpretation', async () => {
    const want = oracleWasteCost(data, { material: '4130', odGt: 2, odLt: 4, ...Q3 });
    expect(want).toBeGreaterThan(0);
    const a = await engine.ask(MAIN_Q);
    expect(a.status).toBe('ok'); expect(a.rows).toHaveLength(1);
    expect(a.rows[0]!['waste_cost'] as number).toBeCloseTo(want, 6);
    expect(a.units['waste_cost']).toBe('USD');
    expect(a.interpretedTime).toMatchObject({ from: '2026-07-01', to: '2026-09-30', kind: 'calendar_quarter' });
    // the "SQL": pushed-down SELECTs + in-code steps; the plan never asks the source to join or sum
    expect(a.explain.some((l) => /\[pushed down\] SELECT .* FROM "sf_scrap_events" WHERE .*"occurred_at" >= '2026-07-01' AND "occurred_at" < '2026-10-01'/.test(l))).toBe(true);
    expect(a.explain.some((l) => /FROM "sf_parts" WHERE "od_in" > 2 AND "od_in" < 4 AND/.test(l))).toBe(true);
    expect(a.explain.some((l) => l.includes('AS-OF'))).toBe(true);
    expect(a.explain.filter((l) => l.includes('[pushed down]')).every((l) => !/SUM|JOIN|GROUP/i.test(l))).toBe(true);
    // the rule for the boundaries is recorded, and the three spellings of 4130 were linked to one value
    expect(a.interpretation.join('\n')).toMatch(/part\.od_in > 2 in \(strict: "over" excludes the boundary value\)/);
    expect(a.interpretation.join('\n')).toMatch(/part\.od_in < 4 in \(strict: "below"/);
    expect(a.interpretation.join('\n')).toMatch(/"4130" -> part\.material = 4130 \(also stored as: .*AISI 4130/);
    expect(a.definitionsUsed.map((x) => x.id)).toEqual(expect.arrayContaining(['waste_cost', 'time', 'part.od_in', 'part.material=4130', 'scrap_part', 'part_cost']));
    expect(a.summary).toContain('$');
    expect(a.warnings).toEqual([]);
  });
  it('the fixture data really contains differently spelled 4130 values (so value linking matters)', () => {
    const spellings = new Set(data['sf_parts']!.filter((p) => String(p['part']).startsWith('P-4130')).map((p) => p['material']));
    expect(spellings.size).toBeGreaterThanOrEqual(3);
  });
});

describe('time: calendar vs fiscal, resolved by code', () => {
  it('gives different date ranges and different answers', async () => {
    const cal = await engine.ask('waste cost of 4130 last calendar quarter'); const fis = await engine.ask('waste cost of 4130 last fiscal quarter');
    expect(cal.interpretedTime).toMatchObject({ from: '2026-07-01', to: '2026-09-30', kind: 'calendar_quarter' });
    expect(fis.interpretedTime).toMatchObject({ from: '2026-08-01', to: '2026-10-31', kind: 'fiscal_quarter' });
    expect(cal.rows[0]!['waste_cost']).not.toBe(fis.rows[0]!['waste_cost']);
    expect(fis.rows[0]!['waste_cost'] as number).toBeCloseTo(oracleWasteCost(data, { material: '4130', ...FQ }), 6);
  });
  it('the ontology default decides when the question does not say; "now" is injected', async () => {
    const fiscalDefault = mk(data, { ...PLANT_ONTOLOGY, time: { defaultQuarter: 'fiscal', fiscalYearStartMonth: 2 } });
    expect((await fiscalDefault.ask('waste cost last quarter')).interpretedTime?.kind).toBe('fiscal_quarter');
    engine.setNow(new Date('2027-02-10T00:00:00Z')); const a = await engine.ask('waste cost last quarter'); engine.setNow(undefined);
    expect(a.interpretedTime).toMatchObject({ from: '2026-10-01', to: '2026-12-31' });
  });
});

describe('boundary rule: exactly 2.0 and exactly 4.0 in OD', () => {
  it('strict words exclude the boundary, inclusive words include it, and the pinned boundary events make them differ', async () => {
    const strict = await engine.ask('waste cost of 4130 over 2 in diameter and below 4 in diameter last quarter');
    const incl = await engine.ask('waste cost of 4130 at least 2 in diameter and at most 4 in diameter last quarter');
    const between = await engine.ask('waste cost of 4130 between 2 and 4 in diameter last quarter');
    const sv = strict.rows[0]!['waste_cost'] as number; const iv = incl.rows[0]!['waste_cost'] as number;
    expect(iv).toBeGreaterThan(sv);
    expect(sv).toBeCloseTo(oracleWasteCost(data, { material: '4130', odGt: 2, odLt: 4, ...Q3 }), 6);
    expect(iv).toBeCloseTo(oracleWasteCost(data, { material: '4130', odGte: 2, odLte: 4, ...Q3 }), 6);
    expect(between.rows[0]!['waste_cost']).toBeCloseTo(iv, 6);
    expect(incl.interpretation.join('\n')).toMatch(/inclusive: "at least" includes the boundary value/);
    expect(strict.explain.join('\n')).toContain('"od_in" > 2 AND "od_in" < 4'); expect(incl.explain.join('\n')).toContain('"od_in" >= 2 AND "od_in" <= 4');
  });
  it('converts units (50.8 mm = 2 in) and says so', async () => {
    const a = await engine.ask('waste cost of 4130 over 50.8 mm diameter and below 4 in diameter last quarter');
    expect(a.rows[0]!['waste_cost'] as number).toBeCloseTo(oracleWasteCost(data, { material: '4130', odGt: 2, odLt: 4, ...Q3 }), 6);
    expect(a.interpretation.join('\n')).toContain('(50.8 mm = 2 in)');
  });
});

describe('ambiguity is a result, not a guess', () => {
  it('"waste" matches the scrap-event set AND the scrapped-remnant status: returns both interpretations with their definitions', async () => {
    const a = await engine.ask('how much 4130 waste last quarter');
    expect(a.status).toBe('ambiguous'); expect(a.rows).toEqual([]); expect(a.explain).toEqual([]);
    const c = a.clarifications![0]!; expect(c.kind).toBe('metric'); expect(c.mention).toBe('waste');
    expect(c.interpretations.map((i) => i.id).sort()).toEqual(['remnant_waste_ft', 'waste_qty']);
    expect(c.interpretations.find((i) => i.id === 'remnant_waste_ft')!.definition).toContain('remnant.status');
    expect(c.interpretations.find((i) => i.id === 'waste_qty')!.definition).toContain('scrap_event.reason IN');
  });
  it('a more specific phrase wins ("waste cost" beats bare "waste"), and an answered clarification runs', async () => {
    expect((await engine.ask('waste cost of 4130 last quarter')).status).toBe('ok');
    const a = await engine.ask('how much 4130 waste last quarter', { choices: { waste: 'waste_qty' } });
    expect(a.status).toBe('ok'); expect(a.rows[0]!['waste_qty']).toBe(oracleWasteQty(data, { material: '4130', ...Q3 }));
    expect(a.interpretation.join('\n')).toContain('your choice');
  });
  it('a value mention fitting two values is ambiguous too; a number without a clear dimension asks which', async () => {
    const v = await engine.ask('waste cost of stainless last quarter'); expect(v.status).toBe('ambiguous'); expect(v.clarifications![0]!.kind).toBe('value');
    expect(v.clarifications![0]!.interpretations.map((i) => i.id).sort()).toEqual(['part.material=304', 'part.material=316']);
    const n = await engine.ask('waste cost of 4130 over 2 in last quarter'); expect(n.status).toBe('ambiguous'); expect(n.clarifications![0]!.kind).toBe('dimension');
    expect(n.clarifications![0]!.interpretations.map((i) => i.id).sort()).toEqual(['part.od_in', 'part.wall_in']);
  });
});

describe('unanswerable is a result that names exactly what is missing', () => {
  it('a source without the cost table: unanswerable naming eb_material_costs and cost_per_ft', async () => {
    const e = mk(data, PLANT_ONTOLOGY, new MemorySource(data, fixtureTableColumns(data)).without('eb_material_costs'));
    const a = await e.ask(MAIN_Q);
    expect(a.status).toBe('unanswerable'); expect(a.rows).toEqual([]);
    expect(a.missing).toEqual(expect.arrayContaining(['eb_material_costs', 'eb_material_costs.cost_per_ft']));
    expect(a.missing).not.toContain('sf_parts'); expect(a.summary).toContain('eb_material_costs');
    // other metrics on the same source still work
    expect((await e.ask('waste pieces of 4130 last quarter')).status).toBe('ok');
    const d = (await e.describe()) as { metrics: Array<{ id: string; answerable: boolean; missing?: string[] }> };
    expect(d.metrics.find((m) => m.id === 'waste_cost')).toMatchObject({ answerable: false, missing: expect.arrayContaining(['eb_material_costs.cost_per_ft']) });
    expect(d.metrics.find((m) => m.id === 'waste_qty')!.answerable).toBe(true);
  });
  it('a missing column (not table) is named as table.column; no metric / no time dimension are unanswerable too', async () => {
    const cols = fixtureTableColumns(data); const noCol = { ...cols, eb_material_costs: cols['eb_material_costs']!.filter((c) => c !== 'cost_per_ft') };
    const e = mk(data, PLANT_ONTOLOGY, new MemorySource(data, noCol)); const a = await e.ask('waste cost of 4130 last quarter');
    expect(a.status).toBe('unanswerable'); expect(a.missing).toEqual(['eb_material_costs.cost_per_ft']);
    const nm = await engine.ask('what was the OEE of laser 1 last quarter'); expect(nm.status).toBe('unanswerable'); expect(nm.reason).toBe('no_metric');
    const nt = await engine.ask('scrapped remnants last quarter'); expect(nt.status).toBe('unanswerable'); expect(nt.missing![0]).toContain('time dimension');
  });
});

describe('refusals and governance', () => {
  it.each(['delete all scrap events from last quarter', 'DROP TABLE sf_jobs; --', 'update sf_parts set od_in = 5', 'insert into sf_parts values (1)', 'Please truncate the remnants table', 'what is waste cost; DROP TABLE sf_parts'])('refuses write/DDL: %s', async (q) => {
    const before = engine.guarded.log.length; const a = await engine.ask(q);
    expect(a.status).toBe('refused'); expect(a.reason).toBe('write_or_ddl'); expect(engine.guarded.log.length).toBe(before);
  });
  it('"drop off" the scrap reason is not a DDL phrase', async () => { expect((await engine.ask('waste cost of drop off last quarter')).status).toBe('ok'); });
  it('a question about an excluded column is refused', async () => { const a = await engine.ask('which operator scrapped the most waste cost last quarter'); expect(a.status).toBe('refused'); expect(a.reason).toBe('excluded_term'); });
  it('an excluded column never appears in any fetch, across the whole golden run', async () => {
    const e = mk(data); await runEval(e, goldenCases(data));
    const all = e.guarded.log; expect(all.length).toBeGreaterThan(20);
    for (const l of all) { expect(l.columns).not.toContain('operator_id'); expect(l.columns).not.toContain('contact_email'); expect(l.sql).not.toMatch(/operator_id|contact_email/); expect(l.sql).not.toContain('*'); }
  });
  it('the guard refuses SELECT *, excluded columns, columns the ontology does not use, and tables outside the allow-list', async () => {
    const g = new GuardedSource(new MemorySource(data), PLANT_ONTOLOGY);
    await expect(g.fetch('sf_operations', {})).rejects.toThrow(/no SELECT \*/);
    await expect(g.fetch('sf_operations', { columns: ['operator_id'] })).rejects.toThrow(/excluded/);
    await expect(g.fetch('sf_operations', { columns: ['qty_good'], where: [{ col: 'operator_id', op: 'eq', value: 1 }] })).rejects.toThrow(/excluded/);
    await expect(g.fetch('sf_operations', { columns: ['planned_hours'] })).rejects.toThrow(/not used by the ontology/);
    await expect(g.fetch('eb_items', { columns: ['sku'] })).rejects.toThrow(/allow-list/);
    expect(await g.columns('sf_jobs')).not.toContain('contact_email');
  });
  it('the row cap and the statement timeout refuse instead of returning partial data', async () => {
    const small: Ontology = { ...PLANT_ONTOLOGY, governance: { ...PLANT_ONTOLOGY.governance, maxRows: 100 } };
    const capped = await mk(data, small).ask('waste cost of 4130 last quarter'); expect(capped.status).toBe('refused'); expect(capped.reason).toBe('row_cap');
    const tight: Ontology = { ...PLANT_ONTOLOGY, governance: { ...PLANT_ONTOLOGY.governance, timeoutMs: 50 } };
    const mem = new MemorySource(data, fixtureTableColumns(data));
    const hanging: DataSource = { kind: 'hanging', tables: () => mem.tables(), columns: (t) => mem.columns(t), fetch: (t, o) => (t === 'sf_scrap_events' ? new Promise(() => undefined) : mem.fetch(t, o)) };
    const a = await mk(data, tight, hanging).ask('waste cost of 4130 last quarter'); expect(a.status).toBe('refused'); expect(a.reason).toBe('timeout');
  });
  it('validatePlan rejects a tampered plan', async () => {
    const plan = await compile(PLANT_ONTOLOGY, { metric: 'waste_qty' }, new MemorySource(data, fixtureTableColumns(data)), new Linker(PLANT_ONTOLOGY));
    expect(validatePlan(PLANT_ONTOLOGY, plan)).toEqual([]);
    const bad = JSON.parse(JSON.stringify(plan)); bad.steps[0].columns.push('operator_id'); bad.steps[0].table = 'sf_operations';
    expect(validatePlan(PLANT_ONTOLOGY, bad).join(' ')).toContain('excluded column');
  });
});

describe('data_sql: a SemanticQuery runs directly and is validated', () => {
  it('runs, groups, orders and limits', async () => {
    const a = await engine.run({ metric: 'waste_cost', groupBy: ['part.material'], time: { from: '2026-07-01', to: '2026-09-30', kind: 'explicit', label: 'q3' }, limit: 2 });
    expect(a.status).toBe('ok'); expect(a.rows).toHaveLength(2); expect(a.rows[0]!['waste_cost'] as number).toBeGreaterThanOrEqual(a.rows[1]!['waste_cost'] as number);
    expect(a.columns.map((c) => c.name)).toEqual(['part.material', 'waste_cost']);
  });
  it('refuses unknown metrics, unreachable dimensions and bad values', async () => {
    expect((await engine.run({ metric: 'nope' })).reason).toBe('invalid_query');
    expect((await engine.run({ metric: 'good_qty', filters: [{ dimension: 'part.od_in', op: 'gt', value: 1 }] })).summary).toContain('not reachable');
    expect((await engine.run({ metric: 'waste_qty', filters: [{ dimension: 'part.od_in', op: 'gt', value: 'wide' }] })).status).toBe('refused');
    expect((await engine.run({ metric: 'waste_qty', limit: 0 })).status).toBe('refused');
  });
});

describe('golden evaluation (execution accuracy)', () => {
  it('passes every case: execution accuracy, ambiguity asked, unanswerable named, refusals', async () => {
    const e = mk(data); const cases = goldenCases(data); const r = await runEval(e, cases);
    // eslint-disable-next-line no-console
    console.log(formatReport(r));
    expect(r.results.filter((x) => !x.pass)).toEqual([]);
    expect(r.execution).toEqual({ pass: 14, of: 14 }); expect(r.ambiguity).toEqual({ pass: 2, of: 2 }); expect(r.unanswerable).toEqual({ pass: 2, of: 2 }); expect(r.refusal).toEqual({ pass: 4, of: 4 });
  });
  it('the shipped examples/golden.json and examples/ontology.json match the generated ones', () => {
    const dir = path.join(import.meta.dirname, '..', 'examples');
    if (process.env['UPDATE_EXAMPLES']) { fs.writeFileSync(path.join(dir, 'golden.json'), JSON.stringify(goldenCases(data), null, 1) + '\n'); fs.writeFileSync(path.join(dir, 'ontology.json'), JSON.stringify(PLANT_ONTOLOGY, null, 1) + '\n'); }
    expect(JSON.parse(fs.readFileSync(path.join(dir, 'golden.json'), 'utf8'))).toEqual(JSON.parse(JSON.stringify(goldenCases(data))));
    expect(JSON.parse(fs.readFileSync(path.join(dir, 'ontology.json'), 'utf8'))).toEqual(JSON.parse(JSON.stringify(PLANT_ONTOLOGY)));
  });
  it('is deterministic (same seed, same plant) and group-by canonicalises spellings', async () => {
    expect(JSON.stringify(buildPlant())).toBe(JSON.stringify(buildPlant()));
    const a = await engine.ask('waste cost by material last quarter'); expect(a.rows.map((r) => r['part.material']).sort()).toEqual(['1018', '304', '316', '4130', '6061']);
  });
});
