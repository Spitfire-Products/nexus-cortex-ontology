import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { StdbHttpSource, StdbError, assertSelectOnly, decodeResult, decodeValue, readCliToken } from '../src/stdb.js';

const FAKE_TOKEN = 'fake.token.value';
const optSome = { Sum: { variants: [{ name: { some: 'some' }, algebraic_type: { U32: [] } }, { name: { some: 'none' }, algebraic_type: { Product: { elements: [] } } }] } };
const resp = (elements: Array<{ name: unknown; algebraic_type?: unknown }>, rows: unknown[][]) => [{ schema: { elements }, rows, total_duration_micros: 12 }];
function fakeFetch(handler: (url: string, init: RequestInit) => { status?: number; body: unknown }) {
  const calls: Array<{ url: string; init: RequestInit }> = [];
  const f = (async (url: string, init: RequestInit) => { calls.push({ url, init }); const r = handler(url, init); return new Response(typeof r.body === 'string' ? r.body : JSON.stringify(r.body), { status: r.status ?? 200 }); }) as unknown as typeof fetch;
  return { f, calls };
}

describe('stdb-http adapter (injected fake fetch; no network)', () => {
  it('decodes Option columns: [0,v] = some, [1,[]] = none - with and without type info', () => {
    expect(decodeValue([0, 7], optSome)).toBe(7); expect(decodeValue([1, []], optSome)).toBeNull();
    expect(decodeValue([0, 'x'])).toBe('x'); expect(decodeValue([1, []])).toBeNull(); expect(decodeValue(5)).toBe(5); expect(decodeValue([1, 2, 3])).toEqual([1, 2, 3]);
    expect(decodeValue([1_700_000_000_000_000], { Product: { elements: [{ name: { some: '__timestamp_micros_since_unix_epoch__' }, algebraic_type: { I64: [] } }] } })).toBe('2023-11-14T22:13:20.000Z');
    const d = decodeResult(resp([{ name: { some: 'id' } }, { name: { some: 'note' } }, { name: 'plain' }], [[1, [0, 'hi'], 3], [2, [1, []], 4]]));
    expect(d.columns).toEqual(['id', 'note', 'plain']); expect(d.rows).toEqual([{ id: 1, note: 'hi', plain: 3 }, { id: 2, note: null, plain: 4 }]);
    expect(() => decodeResult({ nope: 1 })).toThrow(/unexpected response/);
  });
  it('fetch() pushes a simple WHERE + LIMIT down as ONE select, sends the bearer token, and returns decoded rows', async () => {
    const { f, calls } = fakeFetch(() => ({ body: resp([{ name: { some: 'material' } }, { name: { some: 'od_in' } }, { name: { some: 'wall_in' }, algebraic_type: optSome }], [['4130', 2.5, [0, 0.12]], ['4130', 3, [1, []]]]) }));
    const s = new StdbHttpSource({ database: 'example-db', token: FAKE_TOKEN, fetchImpl: f });
    const rows = await s.fetch('sf_remnants', { columns: ['material', 'od_in', 'wall_in'], where: [{ col: 'material', op: 'in', value: ['4130', "AISI 4130"] }, { col: 'od_in', op: 'gt', value: 2 }, { col: 'od_in', op: 'lt', value: 4 }], limit: 10 });
    expect(rows).toEqual([{ material: '4130', od_in: 2.5, wall_in: 0.12 }, { material: '4130', od_in: 3, wall_in: null }]);
    expect(calls).toHaveLength(1); expect(calls[0]!.url).toBe('https://maincloud.spacetimedb.com/v1/database/example-db/sql'); expect(calls[0]!.init.method).toBe('POST');
    expect(calls[0]!.init.body).toBe(`SELECT "material", "od_in", "wall_in" FROM "sf_remnants" WHERE ("material" = '4130' OR "material" = 'AISI 4130') AND "od_in" > 2 AND "od_in" < 4 LIMIT 10`);
    expect((calls[0]!.init.headers as Record<string, string>)['Authorization']).toBe(`Bearer ${FAKE_TOKEN}`);
    expect(s.statements).toEqual([calls[0]!.init.body]);
  });
  it('applies the full WHERE in code too (what the backend could not take is not silently dropped), and never pushes LIMIT then', async () => {
    const { f, calls } = fakeFetch(() => ({ body: resp([{ name: 'a' }], [[1], [2], [3], [4]]) }));
    const s = new StdbHttpSource({ database: 'db', token: FAKE_TOKEN, fetchImpl: f, maxPushedIn: 2 });
    const r = await s.fetch('t', { columns: ['a'], where: [{ col: 'a', op: 'in', value: [1, 2, 3] }, { col: 'a', op: 'neq', value: 2 }], limit: 1 });
    expect(r).toEqual([{ a: 1 }]); expect(String(calls[0]!.init.body)).toBe('SELECT "a" FROM "t"');
  });
  it('count() uses COUNT(*), columns() learns names from LIMIT 0 and caches them', async () => {
    const { f, calls } = fakeFetch((_u, init) => ({ body: /COUNT/.test(String(init.body)) ? resp([{ name: { some: 'n' } }], [[80]]) : resp([{ name: 'id' }, { name: 'status' }], []) }));
    const s = new StdbHttpSource({ database: 'db', token: FAKE_TOKEN, fetchImpl: f, tables: ['t'] });
    expect(await s.count('t')).toBe(80); expect(await s.columns('t')).toEqual(['id', 'status']); await s.columns('t'); expect(calls).toHaveLength(2);
    expect(s.statements).toEqual(['SELECT COUNT(*) AS n FROM "t"', 'SELECT * FROM "t" LIMIT 0']); expect(await s.tables()).toEqual(['t']);
  });
  it('maps HTTP failures to typed errors, and never leaks the token', async () => {
    const run = async (status: number, body: string) => { const { f } = fakeFetch(() => ({ status, body })); return new StdbHttpSource({ database: 'db', token: FAKE_TOKEN, fetchImpl: f }).sql('SELECT a FROM t').catch((e: StdbError) => e); };
    for (const [status, code] of [[401, 'auth'], [403, 'auth'], [404, 'not_found'], [400, 'bad_query'], [500, 'server']] as const) { const e = await run(status, `boom ${FAKE_TOKEN}`); expect(e).toBeInstanceOf(StdbError); expect((e as StdbError).code).toBe(code); if (status !== 400 && status !== 500) expect((e as StdbError).message).not.toContain(FAKE_TOKEN); }
    const bad = await run(200, 'not json'); expect((bad as StdbError).code).toBe('decode');
    const net = await new StdbHttpSource({ database: 'db', token: FAKE_TOKEN, fetchImpl: (async () => { throw new Error('ECONNRESET'); }) as unknown as typeof fetch }).sql('SELECT a FROM t').catch((e: StdbError) => e); expect((net as StdbError).code).toBe('network');
  });
  it('refuses anything that is not a single SELECT (and sends nothing)', async () => {
    const { f, calls } = fakeFetch(() => ({ body: [] })); const s = new StdbHttpSource({ database: 'db', token: FAKE_TOKEN, fetchImpl: f });
    for (const bad of ['DELETE FROM t', 'INSERT INTO t VALUES (1)', 'UPDATE t SET a = 1', 'DROP TABLE t', 'SELECT 1; DROP TABLE t', 'SELECT a FROM t; SELECT b FROM u', '  call reducer()', 'SELECT a FROM t WHERE x = 1 OR delete', '']) await expect(s.sql(bad)).rejects.toMatchObject({ code: 'refused' });
    expect(calls).toHaveLength(0);
    expect(assertSelectOnly("SELECT a FROM t WHERE n = 'drop table; delete'")).toContain("'drop table; delete'"); expect(assertSelectOnly('select a from t;')).toBe('select a from t');
    expect(() => new StdbHttpSource({ database: 'db/../x' })).toThrow(/unsafe/);
    await expect(s.fetch("t; DROP TABLE x", { columns: ['a'] })).rejects.toThrow(/unsafe identifier/);
  });
  it('reads the token from the CLI config file at runtime (and returns undefined when absent)', () => {
    const f = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'stdb-')), 'cli.toml'); fs.writeFileSync(f, `default_server = "maincloud"\nspacetimedb_token = "${FAKE_TOKEN}"\n`);
    expect(readCliToken(f)).toBe(FAKE_TOKEN); expect(readCliToken('/nonexistent/cli.toml')).toBeUndefined(); fs.rmSync(path.dirname(f), { recursive: true });
  });
  it('sends no Authorization header when no token exists (anonymous read of a public table still works)', async () => {
    const { f, calls } = fakeFetch(() => ({ body: resp([{ name: 'a' }], [[1]]) })); await new StdbHttpSource({ database: 'db', tokenFile: '/nonexistent/cli.toml', fetchImpl: f }).sql('SELECT a FROM t');
    expect((calls[0]!.init.headers as Record<string, string>)['Authorization']).toBeUndefined();
  });
});

