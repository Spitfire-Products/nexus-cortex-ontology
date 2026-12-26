import {
  checkChange,
  proposalFromInput,
  proposalId,
  proposalsFile,
  propose,
  readProposals
} from "./chunk-YAIXCJL5.js";
import {
  SetupError,
  defaultWho,
  mutateOntology,
  needWritable,
  resolveSource
} from "./chunk-G26Z5T4M.js";
import {
  FILLER,
  OPERATOR_WORDS,
  STOP,
  auditFileFor,
  bucketOf,
  editDistance,
  loadOntology,
  ontologyHash,
  openEngine,
  ownEntry,
  parseDefRef,
  readJsonl,
  resultHashOf,
  revisionsDir,
  stem,
  validateOntology
} from "./chunk-DHRRFXQR.js";

// src/eval.ts
import fs from "node:fs";
var close = (a, b, tol) => typeof a === "number" && typeof b === "number" ? Math.abs(a - b) <= Math.max(tol, 1e-9 * Math.abs(b)) : a === b;
var rowMatches = (got, want, tol) => Object.entries(want).every(([k, v]) => close(got[k], v, tol));
function sourcesMatchGuard(a, log) {
  const s = a.sources;
  if (!s) return { pass: false, why: "the answer has no `sources`" };
  if (!/^[0-9a-f]{64}$/.test(s.ontologyHash) || !Number.isInteger(s.ontologyRevision)) return { pass: false, why: "sources carries no revision / hash" };
  const mine = log.filter((l) => l.purpose === "answer");
  const tables = [...new Set(mine.map((l) => l.table))].sort();
  const columns = [...new Set(mine.flatMap((l) => l.columns.map((c) => `${l.table}.${c}`)))].sort();
  if (JSON.stringify(tables) !== JSON.stringify(s.tables)) return { pass: false, why: `sources.tables ${JSON.stringify(s.tables)} != guard ${JSON.stringify(tables)}` };
  if (JSON.stringify(columns) !== JSON.stringify(s.columns)) return { pass: false, why: `sources.columns ${JSON.stringify(s.columns)} != guard ${JSON.stringify(columns)}` };
  return { pass: true };
}
function checkCase(c, a) {
  const e = c.expect;
  const tol = e.tolerance ?? 5e-3;
  if (e.trust !== void 0 && a.trust !== e.trust) return { pass: false, why: `trust ${String(a.trust)} != ${e.trust}` };
  for (const d of e.draft ?? []) if (!(a.draftDefinitions ?? []).includes(d)) return { pass: false, why: `draftDefinitions lacks ${d}: ${JSON.stringify(a.draftDefinitions)}` };
  if (a.status !== e.status) return { pass: false, why: `expected status ${e.status}, got ${a.status} (${a.summary.slice(0, 120)})` };
  if (e.includes?.length) {
    const hay = [...a.interpretation, a.summary].join("\n");
    for (const m of e.includes) if (!hay.includes(m)) return { pass: false, why: `answer does not state: ${m}` };
  }
  if (e.status === "ok") {
    if (e.time && (a.interpretedTime?.from !== e.time.from || a.interpretedTime?.to !== e.time.to)) return { pass: false, why: `time ${JSON.stringify(a.interpretedTime)} != ${JSON.stringify(e.time)}` };
    if (e.value !== void 0) {
      const col = a.columns[a.columns.length - 1]?.name ?? "";
      const v = a.rows[0]?.[col];
      return a.rows.length === 1 && close(v, e.value, tol) ? { pass: true } : { pass: false, why: `value ${String(v)} != ${e.value}` };
    }
    if (e.rows) {
      const left = [...a.rows];
      if (left.length !== e.rows.length) return { pass: false, why: `${left.length} rows, expected ${e.rows.length}` };
      for (const w of e.rows) {
        const i = left.findIndex((g) => rowMatches(g, w, tol));
        if (i < 0) return { pass: false, why: `missing row ${JSON.stringify(w)}` };
        left.splice(i, 1);
      }
    }
  }
  if (e.status === "unanswerable") {
    for (const m of e.missing ?? []) if (!(a.missing ?? []).some((x) => x.includes(m))) return { pass: false, why: `missing list lacks ${m}: ${JSON.stringify(a.missing)}` };
  }
  if (e.status === "ambiguous" && e.clarifies && !(a.clarifications ?? []).some((x) => x.mention === e.clarifies)) return { pass: false, why: `no clarification about "${e.clarifies}"` };
  return { pass: true };
}
async function runEval(engine, cases, oracle) {
  const rep = { lineage: { pass: 0, of: 0 }, cases: cases.length, execution: { pass: 0, of: 0 }, ambiguity: { pass: 0, of: 0 }, unanswerable: { pass: 0, of: 0 }, refusal: { pass: 0, of: 0 }, results: [] };
  for (const c of cases) {
    if (!c || typeof c.question !== "string" || !c.expect || typeof c.expect !== "object") {
      rep.execution.of++;
      rep.results.push({ question: String(c?.question ?? "(no question)"), pass: false, category: "execution", got: "refused", why: 'malformed golden case: it needs a "question" and an "expect" with a "status"; it was not run' });
      continue;
    }
    engine.setNow(c.now ? new Date(c.now) : void 0);
    const before = engine.guarded.log.length;
    const a = await engine.ask(c.question, c.choices ? { choices: c.choices } : {});
    const lin = sourcesMatchGuard(a, engine.guarded.log.slice(before));
    let cc = c;
    let expected;
    if (c.expect.oracle) {
      if (!oracle) throw new Error(`case "${c.question}" needs an oracle (--oracle FILE)`);
      const o = await oracle(c.expect.oracle);
      expected = o.rows ?? o.value;
      cc = { ...c, expect: { ...c.expect, ...o.value !== void 0 ? { value: o.value } : {}, ...o.rows ? { rows: o.rows } : {} } };
    }
    let r = checkCase(cc, a);
    rep.lineage.of++;
    if (lin.pass) rep.lineage.pass++;
    else if (r.pass) r = { pass: false, why: `lineage: ${lin.why}` };
    const category = ownEntry({ ok: "execution", ambiguous: "ambiguity", unanswerable: "unanswerable", refused: "refusal" }, c.expect.status);
    if (!category) throw new Error(`case "${c.question}": unknown expected status "${String(c.expect.status)}"`);
    rep[category].of++;
    if (r.pass) rep[category].pass++;
    rep.results.push({ question: c.question, pass: r.pass, category, got: a.status, ...r.why ? { why: r.why } : {}, value: a.rows[0] ? Object.values(a.rows[0]).pop() : void 0, engine: a.rows.length > 1 || a.columns.length > 1 ? a.rows : a.rows[0] ? Object.values(a.rows[0]).pop() : a.status, ...expected !== void 0 ? { expected } : {} });
  }
  engine.setNow(void 0);
  return rep;
}
var loadGolden = (file) => JSON.parse(fs.readFileSync(file, "utf8"));
var formatReport = (r) => [`cases=${r.cases} execution-accuracy=${r.execution.pass}/${r.execution.of} ambiguity-asked=${r.ambiguity.pass}/${r.ambiguity.of} unanswerable-named=${r.unanswerable.pass}/${r.unanswerable.of} refusals=${r.refusal.pass}/${r.refusal.of} sources-equal-guard=${r.lineage.pass}/${r.lineage.of}`, ...r.results.filter((x) => !x.pass).map((x) => `FAIL [${x.category}] ${x.question.slice(0, 80)} -> ${x.why}`)].join("\n");
function formatTable(r) {
  const cell = (v) => typeof v === "number" ? String(Math.round(v * 1e4) / 1e4) : Array.isArray(v) ? v.map((x) => Object.values(x).map((y) => typeof y === "number" ? Math.round(y * 1e4) / 1e4 : String(y)).join("=")).join("; ") : String(v);
  return r.results.map((x) => `${x.pass ? "MATCH" : "DIFF "} | ${x.question.slice(0, 70)} | engine: ${x.category === "execution" ? cell(x.engine) : x.got} | independent: ${x.expected !== void 0 ? cell(x.expected) : "(expects " + x.category + ")"}`).join("\n");
}

