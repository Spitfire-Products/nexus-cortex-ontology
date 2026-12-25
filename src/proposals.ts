// SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Spitfire-Commercial
// Copyright (c) 2025-2026 Spitfire Products. See LICENSE and LICENSE-COMMERCIAL.md.
/**
 * Proposals with human review (0.2.0). An agent (or `learn`, from usage) may only DRAFT a change: it is appended to `<ontology>.proposals.jsonl` and NOTHING in the
 * ontology changes. A person accepts it (`nexus-ontology review <source> <id> --accept`), which applies the change to the ontology file atomically with trust
 * `reviewed`, validates the result with the package's own validator, bumps the revision and records who and when; or rejects it, and the same proposal is not raised again.
 *
 * The file is APPEND-ONLY: a proposal is one line (`type: "proposal"`, status pending); a review is one more line (`type: "review"`, same `id`). The state of a
 * proposal is its proposal line folded with its latest review line.
 */
import fs from 'node:fs';
import type { Ontology } from './types.js';
import { OntologyError, validateOntology } from './ontology.js';
import { SetupError, needWritable, withLock, type Common } from './setup.js';
import { appendJsonl, canonicalJson, readJsonl, sha256, siblingPath } from './lineage.js';
import { defaultWho, mutateOntology, resolveSource, type Json, type MutateOptions } from './mutate.js';
import { contentTokens, ownEntry } from './util.js';

export const PROPOSAL_KINDS = ['add_synonym', 'add_value_alias', 'add_metric', 'add_join', 'add_dimension', 'edit_description'] as const;
export type ProposalKind = (typeof PROPOSAL_KINDS)[number];
export type ProposalStatus = 'pending' | 'accepted' | 'rejected';
export const MAX_PENDING = 100; const MAX_CHANGE_BYTES = 8000; const MAX_TEXT = 500;

export interface ProposalEvidence { /** question texts that led to it (at most 10, 200 characters each) */ questions?: string[]; /** how many times */ count?: number; /** the `learn` rule that produced it */ rule?: string; /** audit line ids */ auditIds?: string[]; [k: string]: unknown }
export interface ProposalInput { kind: string; /** `metric:<id>`, `dimension:<id>`, `entity:<id>`, `join:<id>`, or `ontology` */ target: string; /** the exact change (see README "Proposals and review") */ change: Record<string, unknown>; reason: string; evidence?: ProposalEvidence; /** `agent`, `usage`, or a person's name */ by?: string }
export interface Proposal { type: 'proposal'; id: string; when: string; by: string; kind: ProposalKind; target: string; change: Record<string, unknown>; reason: string; evidence?: ProposalEvidence; status: 'pending' }
export interface ProposalState extends Omit<Proposal, 'status' | 'type'> { status: ProposalStatus; reviewedBy?: string; reviewedAt?: string; note?: string; /** the ontology revision an accepted change produced */ revision?: number }
interface ReviewLine { type: 'review'; id: string; when: string; by: string; status: 'accepted' | 'rejected'; note?: string; revision?: number }

export const proposalsFile = (ontologyFile: string): string => siblingPath(ontologyFile, 'proposals');
/** Fold the file: proposals in the order raised, each with its latest review. */
export function readProposals(file: string): ProposalState[] {
  const lines = readJsonl<Proposal | ReviewLine>(file); const out = new Map<string, ProposalState>();
  for (const l of lines) {
    if (l.type === 'proposal' && typeof l.id === 'string' && !out.has(l.id)) { const { type: _t, status: _s, ...rest } = l; out.set(l.id, { ...rest, status: 'pending' }); }
    else if (l.type === 'review' && out.has(l.id)) { const p = out.get(l.id)!; p.status = l.status; p.reviewedBy = l.by; p.reviewedAt = l.when; if (l.note !== undefined) p.note = l.note; if (l.revision !== undefined) p.revision = l.revision; }
  }
  return [...out.values()];
}
export const proposalId = (kind: string, target: string, change: unknown): string => 'p-' + sha256(canonicalJson({ kind, target, change })).slice(0, 8);

