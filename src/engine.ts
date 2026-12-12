// SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Spitfire-Commercial
// Copyright (c) 2025-2026 Spitfire Products. See LICENSE and LICENSE-COMMERCIAL.md.
/** The query path: resolve -> plan -> compile+validate -> execute -> answer. Every step is code except the optional ModelPlanner call. */
import fs from 'node:fs';
import type { Answer, Clarification, DataSource, DefinitionUsed, Ontology, Row, SemanticQuery } from './types.js';
import { GuardedSource } from './source.js';
import { Linker } from './linker.js';
import { resolve, type Resolution } from './resolver.js';
import { RulePlanner, validateSemanticQuery, type Planner } from './planner.js';
import { PlanRefusal, compile, validatePlan } from './compiler.js';
import { execute } from './executor.js';
import { metricText } from './ontology.js';
import { unreviewedWarning } from './util.js';

export interface EngineOptions { ontology: Ontology; source: DataSource; planner?: Planner; now?: Date | (() => Date); /** JSONL audit trail (question, statements, row count) */ auditFile?: string;
  /** the source's ontology is an unapproved auto-draft: every answer (and describe) carries the unreviewed warning. Absent = behaves exactly as before. */
  unreviewed?: { source: string };
  /** sentences added to the `warnings` of EVERY answer (and of describe()); a warning, never a change of status. Example: "definitions were drafted by 0.1.0 …" for an approved draft that predates the package. */
  notices?: string[];
  /** sentences added to the warnings of the FIRST answer only (e.g. "an unreviewed draft was re-drafted automatically …"). */
  onceNotices?: string[]; }
export interface AuditEntry { at: string; question: string | null; statements: string[]; rows: number; status: Answer['status']; }

const empty = (): Pick<Answer, 'columns' | 'rows' | 'units' | 'explain' | 'definitionsUsed' | 'interpretation' | 'warnings'> => ({ columns: [], rows: [], units: {}, explain: [], definitionsUsed: [], interpretation: [], warnings: [] });
const money = (n: number): string => '$' + n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
/** Decimals shown for a non-integer: 2, and more when the figure is small so that three significant digits survive (0.097 stays 0.097, 2.54 stays 2.54, 1234.5 stays 1,234.5). 0.1.0/0.1.1 always rounded to 2 and showed 0.097 as 0.1. */
export const fractionDigits = (v: number): number => { const a = Math.abs(v); if (!a || !Number.isFinite(a)) return 2; return Math.min(6, Math.max(2, 2 - Math.floor(Math.log10(a)))); };
export function formatValue(v: number | null, unit?: string): string {
  if (v === null) return 'no data'; if (unit === 'USD') return money(v);
  return `${Number.isInteger(v) ? v.toLocaleString('en-US') : v.toLocaleString('en-US', { maximumFractionDigits: fractionDigits(v) })}${unit ? ' ' + unit : ''}`;
}

export class OntologyEngine {
  readonly ontology: Ontology; readonly guarded: GuardedSource; readonly linker: Linker; readonly audit: AuditEntry[] = [];
  private readonly planner: Planner; private ready: Promise<void> | undefined; private pendingOnce: string[];
  constructor(private readonly o: EngineOptions) {
    this.pendingOnce = [...(o.onceNotices ?? [])];
    this.ontology = o.ontology; this.guarded = new GuardedSource(o.source, o.ontology); this.linker = new Linker(o.ontology); this.planner = o.planner ?? new RulePlanner();
  }
  private nowOverride: Date | undefined;
  /** pin `now` (golden cases carry their own clock); undefined restores the configured one */
  setNow(d: Date | undefined): void { this.nowOverride = d; }
  private now(): Date { if (this.nowOverride) return this.nowOverride; const n = this.o.now; return typeof n === 'function' ? n() : n ?? new Date(); }
  /** re-sample value spellings on the next question */
  refresh(): void { this.ready = undefined; }
  private init(): Promise<void> { this.ready ??= this.linker.build(this.guarded); return this.ready; }
  private record(question: string | null, a: Answer, before: number): Answer {
    if (this.o.unreviewed) { const w = unreviewedWarning(this.o.unreviewed.source); a.warnings = [w, ...a.warnings.filter((x) => x !== w)]; a.unreviewed = true; }
    const extra = [...(this.o.notices ?? []), ...this.pendingOnce.splice(0)]; if (extra.length) a.warnings = [...a.warnings, ...extra.filter((x) => !a.warnings.includes(x))];
    const e: AuditEntry = { at: new Date().toISOString(), question, statements: this.guarded.log.slice(before).map((l) => l.sql), rows: a.rows.length, status: a.status }; this.audit.push(e);
    if (this.o.auditFile) { try { fs.appendFileSync(this.o.auditFile, JSON.stringify(e) + '\n'); } catch { /* audit is best effort */ } }
    return a;
  }

