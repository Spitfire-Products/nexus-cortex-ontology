import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { MultiSource } from '../src/multi.js';
import { MemorySource } from '../src/source.js';
import { OntologyEngine } from '../src/engine.js';
import { loadConfig, openSource } from '../src/config.js';
import { loadOntology } from '../src/ontology.js';
import { runEval } from '../src/eval.js';
import { PLANT_ONTOLOGY, buildPlant, FIXTURE_NOW, fixtureTableColumns } from '../src/fixture.js';
import { oracleWasteCost } from './oracle.js';
import { MAIN_Q, Q3 } from './golden.js';

const data = buildPlant(); const cols = fixtureTableColumns(data);
const split = (): MultiSource => { const pick = (names: string[]) => new MemorySource(Object.fromEntries(names.map((n) => [n, data[n]!])), cols);
  return new MultiSource([pick(['sf_scrap_events', 'sf_parts', 'sf_jobs', 'sf_operations', 'sf_remnants']), pick(['eb_material_costs', 'eb_items'])]); };

describe('MultiSource', () => {
  it('unions tables and delegates columns/fetch to the owning part', async () => {
    const m = split(); expect((await m.tables()).sort()).toEqual(['eb_items', 'eb_material_costs', 'sf_jobs', 'sf_operations', 'sf_parts', 'sf_remnants', 'sf_scrap_events']);
    expect(await m.columns('eb_material_costs')).toContain('cost_per_ft'); expect((await m.fetch('sf_parts', { columns: ['part'], limit: 2 })).length).toBe(2);
    await expect(m.fetch('nope')).rejects.toThrow(/no such table/);
  });
  it('errors on a table provided by two parts', async () => {
    const a = new MemorySource({ t: [] }); const b = new MemorySource({ t: [], u: [] });
    await expect(new MultiSource([a, b]).tables()).rejects.toThrow(/"t" is provided by more than one source part/);
  });
  it('answers the cross-database 4130 question (events+parts in one source, prices in another)', async () => {
    const e = new OntologyEngine({ ontology: PLANT_ONTOLOGY, source: split(), now: FIXTURE_NOW }); const a = await e.ask(MAIN_Q);
    expect(a.status).toBe('ok'); expect(a.rows[0]!['waste_cost'] as number).toBeCloseTo(oracleWasteCost(data, { material: '4130', odGt: 2, odLt: 4, ...Q3 }), 6);
  });
  it('config: {type:"multi"} opens its parts; empty parts are rejected; relative ontology paths resolve against the config file', async () => {
    const o = await openSource({ type: 'multi', parts: [{ type: 'fixture' }] }); expect(o.source.kind).toBe('multi'); expect((await o.source.tables())).toContain('sf_parts');
    await expect(openSource({ type: 'multi', parts: [] })).rejects.toThrow(/at least one part/);
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ocfg-')); fs.writeFileSync(path.join(dir, 'c.json'), JSON.stringify({ sources: { x: { ontology: 'o.json', source: { type: 'fixture' } } } }));
    expect(loadConfig(path.join(dir, 'c.json')).sources['x']!.ontology).toBe(path.join(dir, 'o.json')); fs.rmSync(dir, { recursive: true });
  });
});

describe('oracle plumbing', () => {
  it('runEval resolves independent oracles at eval time and reports a mismatch when the oracle disagrees', async () => {
    const e = new OntologyEngine({ ontology: PLANT_ONTOLOGY, source: new MemorySource(data, cols), now: FIXTURE_NOW });
    const good = await runEval(e, [{ question: MAIN_Q, expect: { status: 'ok', oracle: 'main' } }], async () => ({ value: oracleWasteCost(data, { material: '4130', odGt: 2, odLt: 4, ...Q3 }) }));
    expect(good.execution).toEqual({ pass: 1, of: 1 }); expect(good.results[0]!.expected).toBeCloseTo(oracleWasteCost(data, { material: '4130', odGt: 2, odLt: 4, ...Q3 }), 6);
    const bad = await runEval(e, [{ question: MAIN_Q, expect: { status: 'ok', oracle: 'main' } }], async () => ({ value: 1 })); expect(bad.execution.pass).toBe(0);
    await expect(runEval(e, [{ question: MAIN_Q, expect: { status: 'ok', oracle: 'main' } }])).rejects.toThrow(/needs an oracle/);
    const inc = await runEval(e, [{ question: MAIN_Q, expect: { status: 'ok', value: oracleWasteCost(data, { material: '4130', odGt: 2, odLt: 4, ...Q3 }), includes: ['strict: "over"'] } }]); expect(inc.execution.pass).toBe(1);
    const miss = await runEval(e, [{ question: MAIN_Q, expect: { status: 'ok', includes: ['nonsense'] } }]); expect(miss.execution.pass).toBe(0);
  });
});
