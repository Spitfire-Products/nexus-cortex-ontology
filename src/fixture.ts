// SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Spitfire-Commercial
// Copyright (c) 2025-2026 Spitfire Products. See LICENSE and LICENSE-COMMERCIAL.md.
/**
 * SYNTHETIC tube / CNC job-shop plant (4130 chromoly, 304/316, 6061, mild steel; laser tube cutting, CNC bending). Deterministic (seeded PRNG).
 * Table names mirror the real shop-floor / sales-ops / erp-bridge databases where they exist, PLUS the three tables those databases lack
 * (sf_parts, sf_scrap_events, eb_material_costs). NO real customer data: every name, number and date here is generated.
 */
import type { Ontology, Row } from './types.js';

export function mulberry32(seed: number): () => number {
  let a = seed >>> 0; return () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}
export const FIXTURE_NOW = new Date('2026-12-06T12:00:00Z');
export const MATERIALS = [
  { canon: '4130', raws: ['4130', 'AISI 4130', '4130 CrMo', '4130 chromoly'], base: 3.2 },
  { canon: '304', raws: ['304', '304 stainless', 'AISI 304', '304 SS'], base: 5.4 },
  { canon: '316', raws: ['316', '316 stainless', 'AISI 316', '316L'], base: 7.1 },
  { canon: '6061', raws: ['6061', '6061-T6', '6061 aluminum'], base: 2.6 },
  { canon: '1018', raws: ['1018', 'mild steel', 'A36'], base: 1.4 },
];
export const ODS = [0.75, 1, 1.25, 1.5, 1.75, 2, 2.5, 3, 3.5, 4, 4.5, 5];
export const WALLS = [0.065, 0.083, 0.12, 0.188];
const CUSTOMERS = ['Atlas Motorsports', 'Birch Fabrication', 'Cobalt Roll Cages', 'Delta Frames', 'Ember Cycles'];
const REASONS: Array<[string, number]> = [['dross', 0.3], ['bad_bend', 0.25], ['setup', 0.15], ['material_defect', 0.1], ['drop_off', 0.2]];
const round = (x: number, d: number): number => Math.round(x * 10 ** d) / 10 ** d;
const iso = (ms: number): string => new Date(ms).toISOString().replace(/\.\d{3}Z$/, 'Z');