// ───────────── applying a change to the parsed ontology JSON ─────────────
const isObj = (v: unknown): v is Json => !!v && typeof v === 'object' && !Array.isArray(v);
const str = (v: unknown, what: string, max = 120): string => { if (typeof v !== 'string' || !v.trim()) throw new SetupError('invalid-proposal', `${what} must be a non-empty string.`); if (v.length > max) throw new SetupError('invalid-proposal', `${what} is too long (${max} characters at most).`); return v.trim(); };
const norm = (s: string): string => s.toLowerCase().replace(/\s+/g, ' ').trim();
const humanize = (s: string): string => s.replace(/_/g, ' ');
const targetOf = (t: string): { kind: 'entity' | 'metric' | 'dimension' | 'join' | 'ontology'; id: string } => {
  if (String(t).trim() === 'ontology') return { kind: 'ontology', id: '' };
  const m = /^(entity|metric|dimension|join)[.:](.+)$/.exec(String(t).trim()); if (!m) throw new SetupError('invalid-proposal', `target "${t}" must be metric:<id>, dimension:<id>, entity:<id>, join:<id> or ontology.`);
  return { kind: m[1] as 'entity' | 'metric' | 'dimension' | 'join', id: m[2]! };
};
/** ids, values and aliases come from an agent: never a key that means something to JavaScript objects */
const UNSAFE_KEY = /^(__proto__|constructor|prototype)$/;
const BUCKET = { entity: 'entities', metric: 'metrics', dimension: 'dimensions', join: 'joins' } as const;
const phrasesOf = (id: string, d: Json): string[] => [...(Array.isArray(d['synonyms']) ? d['synonyms'] as string[] : []), humanize(id), ...(typeof d['label'] === 'string' ? [d['label'] as string] : [])].map(norm);
/** Mark an EDITED existing definition: a certification no longer vouches for what changed, so it drops to reviewed. */
function edited(def: Json, note: string[], ref: string): void { if (def['trust'] === 'certified') { def['trust'] = 'reviewed'; delete def['certifiedBy']; delete def['certifiedAt']; note.push(`${ref} was certified; the change cleared the certification (it is now reviewed). Certify it again if the change is right.`); } }

