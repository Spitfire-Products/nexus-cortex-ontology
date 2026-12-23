// SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Spitfire-Commercial
// Copyright (c) 2025-2026 Spitfire Products. See LICENSE and LICENSE-COMMERCIAL.md.
/** Planners turn the resolved objects + question into a SemanticQuery (JSON over the semantic layer, never SQL). RulePlanner is deterministic; ModelPlanner asks an OpenAI-compatible model and falls back to the rules. */
import type { Ontology, SemanticFilter, SemanticQuery } from './types.js';
import type { Linker } from './linker.js';
import type { Resolution } from './resolver.js';
import { maxRows } from './ontology.js';
import { reachableDimensions } from './graph.js';
import { metricText } from './ontology.js';

export interface PlanInput { question: string; resolution: Resolution; ontology: Ontology; linker?: Linker; }
export interface Planner { readonly name: string; plan(input: PlanInput): Promise<SemanticQuery>; }

const OPS = ['eq', 'in', 'gt', 'gte', 'lt', 'lte', 'neq', 'empty', 'present', 'any', 'linked', 'unlinked'];
const DATE = /^\d{4}-\d{2}-\d{2}$/;
/** Validate a SemanticQuery against the ontology. Returns the list of problems (empty = valid). Used for model output AND for data_sql input. */
export function validateSemanticQuery(ont: Ontology, q: unknown): string[] {
  const issues: string[] = []; if (!q || typeof q !== 'object') return ['semantic query must be an object'];
  const sq = q as SemanticQuery; const m = ont.metrics[sq.metric]; if (!m) return [`unknown metric "${String(sq.metric)}"`];
  const reach = new Set(reachableDimensions(ont, sq.metric));
  const flat: Array<[number, SemanticFilter]> = [];
  for (const [i, f] of (sq.filters ?? []).entries()) {
    if (f.op === 'linked' || f.op === 'unlinked') { const j = ont.joins?.[f.join ?? '']; if (!j || j.from !== m.base) issues.push(`filters[${i}]: ${f.op} needs a join that starts at ${m.base}`); continue; }
    if (f.op === 'any') { const list = Array.isArray(f.value) ? (f.value as SemanticFilter[]) : []; if (list.length < 2 || list.some((x) => !x || x.op === 'any')) issues.push(`filters[${i}]: any needs two or more filters`); else for (const x of list) { if (x.op === 'linked' || x.op === 'unlinked') { const j = ont.joins?.[x.join ?? '']; if (!j || j.from !== m.base) issues.push(`filters[${i}]: ${x.op} needs a join that starts at ${m.base}`); } else flat.push([i, x]); } continue; }
    flat.push([i, f]);
  }
  for (const [i, f] of flat) {
    const d = ont.dimensions[f.dimension]; if (!d) { issues.push(`filters[${i}]: unknown dimension "${f.dimension}"`); continue; }
    if (!reach.has(f.dimension)) issues.push(`filters[${i}]: dimension ${f.dimension} is not reachable from metric ${sq.metric}`);
    if (!OPS.includes(f.op)) issues.push(`filters[${i}]: bad operator "${String(f.op)}"`);
    if (f.op === 'empty' || f.op === 'present') continue;
    const vals = f.op === 'in' ? (Array.isArray(f.value) ? f.value : [NaN]) : f.op === 'neq' && Array.isArray(f.value) ? f.value : [f.value];
    // a yes/no column may store booleans
    for (const v of vals) if (typeof v === 'boolean' && ['eq', 'in', 'neq'].includes(f.op) ? false : d.type === 'number' ? typeof v !== 'number' || !Number.isFinite(v) : d.type === 'string' ? typeof v !== 'string' : typeof v !== 'string' && typeof v !== 'number') issues.push(`filters[${i}]: value ${JSON.stringify(v)} does not fit ${d.type} dimension ${f.dimension}`);
    if (d.type === 'string' && f.op !== 'eq' && f.op !== 'in' && f.op !== 'neq') issues.push(`filters[${i}]: only eq/in on string dimension ${f.dimension}`);
  }
  for (const k of sq.keyed ?? []) if (!(sq.groupBy ?? []).includes(k)) issues.push(`keyed: ${k} is not grouped`);
  if (sq.exists) {
    const j = ont.joins?.[sq.exists.join]; const c = ont.metrics[sq.exists.metric];
    if (!j || !c || j.to !== m.base || j.from !== c.base) issues.push('exists: needs a join from the base of exists.metric to the base of the metric');
    else issues.push(...validateSemanticQuery(ont, { metric: sq.exists.metric, ...(sq.exists.filters ? { filters: sq.exists.filters } : {}) }).map((x) => `exists: ${x}`));
  }
  for (const g of sq.groupBy ?? []) { const d = ont.dimensions[g]; if (!d) issues.push(`groupBy: unknown dimension "${g}"`); else if (!reach.has(g)) issues.push(`groupBy: ${g} is not reachable from metric ${sq.metric}`); else if (d.type === 'date') issues.push(`groupBy: date dimension ${g} is not supported`); }
  if (sq.time) {
    if (sq.time.dimension !== undefined && m.timeCandidates?.length && !m.timeCandidates.includes(sq.time.dimension)) issues.push(`time.dimension: ${sq.time.dimension} is not one of ${m.timeCandidates.join(', ')}`);
    if (!m.time) issues.push(`metric ${sq.metric} has no time dimension`);
    if (!DATE.test(sq.time.from) || !DATE.test(sq.time.to) || sq.time.from > sq.time.to) issues.push('time: from/to must be YYYY-MM-DD with from <= to');
  }
  if (sq.limit !== undefined && !(Number.isInteger(sq.limit) && sq.limit >= 1 && sq.limit <= maxRows(ont))) issues.push(`limit: integer 1..${maxRows(ont)}`);
  if (sq.orderBy !== undefined && !['value_desc', 'value_asc', 'group'].includes(sq.orderBy)) issues.push('orderBy: value_desc|value_asc|group');
  return issues;
}

