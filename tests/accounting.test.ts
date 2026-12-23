// SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Spitfire-Commercial
// 0.2.6: the accounting check alone, on hand-made (question, plan) pairs over invented rows. It can only veto: a wrong plan is stopped whatever produced it
// (the plans marked "as made before the fix" are what an earlier resolver build made for the same question), and the right plan passes.
import { beforeAll, describe, expect, it } from 'vitest';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as esbuild from 'esbuild';
import { account, claimsOf, type Verdict } from '../src/accounting.js';
import { Linker } from '../src/linker.js';
import { GuardedSource, MemorySource } from '../src/source.js';
import { loadSqlite, sqliteAvailable } from '../src/sqlite.js';
import type { Ontology, SemanticQuery } from '../src/types.js';

const sqlite = await sqliteAvailable();
const NOW = new Date('2026-12-22T20:00:00Z');
const text = (entity: string, column: string, synonyms: string[] = [column.replace(/_/g, ' ')]) => ({ entity, column, type: 'string' as const, synonyms, values: { sample: true } });
const entity = (table: string, one: string) => ({ table, primaryKey: 'id', synonyms: [one, `${one}s`] });
const count = (base: string) => ({ label: `number of ${base}s`, base, agg: 'count' as const, synonyms: [`${base}s`, `number of ${base}s`] });

const ont: Ontology = {
  version: 1, name: 'invented',
  entities: { task: entity('tasks', 'task'), order: entity('orders', 'order'), job: entity('jobs', 'job') },
  dimensions: {
    'task.status': text('task', 'status'), 'task.done': text('task', 'done'), 'task.to_do': text('task', 'to_do'),
    'order.status': text('order', 'status'), 'order.country': text('order', 'country'), 'order.channel': text('order', 'channel'), 'order.region': text('order', 'region'),
    'order.placed_on': { entity: 'order', column: 'placed_on', type: 'date', synonyms: ['placed on'] },
    'job.status': text('job', 'status'), 'job.stage': text('job', 'stage'),
  },
  metrics: {
    task_count: count('task'), order_count: { ...count('order'), time: 'order.placed_on' }, job_count: count('job'),
    made_count: { label: 'made jobs', base: 'job', agg: 'count', synonyms: ['made'], where: [{ dimension: 'job.stage', op: 'eq', value: 'weld' }] },
  },
};
const rows = <T>(n: number, f: (k: number) => T): T[] => Array.from({ length: n }, (_, k) => f(k));
const source = new MemorySource({
  tasks: rows(24, (k) => ({ id: k + 1, status: ['done', 'open', 'to do', 'not done', 'held', 'late'][k % 6], done: k % 3 ? 'no' : 'yes', to_do: k % 4 ? 'no' : 'yes' })),
  orders: rows(24, (k) => ({ id: k + 1, status: ['open', 'held', 'new'][k % 3], country: ['AT', 'FR', 'NO', 'OF'][k % 4], channel: ['web', 'north', 'post'][k % 3], region: ['north', 'south'][k % 2], placed_on: '2026-12-22' })),
  jobs: rows(20, (k) => ({ id: k + 1, status: ['made', 'done', 'open', 'held'][k % 4], stage: k === 19 ? 'only' : ['cut', 'weld'][k % 2] })),
});
let linker: Linker;
beforeAll(async () => { linker = new Linker(ont); await linker.build(source); await linker.classify(new GuardedSource(source, ont), ['task.done', 'task.to_do']); });