/** Apply one proposal to the parsed ontology JSON, in place. Returns notes for the person (conflicts, a cleared certification). Throws SetupError `invalid-proposal`. */
export function applyChange(raw: Json, p: { kind: string; target: string; change: Record<string, unknown> }): string[] {
  const notes: string[] = []; const t = targetOf(p.target); const c = p.change;
  if (!isObj(c)) throw new SetupError('invalid-proposal', 'change must be an object.');
  const bucket = (k: keyof typeof BUCKET): Json => { const b = raw[BUCKET[k]] ??= {}; return b as Json; };
  if (UNSAFE_KEY.test(t.id)) throw new SetupError('invalid-proposal', `"${t.id}" is not a usable id.`);
  const existing = (): Json => { if (t.kind === 'ontology') return raw; const b = raw[BUCKET[t.kind]] as Json | undefined; const d = b && Object.prototype.hasOwnProperty.call(b, t.id) ? b[t.id] : undefined; if (!isObj(d)) throw new SetupError('invalid-proposal', `there is no ${t.kind} "${t.id}" in this ontology.`); return d; };
  switch (p.kind) {
    case 'add_synonym': {
      if (t.kind !== 'metric' && t.kind !== 'dimension' && t.kind !== 'entity') throw new SetupError('invalid-proposal', 'add_synonym targets a metric, a dimension or an entity.');
      const syn = str(c['synonym'], 'change.synonym', 80); const d = existing();
      if (phrasesOf(t.id, d).includes(norm(syn))) throw new SetupError('invalid-proposal', `"${syn}" already names ${t.kind} ${t.id}.`);
      const excluded = (raw['governance'] as Json | undefined)?.['excludeTerms']; if (Array.isArray(excluded) && excluded.some((x) => contentTokens(String(x)).join(' ') && contentTokens(syn).join(' ').includes(contentTokens(String(x)).join(' ')))) throw new SetupError('invalid-proposal', `"${syn}" contains a term that governance excludes from this ontology.`);
      d['synonyms'] = [...(Array.isArray(d['synonyms']) ? d['synonyms'] : []), syn]; edited(d, notes, `${t.kind} ${t.id}`);
      if (t.kind === 'metric') for (const [oid, om] of Object.entries(raw['metrics'] as Json)) if (oid !== t.id && isObj(om) && phrasesOf(oid, om).includes(norm(syn))) notes.push(`"${syn}" is also a phrase of metric ${oid}: a question that uses exactly these words is ambiguous between the two unless one is certified (the more trusted wins).`);
      return notes;
    }
    case 'add_value_alias': {
      if (t.kind !== 'dimension') throw new SetupError('invalid-proposal', 'add_value_alias targets a dimension.');
      const d = existing(); if (d['type'] !== 'string') throw new SetupError('invalid-proposal', `dimension ${t.id} is not a string dimension: value spellings apply to text columns.`);
      const value = str(c['value'], 'change.value'); const alias = str(c['alias'], 'change.alias'); if (UNSAFE_KEY.test(value) || UNSAFE_KEY.test(alias)) throw new SetupError('invalid-proposal', 'that value or alias is not usable.');
      const values = (d['values'] = isObj(d['values']) ? d['values'] : {}) as Json; const canon = (values['canonical'] = isObj(values['canonical']) ? values['canonical'] : {}) as Json;
      const all = Object.entries(canon).flatMap(([k, v]) => [k, ...(Array.isArray(v) ? v : [])]).map((x) => norm(String(x)));
      if (all.includes(norm(alias))) throw new SetupError('invalid-proposal', `"${alias}" is already a spelling of a value of ${t.id}.`);
      const before = ownEntry(canon, value); canon[value] = [...(Array.isArray(before) ? before : []), alias]; edited(d, notes, `dimension ${t.id}`); return notes;
    }
    case 'add_metric': case 'add_dimension': case 'add_join': {
      const want = p.kind === 'add_metric' ? 'metric' : p.kind === 'add_dimension' ? 'dimension' : 'join'; if (t.kind !== want) throw new SetupError('invalid-proposal', `${p.kind} targets ${want}:<new id>.`);
      if (!/^[A-Za-z_][A-Za-z0-9_.]*$/.test(t.id)) throw new SetupError('invalid-proposal', `"${t.id}" is not a usable id.`);
      const def = c[want]; if (!isObj(def)) throw new SetupError('invalid-proposal', `change.${want} must be the definition (an object).`);
      const b = bucket(want); if (ownEntry(b, t.id) !== undefined) throw new SetupError('invalid-proposal', `${want} "${t.id}" already exists: propose an edit, not an addition.`);
      const copy = JSON.parse(JSON.stringify(def)) as Json; for (const k of ['certifiedBy', 'certifiedAt', 'unreviewed']) delete copy[k]; copy['trust'] = 'reviewed'; b[t.id] = copy; return notes;
    }
    case 'edit_description': {
      const text = str(c['description'], 'change.description', MAX_TEXT); const d = existing(); d['description'] = text; if (t.kind !== 'ontology') edited(d, notes, `${t.kind} ${t.id}`); return notes;
    }
    default: throw new SetupError('invalid-proposal', `unknown kind "${p.kind}". Kinds: ${PROPOSAL_KINDS.join(', ')}.`);
  }
}

/** Would this change leave a valid ontology? The problems, or [] (a dry run on a copy; nothing is written). */
export function checkChange(ontology: Ontology, p: { kind: string; target: string; change: Record<string, unknown> }): { problems: string[]; notes: string[] } {
  const raw = JSON.parse(JSON.stringify(ontology)) as Json;
  try { const notes = applyChange(raw, p); validateOntology(JSON.parse(JSON.stringify(raw))); return { problems: [], notes }; }
  catch (e) { return { problems: e instanceof OntologyError ? e.issues : [(e as Error).message], notes: [] }; }
}

