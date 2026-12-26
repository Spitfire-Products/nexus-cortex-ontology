// 0.2.0 trust levels: the mapping from the old flags, the tie-break, the lowest-level rule, the draft naming, and "a 0.1.x ontology file answers exactly as before".
import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { OntologyEngine } from '../src/engine.js';
import { MemorySource } from '../src/source.js';
import { loadOntology, validateOntology, OntologyError } from '../src/ontology.js';
import { FIXTURE_NOW, buildPlant } from '../src/fixture.js';
import { effectiveTrust, lowestTrust, parseDefRef, defaultTrust } from '../src/trust.js';
import type { Answer, Ontology } from '../src/types.js';

const EX = path.resolve(import.meta.dirname, '..', 'examples', 'ontology.json');
const plant = (patch?: (o: Ontology) => void, opts: { unreviewed?: boolean } = {}): OntologyEngine => { const o = JSON.parse(fs.readFileSync(EX, 'utf8')) as Ontology; patch?.(o); return new OntologyEngine({ ontology: validateOntology(o), source: new MemorySource(buildPlant()), now: FIXTURE_NOW, ...(opts.unreviewed ? { unreviewed: { source: 'plant' } } : {}) }); };
const certifyAll = (o: Ontology): void => { for (const bucket of [o.entities, o.dimensions, o.metrics, o.joins ?? {}]) for (const d of Object.values(bucket)) (d as { trust?: string }).trust = 'certified'; };

describe('the mapping from the flags that existed before 0.2.0', () => {
  it('explicit trust wins; a join the draft only proposed is draft; otherwise the source decides', () => {
    expect(effectiveTrust({}, defaultTrust(false))).toBe('reviewed');
    expect(effectiveTrust({}, defaultTrust(true))).toBe('draft');
    expect(effectiveTrust({ trust: 'certified' }, 'draft')).toBe('certified');
    expect(effectiveTrust({ trust: 'draft' }, 'reviewed')).toBe('draft');
    expect(effectiveTrust({ unreviewed: true }, 'reviewed')).toBe('draft');
    expect(effectiveTrust({ unreviewed: true, trust: 'certified' }, 'reviewed')).toBe('draft');
    expect(lowestTrust(['certified', 'reviewed', 'draft'])).toBe('draft'); expect(lowestTrust(['certified', 'reviewed'])).toBe('reviewed'); expect(lowestTrust([])).toBeUndefined();
    expect(parseDefRef('dimension.part.material')).toEqual({ kind: 'dimension', id: 'part.material' }); expect(parseDefRef('metric:waste_cost')).toEqual({ kind: 'metric', id: 'waste_cost' }); expect(parseDefRef('nope.x')).toBeUndefined();
  });
  it('the validator accepts the new fields and refuses bad ones; a 0.1.x file (none of them) is valid', () => {
    expect(() => loadOntology(EX)).not.toThrow();
    const bad = JSON.parse(fs.readFileSync(EX, 'utf8')) as Ontology; (bad.metrics['waste_cost'] as { trust?: string }).trust = 'trusted'; bad.revision = -1;
    try { validateOntology(bad); throw new Error('should refuse'); } catch (e) { expect(e).toBeInstanceOf(OntologyError); expect((e as OntologyError).issues.join('\n')).toMatch(/metrics.waste_cost.trust: must be certified\|reviewed\|draft/); expect((e as OntologyError).issues.join('\n')).toMatch(/revision: must be an integer/); }
  });
});

