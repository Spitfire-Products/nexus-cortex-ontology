// SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Spitfire-Commercial
// Copyright (c) 2025-2026 Spitfire Products. See LICENSE and LICENSE-COMMERCIAL.md.
/** The query path: resolve -> plan -> compile+validate -> execute -> answer. Every step is code except the optional ModelPlanner call. */
import type { Answer, AnswerSources, Clarification, DataSource, DefinitionUsed, Ontology, Row, SemanticFilter, SemanticQuery, Trust } from './types.js';
import { GuardedSource } from './source.js';
import { Linker } from './linker.js';
import { resolve, type Resolution } from './resolver.js';
import { account, kindsNeeded, type Verdict } from './accounting.js';
import { RulePlanner, validateSemanticQuery, type Planner } from './planner.js';
import { PlanRefusal, allSteps, compile, validatePlan } from './compiler.js';
import { defaultZone, isUtc, isZone, storedDay } from './time.js';
import { execute } from './executor.js';
import { metricText } from './ontology.js';
import { dimLabel, humanize } from './language.js';
import { unreviewedWarning } from './util.js';
import { maxRows, timeoutMs } from './ontology.js';
import { appendJsonl, canonicalJson, ontologyHash, ontologyRevision, resultHashOf, sha256, sourcesOfLog, sourcesOfPlan } from './lineage.js';
import { defaultTrust, lowestTrust, trustOf } from './trust.js';

export interface EngineOptions { ontology: Ontology; source: DataSource; planner?: Planner; now?: Date | (() => Date); /** 0.2.3: the IANA time zone whose days "today", "this month" … mean (default: the TZ environment variable, else the system's) */ timezone?: string; /** JSONL audit trail (question, statements, row count) */ auditFile?: string;
  /** the source's ontology is an unapproved auto-draft: every answer (and describe) carries the unreviewed warning. Absent = behaves exactly as before. */
  unreviewed?: { source: string };
  /** sentences added to the `warnings` of EVERY answer (and of describe()); a warning, never a change of status. Example: "definitions were drafted by 0.1.0 …" for an approved draft that predates the package. */
  notices?: string[];
  /** sentences added to the warnings of the FIRST answer only (e.g. "an unreviewed draft was re-drafted automatically …"). */
  onceNotices?: string[];
  /** 0.2.0: the source's name (written into every audit entry, so a shared audit file can be told apart per source) */ sourceName?: string; }
/**
 * One line of the audit file. 0.1.x wrote `{at, question, statements, rows, status}`; 0.2.0 adds what a replay and `learn` need. Every new field is optional so old lines still read.
 */
export interface AuditEntry {
  at: string; question: string | null; statements: string[]; rows: number; status: Answer['status'];
  /** 0.2.0 */ id?: string; source?: string; kind?: 'ask' | 'query';
  /** 0.2.1: the question was asked with `allowPartial` */ allowPartial?: boolean;
  /** the `choices` the question was asked with */ choices?: Record<string, string>;
  /** the engine clock the question was resolved against (ISO), so "last quarter" replays the same */ now?: string;
  /** the semantic query that ran (for `query` lines, and the resolved one for `ask` lines) */ semanticQuery?: SemanticQuery;
  ontologyRevision?: number; ontologyHash?: string; trust?: Trust;
  /** sha-256 of the status + columns + rows: lets `replay` say whether the result is the same without storing the figures */ resultHash?: string;
  /** words of the question no definition used (partial answers) or that matched no metric (unanswerable) */ ignored?: string[]; reason?: string; missing?: string[];
  /** a metric the question was ambiguous between, and the interpretations offered */ ambiguousBetween?: string[];
}

const empty = (): Pick<Answer, 'columns' | 'rows' | 'units' | 'explain' | 'definitionsUsed' | 'interpretation' | 'warnings'> => ({ columns: [], rows: [], units: {}, explain: [], definitionsUsed: [], interpretation: [], warnings: [] });
const money = (n: number): string => '$' + n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
/** Decimals shown for a non-integer: 2, and more when the figure is small so that three significant digits survive (0.097 stays 0.097, 2.54 stays 2.54, 1234.5 stays 1,234.5). 0.1.0/0.1.1 always rounded to 2 and showed 0.097 as 0.1. */
export const fractionDigits = (v: number): number => { const a = Math.abs(v); if (!a || !Number.isFinite(a)) return 2; return Math.min(6, Math.max(2, 2 - Math.floor(Math.log10(a)))); };
export function formatValue(v: number | null, unit?: string): string {
  if (v === null) return 'no data'; if (unit === 'USD') return money(v);
  return `${Number.isInteger(v) ? v.toLocaleString('en-US') : v.toLocaleString('en-US', { maximumFractionDigits: fractionDigits(v) })}${unit ? ' ' + unit : ''}`;
}

const choiceKey = (choices: Record<string, string>): string => JSON.stringify(Object.entries(choices).sort());
const isScope = (c: Clarification): boolean => c.interpretations.every((i) => i.id.startsWith('scope:'));
/** 0.2.7: refusals that are about the data behind a definition, not about the words of the question */
const NO_DATA = new Set(['no_time_dimension', 'dimension_not_reachable', 'dimension_unknown', 'no_sum_metric']);
const DATA_ONLY = 'further:data';

/** the answer of a question whose plan the accounting check would not let through (0.2.6): no figure */
function vetoAnswer(v: Extract<Verdict, { ok: false }>): Partial<Answer> & Pick<Answer, 'status' | 'reason' | 'summary'> {
  if (v.kind === 'ambiguous') return { status: 'ambiguous', reason: 'ambiguous_value', clarifications: [v.clarification!], summary: '' };
  if (v.kind === 'internal_mismatch') return { status: 'refused', reason: 'internal_mismatch', summary: `Internal mismatch: ${v.message}. No figure is given. Rephrase the question (name the column: "with <column> <value>"), and please report this one.` };
  return { status: 'unanswerable', reason: 'unknown_value', missing: [v.message], droppedWords: [...v.words], partial: true, ignored: [...v.words], summary: `Cannot answer: ${v.message}. No figure is given, because it would answer a different question. Name the column to say what is meant ("with <column> <value>").` };
}
const clarificationText = (list: Clarification[]): string => list.map((c) => `${c.question} ${c.interpretations.map((i) => `[${i.id}] ${i.label}`).join(' | ')}`).join(' ');

