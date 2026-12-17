// Test helpers for the 0.2.0 trust / proposals / lineage tests: a scratch HOME with a config whose source is the built-in synthetic plant data and an ontology FILE
// (a copy of examples/ontology.json), so the ontology can be changed by certify / review exactly as for a connected database.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { loadConfig, openEngine } from '../src/config.js';
import type { OntologyEngine } from '../src/engine.js';
import type { Ontology } from '../src/types.js';
import { VERSION } from '../src/version.js';

export interface Home { dir: string; env: NodeJS.ProcessEnv; ontologyFile: string; configFile: string; engine(name?: string): Promise<OntologyEngine>; ask(q: string, choices?: Record<string, string>): ReturnType<OntologyEngine['ask']>; ont(): Ontology; cleanup(): void }
const EXAMPLE = path.resolve(import.meta.dirname, '..', 'examples', 'ontology.json');
export function makeHome(o: { reviewed?: boolean; patch?: (o: Ontology) => void; name?: string } = {}): Home {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ont-020-'))); const home = path.join(dir, 'home'); const cx = path.join(home, '.cortex'); fs.mkdirSync(path.join(cx, 'ontology'), { recursive: true });
  const name = o.name ?? 'plant'; const ontologyFile = path.join(cx, 'ontology', `${name}.draft.json`); const configFile = path.join(cx, 'ontology.json');
  const ont = JSON.parse(fs.readFileSync(EXAMPLE, 'utf8')) as Ontology; if (o.reviewed !== undefined) ont.draftedBy = VERSION;   // a registered draft records the version that wrote it (else it counts as stale and is re-drafted)
  o.patch?.(ont); fs.writeFileSync(ontologyFile, JSON.stringify(ont, null, 2) + '\n');
  fs.writeFileSync(configFile, JSON.stringify({ sources: { [name]: { source: { type: 'fixture' }, ontology: ontologyFile, ...(o.reviewed !== undefined ? { reviewed: o.reviewed } : {}) } }, default: name }, null, 2) + '\n');
  const env = { HOME: home, ONTOLOGY_NO_DEMO: '1' } as NodeJS.ProcessEnv;
  const engine = (n = name): Promise<OntologyEngine> => openEngine(n, loadConfig(undefined, env, dir), { cwd: dir, env });
  return { dir, env, ontologyFile, configFile, engine, ask: async (q, choices) => (await engine()).ask(q, choices ? { choices } : {}), ont: () => JSON.parse(fs.readFileSync(ontologyFile, 'utf8')) as Ontology, cleanup: () => fs.rmSync(dir, { recursive: true, force: true }) };
}
export const readLines = (f: string): Array<Record<string, any>> => (fs.existsSync(f) ? fs.readFileSync(f, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l) as Record<string, any>) : []); // eslint-disable-line @typescript-eslint/no-explicit-any
