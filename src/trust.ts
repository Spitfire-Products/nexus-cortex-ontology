// SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Spitfire-Commercial
// Copyright (c) 2025-2026 Spitfire Products. See LICENSE and LICENSE-COMMERCIAL.md.
/**
 * Trust levels (0.2.0): certified > reviewed > draft, per definition. Everything here is deterministic and needs no model.
 * The mapping from the flags that existed before 0.2.0 is written in the README ("Trust levels"):
 *   a definition with an explicit `trust` has that level; a join with `unreviewed: true` is `draft`;
 *   otherwise it takes the source's default: `reviewed` in a reviewed or hand-written source, `draft` in an unreviewed (auto-drafted) one.
 */
import type { Ontology, Trust, TrustMarks } from './types.js';
import { ownEntry } from './util.js';

export const TRUSTS: readonly Trust[] = ['draft', 'reviewed', 'certified'];
const RANK: Record<Trust, number> = { draft: 0, reviewed: 1, certified: 2 };
export const isTrust = (v: unknown): v is Trust => v === 'draft' || v === 'reviewed' || v === 'certified';
export const trustRank = (t: Trust): number => RANK[t];
/** What a definition without a `trust` mark counts as, given whether its source is an unapproved draft. */
export const defaultTrust = (sourceUnreviewed: boolean): Trust => (sourceUnreviewed ? 'draft' : 'reviewed');

/** The effective level of one definition. A join the draft only proposed (`unreviewed: true`) is `draft` whatever else it says. */
export function effectiveTrust(def: (TrustMarks & { unreviewed?: boolean }) | undefined, fallback: Trust): Trust {
  if (def?.unreviewed) return 'draft';
  return isTrust(def?.trust) ? def.trust : fallback;
}
/** The lowest level in a list (undefined for an empty list). */
export function lowestTrust(list: readonly Trust[]): Trust | undefined {
  let out: Trust | undefined; for (const t of list) if (out === undefined || RANK[t] < RANK[out]) out = t; return out;
}

export type DefKind = 'entity' | 'metric' | 'dimension' | 'join';
export const DEF_KINDS: readonly DefKind[] = ['entity', 'metric', 'dimension', 'join'];
const BUCKET: Record<DefKind, 'entities' | 'metrics' | 'dimensions' | 'joins'> = { entity: 'entities', metric: 'metrics', dimension: 'dimensions', join: 'joins' };
export const bucketOf = (k: DefKind): 'entities' | 'metrics' | 'dimensions' | 'joins' => BUCKET[k];

/** The definition object behind `kind` + `id`, undefined when there is none. */
export function definitionOf(ont: Ontology, kind: DefKind, id: string): (TrustMarks & { unreviewed?: boolean }) | undefined {
  const bucket = ont[BUCKET[kind]] as Record<string, TrustMarks & { unreviewed?: boolean }> | undefined; return ownEntry(bucket, id);
}
export const trustOf = (ont: Ontology, kind: DefKind, id: string, fallback: Trust): Trust => effectiveTrust(definitionOf(ont, kind, id), fallback);

/** `metric.waste_cost`, `dimension.part.material`, `join.job_to_part`, `entity.job` (a `:` works too) -> { kind, id }; undefined when it is not of that shape. */
export function parseDefRef(ref: string): { kind: DefKind; id: string } | undefined {
  const m = /^(entity|metric|dimension|join)[.:](.+)$/.exec(String(ref).trim()); return m ? { kind: m[1] as DefKind, id: m[2]! } : undefined;
}