const check = (question: string, query: SemanticQuery, choices?: Record<string, string>): Verdict => account({ question, ontology: ont, linker, query, now: NOW, zone: 'UTC', ...(choices ? { choices } : {}) });
const eq = (dimension: string, value: unknown) => ({ dimension, op: 'eq' as const, value });
const neq = (dimension: string, value: unknown) => ({ dimension, op: 'neq' as const, value });
const q = (metric: string, ...filters: NonNullable<SemanticQuery['filters']>): SemanticQuery => ({ metric, ...(filters.length ? { filters } : {}) });
const passes = (question: string, query: SemanticQuery, choices?: Record<string, string>): void => { expect(check(question, query, choices), question).toEqual({ ok: true }); };
const vetoed = (question: string, query: SemanticQuery, kind: string, choices?: Record<string, string>): void => { const v = check(question, query, choices); expect(v.ok ? 'ok' : v.kind, `${question} ${JSON.stringify(query)}`).toBe(kind); };

describe('claims', () => {
  it('one phrase carries every reading; a capital code is a value only when written in capitals', () => {
    const at = (s: string) => claimsOf(s, ont, linker).filter((c) => !c.optional && (c.text === 'to do' || c.text === 'at' || c.text === 'no')).map((c) => `${c.kind}:${c.dim ?? ''}`).sort();
    expect(at('how many to do tasks')).toEqual(['name:task.to_do', 'value:task.status']);
    expect(at('how many open AT orders')).toEqual(['value:order.country']);
    expect(at('how many open orders at the office')).toEqual([]);
    expect(at('how many NO orders')).toEqual(['value:order.country']);
    expect(at('orders with no country')).toEqual(['negator:']);
  });
});

describe('a claim nothing uses', () => {
  it('F14: a capital code after another condition (the plan as made before the fix)', () => {
    vetoed('how many open AT orders', q('order_count', eq('order.status', 'open')), 'unknown_value');
    vetoed('held OF orders', q('order_count', eq('order.status', 'held')), 'unknown_value');
    passes('how many open AT orders', q('order_count', eq('order.status', 'open'), eq('order.country', 'AT')));
    // where a place can follow, the capital word may as well be the preposition
    vetoed('how many orders AT the north region', q('order_count', eq('order.country', 'AT'), eq('order.region', 'north')), 'unknown_value');
  });
  it('F15: the value "to do" beside a column named to_do (the plans as made before the fix)', () => {
    vetoed('how many to do tasks', q('task_count'), 'ambiguous');
    vetoed('how many tasks to do', q('task_count'), 'ambiguous');
    vetoed('how many tasks with status to do', q('task_count', { dimension: 'task.status', op: 'present', value: null }), 'internal_mismatch');   // (the column's name before its value asks for no "has a status")
    passes('how many tasks with status to do', q('task_count', eq('task.status', 'to do')));
  });
  it('a negation, a period, an operator', () => {
    vetoed('how many open orders not held', q('order_count', eq('order.status', 'open')), 'unknown_value');
    vetoed('how many orders without country FR', q('order_count', eq('order.country', 'FR')), 'unknown_value');
    passes('how many orders without country FR', q('order_count', neq('order.country', 'FR')));
    vetoed('how many orders today', q('order_count'), 'unknown_value');
    passes('how many orders today', { metric: 'order_count', time: { from: '2026-12-22', to: '2026-12-22', kind: 'day', label: 'today' } });
    vetoed('average orders', q('order_count'), 'unknown_value');
  });
});

