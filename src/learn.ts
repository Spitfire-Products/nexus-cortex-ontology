// SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Spitfire-Commercial
// Copyright (c) 2025-2026 Spitfire Products. See LICENSE and LICENSE-COMMERCIAL.md.
/**
 * Usage mining (0.2.0): `nexus-ontology learn <source>` reads the source's audit file and turns what people asked and the package could not fully answer into
 * PROPOSALS (never edits the ontology; a person accepts them with `review`). Deterministic rules only, no model; every rule is described here and in the README.
 *
 *   Inputs. Audit lines of kind "ask" for this source. A line is a FAILURE when it ended
 *     - `unanswerable` for reason `no_metric` (no metric matched: its `ignored` words are the words that matched nothing), or
 *     - `unanswerable` or `ok` with `ignored` words (those words were used by no definition; `ok` = a partial answer: 0.2.0, or `allowPartial`), or
 *     - `ambiguous` (reported, never proposed on).
 *   Words. Lower-case tokens of 3+ letters, not stop words or filler, not numbers, not a word that some definition already uses (it is understood on its own:
 *     only a combination was missing). A word counts once per failure line it is in.
 *
 *   RULE near-spelling (R1): a word seen >= min-count times that is within edit distance of EXACTLY ONE token of the ontology's vocabulary (a metric / dimension
 *     synonym, label or id; a canonical value spelling), first letter equal, token length >= 4 -> `add_synonym` (metric or dimension: the phrase that token
 *     belongs to with the token replaced) or `add_value_alias` (a value of a string dimension). Distance: Damerau-Levenshtein (adjacent swaps count 1), at most
 *     1 for words up to 7 letters, at most 2 from 8 letters. Two or more different targets -> no proposal; the word goes to the gaps with the candidates named.
 *   RULE rephrase-pair (R2): a failure line with exactly ONE ignored word, directly followed (next audit line, at most 10 minutes later) by an `ok`, non-partial line
 *     that has a content word of metric M's phrases that the failure did not, and shares a content word with the failure -> one vote for (word -> M). A word with
 *     >= min-count votes, all for the same M -> `add_synonym` to metric M with the word. A word that also appears in an `ok` non-partial question is already
 *     understood and is left alone.
 *   Everything else seen >= min-count times is a GAP ("what people ask that the data cannot answer"): listed with examples, no proposal. Unanswerable lines with another
 *     reason (a table, a column or a time column missing) are gaps grouped by what is missing. Ambiguous lines are summed per mention with the choices people made.
 */
import { OPERATOR_WORDS } from './operators.js';
import fs from 'node:fs';
import type { Ontology } from './types.js';
import { auditFileFor } from './config.js';
import { loadOntology } from './ontology.js';
import { SetupError, needWritable, type Common } from './setup.js';
import { readJsonl } from './lineage.js';
import { resolveSource } from './mutate.js';
import { checkChange, proposalFromInput, proposalId, proposalsFile, propose, readProposals, type ProposalInput, type ProposalState } from './proposals.js';
import type { AuditEntry } from './engine.js';
import { FILLER, STOP, editDistance, ownEntry, stem } from './util.js';

export interface LearnOptions extends Common { minCount?: number; /** only report; write no proposal */ dryRun?: boolean; now?: Date }
export interface LearnGap { word?: string; reason?: string; missing?: string[]; count: number; examples: string[]; note?: string }
export interface LearnResult {
  source: string; auditFile: string; ontologyRevision: number; minCount: number;
  stats: { lines: number; failures: { noMetric: number; partial: number; ambiguous: number; otherUnanswerable: number }; considered: number };
  /** proposals raised now (or that would be, with dryRun) */ proposals: Array<{ id: string; kind: string; target: string; change: Record<string, unknown>; reason: string; count: number; status: 'raised' | 'would-raise' | 'exists' | 'rejected-before'; rule: string }>;
  gaps: LearnGap[]; ambiguities: Array<{ mention: string; count: number; chosen: Record<string, number> }>; written: boolean;
}

