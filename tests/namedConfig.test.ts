// SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Spitfire-Commercial
// 0.2.1, item 6: a config that was named (ONTOLOGY_CONFIG, --config) and is not there is an error that names it. No other config answers in its place.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as esbuild from 'esbuild';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { loadConfig } from '../src/config.js';
import { createOntologyMCP } from '../src/mcp.js';

const pkg = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
let dir: string; let cli: string; let env: NodeJS.ProcessEnv; let missing: string;
beforeAll(async () => {
  dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ont-cfg-'))); fs.mkdirSync(path.join(dir, 'home', '.cortex'), { recursive: true }); fs.mkdirSync(path.join(dir, 'proj', '.cortex'), { recursive: true });
  // two OTHER configs sit in the search order: neither may answer
  const other = JSON.stringify({ sources: { other: { source: { type: 'fixture' } } }, default: 'other' });
  fs.writeFileSync(path.join(dir, 'home', '.cortex', 'ontology.json'), other); fs.writeFileSync(path.join(dir, 'proj', '.cortex', 'ontology.json'), other);
  missing = path.join(dir, 'nowhere', 'config.json'); env = { HOME: path.join(dir, 'home'), PATH: process.env['PATH'] ?? '' };
  cli = path.join(dir, 'cli.mjs');
  await esbuild.build({ entryPoints: [path.join(pkg, 'src/cli.ts')], outfile: cli, bundle: true, platform: 'node', format: 'esm', target: 'node22', logLevel: 'silent', banner: { js: 'import { createRequire as __cr } from "node:module"; const require = __cr(import.meta.url);' } });
});
afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));
const run = (args: string[], e: NodeJS.ProcessEnv) => spawnSync(process.execPath, [cli, ...args], { cwd: path.join(dir, 'proj'), env: e, encoding: 'utf8', timeout: 30000 });

describe('ONTOLOGY_CONFIG names a file that is not there', () => {
  it('loadConfig refuses, naming the path; it does not fall through', () => {
    expect(() => loadConfig(undefined, { ...env, ONTOLOGY_CONFIG: missing }, path.join(dir, 'proj'))).toThrow(new RegExp(`ONTOLOGY_CONFIG names ${missing}, which does not exist`));
    expect(() => loadConfig(undefined, { ...env, ONTOLOGY_CONFIG: dir }, path.join(dir, 'proj'))).toThrow(/cannot be read/);   // a directory is not a config
    expect(() => loadConfig(missing, env, path.join(dir, 'proj'))).toThrow(/does not exist/);
  });
  it('the CLI exits non-zero and says which file', () => {
    for (const args of [['ask', 'how many jobs'], ['sources'], ['describe']]) { const r = run(args, { ...env, ONTOLOGY_CONFIG: missing }); expect(r.status, args[0]).not.toBe(0); expect(r.stderr, args[0]).toContain(missing); expect(r.stdout, args[0]).not.toMatch(/jobs = |"metrics"/); }
    const flag = run(['ask', 'how many jobs', '--config', missing], env); expect(flag.status).not.toBe(0); expect(flag.stderr).toContain(missing);
  });
  it('the MCP server refuses the call', async () => {
    const [a, b] = InMemoryTransport.createLinkedPair(); const server = createOntologyMCP(undefined, undefined, { env: { ...env, ONTOLOGY_CONFIG: missing } }); const client = new Client({ name: 't', version: '0' }); await Promise.all([server.connect(a), client.connect(b)]);
    for (const [name, args] of [['data_query', { question: 'how many jobs' }], ['data_describe', {}]] as const) {
      const r = (await client.callTool({ name, arguments: args })) as { isError?: boolean; content: Array<{ text: string }> }; expect(r.isError, name).toBe(true); expect(r.content[0]!.text, name).toContain(missing);
    }
    await client.close(); await server.close();
  });
  it('the search order applies only when ONTOLOGY_CONFIG is not set; a named file that exists is the one used', () => {
    expect(() => loadConfig(undefined, { ...env, ONTOLOGY_CONFIG: missing }, path.join(dir, 'proj'))).toThrow();
    expect(Object.keys(loadConfig(undefined, env, path.join(dir, 'proj')).sources)).toEqual(['other']);
    const mine = path.join(dir, 'mine.json'); fs.writeFileSync(mine, JSON.stringify({ sources: { mine: { source: { type: 'fixture' } } } }));
    expect(Object.keys(loadConfig(undefined, { ...env, ONTOLOGY_CONFIG: mine }, path.join(dir, 'proj')).sources)).toEqual(['mine']);
  });
});
