// SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Spitfire-Commercial
// Copyright (c) 2025-2026 Spitfire Products. See LICENSE and LICENSE-COMMERCIAL.md.
/**
 * Replay (0.2.0): re-run a logged question and say whether the definitions differ from the ones it was answered with (revision + content hash) and whether the
 * result is the same. Read-only like every question; the replay itself is not written to the audit file. `logged: true` runs it against the snapshot of the logged
 * revision (kept beside the ontology whenever a revision is replaced) so that only the DATA can differ.
 */
import fs from 'node:fs';
import path from 'node:path';
import type { Answer, Ontology } from './types.js';
import { auditFileFor, openEngine } from './config.js';
import { SetupError, type Common } from './setup.js';
import { resolveSource } from './mutate.js';
import { ontologyHash, readJsonl, resultHashOf, revisionsDir } from './lineage.js';
import { validateOntology } from './ontology.js';
import type { AuditEntry } from './engine.js';

export interface ReplayResult {
  source: string; entry: { line: number; id?: string; at: string; question: string | null; status: string; ontologyRevision?: number; ontologyHash?: string };
  ranAgainst: 'current' | 'logged'; currentRevision: number; currentHash: string; revisionDiffers: boolean | null; definitionsDiffer: boolean | null; sameResult: boolean | null;
  verdict: string; notes: string[]; answer: Answer;
}