export { editDistance };
const maxDist = (len: number): number => (len >= 8 ? 2 : 1);
const humanize = (s: string): string => s.replace(/_/g, ' ');
const words = (list: string[] | undefined): string[] => [...new Set((list ?? []).map((w) => String(w).toLowerCase()).filter((w) => /^[a-z]{3,}$/.test(w) && !STOP.has(w) && !FILLER.has(w)))];

interface Vocab { kind: 'metric' | 'dimension' | 'value'; ref: string; /** the whole phrase this token belongs to */ phrase: string; token: string; label?: string }
function vocabulary(ont: Ontology): Vocab[] {
  const out: Vocab[] = []; const add = (v: Omit<Vocab, 'token'>): void => { for (const t of v.phrase.toLowerCase().split(/[^a-z0-9]+/).filter((x) => x.length >= 4 && !STOP.has(x))) out.push({ ...v, token: t }); };
  for (const [id, m] of Object.entries(ont.metrics)) for (const p of [...m.synonyms, humanize(id), ...(m.label ? [m.label] : [])]) add({ kind: 'metric', ref: id, phrase: p });
  for (const [id, d] of Object.entries(ont.dimensions)) { for (const p of [...(d.synonyms ?? []), humanize(d.column)]) add({ kind: 'dimension', ref: id, phrase: p });
    if (d.type === 'string') for (const [label, aliases] of Object.entries(d.values?.canonical ?? {})) for (const p of [label, ...aliases]) add({ kind: 'value', ref: id, phrase: p, label }); }
  return out;
}
const phraseSet = (ont: Ontology, kind: 'metric' | 'dimension', ref: string): string[] => {
  if (kind === 'metric') { const m = ont.metrics[ref]!; return [...m.synonyms, humanize(ref), ...(m.label ? [m.label] : [])].map((x) => x.toLowerCase()); }
  const d = ont.dimensions[ref]!; return [...(d.synonyms ?? []), humanize(d.column)].map((x) => x.toLowerCase());
};

