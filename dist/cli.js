#!/usr/bin/env node
import {
  certify,
  formatCertify,
  formatLearn,
  formatReplay,
  formatReport,
  formatTable,
  learn,
  loadGolden,
  replay,
  runEval,
  uncertify
} from "./chunk-OFAAYLRB.js";
import {
  acceptAll,
  formatProposals,
  formatReview,
  listProposals,
  reviewProposal
} from "./chunk-YAIXCJL5.js";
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
} from "./chunk-G26Z5T4M.js";
import {
  VERSION
} from "./chunk-N33X7GUT.js";
import {
  StdbHttpSource,
  formatValue,
  loadConfig,
  openEngine,
  ownEntry,
  renderSelect,
  unreviewedWarning
} from "./chunk-DHRRFXQR.js";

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

Trust, proposals and lineage (0.2.0; a person's acts, none of them is an agent tool):
  certify <source> <kind>.<id> [--by name]   nexus-ontology certify shop metric.order_count   mark one definition certified (kinds: metric, dimension, join, entity); uncertify <source> <kind>.<id> removes it
  proposals <source> [--status pending|accepted|rejected|all]   nexus-ontology proposals shop        changes the agent or usage proposed, waiting for review
  review <source> <id> --accept | --reject [--note text] [--by name]   nexus-ontology review shop p-1a2b3c4d --accept     apply (or refuse) one proposal; --accept-all --kind add_synonym for scripts
  learn <source> [--min-count 2] [--dry-run]   nexus-ontology learn shop                          turn the questions that went wrong into proposals (never edits the ontology)
  replay <source> <line|id|last> [--logged]    nexus-ontology replay shop last                     run a logged question again: did the definitions or the result change?

Ask:
  ask <question>                nexus-ontology ask "total amount by region last month"
      options: --source <name>, --choose <mention>=<id> (answer an "ambiguous" result: it prints
               the whole command per reading; split at the first "=", the id may hold "=" itself), --json,
               --allow-partial (answer even though words of the question were not used; off by default: such a question is unanswerable)
               --timezone <zone> (IANA, e.g. Europe/Paris: the zone "today", "this week" and "last month" are read in; default:
               "timezone" in the config, else the TZ variable, else the system zone)
  describe                      nexus-ontology describe                      the entities, dimensions and metrics you can ask about
  query <semantic.json>         nexus-ontology query q.json                  run a structured semantic query (JSON, not SQL)
  eval <golden.json>            nexus-ontology eval shop.golden.json         check answers against expected results
  introspect [--out draft.json] nexus-ontology introspect --out draft.json   draft an ontology for the default source

Other: --version (-v), --help (-h). The agent server is nexus-ontology-mcp. From the nexus-cortex harness the same commands are: cortex ontology detect, cortex ontology connect --sqlite <file>, cortex ontology approve <name>, cortex ontology sources, cortex ontology remove <name>, and cortex data "<question>".
Environment: ONTOLOGY_CONFIG (use this file and no other; it must exist), ONTOLOGY_READONLY=1 (refuse connect / approve / remove), ONTOLOGY_NO_DEMO=1 (never use the built-in synthetic demo). With no config the demo is used so you can try it.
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
var valued = /* @__PURE__ */ new Set(["--source", "--config", "--choose", "--db", "--oracle", "--out", "--name", "--sqlite", "--stdb", "--host", "--tables", "--by", "--note", "--kind", "--status", "--min-count", "--timezone"]);
var positional = args.slice(1).filter((a, i, all) => !a.startsWith("--") && !valued.has(all[i - 1] ?? ""));
var usage = () => {
  console.error("(nexus-ontology --help shows every command with an example)\nusage: nexus-ontology describe | ask <question> | query <semantic.json> | eval <golden.json> | live-smoke   [--source NAME] [--config FILE] [--choose mention=id] [--allow-partial] [--json]\n       nexus-ontology certify <source> <kind>.<id> [--by name] | uncertify <source> <kind>.<id> | proposals <source> [--status pending|accepted|rejected|all] | review <source> <id> --accept|--reject [--note text] [--by name] | review <source> --accept-all --kind <kind> | learn <source> [--min-count 2] [--dry-run] | replay <source> <line|id|last> [--logged]   [--json]\n       nexus-ontology detect [dir] | connect --sqlite <file> | --stdb <database> [--host url] [--tables a,b] [--name x] [--project] [--dry-run] | approve <name> | remove <name> [--delete-draft] | sources   [--json]\nwith no config the built-in SYNTHETIC tube-shop demo is used (unless ONTOLOGY_NO_DEMO=1).");
  return process.exit(2);
};
var shell = (s) => `'${s.replace(/'/g, "'\\''")}'`;
function chooseCommand(question, mention, id) {
  const kept = ["--source", "--config", "--timezone"].flatMap((n) => flag(n) !== void 0 ? [n, shell(flag(n))] : []);
  return ["nexus-ontology ask", shell(question), ...kept, ...has("--allow-partial") ? ["--allow-partial"] : [], ...flags("--choose").filter((c) => !c.startsWith(`${mention}=`)).flatMap((c) => ["--choose", shell(c)]), "--choose", shell(`${mention}=${id}`)].join(" ");
}
function show(a) {
  const L = [`[${a.status}${a.partial ? `${a.status === "ok" ? ", partial" : ""}${a.ignored?.length ? ` \u2014 not used: ${a.ignored.join(", ")}` : ""}` : ""}] ${a.summary}`];
  if (a.trust) L.push(`trust: ${a.trust}${a.draftDefinitions?.length ? ` (draft: ${a.draftDefinitions.join(", ")})` : ""}`);
  const unreviewed = a.warnings.find((w) => w.startsWith("These definitions were drafted automatically"));
  if (a.unreviewed || unreviewed) L.push("", `!! UNREVIEWED: ${unreviewed ?? unreviewedWarning("<name>")}`);
  if (a.rows.length) {
    const cols = a.columns.map((c) => c.name);
    L.push("", cols.join("	"), ...a.rows.slice(0, 40).map((r) => cols.map((c) => {
      const v = r[c];
      return typeof v === "number" && !Number.isInteger(v) ? formatValue(v) : String(v ?? "");
    }).join("	")));
  }
  if (a.clarifications?.length) for (const c of a.clarifications) L.push("", `? ${c.question}`, ...c.interpretations.map((i) => `   [${i.id}] ${i.label}${i.definition ? "  = " + i.definition : ""}`), "   re-ask with one of:", ...c.interpretations.map((i) => `     ${chooseCommand(a.question ?? "", c.mention, i.id)}`));
  if (a.missing?.length) L.push("", "missing: " + a.missing.join(", "));
  if (a.try?.length) L.push("", "other questions that are answered (NOT the one you asked):", ...a.try.map((t) => `   ${t.question}${t.leftOut.length ? `   (leaves out: ${t.leftOut.join(", ")})` : ""}`));
  if (a.interpretedTime) L.push("", `time: ${a.interpretedTime.label ?? a.interpretedTime.kind} -> ${a.interpretedTime.from}..${a.interpretedTime.to}`);
  if (a.interpretation.length) L.push("", "interpretation:", ...a.interpretation.map((x) => "  - " + x));
  if (a.explain.length) L.push("", "how it was computed:", ...a.explain.map((x) => "  " + x));
  if (a.definitionsUsed.length) L.push("", "definitions used:", ...a.definitionsUsed.map((d) => `  ${d.kind} ${d.id}: ${d.definition}`));
  if (a.sources && (a.sources.tables.length || a.sources.definitions.length)) L.push("", `from: tables ${a.sources.tables.join(", ") || "(none)"}; columns ${a.sources.columns.join(", ") || "(none)"}${a.sources.joins.length ? `; joins ${a.sources.joins.join(", ")}` : ""}; definitions ${a.sources.definitions.map((d) => `${d.kind} ${d.id} (${d.trust})`).join(", ")}; revision ${a.sources.ontologyRevision} (hash ${a.sources.ontologyHash.slice(0, 12)})`);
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
    const sql = renderSelect(t, cols.slice(0, 6), [], 5);
    const r = await src.sql(sql);
    console.log(`  ${sql}  ->  ${r.rows.length} row(s)`);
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
var CURATE = ["certify", "uncertify", "proposals", "review", "learn", "replay"];
async function curate() {
  const json = has("--json");
  const out = (v, text) => console.log(json ? JSON.stringify(v, null, 2) : text);
  const src = positional[0];
  if (!src) usage();
  const by = flag("--by");
  const note = flag("--note");
  if (cmd === "certify" || cmd === "uncertify") {
    const ref = positional[1];
    if (!ref) usage();
    const r = await (cmd === "certify" ? certify : uncertify)(src, ref, { ...by ? { by } : {} });
    out(r, formatCertify(r));
    return;
  }
  if (cmd === "proposals") {
    const st = flag("--status") ?? "pending";
    if (!["pending", "accepted", "rejected", "all"].includes(st)) usage();
    const r = listProposals(src, { status: st });
    out(r, formatProposals(r));
    return;
  }
  if (cmd === "review") {
    if (has("--accept-all")) {
      const r2 = await acceptAll(src, { kind: flag("--kind") ?? "", ...by ? { by } : {}, ...note ? { note } : {} });
      out(r2, `${r2.accepted.length} accepted${r2.skipped ? `, ${r2.skipped} of other kinds left pending` : ""}${r2.failed.length ? `, ${r2.failed.length} refused:
${r2.failed.map((f) => `  ${f.id}: ${f.error}`).join("\n")}` : ""}${r2.accepted.length ? "\n" + r2.accepted.map((x) => formatReview(x)).join("\n") : ""}`);
      if (r2.failed.length) process.exitCode = 1;
      return;
    }
    const id = positional[1];
    if (!id || has("--accept") === has("--reject")) {
      console.error("review needs exactly one of --accept or --reject (or --accept-all --kind <kind>).");
      usage();
    }
    const r = await reviewProposal(src, id, { decision: has("--accept") ? "accept" : "reject", ...by ? { by } : {}, ...note ? { note } : {} });
    out(r, formatReview(r));
    return;
  }
  if (cmd === "learn") {
    const mc = flag("--min-count");
    const r = await learn(src, { ...mc ? { minCount: Number(mc) } : {}, ...has("--dry-run") ? { dryRun: true } : {} });
    out(r, formatLearn(r));
    return;
  }
  if (cmd === "replay") {
    const ref = positional[1];
    if (!ref) usage();
    const r = await replay(src, ref, { ...has("--logged") ? { logged: true } : {} });
    out(r, formatReplay(r));
    process.exitCode = r.sameResult === false ? 1 : 0;
    return;
  }
}
try {
  if (cmd && CURATE.includes(cmd)) await curate();
  else if (cmd && ["detect", "connect", "approve", "remove", "sources"].includes(cmd)) await setup();
  else if (cmd === "live-smoke") await liveSmoke();
  else if (cmd === "introspect") {
    const cfg = loadConfig(flag("--config"));
    const id = flag("--source") ?? cfg.default ?? Object.keys(cfg.sources)[0];
    const entry = id ? ownEntry(cfg.sources, id) : void 0;
    if (!id || !entry) throw new Error("no data source configured for introspect");
    const { introspect, schemaFromSource } = await import("./introspect-PVGZVQH6.js");
    const { openSource } = await import("./config-77KLR23W.js");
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
      const engine = await openEngine(flag("--source"), cfg, flag("--timezone") ? { timezone: flag("--timezone") } : {});
      if (cmd === "describe") console.log(JSON.stringify(await engine.describe(), null, 2));
      else if (cmd === "ask") {
        const q = positional.join(" ");
        if (!q) usage();
        const choices = Object.fromEntries(flags("--choose").map((c) => {
          const i = c.indexOf("=");
          return [c.slice(0, i), c.slice(i + 1)];
        }));
        const a = await engine.ask(q, { choices, ...has("--allow-partial") ? { allowPartial: true } : {} });
        for (const line of a.choicesNotApplied ?? []) console.error(line);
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
