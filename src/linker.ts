// SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Spitfire-Commercial
// Copyright (c) 2025-2026 Spitfire Products. See LICENSE and LICENSE-COMMERCIAL.md.
/**
 * Value linking: distinct values of a column are sampled from the source and clustered by a normalised key, so `4130`, `AISI 4130`,
 * `4130 CrMo` and `4130 chromoly` are ONE value. Canonical labels + aliases come from the ontology; spellings found in the data join the same cluster.
 */
import type { DataSource, Ontology } from './types.js';
import { cell, normKey, tokenize } from './util.js';
import { maxRows } from './ontology.js';
import { codeKey, hasFlagName, isFlagNamed } from './language.js';

export interface Cluster { dimension: string; label: string; raws: Set<string>; /** 0.2.12: the file's own value list: its spellings are one value by its word */ declared?: true; }
/** 0.2.12: a value as typed, the case and the spacing aside: punctuation counts */
export const asTyped = (v: unknown): string => String(v).toLowerCase().replace(/\s+/g, ' ').trim();
/** what a column holds, for "with X" / "no X" (0.2.2) */
export type ColumnKind =
  | { kind: 'yesno'; yes: unknown[]; no: unknown[]; /** a "no" value is stored somewhere */ noStored: boolean; hasBlank: boolean }
  | { kind: 'other'; /** a number below 0 is stored */ negative?: boolean; /** why it was expected to be yes/no and is not */ expected?: string; /** the single value that may or may not be one half of a yes/no pair */ doubt?: string; hasBlank: boolean; hasZero: boolean; /** yes/no words beside other values */ mixed: boolean; hasValues: boolean }
  | { kind: 'unreadable'; why: string };
/** [no, yes] */
const YES_NO: Array<[string, string]> = [['0', '1'], ['false', 'true'], ['no', 'yes'], ['n', 'y'], ['f', 't']];
const word = (v: unknown): string => String(v).trim().toLowerCase();
const comparing = (v: string): string => v.replace(/[^<>=!≠≤≥]/g, '');
/** members of a pair that can only mean yes or no, so that one of them alone is enough */
const WHOLE_WORDS = new Set(['yes', 'no', 'true', 'false']);
/** more distinct values than this is not a yes/no column (the pairs, in several spellings, stay well under it) */
const DISTINCT_LIMIT = 12;
interface DimIndex { strip: string[]; byKey: Map<string, Cluster[]>; clusters: Cluster[]; sampled: boolean; }