// src/certify.ts
function target(raw, ref) {
  const p = parseDefRef(ref);
  if (!p) throw new SetupError("bad-argument", `"${ref}" is not a definition reference. Use <kind>.<id>: metric.<id>, dimension.<id>, join.<id> or entity.<id> (for example metric.waste_cost, dimension.part.material).`);
  const b = raw[bucketOf(p.kind)];
  const def = b && Object.prototype.hasOwnProperty.call(b, p.id) ? b[p.id] : void 0;
  if (!def || typeof def !== "object") throw new SetupError("not-found", `There is no ${p.kind} "${p.id}" in this ontology. nexus-ontology describe lists the ids.`);
  return { ...p, def };
}
async function certify(source, ref, o = {}) {
  const env = o.env ?? process.env;
  needWritable(env, "certify a definition");
  const src = resolveSource(source, o);
  const by = o.by?.trim() || defaultWho(env);
  const at = (o.now ?? /* @__PURE__ */ new Date()).toISOString();
  let t;
  const r = await mutateOntology(src.ontologyFile, { who: by, what: `certify ${ref}`, detail: { action: "certify", target: ref }, now: o.now ?? /* @__PURE__ */ new Date() }, (raw) => {
    const x = target(raw, ref);
    t = x;
    x.def["trust"] = "certified";
    x.def["certifiedBy"] = by;
    x.def["certifiedAt"] = at;
    delete x.def["unreviewed"];
  });
  return { ...r, source: src.name, kind: t.kind, id: t.id, trust: "certified", by, certifiedAt: at };
}
async function uncertify(source, ref, o = {}) {
  const env = o.env ?? process.env;
  needWritable(env, "uncertify a definition");
  const src = resolveSource(source, o);
  const by = o.by?.trim() || defaultWho(env);
  let t;
  const r = await mutateOntology(src.ontologyFile, { who: by, what: `uncertify ${ref}`, detail: { action: "uncertify", target: ref }, now: o.now ?? /* @__PURE__ */ new Date() }, (raw) => {
    const x = target(raw, ref);
    t = x;
    if (x.def["trust"] !== "certified") throw new SetupError("not-certified", `${ref} is not certified (its trust is ${x.def["trust"] ?? "the source default"}), so there is nothing to remove.`);
    delete x.def["trust"];
    delete x.def["certifiedBy"];
    delete x.def["certifiedAt"];
  });
  return { ...r, source: src.name, kind: t.kind, id: t.id, trust: "unmarked" };
}
var formatCertify = (s) => s.trust === "certified" ? `Certified ${s.kind} ${s.id} in "${s.source}" (by ${s.by}, ${s.certifiedAt}). Revision ${s.revisionBefore} -> ${s.revisionAfter}; logged in ${s.changelog}. Answers that use it now report trust "certified" if nothing they use is lower.` : `Removed the certification of ${s.kind} ${s.id} in "${s.source}". Revision ${s.revisionBefore} -> ${s.revisionAfter}; logged in ${s.changelog}. It is back to the source's default level.`;

