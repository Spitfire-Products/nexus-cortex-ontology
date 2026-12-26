#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Spitfire-Commercial
// Copyright (c) 2025-2026 Spitfire Products. See LICENSE and LICENSE-COMMERCIAL.md.
/** nexus-ontology describe | ask <q> | query <semantic.json> | eval <golden.json> | introspect [--out draft.json] | live-smoke   (--source NAME, --config FILE, --choose mention=id, --allow-partial, --timezone ZONE, --json)
 *  setup: detect [dir] | connect --sqlite <file> | --stdb <database> [--host url] [--tables a,b] [--name x] [--project] [--dry-run] | approve <name> | remove <name> [--delete-draft] | sources   (ONTOLOGY_READONLY=1 refuses connect/approve/remove) */
import fs from 'node:fs';
import type { Answer } from './types.js';
import { loadConfig, openEngine } from './config.js';
import { formatValue } from './engine.js';
import { pathToFileURL } from 'node:url';
import path from 'node:path';
import { formatReport, formatTable, loadGolden, runEval, type Oracle } from './eval.js';
import { StdbHttpSource } from './stdb.js';
import { certify, formatCertify, uncertify } from './certify.js';
import { acceptAll, formatProposals, formatReview, listProposals, reviewProposal, type ProposalStatus } from './proposals.js';
import { formatLearn, learn } from './learn.js';
import { formatReplay, replay } from './replay.js';
import { SetupError, approveDraft, connectSource, detectSources, formatApprove, formatConnect, formatDetect, formatRemove, formatSources, isReadOnly, listSources, removeSource } from './setup.js';
import { ownEntry, renderSelect, unreviewedWarning } from './util.js';
import { HELP } from './help.js';
import { VERSION } from './version.js';

const args = process.argv.slice(2); const cmd = args[0];
if (cmd === '--version' || cmd === '-v' || cmd === 'version') { console.log(VERSION); process.exit(0); }
if (cmd === undefined || args.includes('--help') || args.includes('-h') || cmd === 'help') { console.log(HELP); process.exit(0); }
const flag = (n: string): string | undefined => { const i = args.indexOf(n); return i >= 0 ? args[i + 1] : undefined; };
const flags = (n: string): string[] => args.flatMap((a, i) => (a === n && args[i + 1] ? [args[i + 1]!] : []));
const has = (n: string): boolean => args.includes(n);
const valued = new Set(['--source', '--config', '--choose', '--db', '--oracle', '--out', '--name', '--sqlite', '--stdb', '--host', '--tables', '--by', '--note', '--kind', '--status', '--min-count', '--timezone']);
const positional = args.slice(1).filter((a, i, all) => !a.startsWith('--') && !valued.has(all[i - 1] ?? ''));
const usage = (): never => { console.error('(nexus-ontology --help shows every command with an example)\nusage: nexus-ontology describe | ask <question> | query <semantic.json> | eval <golden.json> | live-smoke   [--source NAME] [--config FILE] [--choose mention=id] [--allow-partial] [--json]\n       nexus-ontology certify <source> <kind>.<id> [--by name] | uncertify <source> <kind>.<id> | proposals <source> [--status pending|accepted|rejected|all] | review <source> <id> --accept|--reject [--note text] [--by name] | review <source> --accept-all --kind <kind> | learn <source> [--min-count 2] [--dry-run] | replay <source> <line|id|last> [--logged]   [--json]\n       nexus-ontology detect [dir] | connect --sqlite <file> | --stdb <database> [--host url] [--tables a,b] [--name x] [--project] [--dry-run] | approve <name> | remove <name> [--delete-draft] | sources   [--json]\nwith no config the built-in SYNTHETIC tube-shop demo is used (unless ONTOLOGY_NO_DEMO=1).'); return process.exit(2); };

/** one argument as a POSIX shell takes it */
const shell = (s: string): string => `'${s.replace(/'/g, "'\\''")}'`;
/** the command that answers one reading of an ambiguous question, ready to paste: the question asked, its source options and every choice given so far */
function chooseCommand(question: string, mention: string, id: string): string {
  const kept = ['--source', '--config', '--timezone'].flatMap((n) => (flag(n) !== undefined ? [n, shell(flag(n)!)] : []));
  return ['nexus-ontology ask', shell(question), ...kept, ...(has('--allow-partial') ? ['--allow-partial'] : []), ...flags('--choose').filter((c) => !c.startsWith(`${mention}=`)).flatMap((c) => ['--choose', shell(c)]), '--choose', shell(`${mention}=${id}`)].join(' ');
}