describe('two readings and no cue', () => {
  it('a value of two columns; the name of one pins it', () => {
    vetoed('how many north orders', q('order_count', eq('order.channel', 'north')), 'ambiguous');
    passes('how many orders in the north region', q('order_count', eq('order.region', 'north')));
    passes('how many orders with channel north', q('order_count', eq('order.channel', 'north')));
    vetoed('how many orders with channel north', q('order_count', eq('order.region', 'north')), 'unknown_value');
    passes('how many north orders', q('order_count', eq('order.channel', 'north')), { north: 'order.channel=north' });
  });
  it('a value and a yes/no column of that name', () => {
    vetoed('how many done tasks', q('task_count', eq('task.status', 'done')), 'ambiguous');
    vetoed('how many done tasks', q('task_count', eq('task.done', 'yes')), 'ambiguous');
    passes('how many tasks with status done', q('task_count', eq('task.status', 'done')));
  });
  it('F18: a value that starts with a negation is also the negation of the shorter value', () => {
    vetoed('how many tasks not done', q('task_count', eq('task.status', 'not done')), 'ambiguous');
    passes('how many tasks with status not done', q('task_count', eq('task.status', 'not done')));
    passes('how many tasks without status done', q('task_count', neq('task.status', 'done')));
    passes('how many tasks not done', q('task_count', eq('task.status', 'not done')), { 'not done': 'task.status=not done' });
    passes('how many tasks not done', q('task_count', neq('task.status', 'done')), { 'not done': 'not:task.status=done' });
  });
  it('F16: a definition whose label holds the word takes over after a cue named the column (the plan as made before the fix)', () => {
    vetoed('how many jobs with status made', q('made_count', { dimension: 'job.status', op: 'present', value: null }), 'internal_mismatch');
    vetoed('how many jobs with status made', q('made_count'), 'unknown_value');
    vetoed('how many jobs with status made', q('made_count', eq('job.status', 'made')), 'internal_mismatch', { made: 'job.status=open' });
    passes('how many jobs with status made', q('job_count', eq('job.status', 'made')));
    // the value was chosen (or a column's name pins it): the definition resting on the same word is a second reading taken along (as made before the fix)
    vetoed('how many made jobs', q('made_count', eq('job.status', 'made')), 'internal_mismatch', { made: 'job.status=made' });
    vetoed('how many jobs with status made', q('made_count', eq('job.status', 'made')), 'internal_mismatch');
    passes('how many made jobs', q('made_count'));   // (the definition's label, exactly: a reviewer said what the words mean)
    vetoed('how many jobs made', q('made_count', eq('job.status', 'made')), 'internal_mismatch');
    passes('how many made jobs', q('made_count'), { made: 'metric:made_count' });
    passes('how many jobs are made', q('job_count', eq('job.status', 'made')), { 'jobs made': 'job_count' });   // (the plain count chosen: the word has one reading left)
    passes('how many made jobs in weld stage', q('made_count'), { made: 'metric:made_count' });   // (a definition's own declared condition is applied by the query: no unused claim)
  });
});

describe('choices are exact', () => {
  it('F13: the chosen reading, on that word, and nothing else from it (the plans as made before the fix)', () => {
    const flag = { done: 'task.done=yes' }; const value = { done: 'task.status=done' };
    vetoed('how many done tasks', q('task_count', eq('task.status', 'done')), 'internal_mismatch', flag);
    vetoed('how many done tasks', q('task_count', eq('task.done', 'yes'), eq('task.status', 'done')), 'internal_mismatch', flag);
    vetoed('tasks not done', q('task_count', neq('task.done', 'yes')), 'internal_mismatch', value);
    vetoed('tasks that are done', q('task_count', eq('task.done', 'yes')), 'internal_mismatch', value);
    passes('how many done tasks', q('task_count', eq('task.done', 'yes')), flag);
    passes('how many done tasks', q('task_count', eq('task.status', 'done')), value);
    passes('tasks not done', q('task_count', neq('task.status', 'done')), value);
    passes('tasks not done', q('task_count', eq('task.done', 'no')), flag);
    passes('how many tasks with done no', q('task_count', eq('task.done', 'no')));   // "<column> no" is that column's "no" rows
  });
});

describe('a plan no word backs', () => {
  it('a filter, a grouping, a period, a negation', () => {
    vetoed('how many orders', q('order_count', eq('order.status', 'open')), 'internal_mismatch');
    vetoed('how many open orders', q('order_count', eq('order.status', 'open'), eq('order.channel', 'web')), 'internal_mismatch');
    vetoed('how many orders', { metric: 'order_count', groupBy: ['order.status'] }, 'internal_mismatch');
    vetoed('how many orders', { metric: 'order_count', time: { from: '2026-12-22', to: '2026-12-22', kind: 'day', label: 'today' } }, 'internal_mismatch');
    vetoed('how many open orders', q('order_count', neq('order.status', 'open')), 'internal_mismatch');
  });
});

