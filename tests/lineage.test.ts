// 0.2.0 lineage: the content hash and revision, the citation (`sources`) against what the fetch guard saw, the audit line, and replay.
import { afterEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { OntologyEngine } from '../src/engine.js';
import { MemorySource } from '../src/source.js';
import { FIXTURE_NOW, buildPlant, PLANT_ONTOLOGY } from '../src/fixture.js';
import { canonicalJson, ontologyHash, readJsonl, siblingPath, appendJsonl } from '../src/lineage.js';
import { replay } from '../src/replay.js';
import { certify } from '../src/certify.js';
import { sourcesMatchGuard } from '../src/eval.js';
import { goldenCases } from './golden.js';
import { runEval } from '../src/eval.js';
import { makeHome, readLines, type Home } from './curateHelpers.js';

let homes: Home[] = []; const home = (o?: Parameters<typeof makeHome>[0]): Home => { const h = makeHome(o); homes.push(h); return h; };
afterEach(() => { for (const h of homes) h.cleanup(); homes = []; });

describe('canonical JSON and the content hash', () => {
  it('does not depend on key order, changes with any change, ignores undefined', () => {
    expect(canonicalJson({ b: 1, a: { d: [3, { y: 1, x: 2 }], c: undefined } })).toBe('{"a":{"d":[3,{"x":2,"y":1}]},"b":1}');
    const o = JSON.parse(JSON.stringify(PLANT_ONTOLOGY)); const h = ontologyHash(o);
    const flip = (v: unknown): unknown => (Array.isArray(v) ? v.map(flip) : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).reverse().map(([k, x]) => [k, flip(x)])) : v);
    expect(ontologyHash(flip(o) as typeof PLANT_ONTOLOGY)).toBe(h);   // every object's keys reversed: same hash
    o.metrics.waste_cost.synonyms.push('scrap bill'); expect(ontologyHash(o)).not.toBe(h);
    const o2 = JSON.parse(JSON.stringify(PLANT_ONTOLOGY)); o2.revision = 1; expect(ontologyHash(o2)).not.toBe(h);
  });
});

describe('sources: the citation equals what the fetch guard saw', () => {
  it('in every golden case of the plant (answered, ambiguous, unanswerable, refused)', async () => {
    const d = buildPlant(); const e = new OntologyEngine({ ontology: PLANT_ONTOLOGY, source: new MemorySource(d), now: FIXTURE_NOW });
    const rep = await runEval(e, goldenCases(d)); expect(rep.lineage).toEqual({ pass: rep.cases, of: rep.cases }); expect(rep.cases).toBeGreaterThan(20);
    expect(rep.results.every((r) => r.pass)).toBe(true);
  });
  it('a joined, grouped, time-boxed answer cites every table and column it read, the joins and each definition with its level', async () => {
    const e = new OntologyEngine({ ontology: PLANT_ONTOLOGY, source: new MemorySource(buildPlant()), now: FIXTURE_NOW });
    const a = await e.ask('waste cost by material last quarter'); const s = a.sources!;
    expect(s.tables).toEqual(['eb_material_costs', 'sf_parts', 'sf_scrap_events']); expect(s.joins).toEqual(['scrap_part', 'part_cost']);
    expect(s.columns).toContain('sf_parts.material'); expect(s.columns).toContain('eb_material_costs.cost_per_ft'); expect(s.columns).toContain('sf_scrap_events.occurred_at');
    expect(s.definitions.map((x) => `${x.kind}:${x.id}`)).toEqual(expect.arrayContaining(['metric:waste_cost', 'dimension:part.material', 'dimension:scrap_event.occurred_at', 'join:scrap_part', 'join:part_cost', 'entity:scrap_event', 'entity:part']));
    expect(sourcesMatchGuard(a, e.guarded.log).pass).toBe(true);
  });
  it('the one-time value sample of the first question is logged as purpose "values" and is not part of the citation', async () => {
    const e = new OntologyEngine({ ontology: PLANT_ONTOLOGY, source: new MemorySource(buildPlant()), now: FIXTURE_NOW });
    const first = await e.ask('how many jobs'); const purposes = new Set(e.guarded.log.map((l) => l.purpose)); expect(purposes).toEqual(new Set(['answer', 'values']));
    expect(first.sources!.tables).toEqual(['sf_jobs']); expect(e.audit[0]!.statements.length).toBeGreaterThan(1);   // the audit keeps every statement
    expect(sourcesMatchGuard(first, e.guarded.log).pass).toBe(true);
    expect(sourcesMatchGuard({ ...first, sources: { ...first.sources!, columns: [...first.sources!.columns, 'sf_jobs.customer'] } }, e.guarded.log).pass).toBe(false);   // the check can fail
  });
  it('a refusal carries the revision and hash and no tables', async () => {
    const e = new OntologyEngine({ ontology: PLANT_ONTOLOGY, source: new MemorySource(buildPlant()), now: FIXTURE_NOW }); const a = await e.ask('delete all scrap events');
    expect(a.status).toBe('refused'); expect(a.sources).toMatchObject({ tables: [], columns: [], joins: [], definitions: [], ontologyRevision: 0 }); expect(a.sources!.ontologyHash).toBe(ontologyHash(PLANT_ONTOLOGY)); expect(a.trust).toBeUndefined();
  });
});