// ───────────── raising a proposal ─────────────
export interface ProposeResult { id: string; /** false when it was not (re)raised: it exists already, or the same one was rejected */ raised: boolean; state: ProposalState; message: string; file: string; notes: string[] }
export function proposalFromInput(i: ProposalInput): Omit<Proposal, 'id' | 'when'> {
  if (!PROPOSAL_KINDS.includes(i.kind as ProposalKind)) throw new SetupError('invalid-proposal', `kind must be one of ${PROPOSAL_KINDS.join(', ')}.`);
  const target = str(i.target, 'target', 160); targetOf(target);
  if (!isObj(i.change)) throw new SetupError('invalid-proposal', 'change must be an object.');
  if (Buffer.byteLength(JSON.stringify(i.change)) > MAX_CHANGE_BYTES) throw new SetupError('invalid-proposal', `change is too large (${MAX_CHANGE_BYTES} bytes at most).`);
  const reason = str(i.reason, 'reason', MAX_TEXT);
  let evidence: ProposalEvidence | undefined;
  if (i.evidence !== undefined) {
    if (!isObj(i.evidence)) throw new SetupError('invalid-proposal', 'evidence must be an object.');
    const e = i.evidence; evidence = { ...(Array.isArray(e.questions) ? { questions: e.questions.slice(0, 10).map((q) => String(q).slice(0, 200)) } : {}), ...(typeof e.count === 'number' && Number.isFinite(e.count) ? { count: e.count } : {}), ...(typeof e.rule === 'string' ? { rule: e.rule.slice(0, 80) } : {}), ...(Array.isArray(e.auditIds) ? { auditIds: e.auditIds.slice(0, 20).map((x) => String(x).slice(0, 40)) } : {}) };
  }
  return { type: 'proposal', by: str(i.by ?? 'agent', 'by', 60), kind: i.kind as ProposalKind, target, change: i.change, reason, ...(evidence ? { evidence } : {}), status: 'pending' };
}
/** Append a proposal for a source. NOTHING in the ontology changes. */
export function propose(source: string | undefined, input: ProposalInput, o: Common & { now?: Date } = {}): ProposeResult {
  const env = o.env ?? process.env; needWritable(env, 'record a proposal');
  const src = resolveSource(source, o); const file = proposalsFile(src.ontologyFile); const base = proposalFromInput(input);
  const id = proposalId(base.kind, base.target, base.change); const known = readProposals(file).find((p) => p.id === id);
  if (known) return { id, raised: false, state: known, file, notes: [], message: known.status === 'rejected' ? `This proposal was rejected${known.reviewedBy ? ` by ${known.reviewedBy}` : ''}${known.note ? `: ${known.note}` : ''}; it is not raised again.` : known.status === 'accepted' ? 'This change was already accepted and applied.' : `It is already waiting for review (proposal ${id}).` };
  const ont = JSON.parse(readOntologyText(src.ontologyFile)) as Ontology; const chk = checkChange(ont, base);
  if (chk.problems.length) throw new SetupError('invalid-proposal', `The proposed change would not be valid, so it was not recorded:\n - ${chk.problems.join('\n - ')}`);
  if (readProposals(file).filter((p) => p.status === 'pending').length >= MAX_PENDING) throw new SetupError('too-many-proposals', `${MAX_PENDING} proposals are already waiting for review. A person should review them (nexus-ontology proposals ${src.name}) before more are added.`);
  const { status: _s, ...rest } = base; const line: Proposal = { ...rest, status: 'pending', id, when: (o.now ?? new Date()).toISOString() } as Proposal;
  appendJsonl(file, line);
  const { type: _ty, ...restNoType } = rest; const state: ProposalState = { ...restNoType, id, when: line.when, status: 'pending' };
  return { id, raised: true, state, file, notes: chk.notes, message: `Proposal ${id} recorded. Nothing in the ontology changed. A person must review it: nexus-ontology review ${src.name} ${id} --accept   (or --reject --note "why")` };
}
function readOntologyText(file: string): string { try { return fs.readFileSync(file, 'utf8'); } catch (e) { throw new SetupError('invalid-draft', `The ontology file ${file} cannot be read (${(e as Error).message}).`); } }