function show(a: Answer): string {
  const L: string[] = [`[${a.status}${a.partial ? `${a.status === 'ok' ? ', partial' : ''}${a.ignored?.length ? ` — not used: ${a.ignored.join(', ')}` : ''}` : ''}] ${a.summary}`];
  if (a.trust) L.push(`trust: ${a.trust}${a.draftDefinitions?.length ? ` (draft: ${a.draftDefinitions.join(', ')})` : ''}`);
  const unreviewed = a.warnings.find((w) => w.startsWith('These definitions were drafted automatically')); if (a.unreviewed || unreviewed) L.push('', `!! UNREVIEWED: ${unreviewed ?? unreviewedWarning('<name>')}`);
  if (a.rows.length) { const cols = a.columns.map((c) => c.name); L.push('', cols.join('\t'), ...a.rows.slice(0, 40).map((r) => cols.map((c) => { const v = r[c]; return typeof v === 'number' && !Number.isInteger(v) ? formatValue(v) : String(v ?? ''); }).join('\t'))); }
  if (a.clarifications?.length) for (const c of a.clarifications) L.push('', `? ${c.question}`, ...c.interpretations.map((i) => `   [${i.id}] ${i.label}${i.definition ? '  = ' + i.definition : ''}`), '   re-ask with one of:', ...c.interpretations.map((i) => `     ${chooseCommand(a.question ?? '', c.mention, i.id)}`));
  if (a.missing?.length) L.push('', 'missing: ' + a.missing.join(', '));
  if (a.try?.length) L.push('', 'other questions that are answered (NOT the one you asked):', ...a.try.map((t) => `   ${t.question}${t.leftOut.length ? `   (leaves out: ${t.leftOut.join(', ')})` : ''}`));
  if (a.interpretedTime) L.push('', `time: ${a.interpretedTime.label ?? a.interpretedTime.kind} -> ${a.interpretedTime.from}..${a.interpretedTime.to}`);
  if (a.interpretation.length) L.push('', 'interpretation:', ...a.interpretation.map((x) => '  - ' + x));
  if (a.explain.length) L.push('', 'how it was computed:', ...a.explain.map((x) => '  ' + x));
  if (a.definitionsUsed.length) L.push('', 'definitions used:', ...a.definitionsUsed.map((d) => `  ${d.kind} ${d.id}: ${d.definition}`));
  if (a.sources && (a.sources.tables.length || a.sources.definitions.length)) L.push('', `from: tables ${a.sources.tables.join(', ') || '(none)'}; columns ${a.sources.columns.join(', ') || '(none)'}${a.sources.joins.length ? `; joins ${a.sources.joins.join(', ')}` : ''}; definitions ${a.sources.definitions.map((d) => `${d.kind} ${d.id} (${d.trust})`).join(', ')}; revision ${a.sources.ontologyRevision} (hash ${a.sources.ontologyHash.slice(0, 12)})`);
  const others = a.warnings.filter((w) => !w.startsWith('These definitions were drafted automatically')); if (others.length) L.push('', 'warnings:', ...others.map((x) => '  ! ' + x));
  return L.join('\n');
}

async function liveSmoke(): Promise<void> {
  const db = flag('--db'); const tables = (flag('--tables') ?? '').split(',').map((t) => t.trim()).filter(Boolean);
  if (!db || !tables.length) { console.error('usage: nexus-ontology live-smoke --db <SpacetimeDB database> --tables a,b,c   (read-only: COUNT(*) and SELECT … LIMIT 5 per table)'); process.exit(2); }
  const src = new StdbHttpSource({ database: db, tables });
  console.log(`live read-only smoke against ${db} (SELECT only; token read from the SpacetimeDB CLI config, never printed)`);
  for (const t of tables) {
    const n = await src.count(t); const cols = await src.columns(t);
    console.log(`\n${t}: COUNT(*) = ${n}; columns = ${cols.join(', ')}`);
    const sql = renderSelect(t, cols.slice(0, 6), [], 5); const r = await src.sql(sql); console.log(`  ${sql}  ->  ${r.rows.length} row(s)`);
    for (const row of r.rows) console.log('   ', JSON.stringify(row));
  }
  console.log(`\nstatements sent (${src.statements.length}):`); for (const s of src.statements) console.log('  ' + s);
}

