#!/usr/bin/env node
import {
  formatReport,
  formatTable,
  loadGolden,
  runEval
} from "./chunk-VZLALH5B.js";
import {
  SetupError,
  approveDraft,
  connectSource,
  detectSources,
  formatApprove,
  formatConnect,
  formatDetect,
  formatRemove,
  formatSources,
  isReadOnly,
  listSources,
  removeSource
} from "./chunk-XA44AU2W.js";
import {
  VERSION
} from "./chunk-OWI2CHDH.js";
import {
  StdbHttpSource,
  formatValue,
  loadConfig,
  openEngine,
  unreviewedWarning
} from "./chunk-ZPJQUTUH.js";

// src/cli.ts
import fs from "node:fs";
import { pathToFileURL } from "node:url";
import path from "node:path";

// src/help.ts
var HELP = `nexus-ontology ${VERSION} \u2014 plain-language questions over your databases, answered through reviewed definitions. Access is READ-ONLY; no password or connection string is ever accepted or stored.

Connect a database (the first time):
  detect [dir]                  nexus-ontology detect ~/projects/shop        look for SQLite files, SpacetimeDB modules and the NAMES of connection variables (it only looks)
  connect --sqlite <file> | --stdb <database> [--host url] [--tables a,b] [--name x] [--project] [--dry-run]
      nexus-ontology connect --sqlite ~/projects/shop/shop.db --dry-run     preview: tables, drafted definitions, excluded secret-looking columns
      nexus-ontology connect --sqlite ~/projects/shop/shop.db               connect read-only; writes a DRAFT ontology (answers say UNREVIEWED until you approve)
  approve <name>                nexus-ontology approve shop                  after you looked at the draft (edit the file first if you like)
  sources                       nexus-ontology sources                       each source: default, reviewed or UNREVIEWED, read-only, in scope here
  remove <name> [--delete-draft]  nexus-ontology remove shop                disconnect; the database is never touched

Ask:
  ask <question>                nexus-ontology ask "total amount by region last month"
      options: --source <name>, --choose <mention>=<id> (answer an "ambiguous" result), --json
  describe                      nexus-ontology describe                      the entities, dimensions and metrics you can ask about
  query <semantic.json>         nexus-ontology query q.json                  run a structured semantic query (JSON, not SQL)
  eval <golden.json>            nexus-ontology eval shop.golden.json         check answers against expected results
  introspect [--out draft.json] nexus-ontology introspect --out draft.json   draft an ontology for the default source

Other: --version (-v), --help (-h). The agent server is nexus-ontology-mcp. From the nexus-cortex harness the same commands are: cortex ontology detect, cortex ontology connect --sqlite <file>, cortex ontology approve <name>, cortex ontology sources, cortex ontology remove <name>, and cortex data "<question>".
Environment: ONTOLOGY_CONFIG (use this file), ONTOLOGY_READONLY=1 (refuse connect / approve / remove), ONTOLOGY_NO_DEMO=1 (never use the built-in synthetic demo). With no config the demo is used so you can try it.
First time: nexus-ontology connect --sqlite <file>   (or --stdb <database>)
Exit codes: 0 ok \xB7 1 error or the question was not answered \xB7 2 usage.`;