export interface ProposalList { source: string; file: string; ontologyRevision: number; proposals: ProposalState[]; counts: Record<ProposalStatus, number> }
export function listProposals(source: string | undefined, o: Common & { status?: ProposalStatus | 'all' } = {}): ProposalList {
  const src = resolveSource(source, o); const file = proposalsFile(src.ontologyFile); const all = readProposals(file);
  let revision = 0; try { revision = (JSON.parse(fs.readFileSync(src.ontologyFile, 'utf8')) as { revision?: number }).revision ?? 0; } catch { /* unreadable: 0 */ }
  const want = o.status ?? 'pending';
  return { source: src.name, file, ontologyRevision: revision, proposals: want === 'all' ? all : all.filter((p) => p.status === want), counts: { pending: all.filter((p) => p.status === 'pending').length, accepted: all.filter((p) => p.status === 'accepted').length, rejected: all.filter((p) => p.status === 'rejected').length } };
}

// ───────────── review ─────────────
export interface ReviewResult { id: string; decision: 'accepted' | 'rejected'; source: string; kind: ProposalKind; target: string; by: string; note?: string; revision?: number; revisionBefore?: number; hashAfter?: string; notes: string[]; changelog?: string }
export async function reviewProposal(source: string | undefined, id: string, o: Common & { decision: 'accept' | 'reject'; by?: string; note?: string; now?: Date }): Promise<ReviewResult> {
  const env = o.env ?? process.env; needWritable(env, 'review a proposal');
  const src = resolveSource(source, o); const file = proposalsFile(src.ontologyFile); const by = o.by?.trim() || defaultWho(env); const when = (o.now ?? new Date()).toISOString();
  const find = (): ProposalState => {
    const list = readProposals(file); const byPrefix = list.filter((x) => x.id.startsWith(id)); const p = list.find((x) => x.id === id) ?? (byPrefix.length === 1 ? byPrefix[0] : undefined);
    if (!p) throw new SetupError('proposal-not-found', `No proposal "${id}" for "${src.name}". nexus-ontology proposals ${src.name} --status all lists them.`);
    if (p.status !== 'pending') throw new SetupError('proposal-closed', `Proposal ${p.id} was already ${p.status}${p.reviewedBy ? ` by ${p.reviewedBy}` : ''}.`);
    return p;
  };
  if (o.decision === 'reject') {
    // under the same lock as an accept, so a reject and an accept of one proposal cannot both be written
    const p = await withLock(src.ontologyFile, () => { const q = find(); appendJsonl(file, { type: 'review', id: q.id, when, by, status: 'rejected', ...(o.note ? { note: o.note.slice(0, MAX_TEXT) } : {}) } satisfies ReviewLine); return q; });
    return { id: p.id, decision: 'rejected', source: src.name, kind: p.kind, target: p.target, by, ...(o.note ? { note: o.note } : {}), notes: [] };
  }
  let p!: ProposalState; let notes: string[] = []; let revision: number | undefined;
  const opts: MutateOptions = { who: by, what: `accept proposal ${id}`, now: o.now ?? new Date(),
    afterWrite: (r) => { revision = r.revisionAfter; appendJsonl(file, { type: 'review', id: p.id, when, by, status: 'accepted', revision: r.revisionAfter, ...(o.note ? { note: o.note.slice(0, MAX_TEXT) } : {}) } satisfies ReviewLine); } };
  // the proposal is looked up INSIDE the lock (two reviewers cannot both accept it); its details go into the changelog line that mutateOntology writes
  const res = await mutateOntology(src.ontologyFile, opts, (raw) => { p = find(); notes = applyChange(raw, p); opts.what = `accept proposal ${p.id}: ${p.kind} ${p.target}`; opts.detail = { action: 'accept', proposal: p.id, kind: p.kind, target: p.target, change: p.change, reason: p.reason, proposedBy: p.by, ...(o.note ? { note: o.note } : {}) }; return notes; });
  return { id: p.id, decision: 'accepted', source: src.name, kind: p.kind, target: p.target, by, ...(o.note ? { note: o.note } : {}), ...(revision !== undefined ? { revision } : {}), revisionBefore: res.revisionBefore, hashAfter: res.hashAfter, notes, changelog: res.changelog };
}
export interface AcceptAllResult { accepted: ReviewResult[]; failed: Array<{ id: string; error: string }>; skipped: number }
/** Scripted use: accept every pending proposal of ONE kind (the kind is required: there is no "accept everything"). */
export async function acceptAll(source: string | undefined, o: Common & { kind: string; by?: string; note?: string; now?: Date }): Promise<AcceptAllResult> {
  if (!PROPOSAL_KINDS.includes(o.kind as ProposalKind)) throw new SetupError('bad-argument', `--accept-all needs --kind <${PROPOSAL_KINDS.join('|')}>: there is no way to accept every kind at once.`);
  const list = listProposals(source, { ...o, status: 'pending' }); const accepted: ReviewResult[] = []; const failed: Array<{ id: string; error: string }> = [];
  const mine = list.proposals.filter((p) => p.kind === o.kind);
  for (const p of mine) { try { accepted.push(await reviewProposal(source, p.id, { ...o, decision: 'accept' })); } catch (e) { failed.push({ id: p.id, error: (e as Error).message }); } }
  return { accepted, failed, skipped: list.proposals.length - mine.length };
}