const CREDENTIAL_FLAG = /^--(token|password|passwd|pwd|secret|api-?key|dsn|url|uri|conn|connection|connection-?string|user|username|auth|bearer)(=|$)/i;
const SETUP_WRITE = new Set(['connect', 'approve', 'remove']);
async function setup(): Promise<void> {
  const json = has('--json'); const out = (v: unknown, text: string): void => console.log(json ? JSON.stringify(v, null, 2) : text);
  if (SETUP_WRITE.has(cmd!) && isReadOnly()) throw new SetupError('read-only', `The ontology is read-only here (ONTOLOGY_READONLY is set), so ${cmd} is refused. Run it from your own terminal or session.`);
  if (cmd === 'detect') { const r = await detectSources(positional[0]); out(r, formatDetect(r)); return; }
  if (cmd === 'sources') { const r = listSources(); out(r, formatSources(r)); return; }
  if (cmd === 'approve') { const n = positional[0]; if (!n) usage(); const r = await approveDraft(n!); out(r, formatApprove(r)); return; }
  if (cmd === 'remove') { const n = positional[0]; if (!n) usage(); const r = await removeSource(n!, { ...(has('--delete-draft') ? { deleteDraft: true } : {}) }); out(r, formatRemove(r)); return; }
  // connect
  const bad = args.find((a) => CREDENTIAL_FLAG.test(a)); if (bad) throw new SetupError('credentials-refused', `${bad.split('=')[0]} cannot be given: credentials are never accepted here or stored in the config. For SpacetimeDB the CLI login (spacetime login) supplies access at run time.`);
  const sqlite = flag('--sqlite'); const stdb = flag('--stdb'); if ((sqlite === undefined) === (stdb === undefined)) throw new SetupError('bad-argument', 'Give exactly one of --sqlite <file> or --stdb <database>.');
  const host = flag('--host'); const tables = flag('--tables'); const name = flag('--name');
  const r = await connectSource({ kind: sqlite !== undefined ? 'sqlite' : 'stdb', ...(sqlite !== undefined ? { path: sqlite } : { database: stdb! }), ...(host ? { host } : {}), ...(tables ? { tables } : {}), ...(name ? { name } : {}), ...(has('--project') ? { scope: 'project' as const } : {}), ...(has('--dry-run') ? { dryRun: true } : {}) });
  out(r, formatConnect(r));
}

const CURATE = ['certify', 'uncertify', 'proposals', 'review', 'learn', 'replay'];
async function curate(): Promise<void> {
  const json = has('--json'); const out = (v: unknown, text: string): void => console.log(json ? JSON.stringify(v, null, 2) : text);
  const src = positional[0]; if (!src) usage();
  const by = flag('--by'); const note = flag('--note');
  if (cmd === 'certify' || cmd === 'uncertify') { const ref = positional[1]; if (!ref) usage(); const r = await (cmd === 'certify' ? certify : uncertify)(src, ref!, { ...(by ? { by } : {}) }); out(r, formatCertify(r)); return; }
  if (cmd === 'proposals') { const st = (flag('--status') ?? 'pending') as ProposalStatus | 'all'; if (!['pending', 'accepted', 'rejected', 'all'].includes(st)) usage(); const r = listProposals(src, { status: st }); out(r, formatProposals(r)); return; }
  if (cmd === 'review') {
    if (has('--accept-all')) { const r = await acceptAll(src, { kind: flag('--kind') ?? '', ...(by ? { by } : {}), ...(note ? { note } : {}) }); out(r, `${r.accepted.length} accepted${r.skipped ? `, ${r.skipped} of other kinds left pending` : ''}${r.failed.length ? `, ${r.failed.length} refused:\n${r.failed.map((f) => `  ${f.id}: ${f.error}`).join('\n')}` : ''}${r.accepted.length ? '\n' + r.accepted.map((x) => formatReview(x)).join('\n') : ''}`); if (r.failed.length) process.exitCode = 1; return; }
    const id = positional[1]; if (!id || has('--accept') === has('--reject')) { console.error('review needs exactly one of --accept or --reject (or --accept-all --kind <kind>).'); usage(); }
    const r = await reviewProposal(src, id!, { decision: has('--accept') ? 'accept' : 'reject', ...(by ? { by } : {}), ...(note ? { note } : {}) }); out(r, formatReview(r)); return;
  }
  if (cmd === 'learn') { const mc = flag('--min-count'); const r = await learn(src, { ...(mc ? { minCount: Number(mc) } : {}), ...(has('--dry-run') ? { dryRun: true } : {}) }); out(r, formatLearn(r)); return; }
  if (cmd === 'replay') { const ref = positional[1]; if (!ref) usage(); const r = await replay(src, ref!, { ...(has('--logged') ? { logged: true } : {}) }); out(r, formatReplay(r)); process.exitCode = r.sameResult === false ? 1 : 0; return; }
}