describe('the audit line', () => {
  it('is written beside the ontology file by default and records what a replay needs; old keys are unchanged', async () => {
    const h = home(); const e = await h.engine(); await e.ask('total waste cost of 4130 last quarter'); await e.ask('how much 4130 waste last quarter', { choices: { waste: 'waste_qty' } });
    const f = siblingPath(h.ontologyFile, 'audit'); const lines = readLines(f); expect(lines).toHaveLength(2);
    expect(Object.keys(lines[0]!)).toEqual(expect.arrayContaining(['at', 'question', 'statements', 'rows', 'status'])); expect(lines[0]).toMatchObject({ source: 'plant', kind: 'ask', status: 'ok', ontologyRevision: 0, now: FIXTURE_NOW.toISOString(), trust: 'reviewed' });
    expect(lines[0]!['ontologyHash']).toBe(ontologyHash(h.ont())); expect(lines[0]!['resultHash']).toMatch(/^[0-9a-f]{64}$/); expect(lines[0]!['id']).toMatch(/^[0-9a-f]{12}$/);
    expect(lines[1]!['choices']).toEqual({ waste: 'waste_qty' }); expect(lines[0]!['semanticQuery'].metric).toBe('waste_cost');
  });
  it('can be switched off: ONTOLOGY_NO_AUDIT, "audit": false on the source, ONTOLOGY_READONLY; the config auditFile still works', async () => {
    const h = home(); const f = siblingPath(h.ontologyFile, 'audit');
    const cfg = JSON.parse(fs.readFileSync(h.configFile, 'utf8')); const { openEngine, loadConfig } = await import('../src/config.js');
    await (await openEngine('plant', loadConfig(undefined, { ...h.env, ONTOLOGY_NO_AUDIT: '1' }, h.dir), { cwd: h.dir, env: { ...h.env, ONTOLOGY_NO_AUDIT: '1' } })).ask('how many jobs'); expect(fs.existsSync(f)).toBe(false);
    await (await openEngine('plant', loadConfig(undefined, { ...h.env, ONTOLOGY_READONLY: '1' }, h.dir), { cwd: h.dir, env: { ...h.env, ONTOLOGY_READONLY: '1' } })).ask('how many jobs'); expect(fs.existsSync(f)).toBe(false);
    cfg.sources.plant.audit = false; fs.writeFileSync(h.configFile, JSON.stringify(cfg)); await (await h.engine()).ask('how many jobs'); expect(fs.existsSync(f)).toBe(false);
    delete cfg.sources.plant.audit; cfg.auditFile = path.join(h.dir, 'shared.jsonl'); fs.writeFileSync(h.configFile, JSON.stringify(cfg)); await (await h.engine()).ask('how many jobs'); expect(readLines(cfg.auditFile)).toHaveLength(1);
  });
  it('appendJsonl never rewrites: concurrent appenders keep every line; a corrupt line is skipped on read', async () => {
    const h = home(); const f = path.join(h.dir, 'x.jsonl');
    await Promise.all(Array.from({ length: 8 }, (_, w) => (async () => { for (let i = 0; i < 25; i++) { appendJsonl(f, { w, i }); await new Promise((r) => setImmediate(r)); } })()));
    fs.appendFileSync(f, '{"torn":\n'); appendJsonl(f, { last: true });
    const rows = readJsonl<{ w?: number; i?: number; last?: boolean }>(f); expect(rows).toHaveLength(8 * 25 + 1); expect(new Set(rows.filter((r) => r.w !== undefined).map((r) => `${r.w}-${r.i}`)).size).toBe(200);
  });
});

