// SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Spitfire-Commercial
// Copyright (c) 2025-2026 Spitfire Products. See LICENSE and LICENSE-COMMERCIAL.md.
/** Source configuration (~/.cortex/ontology.json or $ONTOLOGY_CONFIG). Credentials never live here: the stdb adapter reads the SpacetimeDB CLI token at runtime; model keys come from an env var NAME. */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { DataSource, Ontology } from './types.js';
import { OntologyEngine } from './engine.js';
import { loadOntology } from './ontology.js';
import { MemorySource } from './source.js';
import { MultiSource } from './multi.js';
import { SqliteSource } from './sqlite.js';
import { StdbHttpSource } from './stdb.js';
import { FIXTURE_NOW, PLANT_ONTOLOGY, buildPlant, fixtureTableColumns } from './fixture.js';
import { ModelPlanner, RulePlanner, type Planner } from './planner.js';
import { siblingPath } from './lineage.js';
import { ownEntry } from './util.js';

export type SourceSpec = { type: 'fixture' } | { type: 'sqlite'; path: string } | { type: 'stdb'; database: string; host?: string; tables?: string[] } | { type: 'multi'; parts: SourceSpec[] };
export interface SourceEntry {
  ontology?: string; source: SourceSpec; now?: string;
  /** Written by `connect`: false = the ontology file is an auto-drafted one nobody approved (every answer says so); true = approved. ABSENT (hand-written configs, fixtures) = no review state, answers carry no mark. */
  reviewed?: boolean; reviewedAt?: string; addedAt?: string;
  /** Written by `connect` for file sources: the directory of the database. A question asked from inside it prefers this source. */
  root?: string;
  /** 0.2.0: `false` = do not write the per-source audit file (`<ontology>.audit.jsonl`, one line per question: the input of `learn` and `replay`). */
  audit?: boolean;
  /** 0.2.3: IANA time zone this source's day, week and month words are read in (default: the config's `timezone`, else the `TZ` variable, else the system zone). */
  timezone?: string;
}
export interface OntologyConfig { sources: Record<string, SourceEntry>; default?: string; planner?: { type: 'model'; baseUrl: string; model: string; apiKeyEnv?: string } | { type: 'rules' }; auditFile?: string; /** 0.2.3: time zone for every source without its own */ timezone?: string; }

const homeOf = (env: NodeJS.ProcessEnv): string => /* CORTEX_HOME = the parent of .cortex, as in the harness and the librarian */ env['CORTEX_HOME'] || env['HOME'] || os.homedir();
/** `ONTOLOGY_NO_DEMO=1` (or true): no config means NO sources — the built-in synthetic demo is never offered. The harness sets it for the agent's in-process server. */
export const isNoDemo = (env: NodeJS.ProcessEnv = process.env): boolean => /^(1|true|yes|on)$/i.test(String(env['ONTOLOGY_NO_DEMO'] ?? '').trim());
/**
 * The config files that may answer. 0.2.1: with `ONTOLOGY_CONFIG` set it is that file and NO other (a server that keeps two data sets apart must never be answered
 * from the other one because a path was wrong); the search order (project, then home) applies only when it is not set.
 */
export const configFiles = (env: NodeJS.ProcessEnv = process.env, cwd: string = process.cwd()): string[] => (env['ONTOLOGY_CONFIG'] ? [path.resolve(cwd, env['ONTOLOGY_CONFIG'])] : [path.join(cwd, '.cortex', 'ontology.json'), path.join(homeOf(env), '.cortex', 'ontology.json')]);
export function loadConfig(file?: string, env: NodeJS.ProcessEnv = process.env, cwd: string = process.cwd()): OntologyConfig {
  // a file that was NAMED (an argument, --config, ONTOLOGY_CONFIG) has to be there: there is no falling back to another one
  const named = file ? { path: path.resolve(cwd, file), by: 'the config file given' } : env['ONTOLOGY_CONFIG'] ? { path: path.resolve(cwd, env['ONTOLOGY_CONFIG']), by: 'ONTOLOGY_CONFIG' } : undefined;
  if (named) { try { if (!fs.statSync(named.path).isFile()) throw new Error('it is not a file'); fs.accessSync(named.path, fs.constants.R_OK); } catch (e) { throw new Error(`${named.by} names ${named.path}, which ${(e as NodeJS.ErrnoException).code === 'ENOENT' ? 'does not exist' : `cannot be read (${(e as NodeJS.ErrnoException).code ?? (e as Error).message})`}. No other config is used in its place: fix the path${file ? '' : ', create it with `nexus-ontology connect`, or unset ONTOLOGY_CONFIG'}.`); } }
  for (const f of named ? [named.path] : configFiles(env, cwd)) {
    try {
      if (!fs.existsSync(f)) continue; const cfg = JSON.parse(fs.readFileSync(f, 'utf8')) as OntologyConfig;
      for (const e of Object.values(cfg.sources ?? {})) if (e.ontology && !path.isAbsolute(e.ontology)) e.ontology = path.resolve(path.dirname(path.resolve(f)), e.ontology); // relative to the config file
      return cfg;
    } catch (e) { throw new Error(`bad config ${f}: ${(e as Error).message}`); }
  }
  if (isNoDemo(env)) return { sources: {} };
  return { sources: { demo: { source: { type: 'fixture' } } }, default: 'demo' };
}
const canon = (p: string): string => { try { return fs.realpathSync(p); } catch { return path.resolve(p); } };
const inside = (outer: string, inner: string): boolean => { const r = path.relative(outer, inner); return r === '' || (!r.startsWith('..') && !path.isAbsolute(r)); };
/**
 * Which source a question uses when none is named: a source whose `root` contains `cwd` (the nearest root first), else the configured `default`,
 * else the first source. A config without any `root` (every hand-written one) therefore behaves exactly as before.
 */