export class Linker {
  private idx = new Map<string, DimIndex>(); private kinds = new Map<string, ColumnKind>(); readonly problems: string[] = [];
  /** 0.2.5: word -> the text dimensions WITHOUT a value list whose column holds it (empty = asked, none does) */
  private held = new Map<string, string[]>();
  constructor(private readonly ont: Ontology) {
    for (const [id, d] of Object.entries(ont.dimensions)) if (d.values) this.idx.set(id, this.seed(id, d.values.canonical ?? {}, d.values.normalize?.strip ?? []));
  }
  private seed(dim: string, canon: Record<string, string[]>, strip: string[]): DimIndex {
    const ix: DimIndex = { strip, byKey: new Map(), clusters: [], sampled: false };
    for (const [label, aliases] of Object.entries(canon)) {
      const c: Cluster = { dimension: dim, label, raws: new Set([label, ...aliases]), declared: true }; ix.clusters.push(c);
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
        const seen = new Set<string>(); for (const r of rows) { const v = cell(r, d.column); if (v !== null && v !== undefined && v !== '') seen.add(String(v)); }
        for (const raw of seen) {
          const k = normKey(raw, ix.strip); const hit = ix.byKey.get(k);
          // 0.2.11: "x>y" and "x<y" are two values, not two spellings of one (their letters are the same)
          const alike = hit?.filter((c) => c.raws.has(raw) || [...c.raws].some((r) => comparing(r) === comparing(raw)));
          // 0.2.12: two stored values that differ by punctuation ("A-5", "A5") are two values. One value: the same text (case, spacing and the file's strip words aside), or a spelling of a value the file declares
          const bare = (x: string): string => asTyped(ix.strip.reduce((t, w) => t.replace(new RegExp(`(?<![\\p{L}\\p{N}])${w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![\\p{L}\\p{N}])`, 'giu'), ' '), x));
          const same = alike?.filter((c) => c.declared || [...c.raws].some((r) => bare(r) === bare(raw)));
          if (same?.length === 1) same[0]!.raws.add(raw);
          else if (!hit || !same!.length) { const c: Cluster = { dimension: id, label: raw, raws: new Set([raw]) }; ix.clusters.push(c); if (k) ix.byKey.set(k, [...(hit ?? []), c]); }
        }
        ix.sampled = true;
      } catch (e) { this.problems.push(`value sampling skipped for ${id}: ${(e as Error).message}`); }
    }
  }
  has(dim: string): boolean { return this.idx.has(dim); }
  clusters(dim: string): Cluster[] { return this.idx.get(dim)?.clusters ?? []; }
  /** clusters whose normalised key equals the normalised mention (may be 2+ = value ambiguity) */
  lookup(dim: string, mention: string): Cluster[] { const ix = this.idx.get(dim); if (!ix) return []; const k = normKey(mention, ix.strip); return k ? this.exactly(ix.byKey.get(k) ?? [], mention) : []; }
  /** 0.2.12: of several values that fold to the same letters and digits, the ONE written as the mention is; where none or several are, all of them (asked back) */
  private exactly(found: Cluster[], mention: string): Cluster[] {
    if (found.length < 2) return found; const want = asTyped(mention); const own = found.filter((c) => [c.label, ...c.raws].some((r) => asTyped(r) === want)); return own.length === 1 ? own : found;
  }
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
    const want = codeKey(code); const found = want ? this.clusters(dim).filter((c) => [c.label, ...c.raws].some((r) => codeKey(r) === want)) : [];
    if (!found.length) return found;
    // 0.2.12: "A-5" is the stored "A-5". Only where no value is so written, the values that differ from it in punctuation alone are all of them ("A5" too)
    const typed = asTyped(code); const own = found.filter((c) => [c.label, ...c.raws].some((r) => asTyped(r) === typed)); if (own.length === 1) return own;
    const folded = new Set([...found, ...found.flatMap((c) => this.idx.get(dim)!.byKey.get(normKey(c.label, this.idx.get(dim)!.strip)) ?? [])]); return [...folded];
  }
  /** the dimensions without a value list that hold this word; undefined = not asked yet */
  holders(word: string): string[] | undefined { return this.held.get(word); }
  /** ask every such column for the word, as written and capitalised: one short query per column */
  async probe(source: DataSource, words: string[], /** 0.2.8: true = make no further statement; a word not asked of every column is not recorded */ stop?: () => boolean): Promise<void> {
    for (const w of words) {
      if (this.held.has(w)) continue;
      const found: string[] = []; const spellings = [...new Set([w, w.toUpperCase(), w.charAt(0).toUpperCase() + w.slice(1)])];
      for (const [id, d] of Object.entries(this.ont.dimensions)) {
        if (d.type !== 'string' || d.bands || this.idx.has(id)) continue;
        if (stop?.()) return;
        try { if ((await source.fetch(this.ont.entities[d.entity]!.table, { columns: [d.column], where: [{ col: d.column, op: 'in', value: spellings }], limit: 1 })).length) found.push(id); }
        catch (e) { const why = (e as Error).message; const note = `value check skipped for ${id}: ${why}`; if (!why.startsWith('refused:') && !this.problems.includes(note)) this.problems.push(note); }   // (an excluded column is never looked into)
      }
      this.held.set(w, found);
    }
  }
  /** what the column behind a dimension holds, once asked (`classify`) */
  columnKind(dim: string): ColumnKind | undefined { return this.kinds.get(dim); }
  /** forget what was read about the columns (a refresh; a column that held no value at all is asked again every time) */
  forget(emptyOnly = false): void { if (!emptyOnly) this.held.clear(); for (const [id, k] of [...this.kinds]) if (!emptyOnly || k.kind === 'unreadable' || (k.kind === 'other' && !k.hasValues)) this.kinds.delete(id); }
  /**
   * 0.2.2: decide what a column IS from what the source holds (stored values, declared type), what the file says and, last, its name. From the DATA alone it is yes/no
   * only when both members of one pair are stored, or the single stored value is a whole word (yes, no, true, false) or a 0 / 1 in a boolean or integer column. A
   * lone "F", "Y" or a lone "1" in a text column may be a grade or a code: then the file's declared values or the name decide, else nobody can tell. Where the
   * file, the type or the name promise yes/no and the values are something else, nobody can tell either.
   */
  async classify(source: DataSource, dims: string[], stop?: () => boolean): Promise<void> {
    for (const id of dims) {
      if (stop?.()) return;
      const d = this.ont.dimensions[id]; if (!d || this.kinds.has(id)) continue;
      try {
        const table = this.ont.entities[d.entity]!.table;
        const read = await source.distinct!(table, d.column, DISTINCT_LIMIT); const complete = read.length < DISTINCT_LIMIT;
        const values = read.filter((v) => v !== null && v !== undefined && v !== ''); const hasBlank = values.length < read.length;
        const pair = complete && values.length ? YES_NO.find(([no, yes]) => values.every((v) => word(v) === no || word(v) === yes)) : undefined;
        const declared = await source.columnType?.(table, d.column);
        // the file declares yes/no when its values name a whole pair, or one whole word
        const canon = Object.keys(d.values?.canonical ?? {}).map(word);
        const fileSays = canon.length > 0 && YES_NO.some((p) => canon.every((v) => p.includes(v)) && (p.every((t) => canon.includes(t)) || canon.every((v) => WHOLE_WORDS.has(v))));
        const members = [...new Set(values.map(word))]; const only = members[0] ?? '';
        const enough = members.length === 2 || WHOLE_WORDS.has(only) || ((only === '0' || only === '1') && (declared ? /int|bool/i.test(declared) : typeof values[0] !== 'string'));
        if (pair && (enough || fileSays || hasFlagName(d))) {
          const [no, yes] = pair; const stored = (t: string): unknown[] => values.filter((v) => word(v) === t);
          const sample = values[0]; const spell = (t: string): unknown => (typeof sample === 'number' ? Number(t) : typeof sample === 'boolean' ? t === 'true' : t);
          this.kinds.set(id, { kind: 'yesno', yes: stored(yes).length ? stored(yes) : [spell(yes)], no: stored(no).length ? stored(no) : [spell(no)], noStored: stored(no).length > 0, hasBlank }); continue;
        }
        // one value of a pair and nothing that says it is one: "F" may be a grade
        const doubt = pair ? String(values[0]) : undefined;
        const expected = doubt !== undefined ? undefined : fileSays ? 'declared by its values to be' : /^bool/i.test(declared ?? '') ? 'typed as' : isFlagNamed(d) ? 'named like' : undefined;
        const hasZero = values.some((v) => v === 0) || (!complete && d.type === 'number' && (await source.fetch(table, { columns: [d.column], where: [{ col: d.column, op: 'eq', value: 0 }], limit: 1 })).length > 0);
        const mixed = d.type !== 'date' && values.some((v) => ['true', 'false', 'yes', 'no'].includes(word(v)));
        const negative = d.type === 'number' && (values.some((v) => Number(v) < 0) || (!complete && (await source.fetch(table, { columns: [d.column], where: [{ col: d.column, op: 'lt', value: 0 }], limit: 1 })).length > 0));
        this.kinds.set(id, { kind: 'other', ...(expected ? { expected } : {}), ...(doubt !== undefined ? { doubt } : {}), hasBlank, hasZero, mixed, ...(negative ? { negative } : {}), hasValues: values.length > 0 });
      } catch (e) { this.kinds.set(id, { kind: 'unreadable', why: (e as Error).message }); }
    }
  }
  byLabel(dim: string, label: string): Cluster | undefined { return this.idx.get(dim)?.clusters.find((c) => c.label === label) ?? this.lookup(dim, label)[0]; }
  /** every raw spelling that belongs to a label (for the pushed-down IN list) */
  rawsFor(dim: string, label: string): string[] { if (this.ont.dimensions[dim]?.values?.sample === false) return [label]; /* enum: stored values ARE the labels; aliases only help mentions */ const c = this.byLabel(dim, label); return c ? [...c.raws] : [label]; }
  /** canonical label of a stored raw value (grouping) */
  canonical(dim: string, raw: unknown): string {
    const ix = this.idx.get(dim); if (!ix || raw === null || raw === undefined) return String(raw);
    const hit = ix.byKey.get(normKey(String(raw), ix.strip)); return hit?.length === 1 ? hit[0]!.label : hit?.find((c) => c.raws.has(String(raw)))?.label ?? String(raw);
  }
  /** normaliser used by joins that compare keys across tables with different spellings */
  normalizer(dim: string): (v: unknown) => string { return (v) => this.canonical(dim, v); }
}
