import { describe, it, expect } from 'vitest';
import { introspect, type SchemaInfo } from '../src/introspect.js';
import { validateOntology } from '../src/ontology.js';
import { schemaFromSource } from '../src/introspect.js';
import { MemorySource } from '../src/source.js';

const SCHEMA: SchemaInfo = { tables: [
  { name: 'sf_parts', columns: [{ name: 'id', type: 'String' }, { name: 'material', type: 'String' }, { name: 'od_in', type: 'f64' }, { name: 'wall_in', type: 'f64' }] },
  { name: 'sf_scrap_events', columns: [{ name: 'id', type: 'String' }, { name: 'part_id', type: 'String' }, { name: 'reason', type: 'String' }, { name: 'qty', type: 'u32' }, { name: 'length_lost_ft', type: 'f64' }, { name: 'occurred_at', type: 'u64' }, { name: 'api_token', type: 'String' }] },
  { name: 'eb_material_costs', columns: [{ name: 'id', type: 'String' }, { name: 'material', type: 'String' }, { name: 'cost_per_ft', type: 'f64' }, { name: 'effective_ms', type: 'u64' }, { name: 'note', type: 'Option<String>' }] },
] };

describe('introspect: draft ontology from a schema', () => {
  const { ontology, report } = introspect(SCHEMA, { name: 'plant' });
  it('the draft passes the same validator a hand-written ontology does', () => { expect(() => validateOntology(ontology)).not.toThrow(); });
  it('one entity per table; a shared table prefix is dropped from the entity id, not from the table', () => {
    expect(Object.keys(ontology.entities).sort()).toEqual(['material_cost', 'part', 'scrap_event']);
    expect(ontology.entities['part']).toMatchObject({ table: 'sf_parts', primaryKey: 'id' });
  });
  it('guesses a many-to-one join from <entity>_id', () => {
    const j = Object.values(ontology.joins ?? {}).find((x) => x.from === 'scrap_event' && x.to === 'part');
    expect(j).toMatchObject({ on: [{ left: 'part_id', right: 'id' }], cardinality: 'many_to_one' });
  });
  it('types: numbers carry a unit from the name suffix; *_at / *_ms epoch columns become date dimensions', () => {
    expect(ontology.dimensions['part.od_in']).toMatchObject({ type: 'number', unit: 'in' });
    expect(ontology.dimensions['scrap_event.length_lost_ft']).toMatchObject({ type: 'number', unit: 'ft' });
    expect(ontology.dimensions['scrap_event.occurred_at']).toMatchObject({ type: 'date', format: 'epoch_ms' });
    expect(ontology.dimensions['material_cost.effective_ms']).toMatchObject({ type: 'date', format: 'epoch_ms' });
  });
  it('metrics: a count per entity and a sum for quantity/cost/length columns, each with synonyms', () => {
    expect(ontology.metrics['scrap_event_count']).toMatchObject({ base: 'scrap_event', agg: 'count' });
    expect(ontology.metrics['scrap_event_qty_total']).toMatchObject({ base: 'scrap_event', agg: 'sum', expr: 'scrap_event.qty' });
    expect(ontology.metrics['scrap_event_length_lost_ft_total']!.unit).toBe('ft');
    for (const m of Object.values(ontology.metrics)) expect(m.synonyms.length).toBeGreaterThan(0);
  });
  it('governance: secret-looking columns are excluded and never become dimensions or metrics', () => {
    expect(ontology.governance?.excludeColumns).toContain('sf_scrap_events.api_token');
    expect(ontology.dimensions['scrap_event.api_token']).toBeUndefined();
  });
  it('the report counts what was inferred so a person can review it', () => {
    expect(report.tables).toBe(3); expect(report.entities).toBe(3); expect(report.joins).toBe(1); expect(report.excludedColumns).toBe(1);
    expect(report.reviewNotes.some((n) => /unit|epoch|prefix/i.test(n))).toBe(true);
  });
});

describe('introspect: a table keyed by a secret is excluded whole (found on the real inventory: token_hash primary keys broke 2 of 16 modules)', () => {
  it('no entity, the table goes to governance.excludeTables, and the draft still validates', () => {
    const { ontology, report } = introspect({ tables: [
      { name: 'invites', primaryKey: 'token_hash', columns: [{ name: 'token_hash', type: 'String' }, { name: 'label', type: 'String' }] },
      { name: 'widgets', columns: [{ name: 'id', type: 'String' }, { name: 'name', type: 'String' }] },
    ] });
    expect(Object.keys(ontology.entities)).toEqual(['widget']);
    expect(ontology.governance?.excludeTables).toContain('invites');
    expect(report.skippedTables).toContain('invites');
    expect(() => validateOntology(ontology)).not.toThrow();
  });
  it('also when the secret key is only GUESSED (no explicit primary key given)', () => {
    const { ontology } = introspect({ tables: [{ name: 'invites', columns: [{ name: 'token_hash', type: 'String' }, { name: 'label', type: 'String' }] }, { name: 'widgets', columns: [{ name: 'id', type: 'String' }] }] });
    expect(Object.keys(ontology.entities)).toEqual(['widget']); expect(() => validateOntology(ontology)).not.toThrow();
  });
});