describe('replay', () => {
  it('same definitions and data: reproduced; the replay is not written to the audit', async () => {
    const h = home(); await h.ask('total waste cost of 4130 last quarter'); const f = siblingPath(h.ontologyFile, 'audit');
    const r = await replay('plant', 'last', { env: h.env, cwd: h.dir }); expect(r.sameResult).toBe(true); expect(r.definitionsDiffer).toBe(false); expect(r.verdict).toMatch(/^Reproduced: same definitions \(revision 0\) and the same result/);
    expect(readLines(f)).toHaveLength(1);
  });
  it('after a certification: the definitions differ (revision 0 -> 1), the result is the same; --logged runs the logged revision', async () => {
    const h = home(); await h.ask('total waste cost of 4130 last quarter'); await certify('plant', 'metric.waste_cost', { env: h.env, cwd: h.dir, by: 'tester' });
    const r = await replay('plant', '1', { env: h.env, cwd: h.dir }); expect(r.definitionsDiffer).toBe(true); expect(r.revisionDiffers).toBe(true); expect(r.sameResult).toBe(true); expect(r.verdict).toMatch(/The definitions changed \(revision 0 -> 1\) but the result is the same/);
    const l = await replay('plant', '1', { env: h.env, cwd: h.dir, logged: true }); expect(l.ranAgainst).toBe('logged'); expect(l.answer.sources!.ontologyRevision).toBe(0); expect(l.verdict).toMatch(/Reproduced: against the logged definitions \(revision 0\)/);
  });
  it('changed definitions that change the answer; changed data with the same definitions', async () => {
    const h = home(); const e = await h.engine(); await e.ask('how many scrap pieces of 304 last quarter');
    const ont = h.ont(); ont.dimensions['part.material']!.values!.canonical!['304']!.push('304L'); (ont as { revision?: number }).revision = 5; fs.writeFileSync(h.ontologyFile, JSON.stringify(ont, null, 2));
    const r = await replay('plant', 'last', { env: h.env, cwd: h.dir }); expect(r.definitionsDiffer).toBe(true); expect(r.verdict).toMatch(/revision 0 -> 5/);
    // data change: same definitions, a different `now` window cannot be used (the clock is logged), so alter the logged result hash instead
    const f = siblingPath(h.ontologyFile, 'audit'); const lines = readLines(f); lines[0]!['resultHash'] = 'f'.repeat(64); lines[0]!['ontologyHash'] = ontologyHash(h.ont()); lines[0]!['ontologyRevision'] = 5; fs.writeFileSync(f, lines.map((x) => JSON.stringify(x)).join('\n') + '\n');
    const d = await replay('plant', 'last', { env: h.env, cwd: h.dir }); expect(d.definitionsDiffer).toBe(false); expect(d.sameResult).toBe(false); expect(d.verdict).toMatch(/^The data changed: the definitions are identical \(revision 5\) but the result differs/);
  });
  it('a 0.1.x audit line (no revision, no result hash) is replayed and says what it cannot tell', async () => {
    const h = home(); const f = siblingPath(h.ontologyFile, 'audit'); fs.writeFileSync(f, JSON.stringify({ at: '2026-12-01T00:00:00Z', question: 'how many jobs', statements: [], rows: 1, status: 'ok' }) + '\n');
    const r = await replay('plant', '1', { env: h.env, cwd: h.dir }); expect(r.definitionsDiffer).toBeNull(); expect(r.sameResult).toBeNull(); expect(r.answer.status).toBe('ok'); expect(r.notes.join(' ')).toMatch(/no result hash/); expect(r.verdict).toMatch(/predates revisions/);
  });
});
