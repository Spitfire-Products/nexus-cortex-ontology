// SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Spitfire-Commercial
// Copyright (c) 2025-2026 Spitfire Products. See LICENSE and LICENSE-COMMERCIAL.md.
// 0.1.1: every output says what to do next; `sources` lists each source with default / reviewed / read-only / in-scope state; the CLI introduces itself (--version, --help, unknown verb).
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as esbuild from 'esbuild';
import { sqliteAvailable } from '../src/sqlite.js';
import { HELP } from '../src/help.js';
import { VERSION } from '../src/version.js';
import { approveDraft, connectSource, formatApprove, formatConnect, formatSources, listSources } from '../src/setup.js';
import { makeShopDb } from './shopDb.js';

const pkg = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const sqlite = await sqliteAvailable();
let scratch: string; let cliFile: string; let home: string; let proj: string; let db: string; let env: NodeJS.ProcessEnv;
beforeAll(async () => {
  scratch = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ont-next-'))); cliFile = path.join(scratch, 'cli.mjs'); home = path.join(scratch, 'home'); proj = path.join(scratch, 'proj'); fs.mkdirSync(home); fs.mkdirSync(proj);
  db = path.join(proj, 'shop.db'); if (sqlite) await makeShopDb(db);
  env = { HOME: home, PATH: process.env.PATH ?? '', ONTOLOGY_NO_DEMO: '1' } as NodeJS.ProcessEnv;
  await esbuild.build({ entryPoints: [path.join(pkg, 'src/cli.ts')], outfile: cliFile, bundle: true, platform: 'node', format: 'esm', target: 'node22', logLevel: 'silent', banner: { js: 'import { createRequire as __cr } from "node:module"; const require = __cr(import.meta.url);' } });
});
afterAll(() => fs.rmSync(scratch, { recursive: true, force: true }));
const run = (args: string[], e: NodeJS.ProcessEnv = env, cwd = proj) => spawnSync(process.execPath, [cliFile, ...args], { cwd, env: e, encoding: 'utf8', timeout: 30000 });

describe('the CLI introduces itself', () => {
  it('version constant matches package.json; --version / -v print it', () => {
    expect(VERSION).toBe((JSON.parse(fs.readFileSync(path.join(pkg, 'package.json'), 'utf8')) as { version: string }).version);
    for (const f of ['--version', '-v']) { const r = run([f]); expect(r.status).toBe(0); expect(r.stdout.trim()).toBe(VERSION); }
  });
  it('--help / -h / no arguments print the full help (exit 0); every verb has an example; an unknown verb exits 2 with the help', () => {
    for (const a of [['--help'], ['-h'], [], ['connect', '--help']]) { const r = run(a); expect(r.status).toBe(0); expect(r.stdout).toContain('nexus-ontology connect --sqlite'); }
    for (const verb of ['detect', 'connect', 'approve', 'remove', 'sources', 'ask', 'describe', 'query', 'eval', 'introspect']) expect(HELP, verb).toMatch(new RegExp(`nexus-ontology ${verb}\\b`));
    expect(HELP).toContain('cortex ontology connect'); expect(HELP).toContain('read-only');
    const r = run(['frobnicate']); expect(r.status).toBe(2); expect(r.stderr).toMatch(/unknown command "frobnicate"/); expect(r.stderr).toContain('nexus-ontology connect --sqlite');
  });
});

describe('tool descriptions say WHEN to use each tool, in the plain words a SearchTools query uses', () => {
  it('data_query / data_describe / data_detect / data_connect', async () => {
    const { Client } = await import('@modelcontextprotocol/sdk/client/index.js'); const { InMemoryTransport } = await import('@modelcontextprotocol/sdk/inMemory.js'); const { createOntologyMCP } = await import('../src/mcp.js');
    const [a, b] = InMemoryTransport.createLinkedPair(); const server = createOntologyMCP(undefined, undefined, { env }); const client = new Client({ name: 't', version: '0' }); await Promise.all([server.connect(a), client.connect(b)]);
    const d = Object.fromEntries((await client.listTools()).tools.map((t) => [t.name, t.description ?? '']));
    expect(d['data_query']).toMatch(/Get a NUMBER or table from the user's own database/); expect(d['data_query']).toMatch(/quote the figure together with that query/); expect(d['data_describe']).toMatch(/what can be asked/i); expect(d['data_describe']).toMatch(/BEFORE data_query/);
    expect(d['data_detect']).toMatch(/connect a database/); expect(d['data_detect']).toMatch(/in a folder/); expect(d['data_connect']).toMatch(/connect this database/); expect(d['data_approve']).toMatch(/Approve a connected source/);
    await client.close(); await server.close();
  });
});

describe('nothing connected: every message says the next command', () => {
  it('sources (no config, no demo): says how to look and connect', () => { const r = run(['sources'], { ...env, HOME: path.join(scratch, 'empty-home') }); expect(r.stdout).toMatch(/No data source is connected yet/); expect(r.stdout).toMatch(/Next: nexus-ontology detect/); expect(r.stdout).toContain('nexus-ontology connect --sqlite <file>'); });
  it('ask (no source): unanswerable text names detect and connect and the harness spelling', () => { const r = run(['ask', 'how many orders']); expect(r.stdout).toMatch(/nexus-ontology detect/); expect(r.stdout).toMatch(/cortex ontology connect/); });
});

describe.runIf(sqlite)('connect → approve: next steps and per-source state', () => {
  it('connect (dry run) and connect (real) end with "Next:" lines; approve says how to ask; sources lists the state', async () => {
    const dry = formatConnect(await connectSource({ kind: 'sqlite', path: db, env, cwd: proj, dryRun: true })); expect(dry).toMatch(/Next: run it again without --dry-run/);
    const real = await connectSource({ kind: 'sqlite', path: db, env, cwd: proj }); const t = formatConnect(real);
    expect(t).toMatch(/Next: 1\. look at the draft/); expect(t).toMatch(/2\. nexus-ontology approve shop/); expect(t).toMatch(/3\. ask: nexus-ontology ask "<question>"/); expect(t).toContain('cortex data "<question>"');
    const src = listSources({ env, cwd: proj }); expect(src.sources[0]).toMatchObject({ name: 'shop', default: true, reviewed: false, readOnly: true, inScope: true });
    const text = formatSources(src); expect(text).toMatch(/\* shop\s+sqlite\s+.*shop\.db/); expect(text).toMatch(/default/); expect(text).toMatch(/UNREVIEWED draft/); expect(text).toMatch(/read-only/); expect(text).toMatch(/in scope here/);
    expect(text).toMatch(/Next: look at the draft \(.*shop\.draft\.json\), then: nexus-ontology approve shop/);
    const ap = formatApprove(await approveDraft('shop', { env, cwd: proj })); expect(ap).toMatch(/Ask with: nexus-ontology ask "<question>"/);
    const after = formatSources(listSources({ env, cwd: proj })); expect(after).toMatch(/reviewed/); expect(after).not.toMatch(/UNREVIEWED/); expect(after).not.toMatch(/Next: look at the draft/);
  });
  it('the CLI sources output lists the same state; --json carries readOnly', () => { const r = run(['sources']); expect(r.stdout).toMatch(/read-only/); expect(JSON.parse(run(['sources', '--json']).stdout).sources[0].readOnly).toBe(true); });
});
