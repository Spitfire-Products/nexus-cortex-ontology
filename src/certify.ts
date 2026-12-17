// SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Spitfire-Commercial
// Copyright (c) 2025-2026 Spitfire Products. See LICENSE and LICENSE-COMMERCIAL.md.
/**
 * Certify / uncertify one definition (0.2.0). Certifying is a PERSON's act: it is a CLI command (`nexus-ontology certify`, `cortex ontology certify`) and is
 * deliberately NOT an MCP tool, so an agent cannot do it. The change goes through `mutateOntology` (validated, revision bumped, changelog line, atomic write).
 */
import { SetupError, needWritable, type Common } from './setup.js';
import { defaultWho, mutateOntology, resolveSource, type Json, type MutateResult } from './mutate.js';
import { bucketOf, parseDefRef, type DefKind } from './trust.js';

export interface CertifySummary extends MutateResult { source: string; kind: DefKind; id: string; trust: 'certified' | 'unmarked'; by?: string; certifiedAt?: string }
function target(raw: Json, ref: string): { kind: DefKind; id: string; def: Json } {
  const p = parseDefRef(ref); if (!p) throw new SetupError('bad-argument', `"${ref}" is not a definition reference. Use <kind>.<id>: metric.<id>, dimension.<id>, join.<id> or entity.<id> (for example metric.waste_cost, dimension.part.material).`);
  const b = raw[bucketOf(p.kind)] as Record<string, Json> | undefined; const def = b && Object.prototype.hasOwnProperty.call(b, p.id) ? b[p.id] : undefined;   // own keys only: an id like __proto__ is not a definition
  if (!def || typeof def !== 'object') throw new SetupError('not-found', `There is no ${p.kind} "${p.id}" in this ontology. nexus-ontology describe lists the ids.`);
  return { ...p, def };
}
/** Mark a definition certified (by whom, when). A join's `unreviewed` flag is removed: certifying it is the review. */
export async function certify(source: string | undefined, ref: string, o: Common & { by?: string; now?: Date } = {}): Promise<CertifySummary> {
  const env = o.env ?? process.env; needWritable(env, 'certify a definition');
  const src = resolveSource(source, o); const by = o.by?.trim() || defaultWho(env); const at = (o.now ?? new Date()).toISOString(); let t!: { kind: DefKind; id: string };
  const r = await mutateOntology(src.ontologyFile, { who: by, what: `certify ${ref}`, detail: { action: 'certify', target: ref }, now: o.now ?? new Date() }, (raw) => {
    const x = target(raw, ref); t = x; x.def['trust'] = 'certified'; x.def['certifiedBy'] = by; x.def['certifiedAt'] = at; delete x.def['unreviewed'];
  });
  return { ...r, source: src.name, kind: t.kind, id: t.id, trust: 'certified', by, certifiedAt: at };
}
/** Remove the certification (trust, certifiedBy, certifiedAt): the definition goes back to the source's default level. */
export async function uncertify(source: string | undefined, ref: string, o: Common & { by?: string; now?: Date } = {}): Promise<CertifySummary> {
  const env = o.env ?? process.env; needWritable(env, 'uncertify a definition');
  const src = resolveSource(source, o); const by = o.by?.trim() || defaultWho(env); let t!: { kind: DefKind; id: string };
  const r = await mutateOntology(src.ontologyFile, { who: by, what: `uncertify ${ref}`, detail: { action: 'uncertify', target: ref }, now: o.now ?? new Date() }, (raw) => {
    const x = target(raw, ref); t = x;
    if (x.def['trust'] !== 'certified') throw new SetupError('not-certified', `${ref} is not certified (its trust is ${x.def['trust'] ?? 'the source default'}), so there is nothing to remove.`);
    delete x.def['trust']; delete x.def['certifiedBy']; delete x.def['certifiedAt'];
  });
  return { ...r, source: src.name, kind: t.kind, id: t.id, trust: 'unmarked' };
}
export const formatCertify = (s: CertifySummary): string => s.trust === 'certified'
  ? `Certified ${s.kind} ${s.id} in "${s.source}" (by ${s.by}, ${s.certifiedAt}). Revision ${s.revisionBefore} -> ${s.revisionAfter}; logged in ${s.changelog}. Answers that use it now report trust "certified" if nothing they use is lower.`
  : `Removed the certification of ${s.kind} ${s.id} in "${s.source}". Revision ${s.revisionBefore} -> ${s.revisionAfter}; logged in ${s.changelog}. It is back to the source's default level.`;