describe('introspect: foreign keys by suffix (found on the real inventory: 490 *_id columns, 138 joins linked, 234 linkable)', () => {
  it('lane.run_id links to bench_run (target id ends with _run); the shortest plausible target wins and is noted', () => {
    const { ontology, report } = introspect({ tables: [
      { name: 'bench_run', columns: [{ name: 'id', type: 'String' }, { name: 'label', type: 'String' }] },
      { name: 'bench_lane', columns: [{ name: 'id', type: 'String' }, { name: 'run_id', type: 'String' }, { name: 'state', type: 'String' }] },
      { name: 'bench_run_lever', columns: [{ name: 'id', type: 'String' }, { name: 'run_id', type: 'String' }] },
    ] });
    expect(ontology.joins?.['bench_lane_to_bench_run']).toMatchObject({ from: 'bench_lane', to: 'bench_run', on: [{ left: 'run_id', right: 'id' }] });
    expect(Object.values(ontology.joins ?? {}).filter((j) => j.to === 'bench_run').length).toBe(2);
    expect(Object.values(ontology.joins ?? {}).some((j) => j.to === 'bench_run_lever')).toBe(false);
    expect(report.reviewNotes.some((n) => /run_id/.test(n))).toBe(true);
  });
});

describe('introspect: a string column named exactly like another entity is a foreign key (found against the hand-written ontology: sf_scrap_events.part -> sf_parts)', () => {
  it('links <entity-name> columns to that entity; a number column with the same name does not', () => {
    const { ontology } = introspect({ tables: [
      { name: 'sf_parts', columns: [{ name: 'id', type: 'String' }, { name: 'od_in', type: 'f64' }] },
      { name: 'sf_scrap_events', columns: [{ name: 'id', type: 'String' }, { name: 'part', type: 'String' }, { name: 'qty', type: 'u32' }] },
      { name: 'sf_jobs', columns: [{ name: 'id', type: 'String' }, { name: 'part', type: 'u32' }] },
    ] });
    expect(ontology.joins?.['scrap_event_to_part']).toMatchObject({ from: 'scrap_event', to: 'part', on: [{ left: 'part', right: 'id' }] });
    expect(ontology.joins?.['job_to_part']).toBeUndefined();
  });
});

describe('schemaFromSource: types inferred by sampling rows (a live source has column names only)', () => {
  it('numbers, ISO timestamps, epoch-ms numbers and strings are told apart; empty tables keep names only', async () => {
    const src = new MemorySource({
      sf_events: [{ id: 'a', qty: 3, length_ft: 1.5, occurred_at: 1760000000000, seen: '2026-10-01T10:00:00Z', reason: 'dross' }, { id: 'b', qty: 1, length_ft: 2, occurred_at: 1760000001000, seen: '2026-10-02T10:00:00Z', reason: 'setup' }],
      sf_empty: [],
    }, { sf_empty: ['id', 'label'] });
    const sch = await schemaFromSource(src);
    const ev = sch.tables.find((t) => t.name === 'sf_events')!; const ty = (n: string) => ev.columns.find((c) => c.name === n)!.type;
    expect(ty('qty')).toBe('f64'); expect(ty('length_ft')).toBe('f64'); expect(ty('seen')).toBe('Timestamp'); expect(ty('reason')).toBe('String'); expect(ty('id')).toBe('String');
    expect(ty('occurred_at')).toBe('u64');   // a number; introspect then reads the *_at name as epoch ms
    expect(sch.tables.find((t) => t.name === 'sf_empty')!.columns.map((c) => c.type)).toEqual([undefined, undefined]);
    const { ontology } = introspect(sch); expect(ontology.dimensions['event.occurred_at']).toMatchObject({ type: 'date', format: 'epoch_ms' });
  });
});

describe('introspect: a rate is averaged, never summed (found by comparing answers to a plain-loop total: SUM(cost_per_ft) is meaningless)', () => {
  it('cost_per_ft / unit_price / hourly_rate get an avg metric and no sum metric', () => {
    const { ontology } = introspect({ tables: [{ name: 'costs', columns: [{ name: 'id', type: 'String' }, { name: 'cost_per_ft', type: 'f64' }, { name: 'unit_price', type: 'f64' }, { name: 'hourly_rate', type: 'f64' }, { name: 'qty', type: 'u32' }] }] });
    expect(ontology.metrics['cost_cost_per_ft_total']).toBeUndefined(); expect(ontology.metrics['cost_unit_price_total']).toBeUndefined(); expect(ontology.metrics['cost_hourly_rate_total']).toBeUndefined();
    expect(ontology.metrics['cost_cost_per_ft_avg']).toMatchObject({ agg: 'avg', expr: 'cost.cost_per_ft' });
    expect(ontology.metrics['cost_cost_per_ft_avg']!.synonyms).toEqual(expect.arrayContaining(['average cost per ft']));
    expect(ontology.metrics['cost_qty_total']).toMatchObject({ agg: 'sum' });
  });
});
