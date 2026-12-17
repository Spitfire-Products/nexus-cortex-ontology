// SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Spitfire-Commercial
// Copyright (c) 2025-2026 Spitfire Products. See LICENSE and LICENSE-COMMERCIAL.md.
/**
 * The ONE way the ontology file changes (0.2.0): certify, uncertify, accept a proposal and approve all go through `mutateOntology`.
 * Under a lock beside the file: read -> change -> VALIDATE with the package's own validator -> bump `revision` -> keep a snapshot of the revision being replaced
 * -> write atomically (tmp + fsync + rename) -> append one line to the changelog. A change that does not validate writes nothing.
 * Nothing here touches a user's database.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { Ontology } from './types.js';
import { OntologyError, validateOntology } from './ontology.js';
import { SetupError, locate, withLock, writeAtomic, type Common } from './setup.js';
import { loadConfig, pickSource, type OntologyConfig, type SourceEntry } from './config.js';
import { appendJsonl, ontologyHash, ontologyRevision, revisionsDir, siblingPath } from './lineage.js';

export type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

/** who to record when nobody says: the account name of the person at the keyboard (a person's own machine), else "unknown" */
export function defaultWho(env: NodeJS.ProcessEnv = process.env): string {
  const v = env['USER'] || env['USERNAME'] || env['LOGNAME']; if (v) return String(v);
  try { return os.userInfo().username || 'unknown'; } catch { return 'unknown'; }
}

export interface SourceRef { name: string; configFile: string; entry: SourceEntry; ontologyFile: string; reviewed: boolean | null; cfg: OntologyConfig }
/**
 * Find a configured source (by name, or the one a question from `cwd` would use) and its ontology FILE. A source with no ontology file (the built-in demo) has nothing to
 * curate: SetupError `no-ontology-file`.
 */
export function resolveSource(name: string | undefined, o: Common = {}): SourceRef {
  const env = o.env ?? process.env; const cwd = o.cwd ?? process.cwd();
  let want = name?.trim();
  if (!want) { const cfg = loadConfig(undefined, env, cwd); want = pickSource(cfg, cwd).name; if (!want) throw new SetupError('not-found', 'No data source is connected yet. Connect one first: nexus-ontology connect --sqlite <file> | --stdb <database>.'); }
  const { file, doc, entry } = locate(want, { env, cwd });
  const key = Object.keys(doc.sources ?? {}).find((k) => k === want || k.toLowerCase() === want!.toLowerCase()) ?? want;
  if (!entry.ontology) throw new SetupError('no-ontology-file', `"${key}" has no ontology file (it uses built-in definitions), so there is nothing to certify, review or learn into. Connect your own database to get one: nexus-ontology connect --sqlite <file> | --stdb <database>.`);
  const ontologyFile = path.resolve(path.dirname(file), entry.ontology);
  const cfg = loadConfig(file, env, cwd);
  return { name: key, configFile: file, entry, ontologyFile, reviewed: typeof entry.reviewed === 'boolean' ? entry.reviewed : null, cfg };
}

export interface MutateOptions {
  /** who made the change (recorded in the changelog) */ who: string;
  /** one line: what changed */ what: string;
  /** more fields for the changelog line (proposal id, kind, target, change …) */ detail?: Record<string, unknown>;
  /** runs under the lock after the file is written (e.g. append the review record), with the new revision */ afterWrite?: (r: MutateResult) => void;
  now?: Date;
}
export interface MutateResult { file: string; revisionBefore: number; revisionAfter: number; hashBefore: string; hashAfter: string; changelog: string; warnings: string[] }

/** Read, change (`apply` edits the parsed JSON in place and may return warnings), validate, bump the revision, snapshot, write atomically, log. */
export async function mutateOntology(file: string, o: MutateOptions, apply: (raw: Json) => string[] | void): Promise<MutateResult> {
  return withLock(file, () => {
    let raw: Json; let text: string;
    try { text = fs.readFileSync(file, 'utf8'); raw = JSON.parse(text) as Json; } catch (e) { throw new SetupError('invalid-draft', `The ontology file ${file} cannot be read (${(e as Error).message}); nothing was changed.`); }
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new SetupError('invalid-draft', `The ontology file ${file} is not a JSON object; nothing was changed.`);
    const before = JSON.parse(text) as Json; const revisionBefore = ontologyRevision(before as unknown as Ontology); const hashBefore = ontologyHash(before as unknown as Ontology);
    const warnings = apply(raw) ?? [];
    raw['revision'] = revisionBefore + 1;
    try { validateOntology(JSON.parse(JSON.stringify(raw))); } catch (e) { throw new SetupError('invalid-draft', e instanceof OntologyError ? `The change would make ${path.basename(file)} invalid, so nothing was written:\n - ${e.issues.join('\n - ')}` : (e as Error).message); }
    // keep the revision being replaced (never overwrite an existing snapshot): `replay --logged` runs old answers against it
    const snap = path.join(revisionsDir(file), `${revisionBefore}.json`);
    try { if (!fs.existsSync(snap)) { fs.mkdirSync(path.dirname(snap), { recursive: true }); fs.writeFileSync(snap, JSON.stringify(before, null, 2) + '\n', { flag: 'wx' }); } } catch { /* a snapshot is best effort */ }
    writeAtomic(file, raw);
    const hashAfter = ontologyHash(raw as unknown as Ontology); const changelog = siblingPath(file, 'changelog');
    appendJsonl(changelog, { revision: revisionBefore + 1, when: (o.now ?? new Date()).toISOString(), who: o.who, what: o.what, ...(o.detail ?? {}), ...(warnings.length ? { warnings } : {}), hashBefore, hashAfter });
    const res: MutateResult = { file, revisionBefore, revisionAfter: revisionBefore + 1, hashBefore, hashAfter, changelog, warnings };
    o.afterWrite?.(res);
    return res;
  });
}