/** the answer of a question with words nothing used: no figure, the words, and what is closest to them */
function droppedAnswer(r: Resolution): Pick<Answer, 'status' | 'reason' | 'missing' | 'droppedWords' | 'partial' | 'ignored' | 'summary'> {
  const problems = r.problems ?? []; const has = (k: string): boolean => problems.some((p) => p.kind === k);
  const reason = has('value') ? 'unknown_value' : has('reading') ? 'ambiguous_value' : has('operator') || has('or') ? 'operator_not_supported' : has('negation') ? 'negation_not_supported' : has('subject') ? 'subject_not_supported' : 'dropped_words';
  const missing = problems.length ? problems.map((p) => p.message) : [`a definition for ${r.ignored.map((w) => `"${w}"`).join(', ')}`];
  const summary = `Cannot answer: ${problems.length ? problems.map((p) => p.message).join('; ') : `no definition for ${r.ignored.map((w) => `"${w}"`).join(', ')}`}. Not used: ${r.ignored.join(', ')}. No figure is given, because it would answer a different question.${r.suggestions?.length ? ' ' + r.suggestions.join(' ') : ''}`;
  return { status: 'unanswerable', reason, missing, droppedWords: [...r.ignored], partial: true, ignored: [...r.ignored], summary };
}

export class OntologyEngine {
  readonly ontology: Ontology; readonly guarded: GuardedSource; readonly linker: Linker; readonly audit: AuditEntry[] = [];
  /** 0.2.0: the revision and the content hash of the definitions this engine answers from */ readonly revision: number; readonly hash: string;
  /** 0.2.0: what a definition with no `trust` mark counts as here: draft in an unapproved source, reviewed otherwise */ readonly fallbackTrust: Trust;
  private readonly planner: Planner; private ready: Promise<void> | undefined; private pendingOnce: string[];
  /** 0.2.3: the time zone day, week and month words are read in */ readonly zone: string;
  constructor(private readonly o: EngineOptions) {
    this.pendingOnce = [...(o.onceNotices ?? [])];
    if (o.timezone !== undefined && !isZone(o.timezone)) throw new Error(`unknown time zone "${o.timezone}" (use an IANA name such as Europe/Paris, or UTC)`);
    this.zone = o.timezone ?? defaultZone();
    this.revision = ontologyRevision(o.ontology); this.hash = ontologyHash(o.ontology); this.fallbackTrust = defaultTrust(!!o.unreviewed);
    this.ontology = o.ontology; this.guarded = new GuardedSource(o.source, o.ontology); this.linker = new Linker(o.ontology); this.planner = o.planner ?? new RulePlanner();
  }
  private nowOverride: Date | undefined;
  /** pin `now` (golden cases carry their own clock); undefined restores the configured one */
  setNow(d: Date | undefined): void { this.nowOverride = d; }
  private now(): Date { if (this.nowOverride) return this.nowOverride; const n = this.o.now; return typeof n === 'function' ? n() : n ?? new Date(); }
  /** re-sample value spellings on the next question */
  refresh(): void { this.ready = undefined; this.linker.forget(); }
  private init(): Promise<void> {
    this.ready ??= (async () => { this.guarded.purpose = 'values'; try { await this.linker.build(this.guarded); } finally { this.guarded.purpose = 'answer'; } })();
    return this.ready;
  }
  /** the trust level of the definition behind one `definitionsUsed` line */
  private trustOfUsed(d: DefinitionUsed): Trust | undefined {
    const ont = this.ontology; const fb = this.fallbackTrust;
    if (d.kind === 'metric') return ont.metrics[d.id] ? trustOf(ont, 'metric', d.id, fb) : undefined;
    if (d.kind === 'join') return ont.joins?.[d.id] ? trustOf(ont, 'join', d.id, fb) : undefined;
    if (d.kind === 'dimension') return ont.dimensions[d.id] ? trustOf(ont, 'dimension', d.id, fb) : undefined;
    if (d.kind === 'value') { const dim = d.id.split(/[=~]/)[0]!; return ont.dimensions[dim] ? trustOf(ont, 'dimension', dim, fb) : undefined; }
    return undefined;
  }
  private record(question: string | null, a: Answer, before: number, ctx: { choices?: Record<string, string>; allowPartial?: boolean; kind?: 'ask' | 'query'; sources?: AnswerSources } = {}): Answer {
    if (this.o.unreviewed) { const w = unreviewedWarning(this.o.unreviewed.source); a.warnings = [w, ...a.warnings.filter((x) => x !== w)]; a.unreviewed = true; }
    const extra = [...(this.o.notices ?? []), ...this.pendingOnce.splice(0)]; if (extra.length) a.warnings = [...a.warnings, ...extra.filter((x) => !a.warnings.includes(x))];
    // 0.2.0: trust per definition, the citation, the lowest level
    for (const d of a.definitionsUsed) { const t = this.trustOfUsed(d); if (t) d.trust = t; else if (d.kind === 'time' && a.semanticQuery?.metric) { const td = a.semanticQuery.time?.dimension ?? this.ontology.metrics[a.semanticQuery.metric]?.time; if (td && this.ontology.dimensions[td]) d.trust = trustOf(this.ontology, 'dimension', td, this.fallbackTrust); } }
    const log = this.guarded.log.slice(before);
    a.sources = ctx.sources ?? sourcesOfLog(this.ontology, log);
    if (a.status === 'ok' && a.sources.definitions.length) {
      a.trust = lowestTrust(a.sources.definitions.map((d) => d.trust));
      const draft = a.sources.definitions.filter((d) => d.trust === 'draft'); if (draft.length) a.draftDefinitions = draft.map((d) => `${d.kind}:${d.id}`);
      const joinMarked = new Set(Object.entries(this.ontology.joins ?? {}).filter(([, j]) => j.unreviewed).map(([id]) => `join:${id}`));
      const named = (a.draftDefinitions ?? []).filter((x) => !joinMarked.has(x));
      if (named.length && !this.o.unreviewed) a.warnings = [`DRAFT: this answer relies on definitions nobody has reviewed: ${named.join(', ')}. Say so when you give the figure; a person can review them (nexus-ontology certify, or approve a proposal).`, ...a.warnings];
    }
    const at = new Date().toISOString();
    const e: AuditEntry = {
      at, question, statements: log.map((l) => l.sql), rows: a.rows.length, status: a.status,
      id: sha256(`${at}|${question ?? canonicalJson(a.semanticQuery ?? null)}|${this.hash}|${this.audit.length}`).slice(0, 12), ...(this.o.sourceName ? { source: this.o.sourceName } : {}), kind: ctx.kind ?? (question === null ? 'query' : 'ask'),
      ...(ctx.choices && Object.keys(ctx.choices).length ? { choices: ctx.choices } : {}), ...(ctx.allowPartial ? { allowPartial: true } : {}), now: this.now().toISOString(), ...(a.semanticQuery ? { semanticQuery: a.semanticQuery } : {}),
      ontologyRevision: this.revision, ontologyHash: this.hash, ...(a.trust ? { trust: a.trust } : {}),
      resultHash: resultHashOf(a),
      ...(a.ignored?.length ? { ignored: a.ignored } : a.unmatchedWords?.length ? { ignored: a.unmatchedWords } : {}), ...(a.reason ? { reason: a.reason } : {}), ...(a.missing?.length ? { missing: a.missing } : {}),
      ...(a.status === 'ambiguous' && a.clarifications?.length ? { ambiguousBetween: a.clarifications.flatMap((c) => c.interpretations.map((i) => i.id)) } : {}),
    };
    this.audit.push(e);
    if (this.o.auditFile) { try { appendJsonl(this.o.auditFile, e); } catch { /* audit is best effort */ } }
    return a;
  }