export async function learn(source: string | undefined, o: LearnOptions = {}): Promise<LearnResult> {
  const env = o.env ?? process.env; const minCount = Math.max(1, Math.floor(o.minCount ?? 2));
  if (!o.dryRun) needWritable(env, 'record proposals');
  const src = resolveSource(source, o); const auditFile = auditFileFor(src.cfg, src.entry, env);
  if (!auditFile || !fs.existsSync(auditFile)) throw new SetupError('no-audit', `No questions have been recorded for "${src.name}" yet${auditFile ? ` (${auditFile} does not exist)` : ' (audit is switched off for this source)'}. Questions are recorded as they are asked (turn it off with ONTOLOGY_NO_AUDIT=1); ask some, then run learn again.`);
  const ont = loadOntology(src.ontologyFile);
  const lines = readJsonl<AuditEntry>(auditFile).filter((e) => typeof e.question === 'string' && e.kind !== 'query' && (!e.source || e.source === src.name));
  // 0.2.1: a question with a word nothing used is `unanswerable` (with `ignored`); 0.2.0 logged it as a partial `ok`. Both count.
  // 0.2.8: `not_a_count` is a question nothing in the definitions matched, as `no_metric` is (its `ignored` words are the ones that matched nothing)
  const unmatchedLine = (e: AuditEntry): boolean => e.status === 'unanswerable' && (e.reason === 'no_metric' || e.reason === 'not_a_count');
  const unused = (e: AuditEntry): boolean => !!e.ignored?.length && (e.status === 'ok' || (e.status === 'unanswerable' && !unmatchedLine(e)));
  const failures = lines.filter((e) => unmatchedLine(e) || unused(e));
  const stats = { lines: lines.length, failures: { noMetric: lines.filter(unmatchedLine).length, partial: lines.filter(unused).length, ambiguous: lines.filter((e) => e.status === 'ambiguous').length, otherUnanswerable: lines.filter((e) => e.status === 'unanswerable' && !unmatchedLine(e) && !unused(e)).length }, considered: failures.length };

  // words that appear in understood questions are not unknown
  const understood = new Set(lines.filter((e) => e.status === 'ok' && !e.ignored?.length).flatMap((e) => (e.question ?? '').toLowerCase().match(/[a-z]+/g) ?? []));
  const vocab = vocabulary(ont); const vocabTokens = new Set(vocab.map((v) => v.token));   // a word that IS a word of some definition is understood on its own: only its combination was missing
  const unknownWords = (list: string[] | undefined): string[] => words(list).filter((w) => !vocabTokens.has(w) && !OPERATOR_WORDS.has(w));   // an operator is never proposed as a name
  const count = new Map<string, number>(); const examples = new Map<string, string[]>();
  for (const e of failures) for (const w of unknownWords(e.ignored)) { count.set(w, (count.get(w) ?? 0) + 1); const ex = examples.get(w) ?? []; if (!ex.includes(e.question!) && ex.length < 5) ex.push(e.question!); examples.set(w, ex); }
  const covered = new Set<string>(); const found: Array<{ input: ProposalInput; count: number; rule: string; word: string }> = []; const gaps: LearnGap[] = [];
  // R1 near-spelling
  for (const [w, n] of [...count.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))) {
    if (n < minCount || understood.has(w)) continue;
    const near = vocab.filter((v) => v.token[0] === w[0] && v.token !== w && stem(v.token) !== stem(w) && editDistance(stem(w), stem(v.token)) <= maxDist(w.length) && Math.abs(v.token.length - w.length) <= 2);
    const targets = new Map<string, Vocab>(); for (const v of near) targets.set(`${v.kind}:${v.ref}:${v.label ?? ''}`, v);
    if (targets.size === 1) {
      const v = [...targets.values()][0]!; covered.add(w);
      const newPhrase = (phrase: string, token: string): string => phrase.toLowerCase().split(/\s+/).map((x) => (x.replace(/[^a-z0-9]/g, '') === token ? w : x)).join(' ');
      // the phrase of the target whose OTHER words also occur in the questions that had the word (else the first phrase containing the token)
      const qs = (examples.get(w) ?? []).map((q) => q.toLowerCase());
      const pool = near.filter((x) => x.kind === v.kind && x.ref === v.ref && x.label === v.label).map((x) => x.phrase);
      const best = [...new Set(pool)].map((p) => ({ p, hit: p.toLowerCase().split(/[^a-z0-9]+/).filter((t) => t && t !== v.token && !STOP.has(t)).filter((t) => qs.some((q) => q.includes(t))).length })).sort((a, b) => b.hit - a.hit)[0]!.p;
      const synonym = newPhrase(best, v.token);
      const input: ProposalInput = v.kind === 'value'
        ? { kind: 'add_value_alias', target: `dimension:${v.ref}`, change: { value: v.label!, alias: w }, reason: `"${w}" was not understood in ${n} questions and is one edit from "${v.token}", a spelling of ${v.ref} = ${v.label}`, by: 'usage', evidence: { questions: examples.get(w) ?? [], count: n, rule: 'near-spelling' } }
        : { kind: 'add_synonym', target: `${v.kind}:${v.ref}`, change: { synonym }, reason: `"${w}" was not understood in ${n} questions and is one edit from "${v.token}" in the ${v.kind} ${v.ref} ("${best}")`, by: 'usage', evidence: { questions: examples.get(w) ?? [], count: n, rule: 'near-spelling' } };
      found.push({ input, count: n, rule: 'near-spelling', word: w });
    } else if (targets.size > 1) { covered.add(w); gaps.push({ word: w, count: n, examples: examples.get(w) ?? [], note: `could be ${[...targets.values()].slice(0, 4).map((x) => `${x.kind} ${x.ref}${x.label ? `=${x.label}` : ''} ("${x.token}")`).join(' or ')}: no proposal, choose one yourself` }); }
  }
  // R2 rephrase pairs
  const votes = new Map<string, Map<string, Array<[string, string]>>>(); // word -> metric -> [failure question, success question]
  for (let i = 0; i + 1 < lines.length; i++) {
    const a = lines[i]!; const b = lines[i + 1]!; const wa = unknownWords(a.ignored);
    if (!failures.includes(a) || wa.length !== 1 || b.status !== 'ok' || b.ignored?.length || !b.semanticQuery?.metric || !ownEntry(ont.metrics, b.semanticQuery.metric)) continue;
    const dt = Date.parse(b.at) - Date.parse(a.at); if (!(dt >= 0 && dt <= 10 * 60_000)) continue;
    const ta = new Set((a.question ?? '').toLowerCase().match(/[a-z0-9]+/g) ?? []); const tb = new Set((b.question ?? '').toLowerCase().match(/[a-z0-9]+/g) ?? []);
    const metricTokens = new Set(phraseSet(ont, 'metric', b.semanticQuery.metric).flatMap((p) => p.split(/[^a-z0-9]+/)).filter((t) => t.length >= 3 && !STOP.has(t)));
    const newInB = [...tb].filter((t) => !ta.has(t) && metricTokens.has(t)); const shared = [...tb].filter((t) => ta.has(t) && !STOP.has(t) && !FILLER.has(t) && t !== wa[0] && !/^\d/.test(t));
    if (!newInB.length || !shared.length) continue;
    const m = votes.get(wa[0]!) ?? new Map<string, Array<[string, string]>>(); const arr = m.get(b.semanticQuery.metric) ?? []; arr.push([a.question!, b.question!]); m.set(b.semanticQuery.metric, arr); votes.set(wa[0]!, m);
  }
  for (const [w, byMetric] of [...votes.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
    if (covered.has(w) || understood.has(w)) continue; const total = [...byMetric.values()].reduce((s, x) => s + x.length, 0);
    if (byMetric.size !== 1 || total < minCount) continue;
    const [metric, pairs] = [...byMetric.entries()][0]!; if (phraseSet(ont, 'metric', metric).includes(w)) continue; covered.add(w);
    found.push({ word: w, count: total, rule: 'rephrase-pair', input: { kind: 'add_synonym', target: `metric:${metric}`, change: { synonym: w }, reason: `"${w}" was not understood, and ${total} times the next question (a rephrase, within 10 minutes) was answered by metric ${metric}`, by: 'usage', evidence: { questions: pairs.slice(0, 5).map(([x, y]) => `${x}  ->  ${y}`), count: total, rule: 'rephrase-pair' } } });
  }
  // gaps: the rest
  for (const [w, n] of [...count.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))) if (n >= minCount && !covered.has(w) && !understood.has(w)) gaps.push({ word: w, count: n, examples: examples.get(w) ?? [] });
  const other = new Map<string, { n: number; ex: string[]; reason: string; missing: string[] }>();
  for (const e of lines.filter((x) => x.status === 'unanswerable' && !unmatchedLine(x) && !unused(x))) { const k = `${e.reason}|${(e.missing ?? []).join(',')}`; const g = other.get(k) ?? { n: 0, ex: [], reason: e.reason ?? 'unanswerable', missing: e.missing ?? [] }; g.n++; if (g.ex.length < 5 && !g.ex.includes(e.question!)) g.ex.push(e.question!); other.set(k, g); }
  for (const g of [...other.values()].sort((a, b) => b.n - a.n)) if (g.n >= minCount) gaps.push({ reason: g.reason, missing: g.missing, count: g.n, examples: g.ex, note: 'the data cannot answer this (a table, a column or a time column is missing)' });
  const amb = new Map<string, { n: number; chosen: Record<string, number> }>();
  for (const e of lines.filter((x) => x.status === 'ambiguous')) { const k = (e.ambiguousBetween ?? []).join(' | ') || e.question!; const g = amb.get(k) ?? { n: 0, chosen: {} }; g.n++; amb.set(k, g); }
  for (const e of lines.filter((x) => x.choices)) for (const [mention, id] of Object.entries(e.choices!)) { const g = [...amb.entries()].find(([k]) => k.split(' | ').includes(id)); if (g) g[1].chosen[`${mention}=${id}`] = (g[1].chosen[`${mention}=${id}`] ?? 0) + 1; }
  const ambiguities = [...amb.entries()].map(([mention, g]) => ({ mention, count: g.n, chosen: g.chosen })).sort((a, b) => b.count - a.count);

  // raise them (or only report): the highest count first
  const file = proposalsFile(src.ontologyFile); const known = new Map<string, ProposalState>(readProposals(file).map((p) => [p.id, p]));
  const proposals: LearnResult['proposals'] = []; let written = false;
  for (const f of found.sort((a, b) => b.count - a.count || a.word.localeCompare(b.word))) {
    const base = proposalFromInput(f.input); const id = proposalId(base.kind, base.target, base.change); const prior = known.get(id);
    const row = { id, kind: base.kind, target: base.target, change: base.change, reason: base.reason, count: f.count, rule: f.rule };
    if (prior) { proposals.push({ ...row, status: prior.status === 'rejected' ? 'rejected-before' : 'exists' }); continue; }
    if (checkChange(ont, base).problems.length) continue;
    if (o.dryRun) { proposals.push({ ...row, status: 'would-raise' }); continue; }
    const r = propose(src.name, f.input, o); written = written || r.raised; proposals.push({ ...row, status: r.raised ? 'raised' : r.state.status === 'rejected' ? 'rejected-before' : 'exists' });
  }
  return { source: src.name, auditFile, ontologyRevision: ont.revision ?? 0, minCount, stats, proposals, gaps, ambiguities, written };
}

