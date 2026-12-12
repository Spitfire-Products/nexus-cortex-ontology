// SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Spitfire-Commercial
// Copyright (c) 2025-2026 Spitfire Products. See LICENSE and LICENSE-COMMERCIAL.md.
import fs from 'node:fs';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { VERSION } from './version.js';
import { loadConfig, openEngine, pickSource, type OntologyConfig } from './config.js';
import type { OntologyEngine } from './engine.js';
import type { Answer } from './types.js';
import { SetupError, approveDraft, connectSource, detectSources, formatApprove, formatConnect, formatDetect, formatRemove, isReadOnly, removeSource } from './setup.js';

const json = (v: unknown) => ({ content: [{ type: 'text' as const, text: typeof v === 'string' ? v : JSON.stringify(v, null, 2) }] });
const fail = (e: unknown) => ({ isError: true, content: [{ type: 'text' as const, text: e instanceof SetupError ? `${e.message}` : `Failed: ${(e as Error)?.message ?? String(e)}` }] });
const filterSchema = z.object({ dimension: z.string(), op: z.enum(['eq', 'in', 'gt', 'gte', 'lt', 'lte']), value: z.unknown() });
const timeSchema = z.object({ from: z.string(), to: z.string(), kind: z.string().default('explicit'), label: z.string().default('explicit range') });

export interface OntologyMcpOptions {
  /** Leave the three configuration tools (data_connect / data_approve / data_remove) out. Default: true when ONTOLOGY_READONLY is 1, checked when the server is created. */
  readOnly?: boolean; env?: NodeJS.ProcessEnv;
}

/** the "nothing is connected" answer: a normal unanswerable Answer that tells the agent what to offer — never demo figures */
function noSource(readOnly: boolean): Answer {
  return { status: 'unanswerable', reason: 'no_data_source', columns: [], rows: [], units: {}, explain: [], definitionsUsed: [], interpretation: [], warnings: [], missing: ['a connected data source'],
    summary: readOnly ? 'No data source is connected, and the setup tools are not available here (read-only). Tell the user to connect one from their own terminal: nexus-ontology connect --sqlite <file> | --stdb <database>.'
      : 'No data source is connected yet. Offer to look for one with data_detect (it only looks), and connect it with data_connect only after the user says yes; call data_connect with dry_run: true first and show what it found.' };
}

/**
 * `cfg` and `open` are optional. Without `cfg` the configuration is re-read on every call (so a source connected a moment ago is queryable at once, the
 * working directory is the one at call time, and an approval takes effect on the next question); engines are cached per source definition.
 */