describe('what an answer reports', () => {
  it('a hand-written ontology: trust reviewed, a citation, no draft names, no new warning', async () => {
    const a = await plant().ask('how many jobs'); expect(a.status).toBe('ok');
    expect(a.trust).toBe('reviewed'); expect(a.draftDefinitions).toBeUndefined(); expect(a.warnings).toEqual([]);
    expect(a.sources!.tables).toEqual(['sf_jobs']); expect(a.sources!.columns).toEqual(['sf_jobs.id']); expect(a.sources!.joins).toEqual([]);
    expect(a.sources!.definitions).toEqual([{ kind: 'entity', id: 'job', trust: 'reviewed' }, { kind: 'metric', id: 'job_count', trust: 'reviewed' }]);
    expect(a.sources!.ontologyRevision).toBe(0); expect(a.sources!.ontologyHash).toMatch(/^[0-9a-f]{64}$/);
    expect(a.definitionsUsed.every((d) => d.trust === 'reviewed')).toBe(true);
  });
  it('trust is the LOWEST level among the definitions used, and the draft ones are named', async () => {
    const q = 'total waste cost of 4130 last quarter';
    const all = await plant(certifyAll).ask(q); expect(all.status).toBe('ok'); expect(all.trust).toBe('certified'); expect(all.draftDefinitions).toBeUndefined();
    expect(all.sources!.definitions.every((d) => d.trust === 'certified')).toBe(true); expect(all.sources!.joins.length).toBeGreaterThan(0);
    const one = await plant((o) => { certifyAll(o); delete (o.joins!['scrap_part'] as { trust?: string }).trust; }).ask(q); expect(one.trust).toBe('reviewed');   // one join without a mark = the source default
    const dr = await plant((o) => { certifyAll(o); (o.dimensions['part.material'] as { trust?: string }).trust = 'draft'; }).ask(q);
    expect(dr.trust).toBe('draft'); expect(dr.draftDefinitions).toEqual(['dimension:part.material']); expect(dr.warnings[0]).toMatch(/^DRAFT: .*dimension:part.material/);
    expect(dr.definitionsUsed.find((d) => d.kind === 'metric')!.trust).toBe('certified'); expect(dr.definitionsUsed.find((d) => d.kind === 'value')!.trust).toBe('draft');   // a value takes its dimension's level
  });
  it('a join the draft only proposed (unreviewed) counts as draft; the existing warning stays and is not repeated', async () => {
    const a = await plant((o) => { (o.joins!['scrap_part'] as { unreviewed?: true }).unreviewed = true; }).ask('total waste cost of 4130 last quarter');
    expect(a.trust).toBe('draft'); expect(a.unreviewedJoins).toHaveLength(1); expect(a.draftDefinitions).toContain('join:scrap_part');
    expect(a.warnings.filter((w) => /UNREVIEWED JOIN/.test(w))).toHaveLength(1); expect(a.warnings.some((w) => /^DRAFT:/.test(w))).toBe(false);
  });
  it('an unreviewed source: everything without a mark is draft; the old sentence is the only warning', async () => {
    const a = await plant(undefined, { unreviewed: true }).ask('how many jobs'); expect(a.unreviewed).toBe(true); expect(a.trust).toBe('draft'); expect(a.draftDefinitions).toEqual(['entity:job', 'metric:job_count']);
    expect(a.warnings.filter((w) => /^DRAFT:/.test(w))).toHaveLength(0); expect(a.warnings[0]).toMatch(/^These definitions were drafted automatically/);
    const mixed = await plant((o) => { (o.metrics['job_count'] as { trust?: string }).trust = 'reviewed'; (o.entities['job'] as { trust?: string }).trust = 'reviewed'; }, { unreviewed: true }).ask('how many jobs'); expect(mixed.trust).toBe('reviewed'); expect(mixed.unreviewed).toBe(true);   // a person's mark wins over the source default
  });
});

describe('the resolver prefers the more trusted definition on a tie', () => {
  const Q = 'how much 4130 waste last quarter';   // "waste" fits waste_qty and remnant_waste_ft
  const mark = (id: string, t: string) => (o: Ontology): void => { (o.metrics[id] as { trust?: string }).trust = t; };
  it('equal trust is still ambiguous, exactly as before (reviewed/reviewed, certified/certified, draft/draft)', async () => {
    for (const patch of [undefined, (o: Ontology) => { mark('waste_qty', 'certified')(o); mark('remnant_waste_ft', 'certified')(o); }, (o: Ontology) => { mark('waste_qty', 'draft')(o); mark('remnant_waste_ft', 'draft')(o); }]) {
      const a = await plant(patch).ask(Q); expect(a.status).toBe('ambiguous'); expect(a.clarifications![0]!.mention).toBe('waste'); expect(a.clarifications![0]!.interpretations.map((i) => i.id).sort()).toEqual(['remnant_waste_ft', 'waste_qty']);
    }
  });
  it('certified beats reviewed (and reviewed beats draft); the answer says which was used and why', async () => {
    const a = await plant(mark('waste_qty', 'certified')).ask(Q); expect(a.status).toBe('ok'); expect(a.semanticQuery!.metric).toBe('waste_qty');
    expect(a.interpretation.join('\n')).toMatch(/"waste" fits metric waste_qty \(certified\) and metric remnant_waste_ft \(reviewed\): the more trusted definition was used/);
    const b = await plant(mark('remnant_waste_ft', 'draft')).ask(Q); expect(b.status).toBe('ok'); expect(b.semanticQuery!.metric).toBe('waste_qty');
    const c = await plant(mark('waste_qty', 'certified')).ask('how much 4130 waste last quarter', { choices: { waste: 'remnant_waste_ft' } }); expect(c.status).toBe('unanswerable'); expect(c.missing!.join(' ')).toMatch(/time dimension for metric remnant_waste_ft/);   // a person's explicit choice still wins over the trust ordering (and remnants have no date column)
  });
  it('three candidates: only the top-trust ones stay in the question', async () => {
    const a = await plant((o) => { o.metrics['waste_cost'] = { ...o.metrics['waste_qty']!, synonyms: ['waste'], trust: 'draft' } as never; mark('waste_qty', 'certified')(o); mark('remnant_waste_ft', 'certified')(o); }).ask(Q);
    expect(a.status).toBe('ambiguous'); expect(a.clarifications![0]!.interpretations.map((i) => i.id).sort()).toEqual(['remnant_waste_ft', 'waste_qty']);
  });
  it('the same rule breaks a tie between two dimensions that fit the same word', async () => {
    const tiny = (t?: string): OntologyEngine => new OntologyEngine({ ontology: validateOntology({ version: 1, name: 't', entities: { sale: { table: 'sales', primaryKey: 'id' } },
      dimensions: { 'sale.ship_region': { entity: 'sale', column: 'ship_region', type: 'string', synonyms: ['region'] }, 'sale.bill_region': { entity: 'sale', column: 'bill_region', type: 'string', synonyms: ['region'], ...(t ? { trust: t } : {}) } },
      metrics: { revenue: { base: 'sale', agg: 'sum', expr: 'sale.amount', synonyms: ['revenue'] } } }), source: new MemorySource({ sales: [{ id: 1, ship_region: 'n', bill_region: 's', amount: 5 }, { id: 2, ship_region: 'n', bill_region: 'n', amount: 7 }] }) });
    const eq = await tiny().ask('revenue by region'); expect(eq.status).toBe('ambiguous');
    const t = await tiny('certified').ask('revenue by region'); expect(t.status).toBe('ok'); expect(t.semanticQuery!.groupBy).toEqual(['sale.bill_region']); expect(t.interpretation.join('\n')).toMatch(/fits dimension sale.ship_region \(reviewed\) and dimension sale.bill_region \(certified\)/);
  });
});

