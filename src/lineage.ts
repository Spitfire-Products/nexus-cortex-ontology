// SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Spitfire-Commercial
// Copyright (c) 2025-2026 Spitfire Products. See LICENSE and LICENSE-COMMERCIAL.md.
/**
 * Lineage (0.2.0): the content hash and revision of an ontology, the files that sit beside it (proposals, changelog, audit, revision snapshots) and the
 * `sources` citation of an answer. Node built-ins only. The jsonl files are APPEND-ONLY (one `appendFileSync` of one line, so a concurrent append is never lost);
 * the ontology file itself is rewritten only through `mutateOntology` (lock + tmp + rename).
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { AnswerSources, ExecutionPlan, Ontology, SemanticFilter, SemanticQuery, Trust } from './types.js';
import { allSteps } from './compiler.js';
import { DEF_KINDS, trustOf, type DefKind } from './trust.js';

/** JSON with sorted keys and no whitespace; `undefined` members and `undefined` array entries are dropped / nulled exactly as JSON.stringify does. Stable across runs and key order. */
export function canonicalJson(v: unknown): string {
  const norm = (x: unknown): unknown => {
    if (Array.isArray(x)) return x.map(norm);
    if (x && typeof x === 'object') { const o: Array<[string, unknown]> = []; for (const k of Object.keys(x as object).sort()) { const y = (x as Record<string, unknown>)[k]; if (y !== undefined) o.push([k, norm(y)]); } return Object.fromEntries(o); }
    return x;
  };
  return JSON.stringify(norm(v));
}
export const sha256 = (s: string): string => crypto.createHash('sha256').update(s).digest('hex');
/** sha-256 (hex) of the ontology over canonical JSON, revision included: any accepted change, certification or approval changes it. Computed on load, never stored. */
export const ontologyHash = (o: Ontology): string => sha256(canonicalJson(o));
/** sha-256 of an answer's status + column names + rows: what an audit line records so a replay can say whether the result is the same without storing the figures */
export const resultHashOf = (a: { status: string; columns: Array<{ name: string }>; rows: unknown[] }): string => sha256(canonicalJson({ status: a.status, columns: a.columns.map((c) => c.name), rows: a.rows }));
export const ontologyRevision = (o: Ontology): number => (Number.isInteger(o.revision) && (o.revision as number) >= 0 ? (o.revision as number) : 0);

// ───────────── the files beside an ontology ─────────────
export type SiblingKind = 'proposals' | 'changelog' | 'audit';
/** `<dir>/<name>.json` -> `<dir>/<name>.<kind>.jsonl` (for a draft `shop.draft.json`: `shop.draft.proposals.jsonl`). */
export function siblingPath(ontologyFile: string, kind: SiblingKind): string { return ontologyFile.replace(/\.json$/i, '') + `.${kind}.jsonl`; }
/** Where a snapshot of each earlier revision is kept: `<dir>/<name>.revisions/<revision>.json` (written before a revision is replaced; lets `replay --logged` run the logged definitions). */
export const revisionsDir = (ontologyFile: string): string => ontologyFile.replace(/\.json$/i, '') + '.revisions';

/** Append one JSON object as one line. Never rewrites the file. Creates the directory. */
export function appendJsonl(file: string, obj: unknown): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.appendFileSync(file, JSON.stringify(obj) + '\n');
}
/** Every parseable line (a half-written or corrupt line is skipped, never fatal). Missing file = []. */
export function readJsonl<T = Record<string, unknown>>(file: string): T[] {
  let text: string; try { text = fs.readFileSync(file, 'utf8'); } catch { return []; }
  const out: T[] = []; for (const line of text.split('\n')) { if (!line.trim()) continue; try { const v = JSON.parse(line) as unknown; if (v && typeof v === 'object' && !Array.isArray(v)) out.push(v as T); } catch { /* skip */ } }
  return out;
}

// ───────────── the citation of an answer ─────────────
interface FetchLike { table: string; columns: string[]; purpose?: string }
const uniqSorted = (xs: string[]): string[] => [...new Set(xs)].sort();
/** tables + `table.column` read by a list of fetches (the plan's fetch steps, or the fetch guard's log) */
export function tablesColumns(fetches: readonly FetchLike[]): { tables: string[]; columns: string[] } {
  return { tables: uniqSorted(fetches.map((f) => f.table)), columns: uniqSorted(fetches.flatMap((f) => f.columns.map((c) => `${f.table}.${c}`))) };
}
/** The definitions an executed plan used: its entities, the metric, every dimension a filter / grouping / fixed metric condition / time window / join normaliser touched, and the joins. */
export function definitionsOfPlan(ont: Ontology, plan: ExecutionPlan, sq: SemanticQuery, fallback: Trust): AnswerSources['definitions'] {
  const out: AnswerSources['definitions'] = []; const seen = new Set<string>();
  const add = (kind: DefKind, id: string): void => { const k = `${kind}:${id}`; if (seen.has(k)) return; seen.add(k); out.push({ kind, id, trust: trustOf(ont, kind, id, fallback) }); };
  const m = ont.metrics[sq.metric]!;
  for (const s of allSteps(plan)) if (s.kind === 'fetch') add('entity', s.entity);
  add('metric', sq.metric); if (sq.exists) add('metric', sq.exists.metric);
  const conditions = (list: SemanticFilter[] = []): string[] => list.flatMap((f) => (f.op === 'any' ? conditions(f.value as SemanticFilter[]) : f.dimension ? [f.dimension] : []));
  const dims = [...conditions(sq.filters), ...conditions(sq.exists?.filters), ...(sq.exists ? (ont.metrics[sq.exists.metric]!.where ?? []).map((w) => w.dimension) : []), ...(sq.groupBy ?? []), ...(m.where ?? []).map((w) => w.dimension), ...(sq.time && m.time ? [sq.time.dimension && m.timeCandidates?.includes(sq.time.dimension) ? sq.time.dimension : m.time] : [])];
  const joinsUsed = [...new Set([...allSteps(plan).filter((s) => s.kind === 'join').map((s) => (s as { join: string }).join), ...(sq.exists ? [sq.exists.join] : [])])];
  for (const jn of joinsUsed) for (const o of ont.joins![jn]!.on) if (o.normalize) dims.push(o.normalize);
  for (const d of dims) if (ont.dimensions[d]) add('dimension', d);
  for (const jn of joinsUsed) add('join', jn);
  return out;
}
export function sourcesOfPlan(ont: Ontology, plan: ExecutionPlan, sq: SemanticQuery, fallback: Trust): AnswerSources {
  const fetches = allSteps(plan).filter((s) => s.kind === 'fetch') as unknown as FetchLike[];
  return { ...tablesColumns(fetches), joins: [...new Set([...allSteps(plan).filter((s) => s.kind === 'join').map((s) => (s as { join: string }).join), ...(sq.exists ? [sq.exists.join] : [])])], definitions: definitionsOfPlan(ont, plan, sq, fallback), ontologyRevision: ontologyRevision(ont), ontologyHash: ontologyHash(ont) };
}
/** For an answer with no executed plan (ambiguous, refused, unanswerable, a failure part-way): what the fetch guard actually saw, no definitions. */
export function sourcesOfLog(ont: Ontology, log: readonly FetchLike[]): AnswerSources {
  return { ...tablesColumns(log.filter((l) => (l.purpose ?? 'answer') === 'answer')), joins: [], definitions: [], ontologyRevision: ontologyRevision(ont), ontologyHash: ontologyHash(ont) };
}
export const DEFINITION_KINDS = DEF_KINDS;