// src/learn.ts
import fs2 from "node:fs";
var maxDist = (len) => len >= 8 ? 2 : 1;
var humanize = (s) => s.replace(/_/g, " ");
var words = (list) => [...new Set((list ?? []).map((w) => String(w).toLowerCase()).filter((w) => /^[a-z]{3,}$/.test(w) && !STOP.has(w) && !FILLER.has(w)))];
function vocabulary(ont) {
  const out = [];
  const add = (v) => {
    for (const t of v.phrase.toLowerCase().split(/[^a-z0-9]+/).filter((x) => x.length >= 4 && !STOP.has(x))) out.push({ ...v, token: t });
  };
  for (const [id, m] of Object.entries(ont.metrics)) for (const p of [...m.synonyms, humanize(id), ...m.label ? [m.label] : []]) add({ kind: "metric", ref: id, phrase: p });
  for (const [id, d] of Object.entries(ont.dimensions)) {
    for (const p of [...d.synonyms ?? [], humanize(d.column)]) add({ kind: "dimension", ref: id, phrase: p });
    if (d.type === "string") for (const [label, aliases] of Object.entries(d.values?.canonical ?? {})) for (const p of [label, ...aliases]) add({ kind: "value", ref: id, phrase: p, label });
  }
  return out;
}
var phraseSet = (ont, kind, ref) => {
  if (kind === "metric") {
    const m = ont.metrics[ref];
    return [...m.synonyms, humanize(ref), ...m.label ? [m.label] : []].map((x) => x.toLowerCase());
  }
  const d = ont.dimensions[ref];
  return [...d.synonyms ?? [], humanize(d.column)].map((x) => x.toLowerCase());
};
async function learn(source, o = {}) {
  const env = o.env ?? process.env;
  const minCount = Math.max(1, Math.floor(o.minCount ?? 2));
  if (!o.dryRun) needWritable(env, "record proposals");
  const src = resolveSource(source, o);
  const auditFile = auditFileFor(src.cfg, src.entry, env);
  if (!auditFile || !fs2.existsSync(auditFile)) throw new SetupError("no-audit", `No questions have been recorded for "${src.name}" yet${auditFile ? ` (${auditFile} does not exist)` : " (audit is switched off for this source)"}. Questions are recorded as they are asked (turn it off with ONTOLOGY_NO_AUDIT=1); ask some, then run learn again.`);
  const ont = loadOntology(src.ontologyFile);
  const lines = readJsonl(auditFile).filter((e) => typeof e.question === "string" && e.kind !== "query" && (!e.source || e.source === src.name));
  const unmatchedLine = (e) => e.status === "unanswerable" && (e.reason === "no_metric" || e.reason === "not_a_count");
  const unused = (e) => !!e.ignored?.length && (e.status === "ok" || e.status === "unanswerable" && !unmatchedLine(e));
  const failures = lines.filter((e) => unmatchedLine(e) || unused(e));
  const stats = { lines: lines.length, failures: { noMetric: lines.filter(unmatchedLine).length, partial: lines.filter(unused).length, ambiguous: lines.filter((e) => e.status === "ambiguous").length, otherUnanswerable: lines.filter((e) => e.status === "unanswerable" && !unmatchedLine(e) && !unused(e)).length }, considered: failures.length };
  const understood = new Set(lines.filter((e) => e.status === "ok" && !e.ignored?.length).flatMap((e) => (e.question ?? "").toLowerCase().match(/[a-z]+/g) ?? []));
  const vocab = vocabulary(ont);
  const vocabTokens = new Set(vocab.map((v) => v.token));
  const unknownWords = (list) => words(list).filter((w) => !vocabTokens.has(w) && !OPERATOR_WORDS.has(w));
  const count = /* @__PURE__ */ new Map();
  const examples = /* @__PURE__ */ new Map();
  for (const e of failures) for (const w of unknownWords(e.ignored)) {
    count.set(w, (count.get(w) ?? 0) + 1);
    const ex = examples.get(w) ?? [];
    if (!ex.includes(e.question) && ex.length < 5) ex.push(e.question);
    examples.set(w, ex);
  }
  const covered = /* @__PURE__ */ new Set();
  const found = [];
  const gaps = [];
  for (const [w, n] of [...count.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))) {
    if (n < minCount || understood.has(w)) continue;
    const near = vocab.filter((v) => v.token[0] === w[0] && v.token !== w && stem(v.token) !== stem(w) && editDistance(stem(w), stem(v.token)) <= maxDist(w.length) && Math.abs(v.token.length - w.length) <= 2);
    const targets = /* @__PURE__ */ new Map();
    for (const v of near) targets.set(`${v.kind}:${v.ref}:${v.label ?? ""}`, v);
    if (targets.size === 1) {
      const v = [...targets.values()][0];
      covered.add(w);
      const newPhrase = (phrase, token) => phrase.toLowerCase().split(/\s+/).map((x) => x.replace(/[^a-z0-9]/g, "") === token ? w : x).join(" ");
      const qs = (examples.get(w) ?? []).map((q) => q.toLowerCase());
      const pool = near.filter((x) => x.kind === v.kind && x.ref === v.ref && x.label === v.label).map((x) => x.phrase);
      const best = [...new Set(pool)].map((p) => ({ p, hit: p.toLowerCase().split(/[^a-z0-9]+/).filter((t) => t && t !== v.token && !STOP.has(t)).filter((t) => qs.some((q) => q.includes(t))).length })).sort((a, b) => b.hit - a.hit)[0].p;
      const synonym = newPhrase(best, v.token);
      const input = v.kind === "value" ? { kind: "add_value_alias", target: `dimension:${v.ref}`, change: { value: v.label, alias: w }, reason: `"${w}" was not understood in ${n} questions and is one edit from "${v.token}", a spelling of ${v.ref} = ${v.label}`, by: "usage", evidence: { questions: examples.get(w) ?? [], count: n, rule: "near-spelling" } } : { kind: "add_synonym", target: `${v.kind}:${v.ref}`, change: { synonym }, reason: `"${w}" was not understood in ${n} questions and is one edit from "${v.token}" in the ${v.kind} ${v.ref} ("${best}")`, by: "usage", evidence: { questions: examples.get(w) ?? [], count: n, rule: "near-spelling" } };
      found.push({ input, count: n, rule: "near-spelling", word: w });
    } else if (targets.size > 1) {
      covered.add(w);
      gaps.push({ word: w, count: n, examples: examples.get(w) ?? [], note: `could be ${[...targets.values()].slice(0, 4).map((x) => `${x.kind} ${x.ref}${x.label ? `=${x.label}` : ""} ("${x.token}")`).join(" or ")}: no proposal, choose one yourself` });
    }
  }
  const votes = /* @__PURE__ */ new Map();
  for (let i = 0; i + 1 < lines.length; i++) {
    const a = lines[i];
    const b = lines[i + 1];
    const wa = unknownWords(a.ignored);
    if (!failures.includes(a) || wa.length !== 1 || b.status !== "ok" || b.ignored?.length || !b.semanticQuery?.metric || !ownEntry(ont.metrics, b.semanticQuery.metric)) continue;
    const dt = Date.parse(b.at) - Date.parse(a.at);
    if (!(dt >= 0 && dt <= 10 * 6e4)) continue;
    const ta = new Set((a.question ?? "").toLowerCase().match(/[a-z0-9]+/g) ?? []);
    const tb = new Set((b.question ?? "").toLowerCase().match(/[a-z0-9]+/g) ?? []);
    const metricTokens = new Set(phraseSet(ont, "metric", b.semanticQuery.metric).flatMap((p) => p.split(/[^a-z0-9]+/)).filter((t) => t.length >= 3 && !STOP.has(t)));
    const newInB = [...tb].filter((t) => !ta.has(t) && metricTokens.has(t));
    const shared = [...tb].filter((t) => ta.has(t) && !STOP.has(t) && !FILLER.has(t) && t !== wa[0] && !/^\d/.test(t));
    if (!newInB.length || !shared.length) continue;
    const m = votes.get(wa[0]) ?? /* @__PURE__ */ new Map();
    const arr = m.get(b.semanticQuery.metric) ?? [];
    arr.push([a.question, b.question]);
    m.set(b.semanticQuery.metric, arr);
    votes.set(wa[0], m);
  }
  for (const [w, byMetric] of [...votes.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
    if (covered.has(w) || understood.has(w)) continue;
    const total = [...byMetric.values()].reduce((s, x) => s + x.length, 0);
    if (byMetric.size !== 1 || total < minCount) continue;
    const [metric, pairs] = [...byMetric.entries()][0];
    if (phraseSet(ont, "metric", metric).includes(w)) continue;
    covered.add(w);
    found.push({ word: w, count: total, rule: "rephrase-pair", input: { kind: "add_synonym", target: `metric:${metric}`, change: { synonym: w }, reason: `"${w}" was not understood, and ${total} times the next question (a rephrase, within 10 minutes) was answered by metric ${metric}`, by: "usage", evidence: { questions: pairs.slice(0, 5).map(([x, y]) => `${x}  ->  ${y}`), count: total, rule: "rephrase-pair" } } });
  }
  for (const [w, n] of [...count.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))) if (n >= minCount && !covered.has(w) && !understood.has(w)) gaps.push({ word: w, count: n, examples: examples.get(w) ?? [] });
  const other = /* @__PURE__ */ new Map();
  for (const e of lines.filter((x) => x.status === "unanswerable" && !unmatchedLine(x) && !unused(x))) {
    const k = `${e.reason}|${(e.missing ?? []).join(",")}`;
    const g = other.get(k) ?? { n: 0, ex: [], reason: e.reason ?? "unanswerable", missing: e.missing ?? [] };
    g.n++;
    if (g.ex.length < 5 && !g.ex.includes(e.question)) g.ex.push(e.question);
    other.set(k, g);
  }
  for (const g of [...other.values()].sort((a, b) => b.n - a.n)) if (g.n >= minCount) gaps.push({ reason: g.reason, missing: g.missing, count: g.n, examples: g.ex, note: "the data cannot answer this (a table, a column or a time column is missing)" });
  const amb = /* @__PURE__ */ new Map();
  for (const e of lines.filter((x) => x.status === "ambiguous")) {
    const k = (e.ambiguousBetween ?? []).join(" | ") || e.question;
    const g = amb.get(k) ?? { n: 0, chosen: {} };
    g.n++;
    amb.set(k, g);
  }
  for (const e of lines.filter((x) => x.choices)) for (const [mention, id] of Object.entries(e.choices)) {
    const g = [...amb.entries()].find(([k]) => k.split(" | ").includes(id));
    if (g) g[1].chosen[`${mention}=${id}`] = (g[1].chosen[`${mention}=${id}`] ?? 0) + 1;
  }
  const ambiguities = [...amb.entries()].map(([mention, g]) => ({ mention, count: g.n, chosen: g.chosen })).sort((a, b) => b.count - a.count);
  const file = proposalsFile(src.ontologyFile);
  const known = new Map(readProposals(file).map((p) => [p.id, p]));
  const proposals = [];
  let written = false;
  for (const f of found.sort((a, b) => b.count - a.count || a.word.localeCompare(b.word))) {
    const base = proposalFromInput(f.input);
    const id = proposalId(base.kind, base.target, base.change);
    const prior = known.get(id);
    const row = { id, kind: base.kind, target: base.target, change: base.change, reason: base.reason, count: f.count, rule: f.rule };
    if (prior) {
      proposals.push({ ...row, status: prior.status === "rejected" ? "rejected-before" : "exists" });
      continue;
    }
    if (checkChange(ont, base).problems.length) continue;
    if (o.dryRun) {
      proposals.push({ ...row, status: "would-raise" });
      continue;
    }
    const r = propose(src.name, f.input, o);
    written = written || r.raised;
    proposals.push({ ...row, status: r.raised ? "raised" : r.state.status === "rejected" ? "rejected-before" : "exists" });
  }
  return { source: src.name, auditFile, ontologyRevision: ont.revision ?? 0, minCount, stats, proposals, gaps, ambiguities, written };
}
function formatLearn(r) {
  const L = [`Usage of "${r.source}": ${r.stats.lines} questions recorded (${r.auditFile}); ${r.stats.considered} could not be fully answered (${r.stats.failures.noMetric} matched no metric, ${r.stats.failures.partial} partial), ${r.stats.failures.ambiguous} ambiguous, ${r.stats.failures.otherUnanswerable} unanswerable for another reason. Words counted from ${r.minCount} uses.`];
  L.push("", r.proposals.length ? `Proposals (${r.proposals.filter((p) => p.status === "raised").length} new${r.proposals.some((p) => p.status === "would-raise") ? `, ${r.proposals.filter((p) => p.status === "would-raise").length} would be raised: dry run` : ""}):` : "Proposals: none.");
  for (const p of r.proposals) L.push(`  ${p.id}  [${p.status}]  ${p.kind}  ${p.target}  ${JSON.stringify(p.change)}   (${p.rule}, ${p.count}x)`, `      ${p.reason}`);
  if (r.gaps.length) {
    L.push("", "Gaps (asked repeatedly, no plausible target: the data or the definitions do not cover them):");
    for (const g of r.gaps) L.push(`  ${g.word ? `"${g.word}"` : `${g.reason}: ${(g.missing ?? []).join(", ")}`}  ${g.count}x${g.note ? `  \u2014 ${g.note}` : ""}`, ...g.examples.slice(0, 2).map((x) => `      e.g. "${x}"`));
  }
  if (r.ambiguities.length) {
    L.push("", "Ambiguous questions:");
    for (const a of r.ambiguities) L.push(`  ${a.mention}  ${a.count}x${Object.keys(a.chosen).length ? `   chosen: ${Object.entries(a.chosen).map(([k, n]) => `${k} (${n}x)`).join(", ")}` : ""}`);
  }
  const pend = r.proposals.filter((p) => p.status === "raised");
  L.push("", pend.length ? `Nothing was changed in the ontology. Review: nexus-ontology proposals ${r.source}   then: nexus-ontology review ${r.source} <id> --accept | --reject   (or: --accept-all --kind add_synonym)` : r.proposals.some((p) => p.status === "would-raise") ? "Dry run: nothing was written." : "Nothing new to review.");
  return L.join("\n");
}