  /** one reading of the question by the resolver, asking the source for what it needs first */
  private async read(question: string, choices?: Record<string, string>): Promise<Resolution> {
    const once = (): Resolution => resolve(question, this.ontology, this.linker, { now: this.now(), zone: this.zone, defaultTrust: this.fallbackTrust, ...(choices ? { choices } : {}) });
    // 0.2.2: "with X" / "no X" depend on what the column holds: ask the source for the columns the question named (once each), then read the question again
    let r = once(); for (let i = 0; i < 3 && (r.need?.length || r.probe?.length); i++) {
      if (r.need?.length) await this.linker.classify(this.guarded, r.need);
      if (r.probe?.length) { this.guarded.purpose = 'values'; try { await this.linker.probe(this.guarded, r.probe); } finally { this.guarded.purpose = 'answer'; } }
      r = once();
    }
    return r;
  }
  /** 0.2.6: the accounting check (`accounting.ts`): it can only veto the plan */
  private async vet(question: string, sq: SemanticQuery, choices?: Record<string, string>, excused?: string[]): Promise<Verdict> {
    const need = kindsNeeded(question, this.ontology, this.linker); if (need.length) await this.linker.classify(this.guarded, need);
    return account({ question, ontology: this.ontology, linker: this.linker, query: sq, now: this.now(), zone: this.zone, defaultTrust: this.fallbackTrust, ...(choices ? { choices } : {}), ...(excused ? { excused } : {}) });
  }
  /** the query a question would be answered with, when it would be answered (nothing is executed) */
  private async wouldRun(question: string, choices?: Record<string, string>): Promise<{ query?: SemanticQuery; asks?: string[] }> {
    const r = await this.read(question, choices);
    if (r.status === 'ambiguous') return { asks: r.clarifications.map((c) => c.mention) };
    if (r.status !== 'resolved' || r.ignored.length || !r.query) return {};
    const v = await this.vet(question, r.query, choices);
    if (!v.ok) return v.kind === 'ambiguous' ? { asks: [v.clarification!.mention] } : {};
    try { await compile(this.ontology, r.query, this.guarded, this.linker, [], this.zone); } catch { return {}; }
    return { query: r.query };
  }
  /** 0.2.6: what a plan asks of the data, written one way (the order of conditions and values does not matter; "is one of" one value is "is") */
  private planKey(sq: SemanticQuery): string {
    const one = (f: SemanticFilter): string => {
      if (f.op === 'any') return `any(${(f.value as SemanticFilter[]).map(one).sort().join('|')})`;
      const vs = (Array.isArray(f.value) ? f.value : [f.value]).map((x) => String(x).toLowerCase()).sort();
      return `${f.dimension} ${f.op === 'in' && vs.length === 1 ? 'eq' : f.op} ${f.join ?? ''} ${vs.join(',')}`;
    };
    const list = (fs: SemanticFilter[] = []): string[] => fs.map(one).sort();
    return JSON.stringify([sq.metric, list(sq.filters), sq.exists ? [sq.exists.metric, sq.exists.join, list(sq.exists.filters)] : null, [...(sq.groupBy ?? [])].sort(), sq.time ?? null]);
  }
  /**
   * 0.2.7: the plans a question can still lead to with these choices, a further question answered every way. An empty set = it can only be refused; `further:data`
   * alone = refused because the DATA cannot answer that definition (no date column, a column it does not reach, a missing table), not because of the words.
   */
  private async reach(question: string, choices: Record<string, string>, allowPartial: boolean, seen: Map<string, Set<string>>, asksOn: Set<string>, depth = 0): Promise<Set<string>> {
    const key = choiceKey(choices); const known = seen.get(key); if (known) return known;
    const found = new Set<string>(); seen.set(key, found);
    try {
      const r = await this.read(question, choices); let next: Clarification | undefined = r.status === 'ambiguous' ? r.clarifications[0] : undefined;
      if (!next) {
        if (r.status === 'unanswerable' && NO_DATA.has(r.reason ?? '')) { found.add(DATA_ONLY); return found; }
        if (r.status !== 'resolved' || !r.query || (r.ignored.length && (!allowPartial || r.problems?.some((p) => p.kind !== 'value' && p.kind !== 'reading')))) return found;
        const v = await this.vet(question, r.query, choices, allowPartial ? r.ignored : undefined);
        if (!v.ok) { if (v.kind !== 'ambiguous') return found; next = v.clarification!; }
        // (only a definite refusal of the plan makes a choice dead: a source that fails for the moment does not)
        else { try { await compile(this.ontology, r.query, this.guarded, this.linker, [], this.zone); } catch (e) { if (e instanceof PlanRefusal) { found.add(DATA_ONLY); return found; } } found.add(this.planKey(r.query)); return found; }
      }
      if (choices[next.mention] !== undefined) return found;   // (asked again for what was just answered)
      asksOn.add(key);
      // (how far a negation reaches, asked by the accounting check: both ways can be counted, or the question is refused, as before 0.2.7)
      const both = r.status !== 'ambiguous' && isScope(next);
      if (depth >= 3) { found.add(`further:${key}`); return found; }
      for (const i of next.interpretations) {
        const more = await this.reach(question, { ...choices, [next.mention]: i.id }, allowPartial, seen, asksOn, depth + 1);
        if (both && !more.size) { found.clear(); return found; }
        for (const p of more) found.add(p);
      }
    } catch { /* (a reading that cannot be checked is not offered) */ }
    return found;
  }
  /**
   * 0.2.7: what to do with a question that has more than one reading. A choice that can only be refused is not offered, and two that lead to the same
   * figure are one. A figure is never given for a reading the person did not choose while another reading could not be counted: the one that can is then
   * asked for, said in words. It is taken without asking only (`take`) where the choices are one reading (the same figure), or where taking it gives no
   * figure yet but the next question. With no choice left the question is refused (`dead`).
   */
  private async sift(question: string, list: Clarification[], choices: Record<string, string>, given: Record<string, string>, allowPartial: boolean, fromCheck = false): Promise<{ list: Clarification[]; take?: { mention: string; id: string; dropped: string[] }; dead?: Clarification }> {
    const out: Clarification[] = []; const seen = new Map<string, Set<string>>(); const asksOn = new Set<string>();
    const bare = (label: string): string => label.replace(/; (ask: .*|answer with choices)$/, '');
    for (const c of list) {
      const all: Array<{ i: Clarification['interpretations'][number]; plans: Set<string>; key: string }> = [];
      for (const i of c.interpretations) { const with_ = { ...choices, [c.mention]: i.id }; all.push({ i, plans: await this.reach(question, with_, allowPartial, seen, asksOn), key: choiceKey(with_) }); }
      const noData = all.filter((x) => x.plans.size === 1 && x.plans.has(DATA_ONLY)); const live = all.filter((x) => x.plans.size && !noData.includes(x)); const dead = all.filter((x) => !x.plans.size);
      const holds = (a: Set<string>, b: Set<string>): boolean => [...b].every((p) => a.has(p));
      // the same figures twice are one reading; a definition that is only one branch of another choice is asked for by that choice
      const kept = live.filter((x, k) => !live.some((y, j) => j !== k && holds(y.plans, x.plans) && (y.plans.size > x.plans.size ? c.kind === 'metric' : j < k)));
      // (a definition the data cannot answer is still named, as before 0.2.7: the person learns that it lacks a date or a column)
      if ((!kept.length && !noData.length) || (fromCheck && isScope(c) && dead.length)) return { list: [], dead: c };
      const only = kept.length === 1 && !noData.length ? kept[0]! : undefined;
      if (only && c.kind !== 'dimension' && given[c.mention] === undefined && choices[c.mention] === undefined && (!dead.length || asksOn.has(only.key)))
        return { list: [], take: { mention: c.mention, id: only.i.id, dropped: dead.map((x) => bare(x.i.label)) } };
      const offered = all.filter((x) => kept.includes(x) || noData.includes(x)).map((x) => x.i);
      let ask = c.question;
      if (offered.length === 1 && c.interpretations.length > 1) {
        const q = (await this.wouldRun(question, { ...choices, [c.mention]: offered[0]!.id })).query;
        ask = `${c.question} For this question only one of the readings can be counted. ${q ? this.inWords(q) : ''} Choose it if that is what you mean; otherwise name the column ("with <column> <value>") or ask about one condition at a time.`;
      }
      out.push({ ...c, question: ask, interpretations: offered });
    }
    return { list: out };
  }
  /**
   * 0.2.6: nothing is suggested that does not work. A question offered for a reading is asked of this engine first; one that does not get that reading is
   * taken out and the reading is offered through `choices` only.
   */
  private async verified(question: string, list: Clarification[], choices: Record<string, string>, check: boolean): Promise<Clarification[]> {
    const out: Clarification[] = [];
    for (const c of list) {
      const kept: Clarification['interpretations'] = [];
      for (const i of c.interpretations) {
        let label = i.label; const ask = /; ask: (.+)$/.exec(label); let suggested: string | undefined;
        if (ask) {
          // a suggested question is printed only when it makes the very plan its reading makes
          const chosen = await this.wouldRun(question, { ...choices, [c.mention]: i.id }); const got = await this.wouldRun(ask[1]!);
          if (!got.query || !chosen.query || this.planKey(got.query) !== this.planKey(chosen.query)) label = `${label.slice(0, ask.index)}; answer with choices`;
          else suggested = ask[1]!;
        }
        if (check && c.kind === 'value' && !/; (ask:|answer with choices)/.test(label)) label = `${label}; answer with choices`;
        kept.push({ ...i, label, ...(suggested ? { ask: suggested } : {}) });
      }
      out.push({ ...c, interpretations: kept });
    }
    return out;
  }
  /** 0.2.7: a query said in plain words, for an answer where the engine had to take the one reading it can count */
  private inWords(sq: SemanticQuery): string {
    const ont = this.ontology; const m = ont.metrics[sq.metric]!;
    const plural = ont.entities[m.base]!.synonyms?.find((x) => x.endsWith('s')) ?? humanize(m.base);
    const head = m.where?.length || m.agg !== 'count' ? (m.label ?? humanize(sq.metric)) : plural;
    const one = (f: SemanticFilter): string => {
      if (f.op === 'any') return `either ${(f.value as SemanticFilter[]).map(one).join(' or ')}`;
      if (f.op === 'linked' || f.op === 'unlinked') return `${f.op === 'linked' ? 'there is a' : 'there is no'} ${humanize(ont.joins![f.join!]!.to)}`;
      const d = ont.dimensions[f.dimension]!; const label = dimLabel(ont, f.dimension); const x = d.entity === m.base || label.includes(humanize(d.entity)) ? label : `${humanize(d.entity)} ${label}`;
      if (f.op === 'empty') return `${x} is empty`; if (f.op === 'present') return `${x} is filled in`;
      const flag = this.linker.columnKind(f.dimension)?.kind === 'yesno';
      const vs = (Array.isArray(f.value) ? f.value : [f.value]).map((v) => (flag ? (['1', 'true', 'yes', 'y', 't'].includes(String(v).toLowerCase()) ? 'yes' : 'no') : String(v)));
      const some = vs.length > 1 ? `${vs.slice(0, -1).join(', ')} or ${vs[vs.length - 1]}` : vs[0]!;
      if (f.op === 'neq') return vs.length === 1 ? `${x} is not ${some}` : vs.length === 2 ? `${x} is neither ${vs[0]} nor ${vs[1]}` : `${x} is none of ${vs.join(', ')}`;
      return `${x} ${({ eq: 'is', in: 'is', gt: 'is over', gte: 'is at least', lt: 'is under', lte: 'is at most' })[f.op]} ${some}`;
    };
    const having = sq.exists ? ` with at least one matching ${humanize(ont.metrics[sq.exists.metric]!.base)}` : '';
    const where = [...(sq.filters ?? []), ...(sq.exists?.filters ?? [])].map(one).join(' and ');
    return `Counted as: ${head}${having}${where ? ` whose ${where}` : ''}${sq.time ? ` from ${sq.time.from} to ${sq.time.to}` : ''}${sq.groupBy?.length ? `, by ${sq.groupBy.map((g) => dimLabel(ont, g)).join(' and ')}` : ''}.`;
  }

