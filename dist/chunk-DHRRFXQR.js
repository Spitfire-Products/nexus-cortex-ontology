// src/config.ts
import fs5 from "node:fs";
import os2 from "node:os";
import path3 from "node:path";

// src/source.ts
import { AsyncLocalStorage } from "node:async_hooks";

// src/util.ts
var ownEntry = (all, key2) => typeof key2 === "string" && all && Object.prototype.hasOwnProperty.call(all, key2) ? all[key2] : void 0;
var cell = (row, column) => Object.prototype.hasOwnProperty.call(row, column) || !(column in Object.prototype) ? row[column] : void 0;
var STOP = /* @__PURE__ */ new Set(["the", "a", "an", "of", "in", "on", "at", "for", "to", "and", "or", "with", "was", "were", "is", "are", "be", "by", "per", "what", "which", "how", "much", "many", "show", "me", "give", "tell", "total", "sum", "all", "that", "those", "these", "this", "than", "from", "it", "our", "we", "did", "do", "does", "any", "have", "has", "had", "there"]);
var FILLER = /* @__PURE__ */ new Set(["done", "made", "did", "do", "does", "have", "has", "had", "there", "any", "all", "please", "show", "give", "list", "tell", "ever", "so", "far", "now", "currently", "can", "could", "would", "you", "we", "i", "there", "been", "being", "get", "got", "find", "need", "want", "know", "let", "altogether", "will", "am", "as", "its", "their", "them", "they", "us", "my", "also", "exist", "exists", "hello", "hi", "thanks", "thank", "make", "makes", "making", "solely", "exclusively", "alone"]);
var stripInvisible = (s) => s.replace(/[\u200B\u200C\u200D\u2060\uFEFF]/g, "");
function preprocess(q2) {
  return q2.toLowerCase().replace(/(\d),(?=\d{3}\b)/g, "$1").replace(/(\d)\s*(?:"|”|″|''|inches|inch)(?![a-z])/g, "$1 in ").replace(/(\d)\s*(?:millimeters?|millimetres?)\b/g, "$1 mm ").replace(/\b(inches|inch)\b/g, "in").replace(/>=/g, " at least ").replace(/<=/g, " at most ").replace(/>/g, " over ").replace(/</g, " under ");
}
var tokenize = (s) => s.match(/[\p{Ll}\p{Lo}\p{Lm}\p{M}\p{N}]+(?:\.[0-9]+)?/gu) ?? [];
function editDistance(a, b) {
  const m = a.length;
  const n = b.length;
  const d = Array.from({ length: m + 1 }, (_, i) => [i, ...new Array(n).fill(0)]);
  for (let j = 0; j <= n; j++) d[0][j] = j;
  for (let i = 1; i <= m; i++) for (let j = 1; j <= n; j++) {
    const c = a[i - 1] === b[j - 1] ? 0 : 1;
    d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + c);
    if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) d[i][j] = Math.min(d[i][j], d[i - 2][j - 2] + 1);
  }
  return d[m][n];
}
var stem = (t) => t.length > 3 && t.endsWith("s") && !t.endsWith("ss") ? t.slice(0, -1) : t;
var contentTokens = (s) => tokenize(s.toLowerCase()).filter((t) => !STOP.has(t)).map(stem);
function normKey(raw, strip = []) {
  const s = new Set(strip.map((x) => x.toLowerCase()));
  return tokenize(String(raw).toLowerCase()).filter((t) => !s.has(t)).join("");
}
var unreviewedWarning = (source) => `These definitions were drafted automatically and have not been reviewed; treat the figures as provisional (approve with: nexus-ontology approve ${source}).`;
var ident = (s) => {
  if (!/^[A-Za-z_](?: ?[A-Za-z0-9_])*$/.test(s)) throw new Error(`unsafe identifier: ${s}`);
  return s;
};
var quoted = (s) => `"${ident(s)}"`;
function sqlLiteral(v) {
  if (v === null || v === void 0) return "NULL";
  if (typeof v === "number") {
    if (!Number.isFinite(v)) throw new Error("non-finite number literal");
    return String(v);
  }
  if (typeof v === "boolean") return v ? "true" : "false";
  return `'${String(v).replace(/'/g, "''")}'`;
}
var SYM = { eq: "=", neq: "<>", gt: ">", gte: ">=", lt: "<", lte: "<=" };
function renderWhere(w) {
  const c = quoted(w.col);
  if (w.op === "in") {
    const vs = w.value;
    if (!vs.length) return "false";
    return vs.length === 1 ? `${c} = ${sqlLiteral(vs[0])}` : "(" + vs.map((v) => `${c} = ${sqlLiteral(v)}`).join(" OR ") + ")";
  }
  return `${c} ${ownEntry(SYM, w.op)} ${sqlLiteral(w.value)}`;
}
function renderSelect(table, columns, where = [], limit) {
  const cols = columns?.length ? columns.map(quoted).join(", ") : "*";
  let s = `SELECT ${cols} FROM ${quoted(table)}`;
  if (where.length) s += " WHERE " + where.map(renderWhere).join(" AND ");
  if (limit !== void 0) s += ` LIMIT ${Math.max(0, Math.floor(limit))}`;
  return s;
}
var cmp = (a, b) => a === b ? 0 : a < b ? -1 : 1;
function matchesWhere(row, w) {
  const v = cell(row, w.col);
  if (v === null || v === void 0) return false;
  switch (w.op) {
    case "eq":
      return v === w.value || typeof v === "number" && typeof w.value === "number" && v === w.value;
    case "neq":
      return v !== w.value;
    case "in":
      return w.value.includes(v);
    case "gt":
      return cmp(v, w.value) > 0;
    case "gte":
      return cmp(v, w.value) >= 0;
    case "lt":
      return cmp(v, w.value) < 0;
    case "lte":
      return cmp(v, w.value) <= 0;
  }
}
var applyWhere = (rows, where = []) => where.length ? rows.filter((r) => where.every((w) => matchesWhere(r, w))) : rows;
var project = (r, cols) => {
  if (!cols?.length) return { ...r };
  const o = {};
  for (const c of cols) o[c] = cell(r, c);
  return o;
};
var isoDate = (d) => d.toISOString().slice(0, 10);
var ymd = (y, m, d) => isoDate(new Date(Date.UTC(y, m, d)));
var addDaysIso = (iso2, n) => {
  const d = /* @__PURE__ */ new Date(`${iso2}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return isoDate(d);
};
function toMs(v) {
  if (typeof v === "number") return v;
  if (v instanceof Date) return v.getTime();
  if (typeof v === "string") {
    const t = Date.parse(/^\d{4}-\d{2}-\d{2}$/.test(v) ? `${v}T00:00:00Z` : v);
    return t;
  }
  return NaN;
}

// src/ontology.ts
import fs from "node:fs";

// src/trust.ts
var TRUSTS = ["draft", "reviewed", "certified"];
var RANK = { draft: 0, reviewed: 1, certified: 2 };
var isTrust = (v) => v === "draft" || v === "reviewed" || v === "certified";
var trustRank = (t) => RANK[t];
var defaultTrust = (sourceUnreviewed) => sourceUnreviewed ? "draft" : "reviewed";
function effectiveTrust(def, fallback) {
  if (def?.unreviewed) return "draft";
  return isTrust(def?.trust) ? def.trust : fallback;
}
function lowestTrust(list) {
  let out;
  for (const t of list) if (out === void 0 || RANK[t] < RANK[out]) out = t;
  return out;
}
var BUCKET = { entity: "entities", metric: "metrics", dimension: "dimensions", join: "joins" };
var bucketOf = (k) => BUCKET[k];
function definitionOf(ont, kind, id) {
  const bucket = ont[BUCKET[kind]];
  return ownEntry(bucket, id);
}
var trustOf = (ont, kind, id, fallback) => effectiveTrust(definitionOf(ont, kind, id), fallback);
function parseDefRef(ref) {
  const m = /^(entity|metric|dimension|join)[.:](.+)$/.exec(String(ref).trim());
  return m ? { kind: m[1], id: m[2] } : void 0;
}

// src/ontology.ts
var OntologyError = class extends Error {
  constructor(issues) {
    super(`Invalid ontology (${issues.length} problem${issues.length === 1 ? "" : "s"}):
 - ${issues.join("\n - ")}`);
    this.issues = issues;
    this.name = "OntologyError";
  }
};
var isObj = (v) => !!v && typeof v === "object" && !Array.isArray(v);
var ID = /^[A-Za-z_][A-Za-z0-9_]*$/;
var RESERVED = "__proto__";
var AGGS = ["sum", "avg", "min", "max", "count", "count_distinct"];
var OPS = ["eq", "neq", "in", "gt", "gte", "lt", "lte", "empty", "present"];
function exprRefs(e) {
  if (e === void 0 || typeof e === "number") return [];
  if (typeof e === "string") return [e];
  const args = Object.values(e)[0];
  return args.flatMap(exprRefs);
}
var exprOk = (e, path4, issues) => {
  if (typeof e === "number") return;
  if (typeof e === "string") {
    if (!/^[A-Za-z_]\w*\.[A-Za-z_]\w*$/.test(e)) issues.push(`${path4}: "${e}" must be a number or an "entity.column" reference`);
    return;
  }
  if (isObj(e)) {
    const k = Object.keys(e);
    const op = k[0];
    if (k.length !== 1 || !["add", "sub", "mul", "div"].includes(op ?? "")) {
      issues.push(`${path4}: expression object must have exactly one of add|sub|mul|div`);
      return;
    }
    const a = e[op];
    if (!Array.isArray(a) || a.length < 2) {
      issues.push(`${path4}.${op}: needs an array of at least 2 operands`);
      return;
    }
    a.forEach((x, i) => exprOk(x, `${path4}.${op}[${i}]`, issues));
    return;
  }
  issues.push(`${path4}: not a valid expression`);
};
function trustOk(d, path4, issues) {
  if (d.trust !== void 0 && !isTrust(d.trust)) issues.push(`${path4}.trust: must be certified|reviewed|draft`);
  for (const k of ["certifiedBy", "certifiedAt"]) if (d[k] !== void 0 && typeof d[k] !== "string") issues.push(`${path4}.${k}: must be a string`);
}
function validateOntology(raw) {
  const issues = [];
  if (!isObj(raw)) throw new OntologyError(["top level must be a JSON object"]);
  if (raw.version !== 1) issues.push("version: must be 1");
  if (raw.revision !== void 0 && !(Number.isInteger(raw.revision) && raw.revision >= 0)) issues.push("revision: must be an integer >= 0");
  if (typeof raw.name !== "string" || !raw.name) issues.push("name: required string");
  const ents = isObj(raw.entities) ? raw.entities : (issues.push("entities: required object"), {});
  const joins = raw.joins === void 0 ? {} : isObj(raw.joins) ? raw.joins : (issues.push("joins: must be an object"), {});
  const dims = isObj(raw.dimensions) ? raw.dimensions : (issues.push("dimensions: required object"), {});
  const mets = isObj(raw.metrics) ? raw.metrics : (issues.push("metrics: required object"), {});
  const gov = isObj(raw.governance) ? raw.governance : {};
  const excludedCols = new Set(Array.isArray(gov.excludeColumns) ? gov.excludeColumns : []);
  const excludedTables = new Set(Array.isArray(gov.excludeTables) ? gov.excludeTables : []);
  for (const c of excludedCols) if (!/^\w+\.\w+(?: \w+)*$/.test(c)) issues.push(`governance.excludeColumns: "${c}" must be "table.column"`);
  const tableOf = (ent) => {
    const e = ownEntry(ents, ent);
    return isObj(e) ? e.table : void 0;
  };
  const colAllowed = (ent, col, path4) => {
    const t2 = tableOf(ent);
    if (t2 && excludedCols.has(`${t2}.${col}`)) issues.push(`${path4}: column ${t2}.${col} is excluded by governance`);
  };
  const refOk = (ref, path4) => {
    const [e, c] = ref.split(".");
    if (!e || !c || !isObj(ownEntry(ents, e))) {
      issues.push(`${path4}: unknown entity in "${ref}"`);
      return;
    }
    colAllowed(e, c, path4);
  };
  for (const [kind, all] of [["entities", ents], ["joins", joins], ["dimensions", dims], ["metrics", mets]]) if (Object.prototype.hasOwnProperty.call(all, RESERVED)) issues.push(`${kind}.${RESERVED}: that name cannot be used`);
  for (const [id, e] of Object.entries(ents)) {
    const p = `entities.${id}`;
    if (!ID.test(id)) issues.push(`${p}: id must be an identifier`);
    if (!isObj(e)) {
      issues.push(`${p}: must be an object`);
      continue;
    }
    trustOk(e, p, issues);
    if (typeof e.table !== "string" || !ID.test(e.table)) issues.push(`${p}.table: required identifier`);
    else if (excludedTables.has(e.table)) issues.push(`${p}.table: ${e.table} is excluded by governance`);
    if (typeof e.primaryKey !== "string") issues.push(`${p}.primaryKey: required`);
    else for (const pk of e.primaryKey.split(",")) colAllowed(id, pk.trim(), `${p}.primaryKey`);
  }
  for (const [id, j] of Object.entries(joins)) {
    const p = `joins.${id}`;
    if (!isObj(j)) {
      issues.push(`${p}: must be an object`);
      continue;
    }
    trustOk(j, p, issues);
    for (const side of ["from", "to"]) if (typeof j[side] !== "string" || !isObj(ownEntry(ents, j[side]))) issues.push(`${p}.${side}: unknown entity "${String(j[side])}"`);
    if (!Array.isArray(j.on) || !j.on.length) {
      issues.push(`${p}.on: needs at least one {left,right} key pair`);
      continue;
    }
    j.on.forEach((o, i) => {
      if (typeof o?.left !== "string" || typeof o?.right !== "string") {
        issues.push(`${p}.on[${i}]: needs left and right column names`);
        return;
      }
      colAllowed(j.from, o.left, `${p}.on[${i}].left`);
      colAllowed(j.to, o.right, `${p}.on[${i}].right`);
      if (o.normalize !== void 0 && (typeof o.normalize !== "string" || !isObj(ownEntry(dims, o.normalize)))) issues.push(`${p}.on[${i}].normalize: unknown dimension "${String(o.normalize)}"`);
    });
    if (isObj(j.asof)) {
      if (typeof j.asof.right !== "string") issues.push(`${p}.asof.right: required column`);
      if (j.asof.left !== void 0) refOk(String(j.asof.left), `${p}.asof.left`);
    }
  }
  for (const [id, d] of Object.entries(dims)) {
    const p = `dimensions.${id}`;
    if (!isObj(d)) {
      issues.push(`${p}: must be an object`);
      continue;
    }
    trustOk(d, p, issues);
    if (typeof d.entity !== "string" || !isObj(ownEntry(ents, d.entity))) {
      issues.push(`${p}.entity: unknown entity "${String(d.entity)}"`);
      continue;
    }
    if (typeof d.column !== "string") issues.push(`${p}.column: required`);
    else colAllowed(d.entity, d.column, p);
    if (!["string", "number", "date"].includes(String(d.type))) issues.push(`${p}.type: must be string|number|date`);
    if (d.type === "number" && d.unit !== void 0 && typeof d.unit !== "string") issues.push(`${p}.unit: must be a string`);
  }
  for (const [id, m] of Object.entries(mets)) {
    const p = `metrics.${id}`;
    if (!isObj(m)) {
      issues.push(`${p}: must be an object`);
      continue;
    }
    trustOk(m, p, issues);
    if (typeof m.base !== "string" || !isObj(ownEntry(ents, m.base))) issues.push(`${p}.base: unknown entity "${String(m.base)}"`);
    if (!AGGS.includes(String(m.agg))) issues.push(`${p}.agg: must be one of ${AGGS.join("|")}`);
    if (m.agg !== "count" && m.expr === void 0) issues.push(`${p}.expr: required for agg ${String(m.agg)}`);
    if (m.expr !== void 0) {
      exprOk(m.expr, `${p}.expr`, issues);
      for (const r of exprRefs(m.expr)) refOk(r, `${p}.expr`);
    }
    if (!Array.isArray(m.synonyms) || !m.synonyms.length) issues.push(`${p}.synonyms: at least one phrase`);
    for (const jn of Array.isArray(m.joins) ? m.joins : []) if (!isObj(ownEntry(joins, jn))) issues.push(`${p}.joins: unknown join "${jn}"`);
    for (const [i, w] of (Array.isArray(m.where) ? m.where : []).entries()) {
      if (!isObj(ownEntry(dims, String(w.dimension)))) issues.push(`${p}.where[${i}]: unknown dimension "${String(w.dimension)}"`);
      if (!OPS.includes(String(w.op))) issues.push(`${p}.where[${i}].op: unknown filter operator "${String(w.op)}" (one of ${OPS.join("|")})`);
    }
    if (m.time !== void 0 && !(isObj(ownEntry(dims, String(m.time))) && ownEntry(dims, String(m.time)).type === "date")) issues.push(`${p}.time: "${String(m.time)}" must be a date dimension`);
  }
  for (const [id, m] of Object.entries(mets)) if (isObj(m) && m.timeCandidates !== void 0 && !(Array.isArray(m.timeCandidates) && m.timeCandidates.every((d) => isObj(ownEntry(dims, String(d))) && ownEntry(dims, String(d)).type === "date"))) issues.push(`metrics.${id}.timeCandidates: must be a list of date dimensions`);
  const t = isObj(raw.time) ? raw.time : {};
  if (t.fiscalYearStartMonth !== void 0 && !(Number.isInteger(t.fiscalYearStartMonth) && t.fiscalYearStartMonth >= 1 && t.fiscalYearStartMonth <= 12)) issues.push("time.fiscalYearStartMonth: integer 1-12");
  if (t.defaultQuarter !== void 0 && !["calendar", "fiscal"].includes(String(t.defaultQuarter))) issues.push("time.defaultQuarter: calendar|fiscal");
  if (issues.length) throw new OntologyError(issues);
  return raw;
}
function loadOntology(file) {
  let raw;
  try {
    raw = JSON.parse(fs.readFileSync(file, "utf8"));
  } catch (e) {
    throw new OntologyError([`${file}: ${e.message}`]);
  }
  return validateOntology(raw);
}
var DEFAULT_MAX_ROWS = 1e5;
var DEFAULT_TIMEOUT_MS = 3e4;
var maxRows = (o) => o.governance?.maxRows ?? DEFAULT_MAX_ROWS;
var timeoutMs = (o) => o.governance?.timeoutMs ?? DEFAULT_TIMEOUT_MS;
function isExcluded(o, table, column) {
  const g = o.governance;
  if (!g) return false;
  if (g.excludeTables?.includes(table)) return true;
  return column !== void 0 && !!g.excludeColumns?.includes(`${table}.${column}`);
}
function exprText(e) {
  if (e === void 0) return "*";
  if (typeof e !== "object") return String(e);
  const [op, args] = Object.entries(e)[0];
  const sym = { add: "+", sub: "-", mul: "*", div: "/" }[op];
  return "(" + args.map(exprText).join(` ${sym} `) + ")";
}
function metricText(o, id) {
  const m = o.metrics[id];
  const parts = [`${m.agg.toUpperCase()}(${exprText(m.expr)})`, `over ${m.base}`];
  if (m.joins?.length) parts.push("via " + m.joins.map((j) => {
    const d = o.joins[j];
    return `${d.from}->${d.to}`;
  }).join(", "));
  if (m.where?.length) parts.push("where " + m.where.map((w) => `${w.dimension} ${w.op === "in" ? "IN" : "="} ${JSON.stringify(w.value)}`).join(" AND "));
  if (m.unit) parts.push(`[${m.unit}]`);
  return parts.join(" ");
}

// src/source.ts
var isBlank = (v) => v === null || v === void 0 || v === "";
var DISTINCT_ROWS = 1e5;
async function distinctOf(source, table, column, limit, maxRead = DISTINCT_ROWS) {
  if (source.distinct) return source.distinct(table, column, limit);
  const rows = await source.fetch(table, { columns: [column], limit: maxRead + 1 });
  if (rows.length > maxRead) throw new Error(`the column holds more than ${maxRead} rows, too many to read for this check`);
  const seen = [...new Set(rows.map((r) => cell(r, column)))];
  return [...seen.filter(isBlank), ...seen.filter((v) => !isBlank(v))].slice(0, limit);
}
var MemorySource = class _MemorySource {
  constructor(data, schema = {}) {
    this.data = data;
    this.schema = schema;
  }
  kind = "memory";
  async tables() {
    return Object.keys(this.data);
  }
  async count(table) {
    const rows = ownEntry(this.data, table);
    if (!rows) throw new Error(`no such table: ${table}`);
    return rows.length;
  }
  async columns(table) {
    const listed = ownEntry(this.schema, table);
    if (listed) return listed;
    const rows = ownEntry(this.data, table);
    if (!rows) throw new Error(`no such table: ${table}`);
    const s = /* @__PURE__ */ new Set();
    for (const r of rows.slice(0, 200)) for (const k of Object.keys(r)) s.add(k);
    return [...s];
  }
  async fetch(table, opts = {}) {
    const rows = ownEntry(this.data, table);
    if (!rows) throw new Error(`no such table: ${table}`);
    let out = applyWhere(rows, opts.where);
    if (opts.limit !== void 0) out = out.slice(0, opts.limit);
    return out.map((r) => project(r, opts.columns));
  }
  /** a copy without some tables (used to exercise the UNANSWERABLE path) */
  without(...tables) {
    const d = { ...this.data };
    for (const t of tables) delete d[t];
    return new _MemorySource(d);
  }
};
var GuardedSource = class {
  constructor(inner, ont) {
    this.inner = inner;
    this.ont = ont;
    this.kind = inner.kind;
    this.allowed = /* @__PURE__ */ new Map();
    for (const e of Object.values(ont.entities)) if (!this.allowed.has(e.table)) this.allowed.set(e.table, /* @__PURE__ */ new Set());
    const add = (ent, col) => {
      this.allowed.get(ont.entities[ent].table)?.add(col);
    };
    for (const e of Object.entries(ont.entities)) for (const pk of e[1].primaryKey.split(",")) add(e[0], pk.trim());
    for (const d of Object.values(ont.dimensions)) add(d.entity, d.column);
    for (const j of Object.values(ont.joins ?? {})) {
      for (const o of j.on) {
        add(j.from, o.left);
        add(j.to, o.right);
      }
      if (j.asof) add(j.to, j.asof.right);
    }
    const refs = (e) => typeof e === "string" ? [e] : e && typeof e === "object" ? Object.values(e)[0].flatMap(refs) : [];
    for (const m of Object.values(ont.metrics)) for (const r of refs(m.expr)) {
      const [en, c] = r.split(".");
      if (en && c && ont.entities[en]) add(en, c);
    }
    for (const j of Object.values(ont.joins ?? {})) if (j.asof?.left) {
      const [en, c] = j.asof.left.split(".");
      if (en && c && ont.entities[en]) add(en, c);
    }
  }
  kind;
  /** every statement, of every call */
  log = [];
  /** what a fetch outside any scope is for */
  purpose = "answer";
  /** 0.2.8: one scope per call (a question, a check of a rewording): requests overlap, so "what did THIS call read" cannot be told from the shared log */
  scopes = new AsyncLocalStorage();
  allowed;
  /** 0.2.8: run `fn` as one call: its statements are also collected in `log`. `check`: they are checks of a rewording, never part of an answer */
  scoped(log, fn, purpose = "answer") {
    return this.scopes.run({ log, purpose }, fn);
  }
  /** 0.2.8: within the current call, the statements `fn` makes are value sampling, not the answer's own (a check stays a check) */
  sampling(fn) {
    const s = this.scopes.getStore();
    return this.scopes.run({ log: s?.log ?? [], purpose: s?.purpose === "check" ? "check" : "values" }, fn);
  }
  /** 0.2.8: the statements of the current call; undefined outside one */
  own() {
    return this.scopes.getStore()?.log;
  }
  note(table, columns, sql, rows, kind) {
    const s = this.scopes.getStore();
    const base = s?.purpose ?? this.purpose;
    const r = { table, columns, sql, rows, purpose: kind && base !== "check" ? kind : base };
    this.log.push(r);
    s?.log.push(r);
  }
  /**
   * 0.2.8: how many rows a table holds, for a check that must not read them. The source's own count where it has one; else one column is read, at most `cap` + 1
   * values of it.
   */
  async rowsUpTo(table, cap) {
    this.check(table);
    const own = await this.inner.count?.(table);
    if (own !== void 0) {
      this.note(table, [], `SELECT COUNT(*) FROM ${quoted(table)}`, 1);
      return own;
    }
    const column = [...this.allowed.get(table)].find((c) => !isExcluded(this.ont, table, c));
    return (await this.fetch(table, { columns: [column], limit: cap + 1 })).length;
  }
  tables() {
    return this.inner.tables().then((t) => t.filter((x) => this.allowed.has(x) && !isExcluded(this.ont, x)));
  }
  async columns(table) {
    this.check(table);
    return (await this.inner.columns(table)).filter((c) => !isExcluded(this.ont, table, c));
  }
  check(table, cols = []) {
    if (!this.allowed.has(table)) throw new Error(`refused: table ${table} is not in the ontology allow-list`);
    if (isExcluded(this.ont, table)) throw new Error(`refused: table ${table} is excluded by governance`);
    for (const c of cols) {
      if (isExcluded(this.ont, table, c)) throw new Error(`refused: column ${table}.${c} is excluded by governance`);
      if (!this.allowed.get(table).has(c)) throw new Error(`refused: column ${table}.${c} is not used by the ontology`);
    }
  }
  /** 0.2.2: the check of what a column holds (governed like every fetch, logged as a `values` statement) */
  async distinct(table, column, limit) {
    this.check(table, [column]);
    const values = await distinctOf(this.inner, table, column, limit, maxRows(this.ont));
    this.note(table, [column], `SELECT DISTINCT ${quoted(column)} FROM ${quoted(table)} LIMIT ${limit}`, values.length, "values");
    return values;
  }
  async columnType(table, column) {
    this.check(table, [column]);
    return this.inner.columnType?.(table, column);
  }
  async fetch(table, opts = {}) {
    if (!opts.columns?.length) throw new Error("refused: fetch must name its columns (no SELECT *)");
    this.check(table, [...opts.columns, ...(opts.where ?? []).map((w) => w.col)]);
    const rows = await this.inner.fetch(table, opts);
    this.note(table, [...opts.columns], renderSelect(table, opts.columns, opts.where, opts.limit), rows.length);
    return rows;
  }
};

// src/language.ts
var tokOffsets = (s) => [...s.matchAll(/[\p{L}\p{M}\p{N}]+(?:\.[0-9]+)?/gu)].map((m) => ({ t: m[0], start: m.index, end: m.index + m[0].length }));
var humanize = (s) => s.replace(/_/g, " ");
var escRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
function findCodes(s) {
  const out = [];
  for (const m of s.matchAll(/(?<![\p{L}\p{N}])[\p{L}\p{N}]+(?:[-_/.][\p{L}\p{N}]+)+(?![\p{L}\p{N}])/gu)) {
    const t = m[0];
    if (!new RegExp("\\p{N}", "u").test(t) || !/[-_/]/.test(t)) continue;
    if (/^\d{4}-\d{2}-\d{2}/.test(t) || /^(?:19|20)\d{2}[-/]\d{1,2}$/.test(t)) continue;
    if (/^(?:\d{4}-q[1-4]|q[1-4][-/]\d{4}|fy[-/]?\d{2,4})$/.test(t)) continue;
    if (/^\d+(?:[./]\d+)?[-/]?(?:in|mm|cm|ft|days?|weeks?|months?|years?|quarters?|st|nd|rd|th|s)$/.test(t)) continue;
    if (/^(?:non|top|bottom)-/.test(t)) continue;
    if (!new RegExp("\\p{L}", "u").test(t) && !t.split(/[-_/.]/).some((x) => x.length >= 3)) continue;
    out.push({ text: t, start: m.index, end: m.index + t.length });
  }
  return out;
}
var codeKey = (s) => tokenize(String(s).toLowerCase()).join(" ");
var CMP = [
  ["between", "between", false],
  ["greater than", "gt", true],
  ["more than", "gt", true],
  ["larger than", "gt", true],
  ["bigger than", "gt", true],
  ["longer than", "gt", true],
  ["thicker than", "gt", true],
  ["exceeding", "gt", true],
  ["over", "gt", true],
  ["above", "gt", true],
  ["at least", "gte", false],
  ["no less than", "gte", false],
  ["not less than", "gte", false],
  ["minimum", "gte", false],
  ["min", "gte", false],
  ["less than", "lt", true],
  ["fewer than", "lt", true],
  ["smaller than", "lt", true],
  ["shorter than", "lt", true],
  ["thinner than", "lt", true],
  ["under", "lt", true],
  ["below", "lt", true],
  ["at most", "lte", false],
  ["no more than", "lte", false],
  ["not more than", "lte", false],
  ["up to", "lte", false],
  ["maximum", "lte", false],
  ["max", "lte", false]
];
var LIMITERS = /* @__PURE__ */ new Set(["only", "just", "solely", "exclusively", "alone", "other", "but", "either", "both", "each", "every"]);
var EXCLUDING = /* @__PURE__ */ new Set(["excluding", "exclude", "except", "without", "other"]);
var NEGATORS = /* @__PURE__ */ new Set(["not", "no", "without", "missing", "lacking", "never", "except", "excluding", "exclude", "non", "nor", "neither", "cannot", "arent", "isnt", "dont", "doesnt", "didnt", "hasnt", "havent", "hadnt", "wasnt", "werent", "wont", "wouldnt", "shouldnt", "couldnt", "cant"]);
var CONTRACTED = /* @__PURE__ */ new Set(["aren", "isn", "don", "doesn", "didn", "hasn", "haven", "hadn", "wasn", "weren", "won", "wouldn", "shouldn", "couldn", "can"]);
function negationsIn(s, toks) {
  const out = /* @__PURE__ */ new Map();
  for (let i = 0; i < toks.length; i++) {
    const a = toks[i];
    const b = toks[i + 1];
    if (NEGATORS.has(a.t)) out.set(i, i);
    else if (CONTRACTED.has(a.t) && b?.t === "t" && /^['’]$/.test(s.slice(a.end, b.start))) {
      out.set(i, i + 1);
      i++;
    } else if (a.t === "other" && b?.t === "than") {
      out.set(i, i + 1);
      i++;
    }
  }
  return out;
}
var skippable = (t) => STOP.has(t) || FILLER.has(t) || ["yet", "single", "one", "also", "even"].includes(t);
var NOT_VALUE = /* @__PURE__ */ new Set(["most", "least", "top", "bottom", "biggest", "largest", "smallest", "highest", "lowest", "else", "common", "main", "best", "worst", "first", "last", "next", "previous", "other", "another", "same", "different", "new", "old", "latest", "oldest", "newest", "each", "every", "which", "what", "who", "whose", "when", "where", "why", "whole", "entire", "only", "exactly", "exact", "some", "many", "more", "less", "fewer", "anyone", "anybody", "someone", "somebody", "nobody", "anything", "nothing", "empty", "blank", "missing", "none", "null", "several", "given", "certain", "particular", "specific", "average", "mean", "total", "number", "count"]);
function dimWords(ont, id) {
  const d = ont.dimensions[id];
  return [...d.synonyms ?? [], ...d.bands ? [] : [d.type === "number" ? humanize(d.column).replace(/ (in|mm|cm|ft)$/, "") : humanize(d.column)]].map((x) => x.toLowerCase());
}
var entityWordsOf = (ont, id) => {
  const e = ont.entities[id];
  return contentTokens([humanize(id), e.table, ...e.synonyms ?? []].join(" ").replace(/_/g, " "));
};
function cuePhrases(ont, linked) {
  const m = /* @__PURE__ */ new Map();
  for (const [id, d] of Object.entries(ont.dimensions)) {
    if (d.type !== "string" || d.bands || !linked(id)) continue;
    for (const w of new Set(dimWords(ont, id))) {
      if (/^(which|what) /.test(w) || w.length < 2) continue;
      const a = m.get(w) ?? [];
      a.push(id);
      m.set(w, a);
    }
  }
  return [...m.entries()].map(([phrase, dims]) => ({ phrase, dims, suffix: !/ (by|with|for|to)$/.test(phrase) })).sort((a, b) => b.phrase.length - a.phrase.length);
}
function groupWords(ont, id) {
  return [.../* @__PURE__ */ new Set([...dimWords(ont, id), ...hasFlagName(ont.dimensions[id]) ? dimWords(ont, id).map((w) => w.replace(/^(is|has|was) /, "").replace(/ flag$/, "").trim()).filter(Boolean) : []])];
}
function complementOf(ont, baseId, id) {
  const b = ont.metrics[baseId];
  const m = ont.metrics[id];
  const key2 = (x) => JSON.stringify(x);
  if (!b || !m || b.agg !== "count" || m.agg !== "count" || b.base !== m.base || key2(b.expr) !== key2(m.expr)) return void 0;
  const joins = b.joins ?? [];
  if (!(m.joins ?? []).every((j) => joins.includes(j))) return void 0;
  const mine = (b.where ?? []).map(key2);
  const extra = (m.where ?? []).filter((w2) => !mine.includes(key2(w2)));
  if (extra.length !== 1) return { extra: extra.length };
  const w = extra[0];
  const d = ont.dimensions[w.dimension];
  if (w.op !== "eq" && w.op !== "in" || w.value === null || w.value === void 0 || !d || d.type === "date") return void 0;
  if (d.entity !== m.base && !joins.some((j) => {
    const x = ont.joins?.[j];
    return x?.to === d.entity && x.cardinality !== "one_to_many";
  })) return void 0;
  return { extra: 1, filter: { dimension: w.dimension, op: "neq", value: w.value } };
}
var dimLabel = (ont, id) => (ont.dimensions[id].synonyms?.[0] ?? humanize(ont.dimensions[id].column)).toLowerCase();
var hasFlagName = (d) => /^(is|has|was|can|needs?|should)_|_flag$/i.test(d.column) || (d.synonyms ?? []).some((x) => / flag$/i.test(x));
var isFlagNamed = (d) => d.type === "number" && hasFlagName(d);
function namePhrases(ont, id) {
  const out = /* @__PURE__ */ new Set();
  for (const w of dimWords(ont, id)) for (const p of [w, w.replace(/^(is|has|was) /, "").replace(/ flag$/, "").trim()]) if (p) out.add(p);
  return [...out].map((p) => tokenize(p).map(stem)).filter((x) => x.length).sort((a, b) => b.length - a.length);
}
var DATE_WORDS = /* @__PURE__ */ new Set(["date", "at", "on", "time", "ts", "timestamp", "day", "ms"]);
var verbRoot = (w) => w.length > 4 ? w.replace(/(?:ing|ed|es|e|s)$/, "") : w;
var dateColumnWords = (column) => column.replace(/([a-z0-9])([A-Z])/g, "$1_$2").toLowerCase().split("_").filter((w) => w.length > 2 && !DATE_WORDS.has(w));

// src/linker.ts
var asTyped = (v) => String(v).toLowerCase().replace(/\s+/g, " ").trim();
var YES_NO = [["0", "1"], ["false", "true"], ["no", "yes"], ["n", "y"], ["f", "t"]];
var word = (v) => String(v).trim().toLowerCase();
var comparing = (v) => v.replace(/[^<>=!≠≤≥]/g, "");
var WHOLE_WORDS = /* @__PURE__ */ new Set(["yes", "no", "true", "false"]);
var DISTINCT_LIMIT = 12;
var Linker = class {
  constructor(ont) {
    this.ont = ont;
    for (const [id, d] of Object.entries(ont.dimensions)) if (d.values) this.idx.set(id, this.seed(id, d.values.canonical ?? {}, d.values.normalize?.strip ?? []));
  }
  idx = /* @__PURE__ */ new Map();
  kinds = /* @__PURE__ */ new Map();
  problems = [];
  /** 0.2.5: word -> the text dimensions WITHOUT a value list whose column holds it (empty = asked, none does) */
  held = /* @__PURE__ */ new Map();
  seed(dim, canon2, strip) {
    const ix = { strip, byKey: /* @__PURE__ */ new Map(), clusters: [], sampled: false };
    for (const [label, aliases] of Object.entries(canon2)) {
      const c = { dimension: dim, label, raws: /* @__PURE__ */ new Set([label, ...aliases]), declared: true };
      ix.clusters.push(c);
      for (const a of [label, ...aliases]) {
        const k = normKey(a, strip);
        if (!k) continue;
        const arr2 = ix.byKey.get(k) ?? [];
        if (!arr2.includes(c)) arr2.push(c);
        ix.byKey.set(k, arr2);
      }
    }
    return ix;
  }
  /** sample distinct values of every dimension marked values.sample (default true when a values block exists and the column is a string) */
  async build(source, only) {
    for (const [id, ix] of this.idx) {
      const d = this.ont.dimensions[id];
      if (ix.sampled || only && !only.includes(id) || d.values?.sample === false) continue;
      try {
        const rows = await source.fetch(this.ont.entities[d.entity].table, { columns: [d.column], limit: maxRows(this.ont) });
        const seen = /* @__PURE__ */ new Set();
        for (const r of rows) {
          const v = cell(r, d.column);
          if (v !== null && v !== void 0 && v !== "") seen.add(String(v));
        }
        for (const raw of seen) {
          const k = normKey(raw, ix.strip);
          const hit = ix.byKey.get(k);
          const alike = hit?.filter((c) => c.raws.has(raw) || [...c.raws].some((r) => comparing(r) === comparing(raw)));
          const bare2 = (x) => asTyped(ix.strip.reduce((t, w) => t.replace(new RegExp(`(?<![\\p{L}\\p{N}])${w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![\\p{L}\\p{N}])`, "giu"), " "), x));
          const same2 = alike?.filter((c) => c.declared || [...c.raws].some((r) => bare2(r) === bare2(raw)));
          if (same2?.length === 1) same2[0].raws.add(raw);
          else if (!hit || !same2.length) {
            const c = { dimension: id, label: raw, raws: /* @__PURE__ */ new Set([raw]) };
            ix.clusters.push(c);
            if (k) ix.byKey.set(k, [...hit ?? [], c]);
          }
        }
        ix.sampled = true;
      } catch (e) {
        this.problems.push(`value sampling skipped for ${id}: ${e.message}`);
      }
    }
  }
  has(dim) {
    return this.idx.has(dim);
  }
  clusters(dim) {
    return this.idx.get(dim)?.clusters ?? [];
  }
  /** clusters whose normalised key equals the normalised mention (may be 2+ = value ambiguity) */
  lookup(dim, mention) {
    const ix = this.idx.get(dim);
    if (!ix) return [];
    const k = normKey(mention, ix.strip);
    return k ? this.exactly(ix.byKey.get(k) ?? [], mention) : [];
  }
  /** 0.2.12: of several values that fold to the same letters and digits, the ONE written as the mention is; where none or several are, all of them (asked back) */
  exactly(found, mention) {
    if (found.length < 2) return found;
    const want = asTyped(mention);
    const own = found.filter((c) => [c.label, ...c.raws].some((r) => asTyped(r) === want));
    return own.length === 1 ? own : found;
  }
  /** Clusters one of whose spellings CONTAINS every word of the mention ("304 tube" -> "304 tube 2.0x0.083", "304 tube 1.5x0.065"). Only used when no spelling equals the mention; empty when it would be too vague (more than 25 clusters). */
  lookupPartial(dim, mention) {
    const ix = this.idx.get(dim);
    if (!ix) return [];
    const want = [...new Set(tokenize(String(mention).toLowerCase()).filter((t) => !ix.strip.includes(t)))];
    if (!want.length) return [];
    if (want.length === 1 && want[0].length < 3 && !/\d/.test(want[0])) return [];
    const out = ix.clusters.filter((c) => [...c.raws, c.label].some((r) => {
      const have = new Set(tokenize(String(r).toLowerCase()));
      return want.every((w) => have.has(w));
    }));
    return out.length > 25 ? [] : out;
  }
  /** clusters with a spelling that is the WHOLE code (the same letter / digit groups in order; separators and case do not matter), never a part of one */
  lookupCode(dim, code) {
    const want = codeKey(code);
    const found = want ? this.clusters(dim).filter((c) => [c.label, ...c.raws].some((r) => codeKey(r) === want)) : [];
    if (!found.length) return found;
    const typed = asTyped(code);
    const own = found.filter((c) => [c.label, ...c.raws].some((r) => asTyped(r) === typed));
    if (own.length === 1) return own;
    const folded = /* @__PURE__ */ new Set([...found, ...found.flatMap((c) => this.idx.get(dim).byKey.get(normKey(c.label, this.idx.get(dim).strip)) ?? [])]);
    return [...folded];
  }
  /** the dimensions without a value list that hold this word; undefined = not asked yet */
  holders(word2) {
    return this.held.get(word2);
  }
  /** ask every such column for the word, as written and capitalised: one short query per column */
  async probe(source, words2, stop) {
    for (const w of words2) {
      if (this.held.has(w)) continue;
      const found = [];
      const spellings = [.../* @__PURE__ */ new Set([w, w.toUpperCase(), w.charAt(0).toUpperCase() + w.slice(1)])];
      for (const [id, d] of Object.entries(this.ont.dimensions)) {
        if (d.type !== "string" || d.bands || this.idx.has(id)) continue;
        if (stop?.()) return;
        try {
          if ((await source.fetch(this.ont.entities[d.entity].table, { columns: [d.column], where: [{ col: d.column, op: "in", value: spellings }], limit: 1 })).length) found.push(id);
        } catch (e) {
          const why = e.message;
          const note = `value check skipped for ${id}: ${why}`;
          if (!why.startsWith("refused:") && !this.problems.includes(note)) this.problems.push(note);
        }
      }
      this.held.set(w, found);
    }
  }
  /** what the column behind a dimension holds, once asked (`classify`) */
  columnKind(dim) {
    return this.kinds.get(dim);
  }
  /** forget what was read about the columns (a refresh; a column that held no value at all is asked again every time) */
  forget(emptyOnly = false) {
    if (!emptyOnly) this.held.clear();
    for (const [id, k] of [...this.kinds]) if (!emptyOnly || k.kind === "unreadable" || k.kind === "other" && !k.hasValues) this.kinds.delete(id);
  }
  /**
   * 0.2.2: decide what a column IS from what the source holds (stored values, declared type), what the file says and, last, its name. From the DATA alone it is yes/no
   * only when both members of one pair are stored, or the single stored value is a whole word (yes, no, true, false) or a 0 / 1 in a boolean or integer column. A
   * lone "F", "Y" or a lone "1" in a text column may be a grade or a code: then the file's declared values or the name decide, else nobody can tell. Where the
   * file, the type or the name promise yes/no and the values are something else, nobody can tell either.
   */
  async classify(source, dims, stop) {
    for (const id of dims) {
      if (stop?.()) return;
      const d = this.ont.dimensions[id];
      if (!d || this.kinds.has(id)) continue;
      try {
        const table = this.ont.entities[d.entity].table;
        const read = await source.distinct(table, d.column, DISTINCT_LIMIT);
        const complete = read.length < DISTINCT_LIMIT;
        const values = read.filter((v) => v !== null && v !== void 0 && v !== "");
        const hasBlank = values.length < read.length;
        const pair = complete && values.length ? YES_NO.find(([no, yes]) => values.every((v) => word(v) === no || word(v) === yes)) : void 0;
        const declared = await source.columnType?.(table, d.column);
        const canon2 = Object.keys(d.values?.canonical ?? {}).map(word);
        const fileSays = canon2.length > 0 && YES_NO.some((p) => canon2.every((v) => p.includes(v)) && (p.every((t) => canon2.includes(t)) || canon2.every((v) => WHOLE_WORDS.has(v))));
        const members = [...new Set(values.map(word))];
        const only = members[0] ?? "";
        const enough = members.length === 2 || WHOLE_WORDS.has(only) || (only === "0" || only === "1") && (declared ? /int|bool/i.test(declared) : typeof values[0] !== "string");
        if (pair && (enough || fileSays || hasFlagName(d))) {
          const [no, yes] = pair;
          const stored = (t) => values.filter((v) => word(v) === t);
          const sample = values[0];
          const spell = (t) => typeof sample === "number" ? Number(t) : typeof sample === "boolean" ? t === "true" : t;
          this.kinds.set(id, { kind: "yesno", yes: stored(yes).length ? stored(yes) : [spell(yes)], no: stored(no).length ? stored(no) : [spell(no)], noStored: stored(no).length > 0, hasBlank });
          continue;
        }
        const doubt = pair ? String(values[0]) : void 0;
        const expected = doubt !== void 0 ? void 0 : fileSays ? "declared by its values to be" : /^bool/i.test(declared ?? "") ? "typed as" : isFlagNamed(d) ? "named like" : void 0;
        const hasZero = values.some((v) => v === 0) || !complete && d.type === "number" && (await source.fetch(table, { columns: [d.column], where: [{ col: d.column, op: "eq", value: 0 }], limit: 1 })).length > 0;
        const mixed = d.type !== "date" && values.some((v) => ["true", "false", "yes", "no"].includes(word(v)));
        const negative = d.type === "number" && (values.some((v) => Number(v) < 0) || !complete && (await source.fetch(table, { columns: [d.column], where: [{ col: d.column, op: "lt", value: 0 }], limit: 1 })).length > 0);
        this.kinds.set(id, { kind: "other", ...expected ? { expected } : {}, ...doubt !== void 0 ? { doubt } : {}, hasBlank, hasZero, mixed, ...negative ? { negative } : {}, hasValues: values.length > 0 });
      } catch (e) {
        this.kinds.set(id, { kind: "unreadable", why: e.message });
      }
    }
  }
  byLabel(dim, label) {
    return this.idx.get(dim)?.clusters.find((c) => c.label === label) ?? this.lookup(dim, label)[0];
  }
  /** every raw spelling that belongs to a label (for the pushed-down IN list) */
  rawsFor(dim, label) {
    if (this.ont.dimensions[dim]?.values?.sample === false) return [label];
    const c = this.byLabel(dim, label);
    return c ? [...c.raws] : [label];
  }
  /** canonical label of a stored raw value (grouping) */
  canonical(dim, raw) {
    const ix = this.idx.get(dim);
    if (!ix || raw === null || raw === void 0) return String(raw);
    const hit = ix.byKey.get(normKey(String(raw), ix.strip));
    return hit?.length === 1 ? hit[0].label : hit?.find((c) => c.raws.has(String(raw)))?.label ?? String(raw);
  }
  /** normaliser used by joins that compare keys across tables with different spellings */
  normalizer(dim) {
    return (v) => this.canonical(dim, v);
  }
};

// src/graph.ts
function joinPath(ont, metricId, extra = []) {
  const m = ont.metrics[metricId];
  const all = ont.joins ?? {};
  const joined = /* @__PURE__ */ new Set([m.base]);
  const order = [];
  for (const jn of m.joins ?? []) {
    const j = all[jn];
    joined.add(j.from);
    joined.add(j.to);
    order.push(jn);
  }
  const unreachable = [];
  for (const target of extra) {
    if (joined.has(target)) continue;
    const parent = /* @__PURE__ */ new Map();
    const seen = new Set(joined);
    const queue = [...joined];
    let found = false;
    while (queue.length && !found) {
      const cur = queue.shift();
      for (const [jn, j] of Object.entries(all)) {
        if (j.from !== cur || seen.has(j.to)) continue;
        seen.add(j.to);
        parent.set(j.to, jn);
        queue.push(j.to);
        if (j.to === target) {
          found = true;
          break;
        }
      }
    }
    if (!found) {
      unreachable.push(target);
      continue;
    }
    const chain = [];
    let at = target;
    while (!joined.has(at)) {
      const jn = parent.get(at);
      chain.unshift(jn);
      at = all[jn].from;
    }
    for (const jn of chain) {
      if (!order.includes(jn)) order.push(jn);
      joined.add(all[jn].to);
    }
  }
  return { joins: order, unreachable };
}
var ownJoins = (ont, metricId) => joinPath(ont, metricId, (ont.metrics[metricId].where ?? []).map((w) => ont.dimensions[w.dimension].entity)).joins;
function reachableEntities(ont, metricId, o = {}) {
  const m = ont.metrics[metricId];
  const out = /* @__PURE__ */ new Set([m.base]);
  for (const jn of m.joins ?? []) {
    out.add(ont.joins[jn].from);
    out.add(ont.joins[jn].to);
  }
  const usable = Object.values(ont.joins ?? {}).filter((j) => !(o.reviewedOnly && j.unreviewed));
  let grew = true;
  while (grew) {
    grew = false;
    for (const j of usable) if (out.has(j.from) && !out.has(j.to)) {
      out.add(j.to);
      grew = true;
    }
  }
  return out;
}
var reachableDimensions = (ont, metricId, o = {}) => {
  const r = reachableEntities(ont, metricId, o);
  return Object.entries(ont.dimensions).filter(([, d]) => r.has(d.entity)).map(([id]) => id);
};

// src/time.ts
var MONTHS = ["january", "february", "march", "april", "may", "june", "july", "august", "september", "october", "november", "december"];
var NUM_WORDS = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12 };
var MONTH_RE = `(${[...MONTHS, "sept", ...MONTHS.map((m) => m.slice(0, 3))].join("|")})(?![\\p{L}\\p{M}\\p{N}])(?<!\\bmay(?=\\s+(?:be|have|need)\\b))(?:\\.(?![\\p{L}\\p{N}]))?`;
function quarterStart(now, kind, fyStart, offset) {
  const base = kind === "fiscal" ? fyStart - 1 : 0;
  const m0 = now.getUTCMonth();
  const since = (m0 - base + 12) % 12;
  const qStartM = m0 - since % 3;
  const d = new Date(Date.UTC(now.getUTCFullYear(), qStartM + 3 * offset, 1));
  return { y: d.getUTCFullYear(), m: d.getUTCMonth() };
}
var monthName = (y, m) => `${MONTHS[m].slice(0, 3)} ${y}`;
function quarterRange(now, kind, fyStart, offset) {
  const { y, m } = quarterStart(now, kind, fyStart, offset);
  const from = ymd(y, m, 1);
  const to = ymd(y, m + 3, 0);
  const extra = kind === "fiscal" ? ` (fiscal year starts month ${fyStart})` : "";
  return { from, to, kind: `${kind}_quarter`, label: `${kind} quarter ${monthName(y, m)} - ${monthName(new Date(Date.UTC(y, m + 2, 1)).getUTCFullYear(), (m + 2) % 12)}${extra}` };
}
var monthRange = (now, offset) => {
  const d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + offset, 1));
  const y = d.getUTCFullYear(), m = d.getUTCMonth();
  return { from: ymd(y, m, 1), to: ymd(y, m + 1, 0), kind: "calendar_month", label: `month ${monthName(y, m)}` };
};
function yearRange(now, kind, fyStart, offset) {
  const startM = kind === "fiscal" ? fyStart - 1 : 0;
  let y = now.getUTCFullYear();
  if (now.getUTCMonth() < startM) y -= 1;
  y += offset;
  return { from: ymd(y, startM, 1), to: ymd(y + 1, startM, 0), kind: `${kind}_year`, label: `${kind} year starting ${monthName(y, startM)}` };
}
function weekRange(now, offset) {
  const dow = (now.getUTCDay() + 6) % 7;
  const mon = addDaysIso(isoDate(now), -dow + 7 * offset);
  return { from: mon, to: addDaysIso(mon, 6), kind: "calendar_week", label: `week of ${mon} (Mon-Sun)` };
}
function unitsBefore(day, unit, n) {
  const [y, m, d] = day.split("-").map(Number);
  if (unit === "week") {
    const back = addDaysIsoSafe(day, -7 * n);
    return back < EARLIEST ? EARLIEST : back;
  }
  const months = y * 12 + (m - 1) - n * (unit === "month" ? 1 : unit === "quarter" ? 3 : 12);
  const year = Math.floor(months / 12);
  const month = months - year * 12;
  if (year < 100) return EARLIEST;
  return ymd(year, month, Math.min(d, Number(ymd(year, month + 1, 0).slice(8))));
}
var EARLIEST = "0100-01-01";
var addDaysIsoSafe = (day, n) => Math.abs(n) > 7e5 ? EARLIEST : addDaysIso(day, n);
var periodWords = (kind) => kind.startsWith("rolling_") ? "today included" : kind === "previous_days" ? "today not included" : kind.endsWith("_ytd") ? `${kind.slice(0, -4)} year to date` : kind.replace(/_/g, " ");
function readable(rel) {
  const [, , dir, count, , unit] = rel;
  if (dir === "this" || dir === "current") return true;
  if (count !== void 0) {
    const n = NUM_WORDS[count] ?? Number(count);
    return n >= 1 && n <= 1e5;
  }
  return !(unit === "day" && (dir === "last" || dir === "past"));
}
function parseTime(q2, cfg, now) {
  const fyStart = cfg?.fiscalYearStartMonth ?? 1;
  const today = isoDate(now);
  const qual = (a, b) => (a ?? b) === "fiscal" ? "fiscal" : (a ?? b) === "calendar" ? "calendar" : cfg?.defaultQuarter ?? "calendar";
  let m;
  if (m = /\bbetween\s+(\d{4}-\d{2}-\d{2})\s+and\s+(\d{4}-\d{2}-\d{2})\b/.exec(q2)) return { matched: m[0], range: { from: m[1], to: m[2], kind: "date_range", label: `${m[1]} to ${m[2]} (inclusive)` } };
  if (m = /\bsince\s+(\d{4}-\d{2}-\d{2})\b/.exec(q2)) return { matched: m[0], range: { from: m[1], to: today, kind: "date_range", label: `${m[1]} to ${today}` } };
  if (m = /\b(?:on\s+)?(\d{4}-\d{2}-\d{2})\b/.exec(q2)) return { matched: m[0], range: { from: m[1], to: m[1], kind: "date_range", label: m[1] } };
  if (m = /\b(?:(fiscal|calendar)\s+)?(?:(\d{4})\s*[- ]?\s*q([1-4])|q([1-4])(?:\s*(?:of\s+)?(\d{4}))?)\b/.exec(q2)) {
    const kind = qual(m[1]);
    const qn = Number(m[3] ?? m[4]);
    let year = m[2] ?? m[5] ? Number(m[2] ?? m[5]) : void 0;
    const base = kind === "fiscal" ? fyStart - 1 : 0;
    const startOf = (y) => {
      const d = new Date(Date.UTC(y, base + (qn - 1) * 3, 1));
      return { y: d.getUTCFullYear(), m: d.getUTCMonth() };
    };
    if (year === void 0) {
      year = now.getUTCFullYear();
      if (new Date(Date.UTC(startOf(year).y, startOf(year).m, 1)) > now) year -= 1;
    }
    const s = startOf(year);
    return { matched: m[0], range: { from: ymd(s.y, s.m, 1), to: ymd(s.y, s.m + 3, 0), kind: `${kind}_quarter`, label: `${kind} Q${qn} ${year}${kind === "fiscal" ? ` (fiscal year starts month ${fyStart}; year = start year)` : ""}` } };
  }
  if (/\b(?:year to date|ytd)\b/.test(q2)) {
    const k = qual(/\bfiscal\b/.test(q2) ? "fiscal" : void 0);
    const y = yearRange(now, k, fyStart, 0);
    const mm = /\b(?:year to date|ytd)\b/.exec(q2)[0];
    return { matched: mm, range: { ...y, to: today, kind: `${k}_ytd`, label: `${k} year to date (${y.from} to ${today})` } };
  }
  const rel = /\b(?:(fiscal|calendar)\s+)?(last|past|previous|prior|this|current)\s+(?:(\d+|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve)\s+)?(?:(fiscal|calendar)\s+)?(quarter|month|year|week|day)s?\b/.exec(q2);
  if (rel && readable(rel)) {
    const dir = rel[2];
    const n = rel[3] ? NUM_WORDS[rel[3]] ?? Number(rel[3]) : 1;
    const unit = rel[5];
    const k = qual(rel[1], rel[4]);
    const cur = dir === "this" || dir === "current";
    const off = cur ? 0 : -1;
    let range;
    if ((dir === "last" || dir === "past") && rel[3] && unit !== "day" && !rel[1] && !rel[4]) {
      const from = unitsBefore(today, unit, n);
      return { matched: rel[0], range: { from, to: today, kind: `rolling_${unit}s`, label: `last ${n} ${unit}${n === 1 ? "" : "s"} (${from} to ${today}, today included)` } };
    }
    if (unit === "quarter") range = n === 1 || cur ? quarterRange(now, k, fyStart, off) : (() => {
      const a = quarterRange(now, k, fyStart, -n);
      const b = quarterRange(now, k, fyStart, -1);
      return { from: a.from, to: b.to, kind: `${k}_quarters`, label: `last ${n} ${k} quarters (${a.from} to ${b.to})` };
    })();
    else if (unit === "month") range = n === 1 || cur ? monthRange(now, off) : (() => {
      const a = monthRange(now, -n);
      const b = monthRange(now, -1);
      return { from: a.from, to: b.to, kind: "calendar_months", label: `last ${n} months (${a.from} to ${b.to})` };
    })();
    else if (unit === "year") range = n === 1 || cur ? yearRange(now, k, fyStart, off) : (() => {
      const a = yearRange(now, k, fyStart, -n);
      const b = yearRange(now, k, fyStart, -1);
      return { from: a.from, to: b.to, kind: `${k}_years`, label: `last ${n} ${k} years (${a.from} to ${b.to})` };
    })();
    else if (unit === "week") range = n === 1 || cur ? weekRange(now, off) : (() => {
      const a = weekRange(now, -n);
      const b = weekRange(now, -1);
      return { from: a.from, to: b.to, kind: "calendar_weeks", label: `last ${n} weeks (${a.from} to ${b.to})` };
    })();
    else if (cur) range = { from: today, to: today, kind: "day", label: today };
    else if (dir === "previous" || dir === "prior") {
      const from = addDaysIso(today, -n);
      const to = addDaysIso(today, -1);
      range = n === 1 ? { from, to, kind: "day", label: from } : { from, to, kind: "previous_days", label: `previous ${n} days (${from} to ${to}, today not included)` };
    } else {
      const from = addDaysIso(today, 1 - n);
      range = { from, to: today, kind: "rolling_days", label: `last ${n} day${n === 1 ? "" : "s"} (${from} to ${today}, today included)` };
    }
    return { matched: rel[0], range };
  }
  if (m = /\byesterday\b/.exec(q2)) {
    const y = addDaysIso(today, -1);
    return { matched: m[0], range: { from: y, to: y, kind: "day", label: y } };
  }
  if (m = /\btoday\b/.exec(q2)) return { matched: m[0], range: { from: today, to: today, kind: "day", label: today } };
  if (m = new RegExp(`\\b(?:in|during|for|of)\\s+${MONTH_RE}(?:\\s+(\\d{4})(?![\\p{L}\\p{N}]))?`, "u").exec(q2)) {
    const mi = MONTHS.findIndex((x) => x.startsWith(m[1].slice(0, 3)));
    let y = m[2] ? Number(m[2]) : now.getUTCFullYear();
    if (!m[2] && new Date(Date.UTC(y, mi, 1)) > now) y -= 1;
    return { matched: m[0], range: { from: ymd(y, mi, 1), to: ymd(y, mi + 1, 0), kind: "calendar_month", label: `month ${monthName(y, mi)}` } };
  }
  if (m = /\b(?:in|during|for)\s+((?:19|20)\d{2})\b/.exec(q2)) {
    const y = Number(m[1]);
    return { matched: m[0], range: { from: ymd(y, 0, 1), to: ymd(y, 12, 0), kind: "calendar_year", label: `calendar year ${y}` } };
  }
  return void 0;
}
function isZone(z) {
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: z });
    return true;
  } catch {
    return false;
  }
}
function defaultZone(env = process.env) {
  const tz = env["TZ"];
  return tz && isZone(tz) ? tz : Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
}
var isUtc = (z) => /^(etc\/)?(utc|uct|gmt|universal|zulu)$/i.test(z);
var formats = /* @__PURE__ */ new Map();
function wallClock(at, zone) {
  if (isUtc(zone)) return at;
  let f = formats.get(zone);
  if (!f) formats.set(zone, f = new Intl.DateTimeFormat("en-US", { timeZone: zone, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit" }));
  const p = Object.fromEntries(f.formatToParts(at).map((x) => [x.type, x.value]));
  return new Date(Date.UTC(Number(p["year"]), Number(p["month"]) - 1, Number(p["day"]), Number(p["hour"]), Number(p["minute"]), Number(p["second"])));
}
function storedDay(v, zone, epoch) {
  if (!epoch) return typeof v === "number" ? void 0 : localDay(v, zone);
  return typeof v === "number" || typeof v === "bigint" || typeof v === "string" && /^-?\d+$/.test(v) ? localDay(Number(v), zone) : void 0;
}
function localDay(v, zone) {
  if (v === null || v === void 0 || v === "") return void 0;
  if (typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v)) return isDay(v) ? v : void 0;
  const ms = typeof v === "number" ? v : v instanceof Date ? v.getTime() : instantOf(String(v));
  return Math.abs(ms) <= 864e13 ? isoDate(wallClock(new Date(ms), zone)) : void 0;
}
function instantOf(v) {
  const iso2 = /^(\d{4}-\d{2}-\d{2})[T ](\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?)\s*(?:z|utc|gmt|([+-]\d{2})(?::?(\d{2}))?)?$/i.exec(v.trim());
  return iso2 && isDay(iso2[1]) ? Date.parse(`${iso2[1]}T${iso2[2]}${iso2[3] ? `${iso2[3]}:${iso2[4] ?? "00"}` : "Z"}`) : NaN;
}
function isDay(v) {
  if (typeof v !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(v)) return false;
  const t = Date.parse(`${v}T00:00:00Z`);
  return !Number.isNaN(t) && isoDate(new Date(t)) === v;
}
var exclusiveEnd = (r) => addDaysIso(r.to, 1);

// src/operators.ts
var PAIRS = ["at least", "at most", "more than", "less than", "fewer than", "other than", "as of", "this day", "this week", "this month", "this quarter", "this year", "next day", "next week", "next month", "next quarter", "next year"];
var OPERATOR_WORDS = /* @__PURE__ */ new Set([
  "or",
  "either",
  "neither",
  "nor",
  "both",
  "and",
  "except",
  "excluding",
  "only",
  "just",
  "within",
  "during",
  "over",
  "under",
  "above",
  "below",
  "between",
  "top",
  "bottom",
  "first",
  "last",
  "latest",
  "newest",
  "oldest",
  "each",
  "every",
  "per",
  "by",
  "average",
  "mean",
  "median",
  "total",
  "sum",
  "percent",
  "percentage",
  "share",
  "ratio",
  "versus",
  "vs",
  "compared",
  "since",
  "until",
  "till",
  "before",
  "after",
  "today",
  "yesterday",
  "tomorrow"
]);
function operatorsIn(toks) {
  const out = [];
  for (let i = 0; i < toks.length; i++) {
    const a = toks[i];
    const b = toks[i + 1];
    const pair = b ? `${a.t} ${b.t}` : "";
    if (b && PAIRS.includes(pair)) {
      out.push({ word: pair, start: a.start, end: b.end, tokens: [a, b] });
      i++;
      continue;
    }
    if (OPERATOR_WORDS.has(a.t)) out.push({ word: a.t, start: a.start, end: a.end, tokens: [a] });
  }
  return out;
}

// src/nearest.ts
function nearest(ont, linker, words2, base) {
  const phrases = [];
  for (const [id, m] of Object.entries(ont.metrics)) for (const p of [...m.synonyms, humanize(id)]) phrases.push({ what: `metric "${m.synonyms[0] ?? humanize(id)}"`, text: p });
  for (const id of Object.keys(ont.dimensions)) {
    for (const p of dimWords(ont, id)) phrases.push({ what: `dimension "${dimLabel(ont, id)}"`, text: p });
    if (linker.has(id)) for (const c of linker.clusters(id).slice(0, 200)) phrases.push({ what: `${dimLabel(ont, id)} "${c.label}"`, text: c.label });
  }
  const close = /* @__PURE__ */ new Set();
  for (const w of words2) {
    if (w.length < 4 || /\d/.test(w)) continue;
    const root = stem(w.toLowerCase());
    for (const p of phrases) if (tokenize(p.text.toLowerCase()).some((t) => !STOP.has(t) && t.length >= 4 && (stem(t) === root || t[0] === root[0] && editDistance(stem(t), root) <= (root.length >= 8 ? 2 : 1)))) {
      close.add(p.what);
      if (close.size >= 6) break;
    }
    if (close.size >= 6) break;
  }
  if (close.size) return [`Closest definitions: ${[...close].join(", ")}.`];
  const dims = [...new Set(Object.entries(ont.dimensions).filter(([, d]) => d.entity === base).map(([id]) => dimLabel(ont, id)))];
  return dims.length ? [`Definitions on ${humanize(base)}: ${dims.slice(0, 12).join(", ")}${dims.length > 12 ? ", \u2026" : ""}.`] : [];
}

// src/grammar.ts
var set = (words2) => new Set(words2.split(" "));
var CLASSES = {
  art: set("a an the"),
  det: set("those these this all any its their our my"),
  struct: set("of in on at for to and or with by per from than what which how much many that as"),
  copula: set("is are was were be am"),
  aux: set("do does did have has had can could would will been being"),
  pron: set("it we you i they them us me there"),
  participle: set("done made got"),
  verb: set("get find need want know let exist exists make makes making show give tell list"),
  adverb: set("now currently ever so far also altogether"),
  polite: set("please hello hi thanks thank"),
  operator: set("total sum")
};
var classOf = (w) => Object.keys(CLASSES).find((c) => CLASSES[c].has(w)) ?? "adverb";
var PREP = set("in on at for from by with of to");
var BREAK = set("and or in on at for by from with of than per that which who where please during since between before after until excluding except without");
var COPULAS = set("is are was were");
var PEOPLE = set("we you they i");
var REQUEST = set("show give tell let get find list");
var CHAIN = set("do does did have has had was were been be being am is are got we you they i it there now currently ever so far also not yet");
var AUXILIARY = set("do does did have has had was were been be being am got");
function readGrammar(c) {
  const { s, toks } = c;
  const out = { content: /* @__PURE__ */ new Set(), both: /* @__PURE__ */ new Set(), grammar: /* @__PURE__ */ new Set(), said: [], probe: [] };
  const word2 = (k) => toks[k]?.t ?? "";
  const candidate = (k) => {
    const t = toks[k];
    return !!t && (STOP.has(t.t) || FILLER.has(t.t) || LIMITERS.has(t.t) && !(t.t === "other" && toks[k + 1]?.t === "than") && c.isValue(t.t));
  };
  const match = (phrase) => {
    const words2 = phrase.toLowerCase().match(/[\p{L}\p{M}\p{N}]+/gu) ?? [];
    const found = [];
    if (words2.length) {
      for (let k = 0; k + words2.length <= toks.length; k++) if (words2.every((w, i) => word2(k + i) === w)) found.push([k, k + words2.length - 1]);
    }
    return found;
  };
  const owned = /* @__PURE__ */ new Set();
  for (const p of c.phrases) for (const [a, b] of match(p)) if (b > a) for (let k = a; k <= b; k++) owned.add(k);
  const cueSpans = c.cues.flatMap(match).filter(([a]) => !["by", "per", "each", "every"].includes(word2(a - 1)));
  const toNoun = (k) => {
    for (let j = k; j < k + 3 && j < toks.length; j++) {
      if (c.noun(j)) return true;
      if (candidate(j) || NEGATORS.has(word2(j)) && !c.code(toks[j])) return false;
    }
    return false;
  };
  const relative = (k) => {
    let j = k - 1;
    while (j >= 0 && CHAIN.has(word2(j))) j--;
    return ["that", "which", "who"].includes(word2(j));
  };
  const mainParticiple = (k) => {
    let aux = false;
    for (let j = k - 1; j >= 0 && !c.noun(j) && (CHAIN.has(word2(j)) || !candidate(j)); j--) {
      if (["that", "which", "who", "not"].includes(word2(j)) || !aux && (word2(j) === "is" || word2(j) === "are")) return false;
      if (AUXILIARY.has(word2(j))) aux = true;
    }
    return aux && !relative(k);
  };
  const bySomeone = (k) => {
    let j = k - 1;
    while (j >= 0 && (CHAIN.has(word2(j)) || CLASSES.adverb.has(word2(j)))) {
      if (PEOPLE.has(word2(j))) return true;
      j--;
    }
    return false;
  };
  const asked = (k) => toks.slice(0, k).some((x) => REQUEST.has(x.t));
  for (const [k, t] of toks.entries()) {
    if (c.fixed(t)) {
      out.content.add(t.start);
      continue;
    }
    if (!candidate(k) || !c.free(t)) continue;
    if (c.code(t)) {
      out.content.add(t.start);
      continue;
    }
    const w = t.t;
    const cls = classOf(w);
    const prev = word2(k - 1);
    const next = toks[k + 1];
    const grammar2 = () => {
      out.grammar.add(t.start);
    };
    if (owned.has(k) || c.noun(k) || c.naming(k)) {
      grammar2();
      continue;
    }
    const end = !next;
    const punct = !!next && /[,.;:?!()]/.test(s.slice(t.end, next.start));
    const final = end || punct || BREAK.has(next.t) || next.start === c.timeStart;
    const directAfterOpener = prev === "many" && word2(k - 2) === "how" || prev === "of" && (word2(k - 2) === "number" || word2(k - 2) === "count");
    const inSlot = (() => {
      let j = k - 1;
      while (j >= 0 && candidate(j) && word2(j) !== "many" && word2(j) !== "of") j--;
      return word2(j) === "many" && word2(j - 1) === "how" || word2(j) === "of" && ["number", "count", "many"].includes(word2(j - 1));
    })();
    const conjunction = w === "and" || w === "or";
    const note = () => {
      grammar2();
      if (cls === "participle" || end || inSlot && !["how", "many", "much"].includes(w) || w === "there" && relative(k)) out.said.push(w);
    };
    const cue = cueSpans.find(([, b]) => b === k - 1 || b === k - 2 && (prev === "is" || prev === "being"));
    let lead = cue ? cue[0] - 1 : -1;
    while (["a", "an", "the"].includes(word2(lead))) lead--;
    const introduced = !!cue && ["with", "of", "in", "for", "whose", "having", "without", "no", "not", "missing", "lacking"].includes(word2(lead));
    const afterPeople = (cls === "aux" || cls === "verb" || cls === "participle") && PEOPLE.has(prev) && ["do", "does", "did", "can", "could", "would", "will"].includes(word2(k - 2)) && !relative(k);
    const existential = w === "there" && (COPULAS.has(prev) && !relative(k) || COPULAS.has(word2(k + 1)));
    const summing = (w === "total" || w === "all") && prev === "in" && (end || punct);
    const frame = (PEOPLE.has(w) || w === "it" && !c.isValue(w)) && ["do", "does", "did", "can", "could", "would", "will", "have", "has"].includes(prev) && !!next || PEOPLE.has(w) && !introduced && ["have", "has", "had", "do", "did", "need", "want", "are", "were", "can", "could", "would", "will", "got", "get", "know"].includes(word2(k + 1)) || cls === "aux" && PEOPLE.has(word2(k + 1)) || (w === "me" || w === "us" && !(next && c.noun(k + 1))) && REQUEST.has(prev) || w === "how" && (word2(k + 1) === "many" || word2(k + 1) === "much") || (w === "many" || w === "much") && prev === "how" || w === "of" && (prev === "number" || prev === "count") && !!next || REQUEST.has(w) && (k === 0 || prev === "please" || prev === "you") && !!next || w === "please" && (k === 0 || REQUEST.has(word2(k + 1))) || (w === "hello" || w === "hi") && k === 0 && !!next && !c.noun(k + 1) || afterPeople && (cls === "aux" || REQUEST.has(w) && ["can", "could", "would", "will"].includes(word2(k - 2)));
    const soft = afterPeople || existential || summing;
    const value = c.isValue(w);
    if (frame || soft && !value) {
      note();
      if (value) out.said.push(w);
      continue;
    }
    if (soft && (!existential || end || punct)) {
      out.content.add(t.start);
      out.both.add(t.start);
      continue;
    }
    if (existential) {
      note();
      out.said.push(w);
      continue;
    }
    const structural = cls === "art" || cls === "struct" || cls === "copula" || cls === "aux";
    const afterCue = !!cue && (conjunction ? end || punct : ["participle", "verb", "det", "operator"].includes(cls) || introduced);
    let n = k - 1;
    while (["been", "being", "be", "yet", "even", "ever"].includes(word2(n))) n--;
    const negated = NEGATORS.has(word2(n));
    const describes = !["aux", "copula", "art", "det", "struct", "pron"].includes(cls);
    if (value && negated && PREP.has(w) && !!next && c.code(next)) {
      grammar2();
      continue;
    }
    if (value) {
      if (LIMITERS.has(w) || (w === "all" || w === "any") && !!next && !c.noun(k + 1) && c.isValue(next.t)) {
        out.content.add(t.start);
        if (!cue) out.both.add(t.start);
        continue;
      }
      const beforeNoun = !!next && c.noun(k + 1) && (cls === "struct" ? k === 0 || REQUEST.has(prev) || ["me", "the", "all", "our", "their", "my", "these", "those"].includes(prev) : cls === "art" && w !== "the" && (next.t.endsWith("s") || ["the", "all", "our", "their", "my", "these", "those"].includes(prev)));
      const afterPrep = PREP.has(prev) && !(k > 0 && c.code(toks[k - 1]));
      const content = !structural || beforeNoun || directAfterOpener && toNoun(k + 1) || prev === "of" && cls !== "art" && !!next && c.noun(k + 1) || afterCue && (final || toNoun(k + 1)) || negated && final || (conjunction ? end || punct || afterPrep || COPULAS.has(prev) : final && (end || punct || afterPrep || COPULAS.has(prev) || !candidate(k + 1) || !c.isValue(next.t)));
      if (!content) {
        note();
        continue;
      }
      out.content.add(t.start);
      const proven = !!cue && (introduced || !["adverb", "aux", "pron"].includes(cls)) || (COPULAS.has(word2(n)) || word2(k - 1) === "be" || word2(k - 1) === "been" || negated) && final;
      const adjective = !!next && toNoun(k + 1) && (directAfterOpener || inSlot || (cls === "participle" || cls === "adverb") && (prev === "of" || prev === "the" || k === 0));
      if (structural || proven || adjective && cls !== "operator") continue;
      const grammatical = cls === "participle" ? bySomeone(k) || w === "got" && /ed$/.test(next?.t ?? "") : cls === "verb" ? bySomeone(k) || PEOPLE.has(prev) || prev === "me" || prev === "us" || prev === "to" || prev === "please" || CLASSES.aux.has(prev) || (w === "exist" || w === "exists") && c.noun(k - 1) : cls === "pron" ? prev === "of" && !(next && c.noun(k + 1)) || (prev === "for" || prev === "to") && (w === "me" || w === "us") && asked(k) : cls === "polite" ? k === 0 || end : true;
      if (grammatical) out.both.add(t.start);
      continue;
    }
    const predicate = (prev === "is" || prev === "are" || ["was", "were", "been", "got", "get", "being"].includes(prev) && relative(k)) && w !== "there";
    const idiomEnd = prev === "in" && (w === "total" || w === "all") || (prev === "for" || prev === "to") && (w === "me" || w === "us");
    const modifies = predicate && !end && PREP.has(next.t) && (cls === "adverb" || w === "all");
    const slot = cls !== "operator" && directAfterOpener && !!next && c.noun(k + 1) && !((cls === "art" || cls === "det") && prev === "of") || afterCue && (final || toNoun(k + 1)) || negated && (final || describes && toNoun(k + 1)) || predicate && final && !modifies || final && PREP.has(prev) && !idiomEnd && !modifies || cls === "participle" && !mainParticiple(k) && toNoun(k + 1) || cls === "adverb" && !!next && c.noun(k + 1) && inSlot;
    if (slot && !(negated && (w === "those" || w === "these") && !!next && (PREP.has(next.t) || ["that", "which", "who"].includes(next.t)))) {
      out.content.add(t.start);
      continue;
    }
    let ok;
    switch (cls) {
      // "the orders we got", "got approved": the sentence's own verb
      case "participle":
        ok = (end || punct || next.start === c.timeStart) && PEOPLE.has(prev) || w === "got" && /ed$/.test(next?.t ?? "") || mainParticiple(k) && (end || punct || next.t !== "and" && next.t !== "or" && BREAK.has(next.t) || next.start === c.timeStart || CLASSES.adverb.has(next.t) || ["yet", "today", "yesterday"].includes(next.t) || w === "got" && ["any", "a", "an", "the", "all"].includes(next.t));
        break;
      case "verb":
        ok = w === "exist" || w === "exists" ? c.noun(k - 1) || ["that", "there", "which", "currently", "still", "ever"].includes(prev) : PEOPLE.has(prev) || prev === "me" || prev === "us" || CLASSES.aux.has(prev) || prev === "to" || prev === "please" || k === 0 || w.startsWith("mak") && word2(k + 1) === "up";
        break;
      case "art":
      case "det":
      case "struct":
      case "copula":
        ok = !(end && ["was", "were", "been", "got"].includes(prev));
        break;
      case "polite":
        ok = k === 0 || end || REQUEST.has(word2(k + 1)) || word2(k + 1) === "you" || REQUEST.has(prev) || prev === "thank";
        break;
      default:
        ok = true;
    }
    if (!ok) {
      out.content.add(t.start);
      continue;
    }
    if (!structural && cls !== "pron" && c.isName(w)) {
      out.content.add(t.start);
      continue;
    }
    note();
    if (modifies) out.said.push(w);
    if (cls === "participle" || cls === "verb" || cls === "adverb" || cls === "polite" || cls === "pron" && w !== "there" || end && w !== "there") out.probe.push(w);
  }
  out.said = [...new Set(out.said)];
  out.probe = [...new Set(out.probe)];
  return out;
}

// src/symbols.ts
var SYMBOL = /[^\p{L}\p{M}\p{N}\s]/gu;
var HAS_SYMBOL = /[^\p{L}\p{M}\p{N}\s]/u;
var HAS_WORD = /[\p{L}\p{N}]/u;
var ASKS = "how|what|which|who|whom|whose|when|where|why|show|list|give|tell|count|number|total|please|could|would|do|does|is|are";
var QUOTE = `["'\u201C\u2018\xAB\u201E\`]?`;
var symbolSentence = (symbol) => `the symbol "${symbol}" is not read: say it in words, for example "not open"`;
var GROUPING = "brackets that group conditions are not read: ask it as separate questions, or say it without brackets";
function connectives(q2, benign, greeting) {
  const joins = [];
  const nots = [];
  for (const m of q2.matchAll(/(?<![\p{L}\p{N}])(?:and|or|nor|but)(?![\p{L}\p{N}])/giu)) joins.push(m.index);
  for (const m of q2.matchAll(/[&+]/g)) joins.push(m.index);
  for (const m of q2.matchAll(/,/g)) {
    const i = m.index;
    if (i >= greeting && !(/\d$/.test(q2.slice(0, i)) && /^\d{3}(?!\d)/.test(q2.slice(i + 1))) && !/^\s*(?:(?:please|thanks|thank you)(?![\p{L}\p{N}]))?[\s?!.…]*$/iu.test(q2.slice(i + 1))) joins.push(i);
  }
  for (const m of q2.matchAll(/(?<![\p{L}\p{N}])([\p{L}]+(?:['’]t)?)(?![\p{L}\p{N}])/gu)) {
    const w = m[1].toLowerCase();
    if (!benign[m.index] && (NEGATORS.has(w) || /n['’]t$/.test(w) || w === "other" && /^\s+than(?![\p{L}])/iu.test(q2.slice(m.index + m[0].length)))) nots.push(m.index);
  }
  return { joins, nots };
}
function literals(ont, linker) {
  const out = [];
  const add = (x) => {
    if (typeof x === "string" && HAS_SYMBOL.test(x) && HAS_WORD.test(x)) out.push(x.trim());
  };
  for (const [id, m] of Object.entries(ont.metrics)) {
    for (const x of m.synonyms) add(x);
    add(m.label);
    add(humanize(id));
  }
  for (const [id, e] of Object.entries(ont.entities)) {
    add(humanize(id));
    for (const x of e.synonyms ?? []) add(x);
  }
  for (const [id, d] of Object.entries(ont.dimensions)) {
    for (const x of dimWords(ont, id)) add(x);
    for (const [label, aliases] of Object.entries(d.values?.canonical ?? {})) {
      add(label);
      for (const x of aliases) add(x);
    }
    if (linker.has(id)) for (const c of linker.clusters(id)) {
      add(c.label);
      for (const x of c.raws) add(x);
    }
  }
  for (const x of ont.governance?.excludeTerms ?? []) add(x);
  return [...new Set(out)];
}
var phraseBody = (phrase) => phrase.toLowerCase().split(/(\s+|[^\p{L}\p{M}\p{N}\s])/u).filter(Boolean).map((p) => /^\s+$/.test(p) ? "\\s*" : HAS_SYMBOL.test(p) ? `\\s*${escRe(p)}\\s*` : escRe(p)).join("").replace(/^\\s\*|\\s\*$/g, "");
var KEPT = "<>=!&#%+|\u2260\u2264\u2265";
function symbolValues(question, ont, linker) {
  if (![...KEPT].some((c) => question.includes(c)) || question.toLowerCase().length !== question.length) return [];
  const bare2 = (x) => x.toLowerCase().replace(/\s*([^\p{L}\p{M}\p{N}\s])\s*/gu, "$1").replace(/\s+/g, " ").trim();
  const held = /* @__PURE__ */ new Map();
  for (const [d, dim] of Object.entries(ont.dimensions)) if (dim.type !== "date" && linker.has(d)) for (const cl of linker.clusters(d)) for (const raw of cl.raws) {
    if (![...KEPT].some((c) => raw.includes(c)) || !HAS_WORD.test(raw)) continue;
    const key2 = bare2(raw);
    const x = held.get(key2) ?? { raw: raw.trim(), hits: [] };
    if (!x.hits.some((h) => h.d === d && h.cl === cl)) x.hits.push({ d, cl });
    held.set(key2, x);
  }
  if (!held.size) return [];
  const phrases = new Set([...Object.values(ont.metrics).flatMap((m) => m.synonyms), ...Object.values(ont.dimensions).flatMap((d) => d.synonyms ?? [])].map(bare2));
  const numbers = Object.entries(ont.dimensions).filter(([, d]) => d.type === "number").flatMap(([id]) => dimWords(ont, id));
  const afterNumber = numbers.length ? new RegExp(`(?<![\\p{L}\\p{N}])(?:${numbers.map(escRe).join("|")})\\s*(?:is\\s+)?$`, "iu") : void 0;
  const out = [];
  const edge = `[\\p{L}\\p{N}${[..."<>=!&#%+|\u2260\u2264\u2265"].map((c) => c === "|" || c === "+" ? "\\" + c : c).join("")}]`;
  for (const [key2, x] of [...held].sort((a, b) => b[0].length - a[0].length)) {
    if (phrases.has(key2)) continue;
    const re = new RegExp(`(?<!${edge})${phraseBody(x.raw)}(?!${/[\p{L}\p{N}]$/u.test(x.raw) ? "[\\p{L}\\p{N}]" : edge})`, "giu");
    for (const m of question.matchAll(re)) {
      const start = m.index;
      const end = start + m[0].length;
      if (out.some((o) => o.start < end && start < o.end) || !new RegExp("\\p{L}", "u").test(x.raw) && afterNumber?.test(question.slice(0, start))) continue;
      out.push({ start, end, hits: x.hits });
    }
  }
  return out.sort((a, b) => a.start - b.start);
}
function readSymbols(question, ont, linker) {
  let q2 = question;
  const same2 = { question, read: [], unread: [] };
  if (!HAS_SYMBOL.test(q2.replace(/[?!.…\s]+$/u, ""))) return same2;
  const benign = new Uint8Array(q2.length);
  const mark = (a, b) => {
    benign.fill(1, a, b);
  };
  const markAll = (re) => {
    for (const m of q2.matchAll(re)) mark(m.index, m.index + m[0].length);
  };
  const lower = q2.toLowerCase();
  for (const phrase of literals(ont, linker)) {
    const parts = phrase.toLowerCase().split(/(\s+|[^\p{L}\p{M}\p{N}\s])/u).filter(Boolean);
    if (parts.some((p) => HAS_WORD.test(p) && !lower.includes(p))) continue;
    const body = phraseBody(phrase);
    const head = /^[\p{L}\p{N}]/u.test(phrase) ? "(?<![\\p{L}\\p{N}])" : "";
    const tail = /[\p{L}\p{N}]$/u.test(phrase) ? "(?![\\p{L}\\p{N}])" : "";
    markAll(new RegExp(`${head}${body}${tail}`, "giu"));
  }
  if (lower.length === q2.length) for (const c of findCodes(lower)) mark(c.start, c.end);
  const pairs = [];
  const opened = [];
  for (let i = 0; i < q2.length; i++) {
    if (benign[i]) continue;
    if (q2[i] === "(") opened.push(i);
    else if (q2[i] === ")") {
      const a = opened.pop();
      if (a !== void 0 && HAS_WORD.test(q2.slice(a + 1, i))) pairs.push([a, i]);
    }
  }
  if (pairs.length) {
    const c = q2.split("");
    for (const [a, b] of pairs) {
      c[a] = " ";
      c[b] = " ";
    }
    q2 = c.join("");
  }
  markAll(/(?<=[\p{L}\p{M}\p{N}])[-_‐‑](?=[\p{L}\p{N}])/gu);
  markAll(new RegExp("(?<=\\p{L})\u2013(?=\\p{L})", "gu"));
  markAll(/(?<![\p{L}\p{N}_])__[\p{L}\p{N}]+(?:_[\p{L}\p{N}]+)*__(?![\p{L}\p{N}_])/gu);
  markAll(/(?<=\d)\.(?=\d)/gu);
  markAll(new RegExp("(?<![\\p{L}\\p{N}])(?:jan|feb|mar|apr|jun|jul|aug|sep|sept|oct|nov|dec|vs|no|st|mr|mrs|ms|dr|inc|co|ltd|corp|approx|dept|etc|excl|incl|\\p{L})\\.", "giu"));
  markAll(/(?<=\d\s?(?:in|mm|cm|ft))\./giu);
  markAll(/(?<![\p{L}\p{N}])(?:january|february|march|april|may|june|july|august|september|october|november|december)\.(?=\s+\d{4}(?![\p{L}\p{N}]))/giu);
  {
    const after = new RegExp(`(?:(?<![\\p{L}\\p{N}])(?:${CMP.map((c) => c[0]).sort((a, b) => b.length - a.length).map(escRe).join("|")})\\s+|(?:>=|<=|\u2265|\u2264|(?<![<=!~-])>|<(?!>))\\s*|(?<![\\p{L}\\p{N}])between\\s+-?\\d+(?:\\.\\d+)?(?:\\s*(?:in|mm|cm|ft))?\\s+and\\s+)$`, "iu");
    for (const m of q2.matchAll(/-(?=\d+(?:,\d{3})*(?:\.\d+)?(?![\d\-/:\p{L}_]|[.,]\d))/gu)) if (after.test(q2.slice(0, m.index))) mark(m.index, m.index + 1);
  }
  const greeting = /^\s*(?:(?:please|so|ok|okay|hi|hello|hey|thanks|thank you)(?![\p{L}\p{N}])[,!:.]*(?:\s+|$))+/iu.exec(q2)?.[0].length ?? 0;
  mark(0, greeting);
  const end = /(?:[?!.…]["'”’»)\]]*\s*)+(?:(?:thanks|thank you|please)(?![\p{L}\p{N}])[\s?!.…]*)?$/iu.exec(q2);
  if (end) {
    for (let i = end.index; i < q2.length; i++) if ("?!.\u2026".includes(q2[i])) mark(i, i + 1);
  }
  const first = q2.search(HAS_WORD);
  if (first >= 0) {
    for (let i = first; i < q2.length; i++) if (q2[i] === ",") mark(i, i + 1);
  }
  for (const [open, close] of [['"', '"'], ["'", "'"], ["`", "`"], ["\u201C", "\u201D"], ["\u2018", "\u2019"], ["\xAB", "\xBB"], ["\u201E", "\u201C"]]) {
    for (let i = 0; i < q2.length; i++) {
      if (q2[i] !== open || benign[i] || HAS_WORD.test(q2[i - 1] ?? "") || !/^\S/.test(q2.slice(i + 1))) continue;
      for (let j = i + 2; j < q2.length; j++) if (q2[j] === close && !benign[j] && /\S/.test(q2[j - 1]) && !HAS_WORD.test(q2[j + 1] ?? "")) {
        mark(i, i + 1);
        mark(j, j + 1);
        break;
      }
    }
  }
  for (const m of q2.matchAll(/(?<=\d\s{0,2})(?:''|["”″])/gu)) mark(m.index, m.index + m[0].length);
  markAll(new RegExp("(?<=[\\p{L}\\p{M}\\p{N}])['\u2019](?=\\p{L})", "gu"));
  markAll(/(?<=[sS])['’](?![\p{L}\p{N}])/gu);
  const columns = Object.entries(ont.dimensions).map(([id, d]) => ({ type: d.type, re: new RegExp(`(?<![\\p{L}\\p{N}])(?:${[...new Set(dimWords(ont, id))].map(escRe).join("|") || "(?!)"})$`, "iu") }));
  const caps = q2 === q2.toUpperCase() && q2 !== q2.toLowerCase();
  const read = [];
  const unread = [];
  const unreadAt = [];
  const edits = [];
  const negatedAt = [];
  const write = (a, b, word2) => {
    if (word2 === "not") negatedAt.push(a);
    read.push({ symbol: q2.slice(a, b), as: word2 });
    edits.push({ a, b, to: ` ${caps ? word2.toUpperCase() : word2} ` });
  };
  const starts = (rest, what) => new RegExp(`^\\s*${QUOTE}${what}`, "u").test(rest);
  const negatorBefore = (before) => {
    const w = /([\p{L}\p{N}]+(?:['’]t)?)\s*$/u.exec(before)?.[1]?.toLowerCase();
    return !!w && (NEGATORS.has(w) || /n['’]t$/.test(w));
  };
  const negates = (before, rest) => starts(rest, "[\\p{L}\\p{N}]") && !negatorBefore(before) && !NEGATORS.has(/^[^\p{L}\p{N}]*([\p{L}\p{N}]+)/u.exec(rest)?.[1]?.toLowerCase() ?? "");
  const asks = new RegExp(`^\\s*${QUOTE}(?:${ASKS})(?![\\p{L}\\p{N}])`, "iu");
  const opens = (i) => i <= greeting || !q2.slice(greeting, i).trim();
  SYMBOL.lastIndex = 0;
  let done = 0;
  for (const m of q2.matchAll(SYMBOL)) {
    const i = m.index;
    if (i < done || benign[i]) continue;
    const before = q2.slice(0, i);
    const at = (op) => q2.startsWith(op, i) && ![...Array(op.length).keys()].some((k) => benign[i + k]);
    const after = (op) => q2.slice(i + op.length);
    const multi = ["!==", "=/=", "!=", "<>", "\u2260"].find(at);
    if (multi && !/[!=<>~]$/.test(before) && negates(before, after(multi)) && !(opens(i) && asks.test(after(multi)))) {
      write(i, i + multi.length, "not");
      done = i + multi.length;
      continue;
    }
    const one = ["!", "-", "~"].find(at);
    if (one && (i === 0 || /[\s([]$/.test(before)) && new RegExp(`^${QUOTE}\\p{L}`, "u").test(after(one)) && negates(before, after(one)) && !(opens(i) && asks.test(after(one)))) {
      write(i, i + 1, "not");
      done = i + 1;
      continue;
    }
    const cmp2 = [">=", "<=", "\u2265", "\u2264", ">", "<"].find(at);
    if (cmp2 && !/[<>=!~-]$/.test(before) && (/^\s*\d+(?:,\d{3})*(?:\.\d+)?(?![\d\-/:]|[.,]\d)/.test(after(cmp2)) || /^\s*-\d/.test(after(cmp2)) && benign[i + cmp2.length + after(cmp2).indexOf("-")])) {
      if (cmp2 === "\u2265") write(i, i + 1, "at least");
      else if (cmp2 === "\u2264") write(i, i + 1, "at most");
      done = i + cmp2.length;
      continue;
    }
    const eq = ["==", "=", ":"].find(at);
    if (eq) {
      if (eq === "=" && /(?<![\p{L}\p{N}])not$/iu.test(before) && starts(after(eq), "\\p{L}")) {
        read.push({ symbol: "not=", as: "not" });
        edits.push({ a: i, b: i + 1, to: " " });
        done = i + 1;
        continue;
      }
      const head = before.trimEnd();
      const column = columns.filter((c) => c.re.test(head));
      if (column.length && !/[!<>=~]$/.test(before) && (starts(after(eq), "\\p{L}") || (eq === ":" || column.some((c) => c.type !== "number")) && starts(after(eq), "[\\p{L}\\p{N}]"))) {
        if (eq === "==") edits.push({ a: i, b: i + 2, to: "=" });
        done = i + eq.length;
        continue;
      }
    }
    const joins2 = at("&") || at("+") && [...before.matchAll(/[\p{L}\p{N}]+/gu)].some((w) => NEGATORS.has(w[0].toLowerCase()));
    if (joins2 && /[\p{L}\p{N}"'”’]\s*$/u.test(before) && starts(q2.slice(i + 1), "[\\p{L}\\p{N}]")) {
      write(i, i + 1, "and");
      done = i + 1;
      continue;
    }
    let j = i;
    while (j < q2.length) {
      const c = String.fromCodePoint(q2.codePointAt(j));
      if (benign[j] || /\s/u.test(c) || /[\p{L}\p{N}]/u.test(c)) break;
      j += c.length;
    }
    const run = q2.slice(i, j);
    done = j;
    unreadAt.push(i);
    const shown = /^[\p{C}\p{M}]+$/u.test(run) ? [...run].map((c) => `U+${c.codePointAt(0).toString(16).toUpperCase().padStart(4, "0")}`).join(" ") : run;
    if (!unread.includes(shown)) unread.push(shown);
  }
  if (pairs.some(([a, b]) => unreadAt.some((i) => i > a && i < b))) {
    for (const x of ["(", ")"]) if (!unread.includes(x)) unread.push(x);
  }
  const { joins, nots } = pairs.length ? connectives(q2, benign, greeting) : { joins: [], nots: [] };
  const grouped = pairs.length > 0 && (joins.length > 0 || nots.length > 0 || negatedAt.length > 0 || unread.some((x) => /[!~¬≠]|<>|^[-–—]+$/u.test(x)));
  if (unread.length || grouped) {
    const why = [...unread.filter((x) => !(grouped && (x === "(" || x === ")"))).map(symbolSentence), ...grouped ? [GROUPING] : []];
    return { question, read, unread: grouped ? [.../* @__PURE__ */ new Set([...unread, "(", ")"])] : unread, why };
  }
  if (!edits.length && !pairs.length) return { question, read, unread };
  let out = "";
  let from = 0;
  for (const e of edits) {
    out += q2.slice(from, e.a) + e.to;
    from = e.b;
  }
  let text = (out + q2.slice(from)).replace(/ {2,}/g, " ").trim();
  if (pairs.length) text = text.replace(/ (?=[?!.,…]+(?: |$))/g, "");
  return { question: text, read, unread };
}

// src/resolver.ts
var WRITE_PATTERNS = [
  /\b(drop|truncate|alter|create)\s+(table|database|schema|index|view|column|user|role)\b/i,
  /\bdelete\s+(from|all|the|every|rows?|records?|entries|data|my|our|any|those|these)\b/i,
  /\binsert\s+(into|a|new|rows?|records?)\b/i,
  /\bupdate\s+\w+(\s+\w+)?\s+set\b/i,
  /\b(grant|revoke)\s+\w+/i,
  /;\s*(drop|delete|insert|update|alter|truncate|create)\b/i,
  /^\s*(please\s+|can you\s+|could you\s+)?(delete|remove|erase|wipe|purge|truncate|drop|insert|update|modify|overwrite|alter|create|rename|set)\b/i
];
function checkRefusal(q2, ont) {
  for (const p of WRITE_PATTERNS) if (p.test(q2)) return { reason: "write_or_ddl", detail: "This package is read-only: it answers questions, it never inserts, updates, deletes or changes schema." };
  const toks = contentTokens(q2).join(" ");
  for (const term of ont.governance?.excludeTerms ?? []) {
    const t = contentTokens(term).join(" ");
    if (t && new RegExp(`(^| )${t}( |$)`).test(toks)) return { reason: "excluded_term", term, detail: `"${term}" refers to data that governance excludes from this ontology.` };
  }
  return void 0;
}
function phraseHeld(phrase, ont, linker) {
  const want = ` ${tokenize(phrase).join(" ")} `;
  const has = (x) => ` ${tokenize(x.toLowerCase()).join(" ")} `.includes(want);
  return [...Object.values(ont.metrics).flatMap((m) => m.synonyms), ...Object.values(ont.dimensions).flatMap((d) => d.synonyms ?? [])].some(has) || Object.keys(ont.dimensions).some((d) => linker.has(d) && linker.clusters(d).some((c) => [...c.raws].some(has)));
}
var UNIT_M = { in: 0.0254, mm: 1e-3, cm: 0.01, ft: 0.3048 };
var QTY = /(^|_)(qty|quantity|on_?hand|onhand|amount|stock|balance)($|_)|count_on_hand/i;
var LOC = /(^|_)(location|bin|warehouse|site|rack|shelf|area|region|zone|territory|city|county|country|plant|store|depot|branch)s?($|_)/i;
function howMuch(ont, countId, q2, choices) {
  const base = ont.metrics[countId].base;
  const out = {};
  const qty = Object.entries(ont.dimensions).filter(([, d]) => d.entity === base && d.type === "number" && !/_id$/i.test(d.column) && QTY.test(d.column));
  const sumOf = (dimId) => {
    const d = ont.dimensions[dimId];
    const ms = Object.entries(ont.metrics).filter(([, m]) => m.agg === "sum" && m.base === base && m.expr === `${d.entity}.${d.column}` && !m.joins?.length && !m.where?.length).map(([id]) => id);
    return ms.find((x) => /_total$/.test(x)) ?? ms[0];
  };
  const pick = ownEntry(choices, "how much") ?? ownEntry(choices, "metric");
  const options = qty.map(([id]) => ({ dim: id, metric: sumOf(id) })).filter((x) => !!x.metric);
  if (pick && (pick === countId || options.some((o) => o.metric === pick) || !qty.length && ownEntry(ont.metrics, pick)?.agg === "sum" && ownEntry(ont.metrics, pick).base === base)) {
    if (pick !== countId) out.metric = pick;
  } else if (qty.length === 1 && options.length === 1) out.metric = options[0].metric;
  else if (qty.length === 1) out.unanswerable = `a metric that sums ${base}.${ont.dimensions[qty[0][0]].column} (the one quantity column of ${base}); add a sum metric to the definitions, or ask "how many" for a row count`;
  else {
    const others = Object.entries(ont.metrics).filter(([id, m]) => m.agg === "sum" && m.base === base && id !== countId && !options.some((o) => o.metric === id)).map(([id]) => id);
    const ids = [...options.map((o) => o.metric), ...options.length ? [] : others];
    out.clarification = {
      kind: "metric",
      mention: "how much",
      question: qty.length ? `"how much" asks for a quantity, and ${base} has ${qty.length} quantity-like columns (${qty.map(([, d]) => d.column).join(", ")}). Which do you want, or do you want the row count?` : `"how much" asks for a quantity, but ${base} has no quantity-like column (qty, quantity, on_hand, amount, stock, balance). Which do you want, or do you want the row count?`,
      interpretations: [...ids.map((id) => ({ id, label: ont.metrics[id].label ?? humanize(id), definition: metricText(ont, id) })), { id: countId, label: `${ont.metrics[countId].label ?? humanize(countId)} (a row count)`, definition: metricText(ont, countId) }]
    };
    return out;
  }
  const w = whereOf(ont, base, q2, choices);
  if (w) out.where = w;
  return out;
}
function whereOf(ont, base, q2, choices) {
  if (!/(?<![a-z0-9])where(?![a-z0-9])/.test(q2)) return void 0;
  const loc = Object.entries(ont.dimensions).filter(([, d]) => d.entity === base && d.type !== "date" && LOC.test(d.column)).map(([id]) => id);
  const wpick = ownEntry(choices, "where");
  if (wpick && loc.includes(wpick)) return { dimension: wpick };
  if (loc.length === 1) return { dimension: loc[0] };
  if (loc.length > 1) return { clarification: { kind: "dimension", mention: "where", question: `"where" could mean more than one column of ${base}. Group by which?`, interpretations: loc.map((d) => ({ id: d, label: d })) } };
  return { note: `"where" was not used: ${base} has no location-like column (location, region, site, warehouse, bin, rack, shelf, area, zone, city, country, plant, store, depot, branch) to group by` };
}
var CHANGE_WORDS = /* @__PURE__ */ new Set(["changed", "updated", "modified"]);
function dateRewording(question, period, column) {
  const word2 = dateColumnWords(column)[0];
  if (!word2) return void 0;
  const changed = new RegExp(`(?<![\\p{L}\\p{N}])(?:${[...CHANGE_WORDS].join("|")})(?![\\p{L}\\p{N}])`, "iu");
  if (changed.test(question)) return question.replace(changed, word2);
  const at = question.toLowerCase().indexOf(period);
  return at < 0 ? void 0 : `${question.slice(0, at)}${word2} ${question.slice(at)}`;
}
var SUBJECT_END = /* @__PURE__ */ new Set(["with", "without", "in", "on", "at", "of", "from", "by", "per", "for", "that", "which", "where", "who", "whose", "handled", "have", "has", "had", "having", "are", "is", "was", "were", "not", "no", "excluding", "except", "missing", "and", "or", "since", "before", "after", "during", "within", "under", "over", "than", "to"]);
var BY = "grouped by|group by|split by|broken down by|broken out by|for each|for every|by each|by which|by what|by|per|each|every";
var CHANGES_MEANING = /* @__PURE__ */ new Set([
  "not",
  "non",
  "no",
  "never",
  "un",
  "pre",
  "post",
  "pending",
  "partial",
  "partially",
  "half",
  "ex",
  "former",
  "formerly",
  "without",
  "except",
  "excluding",
  "anti",
  "draft",
  "provisional",
  "conditional",
  "conditionally",
  "rejected",
  "cancelled",
  "canceled",
  "void",
  "expired",
  "superseded",
  "withdrawn",
  "unsigned",
  "revoked",
  "denied",
  "reversed",
  "suspended",
  "declined",
  "lapsed",
  "failed",
  "rescinded",
  "retracted",
  "recalled",
  "reopened",
  "unresolved",
  "refunded",
  "bounced",
  "returned",
  "refused",
  "invalid",
  "incomplete",
  "unverified",
  "unconfirmed",
  "disputed",
  "planned",
  "expected",
  "requested",
  "awaiting",
  "obsolete",
  "unapproved"
]);
function onlyReading(linker, d, text) {
  const words2 = (x) => tokenize(x.toLowerCase());
  const want = words2(text);
  const found = linker.lookupPartial(d, text);
  if (found.length !== 1) return void 0;
  const held = new Map([found[0].label, ...found[0].raws].filter((r) => {
    const have = new Set(words2(r));
    return want.every((w) => have.has(w));
  }).map((r) => [r.trim().toLowerCase(), r.trim()]));
  if (held.size !== 1) return void 0;
  const value = [...held.values()][0];
  const all = words2(value);
  const same2 = (x) => x.join(" ") === want.join(" ");
  let rest;
  if (same2(all.slice(0, want.length))) rest = all.slice(want.length);
  else if (same2(words2(value.replace(/\([^()]*\)|\[[^\[\]]*\]/g, " ")))) rest = words2((value.match(/\([^()]*\)|\[[^\[\]]*\]/g) ?? []).join(" "));
  else return void 0;
  return rest.some((w) => CHANGES_MEANING.has(w)) || /(?:^| )to be(?: |$)/.test(rest.join(" ")) ? void 0 : value;
}
var MUST_ASK = /* @__PURE__ */ new WeakSet();
function nounCount(text, start, end, entity, ont, linker, opts) {
  const toks = tokOffsets(text);
  const stems = toks.map((t) => stem(t.t));
  const e = ont.entities[entity];
  const phrases = [humanize(entity), ...e.synonyms ?? []].map((x) => tokenize(x.toLowerCase()).map(stem)).filter((p) => p.length);
  const nouns = phrases.flatMap((p) => stems.flatMap((_, i) => p.every((w, k) => stems[i + k] === w) ? [{ a: toks[i].start, b: toks[i + p.length - 1].end }] : []));
  const outside = nouns.some((n) => n.b <= start || n.a >= end);
  const inside2 = nouns.filter((n) => n.a >= start && n.b <= end).sort((x, y) => y.b - x.b || x.a - y.a)[0];
  const noun = inside2 ? text.slice(inside2.a, inside2.b) : e.synonyms?.find((x) => x.endsWith("s")) ?? humanize(entity);
  const read = (q2) => {
    const r = resolve(q2, ont, linker, { ...opts, symbolsRead: true });
    const more = { ...r.need ? { need: r.need } : {}, ...r.probe ? { probe: r.probe } : {} };
    if (r.query?.exists) return more;
    const metric = r.query?.metric ?? r.definitions.find((d) => d.kind === "metric")?.id;
    if (metric) return { metric, ...more };
    return r.reason === "ambiguous_metric" && r.clarifications[0] ? { clarification: r.clarifications[0], ...more } : more;
  };
  const around = (kept) => `${text.slice(0, start)} ${kept} ${text.slice(end)}`;
  let got = read(around(""));
  for (const q2 of outside ? [] : [around(noun), `how many ${noun}`]) if (!got.metric && !got.clarification) got = read(q2);
  return got;
}
function resolve(question, ont, linker, opts) {
  question = stripInvisible(question);
  const out = { status: "resolved", clarifications: [], missing: [], interpretation: [], definitions: [], ignored: [] };
  const ref = checkRefusal(question, ont);
  if (ref) return { ...out, status: "refused", reason: ref.reason, interpretation: [ref.detail], ...ref.term ? { term: ref.term } : {} };
  if (!opts.symbolsRead) {
    const sym = readSymbols(question, ont, linker);
    if (sym.unread.length) {
      const missing = sym.why ?? [];
      return { ...out, status: "unanswerable", reason: "symbol_not_read", missing, ignored: [...sym.unread], problems: missing.map((message) => ({ kind: "operator", message })) };
    }
    question = sym.question;
  }
  const stray = new RegExp(`^\\s*(?:(?:please|so|ok|okay|hi|hello|hey|thanks|thank you)(?![\\p{L}\\p{N}])[,!:.]*\\s*)*(not|no|never|without|except|excluding)(?![\\p{L}\\p{N}])[\\s,!:.]*(?:(?:even|also)\\s+)?(${ASKS})(?![\\p{L}\\p{N}])`, "iu").exec(question);
  if (stray && !phraseHeld(`${stray[1]} ${stray[2]}`.toLowerCase(), ont, linker)) {
    const message = `the "${stray[1]}" that opens the question negates nothing: say what to leave out right before it ("not open"), or leave the word away`;
    return { ...out, status: "unanswerable", reason: "negation_not_supported", missing: [message], ignored: [stray[1].toLowerCase()], problems: [{ kind: "negation", message }] };
  }
  const literals2 = symbolValues(question, ont, linker);
  let s = "";
  const literalAt = [];
  {
    let from = 0;
    for (const l of literals2) {
      s += preprocess(question.slice(from, l.start));
      const text = question.slice(l.start, l.end);
      literalAt.push({ start: s.length, end: s.length + text.length, text, hits: l.hits });
      s += text.toLowerCase();
      from = l.end;
    }
    s += preprocess(question.slice(from));
  }
  const mask = new Array(s.length).fill(false);
  const consume = (a, b) => {
    for (let i = Math.max(0, a); i < Math.min(s.length, b); i++) mask[i] = true;
  };
  const view = () => s.split("").map((c, i) => mask[i] ? " " : c).join("");
  const free = (a, b) => {
    for (let i = a; i < b; i++) if (mask[i]) return false;
    return true;
  };
  const choices = opts.choices ?? {};
  const dt = opts.defaultTrust ?? "reviewed";
  const moreTrusted = (xs, kind, id, word2) => {
    if (xs.length < 2) return xs;
    const best = Math.max(...xs.map((x) => trustRank(trustOf(ont, kind, id(x), dt))));
    const top2 = xs.filter((x) => trustRank(trustOf(ont, kind, id(x), dt)) === best);
    if (top2.length < xs.length) out.interpretation.push(`"${word2}" fits ${xs.map((x) => `${kind} ${id(x)} (${trustOf(ont, kind, id(x), dt)})`).join(" and ")}: the more trusted ${top2.length === 1 ? "definition was" : "definitions were"} used (certified > reviewed > draft)`);
    return top2;
  };
  const allToks = tokOffsets(s);
  const original = (text) => {
    const m = new RegExp(escRe(text), "i").exec(question);
    return m ? m[0] : text;
  };
  const phrasesOfOntology = [...Object.values(ont.metrics).flatMap((m) => m.synonyms), ...Object.values(ont.dimensions).flatMap((d) => d.synonyms ?? [])].map((x) => x.toLowerCase());
  const codes = findCodes(s).filter((c) => !phrasesOfOntology.some((p) => p.includes(c.text)));
  for (const c of codes) consume(c.start, c.end);
  for (const l of literalAt) consume(l.start, l.end);
  const everyValueDim = Object.keys(ont.dimensions).filter((id) => linker.has(id) && ont.dimensions[id].type !== "date");
  const holds = (d, w) => linker.lookup(d, w).length > 0 || stem(w) !== w && linker.lookup(d, w.slice(0, -1)).length > 0;
  const isStored = (w) => everyValueDim.some((d) => holds(d, w)) || !!linker.holders(w)?.length;
  const listed = (w) => STOP.has(w) || FILLER.has(w) || LIMITERS.has(w) && isStored(w);
  const names = new Map(Object.keys(ont.dimensions).map((id) => [id, namePhrases(ont, id)]));
  const namedBy = (w) => Object.keys(ont.dimensions).filter((id) => names.get(id).some((p) => p.length === 1 && p[0] === stem(w)));
  const definitionsNamed = (w) => Object.entries(ont.metrics).filter(([, m]) => m.synonyms.some((x) => {
    const t = tokenize(x.toLowerCase());
    return t.length === 1 && stem(t[0]) === stem(w);
  })).map(([id]) => id);
  const need = /* @__PURE__ */ new Set();
  const flagLike = (id) => {
    if (ont.dimensions[id].type === "date") return false;
    const k = linker.columnKind(id);
    if (!k) {
      need.add(id);
      return true;
    }
    return k.kind === "yesno" || k.kind === "unreadable";
  };
  const flagsNamed = (w) => namedBy(w).filter(flagLike);
  const definitionPhrases = new Set(Object.values(ont.metrics).flatMap((m) => m.synonyms).map((x) => tokenize(x.toLowerCase()).join(" ")));
  const inValue = /* @__PURE__ */ new Map();
  for (let n = 6; n >= 2; n--) for (let i = 0; i + n <= allToks.length; i++) {
    const win = allToks.slice(i, i + n);
    if (!win.some((t) => listed(t.t)) || win.some((t, k) => inValue.has(t.start) || !free(t.start, t.end) || k > 0 && !/^[\s\-/]*$/.test(s.slice(win[k - 1].end, t.start)))) continue;
    const text = win.map((t) => t.t).join(" ");
    if (definitionPhrases.has(text)) continue;
    if (!everyValueDim.some((d) => linker.lookup(d, text).some((cl) => [cl.label, ...cl.raws].some((r) => tokenize(String(r).toLowerCase()).join(" ") === text)))) continue;
    const span = { start: win[0].start, end: win[n - 1].end, text };
    for (const t of win) inValue.set(t.start, span);
  }
  const restHeld = (from, to) => {
    const text = allToks.slice(from, to).map((t) => t.t).join(" ");
    return everyValueDim.some((d) => linker.lookup(d, text).length > 0) || [...names.entries()].some(([id, ps]) => ps.some((p) => p.join(" ") === allToks.slice(from, to).map((t) => stem(t.t)).join(" ")) && flagLike(id));
  };
  for (let n = 6; n >= 2; n--) for (let i = 0; i + n <= allToks.length; i++) {
    const win = allToks.slice(i, i + n);
    if (!NEGATORS.has(win[0].t) || win.some((t, k) => inValue.has(t.start) || !free(t.start, t.end) || k > 0 && !/^[\s\-/]*$/.test(s.slice(win[k - 1].end, t.start)))) continue;
    const text = win.map((t) => t.t).join(" ");
    if (!everyValueDim.some((d) => linker.lookup(d, text).some((cl) => [cl.label, ...cl.raws].some((r) => tokenize(String(r).toLowerCase()).join(" ") === text))) || !restHeld(i + 1, i + n)) continue;
    const span = { start: win[0].start, end: win[n - 1].end, text };
    for (const t of win) inValue.set(t.start, span);
  }
  const codeTokens = /* @__PURE__ */ new Set();
  const codeWritten = /* @__PURE__ */ new Map();
  const asWritten = (cl, text) => {
    const w = codeWritten.get(text);
    return !w || [cl.label, ...cl.raws].includes(w);
  };
  if (question !== question.toUpperCase()) for (const [k, t] of allToks.entries()) {
    if (t.t.length > 3) continue;
    const written = [...question.matchAll(new RegExp(`(?<![\\p{L}\\p{N}])${escRe(t.t)}(?![\\p{L}\\p{N}])`, "giu"))][allToks.slice(0, k).filter((x) => x.t === t.t).length]?.[0];
    if (!written || written !== written.toUpperCase() || !new RegExp("^\\p{Lu}+$", "u").test(written)) continue;
    if (everyValueDim.some((d) => linker.lookup(d, t.t).some((cl) => [cl.label, ...cl.raws].includes(written)))) {
      codeTokens.add(t.start);
      codeWritten.set(t.t, written);
    }
  }
  const pinned = /* @__PURE__ */ new Set();
  for (const [key2, id] of Object.entries(choices)) {
    if (!id.includes("=")) continue;
    const k = tokOffsets(key2.toLowerCase()).map((t) => t.t);
    for (let i = 0; k.length && i + k.length <= allToks.length; i++) if (k.every((w, j) => allToks[i + j].t === w)) {
      for (let j = 0; j < k.length; j++) pinned.add(allToks[i + j].start);
      break;
    }
  }
  const negativeValueAt = /* @__PURE__ */ new Set();
  for (const [i, t] of allToks.entries()) if (NEGATORS.has(t.t)) for (let n = 2; n <= 6 && i + n <= allToks.length; n++) {
    const text = allToks.slice(i, i + n).map((x) => x.t).join(" ");
    if (everyValueDim.some((d) => linker.lookup(d, text).some((cl) => [cl.label, ...cl.raws].some((r) => tokenize(String(r).toLowerCase()).join(" ") === text)))) negativeValueAt.add(t.start);
  }
  const alsoGrammar = /* @__PURE__ */ new Set();
  const negLists = [];
  const reached = /* @__PURE__ */ new Map();
  {
    const picked2 = /* @__PURE__ */ new Map();
    const asGrammar = /* @__PURE__ */ new Set();
    for (const [key2, id] of Object.entries(choices)) {
      const k = tokOffsets(key2.toLowerCase()).map((t) => t.t);
      if (!k.length) continue;
      if (id === "grammar" || id.startsWith("metric:")) {
        asGrammar.add(k.join(" "));
        continue;
      }
      if (!id.includes("=") || id.startsWith("not:") || id.endsWith("=no") && NEGATORS.has(k[0])) continue;
      for (let i = 0; i + k.length <= allToks.length; i++) if (k.every((w, j) => allToks[i + j].t === w)) picked2.set(i, i + k.length);
    }
    const JOIN = ["and", "or", "nor"];
    let excl = false;
    const chosenItem = (k) => picked2.has(k) && (excl || !NEGATORS.has(allToks[k].t));
    const ending = (k) => {
      const n = allToks[k + 1];
      return !n || JOIN.includes(n.t) || /[^\s\-/_]/.test(s.slice(allToks[k].end, n.start));
    };
    const smallValue = (k) => {
      const t = allToks[k];
      return (codeTokens.has(t.start) || STOP.has(t.t) && isStored(t.t)) && !asGrammar.has(t.t) && (ending(k) || codeTokens.has(t.start) && (nounEnd(k + 1) > k + 1 || ["one", "ones"].includes(allToks[k + 1]?.t ?? "")));
    };
    const WRAPPER = /* @__PURE__ */ new Set(["a", "an", "the", "any", "those", "these", "ones", "one", "from", "in", "of", "with", "for", "at", "on", "that", "which", "are", "is", "were", "was", "also", "then", "both", "either"]);
    const unwrap = (k) => {
      for (let j = k; ; ) {
        const t = allToks[j];
        if (!t || chosenItem(j) || codeTokens.has(t.start) || STOP.has(t.t) && isStored(t.t) && ending(j)) return j;
        const n = nounEnd(j);
        if (n > j && allToks[n]) {
          j = n;
          continue;
        }
        if (WRAPPER.has(t.t) && allToks[j + 1]) {
          j++;
          continue;
        }
        return j;
      }
    };
    const itemWord = (k, joined2) => (chosenItem(k) || smallValue(k)) && (!allToks[k + 1] || joined2 && ending(k));
    const itemAt = (k) => {
      const t = allToks[k];
      if (!t || !free(t.start, t.end) || NEGATORS.has(t.t) && !codeTokens.has(t.start) && !chosenItem(k)) return void 0;
      if (["over", "under", "above", "below"].includes(t.t) && /^\d/.test(allToks[k + 1]?.t ?? "")) return void 0;
      const run = (a, n2) => allToks.slice(a, a + n2).map((x) => x.t).join(" ");
      const value = (a) => {
        for (let n2 = 6; n2 >= 1; n2--) {
          if (a + n2 > allToks.length) continue;
          const text = run(a, n2);
          if (n2 === 1 && (STOP.has(text) || /^\d+$/.test(text)) && !codeTokens.has(allToks[a].start) && !chosenItem(a) && !smallValue(a)) continue;
          if (everyValueDim.some((d) => holds(d, text))) return a + n2;
        }
        return -1;
      };
      const name = (a) => {
        let best = -1;
        for (const ps of names.values()) for (const p of ps) if (p.every((w, i) => !!allToks[a + i] && stem(allToks[a + i].t) === w)) best = Math.max(best, a + p.length);
        return best;
      };
      const v = value(k);
      const n = name(k);
      let to = Math.max(v, n);
      if (to < 0 && chosenItem(k)) to = picked2.get(k);
      if (to < 0) return void 0;
      let cued = false;
      if (n >= 0 && n >= v) {
        let j = n;
        if (allToks[j]?.t === "is") j++;
        const after = value(j);
        if (after > 0) {
          to = after;
          cued = true;
        } else if (["yes", "no"].includes(allToks[j]?.t ?? "")) {
          to = j + 1;
          cued = true;
        }
      } else {
        const after = name(to);
        if (after > 0 && value(to) < 0) to = after;
      }
      return { to, cued };
    };
    const columnNamed = (from, to) => Array.from({ length: to - from }, (_, i) => from + i).some((k) => [...names.values()].some((ps) => ps.some((p) => p.every((w, i) => !!allToks[k + i] && stem(allToks[k + i].t) === w))));
    const nounEnd = (k) => {
      for (const e of Object.entries(ont.entities).flatMap(([id, x]) => [humanize(id), ...x.synonyms ?? []])) {
        const w = tokenize(e.toLowerCase()).map(stem);
        if (w.length && w.every((x, i) => !!allToks[k + i] && stem(allToks[k + i].t) === x)) return k + w.length;
      }
      return k;
    };
    const lead = (k) => {
      let j = k;
      while (allToks[j] && !codeTokens.has(allToks[j].start) && !chosenItem(j) && ["a", "an", "the", "any", "in", "from", "at", "on", "of", "for", "with"].includes(allToks[j].t) && !ending(j)) j++;
      return j;
    };
    for (const [a, b] of negationsIn(s, allToks)) {
      const word2 = allToks[a].t;
      if (word2 === "nor" || word2 === "neither" || inValue.has(allToks[a].start) || !free(allToks[a].start, allToks[b].end) || codeTokens.has(allToks[a].start)) continue;
      const excluding = EXCLUDING.has(word2);
      excl = excluding;
      let k = lead(b + 1);
      if (excluding && !chosenItem(k) && ["both", "either"].includes(allToks[k]?.t ?? "")) k = lead(k + 1);
      let item = itemAt(k);
      if (!item && excluding) {
        k = unwrap(k);
        item = itemAt(k);
      }
      if (!item) continue;
      reached.set(allToks[k].start, a);
      const items = [[k, item.to]];
      let ands = 0;
      let ors = 0;
      let commas = 0;
      for (; ; ) {
        let j = nounEnd(items[items.length - 1][1]);
        if (excluding && ["one", "ones"].includes(allToks[j]?.t ?? "")) j++;
        const last = allToks[j - 1];
        const next = allToks[j];
        if (!next) break;
        let joined2 = /,/.test(s.slice(last.end, next.start));
        if (joined2) commas++;
        if (/[&+]/.test(s.slice(last.end, next.start))) {
          joined2 = true;
          ands++;
        }
        while (allToks[j] && JOIN.includes(allToks[j].t) && !itemWord(j, joined2)) {
          joined2 = true;
          if (allToks[j].t === "and") ands++;
          else ors++;
          j++;
        }
        if (!joined2) break;
        k = j;
        const inToo = !excluding && ["or", "nor"].includes(allToks[j - 1].t) && !isStored("in");
        while (!chosenItem(k) && ["a", "an", "the", "any", ...inToo ? ["in"] : [], ...excluding ? ["both", "either", "then"] : ["also"]].includes(allToks[k]?.t ?? "")) k++;
        item = itemAt(k);
        if (!item && excluding) {
          const w = unwrap(k);
          const found = itemAt(w);
          if (found && !columnNamed(w, found.to)) {
            k = w;
            item = found;
          }
        }
        if (!item || item.cued && !excluding || k + 1 < item.to && ["by", "to", "for", "with"].includes(allToks[k + 1]?.t ?? "")) break;
        items.push([k, item.to]);
      }
      const joins = ands > 0 || commas > 0 && !ors;
      const none = excluding || !joins && commas > 0;
      if (items.length < 2 || !none && !joins) continue;
      const mention2 = s.slice(allToks[items[0][0]].start, allToks[items[items.length - 1][1] - 1].end);
      const pick2 = none ? void 0 : ownEntry(choices, mention2);
      negLists.push({ neg: a, excluding, items, mention: mention2, all: none || pick2 === "scope:all", first: pick2 === "scope:first" });
      if (none || pick2 === "scope:all" || pick2 === "scope:first") continue;
      const text = ([x, y]) => original(s.slice(allToks[x].start, allToks[y - 1].end));
      const no = word2 === "no" ? "no" : "not";
      const head = s.slice(0, allToks[a].start);
      const tail = s.slice(allToks[items[items.length - 1][1] - 1].end).replace(/[?.!]+\s*$/, "");
      const ask = (middle) => `${head}${middle}${tail}`.replace(/\s+/g, " ").trim();
      out.clarifications.push({ kind: "value", mention: mention2, question: `"${no} ${mention2}" can be read in more than one way here. Which do you mean?`, interpretations: [
        { id: "scope:all", label: `none of them (${items.map((x) => `${no} ${text(x)}`).join(", ")}); ask: ${ask(items.map((x) => `${no} ${text(x)}`).join(" and "))}` },
        { id: "scope:first", label: `only "${text(items[0])}" is excluded, and ${items.slice(1).map(text).join(", ")} is required; ask: ${ask(`${items.slice(1).map(text).join(" and ")} and ${no} ${text(items[0])}`)}` }
      ] });
    }
  }
  const excluded = (start) => negLists.some((l) => l.all && l.items.some(([x, y]) => start >= allToks[x].start && start <= allToks[y - 1].start));
  const required = (start) => negLists.some((l) => l.first && l.items.slice(1).some(([x, y]) => start >= allToks[x].start && start <= allToks[y - 1].start));
  let time;
  let timeText = "";
  const zone = opts.zone ?? defaultZone();
  const localNow = wallClock(opts.now, zone);
  let timeSpan;
  {
    const v = view();
    const tm = parseTime(v, ont.time, localNow);
    if (tm) {
      const i = v.indexOf(tm.matched);
      const lead = /(?<![a-z0-9]|\d\s)(?:over|during|within|throughout|across|in|for|from)\s+(?:the\s+)?$/.exec(v.slice(0, i));
      timeSpan = [lead ? lead.index : i, i + tm.matched.length];
      for (; ; ) {
        const k = allToks.findIndex((t2) => t2.start >= timeSpan[0]);
        const t = allToks[k];
        if (!t || t.end >= timeSpan[1]) break;
        const phrase = inValue.get(t.start);
        if (phrase) {
          if (phrase.end >= timeSpan[1]) break;
          timeSpan[0] = allToks.find((x) => x.start >= phrase.end).start;
          continue;
        }
        if (!["in", "for", "from", "on", "of"].includes(t.t) || !isStored(t.t)) break;
        const before = allToks[k - 1]?.t ?? "";
        const governs = (w) => ["in", "from", "for", "of", "at", "on", "to", "with", "by"].includes(w) || NEGATORS.has(w) || !!w && namedBy(w).length > 0;
        const governed = governs(before) && !(isStored(before) && ["in", "from", "for", "of", "at", "on", "to", "with", "by"].includes(allToks[k - 2]?.t ?? ""));
        const nth = allToks.slice(0, k).filter((x) => x.t === t.t).length;
        const written = [...question.matchAll(new RegExp(`(?<![\\p{L}\\p{N}])${escRe(t.t)}(?![\\p{L}\\p{N}])`, "giu"))][nth]?.[0];
        const code = !governed && written === t.t.toUpperCase() && question !== question.toUpperCase();
        if (!governed && !code) break;
        if (code) alsoGrammar.add(t.start);
        timeSpan[0] = allToks[k + 1].start;
      }
      consume(timeSpan[0], timeSpan[1]);
      time = { ...tm.range, ...isUtc(zone) ? {} : { zone } };
      timeText = tm.matched;
    }
  }
  const everyNoun = [.../* @__PURE__ */ new Set([...Object.keys(ont.dimensions).flatMap((id) => dimWords(ont, id)), ...Object.entries(ont.entities).flatMap(([id, e]) => [humanize(id), ...e.synonyms ?? []].map((x) => x.toLowerCase()))])].sort((a, b) => b.length - a.length);
  if (!isStored("all")) for (const m of view().matchAll(new RegExp(`(?<![a-z0-9])(?:across|in|for|from|of)\\s+all\\s+(?:(?:the|our)\\s+)?(?:${everyNoun.map(escRe).join("|")})(?:e?s)?(?![a-z0-9])`, "g"))) consume(m.index, m.index + m[0].length);
  const entityPhrases = Object.entries(ont.entities).flatMap(([id, e]) => [humanize(id), ...e.synonyms ?? []].map((x) => ({ id, words: tokenize(x.toLowerCase()).map(stem) }))).filter((p) => p.words.length).sort((a, b) => b.words.length - a.words.length);
  const entityAt = (k) => entityPhrases.find((p) => p.words.every((w, i) => !!allToks[k + i] && stem(allToks[k + i].t) === w));
  const nouns = allToks.flatMap((t, k) => {
    const e = free(t.start, t.end) ? entityAt(k) : void 0;
    return e ? [{ entity: e.id, start: t.start, end: allToks[k + e.words.length - 1].end }] : [];
  });
  const howMuchAsked = /(?<![a-z0-9])how much(?![a-z0-9])/.test(s) && !/(?<![a-z0-9])how many(?![a-z0-9])/.test(s);
  const counting = /(?<![a-z0-9])(?:how many|number of|count of)(?![a-z0-9])/.exec(s);
  let subject;
  if (!howMuchAsked) {
    let k = counting ? allToks.findIndex((t) => t.start >= counting.index + counting[0].length) : 0;
    while (k >= 0 && allToks[k] && ["of", "the", "a", "an", "all", "our", "your", "these", "those", "total", "distinct", "different", "only", "just"].includes(allToks[k].t)) k++;
    for (; k >= 0 && k < allToks.length; k++) {
      const t = allToks[k];
      if (SUBJECT_END.has(t.t) || !free(t.start, t.end)) break;
      const e = entityAt(k);
      if (!e) continue;
      let at = k;
      let head = e;
      for (; ; ) {
        let j = at + head.words.length;
        if (allToks[j]?.t === "s" && /^['’]$/.test(s.slice(allToks[j - 1].end, allToks[j].start))) j++;
        const next = entityAt(j);
        if (!next || !/^[\s'’]*$/.test(s.slice(allToks[j - 1].end, allToks[j].start)) || !Object.values(ont.joins ?? {}).some((x) => x.from === next.id && x.to === head.id)) break;
        at = j;
        head = next;
      }
      subject = { entity: head.id, start: allToks[at].start, end: allToks[at + head.words.length - 1].end };
      break;
    }
  }
  const naming = (k) => {
    const t = allToks[k];
    if (!t || inValue.has(t.start)) return false;
    let j = k + 1;
    if (allToks[j]?.t === "is") j++;
    return namedBy(t.t).some((d) => [1, 2, 3, 4].some((n) => {
      const run = allToks.slice(j, j + n);
      const text = run.map((x) => x.t).join(" ");
      return run.length === n && !codeTokens.has(run[0].start) && (linker.has(d) ? linker.lookup(d, text).length > 0 : n === 1 && (text === "yes" || text === "no") && flagLike(d));
    }));
  };
  const words2 = readGrammar({
    s,
    toks: allToks,
    free: (t) => free(t.start, t.end),
    fixed: (t) => inValue.has(t.start),
    code: (t) => codeTokens.has(t.start),
    naming,
    noun: (k) => !!entityAt(k),
    isValue: (w) => isStored(w) || flagsNamed(w).length > 0,
    isName: (w) => namedBy(w).length > 0 || definitionsNamed(w).length > 0,
    cues: Object.keys(ont.dimensions).filter((id) => ont.dimensions[id].type === "string").flatMap((id) => dimWords(ont, id)),
    phrases: [...phrasesOfOntology, ...Object.values(ont.metrics).flatMap((m) => m.label ? [m.label] : []), ...Object.keys(ont.dimensions).flatMap((id) => dimWords(ont, id)), ...Object.entries(ont.entities).flatMap(([id, e]) => [humanize(id), ...e.synonyms ?? []])],
    ...timeSpan ? { timeStart: timeSpan[0] } : {}
  });
  const unasked = words2.probe.filter((w) => !linker.holders(w));
  if (unasked.length) out.probe = unasked;
  if (need.size) out.need = [...need];
  const stopped = (t) => STOP.has(t.t) && !words2.content.has(t.start);
  const filled = (t) => FILLER.has(t.t) && !words2.content.has(t.start);
  const skips = (t) => !words2.content.has(t.start) && skippable(t.t);
  const toks0 = tokOffsets(view());
  const cuedValue = /* @__PURE__ */ new Set();
  {
    const valueColumns = Object.keys(ont.dimensions).filter((id) => linker.has(id) && ont.dimensions[id].type === "string");
    for (const q2 of cuePhrases(ont, (d) => valueColumns.includes(d))) for (const m of s.matchAll(new RegExp(`(?<![a-z0-9])${escRe(q2.phrase)}\\s+(?:(?:is|=|:)\\s*)?(?:not\\s+)?`, "g"))) {
      const from = allToks.findIndex((t) => t.start >= m.index + m[0].length);
      if (from < 0 || allToks[from].start !== m.index + m[0].length) continue;
      for (let n = 4; n >= 1; n--) {
        const run = allToks.slice(from, from + n);
        if (run.length === n && q2.dims.some((d) => valueColumns.includes(d) && linker.lookup(d, run.map((t) => t.t).join(" ")).length > 0)) {
          for (const t of run) cuedValue.add(t.start);
          break;
        }
      }
    }
  }
  const stems = toks0.map((t) => STOP.has(t.t) || cuedValue.has(t.start) || pinned.has(t.start) ? "" : stem(t.t));
  const exact = [];
  {
    const ARTICLES = /* @__PURE__ */ new Set(["a", "an", "the"]);
    const article = (w) => ARTICLES.has(w) && !isStored(w) && !namedBy(w).length;
    const found = [];
    for (const [id, m] of Object.entries(ont.metrics)) for (const x of /* @__PURE__ */ new Set([...m.synonyms, ...m.label ? [m.label] : []])) {
      const want = tokenize(x.toLowerCase()).map(stem);
      if (!want.length) continue;
      for (let from = 0; from < allToks.length; from++) {
        if (article(allToks[from].t)) continue;
        let to = from;
        let k = 0;
        while (k < want.length) {
          const t = allToks[to];
          if (!t || !free(t.start, t.end) || to > from && !/^[\s\-/'’]*$/.test(s.slice(allToks[to - 1].end, t.start))) break;
          if (stem(t.t) === want[k]) {
            k++;
            to++;
          } else if (ARTICLES.has(want[k])) k++;
          else if (article(t.t) && !words2.content.has(t.start) && !ARTICLES.has(allToks[to - 1]?.t ?? "")) to++;
          else break;
        }
        if (k === want.length && !found.some((f) => f.id === id && f.from === from && f.to === to)) found.push({ id, from, to, start: allToks[from].start, end: allToks[to - 1].end });
      }
    }
    const run = (a, b) => allToks.slice(a, b).map((t) => t.t).join(" ");
    const isName = (d, a, b) => {
      const w = allToks.slice(a, b).map((t) => stem(t.t)).join(" ");
      return names.get(d).some((p) => p.join(" ") === w) || dimWords(ont, d).some((p) => tokenize(p).map(stem).join(" ") === w);
    };
    const nameEnds = (d, k, before) => [1, 2, 3, 4].some((n) => k - n >= 0 && k - n < before && isName(d, k - n, k));
    const nameStarts = (d, k, after) => [1, 2, 3, 4].some((n) => k + n <= allToks.length && k + n > after && isName(d, k, k + n));
    const joins = (k) => ["or", "and", "nor"].includes(allToks[k]?.t ?? "") || k >= 0 && !!allToks[k + 1] && /[,&]/.test(s.slice(allToks[k].end, allToks[k + 1].start));
    const valueBefore = (d, k) => {
      let j = k - 1;
      const joined2 = joins(j);
      while (["or", "and", "nor", "the"].includes(allToks[j]?.t ?? "")) j--;
      return joined2 && j >= 0 && [1, 2, 3].some((n) => j - n + 1 >= 0 && holds(d, run(j - n + 1, j + 1)));
    };
    const valueAfter = (d, k) => {
      let j = k;
      const joined2 = joins(["or", "and", "nor"].includes(allToks[k]?.t ?? "") ? k : k - 1);
      while (["or", "and", "nor", "the"].includes(allToks[j]?.t ?? "")) j++;
      return joined2 && [1, 2, 3].some((n) => j + n <= allToks.length && holds(d, run(j, j + n)));
    };
    const reaches = (f) => {
      for (let a = Math.max(0, f.from - 5); a < f.to; a++) for (let b = Math.max(a + 1, f.from + 1); b <= Math.min(allToks.length, a + 6); b++) {
        if (a >= f.from && b <= f.to) continue;
        if (everyValueDim.some((d) => holds(d, run(a, b))) || [...names.values()].some((ps) => ps.some((p) => p.join(" ") === allToks.slice(a, b).map((t) => stem(t.t)).join(" ")))) return true;
      }
      return false;
    };
    const cued = (f) => {
      for (let a = f.from; a < f.to; a++) for (let b = a + 1; b <= f.to; b++) for (const d of everyValueDim) {
        if (!holds(d, run(a, b)) && !holds(d, `${run(a, b)}s`)) continue;
        let k = a;
        while (k > 0 && ["is", "of", "equals", "not", "the", "a", "an"].includes(allToks[k - 1].t)) k--;
        if (nameEnds(d, k, f.from) || nameStarts(d, b, f.to) || valueBefore(d, f.from) || valueAfter(d, f.to)) return true;
      }
      return false;
    };
    const otherwise = (f) => {
      let k = f.from - 1;
      while (k >= 0 && ["a", "an", "the", "any", "of", "yet", "even", "in", "from", "at", "for", "with"].includes(allToks[k].t)) k--;
      if (NEGATORS.has(allToks[k]?.t ?? "") || ["by", "per", "each", "every"].includes(allToks[k]?.t ?? "")) return true;
      return allToks.slice(f.from, f.to).some((t, i) => cuedValue.has(t.start) || pinned.has(t.start) || negLists.some((l) => l.items.some(([x, y]) => f.from + i >= x && f.from + i < y)));
    };
    for (const f of found) {
      const size = f.to - f.from;
      if (found.some((g) => g !== f && g.from <= f.from && g.to >= f.to && g.to - g.from > size)) continue;
      if (found.some((g) => g.id !== f.id && g.from < f.to && f.from < g.to && g.to - g.from >= size)) continue;
      if (!reaches(f) && !cued(f) && !otherwise(f)) exact.push(f);
    }
  }
  const inPhrase = (f, t) => t.start >= f.start && t.end <= f.end;
  const negs0 = negationsIn(s, toks0);
  const contracted = [...negs0].filter(([a, b]) => toks0[b].t === "t" && a !== b).map(([, b]) => b);
  const inGroup = /* @__PURE__ */ new Set();
  {
    const words3 = [.../* @__PURE__ */ new Set([...Object.keys(ont.dimensions).flatMap((id) => ont.dimensions[id].type === "date" ? [] : groupWords(ont, id)), ...Object.entries(ont.entities).flatMap(([id, e]) => [humanize(id), ...e.synonyms ?? []].map((x) => x.toLowerCase()))])].sort((a, b) => b.length - a.length);
    const mark = (a, b) => {
      toks0.forEach((t, i) => {
        if (t.start >= a && t.start < b) inGroup.add(i);
      });
    };
    if (words3.length) for (const m of view().matchAll(new RegExp(`(?<![a-z0-9])(?:${BY})\\s+(?:(?:the|a|an)\\s+)?(${words3.map(escRe).join("|")})(?![a-z0-9])`, "g"))) {
      let end = m.index + m[0].length;
      mark(end - m[1].length, end);
      for (; ; ) {
        const next = new RegExp(`^\\s*(?:(?:,\\s*)?and\\s+|,\\s*)(${words3.map(escRe).join("|")})(?![a-z0-9])`).exec(view().slice(end));
        if (!next) break;
        end += next[0].length;
        mark(end - next[1].length, end);
      }
    }
  }
  {
    const nouns2 = [...new Set(Object.entries(ont.entities).flatMap(([id, e]) => [humanize(id), ...e.synonyms ?? []].map((x) => x.toLowerCase())))].sort((a, b) => b.length - a.length);
    if (nouns2.length) for (const m of view().matchAll(new RegExp(`(?<![a-z0-9])(?:in|for|from|at|within|under|except|excluding|other than)\\s+(?:(?:the|a|an)\\s+)?(?:[^\\s]+\\s+){0,3}?(${nouns2.map(escRe).join("|")})(?![a-z0-9])`, "g"))) {
      const from = m.index + m[0].length - m[1].length;
      toks0.forEach((t, i) => {
        if (t.start >= from && t.start < m.index + m[0].length) inGroup.add(i);
      });
    }
  }
  {
    const s0 = view();
    const words0 = tokOffsets(s0);
    for (const [i, t] of toks0.entries()) {
      const dims = Object.keys(ont.dimensions).filter((id) => linker.has(id) && dimWords(ont, id).some((w) => stem(w) === stem(t.t)));
      if (!dims.length) continue;
      const k = words0.findIndex((w) => w.start === t.start);
      for (let n = 3; n >= 1; n--) {
        if (k - n < 0) continue;
        const text = words0.slice(k - n, k).map((w) => w.t).join(" ");
        if (dims.some((d) => linker.lookup(d, text).length)) {
          inGroup.add(i);
          break;
        }
      }
    }
  }
  const nextMeant = (i) => {
    let j = i + 1;
    while (j < toks0.length && skippable(toks0[j].t)) j++;
    return j;
  };
  let cands = [];
  for (const [id, m] of Object.entries(ont.metrics)) {
    let best;
    for (const syn of [...m.synonyms, humanize(id), ...m.label ? [m.label] : []]) {
      const ct = contentTokens(syn);
      if (!ct.length) continue;
      const pos = ct.map((c) => [...stems.flatMap((x, i) => x === c ? [i] : []), ...c === "not" ? contracted : []]);
      if (pos.some((p) => !p.length)) continue;
      for (const a of pos[0]) {
        const used = /* @__PURE__ */ new Set([a]);
        const idx = [a];
        let ok = true;
        for (let k = 1; k < ct.length; k++) {
          const near = pos[k].filter((p) => !used.has(p)).sort((x, y) => Math.abs(x - a) - Math.abs(y - a))[0];
          if (near === void 0) {
            ok = false;
            break;
          }
          used.add(near);
          idx.push(near);
        }
        if (!ok) continue;
        const span = Math.max(...idx) - Math.min(...idx) + 1;
        if (span > ct.length + 3) continue;
        if (ct.some((c2, k) => NEGATORS.has(c2) && k < ct.length - 1 && !idx.includes(nextMeant(idx[k])))) continue;
        const lo = Math.min(...idx);
        const hi = Math.max(...idx);
        if (!ct.some((c2) => NEGATORS.has(c2)) && [...negs0].some(([a2]) => a2 > lo && a2 < hi)) continue;
        if (!/(?<![a-z0-9])(?:by|per|each)(?![a-z0-9])/.test(syn.toLowerCase()) && toks0.some((t, i) => i > lo && i < hi && /^(by|per|each)$/.test(t.t))) continue;
        const c = { id, score: ct.length, span, idx, outside: idx.filter((i) => !inGroup.has(i)).length };
        if (!best || c.score > best.score || c.score === best.score && (c.outside > best.outside || c.outside === best.outside && c.span < best.span)) best = c;
      }
    }
    for (const f of exact) if (f.id === id) {
      const idx = toks0.flatMap((t, i) => inPhrase(f, t) && stems[i] ? [i] : []);
      if (idx.length && (!best || idx.length >= best.score)) best = { id, score: idx.length, span: Math.max(...idx) - Math.min(...idx) + 1, idx, outside: idx.filter((i) => !inGroup.has(i)).length };
    }
    if (best) cands.push(best);
  }
  if (cands.some((c) => c.outside > 0)) cands = cands.filter((c) => c.outside > 0);
  const aggOf = (id) => ont.metrics[id].agg;
  const isCount = (id) => aggOf(id) === "count" || aggOf(id) === "count_distinct";
  const countOf = (entity) => Object.entries(ont.metrics).filter(([, m]) => m.base === entity && m.agg === "count").sort((a, b) => (a[1].where?.length ?? 0) - (b[1].where?.length ?? 0))[0]?.[0];
  const stand = (id) => ({ id, score: 1, span: 1, idx: [], outside: 0 });
  if (counting && !howMuchAsked) {
    const from = subject ? subject.end : counting.index + counting[0].length;
    const condition = allToks.find((t) => t.start >= from && /^(with|having|without|that|which|where|have|has|no|not|missing)$/.test(t.t))?.start ?? Infinity;
    const fit = cands.filter((c) => isCount(c.id) || c.idx.every((i) => toks0[i].start < condition));
    if (fit.length) cands = fit;
    else if (cands.length && subject && countOf(subject.entity)) cands = [stand(countOf(subject.entity))];
  }
  if (/(?<![a-z0-9])(?:average|mean)(?![a-z0-9])/.test(s)) {
    const avg = cands.filter((c) => aggOf(c.id) === "avg");
    if (avg.length) cands = avg;
  }
  let exists;
  let subjectProblem;
  if (subject && cands.length) {
    const H = subject.entity;
    const at = toks0.findIndex((t) => t.start === subject.start);
    const best = Math.max(...cands.map((c) => c.score));
    const phrase = cands.some((c) => c.score === best && c.score >= 2 && c.idx.includes(at) && ont.metrics[c.id].base !== H);
    const children = Object.entries(ont.joins ?? {}).filter(([, j]) => j.to === H && j.from !== H);
    const named = children.filter(([, j]) => nouns.some((n) => n.entity === j.from && n.start !== subject.start) || cands.some((c) => ont.metrics[c.id].base === j.from && !c.idx.includes(at)));
    const countsHere = cands.every((c) => isCount(c.id));
    if (!phrase && countsHere && (named.length || cands.some((c) => ont.metrics[c.id].base !== H))) {
      const own = cands.filter((c) => ont.metrics[c.id].base === H).sort((a, b) => b.score - a.score);
      const parent = own[0]?.id ?? countOf(H);
      if (!parent) subjectProblem = `the question counts ${humanize(H)}, and no definition counts ${humanize(H)}`;
      else if (named.length === 1) {
        const [jn, j] = named[0];
        const theirs = cands.filter((c) => ont.metrics[c.id].base === j.from).sort((a, b) => b.score - a.score || (ont.metrics[a.id].where?.length ?? 0) - (ont.metrics[b.id].where?.length ?? 0));
        const childCand = theirs[0] ?? (countOf(j.from) ? stand(countOf(j.from)) : void 0);
        const childNouns = nouns.filter((n) => n.entity === j.from).map((n) => n.start);
        const childAt = Math.min(...childNouns, ...childCand?.idx.map((i) => toks0[i].start) ?? []);
        const negBefore = childNouns.length ? Math.min(...childNouns) : childAt + 1;
        if (childCand) {
          exists = { join: jn, parent, child: childCand.id, childAt, negBefore };
          cands = [childCand];
        } else subjectProblem = `no definition counts ${humanize(j.from)}`;
      } else if (named.length > 1) subjectProblem = "the question names more than one table linked to the counted one";
      else cands = own.length ? own : [stand(parent)];
    }
  }
  const top = Math.max(0, ...cands.map((c) => c.score));
  const leading = cands.filter((c) => c.score === top);
  const fewest = Math.min(...leading.map((c) => c.idx.length - c.outside));
  let tiedAll = leading.filter((c) => c.idx.length - c.outside === fewest);
  const together = tiedAll.filter((c) => !toks0.some((t, i) => i > Math.min(...c.idx) && i < Math.max(...c.idx) && /^(with|having|that|which|where)$/.test(t.t)));
  if (together.length) tiedAll = together;
  if (tiedAll.length > 1) {
    const whole = tiedAll.filter((c) => exact.some((f) => f.id === c.id && c.idx.every((i) => inPhrase(f, toks0[i]))));
    if (whole.length === 1 && tiedAll.every((c) => exact.some((f) => f.id === whole[0].id && c.idx.every((i) => inPhrase(f, toks0[i]))))) tiedAll = whole;
  }
  const baseFor = (a, b, entity) => {
    const got = nounCount(s, a, b, entity, ont, linker, opts);
    if (got.need) out.need = [.../* @__PURE__ */ new Set([...out.need ?? [], ...got.need])];
    if (got.probe) out.probe = [.../* @__PURE__ */ new Set([...out.probe ?? [], ...got.probe])];
    return got;
  };
  const askNoun = (c) => ({ ...out, status: "ambiguous", reason: "ambiguous_metric", clarifications: [c] });
  if (!tiedAll.length && pinned.size) for (const [id, m] of Object.entries(ont.metrics)) {
    if (tiedAll.length || m.agg !== "count" || !m.where?.length) continue;
    let span;
    for (const x of m.synonyms) {
      const want = tokenize(x.toLowerCase()).map(stem);
      const i = allToks.findIndex((_, i2) => i2 > 0 && NEGATORS.has(allToks[i2 - 1].t) && want.length > 0 && want.every((w, k) => !!allToks[i2 + k] && pinned.has(allToks[i2 + k].start) && stem(allToks[i2 + k].t) === w));
      if (i > 0) {
        span = [allToks[i - 1].start, allToks[i + want.length - 1].end];
        break;
      }
    }
    if (!span) continue;
    const base = baseFor(span[0], span[1], m.base);
    if (base.clarification) return askNoun(base.clarification);
    if (base.metric && complementOf(ont, base.metric, id)?.filter) tiedAll = [stand(base.metric)];
  }
  const unmatched = [.../* @__PURE__ */ new Set([...toks0.map((t) => t.t).filter((t) => !STOP.has(t) && !/^\d/.test(t)), ...codes.map((c) => c.text)])];
  if (!tiedAll.length) return { ...out, ignored: unmatched.filter((t) => !FILLER.has(t)), status: "unanswerable", reason: "no_metric", missing: [`a metric definition for ${unmatched.length ? unmatched.map((w) => `"${w}"`).join(" ") : "this question"}`], interpretation: [`Known metrics: ${Object.entries(ont.metrics).map(([id, m]) => `${id} (${m.synonyms[0]})`).join("; ")}`] };
  const mention = [...new Set(tiedAll.flatMap((c) => c.idx))].sort((a, b) => a - b).map((i) => toks0[i].t).join(" ");
  const pick = tiedAll.length > 1 ? ownEntry(choices, mention) ?? ownEntry(choices, "metric") : void 0;
  const picked = pick !== void 0 ? tiedAll.find((c) => c.id === pick) : void 0;
  const tied = tiedAll.length > 1 && !picked ? moreTrusted(tiedAll, "metric", (c) => c.id, mention) : tiedAll;
  let chosen = picked ?? (tied.length === 1 ? tied[0] : void 0);
  if (!chosen) out.clarifications.push({ kind: "metric", mention, question: `"${mention}" can mean more than one thing here. Which do you want?`, interpretations: tied.map((c) => ({ id: c.id, label: ont.metrics[c.id].label ?? humanize(c.id), definition: metricText(ont, c.id) })) });
  if (!chosen) return { ...out, status: "ambiguous", reason: "ambiguous_metric" };
  let metricId = chosen.id;
  let metric = ont.metrics[metricId];
  let whereGroup;
  if (/(?<![a-z0-9])how much(?![a-z0-9])/.test(s) && !/(?<![a-z0-9])how many(?![a-z0-9])/.test(s) && metric.agg === "count" && !metric.joins?.length) {
    const hm = howMuch(ont, metricId, s, choices);
    if (hm.clarification) return { ...out, status: "ambiguous", reason: "ambiguous_how_much", clarifications: [hm.clarification], interpretation: out.interpretation };
    if (hm.unanswerable) return { ...out, status: "unanswerable", reason: "no_sum_metric", missing: [hm.unanswerable], interpretation: out.interpretation };
    if (hm.metric) {
      out.interpretation.push(`"how much" asks for a quantity: ${hm.metric} (${metricText(ont, hm.metric)}) instead of the row count ${metricId} ("how many" would count rows)`);
      metricId = hm.metric;
      metric = ont.metrics[metricId];
    }
    if (hm.where?.clarification) return { ...out, status: "ambiguous", reason: "ambiguous_where", clarifications: [hm.where.clarification], interpretation: out.interpretation };
    if (hm.where?.dimension) whereGroup = hm.where.dimension;
    else if (hm.where?.note) out.interpretation.push(hm.where.note);
    for (const m of view().matchAll(/(?<![a-z0-9])(?:in stock|on hand)(?![a-z0-9])/g)) consume(m.index, m.index + m[0].length);
  } else if (/(?<![a-z0-9])how much(?![a-z0-9])/.test(s) && !/(?<![a-z0-9])how many(?![a-z0-9])/.test(s)) {
    const w = whereOf(ont, metric.base, s, choices);
    if (w?.clarification) return { ...out, status: "ambiguous", reason: "ambiguous_where", clarifications: [w.clarification], interpretation: out.interpretation };
    if (w?.dimension) whereGroup = w.dimension;
    else if (w?.note) out.interpretation.push(w.note);
  }
  for (const i of chosen.idx) consume(toks0[i].start, toks0[i].end);
  for (const [a, b] of negs0) if (a !== b && chosen.idx.includes(b)) consume(toks0[a].start, toks0[a].end);
  if (exists) consume(subject.start, subject.end);
  let unsummed;
  if ((metric.agg === "count" || metric.agg === "count_distinct") && !howMuchAsked) {
    const nums = reachableDimensions(ont, metricId).filter((id) => ont.dimensions[id].type === "number" && !hasFlagName(ont.dimensions[id]));
    const nounWords = new Set(Object.entries(ont.entities).flatMap(([id, e]) => [humanize(id), ...e.synonyms ?? []].map((x) => x.toLowerCase())));
    const words3 = [...new Set(nums.flatMap((id) => dimWords(ont, id)))].filter((w) => !nounWords.has(w)).sort((a, b) => b.length - a.length);
    const W = words3.map(escRe).join("|");
    const found = words3.length ? new RegExp(`(?<![a-z0-9])(?:(?:total|sum)(?:\\s+(?:of|for))?(?:\\s+(?:the|all|our|their|a|an))?\\s+(${W})|(${W})\\s+(?:total|sum))(?![a-z0-9])`).exec(view()) : null;
    if (found && !(counting && /^\s*(?:is\s+)?(?:(?:over|under|above|below|between|at least|at most|more than|less than)(?![a-z])|[=]|-?\d)/.test(view().slice(found.index + found[0].length)))) {
      const word2 = found[1] ?? found[2];
      const dims = nums.filter((id) => dimWords(ont, id).includes(word2));
      const same2 = (a, b) => JSON.stringify(a ?? []) === JSON.stringify(b ?? []);
      const sums = dims.length === 1 ? Object.entries(ont.metrics).filter(([, m]) => m.agg === "sum" && m.base === metric.base && m.expr === `${ont.dimensions[dims[0]].entity}.${ont.dimensions[dims[0]].column}` && same2(m.where, metric.where) && same2(m.joins, metric.joins)).map(([id]) => id) : [];
      const sum = sums.find((id) => /_total$/.test(id)) ?? (sums.length === 1 ? sums[0] : void 0);
      const column = ont.dimensions[dims[0]].column;
      if (sum && !exists && !picked) {
        out.interpretation.push(`"${found[0]}" asks for the column added up: ${sum} (${metricText(ont, sum)}) instead of the row count ${metricId}`);
        (out.reads ??= []).push(`"${found[0]}" is the sum of ${column}.`);
        metricId = sum;
        metric = ont.metrics[sum];
      } else unsummed = { start: found.index, end: found.index + found[0].length, message: `"total" is not read: no definition here sums ${dimLabel(ont, dims[0])} for what this question counts, and a number of rows is not that total` };
    }
  }
  let metricToks = chosen.idx.map((i) => toks0[i]);
  let complemented;
  let noRest;
  {
    const idx = [...chosen.idx].sort((a, b) => a - b);
    const lo = idx[0];
    const hi = idx[idx.length - 1];
    if (metric.agg === "count" && metric.where?.length && !exists && !whereGroup && !howMuchAsked && lo !== void 0 && hi !== void 0 && hi - lo === idx.length - 1 && (!subject || subject.entity === metric.base) && !allToks.some((t) => t.t === "and" || t.t === "or" || t.t === "nor") && !s.includes(",")) {
      const said = idx.map((i) => stem(toks0[i].t)).join(" ");
      const exactly = [...metric.synonyms, ...metric.label ? [metric.label] : []].some((x) => tokenize(x.toLowerCase()).map(stem).join(" ") === said);
      const column = idx.some((i) => namedBy(toks0[i].t).length > 0);
      let k = lo - 1;
      while (k >= 0 && ["a", "an", "the", "any"].includes(toks0[k].t)) k--;
      const neg = [...negs0].find(([, b]) => b === k);
      const word2 = neg ? toks0[neg[0]].t : "";
      if (exactly && !column && neg && negs0.size === 1 && (["not", "no", "without", "except", "excluding", "other"].includes(word2) || toks0[neg[1]].t === "t")) {
        const start = toks0[neg[0]].start;
        const end = toks0[hi].end;
        const phrase = s.slice(start, end);
        const got = baseFor(start, end, metric.base);
        if (got.clarification) return askNoun(got.clarification);
        const c = got.metric ? complementOf(ont, got.metric, metricId) : void 0;
        const name = (id) => ont.metrics[id].label ?? humanize(id);
        if (c?.filter && (!time || ont.metrics[got.metric].time === metric.time)) {
          complemented = { id: metricId, filter: c.filter, start, end };
          const was = metricId;
          metricId = got.metric;
          metric = ont.metrics[metricId];
          metricToks = [];
          consume(start, end);
          for (const t of allToks) if (t.start >= start && t.end <= end) words2.content.delete(t.start);
          const values = (Array.isArray(c.filter.value) ? c.filter.value : [c.filter.value]).join(", ");
          out.interpretation.push(`"${phrase}" -> the rows of "${name(metricId)}" but those of "${name(was)}": ${c.filter.dimension} is not ${values} (rows with no value are counted)`);
        } else if (c?.extra === 0) noRest = { start, end, message: got.metric === metricId ? `"${phrase}" leaves nothing to count: "${name(metricId)}" is the very count the question asks about` : `"${phrase}" leaves nothing to count: every row of "${name(got.metric)}" already meets "${name(metricId)}"` };
        else if (c && c.extra > 1) noRest = { start, end, message: `the negation "${toks0[neg[0]].t}" is not supported before "${name(metricId)}": that definition has ${c.extra} conditions of its own beyond "${name(got.metric)}", and "not" is applied to one condition only` };
      }
    }
  }
  let phraseAtom;
  if (allToks.some((t) => t.t === "or" && free(t.start, t.end)) && metric.where?.length && isCount(metricId)) {
    const same2 = (a, b) => JSON.stringify(a) === JSON.stringify(b);
    const plainer = Object.entries(ont.metrics).filter(([id, b]) => id !== metricId && b.base === metric.base && b.agg === metric.agg && same2(b.expr, metric.expr) && (b.where?.length ?? 0) < metric.where.length && (b.where ?? []).every((w) => metric.where.some((x) => same2(x, w))) && (b.joins ?? []).every((j) => metric.joins?.includes(j))).sort((a, b) => (b[1].where?.length ?? 0) - (a[1].where?.length ?? 0))[0];
    const own = metricToks.filter((t) => !nouns.some((n) => n.start === t.start && n.entity === metric.base));
    const extra = plainer ? metric.where.filter((w) => !(plainer[1].where ?? []).some((x) => same2(x, w))) : [];
    if (plainer && own.length && extra.length === 1) {
      phraseAtom = { start: Math.min(...own.map((t) => t.start)), end: Math.max(...own.map((t) => t.end)), filter: { dimension: extra[0].dimension, op: extra[0].op, value: extra[0].value } };
      metricId = plainer[0];
      metric = plainer[1];
      out.interpretation.push(`"${s.slice(phraseAtom.start, phraseAtom.end)}" -> the condition ${extra[0].dimension} ${extra[0].op} ${JSON.stringify(extra[0].value)} of the definition, so that "or" can join it`);
    }
  }
  out.definitions.push({ id: metricId, kind: "metric", definition: metricText(ont, metricId) });
  if (complemented) out.definitions.push({ id: complemented.id, kind: "metric", definition: `not (${metricText(ont, complemented.id)})` });
  const held = exact.filter((f) => f.id === metricId && metricToks.some((t) => inPhrase(f, t)));
  const heldAt = /* @__PURE__ */ new Set();
  for (const f of held) {
    consume(f.start, f.end);
    for (const t of allToks) if (inPhrase(f, t)) {
      heldAt.add(t.start);
      words2.content.delete(t.start);
    }
  }
  if (picked) out.interpretation.push(`"${mention}" interpreted as metric ${metricId} (your choice)`);
  const others = cands.filter((c) => c.id !== metricId && !tiedAll.some((t) => t.id === c.id));
  if (others.length) out.interpretation.push(`also matched but not used (one metric per question): ${others.map((c) => c.id).join(", ")}`);
  if (metric.agg === "count" || metric.agg === "count_distinct" || metric.agg === "sum") for (const m of view().matchAll(/(?<![a-z0-9])(?:number|count|amount|quantity)\s+of(?![a-z0-9])/g)) {
    const before = tokOffsets(s.slice(0, m.index)).pop()?.t;
    if (!before || STOP.has(before) || FILLER.has(before)) consume(m.index, m.index + m[0].length);
  }
  const reach = reachableDimensions(ont, metricId);
  const dimOf = (id) => ont.dimensions[id];
  const sure = new Set(reachableDimensions(ont, metricId, { reviewedOnly: true }));
  const prefer = (xs, id) => {
    const f = xs.filter((x) => sure.has(id(x)));
    return f.length ? f : xs;
  };
  const filters = [];
  const groupBy = [];
  const problems = [];
  const loose = [];
  const lose = (a, b) => {
    const inCode = codes.filter((c) => c.start >= a && c.end <= b);
    for (const c of inCode) loose.push({ start: c.start, word: c.text });
    for (const t of allToks) if (t.start >= a && t.end <= b && !stopped(t) && !inCode.some((c) => t.start >= c.start && t.end <= c.end)) loose.push({ start: t.start, word: t.t });
    consume(a, b);
  };
  const problem = (kind, message, a, b) => {
    problems.push({ kind, message });
    lose(a, b);
  };
  let whereSpan;
  if (noRest) problem("negation", noRest.message, noRest.start, noRest.end);
  if (unsummed) {
    loose.push({ start: unsummed.start, word: "total" });
    problem("operator", unsummed.message, unsummed.start, unsummed.end);
  }
  if (whereGroup) {
    groupBy.push(whereGroup);
    const wi = s.search(/(?<![a-z0-9])where(?![a-z0-9])/);
    if (wi >= 0) {
      consume(wi, wi + 5);
      whereSpan = [wi, wi + 5];
    }
    out.interpretation.push(`"where" -> grouped by ${whereGroup}`);
    out.definitions.push({ id: whereGroup, kind: "dimension", definition: `${dimOf(whereGroup).entity}.${dimOf(whereGroup).column}` });
  }
  if (time) {
    let timeDim = metric.time;
    const several = (metric.timeCandidates ?? []).filter((d) => ont.dimensions[d]?.type === "date");
    if (several.length > 1) {
      const entityWords = new Set(Object.keys(ont.entities).flatMap((e) => entityWordsOf(ont, e)));
      const said = allToks.filter((t) => !STOP.has(t.t) && (/ed$/.test(t.t) || !entityWords.has(stem(t.t))));
      const spoken = several.map((d) => ({ d, toks: said.filter((t) => dateColumnWords(dimOf(d).column).some((w) => verbRoot(w) === verbRoot(t.t))) })).filter((x) => x.toks.length);
      const chosenDate = ownEntry(choices, "time") ?? ownEntry(choices, timeText);
      if (chosenDate && several.includes(chosenDate)) {
        timeDim = chosenDate;
        for (const [k, t] of allToks.entries()) if (CHANGE_WORDS.has(t.t) && free(t.start, t.end) && !isStored(t.t) && !namedBy(t.t).length && !NEGATORS.has(allToks[k - 1]?.t ?? "")) {
          consume(t.start, t.end);
          out.interpretation.push(`"${t.t}" -> read as the ${dimLabel(ont, chosenDate)} (your choice)`);
        }
      } else if (spoken.length === 1) {
        timeDim = spoken[0].d;
        for (const t of spoken[0].toks) consume(t.start, t.end);
        out.interpretation.push(`"${spoken[0].toks[0].t}" -> the period is applied to ${timeDim}`);
      } else return { ...out, status: "ambiguous", reason: "ambiguous_time", clarifications: [{ kind: "dimension", mention: "time", question: `Which date does "${timeText}" mean?`, interpretations: several.map((d) => {
        const ask = dateRewording(question, timeText, dimOf(d).column);
        return { id: d, label: `${dimLabel(ont, d)}${ask ? `; ask: ${ask}` : ""}` };
      }) }] };
    }
    if (!timeDim) return { ...out, status: "unanswerable", reason: "no_time_dimension", missing: [`a time dimension for metric ${metricId} (its source has no date column)`], interpretation: out.interpretation };
    time = { ...time, dimension: timeDim };
    out.definitions.push({ id: "time", kind: "time", definition: `${time.label}: ${time.from} to ${time.to} inclusive on ${timeDim}` });
    const days = time.kind === "rolling_days" ? `, ${(Date.parse(time.to) - Date.parse(time.from)) / 864e5 + 1} calendar day(s), today included) in time zone ${zone}` : time.kind === "previous_days" ? `, today not included) in time zone ${zone}` : time.kind.startsWith("rolling_") ? ", today included)" : ")";
    out.interpretation.push(`time "${time.kind}" -> ${time.from}..${time.to} (inclusive${days}, resolved by code from now=${localNow.toISOString().slice(0, 10)}${ont.time?.defaultQuarter ? `; quarters default to ${ont.time.defaultQuarter}` : ""}`);
    if (!isUtc(zone) || /day|week/.test(time.kind)) out.interpretation.push(`time zone ${zone}: ${time.from}..${time.to} are calendar days there`);
  }
  const dayless = [];
  for (const m of view().matchAll(/(?<![a-z0-9])(?:last|past)\s+days?(?![a-z0-9])/g)) {
    dayless.push([m.index, m.index + m[0].length]);
    problem("operator", `"${m[0]}" is not supported: it can mean yesterday, today or the last 24 hours. Ask "today", "yesterday" or "in the last N days"`, m.index, m.index + m[0].length);
  }
  const numDims = reach.filter((id) => dimOf(id).type === "number");
  const numDimsAll = Object.keys(ont.dimensions).filter((id) => dimOf(id).type === "number");
  const wordsOf = new Map(numDimsAll.map((id) => [id, dimWords(ont, id)]));
  const allWords = [...new Set([...wordsOf.values()].flat())].sort((a, b) => b.length - a.length);
  const wordRe = allWords.length ? new RegExp(`(?:${allWords.map(escRe).join("|")})(?![a-z0-9])`) : void 0;
  const cons = [];
  {
    const v = view();
    const num = "(-?\\d+(?:\\.\\d+)?)";
    const unit = "(?:\\s*(in|mm|cm|ft)(?![a-z0-9]))?";
    const re = new RegExp(`(?<![a-z0-9])(${CMP.map((c) => escRe(c[0])).sort((a, b) => b.length - a.length).join("|")})\\s+${num}${unit}(?:\\s+and\\s+${num}${unit})?`, "g");
    for (const m of v.matchAll(re)) {
      const word2 = m[1];
      const spec = CMP.find((c2) => c2[0] === word2);
      if (spec[1] === "between" && m[4] === void 0) continue;
      if (spec[1] !== "between" && m[4] !== void 0) {
      }
      const start = m.index;
      let end = start + m[0].length;
      const c = { start, end, op: spec[1], word: word2, strict: spec[2], a: Number(m[2]), unit: m[3] ?? m[5] };
      if (spec[1] === "between") c.b = Number(m[4]);
      else if (m[4] !== void 0) {
        end = start + m[0].lastIndexOf(" and ");
        c.end = end;
      }
      const after = wordRe ? new RegExp(`^\\s*(?:tube\\s+|tubes\\s+)?(${wordRe.source})`).exec(v.slice(c.end)) : null;
      if (after) {
        c.dimWord = after[1];
        c.end += after[0].length;
      } else if (wordRe) {
        const before = new RegExp(`(${wordRe.source})\\s+(?:is\\s+|of\\s+)?$`).exec(v.slice(0, start));
        if (before) {
          c.dimWord = before[1];
          c.start = before.index;
        }
      }
      cons.push(c);
    }
    for (const m of v.matchAll(new RegExp(`(?<![a-z0-9.-])${num}\\s*(in|mm|cm|ft)(?![a-z0-9])\\s*(${wordRe?.source ?? "(?!)"})`, "g"))) {
      if (cons.some((c) => m.index >= c.start && m.index < c.end)) continue;
      cons.push({ start: m.index, end: m.index + m[0].length, op: "eq", word: "=", strict: false, a: Number(m[1]), unit: m[2], dimWord: m[3] });
    }
    cons.sort((x, y) => x.start - y.start);
  }
  for (const c of [...cons]) if (!c.dimWord && !c.unit) {
    cons.splice(cons.indexOf(c), 1);
    problem("operator", `"${c.word} ${c.a}" names no measurement to compare with (a count condition is not supported)`, c.start, c.end);
  }
  const consAtoms = [];
  if (complemented) consAtoms.push({ start: complemented.start, end: complemented.end, filters: [complemented.filter] });
  for (const c of cons) if (c.dimWord) c.dims = moreTrusted(prefer(numDims.filter((id) => wordsOf.get(id).includes(c.dimWord)), (x) => x), "dimension", (x) => x, c.dimWord);
  const unreachableWord = (w) => numDimsAll.find((id) => !numDims.includes(id) && wordsOf.get(id).includes(w));
  for (const [i, c] of cons.entries()) {
    if (c.dims?.length) continue;
    const nb = [cons[i + 1], cons[i - 1]].find((x) => x?.dims?.length);
    if (nb) {
      c.dims = nb.dims;
      continue;
    }
    const unitOk = numDims.filter((id) => !c.unit || dimOf(id).unit && ownEntry(UNIT_M, dimOf(id).unit) !== void 0);
    c.dims = prefer(unitOk, (x) => x);
  }
  for (const c of cons) {
    const dims = c.dims ?? [];
    const phrase = `${c.word} ${c.a}${c.unit ? " " + c.unit : ""}${c.b !== void 0 ? " and " + c.b : ""}${c.dimWord ? " " + c.dimWord : ""}`;
    if (!dims.length) {
      const un = c.dimWord ? unreachableWord(c.dimWord) : void 0;
      if (un) return { ...out, status: "unanswerable", reason: "dimension_not_reachable", missing: [`dimension ${un} ("${c.dimWord}") is not reachable from metric ${metricId}`], interpretation: out.interpretation };
      return { ...out, status: "unanswerable", reason: "dimension_unknown", missing: [`a measurement to apply "${phrase}" to (no numeric dimension is reachable from metric ${metricId})`], interpretation: out.interpretation };
    }
    let dim = dims.length === 1 ? dims[0] : void 0;
    if (!dim) {
      const pick2 = ownEntry(choices, phrase) ?? ownEntry(choices, `${c.a}`);
      dim = dims.find((d) => d === pick2);
      if (!dim) {
        out.clarifications.push({ kind: "dimension", mention: phrase, question: `"${phrase}" could apply to more than one measurement. Which one?`, interpretations: dims.map((d) => ({ id: d, label: `${d} (${dimOf(d).unit ?? "no unit"})`, definition: dimOf(d).description })) });
        continue;
      }
    }
    const firstFilter = filters.length;
    const du = dimOf(dim).unit;
    const conv = (n) => c.unit && du && ownEntry(UNIT_M, c.unit) && ownEntry(UNIT_M, du) && c.unit !== du ? Math.round(n * UNIT_M[c.unit] / UNIT_M[du] * 1e6) / 1e6 : n;
    const a = conv(c.a);
    const b = c.b !== void 0 ? conv(c.b) : void 0;
    const col = dim;
    const uTxt = du ?? "";
    const note = (t) => {
      out.interpretation.push(t);
    };
    const conversion = c.unit && du && c.unit !== du ? ` (${c.a} ${c.unit} = ${a} ${du})` : "";
    if (c.op === "between") {
      filters.push({ dimension: col, op: "gte", value: Math.min(a, b) }, { dimension: col, op: "lte", value: Math.max(a, b) });
      note(`${col} >= ${Math.min(a, b)} AND ${col} <= ${Math.max(a, b)} ${uTxt} (inclusive: "between" includes both ends)${conversion}`);
    } else if (c.op === "eq") {
      filters.push({ dimension: col, op: "eq", value: a });
      note(`${col} = ${a} ${uTxt}${conversion}`);
    } else {
      filters.push({ dimension: col, op: c.op, value: a });
      const sym = { gt: ">", gte: ">=", lt: "<", lte: "<=" }[c.op];
      note(`${col} ${sym} ${a} ${uTxt} (${c.strict ? "strict" : "inclusive"}: "${c.word}" ${c.strict ? "excludes" : "includes"} the boundary value)${conversion}`);
    }
    if (!out.definitions.some((d) => d.id === col)) out.definitions.push({ id: col, kind: "dimension", definition: `${dimOf(col).entity}.${dimOf(col).column}${du ? ` [${du}]` : ""}` });
    consAtoms.push({ start: c.start, end: c.end, filters: filters.splice(firstFilter) });
  }
  for (const c of cons) consume(c.start, c.end);
  for (const m of s.matchAll(/(?<![a-z0-9._/-])-\d+(?:\.\d+)?/g)) if (free(m.index, m.index + m[0].length)) problem("operator", `"${m[0]}" is not supported here: a negative number is read only after a comparison with a number column ("under -5")`, m.index, m.index + m[0].length);
  const keyed = [];
  const addGroup = (g, word2) => {
    const d = dimOf(g);
    if (d.entity !== metric.base && (/(^|_)(name|title|label)$/i.test(d.column) || d.column === d.entity) && entityPhrases.some((p) => p.id === d.entity && p.words.join(" ") === tokenize(word2).map(stem).join(" ")) && !keyed.includes(g)) keyed.push(g);
    if (!groupBy.includes(g)) {
      groupBy.push(g);
      out.interpretation.push(`grouped by ${g}`);
      out.definitions.push({ id: g, kind: "dimension", definition: `${dimOf(g).entity}.${dimOf(g).column}` });
    }
  };
  const groupSpans = whereSpan ? [whereSpan] : [];
  {
    const gdims = reach.filter((id) => dimOf(id).type !== "date");
    const gwords = new Map(gdims.map((id) => [id, groupWords(ont, id)]));
    const all = [...new Set([...gwords.values()].flat())].sort((a, b) => b.length - a.length);
    if (all.length) {
      const v = view();
      const re = new RegExp(`(?<![a-z0-9])(?:${BY})\\s+(?:(?:the|a|an)\\s+)?(${all.map(escRe).join("|")})(?![a-z0-9])`, "g");
      for (const m of v.matchAll(re)) {
        const hits = moreTrusted(prefer(gdims.filter((id) => gwords.get(id).includes(m[1])), (x) => x), "dimension", (x) => x, m[1]);
        consume(m.index, m.index + m[0].length);
        groupSpans.push([m.index, m.index + m[0].length]);
        const g = hits.length === 1 ? hits[0] : hits.find((d) => d === (ownEntry(choices, m[1]) ?? ownEntry(choices, `by ${m[1]}`)));
        if (!g) {
          out.clarifications.push({ kind: "dimension", mention: `by ${m[1]}`, question: `Group by which "${m[1]}"?`, interpretations: hits.map((d) => ({ id: d, label: d })) });
          continue;
        }
        addGroup(g, m[1]);
        for (let end = m.index + m[0].length; ; ) {
          const next = new RegExp(`^\\s*(?:(?:,\\s*)?and\\s+(?:then\\s+)?(?:(?:by|per)\\s+)?|,\\s*)(?:(?:the|a|an)\\s+)?(${all.map(escRe).join("|")})(?![a-z0-9])`).exec(view().slice(end));
          if (!next) break;
          const more = moreTrusted(prefer(gdims.filter((id) => gwords.get(id).includes(next[1])), (x) => x), "dimension", (x) => x, next[1]);
          const h = more.length === 1 ? more[0] : more.find((d) => d === (ownEntry(choices, next[1]) ?? ownEntry(choices, `by ${next[1]}`)));
          consume(end, end + next[0].length);
          groupSpans.push([end, end + next[0].length]);
          end += next[0].length;
          if (h) addGroup(h, next[1]);
          else out.clarifications.push({ kind: "dimension", mention: `by ${next[1]}`, question: `Group by which "${next[1]}"?`, interpretations: more.map((d) => ({ id: d, label: d })) });
        }
      }
    }
    const entWords = [...new Set(Object.entries(ont.entities).flatMap(([id, e]) => [humanize(id), ...e.synonyms ?? []].map((x) => x.toLowerCase())))].sort((a, b) => b.length - a.length);
    if (entWords.length) for (const m of view().matchAll(new RegExp(`(?<![a-z0-9])(?:${BY})\\s+(?:(?:the|a|an)\\s+)?(${entWords.map(escRe).join("|")})(?![a-z0-9])`, "g"))) {
      const ents = Object.entries(ont.entities).filter(([id, e]) => [humanize(id), ...e.synonyms ?? []].some((x) => x.toLowerCase() === m[1])).map(([id]) => id);
      const names2 = prefer(gdims.filter((id) => ents.includes(dimOf(id).entity) && dimOf(id).type === "string" && /(^|_)(name|title|label)$/i.test(dimOf(id).column)), (x) => x);
      const from = m.index + m[0].length - m[1].length;
      if (names2.length === 1) {
        addGroup(names2[0], m[1]);
        consume(m.index, m.index + m[0].length);
        groupSpans.push([m.index, m.index + m[0].length]);
      } else {
        for (const t of allToks) if (t.start >= from && t.end <= m.index + m[0].length) loose.push({ start: t.start, word: t.t });
        consume(m.index, m.index + m[0].length);
      }
    }
  }
  const valueDims2 = reach.filter((id) => linker.has(id));
  const linkedAll = Object.keys(ont.dimensions).filter((id) => linker.has(id) && dimOf(id).type !== "date");
  const mentions = [];
  const byTrust = (hs, text) => new Set(hs.map((h) => h.d)).size > 1 ? moreTrusted(hs, "dimension", (h) => h.d, text) : hs;
  const exactHits = (dims, text) => {
    const hit = (t) => dims.flatMap((d) => linker.lookup(d, t).filter((cl) => asWritten(cl, t)).map((cl) => ({ d, cl })));
    const as = hit(text);
    const last = text.split(" ").pop();
    return as.length || stem(last) === last ? as : hit(text.slice(0, -1));
  };
  const chosenValue = (dims, text) => {
    const id = ownEntry(choices, text);
    const at = id?.indexOf("=") ?? -1;
    if (!id || at < 0 || id.startsWith("not:")) return void 0;
    const d = id.slice(0, at);
    const label = id.slice(at + 1);
    if (!dims.includes(d)) return void 0;
    const last = text.split(" ").pop();
    for (const t of [text, ...stem(last) === last ? [] : [text.slice(0, -1)], `${text}s`]) {
      const cl = linker.lookup(d, t).find((x) => x.label === label && asWritten(x, t));
      if (cl) return { d, cl };
    }
    return void 0;
  };
  const partialHits = (dims, text) => dims.flatMap((d) => linker.lookupPartial(d, text).map((cl) => ({ d, cl })));
  const codeHits = (dims, text) => dims.flatMap((d) => linker.lookupCode(d, text).map((cl) => ({ d, cl })));
  const tiedBy = (d, x) => Object.values(ont.joins ?? {}).some((j) => !j.unreviewed && j.on.some((o) => j.from === dimOf(d).entity && j.to === dimOf(x).entity && o.left === dimOf(d).column && o.right === dimOf(x).column || j.to === dimOf(d).entity && j.from === dimOf(x).entity && o.right === dimOf(d).column && o.left === dimOf(x).column));
  const siblings = (dims) => linkedAll.filter((x) => !dims.includes(x) && dims.some((d) => tiedBy(d, x)));
  const otherSpellings = (cl) => [...cl.raws].filter((r) => r !== cl.label).length ? ` (also stored as: ${[...cl.raws].filter((r) => r !== cl.label).slice(0, 6).join(", ")})` : "";
  const addExact = (found, text, start, end, cueStart) => {
    const typed = asTyped(s.slice(start, end));
    const written = (h) => [h.cl.label, ...h.cl.raws].some((r) => asTyped(r) === typed);
    const hits = found.length < 2 || ownEntry(choices, text) !== void 0 ? found : found.filter((h) => written(h) || !found.some((x) => x.d === h.d && written(x)));
    const pick2 = hits.length === 1 ? hits[0] : hits.find((h) => `${h.d}=${h.cl.label}` === ownEntry(choices, text));
    if (!pick2) {
      out.clarifications.push({ kind: "value", mention: text, question: `"${text}" matches more than one value. Which do you mean?`, interpretations: hits.map((h) => ({ id: `${h.d}=${h.cl.label}`, label: `${h.cl.label} (${h.d})` })) });
      return void 0;
    }
    const note = `"${text}" -> ${pick2.d} = ${pick2.cl.label}${otherSpellings(pick2.cl)}`;
    out.interpretation.push(note);
    const def = { id: `${pick2.d}=${pick2.cl.label}`, kind: "value", definition: `${pick2.d} IN [${[...pick2.cl.raws].slice(0, 8).join(", ")}]` };
    out.definitions.push(def);
    const m = { start, end, ...cueStart !== void 0 ? { cueStart } : {}, dim: pick2.d, labels: [pick2.cl.label], text, def, notes: [note] };
    mentions.push(m);
    return m;
  };
  const addPartial = (part, text, words3, start, end, cueStart) => {
    const d = part[0].d;
    const labels = [...new Set(part.map((h) => h.cl.label))];
    const said = ownEntry(choices, text);
    const one = part.find((h) => `${h.d}=${h.cl.label}` === said);
    if (one) {
      addExact([one], text, start, end, cueStart);
      return;
    }
    const once = [...new Set(tokenize(text))].join(" ");
    const whole = once !== text && part.every((h) => [h.cl.label, ...h.cl.raws].some((r) => tokenize(String(r).toLowerCase()).join(" ") === once));
    const plain2 = !whole && said !== `${d}~${text}` ? onlyReading(linker, d, text) : void 0;
    if (plain2 !== void 0) (out.reads ??= []).push(`"${original(text)}" read as the stored value "${plain2}".`);
    else if (!whole && said !== `${d}~${text}`) {
      const c = {
        kind: "value",
        mention: text,
        question: `No ${dimLabel(ont, d)} is "${text}"; it is only a part of ${labels.length === 1 ? "a stored value" : "stored values"}. Which do you mean?`,
        interpretations: [...part.map((h) => ({ id: `${d}=${h.cl.label}`, label: `${h.cl.label} (${d})` })), ...labels.length > 1 ? [{ id: `${d}~${text}`, label: `any of the ${labels.length} values that hold ${words3 > 1 ? "these words" : "this word"} (${labels.slice(0, 6).join(", ")}${labels.length > 6 ? ", \u2026" : ""})` }] : []]
      };
      MUST_ASK.add(c);
      out.clarifications.push(c);
    }
    const note = `"${text}" -> ${d} in [${labels.slice(0, 6).join(", ")}${labels.length > 6 ? ", \u2026" : ""}] (${labels.length} value${labels.length === 1 ? "" : "s"} containing ${words3 > 1 ? "all of these words" : "this word"}, not an exact match)`;
    out.interpretation.push(note);
    const def = { id: `${d}~${text}`, kind: "value", definition: `${d} values containing "${text}": ${labels.slice(0, 8).join(", ")}` };
    out.definitions.push(def);
    mentions.push({ start, end, ...cueStart !== void 0 ? { cueStart } : {}, dim: d, labels, text, def, notes: [note] });
  };
  const listValues = (dims) => {
    const all = [...new Set(dims.flatMap((d) => linker.clusters(d).map((c) => c.label)))].sort();
    return all.length ? `${all.slice(0, 12).join(", ")}${all.length > 12 ? `, \u2026 (${all.length} in all)` : ""}` : "(no values in the data)";
  };
  const noSuch = (label, value, dims) => `no such ${label}: "${original(value)}" (no definition or value for it)${dims.length ? `; known ${label} values: ${listValues(dims)}` : ""}`;
  const exactWordAt = /* @__PURE__ */ new Set();
  for (const [i, t] of allToks.entries()) if ((t.t === "exactly" || t.t === "exact") && free(t.start, t.end)) {
    let j = i + 1;
    while (allToks[j] && skippable(allToks[j].t)) j++;
    if (allToks[j]) exactWordAt.add(allToks[j].start);
  }
  const cues = cuePhrases(ont, (d) => linker.has(d));
  const flagged = [];
  const claimed = held.map((f) => [f.start, f.end]);
  {
    const IDIOMS = /* @__PURE__ */ new Set(["in total", "in all", "all in all", "so far", "at all", "of course"]);
    const counted = (ont.entities[metric.base].synonyms ?? []).find((x) => x.endsWith("s")) ?? humanize(metric.base);
    const ask = (from, to, tail) => {
      let before = s.slice(0, from).trimEnd();
      if (tail) before = before.replace(/(?<![a-z0-9])(?<!(?:number|count) )(?:in|from|for|of|at|on)$/, "").trimEnd();
      let rest = `${before} ${s.slice(to).trimStart()}`.replace(/[?.!]+\s*$/, "").replace(/\s+/g, " ").trim();
      for (let was = ""; was !== rest; ) {
        was = rest;
        rest = rest.replace(/\s+(?:(?:have|has|had|did|do|does|can|could|would|will)\s+(?:we|you|i|they)(?:\s+been)?|(?:that|which)\s+(?:are|were|is|was|have been|has been)|(?:have|has) been|are there|were there|(?:that|which) (?:have|has)|are|were|is|was|be|been|not|we|you|they|with|having|in|and|or|all)$/, "");
      }
      return `${rest}${tail ? ` ${tail}` : ""}`;
    };
    for (const [i, t] of allToks.entries()) for (let n = 3; n >= 1; n--) {
      const last = allToks[i + n - 1];
      const next = allToks[i + n];
      if (!last || !next || !free(t.start, next.end) || next.t !== "yes" && next.t !== "no" || codeTokens.has(next.start)) continue;
      const name = allToks.slice(i, i + n).map((x) => stem(x.t)).join(" ");
      const d = reach.filter((id) => names.get(id).some((p) => p.join(" ") === name) && flagLike(id) && (!linker.has(id) || linker.lookup(id, next.t).length > 0 || linker.columnKind(id)?.kind === "yesno"));
      if (d.length !== 1) continue;
      consume(t.start, next.end);
      claimed.push([t.start, next.end]);
      flagged.push({ start: t.start, end: next.end, dim: d[0], yes: next.t === "yes", taken: true });
      break;
    }
    const seen = /* @__PURE__ */ new Set();
    const spans = [...new Set(inValue.values()), ...allToks.filter((t) => !inValue.has(t.start) && (listed(t.t) || isStored(t.t) && flagsNamed(t.t).length > 0)).map((t) => ({ start: t.start, end: t.end, text: t.t }))].sort((a, b) => a.start - b.start);
    for (const x of spans) {
      if (heldAt.has(x.start)) continue;
      const phrase = inValue.has(x.start);
      const usedByMetric = metricToks.some((t) => t.start === x.start);
      if (!usedByMetric && (!free(x.start, x.end) || !phrase && listed(x.text) && !words2.content.has(x.start))) continue;
      const w = x.text;
      if (!phrase && naming(allToks.findIndex((t) => t.start === x.start))) continue;
      const before = view().slice(0, x.start);
      const after = view().slice(x.end);
      if (cues.some((q2) => q2.dims.some((d) => valueDims2.includes(d)) && (new RegExp(`(?<![a-z0-9])${escRe(q2.phrase)}\\s+(?:(?:is|=|:)\\s*)?$`).test(before) || q2.suffix && new RegExp(`^\\s+${escRe(q2.phrase)}(?![a-z0-9])`).test(after) && q2.dims.some((d) => valueDims2.includes(d) && holds(d, w))))) continue;
      const vals = valueDims2.filter((d) => phrase ? linker.lookup(d, w).length > 0 : codeWritten.has(w) ? linker.lookup(d, w).some((cl) => asWritten(cl, w)) : holds(d, w));
      const unlisted = phrase ? [] : (linker.holders(w) ?? []).filter((d) => reach.includes(d));
      const flags = phrase ? reach.filter((d) => names.get(d).some((p) => p.join(" ") === tokenize(w).map(stem).join(" ")) && flagLike(d)) : flagsNamed(w).filter((d) => reach.includes(d) && linker.columnKind(d)?.kind !== "unreadable");
      const rest = phrase && NEGATORS.has(tokenize(w)[0] ?? "") ? tokenize(w).slice(1).join(" ") : "";
      const notValues = rest ? valueDims2.flatMap((d) => linker.lookup(d, rest).map((cl) => ({ d, cl }))) : [];
      const notFlags = rest ? reach.filter((d) => names.get(d).some((p) => p.join(" ") === rest.split(" ").map(stem).join(" ")) && flagLike(d)) : [];
      const stored = vals.length > 0 || unlisted.length > 0;
      if (!stored && !flags.length) continue;
      const others2 = !stored || phrase ? [] : namedBy(w).filter((d) => reach.includes(d) && !flags.includes(d) && !vals.includes(d) && !unlisted.includes(d));
      const definition = usedByMetric && definitionsNamed(w).includes(metricId);
      if (usedByMetric && !definition) continue;
      const grammatical = !usedByMetric && (words2.both.has(x.start) || alsoGrammar.has(x.start) || phrase && IDIOMS.has(w));
      const two = stored && (flags.length > 0 || others2.length > 0 || grammatical || definition || notValues.length > 0 || notFlags.length > 0) || flags.length > 0 && (grammatical || definition) || flags.length > 1;
      if (!two) {
        if (!stored && flags.length === 1) flagged.push({ start: x.start, end: x.end, dim: flags[0], yes: true });
        continue;
      }
      let from = x.start;
      let negated = false;
      {
        let i = allToks.findIndex((t) => t.start === x.start) - 1;
        while (i >= 0 && ["been", "being", "be", "yet", "even", "ever"].includes(allToks[i].t)) i--;
        if (i >= 0 && NEGATORS.has(allToks[i].t)) {
          negated = true;
          from = allToks[i].start;
        }
      }
      if (excluded(x.start)) negated = true;
      if (!negated && reached.has(x.start)) {
        negated = true;
        from = allToks[reached.get(x.start)].start;
      }
      const valueRead = [...vals.map((d) => ({ d, label: linker.lookup(d, w)[0]?.label ?? linker.lookup(d, w.slice(0, -1))[0]?.label ?? w })), ...unlisted.map((d) => ({ d, label: w }))];
      const readings = [
        ...valueRead.map((v) => ({ id: `${v.d}=${v.label}`, label: `the value "${v.label}" of ${v.d}; ask: ${ask(from, x.end, `${negated ? "without" : "with"} ${dimLabel(ont, v.d)} ${v.label}`)}`, definition: `${dimOf(v.d).entity}.${dimOf(v.d).column}` })),
        ...flags.map((d) => ({ id: `${d}=yes`, label: `the yes/no column ${d}; ask: ${ask(from, x.end, `with ${humanize(dimOf(d).column)} ${negated ? "no" : "yes"}`)}`, definition: `${dimOf(d).entity}.${dimOf(d).column}` })),
        ...notValues.map((v) => ({ id: `not:${v.d}=${v.cl.label}`, label: `not the value "${v.cl.label}" of ${v.d}; ask: ${ask(from, x.end, `without ${dimLabel(ont, v.d)} ${v.cl.label}`)}`, definition: `${dimOf(v.d).entity}.${dimOf(v.d).column}` })),
        ...notFlags.map((d) => ({ id: `${d}=no`, label: `the yes/no column ${d}, its "no" rows; ask: ${ask(from, x.end, `with ${humanize(dimOf(d).column)} no`)}`, definition: `${dimOf(d).entity}.${dimOf(d).column}` })),
        ...others2.map((d) => ({ id: d, label: `the column ${d}, which is no condition by itself; to group by it, ask: ${ask(from, x.end, `by ${w}`)}`, definition: `${dimOf(d).entity}.${dimOf(d).column}` })),
        ...definition ? [{ id: `metric:${metricId}`, label: `the definition "${w}" (${metricId}); answer with choices`, definition: metricText(ont, metricId) }] : [],
        ...grammatical ? [{ id: "grammar", label: `no condition: "${w}" is only part of the sentence; ask: ${ask(x.start, x.end, "") || `how many ${counted}`}`, definition: void 0 }] : []
      ];
      const pick2 = readings.find((r) => r.id === ownEntry(choices, w));
      if (pick2) {
        const taken = () => {
          consume(negated ? from : x.start, x.end);
          claimed.push([negated ? from : x.start, x.end]);
          for (const t of allToks) if (t.start >= x.start && t.end <= x.end) pinned.add(t.start);
        };
        if (pick2.id === "grammar" || pick2.id.startsWith("metric:")) {
          for (const t of allToks) if (t.start >= x.start && t.end <= x.end) words2.content.delete(t.start);
          consume(x.start, x.end);
          if (LIMITERS.has(w)) claimed.push([x.start, x.end]);
          out.interpretation.push(`"${w}" read as ${pick2.id === "grammar" ? "grammar" : "the definition"} (your choice)`);
          continue;
        }
        if (flags.some((d) => `${d}=yes` === pick2.id)) {
          taken();
          flagged.push({ start: negated ? from : x.start, end: x.end, dim: pick2.id.slice(0, -4), yes: !negated, taken: true });
          continue;
        }
        if (notFlags.some((d) => `${d}=no` === pick2.id)) {
          taken();
          flagged.push({ start: x.start, end: x.end, dim: pick2.id.slice(0, -3), yes: false, taken: true });
          continue;
        }
        const not = notValues.find((r) => `not:${r.d}=${r.cl.label}` === pick2.id);
        if (not) {
          taken();
          const m = addExact([not], rest, x.start, x.end);
          if (m) {
            m.negated = true;
            m.from = x.start;
          }
          continue;
        }
        const v = valueRead.find((r) => `${r.d}=${r.label}` === pick2.id);
        if (v) {
          const cl = linker.lookup(v.d, v.label)[0];
          if (cl) {
            taken();
            const m = addExact([{ d: v.d, cl }], w, x.start, x.end);
            if (m && negated) {
              m.negated = true;
              m.from = from;
            }
          }
          continue;
        }
        consume(x.start, x.end);
        addGroup(pick2.id, w);
        continue;
      }
      consume(x.start, x.end);
      if (seen.has(w)) continue;
      seen.add(w);
      out.clarifications.push({ kind: "value", mention: w, question: `"${w}" can be read in more than one way here. Which do you mean?`, interpretations: readings.map((r) => ({ id: r.id, label: r.label, ...r.definition ? { definition: r.definition } : {} })) });
    }
  }
  for (const l of literalAt) {
    const inside2 = allToks.filter((t) => t.start >= l.start && t.end <= l.end);
    if (!inside2.length) continue;
    const cue = cues.map((q2) => ({ q: q2, m: new RegExp(`(?<![a-z0-9])${escRe(q2.phrase)}\\s+(?:(?:is|=|:)\\s*)?$`).exec(s.slice(0, l.start)) })).find((x) => x.m && l.hits.some((h) => x.q.dims.includes(h.d)));
    const own = prefer(cue ? l.hits.filter((h) => cue.q.dims.includes(h.d)) : l.hits, (h) => h.d);
    const hits = byTrust(own.filter((h) => valueDims2.includes(h.d)).length ? own.filter((h) => valueDims2.includes(h.d)) : own, l.text);
    if (cue) consume(cue.m.index, l.start);
    addExact(hits, l.text.toLowerCase(), inside2[0].start, l.end, cue ? cue.m.index : void 0);
  }
  const codeDimsUsed = [];
  const codeDims = valueDims2.length ? valueDims2 : [];
  for (const c of codes) {
    const before = s.slice(0, c.start);
    const cue = cues.map((q2) => ({ q: q2, m: new RegExp(`(?<![a-z0-9])${escRe(q2.phrase)}\\s+(?:(?:is|=|:)\\s*)?$`).exec(before) })).find((x) => x.m && x.q.dims.some((d) => valueDims2.includes(d)));
    const dims = cue ? cue.q.dims.filter((d) => valueDims2.includes(d)) : codeDims;
    const start = cue ? cue.m.index : c.start;
    const hits = byTrust(prefer(codeHits(dims, c.text), (h) => h.d), c.text);
    if (hits.length) {
      if (cue) consume(start, c.start);
      const m = addExact(hits, c.text, c.start, c.end, cue ? start : void 0);
      if (m) codeDimsUsed.push(m.dim);
      continue;
    }
    const side = codeHits(siblings(dims), c.text);
    const target = side.length ? dims.find((d) => siblings([side[0].d]).includes(d)) : void 0;
    if (target) {
      if (cue) consume(start, c.start);
      out.interpretation.push(`"${c.text}" is a value of ${side[0].d}; ${target} has no row with it`);
      addExact([{ d: target, cl: side[0].cl }], c.text, c.start, c.end, cue ? start : void 0);
      continue;
    }
    const codeLike = dims.filter((d) => linker.clusters(d).some((x) => [...x.raws].some((r) => findCodes(r.toLowerCase()).length)));
    const near = codeLike.filter((d) => linker.clusters(d).some((x) => codeKey(x.label).split(" ")[0] === codeKey(c.text).split(" ")[0]));
    const named = cue ? dims : near.length ? near : codeLike;
    const label = cue ? dimLabel(ont, dims[0]) : named.length ? [...new Set(named.map((d) => dimLabel(ont, d)))].join(" or ") : "value";
    const elsewhere = codeHits(linkedAll.filter((d) => !valueDims2.includes(d)), c.text)[0];
    problem("value", elsewhere && !cue ? `"${original(c.text)}" is a value of ${elsewhere.d}, which metric ${metricId} does not reach` : `no such ${label}: "${original(c.text)}" (a code matches a stored value whole, never in part${named.length ? "" : "; no value-linked definition holds it"})`, start, c.end);
  }
  const entityWordsAll = new Set(Object.keys(ont.entities).flatMap((e) => entityWordsOf(ont, e)));
  const dimWordsAll = new Set(Object.keys(ont.dimensions).flatMap((id) => contentTokens(dimWords(ont, id).join(" "))));
  const gap = /^[\s\-/,&()'’.]*$/;
  const wordOfValue = (t) => !stopped(t) && !filled(t) && !NEGATORS.has(t.t) && !entityWordsAll.has(stem(t.t)) && !dimWordsAll.has(stem(t.t));
  const nonValue = (t) => NOT_VALUE.has(t.t) && !words2.content.has(t.start);
  const plausible = (run) => !!run[0] && wordOfValue(run[0]) && run.some((t) => wordOfValue(t) && !nonValue(t));
  const inner = /* @__PURE__ */ new Set(["and", "of"]);
  if (linkedAll.length) for (const cue of cues) for (const m of s.matchAll(new RegExp(`(?<![a-z0-9])${escRe(cue.phrase)}(?![a-z0-9])`, "g"))) {
    const cStart = m.index;
    const cEnd = cStart + cue.phrase.length;
    if (claimed.some(([a, b]) => cStart < b && cEnd > a) || groupSpans.some(([a, b]) => cStart < b && cEnd > a)) continue;
    const here = prefer(cue.dims.filter((d) => valueDims2.includes(d)), (x) => x);
    const dims = here.length ? here : cue.dims;
    const lead = /^\s*(?:(?:is|=|:|equals|equal to)\s+|[=:]\s*)?(?:the\s+)?/.exec(s.slice(cEnd))[0].length;
    let ai = allToks.findIndex((t) => t.start >= cEnd + lead);
    if (ai >= 0 && (allToks[ai].t === "a" || allToks[ai].t === "an")) {
      const nx = allToks[ai + 1];
      if (nx && !stopped(nx) && free(nx.start, nx.end)) ai++;
    }
    const after = [];
    if (ai >= 0) for (let k = ai; k < allToks.length && after.length < 6; k++) {
      const t = allToks[k];
      const prev = after[after.length - 1];
      if (!free(t.start, t.end) || NEGATORS.has(t.t) && !codeTokens.has(t.start) && !(!prev && negativeValueAt.has(t.start)) || !gap.test(s.slice(prev ? prev.end : k === ai ? t.start : cEnd, t.start))) break;
      if (stopped(t) && !inner.has(t.t) && !(!prev && t.t.length === 1)) break;
      after.push(t);
    }
    const back = [];
    if (cue.suffix) for (let k = allToks.length - 1; k >= 0 && back.length < 6; k--) {
      const t = allToks[k];
      if (t.end > cStart) continue;
      const next = back[0];
      if (!free(t.start, t.end) || NEGATORS.has(t.t) || !gap.test(s.slice(t.end, next ? next.start : cStart))) break;
      if (stopped(t) && !inner.has(t.t)) break;
      back.unshift(t);
    }
    if (after[0] && codeTokens.has(after[0].start) && here.length && here.every((d) => linker.columnKind(d)?.kind === "yesno") && !exactHits(here, after[0].t).length) after.length = 0;
    const text = (ws) => ws.map((w) => w.t).join(" ");
    const ends = (ws) => !stopped(ws[ws.length - 1]) || ws.length === 1;
    const wins = [];
    for (let n = after.length; n >= 1; n--) {
      const w = after.slice(0, n);
      if (ends(w)) wins.push({ toks: w, from: cStart, to: w[n - 1].end, side: "after" });
    }
    for (let n = back.length; n >= 1; n--) {
      const w = back.slice(back.length - n);
      if (!stopped(w[0])) wins.push({ toks: w, from: w[0].start, to: cEnd, side: "before" });
    }
    if (!wins.length) continue;
    const take = (w) => {
      consume(w.from, w.to);
      claimed.push([w.from, w.to]);
    };
    const at = (w) => w.side === "after" ? { start: w.toks[0].start, cueStart: cStart } : { start: w.from };
    let done = false;
    if (here.length) {
      for (const w of wins) {
        const hits = byTrust(prefer(exactHits(here, text(w.toks)), (h) => h.d), text(w.toks));
        if (!hits.length) continue;
        take(w);
        const p = at(w);
        const first = addExact(hits, text(w.toks), p.start, w.to, p.cueStart);
        done = true;
        if (first && w.side === "after") for (let end = w.to; ; ) {
          const link = /^\s*(?:,\s*)?(?:(?:or|and|nor)\s+|,\s*)(?:the\s+)?/.exec(s.slice(end));
          if (!link) break;
          const from2 = end + link[0].length;
          const rest = allToks.filter((t) => t.start >= from2 && free(t.start, t.end)).slice(0, 4);
          let found = false;
          for (let n = rest.length; n >= 1 && !found; n--) {
            const r = rest.slice(0, n);
            if (r[0].start !== from2 || r.some((t, i) => i > 0 && !gap.test(s.slice(r[i - 1].end, t.start)))) continue;
            const own = linker.lookup(first.dim, text(r));
            const more = own.length ? own : exactHits(siblings([first.dim]), text(r)).map((h) => h.cl).slice(0, 1);
            if (more.length !== 1) continue;
            first.labels.push(more[0].label);
            end = r[n - 1].end;
            first.end = end;
            consume(from2, end);
            claimed.push([from2, end]);
            const note = `"${text(r)}" -> ${first.dim} = ${more[0].label}${own.length ? otherSpellings(more[0]) : " (no row here has it)"}`;
            out.interpretation.push(note);
            first.notes.push(note);
            found = true;
          }
          if (!found) break;
        }
        break;
      }
      if (!done) for (const w of wins) {
        if (exactWordAt.has(w.toks[0].start) || w.toks.every((t) => listed(t.t) || stopped(t) || filled(t) || entityWordsAll.has(stem(t.t)) || dimWordsAll.has(stem(t.t)))) continue;
        const part = byTrust(prefer(partialHits(here, text(w.toks)), (h) => h.d), text(w.toks));
        if (!part.length || new Set(part.map((h) => h.d)).size !== 1) continue;
        take(w);
        const p = at(w);
        addPartial(part, text(w.toks), w.toks.length, p.start, w.to, p.cueStart);
        done = true;
        break;
      }
      if (!done) for (const w of wins) {
        const side = exactHits(siblings(here), text(w.toks));
        if (!side.length) continue;
        const target = here.find((d) => siblings([side[0].d]).includes(d));
        if (!target) continue;
        take(w);
        const p = at(w);
        out.interpretation.push(`"${text(w.toks)}" is a value of ${side[0].d}; ${target} has no row with it`);
        addExact([{ d: target, cl: side[0].cl }], text(w.toks), p.start, w.to, p.cueStart);
        done = true;
        break;
      }
    }
    if (done) continue;
    const run = plausible(after) ? after : plausible([...back].reverse()) ? back : void 0;
    if (!run) continue;
    let value;
    if (run === after) {
      const stop = run.findIndex((t, i) => i > 0 && stopped(t));
      value = stop < 0 ? run : run.slice(0, stop);
    } else {
      let i = run.length - 1;
      while (i > 0 && wordOfValue(run[i - 1])) i--;
      value = run.slice(i);
    }
    if (!value.some((t) => !nonValue(t))) continue;
    const known = exactHits(linkedAll, text(value));
    if (!here.length) {
      if (known.some((h) => dims.includes(h.d))) problem("value", `"${text(value)}" is a value of ${known[0].d}, which metric ${metricId} does not reach`, run === after ? cStart : value[0].start, run === after ? value[value.length - 1].end : cEnd);
      continue;
    }
    if (known.some((h) => valueDims2.includes(h.d) && !here.includes(h.d)) && cue.phrase === "name") continue;
    const from = run === after ? cStart : value[0].start;
    const to = run === after ? value[value.length - 1].end : cEnd;
    problem("value", noSuch(dimLabel(ont, here[0]), text(value), here), from, to);
    claimed.push([from, to]);
  }
  for (const m of mentions) m.cued = true;
  if (valueDims2.length) {
    const toks = tokOffsets(view());
    const taken = new Array(toks.length).fill(false);
    for (let n = 4; n >= 1; n--) for (let i = 0; i + n <= toks.length; i++) {
      if (taken.slice(i, i + n).some(Boolean)) continue;
      const win = toks.slice(i, i + n);
      if (n === 1 && words2.grammar.has(win[0].start)) continue;
      if (win.every(stopped) && !(n > 1 && words2.content.has(win[n - 1].start) && exactHits(valueDims2, win.map((w) => w.t).join(" ")).length)) continue;
      if (win.every((w) => NEGATORS.has(w.t) && !codeTokens.has(w.start) || w.t === "t")) continue;
      if (win.some((w) => w.t === "other" && allToks[allToks.findIndex((x) => x.start === w.start) + 1]?.t === "than")) continue;
      if (win.some((w, k) => k > 0 && /\S/.test(s.slice(win[k - 1].end, w.start).replace(/[\s\-/,]/g, "")))) continue;
      const text = win.map((w) => w.t).join(" ");
      const said = chosenValue(valueDims2, text);
      const hits = said ? [said] : byTrust(prefer(exactHits(valueDims2, text), (h) => h.d), text);
      if (hits.length) {
        for (let k = i; k < i + n; k++) taken[k] = true;
        consume(win[0].start, win[n - 1].end);
        addExact(hits, text, win[0].start, win[n - 1].end);
        continue;
      }
      if (exactWordAt.has(win[0].start) || win.some((w) => NEGATORS.has(w.t)) || !win.some(wordOfValue) || win.every((w) => listed(w.t))) continue;
      const part = byTrust(prefer(partialHits(valueDims2, text), (h) => h.d), text);
      if (!part.length) continue;
      for (let k = i; k < i + n; k++) taken[k] = true;
      consume(win[0].start, win[n - 1].end);
      if (new Set(part.map((h) => h.d)).size === 1) addPartial(part, text, win.length, win[0].start, win[n - 1].end);
      else {
        const before = out.clarifications.length;
        addExact(part, text, win[0].start, win[n - 1].end);
        for (const c of out.clarifications.slice(before)) MUST_ASK.add(c);
      }
    }
  }
  for (const t of allToks) if ((t.t === "exactly" || t.t === "exact") && free(t.start, t.end)) {
    let j = allToks.indexOf(t) + 1;
    while (allToks[j] && skippable(allToks[j].t)) j++;
    if (allToks[j] && (mentions.some((m) => m.start === allToks[j].start) || cons.some((c) => c.start <= allToks[j].start && c.end > allToks[j].start))) consume(t.start, t.end);
  }
  const columnFilters = [];
  const columnAt = [];
  const columnSpans = [];
  {
    const open = (t) => !pinned.has(t.start) && (free(t.start, t.end) || mentions.some((m) => !m.negated && t.start >= m.start && t.end <= m.end));
    const seq = (at, words3) => {
      let k = at;
      let end = -1;
      for (const w of words3) {
        while (allToks[k] && end >= 0 && ["a", "an", "the"].includes(allToks[k].t)) k++;
        const t = allToks[k];
        if (!t || !open(t) || stem(t.t) !== w) return -1;
        end = t.end;
        k++;
      }
      return end;
    };
    const drop = (start, end) => {
      for (const m of mentions.filter((x) => x.start >= start && x.end <= end)) {
        mentions.splice(mentions.indexOf(m), 1);
        for (const n of m.notes) {
          const at = out.interpretation.indexOf(n);
          if (at >= 0) out.interpretation.splice(at, 1);
        }
        const d = out.definitions.indexOf(m.def);
        if (d >= 0) out.definitions.splice(d, 1);
      }
    };
    const valueBeyond = (start, end) => mentions.some((m) => (m.start === start || m.cueStart === start) && m.end > end);
    const namesLinked = (m, E, own) => {
      const d = dimOf(m.dim);
      const cued = m.cueStart !== void 0 && m.cueStart < m.start;
      const before = s.slice(0, m.start).trimEnd();
      const ends = (x) => Math.max(0, ...dimWords(ont, x).filter((w) => new RegExp(`(?<![a-z0-9])${escRe(w)}$`).test(before)).map((w) => w.length));
      if (Math.max(0, ...own.map(ends)) > ends(m.dim)) return false;
      if (!cued && (/(^|_)(name|title|label)$/i.test(d.column) || d.column === d.entity)) return true;
      if (cued) {
        const cue = s.slice(m.cueStart, m.start);
        const longest = (x) => Math.max(0, ...dimWords(ont, x).filter((w) => new RegExp(`(?<![a-z0-9])${escRe(w)}(?![a-z0-9])`).test(cue)).map((w) => w.length));
        if (longest(m.dim) > Math.max(0, ...own.map(longest))) return true;
      }
      const nounHere = (t) => nouns.find((n) => t.start >= n.start && t.end <= n.end)?.entity;
      const inValue2 = (t) => mentions.some((x) => t.start >= x.start && t.end <= x.end);
      const words3 = new Set(dimWords(ont, m.dim).flatMap((w) => tokenize(w)));
      let described = false;
      for (const t of allToks.filter((x) => x.start >= m.end)) {
        const noun = nounHere(t);
        if (noun) {
          if (noun === E) return true;
          described = true;
          break;
        }
        if (!(inValue2(t) || words3.has(t.t) || ["and", "or", "nor", "not", "the", "a", "an"].includes(t.t))) break;
      }
      if (!described) {
        const listed2 = (t) => mentions.some((x) => x.dim === m.dim && t.start >= x.start && t.end <= x.end);
        for (const t of allToks.filter((x) => x.end <= (m.from ?? m.cueStart ?? m.start)).reverse()) {
          const noun = nounHere(t);
          if (noun) {
            if (noun === E) return true;
            break;
          }
          if (!(listed2(t) || words3.has(t.t) || ["that", "which", "are", "is", "with", "whose", "having", "the", "a", "an", "not", "and", "or", "currently", "now", "still", "also"].includes(t.t))) break;
        }
      }
      return /(^|_)code$/i.test(d.column) && /(?<![a-z0-9])(?:in|from|at|of|for)\s+(?:(?:the|a|an)\s+)?$/.test(s.slice(0, m.start));
    };
    const nounAt = (k) => {
      let end = -1;
      const dims = [];
      for (const d of reach) for (const p of namePhrases(ont, d)) {
        const e = seq(k, p);
        if (e < 0) continue;
        if (e > end) {
          end = e;
          dims.length = 0;
        }
        if (e === end && !dims.includes(d)) dims.push(d);
      }
      for (const [jn, j] of Object.entries(ont.joins ?? {})) if (j.from === metric.base) {
        for (const p of entityPhrases) if (p.id === j.to) {
          const e = seq(k, p.words);
          if (e >= 0 && e >= end) return { dims: [], end: e, link: jn };
        }
      }
      return end < 0 ? void 0 : { dims, end };
    };
    const where = (d) => `${dimOf(d).entity}.${dimOf(d).column}`;
    const cannot = (dim, why) => `cannot tell what "no ${dimLabel(ont, dim)}" / "with ${dimLabel(ont, dim)}" means: ${why}. It takes a yes/no column (only 0/1, true/false, yes/no, y/n or t/f), or a text or date column that can be empty; or ask with a value`;
    const apply = (noun, start, positive, absent, said, from = start) => {
      if (noun.link) {
        if (!positive && !absent) return "no";
        const to = ont.joins[noun.link].to;
        columnFilters.push({ dimension: "", op: positive ? "linked" : "unlinked", value: null, join: noun.link });
        columnAt.push(start);
        columnSpans.push({ start: from, end: noun.end });
        out.interpretation.push(`"${said}" -> ${positive ? `it has a ${to}` : `it has no ${to} (no link, or a link that leads nowhere)`}`);
        out.definitions.push({ id: noun.link, kind: "join", definition: `${ont.joins[noun.link].from} -> ${to}` });
        return "done";
      }
      const own = noun.dims.filter((d) => dimOf(d).entity === metric.base);
      const pool = prefer(own.length ? own : noun.dims, (x) => x);
      const columns = [...new Set(pool.map(where))];
      const words3 = s.slice(start, noun.end);
      const dim = columns.length === 1 ? pool[0] : pool.find((d) => d === ownEntry(choices, words3));
      const kinds = (dim ? [dim] : pool).map((d) => ({ d, k: linker.columnKind(d) }));
      const unread2 = kinds.filter((x) => !x.k);
      if (unread2.length) {
        for (const x of unread2) need.add(x.d);
        return { why: cannot(pool[0], "the column has not been read") };
      }
      const yesno = kinds.every((x) => x.k.kind === "yesno");
      if (!positive && !absent && !yesno) return "no";
      if (!dim) {
        out.clarifications.push({ kind: "dimension", mention: words3, question: `"${said}" could be about more than one column. Which one?`, interpretations: pool.map((d) => ({ id: d, label: d })) });
        return "done";
      }
      const k = linker.columnKind(dim);
      const add = (filter, reading) => {
        columnFilters.push(filter);
        columnAt.push(start);
        columnSpans.push({ start: from, end: noun.end });
        out.interpretation.push(`"${said}" -> ${dim} ${reading}`);
        out.definitions.push({ id: dim, kind: "dimension", definition: where(dim) });
        return "done";
      };
      if (k.kind === "unreadable") return { why: cannot(dim, `the source did not answer the check of ${where(dim)} (${k.why})`) };
      if (k.kind === "yesno") {
        const one = (vs) => ({ dimension: dim, op: vs.length === 1 ? "eq" : "in", value: vs.length === 1 ? vs[0] : vs });
        const how = "(yes/no column, read from the data";
        if (positive) return add(one(k.yes), `is true ${how})`);
        if (!k.noStored && k.hasBlank) return add({ dimension: dim, op: "neq", value: k.yes.length === 1 ? k.yes[0] : k.yes }, `is false ${how}: only "yes" and empty are stored, so empty counts as no)`);
        return add(one(k.no), `is false ${how}${k.hasBlank ? "; rows with no value are not counted" : ""})`);
      }
      if (k.expected) return { why: cannot(dim, `${where(dim)} is ${k.expected} a yes/no column but holds ${k.hasValues ? "other values" : "no value"}`) };
      if (k.mixed) return { why: cannot(dim, `${where(dim)} holds yes/no words beside other values`) };
      if (k.doubt !== void 0) return { why: cannot(dim, `${where(dim)} holds only "${k.doubt}", and one value does not say whether it is a yes/no column (declare both values in the definitions)`) };
      if (!positive && dimOf(dim).entity !== metric.base) return { why: cannot(dim, `${where(dim)} belongs to a joined table, where a missing row is not counted at all`) };
      if (positive && dimOf(dim).type === "number") return k.negative ? { why: cannot(dim, `${where(dim)} holds numbers below 0, so "with" does not say which rows`) } : add({ dimension: dim, op: "gt", value: 0 }, "is greater than 0");
      if (dimOf(dim).type === "number" && !(k.hasBlank && !k.hasZero)) return { why: cannot(dim, `${where(dim)} holds numbers${k.hasZero ? ", and 0 may mean none as well as an empty value" : " and is never empty"}`) };
      return add({ dimension: dim, op: positive ? "present" : "empty", value: null }, positive ? "is not empty" : "is empty");
    };
    const unread = (why, a, b) => problem("negation", why, a, b);
    for (let k = 0; k < allToks.length; k++) {
      if (!open(allToks[k])) continue;
      const noun = nounAt(k);
      if (!noun || valueBeyond(allToks[k].start, noun.end)) continue;
      const tail = /^\s*(?:(?:is|are)\s+)?(?:(?:still\s+)?(?:not\s+(?:set|filled(?:\s+in)?|given|recorded)|empty|blank|unset|missing)(?!\s+(?:a|an|the)\b))(?![a-z0-9])/.exec(view().slice(noun.end));
      if (!tail) continue;
      const after = tokOffsets(view().slice(noun.end + tail[0].length))[0];
      if (/missing$/.test(tail[0]) && after && !STOP.has(after.t) && !FILLER.has(after.t)) continue;
      const start = allToks[k].start;
      const end = noun.end + tail[0].length;
      const r = apply(noun, start, false, true, s.slice(start, end));
      drop(start, end);
      if (r === "done") consume(start, end);
      else unread(r === "no" ? "this wording is not supported" : r.why, start, end);
    }
    const goesOn = (m, from) => {
      for (let end = m.end; ; ) {
        const nx = mentions.find((x) => !x.negated && !required(x.start) && x.dim === m.dim && x.start >= end && /^\s*(?:,\s*)?(?:(?:or|nor)\s+(?:in\s+)?(?:(?:the|a|an)\s+)?|(?:and\s+|,\s*)(?:the\s+)?)$/.test(s.slice(end, x.start)) && x.cueStart === void 0);
        if (!nx) break;
        nx.negated = true;
        nx.from = from;
        consume(end, nx.start);
        end = nx.end;
      }
    };
    for (const m of mentions) if (m.negated && m.from !== void 0 && pinned.has(m.start)) goesOn(m, m.from);
    const toks = tokOffsets(view());
    const negs = negationsIn(s, toks);
    for (const [a, b] of negs) {
      const first = toks[a];
      const last = toks[b];
      if (!free(first.start, last.end)) continue;
      const word2 = s.slice(first.start, last.end);
      let k = allToks.findIndex((t) => t.start >= last.end);
      let had = false;
      let handled = false;
      let why = "";
      for (; k >= 0 && k < allToks.length; k++) {
        const t = allToks[k];
        const m = mentions.find((x) => !x.negated && (x.start === t.start || x.cueStart === t.start));
        const noun = nounAt(k);
        if (noun && !valueBeyond(t.start, noun.end)) {
          const absent = ["no", "without", "nor", "missing", "lacking"].includes(first.t) || had;
          const r = apply(noun, t.start, false, absent, `${word2} ${s.slice(t.start, noun.end)}`, first.start);
          if (r === "done") {
            consume(t.start, noun.end);
            drop(t.start, noun.end);
            handled = true;
            break;
          }
          if (r !== "no") {
            why = r.why;
            drop(t.start, noun.end);
            consume(t.start, noun.end);
            lose(t.start, noun.end);
            break;
          }
        }
        if (m) {
          m.negated = true;
          m.from = first.start;
          handled = true;
          goesOn(m, first.start);
          break;
        }
        if (t.t === "have" || t.t === "has") had = true;
        if (NEGATORS.has(t.t) || !free(t.start, t.end) || !skips(t)) break;
      }
      if (handled) {
        consume(first.start, last.end);
        continue;
      }
      const next = why ? void 0 : k >= 0 ? allToks[k] : void 0;
      problem("negation", why || `the negation "${word2}" is not supported here${next ? ` (before "${next.t}")` : ""}: it can be honoured before a value, a yes/no definition, or as "no <definition>"; a definition can also carry the negative phrase itself`, first.start, last.end);
      if (next) loose.push({ start: next.start, word: next.t });
    }
    for (const l of negLists) if (l.all) {
      const from = allToks[l.neg].start;
      claimed.push([from, allToks[l.items[l.items.length - 1][1] - 1].end]);
      if (l.excluding) for (let k = l.neg + 1; k <= l.items[l.items.length - 1][1]; k++) {
        const t = allToks[k];
        if (t && ["one", "ones", "those", "these", "also"].includes(t.t) && free(t.start, t.end) && !l.items.some(([x, y]) => k >= x && k < y)) consume(t.start, t.end);
      }
      for (const [i, [x, y]] of l.items.entries()) {
        const start = allToks[x].start;
        const end = allToks[y - 1].end;
        if (i > 0) {
          const before = allToks[l.items[i - 1][1] - 1].end;
          for (const t of allToks) if (t.start >= before && t.end <= start && (t.t === "and" || t.t === "or" || t.t === "nor")) consume(t.start, t.end);
        }
        const here = mentions.filter((m) => m.start < end && start < m.end);
        if (here.length) {
          for (const m of here) {
            m.negated = true;
            m.from = from;
          }
          consume(from, allToks[l.neg].end);
          continue;
        }
        const flag = flagged.find((f) => f.start < end && start < f.end);
        if (flag) {
          flag.yes = false;
          continue;
        }
        if (columnSpans.some((c) => c.start < end && start < c.end)) continue;
        if (out.clarifications.length) continue;
        const noun = nounAt(x);
        const r = noun && free(start, end) ? apply(noun, start, false, false, `${s.slice(from, allToks[l.neg].end)} ${s.slice(start, noun.end)}`, from) : "no";
        if (r === "done") {
          consume(start, noun.end);
          drop(start, noun.end);
          consume(from, allToks[l.neg].end);
        } else if (!noun || !need.has(noun.dims[0] ?? "")) problem("negation", r === "no" ? `"${s.slice(start, end)}" could not be excluded with the rest of the list` : r.why, start, end);
      }
    }
    for (let i = 0; i < allToks.length; i++) {
      const t = allToks[i];
      if (!free(t.start, t.end)) continue;
      const clause = ["that", "which"].includes(allToks[i - 1]?.t ?? "");
      const is = clause && (t.t === "are" || t.t === "is");
      if (!(t.t === "with" || t.t === "having" || is || clause && (t.t === "has" || t.t === "have"))) continue;
      let k = i + 1;
      while (allToks[k] && ["a", "an", "the", "any", "some"].includes(allToks[k].t)) k++;
      const n = allToks[k];
      if (!n || !open(n)) continue;
      const noun = nounAt(k);
      if (!noun || valueBeyond(n.start, noun.end)) continue;
      if (!allToks.slice(i + 1, k).some((x) => ["a", "an", "any", "some"].includes(x.t)) && mentions.some((m) => m.negated && m.from !== void 0 && m.from >= noun.end && noun.dims.includes(m.dim) && /^\s*(?:(?:that|which)\s+)?(?:(?:is|are)\s+)?$/.test(s.slice(noun.end, m.from)))) continue;
      if (is && (noun.link || noun.dims.some((d) => {
        const kind = linker.columnKind(d);
        if (!kind) need.add(d);
        return kind?.kind !== "yesno";
      }))) continue;
      const r = apply(noun, n.start, true, false, s.slice(t.start, noun.end), t.start);
      if (r === "done") {
        drop(n.start, noun.end);
        consume(t.start, noun.end);
      } else if (r !== "no") {
        drop(n.start, noun.end);
        problem("presence", r.why, n.start, noun.end);
      }
    }
    for (const f of flagged) {
      if (!f.taken && !free(f.start, f.end)) continue;
      const r = apply({ dims: [f.dim], end: f.end }, f.start, f.yes, false, s.slice(f.start, f.end));
      if (r === "done") consume(f.start, f.end);
      else if (need.has(f.dim)) consume(f.start, f.end);
      else problem("presence", r === "no" ? `cannot read "${s.slice(f.start, f.end)}": ${dimOf(f.dim).entity}.${dimOf(f.dim).column} is not a yes/no column` : r.why, f.start, f.end);
    }
    for (const m of [...mentions]) {
      const E = dimOf(m.dim).entity;
      if (E === metric.base) continue;
      const mine = /* @__PURE__ */ new Set([dimOf(m.dim).column.toLowerCase(), ...dimWords(ont, m.dim)]);
      const own = Object.keys(ont.dimensions).filter((d) => dimOf(d).entity === metric.base && [dimOf(d).column.toLowerCase(), ...dimWords(ont, d)].some((w) => mine.has(w)));
      if (!own.length || own.some((d) => tiedBy(d, m.dim))) continue;
      const linkedOwn = own.filter((d) => linker.has(d));
      if (m.labels.every((l) => linkedOwn.some((d) => linker.lookup(d, l).length))) continue;
      if (namesLinked(m, E, own)) continue;
      const counted = humanize(metric.base);
      const other = humanize(E);
      const at = m.from ?? m.cueStart ?? m.start;
      drop(m.start, m.end);
      problem("reading", `"${original(m.text)}" can be read two ways: ${counted} has its own ${dimLabel(ont, own[0])}, and "${original(m.text)}" is not one of its values${linkedOwn.length ? ` (known: ${listValues(linkedOwn)})` : " (they are not listed in the definitions)"}; it is a value of ${m.dim}, the ${dimLabel(ont, m.dim)} of the linked ${other}. For the ${other}'s, name it ("... ${original(m.text)} ${other}"); for the ${counted}'s, use one of its values`, at, m.end);
      if (m.negated) problems.push({ kind: "negation", message: `the negation before "${original(m.text)}" could not be applied` });
    }
    for (const m of mentions.filter((x) => x.negated)) {
      for (const n of m.notes) {
        const at = out.interpretation.indexOf(n);
        if (at >= 0) out.interpretation.splice(at, 1);
      }
      m.def.definition = `${m.dim} NOT IN [${m.labels.slice(0, 8).join(", ")}]`;
      out.interpretation.push(`"not ${m.text}" -> ${m.dim} is none of [${m.labels.join(", ")}] (rows with no value are counted${dimOf(m.dim).entity !== metric.base && !ownJoins(ont, metricId).some((j) => ont.joins[j].to === dimOf(m.dim).entity) ? `, and rows with no ${dimOf(m.dim).entity}` : ""})`);
    }
  }
  if (need.size) out.need = [...need];
  const atoms = [
    ...mentions.map((m) => ({ start: m.from ?? m.cueStart ?? m.start, end: m.end, dim: m.dim, negated: !!m.negated, mention: m, filters: [{ dimension: m.dim, op: m.negated ? "neq" : m.labels.length === 1 ? "eq" : "in", value: m.labels.length === 1 ? m.labels[0] : m.labels }] })),
    ...columnFilters.map((f, i) => ({ ...columnSpans[i], dim: f.dimension || f.join, negated: false, filters: [f] })),
    ...consAtoms.map((c) => ({ start: c.start, end: c.end, dim: c.filters[0]?.dimension ?? "", negated: false, filters: c.filters })),
    ...phraseAtom ? [{ start: phraseAtom.start, end: phraseAtom.end, dim: phraseAtom.filter.dimension, negated: false, filters: [phraseAtom.filter] }] : []
  ].sort((a, b) => a.start - b.start);
  const nounStart = new Set(nouns.map((n) => n.start));
  const joined = (a, b) => allToks.every((t) => t.start < a || t.end > b || nounStart.has(t.start) || free(t.start, t.end) && (stopped(t) || filled(t) || ["either", "also", "both", "and", "having", "are"].includes(t.t)));
  const sides = (t, others2 = []) => {
    const all = [...atoms.map((x, i) => ({ start: x.start, end: x.end, i })), ...others2.map((x) => ({ ...x, i: -1 }))];
    const l = all.filter((x) => x.end <= t.start).sort((a, b) => b.end - a.end)[0];
    const r = all.filter((x) => x.start >= t.end).sort((a, b) => a.start - b.start)[0];
    return { ...l && joined(l.end, t.start) ? { l: l.i } : {}, ...r && joined(t.end, r.start) ? { r: r.i } : {} };
  };
  const honoured = [];
  const chain = atoms.map((_, i) => i);
  const root = (i) => chain[i] === i ? i : chain[i] = root(chain[i]);
  let ored = false;
  for (const t of allToks) if (t.t === "or" && free(t.start, t.end)) {
    const { l, r } = sides(t);
    if (l === void 0 || r === void 0 || l < 0 || r < 0) continue;
    chain[root(r)] = root(l);
    ored = true;
    honoured.push([t.start, t.end]);
    for (const x of allToks) if (x.t === "either" && x.end <= atoms[r].start) honoured.push([x.start, x.end]);
  }
  let any;
  const inAny = /* @__PURE__ */ new Set();
  if (ored) {
    const groups = /* @__PURE__ */ new Map();
    for (const [i] of atoms.entries()) groups.set(root(i), [...groups.get(root(i)) ?? [], i]);
    const lists = [...groups.values()].filter((g) => g.length > 1);
    for (const g of lists) {
      const members = g.map((i) => atoms[i]);
      if (members.every((x) => x.mention && !x.negated && x.dim === members[0].dim)) continue;
      const why = lists.length > 1 || g.length !== atoms.length ? '"or" beside another condition can be read two ways; ask one of them at a time' : time ? '"or" together with a period can be read two ways' : members.some((x) => x.filters.length !== 1) ? '"or" with a "between" is not supported' : members.every((x) => x.negated) || members.some((x, i) => x.negated && members.slice(i + 1).some((y) => !y.negated && y.dim === x.dim)) ? 'a negated list joined by "or" can be read two ways (say "not A and not B" for neither)' : members.some((x, i) => i > 0 && /(?<![a-z0-9])and(?![a-z0-9])/.test(s.slice(members[i - 1].end, x.start))) ? '"or" mixed with "and" can be read two ways' : "";
      if (why) {
        problem("or", why, members[0].end, members[members.length - 1].start);
        loose.push({ start: members[0].end, word: "or" });
        continue;
      }
      any = { dimension: "", op: "any", value: members.map((x) => x.filters[0]) };
      for (const i of g) inAny.add(i);
      out.interpretation.push(`"or" -> at least one of these holds: ${members.map((x) => `${x.filters[0].dimension || x.filters[0].join} ${x.filters[0].op}`).join(" | ")}`);
    }
  }
  for (const t of allToks) if ((t.t === "and" || t.t === "both") && free(t.start, t.end) && !words2.content.has(t.start)) {
    const spans = [...groupSpans.map(([a, b]) => ({ start: a, end: b })), ...metricToks.map((x2) => ({ start: x2.start, end: x2.end })), ...time && timeSpan ? [{ start: timeSpan[0], end: timeSpan[1] }] : []];
    if (t.t === "both") {
      if (allToks.some((x2) => x2.t === "and" && x2.start > t.end && sides(x2, spans).l !== void 0 && sides(x2, spans).r !== void 0)) honoured.push([t.start, t.end]);
      continue;
    }
    const { l, r } = sides(t, spans);
    if (l === void 0 || r === void 0) continue;
    const x = l >= 0 ? atoms[l].mention : void 0;
    const y = r >= 0 ? atoms[r].mention : void 0;
    if (x && y && x !== y && x.dim === y.dim && x.cued && y.cued && !x.negated && !y.negated) {
      problem("operator", `"and" between two separate values of ${x.dim} could mean both at once or either; name them in one list ("A or B")`, t.start, t.end);
      loose.push({ start: t.start, word: "and" });
      continue;
    }
    honoured.push([t.start, t.end]);
  }
  {
    const cuedAtoms = atoms.map((a, i) => ({ a, i })).filter((x) => x.a.mention?.cued && !x.a.negated);
    for (let k = 1; k < cuedAtoms.length; k++) {
      const x = cuedAtoms[k - 1];
      const y = cuedAtoms[k];
      if (x.a.dim !== y.a.dim || x.a.mention === y.a.mention || root(x.i) === root(y.i) || x.a.mention.labels.join() === y.a.mention.labels.join()) continue;
      if (allToks.some((t) => (t.t === "or" || t.t === "and") && t.start >= x.a.end && t.end <= y.a.start)) continue;
      problem("operator", `two separate values of ${x.a.dim} could mean both at once or either; name them in one list ("A or B")`, y.a.mention.start, y.a.end);
    }
  }
  const asList = (v) => Array.isArray(v) ? v : [v];
  const mentionIn = new Set([...inAny].map((i) => atoms[i].mention).filter(Boolean));
  for (const m of mentions) {
    if (mentionIn.has(m)) continue;
    const op = m.negated ? "neq" : m.labels.length === 1 ? "eq" : "in";
    const f = filters.find((x) => x.dimension === m.dim && (m.negated ? x.op === "neq" : x.op === "eq" || x.op === "in") && typeof asList(x.value)[0] === "string");
    if (f) {
      const all = [.../* @__PURE__ */ new Set([...asList(f.value), ...m.labels])];
      f.value = all;
      if (!m.negated) f.op = "in";
    } else filters.push({ dimension: m.dim, op, value: m.labels.length === 1 ? m.labels[0] : m.labels });
  }
  const alone = atoms.filter((x, i) => !inAny.has(i) && !x.mention);
  filters.unshift(...alone.filter((x) => consAtoms.some((c) => c.start === x.start)).flatMap((x) => x.filters));
  filters.push(...alone.filter((x) => !consAtoms.some((c) => c.start === x.start)).flatMap((x) => x.filters));
  if (any) filters.push(any);
  {
    const cover = (a, b) => {
      honoured.push([a, b]);
    };
    for (const t of metricToks) cover(t.start, t.end);
    if (timeSpan && time) cover(timeSpan[0], timeSpan[1]);
    for (const c of consAtoms) cover(c.start, c.end);
    for (const [a, b] of groupSpans) cover(a, b);
    for (const [a, b] of claimed) cover(a, b);
    for (const x of atoms) cover(x.start, x.end);
    for (const c of codes) cover(c.start, c.end);
    for (const [a, b] of dayless) cover(a, b);
    for (const cue of cues) for (const m of s.matchAll(new RegExp(`(?<![a-z0-9])${escRe(cue.phrase)}(?![a-z0-9])`, "g"))) {
      const next = allToks.find((t) => t.start >= m.index + cue.phrase.length && !(stopped(t) || filled(t) || NEGATORS.has(t.t) || t.t === "either"));
      if (next && mentions.some((x) => x.start === next.start && cue.dims.includes(x.dim))) cover(m.index, m.index + cue.phrase.length);
    }
    const syn = new Set([...metric.synonyms, ...metric.label ? [metric.label] : []].flatMap((x) => tokenize(x.toLowerCase())));
    const inside2 = (a, b) => honoured.some(([x, y]) => a >= x && b <= y);
    const near = (a) => {
      const k = allToks.findIndex((t) => t.start === a);
      return metricToks.some((m) => Math.abs(allToks.findIndex((t) => t.start === m.start) - k) <= 3);
    };
    const startsCondition = (a) => {
      let k = allToks.findIndex((t) => t.start >= a);
      while (k >= 0 && allToks[k]) {
        const t = allToks[k];
        if (atoms.some((x) => x.start === t.start || x.mention?.start === t.start)) return true;
        if (!(stopped(t) || filled(t) || nounStart.has(t.start) || ["the", "ones", "those", "these", "having"].includes(t.t))) return false;
        k++;
      }
      return false;
    };
    for (const op of operatorsIn(allToks)) {
      if (op.tokens.every((t) => inside2(t.start, t.end))) {
        for (const t of op.tokens) consume(t.start, t.end);
        continue;
      }
      const w = op.word;
      const prev = allToks[allToks.findIndex((t) => t.start === op.start) - 1]?.t;
      const next = allToks[allToks.findIndex((t) => t.end === op.end) + 1];
      const ok = op.tokens.some((t) => words2.content.has(t.start)) ? false : w === "total" || w === "sum" ? metric.agg === "sum" || metric.agg === "count" || metric.agg === "count_distinct" : w === "average" || w === "mean" ? metric.agg === "avg" : w === "only" || w === "just" ? !exists && prev !== "not" && (!!next && !/^\d/.test(next.t) && startsCondition(op.end) || !next && atoms.length + (time ? 1 : 0) > 0 && !allToks.some((t) => NEGATORS.has(t.t))) : w === "within" ? !!next && startsCondition(op.end) : op.tokens.every((t) => syn.has(t.t)) && near(op.start);
      if (ok) {
        for (const t of op.tokens) consume(t.start, t.end);
        continue;
      }
      problems.push({ kind: "operator", message: `"${w}" is not supported at this place: ignoring it would change what is counted` });
      for (const t of op.tokens) {
        loose.push({ start: t.start, word: t.t });
        consume(t.start, t.end);
      }
    }
  }
  if (out.clarifications.length) return { ...out, status: "ambiguous", reason: "ambiguous_" + out.clarifications[0].kind };
  const conditionsOf = (list) => list.flatMap((f) => f.op === "any" ? f.value : [f]);
  const usedDims = /* @__PURE__ */ new Set([...conditionsOf(filters).map((f) => f.dimension).filter(Boolean), ...groupBy, ...time?.dimension ? [time.dimension] : []]);
  for (const r of exprRefs(metric.expr)) for (const [id, d] of Object.entries(ont.dimensions)) if (`${d.entity}.${d.column}` === r) usedDims.add(id);
  const usedEntities = /* @__PURE__ */ new Set([metric.base, ...exprRefs(metric.expr).map((r) => r.split(".")[0]), ...[...usedDims].map((d) => dimOf(d).entity), ...conditionsOf(filters).filter((f) => f.join).map((f) => ont.joins[f.join].to), ...exists ? [ont.metrics[exists.parent].base] : []]);
  const usedWords = /* @__PURE__ */ new Set([...[...usedDims].flatMap((id) => contentTokens(groupWords(ont, id).join(" "))), ...[...usedEntities].flatMap((e) => entityWordsOf(ont, e))]);
  const usedRoots = new Set([...usedDims].flatMap((id) => dateColumnWords(dimOf(id).column).filter((w) => /ed$/.test(w)).map(verbRoot)));
  for (const t of tokOffsets(view())) if (t.t === "where") {
    let j = allToks.findIndex((x) => x.start === t.start) + 1;
    while (allToks[j] && free(allToks[j].start, allToks[j].end) && (skippable(allToks[j].t) || usedWords.has(stem(allToks[j].t)))) j++;
    const n = allToks[j];
    if (n && (mentions.some((m) => m.start === n.start || m.cueStart === n.start) || columnAt.includes(n.start) || cons.some((c) => c.start <= n.start && c.end > n.start))) consume(t.start, t.end);
  }
  const unused = (t) => !usedWords.has(stem(t.t)) || namedBy(t.t).length > 0 && (isStored(t.t) || words2.content.has(t.start) && listed(t.t));
  for (const t of allToks) if (words2.content.has(t.start) && free(t.start, t.end) && unused(t)) {
    const unlisted = linker.holders(t.t);
    const elsewhere = everyValueDim.filter((d) => holds(d, t.t));
    const own = valueDims2.filter((d) => dimOf(d).entity === metric.base);
    const known = own.length ? `; known values: ${own.map((d) => `${dimLabel(ont, d)}: ${listValues([d])}`).join("; ")}` : "";
    problems.push({ kind: "value", message: unlisted?.length ? `"${original(t.t)}" is a value of ${unlisted.join(", ")}, whose values the definitions do not list, so it cannot be applied (give that dimension "values": {"sample": true})` : !elsewhere.length ? `no such value: "${original(t.t)}" (no definition or value for it)${known}` : elsewhere.some((d) => valueDims2.includes(d)) ? `"${original(t.t)}" is a value of ${elsewhere.join(", ")} that could not be applied at this place${known}` : `"${original(t.t)}" is a value of ${elsewhere.join(", ")}, which metric ${metricId} does not reach${known}` });
  }
  const left = [...tokOffsets(view()).filter((t) => !stopped(t) && !filled(t) && unused(t) && !usedRoots.has(verbRoot(t.t))).map((t) => ({ start: t.start, word: t.t })), ...loose].sort((a, b) => a.start - b.start);
  out.ignored = [...new Set(left.map((x) => x.word))];
  if (out.ignored.length) {
    out.interpretation.push(`ignored words (not part of any definition): ${out.ignored.join(", ")}`);
    if (problems.length) out.problems = problems;
    out.suggestions = nearest(ont, linker, out.ignored, metric.base);
  }
  const read = words2.said.filter((w) => !out.ignored.includes(w));
  if (read.length) out.interpretation.push(`${read.map((w) => `"${w}"`).join(", ")} read as grammar, not as a condition`);
  if (codeDimsUsed.length) out.codes = codeDimsUsed;
  out.query = { metric: metricId, ...filters.length ? { filters } : {}, ...groupBy.length ? { groupBy } : {}, ...keyed.length ? { keyed } : {}, ...time ? { time } : {} };
  if (exists) {
    const parent = exists.parent;
    const P = ont.metrics[parent].base;
    const parentSide = new Set(reachableEntities(ont, parent));
    const why = groupBy.length ? "a grouping" : time ? "a period" : any ? '"or"' : allToks.some((t) => NEGATORS.has(t.t) && t.start < exists.negBefore) ? "a negation before the linked thing" : allToks.some((t) => t.t === "only" || t.t === "just" || t.t === "all") ? '"only" or "all"' : "";
    if (why) subjectProblem = `counting ${humanize(P)} by their ${humanize(metric.base)} rows is not supported together with ${why}`;
    const mine = filters.filter((f) => f.op !== "any" && f.dimension && parentSide.has(dimOf(f.dimension).entity));
    const theirs = filters.filter((f) => !mine.includes(f));
    out.query = { metric: parent, ...mine.length ? { filters: mine } : {}, exists: { join: exists.join, metric: metricId, ...theirs.length ? { filters: theirs } : {} } };
    out.definitions.unshift({ id: parent, kind: "metric", definition: metricText(ont, parent) });
    out.interpretation.push(`the counted thing is ${humanize(P)}: those with at least one matching ${humanize(metric.base)}`);
  }
  if (subjectProblem) {
    const words3 = subject ? allToks.filter((t) => t.start >= subject.start && t.end <= subject.end).map((t) => t.t) : [];
    out.ignored = [.../* @__PURE__ */ new Set([...out.ignored, ...words3])];
    out.problems = [...out.problems ?? problems, { kind: "subject", message: subjectProblem }];
    out.suggestions = out.suggestions ?? [];
  }
  if (problems.length && !out.problems) out.problems = problems;
  if (out.problems?.length && !out.ignored.length) out.ignored = ["(an unsupported reading)"];
  return out;
}

// src/refusal.ts
var FIGURE = /* @__PURE__ */ new Set([
  "number",
  "count",
  "counts",
  "total",
  "totals",
  "sum",
  "average",
  "avg",
  "mean",
  "median",
  "top",
  "bottom",
  "most",
  "least",
  "fewest",
  "first",
  "last",
  "newest",
  "oldest",
  "latest",
  "earliest",
  "recent",
  "longest",
  "shortest",
  "largest",
  "smallest",
  "biggest",
  "highest",
  "lowest",
  "list",
  "all",
  "per",
  "each",
  "every",
  "percent",
  "percentage",
  "share",
  "ratio",
  "amount",
  "quantity",
  "more",
  "fewer",
  "less"
]);
var ASKING = /* @__PURE__ */ new Set(["who", "whom", "whose", "when", "where", "why", "what", "which", "how"]);
var grammar = (w) => skippable(w) || ASKING.has(w) || NEGATORS.has(w) || w.length < 2 || /^\d/.test(w);
function vocabulary(ont, linker) {
  const cut = (x) => tokenize(x.toLowerCase()).map(stem);
  const metricPhrases = Object.entries(ont.metrics).flatMap(([id, m]) => [...m.synonyms, ...m.label ? [m.label] : [], humanize(id)]).map(cut);
  const entity = Object.entries(ont.entities).flatMap(([id, e]) => [humanize(id), ...e.synonyms ?? []].map((x) => ({ id, words: cut(x) })));
  const phrases = [...metricPhrases, ...entity.map((e) => e.words), ...Object.keys(ont.dimensions).flatMap((id) => dimWords(ont, id)).map(cut), ...(ont.governance?.excludeTerms ?? []).map(cut)].filter((p) => p.length);
  const nouns = [...entity.map((e) => e.words), ...Object.values(ont.metrics).filter((m) => m.agg === "count").flatMap((m) => m.synonyms).filter((x) => new RegExp("^\\p{L}+[^s]s$|^\\p{L}+sses$", "u").test(x.toLowerCase())).map((x) => [stem(x.toLowerCase().replace(/sses$/, "ss"))])];
  const words2 = new Set(phrases.flat().filter((w) => !grammar(w)));
  const value = (text) => Object.keys(ont.dimensions).some((d) => linker.has(d) && linker.lookup(d, text).length > 0);
  return {
    words: words2,
    metricWords: new Set(metricPhrases.flat().filter((w) => !grammar(w))),
    phrases,
    nouns,
    value,
    entityOfNoun: (w) => entity.find((e) => e.words.length === 1 && e.words[0] === stem(w))?.id,
    known: (w) => words2.has(stem(w)) || value(w)
  };
}
var OPENINGS = "how do i|how to|how can i|how should|what is the procedure|what['\u2019]s the procedure|where do i|who do i";
var LEAD_INS = "(?:can|could|would|will) you (?:please )?(?:tell|show) (?:me|us)|(?:tell|show) (?:me|us)|do you know|i (?:need|want) to know|let me know";
var INDIRECT = "how i|what the procedure is|(?:where|who) i (?:can|should|need to|have to)";
var HOW_TO = new RegExp(`^[\\s"'\u201C\u2018(]*(?:(?:please|so|ok|okay|hi|hello|hey)[\\s,!:]+)*(?:(?:${LEAD_INS})[\\s,:]+(?:please[\\s,]+)?(${OPENINGS}|${INDIRECT})|(${OPENINGS}))(?![a-z0-9])`);
var COUNTING = /(?<![a-z0-9])(?:how many|how much|number of|count|counts|total|totals|sum|average|avg|mean|median|percent|percentage|ratio|share of|amount of|quantity of)(?![a-z0-9])/;
function howTo(question, ont, now) {
  const s = preprocess(question);
  const m = HOW_TO.exec(s);
  return m && !COUNTING.test(s) && !findCodes(s).length && !parseTime(s, ont.time, now) ? wordsOfQuestion(m[1] ?? m[2]) : void 0;
}
function wordsOfQuestion(question) {
  const s = preprocess(question);
  const codes = findCodes(s);
  const out = codes.map((c) => ({ at: c.start, w: c.text }));
  for (const m of s.matchAll(/[\p{Ll}\p{Lo}\p{Lm}\p{M}\p{N}]+(?:\.[0-9]+)?/gu)) if (!codes.some((c) => m.index >= c.start && m.index < c.end)) out.push({ at: m.index, w: m[0] });
  return out.sort((a, b) => a.at - b.at).map((x) => x.w);
}
function notACount(question, ont, linker, now) {
  const s = preprocess(question);
  if (findCodes(s).length || parseTime(s, ont.time, now) || /(?<![a-z0-9])(?:how many|how much)(?![a-z0-9])/.test(s)) return void 0;
  const toks = wordsOfQuestion(question);
  if (toks.some((t) => FIGURE.has(t))) return void 0;
  const v = vocabulary(ont, linker);
  const foreign = toks.map((t) => !grammar(t) && !v.known(t));
  if (!foreign.some(Boolean)) return void 0;
  const stems = toks.map(stem);
  const spans = (list) => list.flatMap((p) => stems.flatMap((_, i) => p.every((w, k2) => stems[i + k2] === w) ? [[i, i + p.length]] : []));
  const named = spans(v.phrases.filter((p) => p.some((w) => !grammar(w))));
  for (let n = 1; n <= 4; n++) for (let i = 0; i + n <= toks.length; i++) if (!(n === 1 && grammar(toks[i])) && v.value(toks.slice(i, i + n).join(" "))) named.push([i, i + n]);
  const unknown = [...new Set(toks.filter((_, i) => foreign[i]))];
  if (!named.length && !stems.some((w) => v.metricWords.has(w))) return unknown;
  const nouns = spans(v.nouns);
  const isNoun = (i) => nouns.some(([a, b]) => i >= a && i < b);
  if (!nouns.length || toks.some((t, i) => !isNoun(i) && !grammar(t) && !foreign[i])) return void 0;
  const [from, to] = nouns[nouns.length - 1];
  const one = to === toks.length && !/[^s]s$/.test(toks[to - 1]) && /^(?:please\s+)?(?:show|find|open|give|get|fetch|display|where\s+is|what\s+is|what's|i\s+need|i\s+want|do\s+we\s+have|is\s+there|can\s+i\s+(?:see|get|have))(?![a-z0-9])/.test(s);
  if (one) {
    let k2 = from - 1;
    let between = 0;
    while (k2 >= 0 && foreign[k2]) {
      k2--;
      between++;
    }
    if (between && ["the", "a", "an"].includes(toks[k2] ?? "")) return unknown;
  }
  let k = nouns[0][1];
  if (["that", "which"].includes(toks[k] ?? "")) k++;
  return foreign[k] && toks.slice(k + 1).some((_, i) => foreign[k + 1 + i]) ? unknown : void 0;
}
var tokensIn = (question, list) => {
  const wanted = new Set(list.flatMap((x) => wordsOfQuestion(x)));
  return [...new Set(wordsOfQuestion(question).filter((w) => wanted.has(w)))];
};
function causeWords(question, a, ont, linker, now) {
  const out = { unknown: [], unsupported: [], ambiguous: [] };
  const period = () => {
    const t = parseTime(preprocess(question), ont.time, now);
    return t ? tokensIn(question, [t.matched]) : [];
  };
  if (a.status === "ambiguous") {
    out.ambiguous = tokensIn(question, (a.clarifications ?? []).flatMap((c) => c.mention === "time" ? period() : [c.mention]));
    return out;
  }
  if (a.reason === "excluded_term") {
    const term = checkRefusal(question, ont)?.term;
    if (term) {
      const stems = new Set(tokenize(term.toLowerCase()).map(stem));
      out.unsupported = wordsOfQuestion(question).filter((w) => stems.has(stem(w)));
    }
    return out;
  }
  if (a.reason === "no_time_dimension") {
    out.unsupported = period();
    return out;
  }
  const causes = tokensIn(question, (a.droppedWords ?? a.unmatchedWords ?? a.ignored ?? []).filter((w) => !w.startsWith("(")));
  const v = vocabulary(ont, linker);
  for (const w of causes) (/^\d/.test(w) || FIGURE.has(w) || OPERATOR_WORDS.has(w) || NEGATORS.has(w) || ASKING.has(w) || v.known(w) ? out.unsupported : out.unknown).push(w);
  return out;
}
function knownList(a, ont) {
  const used = a.definitionsUsed.find((d) => d.kind === "metric");
  const base = used ? ont.metrics[used.id]?.base : void 0;
  return {
    definitions: [...new Set(Object.entries(ont.dimensions).filter(([, d]) => !base || d.entity === base).map(([id]) => dimLabel(ont, id)))],
    metrics: [...new Set(Object.entries(ont.metrics).map(([id, m]) => m.synonyms[0] ?? humanize(id)))]
  };
}
var HANGING = ["the", "a", "an", "in", "on", "at", "of", "for", "from", "with", "by", "to", "and", "or", ...NEGATORS];
function without(question, drop) {
  let text = question.toLowerCase().replace(/\s*[?!.]+\s*$/, "");
  const gone = /* @__PURE__ */ new Set();
  for (const w of drop) {
    const re = new RegExp(`(?<![\\p{L}\\p{N}])((?:(?:${[...new Set(HANGING)].join("|")})\\s+)*)${escRe(w)}(?![\\p{L}\\p{N}])`, "gu");
    text = text.replace(re, (_, hung) => {
      gone.add(w);
      for (const h of hung.trim().split(/\s+/)) if (NEGATORS.has(h)) gone.add(h);
      return " ";
    });
  }
  for (; ; ) {
    const shorter = text.replace(new RegExp(`(?<![\\p{L}\\p{N}])(?:${[...new Set(HANGING)].join("|")})\\s*$`, "u"), "").trimEnd();
    if (shorter === text) break;
    text = shorter;
  }
  text = text.replace(/\s+/g, " ").trim();
  return text && gone.size ? { question: text, leftOut: tokensIn(question, [...gone]) } : void 0;
}
function rewordings(question, words2, ont, linker) {
  const s = preprocess(question);
  const counting = /(?<![a-z0-9])(?:how many|number of|count of|count|list)(?![a-z0-9])/.test(s);
  const all = [...words2.unknown, ...words2.unsupported, ...words2.ambiguous];
  const out = [];
  const push = (x) => {
    if (x && x.question !== s.replace(/\s*[?!.]+\s*$/, "") && !out.some((y) => y.question === x.question)) out.push(x);
  };
  if (words2.unknown.length) push(without(question, words2.unknown));
  const v = vocabulary(ont, linker);
  const toks = wordsOfQuestion(question);
  const noun = toks.find((t) => v.entityOfNoun(t));
  const base = noun ? v.entityOfNoun(noun) : void 0;
  if ((counting || /^(?:what|which)(?![a-z0-9])/.test(s)) && !words2.unsupported.some((w) => FIGURE.has(w) || OPERATOR_WORDS.has(w) || NEGATORS.has(w))) {
    const partial = new Set(all.filter((w) => v.metricWords.has(stem(w))).map(stem));
    const cut = (x) => tokenize(x.toLowerCase()).map(stem);
    const phrases = Object.values(ont.metrics).filter((m) => m.agg === "count" && (!base || m.base === base)).flatMap((m) => m.synonyms).filter((x) => !tokenize(x.toLowerCase()).some((w) => NEGATORS.has(w)) && cut(x).some((w) => partial.has(w))).sort((a, b) => Number(!!noun && cut(b).includes(stem(noun))) - Number(!!noun && cut(a).includes(stem(noun))) || cut(a).length - cut(b).length);
    if (phrases[0]) push({ question: `how many ${phrases[0].toLowerCase()}`, leftOut: all.filter((w) => !cut(phrases[0]).includes(stem(w))) });
  }
  if (counting && all.length) {
    push(without(question, all));
    if (noun) push({ question: `how many ${noun.endsWith("s") ? noun : `${noun}s`}`, leftOut: all });
  }
  return out;
}

// src/ordering.ts
var SUP = "newest|latest|most recent|oldest|earliest";
var LEAD = "(?:(?:what|which) (?:is|are|was|were) |(?:show|give|tell|list|get|find)(?: me| us)? )?(?:the )?";
var NUMBER_WORDS = ["one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten", "eleven", "twelve"];
var WORD = NUMBER_WORDS.join("|");
var MEASURE = "(?:in|mm|cm|ft|days?|weeks?|months?|quarters?|years?)(?![a-z0-9])|\\d";
var NUMBER_FORMS = [
  { re: new RegExp(`^(?<lead>${LEAD})(?<sup>${SUP}) (?<num>[1-9]\\d{0,2}|${WORD}) (?<rest>(?!${MEASURE}).+)$`), adjacent: true },
  { re: new RegExp(`^(?<lead>${LEAD})(?<num>${WORD}) (?<sup>${SUP}) (?<rest>.+)$`), adjacent: false },
  { re: new RegExp(`^(?<lead>${LEAD})(?<sup>top|bottom) (?<num>${WORD}) (?<rest>.+)$`), adjacent: true, top: true }
];
function numberFirst(s, ont, holds) {
  for (const f of NUMBER_FORMS) {
    const g = f.re.exec(s)?.groups;
    if (!g) continue;
    const num = g["num"];
    const at = NUMBER_WORDS.indexOf(num);
    const n = at >= 0 ? at + 1 : Number(num);
    if (f.adjacent) {
      const phrase = `${num} ${tokenize(g["rest"])[0] ?? ""}`;
      const defined = [...Object.values(ont.metrics).flatMap((m) => [...m.synonyms, ...m.label ? [m.label] : []]), ...Object.keys(ont.dimensions).flatMap((id) => dimWords(ont, id)), ...Object.entries(ont.entities).flatMap(([id, e]) => [humanize(id), ...e.synonyms ?? []])];
      if (holds(phrase) || defined.some((p) => ` ${tokenize(p.toLowerCase()).join(" ")} `.includes(` ${phrase} `))) return s;
    }
    return f.top ? `${g["lead"]}${g["sup"]} ${n} ${g["rest"]}` : `${g["lead"]}${n} ${g["sup"]} ${g["rest"]}`;
  }
  return s;
}
function parseOrdering(question, ont, holds = () => false) {
  const s = numberFirst(preprocess(question).replace(/\s+/g, " ").trim().replace(/\s*[?!.]+$/, ""), ont, holds);
  const lead = LEAD;
  const before = new RegExp(`^${lead}(?:(?<sup>${SUP})|(?<top>top|bottom) (?<n1>[1-9]\\d{0,2})|(?<n2>[1-9]\\d{0,2}) (?<sup2>${SUP})) (?<rest>.+)$`).exec(s);
  const after = new RegExp(`^(?:which|what) (?<rest>.+?) (?:is|was) (?:the )?(?<sup>${SUP})$`).exec(s);
  const g = (before ?? after)?.groups;
  if (!g) return void 0;
  const word2 = g["sup"] ?? g["sup2"] ?? g["top"];
  const count = g["n1"] ?? g["n2"];
  let rest = g["rest"];
  let by;
  const split = /^(.+) by (?:the )?(.+)$/.exec(rest);
  if (split) {
    rest = split[1];
    by = split[2];
  }
  const phrases = [...Object.values(ont.metrics).flatMap((m) => [...m.synonyms, ...m.label ? [m.label] : []]), ...Object.keys(ont.dimensions).flatMap((id) => dimWords(ont, id))].map((x) => ` ${tokenize(x.toLowerCase()).join(" ")} `);
  const said = ` ${tokenize(s).join(" ")} `;
  if (phrases.some((p) => ` ${p.trim()} `.includes(` ${word2} `) && said.includes(p))) return void 0;
  const n = count ? Number(count) : void 0;
  const top = g["top"] !== void 0;
  if (n === void 0) {
    const words2 = tokenize(rest);
    const noun = words2.find((w) => Object.entries(ont.entities).some(([id, e]) => [humanize(id), ...e.synonyms ?? []].some((x) => stem(x.toLowerCase()) === stem(w)))) ?? words2[0] ?? "";
    if (/[^s]s$/.test(noun)) return void 0;
  }
  return { mention: top ? `${word2} ${n}` : word2, word: word2, direction: ["oldest", "earliest", "bottom"].includes(word2) ? "asc" : "desc", ...n !== void 0 ? { n } : {}, top, rest, ...by ? { by } : {} };
}
var GOES_ON = /^(?:this|last|past|previous|prior|current|today|yesterday|since|between|during|before|after|in|on|from|for|of|with|without|having|that|which|where|whose|not|no|excluding|except|missing|lacking|q[1-4]|(?:19|20)\d{2})(?![a-z0-9])/;
function namesColumn(ont, words2) {
  const want = tokenize(words2).map(stem).join(" ");
  if (want === "date") return true;
  return Object.keys(ont.dimensions).some((id) => ont.dimensions[id].type !== "string" && [dimLabel(ont, id), ...dimWords(ont, id)].some((w) => tokenize(w).map(stem).join(" ") === want));
}
function conditionAfterColumn(ont, o) {
  if (!o.by || namesColumn(ont, o.by)) return o;
  const parts = `${o.rest} by ${o.by}`.split(" by ");
  for (let i = 1; i < parts.length; i++) {
    const tail = parts.slice(i).join(" by ").replace(/^the /, "").split(" ");
    for (let k = tail.length - 1; k >= 1; k--) {
      const column = tail.slice(0, k).join(" ");
      if (!namesColumn(ont, column)) continue;
      const more = tail.slice(k).join(" ");
      return GOES_ON.test(more) ? { ...o, rest: `${parts.slice(0, i).join(" by ")} ${more}`, by: column.replace(/[,;:]+$/, "") } : o;
    }
  }
  return o;
}
var dimsOf = (ont, entity) => Object.keys(ont.dimensions).filter((id) => ont.dimensions[id].entity === entity);
var numberColumns = (ont, entity) => dimsOf(ont, entity).filter((id) => {
  const d = ont.dimensions[id];
  return d.type === "number" && !/(^|_)id$/i.test(d.column) && d.column !== ont.entities[entity].primaryKey && !hasFlagName(d);
});
function identityColumns(ont, entity) {
  const all = dimsOf(ont, entity).filter((id) => ont.dimensions[id].type !== "date");
  const named = all.filter((id) => /(^|_)(number|code|name|title|label)$/i.test(ont.dimensions[id].column));
  return named.length ? named : all.filter((id) => ont.dimensions[id].column === ont.entities[entity].primaryKey);
}
function orderColumns(ont, linker, entity, o) {
  const dates = dimsOf(ont, entity).filter((id) => ont.dimensions[id].type === "date");
  const numbers = numberColumns(ont, entity).filter((id) => {
    const k = linker.columnKind(id);
    return !!k && k.kind === "other" && !k.expected && k.doubt === void 0 && !!k.hasValues;
  });
  const nouns = [humanize(entity), ...ont.entities[entity].synonyms ?? []].map((x) => x.toLowerCase());
  const called = dimsOf(ont, entity).filter((id) => (ont.dimensions[id].synonyms ?? []).some((x) => x.toLowerCase() === "date" || nouns.some((n) => x.toLowerCase() === `${n} date`)));
  const marked = dates.filter((id) => called.some((c) => ont.dimensions[c].column === ont.dimensions[id].column));
  if (o.by) {
    const want = tokenize(o.by).map(stem).join(" ");
    if (want === "date") return marked.length === 1 ? { columns: marked, why: 'the column the definitions call "date"' } : { columns: dates };
    return { columns: [...dates, ...numbers].filter((id) => [dimLabel(ont, id), ...dimWords(ont, id)].some((w) => tokenize(w).map(stem).join(" ") === want)) };
  }
  const pool = o.top ? [...dates, ...numbers] : dates;
  if (!o.top && marked.length === 1) return { columns: marked, why: dates.length > 1 ? 'the column the definitions call "date"' : "the one date column" };
  return { columns: pool, ...pool.length === 1 ? { why: o.top ? "the one column to order by" : "the one date column" } : {} };
}

// src/accounting.ts
var YES = /* @__PURE__ */ new Set(["yes", "true", "1", "y", "t"]);
var NO = /* @__PURE__ */ new Set(["no", "false", "0", "n", "f"]);
var STRUCTURAL = new Set("a an the of in on at for to and or with by per from than is are was were be am do does did have has had how much many that which what".split(" "));
var CLAUSE = new Set("with that which where who whose but having in of from on at for by per is are was were".split(" "));
var COMPARING = new Set("over under above below more less fewer greater than at least most".split(" "));
var PEOPLE2 = /* @__PURE__ */ new Set(["we", "you", "i", "they"]);
var AUX = /* @__PURE__ */ new Set(["do", "does", "did", "can", "could", "would", "will", "have", "has"]);
var REQUEST2 = /* @__PURE__ */ new Set(["show", "give", "tell", "let", "get", "find", "list"]);
var arr = (v) => Array.isArray(v) ? v : [v];
var isList = (w) => STOP.has(w) || FILLER.has(w);
function words(question) {
  const lower = question.toLowerCase();
  const toks = tokOffsets(lower);
  const raw = toks.map((t) => lower.length === question.length ? question.slice(t.start, t.end) : t.t);
  return { toks, raw, allCaps: question === question.toUpperCase(), lower };
}
var valueDims = (ont, linker) => Object.keys(ont.dimensions).filter((id) => linker.has(id) && ont.dimensions[id].type !== "date");
var dateVerb = (word2, column) => (/ed$/.test(word2) || ["done", "made", "sent", "paid", "sold", "built"].includes(word2)) && dateColumnWords(column).some((w) => verbRoot(w) === verbRoot(word2));
function kindsNeeded(question, ont, linker) {
  const claims = claimsOf(question, ont, linker);
  const toks = tokOffsets(question.toLowerCase());
  const dated = Object.entries(ont.dimensions).filter(([id, d]) => d.type === "date" && !linker.columnKind(id) && toks.some((t) => dateVerb(t.t, d.column))).map(([id]) => id);
  return [.../* @__PURE__ */ new Set([...dated, ...claims.filter((c) => c.kind === "name" && ont.dimensions[c.dim].type !== "date" && !linker.columnKind(c.dim) && claims.some((v) => v.kind === "value" && v.dim !== c.dim && v.from === c.from && v.to === c.to)).map((c) => c.dim)])];
}
function claimsOf(question, ont, linker, at = {}) {
  const { toks, raw, allCaps, lower } = words(question);
  const out = [];
  const stems = toks.map((t) => stem(t.t));
  const text = (a, b) => toks.slice(a, b).map((t) => t.t).join(" ");
  const phrase = (kind, words_, more) => {
    if (words_.length) {
      for (let i = 0; i + words_.length <= toks.length; i++) if (words_.every((w, k) => stems[i + k] === w)) out.push({ kind, from: i, to: i + words_.length, text: text(i, i + words_.length), ...more });
    }
  };
  for (const id of Object.keys(ont.dimensions)) for (const p of namePhrases(ont, id)) phrase("name", p, { dim: id });
  for (const [id, e] of Object.entries(ont.entities)) for (const x of [humanize(id), ...e.synonyms ?? []]) phrase("noun", tokenize(x.toLowerCase()).map(stem), { id });
  for (const [id, m] of Object.entries(ont.metrics)) for (const x of /* @__PURE__ */ new Set([...m.synonyms, humanize(id), ...m.label ? [m.label] : []])) phrase("definition", tokenize(x.toLowerCase()).map(stem), { id });
  const noun = (k) => out.some((c) => c.kind === "noun" && c.from === k);
  const named = (k) => out.some((c) => c.kind === "name" && (c.to === k || c.to === k - 1 && toks[k - 1].t === "is"));
  const dims = valueDims(ont, linker);
  const framed = (k) => {
    const w = toks[k].t;
    const prev = toks[k - 1]?.t ?? "";
    const next = toks[k + 1]?.t ?? "";
    return w === "how" && (next === "many" || next === "much") || (w === "many" || w === "much") && prev === "how" || w === "of" && (prev === "number" || prev === "count") || AUX.has(w) && (PEOPLE2.has(next) || PEOPLE2.has(prev)) || PEOPLE2.has(w) && (AUX.has(prev) || ["have", "has", "had", "do", "did", "need", "want", "are", "were", "can", "could", "would", "will", "got", "get", "know"].includes(next)) || (w === "been" || w === "being") && ["have", "has", "had", "is", "are", "was", "were", "be"].includes(prev) && !!next || REQUEST2.has(w) && (k === 0 || prev === "please" || prev === "you") || (w === "me" || w === "us" && !noun(k + 1)) && REQUEST2.has(prev) || w === "please" && (k === 0 || !next || REQUEST2.has(next)) || (w === "hello" || w === "hi") && k === 0 || w === "there" && [prev, next].some((x) => x === "is" || x === "are" || x === "was" || x === "were");
  };
  for (let a = 0; a < toks.length; a++) for (let b = a + 1; b <= Math.min(toks.length, a + 6); b++) {
    if (b === a + 1 && toks[a].t === "other" && toks[b]?.t === "than") continue;
    if (b - a > 1 && !/^[\s\-/_]*$/.test(lower.slice(toks[b - 2].end, toks[b - 1].start))) break;
    const t = text(a, b);
    const last = toks[b - 1].t;
    const single = b - a === 1;
    for (const d of dims) {
      if (ont.dimensions[d].type === "number" && /^[\d. ]+$/.test(t)) continue;
      let hits = linker.lookup(d, t);
      if (!hits.length && stem(last) !== last) hits = linker.lookup(d, t.slice(0, -1));
      if (!hits.length) {
        let k = a - 1;
        while (k >= 0 && ["a", "an", "the", "any"].includes(toks[k].t)) k--;
        if (NEGATORS.has(toks[k]?.t ?? "") && dims.some((o) => o !== d && linker.lookup(o, t).length > 0)) hits = linker.lookup(d, `${t}s`);
      }
      for (const cl of hits) {
        const spellings = [cl.label, ...cl.raws];
        let optional = false;
        let written = false;
        if (single) {
          const code = spellings.some((r) => new RegExp("^\\p{Lu}{1,3}$", "u").test(r)) && spellings.every((r) => r.toLowerCase() !== r || r.toUpperCase() === r);
          const capitals = !allCaps && raw[a] === raw[a].toUpperCase() && new RegExp("\\p{Lu}", "u").test(raw[a]);
          written = code && capitals;
          if ((NEGATORS.has(t) || t === "yes") && !(code && capitals)) continue;
          if (code && (isList(t) || NEGATORS.has(t)) && !capitals) optional = true;
          else if (!(code && capitals)) {
            const prev = toks[a - 1]?.t;
            const counted = noun(b) && (prev === "many" || prev === "of" && (toks[a - 2]?.t === "number" || toks[a - 2]?.t === "count"));
            if (STRUCTURAL.has(t) && !(!toks[b] || /[,.;:?!()]/.test(lower.slice(toks[b - 1].end, toks[b].start)) || counted || named(a))) optional = true;
            if (framed(a)) optional = true;
          }
        } else if (tokenize(spellings.join(" ").toLowerCase()).length === 0) continue;
        out.push({ kind: "value", from: a, to: b, text: t, dim: d, label: cl.label, ...optional ? { optional } : {}, ...written ? { code: true } : {} });
      }
    }
    if (single) {
      for (const d of linker.holders(t) ?? []) if (!framed(a) && !STRUCTURAL.has(t)) out.push({ kind: "value", from: a, to: b, text: t, dim: d, label: t });
    }
  }
  for (const [a, b] of negationsIn(lower, toks)) {
    if (out.some((c) => c.kind === "value" && c.from === a && c.to === a + 1 && !c.optional)) continue;
    out.push({ kind: "negator", from: a, to: b + 1, text: text(a, b + 1) });
  }
  const zone = at.zone ?? defaultZone();
  const pre = preprocess(question);
  const tm = parseTime(pre, ont.time, wallClock(at.now ?? /* @__PURE__ */ new Date(), zone));
  if (tm) {
    const i = pre.indexOf(tm.matched);
    const nth = tokOffsets(pre.slice(0, i)).length;
    const n = tokOffsets(tm.matched).length;
    let from = toks.findIndex((_, k) => tokOffsets(tm.matched).every((m, j) => toks[k + j]?.t === m.t));
    if (from < 0) from = nth;
    out.push({ kind: "time", from, to: Math.min(toks.length, from + n), text: tm.matched });
  }
  for (const op of operatorsIn(toks)) {
    const from = toks.findIndex((t) => t.start === op.start);
    out.push({ kind: "operator", from, to: from + op.tokens.length, text: op.word });
  }
  return out;
}
var overlaps = (a, b) => a.from < b.to && b.from < a.to;
var covers = (a, b) => a.from <= b.from && a.to >= b.to;
var flat = (list = []) => list.flatMap((f) => f.op === "any" ? flat(f.value) : [f]);
function negatedLists(lower, toks, claims, picked, every) {
  const out = [];
  const things = claims.filter((c) => c.kind === "value" || c.kind === "name");
  const word2 = (k) => toks[k]?.t ?? "";
  const code = (k) => claims.some((c) => c.code && c.from === k);
  const JOIN = ["and", "or", "nor"];
  let excluding = false;
  const chosenItem = (k) => picked.has(k) && (excluding || !NEGATORS.has(word2(k)));
  const ending = (k) => !toks[k + 1] || JOIN.includes(word2(k + 1)) || /[^\s\-/_]/.test(lower.slice(toks[k].end, toks[k + 1].start));
  const smallValue = (k) => ending(k) && claims.some((c) => c.kind === "value" && c.from === k && c.to === k + 1 && (c.code || STOP.has(c.text)));
  const itemWord = (k, joined) => (chosenItem(k) || smallValue(k)) && (!toks[k + 1] || joined && ending(k));
  const lead = (k) => {
    let j = k;
    while (!ending(j) && !code(j) && !chosenItem(j) && ["a", "an", "the", "any", "in", "from", "at", "on", "of", "for", "with", "than"].includes(word2(j))) j++;
    return j;
  };
  const itemAt = (k) => {
    if (NEGATORS.has(word2(k)) && !code(k) && !chosenItem(k)) return void 0;
    if (["over", "under", "above", "below"].includes(word2(k)) && /^\d/.test(word2(k + 1))) return void 0;
    const at = (a) => things.filter((c) => c.from === a && !(c.to - c.from === 1 && STRUCTURAL.has(c.text) && !c.code && !chosenItem(a) && !smallValue(a))).sort((x, y) => y.to - x.to)[0];
    const first = at(k) ?? every?.conditions.find((c) => c.from === k) ?? (chosenItem(k) ? { kind: "value", from: k, to: picked.get(k), text: word2(k) } : void 0);
    if (!first) return void 0;
    let to = first.to;
    let cued = false;
    const named = claims.filter((c) => c.kind === "name" && c.from === k);
    let j = to;
    if (word2(j) === "is") j++;
    const after = things.filter((c) => c.from === j && c.kind === "value" && named.some((n) => n.dim === c.dim)).sort((x, y) => y.to - x.to)[0];
    if (after) {
      to = after.to;
      cued = true;
    } else if (named.length && (word2(j) === "yes" || word2(j) === "no")) {
      to = j + 1;
      cued = true;
    } else for (const n of claims) if (n.kind === "name" && n.from === to && n.dim === first.dim) to = n.to;
    return { to, cued };
  };
  for (const g of claims.filter((c) => c.kind === "negator")) {
    const w = word2(g.from);
    const either = w === "nor" || w === "neither";
    if (either && !every) continue;
    excluding = EXCLUDING.has(w) || either;
    let k = lead(g.to);
    if (excluding && !chosenItem(k) && ["both", "either"].includes(word2(k))) k = lead(k + 1);
    let item = itemAt(k);
    if (!item) continue;
    const items = [{ from: k, to: item.to }];
    let ands = 0;
    let ors = 0;
    let commas = 0;
    for (; ; ) {
      let j = items[items.length - 1].to;
      for (const n of claims) if (n.kind === "noun" && n.from === j) j = Math.max(j, n.to);
      if (!toks[j]) break;
      let joined = /,/.test(lower.slice(toks[j - 1].end, toks[j].start));
      if (joined) commas++;
      if (/[&+]/.test(lower.slice(toks[j - 1].end, toks[j].start))) {
        joined = true;
        ands++;
      }
      while (JOIN.includes(word2(j)) && !itemWord(j, joined)) {
        joined = true;
        if (word2(j) === "and") ands++;
        else ors++;
        j++;
      }
      if (!joined) break;
      const inToo = !excluding && ["or", "nor"].includes(word2(j - 1)) && !code(j) && !claims.some((c) => c.kind === "value" && c.from === j && c.to === j + 1);
      k = j;
      while (!chosenItem(k) && ["a", "an", "the", "any", ...inToo ? ["in"] : [], ...excluding ? ["both", "either", "then"] : ["also"]].includes(word2(k))) k++;
      item = itemAt(k);
      if (!item || item.cued && !excluding || k + 1 < item.to && ["by", "to", "for", "with"].includes(word2(k + 1))) break;
      items.push({ from: k, to: item.to });
    }
    out.push({ neg: g.from, excluding, both: !excluding && (ands > 0 || commas > 0 && !ors), none: excluding || ands === 0 && ors > 0 && commas > 0, items, mention: lower.slice(toks[items[0].from].start, toks[items[items.length - 1].to - 1].end) });
  }
  return out;
}
var LEAVING_OUT = [["excluding"], ["exclude"], ["except"], ["without"], ["other", "than"], ["apart", "from"], ["aside", "from"], ["but", "not"], ["not", "counting"], ["leaving", "out"]];
function excludingWord(toks, held = () => false) {
  for (let i = 0; i < toks.length; i++) {
    const w = LEAVING_OUT.find((x) => x.every((t, k) => toks[i + k]?.t === t));
    if (w && !held(i)) return { from: i, to: i + w.length };
  }
  return void 0;
}
var leftOutMessage = (word2) => `Everything after "${word2}" is read as left out. Say what should be counted before it`;
function definitionReadings(lower, toks, claims, ont, choices) {
  const word2 = (k) => toks[k]?.t ?? "";
  const values = claims.filter((c) => c.kind === "value");
  const names = claims.filter((c) => c.kind === "name");
  const ARTICLES = /* @__PURE__ */ new Set(["a", "an", "the"]);
  const article = (k) => ARTICLES.has(word2(k)) && ![...values, ...names].some((v) => v.from === k && v.to === k + 1 && !(v.kind === "value" && v.optional));
  const found = [];
  for (const [id, m] of Object.entries(ont.metrics)) for (const x of /* @__PURE__ */ new Set([...m.synonyms, ...m.label ? [m.label] : []])) {
    const want = tokenize(x.toLowerCase()).map(stem);
    if (!want.length) continue;
    for (let from = 0; from < toks.length; from++) {
      if (article(from)) continue;
      let to = from;
      let k = 0;
      while (k < want.length && toks[to]) {
        if (to > from && !/^[\s\-/'’]*$/.test(lower.slice(toks[to - 1].end, toks[to].start))) break;
        if (stem(word2(to)) === want[k]) {
          k++;
          to++;
        } else if (ARTICLES.has(want[k])) k++;
        else if (article(to) && !ARTICLES.has(word2(to - 1))) to++;
        else break;
      }
      if (k === want.length) found.push({ id, from, to });
    }
  }
  const joiner = (k) => ["or", "and", "nor"].includes(word2(k));
  const comma = (k) => k >= 0 && !!toks[k + 1] && /[,&]/.test(lower.slice(toks[k].end, toks[k + 1].start));
  const listed = (v, f) => {
    let a = f.from - 1;
    const before = joiner(a) || comma(a);
    while (joiner(a) || word2(a) === "the") a--;
    let b = f.to;
    const after = joiner(b) || comma(b - 1);
    while (joiner(b) || word2(b) === "the") b++;
    return values.some((w) => w.dim === v.dim && (before && w.to === a + 1 || after && w.from === b));
  };
  return found.filter((f) => {
    const size = f.to - f.from;
    if (found.some((g) => g !== f && g.from <= f.from && g.to >= f.to && g.to - g.from > size)) return false;
    if (found.some((g) => g.id !== f.id && overlaps(f, g) && g.to - g.from >= size)) return false;
    if ([...values, ...names].some((c) => overlaps(f, c) && !covers(f, c))) return false;
    if (claims.some((c) => c.kind === "time" && overlaps(f, c))) return false;
    for (const v of values) {
      if (!covers(f, v)) continue;
      let k2 = v.from;
      while (k2 > 0 && ["is", "of", "equals", "not", "the", "a", "an"].includes(word2(k2 - 1))) k2--;
      if (names.some((n) => n.dim === v.dim && (n.to === k2 && n.from < f.from || n.from === v.to && n.to > f.to)) || listed(v, f)) return false;
    }
    let k = f.from - 1;
    while (k >= 0 && ["a", "an", "the", "any", "of", "yet", "even", "in", "from", "at", "for", "with"].includes(word2(k))) k--;
    if (NEGATORS.has(word2(k)) || ["by", "per", "each", "every"].includes(word2(k))) return false;
    if ((joiner(f.from - 1) || comma(f.from - 1)) && claims.some((c) => c.kind === "negator" && c.to <= f.from)) return false;
    return !Object.entries(choices).some(([key2, id]) => id.includes("=") && tokOffsets(key2.toLowerCase()).some((t) => toks.slice(f.from, f.to).some((x) => x.t === t.t)));
  });
}
function account(input) {
  const { question, ontology: ont, linker, query: sq } = input;
  const choices = input.choices ?? {};
  const { toks, lower } = words(question);
  const all = claimsOf(question, ont, linker, { ...input.now ? { now: input.now } : {}, ...input.zone ? { zone: input.zone } : {} });
  const excludedDefinitions = all.filter((d) => {
    if (d.kind !== "definition" || sq.exists || ont.metrics[d.id].agg !== "count" || !ont.metrics[d.id].where?.length) return false;
    let k = d.from - 1;
    while (k >= 0 && ["a", "an", "the", "any"].includes(toks[k].t)) k--;
    const negator = all.find((g) => g.kind === "negator" && g.to === k + 1);
    if (!negator) return false;
    const base = nounCount(lower, toks[negator.from].start, toks[d.to - 1].end, ont.metrics[d.id].base, ont, linker, { now: input.now ?? /* @__PURE__ */ new Date(), ...input.zone ? { zone: input.zone } : {}, ...input.defaultTrust ? { defaultTrust: input.defaultTrust } : {}, choices }).metric;
    const c = base === sq.metric ? complementOf(ont, base, d.id)?.filter : void 0;
    if (!c) return false;
    return flat(sq.filters).some((f) => f.op === "neq" && f.dimension === c.dimension && JSON.stringify(arr(f.value)) === JSON.stringify(arr(c.value)));
  });
  const byName = (d) => d.to - d.from > 1 || Object.values(choices).includes(d.id);
  const phrases = [...definitionReadings(lower, toks, all, ont, choices).filter((f) => f.id === sq.metric || f.id === sq.exists?.metric), ...excludedDefinitions.filter(byName)];
  const claims = all.filter((c) => !((c.kind === "value" || c.kind === "negator" || c.kind === "operator") && phrases.some((f) => covers(f, c))));
  const values = claims.filter((c) => c.kind === "value");
  const names = claims.filter((c) => c.kind === "name");
  const nouns = claims.filter((c) => c.kind === "noun");
  const defs = claims.filter((c) => c.kind === "definition");
  const times = claims.filter((c) => c.kind === "time");
  const orig = (a, b) => question.slice(toks[a].start, toks[b - 1].end);
  const spanText = (a, b) => toks.slice(a, b).map((t) => t.t).join(" ");
  const mismatch = (message, at_ = []) => ({ ok: false, kind: "internal_mismatch", words: at_.map((x) => spanText(x.from, x.to)), message });
  const metrics = [sq.metric, ...sq.exists ? [sq.exists.metric] : []];
  const reach = new Set(metrics.flatMap((m2) => reachableDimensions(ont, m2)));
  const sure = new Set(metrics.flatMap((m2) => reachableDimensions(ont, m2, { reviewedOnly: true })));
  const dimOf = (id) => ont.dimensions[id];
  const conditions = [...flat(sq.filters), ...flat(sq.exists?.filters)];
  const groups = sq.groupBy ?? [];
  const flagColumn = (d) => linker.columnKind(d)?.kind === "yesno";
  const couldBeFlag = (d) => dimOf(d).type !== "date" && (!linker.columnKind(d) || flagColumn(d));
  const tied = (a, b) => Object.values(ont.joins ?? {}).some((j) => j.on.some((o) => j.from === dimOf(a).entity && j.to === dimOf(b).entity && o.left === dimOf(a).column && o.right === dimOf(b).column || j.from === dimOf(b).entity && j.to === dimOf(a).entity && o.left === dimOf(b).column && o.right === dimOf(a).column));
  const negationBefore = (a) => {
    const between2 = ["been", "being", "be", "yet", "even", "ever", ...NEGATORS.has(toks[a]?.t ?? "") ? [] : ["a", "an", "the", "any", "in", "from", "at", "on", "of", "for", "with"]];
    let k = a - 1;
    while (k >= 0 && between2.includes(toks[k].t)) k--;
    return claims.some((c) => c.kind === "negator" && c.to === k + 1);
  };
  const cuesAt = (a, b) => {
    let k = a;
    while (k > 0 && ["is", "the", "a", "an", "not"].includes(toks[k - 1].t)) k--;
    const before = names.filter((n) => n.to === k);
    const after2 = names.filter((n) => n.from === b);
    const found = [...before, ...after2];
    return { dims: [...new Set(found.map((n) => n.dim))], spans: found };
  };
  const listCue = (c) => {
    let a = c.from;
    for (let guard = 0; guard < 8; guard++) {
      if (cuesAt(a, c.to).dims.includes(c.dim)) return true;
      let k = a - 1;
      const between2 = toks[k]?.t;
      const comma = k >= 0 && /,/.test(lower.slice(toks[k].end, toks[a].start));
      if (between2 === "or" || between2 === "and" || between2 === "nor") k--;
      else if (!comma) return false;
      while (between2 && toks[k]?.t === "the") k--;
      const prev = values.find((v) => v.dim === c.dim && v.to === k + 1);
      if (!prev) return false;
      a = prev.from;
    }
    return false;
  };
  const picked = /* @__PURE__ */ new Map();
  for (const [key2, id] of Object.entries(choices)) {
    const k = tokOffsets(key2.toLowerCase()).map((t) => t.t);
    if (!k.length) continue;
    if (!id.includes("=") || id.startsWith("not:") || id.endsWith("=no") && NEGATORS.has(k[0])) continue;
    for (let i = 0; i + k.length <= toks.length; i++) if (k.every((w, j) => toks[i + j].t === w)) picked.set(i, i + k.length);
  }
  const lists = negatedLists(lower, toks, claims, picked).filter((l) => l.items.length > 1);
  const scopeOf = (l) => {
    if (l.none) return "all";
    if (!l.both) return "own";
    const pick = Object.entries(choices).find(([key2]) => key2.toLowerCase() === l.mention)?.[1];
    return pick === "scope:all" ? "all" : pick === "scope:first" ? "first" : "ask";
  };
  const inExcluded = (a) => lists.some((l) => scopeOf(l) === "all" && l.items.some((i) => a >= i.from && a < i.to));
  const skip = [];
  const chosen = [];
  const settled = [];
  for (const [key2, id] of Object.entries(choices)) {
    const k = tokOffsets(key2.toLowerCase()).map((t) => t.t);
    if (!k.length) continue;
    if (ownEntry(ont.metrics, id)) {
      const at_2 = toks.flatMap((t, i) => k.includes(t.t) ? [{ from: i, to: i + 1 }] : []);
      if (!at_2.length) continue;
      if (!metrics.includes(id) && !excludedDefinitions.some((d) => d.id === id)) return mismatch(`the chosen definition ${id} is not the one the query counts`, at_2);
      settled.push(...at_2);
      continue;
    }
    const spots = [];
    for (let i = 0; i + k.length <= toks.length; i++) if (k.every((w, j) => toks[i + j].t === w)) spots.push(i);
    if (!spots.length) continue;
    const joinsItems = (i) => lists.some((l) => l.items.some((x, n) => n > 0 && i >= l.items[n - 1].to && i < x.from));
    const at_ = spots.find((i) => !joinsItems(i)) ?? spots[0];
    const span = { from: at_, to: at_ + k.length };
    if (id === "grammar") {
      for (const i of spots) skip.push({ from: i, to: i + k.length });
      continue;
    }
    if (id.startsWith("metric:")) {
      if (sq.metric !== id.slice(7)) return mismatch(`the chosen definition ${id.slice(7)} is not the one the query counts`, [span]);
      skip.push(span);
      continue;
    }
    const m2 = /^(not:)?([^=]+)=(.*)$/.exec(id);
    if (!m2 || !ont.dimensions[m2[2]]) continue;
    const goesOn = lists.some((l) => scopeOf(l) === "own" && l.items.some((x, n) => n > 0 && x.from === span.from && l.items.slice(0, n).every((y) => values.some((v) => v.dim === m2[2] && v.from === y.from && v.to === y.to))));
    const dim = m2[2];
    const label = m2[3];
    const negated = !!m2[1] || goesOn || negationBefore(span.from) || inExcluded(span.from) || (excludingWord(toks)?.to ?? Infinity) <= span.from;
    const flag = (label === "yes" || label === "no") && couldBeFlag(dim) && !values.some((v) => v.dim === dim && v.from === span.from && v.to === span.to);
    const want = flag ? label === "yes" !== negated : void 0;
    const has = conditions.some((f) => {
      if (f.dimension !== dim) return false;
      const vs = arr(f.value).map((v) => String(v).toLowerCase());
      if (flag) return want ? ["eq", "in"].includes(f.op) && vs.every((v) => YES.has(v)) || f.op === "gt" || f.op === "present" : ["eq", "in"].includes(f.op) && vs.every((v) => NO.has(v)) || f.op === "neq" && vs.every((v) => YES.has(v));
      return (negated ? f.op === "neq" : f.op === "eq" || f.op === "in") && vs.includes(label.toLowerCase());
    });
    if (!has) return mismatch(`the query does not do what was chosen for "${key2}" (${id})`, [span]);
    chosen.push({ ...span, dim, id });
  }
  const chosenAt = (a, b) => chosen.filter((c) => c.from < b && a < c.to);
  const excused = new Set((input.excused ?? []).map((w) => w.toLowerCase()));
  const isExcused = (c) => excused.size > 0 && toks.slice(c.from, c.to).some((t) => excused.has(t.t));
  const needs = [];
  for (const f of conditions) {
    const negated = f.op === "neq" || f.op === "empty" || f.op === "unlinked";
    const need = { filter: f, negated, per: [] };
    const asDefinition = defs.filter((d2) => (ont.metrics[d2.id].where ?? []).some((w) => w.dimension === f.dimension && JSON.stringify(arr(w.value)) === JSON.stringify(arr(f.value)) && (f.op !== "neq" || w.op === "neq" || excludedDefinitions.includes(d2))));
    if (f.op === "linked" || f.op === "unlinked") {
      const to = ont.joins[f.join].to;
      need.per.push({ value: to, spans: nouns.filter((n) => n.id === to) });
      needs.push(need);
      continue;
    }
    const d = f.dimension;
    const own2 = names.filter((n) => n.dim === d);
    const lows = arr(f.value).map((v) => String(v).toLowerCase());
    const flagValue = f.value !== null && flagColumn(d) && lows.every((v) => YES.has(v) || NO.has(v));
    const cueOfValue = (n) => {
      const k = toks[n.to]?.t === "is" ? n.to + 1 : n.to;
      return values.some((v) => v.dim === d && (v.from === n.to || v.from === k)) || !!toks[k] && linker.has(d) && linker.lookup(d, `${toks[k].t}s`).length > 0;
    };
    if (f.op === "empty" || f.op === "present" || f.value === null) need.per.push({ value: f.op, spans: [...own2.filter((n) => !cueOfValue(n)), ...asDefinition] });
    else if (["gt", "gte", "lt", "lte"].includes(f.op) || dimOf(d).type === "number" && !flagValue && typeof arr(f.value)[0] === "number" && !values.some((v) => v.dim === d)) {
      const nums = toks.flatMap((t, i) => /^\d/.test(t.t) ? [{ kind: "value", from: i, to: i + 1, text: t.t }] : []);
      need.per.push({ value: f.value, spans: [...f.op === "gt" && Number(f.value) === 0 ? own2 : [], ...nums, ...asDefinition] });
    } else if (dimOf(d).type === "date") need.per.push({ value: f.value, spans: times });
    else {
      if (flagValue) {
        need.flag = f.op === "neq" ? !lows.every((v) => YES.has(v)) : lows.every((v) => YES.has(v));
        need.negated = !need.flag;
      }
      for (const value of flagValue ? [lows[0]] : arr(f.value)) {
        const key2 = String(value).toLowerCase();
        const spans = [...asDefinition];
        if (flagValue) for (const n of own2) spans.push((toks[n.to]?.t === "yes" || toks[n.to]?.t === "no") && !values.some((v) => v.code && v.from === n.to) ? { ...n, to: n.to + 1 } : n);
        const same2 = (v) => v.label.toLowerCase() === key2 || linker.lookup(v.dim, String(value)).some((c) => c.label === v.label);
        spans.push(...values.filter((v) => v.dim === d && same2(v)));
        if (!spans.length) spans.push(...values.filter(same2));
        if (!spans.length && !flagValue) {
          const have = new Set([String(value), ...linker.rawsFor(d, String(value))].flatMap((x) => tokenize(x.toLowerCase())));
          for (let a = 0; a < toks.length; a++) {
            let b = a;
            while (b < toks.length && (have.has(toks[b].t) || have.has(stem(toks[b].t)))) b++;
            if (b > a) {
              if (toks.slice(a, b).some((t) => !STRUCTURAL.has(t.t))) spans.push({ kind: "value", from: a, to: b, text: spanText(a, b), dim: d, label: String(value) });
              a = b;
            }
          }
        }
        need.per.push({ value, spans: spans.filter((x) => x.kind === "definition" || !phrases.some((f2) => covers(f2, x))) });
      }
    }
    needs.push(need);
  }
  const used = [];
  const taken = /* @__PURE__ */ new Map();
  const assignment = needs.map(() => []);
  const order = needs.map((_, i) => i).sort((a, b) => needs[a].per.reduce((n, p) => n + p.spans.length, 0) - needs[b].per.reduce((n, p) => n + p.spans.length, 0));
  let steps = 0;
  const place = (o, p) => {
    if (o === order.length) return true;
    if (++steps > 4e3) return false;
    const i = order[o];
    const need = needs[i];
    if (p === need.per.length) return place(o + 1, 0);
    for (const span of [...need.per[p].spans].sort((a, b) => Number(!!a.optional) - Number(!!b.optional) || b.to - b.from - (a.to - a.from) || a.from - b.from)) {
      if (skip.some((x) => overlaps(span, x))) continue;
      const pinned = chosenAt(span.from, span.to);
      if (pinned.length && !pinned.some((c) => c.dim === need.filter.dimension)) continue;
      const mine = [];
      let free = true;
      for (let k = span.from; k < span.to; k++) {
        const by = taken.get(k);
        if (by !== void 0 && by !== i) free = false;
        else if (by === void 0) mine.push(k);
      }
      if (!free) continue;
      for (const k of mine) taken.set(k, i);
      assignment[i].push(span);
      if (place(o, p + 1)) return true;
      for (const k of mine) taken.delete(k);
      assignment[i].pop();
    }
    return false;
  };
  if (!place(0, 0)) {
    const poor = needs.filter((n) => n.per.some((p) => !p.spans.length));
    return mismatch(`the query has ${poor.length ? "a condition no word of the question asks for" : "two conditions that rest on the same words"}: ${(poor.length ? poor : needs).map((n) => `${n.filter.dimension || n.filter.join} ${n.filter.op} ${JSON.stringify(n.filter.value)}`).join(", ")}`, poor.length ? [] : assignment.flat());
  }
  assignment.forEach((spans) => used.push(...spans));
  const notes = [];
  for (const [i, spans] of assignment.entries()) {
    const distinct = [...new Map(spans.filter((s) => s.kind === "value").map((s) => [`${s.from}:${s.to}`, s])).values()].sort((a, b) => a.from - b.from);
    for (let k = 1; k < distinct.length; k++) {
      const x = distinct[k - 1];
      const y = distinct[k];
      const gapToks = toks.slice(x.to, y.from).map((t) => t.t);
      if (gapToks.some((t) => t === "or" || t === "and" || t === "nor") || /[,&]/.test(lower.slice(toks[x.to - 1].end, toks[y.from]?.start ?? lower.length))) continue;
      const f = needs[i].filter;
      if (!gapToks.length && !names.some((n) => n.from === x.from && n.to === x.to || n.from === y.from && n.to === y.to) && (f.op === "in" || f.op === "neq") && /^\s+$/.test(lower.slice(toks[x.to - 1].end, toks[y.from].start))) {
        notes.push(`"${orig(x.from, y.to)}" -> ${f.op === "neq" ? "neither" : "either"} of the two values of ${f.dimension}`);
        continue;
      }
      return { ok: false, kind: "unknown_value", words: [orig(x.from, x.to), orig(y.from, y.to)], message: `"${orig(x.from, x.to)}" and "${orig(y.from, y.to)}" are two values of ${needs[i].filter.dimension} that nothing joins: it could mean both at once or either (name them in one list, "A or B")` };
    }
  }
  const groupSpans = [];
  for (const g of groups) {
    const gw = groupWords(ont, g).map((w) => tokenize(w).map(stem));
    const byName2 = /(^|_)(name|title|label)$/i.test(dimOf(g).column) || dimOf(g).column === dimOf(g).entity;
    const found = [...names.filter((n) => n.dim === g), ...byName2 ? nouns.filter((n) => n.id === dimOf(g).entity) : []];
    for (const w of gw) for (let i = 0; i + w.length <= toks.length; i++) if (w.every((x, k) => stem(toks[i + k].t) === x)) found.push({ kind: "name", from: i, to: i + w.length, text: spanText(i, i + w.length), dim: g });
    const where = toks.findIndex((t) => t.t === "where");
    if (where >= 0) found.push({ kind: "name", from: where, to: where + 1, text: "where", dim: g });
    if (!found.length) return mismatch(`the query groups by ${g}, which no word of the question asks for`);
    groupSpans.push(...found.filter((c) => c.from > 0 && ["by", "per", "each", "every", "and", ",", "the", "a", "an"].includes(toks[c.from - 1].t) || c.text === "where"));
    used.push(...found);
  }
  if (sq.time && !times.length) return mismatch("the query has a period that no word of the question asks for");
  if (sq.time) used.push(...times);
  const own = new Set(metrics.flatMap((id) => {
    const m2 = ont.metrics[id];
    return [...m2.synonyms, humanize(id), ...m2.label ? [m2.label] : []].flatMap((x) => tokenize(x.toLowerCase())).map(stem);
  }));
  const metricWord = (k) => own.has(stem(toks[k].t)) && !isList(toks[k].t);
  const usedAt = (k) => used.some((u) => u.from <= k && k < u.to);
  const inUsed = (c) => {
    for (let k = c.from; k < c.to; k++) if (!usedAt(k)) return false;
    return true;
  };
  const heldByLonger = (c) => [...used, ...nouns, ...defs.filter((d) => metrics.includes(d.id) && !ont.metrics[d.id].where?.length), ...values.filter((v) => used.some((u) => u.from === v.from && u.to === v.to && u.dim === v.dim))].some((u) => covers(u, c) && u.to - u.from > c.to - c.from);
  const readingsAt = (a, b) => {
    const out = [];
    let dims = values.filter((v) => v.from === a && v.to === b && reach.has(v.dim) && !v.optional);
    const confirmed = dims.filter((v) => sure.has(v.dim));
    if (confirmed.length) dims = confirmed;
    const best = Math.max(0, ...dims.map((v) => trustRank(trustOf(ont, "dimension", v.dim, input.defaultTrust ?? "reviewed"))));
    dims = dims.filter((v) => trustRank(trustOf(ont, "dimension", v.dim, input.defaultTrust ?? "reviewed")) === best);
    for (const v of dims) if (!out.some((o) => o.dim === v.dim || tied(o.dim, v.dim))) out.push({ id: `${v.dim}=${v.label}`, label: `the value "${v.label}" of ${v.dim}`, dim: v.dim });
    const flags = names.filter((n) => n.from === a && n.to === b && reach.has(n.dim) && couldBeFlag(n.dim));
    const counted2 = flags.filter((n) => dimOf(n.dim).entity === ont.metrics[sq.metric].base);
    for (const n of counted2.length ? counted2 : flags) if (!out.some((o) => o.dim === n.dim)) out.push({ id: `${n.dim}=yes`, label: `the yes/no column ${n.dim}`, dim: n.dim });
    if (b - a > 1 && NEGATORS.has(toks[a].t) && out.length) {
      for (const v of values) if (v.from === a + 1 && v.to === b && reach.has(v.dim)) out.push({ id: `not:${v.dim}=${v.label}`, label: `not the value "${v.label}" of ${v.dim}`, dim: v.dim });
      for (const n of names) if (n.from === a + 1 && n.to === b && reach.has(n.dim) && couldBeFlag(n.dim) && !out.some((o) => o.id === `${n.dim}=no`)) out.push({ id: `${n.dim}=no`, label: `the yes/no column ${n.dim}, its "no" rows`, dim: n.dim });
    }
    return out;
  };
  const definitionsAt = (a, b) => settled.some((x) => x.from < b && a < x.to) ? [] : defs.filter((d) => d.from <= a && d.to >= b && !!ont.metrics[d.id].where?.length);
  const ambiguous = (a, b, readings) => {
    const mention = spanText(a, b);
    return {
      ok: false,
      kind: "ambiguous",
      words: [mention],
      message: `"${orig(a, b)}" can be read in more than one way (${readings.map((r) => r.label).join("; ")}), and nothing in the question says which`,
      clarification: { kind: "value", mention, question: `"${mention}" can be read in more than one way here. Which do you mean?`, interpretations: readings.map((r) => ({ id: r.id, label: r.label })) }
    };
  };
  const unknown = (c, what) => ({ ok: false, kind: "unknown_value", words: [orig(c.from, c.to)], message: `"${orig(c.from, c.to)}" ${what}, and the query does not use it` });
  for (const [i, spans] of assignment.entries()) for (const s of spans) {
    const f = needs[i].filter;
    if (s.kind !== "value" || !f.dimension) continue;
    if (!(chosenAt(s.from, s.to).some((c) => c.dim === f.dimension) || cuesAt(s.from, s.to).dims.includes(f.dimension))) continue;
    for (const id of metrics) {
      const where = ont.metrics[id].where ?? [];
      if (!where.length || where.some((w) => w.dimension === f.dimension)) continue;
      const said = defs.filter((d) => d.id === id);
      if (said.length && said.every((d) => overlaps(d, s))) return mismatch(`the words "${orig(s.from, s.to)}" are the value of ${f.dimension} here, and the definition ${id} rests on them too`, [s]);
    }
  }
  for (const [i, spans] of assignment.entries()) for (const s of spans) {
    const f = needs[i].filter;
    if (!f.dimension || f.value === null) continue;
    if (chosenAt(s.from, s.to).length) continue;
    const cue = cuesAt(s.from, s.to);
    if (cue.dims.includes(f.dimension) || listCue({ from: s.from, to: s.to, dim: f.dimension })) continue;
    const pinnedElsewhere = values.find((v) => v.from === s.from && v.to === s.to && reach.has(v.dim) && cue.dims.includes(v.dim));
    if (pinnedElsewhere && !tied(pinnedElsewhere.dim, f.dimension)) return unknown(pinnedElsewhere, `stands beside the name of ${pinnedElsewhere.dim}`);
    const readings = readingsAt(s.from, s.to).filter((r) => !cue.dims.length || cue.dims.includes(r.dim) || !values.some((v) => v.from === s.from && cue.dims.includes(v.dim)));
    const distinct = new Set(readings.map((r) => r.id));
    if (distinct.size > 1 && (!needs[i].flag || readings.some((r) => r.dim !== f.dimension))) return ambiguous(s.from, s.to, readings);
    if (values.some((v) => v.from === s.from && v.to === s.to)) {
      const d = definitionsAt(s.from, s.to).find((x) => x.to - x.from === s.to - s.from && !ont.metrics[x.id].where.some((w) => w.dimension === f.dimension));
      if (d) return ambiguous(s.from, s.to, [...readings, { id: `metric:${d.id}`, label: `the definition ${d.id}` }]);
    }
  }
  for (const [i, spans] of assignment.entries()) for (const s of spans) {
    const f = needs[i].filter;
    if (s.kind !== "value" || s.to - s.from !== 1 || !LIMITERS.has(s.text) || !f.dimension) continue;
    if (chosenAt(s.from, s.to).length || cuesAt(s.from, s.to).dims.includes(f.dimension) || listCue({ from: s.from, to: s.to, dim: f.dimension })) continue;
    return ambiguous(s.from, s.to, [...readingsAt(s.from, s.to), { id: "grammar", label: `no condition: "${s.text}" is only part of the sentence` }]);
  }
  for (const l of lists) {
    const scope = scopeOf(l);
    if (scope === "own") continue;
    if (scope === "ask") return {
      ok: false,
      kind: "ambiguous",
      words: [l.mention],
      message: `"${orig(l.items[0].from, l.items[l.items.length - 1].to)}" follows a negation that may reach every item or only the first`,
      clarification: { kind: "value", mention: l.mention, question: `Does the negation before "${l.mention}" reach every item or only the first?`, interpretations: [{ id: "scope:all", label: "none of them" }, { id: "scope:first", label: "only the first is excluded" }] }
    };
    for (const [k, item] of l.items.entries()) {
      if (skip.some((x) => overlaps(item, x)) || isExcused(item)) continue;
      const mine = needs.filter((_, i) => assignment[i].some((s) => overlaps(s, item)));
      const wanted = scope === "all" || k === 0;
      if (!mine.length || mine.some((n) => n.negated !== wanted)) return mismatch(`"${orig(item.from, item.to)}" is in a list after a negation: it has to be ${wanted ? "excluded" : "required"}, and the query does not do that`, [item]);
    }
  }
  const after = claims.filter((c) => c.kind === "negator" && EXCLUDING.has(toks[c.from].t));
  if (after.length) for (const [i, n] of needs.entries()) {
    if (n.negated || !n.filter.dimension || n.filter.value === null) continue;
    for (const s of assignment[i]) {
      if (s.kind !== "value" || !after.some((g) => g.to <= s.from)) continue;
      let k = s.from - 1;
      while (k >= 0 && (["a", "an", "the"].includes(toks[k].t) || names.some((x) => x.from <= k && k < x.to && x.dim === n.filter.dimension))) k--;
      if (CLAUSE.has(toks[k]?.t ?? "") && !taken.has(k)) continue;
      if (chosenAt(s.from, s.to).length) return mismatch(`"${orig(s.from, s.to)}" follows an excluding word, and nothing says whether it is excluded too or required`, [s]);
      return unknown(s, "follows an excluding word, and nothing says whether it is excluded too or required");
    }
  }
  if (after.length) for (const [i, n] of needs.entries()) {
    if (!["gt", "gte", "lt", "lte"].includes(n.filter.op)) continue;
    for (const s of assignment[i]) {
      const g = after.find((x) => x.to <= s.from);
      if (!g) continue;
      let k = s.from - 1;
      while (k > g.to && (COMPARING.has(toks[k].t) || names.some((x) => x.from <= k && k < x.to))) k--;
      if (!["and", "or", "nor"].includes(toks[k].t) && !/,/.test(lower.slice(toks[k].end, toks[k + 1].start))) continue;
      return unknown(s, "is compared right after an excluding word's list, and nothing says whether it is excluded too or required");
    }
  }
  for (const v of values) {
    if (!v.code || !["in", "on", "at", "to", "of", "by", "as"].includes(v.text) || chosenAt(v.from, v.to).length || cuesAt(v.from, v.to).dims.includes(v.dim)) continue;
    const list = (w) => w.dim === v.dim && (/,/.test(lower.slice(toks[v.to - 1].end, toks[w.from].start)) || !!w.code && nouns.some((n) => n.from >= w.to));
    if (toks[v.to]?.t === "the" || values.some((w) => w.from === v.to && !w.optional && reach.has(w.dim) && !list(w))) return unknown(v, "is written like a code and can also be the preposition before what follows");
  }
  const timeColumn = sq.time ? dimOf(sq.time.dimension ?? ont.metrics[sq.metric].time ?? "")?.column : void 0;
  const grouped = (c) => groupSpans.some((g) => overlaps(c, g));
  for (const v of values) {
    if (v.optional || !reach.has(v.dim) || isExcused(v)) continue;
    if (skip.some((x) => overlaps(v, x)) || grouped(v) || times.some((t) => covers(t, v))) continue;
    if (chosenAt(v.from, v.to).length) continue;
    if (["over", "under", "above", "below"].includes(v.text) && /^\d/.test(toks[v.to]?.t ?? "") && needs.some((n, i) => ["gt", "gte", "lt", "lte"].includes(n.filter.op) && assignment[i].some((s) => s.from === v.to)) && !cuesAt(v.from, v.to).dims.includes(v.dim)) continue;
    if (timeColumn && v.to - v.from === 1 && dateVerb(v.text, timeColumn)) continue;
    if (needs.some((n, i) => assignment[i].some((s) => covers(s, v)) && (n.filter.dimension === v.dim || n.per.some((p) => String(p.value).toLowerCase() === v.label.toLowerCase())))) continue;
    if (!cuesAt(v.from, v.to).dims.includes(v.dim) && used.some((u) => u.from === v.from && u.to === v.to && (u.kind === "value" || u.dim === v.dim))) continue;
    if (heldByLonger(v)) continue;
    if (metrics.some((id) => (ont.metrics[id].where ?? []).some((w) => w.dimension === v.dim && arr(w.value).some((x) => String(x).toLowerCase() === v.label.toLowerCase())))) continue;
    if (values.some((w) => w !== v && w.dim === v.dim && w.label === v.label && w.text === v.text && assignment.flat().some((s) => covers(s, w)))) continue;
    if (values.some((w) => covers(w, v) && w.to - w.from > v.to - v.from && reach.has(w.dim))) continue;
    if (names.some((n) => n.from === v.from && n.to === v.to && (values.some((w) => w.dim === n.dim && (w.from === n.to || toks[n.to]?.t === "is" && w.from === n.to + 1)) || (toks[n.to]?.t === "yes" || toks[n.to]?.t === "no") && !values.some((w) => w.code && w.from === n.to)))) continue;
    const readings = readingsAt(v.from, v.to);
    const cued = cuesAt(v.from, v.to).dims.includes(v.dim);
    const def = definitionsAt(v.from, v.to).find((d) => metrics.includes(d.id));
    if (!cued && inDefinition(v)) {
      if (def && !ont.metrics[def.id].where.some((w) => w.dimension === v.dim)) return ambiguous(v.from, v.to, [...readings, { id: `metric:${def.id}`, label: `the definition ${def.id}` }]);
      continue;
    }
    if (!cued && readings.length > 1) return ambiguous(v.from, v.to, readings);
    return unknown(v, `is a value of ${[...new Set(values.filter((w) => w.from === v.from && w.to === v.to && reach.has(w.dim)).map((w) => w.dim))].join(", ")}`);
  }
  function inDefinition(c) {
    return defs.some((d) => metrics.includes(d.id) && covers(d, c)) || c.to - c.from === 1 && metricWord(c.from);
  }
  for (const n of names) {
    if (!reach.has(n.dim) || !flagColumn(n.dim) || isExcused(n) || skip.some((x) => overlaps(n, x)) || chosenAt(n.from, n.to).length) continue;
    if (inUsed(n) || grouped(n) || heldByLonger(n) || inDefinition(n) || times.some((t) => covers(t, n))) continue;
    if (names.some((m2) => m2 !== n && overlaps(m2, n) && (m2.to - m2.from > n.to - n.from || used.some((u) => u.dim === m2.dim && overlaps(u, m2))))) continue;
    if (toks.slice(n.from, n.to).every((t) => isList(t.t))) continue;
    return unknown(n, `names the yes/no column ${n.dim}`);
  }
  if (!sq.time) for (const d of reach) {
    const k = linker.columnKind(d);
    if (dimOf(d).type !== "date" || !k || k.kind !== "other" || !k.hasBlank) continue;
    for (const [i, t] of toks.entries()) {
      const at_ = { from: i, to: i + 1 };
      if (!dateVerb(t.t, dimOf(d).column) || inUsed(at_) || needs.some((n) => n.filter.dimension === d) || skip.some((x) => overlaps(at_, x)) || chosenAt(i, i + 1).length || isExcused(at_)) continue;
      if (names.some((n) => n.from <= i && n.to > i && n.to - n.from > 1) || defs.some((x) => metrics.includes(x.id) && covers(x, at_)) || groupSpans.some((g) => overlaps(g, at_))) continue;
      return unknown(at_, `says what the date column ${d} records, and that column is empty for some rows`);
    }
  }
  for (const f of sq.filters ?? []) if (f.op === "any") {
    const members = f.value.map((m2) => {
      const i = needs.findIndex((n) => n.filter === m2);
      return { i, negated: needs[i]?.negated, span: assignment[i]?.[0] };
    }).filter((m2) => m2.span).sort((a, b) => a.span.from - b.span.from);
    for (let k = 1; k < members.length; k++) {
      const first = members[0];
      const later = members[k];
      let or = later.span.from - 1;
      while (["a", "an", "the", "any", "in"].includes(toks[or]?.t ?? "")) or--;
      if (!first.negated || later.negated || toks[or]?.t !== "or" || !claims.some((c) => c.kind === "negator" && c.to <= first.span.from)) continue;
      const [a, b] = [orig(first.span.from, first.span.to), orig(later.span.from, later.span.to)];
      return { ok: false, kind: "unknown_value", words: [orig(first.span.from, later.span.to)], message: `"${orig(first.span.from, later.span.to)}" after a negation can be read two ways (the negation may reach both or only the first). Say "not ${a} and not ${b}" to leave out both` };
    }
  }
  const negators = claims.filter((c) => c.kind === "negator");
  const numeric = conditions.some((f) => ["gt", "gte", "lt", "lte"].includes(f.op));
  const negatedSpans = needs.flatMap((n, i) => n.negated ? assignment[i] : []);
  const between = (a, b) => {
    for (let k = a; k < b; k++) {
      const t = toks[k].t;
      if (!(isList(t) || NEGATORS.has(t) || ["yet", "single", "one", "also", "even", "those", "outside", "been", "being", "be", "set", "filled", "other", "than"].includes(t) || names.some((n) => n.from <= k && k < n.to) || nouns.some((n) => n.from <= k && k < n.to) || negatedSpans.some((s) => s.from <= k && k < s.to))) return false;
    }
    return true;
  };
  const holdsNegation = (g) => values.some((v) => covers(v, g) && used.some((u) => covers(u, v))) || defs.some((d) => metrics.includes(d.id) && covers(d, g)) || used.some((u) => covers(u, g) && u.to - u.from > g.to - g.from);
  for (const g of negators) {
    if (["or", "and"].includes(toks[g.to]?.t ?? "") && !isExcused(g) && !skip.some((x) => overlaps(g, x)) && !values.some((v) => covers(v, g)) && !used.some((u) => u.from === g.to)) return unknown({ from: g.from, to: g.to + 1 }, "is a negation with nothing right after it");
    if (numeric && ["more", "less", "fewer"].includes(toks[g.to]?.t ?? "") && toks[g.to + 1]?.t === "than") continue;
    if (isExcused(g) || skip.some((x) => overlaps(g, x)) || times.some((t) => covers(t, g)) || chosenAt(g.from, g.to).length || holdsNegation(g)) continue;
    const said = new Set(toks.map((t) => stem(t.t)));
    if (metrics.some((id) => ont.metrics[id].synonyms.some((x) => {
      const w = tokenize(x.toLowerCase());
      return w.some((t) => NEGATORS.has(t)) && w.every((t) => NEGATORS.has(t) || said.has(stem(t)));
    }))) continue;
    if (negatedSpans.some((s) => covers(s, g) || s.from >= g.from && (s.from <= g.to || between(g.to, s.from)) || s.to === g.from || s.to < g.from && between(s.to, g.from))) continue;
    return unknown(g, "is a negation");
  }
  for (const [i, n] of needs.entries()) {
    if (!n.negated || !assignment[i].length || assignment[i].some((s) => s.kind === "definition")) continue;
    const said = assignment[i].some((s) => negators.some((g) => g.from <= s.to) || toks.slice(s.from, s.to + 1).some((t) => NO.has(t.t) || NEGATORS.has(t.t))) || negators.length > 0 || toks.some((t) => ["empty", "blank", "unset", "outside", "unfilled"].includes(t.t));
    if (!said) return mismatch(`the query negates ${n.filter.dimension || n.filter.join}, which no word of the question asks for`, assignment[i]);
  }
  for (const t of times) if (!sq.time && !inUsed(t) && !isExcused(t) && !defs.some((d) => metrics.includes(d.id) && covers(d, t)) && !needs.some((n) => dimOf(n.filter.dimension || "")?.type === "date")) return unknown(t, "is a period");
  const m = ont.metrics[sq.metric];
  const listed = conditions.reduce((n, f) => n + Math.max(1, arr(f.value).length), 0);
  const things = listed + groups.length + (sq.time ? 1 : 0) + (sq.exists ? 1 : 0) + (m.where?.length ?? 0);
  for (const o of claims.filter((c) => c.kind === "operator")) {
    if (isExcused(o) || skip.some((x) => overlaps(o, x))) continue;
    if ([...values, ...names, ...defs.filter((d) => metrics.includes(d.id)), ...times].some((c) => covers(c, o) && (c.kind !== "value" || used.some((u) => covers(u, c))))) continue;
    if (times.some((t) => t.from >= o.from && t.from <= o.to + 1)) continue;
    const w = o.text;
    const bothSides = values.some((v) => v.to <= o.from) && values.some((v) => v.from >= o.to);
    const fine = w === "or" || w === "either" ? conditions.length > 0 && (listed > 1 || bothSides || (sq.filters ?? []).some((f) => f.op === "any")) : w === "and" || w === "both" ? things >= 2 || bothSides || toks[o.to]?.t === "where" : w === "only" || w === "just" || w === "within" || w === "during" ? things >= 1 : w === "by" || w === "per" || w === "each" || w === "every" ? groups.length > 0 || names.some((n) => n.to > o.from && n.from < o.from) || values.some((v) => v.from >= o.to && used.some((u) => covers(u, v))) : w === "total" || w === "sum" ? m.agg === "sum" || m.agg === "count" || m.agg === "count_distinct" : w === "average" || w === "mean" ? m.agg === "avg" : ["except", "excluding", "neither", "nor", "other than"].includes(w) ? needs.some((n) => n.negated) : ["at least", "at most", "more than", "less than", "fewer than", "over", "under", "above", "below", "between"].includes(w) ? numeric : false;
    if (!fine) return unknown(o, "is an operator");
  }
  const counted = defs.filter((d) => metrics.includes(d.id) && !!ont.metrics[d.id].where?.length);
  for (const l of negatedLists(lower, toks, claims, picked, { conditions: counted })) {
    const reached = scopeOf(l) === "first" ? l.items.slice(0, 1) : l.items;
    const range = { from: reached[0].from, to: reached[reached.length - 1].to };
    const inside2 = (i) => assignment[i].some((s) => s.kind !== "definition" && s.from > l.neg && overlaps(s, range) && !skip.some((x) => overlaps(s, x)) && !isExcused(s));
    const bare2 = needs.findIndex((n, i) => !n.negated && inside2(i));
    if (bare2 >= 0) return mismatch(`"${orig(range.from, range.to)}" stands where a negation reaches it, and the query requires ${needs[bare2].filter.dimension || needs[bare2].filter.join} instead of excluding it`, [range]);
    const members = (f) => f.value.map((m2) => needs.findIndex((n) => n.filter === m2)).filter((i) => i >= 0);
    if (l.excluding && (sq.filters ?? []).some((f) => f.op === "any" && members(f).some(inside2) && members(f).every((i) => assignment[i].every((s) => s.from > l.neg)))) return mismatch(`"${orig(range.from, range.to)}" stands where a negation reaches it, and the query joins it with "or"`, [range]);
    for (const item of reached) {
      const chosenDefinition = Object.values(choices).some((id) => {
        const d = id.replace(/^metric:/, "");
        return metrics.includes(d) && !!ownEntry(ont.metrics, d)?.where?.length && toks.slice(item.from, item.to).some((t, k) => !nouns.some((n) => n.from <= item.from + k && item.from + k < n.to) && tokenize([ont.metrics[d].label ?? "", ...ont.metrics[d].synonyms].join(" ").toLowerCase()).some((w) => stem(w) === stem(t.t)));
      });
      if (chosenDefinition || !skip.some((x) => overlaps(item, x)) && !isExcused(item) && counted.some((d) => d.from > l.neg && covers(item, d))) return mismatch(`"${orig(item.from, item.to)}" stands where a negation reaches it, and the query counts a definition of these words`, [item]);
    }
  }
  const leftOut = excludingWord(toks, (i) => used.some((u) => u.kind === "value" && u.from <= i && i < u.to) || defs.some((d) => metrics.includes(d.id) && d.from <= i && i < d.to));
  if (leftOut) {
    const later = (c) => c.from >= leftOut.to;
    const byWords = (c) => ["by", "per", "each", "every"].includes(toks[c.from - 1]?.t ?? "") || ["the", "a", "an"].includes(toks[c.from - 1]?.t ?? "") && ["by", "per", "each", "every"].includes(toks[c.from - 2]?.t ?? "");
    const grouping = groups.length ? toks.findIndex((t, i) => i >= leftOut.to && ["by", "per", "each", "every"].includes(t.t)) : -1;
    const positive = needs.some((n, i) => !n.negated && assignment[i].some(later));
    const afterGrouping = grouping >= 0 && needs.some((_, i) => assignment[i].some((x) => x.from > grouping));
    const looseGrouping = groupSpans.length === 0 && groups.length > 0 && used.some((u) => later(u) && u.kind === "name" && !byWords(u) && groups.includes(u.dim) && !needs.some((n) => n.filter.dimension === u.dim));
    const period = !!sq.time && times.some(later);
    const definition = metrics.some((id) => !!ont.metrics[id].where?.length && defs.some((d) => d.id === id && later(d)) && !defs.some((d) => d.id === id && d.from < leftOut.from));
    const limited = toks.some((t, i) => i >= leftOut.to && ["only", "just", "solely", "exclusively", "alone"].includes(t.t) && !used.some((u) => u.from <= i && i < u.to));
    if (positive || afterGrouping || looseGrouping || period || definition || limited) return { ok: false, kind: "unknown_value", words: [orig(leftOut.from, toks.length)], message: leftOutMessage(orig(leftOut.from, leftOut.to)) };
  }
  return { ok: true, ...notes.length ? { notes } : {} };
}

// src/asks.ts
var key = (s) => tokenize(s.toLowerCase()).map(stem).join(" ");
var bare = (q2) => q2.toLowerCase().replace(/[’]/g, "'").replace(/[\s?.!]+$/u, "").replace(/\s+/g, " ").trim().replace(/^(?:(?:please|so|ok|okay|hi|hello|hey)[,!]? )*(?:(?:(?:can|could|would) you (?:please )?(?:tell|show) me|tell me|show me|do you know) )?/, "");
var nounsOf = (ont, entity) => [humanize(entity), ...ont.entities[entity].synonyms ?? []].map((x) => x.toLowerCase());
var columnsNamed = (ont, phrase) => Object.keys(ont.dimensions).filter((id) => dimWords(ont, id).some((w) => key(w) === key(phrase)));
var PERSON = {
  wrote: ["author", "writer", "written by", "wrote"],
  written: ["author", "writer", "written by", "wrote"],
  authored: ["author", "authored by", "authored"],
  created: ["creator", "created by"],
  made: ["creator", "made by", "maker"],
  holds: ["owner", "holder", "held by"],
  published: ["publisher", "published by"],
  approved: ["approver", "approved by"],
  owns: ["owner", "owned by"],
  owned: ["owner", "owned by"],
  released: ["releaser", "released by"],
  reviewed: ["reviewer", "reviewed by"],
  signed: ["signer", "signatory", "signed by"],
  "signed off": ["signer", "signed off by"],
  issued: ["issuer", "issued by"],
  closed: ["closer", "closed by"],
  completed: ["completed by"],
  rejected: ["rejecter", "rejected by"]
};
var AUTHORSHIP = /* @__PURE__ */ new Set(["wrote", "written", "authored", "created", "made", "owns", "owned", "holds"]);
var personWords = (verb) => PERSON[verb] ?? [];
var personColumns = (ont, verb) => [...new Set(personWords(verb).flatMap((w) => columnsNamed(ont, w)))].filter((id) => ont.dimensions[id].type === "string");
var records = (column, verb) => dateColumnWords(column).some((w) => /ed$/.test(w) && verbRoot(w) === verbRoot(verb));
var verbDate = (ont, id, verb) => records(ont.dimensions[id].column, verb) || dimWords(ont, id).some((w) => [verb, `${verb} date`].some((x) => key(w) === key(x)));
var VERBS = "published|wrote|written|authored|created|made|owns|owned|holds|approved|released|reviewed|signed off|signed|issued|closed|completed|rejected";
var CELL_VERBS = "published|wrote|written|authored|approved|owns|owned";
var OPENS = /(?:^| )(?=(?:in|on|with|without|since|this|last|past|during|for|that|which|where|from) )/;
function parseTop(question, ont) {
  const q2 = bare(question);
  const who = new RegExp(`^who(?: has)? (${VERBS}) (?:the )?most(?: (.+))?$`).exec(q2);
  const which = who ? null : new RegExp(`^(?:which|what) (.+?) (?:(has|have) (${VERBS}) |(has|have|${VERBS}) )(?:the )?most(?: (.+))?$`).exec(q2);
  let dims;
  let tail;
  let mention;
  let verb = "";
  let notAgent = false;
  if (who) {
    verb = who[1];
    dims = personColumns(ont, verb);
    tail = who[2] ?? "";
    mention = `who ${verb} the most`;
  } else if (which) {
    const said = which[3] ?? which[4];
    verb = said === "has" || said === "have" ? "" : said;
    dims = columnsNamed(ont, which[1]).filter((id) => ont.dimensions[id].type !== "date");
    if (verb) {
      const own = dims.filter((id) => personColumns(ont, verb).includes(id));
      if (own.length) dims = own;
      else notAgent = true;
    }
    tail = which[5] ?? "";
    mention = `which ${which[1]} ${which[2] ? `${which[2]} ` : ""}${said} the most`;
  } else return void 0;
  if (!dims.length) return void 0;
  const at = OPENS.exec(tail);
  const noun = (at ? tail.slice(0, at.index) : tail).trim();
  const rest = (at ? tail.slice(at.index) : "").trim();
  if (/^(?:recent|recently|often|common|commonly|frequent|frequently|latest|new|times)(?: |$)/.test(noun) || /(?:^| )(?:by|per|each|most|least|than)(?: |$)/.test(tail)) return void 0;
  return { mention, dims, noun, rest, verb, ...notAgent ? { notAgent: true } : {} };
}
var FORMS = {
  published: ["publish", "publishes", "published", "publishing"],
  wrote: ["write", "writes", "writing", "wrote", "written"],
  written: ["write", "writes", "writing", "wrote", "written"],
  authored: ["authored", "authoring"],
  approved: ["approve", "approves", "approved", "approving"],
  owns: ["own", "owns", "owned", "owning"],
  owned: ["own", "owns", "owned", "owning"],
  // (a form that is also a noun, "issues", "reviews", "releases", is left out: a count of those things is no definition of the verb)
  created: ["create", "creates", "created", "creating"],
  made: ["made"],
  holds: ["holds", "held", "holding"],
  released: ["released", "releasing"],
  reviewed: ["reviewed", "reviewing"],
  signed: ["signed", "signing"],
  "signed off": ["signed", "signing"],
  issued: ["issued", "issuing"],
  closed: ["closed", "closing"],
  completed: ["completed", "completing"],
  rejected: ["rejected", "rejecting"]
};
function verbCounts(ont, verb, base, noun) {
  const forms = FORMS[verb] ?? [verb];
  const words2 = (x) => tokenize(x.toLowerCase().replace(/[_.]/g, " "));
  const things = new Set([...nounsOf(ont, base), noun, "count", "number of the", "all"].flatMap(words2).map(stem));
  const exact = [];
  const plain2 = [];
  const narrow = [];
  const elsewhere = [];
  for (const [id, m] of Object.entries(ont.metrics)) {
    if (m.agg !== "count") continue;
    const names = [id, ...m.synonyms].map(words2).filter((w) => !verb.endsWith(" off") || w.includes("off")).map((w) => verb.endsWith(" off") ? w.filter((x) => x !== "off") : w).filter((w) => w.some((x) => forms.includes(x)) && !w.some((x) => NEGATORS.has(x)));
    if (!names.length || words2(id).some((x) => NEGATORS.has(x))) continue;
    if (noun && names.some((w) => forms.some((f) => w.join(" ") === `${words2(noun).join(" ")} ${f}` || w.join(" ") === `${f} ${words2(noun).join(" ")}`))) exact.push(id);
    else if (!noun && m.base === base && names.some((w) => w.length === 1)) exact.push(id);
    if (m.base !== base) {
      elsewhere.push(id);
      continue;
    }
    (names.some((w) => w.every((x) => forms.includes(x) || things.has(stem(x)))) ? plain2 : narrow).push(id);
  }
  return { exact, plain: plain2, narrow, elsewhere };
}
function parseNotSince(question, ont) {
  let q2 = bare(question);
  const tailed = /^(.+?),? (counting|leaving out) (?:those|the ones) with no (.+)$/.exec(q2);
  if (tailed) q2 = tailed[1];
  const m = new RegExp("^(.*?)(?: (?:that|which))?(?: (?:were|was|have|has|had|are|is|did))?(?: not| never|n't)(?: been)? (\\p{L}+ed) ((?:(?:in|within|during|over) (?:the )?(?:last|past) (?:(?:\\d+|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve) )?(?:days?|weeks?|months?|quarters?|years?))|since \\d{4}-\\d{2}-\\d{2})((?: .*)?)$", "u").exec(q2.replace(/\b(were|was|have|has|had|are|is|did)n't\b/g, "$1 not"));
  if (!m) return void 0;
  const head = m[1].trim();
  const verb = m[2];
  const period = m[3];
  const tail = m[4].trim();
  const rest = `${head} ${tail}`.trim();
  if (!head || /(?:^| )(?:not|no|never|without|except|excluding|or|nor|neither|but|other)(?: |$)|n't/.test(rest)) return void 0;
  const dated = Object.keys(ont.dimensions).filter((id) => ont.dimensions[id].type === "date");
  const called = (id, ...names) => dimWords(ont, id).some((w) => names.some((x) => key(w) === key(x)));
  const last = dated.filter((id) => called(id, `last ${verb}`, `last ${verb} date`));
  let dims = last.length ? last : dated.filter((id) => records(ont.dimensions[id].column, verb) || called(id, verb, `${verb} date`));
  if (tailed) dims = dims.filter((id) => key(dimLabel(ont, id)) === key(tailed[3]));
  if (!dims.length) return void 0;
  return { verb, dims, period, rest, said: `not ${verb} ${period}`, ...tailed ? { empties: tailed[2] === "counting" ? "counted" : "left_out" } : {} };
}
function parseNeed(question, ont) {
  const m = new RegExp("^(?:(?:how many|which|what|number of|count of|list) )?(.+?) (need|needs|require|requires|are due for|is due for|due for) (?:a |an )?(\\p{L}+)(?: (this (?:week|month|quarter|year)))?$", "u").exec(bare(question));
  if (!m) return void 0;
  const entity = Object.keys(ont.entities).find((e) => nounsOf(ont, e).some((n) => key(n) === key(m[1])));
  return entity ? { entity, word: m[3], period: m[4] ?? "", phrase: `${m[2]} ${m[3]}` } : void 0;
}
var dateColumnsWith = (ont, entity, word2) => Object.entries(ont.dimensions).filter(([id, d]) => d.entity === entity && d.type === "date" && dimWords(ont, id).some((w) => tokenize(w).map(stem).includes(stem(word2)))).map(([id]) => id);
var ID_WORDS = ["identifier", "number", "code", "ref", "key", "num", "no", "id", "nr"];
var NEVER_OWN = /* @__PURE__ */ new Set(["title", "note", "notes", "description", "comment", "comments", "remark", "remarks", "summary", "text", "replaces", "replaced", "supersedes", "superseded", "parent", "previous", "prev", "related", "see", "original", "old", "new", "next", "merged", "copied", "moved"]);
var columnTokens = (column) => column.replace(/([a-z0-9])([A-Z])/g, "$1 $2").toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean);
function identifierKind(ont, id) {
  const d = ont.dimensions[id];
  if (d.type !== "string") return void 0;
  const parts = columnTokens(d.column);
  if (!parts.length || parts.some((t) => NEVER_OWN.has(t))) return void 0;
  const namesOf = (e) => [e, ont.entities[e].table, ...nounsOf(ont, e)].map((n) => columnTokens(n).join(""));
  const own = namesOf(d.entity);
  const isOwn = (w) => own.some((n) => n === w || stem(n) === stem(w) || w.length >= 3 && n.startsWith(w));
  const last = parts[parts.length - 1];
  let before;
  if (ID_WORDS.includes(last)) before = parts.slice(0, -1).join("");
  else {
    const tail = parts.length === 1 ? ID_WORDS.find((w) => last.length > w.length && last.endsWith(w) && isOwn(last.slice(0, -w.length))) : void 0;
    if (tail) before = last.slice(0, -tail.length);
  }
  const ownName = before !== void 0 && (before === "" || isOwn(before));
  const declared = ont.entities[d.entity].primaryKey.trim() === d.column;
  if (!ownName && Object.keys(ont.entities).some((e) => e !== d.entity && parts.some((t) => namesOf(e).some((n) => stem(n) === stem(t))))) return void 0;
  if (declared) return ownName ? "key" : "unique";
  if (ownName) return "unique";
  const calls = new Set(["code", "id", "number", ...nounsOf(ont, d.entity).flatMap((n) => ID_WORDS.map((w) => `${n} ${w}`))].map(key));
  return before === void 0 && (d.synonyms ?? []).some((x) => calls.has(key(x))) ? "unique" : void 0;
}
function parseCell(question, ont) {
  const text = question.replace(/[’]/g, "'");
  const lower = text.toLowerCase();
  if (lower.length !== text.length) return void 0;
  const codes = findCodes(lower);
  if (codes.length !== 1) return void 0;
  const at = codes[0];
  const code = text.slice(at.start, at.end);
  const nouns = Object.keys(ont.entities).flatMap((e) => nounsOf(ont, e)).sort((a, b) => b.length - a.length);
  let named;
  let head = lower.slice(0, at.start).replace(/\s+/g, " ");
  const tail = lower.slice(at.end).replace(/[\s?.!]+$/u, "").replace(/\s+/g, " ").trim();
  for (const n of nouns) if (head.endsWith(` ${n} `) || head === `${n} `) {
    named = Object.keys(ont.entities).filter((e) => nounsOf(ont, e).includes(n));
    head = head.slice(0, -n.length - 1).replace(/(?:^| )the $/, " ");
    break;
  }
  const q2 = `${bare(`${head}@`)}${tail ? ` ${tail}` : ""}`;
  const about = named ? { entities: named } : {};
  const column = (words2, dims, lacking = `no column is called "${words2}"`) => ({ code, kind: "column", dims, words: words2, lacking, ...about });
  let m;
  if (m = new RegExp(`^who (${CELL_VERBS}) @$`).exec(q2)) return column(`who ${m[1]}`, personColumns(ont, m[1]), `no column says who ${m[1] === "written" ? "wrote" : m[1]} it (none is called ${personWords(m[1]).map((w) => `"${w}"`).join(", ")})`);
  if (m = /^(?:who is|who's) (?:the )?(.+?) (?:of|for) @$/.exec(q2)) return column(m[1], columnsNamed(ont, m[1]));
  if ((m = /^when (?:is|was) (?:the )?(.+?) (?:of|for) @$/.exec(q2)) || (m = /^when (?:is|was) @'s (.+)$/.exec(q2))) {
    const words2 = m[1];
    const dated = [...columnsNamed(ont, words2), ...columnsNamed(ont, `${words2} date`)].filter((id) => ont.dimensions[id].type === "date");
    return column(words2, [...new Set(dated)], `no date column is called "${words2}"`);
  }
  if (m = new RegExp("^when was @ (?:last )?(\\p{L}+ed)$", "u").exec(q2)) {
    const verb = m[1];
    const dims = Object.entries(ont.dimensions).filter(([, d]) => d.type === "date" && records(d.column, verb)).map(([id]) => id);
    return column(`when ${verb}`, dims, `no date column records when it was ${verb}`);
  }
  if (m = /^is (?:the )?(.+?) of @ the stored value "([^"]+)"$/.exec(q2)) {
    const dims = columnsNamed(ont, m[1]);
    return dims.length ? { code, kind: "is", said: "value", dims, words: m[2], lacking: "", ...about } : void 0;
  }
  if (m = /^is @ other than "([^"]+)"$/.exec(q2)) return { code, kind: "is", said: "other", dims: [], words: m[1], lacking: "", ...about };
  if (m = new RegExp("^is @ (\\p{L}+(?: \\p{L}+)?)$", "u").exec(q2)) return { code, kind: "is", dims: [], words: m[1], lacking: "", ...about };
  if (m = /^(?:(?:what is|what's) )?(?:the )?(.+?) (?:of|for) @$/.exec(q2)) {
    const dims = columnsNamed(ont, m[1]);
    return dims.length ? column(m[1], dims) : void 0;
  }
  return void 0;
}
var UNIT_AFTER = /^\s*(?:(?:mm|cm|ft|inch|inches|days?|weeks?|months?|quarters?|years?|hours?|minutes?|times|percent)(?![\p{L}\p{N}])|%|or\s+(?:more|less|fewer)(?![\p{L}]))/iu;
function numberWords(question, ont, holds, written) {
  const lower = question.toLowerCase();
  if (lower.length !== question.length) return [];
  const out = [];
  const ending = (head, phrase) => head.endsWith(phrase) && !/[\p{L}\p{N}_]/u.test(head[head.length - phrase.length - 1] ?? "");
  for (const m of lower.matchAll(/(?:(?<![\p{L}\p{N}_])(?:no|nr)(?![\p{L}\p{N}_])\.?|#)\s*/gu)) {
    const start = m.index;
    const end = start + m[0].length;
    const token = /^[\p{L}\p{N}]+(?:[-_/.][\p{L}\p{N}]+)*/u.exec(lower.slice(end))?.[0];
    if (!token || !new RegExp("\\p{N}", "u").test(token) || /^\d{4}-\d{2}(?:-\d{2})?$/.test(token) || UNIT_AFTER.test(lower.slice(end + token.length)) || UNIT_AFTER.test(token.replace(/^\d+[-]?/, ""))) continue;
    const word2 = m[0].trim().replace(/\.$/, "");
    if (written(`${m[0]}${token}`)) continue;
    const head = lower.slice(0, start).replace(/\s+/g, " ").trimEnd();
    const nouns = Object.keys(ont.entities).filter((e) => nounsOf(ont, e).some((n) => ending(head, n)));
    const columns = Object.keys(ont.dimensions).filter((id) => dimWords(ont, id).some((w) => ending(head, w) || w.endsWith(" number") && ending(head, w.slice(0, -7))));
    if (!nouns.length && !columns.length) continue;
    const named = columns.filter((id) => {
      const d = ont.dimensions[id];
      return !identifierKind(ont, id) && (d.type === "number" || holds(id, token));
    });
    const held = columns.length ? [] : Object.keys(ont.dimensions).filter((id) => {
      const d = ont.dimensions[id];
      return nouns.includes(d.entity) && d.type === "string" && !identifierKind(ont, id) && !pointsElsewhere(ont, id) && holds(id, token);
    });
    let put = "";
    let unread = false;
    if (/^\d+(?:\.\d+)?$/.test(token)) {
      if (Object.keys(ont.dimensions).some((id) => identifierKind(ont, id) && dimWords(ont, id).some((w) => w.endsWith(" number") && ending(head, w.slice(0, -7))))) put = "number ";
      else if (!columns.length) {
        if (word2 === "#") continue;
        unread = true;
      }
    }
    const tail = question.slice(end);
    const lead = question.slice(0, start).replace(/\s*$/, " ");
    out.push({ start, end, mention: question.slice(start, end + token.length).trim(), without: `${lead}${put}${tail}`, negated: `${lead}not ${tail}`, both: !put && named.length + held.length > 0, ...unread ? { unread: true } : {} });
  }
  return out;
}
var POINTING = /* @__PURE__ */ new Set([...NEVER_OWN, "replacement", "linked", "link", "links", "refers", "references", "referenced", "obsoletes", "predecessor", "successor", "child", "children", "cites", "mentions"]);
var pointsElsewhere = (ont, id) => columnTokens(ont.dimensions[id].column).some((t) => POINTING.has(t));
var PREFIXED = Object.fromEntries([
  ...["approved", "signed", "verified", "confirmed", "resolved", "reviewed", "published", "released", "checked", "available", "acceptable", "satisfactory", "safe", "controlled", "paid", "assigned", "completed", "current", "authorised", "authorized"].map((w) => [`un${w}`, w]),
  ...["active", "complete", "valid", "correct", "accurate", "effective"].map((w) => [`in${w}`, w]),
  ...["approved", "allowed", "qualified", "continued"].map((w) => [`dis${w}`, w]),
  ...["conforming", "compliant", "conformant", "active", "current", "approved"].map((w) => [`non${w}`, w])
]);

// src/planner.ts
var OPS2 = ["eq", "in", "gt", "gte", "lt", "lte", "neq", "empty", "present", "any", "linked", "unlinked"];
var isObject = (x) => !!x && typeof x === "object" && !Array.isArray(x);
var KEYS = { query: ["metric", "filters", "groupBy", "time", "orderBy", "limit", "keyed", "exists"], filter: ["dimension", "op", "value", "join", "note"], time: ["dimension", "from", "to", "kind", "label", "zone"], exists: ["join", "metric", "filters"] };
var unknownKeys = (o, known, where) => Object.entries(o).filter(([k, v]) => v !== void 0 && !known.includes(k)).map(([k]) => `unknown key "${k}" in ${where} (it has: ${known.join(", ")})`);
var given = (v) => v !== void 0 && v !== null && v !== "";
function validateSemanticQuery(ont, q2) {
  const issues = [];
  if (!isObject(q2)) return ["semantic query must be an object"];
  const sq = q2;
  const m = ownEntry(ont.metrics, sq.metric);
  if (!m) return [`unknown metric "${String(sq.metric)}"`];
  issues.push(...unknownKeys(sq, KEYS.query, "the query"));
  for (const k of ["filters", "groupBy", "keyed"]) if (sq[k] != null && !Array.isArray(sq[k])) return [...issues, `${k} must be a list`];
  for (const k of ["time", "exists"]) if (sq[k] != null && !isObject(sq[k])) return [...issues, `${k} must be an object`];
  for (const k of ["groupBy", "keyed"]) for (const [i, g] of (sq[k] ?? []).entries()) if (typeof g !== "string") return [...issues, `${k}[${i}]: a group is the id of a dimension (a string)${isObject(g) ? `, not an object with ${Object.keys(g).map((x) => `"${x}"`).join(", ")}` : ""}`];
  const reach = new Set(reachableDimensions(ont, sq.metric));
  const flat2 = [];
  const one = (i, f) => {
    issues.push(...unknownKeys(f, KEYS.filter, `filters[${i}]`));
    const unused = [...f.op === "linked" || f.op === "unlinked" ? [["dimension", f.dimension]] : [["join", f.join]], ...["linked", "unlinked", "empty", "present"].includes(f.op) ? [["value", f.value]] : []];
    for (const [k, v] of unused) if (given(v)) issues.push(`filters[${i}]: "${k}" is not used by ${String(f.op)}`);
    if (f.op === "linked" || f.op === "unlinked") {
      const j = ownEntry(ont.joins, f.join);
      if (!j || j.from !== m.base) issues.push(`filters[${i}]: ${f.op} needs a join that starts at ${m.base}`);
      return;
    }
    flat2.push([i, f]);
  };
  for (const [i, f] of (sq.filters ?? []).entries()) {
    if (!isObject(f)) {
      issues.push(`filters[${i}]: a filter must be an object`);
      continue;
    }
    if (f.op !== "any") {
      one(i, f);
      continue;
    }
    issues.push(...unknownKeys(f, KEYS.filter, `filters[${i}]`));
    for (const k of ["dimension", "join"]) if (given(f[k])) issues.push(`filters[${i}]: "${k}" is not used by any`);
    const list = Array.isArray(f.value) ? f.value : [];
    if (list.length < 2 || list.some((x) => !isObject(x) || x.op === "any")) issues.push(`filters[${i}]: any needs two or more filters in "value" (none of them "any")`);
    else for (const x of list) one(i, x);
  }
  for (const [i, f] of flat2) {
    const d = ownEntry(ont.dimensions, f.dimension);
    if (!d) {
      issues.push(f.dimension ? `filters[${i}]: unknown dimension "${f.dimension}"` : `filters[${i}]: ${String(f.op)} needs a dimension`);
      continue;
    }
    if (!reach.has(f.dimension)) issues.push(`filters[${i}]: dimension ${f.dimension} is not reachable from metric ${sq.metric}`);
    if (!OPS2.includes(f.op)) {
      issues.push(`filters[${i}]: bad operator "${String(f.op)}"`);
      continue;
    }
    if (f.op === "empty" || f.op === "present") continue;
    if (f.value === void 0) {
      issues.push(`filters[${i}]: ${f.op} needs a value`);
      continue;
    }
    if (f.op === "in" && !Array.isArray(f.value)) {
      issues.push(`filters[${i}]: in needs a list of values`);
      continue;
    }
    const vals = Array.isArray(f.value) && (f.op === "in" || f.op === "neq") ? f.value : [f.value];
    if (d.type === "date") {
      if (!(vals.every(isDay) || d.format === "epoch_ms" && vals.every((v) => typeof v === "number" && Number.isFinite(v)))) issues.push(`filters[${i}]: value ${JSON.stringify(f.value)} does not fit date dimension ${f.dimension}: give a day as YYYY-MM-DD (the days of the time zone)`);
      continue;
    }
    for (const v of vals) if (typeof v === "boolean" && ["eq", "in", "neq"].includes(f.op) ? false : d.type === "number" ? typeof v !== "number" || !Number.isFinite(v) : d.type === "string" ? typeof v !== "string" : typeof v !== "string" && typeof v !== "number") issues.push(`filters[${i}]: value ${JSON.stringify(v)} does not fit ${d.type} dimension ${f.dimension}`);
    if (d.type === "string" && f.op !== "eq" && f.op !== "in" && f.op !== "neq") issues.push(`filters[${i}]: only eq/in on string dimension ${f.dimension}`);
  }
  for (const k of sq.keyed ?? []) if (!(sq.groupBy ?? []).includes(k)) issues.push(`keyed: ${k} is not grouped`);
  if (sq.exists) {
    issues.push(...unknownKeys(sq.exists, KEYS.exists, "exists"));
    const j = ownEntry(ont.joins, sq.exists.join);
    const c = ownEntry(ont.metrics, sq.exists.metric);
    if (!j || !c || j.to !== m.base || j.from !== c.base) issues.push("exists: needs a join from the base of exists.metric to the base of the metric");
    else issues.push(...validateSemanticQuery(ont, { metric: sq.exists.metric, ...sq.exists.filters ? { filters: sq.exists.filters } : {} }).map((x) => `exists: ${x}`));
  }
  for (const g of sq.groupBy ?? []) {
    const d = ownEntry(ont.dimensions, g);
    if (!d) issues.push(`groupBy: unknown dimension "${g}"`);
    else if (!reach.has(g)) issues.push(`groupBy: ${g} is not reachable from metric ${sq.metric}`);
    else if (d.type === "date") issues.push(`groupBy: date dimension ${g} is not supported`);
  }
  if (sq.time) {
    issues.push(...unknownKeys(sq.time, KEYS.time, "time"));
    const td = sq.time.dimension;
    if (td !== void 0 && (m.timeCandidates?.length ? !m.timeCandidates.includes(td) : td !== m.time)) issues.push(`time.dimension: ${td} is not one of ${(m.timeCandidates?.length ? m.timeCandidates : [m.time ?? "(none)"]).join(", ")}`);
    if (!m.time) issues.push(`metric ${sq.metric} has no time dimension`);
    if (!isDay(sq.time.from) || !isDay(sq.time.to) || sq.time.from > sq.time.to) issues.push("time: from/to must be YYYY-MM-DD with from <= to");
    if (sq.time.zone !== void 0 && !isZone(sq.time.zone)) issues.push(`time.zone: unknown time zone "${sq.time.zone}"`);
  }
  if (sq.limit !== void 0 && !(Number.isInteger(sq.limit) && sq.limit >= 1 && sq.limit <= maxRows(ont))) issues.push(`limit: integer 1..${maxRows(ont)}`);
  if (sq.orderBy !== void 0 && !["value_desc", "value_asc", "group"].includes(sq.orderBy)) issues.push("orderBy: value_desc|value_asc|group");
  return issues;
}
var RulePlanner = class {
  name = "rules";
  async plan(i) {
    const q2 = i.resolution.query;
    if (!q2) throw new Error("nothing resolved to plan");
    return { ...q2, ...q2.groupBy?.length ? { orderBy: "value_desc" } : {} };
  }
};
var sameFilter = (a, b) => a.dimension === b.dimension && a.op === b.op && JSON.stringify(a.value) === JSON.stringify(b.value);
var ModelPlanner = class {
  constructor(o) {
    this.o = o;
    this.fallback = o.fallback ?? new RulePlanner();
  }
  name = "model";
  report = { used: "rules" };
  fallback;
  prompt(i) {
    const q2 = i.resolution.query;
    const ont = i.ontology;
    const dims = reachableDimensions(ont, q2.metric).map((id) => {
      const d = ont.dimensions[id];
      return { id, type: d.type, ...d.unit ? { unit: d.unit } : {}, ...d.description ? { description: d.description } : {} };
    });
    const payload = { question: i.question, metric: { id: q2.metric, definition: metricText(ont, q2.metric), unit: ont.metrics[q2.metric].unit }, resolvedFilters: q2.filters ?? [], resolvedGroupBy: q2.groupBy ?? [], resolvedTime: q2.time ?? null, allowedDimensions: dims };
    return { system: 'You plan queries over a semantic layer. Reply with ONE JSON object {"metric":string,"filters":[{"dimension","op","value"}],"groupBy":[string],"time":{"from","to","kind","label"}|null,"orderBy":"value_desc"|"value_asc"|"group","limit":number}. Keep every resolvedFilter and the resolvedTime exactly; you may add groupBy, orderBy and limit; never invent filters, dimensions or values. JSON only.', user: JSON.stringify(payload) };
  }
  async plan(i) {
    const rules = await this.fallback.plan(i);
    const bail = (reason) => {
      this.report = { used: "rules", reason };
      return rules;
    };
    try {
      const { system, user } = this.prompt(i);
      const ctl = new AbortController();
      const t = setTimeout(() => ctl.abort(), this.o.timeoutMs ?? 3e4);
      let res;
      try {
        res = await (this.o.fetchImpl ?? fetch)(`${this.o.baseUrl.replace(/\/$/, "")}/chat/completions`, { method: "POST", signal: ctl.signal, headers: { "Content-Type": "application/json", ...this.o.apiKey ? { Authorization: `Bearer ${this.o.apiKey}` } : {} }, body: JSON.stringify({ model: this.o.model, temperature: 0, response_format: { type: "json_object" }, messages: [{ role: "system", content: system }, { role: "user", content: user }] }) });
      } finally {
        clearTimeout(t);
      }
      if (!res.ok) return bail(`model HTTP ${res.status}`);
      const content = (await res.json()).choices?.[0]?.message?.content ?? "";
      const text = content.replace(/^```(?:json)?\s*|\s*```$/g, "").trim();
      const sq = JSON.parse(text);
      const problems = validateSemanticQuery(i.ontology, sq);
      if (problems.length) return bail("invalid plan: " + problems.join("; "));
      if (sq.metric !== rules.metric) return bail("model changed the resolved metric");
      const want = rules.filters ?? [];
      const got = sq.filters ?? [];
      if (JSON.stringify([rules.exists ?? null, rules.keyed ?? null]) !== JSON.stringify([sq.exists ?? null, sq.keyed ?? null])) return bail("model changed what is counted");
      if (!want.every((w) => got.some((g) => sameFilter(g, w))) || got.length !== want.length) return bail("model dropped or added filters");
      if (JSON.stringify(rules.time ?? null) !== JSON.stringify(sq.time ?? null)) return bail("model changed the resolved time range");
      this.report = { used: "model" };
      return { ...sq, filters: rules.filters ?? [], ...rules.time ? { time: rules.time } : {} };
    } catch (e) {
      return bail(`model planner failed: ${e.message}`);
    }
  }
};

// src/compiler.ts
var PlanRefusal = class extends Error {
  constructor(status, reason, missing = [], message) {
    super(message ?? `${reason}: ${missing.join(", ")}`);
    this.status = status;
    this.reason = reason;
    this.missing = missing;
    this.name = "PlanRefusal";
  }
};
async function textDaysDiffer(source, table, column, from, to, cap, limit) {
  const ctl = new AbortController();
  let timer;
  const late = new Promise((_, rej) => {
    timer = setTimeout(() => {
      ctl.abort();
      rej(new PlanRefusal("refused", "timeout", [], `query exceeded the ${limit} ms statement timeout`));
    }, limit);
  });
  const read = source.fetch(table, { columns: [column], where: [{ col: column, op: "gte", value: from }, { col: column, op: "lt", value: to }], limit: cap, signal: ctl.signal });
  const rows = await Promise.race([read, late]).finally(() => clearTimeout(timer));
  return rows.length >= cap || rows.some((r) => {
    const v = cell(r, column);
    if (typeof v !== "string" || v === "") return false;
    return storedDay(v, "UTC", false) !== v.slice(0, 10);
  });
}
async function compile(ont, sq, source, linker, keep = [], zone = "UTC", orderedBy, planOnly = false) {
  const issues = validateSemanticQuery(ont, orderedBy ? { ...sq, groupBy: sq.groupBy?.filter((g) => g !== orderedBy) } : sq);
  if (issues.length) throw new PlanRefusal("refused", "invalid_query", issues);
  const m = ont.metrics[sq.metric];
  const dim = (id) => ont.dimensions[id];
  const all = ont.joins ?? {};
  const top = sq.filters ?? [];
  const flat2 = top.flatMap((f) => f.op === "any" ? f.value : [f]);
  const linkOf = (f) => f.op === "linked" || f.op === "unlinked" ? all[f.join] : void 0;
  const filterDims = flat2.filter((f) => !linkOf(f)).map((f) => f.dimension);
  const linked = flat2.flatMap((f) => linkOf(f) ? [f.join] : []);
  const groupBy = sq.groupBy ?? [];
  const metricWhere = m.where ?? [];
  const timeDim = sq.time?.dimension && m.timeCandidates?.includes(sq.time.dimension) ? sq.time.dimension : m.time;
  const extra = /* @__PURE__ */ new Set([...[...metricWhere.map((w) => w.dimension), ...filterDims, ...groupBy, ...sq.time && timeDim ? [timeDim] : []].map((d) => dim(d).entity), ...linked.map((j) => all[j].to)]);
  const { joins, unreachable } = joinPath(ont, sq.metric, extra);
  if (unreachable.length) throw new PlanRefusal("refused", "unreachable_entity", unreachable, `no join path from ${m.base} to ${unreachable.join(", ")}`);
  for (const j of linked) if (!joins.includes(j)) joins.push(j);
  const order = [m.base];
  for (const jn of joins) {
    const j = all[jn];
    if (!order.includes(j.from)) order.push(j.from);
    if (!order.includes(j.to)) order.push(j.to);
  }
  const absent = /* @__PURE__ */ new Set([
    ...top.filter((f) => f.op === "neq" || f.op === "empty").map((f) => dim(f.dimension).entity),
    ...top.filter((f) => f.op === "any").flatMap((f) => f.value.map((x) => linkOf(x) ? linkOf(x).to : dim(x.dimension).entity)),
    ...top.filter((f) => f.op === "unlinked").map((f) => all[f.join].to)
  ]);
  const optional = /* @__PURE__ */ new Set([...linked.map((j) => all[j].to), ...groupBy.map((d) => dim(d).entity)]);
  absent.delete(m.base);
  optional.delete(m.base);
  const outer = /* @__PURE__ */ new Set();
  const own = new Set(ownJoins(ont, sq.metric));
  const want = /* @__PURE__ */ new Set([...absent, ...optional]);
  for (let grew = true; grew; ) {
    grew = false;
    for (const jn of joins) {
      const j = all[jn];
      if (!outer.has(jn) && !own.has(jn) && (want.has(j.to) || joins.some((o) => outer.has(o) && all[o].from === j.to))) {
        outer.add(jn);
        grew = true;
      }
    }
  }
  const loose = new Set([...outer].map((jn) => all[jn].to));
  const cols = new Map(order.map((e) => [e, /* @__PURE__ */ new Set()]));
  const need = (e, c) => {
    cols.get(e)?.add(c);
  };
  const needRef = (r) => {
    const [e, c] = r.split(".");
    need(e, c);
  };
  for (const r of exprRefs(m.expr)) needRef(r);
  for (const d of [...filterDims, ...groupBy, ...metricWhere.map((w) => w.dimension), ...sq.time && timeDim ? [timeDim] : []]) need(dim(d).entity, dim(d).column);
  for (const jn of joins) {
    const j = all[jn];
    for (const o of j.on) {
      need(j.from, o.left);
      need(j.to, o.right);
    }
    if (j.asof) {
      need(j.to, j.asof.right);
      if (j.asof.left) needRef(j.asof.left);
    }
  }
  if (!m.expr) need(m.base, ont.entities[m.base].primaryKey);
  const keys = {};
  for (const d of sq.keyed ?? []) {
    const e = dim(d).entity;
    const pk = ont.entities[e].primaryKey.split(",")[0].trim();
    need(e, pk);
    keys[d] = `${e}.${pk}`;
  }
  for (const r of keep) needRef(r);
  if (sq.exists) need(m.base, all[sq.exists.join].on[0].right);
  const have = new Set(await source.tables());
  const missing = [];
  for (const e of order) {
    const t = ont.entities[e].table;
    const want2 = [...cols.get(e)];
    if (!have.has(t)) {
      missing.push(t, ...want2.map((c) => `${t}.${c}`));
      continue;
    }
    const present = new Set(await source.columns(t));
    for (const c of want2) if (!present.has(c)) missing.push(`${t}.${c}`);
  }
  if (missing.length) throw new PlanRefusal("unanswerable", "missing_schema", missing, `metric ${sq.metric} needs ${missing.join(", ")}, which this source does not have`);
  for (const e of order) for (const c of cols.get(e)) if (isExcluded(ont, ont.entities[e].table, c)) throw new PlanRefusal("refused", "excluded_column", [`${ont.entities[e].table}.${c}`]);
  const where = new Map(order.map((e) => [e, []]));
  const tests = [];
  const push = (d, w) => {
    where.get(dim(d).entity).push({ col: dim(d).column, ...w });
  };
  const stored = (d, list) => linker.has(d) && list.every((v) => typeof v === "string") ? [...new Set(list.flatMap((l) => linker.rawsFor(d, l)))] : list;
  const asTest = (f) => {
    const j = linkOf(f);
    if (j) return { col: `${j.to}.${j.on[0].right}`, op: f.op === "linked" ? "present" : "empty", values: [] };
    const col = `${dim(f.dimension).entity}.${dim(f.dimension).column}`;
    const op = f.op;
    const days = Array.isArray(f.value) ? f.value : [f.value];
    if (op !== "empty" && op !== "present" && dim(f.dimension).type === "date" && days.every(isDay)) return { col, op: "day", cmp: op, values: days, zone: dayZone, ...dim(f.dimension).format === "epoch_ms" ? { epoch: true } : {} };
    return { col, op, values: op === "empty" || op === "present" ? [] : stored(f.dimension, Array.isArray(f.value) ? f.value : [f.value]) };
  };
  const dayZone = sq.time?.zone ?? zone;
  const pushDays = (d, cmp2, days) => {
    if (!days.length) return;
    const sorted = [...days].sort();
    const bound = (day, n) => dim(d).format === "epoch_ms" ? toMs(addDaysIso(day, n)) : addDaysIso(day, n);
    if (["eq", "in", "gt", "gte"].includes(cmp2)) push(d, { op: "gte", value: bound(sorted[0], cmp2 === "gt" ? -1 : -2) });
    if (["eq", "in", "lt", "lte"].includes(cmp2)) push(d, { op: "lt", value: bound(sorted[sorted.length - 1], cmp2 === "lt" ? 2 : 3) });
  };
  const apply = (f) => {
    if (f.op === "any") {
      tests.push({ op: "any", tests: f.value.map(asTest) });
      return;
    }
    if (!linkOf(f) && dim(f.dimension).type === "date") {
      const t = asTest(f);
      if (t.op === "day") {
        tests.push(t);
        if (!loose.has(dim(f.dimension).entity)) pushDays(f.dimension, t.cmp, t.values);
        return;
      }
    }
    const bool = source.kind !== "stdb" && (Array.isArray(f.value) ? f.value : [f.value]).some((v) => typeof v === "boolean");
    if (bool || f.op === "neq" || f.op === "empty" || f.op === "present" || linkOf(f) || loose.has(dim(f.dimension).entity)) {
      tests.push(asTest(f));
      return;
    }
    const d = f.dimension;
    const op = f.op;
    if ((op === "eq" || op === "in") && linker.has(d) && (op === "in" ? f.value : [f.value]).every((v) => typeof v === "string")) {
      const raws = stored(d, op === "in" ? f.value : [f.value]);
      push(d, raws.length === 1 ? { op: "eq", value: raws[0] } : { op: "in", value: raws });
    } else push(d, { op, value: f.value });
  };
  for (const w of metricWhere) apply({ dimension: w.dimension, op: w.op, value: w.value });
  for (const f of top) apply(f);
  if (sq.time && timeDim) {
    const fmt = dim(timeDim).format ?? "iso";
    const zone2 = sq.time.zone ?? "UTC";
    const inCode = !isUtc(zone2) || loose.has(dim(timeDim).entity) || fmt !== "epoch_ms" && (planOnly || await textDaysDiffer(source, ont.entities[dim(timeDim).entity].table, dim(timeDim).column, addDaysIso(sq.time.from, -2), addDaysIso(exclusiveEnd(sq.time), 2), maxRows(ont) + 1, timeoutMs(ont)));
    const from = inCode ? addDaysIso(sq.time.from, -2) : sq.time.from;
    const to = inCode ? addDaysIso(exclusiveEnd(sq.time), 2) : exclusiveEnd(sq.time);
    if (!loose.has(dim(timeDim).entity)) {
      push(timeDim, { op: "gte", value: fmt === "epoch_ms" ? toMs(from) : from });
      push(timeDim, { op: "lt", value: fmt === "epoch_ms" ? toMs(to) : to });
    }
    if (inCode) tests.push({ col: `${dim(timeDim).entity}.${dim(timeDim).column}`, op: "days", values: [sq.time.from, sq.time.to], zone: zone2, ...fmt === "epoch_ms" ? { epoch: true } : {} });
  }
  const cap = maxRows(ont) + 1;
  const steps = [];
  const explain = [];
  const fetchStep = (e) => {
    const table2 = ont.entities[e].table;
    const columns = [...cols.get(e)].sort();
    const w = where.get(e);
    const sql = renderSelect(table2, columns, w, cap);
    steps.push({ kind: "fetch", entity: e, table: table2, columns, where: w, limit: cap, sql });
    explain.push(`${explain.length + 1}. [pushed down] ${sql}`);
  };
  fetchStep(m.base);
  for (const jn of joins) {
    const j = all[jn];
    fetchStep(j.to);
    const on = j.on.map((o) => `${j.from}.${o.left} = ${j.to}.${o.right}${o.normalize ? ` (compared after value-linking normalisation of ${o.normalize})` : ""}`).join(" AND ");
    const isOuter = outer.has(jn);
    const text = `JOIN ${j.from} -> ${j.to} ON ${on}${j.asof ? `; AS-OF: latest ${j.to}.${j.asof.right} <= ${j.asof.left ?? "now (latest overall)"}` : ""} (${isOuter ? `left join: a ${j.from} with no ${j.to} is kept` : "inner join"}, in code)`;
    const js = { kind: "join", join: jn, from: j.from, to: j.to, on: j.on, ...j.asof ? { asof: j.asof } : {}, text, reportUnmatched: !isOuter && (where.get(j.to) ?? []).length === 0, ...isOuter ? { outer: true } : {} };
    steps.push(js);
    explain.push(`${explain.length + 1}. [in code] ${text}`);
  }
  const table = (col) => `${ont.entities[col.split(".")[0]].table}.${col.split(".")[1]}`;
  const say = (t) => {
    if (t.op === "any") return `any of: ${t.tests.map(say).join("; or ")}`;
    if (t.op === "days") return `the day of ${table(t.col)} in ${t.zone} is ${t.values[0]}..${t.values[1]}`;
    if (t.op === "day") return `the day of ${table(t.col)} in ${t.zone} is ${{ eq: "", in: "one of ", neq: "none of ", gt: "after ", gte: "on or after ", lt: "before ", lte: "on or before " }[t.cmp]}${t.values.join(", ")}${t.cmp === "neq" ? " (or it has no value)" : ""}`;
    if (t.op === "empty") return `${table(t.col)} has no value`;
    if (t.op === "present") return `${table(t.col)} has a value`;
    const list = t.values.map((v) => JSON.stringify(v)).join(", ");
    if (t.op === "neq") return `${table(t.col)} is none of ${list} (or has no value)`;
    return `${table(t.col)} ${{ eq: "=", in: "is one of", gt: ">", gte: ">=", lt: "<", lte: "<=" }[t.op]} ${list}`;
  };
  if (tests.length) {
    steps.push({ kind: "test", tests });
    for (const t of tests) explain.push(`${explain.length + 1}. [in code, after the joins] ${t.op === "neq" ? `drop rows where ${table(t.col)} is one of ${t.values.map((v) => JSON.stringify(v)).join(", ")} (rows with no value are kept)` : `keep rows where ${say(t)}`}`);
  }
  if (sq.exists) {
    const j = all[sq.exists.join];
    const refer = `${j.from}.${j.on[0].left}`;
    const key2 = `${j.to}.${j.on[0].right}`;
    const plan = await compile(ont, { metric: sq.exists.metric, ...sq.exists.filters ? { filters: sq.exists.filters } : {} }, source, linker, [refer], dayZone);
    steps.push({ kind: "exists", key: key2, refer, plan });
    explain.push(`${explain.length + 1}. [in code] keep ${j.to} rows that have at least one matching ${j.from}:`, ...plan.explain.slice(0, -1).map((x) => `     ${x}`));
  }
  const aggText = `${m.agg.toUpperCase()}(${exprText(m.expr)})${groupBy.length ? ` GROUP BY ${groupBy.map((d) => ownEntry(keys, d) ? `${ownEntry(keys, d)} (shown as ${d})` : d).join(", ")}` : ""}${sq.orderBy ? ` ORDER BY ${sq.orderBy}` : ""}${sq.limit ? ` LIMIT ${sq.limit}` : ""}`;
  steps.push({ kind: "aggregate", agg: m.agg, ...m.expr !== void 0 ? { expr: m.expr } : {}, groupBy, text: aggText, ...Object.keys(keys).length ? { keys } : {} });
  explain.push(`${explain.length + 1}. [in code] ${aggText}`);
  return { metric: sq.metric, base: m.base, steps, explain };
}
var allSteps = (plan) => plan.steps.flatMap((s) => s.kind === "exists" ? [s, ...allSteps(s.plan)] : [s]);
function validatePlan(ont, plan) {
  const issues = [];
  const tables = new Set(Object.values(ont.entities).map((e) => e.table));
  for (const s of allSteps(plan)) if (s.kind === "fetch") {
    if (!tables.has(s.table)) issues.push(`table ${s.table} is not in the ontology`);
    if (!s.columns.length) issues.push(`fetch of ${s.table} names no columns`);
    for (const c of [...s.columns, ...s.where.map((w) => w.col)]) if (isExcluded(ont, s.table, c)) issues.push(`excluded column ${s.table}.${c}`);
    if (s.limit > maxRows(ont) + 1) issues.push(`limit ${s.limit} exceeds the row cap`);
    if (!/^SELECT /.test(s.sql)) issues.push("statement is not a SELECT");
  }
  return issues;
}

// src/executor.ts
function evalExpr(e, row) {
  if (typeof e === "number") return e;
  if (typeof e === "string") {
    const v = row[e];
    if (v === null || v === void 0 || v === "") return null;
    const n = Number(v);
    return Number.isFinite(n) ? n : null;
  }
  const [op, args] = Object.entries(e)[0];
  let acc = null;
  for (const [i, a] of args.entries()) {
    const v = evalExpr(a, row);
    if (v === null) return null;
    if (i === 0) {
      acc = v;
      continue;
    }
    acc = op === "add" ? acc + v : op === "sub" ? acc - v : op === "mul" ? acc * v : v === 0 ? null : acc / v;
    if (acc === null) return null;
  }
  return acc;
}
var keyOf = (v) => v === null || v === void 0 ? void 0 : typeof v === "number" ? `n:${v}` : `s:${String(v)}`;
function join(left, right, s, linker) {
  const norm = (o, v) => o.normalize ? keyOf(linker.canonical(o.normalize, v)) : keyOf(v);
  const buckets = /* @__PURE__ */ new Map();
  for (const r of right) {
    const parts = s.on.map((o) => norm(o, r[`${s.to}.${o.right}`]));
    if (parts.some((p) => p === void 0)) continue;
    const k = parts.join("|");
    const b = buckets.get(k);
    if (b) b.push(r);
    else buckets.set(k, [r]);
  }
  const out = [];
  let unmatched = 0;
  for (const l of left) {
    const parts = s.on.map((o) => norm(o, l[`${s.from}.${o.left}`]));
    const hit = parts.some((p) => p === void 0) ? void 0 : buckets.get(parts.join("|"));
    if (!hit?.length) {
      unmatched++;
      if (s.outer) out.push(l);
      continue;
    }
    if (s.asof) {
      const col = `${s.to}.${s.asof.right}`;
      const at = s.asof.left ? toMs(l[s.asof.left]) : Infinity;
      let best;
      let bestT = -Infinity;
      for (const r of hit) {
        const t = toMs(r[col]);
        if (Number.isNaN(t) || t > at) continue;
        if (t > bestT) {
          best = r;
          bestT = t;
        }
      }
      if (!best) {
        unmatched++;
        if (s.outer) out.push(l);
        continue;
      }
      out.push({ ...l, ...best });
    } else for (const r of hit) out.push({ ...l, ...r });
  }
  return { rows: out, unmatched };
}
function bandOf(ont, dim, v) {
  const b = ont.dimensions[dim]?.bands;
  if (!b) return void 0;
  const n = v === null || v === void 0 || v === "" ? NaN : Number(v);
  if (Number.isFinite(n)) {
    for (const r of b.ranges) if ((r.gte === void 0 || n >= r.gte) && (r.lt === void 0 || n < r.lt)) return r.label;
  }
  return b.other ?? "other";
}
function aggregate(rows, s, linker, ont) {
  const acc = /* @__PURE__ */ new Map();
  let nullSkipped = 0;
  const dimCol = (d) => `${ont.dimensions[d].entity}.${ont.dimensions[d].column}`;
  for (const r of rows) {
    const key2 = s.groupBy.map((d) => {
      const v2 = r[dimCol(d)];
      return bandOf(ont, d, v2) ?? (blank(v2) ? null : linker.has(d) ? linker.canonical(d, v2) : v2);
    });
    const k = JSON.stringify([key2, s.groupBy.map((d) => ownEntry(s.keys, d) ? r[ownEntry(s.keys, d)] ?? null : null)]);
    let a = acc.get(k);
    if (!a) {
      a = { key: key2, sum: 0, n: 0, min: Infinity, max: -Infinity, distinct: /* @__PURE__ */ new Set(), text: [], nil: [] };
      acc.set(k, a);
    }
    s.groupBy.forEach((d, i) => {
      const v2 = r[dimCol(d)];
      if (v2 === "") a.text[i] = true;
      else if (v2 === null || v2 === void 0) a.nil[i] = true;
    });
    if (s.agg === "count" && s.expr === void 0) {
      a.n++;
      continue;
    }
    if (s.agg === "count_distinct") {
      const v2 = typeof s.expr === "string" ? r[s.expr] : evalExpr(s.expr, r);
      if (v2 !== null && v2 !== void 0) {
        a.distinct.add(v2);
        a.n++;
      } else nullSkipped++;
      continue;
    }
    const v = evalExpr(s.expr, r);
    if (v === null) {
      nullSkipped++;
      continue;
    }
    a.n++;
    a.sum += v;
    if (v < a.min) a.min = v;
    if (v > a.max) a.max = v;
  }
  if (!acc.size && !s.groupBy.length) acc.set("[]", { key: [], sum: 0, n: 0, min: Infinity, max: -Infinity, distinct: /* @__PURE__ */ new Set(), text: [], nil: [] });
  const round2 = (x) => Math.round(x * 1e6) / 1e6;
  const groups = [...acc.values()].map((a) => ({ key: a.key.map((v, i) => v === null && a.text[i] && !a.nil[i] ? "" : v), n: a.n, value: s.agg === "sum" ? round2(a.sum) : s.agg === "count" ? a.n : s.agg === "count_distinct" ? a.distinct.size : !a.n ? null : s.agg === "avg" ? round2(a.sum / a.n) : s.agg === "min" ? a.min : a.max }));
  return { groups, nullSkipped };
}
var blank = (v) => v === null || v === void 0 || v === "";
var YES2 = /* @__PURE__ */ new Set(["true", "1", "yes", "y", "t"]);
var NO2 = /* @__PURE__ */ new Set(["false", "0", "no", "n", "f"]);
var yesNo = (v) => {
  const w = String(v).trim().toLowerCase();
  return YES2.has(w) ? true : NO2.has(w) ? false : void 0;
};
var same = (x, v) => typeof x === "boolean" || typeof v === "boolean" ? yesNo(x) !== void 0 && yesNo(x) === yesNo(v) : String(x) === String(v);
function passes(row, t) {
  if (t.op === "any") return t.tests.some((x2) => passes(row, x2));
  const v = row[t.col];
  if (t.op === "empty") return blank(v);
  if (t.op === "present") return !blank(v);
  if (t.op === "day") {
    const day = blank(v) ? void 0 : storedDay(v, t.zone, !!t.epoch);
    if (day === void 0) return t.cmp === "neq";
    const d = t.values[0];
    const listed = t.values.includes(day);
    return t.cmp === "eq" || t.cmp === "in" ? listed : t.cmp === "neq" ? !listed : t.cmp === "gt" ? day > d : t.cmp === "gte" ? day >= d : t.cmp === "lt" ? day < d : day <= d;
  }
  if (t.op === "neq") return blank(v) || !t.values.some((x2) => same(x2, v));
  if (blank(v)) return false;
  if (t.op === "days") {
    const day = storedDay(v, t.zone, !!t.epoch);
    return day !== void 0 && day >= t.values[0] && day <= t.values[1];
  }
  if (t.op === "eq" || t.op === "in") return t.values.some((x2) => same(x2, v));
  const x = t.values[0];
  const a = typeof x === "number" ? Number(v) : String(v);
  const b = typeof x === "number" ? x : String(x);
  return t.op === "gt" ? a > b : t.op === "gte" ? a >= b : t.op === "lt" ? a < b : a <= b;
}
async function execute(ont, plan, source, linker) {
  const ctl = new AbortController();
  const limit = timeoutMs(ont);
  let timer;
  const timeout = new Promise((_, rej) => {
    timer = setTimeout(() => {
      ctl.abort();
      rej(new PlanRefusal("refused", "timeout", [], `query exceeded the ${limit} ms statement timeout`));
    }, limit);
  });
  const run = async (p, warnings, fetched) => {
    const pending = /* @__PURE__ */ new Map();
    let rows = [];
    let joined = 0;
    for (const s of p.steps) {
      if (s.kind === "fetch") {
        const raw = await source.fetch(s.table, { columns: s.columns, where: s.where, limit: s.limit, signal: ctl.signal });
        if (raw.length > maxRows(ont)) throw new PlanRefusal("refused", "row_cap", [s.table], `${s.table} returned more than the ${maxRows(ont)}-row cap; add filters`);
        fetched[s.table] = raw.length;
        const pre = raw.map((r) => {
          const o = {};
          for (const c of s.columns) o[`${s.entity}.${c}`] = cell(r, c);
          return o;
        });
        if (s.entity === p.base) rows = pre;
        else pending.set(s.entity, pre);
      } else if (s.kind === "join") {
        const r = join(rows, pending.get(s.to) ?? [], s, linker);
        rows = r.rows;
        joined = rows.length;
        if (r.unmatched && s.reportUnmatched) warnings.push(`${r.unmatched} ${s.from} row(s) had no matching ${s.to} row (join dropped them) - check the ${s.to} data for gaps`);
        else if (r.unmatched && s.asof && !s.outer) warnings.push(`${r.unmatched} ${s.from} row(s) had no ${s.to} row effective on or before their date`);
      } else if (s.kind === "test") {
        rows = rows.filter((r) => s.tests.every((t) => passes(r, t)));
        if (joined) joined = rows.length;
      } else if (s.kind === "exists") {
        const inner = await run(s.plan, warnings, fetched);
        const have = new Set(inner.rows.map((r) => keyOf(r[s.refer])).filter((x) => x !== void 0));
        rows = rows.filter((r) => {
          const k = keyOf(r[s.key]);
          return k !== void 0 && have.has(k);
        });
        if (joined) joined = rows.length;
      } else return { rows, joined, agg: s };
    }
    throw new Error("plan has no aggregate step");
  };
  const whole = async () => {
    const warnings = [];
    const fetched = {};
    const { rows, joined, agg } = await run(plan, warnings, fetched);
    const a = aggregate(rows, agg, linker, ont);
    if (a.nullSkipped) warnings.push(`${a.nullSkipped} row(s) had a missing/non-numeric value in the metric expression and were skipped`);
    return { groups: a.groups, warnings, fetched, rowsJoined: plan.steps.some((s) => s.kind === "test" || s.kind === "exists") ? rows.length : joined || rows.length };
  };
  try {
    return await Promise.race([whole(), timeout]);
  } finally {
    clearTimeout(timer);
  }
}

// src/lineage.ts
import crypto from "node:crypto";
import fs2 from "node:fs";
import path from "node:path";
function canonicalJson(v) {
  const norm = (x) => {
    if (Array.isArray(x)) return x.map(norm);
    if (x && typeof x === "object") {
      const o = [];
      for (const k of Object.keys(x).sort()) {
        const y = x[k];
        if (y !== void 0) o.push([k, norm(y)]);
      }
      return Object.fromEntries(o);
    }
    return x;
  };
  return JSON.stringify(norm(v));
}
var sha256 = (s) => crypto.createHash("sha256").update(s).digest("hex");
var ontologyHash = (o) => sha256(canonicalJson(o));
var resultHashOf = (a) => sha256(canonicalJson({ status: a.status, columns: a.columns.map((c) => c.name), rows: a.rows }));
var ontologyRevision = (o) => Number.isInteger(o.revision) && o.revision >= 0 ? o.revision : 0;
function siblingPath(ontologyFile, kind) {
  return ontologyFile.replace(/\.json$/i, "") + `.${kind}.jsonl`;
}
var revisionsDir = (ontologyFile) => ontologyFile.replace(/\.json$/i, "") + ".revisions";
function appendJsonl(file, obj) {
  fs2.mkdirSync(path.dirname(file), { recursive: true });
  fs2.appendFileSync(file, JSON.stringify(obj) + "\n");
}
function readJsonl(file) {
  let text;
  try {
    text = fs2.readFileSync(file, "utf8");
  } catch {
    return [];
  }
  const out = [];
  for (const line of text.split("\n")) {
    if (!line.trim()) continue;
    try {
      const v = JSON.parse(line);
      if (v && typeof v === "object" && !Array.isArray(v)) out.push(v);
    } catch {
    }
  }
  return out;
}
var uniqSorted = (xs) => [...new Set(xs)].sort();
function tablesColumns(fetches) {
  return { tables: uniqSorted(fetches.map((f) => f.table)), columns: uniqSorted(fetches.flatMap((f) => f.columns.map((c) => `${f.table}.${c}`))) };
}
function definitionsOfPlan(ont, plan, sq, fallback) {
  const out = [];
  const seen = /* @__PURE__ */ new Set();
  const add = (kind, id) => {
    const k = `${kind}:${id}`;
    if (seen.has(k)) return;
    seen.add(k);
    out.push({ kind, id, trust: trustOf(ont, kind, id, fallback) });
  };
  const m = ont.metrics[sq.metric];
  for (const s of allSteps(plan)) if (s.kind === "fetch") add("entity", s.entity);
  add("metric", sq.metric);
  if (sq.exists) add("metric", sq.exists.metric);
  const conditions = (list = []) => list.flatMap((f) => f.op === "any" ? conditions(f.value) : f.dimension ? [f.dimension] : []);
  const dims = [...conditions(sq.filters), ...conditions(sq.exists?.filters), ...sq.exists ? (ont.metrics[sq.exists.metric].where ?? []).map((w) => w.dimension) : [], ...sq.groupBy ?? [], ...(m.where ?? []).map((w) => w.dimension), ...sq.time && m.time ? [sq.time.dimension && m.timeCandidates?.includes(sq.time.dimension) ? sq.time.dimension : m.time] : []];
  const joinsUsed = [.../* @__PURE__ */ new Set([...allSteps(plan).filter((s) => s.kind === "join").map((s) => s.join), ...sq.exists ? [sq.exists.join] : []])];
  for (const jn of joinsUsed) for (const o of ont.joins[jn].on) if (o.normalize) dims.push(o.normalize);
  for (const d of dims) if (ont.dimensions[d]) add("dimension", d);
  for (const jn of joinsUsed) add("join", jn);
  return out;
}
function sourcesOfPlan(ont, plan, sq, fallback) {
  const fetches = allSteps(plan).filter((s) => s.kind === "fetch");
  return { ...tablesColumns(fetches), joins: [.../* @__PURE__ */ new Set([...allSteps(plan).filter((s) => s.kind === "join").map((s) => s.join), ...sq.exists ? [sq.exists.join] : []])], definitions: definitionsOfPlan(ont, plan, sq, fallback), ontologyRevision: ontologyRevision(ont), ontologyHash: ontologyHash(ont) };
}
function sourcesOfLog(ont, log) {
  return { ...tablesColumns(log.filter((l) => (l.purpose ?? "answer") === "answer")), joins: [], definitions: [], ontologyRevision: ontologyRevision(ont), ontologyHash: ontologyHash(ont) };
}

// src/engine.ts
var empty = () => ({ columns: [], rows: [], units: {}, explain: [], definitionsUsed: [], interpretation: [], warnings: [] });
var money = (n) => "$" + n.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
var fractionDigits = (v) => {
  const a = Math.abs(v);
  if (!a || !Number.isFinite(a)) return 2;
  return Math.min(6, Math.max(2, 2 - Math.floor(Math.log10(a))));
};
function formatValue(v, unit) {
  if (v === null) return "no data";
  if (unit === "USD") return money(v);
  return `${Number.isInteger(v) ? v.toLocaleString("en-US") : v.toLocaleString("en-US", { maximumFractionDigits: fractionDigits(v) })}${unit ? " " + unit : ""}`;
}
var plain = (x) => x.toLowerCase().replace(/\s+/g, " ").replace(/[\s?.!]+$/u, "").trim();
var cleanLabel = (label) => label.replace(/; (ask: .*|answer with choices)$/s, "").replace(/\s+/g, " ").trim();
var READING = /, reading "/iu;
function readingOf(c, i) {
  const label = cleanLabel(i.label);
  const twice = c.interpretations.filter((x) => cleanLabel(x.label) === label).length > 1;
  return `${c.mention.replace(/\s+/g, " ")}" as ${label}${twice ? ` [${i.id}]` : ""}`;
}
var withReading = (question, c, i) => `${question.replace(/[\s?.!]+$/u, "")}, reading "${readingOf(c, i)}`;
function badChoices(choices) {
  if (choices === void 0 || choices === null) return void 0;
  const form = 'give the id of one reading, for example {"time": "<dimension id>"}';
  if (typeof choices !== "object" || Array.isArray(choices)) return `\`choices\` is not an object of strings: ${form}`;
  const bad = Object.entries(choices).find(([, v]) => typeof v !== "string");
  return bad ? `the value of the choice "${bad[0]}" is not a string: ${form}` : void 0;
}
var INTERNAL_ERROR = "the engine failed on this question; no figure is given";
var notACountAnswer = (words2) => {
  const list = words2.map((w) => `"${w}"`).join(", ");
  return { status: "unanswerable", reason: "not_a_count", missing: [`a question for a figure: no definition holds ${list}`], summary: `This asks for content, not for a count: no definition holds ${list}. No figure is given. A text search can look for it.` };
};
var choiceKey = (choices) => JSON.stringify(Object.entries(choices).sort());
var isScope = (c) => c.interpretations.every((i) => i.id.startsWith("scope:"));
var NO_DATA = /* @__PURE__ */ new Set(["no_time_dimension", "dimension_not_reachable", "dimension_unknown", "no_sum_metric"]);
var DATA_ONLY = "further:data";
function vetoAnswer(v) {
  if (v.kind === "ambiguous") return { status: "ambiguous", reason: "ambiguous_value", clarifications: [v.clarification], summary: "" };
  if (v.kind === "internal_mismatch") return { status: "refused", reason: "internal_mismatch", summary: `Internal mismatch: ${v.message}. No figure is given. Rephrase the question (name the column: "with <column> <value>"), and please report this one.` };
  return { status: "unanswerable", reason: "unknown_value", missing: [v.message], droppedWords: [...v.words], partial: true, ignored: [...v.words], summary: `Cannot answer: ${v.message}. No figure is given, because it would answer a different question. Name the column to say what is meant ("with <column> <value>").` };
}
var clarificationText = (list) => list.map((c) => `${c.question} ${c.interpretations.map((i) => `[${i.id}] ${i.label}`).join(" | ")}`).join(" ");
var isList2 = (line) => line.startsWith("Definitions on ") || line.startsWith("Known metrics: ");
function droppedAnswer(r) {
  const problems = r.problems ?? [];
  const has = (k) => problems.some((p) => p.kind === k);
  const reason = has("value") ? "unknown_value" : has("reading") ? "ambiguous_value" : has("operator") || has("or") ? "operator_not_supported" : has("negation") ? "negation_not_supported" : has("subject") ? "subject_not_supported" : "dropped_words";
  const missing = problems.length ? problems.map((p) => p.message) : [`a definition for ${r.ignored.map((w) => `"${w}"`).join(", ")}`];
  const summary = `Cannot answer: ${problems.length ? problems.map((p) => p.message).join("; ") : `no definition for ${r.ignored.map((w) => `"${w}"`).join(", ")}`}. Not used: ${r.ignored.join(", ")}. No figure is given, because it would answer a different question.${r.suggestions?.filter((x) => !isList2(x)).map((x) => " " + x).join("") ?? ""}`;
  return { status: "unanswerable", reason, missing, droppedWords: [...r.ignored], partial: true, ignored: [...r.ignored], summary };
}
var OntologyEngine = class {
  constructor(o) {
    this.o = o;
    this.pendingOnce = [...o.onceNotices ?? []];
    if (o.timezone !== void 0 && !isZone(o.timezone)) throw new Error(`unknown time zone "${o.timezone}" (use an IANA name such as Europe/Paris, or UTC)`);
    this.zone = o.timezone ?? defaultZone();
    this.revision = ontologyRevision(o.ontology);
    this.hash = ontologyHash(o.ontology);
    this.fallbackTrust = defaultTrust(!!o.unreviewed);
    this.ontology = o.ontology;
    this.guarded = new GuardedSource(o.source, o.ontology);
    this.linker = new Linker(o.ontology);
    this.planner = o.planner ?? new RulePlanner();
  }
  ontology;
  guarded;
  linker;
  audit = [];
  /** 0.2.0: the revision and the content hash of the definitions this engine answers from */
  revision;
  hash;
  /** 0.2.0: what a definition with no `trust` mark counts as here: draft in an unapproved source, reviewed otherwise */
  fallbackTrust;
  planner;
  ready;
  pendingOnce;
  /** 0.2.3: the time zone day, week and month words are read in */
  zone;
  nowOverride;
  /** 0.2.10: answers to a question with symbols: no rewording is offered (one that drops a symbol can ask the opposite) */
  noRewording = /* @__PURE__ */ new WeakSet();
  /** pin `now` (golden cases carry their own clock); undefined restores the configured one */
  setNow(d) {
    this.nowOverride = d;
  }
  now() {
    if (this.nowOverride) return this.nowOverride;
    const n = this.o.now;
    return typeof n === "function" ? n() : n ?? /* @__PURE__ */ new Date();
  }
  /** re-sample value spellings on the next question */
  refresh() {
    this.ready = void 0;
    this.linker.forget();
  }
  init() {
    this.ready ??= this.guarded.sampling(() => this.linker.build(this.guarded));
    return this.ready;
  }
  /** the trust level of the definition behind one `definitionsUsed` line */
  trustOfUsed(d) {
    const ont = this.ontology;
    const fb = this.fallbackTrust;
    if (d.kind === "metric") return ont.metrics[d.id] ? trustOf(ont, "metric", d.id, fb) : void 0;
    if (d.kind === "join") return ont.joins?.[d.id] ? trustOf(ont, "join", d.id, fb) : void 0;
    if (d.kind === "dimension") return ont.dimensions[d.id] ? trustOf(ont, "dimension", d.id, fb) : void 0;
    if (d.kind === "value") {
      const dim = d.id.split(/[=~]/)[0];
      return ont.dimensions[dim] ? trustOf(ont, "dimension", dim, fb) : void 0;
    }
    return void 0;
  }
  record(question, a, ctx = {}) {
    if (ctx.notes?.length) a.interpretation = [.../* @__PURE__ */ new Set([...ctx.notes, ...a.interpretation])];
    if (ctx.symbols) {
      const { asked, text, read } = ctx.symbols;
      if (read.length) this.noRewording.add(a);
      question = asked;
      a.question = asked;
      a.interpretation = [.../* @__PURE__ */ new Set([...read.map((x) => `"${x.symbol}" -> read as "${x.as}"`), ...a.interpretation])];
      if (read.length && a.status !== "ok") {
        const w = a.words ?? causeWords(text, a, this.ontology, this.linker, this.wall());
        a.words = a.status === "ambiguous" ? w : { ...w, unsupported: [.../* @__PURE__ */ new Set([...w.unsupported, ...read.map((x) => x.symbol)])] };
      }
    }
    if (this.o.unreviewed) {
      const w = unreviewedWarning(this.o.unreviewed.source);
      a.warnings = [w, ...a.warnings.filter((x) => x !== w)];
      a.unreviewed = true;
    }
    const extra = [...this.o.notices ?? [], ...ctx.silent ? [] : this.pendingOnce.splice(0)];
    if (extra.length) a.warnings = [...a.warnings, ...extra.filter((x) => !a.warnings.includes(x))];
    for (const d of a.definitionsUsed) {
      const t = this.trustOfUsed(d);
      if (t) d.trust = t;
      else if (d.kind === "time" && a.semanticQuery?.metric) {
        const td = a.semanticQuery.time?.dimension ?? this.ontology.metrics[a.semanticQuery.metric]?.time;
        if (td && this.ontology.dimensions[td]) d.trust = trustOf(this.ontology, "dimension", td, this.fallbackTrust);
      }
    }
    const log = this.guarded.own() ?? [];
    a.sources = ctx.sources ?? sourcesOfLog(this.ontology, log);
    if (a.status === "ok" && a.sources.definitions.length) {
      a.trust = lowestTrust(a.sources.definitions.map((d) => d.trust));
      const draft = a.sources.definitions.filter((d) => d.trust === "draft");
      if (draft.length) a.draftDefinitions = draft.map((d) => `${d.kind}:${d.id}`);
      const joinMarked = new Set(Object.entries(this.ontology.joins ?? {}).filter(([, j]) => j.unreviewed).map(([id]) => `join:${id}`));
      const named = (a.draftDefinitions ?? []).filter((x) => !joinMarked.has(x));
      if (named.length && !this.o.unreviewed) a.warnings = [`DRAFT: this answer relies on definitions nobody has reviewed: ${named.join(", ")}. Say so when you give the figure; a person can review them (nexus-ontology certify, or approve a proposal).`, ...a.warnings];
    }
    const at = (/* @__PURE__ */ new Date()).toISOString();
    const e = {
      at,
      question,
      statements: log.map((l) => l.sql),
      rows: a.rows.length,
      status: a.status,
      id: sha256(`${at}|${question ?? canonicalJson(a.semanticQuery ?? null)}|${this.hash}|${this.audit.length}`).slice(0, 12),
      ...this.o.sourceName ? { source: this.o.sourceName } : {},
      kind: ctx.kind ?? (question === null ? "query" : "ask"),
      ...ctx.choices && Object.keys(ctx.choices).length ? { choices: ctx.choices } : {},
      ...ctx.allowPartial ? { allowPartial: true } : {},
      now: this.now().toISOString(),
      ...a.semanticQuery ? { semanticQuery: a.semanticQuery } : {},
      ontologyRevision: this.revision,
      ontologyHash: this.hash,
      ...a.trust ? { trust: a.trust } : {},
      resultHash: resultHashOf(a),
      ...a.ignored?.length ? { ignored: a.ignored } : a.unmatchedWords?.length ? { ignored: a.unmatchedWords } : {},
      ...a.reason ? { reason: a.reason } : {},
      ...a.missing?.length ? { missing: a.missing } : {},
      ...a.status === "ambiguous" && a.clarifications?.length ? { ambiguousBetween: a.clarifications.flatMap((c) => c.interpretations.map((i) => i.id)) } : {}
    };
    if (ctx.silent) return a;
    this.audit.push(e);
    if (this.o.auditFile) {
      try {
        appendJsonl(this.o.auditFile, e);
      } catch {
      }
    }
    return a;
  }
  /** one reading of the question by the resolver, asking the source for what it needs first */
  async read(question, choices, stop) {
    const once = () => resolve(question, this.ontology, this.linker, { now: this.now(), zone: this.zone, defaultTrust: this.fallbackTrust, ...choices ? { choices } : {} });
    let r = once();
    for (let i = 0; i < 3 && (r.need?.length || r.probe?.length) && !stop?.(); i++) {
      if (r.need?.length) await this.linker.classify(this.guarded, r.need, stop);
      const words2 = r.probe;
      if (words2?.length) await this.guarded.sampling(() => this.linker.probe(this.guarded, words2, stop));
      r = once();
    }
    return r;
  }
  /** 0.2.6: the accounting check (`accounting.ts`): it can only veto the plan */
  async vet(question, sq, choices, excused, stop) {
    const need = kindsNeeded(question, this.ontology, this.linker);
    if (need.length) await this.linker.classify(this.guarded, need, stop);
    return account({ question, ontology: this.ontology, linker: this.linker, query: sq, now: this.now(), zone: this.zone, defaultTrust: this.fallbackTrust, ...choices ? { choices } : {}, ...excused ? { excused } : {} });
  }
  /** the query a question would be answered with, when it would be answered (nothing is executed) */
  async wouldRun(question, choices) {
    const r = await this.read(question, choices);
    if (r.status === "ambiguous") return { asks: r.clarifications.map((c) => c.mention) };
    if (r.status !== "resolved" || r.ignored.length || !r.query) return {};
    const v = await this.vet(question, r.query, choices);
    if (!v.ok) return v.kind === "ambiguous" ? { asks: [v.clarification.mention] } : {};
    try {
      await compile(this.ontology, r.query, this.guarded, this.linker, [], this.zone);
    } catch {
      return {};
    }
    return { query: r.query };
  }
  /** 0.2.6: what a plan asks of the data, written one way (the order of conditions and values does not matter; "is one of" one value is "is") */
  planKey(sq) {
    const one = (f) => {
      if (f.op === "any") return `any(${f.value.map(one).sort().join("|")})`;
      const vs = (Array.isArray(f.value) ? f.value : [f.value]).map((x) => String(x).toLowerCase()).sort();
      return `${f.dimension} ${f.op === "in" && vs.length === 1 ? "eq" : f.op} ${f.join ?? ""} ${vs.join(",")}`;
    };
    const list = (fs6 = []) => fs6.map(one).sort();
    return JSON.stringify([sq.metric, list(sq.filters), sq.exists ? [sq.exists.metric, sq.exists.join, list(sq.exists.filters)] : null, [...sq.groupBy ?? []].sort(), sq.time ?? null]);
  }
  /**
   * 0.2.7: the plans a question can still lead to with these choices, a further question answered every way. An empty set = it can only be refused; `further:data`
   * alone = refused because the DATA cannot answer that definition (no date column, a column it does not reach, a missing table), not because of the words.
   */
  async reach(question, choices, allowPartial, seen, asksOn, depth = 0) {
    const key2 = choiceKey(choices);
    const known = seen.get(key2);
    if (known) return known;
    const found = /* @__PURE__ */ new Set();
    seen.set(key2, found);
    try {
      const r = await this.read(question, choices);
      let next = r.status === "ambiguous" ? r.clarifications[0] : void 0;
      if (!next) {
        if (r.status === "unanswerable" && NO_DATA.has(r.reason ?? "")) {
          found.add(DATA_ONLY);
          return found;
        }
        if (r.status !== "resolved" || !r.query || r.ignored.length && (!allowPartial || r.problems?.some((p) => p.kind !== "value" && p.kind !== "reading"))) return found;
        const v = await this.vet(question, r.query, choices, allowPartial ? r.ignored : void 0);
        if (!v.ok) {
          if (v.kind !== "ambiguous") return found;
          next = v.clarification;
        } else {
          try {
            await compile(this.ontology, r.query, this.guarded, this.linker, [], this.zone);
          } catch (e) {
            if (e instanceof PlanRefusal) {
              found.add(DATA_ONLY);
              return found;
            }
          }
          found.add(this.planKey(r.query));
          return found;
        }
      }
      if (ownEntry(choices, next.mention) !== void 0) return found;
      asksOn.add(key2);
      const both = r.status !== "ambiguous" && isScope(next);
      if (depth >= 3) {
        found.add(`further:${key2}`);
        return found;
      }
      for (const i of next.interpretations) {
        const more = await this.reach(question, { ...choices, [next.mention]: i.id }, allowPartial, seen, asksOn, depth + 1);
        if (both && !more.size) {
          found.clear();
          return found;
        }
        for (const p of more) found.add(p);
      }
    } catch {
    }
    return found;
  }
  /**
   * 0.2.7: what to do with a question that has more than one reading. A choice that can only be refused is not offered, and two that lead to the same
   * figure are one. A figure is never given for a reading the person did not choose while another reading could not be counted: the one that can is then
   * asked for, said in words. It is taken without asking only (`take`) where the choices are one reading (the same figure), or where taking it gives no
   * figure yet but the next question. With no choice left the question is refused (`dead`).
   */
  async sift(question, list, choices, given2, allowPartial, fromCheck = false) {
    const out = [];
    const seen = /* @__PURE__ */ new Map();
    const asksOn = /* @__PURE__ */ new Set();
    const bare2 = (label) => label.replace(/; (ask: .*|answer with choices)$/, "");
    for (const c of list) {
      const all = [];
      for (const i of c.interpretations) {
        const with_ = { ...choices, [c.mention]: i.id };
        all.push({ i, plans: await this.reach(question, with_, allowPartial, seen, asksOn), key: choiceKey(with_) });
      }
      const noData = all.filter((x) => x.plans.size === 1 && x.plans.has(DATA_ONLY));
      const live = all.filter((x) => x.plans.size && !noData.includes(x));
      const dead = all.filter((x) => !x.plans.size);
      const holds = (a, b) => [...b].every((p) => a.has(p));
      const kept = live.filter((x, k) => !live.some((y, j) => j !== k && holds(y.plans, x.plans) && (y.plans.size > x.plans.size ? c.kind === "metric" : j < k)));
      if (!kept.length && !noData.length || fromCheck && isScope(c) && dead.length) return { list: [], dead: c };
      const only = kept.length === 1 && !noData.length ? kept[0] : void 0;
      if (only && c.kind !== "dimension" && !MUST_ASK.has(c) && ownEntry(given2, c.mention) === void 0 && ownEntry(choices, c.mention) === void 0 && (!dead.length || asksOn.has(only.key)))
        return { list: [], take: { mention: c.mention, id: only.i.id, dropped: dead.map((x) => bare2(x.i.label)) } };
      const offered = all.filter((x) => kept.includes(x) || noData.includes(x)).map((x) => x.i);
      let ask = c.question;
      if (offered.length === 1 && c.interpretations.length > 1) {
        const q2 = (await this.wouldRun(question, { ...choices, [c.mention]: offered[0].id })).query;
        ask = `${c.question} For this question only one of the readings can be counted. ${q2 ? this.inWords(q2) : ""} Choose it if that is what you mean; otherwise name the column ("with <column> <value>") or ask about one condition at a time.`;
      }
      out.push({ ...c, question: ask, interpretations: offered });
    }
    return { list: out };
  }
  /**
   * 0.2.6: nothing is suggested that does not work. A question offered for a reading is asked of this engine first; one that does not get that reading is
   * taken out and the reading is offered through `choices` only.
   */
  async verified(question, list, choices, check, wordings) {
    const out = [];
    for (const c of list) {
      const kept = [];
      for (const i of c.interpretations) {
        let label = i.label;
        const ask = /; ask: (.+)$/.exec(label);
        let suggested;
        if (ask && !wordings && c.kind === "dimension" && c.mention === "time") label = label.slice(0, ask.index);
        else if (ask) {
          const chosen = await this.wouldRun(question, { ...choices, [c.mention]: i.id });
          const got = await this.wouldRun(ask[1]);
          if (!got.query || !chosen.query || this.planKey(got.query) !== this.planKey(chosen.query)) label = `${label.slice(0, ask.index)}; answer with choices`;
          else suggested = ask[1];
        }
        if (check && c.kind === "value" && !/; (ask:|answer with choices)/.test(label)) label = `${label}; answer with choices`;
        if (c.kind === "metric" && negationsIn(question.toLowerCase(), tokOffsets(question.toLowerCase())).size) {
          const q2 = (await this.wouldRun(question, { ...choices, [c.mention]: i.id })).query;
          if (q2 && (q2.metric !== i.id || q2.filters?.some((f) => f.op === "neq"))) label = `${this.inWords(q2).replace(/^Counted as: /, "").replace(/\.$/, "")}${/; (ask: .*|answer with choices)$/s.exec(label)?.[0] ?? ""}`;
        }
        kept.push({ ...i, label, ...suggested ? { ask: suggested } : {} });
      }
      out.push({ ...c, interpretations: kept });
    }
    return out;
  }
  /** 0.2.7: a query said in plain words, for an answer where the engine had to take the one reading it can count */
  inWords(sq) {
    const ont = this.ontology;
    const m = ont.metrics[sq.metric];
    const plural = ont.entities[m.base].synonyms?.find((x) => x.endsWith("s")) ?? humanize(m.base);
    const head = m.where?.length || m.agg !== "count" ? m.label ?? humanize(sq.metric) : plural;
    const one = (f) => {
      if (f.op === "any") return `either ${f.value.map(one).join(" or ")}`;
      if (f.op === "linked" || f.op === "unlinked") return `${f.op === "linked" ? "there is a" : "there is no"} ${humanize(ont.joins[f.join].to)}`;
      const d = ont.dimensions[f.dimension];
      const label = dimLabel(ont, f.dimension);
      const x = d.entity === m.base || label.includes(humanize(d.entity)) ? label : `${humanize(d.entity)} ${label}`;
      if (f.op === "empty") return `${x} is empty`;
      if (f.op === "present") return `${x} is filled in`;
      const flag = this.linker.columnKind(f.dimension)?.kind === "yesno";
      const vs = (Array.isArray(f.value) ? f.value : [f.value]).map((v) => flag ? ["1", "true", "yes", "y", "t"].includes(String(v).toLowerCase()) ? "yes" : "no" : String(v));
      const some = vs.length > 1 ? `${vs.slice(0, -1).join(", ")} or ${vs[vs.length - 1]}` : vs[0];
      if (f.op === "neq") return vs.length === 1 ? `${x} is not ${some}` : vs.length === 2 ? `${x} is neither ${vs[0]} nor ${vs[1]}` : `${x} is none of ${vs.join(", ")}`;
      return `${x} ${{ eq: "is", in: "is", gt: "is over", gte: "is at least", lt: "is under", lte: "is at most" }[f.op]} ${some}`;
    };
    const having = sq.exists ? ` with at least one matching ${humanize(ont.metrics[sq.exists.metric].base)}` : "";
    const where = [...sq.filters ?? [], ...sq.exists?.filters ?? []].map(one).join(" and ");
    return `Counted as: ${head}${having}${where ? ` whose ${where}` : ""}${sq.time ? ` from ${sq.time.from} to ${sq.time.to}` : ""}${sq.groupBy?.length ? `, by ${sq.groupBy.map((g) => dimLabel(ont, g)).join(" and ")}` : ""}.`;
  }
  /**
   * `allowPartial` (0.2.1, default off): answer even though words of the question were not used (`partial` / `ignored` name them), as 0.2.0 did.
   * `try` / `tryBudgetMs` (0.2.8): the rewordings of a refusal, see `EngineOptions`.
   */
  async ask(question, opts = {}) {
    try {
      return await this.asked(question, opts);
    } catch (e) {
      return this.failed(e, question, "ask");
    }
  }
  /** 0.2.9: an unexpected exception as an answer: `refused`, reason `internal_error`, no figure; the error's message is in `warnings` */
  failed(e, question, kind) {
    let message = "unknown error";
    try {
      message = String(e?.message ?? e);
    } catch {
    }
    const a = () => ({ ...empty(), status: "refused", reason: "internal_error", ...typeof question === "string" ? { question } : {}, summary: INTERNAL_ERROR, warnings: [message] });
    try {
      return this.record(typeof question === "string" ? question : null, a(), { kind });
    } catch {
      return a();
    }
  }
  async asked(question, opts) {
    const wrong = badChoices(opts.choices);
    if (wrong) return this.record(question, { ...empty(), question, status: "refused", reason: "invalid_choice", missing: [wrong], words: { unknown: [], unsupported: [], ambiguous: [] }, summary: `Refused: ${wrong}. No figure is given.` }, { kind: "ask" });
    const chosen = READING.test(question) ? await this.guarded.scoped([], () => this.readingAsked(question, opts.choices ?? {}).catch(() => void 0), "check") : void 0;
    const a = await this.guarded.scoped([], () => (chosen ? this.answer(chosen.question, { ...opts, choices: chosen.choices }, { typed: question }) : this.answer(question, opts)).catch((e) => this.failed(e, question, "ask")));
    if (a.reason !== "internal_error" && a.reason !== "source_error") await this.guarded.scoped([], () => this.offered(a, question, chosen ? {} : opts.choices ?? {}, opts).catch(() => void 0), "check");
    if (a.status === "ok" || a.reason === "source_error" || a.reason === "internal_error") return a;
    question = stripInvisible(chosen?.question ?? question);
    a.words ??= causeWords(question, a, this.ontology, this.linker, this.wall());
    if (a.status === "ambiguous" || a.reason === "not_a_count" || a.reason === "write_or_ddl") return a;
    if (a.status === "unanswerable") a.known = knownList(a, this.ontology);
    if (!this.noRewording.has(a) && a.reason !== "symbol_not_read" && (opts.try ?? this.o.try ?? true)) {
      const tried = await this.checked(question, a.words, opts.tryBudgetMs ?? this.o.tryBudgetMs ?? 250);
      if (tried.length) a.try = tried;
    }
    return a;
  }
  wall() {
    return wallClock(this.now(), this.zone);
  }
  /**
   * 0.2.8: the rewordings the engine would answer. At most three candidates are checked, within `budget` ms in all: once it is spent no further statement is made,
   * and what was not checked is left out (nothing is said about it).
   */
  async checked(question, words2, budget) {
    const out = [];
    const seen = /* @__PURE__ */ new Set();
    const end = Date.now() + budget;
    const spent = () => Date.now() >= end;
    for (const c of rewordings(question, words2, this.ontology, this.linker).slice(0, 3)) {
      if (spent()) break;
      const key2 = await this.guarded.scoped([], () => this.wouldAnswer(c.question, spent), "check");
      if (key2 !== void 0 && !seen.has(key2)) {
        seen.add(key2);
        out.push({ question: c.question, leftOut: c.leftOut, differentQuestion: true });
      }
    }
    return out;
  }
  /**
   * 0.2.8: the plan of a question that `ask` would answer, proven without reading its rows: read, vetted, planned, and every table of the plan counted and within
   * the row cap. Undefined = would not be answered, OR could not be proven (an ordering, a record code against a definition with conditions, a larger table,
   * the time spent): such a question is not suggested.
   */
  async wouldAnswer(question, spent) {
    const ont = this.ontology;
    try {
      if (this.numberWordsIn(question).length) return void 0;
      const sym = readSymbols(question, ont, this.linker);
      if (sym.unread.length) return void 0;
      question = sym.question;
      if (parseOrdering(question, ont) || howTo(question, ont, this.wall())) return void 0;
      const r = await this.read(question, void 0, spent);
      if (spent() || r.status !== "resolved" || !r.query || r.ignored.length || r.need?.length || r.probe?.length) return void 0;
      if (r.codes?.length && ont.metrics[r.query.metric].where?.length) return void 0;
      if (!(await this.vet(question, r.query, void 0, void 0, spent)).ok || spent()) return void 0;
      if (await this.otherRecord(question, r.query)) return void 0;
      const plan = await compile(ont, r.query, this.guarded, this.linker, [], this.zone, void 0, true);
      if (validatePlan(ont, plan).length) return void 0;
      for (const step of allSteps(plan)) if (step.kind === "fetch") {
        if (spent() || await this.guarded.rowsUpTo(step.table, maxRows(ont)) > maxRows(ont)) return void 0;
      }
      return this.planKey(r.query);
    } catch {
      return void 0;
    }
  }
  /** 0.2.12: a reading made only to see what a question offers: nothing is written to the audit */
  peek(question, choices, allowPartial) {
    return this.answer(question, { choices, try: false, ...allowPartial ? { allowPartial: true } : {} }, { silent: true });
  }
  /** 0.2.12: "<question>, reading "<words>" as <label>": the question and the choice, only where that very reading is offered for it. Else undefined (an ordinary question) */
  async readingAsked(asked, given2) {
    const [question, ...parts] = asked.split(READING);
    const choices = { ...given2 };
    for (const part of parts) {
      const a = await this.peek(question, choices);
      let found;
      for (const c of a.status === "ambiguous" ? a.clarifications ?? [] : []) {
        const i = c.interpretations.find((x) => plain(readingOf(c, x)) === plain(part));
        if (i) {
          found = { mention: c.mention, id: i.id };
          break;
        }
      }
      if (!found) return void 0;
      choices[found.mention] = found.id;
    }
    return { question, choices };
  }
  /**
   * 0.2.12: every choice offered carries an `ask` (the wording the engine checked, else the question with the reading named), and a given choice that was never
   * offered and changes nothing is reported. The answer is otherwise as it is
   */
  async offered(a, question, given2, opts) {
    const keys = Object.keys(given2);
    const taken = {};
    let base = question;
    for (let n = 0; keys.length && n < keys.length; n++) {
      const x = await this.peek(question, taken, opts.allowPartial);
      let more = false;
      for (const c of x.status === "ambiguous" ? x.clarifications ?? [] : []) {
        const i = ownEntry(taken, c.mention) === void 0 ? c.interpretations.find((y) => y.id === ownEntry(given2, c.mention)) : void 0;
        if (i) {
          taken[c.mention] = i.id;
          base = withReading(base, c, i);
          more = true;
          break;
        }
      }
      if (!more) break;
    }
    if (a.status === "ambiguous" && a.clarifications?.length) a.clarifications = a.clarifications.map((c) => ({ ...c, interpretations: c.interpretations.map((i) => i.ask && plain(i.ask) !== plain(question) ? i : { ...i, ask: withReading(base, c, i) }) }));
    const said = (x) => JSON.stringify([x.status, x.reason ?? "", x.columns, x.rows, x.summary, x.clarifications?.map((c) => c.interpretations.map((i) => i.id)) ?? []]);
    const unused = [];
    for (const k of keys.filter((k2) => ownEntry(taken, k2) === void 0)) {
      const rest = Object.fromEntries(Object.entries(given2).filter(([x]) => x !== k));
      if (said(await this.peek(question, rest, opts.allowPartial)) === said(a)) unused.push(`The choice "${k}=${given2[k]}" was not applied: this question offered no such choice. The answer is the one without it.`);
    }
    if (unused.length) a.choicesNotApplied = unused;
  }
  async answer(question, opts, internal = {}) {
    const cx = { ...opts.choices ? { choices: opts.choices } : {}, ...opts.allowPartial ? { allowPartial: true } : {}, ...internal.silent ? { silent: true } : {}, kind: "ask" };
    try {
      await this.init();
    } catch (e) {
      return this.record(question, { ...empty(), status: "refused", question, reason: "source_error", summary: `Could not read the data source: ${e.message}` }, cx);
    }
    this.linker.forget(true);
    const typed = internal.typed ?? question;
    question = stripInvisible(question);
    if (typed !== question) cx.symbols = { asked: typed, text: question, read: [] };
    if (!checkRefusal(question, this.ontology)) {
      const numbered = await this.numbered(question, opts.choices ?? {}, cx);
      if (numbered.answer) return numbered.answer;
      if (numbered.question !== question) {
        question = numbered.question;
        cx.symbols = { asked: typed, text: question, read: [] };
      }
    }
    const sym = checkRefusal(question, this.ontology) ? void 0 : readSymbols(question, this.ontology, this.linker);
    if (sym && !sym.unread.length && sym.question !== question) {
      cx.symbols = { asked: typed, text: sym.question, read: sym.read };
      question = sym.question;
    }
    const opening = checkRefusal(question, this.ontology) ? void 0 : howTo(question, this.ontology, this.wall());
    if (opening) {
      const unknown = notACount(question, this.ontology, this.linker, this.wall());
      return this.record(question, { ...empty(), question, ...unknown ? { ...notACountAnswer(unknown), unmatchedWords: unknown } : {
        status: "unanswerable",
        reason: "not_a_count",
        missing: ["a question for a figure"],
        words: { unknown: [], unsupported: opening, ambiguous: [] },
        summary: "This asks how something is done, not for a count. No figure is given. A text search can look for it."
      } }, cx);
    }
    if (sym?.unread.length) {
      const content = notACount(question, this.ontology, this.linker, this.wall());
      if (content) return this.record(question, { ...empty(), question, ...notACountAnswer(content), unmatchedWords: content }, cx);
      const missing = sym.why ?? [];
      return this.record(question, {
        ...empty(),
        question,
        status: "unanswerable",
        reason: "symbol_not_read",
        missing,
        droppedWords: [...sym.unread],
        partial: true,
        ignored: [...sym.unread],
        words: { unknown: [], unsupported: [...sym.unread], ambiguous: [] },
        summary: `Cannot answer: ${missing.join("; ")}. No figure is given, because it would answer a different question.`
      }, cx);
    }
    const ordered = await this.ordering(question, opts.choices ?? {}, cx);
    if (ordered) return ordered;
    const formed = await this.formed(question, opts.choices ?? {}, cx);
    if (formed) return formed;
    const given2 = opts.choices ?? {};
    const choices = { ...given2 };
    const taken = [];
    for (; ; ) {
      const r = await this.read(question, Object.keys(choices).length ? choices : void 0);
      const interpretation = r.interpretation.map((line) => taken.some((t) => line.startsWith(`"${t.mention}"`)) ? line.replace(" (your choice)", " (the only reading that can be counted)") : line);
      const base = { ...empty(), question, interpretation, definitionsUsed: r.definitions };
      const take = (t) => {
        taken.push(t);
        choices[t.mention] = t.id;
      };
      if (r.status === "refused") return this.record(question, { ...base, status: "refused", reason: r.reason ?? "refused", summary: `Refused: ${r.interpretation[0] ?? "this question cannot be run"}` }, cx);
      if (r.status === "ambiguous") {
        const s = await this.sift(question, r.clarifications, choices, given2, !!opts.allowPartial);
        if (s.take && taken.length < 4) {
          take(s.take);
          continue;
        }
        if (s.dead) {
          const readings = s.dead.interpretations.map((i) => i.label.replace(/; (ask: .*|answer with choices)$/, "")).join("; ");
          const why = `"${s.dead.mention}" can be read in more than one way (${readings}), and none of these readings can be counted in this question. Name the column ("with <column> <value>"), or ask about one condition at a time`;
          const probe = await this.read(question, { ...choices, [s.dead.mention]: s.dead.interpretations[0].id });
          const said2 = { ...base, status: "unanswerable", reason: "ambiguous_value", missing: [why], droppedWords: [s.dead.mention], partial: true, ignored: [s.dead.mention], summary: `Cannot answer: ${why}. No figure is given.` };
          const others = causeWords(question, { ...said2, droppedWords: probe.ignored }, this.ontology, this.linker, this.wall());
          said2.words = { ...others, ambiguous: causeWords(question, { ...said2, status: "ambiguous", clarifications: [s.dead] }, this.ontology, this.linker, this.wall()).ambiguous };
          return this.record(question, said2, cx);
        }
        const asked = await this.verified(question, s.take ? r.clarifications : s.list, choices, false, opts.try ?? this.o.try ?? true);
        return this.record(question, { ...base, status: "ambiguous", reason: r.reason ?? "ambiguous", clarifications: asked, summary: clarificationText(asked) }, cx);
      }
      if (r.status === "unanswerable") {
        const content = r.reason === "no_metric" ? notACount(question, this.ontology, this.linker, this.wall()) : void 0;
        if (content) return this.record(question, { ...empty(), question, ...notACountAnswer(content), unmatchedWords: r.ignored }, cx);
        return this.record(question, { ...base, status: "unanswerable", reason: r.reason ?? "unanswerable", missing: r.missing, ...r.reason === "no_metric" && r.ignored.length ? { unmatchedWords: r.ignored } : {}, summary: `Cannot answer: missing ${r.missing.join("; ")}.${r.interpretation[0] && !isList2(r.interpretation[0]) ? " " + r.interpretation[0] : ""}` }, cx);
      }
      if (r.ignored.length && (!opts.allowPartial || r.problems?.some((p) => p.kind !== "value" && p.kind !== "reading"))) {
        const dropped = droppedAnswer(r);
        const content = !r.problems?.some((p) => p.kind !== "value") ? notACount(question, this.ontology, this.linker, this.wall()) : void 0;
        if (content) return this.record(question, { ...empty(), question, ...dropped, ...notACountAnswer(content) }, cx);
        return this.record(question, { ...base, ...dropped, interpretation: [...base.interpretation, ...r.suggestions?.filter(isList2) ?? []] }, cx);
      }
      let sq;
      try {
        sq = await this.planner.plan({ question, resolution: r, ontology: this.ontology, linker: this.linker });
      } catch (e) {
        return this.record(question, { ...base, status: "refused", reason: "plan_failed", summary: `Planning failed: ${e.message}` }, cx);
      }
      let v;
      try {
        v = await this.vet(question, sq, Object.keys(choices).length ? choices : void 0, opts.allowPartial ? r.ignored : void 0);
      } catch (e) {
        return this.record(question, { ...base, status: "refused", reason: "internal_mismatch", summary: `The accounting check could not run (${e.message}). No figure is given.` }, cx);
      }
      if (!v.ok) {
        const answer = vetoAnswer(v);
        if (v.kind === "ambiguous") {
          const s = await this.sift(question, [v.clarification], choices, given2, !!opts.allowPartial, true);
          if (s.take && taken.length < 4) {
            take(s.take);
            continue;
          }
          if (!s.dead && s.list.length) {
            const asked = await this.verified(question, s.list, choices, true, opts.try ?? this.o.try ?? true);
            return this.record(question, { ...base, ...answer, clarifications: asked, summary: clarificationText(asked) }, cx);
          }
          return this.record(question, { ...base, ...vetoAnswer({ ok: false, kind: "unknown_value", words: v.words, message: v.message }) }, cx);
        }
        return this.record(question, { ...base, ...answer }, cx);
      }
      const notes = [...v.notes ?? []];
      let said = "";
      if (taken.length) {
        said = [this.inWords(sq), ...taken.filter((t) => t.dropped.length).map((t) => `"${t.mention}" could also mean ${t.dropped.join(", or ")}: that reading cannot be counted in this question.`)].join(" ");
        notes.push(said);
      }
      interpretation.push(...notes.filter((n) => !interpretation.includes(n)));
      return this.finish(question, sq, { ...r, interpretation }, cx, said);
    }
  }
  /** run a SemanticQuery directly (the data_sql surface) */
  async run(sq) {
    try {
      return await this.guarded.scoped([], () => this.runScoped(sq).catch((e) => this.failed(e, null, "query")));
    } catch (e) {
      return this.failed(e, null, "query");
    }
  }
  async runScoped(sq) {
    const issues = validateSemanticQuery(this.ontology, sq);
    if (issues.length) return this.record(null, { ...empty(), status: "refused", reason: "invalid_query", summary: `Invalid semantic query: ${issues.join("; ")}` }, { kind: "query" });
    if (sq.time) sq = { ...sq, time: { ...sq.time, kind: sq.time.kind ?? "explicit", label: sq.time.label ?? "explicit range", ...sq.time.zone || isUtc(this.zone) ? {} : { zone: this.zone } } };
    try {
      await this.init();
    } catch (e) {
      return this.record(null, { ...empty(), status: "refused", reason: "source_error", summary: `Could not read the data source: ${e.message}` }, { kind: "query" });
    }
    const defs = [{ id: sq.metric, kind: "metric", definition: metricText(this.ontology, sq.metric) }];
    if (sq.exists) defs.push({ id: sq.exists.metric, kind: "metric", definition: metricText(this.ontology, sq.exists.metric) });
    const dimensions = (list = []) => list.flatMap((f) => f.op === "any" ? dimensions(f.value) : f.op === "linked" || f.op === "unlinked" ? [] : [f.dimension]);
    for (const id of /* @__PURE__ */ new Set([...dimensions(sq.filters), ...dimensions(sq.exists?.filters)])) {
      const d = this.ontology.dimensions[id];
      defs.push({ id, kind: "dimension", definition: `${d.entity}.${d.column}` });
    }
    if (sq.time) defs.push({ id: "time", kind: "time", definition: `${sq.time.label}: ${sq.time.from} to ${sq.time.to} inclusive` });
    const dated = [...dimensions(sq.filters), ...dimensions(sq.exists?.filters)].some((id) => this.ontology.dimensions[id].type === "date");
    const r = { status: "resolved", clarifications: [], missing: [], interpretation: dated ? [`conditions on a date column compare calendar days in time zone ${sq.time?.zone ?? this.zone}`] : [], definitions: defs, ignored: [], query: sq };
    return this.finish(null, sq, r, { kind: "query" });
  }
  /**
   * 0.2.5: a row whose stored date cannot be read is in no period and on no day. That is never silent: for every date column the query uses for time, the column
   * is read and the non-empty values that are not a date are counted into a warning.
   */
  async unreadableDates(sq) {
    const ont = this.ontology;
    const used = /* @__PURE__ */ new Set();
    const conditions = (list = []) => {
      for (const f of list) if (f.op === "any") conditions(f.value);
      else if (!["empty", "present", "linked", "unlinked"].includes(f.op)) used.add(f.dimension);
    };
    for (const q2 of [{ metric: sq.metric, filters: sq.filters }, ...sq.exists ? [sq.exists] : []]) {
      conditions(q2.filters);
      conditions(ont.metrics[q2.metric].where ?? []);
    }
    const m = ont.metrics[sq.metric];
    if (sq.time) used.add(sq.time.dimension && m.timeCandidates?.includes(sq.time.dimension) ? sq.time.dimension : m.time);
    const notes = [];
    for (const id of used) {
      const d = ont.dimensions[id];
      if (d?.type !== "date") continue;
      const table = ont.entities[d.entity].table;
      const cap = maxRows(ont);
      const ctl = new AbortController();
      let timer;
      try {
        const late = new Promise((_, rej) => {
          timer = setTimeout(() => {
            ctl.abort();
            rej(new Error(`no answer within ${timeoutMs(ont)} ms`));
          }, timeoutMs(ont));
        });
        const rows = await Promise.race([this.guarded.fetch(table, { columns: [d.column], limit: cap + 1, signal: ctl.signal }), late]);
        const bad = rows.slice(0, cap).filter((r) => {
          const v = cell(r, d.column);
          return v !== null && v !== void 0 && v !== "" && storedDay(v, "UTC", d.format === "epoch_ms") === void 0;
        }).length;
        if (bad) notes.push(`UNREADABLE DATES: ${bad} row(s) of ${table}.${d.column} hold a value that is not a readable date (${d.format === "epoch_ms" ? "a number of milliseconds" : "YYYY-MM-DD, or an ISO 8601 date-time"}); no period and no day matches them (a "not on that day" condition counts them).`);
        if (rows.length > cap) notes.push(`Only the first ${cap} rows of ${table}.${d.column} were checked for unreadable dates.`);
      } catch (e) {
        notes.push(`${table}.${d.column} could not be checked for unreadable dates (${e.message}); rows with one are in no period and on no day.`);
      } finally {
        clearTimeout(timer);
      }
    }
    return notes;
  }
  /**
   * 0.2.8: "newest ...", "top 5 ..." (`ordering.ts`). Only when everything but the ordering words is read as a count of rows with every word used; else
   * nothing is returned and the question takes the usual way (where the ordering word refuses it).
   */
  async ordering(question, choices, cx) {
    const ont = this.ontology;
    const holds = (phrase) => Object.keys(ont.dimensions).some((d) => this.linker.has(d) && (this.linker.lookup(d, phrase).length > 0 || this.linker.lookupPartial(d, phrase).length > 0));
    const read = parseOrdering(question, ont, holds);
    if (!read || checkRefusal(question, ont)) return void 0;
    const o = conditionAfterColumn(ont, read);
    const rest = Object.fromEntries(Object.entries(choices).filter(([k]) => k !== o.mention));
    const chosen = Object.keys(rest).length ? rest : void 0;
    const r = await this.read(o.rest, chosen);
    if (r.status !== "resolved" || !r.query || r.ignored.length || r.problems?.length || r.query.groupBy?.length || r.query.exists) return void 0;
    const m = ont.metrics[r.query.metric];
    if (m.agg !== "count" || !(await this.vet(o.rest, r.query, chosen)).ok) return void 0;
    const numbers = numberColumns(ont, m.base);
    if (numbers.length) await this.linker.classify(this.guarded, numbers);
    const { columns, why } = orderColumns(ont, this.linker, m.base, o);
    if (!columns.length) return void 0;
    const dim = columns.length === 1 ? columns[0] : columns.find((c) => c === ownEntry(choices, o.mention));
    if (!dim) {
      const lead = o.top || o.n === void 0 ? o.mention : `${o.n} ${o.word}`;
      const interpretations = columns.map((c) => ({ id: c, label: dimLabel(ont, c), ask: `${lead} ${o.rest} by ${dimLabel(ont, c)}` }));
      const clarifications = [{ kind: "dimension", mention: o.mention, question: `"${o.mention}" by which column?`, interpretations }];
      return this.record(question, { ...empty(), question, status: "ambiguous", reason: "ambiguous_dimension", clarifications, summary: clarificationText(clarifications) }, cx);
    }
    const identity = identityColumns(ont, m.base);
    const sq = { ...r.query, groupBy: [...identity, dim] };
    const way = o.direction === "asc" ? ont.dimensions[dim].type === "date" ? "earliest first" : "smallest first" : ont.dimensions[dim].type === "date" ? "latest first" : "largest first";
    const how = `"${o.mention}" -> ordered by ${dimLabel(ont, dim)} (${ownEntry(choices, o.mention) === dim ? "your choice" : why ?? "named in the question"}), ${way}`;
    const definitions = [...r.definitions, ...[...identity, dim].map((id) => ({ id, kind: "dimension", definition: `${ont.dimensions[id].entity}.${ont.dimensions[id].column}` }))];
    return this.finish(question, sq, { ...r, definitions, interpretation: [...r.interpretation, how] }, cx, "", { ...o, dim });
  }
  /** 0.2.11: a column, a meaning or a record asked back */
  askBack(question, cx, mention, kind, text, interpretations, reason) {
    const clarifications = [{ kind, mention, question: text, interpretations }];
    return this.record(question, { ...empty(), question, status: "ambiguous", reason, clarifications, summary: clarificationText(clarifications) }, cx);
  }
  /** 0.2.11: a refusal of one of the four forms: what is missing is named, and no rewording is offered (it would be another question) */
  refuse(question, cx, reason, why) {
    const a = { ...empty(), question, status: "unanswerable", reason, missing: [why], summary: `Cannot answer: ${why}. No figure is given.` };
    this.noRewording.add(a);
    return this.record(question, a, cx);
  }
  /**
   * 0.2.11: the forms of `asks.ts`. Only where the usual reading gives no answer, and only a question read as a whole: else nothing is returned and the question
   * takes the usual way.
   */
  async formed(question, choices, cx) {
    const ont = this.ontology;
    if (checkRefusal(question, ont)) return void 0;
    const top = parseTop(question, ont);
    const since = parseNotSince(question, ont);
    const need = parseNeed(question, ont);
    const one = parseCell(question, ont);
    if (!top && !since && !need && !one) return void 0;
    if (one?.said) return this.oneCell(question, one, choices, cx);
    const usual = await this.read(question, Object.keys(choices).length ? choices : void 0);
    if (since && !since.empties && this.storedOn(since.verb).length && usual.status !== "refused") return this.notBoth(question, since, choices, usual, cx);
    if (usual.status === "refused" || usual.status === "resolved" && !usual.ignored.length && !usual.problems?.length) return void 0;
    if (top) return usual.status === "ambiguous" ? void 0 : this.topPlace(question, top, choices, cx);
    if (since) return usual.status === "ambiguous" ? void 0 : this.notSince(question, since, choices, cx);
    if (need) return this.needs(question, need, choices, cx);
    return this.oneCell(question, one, choices, cx);
  }
  /** a part of a question read as a count, with every word used */
  async counted(part, choices) {
    const r = await this.read(part, Object.keys(choices).length ? choices : void 0);
    if (r.status === "ambiguous") return { asks: r };
    if (r.status !== "resolved" || !r.query || r.ignored.length || r.problems?.length || r.query.exists || r.query.groupBy?.length) return {};
    const m = this.ontology.metrics[r.query.metric];
    if (m.agg !== "count" && m.agg !== "count_distinct") return {};
    return (await this.vet(part, r.query, Object.keys(choices).length ? choices : void 0)).ok ? { r } : {};
  }
  /** the listed-value columns where this word is a whole stored value */
  storedOn(word2) {
    return Object.entries(this.ontology.dimensions).filter(([id, d]) => d.type === "string" && this.linker.has(id) && this.linker.lookup(id, word2).some((c) => [c.label, ...c.raws].some((r) => r.trim().toLowerCase() === word2))).map(([id]) => id);
  }
  async notBoth(question, since, choices, usual, cx) {
    const ont = this.ontology;
    const mention = `not ${since.verb} ${since.period}`;
    const chosen = ownEntry(choices, mention);
    const reads = usual.status === "ambiguous" || usual.status === "resolved" && !usual.ignored.length && !usual.problems?.length;
    if (chosen === "value" && reads) return void 0;
    if (chosen === "date" || !reads) return await this.notSince(question, since, choices, cx) ?? (chosen === "date" ? this.refuse(question, cx, "dropped_words", `"${mention}" cannot be read on ${since.dims.map((d) => dimLabel(ont, d)).join(" or ")} in this question`) : void 0);
    const got = await this.counted(since.rest, choices);
    const q2 = usual.query;
    const on = q2?.time ? dimLabel(ont, q2.time.dimension ?? ont.metrics[q2.metric].time) : void 0;
    const readings = [
      { id: "value", label: `the value "${since.verb}" (${this.storedOn(since.verb).map((d) => dimLabel(ont, d)).join(", ")}) is left out${on ? `; "${since.period}" is read on ${on}` : ""}` },
      ...got.r && !got.r.query.time && since.dims.some((d) => ont.dimensions[d].entity === ont.metrics[got.r.query.metric].base) ? [{ id: "date", label: `no ${since.dims.map((d) => dimLabel(ont, d)).join(" or ")} ${since.period}` }] : []
    ];
    return this.askBack(question, cx, mention, "value", `"${mention}" can be read on the stored value "${since.verb}" or on the date it was ${since.verb}. Which do you mean?`, readings, "ambiguous_value");
  }
  numberWordsIn(question) {
    const bare2 = (x) => x.toLowerCase().replace(/[\s.]+/g, "");
    return numberWords(
      question,
      this.ontology,
      (d, w) => this.linker.has(d) && this.linker.lookup(d, w).length > 0,
      (x) => Object.keys(this.ontology.dimensions).some((d) => this.linker.has(d) && this.linker.clusters(d).some((c) => [...c.raws].some((r) => bare2(r) === bare2(x))))
    );
  }
  /** 0.2.12: see `numberWords`. Where the negation could be meant too AND that reading can be run, the person says which */
  async numbered(question, choices, cx) {
    let kept = 0;
    for (let n = 0; n < 6; n++) {
      const at = this.numberWordsIn(question)[kept];
      if (!at) break;
      if (at.unread) {
        const why = `"${at.mention}" is not read: a bare number names no record here, and it is not taken as "not"; name the column ("with <column> <value>")`;
        return { question, answer: this.refuse(question, cx, "dropped_words", why) };
      }
      const runs = async (q2) => {
        const x = await this.wouldRun(q2, Object.keys(choices).length ? choices : void 0);
        return !!(x.query || x.asks);
      };
      const not = at.both ? await runs(question) ? question : await runs(at.negated) ? at.negated : void 0 : void 0;
      const pick = ownEntry(choices, at.mention);
      if (not !== void 0 && pick === "negation") {
        question = not;
        kept++;
        continue;
      }
      if (not !== void 0 && pick !== "number") {
        const ask = async (q2) => q2 !== question && await runs(q2) ? { ask: q2 } : {};
        return { question, answer: this.askBack(
          question,
          cx,
          at.mention,
          "value",
          `"${at.mention}" can mean a number or "not". Which do you mean?`,
          [{ id: "number", label: `the number: ${at.without.replace(/\s+/g, " ").trim()}`, ...await ask(at.without) }, { id: "negation", label: `a negation: ${at.negated.replace(/\s+/g, " ").trim()}`, ...await ask(at.negated) }],
          "ambiguous_value"
        ) };
      }
      (cx.notes ??= []).push(`"${at.mention}" -> read as a number, not as a negation: the question was read as "${at.without.replace(/\s+/g, " ").trim()}"`);
      question = at.without;
    }
    return { question };
  }
  /**
   * 0.2.12: a code written after a table's noun ("document QA-3"), or the only code of a question, names a record. Where the query would count it on a column that
   * only points at records or holds text (or, after the noun, on any other column when no record of that table has the code), the answer would be about another
   * record. A column the question names by its own words is the person's own reading.
   */
  async otherRecord(question, sq) {
    const ont = this.ontology;
    const lower = question.toLowerCase();
    if (lower.length !== question.length) return void 0;
    const filters = [];
    const flat2 = (l = []) => {
      for (const f of l) if (f.op === "any") flat2(f.value);
      else filters.push(f);
    };
    flat2(sq.filters);
    flat2(sq.exists?.filters);
    const nouns = Object.keys(ont.entities).flatMap((e) => nounsOf(ont, e).map((n) => ({ e, n }))).sort((a, b) => b.n.length - a.n.length);
    const nounBefore = (head2) => {
      const n = nouns.find((x) => head2 === x.n || head2.endsWith(` ${x.n}`))?.n;
      if (!n) return [];
      if (Object.keys(ont.dimensions).some((d) => dimWords(ont, d).some((w) => w.length > n.length && w.endsWith(` ${n}`) && (head2 === w || head2.endsWith(` ${w}`))))) return [];
      return nouns.filter((x) => x.n === n).map((x) => x.e);
    };
    const head = (at) => lower.slice(0, at).replace(/\s+/g, " ").trimEnd();
    const found = findCodes(lower);
    const codes = [...found, ...tokOffsets(lower).filter((t) => new RegExp("\\p{L}", "u").test(t.t) && new RegExp("\\p{N}", "u").test(t.t) && !found.some((c) => t.start >= c.start && t.end <= c.end) && nounBefore(head(t.start)).length).map((t) => ({ text: t.t, start: t.start, end: t.end }))];
    const same2 = (v, code) => codeKey(String(v)) === codeKey(code) || normKey(String(v)) === normKey(code);
    for (const c of codes) {
      const used = [...new Set(filters.filter((f) => (Array.isArray(f.value) ? f.value : [f.value]).some((v) => typeof v === "string" && same2(v, c.text))).map((f) => f.dimension))];
      if (!used.length) continue;
      const noun = nounBefore(head(c.start));
      if (!noun.length && codes.length !== 1) continue;
      const words2 = new Set(tokOffsets(`${lower.slice(0, c.start)} ${lower.slice(c.end)}`).map((t) => verbRoot(stem(t.t))));
      const cued = (d) => dimWords(ont, d).some((w) => {
        const t = tokenize(w);
        return t.length > 0 && t.every((x) => words2.has(verbRoot(stem(x))));
      });
      const open = used.filter((d) => !cued(d));
      if (!open.length) continue;
      const entities = noun.length ? noun : [ont.metrics[sq.metric].base];
      const stored = async (d) => {
        const x = ont.dimensions[d];
        return (await this.guarded.sampling(() => this.guarded.fetch(ont.entities[x.entity].table, { columns: [x.column], limit: maxRows(ont) + 1 }))).map((r) => cell(r, x.column)).filter((v) => v !== null && v !== void 0 && v !== "").map(String);
      };
      const ids = [];
      let named = false;
      for (const d of Object.keys(ont.dimensions)) {
        const kind = entities.includes(ont.dimensions[d].entity) ? identifierKind(ont, d) : void 0;
        if (!kind) continue;
        if (ont.dimensions[d].values?.sample === false) {
          ids.push(d);
          continue;
        }
        const all = await stored(d);
        if (kind === "unique" && new Set(all.map((v) => v.trim().toLowerCase())).size !== all.length) continue;
        ids.push(d);
        if (all.some((v) => same2(v, c.text))) named = true;
      }
      const bad = open.find((d) => !ids.includes(d) && (noun.length && !named && ids.length > 0 || pointsElsewhere(ont, d)));
      if (!bad) continue;
      const entity = entities[0];
      const one = nounsOf(ont, entity)[0];
      const code = question.slice(c.start, c.end);
      if (named) return { why: `"${code}" names a ${one}, and this question would count it in the column ${dimLabel(ont, bad)}, which holds it for other records; name the column ("with ${dimLabel(ont, bad)} ${code}") if those are meant` };
      const stands = [];
      for (const d of [.../* @__PURE__ */ new Set([...Object.keys(ont.dimensions).filter((id) => ont.dimensions[id].entity === entity && ont.dimensions[id].type === "string" && !ids.includes(id) && ont.dimensions[id].values?.sample !== false), bad])]) {
        const all = await stored(d);
        const written = all.filter((v) => asTyped(v) === asTyped(c.text)).length;
        const n = written || all.filter((v) => same2(v, c.text)).length;
        const x = nounsOf(ont, ont.dimensions[d].entity)[0];
        if (n) stands.push(`in the column ${dimLabel(ont, d)} of ${n} ${n === 1 ? x : this.pluralOf(ont.dimensions[d].entity)}`);
      }
      const why = `"${code}" is no ${one}'s own ${ids.length ? dimLabel(ont, ids[0]) : "code"}${stands.length ? `; it stands ${stands.join(" and ")}` : ""}`;
      let offer;
      if (pointsElsewhere(ont, bad) && ont.dimensions[bad].entity === entity) for (const w of [dimLabel(ont, bad).replace(/s$/, ""), dimLabel(ont, bad)]) {
        const next = `which ${this.pluralOf(entity)} ${w} ${code}`;
        const q2 = (await this.wouldRun(next)).query;
        if (q2?.filters?.some((f) => f.dimension === bad && f.op === "eq")) {
          offer = next;
          break;
        }
      }
      return { why, ...offer ? { try: offer } : {} };
    }
    return void 0;
  }
  pluralOf(entity) {
    return nounsOf(this.ontology, entity).find((n) => n.endsWith("s")) ?? humanize(entity);
  }
  async topPlace(question, top, choices, cx) {
    const ont = this.ontology;
    const found = [];
    if (top.notAgent) return this.refuse(question, cx, "dropped_words", `the word "${top.verb}" is not read: the column asked about is not the one that says who ${top.verb === "written" ? "wrote" : top.verb}`);
    for (const d of top.dims) {
      const r = await this.topOn(question, top, d, choices, cx);
      if (r) found.push({ d, r });
    }
    const live = found.filter((x) => !x.r.dead);
    if (top.dims.length === 1 || !live.length) return found[0]?.r.make();
    const chosen = live.find((x) => x.d === ownEntry(choices, top.mention));
    return chosen ? chosen.r.make() : this.askBack(question, cx, top.mention, "dimension", `"${top.mention}" of which column?`, live.map(({ d }) => ({ id: d, label: `${dimLabel(ont, d)} (${d})` })), "ambiguous_dimension");
  }
  /** the top place grouped by one column: what answers it (not run or recorded until `make`); `dead` = this column gives no figure and no further question */
  async topOn(question, top, dim, choices, cx) {
    const ont = this.ontology;
    const entity = ont.dimensions[dim].entity;
    const no = (reason, why) => ({ dead: true, make: () => this.refuse(question, cx, reason, why) });
    const ask = (mention, kind, text, list, reason) => ({ dead: false, make: () => this.askBack(question, cx, mention, kind, text, list, reason) });
    const rest = Object.fromEntries(Object.entries(choices).filter(([k]) => k !== top.mention && k !== top.verb));
    const when = top.verb && top.rest ? parseTime(preprocess(top.rest), ont.time, this.wall()) : void 0;
    const after = when ? preprocess(top.rest).replace(when.matched, " ").replace(/(?:^| )(?:in|during|for|over|within)(?=\s*$)/, " ").replace(/\s+/g, " ").trim() : top.rest;
    const noun = top.noun || this.pluralOf(entity);
    const got = await this.counted(`how many ${noun} ${after}`.trim(), rest);
    const relay = (asks) => ({ dead: false, make: () => {
      const list = asks.clarifications.map((c) => ({ ...c, interpretations: c.interpretations.map((i) => ({ ...i, label: i.label.replace(/; (ask: .*|answer with choices)$/, "") })) }));
      return this.record(question, { ...empty(), question, status: "ambiguous", reason: asks.reason ?? "ambiguous", clarifications: list, summary: clarificationText(list) }, cx);
    } });
    if (got.asks) return relay(got.asks);
    if (!got.r || top.verb && got.r.query.time) return void 0;
    let sq = { ...got.r.query, groupBy: [dim] };
    let used = got.r.definitions;
    let said = "";
    if (top.verb) {
      const counting = ont.metrics[sq.metric];
      const found = verbCounts(ont, top.verb, counting.base, top.noun);
      const some = found.exact.length ? found.exact : found.plain;
      const offered = some.length ? some : found.narrow;
      const chosen = some.length === 1 ? some[0] : offered.find((id) => id === ownEntry(choices, top.verb));
      const named = (id) => ont.metrics[id].label ?? humanize(id);
      if (!chosen && offered.length) return ask(top.verb, "metric", `"${top.verb}" can be counted by ${offered.length === 1 ? "a definition that says more than the question" : "more than one definition"}. Which one?`, offered.map((id) => ({ id, label: `${named(id)} (${id})` })), "ambiguous_metric");
      if (chosen) {
        const m = ont.metrics[chosen];
        const carried = (counting.where ?? []).every((w) => (m.where ?? []).some((x) => JSON.stringify(x) === JSON.stringify(w)));
        const same2 = m.base === counting.base && carried;
        if (!same2 && (after || top.noun && !found.exact.includes(chosen))) return no("dropped_words", `the word "${top.verb}" is the definition "${named(chosen)}", which cannot be counted together with "${`${top.noun} ${top.rest}`.trim()}"`);
        sq = same2 ? { ...sq, metric: chosen } : { metric: chosen, groupBy: [dim] };
        used = [{ id: chosen, kind: "metric", definition: metricText(ont, chosen) }, ...used.filter((d) => d.kind !== "metric" && same2)];
        said = `Counted with the definition "${m.label ?? m.synonyms[0]}", because the question says "${top.verb}".`;
      } else {
        const theirs = found.elsewhere.find((id) => ont.metrics[id].base === entity);
        if (theirs) return no("dropped_words", `the word "${top.verb}" is the definition "${named(theirs)}", which does not count ${this.pluralOf(counting.base)}`);
        if (AUTHORSHIP.has(top.verb)) said = `Counted: ${this.pluralOf(counting.base)} per ${dimLabel(ont, dim)}.`;
        else {
          const status = this.storedOn(top.verb).filter((d) => /status|state|stage|phase|lifecycle/i.test(`${ont.dimensions[d].column} ${(ont.dimensions[d].synonyms ?? []).join(" ")}`));
          const unread = `the word "${top.verb}" is not read: no count of yours is called by it and no status holds the value "${top.verb}". Add a count with the synonym "${top.verb}" whose conditions say which rows it is`;
          if (!status.length) return no("dropped_words", unread);
          const valued = await this.counted(`how many ${top.verb} ${noun} ${after}`.trim(), rest);
          if (valued.asks) return relay(valued.asks);
          const q2 = valued.r?.query;
          const is = q2?.filters?.filter((f) => status.includes(f.dimension) && f.op === "eq" && String(f.value).toLowerCase() === top.verb) ?? [];
          if (!q2 || q2.metric !== sq.metric || is.length !== 1 || q2.filters.length !== (sq.filters?.length ?? 0) + 1) return no("dropped_words", unread);
          sq = { ...q2, groupBy: [dim] };
          used = valued.r.definitions;
          said = `Counted: ${this.pluralOf(counting.base)} whose ${dimLabel(ont, is[0].dimension)} is "${top.verb}", per ${dimLabel(ont, dim)}.`;
        }
      }
      if (when) {
        const m = ont.metrics[sq.metric];
        const own = Object.keys(ont.dimensions).filter((id) => ont.dimensions[id].type === "date" && ont.dimensions[id].entity === m.base && verbDate(ont, id, top.verb));
        const theirs = chosen && m.time ? [m.time] : [];
        const dates = m.time && chosen && own.includes(m.time) ? [m.time] : [.../* @__PURE__ */ new Set([...own, ...theirs])];
        if (!dates.length) return no("no_time_dimension", `"${when.matched}" is not read: no date column records when it was ${top.verb}`);
        const date = dates.length === 1 ? dates[0] : dates.find((d) => d === ownEntry(choices, when.matched));
        if (!date) return ask(when.matched, "dimension", `"${when.matched}" by which date?`, dates.map((d) => ({ id: d, label: `${dimLabel(ont, d)} (${d})` })), "ambiguous_dimension");
        sq = { ...sq, filters: [...sq.filters ?? [], { dimension: date, op: "gte", value: when.range.from }, { dimension: date, op: "lte", value: when.range.to }] };
        used = [...used, { id: date, kind: "dimension", definition: `${ont.dimensions[date].entity}.${ont.dimensions[date].column}` }];
        said = `${said} The period (${when.range.from} to ${when.range.to}) is read on ${dimLabel(ont, date)}.`;
      }
    }
    if (validateSemanticQuery(ont, sq).length) return void 0;
    try {
      if (validatePlan(ont, await compile(ont, sq, this.guarded, this.linker, [], this.zone)).length) return void 0;
    } catch (e) {
      if (e instanceof PlanRefusal) return void 0;
      throw e;
    }
    const definitions = [...used, { id: dim, kind: "dimension", definition: `${ont.dimensions[dim].entity}.${ont.dimensions[dim].column}` }];
    const reading = got.r;
    return { dead: false, make: () => this.finish(question, sq, { ...reading, definitions, query: sq }, cx, said, void 0, { dim, asked: top.mention }) };
  }
  async notSince(question, ask, choices, cx) {
    const ont = this.ontology;
    const mention = `not ${ask.verb}`;
    const rest = Object.fromEntries(Object.entries(choices).filter(([k]) => k !== mention));
    const got = await this.counted(ask.rest, rest);
    if (!got.r || got.r.query.time) return void 0;
    const base = ont.metrics[got.r.query.metric].base;
    const dims = ask.dims.filter((d) => ont.dimensions[d].entity === base);
    if (!dims.length) return void 0;
    const dim = dims.length === 1 ? dims[0] : dims.find((d) => d === ownEntry(choices, mention));
    if (!dim) return this.askBack(question, cx, mention, "dimension", `"${mention}" by which date?`, dims.map((d) => ({ id: d, label: `${dimLabel(ont, d)} (${d})` })), "ambiguous_dimension");
    const read = parseTime(preprocess(ask.period), ont.time, this.wall());
    if (!read || read.matched.length < 6) return void 0;
    const from = read.range.from;
    const label = dimLabel(ont, dim);
    const filters = got.r.query.filters ?? [];
    const column = ont.dimensions[dim];
    const before = { dimension: dim, op: "lt", value: from };
    const later = read.range.kind.startsWith("rolling_") ? { dimension: dim, op: "gt", value: read.range.to } : void 0;
    let n;
    let after = 0;
    let unread = 0;
    try {
      const count = async (more) => (await execute(ont, await compile(ont, { ...got.r.query, filters: [...filters, more] }, this.guarded, this.linker, [], this.zone), this.guarded, this.linker)).groups[0]?.value ?? 0;
      n = await count({ dimension: dim, op: "empty", value: null });
      if (later) after = await count(later);
      unread = Math.max(0, await count({ dimension: dim, op: "present", value: null }) - await count({ dimension: "", op: "any", value: [before, { dimension: dim, op: "gte", value: from }] }));
    } catch (e) {
      if (e instanceof PlanRefusal) return void 0;
      throw e;
    }
    const unreadable = (choices_) => unread ? ` ${unread} ${unread === 1 ? "row holds" : "rows hold"} a ${label} that cannot be read as a date: ${unread === 1 ? "it is" : "they are"} ${choices_}.` : "";
    const about = `no ${label}`;
    const empties = ask.empties ?? (ownEntry(choices, about) === "counted" ? "counted" : ownEntry(choices, about) === "left_out" ? "left_out" : void 0);
    if (n && !empties) {
      const stem_ = question.replace(/[\s?.!]+$/u, "");
      const offered = await Promise.all([["counted", `count them as not ${ask.verb}`, "counting"], ["left_out", `leave them out: only a ${label} before ${from} counts`, "leaving out"]].map(async ([id, text, word2]) => {
        const next = `${stem_} ${word2} those with no ${label}`;
        const back = parseNotSince(next, ont);
        const works = back?.empties === id && back.dims.includes(dim) && back.rest === ask.rest && (await this.wouldRun(next)).query === void 0;
        return { id, label: text, ...works ? { ask: next } : {} };
      }));
      return this.askBack(question, cx, about, "value", `${n} ${n === 1 ? "row" : "rows"} counted here ${n === 1 ? "has" : "have"} no ${label}. Is a row with no ${label} "not ${ask.verb}"?${unreadable("not counted in either choice")}`, offered, "ambiguous_value");
    }
    const counted = empties === "counted" && n > 0;
    const members = [before, ...after ? [later] : [], ...counted ? [{ dimension: dim, op: "empty", value: null }] : []];
    const sq = { ...got.r.query, filters: [...filters, members.length > 1 ? { dimension: "", op: "any", value: members } : before] };
    if (validateSemanticQuery(ont, sq).length) return void 0;
    const tail = `${after ? ` ${after} ${after === 1 ? "row has" : "rows have"} a ${label} after today: that is not in the period, so ${after === 1 ? "it is" : "they are"} counted.` : ""}${unreadable("not counted")}`;
    let said = !n ? `No row counted here is without a ${label}.` : counted ? `${n} of them ${n === 1 ? "has" : "have"} no ${label}: counted as not ${ask.verb}, as you chose.` : `${n} ${n === 1 ? "row has" : "rows have"} no ${label}: left out, as you chose.`;
    said += tail;
    const interpretation = [...got.r.interpretation, `"${ask.said}" -> no ${dim} ${later ? `from ${from} to ${read.range.to}` : `on or after ${from}`}: the date is before ${from}${after ? `, after ${read.range.to}` : ""}${counted ? ", or there is none" : ""}`, `conditions on a date column compare calendar days in time zone ${this.zone}`];
    const definitions = [...got.r.definitions, { id: dim, kind: "dimension", definition: `${column.entity}.${column.column}` }];
    return this.finish(question, sq, { ...got.r, interpretation, definitions }, cx, said);
  }
  /** "need review": never a figure without a choice. Offered = the readings that honour every word of the question */
  async needs(question, need, choices, cx) {
    const ont = this.ontology;
    const noun = this.pluralOf(need.entity);
    const got = await this.counted(`how many ${noun}`, {});
    if (!got.r || ont.metrics[got.r.query.metric].base !== need.entity) return void 0;
    const word2 = stem(need.word);
    const range = need.period ? parseTime(need.period, ont.time, this.wall())?.range : void 0;
    if (need.period && !range) return void 0;
    const dates = range ? dateColumnsWith(ont, need.entity, need.word) : [];
    const values = Object.entries(ont.dimensions).filter(([id, d]) => d.entity === need.entity && d.type !== "date" && this.linker.has(id)).flatMap(([id]) => this.linker.lookup(id, need.word).map((cl) => ({ dim: id, label: cl.label })));
    const metrics = Object.entries(ont.metrics).filter(([, m]) => m.base === need.entity && m.agg === "count" && m.where?.length && m.synonyms.some((x) => {
      const t = tokenize(x.toLowerCase());
      return t.map(stem).includes(word2) && !t.some((w) => NEGATORS.has(w));
    })).map(([id]) => id);
    const others = [...values.map((v) => `the ${dimLabel(ont, v.dim)} "${v.label}"`), ...metrics.map((id) => `the definition "${ont.metrics[id].label ?? humanize(id)}"`)];
    const readings = range ? dates.map((d) => ({ id: `period:${d}`, label: `${dimLabel(ont, d)} in ${range.from} to ${range.to}`, filters: [{ dimension: d, op: "gte", value: range.from }, { dimension: d, op: "lte", value: range.to }] })) : [...values.map((v) => ({ id: `${v.dim}=${v.label}`, label: `the ${dimLabel(ont, v.dim)} "${v.label}"`, filters: [{ dimension: v.dim, op: "eq", value: v.label }] })), ...metrics.map((id) => ({ id: `metric:${id}`, label: `the definition "${ont.metrics[id].label ?? humanize(id)}"`, filters: [], metric: id }))];
    if (!readings.length) return void 0;
    const chosen = readings.find((x) => x.id === ownEntry(choices, need.word));
    if (!chosen) return this.askBack(question, cx, need.word, "value", `"${need.phrase}" is not a definition here. Which do you mean?${range && others.length ? ` ("${need.word}" is also ${others.join(" and ")}, which has no date for "${need.period}".)` : ""}`, readings.map(({ id, label }) => ({ id, label })), "ambiguous_value");
    const sq = chosen.metric ? { metric: chosen.metric } : { ...got.r.query, filters: [...got.r.query.filters ?? [], ...chosen.filters] };
    if (validateSemanticQuery(ont, sq).length) return void 0;
    const dims = chosen.filters.slice(0, 1).map((f) => ({ id: f.dimension, kind: "dimension", definition: `${ont.dimensions[f.dimension].entity}.${ont.dimensions[f.dimension].column}` }));
    const definitions = chosen.metric ? [{ id: chosen.metric, kind: "metric", definition: metricText(ont, chosen.metric) }] : [...got.r.definitions, ...dims];
    const interpretation = [`"${need.phrase}${need.period ? ` ${need.period}` : ""}" -> ${chosen.label} (your choice)`];
    const said = range ? `An earlier date (overdue) and no date are not counted.` : "";
    return this.finish(question, sq, { ...got.r, interpretation, definitions, query: sq }, cx, said);
  }
  /** one record's cell: a record is named by its own identifier in its own table, and by nothing else */
  async oneCell(question, ask, choices, cx) {
    const ont = this.ontology;
    const linked = Object.entries(ont.dimensions).filter(([id, d]) => d.type === "string" && this.linker.has(id)).map(([id]) => id);
    const noun = (e) => nounsOf(ont, e)[0];
    const fold = (x) => String(x).trim().toLowerCase();
    const own = [];
    const twice = [];
    const identifiers = [];
    try {
      for (const d of Object.keys(ont.dimensions).filter((id) => ont.dimensions[id].values?.sample !== false)) {
        const x = ont.dimensions[d];
        const kind = identifierKind(ont, d);
        if (!kind || ask.entities && !ask.entities.includes(x.entity)) continue;
        const table2 = ont.entities[x.entity].table;
        const cap2 = maxRows(ont);
        const stored = (await this.guarded.sampling(() => this.guarded.fetch(table2, { columns: [x.column], limit: cap2 + 1 }))).map((r) => cell(r, x.column)).filter((v) => v !== null && v !== void 0 && fold(v) !== "").map(String);
        if (stored.length > cap2) return this.refuse(question, cx, "row_cap", `${table2} has more than ${cap2} rows: "${ask.code}" cannot be shown to name one record`);
        let raws2 = stored.filter((v) => fold(v) === fold(ask.code));
        if (!raws2.length) {
          raws2 = stored.filter((v) => codeKey(v) === codeKey(ask.code));
          if (new Set(raws2.map(fold)).size > 1) return this.refuse(question, cx, "ambiguous_value", `"${ask.code}" is not stored as written, and ${[...new Set(raws2)].slice(0, 4).map((v) => `"${v}"`).join(", ")} differ from it only in their separators`);
        }
        const unique = new Set(stored.map(fold)).size === stored.length;
        if (kind === "unique" && !unique) {
          if (raws2.length) twice.push({ e: x.entity, d, n: raws2.length });
          continue;
        }
        identifiers.push(d);
        if (raws2.length) own.push({ e: x.entity, d, raws: [...new Set(raws2)] });
      }
    } catch (e) {
      return this.record(question, { ...empty(), question, status: "refused", reason: "source_error", summary: `The data source failed: ${e.message}` }, cx);
    }
    if (!own.length) {
      const there = (ask.entities ?? []).map(noun).join(" or ");
      if (twice.length) return this.refuse(question, cx, "ambiguous_value", `"${ask.code}" stands in ${twice.map((t) => t.d).join(", ")}, whose values are not unique: it names no one record`);
      const elsewhere = linked.filter((d) => !identifiers.includes(d) && (!ask.entities || ask.entities.includes(ont.dimensions[d].entity)) && this.linker.lookupCode(d, ask.code).length);
      const codeLike = identifiers.filter((d) => this.linker.clusters(d).some((c) => [...c.raws].some((r) => findCodes(r.toLowerCase()).length)));
      const labels = [...new Set((codeLike.length ? codeLike : identifiers).map((d) => dimLabel(ont, d)))].join(" or ");
      const only = elsewhere.length ? ` (it stands in ${elsewhere.join(", ")}, which does not name a record)` : "";
      if (ask.entities) return this.refuse(question, cx, "unknown_value", identifiers.length ? `no ${there} record has the ${labels} "${ask.code}"${only}` : `no column is declared as the identifier of a ${there}, so "${ask.code}" cannot name one${only}: add a unique column named code, id or number`);
      if (elsewhere.length) return this.refuse(question, cx, "unknown_value", `"${ask.code}" is not the identifier of any record${only}`);
      return codeLike.length ? this.refuse(question, cx, "unknown_value", `no record with the ${labels} "${ask.code}"`) : void 0;
    }
    const entities = [...new Set(own.map((h) => h.e))];
    const other = ask.entities ? void 0 : twice.find((t) => !entities.includes(t.e));
    if (other) return this.refuse(question, cx, "ambiguous_value", `"${ask.code}" is the identifier of ${entities.map((e) => `a ${noun(e)}`).join(" and of ")}, and it also stands in ${other.d}, whose values are not unique: name the table before the code ("${noun(entities[0])} ${ask.code}")`);
    const readingsOf = (e) => {
      if (ask.kind === "column") return ask.dims.filter((d) => ont.dimensions[d].entity === e).map((d) => ({ id: d, label: `${dimLabel(ont, d)} (${d})`, entity: e, dim: d }));
      const columns2 = linked.filter((d) => ont.dimensions[d].entity === e);
      const stored = (d, words2) => {
        const whole = this.linker.lookup(d, words2).map((cl2) => ({ id: `${d}=${cl2.label}`, label: `the ${dimLabel(ont, d)} "${cl2.label}"`, entity: e, dim: d, value: cl2.label }));
        if (whole.length) return whole;
        const head = onlyReading(this.linker, d, words2);
        const cl = head === void 0 ? void 0 : this.linker.lookup(d, head)[0];
        return cl ? [{ id: `${d}=${cl.label}`, label: `the ${dimLabel(ont, d)} "${cl.label}"`, entity: e, dim: d, value: cl.label, head: true }] : [];
      };
      if (ask.said === "value") return ask.dims.filter((d) => columns2.includes(d)).flatMap((d) => stored(d, ask.words));
      if (ask.said === "other") return columns2.flatMap((d) => stored(d, ask.words).map((x) => ({ ...x, id: `not:${x.id}`, label: `other than ${x.label}`, not: true })));
      const names = new Set([ask.words, ...nounsOf(ont, e).map((n) => `${ask.words} ${n}`)].map((x) => tokenize(x).map(stem).join(" ")));
      const metrics = Object.entries(ont.metrics).filter(([, m]) => m.base === e && m.agg === "count" && m.where?.length && m.synonyms.some((x) => names.has(tokenize(x.toLowerCase()).map(stem).join(" ")))).map(([id]) => ({ id: `metric:${id}`, label: `the definition "${ont.metrics[id].label ?? humanize(id)}"`, entity: e, metric: id }));
      const values2 = columns2.flatMap((d) => stored(d, ask.words));
      const without2 = ownEntry(PREFIXED, tokenize(ask.words).join(" ")) ?? tokenize(ask.words).filter((w) => !NEGATORS.has(w)).join(" ");
      if (metrics.length || !values2.length || !without2 || without2 === tokenize(ask.words).join(" ")) return [...metrics, ...values2];
      const negated = columns2.flatMap((d) => stored(d, without2).map((x) => ({ ...x, id: `not:${x.id}`, label: `other than ${x.label}`, not: true })));
      return [...values2.map((x) => ({ ...x, must: true })), ...negated.map((x) => ({ ...x, must: true }))];
    };
    const missing = (e) => ask.kind === "is" ? this.refuse(question, cx, "dimension_unknown", `no definition says what "${ask.words}" means for a ${noun(e)}: add a count with the synonym "${ask.words} ${this.pluralOf(e)}" whose conditions say which records are`) : this.refuse(question, cx, "dimension_unknown", ask.dims.length ? `"${ask.words}" is a column of another table than the ${noun(e)} "${ask.code}"` : `${ask.lacking}: add such a column to the definitions of the ${noun(e)}`);
    let entity = entities[0];
    if (entities.length > 1) {
      const able = entities.filter((e) => readingsOf(e).length);
      const chosen = able.find((e) => e === ownEntry(choices, ask.code));
      if (!able.length) return missing(entity);
      if (!chosen) return this.askBack(question, cx, ask.code, "value", `"${ask.code}" is the identifier of ${entities.map((e) => `a ${noun(e)}`).join(" and of ")}.${able.length < entities.length ? ` Only the ${able.map(noun).join(" and the ")} can answer "${ask.words}".` : ""} Which do you mean?`, able.map((e) => ({ id: e, label: `the ${noun(e)} ${ask.code}` })), "ambiguous_value");
      entity = chosen;
    }
    const readings = readingsOf(entity);
    if (!readings.length) return missing(entity);
    const reading = readings.length === 1 && !readings[0].must ? readings[0] : readings.find((x) => x.id === ownEntry(choices, ask.words));
    if (!reading && readings.some((x) => x.must)) {
      const named = `${noun(entity)} ${ask.code}`;
      const offered = readings.map((x) => {
        const value = String(x.value).trim();
        const next = x.not ? `is ${named} other than "${value}"` : `is the ${dimLabel(ont, x.dim)} of ${named} the stored value "${value}"`;
        const back = parseCell(next, ont);
        const works = !!back?.said && !value.includes('"') && (x.not || back.dims.includes(x.dim));
        return { id: x.id, label: `${x.not ? `other than ${dimLabel(ont, x.dim)} "${value}"` : `the stored value "${value}" of ${dimLabel(ont, x.dim)}`}${works ? `; ask: ${next}` : ""}`, ...works ? { ask: next } : {} };
      });
      return this.askBack(question, cx, ask.words, "value", `"${ask.words}" can be read in more than one way here. Which do you mean?`, offered, "ambiguous_value");
    }
    if (!reading) return this.askBack(question, cx, ask.words, "dimension", `"${ask.words}" can mean more than one thing. Which one?`, readings.map(({ id, label }) => ({ id, label })), "ambiguous_dimension");
    const keys = own.filter((h) => h.e === reading.entity);
    if (keys.length > 1) return this.refuse(question, cx, "ambiguous_value", `"${ask.code}" stands in more than one identifier column of ${noun(reading.entity)} (${keys.map((h) => h.d).join(", ")})`);
    const key2 = keys[0].d;
    const keyColumn = ont.dimensions[key2].column;
    const table = ont.entities[reading.entity].table;
    const raws = keys[0].raws;
    const cluster = this.linker.lookupCode(key2, ask.code).find((c) => c.raws.has(raws[0]));
    const shown = reading.dim ? [reading.dim] : [...new Set((ont.metrics[reading.metric].where ?? []).map((w) => w.dimension))].filter((d) => ont.dimensions[d].entity === reading.entity && d !== key2);
    const columns = [.../* @__PURE__ */ new Set([keyColumn, ...shown.map((d) => ont.dimensions[d].column)])];
    const excluded = columns.find((c) => isExcluded(ont, table, c));
    if (excluded) return this.record(question, { ...empty(), question, status: "refused", reason: "excluded_column", missing: [`${table}.${excluded}`], summary: `Refused: ${table}.${excluded} is excluded by governance. No figure is given.` }, cx);
    const where = [{ col: keyColumn, op: "in", value: raws }];
    const cap = 50;
    let rows;
    let yes;
    try {
      rows = await this.guarded.fetch(table, { columns, where, limit: cap });
      if (reading.metric) {
        const also = [...cluster?.raws ?? []].filter((v) => !raws.some((r) => fold(r) === fold(v)));
        if (this.linker.has(key2) && (!cluster || also.length)) return this.refuse(question, cx, "ambiguous_value", `"${ask.code}" cannot be told from ${also.length ? `"${also[0]}"` : "other values"} in a count`);
        const res = await execute(ont, await compile(ont, { metric: reading.metric, filters: [{ dimension: key2, op: "eq", value: cluster?.label ?? raws[0] }] }, this.guarded, this.linker, [], this.zone), this.guarded, this.linker);
        const n = res.groups[0]?.value ?? 0;
        yes = n > 0;
        if (n > 0 && n < rows.length) return this.refuse(question, cx, "ambiguous_value", `${rows.length} records carry "${ask.code}", and only ${n} of them ${n === 1 ? "is" : "are"} "${ask.words}"`);
      }
    } catch (e) {
      if (e instanceof PlanRefusal) return this.refuse(question, cx, e.reason, e.message);
      return this.record(question, { ...empty(), question, status: "refused", reason: "source_error", summary: `The data source failed: ${e.message}` }, cx);
    }
    if (!rows.length) return this.refuse(question, cx, "unknown_value", `no ${noun(reading.entity)} record has the ${dimLabel(ont, key2)} "${ask.code}"`);
    const cellOf = (row2, d) => {
      const x = ont.dimensions[d];
      const v = cell(row2, x.column);
      if (v === null || v === void 0 || v === "") return null;
      return x.type === "date" ? storedDay(v, this.zone, x.format === "epoch_ms") ?? v : v;
    };
    const said = (row2) => JSON.stringify(shown.map((d) => cellOf(row2, d)));
    if (new Set(rows.map(said)).size > 1) return this.refuse(question, cx, "ambiguous_value", `${rows.length >= cap ? `at least ${cap}` : rows.length} records carry "${ask.code}", and they differ in ${shown.map((d) => dimLabel(ont, d)).join(", ")}`);
    if (reading.value !== void 0) {
      const held = String(cell(rows[0], ont.dimensions[reading.dim].column) ?? "");
      const groups = this.linker.lookup(reading.dim, held);
      const exact = groups.filter((cl) => cl.raws.has(held));
      const is = (exact.length ? exact : groups).some((cl) => cl.label === reading.value);
      yes = reading.not ? !is : is;
    }
    const record = String(cell(rows[0], keyColumn));
    const first = rows[0];
    const verdict = yes === void 0 ? void 0 : yes ? "yes" : "no";
    const row = { [key2]: record, ...Object.fromEntries(shown.map((d) => [d, cellOf(first, d)])), ...verdict ? { [ask.words]: verdict } : {} };
    const sql = renderSelect(table, columns, where, cap);
    const values = shown.map((d) => `${dimLabel(ont, d)} = ${cellOf(first, d) === null ? "not recorded" : String(cellOf(first, d))}`).join(", ");
    const what = `${noun(reading.entity)} ${record}`;
    const asRead = reading.head ? ` "${ask.words}" read as the stored value "${reading.value}".` : "";
    const summary = `${verdict ? reading.not ? `${what} is ${verdict === "yes" ? "other than" : "not other than"} "${reading.value}" (${values}).` : `${what} is ${verdict === "yes" ? "" : "not "}"${ask.said ? reading.value : ask.words}" (${reading.label}${values ? `; ${values}` : ""}).` : `${what}: ${values}.`}${asRead}`;
    const definitions = [...[.../* @__PURE__ */ new Set([key2, ...shown])].map((id) => ({ id, kind: "dimension", definition: `${ont.dimensions[id].entity}.${ont.dimensions[id].column}` })), ...reading.metric ? [{ id: reading.metric, kind: "metric", definition: metricText(ont, reading.metric) }] : []];
    const a = {
      ...empty(),
      question,
      status: "ok",
      columns: Object.keys(row).map((name) => ({ name })),
      rows: [row],
      explain: [`1. [pushed down] ${sql}`],
      definitionsUsed: definitions,
      summary,
      record: { entity: reading.entity, table, identifier: key2, column: keyColumn, value: record },
      interpretation: [`"${ask.words}" -> ${reading.label} of the ${noun(reading.entity)} whose ${dimLabel(ont, key2)} (${table}.${keyColumn}) is ${record}`],
      ...rows.length > 1 ? { warnings: [`${rows.length >= cap ? `At least ${cap}` : rows.length} records carry this ${dimLabel(ont, key2)}; they hold the same.`] } : {}
    };
    const sources = { tables: [table], columns: columns.map((c) => `${table}.${c}`).sort(), joins: [], definitions: [{ kind: "entity", id: reading.entity, trust: trustOf(ont, "entity", reading.entity, this.fallbackTrust) }, ...definitions.map((d) => ({ kind: d.kind, id: d.id, trust: trustOf(ont, d.kind, d.id, this.fallbackTrust) }))], ontologyRevision: this.revision, ontologyHash: this.hash };
    return this.record(question, a, { ...cx, sources });
  }
  async finish(question, sq, r, cx = {}, said = "", order, top) {
    const ont = this.ontology;
    const m = ont.metrics[sq.metric];
    const base = { ...empty(), status: "ok", ...question ? { question } : {}, interpretation: r.interpretation, definitionsUsed: [...r.definitions], semanticQuery: sq, summary: "" };
    try {
      const other = question ? await this.otherRecord(question, sq) : void 0;
      if (other) {
        const refused = { ...empty(), question, status: "unanswerable", reason: "unknown_value", missing: [other.why], summary: `Cannot answer: ${other.why}. No figure is given.`, interpretation: r.interpretation, ...other.try ? { try: [{ question: other.try, leftOut: [], differentQuestion: true }] } : {} };
        this.noRewording.add(refused);
        return this.record(question, refused, cx);
      }
      const plan = await compile(ont, sq, this.guarded, this.linker, [], this.zone, order?.dim);
      base.explain = plan.explain;
      if (order) base.semanticQuery = { ...sq, groupBy: sq.groupBy.filter((g) => g !== order.dim) };
      const unrevJoins = [];
      for (const s of allSteps(plan)) if (s.kind === "join" && !base.definitionsUsed.some((d) => d.kind === "join" && d.id === s.join)) {
        const j = ont.joins[s.join];
        const keys = j.on.map((x) => `${x.left}=${x.right}`).join(",");
        base.definitionsUsed.push({ id: s.join, kind: "join", definition: `${j.from} -> ${j.to} on ${keys}${j.asof ? ` as-of ${j.asof.right}` : ""}${j.unreviewed ? " (PROPOSED by the draft, UNREVIEWED)" : ""}` });
        if (j.unreviewed) unrevJoins.push(`${j.from} -> ${j.to} on ${keys}`);
      }
      const bad = validatePlan(ont, plan);
      if (bad.length) return this.record(question, { ...base, status: "refused", reason: "plan_rejected", summary: `Plan rejected: ${bad.join("; ")}` }, cx);
      const res = await execute(ont, plan, this.guarded, this.linker);
      base.warnings = [...res.warnings, ...this.linker.problems];
      base.warnings.push(...await this.guarded.sampling(() => this.unreadableDates(sq)));
      if (r.codes?.length && m.where?.length && !sq.groupBy?.length && m.agg === "count" && !res.groups[0]?.value) {
        const open = { ...ont, metrics: { ...ont.metrics, [sq.metric]: { ...m, where: [] } } };
        const found = await execute(open, await compile(open, sq, this.guarded, this.linker, [], this.zone), this.guarded, this.linker);
        if (found.groups[0]?.value) {
          const why = `${found.groups[0].value} row(s) match, but all are left out by the conditions of "${m.label ?? m.synonyms[0]}" (${metricText(ont, sq.metric)}); ask with a definition that includes them`;
          return this.record(question, { ...base, status: "unanswerable", reason: "outside_definition", missing: [why], summary: `Cannot answer: ${why}.` }, cx);
        }
      }
      if (unrevJoins.length) {
        base.unreviewedJoins = unrevJoins;
        base.warnings.unshift(`UNREVIEWED JOIN: this answer uses ${unrevJoins.length === 1 ? "a join" : "joins"} the draft proposed from a shared column and nobody has confirmed (${unrevJoins.join("; ")}). If the key repeats in the joined table the figure can count rows more than once. Check it in the draft and delete the "unreviewed": true line from the join once it is right.`);
      }
      const gdims = sq.groupBy ?? [];
      const unit = m.unit;
      let left = "";
      let groups = res.groups;
      const ord = sq.orderBy ?? (gdims.length ? "value_desc" : void 0);
      if (ord === "value_desc") groups = [...groups].sort((a, b) => (b.value ?? -Infinity) - (a.value ?? -Infinity));
      else if (ord === "value_asc") groups = [...groups].sort((a, b) => (a.value ?? Infinity) - (b.value ?? Infinity));
      else if (ord === "group") groups = [...groups].sort((a, b) => JSON.stringify(a.key).localeCompare(JSON.stringify(b.key)));
      if (sq.limit) groups = groups.slice(0, sq.limit);
      if (order) {
        const d = ont.dimensions[order.dim];
        const at = gdims.indexOf(order.dim);
        const label2 = dimLabel(ont, order.dim);
        const rank = (v) => v === null || v === void 0 || v === "" ? NaN : d.type === "date" && d.format !== "epoch_ms" ? toMs(v) : Number(v);
        const ranked = groups.map((g) => ({ g, k: rank(g.key[at]) })).filter((x) => Number.isFinite(x.k)).sort((a, b) => (order.direction === "asc" ? a.k - b.k : b.k - a.k) || JSON.stringify(a.g.key).localeCompare(JSON.stringify(b.g.key)));
        const unranked = groups.reduce((n2, g) => n2 + (Number.isFinite(rank(g.key[at])) ? 0 : g.n), 0);
        base.ordering = { by: order.dim, rowsWithoutValue: unranked, rowsTotal: groups.reduce((n2, g) => n2 + g.n, 0) };
        if (unranked) base.warnings.push(`${unranked} row(s) have no ${d.type === "date" ? "readable " : ""}${label2} and are not ordered.`);
        if (!ranked.length) {
          const why = `no row counted here has a value in "${label2}" to order by`;
          return this.record(question, { ...base, status: "unanswerable", reason: "no_value_to_order", missing: [why], summary: `Cannot answer: ${why}. No figure is given.`, words: { unknown: [], unsupported: order.mention.split(" ").slice(0, 1), ambiguous: [] } }, cx);
        }
        const n = order.n ?? 1;
        const last = ranked[Math.min(n, ranked.length) - 1].k;
        const kept = ranked.filter((x, i) => i < n || x.k === last);
        const most = Math.max(n, 25);
        if (kept.length > n) base.warnings.push(`${kept.length} rows are listed, not ${n}: rows with the same ${label2} share the last place.${kept.length > most ? ` Only the first ${most} are shown.` : ""}`);
        groups = kept.slice(0, most).map((x) => x.g);
        if (unranked) left = ` ${unranked} row(s) have no ${label2} and are not ordered.`;
      }
      let first = "";
      if (top) {
        const label2 = dimLabel(ont, top.dim);
        const blank2 = (v) => v === null || v === void 0 || v === "";
        const named = groups.filter((g) => !blank2(g.key[0]));
        const none = groups.filter((g) => blank2(g.key[0])).reduce((n, g) => n + (g.value ?? 0), 0);
        if (!named.length) {
          const why = `nothing counted here has a value in "${label2}"`;
          return this.record(question, { ...base, status: "unanswerable", reason: "unknown_value", missing: [why], summary: `Cannot answer: ${why}. No figure is given.` }, cx);
        }
        const most = Math.max(...named.map((g) => g.value ?? 0));
        const kept = named.filter((g) => g.value === most);
        const of = named.length;
        if (none) base.warnings.push(`${none} counted have no ${label2} and are not among those compared.`);
        if (kept.length > 25) base.warnings.push(`${kept.length} share the top place; only the first 25 are listed.`);
        groups = kept.slice(0, 25);
        first = `${groups.map((g) => String(g.key[0])).join(" and ")}${kept.length > 25 ? ` (and ${kept.length - 25} more)` : ""}: ${formatValue(most, unit)}${kept.length > 1 ? " each" : ""}, the most of ${of} ${label2}${of === 1 ? "" : " values"}${kept.length > 1 ? ` (a tie of ${kept.length})` : ""}.${none ? ` ${none} counted have no ${label2}.` : ""}`;
        base.interpretation = [...base.interpretation, `"${top.asked}" -> grouped by ${top.dim}, and only the highest is kept (every one of them where several share it)`];
      }
      const listed = !!order && groups.every((g) => g.value === 1);
      base.columns = [...gdims.map((d) => ({ name: d, ...ont.dimensions[d].unit ? { unit: ont.dimensions[d].unit } : {} })), ...listed ? [] : [{ name: sq.metric, ...unit ? { unit } : {} }]];
      for (const c of base.columns) if (c.unit) base.units[c.name] = c.unit;
      base.rows = groups.map((g) => {
        const o = {};
        gdims.forEach((d, i) => {
          o[d] = g.key[i];
        });
        if (!listed) o[sq.metric] = g.value;
        return o;
      });
      if (sq.time) base.interpretedTime = { from: sq.time.from, to: sq.time.to, kind: sq.time.kind, label: sq.time.label, ...sq.time.zone ? { zone: sq.time.zone } : {} };
      const withEmpty = (f) => f.op === "neq" && !(sq.filters ?? []).some((x) => x.op === "present" && x.dimension === f.dimension) ? " (rows with no value included)" : "";
      const sayFilter = (f) => {
        if (f.op === "any") return `(${f.value.map(sayFilter).join(" or ")})`;
        if (f.op === "linked" || f.op === "unlinked") {
          const to = ont.joins[f.join].to;
          return f.op === "linked" ? `it has a ${to}` : `it has no ${to}`;
        }
        return f.op === "empty" ? `${f.dimension} is empty` : f.op === "present" ? `${f.dimension} is not empty` : `${f.dimension} ${{ eq: "=", in: "in", gt: ">", gte: ">=", lt: "<", lte: "<=", neq: "!=" }[f.op]} ${JSON.stringify(f.value)}${withEmpty(f)}`;
      };
      const having = sq.exists ? [`at least one ${ont.metrics[sq.exists.metric].base} matches: ${[...(sq.exists.filters ?? []).map(sayFilter), metricText(ont, sq.exists.metric)].join(", ")}`] : [];
      const label = m.label ?? sq.metric.replace(/_/g, " ");
      const flt = [...(sq.filters ?? []).map(sayFilter), ...having].join(", ");
      const scope = `${flt ? ` where ${flt}` : ""}${sq.time ? ` during ${sq.time.from}..${sq.time.to} (${periodWords(sq.time.kind ?? "explicit")})` : ""}`;
      base.summary = top ? `${label}${scope}, by ${dimLabel(ont, top.dim)}: ${first}` : order ? `${label}${scope}, ${order.mention} by ${dimLabel(ont, order.dim)}: ${base.rows.slice(0, 5).map((row) => gdims.map((d) => String(row[d] ?? "")).join(" / ")).join("; ")}${base.rows.length > 5 ? ` (and ${base.rows.length - 5} more)` : ""}.${left}` : gdims.length ? `${label}${scope}, by ${gdims.join(", ")}: ${base.rows.length} group(s)${base.rows[0] ? `; highest ${gdims.map((d) => String(base.rows[0][d])).join(" / ")} = ${formatValue(groups[0].value, unit)}` : ""}.` : `${label}${scope} = ${formatValue(groups[0]?.value ?? null, unit)} (from ${res.rowsJoined} row(s)).`;
      if (said) base.summary += ` ${said}`;
      if (r.reads?.length) base.summary += ` ${[...new Set(r.reads)].join(" ")}`;
      if (r.ignored.length) {
        base.partial = true;
        base.ignored = [...r.ignored];
        base.warnings = [`PARTIAL: these words of the question were not used by any definition: ${r.ignored.join(", ")}. The figure answers the question without them; rephrase, or check the interpretation.`, ...base.warnings];
      }
      return this.record(question, base, { ...cx, sources: sourcesOfPlan(ont, plan, sq, this.fallbackTrust) });
    } catch (e) {
      if (e instanceof PlanRefusal) return this.record(question, { ...base, status: e.status, reason: e.reason, missing: e.missing, summary: e.status === "unanswerable" ? `Cannot answer: missing ${e.missing.join(", ")}. ${e.message}` : `Refused: ${e.message}` }, cx);
      return this.record(question, { ...base, status: "refused", reason: "source_error", summary: `The data source failed: ${e.message}` }, cx);
    }
  }
  /** what this ontology offers, and which metrics are answerable on THIS source */
  async describe() {
    const ont = this.ontology;
    const metrics = [];
    for (const [id, m] of Object.entries(ont.metrics)) {
      let answerable = true;
      let missing = [];
      try {
        await compile(ont, { metric: id }, this.guarded, this.linker);
      } catch (e) {
        if (e instanceof PlanRefusal && e.status === "unanswerable") {
          answerable = false;
          missing = e.missing;
        } else if (!(e instanceof PlanRefusal)) {
          answerable = false;
          missing = [e.message];
        }
      }
      metrics.push({ id, definition: metricText(ont, id), synonyms: m.synonyms, unit: m.unit ?? null, timeDimension: m.time ?? null, trust: trustOf(ont, "metric", id, this.fallbackTrust), ...m.certifiedBy ? { certifiedBy: m.certifiedBy } : {}, ...m.certifiedAt ? { certifiedAt: m.certifiedAt } : {}, answerable, ...missing.length ? { missing } : {} });
    }
    return {
      name: ont.name,
      description: ont.description ?? null,
      source: this.o.source.kind,
      ontologyRevision: this.revision,
      ontologyHash: this.hash,
      ...this.o.unreviewed || this.o.notices?.length ? { ...this.o.unreviewed ? { sourceName: this.o.unreviewed.source, unreviewed: true } : {}, warnings: [...this.o.unreviewed ? [unreviewedWarning(this.o.unreviewed.source)] : [], ...this.o.notices ?? []] } : {},
      entities: Object.entries(ont.entities).map(([id, e]) => ({ id, table: e.table, primaryKey: e.primaryKey, description: e.description ?? null, trust: trustOf(ont, "entity", id, this.fallbackTrust) })),
      dimensions: Object.entries(ont.dimensions).map(([id, d]) => ({ id, type: d.type, unit: d.unit ?? null, synonyms: d.synonyms ?? [], values: d.values ? Object.keys(d.values.canonical ?? {}) : void 0, trust: trustOf(ont, "dimension", id, this.fallbackTrust) })),
      joins: Object.entries(ont.joins ?? {}).map(([id, j]) => ({ id, from: j.from, to: j.to, trust: trustOf(ont, "join", id, this.fallbackTrust) })),
      metrics,
      time: ont.time ?? {},
      governance: { excludedTables: ont.governance?.excludeTables ?? [], excludedColumns: ont.governance?.excludeColumns ?? [], maxRows: ont.governance?.maxRows ?? null, timeoutMs: ont.governance?.timeoutMs ?? null }
    };
  }
};

// src/multi.ts
var MultiSource = class {
  constructor(parts) {
    this.parts = parts;
  }
  kind = "multi";
  owner = /* @__PURE__ */ new Map();
  loaded;
  load() {
    this.loaded ??= (async () => {
      for (const [i, p] of this.parts.entries()) for (const t of await p.tables()) {
        const prev = this.owner.get(t);
        if (prev) throw new Error(`table "${t}" is provided by more than one source part (part ${this.parts.indexOf(prev)} and part ${i}); table names must be unique across a multi source`);
        this.owner.set(t, p);
      }
    })();
    return this.loaded;
  }
  async tables() {
    await this.load();
    return [...this.owner.keys()];
  }
  async of(table) {
    await this.load();
    const p = this.owner.get(table);
    if (!p) throw new Error(`no such table: ${table}`);
    return p;
  }
  async count(table) {
    return (await this.of(table)).count?.(table);
  }
  async columns(table) {
    return (await this.of(table)).columns(table);
  }
  async fetch(table, opts) {
    return (await this.of(table)).fetch(table, opts);
  }
  async distinct(table, column, limit) {
    return distinctOf(await this.of(table), table, column, limit);
  }
  async columnType(table, column) {
    return (await this.of(table)).columnType?.(table, column);
  }
};

// src/sqlite.ts
import fs3 from "node:fs";
import { pathToFileURL } from "node:url";
var SQLITE = "node:sqlite";
var SYM2 = { eq: "=", neq: "<>", gt: ">", gte: ">=", lt: "<", lte: "<=" };
var q = (s) => `\`${ident(s)}\``;
async function loadSqlite() {
  const emit = process.emitWarning;
  process.emitWarning = ((w, ...rest) => {
    if (/SQLite is an experimental feature/i.test(typeof w === "string" ? w : w?.message ?? "")) return;
    emit.call(process, w, ...rest);
  });
  try {
    const g = process.getBuiltinModule;
    const m = g?.call(process, SQLITE);
    if (m) return m;
    return await import(SQLITE);
  } finally {
    process.emitWarning = emit;
  }
}
async function sqliteAvailable() {
  try {
    await loadSqlite();
    return true;
  } catch {
    return false;
  }
}
var SQLITE_MAGIC = "SQLite format 3\0";
function readSqliteHeader(file) {
  let fd = -1;
  try {
    fd = fs3.openSync(file, "r");
    const size = fs3.fstatSync(fd).size;
    const b = Buffer.alloc(100);
    const n = fs3.readSync(fd, b, 0, 100, 0);
    if (n < 100 || b.subarray(0, 16).toString("latin1") !== SQLITE_MAGIC) return { isSqlite: false, wal: false, size };
    return { isSqlite: true, wal: b[18] === 2 && b[19] === 2, size };
  } catch {
    return { isSqlite: false, wal: false, size: 0 };
  } finally {
    if (fd >= 0) try {
      fs3.closeSync(fd);
    } catch {
    }
  }
}
var sizeOf = (f) => {
  try {
    return fs3.statSync(f).size;
  } catch {
    return -1;
  }
};
function planSqliteOpen(file) {
  const h = readSqliteHeader(file);
  if (!h.isSqlite || !h.wal) return { ok: true, immutable: false, wal: false };
  const walSize = sizeOf(`${file}-wal`);
  const shmSize = sizeOf(`${file}-shm`);
  if (walSize >= 0 && shmSize >= 0) return { ok: true, immutable: false, wal: true };
  if (shmSize < 0 && walSize <= 0) return { ok: true, immutable: true, wal: true };
  return { ok: false, reason: `${file} is in WAL mode and has a ${walSize >= 0 ? "write-ahead log (-wal) but no shared-memory file (-shm)" : "shared-memory file (-shm) but no write-ahead log (-wal)"} beside it, which means an application did not close it cleanly. Opening it would create files next to your database or miss recent writes, so it is refused. Close the application that uses it (or work on a copy), then try again.` };
}
var SqliteSource = class _SqliteSource {
  constructor(db) {
    this.db = db;
  }
  kind = "sqlite";
  /** open an existing database file read-only (the safe default; see planSqliteOpen — nothing is created next to it), or wrap an already-open DatabaseSync (tests build an in-memory one) */
  static async open(fileOrDb) {
    if (typeof fileOrDb !== "string") return new _SqliteSource(fileOrDb);
    const { DatabaseSync } = await loadSqlite();
    const plan = planSqliteOpen(fileOrDb);
    if (!plan.ok) throw new Error(plan.reason);
    const db = new DatabaseSync(plan.immutable ? `${pathToFileURL(fs3.realpathSync(fileOrDb)).href}?mode=ro&immutable=1` : fileOrDb, { readOnly: true });
    try {
      db.exec("PRAGMA query_only = 1");
    } catch (e) {
      db.close();
      throw e;
    }
    return new _SqliteSource(db);
  }
  async tables() {
    return this.db.prepare("SELECT name FROM sqlite_master WHERE type IN ('table','view') AND name NOT LIKE 'sqlite_%'").all().map((r) => r.name);
  }
  async count(table) {
    return Number(this.db.prepare(`SELECT COUNT(*) AS n FROM ${q(table)}`).all()[0].n);
  }
  async columns(table) {
    return this.db.prepare(`PRAGMA table_info(${q(table)})`).all().map((r) => r.name);
  }
  async distinct(table, column, limit) {
    const c = q(column);
    return this.db.prepare(`SELECT DISTINCT ${c} AS v FROM ${q(table)} ORDER BY ${c} LIMIT ${Math.max(1, Math.floor(limit))}`).all().map((r) => r.v);
  }
  async columnType(table, column) {
    return this.db.prepare(`PRAGMA table_info(${q(table)})`).all().find((r) => r.name === column)?.type || void 0;
  }
  async fetch(table, opts = {}) {
    const params = [];
    const conds = (opts.where ?? []).map((w) => {
      const c = q(w.col);
      if (w.op === "in") {
        const vs = w.value;
        if (!vs.length) return "0";
        params.push(...vs);
        return `${c} IN (${vs.map(() => "?").join(",")})`;
      }
      params.push(w.value);
      return `${c} ${SYM2[w.op]} ?`;
    });
    const cols = opts.columns?.length ? opts.columns.map(q).join(", ") : "*";
    const sql = `SELECT ${cols} FROM ${q(table)}${conds.length ? " WHERE " + conds.join(" AND ") : ""}${opts.limit !== void 0 ? ` LIMIT ${Math.max(0, Math.floor(opts.limit))}` : ""}`;
    return this.db.prepare(sql).all(...params);
  }
  close() {
    this.db.close();
  }
};

// src/stdb.ts
import fs4 from "node:fs";
import os from "node:os";
import path2 from "node:path";
var StdbError = class extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
    this.name = "StdbError";
  }
};
function readCliToken(file = path2.join(os.homedir(), ".config", "spacetime", "cli.toml")) {
  try {
    const m = /^\s*spacetimedb_token\s*=\s*["']([^"']+)["']/m.exec(fs4.readFileSync(file, "utf8"));
    return m?.[1];
  } catch {
    return void 0;
  }
}
function assertSelectOnly(sql) {
  const s = sql.trim().replace(/;\s*$/, "");
  if (!/^select\s/i.test(s)) throw new StdbError("refused", "only SELECT statements are allowed");
  const bare2 = s.replace(/'(?:[^']|'')*'|"(?:[^"]|"")*"/g, "''");
  if (bare2.includes(";")) throw new StdbError("refused", "multiple statements are not allowed");
  if (/\b(insert|update|delete|drop|alter|create|truncate|grant|revoke|call|exec|execute|replace|attach|pragma)\b/i.test(bare2)) throw new StdbError("refused", "write / DDL keywords are not allowed");
  return s;
}
var nameOf = (n) => typeof n === "string" ? n : Array.isArray(n) && n[0] === 0 && typeof n[1] === "string" ? n[1] : n && typeof n === "object" && "some" in n ? String(n.some) : void 0;
function decodeValue(v, t) {
  if (t?.Sum) {
    const names = t.Sum.variants.map((x) => nameOf(x.name));
    if (names.length === 2 && names.includes("some") && names.includes("none")) {
      if (Array.isArray(v) && typeof v[0] === "number") {
        const vr = t.Sum.variants[v[0]];
        if (nameOf(vr?.name) === "none") return null;
        return decodeValue(v[1], vr?.algebraic_type);
      }
      if (v && typeof v === "object" && "some" in v) return decodeValue(v.some, t.Sum.variants.find((x) => nameOf(x.name) === "some")?.algebraic_type);
      if (v && typeof v === "object" && "none" in v) return null;
    }
    return v;
  }
  if (t?.Product?.elements.length === 1 && nameOf(t.Product.elements[0].name) === "__timestamp_micros_since_unix_epoch__") {
    const micros = Array.isArray(v) ? v[0] : v;
    return typeof micros === "number" || typeof micros === "string" ? new Date(Number(micros) / 1e3).toISOString() : v;
  }
  if (!t && Array.isArray(v) && v.length === 2) {
    if (v[0] === 0) return v[1];
    if (v[0] === 1 && Array.isArray(v[1]) && v[1].length === 0) return null;
  }
  return v;
}
function decodeResult(json) {
  const stmt = Array.isArray(json) ? json[0] : json;
  const elements = stmt?.schema?.elements;
  const rawRows = stmt?.rows;
  if (!elements || !Array.isArray(rawRows)) throw new StdbError("decode", "unexpected response shape (no schema.elements / rows)");
  const columns = elements.map((e, i) => nameOf(e.name) ?? `col${i}`);
  return { columns, rows: rawRows.map((r) => {
    const o = {};
    columns.forEach((c, i) => {
      o[c] = decodeValue(r[i], elements[i].algebraic_type);
    });
    return o;
  }) };
}
var StdbHttpSource = class {
  constructor(o) {
    this.o = o;
    if (!/^[A-Za-z0-9_-]+$/.test(o.database)) throw new StdbError("refused", "unsafe database name");
  }
  kind = "stdb-http";
  statements = [];
  colCache = /* @__PURE__ */ new Map();
  get base() {
    return `${(this.o.host ?? "https://maincloud.spacetimedb.com").replace(/\/$/, "")}/v1/database/${encodeURIComponent(this.o.database)}`;
  }
  headers() {
    const token = this.o.token ?? readCliToken(this.o.tokenFile);
    const h = { "Content-Type": "text/plain" };
    if (token) h["Authorization"] = `Bearer ${token}`;
    return h;
  }
  /** run ONE select statement; returns decoded rows */
  async sql(text) {
    const sql = assertSelectOnly(text);
    this.statements.push(sql);
    let res;
    try {
      res = await (this.o.fetchImpl ?? fetch)(`${this.base}/sql`, { method: "POST", headers: this.headers(), body: sql });
    } catch (e) {
      throw new StdbError("network", `request failed: ${e.message}`);
    }
    const body = await res.text();
    if (!res.ok) {
      const msg = body.slice(0, 300).replace(/\s+/g, " ");
      if (res.status === 401 || res.status === 403) throw new StdbError("auth", `not authorised for ${this.o.database} (HTTP ${res.status})`);
      if (res.status === 404) throw new StdbError("not_found", `database ${this.o.database} not found (HTTP 404)`);
      if (res.status >= 500) throw new StdbError("server", `server error (HTTP ${res.status}): ${msg}`);
      throw new StdbError("bad_query", `query rejected (HTTP ${res.status}): ${msg}`);
    }
    let json;
    try {
      json = JSON.parse(body);
    } catch {
      throw new StdbError("decode", "response was not JSON");
    }
    return decodeResult(json);
  }
  async count(table, where = []) {
    const w = where.length ? " WHERE " + where.map(renderWhere).join(" AND ") : "";
    const r = await this.sql(`SELECT COUNT(*) AS n FROM ${quoted(table)}${w}`);
    return Number(r.rows[0]?.["n"] ?? Object.values(r.rows[0] ?? {})[0] ?? 0);
  }
  async tables() {
    if (this.o.tables) return this.o.tables;
    let res;
    try {
      res = await (this.o.fetchImpl ?? fetch)(`${this.base}/schema?version=9`, { headers: this.headers() });
    } catch (e) {
      throw new StdbError("network", e.message);
    }
    if (!res.ok) throw new StdbError("server", `could not list tables (HTTP ${res.status}); pass an explicit table list`);
    const j = await res.json();
    return (j.tables ?? []).map((t) => t.name).filter((n) => !!n);
  }
  async columns(table) {
    const hit = this.colCache.get(table);
    if (hit) return hit;
    const r = await this.sql(`SELECT * FROM ${quoted(table)} LIMIT 0`);
    this.colCache.set(table, r.columns);
    return r.columns;
  }
  /** columns the server refused a literal for (Option<T> columns: STDB cannot compare them with a plain literal) — never pushed down again */
  noPush = /* @__PURE__ */ new Map();
  async fetch(table, opts = {}) {
    const maxIn = this.o.maxPushedIn ?? 100;
    const all = opts.where ?? [];
    const skip = this.noPush.get(table) ?? /* @__PURE__ */ new Set();
    let pushed = all.filter((w) => w.op !== "neq" && !skip.has(w.col) && !(w.op === "in" && w.value.length > maxIn));
    for (let attempt = 0; ; attempt++) {
      const everythingPushed = pushed.length === all.length;
      const sql = renderSelect(table, opts.columns, pushed, everythingPushed ? opts.limit : void 0);
      try {
        const { rows } = await this.sql(sql);
        let out = applyWhere(rows, all);
        if (opts.limit !== void 0) out = out.slice(0, opts.limit);
        return out.map((r) => project(r, opts.columns));
      } catch (e) {
        const lit = e instanceof StdbError && e.code === "bad_query" ? /literal expression `([^`]+)` cannot be parsed as type `\(some:/.exec(e.message)?.[1] : void 0;
        const bad = lit === void 0 ? void 0 : pushed.find((w) => [w.value].flat().some((v) => String(v) === lit));
        if (!bad || attempt >= 4) throw e;
        (this.noPush.get(table) ?? this.noPush.set(table, /* @__PURE__ */ new Set()).get(table)).add(bad.col);
        pushed = pushed.filter((w) => w.col !== bad.col);
      }
    }
  }
};

// src/fixture.ts
function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = a + 1831565813 >>> 0;
    let t = a;
    t = Math.imul(t ^ t >>> 15, t | 1);
    t ^= t + Math.imul(t ^ t >>> 7, t | 61);
    return ((t ^ t >>> 14) >>> 0) / 4294967296;
  };
}
var FIXTURE_NOW = /* @__PURE__ */ new Date("2026-12-06T12:00:00Z");
var MATERIALS = [
  { canon: "4130", raws: ["4130", "AISI 4130", "4130 CrMo", "4130 chromoly"], base: 3.2 },
  { canon: "304", raws: ["304", "304 stainless", "AISI 304", "304 SS"], base: 5.4 },
  { canon: "316", raws: ["316", "316 stainless", "AISI 316", "316L"], base: 7.1 },
  { canon: "6061", raws: ["6061", "6061-T6", "6061 aluminum"], base: 2.6 },
  { canon: "1018", raws: ["1018", "mild steel", "A36"], base: 1.4 }
];
var ODS = [0.75, 1, 1.25, 1.5, 1.75, 2, 2.5, 3, 3.5, 4, 4.5, 5];
var WALLS = [0.065, 0.083, 0.12, 0.188];
var CUSTOMERS = ["Atlas Motorsports", "Birch Fabrication", "Cobalt Roll Cages", "Delta Frames", "Ember Cycles"];
var REASONS = [["dross", 0.3], ["bad_bend", 0.25], ["setup", 0.15], ["material_defect", 0.1], ["drop_off", 0.2]];
var round = (x, d) => Math.round(x * 10 ** d) / 10 ** d;
var iso = (ms) => new Date(ms).toISOString().replace(/\.\d{3}Z$/, "Z");
function buildPlant(seed = 4130) {
  const rnd = mulberry32(seed);
  const pick = (a) => a[Math.floor(rnd() * a.length)];
  const sf_parts = [];
  const eb_material_costs = [];
  for (const m of MATERIALS) ODS.forEach((od, oi) => {
    for (const wall of [WALLS[oi % 4], WALLS[(oi + 2) % 4]]) {
      sf_parts.push({ part: `P-${m.canon}-${Math.round(od * 100)}-${Math.round(wall * 1e3)}`, material: pick(m.raws), od_in: od, wall_in: wall, piece_length_in: 24 + Math.floor(rnd() * 11) * 12 });
      const c0 = round(m.base * (0.8 + od * 1.1 + wall * 12), 2);
      eb_material_costs.push({ material: m.canon, od_in: od, wall_in: wall, cost_per_ft: c0, effective_from: "2026-01-01" }, { material: m.canon, od_in: od, wall_in: wall, cost_per_ft: round(c0 * 1.08, 2), effective_from: "2026-09-01" });
    }
  });
  const t0 = Date.parse("2026-05-01T00:00:00Z");
  const span = Date.parse("2026-12-05T23:59:00Z") - t0;
  const sf_jobs = [];
  const sf_operations = [];
  for (let i = 1; i <= 60; i++) {
    const part = pick(sf_parts)["part"];
    const qty = 10 + Math.floor(rnd() * 90);
    sf_jobs.push({ id: i, job_number: `J${26e3 + i}`, customer: pick(CUSTOMERS), part, qty, due_at: iso(t0 + Math.floor(rnd() * span)), status: pick(["open", "in_progress", "complete"]), contact_email: `buyer${i}@example.invalid` });
    ["TL-1", "CNC-B2"].forEach((machine, k) => {
      const scrap = Math.floor(rnd() * 4);
      sf_operations.push({ id: i * 2 + k - 1, job_id: i, seq: k + 1, machine_id: machine, operator_id: 100 + Math.floor(rnd() * 8), planned_hours: round(1 + rnd() * 6, 1), actual_hours: round(1 + rnd() * 7, 1), qty_good: qty - scrap, qty_scrap: scrap });
    });
  }
  const sf_scrap_events = [];
  let sid = 1;
  const weighted = () => {
    let r = rnd();
    for (const [k, w] of REASONS) {
      if ((r -= w) <= 0) return k;
    }
    return "dross";
  };
  for (let i = 0; i < 900; i++) {
    const job = pick(sf_jobs);
    const seq = rnd() < 0.5 ? 1 : 2;
    const op = sf_operations.find((o) => o["job_id"] === job["id"] && o["seq"] === seq);
    const reason = weighted();
    sf_scrap_events.push({ id: sid++, job_id: job["id"], operation_id: op["id"], part: job["part"], reason, qty: 1 + Math.floor(rnd() * 6), length_in: reason === "setup" ? 6 + Math.floor(rnd() * 19) : 2 + Math.floor(rnd() * 47), occurred_at: iso(t0 + Math.floor(rnd() * span)) });
  }
  const partOf = (canon2, od) => sf_parts.find((p) => String(p["part"]).startsWith(`P-${canon2}-${Math.round(od * 100)}-`))["part"];
  const pin = (part, reason, qty, len, at) => {
    const job = sf_jobs.find((j) => j["part"] === part) ?? sf_jobs[0];
    const op = sf_operations.find((o) => o["job_id"] === job["id"]);
    sf_scrap_events.push({ id: sid++, job_id: job["id"], operation_id: op["id"], part, reason, qty, length_in: len, occurred_at: at });
  };
  pin(partOf("4130", 2), "dross", 3, 12, "2026-08-15T10:00:00Z");
  pin(partOf("4130", 4), "dross", 2, 24, "2026-08-16T10:00:00Z");
  pin(partOf("4130", 2.5), "dross", 4, 18, "2026-07-01T00:00:00Z");
  pin(partOf("4130", 3), "bad_bend", 1, 30, "2026-09-30T23:59:00Z");
  pin(partOf("4130", 3.5), "drop_off", 2, 20, "2026-10-01T00:00:00Z");
  pin(partOf("4130", 3), "setup", 5, 15, "2026-08-20T08:00:00Z");
  const sf_remnants = [];
  for (let i = 1; i <= 80; i++) {
    const m = pick(MATERIALS);
    sf_remnants.push({ id: i, material: pick(m.raws), shape: "tube", od_in: pick(ODS), wall_in: pick(WALLS), length_in: 6 + Math.floor(rnd() * 90), heat_number: `H${700 + Math.floor(rnd() * 90)}`, status: pick(["available", "available", "reserved", "scrapped", "scrapped"]), source_job_id: pick(sf_jobs)["id"] });
  }
  const eb_items = MATERIALS.map((m, i) => ({ sku: `RM-${m.canon}`, description: `${m.canon} tube stock`, kind: "raw", unit: "ft", material: m.canon, id: i + 1 }));
  const so_burden_rates = [];
  const so_cost_lines = [];
  let cid = 1;
  for (const wc of ["TL-1", "CNC-B2"]) for (const period of ["2026-Q2", "2026-Q3", "2026-Q4"]) {
    so_burden_rates.push({ work_centre_id: wc, period, rate_per_hour: round(55 + rnd() * 40, 2) });
    for (const category of ["labour", "overhead", "consumables"]) so_cost_lines.push({ id: cid++, work_centre_id: wc, period, category, amount: round(2e3 + rnd() * 9e3, 2), hours: round(100 + rnd() * 300, 1) });
  }
  return { sf_jobs, sf_operations, sf_remnants, sf_parts, sf_scrap_events, eb_material_costs, eb_items, so_burden_rates, so_cost_lines };
}
var MATERIAL_VALUES = {
  canonical: { "4130": ["AISI 4130", "4130 CrMo", "4130 chromoly"], "304": ["304 stainless", "AISI 304", "304 SS", "stainless"], "316": ["316 stainless", "AISI 316", "316L", "316 SS", "stainless"], "6061": ["6061-T6", "6061 aluminum", "6061 aluminium"], "1018": ["mild steel", "A36", "1018 steel"] },
  sample: true,
  normalize: { strip: ["aisi", "sae", "astm", "grade", "chromoly", "chrome", "moly", "crmo", "ss", "aluminum", "aluminium", "t6", "t651"] }
};
var WASTE_REASONS = ["dross", "bad_bend", "material_defect", "drop_off"];
var OD_SYN = ["diameter", "od", "outside diameter", "dia"];
var WALL_SYN = ["wall", "wall thickness", "thickness"];
var PLANT_ONTOLOGY = {
  version: 1,
  name: "synthetic-tube-shop",
  description: "SYNTHETIC tube / CNC job shop. Waste = scrap events with reason dross, bad_bend, material_defect or drop_off (setup scrap is NOT waste).",
  entities: {
    scrap_event: { table: "sf_scrap_events", primaryKey: "id", description: "one scrap occurrence on an operation", synonyms: ["scrap", "waste"] },
    part: { table: "sf_parts", primaryKey: "part", description: "part master: material and tube size per part", synonyms: ["tube", "tubes", "part", "parts"] },
    material_cost: { table: "eb_material_costs", primaryKey: "material,od_in,wall_in,effective_from", description: "price per foot of tube by material and size, with effective dates" },
    job: { table: "sf_jobs", primaryKey: "id", description: "production job", synonyms: ["job", "jobs"] },
    operation: { table: "sf_operations", primaryKey: "id", description: "one routing step of a job" },
    remnant: { table: "sf_remnants", primaryKey: "id", description: "leftover tube pieces in the yard", synonyms: ["remnant", "remnants", "offcut"] },
    cost_line: { table: "so_cost_lines", primaryKey: "id", description: "cost ledger line per work centre and period" }
  },
  joins: {
    scrap_part: { from: "scrap_event", to: "part", on: [{ left: "part", right: "part" }], cardinality: "many_to_one" },
    part_cost: { from: "part", to: "material_cost", on: [{ left: "material", right: "material", normalize: "part.material" }, { left: "od_in", right: "od_in" }, { left: "wall_in", right: "wall_in" }], cardinality: "one_to_many", asof: { right: "effective_from", left: "scrap_event.occurred_at" }, description: "price effective on the scrap date" },
    scrap_job: { from: "scrap_event", to: "job", on: [{ left: "job_id", right: "id" }], cardinality: "many_to_one" },
    op_job: { from: "operation", to: "job", on: [{ left: "job_id", right: "id" }], cardinality: "many_to_one" }
  },
  dimensions: {
    "part.material": { entity: "part", column: "material", type: "string", synonyms: ["material", "alloy", "grade"], values: MATERIAL_VALUES },
    "part.od_in": { entity: "part", column: "od_in", type: "number", unit: "in", synonyms: OD_SYN, description: "tube outside diameter" },
    "part.wall_in": { entity: "part", column: "wall_in", type: "number", unit: "in", synonyms: WALL_SYN, description: "tube wall thickness" },
    "scrap_event.reason": { entity: "scrap_event", column: "reason", type: "string", synonyms: ["reason", "cause"], values: { canonical: { dross: [], bad_bend: ["bad bend", "bend defect"], setup: ["setup scrap", "set up"], material_defect: ["material defect"], drop_off: ["drop off", "dropoff"] }, sample: false } },
    "scrap_event.occurred_at": { entity: "scrap_event", column: "occurred_at", type: "date", synonyms: ["processed", "when", "date", "occurred"], format: "iso" },
    "job.customer": { entity: "job", column: "customer", type: "string", synonyms: ["customer", "client"], values: { sample: true } },
    "job.status": { entity: "job", column: "status", type: "string", synonyms: ["status"], values: { canonical: { open: [], in_progress: ["in progress", "wip"], complete: ["completed", "done"] }, sample: false } },
    "job.due_at": { entity: "job", column: "due_at", type: "date", synonyms: ["due"], format: "iso" },
    "remnant.material": { entity: "remnant", column: "material", type: "string", synonyms: ["material", "alloy", "grade"], values: MATERIAL_VALUES },
    "remnant.od_in": { entity: "remnant", column: "od_in", type: "number", unit: "in", synonyms: OD_SYN },
    "remnant.wall_in": { entity: "remnant", column: "wall_in", type: "number", unit: "in", synonyms: WALL_SYN },
    "remnant.length_in": { entity: "remnant", column: "length_in", type: "number", unit: "in", synonyms: ["length", "long"] },
    "remnant.status": { entity: "remnant", column: "status", type: "string", synonyms: ["status"], values: { canonical: { available: [], reserved: [], scrapped: ["scrap"] }, sample: false } },
    "cost_line.category": { entity: "cost_line", column: "category", type: "string", synonyms: ["category"], values: { sample: true } }
  },
  metrics: {
    waste_cost: { label: "Waste cost", description: "Material cost of scrapped tube: scrapped pieces x scrapped length (ft) x price per foot effective on the scrap date, for reasons dross, bad_bend, material_defect, drop_off (not setup).", base: "scrap_event", agg: "sum", expr: { mul: ["scrap_event.qty", { div: ["scrap_event.length_in", 12] }, "material_cost.cost_per_ft"] }, unit: "USD", synonyms: ["waste cost", "cost of waste", "scrap cost", "cost of scrap", "scrap value"], joins: ["scrap_part", "part_cost"], where: [{ dimension: "scrap_event.reason", op: "in", value: WASTE_REASONS }], time: "scrap_event.occurred_at" },
    waste_qty: { label: "Waste pieces", description: "Number of scrapped pieces (reasons dross, bad_bend, material_defect, drop_off).", base: "scrap_event", agg: "sum", expr: "scrap_event.qty", unit: "pieces", synonyms: ["waste", "scrap", "scrap pieces", "pieces scrapped", "scrap quantity", "waste quantity"], where: [{ dimension: "scrap_event.reason", op: "in", value: WASTE_REASONS }], time: "scrap_event.occurred_at" },
    remnant_waste_ft: { label: "Scrapped remnant length", description: "Total length of yard remnants with status scrapped.", base: "remnant", agg: "sum", expr: { div: ["remnant.length_in", 12] }, unit: "ft", synonyms: ["waste", "scrap", "scrapped remnants", "remnant waste", "remnants scrapped"], where: [{ dimension: "remnant.status", op: "eq", value: "scrapped" }] },
    good_qty: { label: "Good pieces", base: "operation", agg: "sum", expr: "operation.qty_good", unit: "pieces", synonyms: ["good parts", "good pieces", "good quantity", "yield quantity"], joins: ["op_job"] },
    job_count: { label: "Jobs", base: "job", agg: "count", unit: "jobs", synonyms: ["jobs", "job count", "number of jobs"], time: "job.due_at" },
    cost_line_amount: { label: "Cost ledger amount", base: "cost_line", agg: "sum", expr: "cost_line.amount", unit: "USD", synonyms: ["cost lines", "cost line amount", "burden cost", "labour cost", "overhead cost"] }
  },
  time: { defaultQuarter: "calendar", fiscalYearStartMonth: 2 },
  governance: { excludeColumns: ["sf_operations.operator_id", "sf_jobs.contact_email"], excludeTerms: ["operator", "operators", "contact email", "email", "salary"], maxRows: 5e4, timeoutMs: 15e3, owner: "plant-ops (synthetic)" }
};
var fixtureTableColumns = (data) => Object.fromEntries(Object.entries(data).map(([t, rows]) => [t, Object.keys(rows[0] ?? {})]));

// src/config.ts
var homeOf = (env) => (
  /* CORTEX_HOME = the parent of .cortex, as in the harness and the librarian */
  env["CORTEX_HOME"] || env["HOME"] || os2.homedir()
);
var isNoDemo = (env = process.env) => /^(1|true|yes|on)$/i.test(String(env["ONTOLOGY_NO_DEMO"] ?? "").trim());
var configFiles = (env = process.env, cwd = process.cwd()) => env["ONTOLOGY_CONFIG"] ? [path3.resolve(cwd, env["ONTOLOGY_CONFIG"])] : [path3.join(cwd, ".cortex", "ontology.json"), path3.join(homeOf(env), ".cortex", "ontology.json")];
function loadConfig(file, env = process.env, cwd = process.cwd()) {
  const named = file ? { path: path3.resolve(cwd, file), by: "the config file given" } : env["ONTOLOGY_CONFIG"] ? { path: path3.resolve(cwd, env["ONTOLOGY_CONFIG"]), by: "ONTOLOGY_CONFIG" } : void 0;
  if (named) {
    try {
      if (!fs5.statSync(named.path).isFile()) throw new Error("it is not a file");
      fs5.accessSync(named.path, fs5.constants.R_OK);
    } catch (e) {
      throw new Error(`${named.by} names ${named.path}, which ${e.code === "ENOENT" ? "does not exist" : `cannot be read (${e.code ?? e.message})`}. No other config is used in its place: fix the path${file ? "" : ", create it with `nexus-ontology connect`, or unset ONTOLOGY_CONFIG"}.`);
    }
  }
  for (const f of named ? [named.path] : configFiles(env, cwd)) {
    try {
      if (!fs5.existsSync(f)) continue;
      const cfg = JSON.parse(fs5.readFileSync(f, "utf8"));
      for (const e of Object.values(cfg.sources ?? {})) if (e.ontology && !path3.isAbsolute(e.ontology)) e.ontology = path3.resolve(path3.dirname(path3.resolve(f)), e.ontology);
      return cfg;
    } catch (e) {
      throw new Error(`bad config ${f}: ${e.message}`);
    }
  }
  if (isNoDemo(env)) return { sources: {} };
  return { sources: { demo: { source: { type: "fixture" } } }, default: "demo" };
}
var canon = (p) => {
  try {
    return fs5.realpathSync(p);
  } catch {
    return path3.resolve(p);
  }
};
var inside = (outer, inner) => {
  const r = path3.relative(outer, inner);
  return r === "" || !r.startsWith("..") && !path3.isAbsolute(r);
};
function pickSource(cfg, cwd = process.cwd()) {
  const here = canon(cwd);
  let best;
  for (const [name, e] of Object.entries(cfg.sources ?? {})) {
    if (!e.root) continue;
    const r = canon(e.root);
    if (inside(r, here) && (!best || r.length > best.len)) best = { name, len: r.length };
  }
  if (best) return { name: best.name, reason: "directory" };
  if (cfg.default) return { name: cfg.default, reason: "default" };
  const first = Object.keys(cfg.sources ?? {})[0];
  return first ? { name: first, reason: "first" } : { name: void 0, reason: "none" };
}
async function openSource(spec) {
  if (spec.type === "fixture") {
    const data = buildPlant();
    return { source: new MemorySource(data, fixtureTableColumns(data)), ontology: PLANT_ONTOLOGY, now: FIXTURE_NOW };
  }
  if (spec.type === "sqlite") return { source: await SqliteSource.open(spec.path) };
  if (spec.type === "multi") {
    if (!spec.parts?.length) throw new Error("multi source needs at least one part");
    return { source: new MultiSource((await Promise.all(spec.parts.map((p) => openSource(p)))).map((x) => x.source)) };
  }
  return { source: new StdbHttpSource({ database: spec.database, ...spec.host ? { host: spec.host } : {}, ...spec.tables ? { tables: spec.tables } : {} }) };
}
var truthy = (v) => /^(1|true|yes|on)$/i.test(String(v ?? "").trim());
function auditFileFor(cfg, entry, env = process.env) {
  if (cfg.auditFile) return cfg.auditFile;
  if (!entry?.ontology || entry.audit === false || truthy(env["ONTOLOGY_NO_AUDIT"])) return void 0;
  return siblingPath(entry.ontology, "audit");
}
function plannerFromConfig(cfg) {
  const p = cfg.planner;
  if (p?.type !== "model") return new RulePlanner();
  const key2 = ownEntry(process.env, p.apiKeyEnv);
  return new ModelPlanner({ baseUrl: p.baseUrl, model: p.model, ...key2 ? { apiKey: key2 } : {} });
}
async function openEngine(name, cfg = loadConfig(), o = {}) {
  const id = name ?? pickSource(cfg, o.cwd).name;
  const entry = id ? ownEntry(cfg.sources, id) : void 0;
  if (!id || !entry) throw new Error(`unknown data source "${name ?? ""}"; configured: ${Object.keys(cfg.sources).join(", ") || "(none)"}${Object.keys(cfg.sources).length ? "" : " \u2014 connect one with: nexus-ontology connect --sqlite <file> | --stdb <database>"}`);
  const stale = typeof entry.reviewed === "boolean" && entry.ontology ? await (await import("./setup-LGQDXDRO.js")).refreshStaleDraft(id, entry, { env: o.env ?? process.env, ...o.cwd ? { cwd: o.cwd } : {} }) : {};
  const src = await openSource(entry.source);
  const ontology = o.ontology ?? (entry.ontology ? loadOntology(entry.ontology) : src.ontology);
  if (!ontology) throw new Error(`source "${id}" needs an "ontology" file`);
  const now = entry.now ? new Date(entry.now) : src.now;
  const auditFile = o.audit === false || truthy((o.env ?? process.env)["ONTOLOGY_READONLY"]) && !cfg.auditFile ? void 0 : auditFileFor(cfg, entry, o.env ?? process.env);
  const timezone = o.timezone ?? entry.timezone ?? cfg.timezone;
  return new OntologyEngine({ ontology, source: src.source, planner: plannerFromConfig(cfg), sourceName: id, ...timezone ? { timezone } : {}, ...now ? { now } : {}, ...auditFile ? { auditFile } : {}, ...entry.reviewed === false ? { unreviewed: { source: id } } : {}, ...stale.notice ? { notices: [stale.notice] } : {}, ...stale.once ? { onceNotices: [stale.once] } : {} });
}

export {
  ownEntry,
  STOP,
  FILLER,
  editDistance,
  stem,
  contentTokens,
  unreviewedWarning,
  renderSelect,
  TRUSTS,
  isTrust,
  trustRank,
  defaultTrust,
  effectiveTrust,
  lowestTrust,
  bucketOf,
  trustOf,
  parseDefRef,
  OntologyError,
  validateOntology,
  loadOntology,
  metricText,
  MemorySource,
  GuardedSource,
  sqliteAvailable,
  SQLITE_MAGIC,
  readSqliteHeader,
  planSqliteOpen,
  SqliteSource,
  StdbError,
  readCliToken,
  assertSelectOnly,
  decodeValue,
  decodeResult,
  StdbHttpSource,
  MultiSource,
  Linker,
  parseTime,
  OPERATOR_WORDS,
  checkRefusal,
  resolve,
  validateSemanticQuery,
  RulePlanner,
  ModelPlanner,
  PlanRefusal,
  compile,
  validatePlan,
  execute,
  canonicalJson,
  sha256,
  ontologyHash,
  resultHashOf,
  ontologyRevision,
  siblingPath,
  revisionsDir,
  appendJsonl,
  readJsonl,
  sourcesOfPlan,
  sourcesOfLog,
  formatValue,
  OntologyEngine,
  FIXTURE_NOW,
  buildPlant,
  PLANT_ONTOLOGY,
  isNoDemo,
  configFiles,
  loadConfig,
  pickSource,
  openSource,
  auditFileFor,
  plannerFromConfig,
  openEngine
};
//# sourceMappingURL=chunk-DHRRFXQR.js.map
