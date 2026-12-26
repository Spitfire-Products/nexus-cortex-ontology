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
  /** 0.2.2, optional: the distinct values of a column, at most `limit` of them, "no value" first. Without it the engine reads the column (up to the row cap). */
  distinct?(table: string, column: string, limit: number): Promise<unknown[]>;
  /** 0.2.8, optional: how many rows a table holds (undefined = cannot say). Lets a suggested rewording be checked without reading the rows */
  count?(table: string): Promise<number | undefined>;
  /** 0.2.2, optional: the declared type of a column, as the database names it */
  columnType?(table: string, column: string): Promise<string | undefined>;
}

// ───────────── ontology file ─────────────
/** 0.2.0: how far a definition is vouched for. certified (a person certified it) > reviewed (a person looked at it) > draft (nobody has). */
export type Trust = 'certified' | 'reviewed' | 'draft';
/** Optional trust marks on a definition. Absent `trust` = the source's default (see README "Trust levels"): reviewed in a reviewed or hand-written source, draft in an unreviewed one. */
export interface TrustMarks { trust?: Trust; /** who certified it (set by `nexus-ontology certify --by`) */ certifiedBy?: string; /** when, ISO */ certifiedAt?: string; }
export type Expr = number | string | { add: Expr[] } | { sub: Expr[] } | { mul: Expr[] } | { div: Expr[] };
export type Agg = 'sum' | 'avg' | 'min' | 'max' | 'count' | 'count_distinct';
export interface Entity extends TrustMarks { table: string; primaryKey: string; description?: string; synonyms?: string[]; }
export interface JoinOn { left: string; right: string; /** dimension id whose value normaliser compares both keys (e.g. "part.material") */ normalize?: string; }
export interface JoinDef extends TrustMarks {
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
export interface Dimension extends TrustMarks {
  entity: string; column: string; type: 'string' | 'number' | 'date'; unit?: string; synonyms?: string[]; description?: string;
  /** numeric banding for GROUP BY (e.g. OD bands); rows outside every band, or with no value, fall in `other` */
  bands?: { ranges: Array<{ label: string; gte?: number; lt?: number }>; other?: string };
  values?: DimensionValues; /** date dimensions: how the column stores time */ format?: 'iso' | 'epoch_ms';
}
export interface Metric extends TrustMarks {
  label?: string; description?: string; base: string; agg: Agg; expr?: Expr; unit?: string; synonyms: string[];
  joins?: string[]; where?: Array<{ dimension: string; op: 'eq' | 'in'; value: unknown }>; time?: string;
  /** 0.2.1, written by `connect`: the date dimensions a period could mean when nobody chose. A question whose verb names one ("released this month") uses it, else it asks; delete the list once `time` is right. */
  timeCandidates?: string[];
}
export interface TimeCfg { defaultQuarter?: 'calendar' | 'fiscal'; fiscalYearStartMonth?: number; }
export interface Governance { excludeTables?: string[]; excludeColumns?: string[]; excludeTerms?: string[]; maxRows?: number; timeoutMs?: number; owner?: string; }
export interface Ontology {
  version: 1; name: string; description?: string;
  /** the package version that wrote this draft (set by `connect`); absent in a hand-written ontology and in drafts made before 0.1.2 */
  draftedBy?: string;
  /** 0.2.0: counts every accepted change, certification and approval (integer; absent = 0). The content hash of the file is computed on load, never stored. */
  revision?: number;
  entities: Record<string, Entity>; joins?: Record<string, JoinDef>;
  dimensions: Record<string, Dimension>; metrics: Record<string, Metric>;
  time?: TimeCfg; governance?: Governance;
}

// ───────────── semantic query (what planners produce) ─────────────
/** `neq` (0.2.1): the value is none of these, a row with no value counts. `empty` (0.2.1): the column has no value. `present` (0.2.2): it has one. All three are applied in code. */
/** 0.2.3: `any` = at least one of the filters in `value` holds (an "or"); `linked` / `unlinked` = the counted row has / has not a row over the join `join`. For these three `dimension` is "". */
export type FilterOp = 'eq' | 'in' | 'gt' | 'gte' | 'lt' | 'lte' | 'neq' | 'empty' | 'present' | 'any' | 'linked' | 'unlinked';
export interface SemanticFilter { dimension: string; op: FilterOp; value: unknown; /** the join of a `linked` / `unlinked` filter */ join?: string; /** human text of how it was understood */ note?: string; }
export interface TimeRange { dimension?: string; /** inclusive start, YYYY-MM-DD */ from: string; /** inclusive end, YYYY-MM-DD */ to: string; kind: string; label: string; /** 0.2.3: the time zone whose days `from` / `to` are */ zone?: string; }
export interface SemanticQuery { metric: string; filters?: SemanticFilter[]; groupBy?: string[]; time?: TimeRange; orderBy?: 'value_desc' | 'value_asc' | 'group'; limit?: number;
  /** 0.2.3: group these dimensions by their entity's KEY (two different things with one name are two groups) */ keyed?: string[];
  /** 0.2.3: count only the rows of `metric` that have at least one row of `exists.metric` (of a table that joins to it) passing `exists.filters` */ exists?: { join: string; metric: string; filters?: SemanticFilter[] };
}

// ───────────── plan ─────────────
export interface FetchStep { kind: 'fetch'; entity: string; table: string; columns: string[]; where: WhereClause[]; limit: number; sql: string;
  }
/** a condition applied in code to the joined rows; columns are written `entity.column` */
export type RowTest =
  | { col: string; op: 'eq' | 'in' | 'neq' | 'empty' | 'present' | 'gt' | 'gte' | 'lt' | 'lte'; values: unknown[] }
  | { col: string; op: 'days'; values: [string, string]; zone: string; /** 0.2.5: the column holds epoch milliseconds */ epoch?: boolean }
  /** 0.2.4: a condition on a date column: the calendar day of the stored value in `zone` against the days asked */
  | { col: string; op: 'day'; cmp: 'eq' | 'in' | 'neq' | 'gt' | 'gte' | 'lt' | 'lte'; values: string[]; zone: string; epoch?: boolean }
  | { op: 'any'; tests: RowTest[] };
export interface JoinStep { kind: 'join'; join: string; from: string; to: string; on: JoinOn[]; asof?: JoinDef['asof']; text: string; reportUnmatched: boolean; /** 0.2.3: a row with no partner is kept (with no values from the joined table) */ outer?: boolean; }
/** 0.2.3: the conditions of the joined rows (after every join) */
export interface TestStep { kind: 'test'; tests: RowTest[]; }
/** 0.2.3: keep the rows whose key appears among the rows of `plan` (a count over a table that joins to this one) */
export interface ExistsStep { kind: 'exists'; key: string; refer: string; plan: ExecutionPlan; }
export interface AggStep { kind: 'aggregate'; agg: Agg; expr?: Expr; groupBy: string[]; text: string; /** 0.2.3: for a keyed group, the `entity.column` of the key, per grouped dimension */ keys?: Record<string, string>; }
export type PlanStep = FetchStep | JoinStep | TestStep | ExistsStep | AggStep;
export interface ExecutionPlan { metric: string; base: string; steps: PlanStep[]; explain: string[]; }

// ───────────── answer ─────────────
export interface Interpretation { id: string; label: string; definition?: string; /** 0.2.7: a question in plain words that gets this reading by itself (only when the engine checked that it does) */ ask?: string; }
export interface Clarification { kind: 'metric' | 'value' | 'dimension'; mention: string; question: string; interpretations: Interpretation[]; }
export interface DefinitionUsed { id: string; kind: 'metric' | 'dimension' | 'value' | 'time' | 'join'; definition: string; /** 0.2.0: the trust level of the definition behind this line */ trust?: Trust; }
/** 0.2.0: what an answer was derived from: the tables and columns its queries read (equal to what the fetch guard saw), the joins and definitions it used with their trust, and the version of the definitions. */
export interface AnswerSources {
  tables: string[]; /** `table.column` */ columns: string[]; /** join ids */ joins: string[];
  definitions: Array<{ kind: 'entity' | 'metric' | 'dimension' | 'join'; id: string; trust: Trust }>;
  ontologyRevision: number; /** sha-256 (hex) of the ontology as loaded, over canonical JSON */ ontologyHash: string;
}
export interface Answer {
  status: 'ok' | 'ambiguous' | 'unanswerable' | 'refused';
  question?: string;
  columns: Array<{ name: string; unit?: string }>; rows: Row[]; units: Record<string, string>;
  /** 0.2.11, on a one-record answer: the record it read, named by its own identifier */
  record?: { entity: string; table: string; /** the dimension of the identifier */ identifier: string; column: string; value: string };
  explain: string[]; definitionsUsed: DefinitionUsed[];
  interpretedTime?: { from: string; to: string; kind: string; label?: string; /** 0.2.3 */ zone?: string };
  interpretation: string[]; summary: string; warnings: string[];
  clarifications?: Clarification[]; missing?: string[]; reason?: string; semanticQuery?: SemanticQuery;
  /** 0.2.12: one sentence for each given `choices` entry that this question never offered and that changed nothing; the answer is the one without it */
  choicesNotApplied?: string[];
  /** true when the source's ontology is an auto-drafted one nobody has approved yet (config entry `reviewed: false`); `warnings` then carries the fixed sentence. Absent for every other source. */
  unreviewed?: true;
  /** true when words of the question were not used by any definition (they may have been a filter): the figure answers the question WITHOUT them. `ignored` lists them; `warnings` says so. */
  partial?: true; ignored?: string[];
  /** 0.2.1: the words of the question nothing used. Present on a `status: 'unanswerable'` answer that carries NO figure because of them (reason `dropped_words`, `unknown_value`, `negation_not_supported`, or since 0.2.3 `operator_not_supported` / `subject_not_supported`); `allowPartial` answers anyway (then `partial` / `ignored`). */
  droppedWords?: string[];
  /** joins this answer used that the draft PROPOSED and nobody confirmed (`unreviewed: true` on the join); the sentence is in `warnings` */
  unreviewedJoins?: string[];
  /** 0.2.0 (status ok only): the LOWEST trust level among the definitions the answer used. */
  trust?: Trust; /** the draft definitions the answer relied on, as `kind:id` */ draftDefinitions?: string[];
  /** 0.2.0: the citation: what this answer was derived from (always present; empty lists when nothing was read). */
  sources?: AnswerSources;
  /** 0.2.0: words of an unanswerable question that matched no metric (what `learn` mines) */ unmatchedWords?: string[];
  /** 0.2.8, on every answer of `ask` that is not `ok`: the question's own words that caused it, as typed, lower-cased, in order */
  words?: QuestionWords;
  /** 0.2.8, on `unanswerable` (not `not_a_count`): what can be asked about. The same list stays in `interpretation`; it is no longer in `summary`. */
  known?: { definitions: string[]; metrics: string[] };
  /** 0.2.8, on a refusal: at most three OTHER questions the engine answers (each was run). Never the same question: show them as such and let the person choose. */
  try?: Rewording[];
  /** 0.2.8, on an ordered answer ("newest ...", "top 5 ..."): the column ordered by, the rows counted, and how many of them hold no (readable) value in it and are not ordered */
  ordering?: { by: string; rowsWithoutValue: number; rowsTotal: number };
}
/** `unknown`: no definition, column or value has the word. `unsupported`: the engine knows it but cannot honour it here. `ambiguous`: it has several readings. */
export interface QuestionWords { unknown: string[]; unsupported: string[]; ambiguous: string[] }
export interface Rewording { question: string; /** words of the original question this one leaves out or replaces */ leftOut: string[]; differentQuestion: true }
