// src/eval.ts
import fs from "node:fs";
var close = (a, b, tol) => typeof a === "number" && typeof b === "number" ? Math.abs(a - b) <= Math.max(tol, 1e-9 * Math.abs(b)) : a === b;
var rowMatches = (got, want, tol) => Object.entries(want).every(([k, v]) => close(got[k], v, tol));
function checkCase(c, a) {
  const e = c.expect;
  const tol = e.tolerance ?? 5e-3;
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
  const rep = { cases: cases.length, execution: { pass: 0, of: 0 }, ambiguity: { pass: 0, of: 0 }, unanswerable: { pass: 0, of: 0 }, refusal: { pass: 0, of: 0 }, results: [] };
  for (const c of cases) {
    engine.setNow(c.now ? new Date(c.now) : void 0);
    const a = await engine.ask(c.question, c.choices ? { choices: c.choices } : {});
    let cc = c;
    let expected;
    if (c.expect.oracle) {
      if (!oracle) throw new Error(`case "${c.question}" needs an oracle (--oracle FILE)`);
      const o = await oracle(c.expect.oracle);
      expected = o.rows ?? o.value;
      cc = { ...c, expect: { ...c.expect, ...o.value !== void 0 ? { value: o.value } : {}, ...o.rows ? { rows: o.rows } : {} } };
    }
    const r = checkCase(cc, a);
    const category = { ok: "execution", ambiguous: "ambiguity", unanswerable: "unanswerable", refused: "refusal" }[c.expect.status];
    rep[category].of++;
    if (r.pass) rep[category].pass++;
    rep.results.push({ question: c.question, pass: r.pass, category, got: a.status, ...r.why ? { why: r.why } : {}, value: a.rows[0] ? Object.values(a.rows[0]).pop() : void 0, engine: a.rows.length > 1 || a.columns.length > 1 ? a.rows : a.rows[0] ? Object.values(a.rows[0]).pop() : a.status, ...expected !== void 0 ? { expected } : {} });
  }
  engine.setNow(void 0);
  return rep;
}
var loadGolden = (file) => JSON.parse(fs.readFileSync(file, "utf8"));
var formatReport = (r) => [`cases=${r.cases} execution-accuracy=${r.execution.pass}/${r.execution.of} ambiguity-asked=${r.ambiguity.pass}/${r.ambiguity.of} unanswerable-named=${r.unanswerable.pass}/${r.unanswerable.of} refusals=${r.refusal.pass}/${r.refusal.of}`, ...r.results.filter((x) => !x.pass).map((x) => `FAIL [${x.category}] ${x.question.slice(0, 80)} -> ${x.why}`)].join("\n");
function formatTable(r) {
  const cell = (v) => typeof v === "number" ? String(Math.round(v * 1e4) / 1e4) : Array.isArray(v) ? v.map((x) => Object.values(x).map((y) => typeof y === "number" ? Math.round(y * 1e4) / 1e4 : String(y)).join("=")).join("; ") : String(v);
  return r.results.map((x) => `${x.pass ? "MATCH" : "DIFF "} | ${x.question.slice(0, 70)} | engine: ${x.category === "execution" ? cell(x.engine) : x.got} | independent: ${x.expected !== void 0 ? cell(x.expected) : "(expects " + x.category + ")"}`).join("\n");
}

export {
  checkCase,
  runEval,
  loadGolden,
  formatReport,
  formatTable
};
//# sourceMappingURL=chunk-VZLALH5B.js.map