  /** `allowPartial` (0.2.1, default off): answer even though words of the question were not used (`partial` / `ignored` name them), as 0.2.0 did */
  async ask(question: string, opts: { choices?: Record<string, string>; allowPartial?: boolean } = {}): Promise<Answer> {
    const before = this.guarded.log.length; const cx = { ...(opts.choices ? { choices: opts.choices } : {}), ...(opts.allowPartial ? { allowPartial: true } : {}), kind: 'ask' as const };
    try { await this.init(); } catch (e) { return this.record(question, { ...empty(), status: 'refused', question, reason: 'source_error', summary: `Could not read the data source: ${(e as Error).message}` }, before, cx); }
    this.linker.forget(true);
    const given = opts.choices ?? {}; const choices: Record<string, string> = { ...given };
    /** 0.2.7: the readings taken because only one can be counted */
    const taken: Array<{ mention: string; id: string; dropped: string[] }> = [];
    for (;;) {
      const r = await this.read(question, Object.keys(choices).length ? choices : undefined);
      // (a reading the engine took is not "your choice")
      const interpretation = r.interpretation.map((line) => (taken.some((t) => line.startsWith(`"${t.mention}"`)) ? line.replace(' (your choice)', ' (the only reading that can be counted)') : line));
      const base = { ...empty(), question, interpretation, definitionsUsed: r.definitions };
      const take = (t: { mention: string; id: string; dropped: string[] }): void => { taken.push(t); choices[t.mention] = t.id; };
      if (r.status === 'refused') return this.record(question, { ...base, status: 'refused', reason: r.reason ?? 'refused', summary: `Refused: ${r.interpretation[0] ?? 'this question cannot be run'}` }, before, cx);
      if (r.status === 'ambiguous') {
        const s = await this.sift(question, r.clarifications, choices, given, !!opts.allowPartial);
        if (s.take && taken.length < 4) { take(s.take); continue; }
        if (s.dead) {
          const readings = s.dead.interpretations.map((i) => i.label.replace(/; (ask: .*|answer with choices)$/, '')).join('; ');
          const why = `"${s.dead.mention}" can be read in more than one way (${readings}), and none of these readings can be counted in this question. Name the column ("with <column> <value>"), or ask about one condition at a time`;
          return this.record(question, { ...base, status: 'unanswerable', reason: 'ambiguous_value', missing: [why], droppedWords: [s.dead.mention], partial: true, ignored: [s.dead.mention], summary: `Cannot answer: ${why}. No figure is given.` }, before, cx);
        }
        const asked = await this.verified(question, s.take ? r.clarifications : s.list, choices, false);
        return this.record(question, { ...base, status: 'ambiguous', reason: r.reason ?? 'ambiguous', clarifications: asked, summary: clarificationText(asked) }, before, cx);
      }
      if (r.status === 'unanswerable') return this.record(question, { ...base, status: 'unanswerable', reason: r.reason ?? 'unanswerable', missing: r.missing, ...(r.reason === 'no_metric' && r.ignored.length ? { unmatchedWords: r.ignored } : {}), summary: `Cannot answer: missing ${r.missing.join('; ')}.${r.interpretation[0] ? ' ' + r.interpretation[0] : ''}` }, before, cx);
      // 0.2.1: a figure that answers a different question is worse than none: every word must have been used
      // `allowPartial` is about words that were not used; an operator, a negation or a subject that cannot be honoured never yields a figure
      if (r.ignored.length && (!opts.allowPartial || r.problems?.some((p) => p.kind !== 'value' && p.kind !== 'reading'))) return this.record(question, { ...base, ...droppedAnswer(r) }, before, cx);
      let sq: SemanticQuery; try { sq = await this.planner.plan({ question, resolution: r, ontology: this.ontology, linker: this.linker }); } catch (e) { return this.record(question, { ...base, status: 'refused', reason: 'plan_failed', summary: `Planning failed: ${(e as Error).message}` }, before, cx); }
      // 0.2.6: the second reading of the question. It can only veto: no figure for a plan that does not account for what was asked
      let v: Verdict; try { v = await this.vet(question, sq, Object.keys(choices).length ? choices : undefined, opts.allowPartial ? r.ignored : undefined); }
      catch (e) { return this.record(question, { ...base, status: 'refused', reason: 'internal_mismatch', summary: `The accounting check could not run (${(e as Error).message}). No figure is given.` }, before, cx); }   // (it fails closed)
      if (!v.ok) {
        const answer = vetoAnswer(v);
        if (v.kind === 'ambiguous') {
          const s = await this.sift(question, [v.clarification!], choices, given, !!opts.allowPartial, true);
          if (s.take && taken.length < 4) { take(s.take); continue; }
          if (!s.dead && s.list.length) { const asked = await this.verified(question, s.list, choices, true); return this.record(question, { ...base, ...answer, clarifications: asked, summary: clarificationText(asked) }, before, cx); }
          return this.record(question, { ...base, ...vetoAnswer({ ok: false, kind: 'unknown_value', words: v.words, message: v.message }) }, before, cx);
        }
        return this.record(question, { ...base, ...answer }, before, cx);
      }
      const notes = [...(v.notes ?? [])]; let said = '';
      if (taken.length) {
        said = [this.inWords(sq), ...taken.filter((t) => t.dropped.length).map((t) => `"${t.mention}" could also mean ${t.dropped.join(', or ')}: that reading cannot be counted in this question.`)].join(' ');
        notes.push(said);
      }
      interpretation.push(...notes.filter((n) => !interpretation.includes(n)));
      return this.finish(question, sq, { ...r, interpretation }, before, cx, said);
    }
  }