export type PlantData = Record<string, Row[]>;
export function buildPlant(seed = 4130): PlantData {
  const rnd = mulberry32(seed); const pick = <T>(a: readonly T[]): T => a[Math.floor(rnd() * a.length)]!;
  const sf_parts: Row[] = []; const eb_material_costs: Row[] = [];
  for (const m of MATERIALS) ODS.forEach((od, oi) => { for (const wall of [WALLS[oi % 4]!, WALLS[(oi + 2) % 4]!]) {
    sf_parts.push({ part: `P-${m.canon}-${Math.round(od * 100)}-${Math.round(wall * 1000)}`, material: pick(m.raws), od_in: od, wall_in: wall, piece_length_in: 24 + Math.floor(rnd() * 11) * 12 });
    const c0 = round(m.base * (0.8 + od * 1.1 + wall * 12), 2);
    eb_material_costs.push({ material: m.canon, od_in: od, wall_in: wall, cost_per_ft: c0, effective_from: '2026-01-01' }, { material: m.canon, od_in: od, wall_in: wall, cost_per_ft: round(c0 * 1.08, 2), effective_from: '2026-09-01' });
  } });
  const t0 = Date.parse('2026-05-01T00:00:00Z'); const span = Date.parse('2026-12-05T23:59:00Z') - t0;
  const sf_jobs: Row[] = []; const sf_operations: Row[] = [];
  for (let i = 1; i <= 60; i++) {
    const part = pick(sf_parts)['part'] as string; const qty = 10 + Math.floor(rnd() * 90);
    sf_jobs.push({ id: i, job_number: `J${26000 + i}`, customer: pick(CUSTOMERS), part, qty, due_at: iso(t0 + Math.floor(rnd() * span)), status: pick(['open', 'in_progress', 'complete']), contact_email: `buyer${i}@example.invalid` });
    ['TL-1', 'CNC-B2'].forEach((machine, k) => { const scrap = Math.floor(rnd() * 4); sf_operations.push({ id: i * 2 + k - 1, job_id: i, seq: k + 1, machine_id: machine, operator_id: 100 + Math.floor(rnd() * 8), planned_hours: round(1 + rnd() * 6, 1), actual_hours: round(1 + rnd() * 7, 1), qty_good: qty - scrap, qty_scrap: scrap }); });
  }
  const sf_scrap_events: Row[] = []; let sid = 1;
  const weighted = (): string => { let r = rnd(); for (const [k, w] of REASONS) { if ((r -= w) <= 0) return k; } return 'dross'; };
  for (let i = 0; i < 900; i++) {
    const job = pick(sf_jobs); const seq = rnd() < 0.5 ? 1 : 2; const op = sf_operations.find((o) => o['job_id'] === job['id'] && o['seq'] === seq)!; const reason = weighted();
    sf_scrap_events.push({ id: sid++, job_id: job['id'], operation_id: op['id'], part: job['part'], reason, qty: 1 + Math.floor(rnd() * 6), length_in: reason === 'setup' ? 6 + Math.floor(rnd() * 19) : 2 + Math.floor(rnd() * 47), occurred_at: iso(t0 + Math.floor(rnd() * span)) });
  }
  // pinned events: boundary diameters (exactly 2.0 and 4.0 in OD) and boundary dates, all 4130, so rules about inclusive/exclusive and quarters are exercised
  const partOf = (canon: string, od: number): string => sf_parts.find((p) => String(p['part']).startsWith(`P-${canon}-${Math.round(od * 100)}-`))!['part'] as string;
  const pin = (part: string, reason: string, qty: number, len: number, at: string): void => { const job = sf_jobs.find((j) => j['part'] === part) ?? sf_jobs[0]!; const op = sf_operations.find((o) => o['job_id'] === job['id'])!; sf_scrap_events.push({ id: sid++, job_id: job['id'], operation_id: op['id'], part, reason, qty, length_in: len, occurred_at: at }); };
  pin(partOf('4130', 2), 'dross', 3, 12, '2026-08-15T10:00:00Z'); pin(partOf('4130', 4), 'dross', 2, 24, '2026-08-16T10:00:00Z');
  pin(partOf('4130', 2.5), 'dross', 4, 18, '2026-07-01T00:00:00Z'); pin(partOf('4130', 3), 'bad_bend', 1, 30, '2026-09-30T23:59:00Z');
  pin(partOf('4130', 3.5), 'drop_off', 2, 20, '2026-10-01T00:00:00Z'); pin(partOf('4130', 3), 'setup', 5, 15, '2026-08-20T08:00:00Z');
  const sf_remnants: Row[] = []; for (let i = 1; i <= 80; i++) { const m = pick(MATERIALS); sf_remnants.push({ id: i, material: pick(m.raws), shape: 'tube', od_in: pick(ODS), wall_in: pick(WALLS), length_in: 6 + Math.floor(rnd() * 90), heat_number: `H${700 + Math.floor(rnd() * 90)}`, status: pick(['available', 'available', 'reserved', 'scrapped', 'scrapped']), source_job_id: pick(sf_jobs)['id'] }); }
  const eb_items: Row[] = MATERIALS.map((m, i) => ({ sku: `RM-${m.canon}`, description: `${m.canon} tube stock`, kind: 'raw', unit: 'ft', material: m.canon, id: i + 1 }));
  const so_burden_rates: Row[] = []; const so_cost_lines: Row[] = []; let cid = 1;
  for (const wc of ['TL-1', 'CNC-B2']) for (const period of ['2026-Q2', '2026-Q3', '2026-Q4']) { so_burden_rates.push({ work_centre_id: wc, period, rate_per_hour: round(55 + rnd() * 40, 2) }); for (const category of ['labour', 'overhead', 'consumables']) so_cost_lines.push({ id: cid++, work_centre_id: wc, period, category, amount: round(2000 + rnd() * 9000, 2), hours: round(100 + rnd() * 300, 1) }); }
  return { sf_jobs, sf_operations, sf_remnants, sf_parts, sf_scrap_events, eb_material_costs, eb_items, so_burden_rates, so_cost_lines };
}

