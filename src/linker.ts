// SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Spitfire-Commercial
// Copyright (c) 2025-2026 Spitfire Products. See LICENSE and LICENSE-COMMERCIAL.md.
/**
 * Value linking: distinct values of a column are sampled from the source and clustered by a normalised key, so `4130`, `AISI 4130`,
 * `4130 CrMo` and `4130 chromoly` are ONE value. Canonical labels + aliases come from the ontology; spellings found in the data join the same cluster.
 */
import type { DataSource, Ontology } from './types.js';
import { normKey, tokenize } from './util.js';
import { maxRows } from './ontology.js';
import { codeKey, isFlagNamed } from './language.js';

export interface Cluster { dimension: string; label: string; raws: Set<string>; }
interface DimIndex { strip: string[]; byKey: Map<string, Cluster[]>; clusters: Cluster[]; sampled: boolean; }

export class Linker {
  private idx = new Map<string, DimIndex>(); private flags = new Map<string, Set<unknown>>(); readonly problems: string[] = [];
  constructor(private readonly ont: Ontology) {
    for (const [id, d] of Object.entries(ont.dimensions)) if (d.values) this.idx.set(id, this.seed(id, d.values.canonical ?? {}, d.values.normalize?.strip ?? []));
  }
  private seed(dim: string, canon: Record<string, string[]>, strip: string[]): DimIndex {
    const ix: DimIndex = { strip, byKey: new Map(), clusters: [], sampled: false };
    for (const [label, aliases] of Object.entries(canon)) {
      const c: Cluster = { dimension: dim, label, raws: new Set([label, ...aliases]) }; ix.clusters.push(c);
      for (const a of [label, ...aliases]) { const k = normKey(a, strip); if (!k) continue; const arr = ix.byKey.get(k) ?? []; if (!arr.includes(c)) arr.push(c); ix.byKey.set(k, arr); }
    }
    return ix;
  }
  /** sample distinct values of every dimension marked values.sample (default true when a values block exists and the column is a string) */
  async build(source: DataSource, only?: string[]): Promise<void> {
    for (const [id, ix] of this.idx) {
      const d = this.ont.dimensions[id]!; if (ix.sampled || (only && !only.includes(id)) || d.values?.sample === false) continue;
      try {
        const rows = await source.fetch(this.ont.entities[d.entity]!.table, { columns: [d.column], limit: maxRows(this.ont) });
        const seen = new Set<string>(); for (const r of rows) { const v = r[d.column]; if (v !== null && v !== undefined && v !== '') seen.add(String(v)); }
        for (const raw of seen) {
          const k = normKey(raw, ix.strip); const hit = ix.byKey.get(k);
          if (hit?.length === 1) hit[0]!.raws.add(raw);
          else if (!hit) { const c: Cluster = { dimension: id, label: raw, raws: new Set([raw]) }; ix.clusters.push(c); if (k) ix.byKey.set(k, [c]); }
        }
        ix.sampled = true;
      } catch (e) { this.problems.push(`value sampling skipped for ${id}: ${(e as Error).message}`); }
    }
    // yes/no columns, so that "not numbered" is only honoured where the column really holds nothing but yes and no
    for (const [id, d] of Object.entries(this.ont.dimensions)) {
      if (!isFlagNamed(d) || this.flags.has(id) || (only && !only.includes(id))) continue;
      try {
        const rows = await source.fetch(this.ont.entities[d.entity]!.table, { columns: [d.column], limit: maxRows(this.ont) });
        this.flags.set(id, new Set(rows.map((r) => r[d.column]).filter((v) => v !== null && v !== undefined && v !== '')));
      } catch { /* not sampled: a negation of this flag is then reported as not supported */ }
    }
  }
  has(dim: string): boolean { return this.idx.has(dim); }
  clusters(dim: string): Cluster[] { return this.idx.get(dim)?.clusters ?? []; }
  /** clusters whose normalised key equals the normalised mention (may be 2+ = value ambiguity) */
  lookup(dim: string, mention: string): Cluster[] { const ix = this.idx.get(dim); if (!ix) return []; const k = normKey(mention, ix.strip); return k ? ix.byKey.get(k) ?? [] : []; }
  /** Clusters one of whose spellings CONTAINS every word of the mention ("304 tube" -> "304 tube 2.0x0.083", "304 tube 1.5x0.065"). Only used when no spelling equals the mention; empty when it would be too vague (more than 25 clusters). */
  lookupPartial(dim: string, mention: string): Cluster[] {
    const ix = this.idx.get(dim); if (!ix) return [];
    const want = [...new Set(tokenize(String(mention).toLowerCase()).filter((t) => !ix.strip.includes(t)))]; if (!want.length) return [];
    if (want.length === 1 && want[0]!.length < 3 && !/\d/.test(want[0]!)) return [];
    const out = ix.clusters.filter((c) => [...c.raws, c.label].some((r) => { const have = new Set(tokenize(String(r).toLowerCase())); return want.every((w) => have.has(w)); }));
    return out.length > 25 ? [] : out;
  }
  /** clusters with a spelling that is the WHOLE code (the same letter / digit groups in order; separators and case do not matter), never a part of one */
  lookupCode(dim: string, code: string): Cluster[] {
    const want = codeKey(code); return want ? this.clusters(dim).filter((c) => [c.label, ...c.raws].some((r) => codeKey(r) === want)) : [];
  }
  /** the distinct stored values of a yes/no-named dimension (sampled with the value spellings); undefined when not sampled */
  flagValues(dim: string): ReadonlySet<unknown> | undefined { return this.flags.get(dim); }
  byLabel(dim: string, label: string): Cluster | undefined { return this.idx.get(dim)?.clusters.find((c) => c.label === label) ?? this.lookup(dim, label)[0]; }
  /** every raw spelling that belongs to a label (for the pushed-down IN list) */
  rawsFor(dim: string, label: string): string[] { if (this.ont.dimensions[dim]?.values?.sample === false) return [label]; /* enum: stored values ARE the labels; aliases only help mentions */ const c = this.byLabel(dim, label); return c ? [...c.raws] : [label]; }
  /** canonical label of a stored raw value (grouping) */
  canonical(dim: string, raw: unknown): string {
    const ix = this.idx.get(dim); if (!ix || raw === null || raw === undefined) return String(raw);
    const hit = ix.byKey.get(normKey(String(raw), ix.strip)); return hit?.length === 1 ? hit[0]!.label : String(raw);
  }
  /** normaliser used by joins that compare keys across tables with different spellings */
  normalizer(dim: string): (v: unknown) => string { return (v) => this.canonical(dim, v); }
}
