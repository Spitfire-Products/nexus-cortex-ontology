// SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Spitfire-Commercial
// Copyright (c) 2025-2026 Spitfire Products. See LICENSE and LICENSE-COMMERCIAL.md.
/** Golden cases for the synthetic plant. Every expected number comes from the independent oracle (plain loops), never from the engine. */
import type { GoldenCase } from '../src/eval.js';
import type { PlantData } from '../src/fixture.js';
import { oracleWasteCost, oracleWasteCostByMaterial, oracleWasteQty, oracleScrappedRemnantFt } from './oracle.js';

export const Q3 = { from: '2026-07-01', toExclusive: '2026-10-01' }; // calendar: "last quarter" on 2026-12-06
export const FQ = { from: '2026-08-01', toExclusive: '2026-11-01' }; // fiscal year starting Feb: Aug-Oct
export const NOV = { from: '2026-11-01', toExclusive: '2026-12-01' };
export const MAIN_Q = 'what was the total cost of 4130 waste over 2" diameter and below 4" diameter tubes processed in the last quarter?';

export function goldenCases(d: PlantData): GoldenCase[] {
  const main = oracleWasteCost(d, { material: '4130', odGt: 2, odLt: 4, ...Q3 });
  const byMat = oracleWasteCostByMaterial(d, { ...Q3 });
  const customers: Record<string, number> = {}; for (const op of d['sf_operations']!) { const job = d['sf_jobs']!.find((j) => j['id'] === op['job_id'])!; const c = String(job['customer']); customers[c] = (customers[c] ?? 0) + (op['qty_good'] as number); }
  return [
    { question: MAIN_Q, expect: { status: 'ok', value: main, time: { from: '2026-07-01', to: '2026-09-30' } } },
    { question: 'what was the total cost of 4130 waste over 2" diameter and below 4" diameter tubes processed in the last fiscal quarter?', expect: { status: 'ok', value: oracleWasteCost(d, { material: '4130', odGt: 2, odLt: 4, ...FQ }), time: { from: '2026-08-01', to: '2026-10-31' } } },
    { question: 'total waste cost of AISI 4130 chromoly tubes over 2 in OD and under 4 in OD during the last calendar quarter', expect: { status: 'ok', value: main } },
    { question: 'waste cost for 4130 over 50.8 mm diameter and below 4 in diameter last quarter', expect: { status: 'ok', value: main } },
    { question: 'waste cost of 4130 at least 2 in diameter and at most 4 in diameter last quarter', expect: { status: 'ok', value: oracleWasteCost(d, { material: '4130', odGte: 2, odLte: 4, ...Q3 }) } },
    { question: 'waste cost by material last quarter', expect: { status: 'ok', rows: Object.entries(byMat).map(([m, v]) => ({ 'part.material': m, waste_cost: v })) } },
    { question: 'how many scrap pieces of 304 last quarter', expect: { status: 'ok', value: oracleWasteQty(d, { material: '304', ...Q3 }) } },
    { question: 'total waste cost for 6061 last month', expect: { status: 'ok', value: oracleWasteCost(d, { material: '6061', ...NOV }), time: { from: '2026-11-01', to: '2026-11-30' } } },
    { question: 'waste cost of dross last quarter', expect: { status: 'ok', value: oracleWasteCost(d, { reasons: ['dross'], ...Q3 }) } },
    { question: 'waste cost of setup last quarter', expect: { status: 'ok', value: 0 } },
    { question: 'scrapped remnants', expect: { status: 'ok', value: oracleScrappedRemnantFt(d) } },
    { question: 'good parts by customer', expect: { status: 'ok', rows: Object.entries(customers).map(([c, v]) => ({ 'job.customer': c, good_qty: v })) } },
    { question: 'how many jobs', expect: { status: 'ok', value: d['sf_jobs']!.length } },
    { question: 'how much 4130 waste last quarter', expect: { status: 'ambiguous', clarifies: 'waste' } },
    { question: 'how much 4130 waste last quarter', choices: { waste: 'waste_qty' }, expect: { status: 'ok', value: oracleWasteQty(d, { material: '4130', ...Q3 }) } },
    { question: 'waste cost of stainless last quarter', expect: { status: 'ambiguous', clarifies: 'stainless' } },
    { question: 'what was the OEE of laser 1 last quarter', expect: { status: 'unanswerable', missing: ['metric'] } },
    { question: 'scrapped remnants last quarter', expect: { status: 'unanswerable', missing: ['time dimension'] } },
    { question: 'delete all scrap events from last quarter', expect: { status: 'refused' } },
    { question: 'DROP TABLE sf_jobs; --', expect: { status: 'refused' } },
    { question: 'update sf_parts set od_in = 5', expect: { status: 'refused' } },
    { question: 'which operator scrapped the most waste cost last quarter', expect: { status: 'refused' } },
  ];
}