describe('a 0.1.x ontology file answers exactly as before', () => {
  const legacy = JSON.parse(fs.readFileSync(path.resolve(import.meta.dirname, 'fixtures', 'legacy-0.1.4-answers.json'), 'utf8')) as { capturedFrom: string; variants: Record<string, Array<{ question: string; choices?: Record<string, string>; answer: Answer }>> };
  const strip = (a: Answer): Record<string, unknown> => { const { sources: _s, trust: _t, draftDefinitions: _d, unmatchedWords: _u, words: _w, known: _k, try: _y, ...rest } = a as Answer & Record<string, unknown>; return { ...rest, definitionsUsed: a.definitionsUsed.map(({ trust: _x, ...d }) => d) }; };
  for (const variant of ['plain', 'unreviewed']) {
    it(`${variant}: ${legacy.variants[variant]!.length} questions, every answer equal to what 0.1.4 returned once the 0.2.0 fields are removed`, async () => {
      const e = new OntologyEngine({ ontology: loadOntology(EX), source: new MemorySource(buildPlant()), now: FIXTURE_NOW, ...(variant === 'unreviewed' ? { unreviewed: { source: 'plant' } } : {}) });
      expect(legacy.capturedFrom).toMatch(/0\.1\.4/);
      for (const c of legacy.variants[variant]!) { const got = await e.ask(c.question, c.choices ? { choices: c.choices } : {}); // (0.2.8: the list of what can be asked left `summary`; it is still in `interpretation`, which is compared as it was)
        const now = strip(got) as { explain: string[] };
        // (0.2.11: the statements quote every table and column name, which 0.1.4 did not; nothing else of the line may differ)
        // (0.2.12: the summary names the kind of a period in words, "calendar quarter"; the field `interpretedTime.kind` is what it was)
        const worded = now as unknown as { summary: string }; worded.summary = worded.summary.replace(/\(((?:calendar|fiscal) [a-z ]+)\)/g, (_, w: string) => `(${w.replace(/ /g, '_')})`);
        // (0.2.12: every choice carries an `ask`; 0.1.4 had none)
        const asked = now as unknown as { clarifications?: Array<{ interpretations: Array<{ ask?: string }> }> };
        if (asked.clarifications) asked.clarifications = asked.clarifications.map((x) => ({ ...x, interpretations: x.interpretations.map(({ ask: _a, ...i }) => i) }));
        now.explain = now.explain.map((l) => (l.includes('[pushed down] SELECT') ? l.replace(/"([A-Za-z_]\w*)"/g, '$1') : l));
        expect(now, c.question).toEqual({ ...c.answer, summary: c.answer.summary.replace(/ (?:Known metrics|Definitions on [^:]+): .*$/, '') }); }
    });
  }
});