  /** run a SemanticQuery directly (the data_sql surface) */
  async run(sq: SemanticQuery): Promise<Answer> {
    const before = this.guarded.log.length;
    const issues = validateSemanticQuery(this.ontology, sq); if (issues.length) return this.record(null, { ...empty(), status: 'refused', reason: 'invalid_query', summary: `Invalid semantic query: ${issues.join('; ')}` }, before, { kind: 'query' });
    if (sq.time) sq = { ...sq, time: { ...sq.time, kind: sq.time.kind ?? 'explicit', label: sq.time.label ?? 'explicit range', ...(sq.time.zone || isUtc(this.zone) ? {} : { zone: this.zone }) } };
    try { await this.init(); } catch (e) { return this.record(null, { ...empty(), status: 'refused', reason: 'source_error', summary: `Could not read the data source: ${(e as Error).message}` }, before, { kind: 'query' }); }
    const defs: DefinitionUsed[] = [{ id: sq.metric, kind: 'metric', definition: metricText(this.ontology, sq.metric) }];
    if (sq.exists) defs.push({ id: sq.exists.metric, kind: 'metric', definition: metricText(this.ontology, sq.exists.metric) });
    // only what a filter really names: `any` names what its members name; `linked` / `unlinked` name a join (listed with the joins of the plan)
    const dimensions = (list: SemanticFilter[] = []): string[] => list.flatMap((f) => (f.op === 'any' ? dimensions(f.value as SemanticFilter[]) : f.op === 'linked' || f.op === 'unlinked' ? [] : [f.dimension]));
    for (const id of new Set([...dimensions(sq.filters), ...dimensions(sq.exists?.filters)])) { const d = this.ontology.dimensions[id]!; defs.push({ id, kind: 'dimension', definition: `${d.entity}.${d.column}` }); }
    if (sq.time) defs.push({ id: 'time', kind: 'time', definition: `${sq.time.label}: ${sq.time.from} to ${sq.time.to} inclusive` });
    const dated = [...dimensions(sq.filters), ...dimensions(sq.exists?.filters)].some((id) => this.ontology.dimensions[id]!.type === 'date');
    const r: Resolution = { status: 'resolved', clarifications: [], missing: [], interpretation: dated ? [`conditions on a date column compare calendar days in time zone ${sq.time?.zone ?? this.zone}`] : [], definitions: defs, ignored: [], query: sq };
    return this.finish(null, sq, r, before, { kind: 'query' });
  }

