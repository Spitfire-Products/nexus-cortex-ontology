/** 2026-12-10: a drafted ontology marks low-cardinality string columns so value words ("west") filter instead of being ignored. */
import { describe, expect, it } from 'vitest';
import { CATEGORICAL_MAX_VALUES, markCategoricalDimensions } from '../src/setup.js';
import type { DataSource, Ontology } from '../src/types.js';

const rows: Record<string, Array<Record<string, unknown>>> = {
  orders: Array.from({ length: 120 }, (_, i) => ({ id: `o${i}`, region: i % 2 ? 'west' : 'east', note: `free text number ${i} that is long enough to be prose, not a category at all`, customer_id: `c${i}`, sku: `sku-${i}` })),
};
const source = { tables: async () => ['orders'], fetch: async (t: string, o: { columns?: string[]; limit?: number }) => rows[t]!.slice(0, o.limit ?? 1e9).map((r) => Object.fromEntries((o.columns ?? Object.keys(r)).map((c) => [c, r[c]]))) } as unknown as DataSource;
const ont = (): Ontology => ({ name: 't', entities: { order: { table: 'orders', primaryKey: 'id' } }, dimensions: {
  'order.region': { entity: 'order', column: 'region', type: 'string' }, 'order.note': { entity: 'order', column: 'note', type: 'string' },
  'order.customer_id': { entity: 'order', column: 'customer_id', type: 'string' }, 'order.sku': { entity: 'order', column: 'sku', type: 'string' },
  'order.qty': { entity: 'order', column: 'qty', type: 'number' } }, metrics: {}, joins: {} } as unknown as Ontology);

describe('markCategoricalDimensions', () => {
  it('marks a small-vocabulary string column and leaves ids, free text, high-cardinality and numeric columns alone', async () => {
    const o = ont(); const notes: string[] = [];
    await markCategoricalDimensions(source, o, notes);
    expect(o.dimensions['order.region']!.values).toEqual({ sample: true });
    expect(o.dimensions['order.note']!.values).toBeUndefined();          // name says free text
    expect(o.dimensions['order.customer_id']!.values).toBeUndefined();   // id-like name
    expect(o.dimensions['order.sku']!.values).toBeUndefined();           // 120 distinct > the cap
    expect(o.dimensions['order.qty']!.values).toBeUndefined();
    expect(notes.join('\n')).toContain('order.region: 2 distinct values');
    expect(CATEGORICAL_MAX_VALUES).toBe(40);
  });
  it('a column that cannot be read stays unmarked and nothing throws', async () => {
    const o = ont(); const bad = { ...source, fetch: async () => { throw new Error('down'); } } as unknown as DataSource;
    await expect(markCategoricalDimensions(bad, o, [])).resolves.toBeUndefined();
    expect(o.dimensions['order.region']!.values).toBeUndefined();
  });
});
