import { describe, it, expect } from 'vitest';
import { OntologyEngine } from '../src/engine.js';
import { MemorySource } from '../src/source.js';
import { SqliteSource, sqliteAvailable, loadSqlite } from '../src/sqlite.js';
import { ModelPlanner, RulePlanner, validateSemanticQuery } from '../src/planner.js';
import { createOntologyMCP } from '../src/mcp.js';
import { PLANT_ONTOLOGY, buildPlant, FIXTURE_NOW, fixtureTableColumns } from '../src/fixture.js';
import { oracleWasteCost } from './oracle.js';
import { MAIN_Q, Q3 } from './golden.js';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';

const data = buildPlant(); const want = oracleWasteCost(data, { material: '4130', odGt: 2, odLt: 4, ...Q3 });
const memEngine = (planner?: ModelPlanner | RulePlanner) => new OntologyEngine({ ontology: PLANT_ONTOLOGY, source: new MemorySource(data, fixtureTableColumns(data)), now: FIXTURE_NOW, ...(planner ? { planner } : {}) });

describe.runIf(await sqliteAvailable())('sqlite adapter (node:sqlite, in-memory)', () => {
  it('gives the same answer as the memory adapter, with parameterised pushed-down filters', async () => {
    const { DatabaseSync } = (await loadSqlite()) as unknown as { DatabaseSync: new (p: string) => { exec(s: string): void; prepare(s: string): { run(...a: unknown[]): void }; close(): void } };
    const db = new DatabaseSync(':memory:');
    for (const [t, rows] of Object.entries(data)) { const cols = Object.keys(rows[0]!); db.exec(`CREATE TABLE ${t} (${cols.join(', ')})`); const ins = db.prepare(`INSERT INTO ${t} VALUES (${cols.map(() => '?').join(',')})`); for (const r of rows) ins.run(...cols.map((c) => r[c] as never)); }
    const src = await SqliteSource.open(db as never); expect(await src.tables()).toEqual(expect.arrayContaining(['sf_parts', 'eb_material_costs'])); expect(await src.columns('sf_parts')).toEqual(['part', 'material', 'od_in', 'wall_in', 'piece_length_in']);
    expect(await src.fetch('sf_parts', { columns: ['part'], where: [{ col: 'od_in', op: 'gt', value: 4 }, { col: 'material', op: 'in', value: ['4130', 'AISI 4130'] }] })).toSatisfy((r: Array<Record<string, unknown>>) => r.length > 0 && r.every((x) => String(x['part']).startsWith('P-4130')));
    const e = new OntologyEngine({ ontology: PLANT_ONTOLOGY, source: src, now: FIXTURE_NOW }); const a = await e.ask(MAIN_Q);
    expect(a.status).toBe('ok'); expect(a.rows[0]!['waste_cost'] as number).toBeCloseTo(want, 6); db.close();
  });
  it('a missing table is unanswerable on sqlite too', async () => {
    const { DatabaseSync } = (await loadSqlite()) as unknown as { DatabaseSync: new (p: string) => { exec(s: string): void } };
    const db = new DatabaseSync(':memory:'); db.exec('CREATE TABLE sf_scrap_events (id, job_id, operation_id, part, reason, qty, length_in, occurred_at); CREATE TABLE sf_parts (part, material, od_in, wall_in, piece_length_in)');
    const a = await new OntologyEngine({ ontology: PLANT_ONTOLOGY, source: await SqliteSource.open(db as never), now: FIXTURE_NOW }).ask('waste cost of 4130 last quarter');
    expect(a.status).toBe('unanswerable'); expect(a.missing).toContain('eb_material_costs');
  });
});