  /**
   * 0.2.5: a row whose stored date cannot be read is in no period and on no day. That is never silent: for every date column the query uses for time, the column
   * is read and the non-empty values that are not a date are counted into a warning.
   */
  private async unreadableDates(sq: SemanticQuery): Promise<string[]> {
    const ont = this.ontology; const used = new Set<string>();
    const conditions = (list: SemanticFilter[] = []): void => { for (const f of list) if (f.op === 'any') conditions(f.value as SemanticFilter[]); else if (!['empty', 'present', 'linked', 'unlinked'].includes(f.op)) used.add(f.dimension); };
    for (const q of [{ metric: sq.metric, filters: sq.filters }, ...(sq.exists ? [sq.exists] : [])]) { conditions(q.filters); conditions((ont.metrics[q.metric]!.where ?? []) as SemanticFilter[]); }
    const m = ont.metrics[sq.metric]!; if (sq.time) used.add(sq.time.dimension && m.timeCandidates?.includes(sq.time.dimension) ? sq.time.dimension : m.time!);
    const notes: string[] = [];
    for (const id of used) {
      const d = ont.dimensions[id]; if (d?.type !== 'date') continue;
      const table = ont.entities[d.entity]!.table; const cap = maxRows(ont); const ctl = new AbortController(); let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        const late = new Promise<never>((_, rej) => { timer = setTimeout(() => { ctl.abort(); rej(new Error(`no answer within ${timeoutMs(ont)} ms`)); }, timeoutMs(ont)); });
        const rows = await Promise.race([this.guarded.fetch(table, { columns: [d.column], limit: cap + 1, signal: ctl.signal }), late]);
        const bad = rows.slice(0, cap).filter((r) => { const v = r[d.column]; return v !== null && v !== undefined && v !== '' && storedDay(v, 'UTC', d.format === 'epoch_ms') === undefined; }).length;
        if (bad) notes.push(`UNREADABLE DATES: ${bad} row(s) of ${table}.${d.column} hold a value that is not a readable date (${d.format === 'epoch_ms' ? 'a number of milliseconds' : 'YYYY-MM-DD, or an ISO 8601 date-time'}); no period and no day matches them (a "not on that day" condition counts them).`);
        if (rows.length > cap) notes.push(`Only the first ${cap} rows of ${table}.${d.column} were checked for unreadable dates.`);
      } catch (e) { notes.push(`${table}.${d.column} could not be checked for unreadable dates (${(e as Error).message}); rows with one are in no period and on no day.`); }
      finally { clearTimeout(timer); }
    }
    return notes;
  }

  private async finish(question: string | null, sq: SemanticQuery, r: Resolution, before: number, cx: { choices?: Record<string, string>; allowPartial?: boolean; kind?: 'ask' | 'query' } = {}, said = ''): Promise<Answer> {
    const ont = this.ontology; const m = ont.metrics[sq.metric]!;
    const base: Answer = { ...empty(), status: 'ok', ...(question ? { question } : {}), interpretation: r.interpretation, definitionsUsed: [...r.definitions], semanticQuery: sq, summary: '' };
    try {
      const plan = await compile(ont, sq, this.guarded, this.linker, [], this.zone); base.explain = plan.explain;
      const unrevJoins: string[] = [];
      for (const s of allSteps(plan)) if (s.kind === 'join' && !base.definitionsUsed.some((d) => d.kind === 'join' && d.id === s.join)) {
        const j = ont.joins![s.join]!; const keys = j.on.map((x) => `${x.left}=${x.right}`).join(',');
        base.definitionsUsed.push({ id: s.join, kind: 'join', definition: `${j.from} -> ${j.to} on ${keys}${j.asof ? ` as-of ${j.asof.right}` : ''}${j.unreviewed ? ' (PROPOSED by the draft, UNREVIEWED)' : ''}` });
        if (j.unreviewed) unrevJoins.push(`${j.from} -> ${j.to} on ${keys}`);
      }
      const bad = validatePlan(ont, plan); if (bad.length) return this.record(question, { ...base, status: 'refused', reason: 'plan_rejected', summary: `Plan rejected: ${bad.join('; ')}` }, before, cx);
      const res = await execute(ont, plan, this.guarded, this.linker); base.warnings = [...res.warnings, ...this.linker.problems];
      this.guarded.purpose = 'values'; try { base.warnings.push(...(await this.unreadableDates(sq))); } finally { this.guarded.purpose = 'answer'; }
      // a count of 0 for a thing NAMED by its code, that is there but outside the definition's own conditions, would read as "there is none"
      if (r.codes?.length && m.where?.length && !sq.groupBy?.length && m.agg === 'count' && !res.groups[0]?.value) {
        const open: Ontology = { ...ont, metrics: { ...ont.metrics, [sq.metric]: { ...m, where: [] } } };
        const found = await execute(open, await compile(open, sq, this.guarded, this.linker, [], this.zone), this.guarded, this.linker);
        if (found.groups[0]?.value) {
          const why = `${found.groups[0].value} row(s) match, but all are left out by the conditions of "${m.label ?? sq.metric}" (${metricText(ont, sq.metric)}); ask with a definition that includes them`;
          return this.record(question, { ...base, status: 'unanswerable', reason: 'outside_definition', missing: [why], summary: `Cannot answer: ${why}.` }, before, cx);
        }
      }
      if (unrevJoins.length) { base.unreviewedJoins = unrevJoins; base.warnings.unshift(`UNREVIEWED JOIN: this answer uses ${unrevJoins.length === 1 ? 'a join' : 'joins'} the draft proposed from a shared column and nobody has confirmed (${unrevJoins.join('; ')}). If the key repeats in the joined table the figure can count rows more than once. Check it in the draft and delete the "unreviewed": true line from the join once it is right.`); }
      const gdims = sq.groupBy ?? []; const unit = m.unit;
      let groups = res.groups; const ord = sq.orderBy ?? (gdims.length ? 'value_desc' : undefined);
      if (ord === 'value_desc') groups = [...groups].sort((a, b) => (b.value ?? -Infinity) - (a.value ?? -Infinity)); else if (ord === 'value_asc') groups = [...groups].sort((a, b) => (a.value ?? Infinity) - (b.value ?? Infinity)); else if (ord === 'group') groups = [...groups].sort((a, b) => JSON.stringify(a.key).localeCompare(JSON.stringify(b.key)));
      if (sq.limit) groups = groups.slice(0, sq.limit);
      base.columns = [...gdims.map((d) => ({ name: d, ...(ont.dimensions[d]!.unit ? { unit: ont.dimensions[d]!.unit! } : {}) })), { name: sq.metric, ...(unit ? { unit } : {}) }];
      for (const c of base.columns) if (c.unit) base.units[c.name] = c.unit;
      base.rows = groups.map((g): Row => { const o: Row = {}; gdims.forEach((d, i) => { o[d] = g.key[i]; }); o[sq.metric] = g.value; return o; });
      if (sq.time) base.interpretedTime = { from: sq.time.from, to: sq.time.to, kind: sq.time.kind, label: sq.time.label, ...(sq.time.zone ? { zone: sq.time.zone } : {}) };
      const sayFilter = (f: SemanticFilter): string => {
        if (f.op === 'any') return `(${(f.value as SemanticFilter[]).map(sayFilter).join(' or ')})`;
        if (f.op === 'linked' || f.op === 'unlinked') { const to = ont.joins![f.join!]!.to; return f.op === 'linked' ? `it has a ${to}` : `it has no ${to}`; }
        return f.op === 'empty' ? `${f.dimension} is empty` : f.op === 'present' ? `${f.dimension} is not empty` : `${f.dimension} ${({ eq: '=', in: 'in', gt: '>', gte: '>=', lt: '<', lte: '<=', neq: '!=' })[f.op]} ${JSON.stringify(f.value)}`;
      };
      const having = sq.exists ? [`at least one ${ont.metrics[sq.exists.metric]!.base} matches: ${[...(sq.exists.filters ?? []).map(sayFilter), metricText(ont, sq.exists.metric)].join(', ')}`] : [];
      const label = m.label ?? sq.metric.replace(/_/g, ' '); const flt = [...(sq.filters ?? []).map(sayFilter), ...having].join(', ');
      const scope = `${flt ? ` where ${flt}` : ''}${sq.time ? ` during ${sq.time.from}..${sq.time.to} (${sq.time.kind})` : ''}`;
      base.summary = gdims.length ? `${label}${scope}, by ${gdims.join(', ')}: ${base.rows.length} group(s)${base.rows[0] ? `; highest ${gdims.map((d) => String(base.rows[0]![d])).join(' / ')} = ${formatValue(groups[0]!.value, unit)}` : ''}.` : `${label}${scope} = ${formatValue(groups[0]?.value ?? null, unit)} (from ${res.rowsJoined} row(s)).`;
      if (said) base.summary += ` ${said}`;
      if (r.ignored.length) { base.partial = true; base.ignored = [...r.ignored]; base.warnings = [`PARTIAL: these words of the question were not used by any definition: ${r.ignored.join(', ')}. The figure answers the question without them; rephrase, or check the interpretation.`, ...base.warnings]; }
      return this.record(question, base, before, { ...cx, sources: sourcesOfPlan(ont, plan, sq, this.fallbackTrust) });
    } catch (e) {
      if (e instanceof PlanRefusal) return this.record(question, { ...base, status: e.status, reason: e.reason, missing: e.missing, summary: e.status === 'unanswerable' ? `Cannot answer: missing ${e.missing.join(', ')}. ${e.message}` : `Refused: ${e.message}` }, before, cx);
      return this.record(question, { ...base, status: 'refused', reason: 'source_error', summary: `The data source failed: ${(e as Error).message}` }, before, cx);
    }
  }

  /** what this ontology offers, and which metrics are answerable on THIS source */
  async describe(): Promise<Record<string, unknown>> {
    const ont = this.ontology; const metrics: Array<Record<string, unknown>> = [];
    for (const [id, m] of Object.entries(ont.metrics)) {
      let answerable = true; let missing: string[] = [];
      try { await compile(ont, { metric: id }, this.guarded, this.linker); } catch (e) { if (e instanceof PlanRefusal && e.status === 'unanswerable') { answerable = false; missing = e.missing; } else if (!(e instanceof PlanRefusal)) { answerable = false; missing = [(e as Error).message]; } }
      metrics.push({ id, definition: metricText(ont, id), synonyms: m.synonyms, unit: m.unit ?? null, timeDimension: m.time ?? null, trust: trustOf(ont, 'metric', id, this.fallbackTrust), ...(m.certifiedBy ? { certifiedBy: m.certifiedBy } : {}), ...(m.certifiedAt ? { certifiedAt: m.certifiedAt } : {}), answerable, ...(missing.length ? { missing } : {}) });
    }
    return {
      name: ont.name, description: ont.description ?? null, source: this.o.source.kind, ontologyRevision: this.revision, ontologyHash: this.hash,
      ...(this.o.unreviewed || this.o.notices?.length ? { ...(this.o.unreviewed ? { sourceName: this.o.unreviewed.source, unreviewed: true } : {}), warnings: [...(this.o.unreviewed ? [unreviewedWarning(this.o.unreviewed.source)] : []), ...(this.o.notices ?? [])] } : {}),
      entities: Object.entries(ont.entities).map(([id, e]) => ({ id, table: e.table, primaryKey: e.primaryKey, description: e.description ?? null, trust: trustOf(ont, 'entity', id, this.fallbackTrust) })),
      dimensions: Object.entries(ont.dimensions).map(([id, d]) => ({ id, type: d.type, unit: d.unit ?? null, synonyms: d.synonyms ?? [], values: d.values ? Object.keys(d.values.canonical ?? {}) : undefined, trust: trustOf(ont, 'dimension', id, this.fallbackTrust) })),
      joins: Object.entries(ont.joins ?? {}).map(([id, j]) => ({ id, from: j.from, to: j.to, trust: trustOf(ont, 'join', id, this.fallbackTrust) })),
      metrics, time: ont.time ?? {}, governance: { excludedTables: ont.governance?.excludeTables ?? [], excludedColumns: ont.governance?.excludeColumns ?? [], maxRows: ont.governance?.maxRows ?? null, timeoutMs: ont.governance?.timeoutMs ?? null },
    };
  }
}
export type { Clarification };