export function createOntologyMCP(cfg?: OntologyConfig, open?: (name?: string) => Promise<OntologyEngine>, opts: OntologyMcpOptions = {}): McpServer {
  const env = opts.env ?? process.env; const readOnly = opts.readOnly ?? isReadOnly(env);
  const server = new McpServer({ name: 'nexus-ontology', version: VERSION });
  const live = (): OntologyConfig => cfg ?? loadConfig(undefined, env);
  const cache = new Map<string, Promise<OntologyEngine>>();
  const stamp = (f?: string): string => { if (!f) return ''; try { return String(fs.statSync(f).mtimeMs); } catch { return 'gone'; } };
  /** undefined = no source at all */
  const get = (n?: string): Promise<OntologyEngine> | undefined => {
    if (open) { const k = n ?? ''; if (!cache.has(k)) cache.set(k, open(n)); return cache.get(k)!; }
    const c = live(); const id = n ?? pickSource(c, process.cwd()).name;
    if (!id && !Object.keys(c.sources ?? {}).length) return undefined;
    const e = id ? c.sources?.[id] : undefined; const key = JSON.stringify([id, e, stamp(e?.ontology), c.default, c.planner]);
    if (!cache.has(key)) { for (const k of [...cache.keys()]) if (k.startsWith(JSON.stringify([id]).slice(0, -1))) cache.delete(k); const p = openEngine(n, c, { cwd: process.cwd() }); cache.set(key, p); p.catch(() => { if (cache.get(key) === p) cache.delete(key); }); }
    return cache.get(key)!;
  };
  const noSources = (): boolean => !open && !Object.keys(live().sources ?? {}).length;

  server.registerTool('data_describe', {
    description: 'Say what can be asked of the user\'s database: its entities, dimensions (with units and synonyms), metrics (with definitions, and whether each is answerable) and time rules. Call it BEFORE data_query when you do not know the metric or dimension names, or the user asks "what data do you have". If the result says unreviewed, the definitions were drafted automatically and the figures are provisional.',
    inputSchema: { source: z.string().optional() },
  }, async ({ source }) => { if (noSources()) return json(noSource(readOnly)); try { return json(await (await get(source)!).describe()); } catch (e) { return fail(e); } });
  server.registerTool('data_query', {
    description: 'Get a NUMBER or table from the user\'s own database by asking in plain language ("how many orders for the west region", "total amount by region last month"): use it for any question about their figures, instead of guessing or writing SQL. Read-only, answered through the semantic layer. Returns status ok|ambiguous|unanswerable|refused, rows, units, the exact queries run (explain), the definitions used and how "last quarter"/ranges were read: quote the figure together with that query/explain so the user can check it. Ambiguity returns clarifications; answer them via `choices` {mention: interpretationId}. When the result carries unreviewed: true, its definitions were drafted automatically and nobody approved them yet: tell the user the figures are provisional. If no database is connected the result says so: offer data_detect, then data_connect.',
    inputSchema: { question: z.string().min(3), source: z.string().optional(), choices: z.record(z.string(), z.string()).optional() },
  }, async ({ question, source, choices }) => { if (noSources()) return json(noSource(readOnly)); try { return json(await (await get(source)!).ask(question, choices ? { choices } : {})); } catch (e) { return fail(e); } });
  server.registerTool('data_sql', {
    description: 'Run a structured query when you already know the exact metric and dimension names (from data_describe): a SemanticQuery in JSON, NOT SQL: {metric, filters:[{dimension,op,value}], groupBy:[dimension], time:{from,to}, orderBy, limit}. Validated against the ontology; read-only. For a plain-language question use data_query.',
    inputSchema: { semantic_query: z.object({ metric: z.string(), filters: z.array(filterSchema).optional(), groupBy: z.array(z.string()).optional(), time: timeSchema.optional(), orderBy: z.enum(['value_desc', 'value_asc', 'group']).optional(), limit: z.number().int().optional() }), source: z.string().optional() },
  }, async ({ semantic_query, source }) => { if (noSources()) return json(noSource(readOnly)); try { return json(await (await get(source)!).run(semantic_query as import('./types.js').SemanticQuery)); } catch (e) { return fail(e); } });
  server.registerTool('data_detect', {
    description: 'Find databases the user could connect ("connect a database", "what data is here"): looks in a folder (directory; default: the working directory) for databases: SQLite files, SpacetimeDB modules, and the NAMES of connection variables in .env files. It only looks: it connects to nothing and never reads or returns a secret value. Follow it with data_connect only if the user says yes.',
    inputSchema: { dir: z.string().optional().describe('Directory to look in (absolute, or relative to the working directory); default: the working directory') },
  }, async ({ dir }) => { try { const r = await detectSources(dir, { env }); return json({ ...r, summary: formatDetect(r), next: r.candidates.some((c) => c.connectable) ? 'Tell the user what was found. Connect one only if they say so: call data_connect with dry_run: true first and show them the result.' : 'Nothing here can be connected. Ask the user for a SQLite file path or a SpacetimeDB database name if they want to connect one.' }); } catch (e) { return fail(e); } });

  if (readOnly) return server;   // sub-agents and headless runs: the configuration tools do not exist at all

  server.registerTool('data_connect', {
    description: 'Connect a database READ-ONLY so data_query can answer from it ("connect this database"; kind "sqlite" with a file path, or "stdb" with a SpacetimeDB database name). NEVER connect without the user\'s explicit yes. ALWAYS call it first with dry_run: true and show the user what it found (tables, the drafted definitions, excluded secret-looking columns); only connect for real after they agree. Never ask the user to paste a password or connection string into the chat: none is accepted. The drafted definitions are provisional until the user approves them.',
    inputSchema: {
      kind: z.enum(['sqlite', 'stdb']), path: z.string().optional().describe('sqlite: the database file'), database: z.string().optional().describe('stdb: the published database name'),
      host: z.string().optional().describe('stdb: http(s) base URL; default: the SpacetimeDB maincloud host'), tables: z.array(z.string()).optional().describe('Only describe these tables'),
      name: z.string().optional().describe('Short name for the source (default: derived from the file or database name)'),
      dry_run: z.boolean().optional().describe('Preview only: open read-only, draft, and write nothing'),
      project: z.boolean().optional().describe('Register it in <working directory>/.cortex/ontology.json instead of the user\'s global config'),
    },
  }, async ({ kind, path: p, database, host, tables, name, dry_run, project }) => {
    try {
      const s = await connectSource({ kind, env, ...(p ? { path: p } : {}), ...(database ? { database } : {}), ...(host ? { host } : {}), ...(tables ? { tables } : {}), ...(name ? { name } : {}), ...(dry_run ? { dryRun: true } : {}), ...(project ? { scope: 'project' as const } : {}) });
      return json({ ...s, summary: formatConnect(s), next: s.dryRun ? 'Show these results to the user and ask before connecting for real (call data_connect again without dry_run).' : `Connected. data_query now answers from "${s.name}", marked unreviewed: tell the user the drafted definitions are provisional until they approve them (data_approve after they have looked at ${s.draftFile}).` });
    } catch (e) { return fail(e); }
  });
  server.registerTool('data_approve', {
    description: 'Approve a connected source\'s drafted definitions (mark them reviewed). Only after the user has looked at the draft (they may edit the draft file first) and said to approve it; an invalid file is refused with the problems listed. Until then every answer from that source is marked provisional.',
    inputSchema: { name: z.string().min(1) },
  }, async ({ name }) => { try { const s = await approveDraft(name, { env }); return json({ ...s, summary: formatApprove(s) }); } catch (e) { return fail(e); } });
  server.registerTool('data_remove', {
    description: 'Disconnect a source from the ontology. It never touches the database; delete_draft also deletes the draft file connect wrote. Ask the user before removing.',
    inputSchema: { name: z.string().min(1), delete_draft: z.boolean().optional() },
  }, async ({ name, delete_draft }) => { try { const s = await removeSource(name, { env, ...(delete_draft ? { deleteDraft: true } : {}) }); return json({ ...s, summary: formatRemove(s) }); } catch (e) { return fail(e); } });
  return server;
}