const MATERIAL_VALUES = {
  canonical: { '4130': ['AISI 4130', '4130 CrMo', '4130 chromoly'], '304': ['304 stainless', 'AISI 304', '304 SS', 'stainless'], '316': ['316 stainless', 'AISI 316', '316L', '316 SS', 'stainless'], '6061': ['6061-T6', '6061 aluminum', '6061 aluminium'], '1018': ['mild steel', 'A36', '1018 steel'] },
  sample: true, normalize: { strip: ['aisi', 'sae', 'astm', 'grade', 'chromoly', 'chrome', 'moly', 'crmo', 'ss', 'aluminum', 'aluminium', 't6', 't651'] },
};
const WASTE_REASONS = ['dross', 'bad_bend', 'material_defect', 'drop_off'];
const OD_SYN = ['diameter', 'od', 'outside diameter', 'dia']; const WALL_SYN = ['wall', 'wall thickness', 'thickness'];
export const PLANT_ONTOLOGY: Ontology = {
  version: 1, name: 'synthetic-tube-shop', description: 'SYNTHETIC tube / CNC job shop. Waste = scrap events with reason dross, bad_bend, material_defect or drop_off (setup scrap is NOT waste).',
  entities: {
    scrap_event: { table: 'sf_scrap_events', primaryKey: 'id', description: 'one scrap occurrence on an operation', synonyms: ['scrap', 'waste'] },
    part: { table: 'sf_parts', primaryKey: 'part', description: 'part master: material and tube size per part', synonyms: ['tube', 'tubes', 'part', 'parts'] },
    material_cost: { table: 'eb_material_costs', primaryKey: 'material,od_in,wall_in,effective_from', description: 'price per foot of tube by material and size, with effective dates' },
    job: { table: 'sf_jobs', primaryKey: 'id', description: 'production job', synonyms: ['job', 'jobs'] },
    operation: { table: 'sf_operations', primaryKey: 'id', description: 'one routing step of a job' },
    remnant: { table: 'sf_remnants', primaryKey: 'id', description: 'leftover tube pieces in the yard', synonyms: ['remnant', 'remnants', 'offcut'] },
    cost_line: { table: 'so_cost_lines', primaryKey: 'id', description: 'cost ledger line per work centre and period' },
  },
  joins: {
    scrap_part: { from: 'scrap_event', to: 'part', on: [{ left: 'part', right: 'part' }], cardinality: 'many_to_one' },
    part_cost: { from: 'part', to: 'material_cost', on: [{ left: 'material', right: 'material', normalize: 'part.material' }, { left: 'od_in', right: 'od_in' }, { left: 'wall_in', right: 'wall_in' }], cardinality: 'one_to_many', asof: { right: 'effective_from', left: 'scrap_event.occurred_at' }, description: 'price effective on the scrap date' },
    scrap_job: { from: 'scrap_event', to: 'job', on: [{ left: 'job_id', right: 'id' }], cardinality: 'many_to_one' },
    op_job: { from: 'operation', to: 'job', on: [{ left: 'job_id', right: 'id' }], cardinality: 'many_to_one' },
  },
  dimensions: {
    'part.material': { entity: 'part', column: 'material', type: 'string', synonyms: ['material', 'alloy', 'grade'], values: MATERIAL_VALUES },
    'part.od_in': { entity: 'part', column: 'od_in', type: 'number', unit: 'in', synonyms: OD_SYN, description: 'tube outside diameter' },
    'part.wall_in': { entity: 'part', column: 'wall_in', type: 'number', unit: 'in', synonyms: WALL_SYN, description: 'tube wall thickness' },
    'scrap_event.reason': { entity: 'scrap_event', column: 'reason', type: 'string', synonyms: ['reason', 'cause'], values: { canonical: { dross: [], bad_bend: ['bad bend', 'bend defect'], setup: ['setup scrap', 'set up'], material_defect: ['material defect'], drop_off: ['drop off', 'dropoff'] }, sample: false } },
    'scrap_event.occurred_at': { entity: 'scrap_event', column: 'occurred_at', type: 'date', synonyms: ['processed', 'when', 'date', 'occurred'], format: 'iso' },
    'job.customer': { entity: 'job', column: 'customer', type: 'string', synonyms: ['customer', 'client'], values: { sample: true } },
    'job.status': { entity: 'job', column: 'status', type: 'string', synonyms: ['status'], values: { canonical: { open: [], in_progress: ['in progress', 'wip'], complete: ['completed', 'done'] }, sample: false } },
    'job.due_at': { entity: 'job', column: 'due_at', type: 'date', synonyms: ['due'], format: 'iso' },
    'remnant.material': { entity: 'remnant', column: 'material', type: 'string', synonyms: ['material', 'alloy', 'grade'], values: MATERIAL_VALUES },
    'remnant.od_in': { entity: 'remnant', column: 'od_in', type: 'number', unit: 'in', synonyms: OD_SYN },
    'remnant.wall_in': { entity: 'remnant', column: 'wall_in', type: 'number', unit: 'in', synonyms: WALL_SYN },
    'remnant.length_in': { entity: 'remnant', column: 'length_in', type: 'number', unit: 'in', synonyms: ['length', 'long'] },
    'remnant.status': { entity: 'remnant', column: 'status', type: 'string', synonyms: ['status'], values: { canonical: { available: [], reserved: [], scrapped: ['scrap'] }, sample: false } },
    'cost_line.category': { entity: 'cost_line', column: 'category', type: 'string', synonyms: ['category'], values: { sample: true } },
  },
  metrics: {
    waste_cost: { label: 'Waste cost', description: 'Material cost of scrapped tube: scrapped pieces x scrapped length (ft) x price per foot effective on the scrap date, for reasons dross, bad_bend, material_defect, drop_off (not setup).', base: 'scrap_event', agg: 'sum', expr: { mul: ['scrap_event.qty', { div: ['scrap_event.length_in', 12] }, 'material_cost.cost_per_ft'] }, unit: 'USD', synonyms: ['waste cost', 'cost of waste', 'scrap cost', 'cost of scrap', 'scrap value'], joins: ['scrap_part', 'part_cost'], where: [{ dimension: 'scrap_event.reason', op: 'in', value: WASTE_REASONS }], time: 'scrap_event.occurred_at' },
    waste_qty: { label: 'Waste pieces', description: 'Number of scrapped pieces (reasons dross, bad_bend, material_defect, drop_off).', base: 'scrap_event', agg: 'sum', expr: 'scrap_event.qty', unit: 'pieces', synonyms: ['waste', 'scrap', 'scrap pieces', 'pieces scrapped', 'scrap quantity', 'waste quantity'], where: [{ dimension: 'scrap_event.reason', op: 'in', value: WASTE_REASONS }], time: 'scrap_event.occurred_at' },
    remnant_waste_ft: { label: 'Scrapped remnant length', description: 'Total length of yard remnants with status scrapped.', base: 'remnant', agg: 'sum', expr: { div: ['remnant.length_in', 12] }, unit: 'ft', synonyms: ['waste', 'scrap', 'scrapped remnants', 'remnant waste', 'remnants scrapped'], where: [{ dimension: 'remnant.status', op: 'eq', value: 'scrapped' }] },
    good_qty: { label: 'Good pieces', base: 'operation', agg: 'sum', expr: 'operation.qty_good', unit: 'pieces', synonyms: ['good parts', 'good pieces', 'good quantity', 'yield quantity'], joins: ['op_job'] },
    job_count: { label: 'Jobs', base: 'job', agg: 'count', unit: 'jobs', synonyms: ['jobs', 'job count', 'number of jobs'], time: 'job.due_at' },
    cost_line_amount: { label: 'Cost ledger amount', base: 'cost_line', agg: 'sum', expr: 'cost_line.amount', unit: 'USD', synonyms: ['cost lines', 'cost line amount', 'burden cost', 'labour cost', 'overhead cost'] },
  },
  time: { defaultQuarter: 'calendar', fiscalYearStartMonth: 2 },
  governance: { excludeColumns: ['sf_operations.operator_id', 'sf_jobs.contact_email'], excludeTerms: ['operator', 'operators', 'contact email', 'email', 'salary'], maxRows: 50000, timeoutMs: 15000, owner: 'plant-ops (synthetic)' },
};
export const fixtureTableColumns = (data: PlantData): Record<string, string[]> => Object.fromEntries(Object.entries(data).map(([t, rows]) => [t, Object.keys(rows[0] ?? {})]));