/** `ref`: a 1-based line number of the audit file, an audit id (or a unique prefix of it), or `last`. */
export async function replay(source: string | undefined, ref: string, o: Common & { logged?: boolean } = {}): Promise<ReplayResult> {
  const env = o.env ?? process.env; const src = resolveSource(source, o); const auditFile = auditFileFor(src.cfg, src.entry, env);
  if (!auditFile || !fs.existsSync(auditFile)) throw new SetupError('no-audit', `There is no audit file for "${src.name}" yet, so there is nothing to replay.`);
  const all = readJsonl<AuditEntry>(auditFile).map((e, i) => ({ e, line: i + 1 })).filter((x) => !x.e.source || x.e.source === src.name);
  if (!all.length) throw new SetupError('no-audit', `The audit file ${auditFile} has no questions for "${src.name}".`);
  const want = String(ref).trim();
  const hit = want === 'last' ? all[all.length - 1] : /^\d+$/.test(want) ? all.find((x) => x.line === Number(want)) : (all.find((x) => x.e.id === want) ?? (all.filter((x) => x.e.id?.startsWith(want)).length === 1 ? all.find((x) => x.e.id?.startsWith(want)) : undefined));
  if (!hit) throw new SetupError('bad-argument', `No audit line "${ref}" for "${src.name}". Give a line number (1-${all[all.length - 1]!.line}), an id from the audit file, or "last".`);
  const e = hit.e; if (e.question === null && !e.semanticQuery) throw new SetupError('bad-argument', `Audit line ${hit.line} has neither a question nor a semantic query: nothing to replay.`);

  const notes: string[] = []; let override: Ontology | undefined;
  const current = JSON.parse(fs.readFileSync(src.ontologyFile, 'utf8')) as Ontology; const currentHash = ontologyHash(current); const currentRevision = current.revision ?? 0;
  const known = e.ontologyHash !== undefined;
  const differ = known ? e.ontologyHash !== currentHash : null;
  let ranAgainst: 'current' | 'logged' = 'current';
  if (o.logged && known && differ) {
    const snap = path.join(revisionsDir(src.ontologyFile), `${e.ontologyRevision ?? 0}.json`);
    try { const old = validateOntology(JSON.parse(fs.readFileSync(snap, 'utf8'))); if (ontologyHash(old) === e.ontologyHash) { override = old; ranAgainst = 'logged'; } else notes.push(`The snapshot of revision ${e.ontologyRevision} does not match the logged hash, so today's definitions were used.`); }
    catch { notes.push(`No snapshot of revision ${e.ontologyRevision ?? 0} is kept (changes made before 0.2.0 leave none), so today's definitions were used.`); }
  } else if (o.logged && !known) notes.push('This line was logged by 0.1.x: it records no revision, so there is nothing to restore; today\'s definitions were used.');
  if (!e.now) notes.push('This line records no clock; "last quarter" and the like were resolved against today.');

  const engine = await openEngine(src.name, src.cfg, { cwd: o.cwd ?? process.cwd(), env, audit: false, ...(override ? { ontology: override } : {}) });
  if (e.now) engine.setNow(new Date(e.now));
  const answer = e.question !== null ? await engine.ask(e.question, { ...(e.choices ? { choices: e.choices } : {}), ...(e.allowPartial ? { allowPartial: true } : {}) }) : await engine.run(e.semanticQuery!);
  const sameResult = e.resultHash ? resultHashOf(answer) === e.resultHash : null;
  if (sameResult === null) notes.push('This line records no result hash (logged by 0.1.x), so whether the result is the same cannot be said.');
  const revs = `revision ${e.ontologyRevision ?? '?'} -> ${currentRevision}`;
  let verdict: string;
  if (ranAgainst === 'logged') verdict = sameResult === null ? `Replayed against the logged definitions (revision ${e.ontologyRevision}); the logged result is not recorded.` : sameResult ? `Reproduced: against the logged definitions (revision ${e.ontologyRevision}) the result is the same. Today's definitions differ (${revs}).` : `The data changed: against the logged definitions (revision ${e.ontologyRevision}) the result still differs from the logged one.`;
  else if (differ === null) verdict = sameResult === null ? 'Replayed against the current definitions. The line predates revisions and result hashes, so neither comparison can be made.' : sameResult ? 'The result is the same; whether the definitions differ cannot be said (no revision logged).' : 'The result differs; whether the definitions changed or the data did cannot be said (no revision logged).';
  else if (!differ) verdict = sameResult === null ? `Same definitions (revision ${currentRevision}); the logged result is not recorded.` : sameResult ? `Reproduced: same definitions (revision ${currentRevision}) and the same result.` : `The data changed: the definitions are identical (revision ${currentRevision}) but the result differs.`;
  else verdict = sameResult === null ? `The definitions changed (${revs}); the logged result is not recorded.` : sameResult ? `The definitions changed (${revs}) but the result is the same.` : `The definitions changed (${revs}) and the result differs. Run with --logged to see what the logged definitions give today.`;
  return { source: src.name, entry: { line: hit.line, ...(e.id ? { id: e.id } : {}), at: e.at, question: e.question, status: e.status, ...(e.ontologyRevision !== undefined ? { ontologyRevision: e.ontologyRevision } : {}), ...(e.ontologyHash ? { ontologyHash: e.ontologyHash } : {}) }, ranAgainst, currentRevision, currentHash, revisionDiffers: known ? (e.ontologyRevision ?? 0) !== currentRevision : null, definitionsDiffer: differ, sameResult, verdict, notes, answer };
}
export function formatReplay(r: ReplayResult): string {
  const L = [`Replay of audit line ${r.entry.line}${r.entry.id ? ` (${r.entry.id})` : ''} of "${r.source}", logged ${r.entry.at}${r.entry.ontologyRevision !== undefined ? ` at revision ${r.entry.ontologyRevision}` : ''}:`, `  question: ${r.entry.question ?? '(a structured query)'}   logged status: ${r.entry.status}`,
    `  now: status ${r.answer.status}; ${r.answer.summary}`, `  definitions: logged ${r.entry.ontologyHash?.slice(0, 12) ?? '(not recorded)'}  ${r.ranAgainst === 'logged' ? 'replayed against the logged revision' : `current ${r.currentHash.slice(0, 12)} (revision ${r.currentRevision})`}`, '', r.verdict];
  for (const n of r.notes) L.push(`  note: ${n}`);
  return L.join('\n');
}