// src/cli.ts
var args = process.argv.slice(2);
var cmd = args[0];
if (cmd === "--version" || cmd === "-v" || cmd === "version") {
  console.log(VERSION);
  process.exit(0);
}
if (cmd === void 0 || args.includes("--help") || args.includes("-h") || cmd === "help") {
  console.log(HELP);
  process.exit(0);
}
var flag = (n) => {
  const i = args.indexOf(n);
  return i >= 0 ? args[i + 1] : void 0;
};
var flags = (n) => args.flatMap((a, i) => a === n && args[i + 1] ? [args[i + 1]] : []);
var has = (n) => args.includes(n);
var valued = /* @__PURE__ */ new Set(["--source", "--config", "--choose", "--db", "--oracle", "--out", "--name", "--sqlite", "--stdb", "--host", "--tables"]);
var positional = args.slice(1).filter((a, i, all) => !a.startsWith("--") && !valued.has(all[i - 1] ?? ""));
var usage = () => {
  console.error("(nexus-ontology --help shows every command with an example)\nusage: nexus-ontology describe | ask <question> | query <semantic.json> | eval <golden.json> | live-smoke   [--source NAME] [--config FILE] [--choose mention=id] [--json]\n       nexus-ontology detect [dir] | connect --sqlite <file> | --stdb <database> [--host url] [--tables a,b] [--name x] [--project] [--dry-run] | approve <name> | remove <name> [--delete-draft] | sources   [--json]\nwith no config the built-in SYNTHETIC tube-shop demo is used (unless ONTOLOGY_NO_DEMO=1).");
  return process.exit(2);
};
function show(a) {
  const L = [`[${a.status}${a.partial ? `, partial${a.ignored?.length ? ` \u2014 not used: ${a.ignored.join(", ")}` : ""}` : ""}] ${a.summary}`];
  const unreviewed = a.warnings.find((w) => w.startsWith("These definitions were drafted automatically"));
  if (a.unreviewed || unreviewed) L.push("", `!! UNREVIEWED: ${unreviewed ?? unreviewedWarning("<name>")}`);
  if (a.rows.length) {
    const cols = a.columns.map((c) => c.name);
    L.push("", cols.join("	"), ...a.rows.slice(0, 40).map((r) => cols.map((c) => {
      const v = r[c];
      return typeof v === "number" && !Number.isInteger(v) ? formatValue(v) : String(v ?? "");
    }).join("	")));
  }
  if (a.clarifications?.length) for (const c of a.clarifications) L.push("", `? ${c.question}`, ...c.interpretations.map((i) => `   [${i.id}] ${i.label}${i.definition ? "  = " + i.definition : ""}`), `   re-ask with --choose "${c.mention}=<id>"`);
  if (a.missing?.length) L.push("", "missing: " + a.missing.join(", "));
  if (a.interpretedTime) L.push("", `time: ${a.interpretedTime.label ?? a.interpretedTime.kind} -> ${a.interpretedTime.from}..${a.interpretedTime.to}`);
  if (a.interpretation.length) L.push("", "interpretation:", ...a.interpretation.map((x) => "  - " + x));
  if (a.explain.length) L.push("", "how it was computed:", ...a.explain.map((x) => "  " + x));
  if (a.definitionsUsed.length) L.push("", "definitions used:", ...a.definitionsUsed.map((d) => `  ${d.kind} ${d.id}: ${d.definition}`));
  const others = a.warnings.filter((w) => !w.startsWith("These definitions were drafted automatically"));
  if (others.length) L.push("", "warnings:", ...others.map((x) => "  ! " + x));
  return L.join("\n");
}
async function liveSmoke() {
  const db = flag("--db");
  const tables = (flag("--tables") ?? "").split(",").map((t) => t.trim()).filter(Boolean);
  if (!db || !tables.length) {
    console.error("usage: nexus-ontology live-smoke --db <SpacetimeDB database> --tables a,b,c   (read-only: COUNT(*) and SELECT \u2026 LIMIT 5 per table)");
    process.exit(2);
  }
  const src = new StdbHttpSource({ database: db, tables });
  console.log(`live read-only smoke against ${db} (SELECT only; token read from the SpacetimeDB CLI config, never printed)`);
  for (const t of tables) {
    const n = await src.count(t);
    const cols = await src.columns(t);
    console.log(`
${t}: COUNT(*) = ${n}; columns = ${cols.join(", ")}`);
    const r = await src.sql(`SELECT ${cols.slice(0, 6).join(", ")} FROM ${t} LIMIT 5`);
    console.log(`  SELECT ${cols.slice(0, 6).join(", ")} FROM ${t} LIMIT 5  ->  ${r.rows.length} row(s)`);
    for (const row of r.rows) console.log("   ", JSON.stringify(row));
  }
  console.log(`
statements sent (${src.statements.length}):`);
  for (const s of src.statements) console.log("  " + s);
}
var CREDENTIAL_FLAG = /^--(token|password|passwd|pwd|secret|api-?key|dsn|url|uri|conn|connection|connection-?string|user|username|auth|bearer)(=|$)/i;
var SETUP_WRITE = /* @__PURE__ */ new Set(["connect", "approve", "remove"]);
async function setup() {
  const json = has("--json");
  const out = (v, text) => console.log(json ? JSON.stringify(v, null, 2) : text);
  if (SETUP_WRITE.has(cmd) && isReadOnly()) throw new SetupError("read-only", `The ontology is read-only here (ONTOLOGY_READONLY is set), so ${cmd} is refused. Run it from your own terminal or session.`);
  if (cmd === "detect") {
    const r2 = await detectSources(positional[0]);
    out(r2, formatDetect(r2));
    return;
  }
  if (cmd === "sources") {
    const r2 = listSources();
    out(r2, formatSources(r2));
    return;
  }
  if (cmd === "approve") {
    const n = positional[0];
    if (!n) usage();
    const r2 = await approveDraft(n);
    out(r2, formatApprove(r2));
    return;
  }
  if (cmd === "remove") {
    const n = positional[0];
    if (!n) usage();
    const r2 = await removeSource(n, { ...has("--delete-draft") ? { deleteDraft: true } : {} });
    out(r2, formatRemove(r2));
    return;
  }
  const bad = args.find((a) => CREDENTIAL_FLAG.test(a));
  if (bad) throw new SetupError("credentials-refused", `${bad.split("=")[0]} cannot be given: credentials are never accepted here or stored in the config. For SpacetimeDB the CLI login (spacetime login) supplies access at run time.`);
  const sqlite = flag("--sqlite");
  const stdb = flag("--stdb");
  if (sqlite === void 0 === (stdb === void 0)) throw new SetupError("bad-argument", "Give exactly one of --sqlite <file> or --stdb <database>.");
  const host = flag("--host");
  const tables = flag("--tables");
  const name = flag("--name");
  const r = await connectSource({ kind: sqlite !== void 0 ? "sqlite" : "stdb", ...sqlite !== void 0 ? { path: sqlite } : { database: stdb }, ...host ? { host } : {}, ...tables ? { tables } : {}, ...name ? { name } : {}, ...has("--project") ? { scope: "project" } : {}, ...has("--dry-run") ? { dryRun: true } : {} });
  out(r, formatConnect(r));
}
try {
  if (cmd && ["detect", "connect", "approve", "remove", "sources"].includes(cmd)) await setup();
  else if (cmd === "live-smoke") await liveSmoke();
  else if (cmd === "introspect") {
    const cfg = loadConfig(flag("--config"));
    const id = flag("--source") ?? cfg.default ?? Object.keys(cfg.sources)[0];
    const entry = id ? cfg.sources[id] : void 0;
    if (!id || !entry) throw new Error("no data source configured for introspect");
    const { introspect, schemaFromSource } = await import("./introspect-SVAOQRII.js");
    const { openSource } = await import("./config-RGW4VY7U.js");
    const { ontology, report } = introspect(await schemaFromSource((await openSource(entry.source)).source), { name: flag("--name") ?? flag("--source") ?? "draft" });
    const out = flag("--out");
    if (out) fs.writeFileSync(out, JSON.stringify(ontology, null, 2) + "\n");
    else console.log(JSON.stringify(ontology, null, 2));
    console.error(`introspect: ${report.entities} entities, ${report.dimensions} dimensions, ${report.metrics} metrics, ${report.joins} joins, ${report.excludedColumns} secret-looking columns excluded${out ? ` -> ${out}` : ""}
REVIEW NOTES:
  ${report.reviewNotes.slice(0, 40).join("\n  ")}`);
  } else if (cmd && ["describe", "ask", "query", "eval"].includes(cmd)) {
    const cfg = loadConfig(flag("--config"));
    if (!Object.keys(cfg.sources ?? {}).length && (cmd === "ask" || cmd === "describe" || cmd === "query")) {
      const a = {
        status: "unanswerable",
        reason: "no_data_source",
        columns: [],
        rows: [],
        units: {},
        explain: [],
        definitionsUsed: [],
        interpretation: [],
        warnings: [],
        missing: ["a connected data source"],
        summary: "No data source is connected yet. Find candidates with: nexus-ontology detect [dir]   and connect one with: nexus-ontology connect --sqlite <file> | --stdb <database>   (from the harness: cortex ontology detect, cortex ontology connect \u2026; or ask the agent to set it up)."
      };
      console.log(has("--json") ? JSON.stringify(a, null, 2) : show(a));
      process.exitCode = 1;
    } else {
      const engine = await openEngine(flag("--source"), cfg);
      if (cmd === "describe") console.log(JSON.stringify(await engine.describe(), null, 2));
      else if (cmd === "ask") {
        const q = positional.join(" ");
        if (!q) usage();
        const choices = Object.fromEntries(flags("--choose").map((c) => {
          const i = c.lastIndexOf("=");
          return [c.slice(0, i), c.slice(i + 1)];
        }));
        const a = await engine.ask(q, { choices });
        console.log(has("--json") ? JSON.stringify(a, null, 2) : show(a));
        process.exitCode = a.status === "ok" ? 0 : 1;
      } else if (cmd === "query") {
        const f = positional[0];
        if (!f) usage();
        const a = await engine.run(JSON.parse(fs.readFileSync(f, "utf8")));
        console.log(has("--json") ? JSON.stringify(a, null, 2) : show(a));
        process.exitCode = a.status === "ok" ? 0 : 1;
      } else {
        const f = positional[0];
        if (!f) usage();
        const oraclePath = flag("--oracle") ?? f.replace(/\.golden\.json$|\.json$/, ".oracle.mjs");
        const oracle = fs.existsSync(oraclePath) ? (await import(pathToFileURL(path.resolve(oraclePath)).href)).default : void 0;
        const r = await runEval(engine, loadGolden(f), oracle);
        console.log(has("--json") ? JSON.stringify(r, null, 2) : `${formatTable(r)}

${formatReport(r)}`);
        process.exitCode = r.results.every((x) => x.pass) ? 0 : 1;
      }
    }
  } else {
    console.error(`nexus-ontology: unknown command "${cmd}".

${HELP}`);
    process.exit(2);
  }
} catch (e) {
  console.error(`error: ${e.message}`);
  process.exit(1);
}
//# sourceMappingURL=cli.js.map