describe('stdb-http: Option columns cannot take a pushed-down literal (found on the live synthetic data: "this quarter" on sf_operations.completed_at, an Option<u64>)', () => {
  const rejectLiteral = (lit: string) => ({ status: 400, body: `The literal expression \`${lit}\` cannot be parsed as type \`(some: U64 | none: ())\`` });
  it('learns the optional column from the rejection, retries WITHOUT that predicate, still filters in code, and remembers it', async () => {
    let n = 0; const { f, calls } = fakeFetch((_u, init) => {
      n++; const sql = String(init.body);
      if (/"completed_at"\s*>=\s*1790812800000/.test(sql)) return rejectLiteral('1790812800000');
      return { body: resp([{ name: 'id' }, { name: 'completed_at', algebraic_type: optSome }], [['a', [0, 1790900000000]], ['b', [0, 1700000000000]], ['c', [1, []]]]) };
    });
    const s = new StdbHttpSource({ database: 'db', token: FAKE_TOKEN, fetchImpl: f });
    const where = [{ col: 'completed_at', op: 'gte' as const, value: 1790812800000 }, { col: 'completed_at', op: 'lt' as const, value: 1798761600000 }];
    const r1 = await s.fetch('sf_operations', { columns: ['id', 'completed_at'], where });
    expect(r1.map((x) => x['id'])).toEqual(['a']);                                   // filtered in code: b is too old, c is null
    expect(calls.length).toBe(2); expect(String(calls[1]!.init.body)).toBe('SELECT "id", "completed_at" FROM "sf_operations"');
    const r2 = await s.fetch('sf_operations', { columns: ['id', 'completed_at'], where });
    expect(r2.map((x) => x['id'])).toEqual(['a']); expect(calls.length).toBe(3);      // the third call goes straight to the safe form
    expect(String(calls[2]!.init.body)).toBe('SELECT "id", "completed_at" FROM "sf_operations"');
  });
  it('an unrelated 400 is still raised, not swallowed', async () => {
    const { f } = fakeFetch(() => ({ status: 400, body: 'no such table `nope`' }));
    await expect(new StdbHttpSource({ database: 'db', token: FAKE_TOKEN, fetchImpl: f }).fetch('nope', { where: [{ col: 'a', op: 'gt', value: 1 }] })).rejects.toThrow(/query rejected/);
  });
});