export class RulePlanner implements Planner {
  readonly name = 'rules';
  async plan(i: PlanInput): Promise<SemanticQuery> {
    const q = i.resolution.query; if (!q) throw new Error('nothing resolved to plan');
    return { ...q, ...(q.groupBy?.length ? { orderBy: 'value_desc' as const } : {}) };
  }
}

export interface ModelPlannerOptions { baseUrl: string; model: string; apiKey?: string; fetchImpl?: typeof fetch; timeoutMs?: number; fallback?: Planner; }
const sameFilter = (a: SemanticFilter, b: SemanticFilter): boolean => a.dimension === b.dimension && a.op === b.op && JSON.stringify(a.value) === JSON.stringify(b.value);

/** The model sees ONLY the resolved definitions (metric text, dimension ids/types/units, the linked value labels, the resolved time range) - never rows. */
export class ModelPlanner implements Planner {
  readonly name = 'model'; report: { used: 'model' | 'rules'; reason?: string } = { used: 'rules' };
  private readonly fallback: Planner;
  constructor(private readonly o: ModelPlannerOptions) { this.fallback = o.fallback ?? new RulePlanner(); }
  prompt(i: PlanInput): { system: string; user: string } {
    const q = i.resolution.query!; const ont = i.ontology;
    const dims = reachableDimensions(ont, q.metric).map((id) => { const d = ont.dimensions[id]!; return { id, type: d.type, ...(d.unit ? { unit: d.unit } : {}), ...(d.description ? { description: d.description } : {}) }; });
    const payload = { question: i.question, metric: { id: q.metric, definition: metricText(ont, q.metric), unit: ont.metrics[q.metric]!.unit }, resolvedFilters: q.filters ?? [], resolvedGroupBy: q.groupBy ?? [], resolvedTime: q.time ?? null, allowedDimensions: dims };
    return { system: 'You plan queries over a semantic layer. Reply with ONE JSON object {"metric":string,"filters":[{"dimension","op","value"}],"groupBy":[string],"time":{"from","to","kind","label"}|null,"orderBy":"value_desc"|"value_asc"|"group","limit":number}. Keep every resolvedFilter and the resolvedTime exactly; you may add groupBy, orderBy and limit; never invent filters, dimensions or values. JSON only.', user: JSON.stringify(payload) };
  }
  async plan(i: PlanInput): Promise<SemanticQuery> {
    const rules = await this.fallback.plan(i); const bail = (reason: string): SemanticQuery => { this.report = { used: 'rules', reason }; return rules; };
    try {
      const { system, user } = this.prompt(i); const ctl = new AbortController(); const t = setTimeout(() => ctl.abort(), this.o.timeoutMs ?? 30_000);
      let res: Response;
      try { res = await (this.o.fetchImpl ?? fetch)(`${this.o.baseUrl.replace(/\/$/, '')}/chat/completions`, { method: 'POST', signal: ctl.signal, headers: { 'Content-Type': 'application/json', ...(this.o.apiKey ? { Authorization: `Bearer ${this.o.apiKey}` } : {}) }, body: JSON.stringify({ model: this.o.model, temperature: 0, response_format: { type: 'json_object' }, messages: [{ role: 'system', content: system }, { role: 'user', content: user }] }) }); }
      finally { clearTimeout(t); }
      if (!res.ok) return bail(`model HTTP ${res.status}`);
      const content = ((await res.json()) as { choices?: Array<{ message?: { content?: string } }> }).choices?.[0]?.message?.content ?? '';
      const text = content.replace(/^```(?:json)?\s*|\s*```$/g, '').trim(); const sq = JSON.parse(text) as SemanticQuery;
      const problems = validateSemanticQuery(i.ontology, sq); if (problems.length) return bail('invalid plan: ' + problems.join('; '));
      if (sq.metric !== rules.metric) return bail('model changed the resolved metric');
      const want = rules.filters ?? []; const got = sq.filters ?? [];
      if (JSON.stringify([rules.exists ?? null, rules.keyed ?? null]) !== JSON.stringify([sq.exists ?? null, sq.keyed ?? null])) return bail('model changed what is counted');
      if (!want.every((w) => got.some((g) => sameFilter(g, w))) || got.length !== want.length) return bail('model dropped or added filters');
      if (JSON.stringify(rules.time ?? null) !== JSON.stringify(sq.time ?? null)) return bail('model changed the resolved time range');
      this.report = { used: 'model' }; return { ...sq, filters: rules.filters ?? [], ...(rules.time ? { time: rules.time } : {}) };
    } catch (e) { return bail(`model planner failed: ${(e as Error).message}`); }
  }
}