// ───────────── presentation ─────────────
export function formatProposals(l: ProposalList): string {
  const L = [`Proposals for "${l.source}" (ontology revision ${l.ontologyRevision}): ${l.counts.pending} pending, ${l.counts.accepted} accepted, ${l.counts.rejected} rejected.   file: ${l.file}`];
  for (const p of l.proposals) {
    L.push('', `  ${p.id}  [${p.status}]  ${p.kind}  ${p.target}   (by ${p.by}, ${p.when})`, `      change: ${JSON.stringify(p.change)}`, `      why: ${p.reason}`);
    if (p.evidence?.questions?.length) L.push(`      evidence${p.evidence.count !== undefined ? ` (${p.evidence.count}x)` : ''}${p.evidence.rule ? ` [${p.evidence.rule}]` : ''}: ${p.evidence.questions.slice(0, 3).map((q) => `"${q}"`).join('; ')}`);
    if (p.status !== 'pending') L.push(`      ${p.status} by ${p.reviewedBy ?? '?'} ${p.reviewedAt ?? ''}${p.note ? ` — ${p.note}` : ''}${p.revision !== undefined ? ` (revision ${p.revision})` : ''}`);
    else L.push(`      accept: nexus-ontology review ${l.source} ${p.id} --accept      reject: nexus-ontology review ${l.source} ${p.id} --reject --note "why"`);
  }
  if (!l.proposals.length) L.push('', l.counts.pending ? '  (none with that status)' : '  Nothing is waiting for review. Proposals come from the agent (data_propose) and from usage: nexus-ontology learn ' + l.source);
  return L.join('\n');
}
export const formatReview = (r: ReviewResult): string => r.decision === 'rejected'
  ? `Rejected proposal ${r.id} (${r.kind} ${r.target}) by ${r.by}${r.note ? `: ${r.note}` : ''}. It will not be raised again.`
  : `Accepted proposal ${r.id} (${r.kind} ${r.target}) by ${r.by}. Ontology revision ${r.revisionBefore} -> ${r.revision}; logged in ${r.changelog}.${r.notes.length ? '\n' + r.notes.map((n) => `  note: ${n}`).join('\n') : ''}`;