try {
  if (cmd && CURATE.includes(cmd)) await curate();
  else if (cmd && ['detect', 'connect', 'approve', 'remove', 'sources'].includes(cmd)) await setup();
  else if (cmd === 'live-smoke') await liveSmoke();
  else if (cmd === 'introspect') {
    const cfg = loadConfig(flag('--config')); const id = flag('--source') ?? cfg.default ?? Object.keys(cfg.sources)[0]; const entry = id ? ownEntry(cfg.sources, id) : undefined; if (!id || !entry) throw new Error('no data source configured for introspect');
    const { introspect, schemaFromSource } = await import('./introspect.js'); const { openSource } = await import('./config.js');
    const { ontology, report } = introspect(await schemaFromSource((await openSource(entry.source)).source), { name: flag('--name') ?? flag('--source') ?? 'draft' });
    const out = flag('--out'); if (out) fs.writeFileSync(out, JSON.stringify(ontology, null, 2) + '\n'); else console.log(JSON.stringify(ontology, null, 2));
    console.error(`introspect: ${report.entities} entities, ${report.dimensions} dimensions, ${report.metrics} metrics, ${report.joins} joins, ${report.excludedColumns} secret-looking columns excluded${out ? ` -> ${out}` : ''}\nREVIEW NOTES:\n  ${report.reviewNotes.slice(0, 40).join('\n  ')}`);
  } else if (cmd && ['describe', 'ask', 'query', 'eval'].includes(cmd)) {
    const cfg = loadConfig(flag('--config'));
    // No data source at all (a harness run with the demo switched off, before anything is connected): a normal `unanswerable` answer that says how to
    // connect one — the same shape the MCP tools return — instead of an "unknown data source" error.
    if (!Object.keys(cfg.sources ?? {}).length && (cmd === 'ask' || cmd === 'describe' || cmd === 'query')) {
      const a = { status: 'unanswerable' as const, reason: 'no_data_source', columns: [], rows: [], units: {}, explain: [], definitionsUsed: [], interpretation: [], warnings: [], missing: ['a connected data source'],
        summary: 'No data source is connected yet. Find candidates with: nexus-ontology detect [dir]   and connect one with: nexus-ontology connect --sqlite <file> | --stdb <database>   (from the harness: cortex ontology detect, cortex ontology connect …; or ask the agent to set it up).' };
      console.log(has('--json') ? JSON.stringify(a, null, 2) : show(a as Parameters<typeof show>[0])); process.exitCode = 1;
    } else {
    const engine = await openEngine(flag('--source'), cfg, flag('--timezone') ? { timezone: flag('--timezone')! } : {});
    if (cmd === 'describe') console.log(JSON.stringify(await engine.describe(), null, 2));
    else if (cmd === 'ask') {
      const q = positional.join(' '); if (!q) usage(); // split at the FIRST "=": the key is the word or phrase of the question, everything after it is the reading's id (which may hold "=" itself)
      const choices = Object.fromEntries(flags('--choose').map((c) => { const i = c.indexOf('='); return [c.slice(0, i), c.slice(i + 1)]; }));
      const a = await engine.ask(q, { choices, ...(has('--allow-partial') ? { allowPartial: true } : {}) }); for (const line of a.choicesNotApplied ?? []) console.error(line); console.log(has('--json') ? JSON.stringify(a, null, 2) : show(a)); process.exitCode = a.status === 'ok' ? 0 : 1;
    } else if (cmd === 'query') {
      const f = positional[0]; if (!f) usage(); const a = await engine.run(JSON.parse(fs.readFileSync(f!, 'utf8'))); console.log(has('--json') ? JSON.stringify(a, null, 2) : show(a)); process.exitCode = a.status === 'ok' ? 0 : 1;
    } else {
      const f = positional[0]; if (!f) usage(); const oraclePath = flag('--oracle') ?? f!.replace(/\.golden\.json$|\.json$/, '.oracle.mjs');
      const oracle = fs.existsSync(oraclePath) ? ((await import(pathToFileURL(path.resolve(oraclePath)).href)) as { default: Oracle }).default : undefined;
      const r = await runEval(engine, loadGolden(f!), oracle); console.log(has('--json') ? JSON.stringify(r, null, 2) : `${formatTable(r)}\n\n${formatReport(r)}`); process.exitCode = r.results.every((x) => x.pass) ? 0 : 1;
    }
    }
  } else { console.error(`nexus-ontology: unknown command "${cmd}".\n\n${HELP}`); process.exit(2); }
} catch (e) { console.error(`error: ${(e as Error).message}`); process.exit(1); }