  async ask(question: string, opts: { choices?: Record<string, string> } = {}): Promise<Answer> {
    const before = this.guarded.log.length;
    try { await this.init(); } catch (e) { return this.record(question, { ...empty(), status: 'refused', question, reason: 'source_error', summary: `Could not read the data source: ${(e as Error).message}` }, before); }
    const r = resolve(question, this.ontology, this.linker, { now: this.now(), ...(opts.choices ? { choices: opts.choices } : {}) });
    const base = { ...empty(), question, interpretation: r.interpretation, definitionsUsed: r.definitions };
    if (r.status === 'refused') return this.record(question, { ...base, status: 'refused', reason: r.reason ?? 'refused', summary: `Refused: ${r.interpretation[0] ?? 'this question cannot be run'}` }, before);
    if (r.status === 'ambiguous') return this.record(question, { ...base, status: 'ambiguous', reason: r.reason ?? 'ambiguous', clarifications: r.clarifications, summary: r.clarifications.map((c) => `${c.question} ${c.interpretations.map((i) => `[${i.id}] ${i.label}`).join(' | ')}`).join(' ') }, before);
    if (r.status === 'unanswerable') return this.record(question, { ...base, status: 'unanswerable', reason: r.reason ?? 'unanswerable', missing: r.missing, summary: `Cannot answer: missing ${r.missing.join('; ')}.${r.interpretation[0] ? ' ' + r.interpretation[0] : ''}` }, before);
    let sq: SemanticQuery; try { sq = await this.planner.plan({ question, resolution: r, ontology: this.ontology, linker: this.linker }); } catch (e) { return this.record(question, { ...base, status: 'refused', reason: 'plan_failed', summary: `Planning failed: ${(e as Error).message}` }, before); }
    return this.finish(question, sq, r, before);
  }

  /** run a SemanticQuery directly (the data_sql surface) */
  async run(sq: SemanticQuery): Promise<Answer> {
    const before = this.guarded.log.length;
    const issues = validateSemanticQuery(this.ontology, sq); if (issues.length) return this.record(null, { ...empty(), status: 'refused', reason: 'invalid_query', summary: `Invalid semantic query: ${issues.join('; ')}` }, before);
    try { await this.init(); } catch (e) { return this.record(null, { ...empty(), status: 'refused', reason: 'source_error', summary: `Could not read the data source: ${(e as Error).message}` }, before); }
    const defs: DefinitionUsed[] = [{ id: sq.metric, kind: 'metric', definition: metricText(this.ontology, sq.metric) }];
    for (const f of sq.filters ?? []) defs.push({ id: f.dimension, kind: 'dimension', definition: `${this.ontology.dimensions[f.dimension]!.entity}.${this.ontology.dimensions[f.dimension]!.column}` });
    if (sq.time) defs.push({ id: 'time', kind: 'time', definition: `${sq.time.label}: ${sq.time.from} to ${sq.time.to} inclusive` });
    const r: Resolution = { status: 'resolved', clarifications: [], missing: [], interpretation: [], definitions: defs, ignored: [], query: sq };
    return this.finish(null, sq, r, before);
  }

