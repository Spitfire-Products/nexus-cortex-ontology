// SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Spitfire-Commercial
// Copyright (c) 2025-2026 Spitfire Products. See LICENSE and LICENSE-COMMERCIAL.md.
/**
 * INDEPENDENT oracle: the expected answers are computed with plain loops over the fixture rows. It shares nothing with the engine (no resolver, linker,
 * compiler or executor): material identity comes from the part id prefix, dates from string compares, prices by scanning the cost table by hand.
 */
import type { PlantData } from '../src/fixture.js';

type R = Record<string, unknown>;
const WASTE = ['dross', 'bad_bend', 'material_defect', 'drop_off'];
export interface OracleOpts { material?: string; odGt?: number; odGte?: number; odLt?: number; odLte?: number; from: string; toExclusive: string; reasons?: string[]; }

function priceFor(d: PlantData, canon: string, od: number, wall: number, at: string): number | undefined {
  let best: R | undefined;
  for (const c of d['eb_material_costs']!) {
    if (c['material'] !== canon || c['od_in'] !== od || c['wall_in'] !== wall) continue;
    if (String(c['effective_from']) > at.slice(0, 10)) continue;
    if (!best || String(c['effective_from']) > String(best['effective_from'])) best = c;
  }
  return best ? (best['cost_per_ft'] as number) : undefined;
}
const canonOfPart = (id: string): string => id.split('-')[1]!;
export function oracleEvents(d: PlantData, o: OracleOpts): Array<{ part: R; ev: R }> {
  const out: Array<{ part: R; ev: R }> = [];
  for (const ev of d['sf_scrap_events']!) {
    const at = String(ev['occurred_at']); if (at.slice(0, 10) < o.from || at.slice(0, 10) >= o.toExclusive) continue;
    if (!(o.reasons ?? WASTE).includes(String(ev['reason']))) continue;
    const part = d['sf_parts']!.find((p) => p['part'] === ev['part']); if (!part) continue;
    if (o.material && canonOfPart(String(part['part'])) !== o.material) continue;
    const od = part['od_in'] as number;
    if (o.odGt !== undefined && !(od > o.odGt)) continue; if (o.odGte !== undefined && !(od >= o.odGte)) continue;
    if (o.odLt !== undefined && !(od < o.odLt)) continue; if (o.odLte !== undefined && !(od <= o.odLte)) continue;
    out.push({ part, ev });
  }
  return out;
}
export function oracleWasteCost(d: PlantData, o: OracleOpts): number {
  let total = 0;
  for (const { part, ev } of oracleEvents(d, o)) {
    const p = priceFor(d, canonOfPart(String(part['part'])), part['od_in'] as number, part['wall_in'] as number, String(ev['occurred_at']));
    if (p === undefined) throw new Error('fixture has no price for ' + String(part['part']));
    total += (ev['qty'] as number) * ((ev['length_in'] as number) / 12) * p;
  }
  return Math.round(total * 1e6) / 1e6;
}
export const oracleWasteQty = (d: PlantData, o: OracleOpts): number => oracleEvents(d, o).reduce((s, { ev }) => s + (ev['qty'] as number), 0);
export function oracleWasteCostByMaterial(d: PlantData, o: OracleOpts): Record<string, number> {
  const out: Record<string, number> = {};
  for (const { part, ev } of oracleEvents(d, o)) { const c = canonOfPart(String(part['part'])); const p = priceFor(d, c, part['od_in'] as number, part['wall_in'] as number, String(ev['occurred_at']))!; out[c] = (out[c] ?? 0) + (ev['qty'] as number) * ((ev['length_in'] as number) / 12) * p; }
  for (const k of Object.keys(out)) out[k] = Math.round(out[k]! * 1e6) / 1e6; return out;
}
export const oracleScrappedRemnantFt = (d: PlantData): number => d['sf_remnants']!.filter((r) => r['status'] === 'scrapped').reduce((s, r) => s + (r['length_in'] as number) / 12, 0);