describe('what else is never dropped or added', () => {
  it('two values of one column that nothing joins; a column\'s name is not "has one" beside its value', () => {
    // (side by side they are either of the two; with a word between them nothing says so)
    expect(check('how many held open orders', q('order_count', { dimension: 'order.status', op: 'in', value: ['held', 'open'] })).ok).toBe(true);
    vetoed('how many held orders open', q('order_count', { dimension: 'order.status', op: 'in', value: ['held', 'open'] }), 'unknown_value');
    passes('how many held or open orders', q('order_count', { dimension: 'order.status', op: 'in', value: ['held', 'open'] }));
    vetoed('how many orders without status held', q('order_count', { dimension: 'order.status', op: 'empty', value: null }, eq('order.status', 'held')), 'internal_mismatch');
  });
});

describe('negative words that are no negator, and negators that are no negation', () => {
  it('"is empty", "no more than", the verb of the period\'s own date column', () => {
    passes('how many orders where channel is empty', q('order_count', { dimension: 'order.channel', op: 'empty', value: null }));
    const t = { from: '2026-12-22', to: '2026-12-22', kind: 'day', label: 'today', dimension: 'order.placed_on' };
    passes('how many orders placed today', { metric: 'order_count', time: t });
  });
});

describe('one name on the counted table and on a linked one', () => {
  it('a bare yes/no name is the counted table\'s own column', async () => {
    const two: Ontology = { version: 1, name: 'two (invented)', entities: { site: entity('sites', 'site'), visit: entity('visits', 'visit') },
      joins: { visit_to_site: { from: 'visit', to: 'site', on: [{ left: 'site_id', right: 'id' }] } },
      dimensions: { 'site.paid': text('site', 'paid'), 'visit.paid': text('visit', 'paid') }, metrics: { visit_count: count('visit') } };
    const data = new MemorySource({ sites: rows(4, (k) => ({ id: k + 1, paid: k % 2 ? 'yes' : 'no' })), visits: rows(8, (k) => ({ id: k + 1, site_id: 1 + (k % 4), paid: k % 3 ? 'yes' : 'no' })) });
    const both = new Linker(two); const guarded = new GuardedSource(data, two); await both.build(guarded); await both.classify(guarded, ['site.paid', 'visit.paid']);
    expect(account({ question: 'how many visits with paid', ontology: two, linker: both, query: { metric: 'visit_count', filters: [eq('visit.paid', 'yes')] } })).toEqual({ ok: true });
  });
});

describe('ordinary questions pass', () => {
  it('the sentence\'s own words are no claims', () => {
    for (const s of ['orders in total', 'show me all orders', 'how many orders do we have', 'please give me the number of orders', 'can you tell me how many orders we got', 'how many orders are there']) passes(s, q('order_count'));
    passes('how many open orders do we have', q('order_count', eq('order.status', 'open')));
    passes('how many open orders by country', { metric: 'order_count', filters: [eq('order.status', 'open')], groupBy: ['order.country'] });
    passes('how many open or held orders', q('order_count', { dimension: 'order.status', op: 'in', value: ['open', 'held'] }));
    passes('how many orders in FR and web', q('order_count', eq('order.country', 'FR'), eq('order.channel', 'web')));
  });
});