  private async finish(question: string | null, sq: SemanticQuery, r: Resolution, before: number): Promise<Answer> {
    const ont = this.ontology; const m = ont.metrics[sq.metric]!;
    const base: Answer = { ...empty(), status: 'ok', ...(question ? { question } : {}), interpretation: r.interpretation, definitionsUsed: [...r.definitions], semanticQuery: sq, summary: '' };
    try {
      const plan = await compile(ont, sq, this.guarded, this.linker); base.explain = plan.explain;
      const unrevJoins: string[] = [];
      for (const s of plan.steps) if (s.kind === 'join') {
        const j = ont.joins![s.join]!; const keys = j.on.map((x) => `${x.left}=${x.right}`).join(',');
        base.definitionsUsed.push({ id: s.join, kind: 'join', definition: `${j.from} -> ${j.to} on ${keys}${j.asof ? ` as-of ${j.asof.right}` : ''}${j.unreviewed ? ' (PROPOSED by the draft, UNREVIEWED)' : ''}` });
        if (j.unreviewed) unrevJoins.push(`${j.from} -> ${j.to} on ${keys}`);
      }
      const bad = validatePlan(ont, plan); if (bad.length) return this.record(question, { ...base, status: 'refused', reason: 'plan_rejected', summary: `Plan rejected: ${bad.join('; ')}` }, before);
      const res = await execute(ont, plan, this.guarded, this.linker); base.warnings = [...res.warnings, ...this.linker.problems];
      if (unrevJoins.length) { base.unreviewedJoins = unrevJoins; base.warnings.unshift(`UNREVIEWED JOIN: this answer uses ${unrevJoins.length === 1 ? 'a join' : 'joins'} the draft proposed from a shared column and nobody has confirmed (${unrevJoins.join('; ')}). If the key repeats in the joined table the figure can count rows more than once. Check it in the draft and delete the "unreviewed": true line from the join once it is right.`); }
      const gdims = sq.groupBy ?? []; const unit = m.unit;
      let groups = res.groups; const ord = sq.orderBy ?? (gdims.length ? 'value_desc' : undefined);
      if (ord === 'value_desc') groups = [...groups].sort((a, b) => (b.value ?? -Infinity) - (a.value ?? -Infinity)); else if (ord === 'value_asc') groups = [...groups].sort((a, b) => (a.value ?? Infinity) - (b.value ?? Infinity)); else if (ord === 'group') groups = [...groups].sort((a, b) => JSON.stringify(a.key).localeCompare(JSON.stringify(b.key)));
      if (sq.limit) groups = groups.slice(0, sq.limit);
      base.columns = [...gdims.map((d) => ({ name: d, ...(ont.dimensions[d]!.unit ? { unit: ont.dimensions[d]!.unit! } : {}) })), { name: sq.metric, ...(unit ? { unit } : {}) }];
      for (const c of base.columns) if (c.unit) base.units[c.name] = c.unit;
      base.rows = groups.map((g): Row => { const o: Row = {}; gdims.forEach((d, i) => { o[d] = g.key[i]; }); o[sq.metric] = g.value; return o; });
      if (sq.time) base.interpretedTime = { from: sq.time.from, to: sq.time.to, kind: sq.time.kind, label: sq.time.label };
      const label = m.label ?? sq.metric.replace(/_/g, ' '); const flt = (sq.filters ?? []).map((f) => `${f.dimension} ${({ eq: '=', in: 'in', gt: '>', gte: '>=', lt: '<', lte: '<=' })[f.op]} ${JSON.stringify(f.value)}`).join(', ');
      const scope = `${flt ? ` where ${flt}` : ''}${sq.time ? ` during ${sq.time.from}..${sq.time.to} (${sq.time.kind})` : ''}`;
      base.summary = gdims.length ? `${label}${scope}, by ${gdims.join(', ')}: ${base.rows.length} group(s)${base.rows[0] ? `; highest ${gdims.map((d) => String(base.rows[0]![d])).join(' / ')} = ${formatValue(groups[0]!.value, unit)}` : ''}.` : `${label}${scope} = ${formatValue(groups[0]?.value ?? null, unit)} (from ${res.rowsJoined} row(s)).`;
      if (r.ignored.length) { base.partial = true; base.ignored = [...r.ignored]; base.warnings = [`PARTIAL: these words of the question were not used by any definition: ${r.ignored.join(', ')}. The figure answers the question without them; rephrase, or check the interpretation.`, ...base.warnings]; }
      return this.record(question, base, before);
    } catch (e) {
      if (e instanceof PlanRefusal) return this.record(question, { ...base, status: e.status, reason: e.reason, missing: e.missing, summary: e.status === 'unanswerable' ? `Cannot answer: missing ${e.missing.join(', ')}. ${e.message}` : `Refused: ${e.message}` }, before);
      return this.record(question, { ...base, status: 'refused', reason: 'source_error', summary: `The data source failed: ${(e as Error).message}` }, before);
    }
  }

  /** what this ontology offers, and which metrics are answerable on THIS source */
  async describe(): Promise<Record<string, unknown>> {
    const ont = this.ontology; const metrics: Array<Record<string, unknown>> = [];
    for (const [id, m] of Object.entries(ont.metrics)) {
      let answerable = true; let missing: string[] = [];
      try { await compile(ont, { metric: id }, this.guarded, this.linker); } catch (e) { if (e instanceof PlanRefusal && e.status === 'unanswerable') { answerable = false; missing = e.missing; } else if (!(e instanceof PlanRefusal)) { answerable = false; missing = [(e as Error).message]; } }
      metrics.push({ id, definition: metricText(ont, id), synonyms: m.synonyms, unit: m.unit ?? null, timeDimension: m.time ?? null, answerable, ...(missing.length ? { missing } : {}) });
    }
    return {
      name: ont.name, description: ont.description ?? null, source: this.o.source.kind,
      ...(this.o.unreviewed || this.o.notices?.length ? { ...(this.o.unreviewed ? { sourceName: this.o.unreviewed.source, unreviewed: true } : {}), warnings: [...(this.o.unreviewed ? [unreviewedWarning(this.o.unreviewed.source)] : []), ...(this.o.notices ?? [])] } : {}),
      entities: Object.entries(ont.entities).map(([id, e]) => ({ id, table: e.table, primaryKey: e.primaryKey, description: e.description ?? null })),
      dimensions: Object.entries(ont.dimensions).map(([id, d]) => ({ id, type: d.type, unit: d.unit ?? null, synonyms: d.synonyms ?? [], values: d.values ? Object.keys(d.values.canonical ?? {}) : undefined })),
      metrics, time: ont.time ?? {}, governance: { excludedTables: ont.governance?.excludeTables ?? [], excludedColumns: ont.governance?.excludeColumns ?? [], maxRows: ont.governance?.maxRows ?? null, timeoutMs: ont.governance?.timeoutMs ?? null },
    };
  }
}
export type { Clarification };
