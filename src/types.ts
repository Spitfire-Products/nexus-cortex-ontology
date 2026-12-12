// SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Spitfire-Commercial
// Copyright (c) 2025-2026 Spitfire Products. See LICENSE and LICENSE-COMMERCIAL.md.
/** Shared types: the ontology file, the semantic query, the execution plan and the answer. */

// ───────────── data source ─────────────
export type WhereOp = 'eq' | 'neq' | 'gt' | 'gte' | 'lt' | 'lte' | 'in';
export interface WhereClause { col: string; op: WhereOp; value: unknown; }
export type Row = Record<string, unknown>;
export interface FetchOptions { columns?: string[]; where?: WhereClause[]; limit?: number; signal?: AbortSignal; }
/** The only thing the engine knows about a database. Adapters push down what the backend can do and MUST apply the full `where` (in code if needed). */
export interface DataSource {
  readonly kind: string;
  tables(): Promise<string[]>;
  columns(table: string): Promise<string[]>;
  fetch(table: string, opts?: FetchOptions): Promise<Row[]>;
}

// ───────────── ontology file ─────────────
export type Expr = number | string | { add: Expr[] } | { sub: Expr[] } | { mul: Expr[] } | { div: Expr[] };
export type Agg = 'sum' | 'avg' | 'min' | 'max' | 'count' | 'count_distinct';
export interface Entity { table: string; primaryKey: string; description?: string; synonyms?: string[]; }
export interface JoinOn { left: string; right: string; /** dimension id whose value normaliser compares both keys (e.g. "part.material") */ normalize?: string; }
export interface JoinDef {
  from: string; to: string; on: JoinOn[];
  cardinality?: 'many_to_one' | 'one_to_many' | 'one_to_one';
  /** as-of join: among matching right rows take the latest `right` value that is <= the `left` value (a "entity.column" ref in the joined row; omitted = latest overall) */
  asof?: { right: string; left?: string };
  description?: string;
  /** 0.1.2: a join the DRAFT proposed (a shared key column, no declared relationship) that nobody has confirmed: an answer that uses it says so. Delete the field once the join is checked. */
  unreviewed?: true;
}
export interface NormalizeCfg { strip?: string[]; }
export interface DimensionValues { canonical?: Record<string, string[]>; sample?: boolean; normalize?: NormalizeCfg; }
export interface Dimension {
  entity: string; column: string; type: 'string' | 'number' | 'date'; unit?: string; synonyms?: string[]; description?: string;
  /** numeric banding for GROUP BY (e.g. OD bands); rows outside every band, or with no value, fall in `other` */
  bands?: { ranges: Array<{ label: string; gte?: number; lt?: number }>; other?: string };
  values?: DimensionValues; /** date dimensions: how the column stores time */ format?: 'iso' | 'epoch_ms';
}
export interface Metric {
  label?: string; description?: string; base: string; agg: Agg; expr?: Expr; unit?: string; synonyms: string[];
  joins?: string[]; where?: Array<{ dimension: string; op: 'eq' | 'in'; value: unknown }>; time?: string;
}
export interface TimeCfg { defaultQuarter?: 'calendar' | 'fiscal'; fiscalYearStartMonth?: number; }
export interface Governance { excludeTables?: string[]; excludeColumns?: string[]; excludeTerms?: string[]; maxRows?: number; timeoutMs?: number; owner?: string; }
export interface Ontology {
  version: 1; name: string; description?: string;
  /** the package version that wrote this draft (set by `connect`); absent in a hand-written ontology and in drafts made before 0.1.2 */
  draftedBy?: string;
  entities: Record<string, Entity>; joins?: Record<string, JoinDef>;
  dimensions: Record<string, Dimension>; metrics: Record<string, Metric>;
  time?: TimeCfg; governance?: Governance;
}

// ───────────── semantic query (what planners produce) ─────────────
export type FilterOp = 'eq' | 'in' | 'gt' | 'gte' | 'lt' | 'lte';
export interface SemanticFilter { dimension: string; op: FilterOp; value: unknown; /** human text of how it was understood */ note?: string; }
export interface TimeRange { dimension?: string; /** inclusive start, YYYY-MM-DD */ from: string; /** inclusive end, YYYY-MM-DD */ to: string; kind: string; label: string; }
export interface SemanticQuery { metric: string; filters?: SemanticFilter[]; groupBy?: string[]; time?: TimeRange; orderBy?: 'value_desc' | 'value_asc' | 'group'; limit?: number; }

// ───────────── plan ─────────────
export interface FetchStep { kind: 'fetch'; entity: string; table: string; columns: string[]; where: WhereClause[]; limit: number; sql: string; }
export interface JoinStep { kind: 'join'; join: string; from: string; to: string; on: JoinOn[]; asof?: JoinDef['asof']; text: string; reportUnmatched: boolean; }
export interface AggStep { kind: 'aggregate'; agg: Agg; expr?: Expr; groupBy: string[]; text: string; }
export type PlanStep = FetchStep | JoinStep | AggStep;
export interface ExecutionPlan { metric: string; base: string; steps: PlanStep[]; explain: string[]; }

// ───────────── answer ─────────────
export interface Interpretation { id: string; label: string; definition?: string; }
export interface Clarification { kind: 'metric' | 'value' | 'dimension'; mention: string; question: string; interpretations: Interpretation[]; }
export interface DefinitionUsed { id: string; kind: 'metric' | 'dimension' | 'value' | 'time' | 'join'; definition: string; }
export interface Answer {
  status: 'ok' | 'ambiguous' | 'unanswerable' | 'refused';
  question?: string;
  columns: Array<{ name: string; unit?: string }>; rows: Row[]; units: Record<string, string>;
  explain: string[]; definitionsUsed: DefinitionUsed[];
  interpretedTime?: { from: string; to: string; kind: string; label?: string };
  interpretation: string[]; summary: string; warnings: string[];
  clarifications?: Clarification[]; missing?: string[]; reason?: string; semanticQuery?: SemanticQuery;
  /** true when the source's ontology is an auto-drafted one nobody has approved yet (config entry `reviewed: false`); `warnings` then carries the fixed sentence. Absent for every other source. */
  unreviewed?: true;
  /** true when words of the question were not used by any definition (they may have been a filter): the figure answers the question WITHOUT them. `ignored` lists them; `warnings` says so. */
  partial?: true; ignored?: string[];
  /** joins this answer used that the draft PROPOSED and nobody confirmed (`unreviewed: true` on the join); the sentence is in `warnings` */
  unreviewedJoins?: string[];
}