describe('the third validation pass: lists after a negation, limiting words (hand-made plans)', () => {
  const list = (dimension: string, op: 'in' | 'neq', value: string[]) => ({ dimension, op, value });
  it('after an excluding word every item of the list is excluded: a plan that requires or drops one is vetoed', () => {
    passes('how many orders excluding held and web', q('order_count', neq('order.status', 'held'), neq('order.channel', 'web')));
    vetoed('how many orders excluding held and web', q('order_count', neq('order.status', 'held'), eq('order.channel', 'web')), 'internal_mismatch');
    vetoed('how many orders other than held, web', q('order_count', neq('order.status', 'held'), eq('order.channel', 'web')), 'internal_mismatch');
    passes('how many orders without FR or web', q('order_count', neq('order.country', 'FR'), neq('order.channel', 'web')));
    // a form the list reading does not see: the later value still may not simply be required
    vetoed('how many orders excluding held as well as web', q('order_count', neq('order.status', 'held'), eq('order.channel', 'web')), 'unknown_value');
    vetoed('how many orders excluding held in web', q('order_count', neq('order.status', 'held'), eq('order.channel', 'web')), 'unknown_value');   // (nothing positive after an excluding word)
  });
  it('after "not" the word "and" is asked back; a choice keeps the negation', () => {
    const first = q('order_count', neq('order.status', 'held'), eq('order.channel', 'web'));
    vetoed('how many orders not held and web', first, 'ambiguous');
    passes('how many orders not held and web', first, { 'held and web': 'scope:first' });
    vetoed('how many orders not held and web', first, 'internal_mismatch', { 'held and web': 'scope:all' });
    vetoed('how many orders excluding held and web', first, 'internal_mismatch', { web: 'order.channel=web' });
    passes('how many orders not held and not web', q('order_count', neq('order.status', 'held'), neq('order.channel', 'web')));
    vetoed("how many orders that weren't or held", q('order_count', neq('order.status', 'held')), 'unknown_value');
  });
  it('a limiting word that a column holds is never taken for the value without asking', () => {
    const value = q('job_count', eq('job.stage', 'only'));
    vetoed('how many only jobs', value, 'ambiguous');
    passes('how many only jobs', value, { only: 'job.stage=only' });
    passes('how many jobs with stage only', value);
  });
  it('two values of one column side by side are either, and the answer says so', () => {
    const v = check('how many open held orders', q('order_count', list('order.status', 'in', ['open', 'held'])));
    expect(v.ok).toBe(true); expect(v.ok && v.notes?.[0]).toContain('either');
    vetoed('how many open orders that held', q('order_count', list('order.status', 'in', ['open', 'held'])), 'unknown_value');
  });
});

describe.runIf(sqlite)('--choose on the command line', () => {
  it('F17: the command the CLI prints for a reading runs as it stands and answers that reading', async () => {
    const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ont-choose-'))); const file = path.join(dir, 'tasks.sqlite'); const cli = path.join(dir, 'cli.mjs');
    try {
      const { DatabaseSync } = await loadSqlite() as unknown as { DatabaseSync: new (p: string) => { exec(s: string): void; close(): void } };
      const db = new DatabaseSync(file); db.exec("CREATE TABLE tasks (id INTEGER PRIMARY KEY, status TEXT, done TEXT); INSERT INTO tasks (status, done) VALUES ('done','no'),('done','no'),('done','yes'),('open','yes'),('open','yes'),('open','yes'),('open','no');"); db.close();
      const config = path.join(dir, 'config.json'); fs.writeFileSync(path.join(dir, 'ont.json'), JSON.stringify({ version: 1, name: 'tasks (invented)', entities: { task: ont.entities['task'] }, joins: {}, dimensions: { 'task.status': text('task', 'status'), 'task.done': text('task', 'done') }, metrics: { task_count: count('task') } }));
      fs.writeFileSync(config, JSON.stringify({ sources: { t: { ontology: './ont.json', source: { type: 'sqlite', path: file } } } }));
      await esbuild.build({ entryPoints: [path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'src', 'cli.ts')], outfile: cli, bundle: true, platform: 'node', format: 'esm', target: 'node22', logLevel: 'silent', banner: { js: 'import { createRequire as __cr } from "node:module"; const require = __cr(import.meta.url);' } });
      const env = { HOME: dir, PATH: process.env['PATH'] ?? '', ONTOLOGY_NO_DEMO: '1', ONTOLOGY_NO_AUDIT: '1' } as NodeJS.ProcessEnv;
      const asked = spawnSync(process.execPath, [cli, 'ask', 'how many done tasks', '--source', 't', '--config', config], { cwd: dir, env, encoding: 'utf8', timeout: 30000 });
      expect(asked.stdout, asked.stdout + asked.stderr).toContain('[ambiguous]');
      const commands = asked.stdout.split('\n').map((l) => l.trim()).filter((l) => l.startsWith('nexus-ontology ask '));
      expect(commands.length).toBe(2);
      // run exactly what was printed, through a shell, with "nexus-ontology" standing for this build
      const run = commands.map((c) => spawnSync('bash', ['-c', `nexus-ontology() { "${process.execPath}" "${cli}" "$@"; }\n${c} --json`], { cwd: dir, env, encoding: 'utf8', timeout: 30000 }));
      const figures = run.map((r) => JSON.parse(r.stdout) as { status: string; rows: Array<Record<string, number>> }).map((a) => [a.status, a.rows[0]?.['task_count']]);
      expect(figures.sort()).toEqual([['ok', 3], ['ok', 4]]);
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  }, 60_000);
});

