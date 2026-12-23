// The 0.2.0 golden eval: trust tie-break, trust = lowest level, `sources` equal to the fetch guard's log in EVERY case, a replay case, and a LEARN case with before / after numbers.
// Every expected figure is recomputed from the raw fixture rows by tests/oracle.ts (plain loops, no engine code): never a stored number.
import { afterEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { OntologyEngine } from '../src/engine.js';
import { MemorySource } from '../src/source.js';
import { FIXTURE_NOW, buildPlant } from '../src/fixture.js';
import { runEval, formatReport, type GoldenCase } from '../src/eval.js';
import { validateOntology } from '../src/ontology.js';
import { goldenCases, Q3 } from './golden.js';
import { oracleWasteQty, oracleWasteCost } from './oracle.js';
import { acceptAll, readProposals, proposalsFile, listProposals } from '../src/proposals.js';
import { learn } from '../src/learn.js';
import { replay } from '../src/replay.js';
import { certify } from '../src/certify.js';
import { openEngine, loadConfig } from '../src/config.js';
import { siblingPath } from '../src/lineage.js';
import { makeHome, readLines, type Home } from './curateHelpers.js';
import type { Ontology, Trust } from '../src/types.js';

const EX = path.resolve(import.meta.dirname, '..', 'examples', 'ontology.json');
const data = buildPlant();
const engineOf = (patch?: (o: Ontology) => void, unreviewed = false): OntologyEngine => { const o = JSON.parse(fs.readFileSync(EX, 'utf8')) as Ontology; patch?.(o); return new OntologyEngine({ ontology: validateOntology(o), source: new MemorySource(data), now: FIXTURE_NOW, ...(unreviewed ? { unreviewed: { source: 'plant' } } : {}) }); };
const setTrust = (kind: 'metrics' | 'dimensions' | 'entities' | 'joins', id: string, t: Trust | undefined) => (o: Ontology): void => { const d = ((o as unknown as Record<string, Record<string, { trust?: string }>>)[kind]!)[id]!; if (t) d.trust = t; else delete d.trust; };
const Q = 'how much 4130 waste last quarter';   // "waste" fits waste_qty and remnant_waste_ft
const expected4130 = oracleWasteQty(data, { material: '4130', ...Q3 });
const certifyPath = (o: Ontology): void => { for (const [k, ids] of [['metrics', ['waste_qty']], ['entities', ['scrap_event', 'part']], ['dimensions', ['part.material', 'scrap_event.occurred_at', 'scrap_event.reason']], ['joins', ['scrap_part']]] as const) for (const id of ids) setTrust(k, id, 'certified')(o); };

let homes: Home[] = []; const home = (o?: Parameters<typeof makeHome>[0]): Home => { const h = makeHome(o); homes.push(h); return h; };
afterEach(() => { for (const h of homes) h.cleanup(); homes = []; });
const lines: string[] = []; const say = (s: string): void => { lines.push(s); console.log(s); };

describe('eval: the trust tie-break and the lowest-level rule (oracle-checked)', () => {
  const suites: Array<{ name: string; engine: OntologyEngine; cases: GoldenCase[] }> = [
    { name: 'equal trust stays ambiguous (reviewed/reviewed)', engine: engineOf(), cases: [{ question: Q, expect: { status: 'ambiguous', clarifies: 'waste' } }] },
    { name: 'equal trust stays ambiguous (certified/certified)', engine: engineOf((o) => { setTrust('metrics', 'waste_qty', 'certified')(o); setTrust('metrics', 'remnant_waste_ft', 'certified')(o); }), cases: [{ question: Q, expect: { status: 'ambiguous', clarifies: 'waste' } }] },
    { name: 'certified beats reviewed (answer = the oracle figure, trust reviewed: entities unmarked)', engine: engineOf(setTrust('metrics', 'waste_qty', 'certified')), cases: [{ question: Q, expect: { status: 'ok', value: expected4130, trust: 'reviewed', includes: ['more trusted definition was used'] } }] },
    { name: 'reviewed beats draft', engine: engineOf(setTrust('metrics', 'remnant_waste_ft', 'draft')), cases: [{ question: Q, expect: { status: 'ok', value: expected4130, trust: 'reviewed' } }] },
    { name: 'every definition on the path certified -> trust certified', engine: engineOf(certifyPath), cases: [{ question: Q, expect: { status: 'ok', value: expected4130, trust: 'certified' } }] },
    { name: 'one draft dimension lowers it to draft and is named', engine: engineOf((o) => { certifyPath(o); setTrust('dimensions', 'part.material', 'draft')(o); }), cases: [{ question: Q, expect: { status: 'ok', value: expected4130, trust: 'draft', draft: ['dimension:part.material'] } }] },
    { name: 'an unreviewed source: draft by default, a person\'s mark wins', engine: engineOf(undefined, true), cases: [{ question: 'how many scrap pieces of 304 last quarter', expect: { status: 'ok', value: oracleWasteQty(data, { material: '304', ...Q3 }), trust: 'draft', draft: ['metric:waste_qty'] } }] },
    { name: 'a metric with a draft join: cost of 4130 waste', engine: engineOf((o) => { setTrust('joins', 'part_cost', 'draft')(o); }), cases: [{ question: 'total waste cost of 4130 last quarter', expect: { status: 'ok', value: oracleWasteCost(data, { material: '4130', ...Q3 }), trust: 'draft', draft: ['join:part_cost'] } }] },
  ];
  for (const s of suites) it(s.name, async () => { const r = await runEval(s.engine, s.cases); say(`  eval trust | ${s.name.padEnd(86)} | ${r.results.every((x) => x.pass) ? 'PASS' : 'FAIL'}`); expect(formatReport(r), formatReport(r)).toMatch(/sources-equal-guard=\d+\/\d+/); expect(r.results.every((x) => x.pass), JSON.stringify(r.results)).toBe(true); expect(r.lineage.pass).toBe(r.lineage.of); });
});

describe('eval: sources equal the guard\'s fetch log in EVERY golden case', () => {
  it('the 22 golden cases of the plant (every status) and the same cases on an unreviewed source', async () => {
    for (const unrev of [false, true]) { const e = engineOf(undefined, unrev); const r = await runEval(e, goldenCases(data)); say(`  eval lineage | golden cases${unrev ? ' (unreviewed source)' : ''}: ${formatReport(r).split('\n')[0]}`); expect(r.lineage).toEqual({ pass: r.cases, of: r.cases }); expect(r.results.every((x) => x.pass), formatReport(r)).toBe(true); }
  });
});

describe('eval: a replay case', () => {
  it('a logged golden question is reproduced (same definitions + data); a certification afterwards is reported as a revision change with the same result', async () => {
    const h = home(); const e = await h.engine(); const a = await e.ask('what was the total cost of 4130 waste over 2" diameter and below 4" diameter tubes processed in the last quarter?');
    const r0 = await replay('plant', 'last', { env: h.env, cwd: h.dir }); expect(r0.sameResult).toBe(true); expect(r0.definitionsDiffer).toBe(false);
    await certify('plant', 'metric.waste_cost', { env: h.env, cwd: h.dir, by: 'eval' }); const r1 = await replay('plant', 'last', { env: h.env, cwd: h.dir }); expect(r1.sameResult).toBe(true); expect(r1.definitionsDiffer).toBe(true); expect(r1.revisionDiffers).toBe(true);
    const r2 = await replay('plant', 'last', { env: h.env, cwd: h.dir, logged: true }); expect(r2.ranAgainst).toBe('logged'); expect(a.sources!.ontologyRevision).toBe(0); expect(r2.answer.sources!.ontologyRevision).toBe(0);
    say(`  eval replay | reproduced=${r0.verdict.startsWith('Reproduced')} | after certify: revision ${r1.entry.ontologyRevision} -> ${r1.currentRevision}, result same=${r1.sameResult} | --logged reproduced=${r2.verdict.startsWith('Reproduced')}`);
  });
});

describe('eval: LEARN — a fixed made-up usage log of 40 questions, proposals, accept, the failures drop', () => {
  const USAGE = path.resolve(import.meta.dirname, 'fixtures', 'usage-audit.jsonl');
  const LIST = ['yeild quantity by customer', 'good parts by custmer', 'spoilage cost last quarter', 'waste cost of chromoli last quarter', 'wasste cost last quarter', 'what was the OEE of laser 1 last quarter',
    'how many jobs', 'total waste cost of 4130 last quarter', 'good parts by customer', 'how many scrap pieces of 304 last quarter', 'waste cost by material last quarter', 'how many jobs by status'];
  const measure = async (h: Home): Promise<{ unanswerable: number; partial: number; ok: number; hashes: string[] }> => {
    const e = await openEngine('plant', loadConfig(undefined, h.env, h.dir), { cwd: h.dir, env: h.env, audit: false }); let unanswerable = 0; let partial = 0; let ok = 0; const hashes: string[] = [];
    for (const q of LIST) { const a = await e.ask(q); if (a.status === 'unanswerable') unanswerable++; else if (a.partial) partial++; else if (a.status === 'ok') ok++; hashes.push(`${a.status}${a.partial ? '+partial' : ''}:${JSON.stringify(a.rows)}`); }
    return { unanswerable, partial, ok, hashes };
  };
  it('learn raises the proposals the rules allow, never edits the ontology, is idempotent; accepting them removes exactly the failures they cover', async () => {
    const h = home(); fs.copyFileSync(USAGE, siblingPath(h.ontologyFile, 'audit')); const bytes = fs.readFileSync(h.ontologyFile, 'utf8');
    expect(readLines(USAGE)).toHaveLength(40);
    const before = await measure(h); say(`  eval learn | BEFORE: ${before.unanswerable} unanswerable + ${before.partial} partial of ${LIST.length} questions (${before.ok} answered fully)`);
    expect(before).toMatchObject({ unanswerable: 6, partial: 0, ok: 6 });   // 0.2.1: the two questions with an unused word are unanswerable, not partial
    const r = await learn('plant', { env: h.env, cwd: h.dir }); expect(fs.readFileSync(h.ontologyFile, 'utf8')).toBe(bytes);   // learn changed nothing in the ontology
    expect(r.proposals.map((p) => `${p.rule}|${p.kind}|${p.target}|${JSON.stringify(p.change)}|${p.count}`).sort()).toEqual([
      'near-spelling|add_synonym|dimension:job.customer|{"synonym":"custmer"}|3', 'near-spelling|add_synonym|metric:good_qty|{"synonym":"yeild quantity"}|3', 'rephrase-pair|add_synonym|metric:waste_cost|{"synonym":"spoilage"}|3'].sort());
    expect(r.proposals.every((p) => p.status === 'raised')).toBe(true);
    expect(r.gaps.map((g) => g.word ?? g.reason).sort()).toEqual(['chromoli', 'laser', 'no_time_dimension', 'oee', 'wasste']);   // what people ask that the data cannot answer: listed, no proposal
    expect(r.gaps.find((g) => g.word === 'wasste')!.note).toMatch(/could be metric waste_cost .* or metric waste_qty .* or metric remnant_waste_ft/); expect(r.ambiguities[0]).toMatchObject({ count: 3, chosen: { 'waste=waste_qty': 2 } });
    expect(readProposals(proposalsFile(h.ontologyFile)).every((p) => p.by === 'usage' && p.status === 'pending' && p.evidence?.count === 3)).toBe(true);
    const again = await learn('plant', { env: h.env, cwd: h.dir }); expect(again.proposals.every((p) => p.status === 'exists')).toBe(true); expect(readLines(proposalsFile(h.ontologyFile))).toHaveLength(3);
    const acc = await acceptAll('plant', { env: h.env, cwd: h.dir, kind: 'add_synonym', by: 'eval' }); expect(acc.accepted).toHaveLength(3); expect(acc.failed).toEqual([]); expect(h.ont().revision).toBe(3);
    const after = await measure(h); say(`  eval learn | AFTER accepting ${acc.accepted.length} proposals: ${after.unanswerable} unanswerable + ${after.partial} partial of ${LIST.length} questions (${after.ok} answered fully)`);
    expect(after).toMatchObject({ unanswerable: 3, partial: 0, ok: 9 });
    expect(after.hashes.slice(6)).toEqual(before.hashes.slice(6));   // the six control questions answer exactly as before (no regression)
    expect(after.hashes.slice(3, 6)).toEqual(before.hashes.slice(3, 6));   // and the three that are gaps are still honestly unanswerable / partial
    expect(listProposals('plant', { env: h.env, cwd: h.dir }).counts).toEqual({ pending: 0, accepted: 3, rejected: 0 });
    for (const l of lines) void l;
  });
  it('--min-count: 3 keeps what was asked three times and drops what was asked twice; 1 also reports single uses', async () => {
    const h = home(); fs.copyFileSync(USAGE, siblingPath(h.ontologyFile, 'audit'));
    const three = await learn('plant', { env: h.env, cwd: h.dir, dryRun: true, minCount: 3 }); expect(three.proposals).toHaveLength(3); expect(three.gaps.map((g) => g.word ?? g.reason).sort()).toEqual(['laser', 'oee']);
    const four = await learn('plant', { env: h.env, cwd: h.dir, dryRun: true, minCount: 4 }); expect(four.proposals).toEqual([]);
    expect(fs.existsSync(proposalsFile(h.ontologyFile))).toBe(false);
  });
  it('a rejected proposal is not raised again by a later learn', async () => {
    const h = home(); fs.copyFileSync(USAGE, siblingPath(h.ontologyFile, 'audit')); const r = await learn('plant', { env: h.env, cwd: h.dir });
    const id = r.proposals.find((p) => p.target === 'metric:waste_cost')!.id; const { reviewProposal } = await import('../src/proposals.js'); await reviewProposal('plant', id, { env: h.env, cwd: h.dir, decision: 'reject', note: 'spoilage is a different thing' });
    const again = await learn('plant', { env: h.env, cwd: h.dir }); expect(again.proposals.find((p) => p.id === id)!.status).toBe('rejected-before'); expect(readLines(proposalsFile(h.ontologyFile)).filter((l) => l['id'] === id && l['type'] === 'proposal')).toHaveLength(1);
  });
  it('without a usage log it says so; under ONTOLOGY_READONLY a real run is refused but a dry run reads', async () => {
    const h = home(); await expect(learn('plant', { env: h.env, cwd: h.dir })).rejects.toThrow(/No questions have been recorded/);
    fs.copyFileSync(USAGE, siblingPath(h.ontologyFile, 'audit')); const ro = { ...h.env, ONTOLOGY_READONLY: '1' }; await expect(learn('plant', { env: ro, cwd: h.dir })).rejects.toThrow(/read-only/); expect((await learn('plant', { env: ro, cwd: h.dir, dryRun: true })).proposals.length).toBe(3);
  });
});
