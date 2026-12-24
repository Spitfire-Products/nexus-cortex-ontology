// SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Spitfire-Commercial
// Copyright (c) 2025-2026 Spitfire Products. See LICENSE and LICENSE-COMMERCIAL.md.
/** Join graph over the ontology: which entities a metric can reach, and the ordered join path to bring extra entities in. Forward (declared) direction only. */
import type { Ontology } from './types.js';

/** Join names a metric needs, in order: its declared joins, then the shortest forward path to every extra entity. */
export function joinPath(ont: Ontology, metricId: string, extra: Iterable<string> = []): { joins: string[]; unreachable: string[] } {
  const m = ont.metrics[metricId]!; const all = ont.joins ?? {}; const joined = new Set<string>([m.base]); const order: string[] = [];
  for (const jn of m.joins ?? []) { const j = all[jn]!; joined.add(j.from); joined.add(j.to); order.push(jn); }
  const unreachable: string[] = [];
  for (const target of extra) {
    if (joined.has(target)) continue;
    const parent = new Map<string, string>(); const seen = new Set(joined); const queue = [...joined]; let found = false;
    while (queue.length && !found) {
      const cur = queue.shift()!;
      for (const [jn, j] of Object.entries(all)) {
        if (j.from !== cur || seen.has(j.to)) continue; seen.add(j.to); parent.set(j.to, jn); queue.push(j.to); if (j.to === target) { found = true; break; }
      }
    }
    if (!found) { unreachable.push(target); continue; }
    const chain: string[] = []; let at = target; while (!joined.has(at)) { const jn = parent.get(at)!; chain.unshift(jn); at = all[jn]!.from; }
    for (const jn of chain) { if (!order.includes(jn)) order.push(jn); joined.add(all[jn]!.to); }
  }
  return { joins: order, unreachable };
}
/**
 * 0.2.7: the joins of the count's OWN definition: its `joins`, and the path to each of its own conditions, as when the metric is asked alone. They fix its rows:
 * whatever a question adds, they keep their kind (a row with no partner over one of them is never added).
 */
export const ownJoins = (ont: Ontology, metricId: string): string[] => joinPath(ont, metricId, (ont.metrics[metricId]!.where ?? []).map((w) => ont.dimensions[w.dimension]!.entity)).joins;
/** every entity a metric can reach (base + declared joins + anything forward-reachable). `reviewedOnly`: do not follow a join the draft only PROPOSED (`unreviewed: true`). */
export function reachableEntities(ont: Ontology, metricId: string, o: { reviewedOnly?: boolean } = {}): Set<string> {
  const m = ont.metrics[metricId]!; const out = new Set<string>([m.base]); for (const jn of m.joins ?? []) { out.add(ont.joins![jn]!.from); out.add(ont.joins![jn]!.to); }
  const usable = Object.values(ont.joins ?? {}).filter((j) => !(o.reviewedOnly && j.unreviewed));
  let grew = true; while (grew) { grew = false; for (const j of usable) if (out.has(j.from) && !out.has(j.to)) { out.add(j.to); grew = true; } }
  return out;
}
/** dimensions usable with a metric = those whose entity is reachable */
export const reachableDimensions = (ont: Ontology, metricId: string, o: { reviewedOnly?: boolean } = {}): string[] => { const r = reachableEntities(ont, metricId, o); return Object.entries(ont.dimensions).filter(([, d]) => r.has(d.entity)).map(([id]) => id); };