export function pickSource(cfg: OntologyConfig, cwd: string = process.cwd()): { name: string | undefined; reason: 'directory' | 'default' | 'first' | 'none' } {
  const here = canon(cwd); let best: { name: string; len: number } | undefined;
  for (const [name, e] of Object.entries(cfg.sources ?? {})) { if (!e.root) continue; const r = canon(e.root); if (inside(r, here) && (!best || r.length > best.len)) best = { name, len: r.length }; }
  if (best) return { name: best.name, reason: 'directory' };
  if (cfg.default) return { name: cfg.default, reason: 'default' };
  const first = Object.keys(cfg.sources ?? {})[0]; return first ? { name: first, reason: 'first' } : { name: undefined, reason: 'none' };
}
export async function openSource(spec: SourceSpec): Promise<{ source: DataSource; ontology?: Ontology; now?: Date }> {
  if (spec.type === 'fixture') { const data = buildPlant(); return { source: new MemorySource(data, fixtureTableColumns(data)), ontology: PLANT_ONTOLOGY, now: FIXTURE_NOW }; }
  if (spec.type === 'sqlite') return { source: await SqliteSource.open(spec.path) };
  if (spec.type === 'multi') { if (!spec.parts?.length) throw new Error('multi source needs at least one part'); return { source: new MultiSource((await Promise.all(spec.parts.map((p) => openSource(p)))).map((x) => x.source)) }; }
  return { source: new StdbHttpSource({ database: spec.database, ...(spec.host ? { host: spec.host } : {}), ...(spec.tables ? { tables: spec.tables } : {}) }) };
}
const truthy = (v: unknown): boolean => /^(1|true|yes|on)$/i.test(String(v ?? '').trim());
/**
 * The audit file of a source (0.2.0): the config's `auditFile` when set (one file for every source), else `<ontology>.audit.jsonl` beside the source's ontology file —
 * unless `"audit": false` is set on the source or `ONTOLOGY_NO_AUDIT=1`. A source with no ontology file (the built-in demo) has none. Read by `learn` and `replay`.
 */
export function auditFileFor(cfg: OntologyConfig, entry: SourceEntry | undefined, env: NodeJS.ProcessEnv = process.env): string | undefined {
  if (cfg.auditFile) return cfg.auditFile;
  if (!entry?.ontology || entry.audit === false || truthy(env['ONTOLOGY_NO_AUDIT'])) return undefined;
  return siblingPath(entry.ontology, 'audit');
}
export function plannerFromConfig(cfg: OntologyConfig): Planner {
  const p = cfg.planner; if (p?.type !== 'model') return new RulePlanner();
  const key = ownEntry(process.env, p.apiKeyEnv); return new ModelPlanner({ baseUrl: p.baseUrl, model: p.model, ...(key ? { apiKey: key } : {}) });
}
export async function openEngine(name?: string, cfg: OntologyConfig = loadConfig(), o: { cwd?: string; env?: NodeJS.ProcessEnv; /** 0.2.0: `false` = write no audit line (a replay) */ audit?: boolean; /** 0.2.0: answer from this ontology instead of the file (a replay against a logged revision) */ ontology?: Ontology; /** 0.2.3: overrides the configured time zone */ timezone?: string } = {}): Promise<OntologyEngine> {
  const id = name ?? pickSource(cfg, o.cwd).name; const entry = id ? ownEntry(cfg.sources, id) : undefined; if (!id || !entry) throw new Error(`unknown data source "${name ?? ''}"; configured: ${Object.keys(cfg.sources).join(', ') || '(none)'}${Object.keys(cfg.sources).length ? '' : ' — connect one with: nexus-ontology connect --sqlite <file> | --stdb <database>'}`);
  // 0.1.2: a draft written by an older package version is re-drafted when nobody approved it, and flagged (a warning on the answers, never a changed status) when it was approved
  const stale = typeof entry.reviewed === 'boolean' && entry.ontology ? await (await import('./setup.js')).refreshStaleDraft(id, entry, { env: o.env ?? process.env, ...(o.cwd ? { cwd: o.cwd } : {}) }) : {};
  const src = await openSource(entry.source); const ontology = o.ontology ?? (entry.ontology ? loadOntology(entry.ontology) : src.ontology); if (!ontology) throw new Error(`source "${id}" needs an "ontology" file`);
  const now = entry.now ? new Date(entry.now) : src.now;
  // 0.2.0: each question is also appended to the source's audit file (not under ONTOLOGY_READONLY: sub-agents write nothing)
  const auditFile = o.audit === false || (truthy((o.env ?? process.env)['ONTOLOGY_READONLY']) && !cfg.auditFile) ? undefined : auditFileFor(cfg, entry, o.env ?? process.env);
  const timezone = o.timezone ?? entry.timezone ?? cfg.timezone;
  return new OntologyEngine({ ontology, source: src.source, planner: plannerFromConfig(cfg), sourceName: id, ...(timezone ? { timezone } : {}), ...(now ? { now } : {}), ...(auditFile ? { auditFile } : {}), ...(entry.reviewed === false ? { unreviewed: { source: id } } : {}), ...(stale.notice ? { notices: [stale.notice] } : {}), ...(stale.once ? { onceNotices: [stale.once] } : {}) });
}
