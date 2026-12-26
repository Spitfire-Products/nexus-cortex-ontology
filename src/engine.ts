// SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Spitfire-Commercial
// Copyright (c) 2025-2026 Spitfire Products. See LICENSE and LICENSE-COMMERCIAL.md.
/** The query path: resolve -> plan -> compile+validate -> execute -> answer. Every step is code except the optional ModelPlanner call. */
import type { Answer, AnswerSources, Clarification, DataSource, DefinitionUsed, Ontology, QuestionWords, Rewording, Row, SemanticFilter, SemanticQuery, Trust } from './types.js';
import { GuardedSource } from './source.js';
import { Linker, asTyped } from './linker.js';
import { MUST_ASK, checkRefusal, onlyReading, resolve, type Resolution } from './resolver.js';
import { causeWords, howTo, knownList, notACount, rewordings } from './refusal.js';
import { conditionAfterColumn, identityColumns, numberColumns, orderColumns, parseOrdering, type OrderAsk } from './ordering.js';
import { account, kindsNeeded, type Verdict } from './accounting.js';
import { readSymbols, type SymbolReading } from './symbols.js';
import { PREFIXED, dateColumnsWith, identifierKind, numberWords, type NumberWord, pointsElsewhere, nounsOf, parseCell, parseNeed, AUTHORSHIP, parseNotSince, parseTop, verbCounts, verbDate, type CellAsk, type NeedAsk, type NotSinceAsk, type TopAsk } from './asks.js';
import { RulePlanner, validateSemanticQuery, type Planner } from './planner.js';
import { PlanRefusal, allSteps, compile, validatePlan } from './compiler.js';
import { defaultZone, isUtc, isZone, parseTime, periodWords, storedDay, wallClock } from './time.js';
import { isExcluded } from './ontology.js';
import { execute } from './executor.js';
import { metricText } from './ontology.js';
import { NEGATORS, codeKey, dimLabel, dimWords, findCodes, humanize, negationsIn, tokOffsets, verbRoot } from './language.js';
import { cell, normKey, ownEntry, preprocess, renderSelect, stem, stripInvisible, toMs, tokenize, unreviewedWarning } from './util.js';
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
  /** 0.2.8: `false` = a refusal carries no `try` (no rewording is checked, no extra statement); 0.2.9: nor are a date choice's reworded questions checked (they are not offered) */ try?: boolean;
  /** 0.2.8: the time all checks of one refusal's rewordings may take, in milliseconds (default 250). What was not checked in it is not suggested */ tryBudgetMs?: number;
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

/** how one question is being answered */
interface Context { choices?: Record<string, string>; allowPartial?: boolean; kind?: 'ask' | 'query';
  /** 0.2.10: symbols of the question were written in words: the question as asked, the text that was read, what was written */ symbols?: { asked: string; text: string; read: SymbolReading['read'] };
  /** 0.2.12: how words of the question were read ("no." as number): said first in `interpretation` */ notes?: string[];
  /** 0.2.12: a reading made to check something else: not written to the audit */ silent?: boolean }
/** 0.2.12: a question or a choice's `ask` without its closing marks, for comparing */
const plain = (x: string): string => x.toLowerCase().replace(/\s+/g, ' ').replace(/[\s?.!]+$/u, '').trim();
const cleanLabel = (label: string): string => label.replace(/; (ask: .*|answer with choices)$/s, '').replace(/\s+/g, ' ').trim();
/** 0.2.12: where the `ask` of a choice has no wording of its own: the question, then which reading of which words. Accepted only where that reading is offered for that question */
const READING = /, reading "/iu;
function readingOf(c: Clarification, i: Clarification['interpretations'][number]): string {
  const label = cleanLabel(i.label); const twice = c.interpretations.filter((x) => cleanLabel(x.label) === label).length > 1;
  return `${c.mention.replace(/\s+/g, ' ')}" as ${label}${twice ? ` [${i.id}]` : ''}`;
}
const withReading = (question: string, c: Clarification, i: Clarification['interpretations'][number]): string => `${question.replace(/[\s?.!]+$/u, '')}, reading "${readingOf(c, i)}`;
/** 0.2.10: what is wrong with a `choices` value given by a caller (a page can send anything); undefined = nothing */
function badChoices(choices: unknown): string | undefined {
  if (choices === undefined || choices === null) return undefined;
  const form = 'give the id of one reading, for example {"time": "<dimension id>"}';
  if (typeof choices !== 'object' || Array.isArray(choices)) return `\`choices\` is not an object of strings: ${form}`;
  const bad = Object.entries(choices).find(([, v]) => typeof v !== 'string');
  return bad ? `the value of the choice "${bad[0]}" is not a string: ${form}` : undefined;
}
/** 0.2.9: the sentence of a refusal for a failure of the engine itself */
export const INTERNAL_ERROR = 'the engine failed on this question; no figure is given';
/** 0.2.8: a question for what something says, not for a figure */
const notACountAnswer = (words: string[]): Pick<Answer, 'status' | 'reason' | 'missing' | 'summary'> => {
  const list = words.map((w) => `"${w}"`).join(', ');
  return { status: 'unanswerable', reason: 'not_a_count', missing: [`a question for a figure: no definition holds ${list}`], summary: `This asks for content, not for a count: no definition holds ${list}. No figure is given. A text search can look for it.` };
};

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

/** 0.2.8: the long lists of what can be asked: kept in `interpretation` (and `known`), no longer part of `summary` */
const isList = (line: string): boolean => line.startsWith('Definitions on ') || line.startsWith('Known metrics: ');

/** the answer of a question with words nothing used: no figure, the words, and what is closest to them */
function droppedAnswer(r: Resolution): Pick<Answer, 'status' | 'reason' | 'missing' | 'droppedWords' | 'partial' | 'ignored' | 'summary'> {
  const problems = r.problems ?? []; const has = (k: string): boolean => problems.some((p) => p.kind === k);
  const reason = has('value') ? 'unknown_value' : has('reading') ? 'ambiguous_value' : has('operator') || has('or') ? 'operator_not_supported' : has('negation') ? 'negation_not_supported' : has('subject') ? 'subject_not_supported' : 'dropped_words';
  const missing = problems.length ? problems.map((p) => p.message) : [`a definition for ${r.ignored.map((w) => `"${w}"`).join(', ')}`];
  const summary = `Cannot answer: ${problems.length ? problems.map((p) => p.message).join('; ') : `no definition for ${r.ignored.map((w) => `"${w}"`).join(', ')}`}. Not used: ${r.ignored.join(', ')}. No figure is given, because it would answer a different question.${r.suggestions?.filter((x) => !isList(x)).map((x) => ' ' + x).join('') ?? ''}`;
  return { status: 'unanswerable', reason, missing, droppedWords: [...r.ignored], partial: true, ignored: [...r.ignored], summary };
}