describe('a reviewed definition is the reading of the exact phrase it names', () => {
  const stored: Ontology = {
    version: 1, name: 'invented parcels', entities: { parcel: entity('parcels', 'parcel') },
    dimensions: { 'parcel.kind': text('parcel', 'kind'), 'parcel.shape': text('parcel', 'shape'), 'parcel.state': text('parcel', 'state'), 'parcel.via': text('parcel', 'via'), 'parcel.progress': text('parcel', 'progress') },
    metrics: {
      parcel_count: count('parcel'),
      crate_count: { label: 'number of crate parcels', base: 'parcel', agg: 'count', synonyms: ['crates', 'crate parcels'], where: [{ dimension: 'parcel.kind', op: 'eq', value: 'Crate' }] },
      ever_sealed_count: { label: 'parcels ever sealed', base: 'parcel', agg: 'count', synonyms: ['ever sealed'], where: [{ dimension: 'parcel.progress', op: 'eq', value: 'in progress' }] },
      desk_count: { label: 'parcels taken in at a desk', base: 'parcel', agg: 'count', synonyms: ['taken in at a desk'], where: [{ dimension: 'parcel.shape', op: 'eq', value: 'crates' }] },
      moving_count: { label: 'moving parcels', base: 'parcel', agg: 'count', synonyms: ['progress'], where: [{ dimension: 'parcel.state', op: 'eq', value: 'open' }] },
      twin_a: { label: 'first tubes', base: 'parcel', agg: 'count', synonyms: ['tubes'], where: [{ dimension: 'parcel.state', op: 'eq', value: 'open' }] },
      twin_b: { label: 'second tubes', base: 'parcel', agg: 'count', synonyms: ['tubes'], where: [{ dimension: 'parcel.state', op: 'eq', value: 'held' }] },
    },
  };
  let own: Linker;
  beforeAll(async () => {
    own = new Linker(stored);
    await own.build(new MemorySource({ parcels: rows(24, (k) => ({ id: k + 1, kind: ['Crate', 'Box'][k % 2], shape: ['crates', 'tubes', 'bags'][k % 3], state: ['sealed', 'open', 'held'][k % 3], via: ['in', 'road', 'desk'][k % 3], progress: ['in progress', 'waiting', 'ever'][k % 3] })) }));
  });
  const of = (question: string, query: SemanticQuery): string => { const v = account({ question, ontology: stored, linker: own, query, now: NOW, zone: 'UTC' }); return v.ok ? 'ok' : v.kind; };

  it('the words inside the exact phrase are no value and no small word of their own', () => {
    expect(of('how many crates', q('crate_count'))).toBe('ok');                       // (also a value of two columns)
    expect(of('how many crate parcels', q('crate_count'))).toBe('ok');
    expect(of('parcels ever sealed', q('ever_sealed_count'))).toBe('ok');             // ("ever", "sealed" are values)
    expect(of('parcels taken in at a desk', q('desk_count'))).toBe('ok');             // ("in", "desk" are values)
    expect(of('how many open crates', q('crate_count', eq('parcel.state', 'open')))).toBe('ok');
  });
  it('a condition that rests on words of the phrase is backed by nothing', () => {
    expect(of('parcels ever sealed', q('ever_sealed_count', eq('parcel.state', 'sealed')))).toBe('internal_mismatch');
    expect(of('how many crates', q('crate_count', eq('parcel.shape', 'crates')))).toBe('internal_mismatch');
  });
  it('a definition that does not match exactly, two that tie, a longer value, a cue or a negation: vetoed as before', () => {
    expect(of('sealed parcels ever', q('ever_sealed_count'))).not.toBe('ok');
    expect(of('how many tubes', q('twin_a'))).toBe('ambiguous');                       // (two definitions of the same words)
    expect(of('how many in progress parcels', q('moving_count'))).not.toBe('ok');     // (the value "in progress" is longer)
    expect(of('how many parcels with shape crates', q('crate_count'))).not.toBe('ok');
    expect(of('how many parcels with shape crates', q('parcel_count', eq('parcel.shape', 'crates')))).toBe('ok');
    expect(of('how many parcels not crates', q('crate_count'))).not.toBe('ok');
  });
});