// src/replay.ts
import fs3 from "node:fs";
import path from "node:path";
async function replay(source, ref, o = {}) {
  const env = o.env ?? process.env;
  const src = resolveSource(source, o);
  const auditFile = auditFileFor(src.cfg, src.entry, env);
  if (!auditFile || !fs3.existsSync(auditFile)) throw new SetupError("no-audit", `There is no audit file for "${src.name}" yet, so there is nothing to replay.`);
  const all = readJsonl(auditFile).map((e2, i) => ({ e: e2, line: i + 1 })).filter((x) => !x.e.source || x.e.source === src.name);
  if (!all.length) throw new SetupError("no-audit", `The audit file ${auditFile} has no questions for "${src.name}".`);
  const want = String(ref).trim();
  const hit = want === "last" ? all[all.length - 1] : /^\d+$/.test(want) ? all.find((x) => x.line === Number(want)) : all.find((x) => x.e.id === want) ?? (all.filter((x) => x.e.id?.startsWith(want)).length === 1 ? all.find((x) => x.e.id?.startsWith(want)) : void 0);
  if (!hit) throw new SetupError("bad-argument", `No audit line "${ref}" for "${src.name}". Give a line number (1-${all[all.length - 1].line}), an id from the audit file, or "last".`);
  const e = hit.e;
  if (e.question === null && !e.semanticQuery) throw new SetupError("bad-argument", `Audit line ${hit.line} has neither a question nor a semantic query: nothing to replay.`);
  const notes = [];
  let override;
  const current = JSON.parse(fs3.readFileSync(src.ontologyFile, "utf8"));
  const currentHash = ontologyHash(current);
  const currentRevision = current.revision ?? 0;
  const known = e.ontologyHash !== void 0;
  const differ = known ? e.ontologyHash !== currentHash : null;
  let ranAgainst = "current";
  if (o.logged && known && differ) {
    const snap = path.join(revisionsDir(src.ontologyFile), `${e.ontologyRevision ?? 0}.json`);
    try {
      const old = validateOntology(JSON.parse(fs3.readFileSync(snap, "utf8")));
      if (ontologyHash(old) === e.ontologyHash) {
        override = old;
        ranAgainst = "logged";
      } else notes.push(`The snapshot of revision ${e.ontologyRevision} does not match the logged hash, so today's definitions were used.`);
    } catch {
      notes.push(`No snapshot of revision ${e.ontologyRevision ?? 0} is kept (changes made before 0.2.0 leave none), so today's definitions were used.`);
    }
  } else if (o.logged && !known) notes.push("This line was logged by 0.1.x: it records no revision, so there is nothing to restore; today's definitions were used.");
  if (!e.now) notes.push('This line records no clock; "last quarter" and the like were resolved against today.');
  const engine = await openEngine(src.name, src.cfg, { cwd: o.cwd ?? process.cwd(), env, audit: false, ...override ? { ontology: override } : {} });
  if (e.now) engine.setNow(new Date(e.now));
  const answer = e.question !== null ? await engine.ask(e.question, { ...e.choices ? { choices: e.choices } : {}, ...e.allowPartial ? { allowPartial: true } : {} }) : await engine.run(e.semanticQuery);
  const sameResult = e.resultHash ? resultHashOf(answer) === e.resultHash : null;
  if (sameResult === null) notes.push("This line records no result hash (logged by 0.1.x), so whether the result is the same cannot be said.");
  const revs = `revision ${e.ontologyRevision ?? "?"} -> ${currentRevision}`;
  let verdict;
  if (ranAgainst === "logged") verdict = sameResult === null ? `Replayed against the logged definitions (revision ${e.ontologyRevision}); the logged result is not recorded.` : sameResult ? `Reproduced: against the logged definitions (revision ${e.ontologyRevision}) the result is the same. Today's definitions differ (${revs}).` : `The data changed: against the logged definitions (revision ${e.ontologyRevision}) the result still differs from the logged one.`;
  else if (differ === null) verdict = sameResult === null ? "Replayed against the current definitions. The line predates revisions and result hashes, so neither comparison can be made." : sameResult ? "The result is the same; whether the definitions differ cannot be said (no revision logged)." : "The result differs; whether the definitions changed or the data did cannot be said (no revision logged).";
  else if (!differ) verdict = sameResult === null ? `Same definitions (revision ${currentRevision}); the logged result is not recorded.` : sameResult ? `Reproduced: same definitions (revision ${currentRevision}) and the same result.` : `The data changed: the definitions are identical (revision ${currentRevision}) but the result differs.`;
  else verdict = sameResult === null ? `The definitions changed (${revs}); the logged result is not recorded.` : sameResult ? `The definitions changed (${revs}) but the result is the same.` : `The definitions changed (${revs}) and the result differs. Run with --logged to see what the logged definitions give today.`;
  return { source: src.name, entry: { line: hit.line, ...e.id ? { id: e.id } : {}, at: e.at, question: e.question, status: e.status, ...e.ontologyRevision !== void 0 ? { ontologyRevision: e.ontologyRevision } : {}, ...e.ontologyHash ? { ontologyHash: e.ontologyHash } : {} }, ranAgainst, currentRevision, currentHash, revisionDiffers: known ? (e.ontologyRevision ?? 0) !== currentRevision : null, definitionsDiffer: differ, sameResult, verdict, notes, answer };
}
function formatReplay(r) {
  const L = [
    `Replay of audit line ${r.entry.line}${r.entry.id ? ` (${r.entry.id})` : ""} of "${r.source}", logged ${r.entry.at}${r.entry.ontologyRevision !== void 0 ? ` at revision ${r.entry.ontologyRevision}` : ""}:`,
    `  question: ${r.entry.question ?? "(a structured query)"}   logged status: ${r.entry.status}`,
    `  now: status ${r.answer.status}; ${r.answer.summary}`,
    `  definitions: logged ${r.entry.ontologyHash?.slice(0, 12) ?? "(not recorded)"}  ${r.ranAgainst === "logged" ? "replayed against the logged revision" : `current ${r.currentHash.slice(0, 12)} (revision ${r.currentRevision})`}`,
    "",
    r.verdict
  ];
  for (const n of r.notes) L.push(`  note: ${n}`);
  return L.join("\n");
}

export {
  sourcesMatchGuard,
  checkCase,
  runEval,
  loadGolden,
  formatReport,
  formatTable,
  certify,
  uncertify,
  formatCertify,
  learn,
  formatLearn,
  replay,
  formatReplay
};
//# sourceMappingURL=chunk-OFAAYLRB.js.map