export function formatLearn(r: LearnResult): string {
  const L = [`Usage of "${r.source}": ${r.stats.lines} questions recorded (${r.auditFile}); ${r.stats.considered} could not be fully answered (${r.stats.failures.noMetric} matched no metric, ${r.stats.failures.partial} partial), ${r.stats.failures.ambiguous} ambiguous, ${r.stats.failures.otherUnanswerable} unanswerable for another reason. Words counted from ${r.minCount} uses.`];
  L.push('', r.proposals.length ? `Proposals (${r.proposals.filter((p) => p.status === 'raised').length} new${r.proposals.some((p) => p.status === 'would-raise') ? `, ${r.proposals.filter((p) => p.status === 'would-raise').length} would be raised: dry run` : ''}):` : 'Proposals: none.');
  for (const p of r.proposals) L.push(`  ${p.id}  [${p.status}]  ${p.kind}  ${p.target}  ${JSON.stringify(p.change)}   (${p.rule}, ${p.count}x)`, `      ${p.reason}`);
  if (r.gaps.length) { L.push('', 'Gaps (asked repeatedly, no plausible target: the data or the definitions do not cover them):'); for (const g of r.gaps) L.push(`  ${g.word ? `"${g.word}"` : `${g.reason}: ${(g.missing ?? []).join(', ')}`}  ${g.count}x${g.note ? `  — ${g.note}` : ''}`, ...g.examples.slice(0, 2).map((x) => `      e.g. "${x}"`)); }
  if (r.ambiguities.length) { L.push('', 'Ambiguous questions:'); for (const a of r.ambiguities) L.push(`  ${a.mention}  ${a.count}x${Object.keys(a.chosen).length ? `   chosen: ${Object.entries(a.chosen).map(([k, n]) => `${k} (${n}x)`).join(', ')}` : ''}`); }
  const pend = r.proposals.filter((p) => p.status === 'raised');
  L.push('', pend.length ? `Nothing was changed in the ontology. Review: nexus-ontology proposals ${r.source}   then: nexus-ontology review ${r.source} <id> --accept | --reject   (or: --accept-all --kind add_synonym)` : r.proposals.some((p) => p.status === 'would-raise') ? 'Dry run: nothing was written.' : 'Nothing new to review.');
  return L.join('\n');
}