describe('the scope of a negation, chosen readings included (hand-made plans)', () => {
  const stored: Ontology = {
    version: 1, name: 'invented scoped', entities: { order: entity('orders', 'order') },
    dimensions: { 'order.channel': text('order', 'channel'), 'order.status': text('order', 'status'), 'order.country': text('order', 'country') },
    metrics: { order_count: count('order'), made_count: { label: 'made jobs', base: 'order', agg: 'count', synonyms: ['made'], where: [{ dimension: 'order.status', op: 'eq', value: 'welded' }] } },
  };
  let own: Linker;
  beforeAll(async () => {
    own = new Linker(stored);
    await own.build(new MemorySource({ orders: rows(24, (k) => ({ id: k + 1, channel: ['web', 'shop'][k % 2], status: ['open', 'held', 'welded'][k % 3], country: ['OR', 'IN', 'DE', 'BY'][k % 4] })) }));
  });
  const of = (question: string, query: SemanticQuery, choices?: Record<string, string>): string => { const v = account({ question, ontology: stored, linker: own, query, now: NOW, zone: 'UTC', ...(choices ? { choices } : {}) }); return v.ok ? 'ok' : v.kind; };
  const or = { or: 'order.country=OR' };
  const web = neq('order.channel', 'web'); const bare = q('order_count', web, eq('order.country', 'OR')); const both = q('order_count', web, neq('order.country', 'OR'));

  it('a chosen reading the negation reaches and the plan requires is a mismatch (the plan an earlier resolver made)', () => {
    for (const x of ['excluding web and OR', 'except web and OR', 'without web, OR', 'other than web and OR', 'excluding web or OR']) {
      expect(of(`how many orders ${x}`, bare, or), x).toBe('internal_mismatch');
      expect(of(`how many orders ${x}`, both, or), x).toBe('ok');
    }
    expect(of('how many orders not web and OR', bare, { ...or, 'web and or': 'scope:all' })).toBe('internal_mismatch');
    expect(of('how many orders not web and OR', both, { ...or, 'web and or': 'scope:all' })).toBe('ok');
    expect(of('how many orders not web and OR', bare, { ...or, 'web and or': 'scope:first' })).toBe('ok');
    expect(of('how many orders not web and OR', bare, or)).toBe('ambiguous');
    expect(of('how many orders excluding OR and web', bare, or)).toBe('internal_mismatch');
    expect(of('how many orders excluding web and or', bare, or)).toBe('internal_mismatch');
    expect(of('how many orders excluding the OR', q('order_count', eq('order.country', 'OR')), or)).toBe('internal_mismatch');
    expect(of('how many orders excluding web as well as OR', bare, or)).toBe('internal_mismatch');   // (no list: still after an excluding word)
    expect(of('how many orders excluding web or DE', q('order_count', web, eq('order.country', 'OR')), or)).not.toBe('ok');
  });
  it('a chosen reading outside every scope is not negated; grammar leaves the other reading', () => {
    expect(of('how many OR orders excluding web', bare, or)).toBe('ok');
    expect(of('how many orders excluding web in OR', bare, or)).not.toBe('ok');   // (after an excluding word nothing is required)
    expect(of('how many orders excluding web and OR', q('order_count', web), { or: 'grammar' })).toBe('ok');
  });
  it('an "or" that starts before the excluding word keeps its two sides; one after it cannot hold what is excluded', () => {
    const any = (...value: NonNullable<SemanticQuery['filters']>) => ({ dimension: '', op: 'any' as const, value });
    expect(of('how many orders with status held or without channel web', q('order_count', any(eq('order.status', 'held'), web)))).toBe('ok');
    expect(of('how many orders except held or web', q('order_count', any(neq('order.status', 'held'), web)))).not.toBe('ok');
  });
  it('a definition cannot be excluded: counting it where its words are reached is a mismatch', () => {
    expect(of('how many orders excluding web and made', q('made_count', web), { made: 'metric:made_count' })).toBe('internal_mismatch');
  });
});

