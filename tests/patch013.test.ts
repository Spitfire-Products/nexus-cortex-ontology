// SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Spitfire-Commercial
// Copyright (c) 2025-2026 Spitfire Products. See LICENSE and LICENSE-COMMERCIAL.md.
// 0.1.3 field fixes (retest of 0.1.2 on a single orders table): "how much <a named total> and where" groups by the one location-like column
// (region counts as one), and the figures in the result table keep the headline's number rule.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { loadSqlite, sqliteAvailable } from '../src/sqlite.js';
import { connectSource } from '../src/setup.js';
import { openEngine, loadConfig } from '../src/config.js';
import { formatValue } from '../src/engine.js';
import { whereOf } from '../src/resolver.js';

const sqlite = await sqliteAvailable();
let dir: string; let env: NodeJS.ProcessEnv; let db: string;
beforeAll(async () => {
  if (!sqlite) return;
  dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ont-013-'))); fs.mkdirSync(path.join(dir, 'home')); env = { HOME: path.join(dir, 'home'), ONTOLOGY_NO_DEMO: '1' } as NodeJS.ProcessEnv; db = path.join(dir, 'orders.sqlite');
  const { DatabaseSync } = await loadSqlite() as unknown as { DatabaseSync: new (p: string) => { exec(s: string): void; prepare(s: string): { run(...a: unknown[]): void }; close(): void } };
  const d = new DatabaseSync(db);
  d.exec('CREATE TABLE orders (id INTEGER PRIMARY KEY, region TEXT, status TEXT, amount REAL);');
  const ins = d.prepare('INSERT INTO orders VALUES (?,?,?,?)');
  const rows: Array<[string, number]> = [['west', 100.25], ['west', 200.5], ['east', 50.125], ['east', 10], ['north', 1482.972222]];
  rows.forEach(([r, a], i) => ins.run(i + 1, r, 'open', a)); d.close();
  await connectSource({ kind: 'sqlite', path: db, env, cwd: dir, name: 'orders' });
});
afterAll(() => { if (dir) fs.rmSync(dir, { recursive: true, force: true }); });
const ask = async (q: string) => { const cfg = loadConfig(undefined, env, dir); return (await openEngine('orders', cfg, { cwd: dir, env })).ask(q); };

describe.runIf(sqlite)('"how much <total> and where" groups by the location-like column', () => {
  it('a question that names the sum itself is grouped by region; "where" is not reported as unused', async () => {
    const a = await ask('how much total amount and where'); expect(a.status).toBe('ok');
    expect(a.semanticQuery?.groupBy).toHaveLength(1); expect(a.semanticQuery?.groupBy?.[0]).toMatch(/region/);
    expect(a.rows).toHaveLength(3); expect(a.interpretation.join(' ')).toMatch(/"where" -> grouped by/);
    expect((a as { ignored?: string[] }).ignored ?? []).not.toContain('where');
  });
  it('"how many orders" still counts rows and is not grouped', async () => {
    const a = await ask('how many orders'); expect(a.status).toBe('ok'); expect(a.rows).toHaveLength(1); expect(Object.values(a.rows[0]!)[0]).toBe(5);
  });
  it('whereOf: no "where" in the question means no grouping', async () => {
    const cfg = loadConfig(undefined, env, dir); const e = await openEngine('orders', cfg, { cwd: dir, env });
    expect(whereOf(e.ontology, Object.keys(e.ontology.entities)[0]!, 'how much total amount', {})).toBeUndefined();
  });
});

describe('table figures use the headline rule', () => {
  it('formatValue trims a long average and keeps small figures', () => { expect(formatValue(1482.972222)).toBe('1,482.97'); expect(formatValue(1100.003333)).toBe('1,100'); expect(formatValue(0.097)).toBe('0.097'); });
});

describe('0.1.4: key columns are not measures', () => {
  it('a numeric column named id or ending in _id gets a dimension but no total / average / min / max metric', async () => {
    const { introspect } = await import('../src/introspect.js');
    const { ontology } = introspect({ tables: [
      { name: 'orders', columns: [{ name: 'id', type: 'i64' }, { name: 'customer_id', type: 'i64' }, { name: 'amount', type: 'f64' }] },
      { name: 'customers', columns: [{ name: 'id', type: 'i64' }, { name: 'customer_id', type: 'i64' }, { name: 'name', type: 'String' }] },
    ] } as never) as unknown as { ontology: { metrics: Record<string, unknown>; dimensions: Record<string, unknown> } };
    const ids = Object.keys(ontology.metrics);
    expect(ids.filter((m) => /customer_id|_id_(avg|min|max|total)$/.test(m))).toEqual([]);
    expect(ids.some((m) => /amount/.test(m))).toBe(true);
  });
});