describe('ModelPlanner (OpenAI-compatible, mocked fetch)', () => {
  const reply = (obj: unknown, status = 200) => { const calls: Array<{ url: string; body: any }> = []; const f = (async (url: string, init: RequestInit) => { calls.push({ url, body: JSON.parse(String(init.body)) }); return new Response(JSON.stringify({ choices: [{ message: { content: typeof obj === 'string' ? obj : JSON.stringify(obj) } }] }), { status }); }) as unknown as typeof fetch; return { f, calls }; };
  const q = 'waste cost of 4130 over 2 in diameter last quarter by material';
  it('uses a valid model plan (it may add ordering/limit) and the model sees definitions only - never rows', async () => {
    const rules = await memEngine().ask(q); const sq = rules.semanticQuery!;
    const { f, calls } = reply({ ...sq, orderBy: 'value_asc', limit: 3 }); const p = new ModelPlanner({ baseUrl: 'http://llm.local/v1', model: 'm', apiKey: 'k', fetchImpl: f });
    const a = await memEngine(p).ask(q); expect(p.report).toEqual({ used: 'model' }); expect(a.status).toBe('ok'); expect(a.semanticQuery).toMatchObject({ orderBy: 'value_asc', limit: 3 });
    expect(calls[0]!.url).toBe('http://llm.local/v1/chat/completions'); const sent = JSON.stringify(calls[0]!.body);
    expect(sent).toContain('SUM('); expect(sent).toContain('part.od_in'); expect(sent).not.toMatch(/P-4130|sf_scrap_events|J26\d{3}|example\.invalid|Atlas Motorsports/);
  });
  it.each([
    ['wrong metric', (s: any) => ({ ...s, metric: 'waste_qty' })], ['dropped filter', (s: any) => ({ ...s, filters: s.filters.slice(1) })], ['invented filter', (s: any) => ({ ...s, filters: [...s.filters, { dimension: 'part.wall_in', op: 'gt', value: 0.1 }] })],
    ['unknown dimension', (s: any) => ({ ...s, groupBy: ['part.nope'] })], ['changed time', (s: any) => ({ ...s, time: { ...s.time, from: '2026-01-01' } })], ['garbage', () => 'not json at all'],
  ])('falls back to the rule plan when the model output is bad: %s', async (_n, mutate) => {
    const sq = (await memEngine().ask(q)).semanticQuery!; const { f } = reply(mutate(JSON.parse(JSON.stringify(sq)))); const p = new ModelPlanner({ baseUrl: 'http://x', model: 'm', fetchImpl: f });
    const a = await memEngine(p).ask(q); expect(p.report.used).toBe('rules'); expect(a.status).toBe('ok'); expect(a.semanticQuery).toEqual(sq);
  });
  it('falls back on HTTP errors and network failures', async () => {
    const p1 = new ModelPlanner({ baseUrl: 'http://x', model: 'm', fetchImpl: reply({}, 500).f }); expect((await memEngine(p1).ask(q)).status).toBe('ok'); expect(p1.report.reason).toContain('HTTP 500');
    const p2 = new ModelPlanner({ baseUrl: 'http://x', model: 'm', fetchImpl: (async () => { throw new Error('down'); }) as unknown as typeof fetch }); expect((await memEngine(p2).ask(q)).status).toBe('ok'); expect(p2.report.reason).toContain('down');
  });
  it('validateSemanticQuery checks dimension reachability, types and limits', () => {
    expect(validateSemanticQuery(PLANT_ONTOLOGY, { metric: 'waste_cost', filters: [{ dimension: 'part.material', op: 'eq', value: '4130' }] })).toEqual([]);
    expect(validateSemanticQuery(PLANT_ONTOLOGY, { metric: 'good_qty', time: { from: '2026-01-01', to: '2026-02-01', kind: 'x', label: 'x' } }).join()).toContain('no time dimension');
    expect(validateSemanticQuery(PLANT_ONTOLOGY, { metric: 'waste_cost', filters: [{ dimension: 'part.material', op: 'gt', value: '4130' }] }).join()).toContain('only eq/in');
  });
});

describe('MCP surface: data_describe, data_query, data_sql', () => {
  it('lists the question tools plus the detect and configuration tools, and answers over an in-memory transport', async () => {
    const server = createOntologyMCP({ sources: { demo: { source: { type: 'fixture' } } }, default: 'demo' }, async () => memEngine());
    const [a, b] = InMemoryTransport.createLinkedPair(); const client = new Client({ name: 't', version: '0' }); await Promise.all([server.connect(a), client.connect(b)]);
    expect((await client.listTools()).tools.map((t) => t.name).sort()).toEqual(['data_approve', 'data_connect', 'data_describe', 'data_detect', 'data_proposals', 'data_propose', 'data_query', 'data_remove', 'data_sql']);   // (setup tools added 2026-12-10, proposal tools 0.2.0; setup.test.ts covers them)
    const text = async (name: string, args: Record<string, unknown>) => JSON.parse(((await client.callTool({ name, arguments: args })).content as Array<{ text: string }>)[0]!.text);
    const d = await text('data_describe', {}); expect(d.metrics.map((m: any) => m.id)).toContain('waste_cost'); expect(d.metrics.every((m: any) => m.answerable)).toBe(true);
    const q = await text('data_query', { question: MAIN_Q }); expect(q.status).toBe('ok'); expect(q.rows[0].waste_cost).toBeCloseTo(want, 6);
    const amb = await text('data_query', { question: 'how much 4130 waste last quarter' }); expect(amb.status).toBe('ambiguous');
    const fixed = await text('data_query', { question: 'how much 4130 waste last quarter', choices: { waste: 'waste_qty' } }); expect(fixed.status).toBe('ok');
    const s = await text('data_sql', { semantic_query: { metric: 'waste_qty', groupBy: ['scrap_event.reason'] } }); expect(s.status).toBe('ok'); expect(s.rows.length).toBeGreaterThan(0);
    const bad = await text('data_sql', { semantic_query: { metric: 'nope' } }); expect(bad.status).toBe('refused'); await client.close();
  });
});