describe('a period listed after an excluding word', () => {
  const march = (question: string, ...filters: NonNullable<SemanticQuery['filters']>): string => { const v = check(question, { metric: 'order_count', ...(filters.length ? { filters } : {}), time: { dimension: 'order.placed_on', from: '2026-11-01', to: '2026-11-30', kind: 'calendar_month', label: 'last month' } }); return v.ok ? 'ok' : v.kind; };
  it('is never silently the period to count in', () => {
    const web = neq('order.channel', 'web'); const north = neq('order.channel', 'north');
    for (const x of ['excluding web and last month', 'except web & last month', 'without web and also last month', 'other than web and in the last month']) expect(march(`how many orders ${x}`, web), x).not.toBe('ok');
    expect(march('how many orders without web, north and last month', web, north)).not.toBe('ok');
  });
  it('said before the excluding word it is the period; after it, joined or not, it is refused', () => {
    const web = neq('order.channel', 'web');
    expect(march('how many orders last month excluding web', web)).toBe('ok');
    for (const x of ['excluding web last month', 'excluding web, last month', 'excluding web/last month', 'excluding web in the last month', 'excluding web and those from last month']) expect(march(`how many orders ${x}`, web), x).toBe('unknown_value');
  });
});

describe('after an excluding word nothing positive may follow (hand-made plans)', () => {
  const web = neq('order.channel', 'web');
  it('a required value, a comparison, a later grouping that is not last: refused; a last "by" / "per" grouping stays', () => {
    for (const x of ['excluding web orders and orders from FR', 'except web and those from FR', 'apart from web plus FR', 'but not web, FR', 'leaving out web/FR', 'not counting web with FR']) expect(check(`how many orders ${x}`, q('order_count', web, eq('order.country', 'FR'))).ok, x).toBe(false);
    passes('how many orders excluding web by status', { metric: 'order_count', filters: [web], groupBy: ['order.status'] });
    passes('how many orders excluding web per status', { metric: 'order_count', filters: [web], groupBy: ['order.status'] });
    passes('how many FR orders excluding web', q('order_count', eq('order.country', 'FR'), web));
  });
});
