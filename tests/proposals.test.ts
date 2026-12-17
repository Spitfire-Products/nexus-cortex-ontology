// 0.2.0 proposals with human review, certification, and the MCP surface that offers them to an agent.
import { afterEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { createOntologyMCP } from '../src/mcp.js';
import { MAX_PENDING, acceptAll, listProposals, propose, proposalsFile, readProposals, reviewProposal } from '../src/proposals.js';
import { certify, uncertify } from '../src/certify.js';
import { siblingPath, revisionsDir, ontologyHash } from '../src/lineage.js';
import { makeHome, readLines, type Home } from './curateHelpers.js';

let homes: Home[] = []; const home = (o?: Parameters<typeof makeHome>[0]): Home => { const h = makeHome(o); homes.push(h); return h; };
afterEach(() => { for (const h of homes) h.cleanup(); homes = []; });
const opts = (h: Home) => ({ env: h.env, cwd: h.dir });
const syn = (metric: string, synonym: string) => ({ kind: 'add_synonym', target: `metric:${metric}`, change: { synonym }, reason: 'people say it', by: 'agent' });

describe('propose', () => {
  it('writes ONE line to the proposals file and changes nothing in the ontology', async () => {
    const h = home(); const before = fs.readFileSync(h.ontologyFile, 'utf8');
    const r = propose('plant', { ...syn('waste_cost', 'scrap bill'), evidence: { questions: ['what is the scrap bill'], count: 3 } }, opts(h));
    expect(r.raised).toBe(true); expect(r.id).toMatch(/^p-[0-9a-f]{8}$/); expect(r.message).toMatch(/Nothing in the ontology changed\. A person must review it: nexus-ontology review plant p-/);
    expect(fs.readFileSync(h.ontologyFile, 'utf8')).toBe(before);
    const lines = readLines(proposalsFile(h.ontologyFile)); expect(lines).toHaveLength(1); expect(lines[0]).toMatchObject({ type: 'proposal', id: r.id, by: 'agent', kind: 'add_synonym', target: 'metric:waste_cost', change: { synonym: 'scrap bill' }, reason: 'people say it', status: 'pending', evidence: { count: 3 } }); expect(lines[0]!['when']).toMatch(/^\d{4}-\d\d-\d\dT/);
    expect(fs.existsSync(siblingPath(h.ontologyFile, 'changelog'))).toBe(false);
  });
  it('the same proposal is not raised twice; a rejected one is not raised again', async () => {
    const h = home(); const a = propose('plant', syn('waste_cost', 'scrap bill'), opts(h)); const b = propose('plant', syn('waste_cost', 'scrap bill'), opts(h));
    expect(b.id).toBe(a.id); expect(b.raised).toBe(false); expect(b.message).toMatch(/already waiting for review/); expect(readLines(proposalsFile(h.ontologyFile))).toHaveLength(1);
    await reviewProposal('plant', a.id, { ...opts(h), decision: 'reject', by: 'sam', note: 'no: that is the invoice' });
    const c = propose('plant', syn('waste_cost', 'scrap bill'), opts(h)); expect(c.raised).toBe(false); expect(c.message).toMatch(/was rejected by sam: no: that is the invoice; it is not raised again/);
  });
  it('refuses a change that would not validate, naming the problems, and writes nothing', () => {
    const h = home(); const bad = (p: object) => () => propose('plant', p as never, opts(h));
    expect(bad({ kind: 'add_synonym', target: 'metric:nope', change: { synonym: 'x' }, reason: 'r' })).toThrow(/there is no metric "nope"/);
    expect(bad(syn('waste_cost', 'waste cost'))).toThrow(/already names metric waste_cost/);
    expect(bad({ kind: 'add_metric', target: 'metric:bad', change: { metric: { base: 'job', agg: 'sum', expr: 'job.nothing_col_without_entity.x', synonyms: ['bad'] } }, reason: 'r' })).toThrow(/would not be valid/);
    expect(bad({ kind: 'add_metric', target: 'metric:job_count', change: { metric: { base: 'job', agg: 'count', synonyms: ['x'] } }, reason: 'r' })).toThrow(/already exists/);
    expect(bad({ kind: 'add_join', target: 'join:j', change: { join: { from: 'job', to: 'nowhere', on: [{ left: 'a', right: 'b' }] } }, reason: 'r' })).toThrow(/unknown entity "nowhere"/);
    expect(bad({ kind: 'drop_table', target: 'metric:x', change: {}, reason: 'r' })).toThrow(/kind must be one of/);
    expect(bad({ ...syn('waste_cost', 'x'), reason: '' })).toThrow(/reason must be a non-empty string/);
    expect(fs.existsSync(proposalsFile(h.ontologyFile))).toBe(false);
  });
  it('governance still holds: an excluded column cannot be pulled in, an excluded term cannot become a synonym', () => {
    const h = home({ patch: (o) => { o.governance = { ...o.governance, excludeColumns: ['sf_jobs.contact_email'], excludeTerms: ['salary'] }; } });
    expect(() => propose('plant', { kind: 'add_dimension', target: 'dimension:job.email', change: { dimension: { entity: 'job', column: 'contact_email', type: 'string' } }, reason: 'r' }, opts(h))).toThrow(/excluded by governance/);
    expect(() => propose('plant', syn('job_count', 'salary jobs'), opts(h))).toThrow(/governance excludes/);
  });
  it('a pending-proposal cap stops a runaway agent', () => {
    const h = home(); for (let i = 0; i < MAX_PENDING; i++) propose('plant', syn('job_count', `jobz${i}`), opts(h));
    expect(() => propose('plant', syn('job_count', 'one too many'), opts(h))).toThrow(/100 proposals are already waiting/);
  });
  it('an id like __proto__ / constructor can neither pollute Object.prototype nor be certified or proposed', async () => {
    const h = home();
    expect(() => propose('plant', { kind: 'add_synonym', target: 'metric:__proto__', change: { synonym: 'polluted' }, reason: 'r' }, opts(h))).toThrow(/not a usable id/);
    expect(() => propose('plant', { kind: 'add_value_alias', target: 'dimension:part.material', change: { value: '__proto__', alias: 'x' }, reason: 'r' }, opts(h))).toThrow(/not usable/);
    expect(() => propose('plant', { kind: 'add_metric', target: 'metric:constructor', change: { metric: { base: 'job', agg: 'count', synonyms: ['x'] } }, reason: 'r' }, opts(h))).toThrow(/not a usable id/);
    await expect(certify('plant', 'metric.__proto__', opts(h))).rejects.toThrow(/no metric "__proto__"/); await expect(certify('plant', 'metric.constructor', opts(h))).rejects.toThrow(/no metric "constructor"/);
    expect(({} as Record<string, unknown>)['synonyms']).toBeUndefined(); expect(({} as Record<string, unknown>)['trust']).toBeUndefined();
  });
  it('is refused under ONTOLOGY_READONLY', () => { const h = home(); expect(() => propose('plant', syn('waste_cost', 'x y'), { cwd: h.dir, env: { ...h.env, ONTOLOGY_READONLY: '1' } })).toThrow(/read-only/); });
});

describe('review', () => {
  it('accept applies the change, validates, bumps the revision, keeps the old revision, logs who and when, and the next answer uses it', async () => {
    const h = home(); const hash0 = ontologyHash(h.ont()); const before = await h.ask('what is the spoilage cost last quarter'); expect(before.status).toBe('unanswerable');
    const p = propose('plant', { ...syn('waste_cost', 'spoilage cost'), evidence: { questions: ['what is the spoilage cost last quarter'] } }, opts(h));
    const r = await reviewProposal('plant', p.id, { ...opts(h), decision: 'accept', by: 'sam', note: 'looks right' });
    expect(r).toMatchObject({ decision: 'accepted', revision: 1, revisionBefore: 0, by: 'sam' });
    const ont = h.ont(); expect(ont.revision).toBe(1); expect(ont.metrics['waste_cost']!.synonyms).toContain('spoilage cost');
    const log = readLines(siblingPath(h.ontologyFile, 'changelog')); expect(log).toHaveLength(1); expect(log[0]).toMatchObject({ revision: 1, who: 'sam', what: `accept proposal ${p.id}: add_synonym metric:waste_cost`, proposal: p.id, change: { synonym: 'spoilage cost' }, hashBefore: hash0, hashAfter: ontologyHash(ont) });
    expect(JSON.parse(fs.readFileSync(path.join(revisionsDir(h.ontologyFile), '0.json'), 'utf8')).metrics.waste_cost.synonyms).not.toContain('spoilage cost');
    const st = readProposals(proposalsFile(h.ontologyFile))[0]!; expect(st).toMatchObject({ status: 'accepted', reviewedBy: 'sam', note: 'looks right', revision: 1 });
    const after = await h.ask('what is the spoilage cost last quarter'); expect(after.status).toBe('ok'); expect(after.sources!.ontologyRevision).toBe(1); expect(after.sources!.ontologyHash).toBe(ontologyHash(ont));
    expect(readLines(proposalsFile(h.ontologyFile)).map((l) => l['type'])).toEqual(['proposal', 'review']);   // append-only: the proposal line was not rewritten
  });
  it('accepting a new definition gives it trust "reviewed"; editing a certified one clears the certification and says so', async () => {
    const h = home(); const add = propose('plant', { kind: 'add_metric', target: 'metric:remnant_count', change: { metric: { base: 'remnant', agg: 'count', synonyms: ['number of remnants'], trust: 'certified', certifiedBy: 'impostor' } }, reason: 'people count remnants', by: 'agent' }, opts(h));
    await reviewProposal('plant', add.id, { ...opts(h), decision: 'accept', by: 'sam' }); const m = h.ont().metrics['remnant_count'] as { trust?: string; certifiedBy?: string }; expect(m.trust).toBe('reviewed'); expect(m.certifiedBy).toBeUndefined();   // an agent cannot smuggle in a certification
    await certify('plant', 'metric.waste_qty', { ...opts(h), by: 'sam' }); const e = propose('plant', syn('waste_qty', 'scrapped count'), opts(h));
    const r = await reviewProposal('plant', e.id, { ...opts(h), decision: 'accept', by: 'sam' }); expect(r.notes.join(' ')).toMatch(/metric waste_qty was certified; the change cleared the certification/);
    expect((h.ont().metrics['waste_qty'] as { trust?: string }).trust).toBe('reviewed'); expect(h.ont().revision).toBe(3);
  });
  it('add_value_alias, add_dimension, add_join and edit_description apply and validate', async () => {
    const h = home(); const run = async (p: Parameters<typeof propose>[1]): Promise<void> => { const r = propose('plant', p, opts(h)); await reviewProposal('plant', r.id, { ...opts(h), decision: 'accept', by: 'sam' }); };
    await run({ kind: 'add_value_alias', target: 'dimension:part.material', change: { value: '4130', alias: 'chromoly steel' }, reason: 'spelling' });
    await run({ kind: 'edit_description', target: 'metric:waste_cost', change: { description: 'cost of scrapped pieces' }, reason: 'doc' }); await run({ kind: 'edit_description', target: 'ontology', change: { description: 'the plant' }, reason: 'doc' });
    await run({ kind: 'add_dimension', target: 'dimension:job.part_no', change: { dimension: { entity: 'job', column: 'part', type: 'string', synonyms: ['part number'] } }, reason: 'filter jobs by part' });
    const o = h.ont(); expect(o.dimensions['part.material']!.values!.canonical!['4130']).toContain('chromoly steel'); expect(o.metrics['waste_cost']!.description).toBe('cost of scrapped pieces'); expect(o.description).toBe('the plant'); expect((o.dimensions['job.part_no'] as { trust?: string }).trust).toBe('reviewed'); expect(o.revision).toBe(4);
    expect(readLines(siblingPath(h.ontologyFile, 'changelog')).map((l) => l['revision'])).toEqual([1, 2, 3, 4]);
    const a = await h.ask('how many scrap pieces of chromoly steel last quarter'); expect(a.status).toBe('ok'); expect(a.interpretation.join(' ')).toMatch(/4130/);
  });
  it('reject writes only a review line with the reason; a closed or unknown proposal is refused; --accept-all needs a kind and applies only that kind', async () => {
    const h = home(); const a = propose('plant', syn('job_count', 'orders'), opts(h)); const b = propose('plant', syn('job_count', 'work orders'), opts(h)); const c = propose('plant', { kind: 'edit_description', target: 'ontology', change: { description: 'x' }, reason: 'doc' }, opts(h));
    const bytes = fs.readFileSync(h.ontologyFile, 'utf8'); await reviewProposal('plant', a.id, { ...opts(h), decision: 'reject', note: 'orders are not jobs' }); expect(fs.readFileSync(h.ontologyFile, 'utf8')).toBe(bytes);
    await expect(reviewProposal('plant', a.id, { ...opts(h), decision: 'accept' })).rejects.toThrow(/already rejected/); await expect(reviewProposal('plant', 'p-00000000', { ...opts(h), decision: 'accept' })).rejects.toThrow(/No proposal/);
    await expect(acceptAll('plant', { ...opts(h), kind: '' })).rejects.toThrow(/--accept-all needs --kind/);
    const r = await acceptAll('plant', { ...opts(h), kind: 'add_synonym', by: 'sam' }); expect(r.accepted.map((x) => x.id)).toEqual([b.id]); expect(r.skipped).toBe(1); expect(h.ont().metrics['job_count']!.synonyms).toContain('work orders'); expect(h.ont().metrics['job_count']!.synonyms).not.toContain('orders');
    expect(listProposals('plant', opts(h)).proposals.map((x) => x.id)).toEqual([c.id]); expect(listProposals('plant', { ...opts(h), status: 'all' }).counts).toEqual({ pending: 1, accepted: 1, rejected: 1 });
  });
  it('two reviewers racing on the same proposal: exactly one wins; many different accepts at once all land, each with its own revision', async () => {
    const h = home(); const p = propose('plant', syn('job_count', 'tickets'), opts(h));
    const res = await Promise.allSettled([reviewProposal('plant', p.id, { ...opts(h), decision: 'accept', by: 'a' }), reviewProposal('plant', p.id, { ...opts(h), decision: 'accept', by: 'b' })]);
    expect(res.filter((r) => r.status === 'fulfilled')).toHaveLength(1); expect(h.ont().revision).toBe(1);
    const ids = ['t1', 't2', 't3', 't4', 't5'].map((s) => propose('plant', syn('job_count', `${s} jobs`), opts(h)).id);
    await Promise.all(ids.map((id) => reviewProposal('plant', id, { ...opts(h), decision: 'accept', by: 'x' }))); const o = h.ont(); expect(o.revision).toBe(6); expect(o.metrics['job_count']!.synonyms).toEqual(expect.arrayContaining(['t1 jobs', 't2 jobs', 't3 jobs', 't4 jobs', 't5 jobs']));
    expect(readLines(siblingPath(h.ontologyFile, 'changelog')).map((l) => l['revision']).sort()).toEqual([1, 2, 3, 4, 5, 6]);
  });
  it('a change that would make the file invalid after the fact writes nothing (validated before the write)', async () => {
    const h = home(); const p = propose('plant', syn('job_count', 'positions'), opts(h));
    const ont = h.ont(); delete (ont.entities as Record<string, unknown>)['job']; fs.writeFileSync(h.ontologyFile, JSON.stringify(ont));   // the file was damaged by hand since
    const bytes = fs.readFileSync(h.ontologyFile, 'utf8'); await expect(reviewProposal('plant', p.id, { ...opts(h), decision: 'accept' })).rejects.toThrow(/invalid|nothing was written/); expect(fs.readFileSync(h.ontologyFile, 'utf8')).toBe(bytes);
    expect(readProposals(proposalsFile(h.ontologyFile))[0]!.status).toBe('pending');
  });
});

describe('certify and uncertify', () => {
  it('mark one definition (by whom, when), bump the revision, log it; a join loses its "unreviewed" flag; uncertify goes back to the source default', async () => {
    const h = home({ reviewed: false, patch: (o) => { (o.joins!['scrap_part'] as { unreviewed?: true }).unreviewed = true; } });
    const before = await h.ask('how many jobs'); expect(before.trust).toBe('draft');
    const r = await certify('plant', 'join.scrap_part', { ...opts(h), by: 'sam', now: new Date('2026-12-17T10:00:00Z') }); expect(r).toMatchObject({ kind: 'join', id: 'scrap_part', revisionAfter: 1 });
    expect(h.ont().joins!['scrap_part']).toMatchObject({ trust: 'certified', certifiedBy: 'sam', certifiedAt: '2026-12-17T10:00:00.000Z' }); expect((h.ont().joins!['scrap_part'] as { unreviewed?: boolean }).unreviewed).toBeUndefined();
    expect(readLines(siblingPath(h.ontologyFile, 'changelog'))[0]).toMatchObject({ who: 'sam', what: 'certify join.scrap_part', action: 'certify' });
    await certify('plant', 'dimension.part.material', { ...opts(h), by: 'sam' }); await uncertify('plant', 'dimension.part.material', opts(h)); expect((h.ont().dimensions['part.material'] as { trust?: string }).trust).toBeUndefined();
    await expect(uncertify('plant', 'dimension.part.material', opts(h))).rejects.toThrow(/is not certified/); await expect(certify('plant', 'metric.nope', opts(h))).rejects.toThrow(/no metric "nope"/); await expect(certify('plant', 'waste_cost', opts(h))).rejects.toThrow(/not a definition reference/);
  });
  it('approve bumps the revision and logs the approval; the answer then reports reviewed', async () => {
    const h = home({ reviewed: false }); const { approveDraft } = await import('../src/setup.js'); const s = await approveDraft('plant', { ...opts(h), by: 'sam' }); expect(s.revision).toBe(1);
    const a = await h.ask('how many jobs'); expect(a.trust).toBe('reviewed'); expect(a.unreviewed).toBeUndefined(); expect(a.sources!.ontologyRevision).toBe(1); expect(readLines(siblingPath(h.ontologyFile, 'changelog'))[0]).toMatchObject({ who: 'sam', action: 'approve' });
  });
  it('certify is refused under ONTOLOGY_READONLY', async () => { const h = home(); await expect(certify('plant', 'metric.waste_cost', { cwd: h.dir, env: { ...h.env, ONTOLOGY_READONLY: '1' } })).rejects.toThrow(/read-only/); });
});

describe('MCP: what an agent is offered', () => {
  const connect = async (h: Home, env: NodeJS.ProcessEnv = {}) => { const server = createOntologyMCP(undefined, undefined, { env: { ...h.env, ...env } }); const [a, b] = InMemoryTransport.createLinkedPair(); const c = new Client({ name: 't', version: '0' }); await Promise.all([server.connect(a), c.connect(b)]); return c; };
  const call = async (c: Client, name: string, args: Record<string, unknown>) => { const r = await c.callTool({ name, arguments: args }); return { err: !!r.isError, body: ((r.content as Array<{ text: string }>)[0]!.text) }; };
  it('data_propose records a proposal and says a person must review it; certify and review are NOT tools', async () => {
    const h = home();
    {
      const c = await connect(h); const tools = (await c.listTools()).tools; const names = tools.map((t) => t.name);
      expect(names).toEqual(expect.arrayContaining(['data_propose', 'data_proposals', 'data_query'])); expect(names.filter((n) => /certif|review|accept/.test(n))).toEqual([]);
      const dq = tools.find((t) => t.name === 'data_query')!.description!; expect(dq).toMatch(/trust/); expect(dq).toMatch(/sources/); expect(dq).toMatch(/data_propose/); expect(dq).toMatch(/You cannot certify a definition or accept a proposal/);
      expect(tools.find((t) => t.name === 'data_propose')!.description).toMatch(/You cannot certify definitions or accept proposals/);
      const r = await call(c, 'data_propose', { kind: 'add_synonym', target: 'metric:waste_cost', change: { synonym: 'scrap bill' }, reason: 'asked twice', evidence: { questions: ['scrap bill last quarter'] } });
      expect(r.err).toBe(false); const j = JSON.parse(r.body); expect(j).toMatchObject({ status: 'pending', raised: true }); expect(j.message).toMatch(/Nothing in the ontology changed\. A person must review it: nexus-ontology review plant p-/); expect(h.ont().revision).toBeUndefined();
      const again = JSON.parse((await call(c, 'data_propose', { kind: 'add_synonym', target: 'metric:waste_cost', change: { synonym: 'scrap bill' }, reason: 'again' })).body); expect(again.raised).toBe(false); expect(again.id).toBe(j.id);
      const list = JSON.parse((await call(c, 'data_proposals', {})).body); expect(list.proposals.map((p: { id: string }) => p.id)).toEqual([j.id]); expect(list.proposals[0].by).toBe('agent');
      const bad = await call(c, 'data_propose', { kind: 'add_synonym', target: 'metric:nope', change: { synonym: 'x' }, reason: 'because' }); expect(bad.err).toBe(true); expect(bad.body).toMatch(/there is no metric "nope"/);
      const q = JSON.parse((await call(c, 'data_query', { question: 'how many jobs' })).body); expect(q.trust).toBe('reviewed'); expect(q.sources.tables).toEqual(['sf_jobs']);
      await c.close();
    }
  });
  it('the same MCP session sees a change a person accepts meanwhile (new revision, new definitions)', async () => {
    const h = home(); const c = await connect(h); const q = async (t: string) => JSON.parse((await call(c, 'data_query', { question: t })).body);
    const before = await q('what is the spoilage cost last quarter'); expect(before.status).toBe('unanswerable'); expect(before.sources.ontologyRevision).toBe(0);
    const p = JSON.parse((await call(c, 'data_propose', { kind: 'add_synonym', target: 'metric:waste_cost', change: { synonym: 'spoilage cost' }, reason: 'asked' })).body);
    expect((await q('what is the spoilage cost last quarter')).status).toBe('unanswerable');   // proposing changed nothing
    await reviewProposal('plant', p.id, { ...opts(h), decision: 'accept', by: 'sam' });
    const after = await q('what is the spoilage cost last quarter'); expect(after.status).toBe('ok'); expect(after.sources.ontologyRevision).toBe(1); await c.close();
  });
  it('a read-only server (sub-agents) can list proposals but cannot raise one', async () => {
    const h = home(); const c = await connect(h, { ONTOLOGY_READONLY: '1' }); const names = (await c.listTools()).tools.map((t) => t.name); expect(names).toContain('data_proposals'); expect(names).not.toContain('data_propose'); await c.close();
  });
});