/** 0.2.11: one column's reading of a top place */
interface TopReading { dead: boolean; make: () => Answer | Promise<Answer> }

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
  /** 0.2.10: answers to a question with symbols: no rewording is offered (one that drops a symbol can ask the opposite) */
  private readonly noRewording = new WeakSet<Answer>();
  /** pin `now` (golden cases carry their own clock); undefined restores the configured one */
  setNow(d: Date | undefined): void { this.nowOverride = d; }
  private now(): Date { if (this.nowOverride) return this.nowOverride; const n = this.o.now; return typeof n === 'function' ? n() : n ?? new Date(); }
  /** re-sample value spellings on the next question */
  refresh(): void { this.ready = undefined; this.linker.forget(); }
  private init(): Promise<void> {
    this.ready ??= this.guarded.sampling(() => this.linker.build(this.guarded));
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
  private record(question: string | null, a: Answer, ctx: Context & { sources?: AnswerSources } = {}): Answer {
    if (ctx.notes?.length) a.interpretation = [...new Set([...ctx.notes, ...a.interpretation])];
    if (ctx.symbols) {
      const { asked, text, read } = ctx.symbols; if (read.length) this.noRewording.add(a);
      question = asked; a.question = asked;
      a.interpretation = [...new Set([...read.map((x) => `"${x.symbol}" -> read as "${x.as}"`), ...a.interpretation])];
      if (read.length && a.status !== 'ok') { const w = a.words ?? causeWords(text, a, this.ontology, this.linker, this.wall()); a.words = a.status === 'ambiguous' ? w : { ...w, unsupported: [...new Set([...w.unsupported, ...read.map((x) => x.symbol)])] }; }
    }
    if (this.o.unreviewed) { const w = unreviewedWarning(this.o.unreviewed.source); a.warnings = [w, ...a.warnings.filter((x) => x !== w)]; a.unreviewed = true; }
    const extra = [...(this.o.notices ?? []), ...(ctx.silent ? [] : this.pendingOnce.splice(0))]; if (extra.length) a.warnings = [...a.warnings, ...extra.filter((x) => !a.warnings.includes(x))];
    // 0.2.0: trust per definition, the citation, the lowest level
    for (const d of a.definitionsUsed) { const t = this.trustOfUsed(d); if (t) d.trust = t; else if (d.kind === 'time' && a.semanticQuery?.metric) { const td = a.semanticQuery.time?.dimension ?? this.ontology.metrics[a.semanticQuery.metric]?.time; if (td && this.ontology.dimensions[td]) d.trust = trustOf(this.ontology, 'dimension', td, this.fallbackTrust); } }
    const log = this.guarded.own() ?? [];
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
    if (ctx.silent) return a;
    this.audit.push(e);
    if (this.o.auditFile) { try { appendJsonl(this.o.auditFile, e); } catch { /* audit is best effort */ } }
    return a;
  }

  /** one reading of the question by the resolver, asking the source for what it needs first */
  private async read(question: string, choices?: Record<string, string>, stop?: () => boolean): Promise<Resolution> {
    const once = (): Resolution => resolve(question, this.ontology, this.linker, { now: this.now(), zone: this.zone, defaultTrust: this.fallbackTrust, ...(choices ? { choices } : {}) });
    // 0.2.2: "with X" / "no X" depend on what the column holds: ask the source for the columns the question named (once each), then read the question again
    let r = once(); for (let i = 0; i < 3 && (r.need?.length || r.probe?.length) && !stop?.(); i++) {
      if (r.need?.length) await this.linker.classify(this.guarded, r.need, stop);
      const words = r.probe; if (words?.length) await this.guarded.sampling(() => this.linker.probe(this.guarded, words, stop));
      r = once();
    }
    return r;
  }
  /** 0.2.6: the accounting check (`accounting.ts`): it can only veto the plan */
  private async vet(question: string, sq: SemanticQuery, choices?: Record<string, string>, excused?: string[], stop?: () => boolean): Promise<Verdict> {
    const need = kindsNeeded(question, this.ontology, this.linker); if (need.length) await this.linker.classify(this.guarded, need, stop);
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
      if (ownEntry(choices, next.mention) !== undefined) return found;   // (asked again for what was just answered)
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
      if (only && c.kind !== 'dimension' && !MUST_ASK.has(c) && ownEntry(given, c.mention) === undefined && ownEntry(choices, c.mention) === undefined && (!dead.length || asksOn.has(only.key)))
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
  private async verified(question: string, list: Clarification[], choices: Record<string, string>, check: boolean, /** 0.2.9: false (`try: false`) = a date choice is offered without its reworded question, which is then not checked */ wordings: boolean): Promise<Clarification[]> {
    const out: Clarification[] = [];
    for (const c of list) {
      const kept: Clarification['interpretations'] = [];
      for (const i of c.interpretations) {
        let label = i.label; const ask = /; ask: (.+)$/.exec(label); let suggested: string | undefined;
        if (ask && !wordings && c.kind === 'dimension' && c.mention === 'time') label = label.slice(0, ask.index);
        else if (ask) {
          // a suggested question is printed only when it makes the very plan its reading makes
          const chosen = await this.wouldRun(question, { ...choices, [c.mention]: i.id }); const got = await this.wouldRun(ask[1]!);
          if (!got.query || !chosen.query || this.planKey(got.query) !== this.planKey(chosen.query)) label = `${label.slice(0, ask.index)}; answer with choices`;
          else suggested = ask[1]!;
        }
        if (check && c.kind === 'value' && !/; (ask:|answer with choices)/.test(label)) label = `${label}; answer with choices`;
        // 0.2.12: "not" can take the chosen definition OUT of another count: the label then says what is counted, not the definition's name
        if (c.kind === 'metric' && negationsIn(question.toLowerCase(), tokOffsets(question.toLowerCase())).size) {
          const q = (await this.wouldRun(question, { ...choices, [c.mention]: i.id })).query;
          if (q && (q.metric !== i.id || q.filters?.some((f) => f.op === 'neq'))) label = `${this.inWords(q).replace(/^Counted as: /, '').replace(/\.$/, '')}${/; (ask: .*|answer with choices)$/s.exec(label)?.[0] ?? ''}`;
        }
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

  /**
   * `allowPartial` (0.2.1, default off): answer even though words of the question were not used (`partial` / `ignored` name them), as 0.2.0 did.
   * `try` / `tryBudgetMs` (0.2.8): the rewordings of a refusal, see `EngineOptions`.
   */
  async ask(question: string, opts: { choices?: Record<string, string>; allowPartial?: boolean; try?: boolean; tryBudgetMs?: number } = {}): Promise<Answer> {
    // 0.2.9: a caller (a page's request handler) is never thrown at
    try { return await this.asked(question, opts); } catch (e) { return this.failed(e, question, 'ask'); }
  }
  /** 0.2.9: an unexpected exception as an answer: `refused`, reason `internal_error`, no figure; the error's message is in `warnings` */
  private failed(e: unknown, question: string | null, kind: 'ask' | 'query'): Answer {
    let message = 'unknown error'; try { message = String((e as Error)?.message ?? e); } catch { /* (a thrown value that cannot be said) */ }
    const a = (): Answer => ({ ...empty(), status: 'refused', reason: 'internal_error', ...(typeof question === 'string' ? { question } : {}), summary: INTERNAL_ERROR, warnings: [message] });
    // (written to the audit like any refusal; where writing it is what fails, the bare answer)
    try { return this.record(typeof question === 'string' ? question : null, a(), { kind }); } catch { return a(); }
  }
  private async asked(question: string, opts: { choices?: Record<string, string>; allowPartial?: boolean; try?: boolean; tryBudgetMs?: number }): Promise<Answer> {
    // 0.2.10: a choice that is no string is the caller's mistake, named, not a failure of the engine
    const wrong = badChoices(opts.choices);
    if (wrong) return this.record(question, { ...empty(), question, status: 'refused', reason: 'invalid_choice', missing: [wrong], words: { unknown: [], unsupported: [], ambiguous: [] }, summary: `Refused: ${wrong}. No figure is given.` }, { kind: 'ask' });
    // 0.2.12: an `ask` of a choice: the question it came from, with that choice
    const chosen = READING.test(question) ? await this.guarded.scoped([], () => this.readingAsked(question, opts.choices ?? {}).catch(() => undefined), 'check') : undefined;
    // (caught inside the scope: the audit line of a failure holds the statements the call had made)
    const a = await this.guarded.scoped([], () => (chosen ? this.answer(chosen.question, { ...opts, choices: chosen.choices }, { typed: question }) : this.answer(question, opts)).catch((e) => this.failed(e, question, 'ask')));
    if (a.reason !== 'internal_error' && a.reason !== 'source_error') await this.guarded.scoped([], () => this.offered(a, question, chosen ? {} : opts.choices ?? {}, opts).catch(() => undefined), 'check');
    // 0.2.8: a refusal as fields. Nothing below changes the status or gives a figure
    if (a.status === 'ok' || a.reason === 'source_error' || a.reason === 'internal_error') return a;
    // (0.2.11) every reader gets the question without its invisible characters; (0.2.12) and, of a choice's `ask`, without the reading it names
    question = stripInvisible(chosen?.question ?? question);
    a.words ??= causeWords(question, a, this.ontology, this.linker, this.wall());
    if (a.status === 'ambiguous' || a.reason === 'not_a_count' || a.reason === 'write_or_ddl') return a;
    if (a.status === 'unanswerable') a.known = knownList(a, this.ontology);
    if (!this.noRewording.has(a) && a.reason !== 'symbol_not_read' && (opts.try ?? this.o.try ?? true)) { const tried = await this.checked(question, a.words, opts.tryBudgetMs ?? this.o.tryBudgetMs ?? 250); if (tried.length) a.try = tried; }
    return a;
  }
  private wall(): Date { return wallClock(this.now(), this.zone); }
  /**
   * 0.2.8: the rewordings the engine would answer. At most three candidates are checked, within `budget` ms in all: once it is spent no further statement is made,
   * and what was not checked is left out (nothing is said about it).
   */
  private async checked(question: string, words: QuestionWords, budget: number): Promise<Rewording[]> {
    const out: Rewording[] = []; const seen = new Set<string>(); const end = Date.now() + budget; const spent = (): boolean => Date.now() >= end;
    for (const c of rewordings(question, words, this.ontology, this.linker).slice(0, 3)) {
      if (spent()) break;
      const key = await this.guarded.scoped([], () => this.wouldAnswer(c.question, spent), 'check');
      if (key !== undefined && !seen.has(key)) { seen.add(key); out.push({ question: c.question, leftOut: c.leftOut, differentQuestion: true }); }
    }
    return out;
  }
  /**
   * 0.2.8: the plan of a question that `ask` would answer, proven without reading its rows: read, vetted, planned, and every table of the plan counted and within
   * the row cap. Undefined = would not be answered, OR could not be proven (an ordering, a record code against a definition with conditions, a larger table,
   * the time spent): such a question is not suggested.
   */
  private async wouldAnswer(question: string, spent: () => boolean): Promise<string | undefined> {
    const ont = this.ontology;
    try {
      if (this.numberWordsIn(question).length) return undefined;   // (0.2.12: a number word is not offered again)
      const sym = readSymbols(question, ont, this.linker); if (sym.unread.length) return undefined; question = sym.question;
      if (parseOrdering(question, ont) || howTo(question, ont, this.wall())) return undefined;
      const r = await this.read(question, undefined, spent);
      if (spent() || r.status !== 'resolved' || !r.query || r.ignored.length || r.need?.length || r.probe?.length) return undefined;
      if (r.codes?.length && ont.metrics[r.query.metric]!.where?.length) return undefined;
      if (!(await this.vet(question, r.query, undefined, undefined, spent)).ok || spent()) return undefined;
      if (await this.otherRecord(question, r.query)) return undefined;   // (0.2.12: nor one that would be refused for the record it names)
      const plan = await compile(ont, r.query, this.guarded, this.linker, [], this.zone, undefined, true);
      if (validatePlan(ont, plan).length) return undefined;
      for (const step of allSteps(plan)) if (step.kind === 'fetch') { if (spent() || (await this.guarded.rowsUpTo(step.table, maxRows(ont))) > maxRows(ont)) return undefined; }
      return this.planKey(r.query);
    } catch { return undefined; }   // (a suggestion that cannot be checked is not made)
  }
  /** 0.2.12: a reading made only to see what a question offers: nothing is written to the audit */
  private peek(question: string, choices: Record<string, string>, allowPartial?: boolean): Promise<Answer> {
    return this.answer(question, { choices, try: false, ...(allowPartial ? { allowPartial: true } : {}) }, { silent: true });
  }
  /** 0.2.12: "<question>, reading "<words>" as <label>": the question and the choice, only where that very reading is offered for it. Else undefined (an ordinary question) */
  private async readingAsked(asked: string, given: Record<string, string>): Promise<{ question: string; choices: Record<string, string> } | undefined> {
    const [question, ...parts] = asked.split(READING); const choices: Record<string, string> = { ...given };
    for (const part of parts) {
      const a = await this.peek(question!, choices); let found: { mention: string; id: string } | undefined;
      for (const c of a.status === 'ambiguous' ? a.clarifications ?? [] : []) { const i = c.interpretations.find((x) => plain(readingOf(c, x)) === plain(part)); if (i) { found = { mention: c.mention, id: i.id }; break; } }
      if (!found) return undefined;
      choices[found.mention] = found.id;
    }
    return { question: question!, choices };
  }
  /**
   * 0.2.12: every choice offered carries an `ask` (the wording the engine checked, else the question with the reading named), and a given choice that was never
   * offered and changes nothing is reported. The answer is otherwise as it is
   */
  private async offered(a: Answer, question: string, given: Record<string, string>, opts: { allowPartial?: boolean }): Promise<void> {
    const keys = Object.keys(given); const taken: Record<string, string> = {}; let base = question;
    // the given choices as far as they are offered, one question after the other
    for (let n = 0; keys.length && n < keys.length; n++) {
      const x = await this.peek(question, taken, opts.allowPartial); let more = false;
      for (const c of x.status === 'ambiguous' ? x.clarifications ?? [] : []) {
        const i = ownEntry(taken, c.mention) === undefined ? c.interpretations.find((y) => y.id === ownEntry(given, c.mention)) : undefined;
        if (i) { taken[c.mention] = i.id; base = withReading(base, c, i); more = true; break; }
      }
      if (!more) break;
    }
    if (a.status === 'ambiguous' && a.clarifications?.length) a.clarifications = a.clarifications.map((c) => ({ ...c, interpretations: c.interpretations.map((i) => (i.ask && plain(i.ask) !== plain(question) ? i : { ...i, ask: withReading(base, c, i) })) }));
    const said = (x: Answer): string => JSON.stringify([x.status, x.reason ?? '', x.columns, x.rows, x.summary, x.clarifications?.map((c) => c.interpretations.map((i) => i.id)) ?? []]);
    const unused: string[] = [];
    for (const k of keys.filter((k) => ownEntry(taken, k) === undefined)) {
      const rest = Object.fromEntries(Object.entries(given).filter(([x]) => x !== k));
      if (said(await this.peek(question, rest, opts.allowPartial)) === said(a)) unused.push(`The choice "${k}=${given[k]}" was not applied: this question offered no such choice. The answer is the one without it.`);
    }
    if (unused.length) a.choicesNotApplied = unused;
  }
  private async answer(question: string, opts: { choices?: Record<string, string>; allowPartial?: boolean; try?: boolean }, internal: { typed?: string; silent?: boolean } = {}): Promise<Answer> {
    const cx: Context = { ...(opts.choices ? { choices: opts.choices } : {}), ...(opts.allowPartial ? { allowPartial: true } : {}), ...(internal.silent ? { silent: true } : {}), kind: 'ask' as const };
    try { await this.init(); } catch (e) { return this.record(question, { ...empty(), status: 'refused', question, reason: 'source_error', summary: `Could not read the data source: ${(e as Error).message}` }, cx); }
    this.linker.forget(true);
    // 0.2.11: the zero-width characters are invisible and are taken out, wherever they stand; the answer keeps the question as it was asked
    const typed = internal.typed ?? question; question = stripInvisible(question);
    if (typed !== question) cx.symbols = { asked: typed, text: question, read: [] };
    // 0.2.12: "no.", "nr." and "#" that mean number are taken out, or both readings are asked
    if (!checkRefusal(question, this.ontology)) {
      const numbered = await this.numbered(question, opts.choices ?? {}, cx);
      if (numbered.answer) return numbered.answer;
      if (numbered.question !== question) { question = numbered.question; cx.symbols = { asked: typed, text: question, read: [] }; }
    }
    // 0.2.10: every symbol is read with its meaning, or the question is refused and the symbol named
    const sym = checkRefusal(question, this.ontology) ? undefined : readSymbols(question, this.ontology, this.linker);
    if (sym && !sym.unread.length && sym.question !== question) { cx.symbols = { asked: typed, text: sym.question, read: sym.read }; question = sym.question; }
    // 0.2.9: "how do I …" asks how something is done. Decided before anything is read: a word of it that is also a stored value gives no figure
    const opening = checkRefusal(question, this.ontology) ? undefined : howTo(question, this.ontology, this.wall());
    if (opening) {
      const unknown = notACount(question, this.ontology, this.linker, this.wall());
      return this.record(question, { ...empty(), question, ...(unknown ? { ...notACountAnswer(unknown), unmatchedWords: unknown } : {
        status: 'unanswerable' as const, reason: 'not_a_count', missing: ['a question for a figure'], words: { unknown: [], unsupported: opening, ambiguous: [] },
        summary: 'This asks how something is done, not for a count. No figure is given. A text search can look for it.' }) }, cx);
    }
    if (sym?.unread.length) {
      const content = notACount(question, this.ontology, this.linker, this.wall());
      if (content) return this.record(question, { ...empty(), question, ...notACountAnswer(content), unmatchedWords: content }, cx);
      const missing = sym.why ?? [];
      return this.record(question, { ...empty(), question, status: 'unanswerable', reason: 'symbol_not_read', missing, droppedWords: [...sym.unread], partial: true, ignored: [...sym.unread],
        words: { unknown: [], unsupported: [...sym.unread], ambiguous: [] }, summary: `Cannot answer: ${missing.join('; ')}. No figure is given, because it would answer a different question.` }, cx);
    }
    const ordered = await this.ordering(question, opts.choices ?? {}, cx);
    if (ordered) return ordered;
    const formed = await this.formed(question, opts.choices ?? {}, cx);
    if (formed) return formed;
    const given = opts.choices ?? {}; const choices: Record<string, string> = { ...given };
    /** 0.2.7: the readings taken because only one can be counted */
    const taken: Array<{ mention: string; id: string; dropped: string[] }> = [];
    for (;;) {
      const r = await this.read(question, Object.keys(choices).length ? choices : undefined);
      // (a reading the engine took is not "your choice")
      const interpretation = r.interpretation.map((line) => (taken.some((t) => line.startsWith(`"${t.mention}"`)) ? line.replace(' (your choice)', ' (the only reading that can be counted)') : line));
      const base = { ...empty(), question, interpretation, definitionsUsed: r.definitions };
      const take = (t: { mention: string; id: string; dropped: string[] }): void => { taken.push(t); choices[t.mention] = t.id; };
      if (r.status === 'refused') return this.record(question, { ...base, status: 'refused', reason: r.reason ?? 'refused', summary: `Refused: ${r.interpretation[0] ?? 'this question cannot be run'}` }, cx);
      if (r.status === 'ambiguous') {
        const s = await this.sift(question, r.clarifications, choices, given, !!opts.allowPartial);
        if (s.take && taken.length < 4) { take(s.take); continue; }
        if (s.dead) {
          const readings = s.dead.interpretations.map((i) => i.label.replace(/; (ask: .*|answer with choices)$/, '')).join('; ');
          const why = `"${s.dead.mention}" can be read in more than one way (${readings}), and none of these readings can be counted in this question. Name the column ("with <column> <value>"), or ask about one condition at a time`;
          // (0.2.8) which words stand in the way: the ambiguous one, and what is still unused once one of its readings is taken
          const probe = await this.read(question, { ...choices, [s.dead.mention]: s.dead.interpretations[0]!.id });
          const said: Answer = { ...base, status: 'unanswerable', reason: 'ambiguous_value', missing: [why], droppedWords: [s.dead.mention], partial: true, ignored: [s.dead.mention], summary: `Cannot answer: ${why}. No figure is given.` };
          const others = causeWords(question, { ...said, droppedWords: probe.ignored }, this.ontology, this.linker, this.wall());
          said.words = { ...others, ambiguous: causeWords(question, { ...said, status: 'ambiguous', clarifications: [s.dead] }, this.ontology, this.linker, this.wall()).ambiguous };
          return this.record(question, said, cx);
        }
        const asked = await this.verified(question, s.take ? r.clarifications : s.list, choices, false, opts.try ?? this.o.try ?? true);
        return this.record(question, { ...base, status: 'ambiguous', reason: r.reason ?? 'ambiguous', clarifications: asked, summary: clarificationText(asked) }, cx);
      }
      if (r.status === 'unanswerable') {
        const content = r.reason === 'no_metric' ? notACount(question, this.ontology, this.linker, this.wall()) : undefined;
        if (content) return this.record(question, { ...empty(), question, ...notACountAnswer(content), unmatchedWords: r.ignored }, cx);
        return this.record(question, { ...base, status: 'unanswerable', reason: r.reason ?? 'unanswerable', missing: r.missing, ...(r.reason === 'no_metric' && r.ignored.length ? { unmatchedWords: r.ignored } : {}), summary: `Cannot answer: missing ${r.missing.join('; ')}.${r.interpretation[0] && !isList(r.interpretation[0]) ? ' ' + r.interpretation[0] : ''}` }, cx);
      }
      // 0.2.1: a figure that answers a different question is worse than none: every word must have been used
      // `allowPartial` is about words that were not used; an operator, a negation or a subject that cannot be honoured never yields a figure
      if (r.ignored.length && (!opts.allowPartial || r.problems?.some((p) => p.kind !== 'value' && p.kind !== 'reading'))) {
        const dropped = droppedAnswer(r);
        const content = !r.problems?.some((p) => p.kind !== 'value') ? notACount(question, this.ontology, this.linker, this.wall()) : undefined;
        if (content) return this.record(question, { ...empty(), question, ...dropped, ...notACountAnswer(content) }, cx);
        return this.record(question, { ...base, ...dropped, interpretation: [...base.interpretation, ...(r.suggestions?.filter(isList) ?? [])] }, cx);
      }
      let sq: SemanticQuery; try { sq = await this.planner.plan({ question, resolution: r, ontology: this.ontology, linker: this.linker }); } catch (e) { return this.record(question, { ...base, status: 'refused', reason: 'plan_failed', summary: `Planning failed: ${(e as Error).message}` }, cx); }
      // 0.2.6: the second reading of the question. It can only veto: no figure for a plan that does not account for what was asked
      let v: Verdict; try { v = await this.vet(question, sq, Object.keys(choices).length ? choices : undefined, opts.allowPartial ? r.ignored : undefined); }
      catch (e) { return this.record(question, { ...base, status: 'refused', reason: 'internal_mismatch', summary: `The accounting check could not run (${(e as Error).message}). No figure is given.` }, cx); }   // (it fails closed)
      if (!v.ok) {
        const answer = vetoAnswer(v);
        if (v.kind === 'ambiguous') {
          const s = await this.sift(question, [v.clarification!], choices, given, !!opts.allowPartial, true);
          if (s.take && taken.length < 4) { take(s.take); continue; }
          if (!s.dead && s.list.length) { const asked = await this.verified(question, s.list, choices, true, opts.try ?? this.o.try ?? true); return this.record(question, { ...base, ...answer, clarifications: asked, summary: clarificationText(asked) }, cx); }
          return this.record(question, { ...base, ...vetoAnswer({ ok: false, kind: 'unknown_value', words: v.words, message: v.message }) }, cx);
        }
        return this.record(question, { ...base, ...answer }, cx);
      }
      const notes = [...(v.notes ?? [])]; let said = '';
      if (taken.length) {
        said = [this.inWords(sq), ...taken.filter((t) => t.dropped.length).map((t) => `"${t.mention}" could also mean ${t.dropped.join(', or ')}: that reading cannot be counted in this question.`)].join(' ');
        notes.push(said);
      }
      interpretation.push(...notes.filter((n) => !interpretation.includes(n)));
      return this.finish(question, sq, { ...r, interpretation }, cx, said);
    }
  }

  /** run a SemanticQuery directly (the data_sql surface) */
  async run(sq: SemanticQuery): Promise<Answer> {
    try { return await this.guarded.scoped([], () => this.runScoped(sq).catch((e) => this.failed(e, null, 'query'))); } catch (e) { return this.failed(e, null, 'query'); }
  }
  private async runScoped(sq: SemanticQuery): Promise<Answer> {
    const issues = validateSemanticQuery(this.ontology, sq); if (issues.length) return this.record(null, { ...empty(), status: 'refused', reason: 'invalid_query', summary: `Invalid semantic query: ${issues.join('; ')}` }, { kind: 'query' });
    if (sq.time) sq = { ...sq, time: { ...sq.time, kind: sq.time.kind ?? 'explicit', label: sq.time.label ?? 'explicit range', ...(sq.time.zone || isUtc(this.zone) ? {} : { zone: this.zone }) } };
    try { await this.init(); } catch (e) { return this.record(null, { ...empty(), status: 'refused', reason: 'source_error', summary: `Could not read the data source: ${(e as Error).message}` }, { kind: 'query' }); }
    const defs: DefinitionUsed[] = [{ id: sq.metric, kind: 'metric', definition: metricText(this.ontology, sq.metric) }];
    if (sq.exists) defs.push({ id: sq.exists.metric, kind: 'metric', definition: metricText(this.ontology, sq.exists.metric) });
    // only what a filter really names: `any` names what its members name; `linked` / `unlinked` name a join (listed with the joins of the plan)
    const dimensions = (list: SemanticFilter[] = []): string[] => list.flatMap((f) => (f.op === 'any' ? dimensions(f.value as SemanticFilter[]) : f.op === 'linked' || f.op === 'unlinked' ? [] : [f.dimension]));
    for (const id of new Set([...dimensions(sq.filters), ...dimensions(sq.exists?.filters)])) { const d = this.ontology.dimensions[id]!; defs.push({ id, kind: 'dimension', definition: `${d.entity}.${d.column}` }); }
    if (sq.time) defs.push({ id: 'time', kind: 'time', definition: `${sq.time.label}: ${sq.time.from} to ${sq.time.to} inclusive` });
    const dated = [...dimensions(sq.filters), ...dimensions(sq.exists?.filters)].some((id) => this.ontology.dimensions[id]!.type === 'date');
    const r: Resolution = { status: 'resolved', clarifications: [], missing: [], interpretation: dated ? [`conditions on a date column compare calendar days in time zone ${sq.time?.zone ?? this.zone}`] : [], definitions: defs, ignored: [], query: sq };
    return this.finish(null, sq, r, { kind: 'query' });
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
        const bad = rows.slice(0, cap).filter((r) => { const v = cell(r, d.column); return v !== null && v !== undefined && v !== '' && storedDay(v, 'UTC', d.format === 'epoch_ms') === undefined; }).length;
        if (bad) notes.push(`UNREADABLE DATES: ${bad} row(s) of ${table}.${d.column} hold a value that is not a readable date (${d.format === 'epoch_ms' ? 'a number of milliseconds' : 'YYYY-MM-DD, or an ISO 8601 date-time'}); no period and no day matches them (a "not on that day" condition counts them).`);
        if (rows.length > cap) notes.push(`Only the first ${cap} rows of ${table}.${d.column} were checked for unreadable dates.`);
      } catch (e) { notes.push(`${table}.${d.column} could not be checked for unreadable dates (${(e as Error).message}); rows with one are in no period and on no day.`); }
      finally { clearTimeout(timer); }
    }
    return notes;
  }

  /**
   * 0.2.8: "newest ...", "top 5 ..." (`ordering.ts`). Only when everything but the ordering words is read as a count of rows with every word used; else
   * nothing is returned and the question takes the usual way (where the ordering word refuses it).
   */
  private async ordering(question: string, choices: Record<string, string>, cx: Context): Promise<Answer | undefined> {
    const ont = this.ontology;
    // 0.2.9: a number and the word after it that the data holds together are not taken apart
    const holds = (phrase: string): boolean => Object.keys(ont.dimensions).some((d) => this.linker.has(d) && (this.linker.lookup(d, phrase).length > 0 || this.linker.lookupPartial(d, phrase).length > 0));
    const read = parseOrdering(question, ont, holds); if (!read || checkRefusal(question, ont)) return undefined;
    const o = conditionAfterColumn(ont, read);
    const rest = Object.fromEntries(Object.entries(choices).filter(([k]) => k !== o.mention));
    const chosen = Object.keys(rest).length ? rest : undefined;
    const r = await this.read(o.rest, chosen);
    if (r.status !== 'resolved' || !r.query || r.ignored.length || r.problems?.length || r.query.groupBy?.length || r.query.exists) return undefined;
    const m = ont.metrics[r.query.metric]!; if (m.agg !== 'count' || !(await this.vet(o.rest, r.query, chosen)).ok) return undefined;
    const numbers = numberColumns(ont, m.base); if (numbers.length) await this.linker.classify(this.guarded, numbers);
    const { columns, why } = orderColumns(ont, this.linker, m.base, o); if (!columns.length) return undefined;
    const dim = columns.length === 1 ? columns[0]! : columns.find((c) => c === ownEntry(choices, o.mention));
    if (!dim) {
      // the reworded question keeps the number of "3 latest recipes" (its `mention` is the word alone): without it the offered wording was refused
      const lead = o.top || o.n === undefined ? o.mention : `${o.n} ${o.word}`;
      const interpretations = columns.map((c) => ({ id: c, label: dimLabel(ont, c), ask: `${lead} ${o.rest} by ${dimLabel(ont, c)}` }));
      const clarifications: Clarification[] = [{ kind: 'dimension', mention: o.mention, question: `"${o.mention}" by which column?`, interpretations }];
      return this.record(question, { ...empty(), question, status: 'ambiguous', reason: 'ambiguous_dimension', clarifications, summary: clarificationText(clarifications) }, cx);
    }
    const identity = identityColumns(ont, m.base);
    const sq: SemanticQuery = { ...r.query, groupBy: [...identity, dim] };
    const way = o.direction === 'asc' ? (ont.dimensions[dim]!.type === 'date' ? 'earliest first' : 'smallest first') : ont.dimensions[dim]!.type === 'date' ? 'latest first' : 'largest first';
    const how = `"${o.mention}" -> ordered by ${dimLabel(ont, dim)} (${ownEntry(choices, o.mention) === dim ? 'your choice' : why ?? 'named in the question'}), ${way}`;
    const definitions = [...r.definitions, ...[...identity, dim].map((id): DefinitionUsed => ({ id, kind: 'dimension', definition: `${ont.dimensions[id]!.entity}.${ont.dimensions[id]!.column}` }))];
    return this.finish(question, sq, { ...r, definitions, interpretation: [...r.interpretation, how] }, cx, '', { ...o, dim });
  }

  /** 0.2.11: a column, a meaning or a record asked back */
  private askBack(question: string, cx: Context, mention: string, kind: Clarification['kind'], text: string, interpretations: Clarification['interpretations'], reason: string): Answer {
    const clarifications: Clarification[] = [{ kind, mention, question: text, interpretations }];
    return this.record(question, { ...empty(), question, status: 'ambiguous', reason, clarifications, summary: clarificationText(clarifications) }, cx);
  }
  /** 0.2.11: a refusal of one of the four forms: what is missing is named, and no rewording is offered (it would be another question) */
  private refuse(question: string, cx: Context, reason: string, why: string): Answer {
    const a: Answer = { ...empty(), question, status: 'unanswerable', reason, missing: [why], summary: `Cannot answer: ${why}. No figure is given.` };
    this.noRewording.add(a); return this.record(question, a, cx);
  }
  /**
   * 0.2.11: the forms of `asks.ts`. Only where the usual reading gives no answer, and only a question read as a whole: else nothing is returned and the question
   * takes the usual way.
   */
  private async formed(question: string, choices: Record<string, string>, cx: Context): Promise<Answer | undefined> {
    const ont = this.ontology; if (checkRefusal(question, ont)) return undefined;
    const top = parseTop(question, ont); const since = parseNotSince(question, ont); const need = parseNeed(question, ont); const one = parseCell(question, ont);
    if (!top && !since && !need && !one) return undefined;
    // (the follow-ups a yes / no offers, their value in quotes, are this form and nothing else)
    if (one?.said) return this.oneCell(question, one, choices, cx);
    const usual = await this.read(question, Object.keys(choices).length ? choices : undefined);
    // "not published in the last two years" where "published" is also a stored value: the value or the date column, never chosen for the person
    if (since && !since.empties && this.storedOn(since.verb).length && usual.status !== 'refused') return this.notBoth(question, since, choices, usual, cx);
    if (usual.status === 'refused' || (usual.status === 'resolved' && !usual.ignored.length && !usual.problems?.length)) return undefined;
    if (top) return usual.status === 'ambiguous' ? undefined : this.topPlace(question, top, choices, cx);
    if (since) return usual.status === 'ambiguous' ? undefined : this.notSince(question, since, choices, cx);
    if (need) return this.needs(question, need, choices, cx);
    // (an ambiguity of the usual reading does not apply: a record is named by its identifier only)
    return this.oneCell(question, one!, choices, cx);
  }
  /** a part of a question read as a count, with every word used */
  private async counted(part: string, choices: Record<string, string>): Promise<{ r?: Resolution; asks?: Resolution }> {
    const r = await this.read(part, Object.keys(choices).length ? choices : undefined);
    if (r.status === 'ambiguous') return { asks: r };
    if (r.status !== 'resolved' || !r.query || r.ignored.length || r.problems?.length || r.query.exists || r.query.groupBy?.length) return {};
    const m = this.ontology.metrics[r.query.metric]!; if (m.agg !== 'count' && m.agg !== 'count_distinct') return {};
    return (await this.vet(part, r.query, Object.keys(choices).length ? choices : undefined)).ok ? { r } : {};
  }
  /** the listed-value columns where this word is a whole stored value */
  private storedOn(word: string): string[] { return Object.entries(this.ontology.dimensions).filter(([id, d]) => d.type === 'string' && this.linker.has(id) && this.linker.lookup(id, word).some((c) => [c.label, ...c.raws].some((r) => r.trim().toLowerCase() === word))).map(([id]) => id); }
  private async notBoth(question: string, since: NotSinceAsk, choices: Record<string, string>, usual: Resolution, cx: Context): Promise<Answer | undefined> {
    const ont = this.ontology; const mention = `not ${since.verb} ${since.period}`; const chosen = ownEntry(choices, mention);
    const reads = usual.status === 'ambiguous' || (usual.status === 'resolved' && !usual.ignored.length && !usual.problems?.length);
    // (the value reading is the usual one)
    if (chosen === 'value' && reads) return undefined;
    // (only the date reading can be read: it is the one there is)
    if (chosen === 'date' || !reads) return (await this.notSince(question, since, choices, cx)) ?? (chosen === 'date' ? this.refuse(question, cx, 'dropped_words', `"${mention}" cannot be read on ${since.dims.map((d) => dimLabel(ont, d)).join(' or ')} in this question`) : undefined);
    const got = await this.counted(since.rest, choices); const q = usual.query;
    const on = q?.time ? dimLabel(ont, q.time.dimension ?? ont.metrics[q.metric]!.time!) : undefined;
    const readings = [
      { id: 'value', label: `the value "${since.verb}" (${this.storedOn(since.verb).map((d) => dimLabel(ont, d)).join(', ')}) is left out${on ? `; "${since.period}" is read on ${on}` : ''}` },
      ...(got.r && !got.r.query!.time && since.dims.some((d) => ont.dimensions[d]!.entity === ont.metrics[got.r!.query!.metric]!.base) ? [{ id: 'date', label: `no ${since.dims.map((d) => dimLabel(ont, d)).join(' or ')} ${since.period}` }] : []),
    ];
    return this.askBack(question, cx, mention, 'value', `"${mention}" can be read on the stored value "${since.verb}" or on the date it was ${since.verb}. Which do you mean?`, readings, 'ambiguous_value');
  }
  private numberWordsIn(question: string): NumberWord[] {
    const bare = (x: string): string => x.toLowerCase().replace(/[\s.]+/g, '');
    return numberWords(question, this.ontology, (d, w) => this.linker.has(d) && this.linker.lookup(d, w).length > 0,
      (x) => Object.keys(this.ontology.dimensions).some((d) => this.linker.has(d) && this.linker.clusters(d).some((c) => [...c.raws].some((r) => bare(r) === bare(x)))));
  }
  /** 0.2.12: see `numberWords`. Where the negation could be meant too AND that reading can be run, the person says which */
  private async numbered(question: string, choices: Record<string, string>, cx: Context): Promise<{ question: string; answer?: Answer }> {
    let kept = 0;
    for (let n = 0; n < 6; n++) {
      const at = this.numberWordsIn(question)[kept]; if (!at) break;
      if (at.unread) { const why = `"${at.mention}" is not read: a bare number names no record here, and it is not taken as "not"; name the column ("with <column> <value>")`; return { question, answer: this.refuse(question, cx, 'dropped_words', why) }; }
      const runs = async (q: string): Promise<boolean> => { const x = await this.wouldRun(q, Object.keys(choices).length ? choices : undefined); return !!(x.query || x.asks); };
      const not = at.both ? ((await runs(question)) ? question : (await runs(at.negated)) ? at.negated : undefined) : undefined;
      const pick = ownEntry(choices, at.mention);
      if (not !== undefined && pick === 'negation') { question = not; kept++; continue; }
      if (not !== undefined && pick !== 'number') {
        const ask = async (q: string): Promise<{ ask?: string }> => (q !== question && (await runs(q)) ? { ask: q } : {});
        return { question, answer: this.askBack(question, cx, at.mention, 'value', `"${at.mention}" can mean a number or "not". Which do you mean?`,
          [{ id: 'number', label: `the number: ${at.without.replace(/\s+/g, ' ').trim()}`, ...(await ask(at.without)) }, { id: 'negation', label: `a negation: ${at.negated.replace(/\s+/g, ' ').trim()}`, ...(await ask(at.negated)) }], 'ambiguous_value') };
      }
      (cx.notes ??= []).push(`"${at.mention}" -> read as a number, not as a negation: the question was read as "${at.without.replace(/\s+/g, ' ').trim()}"`);
      question = at.without;
    }
    return { question };
  }
  /**
   * 0.2.12: a code written after a table's noun ("document QA-3"), or the only code of a question, names a record. Where the query would count it on a column that
   * only points at records or holds text (or, after the noun, on any other column when no record of that table has the code), the answer would be about another
   * record. A column the question names by its own words is the person's own reading.
   */
  private async otherRecord(question: string, sq: SemanticQuery): Promise<{ why: string; try?: string } | undefined> {
    const ont = this.ontology; const lower = question.toLowerCase(); if (lower.length !== question.length) return undefined;
    const filters: SemanticFilter[] = []; const flat = (l: SemanticFilter[] = []): void => { for (const f of l) if (f.op === 'any') flat(f.value as SemanticFilter[]); else filters.push(f); };
    flat(sq.filters); flat(sq.exists?.filters);
    const nouns = Object.keys(ont.entities).flatMap((e) => nounsOf(ont, e).map((n) => ({ e, n }))).sort((a, b) => b.n.length - a.n.length);
    const nounBefore = (head: string): string[] => {
      const n = nouns.find((x) => head === x.n || head.endsWith(` ${x.n}`))?.n; if (!n) return [];
      // ("parent document QA-3", where a column is called so, names that column)
      if (Object.keys(ont.dimensions).some((d) => dimWords(ont, d).some((w) => w.length > n.length && w.endsWith(` ${n}`) && (head === w || head.endsWith(` ${w}`))))) return [];
      return nouns.filter((x) => x.n === n).map((x) => x.e);
    };
    const head = (at: number): string => lower.slice(0, at).replace(/\s+/g, ' ').trimEnd();
    const found = findCodes(lower);
    // letters and digits with no separator ("QA3") are a code too where a table's noun stands right before them
    const codes = [...found, ...tokOffsets(lower).filter((t) => /\p{L}/u.test(t.t) && /\p{N}/u.test(t.t) && !found.some((c) => t.start >= c.start && t.end <= c.end) && nounBefore(head(t.start)).length).map((t) => ({ text: t.t, start: t.start, end: t.end }))];
    const same = (v: unknown, code: string): boolean => codeKey(String(v)) === codeKey(code) || normKey(String(v)) === normKey(code);
    for (const c of codes) {
      const used = [...new Set(filters.filter((f) => (Array.isArray(f.value) ? f.value : [f.value]).some((v) => typeof v === 'string' && same(v, c.text))).map((f) => f.dimension))];
      if (!used.length) continue;
      const noun = nounBefore(head(c.start)); if (!noun.length && codes.length !== 1) continue;
      const words = new Set(tokOffsets(`${lower.slice(0, c.start)} ${lower.slice(c.end)}`).map((t) => verbRoot(stem(t.t))));
      const cued = (d: string): boolean => dimWords(ont, d).some((w) => { const t = tokenize(w); return t.length > 0 && t.every((x) => words.has(verbRoot(stem(x)))); });
      const open = used.filter((d) => !cued(d)); if (!open.length) continue;
      const entities = noun.length ? noun : [ont.metrics[sq.metric]!.base];
      const stored = async (d: string): Promise<string[]> => { const x = ont.dimensions[d]!; return (await this.guarded.sampling(() => this.guarded.fetch(ont.entities[x.entity]!.table, { columns: [x.column], limit: maxRows(ont) + 1 }))).map((r) => cell(r, x.column)).filter((v) => v !== null && v !== undefined && v !== '').map(String); };
      const ids: string[] = []; let named = false;
      for (const d of Object.keys(ont.dimensions)) {
        const kind = entities.includes(ont.dimensions[d]!.entity) ? identifierKind(ont, d) : undefined; if (!kind) continue;
        if (ont.dimensions[d]!.values?.sample === false) { ids.push(d); continue; }
        const all = await stored(d);
        if (kind === 'unique' && new Set(all.map((v) => v.trim().toLowerCase())).size !== all.length) continue;
        ids.push(d); if (all.some((v) => same(v, c.text))) named = true;
      }
      const bad = open.find((d) => !ids.includes(d) && ((noun.length && !named && ids.length > 0) || pointsElsewhere(ont, d))); if (!bad) continue;
      const entity = entities[0]!; const one = nounsOf(ont, entity)[0]!; const code = question.slice(c.start, c.end);
      if (named) return { why: `"${code}" names a ${one}, and this question would count it in the column ${dimLabel(ont, bad)}, which holds it for other records; name the column ("with ${dimLabel(ont, bad)} ${code}") if those are meant` };
      const stands: string[] = [];
      for (const d of [...new Set([...Object.keys(ont.dimensions).filter((id) => ont.dimensions[id]!.entity === entity && ont.dimensions[id]!.type === 'string' && !ids.includes(id) && ont.dimensions[id]!.values?.sample !== false), bad])]) {
        // (the rows that hold it as written; only where none does, those that differ from it in punctuation)
        const all = await stored(d); const written = all.filter((v) => asTyped(v) === asTyped(c.text)).length; const n = written || all.filter((v) => same(v, c.text)).length; const x = nounsOf(ont, ont.dimensions[d]!.entity)[0]!;
        if (n) stands.push(`in the column ${dimLabel(ont, d)} of ${n} ${n === 1 ? x : this.pluralOf(ont.dimensions[d]!.entity)}`);
      }
      const why = `"${code}" is no ${one}'s own ${ids.length ? dimLabel(ont, ids[0]!) : 'code'}${stands.length ? `; it stands ${stands.join(' and ')}` : ''}`;
      // a question that asks for what stands there, offered only when it is read as that today
      let offer: string | undefined;
      if (pointsElsewhere(ont, bad) && ont.dimensions[bad]!.entity === entity) for (const w of [dimLabel(ont, bad).replace(/s$/, ''), dimLabel(ont, bad)]) {
        const next = `which ${this.pluralOf(entity)} ${w} ${code}`; const q = (await this.wouldRun(next)).query;
        if (q?.filters?.some((f) => f.dimension === bad && f.op === 'eq')) { offer = next; break; }
      }
      return { why, ...(offer ? { try: offer } : {}) };
    }
    return undefined;
  }
  private pluralOf(entity: string): string { return nounsOf(this.ontology, entity).find((n) => n.endsWith('s')) ?? humanize(entity); }
  private async topPlace(question: string, top: TopAsk, choices: Record<string, string>, cx: Context): Promise<Answer | undefined> {
    const ont = this.ontology; const found: Array<{ d: string; r: TopReading }> = [];
    // "which type published the most": the column is not the one of the person who did it, so the verb is not read
    if (top.notAgent) return this.refuse(question, cx, 'dropped_words', `the word "${top.verb}" is not read: the column asked about is not the one that says who ${top.verb === 'written' ? 'wrote' : top.verb}`);
    for (const d of top.dims) { const r = await this.topOn(question, top, d, choices, cx); if (r) found.push({ d, r }); }
    // a column is offered only when its whole reading can be run
    const live = found.filter((x) => !x.r.dead);
    if (top.dims.length === 1 || !live.length) return found[0]?.r.make();
    const chosen = live.find((x) => x.d === ownEntry(choices, top.mention));
    return chosen ? chosen.r.make() : this.askBack(question, cx, top.mention, 'dimension', `"${top.mention}" of which column?`, live.map(({ d }) => ({ id: d, label: `${dimLabel(ont, d)} (${d})` })), 'ambiguous_dimension');
  }
  /** the top place grouped by one column: what answers it (not run or recorded until `make`); `dead` = this column gives no figure and no further question */
  private async topOn(question: string, top: TopAsk, dim: string, choices: Record<string, string>, cx: Context): Promise<TopReading | undefined> {
    const ont = this.ontology; const entity = ont.dimensions[dim]!.entity;
    const no = (reason: string, why: string): TopReading => ({ dead: true, make: () => this.refuse(question, cx, reason, why) });
    const ask = (mention: string, kind: Clarification['kind'], text: string, list: Clarification['interpretations'], reason: string): TopReading => ({ dead: false, make: () => this.askBack(question, cx, mention, kind, text, list, reason) });
    const rest = Object.fromEntries(Object.entries(choices).filter(([k]) => k !== top.mention && k !== top.verb));
    // with a verb, the period is taken out and read here: it applies only to a date the verb or its definition owns
    const when = top.verb && top.rest ? parseTime(preprocess(top.rest), ont.time, this.wall()) : undefined;
    const after = when ? preprocess(top.rest).replace(when.matched, ' ').replace(/(?:^| )(?:in|during|for|over|within)(?=\s*$)/, ' ').replace(/\s+/g, ' ').trim() : top.rest;
    const noun = top.noun || this.pluralOf(entity);
    const got = await this.counted(`how many ${noun} ${after}`.trim(), rest);
    // (a reading of the period or of a value: asked back as it is, its rewordings are of another question)
    const relay = (asks: Resolution): TopReading => ({ dead: false, make: () => { const list = asks.clarifications.map((c) => ({ ...c, interpretations: c.interpretations.map((i) => ({ ...i, label: i.label.replace(/; (ask: .*|answer with choices)$/, '') })) })); return this.record(question, { ...empty(), question, status: 'ambiguous', reason: asks.reason ?? 'ambiguous', clarifications: list, summary: clarificationText(list) }, cx); } });
    if (got.asks) return relay(got.asks);
    if (!got.r || (top.verb && got.r.query!.time)) return undefined;
    let sq: SemanticQuery = { ...got.r.query!, groupBy: [dim] }; let used = got.r.definitions; let said = '';
    if (top.verb) {
      // a verb says which rows count: the file's definition of it, else a stored status that is the verb's own word. With neither there is no figure
      const counting = ont.metrics[sq.metric]!; const found = verbCounts(ont, top.verb, counting.base, top.noun);
      const some = found.exact.length ? found.exact : found.plain; const offered = some.length ? some : found.narrow;
      const chosen = some.length === 1 ? some[0]! : offered.find((id) => id === ownEntry(choices, top.verb));
      const named = (id: string): string => ont.metrics[id]!.label ?? humanize(id);
      if (!chosen && offered.length) return ask(top.verb, 'metric', `"${top.verb}" can be counted by ${offered.length === 1 ? 'a definition that says more than the question' : 'more than one definition'}. Which one?`, offered.map((id) => ({ id, label: `${named(id)} (${id})` })), 'ambiguous_metric');
      if (chosen) {
        const m = ont.metrics[chosen]!; const carried = (counting.where ?? []).every((w) => (m.where ?? []).some((x) => JSON.stringify(x) === JSON.stringify(w)));
        const same = m.base === counting.base && carried;
        // (the noun's own conditions, or a condition read on another table, cannot be moved to the definition)
        if (!same && (after || (top.noun && !found.exact.includes(chosen)))) return no('dropped_words', `the word "${top.verb}" is the definition "${named(chosen)}", which cannot be counted together with "${`${top.noun} ${top.rest}`.trim()}"`);
        sq = same ? { ...sq, metric: chosen } : { metric: chosen, groupBy: [dim] };
        used = [{ id: chosen, kind: 'metric', definition: metricText(ont, chosen) }, ...used.filter((d) => d.kind !== 'metric' && same)];
        said = `Counted with the definition "${m.label ?? m.synonyms[0]}", because the question says "${top.verb}".`;
      } else {
        // the table of the column has its own count for the verb, and the noun asked is another table's
        const theirs = found.elsewhere.find((id) => ont.metrics[id]!.base === entity);
        if (theirs) return no('dropped_words', `the word "${top.verb}" is the definition "${named(theirs)}", which does not count ${this.pluralOf(counting.base)}`);
        // who wrote / owns: the column of the person carries the whole meaning, so the plain count per that column is the reading
        if (AUTHORSHIP.has(top.verb)) said = `Counted: ${this.pluralOf(counting.base)} per ${dimLabel(ont, dim)}.`;
        else {
        // "who published the most" = "how many published documents per publisher", only where "published" is a stored status
        const status = this.storedOn(top.verb).filter((d) => /status|state|stage|phase|lifecycle/i.test(`${ont.dimensions[d]!.column} ${(ont.dimensions[d]!.synonyms ?? []).join(' ')}`));
        const unread = `the word "${top.verb}" is not read: no count of yours is called by it and no status holds the value "${top.verb}". Add a count with the synonym "${top.verb}" whose conditions say which rows it is`;
        if (!status.length) return no('dropped_words', unread);
        const valued = await this.counted(`how many ${top.verb} ${noun} ${after}`.trim(), rest);
        if (valued.asks) return relay(valued.asks);
        const q = valued.r?.query; const is = q?.filters?.filter((f) => status.includes(f.dimension) && f.op === 'eq' && String(f.value).toLowerCase() === top.verb) ?? [];
        if (!q || q.metric !== sq.metric || is.length !== 1 || q.filters!.length !== (sq.filters?.length ?? 0) + 1) return no('dropped_words', unread);
        sq = { ...q, groupBy: [dim] }; used = valued.r!.definitions;
        said = `Counted: ${this.pluralOf(counting.base)} whose ${dimLabel(ont, is[0]!.dimension)} is "${top.verb}", per ${dimLabel(ont, dim)}.`;
        }
      }
      if (when) {
        const m = ont.metrics[sq.metric]!; const own = Object.keys(ont.dimensions).filter((id) => ont.dimensions[id]!.type === 'date' && ont.dimensions[id]!.entity === m.base && verbDate(ont, id, top.verb));
        const theirs = chosen && m.time ? [m.time] : [];
        const dates = m.time && chosen && own.includes(m.time) ? [m.time] : [...new Set([...own, ...theirs])];
        if (!dates.length) return no('no_time_dimension', `"${when.matched}" is not read: no date column records when it was ${top.verb}`);
        const date = dates.length === 1 ? dates[0]! : dates.find((d) => d === ownEntry(choices, when.matched));
        if (!date) return ask(when.matched, 'dimension', `"${when.matched}" by which date?`, dates.map((d) => ({ id: d, label: `${dimLabel(ont, d)} (${d})` })), 'ambiguous_dimension');
        // (as two conditions on that date: it need not be the date the definition reads a period on)
        sq = { ...sq, filters: [...(sq.filters ?? []), { dimension: date, op: 'gte', value: when.range.from }, { dimension: date, op: 'lte', value: when.range.to }] };
        used = [...used, { id: date, kind: 'dimension', definition: `${ont.dimensions[date]!.entity}.${ont.dimensions[date]!.column}` }];
        said = `${said} The period (${when.range.from} to ${when.range.to}) is read on ${dimLabel(ont, date)}.`;
      }
    }
    if (validateSemanticQuery(ont, sq).length) return undefined;
    try { if (validatePlan(ont, await compile(ont, sq, this.guarded, this.linker, [], this.zone)).length) return undefined; } catch (e) { if (e instanceof PlanRefusal) return undefined; throw e; }
    const definitions = [...used, { id: dim, kind: 'dimension' as const, definition: `${ont.dimensions[dim]!.entity}.${ont.dimensions[dim]!.column}` }];
    const reading = got.r;
    return { dead: false, make: () => this.finish(question, sq, { ...reading, definitions, query: sq }, cx, said, undefined, { dim, asked: top.mention }) };
  }
  private async notSince(question: string, ask: NotSinceAsk, choices: Record<string, string>, cx: Context): Promise<Answer | undefined> {
    const ont = this.ontology; const mention = `not ${ask.verb}`;
    const rest = Object.fromEntries(Object.entries(choices).filter(([k]) => k !== mention));
    const got = await this.counted(ask.rest, rest);
    if (!got.r || got.r.query!.time) return undefined;
    const base = ont.metrics[got.r.query!.metric]!.base; const dims = ask.dims.filter((d) => ont.dimensions[d]!.entity === base); if (!dims.length) return undefined;
    const dim = dims.length === 1 ? dims[0]! : dims.find((d) => d === ownEntry(choices, mention));
    if (!dim) return this.askBack(question, cx, mention, 'dimension', `"${mention}" by which date?`, dims.map((d) => ({ id: d, label: `${dimLabel(ont, d)} (${d})` })), 'ambiguous_dimension');
    const read = parseTime(preprocess(ask.period), ont.time, this.wall()); if (!read || read.matched.length < 6) return undefined;
    const from = read.range.from; const label = dimLabel(ont, dim); const filters = got.r.query!.filters ?? []; const column = ont.dimensions[dim]!;
    const before: SemanticFilter = { dimension: dim, op: 'lt', value: from };
    // 0.2.12: a period that ends today ("the last two years"): "not in it" is every other readable date, one written after today too
    const later: SemanticFilter | undefined = read.range.kind.startsWith('rolling_') ? { dimension: dim, op: 'gt', value: read.range.to } : undefined;
    let n: number; let after = 0; let unread = 0;
    try {
      const count = async (more: SemanticFilter): Promise<number> => (await execute(ont, await compile(ont, { ...got.r!.query!, filters: [...filters, more] }, this.guarded, this.linker, [], this.zone), this.guarded, this.linker)).groups[0]?.value ?? 0;
      n = await count({ dimension: dim, op: 'empty', value: null });
      if (later) after = await count(later);
      // 0.2.12: a value that is no date is neither before nor after any day: those rows are said, with what they are not counted in
      unread = Math.max(0, (await count({ dimension: dim, op: 'present', value: null })) - (await count({ dimension: '', op: 'any', value: [before, { dimension: dim, op: 'gte', value: from }] })));
    } catch (e) { if (e instanceof PlanRefusal) return undefined; throw e; }
    const unreadable = (choices_: string): string => (unread ? ` ${unread} ${unread === 1 ? 'row holds' : 'rows hold'} a ${label} that cannot be read as a date: ${unread === 1 ? 'it is' : 'they are'} ${choices_}.` : '');
    // rows with no date: "not revised" may mean them or not, and the words do not say which. No figure until the person says
    const about = `no ${label}`; const empties = ask.empties ?? (ownEntry(choices, about) === 'counted' ? 'counted' : ownEntry(choices, about) === 'left_out' ? 'left_out' : undefined);
    if (n && !empties) {
      const stem_ = question.replace(/[\s?.!]+$/u, '');
      const offered = await Promise.all(([['counted', `count them as not ${ask.verb}`, 'counting'], ['left_out', `leave them out: only a ${label} before ${from} counts`, 'leaving out']] as const).map(async ([id, text, word]) => {
        const next = `${stem_} ${word} those with no ${label}`; const back = parseNotSince(next, ont);
        // (nothing is suggested that would not be read as this very choice)
        const works = back?.empties === id && back.dims.includes(dim) && back.rest === ask.rest && (await this.wouldRun(next)).query === undefined;
        return { id, label: text, ...(works ? { ask: next } : {}) };
      }));
      return this.askBack(question, cx, about, 'value', `${n} ${n === 1 ? 'row' : 'rows'} counted here ${n === 1 ? 'has' : 'have'} no ${label}. Is a row with no ${label} "not ${ask.verb}"?${unreadable('not counted in either choice')}`, offered, 'ambiguous_value');
    }
    const counted = empties === 'counted' && n > 0;
    const members: SemanticFilter[] = [before, ...(after ? [later!] : []), ...(counted ? [{ dimension: dim, op: 'empty', value: null } as SemanticFilter] : [])];
    const sq: SemanticQuery = { ...got.r.query!, filters: [...filters, members.length > 1 ? { dimension: '', op: 'any', value: members } : before] };
    if (validateSemanticQuery(ont, sq).length) return undefined;
    const tail = `${after ? ` ${after} ${after === 1 ? 'row has' : 'rows have'} a ${label} after today: that is not in the period, so ${after === 1 ? 'it is' : 'they are'} counted.` : ''}${unreadable('not counted')}`;
    let said = !n ? `No row counted here is without a ${label}.` : counted ? `${n} of them ${n === 1 ? 'has' : 'have'} no ${label}: counted as not ${ask.verb}, as you chose.` : `${n} ${n === 1 ? 'row has' : 'rows have'} no ${label}: left out, as you chose.`;
    said += tail;
    const interpretation = [...got.r.interpretation, `"${ask.said}" -> no ${dim} ${later ? `from ${from} to ${read.range.to}` : `on or after ${from}`}: the date is before ${from}${after ? `, after ${read.range.to}` : ''}${counted ? ', or there is none' : ''}`, `conditions on a date column compare calendar days in time zone ${this.zone}`];
    const definitions = [...got.r.definitions, { id: dim, kind: 'dimension' as const, definition: `${column.entity}.${column.column}` }];
    return this.finish(question, sq, { ...got.r, interpretation, definitions }, cx, said);
  }
  /** "need review": never a figure without a choice. Offered = the readings that honour every word of the question */
  private async needs(question: string, need: NeedAsk, choices: Record<string, string>, cx: Context): Promise<Answer | undefined> {
    const ont = this.ontology; const noun = this.pluralOf(need.entity);
    const got = await this.counted(`how many ${noun}`, {}); if (!got.r || ont.metrics[got.r.query!.metric]!.base !== need.entity) return undefined;
    const word = stem(need.word); const range = need.period ? parseTime(need.period, ont.time, this.wall())?.range : undefined; if (need.period && !range) return undefined;
    const dates = range ? dateColumnsWith(ont, need.entity, need.word) : [];
    const values = Object.entries(ont.dimensions).filter(([id, d]) => d.entity === need.entity && d.type !== 'date' && this.linker.has(id)).flatMap(([id]) => this.linker.lookup(id, need.word).map((cl) => ({ dim: id, label: cl.label })));
    const metrics = Object.entries(ont.metrics).filter(([, m]) => m.base === need.entity && m.agg === 'count' && m.where?.length
      // (a definition of the opposite, "documents not due for review", is no meaning of "need review")
      && m.synonyms.some((x) => { const t = tokenize(x.toLowerCase()); return t.map(stem).includes(word) && !t.some((w) => NEGATORS.has(w)); })).map(([id]) => id);
    const others = [...values.map((v) => `the ${dimLabel(ont, v.dim)} "${v.label}"`), ...metrics.map((id) => `the definition "${ont.metrics[id]!.label ?? humanize(id)}"`)];
    const readings: Array<{ id: string; label: string; filters: SemanticFilter[]; metric?: string }> = range
      ? dates.map((d) => ({ id: `period:${d}`, label: `${dimLabel(ont, d)} in ${range.from} to ${range.to}`, filters: [{ dimension: d, op: 'gte', value: range.from }, { dimension: d, op: 'lte', value: range.to }] }))
      : [...values.map((v) => ({ id: `${v.dim}=${v.label}`, label: `the ${dimLabel(ont, v.dim)} "${v.label}"`, filters: [{ dimension: v.dim, op: 'eq', value: v.label } as SemanticFilter] })), ...metrics.map((id) => ({ id: `metric:${id}`, label: `the definition "${ont.metrics[id]!.label ?? humanize(id)}"`, filters: [], metric: id }))];
    // nothing honours every word (no date for the period): the question keeps the usual refusal, with what `try` offers there
    if (!readings.length) return undefined;
    const chosen = readings.find((x) => x.id === ownEntry(choices, need.word));
    if (!chosen) return this.askBack(question, cx, need.word, 'value', `"${need.phrase}" is not a definition here. Which do you mean?${range && others.length ? ` ("${need.word}" is also ${others.join(' and ')}, which has no date for "${need.period}".)` : ''}`, readings.map(({ id, label }) => ({ id, label })), 'ambiguous_value');
    const sq: SemanticQuery = chosen.metric ? { metric: chosen.metric } : { ...got.r.query!, filters: [...(got.r.query!.filters ?? []), ...chosen.filters] };
    if (validateSemanticQuery(ont, sq).length) return undefined;
    const dims = chosen.filters.slice(0, 1).map((f) => ({ id: f.dimension, kind: 'dimension' as const, definition: `${ont.dimensions[f.dimension]!.entity}.${ont.dimensions[f.dimension]!.column}` }));
    const definitions: DefinitionUsed[] = chosen.metric ? [{ id: chosen.metric, kind: 'metric', definition: metricText(ont, chosen.metric) }] : [...got.r.definitions, ...dims];
    const interpretation = [`"${need.phrase}${need.period ? ` ${need.period}` : ''}" -> ${chosen.label} (your choice)`];
    const said = range ? `An earlier date (overdue) and no date are not counted.` : '';
    return this.finish(question, sq, { ...got.r, interpretation, definitions, query: sq }, cx, said);
  }
  /** one record's cell: a record is named by its own identifier in its own table, and by nothing else */
  private async oneCell(question: string, ask: CellAsk, choices: Record<string, string>, cx: Context): Promise<Answer | undefined> {
    const ont = this.ontology;
    const linked = Object.entries(ont.dimensions).filter(([id, d]) => d.type === 'string' && this.linker.has(id)).map(([id]) => id);
    const noun = (e: string): string => nounsOf(ont, e)[0]!;
    const fold = (x: unknown): string => String(x).trim().toLowerCase();
    type Held = { e: string; d: string; raws: string[] };
    /** the records the code names (its identifier), and the identifier-like columns that hold it twice and so name no one record */
    const own: Held[] = []; const twice: Array<{ e: string; d: string; n: number }> = []; const identifiers: string[] = [];
    try {
      // (every identifier column is read, listed values or not: a code two tables carry is never answered from the one that happens to be listed)
      for (const d of Object.keys(ont.dimensions).filter((id) => ont.dimensions[id]!.values?.sample !== false)) {
        const x = ont.dimensions[d]!; const kind = identifierKind(ont, d); if (!kind || (ask.entities && !ask.entities.includes(x.entity))) continue;
        const table = ont.entities[x.entity]!.table; const cap = maxRows(ont);
        // (a reading of the values, as the sampling is: not a statement of the answer)
        const stored = (await this.guarded.sampling(() => this.guarded.fetch(table, { columns: [x.column], limit: cap + 1 }))).map((r) => cell(r, x.column)).filter((v) => v !== null && v !== undefined && fold(v) !== '').map(String);
        if (stored.length > cap) return this.refuse(question, cx, 'row_cap', `${table} has more than ${cap} rows: "${ask.code}" cannot be shown to name one record`);
        // whole, as written (the case aside); only where nothing is so written, the same letter and digit groups with other separators, and one such value
        let raws = stored.filter((v) => fold(v) === fold(ask.code));
        if (!raws.length) { raws = stored.filter((v) => codeKey(v) === codeKey(ask.code)); if (new Set(raws.map(fold)).size > 1) return this.refuse(question, cx, 'ambiguous_value', `"${ask.code}" is not stored as written, and ${[...new Set(raws)].slice(0, 4).map((v) => `"${v}"`).join(', ')} differ from it only in their separators`); }
        const unique = new Set(stored.map(fold)).size === stored.length;
        if (kind === 'unique' && !unique) { if (raws.length) twice.push({ e: x.entity, d, n: raws.length }); continue; }
        identifiers.push(d); if (raws.length) own.push({ e: x.entity, d, raws: [...new Set(raws)] });
      }
    } catch (e) { return this.record(question, { ...empty(), question, status: 'refused', reason: 'source_error', summary: `The data source failed: ${(e as Error).message}` }, cx); }
    if (!own.length) {
      const there = (ask.entities ?? []).map(noun).join(' or ');
      if (twice.length) return this.refuse(question, cx, 'ambiguous_value', `"${ask.code}" stands in ${twice.map((t) => t.d).join(', ')}, whose values are not unique: it names no one record`);
      // (a column that only holds the code never names a record)
      const elsewhere = linked.filter((d) => !identifiers.includes(d) && (!ask.entities || ask.entities.includes(ont.dimensions[d]!.entity)) && this.linker.lookupCode(d, ask.code).length);
      const codeLike = identifiers.filter((d) => this.linker.clusters(d).some((c) => [...c.raws].some((r) => findCodes(r.toLowerCase()).length)));
      const labels = [...new Set((codeLike.length ? codeLike : identifiers).map((d) => dimLabel(ont, d)))].join(' or ');
      const only = elsewhere.length ? ` (it stands in ${elsewhere.join(', ')}, which does not name a record)` : '';
      if (ask.entities) return this.refuse(question, cx, 'unknown_value', identifiers.length ? `no ${there} record has the ${labels} "${ask.code}"${only}` : `no column is declared as the identifier of a ${there}, so "${ask.code}" cannot name one${only}: add a unique column named code, id or number`);
      if (elsewhere.length) return this.refuse(question, cx, 'unknown_value', `"${ask.code}" is not the identifier of any record${only}`);
      return codeLike.length ? this.refuse(question, cx, 'unknown_value', `no record with the ${labels} "${ask.code}"`) : undefined;
    }
    const entities = [...new Set(own.map((h) => h.e))];
    // another table holds the code in a column that would name its record, were its values unique: with no noun said, neither table is chosen
    const other = ask.entities ? undefined : twice.find((t) => !entities.includes(t.e));
    if (other) return this.refuse(question, cx, 'ambiguous_value', `"${ask.code}" is the identifier of ${entities.map((e) => `a ${noun(e)}`).join(' and of ')}, and it also stands in ${other.d}, whose values are not unique: name the table before the code ("${noun(entities[0]!)} ${ask.code}")`);
    type Reading = { id: string; label: string; entity: string; dim?: string; metric?: string; value?: string; /** the record is NOT that value */ not?: boolean; /** the value was read from its head */ head?: boolean; /** never taken without a choice */ must?: boolean };
    const readingsOf = (e: string): Reading[] => {
      if (ask.kind === 'column') return ask.dims.filter((d) => ont.dimensions[d]!.entity === e).map((d) => ({ id: d, label: `${dimLabel(ont, d)} (${d})`, entity: e, dim: d }));
      const columns = linked.filter((d) => ont.dimensions[d]!.entity === e);
      const stored = (d: string, words: string): Reading[] => {
        // the whole value; else the one value these words head (the rule of the count), which the summary then says
        const whole = this.linker.lookup(d, words).map((cl): Reading => ({ id: `${d}=${cl.label}`, label: `the ${dimLabel(ont, d)} "${cl.label}"`, entity: e, dim: d, value: cl.label }));
        if (whole.length) return whole;
        const head = onlyReading(this.linker, d, words); const cl = head === undefined ? undefined : this.linker.lookup(d, head)[0];
        return cl ? [{ id: `${d}=${cl.label}`, label: `the ${dimLabel(ont, d)} "${cl.label}"`, entity: e, dim: d, value: cl.label, head: true }] : [];
      };
      if (ask.said === 'value') return ask.dims.filter((d) => columns.includes(d)).flatMap((d) => stored(d, ask.words));
      if (ask.said === 'other') return columns.flatMap((d) => stored(d, ask.words).map((x): Reading => ({ ...x, id: `not:${x.id}`, label: `other than ${x.label}`, not: true })));
      const names = new Set([ask.words, ...nounsOf(ont, e).map((n) => `${ask.words} ${n}`)].map((x) => tokenize(x).map(stem).join(' ')));
      const metrics = Object.entries(ont.metrics).filter(([, m]) => m.base === e && m.agg === 'count' && m.where?.length && m.synonyms.some((x) => names.has(tokenize(x.toLowerCase()).map(stem).join(' ')))).map(([id]): Reading => ({ id: `metric:${id}`, label: `the definition "${ont.metrics[id]!.label ?? humanize(id)}"`, entity: e, metric: id }));
      const values = columns.flatMap((d) => stored(d, ask.words));
      // "not approved" beside a stored "Not Approved": the value, or other than "approved". As the count does, ask; a definition of the phrase is the file's own word
      // (0.2.12: and ONE word that carries its negation as a prefix, "unapproved": the same two readings)
      const without = ownEntry(PREFIXED, tokenize(ask.words).join(' ')) ?? tokenize(ask.words).filter((w) => !NEGATORS.has(w)).join(' ');
      if (metrics.length || !values.length || !without || without === tokenize(ask.words).join(' ')) return [...metrics, ...values];
      const negated = columns.flatMap((d) => stored(d, without).map((x): Reading => ({ ...x, id: `not:${x.id}`, label: `other than ${x.label}`, not: true })));
      return [...values.map((x): Reading => ({ ...x, must: true })), ...negated.map((x): Reading => ({ ...x, must: true }))];
    };
    const missing = (e: string): Answer => (ask.kind === 'is'
      ? this.refuse(question, cx, 'dimension_unknown', `no definition says what "${ask.words}" means for a ${noun(e)}: add a count with the synonym "${ask.words} ${this.pluralOf(e)}" whose conditions say which records are`)
      : this.refuse(question, cx, 'dimension_unknown', ask.dims.length ? `"${ask.words}" is a column of another table than the ${noun(e)} "${ask.code}"` : `${ask.lacking}: add such a column to the definitions of the ${noun(e)}`));
    // one code, two tables: never chosen for the person. Only a table that can answer is offered; every table that has the code is named
    let entity = entities[0]!;
    if (entities.length > 1) {
      const able = entities.filter((e) => readingsOf(e).length); const chosen = able.find((e) => e === ownEntry(choices, ask.code));
      if (!able.length) return missing(entity);
      if (!chosen) return this.askBack(question, cx, ask.code, 'value', `"${ask.code}" is the identifier of ${entities.map((e) => `a ${noun(e)}`).join(' and of ')}.${able.length < entities.length ? ` Only the ${able.map(noun).join(' and the ')} can answer "${ask.words}".` : ''} Which do you mean?`, able.map((e) => ({ id: e, label: `the ${noun(e)} ${ask.code}` })), 'ambiguous_value');
      entity = chosen;
    }
    const readings = readingsOf(entity); if (!readings.length) return missing(entity);
    const reading = readings.length === 1 && !readings[0]!.must ? readings[0]! : readings.find((x) => x.id === ownEntry(choices, ask.words));
    if (!reading && readings.some((x) => x.must)) {
      // the two readings as questions a person can ask next; one is printed only when it is read as that very question
      const named = `${noun(entity)} ${ask.code}`;
      const offered = readings.map((x) => {
        // (0.2.12: a value stored with a space around it is offered, and matched, without it: a quoted phrase does not begin or end with one)
        const value = String(x.value).trim();
        const next = x.not ? `is ${named} other than "${value}"` : `is the ${dimLabel(ont, x.dim!)} of ${named} the stored value "${value}"`;
        const back = parseCell(next, ont); const works = !!back?.said && !value.includes('"') && (x.not || back.dims.includes(x.dim!));
        return { id: x.id, label: `${x.not ? `other than ${dimLabel(ont, x.dim!)} "${value}"` : `the stored value "${value}" of ${dimLabel(ont, x.dim!)}`}${works ? `; ask: ${next}` : ''}`, ...(works ? { ask: next } : {}) };
      });
      return this.askBack(question, cx, ask.words, 'value', `"${ask.words}" can be read in more than one way here. Which do you mean?`, offered, 'ambiguous_value');
    }
    if (!reading) return this.askBack(question, cx, ask.words, 'dimension', `"${ask.words}" can mean more than one thing. Which one?`, readings.map(({ id, label }) => ({ id, label })), 'ambiguous_dimension');
    const keys = own.filter((h) => h.e === reading.entity);
    if (keys.length > 1) return this.refuse(question, cx, 'ambiguous_value', `"${ask.code}" stands in more than one identifier column of ${noun(reading.entity)} (${keys.map((h) => h.d).join(', ')})`);
    const key = keys[0]!.d; const keyColumn = ont.dimensions[key]!.column; const table = ont.entities[reading.entity]!.table;
    const raws = keys[0]!.raws; const cluster = this.linker.lookupCode(key, ask.code).find((c) => c.raws.has(raws[0]!));
    // the columns shown: the one asked, or the ones the definition's conditions are on
    const shown = reading.dim ? [reading.dim] : [...new Set((ont.metrics[reading.metric!]!.where ?? []).map((w) => w.dimension))].filter((d) => ont.dimensions[d]!.entity === reading.entity && d !== key);
    const columns = [...new Set([keyColumn, ...shown.map((d) => ont.dimensions[d]!.column)])];
    const excluded = columns.find((c) => isExcluded(ont, table, c));
    if (excluded) return this.record(question, { ...empty(), question, status: 'refused', reason: 'excluded_column', missing: [`${table}.${excluded}`], summary: `Refused: ${table}.${excluded} is excluded by governance. No figure is given.` }, cx);
    const where = [{ col: keyColumn, op: 'in' as const, value: raws }]; const cap = 50;
    let rows: Row[]; let yes: boolean | undefined;
    try {
      rows = await this.guarded.fetch(table, { columns, where, limit: cap });
      if (reading.metric) {
        // a count filters by the value as the linker groups it: where that group holds another record's identifier too, the count cannot say which
        const also = [...(cluster?.raws ?? [])].filter((v) => !raws.some((r) => fold(r) === fold(v)));
        if (this.linker.has(key) && (!cluster || also.length)) return this.refuse(question, cx, 'ambiguous_value', `"${ask.code}" cannot be told from ${also.length ? `"${also[0]}"` : 'other values'} in a count`);
        const res = await execute(ont, await compile(ont, { metric: reading.metric, filters: [{ dimension: key, op: 'eq', value: cluster?.label ?? raws[0]! }] }, this.guarded, this.linker, [], this.zone), this.guarded, this.linker);
        const n = res.groups[0]?.value ?? 0; yes = n > 0;
        if (n > 0 && n < rows.length) return this.refuse(question, cx, 'ambiguous_value', `${rows.length} records carry "${ask.code}", and only ${n} of them ${n === 1 ? 'is' : 'are'} "${ask.words}"`);
      }
    } catch (e) {
      if (e instanceof PlanRefusal) return this.refuse(question, cx, e.reason, e.message);
      return this.record(question, { ...empty(), question, status: 'refused', reason: 'source_error', summary: `The data source failed: ${(e as Error).message}` }, cx);
    }
    if (!rows.length) return this.refuse(question, cx, 'unknown_value', `no ${noun(reading.entity)} record has the ${dimLabel(ont, key)} "${ask.code}"`);
    const cellOf = (row: Row, d: string): unknown => { const x = ont.dimensions[d]!; const v = cell(row, x.column); if (v === null || v === undefined || v === '') return null; return x.type === 'date' ? storedDay(v, this.zone, x.format === 'epoch_ms') ?? v : v; };
    const said = (row: Row): string => JSON.stringify(shown.map((d) => cellOf(row, d)));
    if (new Set(rows.map(said)).size > 1) return this.refuse(question, cx, 'ambiguous_value', `${rows.length >= cap ? `at least ${cap}` : rows.length} records carry "${ask.code}", and they differ in ${shown.map((d) => dimLabel(ont, d)).join(', ')}`);
    if (reading.value !== undefined) {
      // (0.2.12: the group that holds the cell's own spelling, where two groups differ in punctuation only)
      const held = String(cell(rows[0]!, ont.dimensions[reading.dim!]!.column) ?? ''); const groups = this.linker.lookup(reading.dim!, held); const exact = groups.filter((cl) => cl.raws.has(held));
      const is = (exact.length ? exact : groups).some((cl) => cl.label === reading.value); yes = reading.not ? !is : is;
    }
    const record = String(cell(rows[0]!, keyColumn)); const first = rows[0]!;
    const verdict = yes === undefined ? undefined : yes ? 'yes' : 'no';
    const row: Row = { [key]: record, ...Object.fromEntries(shown.map((d) => [d, cellOf(first, d)])), ...(verdict ? { [ask.words]: verdict } : {}) };
    const sql = renderSelect(table, columns, where, cap);
    const values = shown.map((d) => `${dimLabel(ont, d)} = ${cellOf(first, d) === null ? 'not recorded' : String(cellOf(first, d))}`).join(', ');
    const what = `${noun(reading.entity)} ${record}`;
    const asRead = reading.head ? ` "${ask.words}" read as the stored value "${reading.value}".` : '';
    const summary = `${verdict ? (reading.not ? `${what} is ${verdict === 'yes' ? 'other than' : 'not other than'} "${reading.value}" (${values}).` : `${what} is ${verdict === 'yes' ? '' : 'not '}"${ask.said ? reading.value : ask.words}" (${reading.label}${values ? `; ${values}` : ''}).`) : `${what}: ${values}.`}${asRead}`;
    const definitions: DefinitionUsed[] = [...[...new Set([key, ...shown])].map((id): DefinitionUsed => ({ id, kind: 'dimension', definition: `${ont.dimensions[id]!.entity}.${ont.dimensions[id]!.column}` })), ...(reading.metric ? [{ id: reading.metric, kind: 'metric' as const, definition: metricText(ont, reading.metric) }] : [])];
    const a: Answer = { ...empty(), question, status: 'ok', columns: Object.keys(row).map((name) => ({ name })), rows: [row], explain: [`1. [pushed down] ${sql}`], definitionsUsed: definitions, summary,
      record: { entity: reading.entity, table, identifier: key, column: keyColumn, value: record },
      interpretation: [`"${ask.words}" -> ${reading.label} of the ${noun(reading.entity)} whose ${dimLabel(ont, key)} (${table}.${keyColumn}) is ${record}`], ...(rows.length > 1 ? { warnings: [`${rows.length >= cap ? `At least ${cap}` : rows.length} records carry this ${dimLabel(ont, key)}; they hold the same.`] } : {}) };
    const sources: AnswerSources = { tables: [table], columns: columns.map((c) => `${table}.${c}`).sort(), joins: [], definitions: [{ kind: 'entity', id: reading.entity, trust: trustOf(ont, 'entity', reading.entity, this.fallbackTrust) }, ...definitions.map((d) => ({ kind: d.kind as 'dimension' | 'metric', id: d.id, trust: trustOf(ont, d.kind as 'dimension' | 'metric', d.id, this.fallbackTrust) }))], ontologyRevision: this.revision, ontologyHash: this.hash };
    return this.record(question, a, { ...cx, sources });
  }

  private async finish(question: string | null, sq: SemanticQuery, r: Resolution, cx: Context = {}, said = '', order?: OrderAsk & { dim: string }, /** 0.2.11: the grouping of a top place: only the group(s) with the highest figure are kept */ top?: { dim: string; asked: string }): Promise<Answer> {
    const ont = this.ontology; const m = ont.metrics[sq.metric]!;
    const base: Answer = { ...empty(), status: 'ok', ...(question ? { question } : {}), interpretation: r.interpretation, definitionsUsed: [...r.definitions], semanticQuery: sq, summary: '' };
    try {
      const other = question ? await this.otherRecord(question, sq) : undefined;
      if (other) {
        const refused: Answer = { ...empty(), question: question!, status: 'unanswerable', reason: 'unknown_value', missing: [other.why], summary: `Cannot answer: ${other.why}. No figure is given.`, interpretation: r.interpretation, ...(other.try ? { try: [{ question: other.try, leftOut: [], differentQuestion: true }] } : {}) };
        this.noRewording.add(refused); return this.record(question, refused, cx);
      }
      const plan = await compile(ont, sq, this.guarded, this.linker, [], this.zone, order?.dim); base.explain = plan.explain;
      // 0.2.8: the query an answer shows is one `run` takes: it groups by the naming columns; the column ordered by is said in `interpretation`
      if (order) base.semanticQuery = { ...sq, groupBy: sq.groupBy!.filter((g) => g !== order.dim) };
      const unrevJoins: string[] = [];
      for (const s of allSteps(plan)) if (s.kind === 'join' && !base.definitionsUsed.some((d) => d.kind === 'join' && d.id === s.join)) {
        const j = ont.joins![s.join]!; const keys = j.on.map((x) => `${x.left}=${x.right}`).join(',');
        base.definitionsUsed.push({ id: s.join, kind: 'join', definition: `${j.from} -> ${j.to} on ${keys}${j.asof ? ` as-of ${j.asof.right}` : ''}${j.unreviewed ? ' (PROPOSED by the draft, UNREVIEWED)' : ''}` });
        if (j.unreviewed) unrevJoins.push(`${j.from} -> ${j.to} on ${keys}`);
      }
      const bad = validatePlan(ont, plan); if (bad.length) return this.record(question, { ...base, status: 'refused', reason: 'plan_rejected', summary: `Plan rejected: ${bad.join('; ')}` }, cx);
      const res = await execute(ont, plan, this.guarded, this.linker); base.warnings = [...res.warnings, ...this.linker.problems];
      base.warnings.push(...(await this.guarded.sampling(() => this.unreadableDates(sq))));
      // a count of 0 for a thing NAMED by its code, that is there but outside the definition's own conditions, would read as "there is none"
      if (r.codes?.length && m.where?.length && !sq.groupBy?.length && m.agg === 'count' && !res.groups[0]?.value) {
        const open: Ontology = { ...ont, metrics: { ...ont.metrics, [sq.metric]: { ...m, where: [] } } };
        const found = await execute(open, await compile(open, sq, this.guarded, this.linker, [], this.zone), this.guarded, this.linker);
        if (found.groups[0]?.value) {
          const why = `${found.groups[0].value} row(s) match, but all are left out by the conditions of "${m.label ?? m.synonyms[0]}" (${metricText(ont, sq.metric)}); ask with a definition that includes them`;
          return this.record(question, { ...base, status: 'unanswerable', reason: 'outside_definition', missing: [why], summary: `Cannot answer: ${why}.` }, cx);
        }
      }
      if (unrevJoins.length) { base.unreviewedJoins = unrevJoins; base.warnings.unshift(`UNREVIEWED JOIN: this answer uses ${unrevJoins.length === 1 ? 'a join' : 'joins'} the draft proposed from a shared column and nobody has confirmed (${unrevJoins.join('; ')}). If the key repeats in the joined table the figure can count rows more than once. Check it in the draft and delete the "unreviewed": true line from the join once it is right.`); }
      const gdims = sq.groupBy ?? []; const unit = m.unit;
      let left = ''; let groups = res.groups; const ord = sq.orderBy ?? (gdims.length ? 'value_desc' : undefined);
      if (ord === 'value_desc') groups = [...groups].sort((a, b) => (b.value ?? -Infinity) - (a.value ?? -Infinity)); else if (ord === 'value_asc') groups = [...groups].sort((a, b) => (a.value ?? Infinity) - (b.value ?? Infinity)); else if (ord === 'group') groups = [...groups].sort((a, b) => JSON.stringify(a.key).localeCompare(JSON.stringify(b.key)));
      if (sq.limit) groups = groups.slice(0, sq.limit);
      if (order) {
        const d = ont.dimensions[order.dim]!; const at = gdims.indexOf(order.dim); const label = dimLabel(ont, order.dim);
        const rank = (v: unknown): number => (v === null || v === undefined || v === '' ? NaN : d.type === 'date' && d.format !== 'epoch_ms' ? toMs(v) : Number(v));
        const ranked = groups.map((g) => ({ g, k: rank(g.key[at]) })).filter((x) => Number.isFinite(x.k)).sort((a, b) => (order.direction === 'asc' ? a.k - b.k : b.k - a.k) || JSON.stringify(a.g.key).localeCompare(JSON.stringify(b.g.key)));
        const unranked = groups.reduce((n, g) => n + (Number.isFinite(rank(g.key[at])) ? 0 : g.n), 0);
        base.ordering = { by: order.dim, rowsWithoutValue: unranked, rowsTotal: groups.reduce((n, g) => n + g.n, 0) };
        if (unranked) base.warnings.push(`${unranked} row(s) have no ${d.type === 'date' ? 'readable ' : ''}${label} and are not ordered.`);
        if (!ranked.length) { const why = `no row counted here has a value in "${label}" to order by`; return this.record(question, { ...base, status: 'unanswerable', reason: 'no_value_to_order', missing: [why], summary: `Cannot answer: ${why}. No figure is given.`, words: { unknown: [], unsupported: order.mention.split(' ').slice(0, 1), ambiguous: [] } }, cx); }
        const n = order.n ?? 1; const last = ranked[Math.min(n, ranked.length) - 1]!.k;
        const kept = ranked.filter((x, i) => i < n || x.k === last); const most = Math.max(n, 25);
        if (kept.length > n) base.warnings.push(`${kept.length} rows are listed, not ${n}: rows with the same ${label} share the last place.${kept.length > most ? ` Only the first ${most} are shown.` : ''}`);
        groups = kept.slice(0, most).map((x) => x.g);
        if (unranked) left = ` ${unranked} row(s) have no ${label} and are not ordered.`;
      }
      let first = '';
      if (top) {
        const label = dimLabel(ont, top.dim); const blank = (v: unknown): boolean => v === null || v === undefined || v === '';
        const named = groups.filter((g) => !blank(g.key[0])); const none = groups.filter((g) => blank(g.key[0])).reduce((n, g) => n + (g.value ?? 0), 0);
        if (!named.length) { const why = `nothing counted here has a value in "${label}"`; return this.record(question, { ...base, status: 'unanswerable', reason: 'unknown_value', missing: [why], summary: `Cannot answer: ${why}. No figure is given.` }, cx); }
        const most = Math.max(...named.map((g) => g.value ?? 0)); const kept = named.filter((g) => g.value === most); const of = named.length;
        if (none) base.warnings.push(`${none} counted have no ${label} and are not among those compared.`);
        if (kept.length > 25) base.warnings.push(`${kept.length} share the top place; only the first 25 are listed.`);
        groups = kept.slice(0, 25);
        first = `${groups.map((g) => String(g.key[0])).join(' and ')}${kept.length > 25 ? ` (and ${kept.length - 25} more)` : ''}: ${formatValue(most, unit)}${kept.length > 1 ? ' each' : ''}, the most of ${of} ${label}${of === 1 ? '' : ' values'}${kept.length > 1 ? ` (a tie of ${kept.length})` : ''}.${none ? ` ${none} counted have no ${label}.` : ''}`;
        base.interpretation = [...base.interpretation, `"${top.asked}" -> grouped by ${top.dim}, and only the highest is kept (every one of them where several share it)`];
      }
      // 0.2.10: in a list of rows (an ordering) a count that is 1 in every row says nothing: its column is left out
      const listed = !!order && groups.every((g) => g.value === 1);
      base.columns = [...gdims.map((d) => ({ name: d, ...(ont.dimensions[d]!.unit ? { unit: ont.dimensions[d]!.unit! } : {}) })), ...(listed ? [] : [{ name: sq.metric, ...(unit ? { unit } : {}) }])];
      for (const c of base.columns) if (c.unit) base.units[c.name] = c.unit;
      base.rows = groups.map((g): Row => { const o: Row = {}; gdims.forEach((d, i) => { o[d] = g.key[i]; }); if (!listed) o[sq.metric] = g.value; return o; });
      if (sq.time) base.interpretedTime = { from: sq.time.from, to: sq.time.to, kind: sq.time.kind, label: sq.time.label, ...(sq.time.zone ? { zone: sq.time.zone } : {}) };
      /** 0.2.11: "is not <value>" counts the rows that have no value; the summary says so, unless the question also asks for one ("with a customer") */
      const withEmpty = (f: SemanticFilter): string => (f.op === 'neq' && !(sq.filters ?? []).some((x) => x.op === 'present' && x.dimension === f.dimension) ? ' (rows with no value included)' : '');
      const sayFilter = (f: SemanticFilter): string => {
        if (f.op === 'any') return `(${(f.value as SemanticFilter[]).map(sayFilter).join(' or ')})`;
        if (f.op === 'linked' || f.op === 'unlinked') { const to = ont.joins![f.join!]!.to; return f.op === 'linked' ? `it has a ${to}` : `it has no ${to}`; }
        return f.op === 'empty' ? `${f.dimension} is empty` : f.op === 'present' ? `${f.dimension} is not empty` : `${f.dimension} ${({ eq: '=', in: 'in', gt: '>', gte: '>=', lt: '<', lte: '<=', neq: '!=' })[f.op]} ${JSON.stringify(f.value)}${withEmpty(f)}`;
      };
      const having = sq.exists ? [`at least one ${ont.metrics[sq.exists.metric]!.base} matches: ${[...(sq.exists.filters ?? []).map(sayFilter), metricText(ont, sq.exists.metric)].join(', ')}`] : [];
      const label = m.label ?? sq.metric.replace(/_/g, ' '); const flt = [...(sq.filters ?? []).map(sayFilter), ...having].join(', ');
      const scope = `${flt ? ` where ${flt}` : ''}${sq.time ? ` during ${sq.time.from}..${sq.time.to} (${periodWords(sq.time.kind ?? 'explicit')})` : ''}`;
      base.summary = top ? `${label}${scope}, by ${dimLabel(ont, top.dim)}: ${first}` : order ? `${label}${scope}, ${order.mention} by ${dimLabel(ont, order.dim)}: ${base.rows.slice(0, 5).map((row) => gdims.map((d) => String(row[d] ?? '')).join(' / ')).join('; ')}${base.rows.length > 5 ? ` (and ${base.rows.length - 5} more)` : ''}.${left}` : gdims.length ? `${label}${scope}, by ${gdims.join(', ')}: ${base.rows.length} group(s)${base.rows[0] ? `; highest ${gdims.map((d) => String(base.rows[0]![d])).join(' / ')} = ${formatValue(groups[0]!.value, unit)}` : ''}.` : `${label}${scope} = ${formatValue(groups[0]?.value ?? null, unit)} (from ${res.rowsJoined} row(s)).`;
      if (said) base.summary += ` ${said}`;
      if (r.reads?.length) base.summary += ` ${[...new Set(r.reads)].join(' ')}`;
      if (r.ignored.length) { base.partial = true; base.ignored = [...r.ignored]; base.warnings = [`PARTIAL: these words of the question were not used by any definition: ${r.ignored.join(', ')}. The figure answers the question without them; rephrase, or check the interpretation.`, ...base.warnings]; }
      return this.record(question, base, { ...cx, sources: sourcesOfPlan(ont, plan, sq, this.fallbackTrust) });
    } catch (e) {
      if (e instanceof PlanRefusal) return this.record(question, { ...base, status: e.status, reason: e.reason, missing: e.missing, summary: e.status === 'unanswerable' ? `Cannot answer: missing ${e.missing.join(', ')}. ${e.message}` : `Refused: ${e.message}` }, cx);
      return this.record(question, { ...base, status: 'refused', reason: 'source_error', summary: `The data source failed: ${(e as Error).message}` }, cx);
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
