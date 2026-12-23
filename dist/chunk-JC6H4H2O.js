// src/config.ts
import fs5 from "node:fs";
import os2 from "node:os";
import path3 from "node:path";

// src/util.ts
var STOP = /* @__PURE__ */ new Set(["the", "a", "an", "of", "in", "on", "at", "for", "to", "and", "or", "with", "was", "were", "is", "are", "be", "by", "per", "what", "which", "how", "much", "many", "show", "me", "give", "tell", "total", "sum", "all", "that", "those", "these", "this", "than", "from", "it", "our", "we", "did", "do", "does", "any", "have", "has", "had", "there"]);
var FILLER = /* @__PURE__ */ new Set(["done", "made", "did", "do", "does", "have", "has", "had", "there", "any", "all", "please", "show", "give", "list", "tell", "ever", "so", "far", "now", "currently", "can", "could", "would", "you", "we", "i", "there", "been", "being", "get", "got", "find", "need", "want", "know", "let", "during", "within", "overall", "altogether", "will", "am", "as", "its", "their", "them", "they", "us", "my", "also", "just", "only", "exist", "exists", "existing", "hello", "hi", "thanks", "thank", "make", "makes", "making"]);
function preprocess(q) {
  return q.toLowerCase().replace(/(\d),(?=\d{3}\b)/g, "$1").replace(/(\d)\s*(?:"|”|″|''|inches|inch)(?![a-z])/g, "$1 in ").replace(/(\d)\s*(?:millimeters?|millimetres?)\b/g, "$1 mm ").replace(/\b(inches|inch)\b/g, "in").replace(/>=/g, " at least ").replace(/<=/g, " at most ").replace(/>/g, " over ").replace(/</g, " under ");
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
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(s)) throw new Error(`unsafe identifier: ${s}`);
  return s;
};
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
  const c = ident(w.col);
  if (w.op === "in") {
    const vs = w.value;
    if (!vs.length) return "false";
    return vs.length === 1 ? `${c} = ${sqlLiteral(vs[0])}` : "(" + vs.map((v) => `${c} = ${sqlLiteral(v)}`).join(" OR ") + ")";
  }
  return `${c} ${SYM[w.op]} ${sqlLiteral(w.value)}`;
}
function renderSelect(table, columns, where = [], limit) {
  const cols = columns?.length ? columns.map(ident).join(", ") : "*";
  let s = `SELECT ${cols} FROM ${ident(table)}`;
  if (where.length) s += " WHERE " + where.map(renderWhere).join(" AND ");
  if (limit !== void 0) s += ` LIMIT ${Math.max(0, Math.floor(limit))}`;
  return s;
}
var cmp = (a, b) => a === b ? 0 : a < b ? -1 : 1;
function matchesWhere(row, w) {
  const v = row[w.col];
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
  for (const c of cols) o[c] = r[c];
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
  return bucket?.[id];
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
var AGGS = ["sum", "avg", "min", "max", "count", "count_distinct"];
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
  for (const c of excludedCols) if (!/^\w+\.\w+$/.test(c)) issues.push(`governance.excludeColumns: "${c}" must be "table.column"`);
  const tableOf = (ent) => isObj(ents[ent]) ? ents[ent].table : void 0;
  const colAllowed = (ent, col, path4) => {
    const t2 = tableOf(ent);
    if (t2 && excludedCols.has(`${t2}.${col}`)) issues.push(`${path4}: column ${t2}.${col} is excluded by governance`);
  };
  const refOk = (ref, path4) => {
    const [e, c] = ref.split(".");
    if (!e || !c || !isObj(ents[e])) {
      issues.push(`${path4}: unknown entity in "${ref}"`);
      return;
    }
    colAllowed(e, c, path4);
  };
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
    for (const side of ["from", "to"]) if (typeof j[side] !== "string" || !isObj(ents[j[side]])) issues.push(`${p}.${side}: unknown entity "${String(j[side])}"`);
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
      if (o.normalize !== void 0 && (typeof o.normalize !== "string" || !isObj(dims[o.normalize]))) issues.push(`${p}.on[${i}].normalize: unknown dimension "${String(o.normalize)}"`);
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
    if (typeof d.entity !== "string" || !isObj(ents[d.entity])) {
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
    if (typeof m.base !== "string" || !isObj(ents[m.base])) issues.push(`${p}.base: unknown entity "${String(m.base)}"`);
    if (!AGGS.includes(String(m.agg))) issues.push(`${p}.agg: must be one of ${AGGS.join("|")}`);
    if (m.agg !== "count" && m.expr === void 0) issues.push(`${p}.expr: required for agg ${String(m.agg)}`);
    if (m.expr !== void 0) {
      exprOk(m.expr, `${p}.expr`, issues);
      for (const r of exprRefs(m.expr)) refOk(r, `${p}.expr`);
    }
    if (!Array.isArray(m.synonyms) || !m.synonyms.length) issues.push(`${p}.synonyms: at least one phrase`);
    for (const jn of Array.isArray(m.joins) ? m.joins : []) if (!isObj(joins[jn])) issues.push(`${p}.joins: unknown join "${jn}"`);
    for (const [i, w] of (Array.isArray(m.where) ? m.where : []).entries()) if (!isObj(dims[String(w.dimension)])) issues.push(`${p}.where[${i}]: unknown dimension "${String(w.dimension)}"`);
    if (m.time !== void 0 && !(isObj(dims[String(m.time)]) && dims[String(m.time)].type === "date")) issues.push(`${p}.time: "${String(m.time)}" must be a date dimension`);
  }
  for (const [id, m] of Object.entries(mets)) if (isObj(m) && m.timeCandidates !== void 0 && !(Array.isArray(m.timeCandidates) && m.timeCandidates.every((d) => isObj(dims[String(d)]) && dims[String(d)].type === "date"))) issues.push(`metrics.${id}.timeCandidates: must be a list of date dimensions`);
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
  const seen = [...new Set(rows.map((r) => r[column]))];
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
  async columns(table) {
    if (this.schema[table]) return this.schema[table];
    const rows = this.data[table];
    if (!rows) throw new Error(`no such table: ${table}`);
    const s = /* @__PURE__ */ new Set();
    for (const r of rows.slice(0, 200)) for (const k of Object.keys(r)) s.add(k);
    return [...s];
  }
  async fetch(table, opts = {}) {
    const rows = this.data[table];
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
  log = [];
  /** what the next fetches are for (the engine sets 'values' while it samples spellings) */
  purpose = "answer";
  allowed;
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
    this.log.push({ table, columns: [column], sql: `SELECT DISTINCT ${column} FROM ${table} LIMIT ${limit}`, rows: values.length, purpose: "values" });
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
    this.log.push({ table, columns: [...opts.columns], sql: renderSelect(table, opts.columns, opts.where, opts.limit), rows: rows.length, purpose: this.purpose });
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
  return [...d.synonyms ?? [], ...d.bands ? [] : [humanize(d.column).replace(/ (in|mm|cm|ft)$/, "")]].map((x) => x.toLowerCase());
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
var YES_NO = [["0", "1"], ["false", "true"], ["no", "yes"], ["n", "y"], ["f", "t"]];
var word = (v) => String(v).trim().toLowerCase();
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
  seed(dim, canon2, strip) {
    const ix = { strip, byKey: /* @__PURE__ */ new Map(), clusters: [], sampled: false };
    for (const [label, aliases] of Object.entries(canon2)) {
      const c = { dimension: dim, label, raws: /* @__PURE__ */ new Set([label, ...aliases]) };
      ix.clusters.push(c);
      for (const a of [label, ...aliases]) {
        const k = normKey(a, strip);
        if (!k) continue;
        const arr = ix.byKey.get(k) ?? [];
        if (!arr.includes(c)) arr.push(c);
        ix.byKey.set(k, arr);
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
          const v = r[d.column];
          if (v !== null && v !== void 0 && v !== "") seen.add(String(v));
        }
        for (const raw of seen) {
          const k = normKey(raw, ix.strip);
          const hit = ix.byKey.get(k);
          if (hit?.length === 1) hit[0].raws.add(raw);
          else if (!hit) {
            const c = { dimension: id, label: raw, raws: /* @__PURE__ */ new Set([raw]) };
            ix.clusters.push(c);
            if (k) ix.byKey.set(k, [c]);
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
    return k ? ix.byKey.get(k) ?? [] : [];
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
    return want ? this.clusters(dim).filter((c) => [c.label, ...c.raws].some((r) => codeKey(r) === want)) : [];
  }
  /** what the column behind a dimension holds, once asked (`classify`) */
  columnKind(dim) {
    return this.kinds.get(dim);
  }
  /** forget what was read about the columns (a refresh; a column that held no value at all is asked again every time) */
  forget(emptyOnly = false) {
    for (const [id, k] of [...this.kinds]) if (!emptyOnly || k.kind === "unreadable" || k.kind === "other" && !k.hasValues) this.kinds.delete(id);
  }
  /**
   * 0.2.2: decide what a column IS from what the source holds (stored values, declared type), what the file says and, last, its name. From the DATA alone it is yes/no
   * only when both members of one pair are stored, or the single stored value is a whole word (yes, no, true, false) or a 0 / 1 in a boolean or integer column. A
   * lone "F", "Y" or a lone "1" in a text column may be a grade or a code: then the file's declared values or the name decide, else nobody can tell. Where the
   * file, the type or the name promise yes/no and the values are something else, nobody can tell either.
   */
  async classify(source, dims) {
    for (const id of dims) {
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
        this.kinds.set(id, { kind: "other", ...expected ? { expected } : {}, ...doubt !== void 0 ? { doubt } : {}, hasBlank, hasZero, mixed, hasValues: values.length > 0 });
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
    return hit?.length === 1 ? hit[0].label : String(raw);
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
var MONTH_RE = `(${MONTHS.map((m) => m.slice(0, 3)).join("|")})[a-z]*`;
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
function parseTime(q, cfg, now) {
  const fyStart = cfg?.fiscalYearStartMonth ?? 1;
  const today = isoDate(now);
  const qual = (a, b) => (a ?? b) === "fiscal" ? "fiscal" : (a ?? b) === "calendar" ? "calendar" : cfg?.defaultQuarter ?? "calendar";
  let m;
  if (m = /\bbetween\s+(\d{4}-\d{2}-\d{2})\s+and\s+(\d{4}-\d{2}-\d{2})\b/.exec(q)) return { matched: m[0], range: { from: m[1], to: m[2], kind: "date_range", label: `${m[1]} to ${m[2]} (inclusive)` } };
  if (m = /\bsince\s+(\d{4}-\d{2}-\d{2})\b/.exec(q)) return { matched: m[0], range: { from: m[1], to: today, kind: "date_range", label: `${m[1]} to ${today}` } };
  if (m = /\b(?:on\s+)?(\d{4}-\d{2}-\d{2})\b/.exec(q)) return { matched: m[0], range: { from: m[1], to: m[1], kind: "date_range", label: m[1] } };
  if (m = /\b(?:(fiscal|calendar)\s+)?(?:(\d{4})\s*[- ]?\s*q([1-4])|q([1-4])(?:\s*(?:of\s+)?(\d{4}))?)\b/.exec(q)) {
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
  if (/\b(?:year to date|ytd)\b/.test(q)) {
    const k = qual(/\bfiscal\b/.test(q) ? "fiscal" : void 0);
    const y = yearRange(now, k, fyStart, 0);
    const mm = /\b(?:year to date|ytd)\b/.exec(q)[0];
    return { matched: mm, range: { ...y, to: today, kind: `${k}_ytd`, label: `${k} year to date (${y.from} to ${today})` } };
  }
  const rel = /\b(?:(fiscal|calendar)\s+)?(last|past|previous|prior|this|current)\s+(?:(\d+|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve)\s+)?(?:(fiscal|calendar)\s+)?(quarter|month|year|week|day)s?\b/.exec(q);
  if (rel) {
    const dir = rel[2];
    const n = rel[3] ? NUM_WORDS[rel[3]] ?? Number(rel[3]) : 1;
    const unit = rel[5];
    const k = qual(rel[1], rel[4]);
    const cur = dir === "this" || dir === "current";
    const off = cur ? 0 : -1;
    let range;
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
    else range = cur ? { from: today, to: today, kind: "day", label: today } : { from: addDaysIso(today, -n), to: today, kind: "rolling_days", label: `last ${n} days (${addDaysIso(today, -n)} to ${today}, today included)` };
    return { matched: rel[0], range };
  }
  if (m = /\byesterday\b/.exec(q)) {
    const y = addDaysIso(today, -1);
    return { matched: m[0], range: { from: y, to: y, kind: "day", label: y } };
  }
  if (m = /\btoday\b/.exec(q)) return { matched: m[0], range: { from: today, to: today, kind: "day", label: today } };
  if (m = new RegExp(`\\b(?:in|during|for|of)\\s+${MONTH_RE}(?:\\s+(\\d{4}))?\\b`).exec(q)) {
    const mi = MONTHS.findIndex((x) => x.startsWith(m[1]));
    let y = m[2] ? Number(m[2]) : now.getUTCFullYear();
    if (!m[2] && new Date(Date.UTC(y, mi, 1)) > now) y -= 1;
    return { matched: m[0], range: { from: ymd(y, mi, 1), to: ymd(y, mi + 1, 0), kind: "calendar_month", label: `month ${monthName(y, mi)}` } };
  }
  if (m = /\b(?:in|during|for)\s+((?:19|20)\d{2})\b/.exec(q)) {
    const y = Number(m[1]);
    return { matched: m[0], range: { from: ymd(y, 0, 1), to: ymd(y, 12, 0), kind: "calendar_year", label: `calendar year ${y}` } };
  }
  return void 0;
}
var exclusiveEnd = (r) => addDaysIso(r.to, 1);

// src/nearest.ts
function nearest(ont, linker, words, base) {
  const phrases = [];
  for (const [id, m] of Object.entries(ont.metrics)) for (const p of [...m.synonyms, humanize(id)]) phrases.push({ what: `metric "${m.synonyms[0] ?? humanize(id)}"`, text: p });
  for (const id of Object.keys(ont.dimensions)) {
    for (const p of dimWords(ont, id)) phrases.push({ what: `dimension "${dimLabel(ont, id)}"`, text: p });
    if (linker.has(id)) for (const c of linker.clusters(id).slice(0, 200)) phrases.push({ what: `${dimLabel(ont, id)} "${c.label}"`, text: c.label });
  }
  const close = /* @__PURE__ */ new Set();
  for (const w of words) {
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
function checkRefusal(q, ont) {
  for (const p of WRITE_PATTERNS) if (p.test(q)) return { reason: "write_or_ddl", detail: "This package is read-only: it answers questions, it never inserts, updates, deletes or changes schema." };
  const toks = contentTokens(q).join(" ");
  for (const term of ont.governance?.excludeTerms ?? []) {
    const t = contentTokens(term).join(" ");
    if (t && new RegExp(`(^| )${t}( |$)`).test(toks)) return { reason: "excluded_term", detail: `"${term}" refers to data that governance excludes from this ontology.` };
  }
  return void 0;
}
var UNIT_M = { in: 0.0254, mm: 1e-3, cm: 0.01, ft: 0.3048 };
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
var QTY = /(^|_)(qty|quantity|on_?hand|onhand|amount|stock|balance)($|_)|count_on_hand/i;
var LOC = /(^|_)(location|bin|warehouse|site|rack|shelf|area|region|zone|territory|city|county|country|plant|store|depot|branch)s?($|_)/i;
function howMuch(ont, countId, q, choices) {
  const base = ont.metrics[countId].base;
  const out = {};
  const qty = Object.entries(ont.dimensions).filter(([, d]) => d.entity === base && d.type === "number" && !/_id$/i.test(d.column) && QTY.test(d.column));
  const sumOf = (dimId) => {
    const d = ont.dimensions[dimId];
    const ms = Object.entries(ont.metrics).filter(([, m]) => m.agg === "sum" && m.base === base && m.expr === `${d.entity}.${d.column}` && !m.joins?.length && !m.where?.length).map(([id]) => id);
    return ms.find((x) => /_total$/.test(x)) ?? ms[0];
  };
  const pick = choices["how much"] ?? choices["metric"];
  const options = qty.map(([id]) => ({ dim: id, metric: sumOf(id) })).filter((x) => !!x.metric);
  if (pick && (pick === countId || options.some((o) => o.metric === pick))) {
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
  const w = whereOf(ont, base, q, choices);
  if (w) out.where = w;
  return out;
}
function whereOf(ont, base, q, choices) {
  if (!/(?<![a-z0-9])where(?![a-z0-9])/.test(q)) return void 0;
  const loc = Object.entries(ont.dimensions).filter(([, d]) => d.entity === base && d.type !== "date" && LOC.test(d.column)).map(([id]) => id);
  const wpick = choices["where"];
  if (wpick && loc.includes(wpick)) return { dimension: wpick };
  if (loc.length === 1) return { dimension: loc[0] };
  if (loc.length > 1) return { clarification: { kind: "dimension", mention: "where", question: `"where" could mean more than one column of ${base}. Group by which?`, interpretations: loc.map((d) => ({ id: d, label: d })) } };
  return { note: `"where" was not used: ${base} has no location-like column (location, region, site, warehouse, bin, rack, shelf, area, zone, city, country, plant, store, depot, branch) to group by` };
}
var BY = "grouped by|group by|split by|broken down by|broken out by|for each|for every|by each|by which|by what|by|per|each|every";
function resolve(question, ont, linker, opts) {
  const out = { status: "resolved", clarifications: [], missing: [], interpretation: [], definitions: [], ignored: [] };
  const ref = checkRefusal(question, ont);
  if (ref) return { ...out, status: "refused", reason: ref.reason, interpretation: [ref.detail] };
  const s = preprocess(question);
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
  let time;
  let timeText = "";
  {
    const v = view();
    const tm = parseTime(v, ont.time, opts.now);
    if (tm) {
      const i = v.indexOf(tm.matched);
      const lead = /(?<![a-z0-9])(?:over|during|within|throughout|across|in|for|from)\s+(?:the\s+)?$/.exec(v.slice(0, i));
      consume(lead ? lead.index : i, i + tm.matched.length);
      time = tm.range;
      timeText = tm.matched;
    }
  }
  const everyNoun = [.../* @__PURE__ */ new Set([...Object.keys(ont.dimensions).flatMap((id) => dimWords(ont, id)), ...Object.entries(ont.entities).flatMap(([id, e]) => [humanize(id), ...e.synonyms ?? []].map((x) => x.toLowerCase()))])].sort((a, b) => b.length - a.length);
  for (const m of view().matchAll(new RegExp(`(?<![a-z0-9])(?:across|in|for|from|of)\\s+all\\s+(?:(?:the|our)\\s+)?(?:${everyNoun.map(escRe).join("|")})(?:e?s)?(?![a-z0-9])`, "g"))) consume(m.index, m.index + m[0].length);
  const toks0 = tokOffsets(view());
  const stems = toks0.map((t) => STOP.has(t.t) ? "" : stem(t.t));
  const negs0 = negationsIn(s, toks0);
  const contracted = [...negs0].filter(([a, b]) => toks0[b].t === "t" && a !== b).map(([, b]) => b);
  const inGroup = /* @__PURE__ */ new Set();
  {
    const words = [.../* @__PURE__ */ new Set([...Object.keys(ont.dimensions).flatMap((id) => ont.dimensions[id].type === "date" ? [] : dimWords(ont, id)), ...Object.entries(ont.entities).flatMap(([id, e]) => [humanize(id), ...e.synonyms ?? []].map((x) => x.toLowerCase()))])].sort((a, b) => b.length - a.length);
    const mark = (a, b) => {
      toks0.forEach((t, i) => {
        if (t.start >= a && t.start < b) inGroup.add(i);
      });
    };
    if (words.length) for (const m of view().matchAll(new RegExp(`(?<![a-z0-9])(?:${BY})\\s+(?:(?:the|a|an)\\s+)?(${words.map(escRe).join("|")})(?![a-z0-9])`, "g"))) {
      let end = m.index + m[0].length;
      mark(end - m[1].length, end);
      for (; ; ) {
        const next = new RegExp(`^\\s*(?:(?:,\\s*)?and\\s+|,\\s*)(${words.map(escRe).join("|")})(?![a-z0-9])`).exec(view().slice(end));
        if (!next) break;
        end += next[0].length;
        mark(end - next[1].length, end);
      }
    }
  }
  {
    const nouns = [...new Set(Object.entries(ont.entities).flatMap(([id, e]) => [humanize(id), ...e.synonyms ?? []].map((x) => x.toLowerCase())))].sort((a, b) => b.length - a.length);
    if (nouns.length) for (const m of view().matchAll(new RegExp(`(?<![a-z0-9])(?:in|for|from|at|within|under|except|excluding|other than)\\s+(?:(?:the|a|an)\\s+)?(?:[^\\s]+\\s+){0,3}?(${nouns.map(escRe).join("|")})(?![a-z0-9])`, "g"))) {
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
        const c = { id, score: ct.length, span, idx, outside: idx.filter((i) => !inGroup.has(i)).length };
        if (!best || c.score > best.score || c.score === best.score && (c.outside > best.outside || c.outside === best.outside && c.span < best.span)) best = c;
      }
    }
    if (best) cands.push(best);
  }
  if (cands.some((c) => c.outside > 0)) cands = cands.filter((c) => c.outside > 0);
  const top = Math.max(0, ...cands.map((c) => c.score));
  const leading = cands.filter((c) => c.score === top);
  const fewest = Math.min(...leading.map((c) => c.idx.length - c.outside));
  const tiedAll = leading.filter((c) => c.idx.length - c.outside === fewest);
  const unmatched = [.../* @__PURE__ */ new Set([...toks0.map((t) => t.t).filter((t) => !STOP.has(t) && !/^\d/.test(t)), ...codes.map((c) => c.text)])];
  if (!tiedAll.length) return { ...out, ignored: unmatched.filter((t) => !FILLER.has(t)), status: "unanswerable", reason: "no_metric", missing: [`a metric definition for ${unmatched.length ? unmatched.map((w) => `"${w}"`).join(" ") : "this question"}`], interpretation: [`Known metrics: ${Object.entries(ont.metrics).map(([id, m]) => `${id} (${m.synonyms[0]})`).join("; ")}`] };
  const mention = [...new Set(tiedAll.flatMap((c) => c.idx))].sort((a, b) => a - b).map((i) => toks0[i].t).join(" ");
  const pick = tiedAll.length > 1 ? choices[mention] ?? choices["metric"] : void 0;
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
  out.definitions.push({ id: metricId, kind: "metric", definition: metricText(ont, metricId) });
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
    for (const t of allToks) if (t.start >= a && t.end <= b && !STOP.has(t.t) && !inCode.some((c) => t.start >= c.start && t.end <= c.end)) loose.push({ start: t.start, word: t.t });
    consume(a, b);
  };
  const problem = (kind, message, a, b) => {
    problems.push({ kind, message });
    lose(a, b);
  };
  if (whereGroup) {
    groupBy.push(whereGroup);
    const wi = s.search(/(?<![a-z0-9])where(?![a-z0-9])/);
    if (wi >= 0) consume(wi, wi + 5);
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
      const chosenDate = choices["time"] ?? choices[timeText];
      if (chosenDate && several.includes(chosenDate)) timeDim = chosenDate;
      else if (spoken.length === 1) {
        timeDim = spoken[0].d;
        for (const t of spoken[0].toks) consume(t.start, t.end);
        out.interpretation.push(`"${spoken[0].toks[0].t}" -> the period is applied to ${timeDim}`);
      } else return { ...out, status: "ambiguous", reason: "ambiguous_time", clarifications: [{ kind: "dimension", mention: "time", question: `Which date does "${timeText}" mean?`, interpretations: several.map((d) => ({ id: d, label: d })) }] };
    }
    if (!timeDim) return { ...out, status: "unanswerable", reason: "no_time_dimension", missing: [`a time dimension for metric ${metricId} (its source has no date column)`], interpretation: out.interpretation };
    time = { ...time, dimension: timeDim };
    out.definitions.push({ id: "time", kind: "time", definition: `${time.label}: ${time.from} to ${time.to} inclusive on ${timeDim}` });
    out.interpretation.push(`time "${time.kind}" -> ${time.from}..${time.to} (inclusive), resolved by code from now=${opts.now.toISOString().slice(0, 10)}${ont.time?.defaultQuarter ? `; quarters default to ${ont.time.defaultQuarter}` : ""}`);
  }
  const numDims = reach.filter((id) => dimOf(id).type === "number");
  const numDimsAll = Object.keys(ont.dimensions).filter((id) => dimOf(id).type === "number");
  const wordsOf = new Map(numDimsAll.map((id) => [id, dimWords(ont, id)]));
  const allWords = [...new Set([...wordsOf.values()].flat())].sort((a, b) => b.length - a.length);
  const wordRe = allWords.length ? new RegExp(`(?:${allWords.map(escRe).join("|")})(?![a-z0-9])`) : void 0;
  const cons = [];
  {
    const v = view();
    const num = "(\\d+(?:\\.\\d+)?)";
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
    for (const m of v.matchAll(new RegExp(`(?<![a-z0-9.])${num}\\s*(in|mm|cm|ft)(?![a-z0-9])\\s*(${wordRe?.source ?? "(?!)"})`, "g"))) {
      if (cons.some((c) => m.index >= c.start && m.index < c.end)) continue;
      cons.push({ start: m.index, end: m.index + m[0].length, op: "eq", word: "=", strict: false, a: Number(m[1]), unit: m[2], dimWord: m[3] });
    }
    cons.sort((x, y) => x.start - y.start);
  }
  for (const c of cons) if (c.dimWord) c.dims = moreTrusted(prefer(numDims.filter((id) => wordsOf.get(id).includes(c.dimWord)), (x) => x), "dimension", (x) => x, c.dimWord);
  const unreachableWord = (w) => numDimsAll.find((id) => !numDims.includes(id) && wordsOf.get(id).includes(w));
  for (const [i, c] of cons.entries()) {
    if (c.dims?.length) continue;
    const nb = [cons[i + 1], cons[i - 1]].find((x) => x?.dims?.length);
    if (nb) {
      c.dims = nb.dims;
      continue;
    }
    const unitOk = numDims.filter((id) => !c.unit || dimOf(id).unit && UNIT_M[dimOf(id).unit] !== void 0);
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
      const pick2 = choices[phrase] ?? choices[`${c.a}`];
      dim = dims.find((d) => d === pick2);
      if (!dim) {
        out.clarifications.push({ kind: "dimension", mention: phrase, question: `"${phrase}" could apply to more than one measurement. Which one?`, interpretations: dims.map((d) => ({ id: d, label: `${d} (${dimOf(d).unit ?? "no unit"})`, definition: dimOf(d).description })) });
        continue;
      }
    }
    const du = dimOf(dim).unit;
    const conv = (n) => c.unit && du && UNIT_M[c.unit] && UNIT_M[du] && c.unit !== du ? Math.round(n * UNIT_M[c.unit] / UNIT_M[du] * 1e6) / 1e6 : n;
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
  }
  for (const c of cons) consume(c.start, c.end);
  const addGroup = (g) => {
    if (!groupBy.includes(g)) {
      groupBy.push(g);
      out.interpretation.push(`grouped by ${g}`);
      out.definitions.push({ id: g, kind: "dimension", definition: `${dimOf(g).entity}.${dimOf(g).column}` });
    }
  };
  const groupSpans = [];
  {
    const gdims = reach.filter((id) => dimOf(id).type !== "date");
    const gwords = new Map(gdims.map((id) => [id, dimWords(ont, id)]));
    const all = [...new Set([...gwords.values()].flat())].sort((a, b) => b.length - a.length);
    if (all.length) {
      const v = view();
      const re = new RegExp(`(?<![a-z0-9])(?:${BY})\\s+(?:(?:the|a|an)\\s+)?(${all.map(escRe).join("|")})(?![a-z0-9])`, "g");
      for (const m of v.matchAll(re)) {
        const hits = moreTrusted(prefer(gdims.filter((id) => gwords.get(id).includes(m[1])), (x) => x), "dimension", (x) => x, m[1]);
        consume(m.index, m.index + m[0].length);
        groupSpans.push([m.index, m.index + m[0].length]);
        const g = hits.length === 1 ? hits[0] : hits.find((d) => d === (choices[m[1]] ?? choices[`by ${m[1]}`]));
        if (!g) {
          out.clarifications.push({ kind: "dimension", mention: `by ${m[1]}`, question: `Group by which "${m[1]}"?`, interpretations: hits.map((d) => ({ id: d, label: d })) });
          continue;
        }
        addGroup(g);
        for (let end = m.index + m[0].length; ; ) {
          const next = new RegExp(`^\\s*(?:(?:,\\s*)?and\\s+(?:then\\s+)?(?:(?:by|per)\\s+)?|,\\s*)(?:(?:the|a|an)\\s+)?(${all.map(escRe).join("|")})(?![a-z0-9])`).exec(view().slice(end));
          if (!next) break;
          const more = moreTrusted(prefer(gdims.filter((id) => gwords.get(id).includes(next[1])), (x) => x), "dimension", (x) => x, next[1]);
          const h = more.length === 1 ? more[0] : more.find((d) => d === (choices[next[1]] ?? choices[`by ${next[1]}`]));
          consume(end, end + next[0].length);
          groupSpans.push([end, end + next[0].length]);
          end += next[0].length;
          if (h) addGroup(h);
          else out.clarifications.push({ kind: "dimension", mention: `by ${next[1]}`, question: `Group by which "${next[1]}"?`, interpretations: more.map((d) => ({ id: d, label: d })) });
        }
      }
    }
    const entWords = [...new Set(Object.entries(ont.entities).flatMap(([id, e]) => [humanize(id), ...e.synonyms ?? []].map((x) => x.toLowerCase())))].sort((a, b) => b.length - a.length);
    if (entWords.length) for (const m of view().matchAll(new RegExp(`(?<![a-z0-9])(?:${BY})\\s+(?:(?:the|a|an)\\s+)?(${entWords.map(escRe).join("|")})(?![a-z0-9])`, "g"))) {
      const ents = Object.entries(ont.entities).filter(([id, e]) => [humanize(id), ...e.synonyms ?? []].some((x) => x.toLowerCase() === m[1])).map(([id]) => id);
      const names = prefer(gdims.filter((id) => ents.includes(dimOf(id).entity) && dimOf(id).type === "string" && /(^|_)(name|title|label)$/i.test(dimOf(id).column)), (x) => x);
      const from = m.index + m[0].length - m[1].length;
      if (names.length === 1) {
        addGroup(names[0]);
        consume(m.index, m.index + m[0].length);
        groupSpans.push([m.index, m.index + m[0].length]);
      } else {
        for (const t of allToks) if (t.start >= from && t.end <= m.index + m[0].length) loose.push({ start: t.start, word: t.t });
        consume(m.index, m.index + m[0].length);
      }
    }
  }
  const valueDims = reach.filter((id) => linker.has(id));
  const linkedAll = Object.keys(ont.dimensions).filter((id) => linker.has(id) && dimOf(id).type !== "date");
  const mentions = [];
  const byTrust = (hs, text) => new Set(hs.map((h) => h.d)).size > 1 ? moreTrusted(hs, "dimension", (h) => h.d, text) : hs;
  const exactHits = (dims, text) => {
    const hit = (t) => dims.flatMap((d) => linker.lookup(d, t).map((cl) => ({ d, cl })));
    const as = hit(text);
    const last = text.split(" ").pop();
    return as.length || stem(last) === last ? as : hit(text.slice(0, -1));
  };
  const partialHits = (dims, text) => dims.flatMap((d) => linker.lookupPartial(d, text).map((cl) => ({ d, cl })));
  const codeHits = (dims, text) => dims.flatMap((d) => linker.lookupCode(d, text).map((cl) => ({ d, cl })));
  const siblings = (dims) => linkedAll.filter((x) => !dims.includes(x) && dims.some((d) => dimOf(d).column === dimOf(x).column || (dimOf(d).synonyms ?? []).some((w) => (dimOf(x).synonyms ?? []).includes(w))));
  const otherSpellings = (cl) => [...cl.raws].filter((r) => r !== cl.label).length ? ` (also stored as: ${[...cl.raws].filter((r) => r !== cl.label).slice(0, 6).join(", ")})` : "";
  const addExact = (hits, text, start, end, cueStart) => {
    const pick2 = hits.length === 1 ? hits[0] : hits.find((h) => `${h.d}=${h.cl.label}` === choices[text]);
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
  const addPartial = (part, text, words, start, end, cueStart) => {
    const d = part[0].d;
    const labels = [...new Set(part.map((h) => h.cl.label))];
    const note = `"${text}" -> ${d} in [${labels.slice(0, 6).join(", ")}${labels.length > 6 ? ", \u2026" : ""}] (${labels.length} value${labels.length === 1 ? "" : "s"} containing ${words > 1 ? "all of these words" : "this word"}, not an exact match)`;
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
  const codeDims = valueDims.length ? valueDims : [];
  for (const c of codes) {
    const before = s.slice(0, c.start);
    const cue = cues.map((q) => ({ q, m: new RegExp(`(?<![a-z0-9])${escRe(q.phrase)}\\s+(?:(?:is|=|:)\\s*)?$`).exec(before) })).find((x) => x.m && x.q.dims.some((d) => valueDims.includes(d)));
    const dims = cue ? cue.q.dims.filter((d) => valueDims.includes(d)) : codeDims;
    const start = cue ? cue.m.index : c.start;
    const hits = byTrust(prefer(codeHits(dims, c.text), (h) => h.d), c.text);
    if (hits.length) {
      if (cue) consume(start, c.start);
      addExact(hits, c.text, c.start, c.end, cue ? start : void 0);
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
    const elsewhere = codeHits(linkedAll.filter((d) => !valueDims.includes(d)), c.text)[0];
    problem("value", elsewhere && !cue ? `"${original(c.text)}" is a value of ${elsewhere.d}, which metric ${metricId} does not reach` : `no such ${label}: "${original(c.text)}" (a code matches a stored value whole, never in part${named.length ? "" : "; no value-linked definition holds it"})`, start, c.end);
  }
  const claimed = [];
  const entityWordsAll = new Set(Object.keys(ont.entities).flatMap((e) => entityWordsOf(ont, e)));
  const dimWordsAll = new Set(Object.keys(ont.dimensions).flatMap((id) => contentTokens(dimWords(ont, id).join(" "))));
  const gap = /^[\s\-/,&()'’.]*$/;
  const wordOfValue = (t) => !STOP.has(t.t) && !FILLER.has(t.t) && !NEGATORS.has(t.t) && !entityWordsAll.has(stem(t.t)) && !dimWordsAll.has(stem(t.t));
  const plausible = (run) => !!run[0] && wordOfValue(run[0]) && run.some((t) => wordOfValue(t) && !NOT_VALUE.has(t.t));
  const inner = /* @__PURE__ */ new Set(["and", "of"]);
  if (linkedAll.length) for (const cue of cues) for (const m of s.matchAll(new RegExp(`(?<![a-z0-9])${escRe(cue.phrase)}(?![a-z0-9])`, "g"))) {
    const cStart = m.index;
    const cEnd = cStart + cue.phrase.length;
    if (claimed.some(([a, b]) => cStart < b && cEnd > a) || groupSpans.some(([a, b]) => cStart < b && cEnd > a)) continue;
    const here = prefer(cue.dims.filter((d) => valueDims.includes(d)), (x) => x);
    const dims = here.length ? here : cue.dims;
    const lead = /^\s*(?:(?:is|=|:|equals|equal to)\s+|[=:]\s*)?(?:the\s+)?/.exec(s.slice(cEnd))[0].length;
    let ai = allToks.findIndex((t) => t.start >= cEnd + lead);
    if (ai >= 0 && (allToks[ai].t === "a" || allToks[ai].t === "an")) {
      const nx = allToks[ai + 1];
      if (nx && !STOP.has(nx.t) && free(nx.start, nx.end)) ai++;
    }
    const after = [];
    if (ai >= 0) for (let k = ai; k < allToks.length && after.length < 6; k++) {
      const t = allToks[k];
      const prev = after[after.length - 1];
      if (!free(t.start, t.end) || NEGATORS.has(t.t) || !gap.test(s.slice(prev ? prev.end : k === ai ? t.start : cEnd, t.start))) break;
      if (STOP.has(t.t) && !inner.has(t.t) && !(!prev && t.t.length === 1)) break;
      after.push(t);
    }
    const back = [];
    if (cue.suffix) for (let k = allToks.length - 1; k >= 0 && back.length < 6; k--) {
      const t = allToks[k];
      if (t.end > cStart) continue;
      const next = back[0];
      if (!free(t.start, t.end) || NEGATORS.has(t.t) || !gap.test(s.slice(t.end, next ? next.start : cStart))) break;
      if (STOP.has(t.t) && !inner.has(t.t)) break;
      back.unshift(t);
    }
    const text = (ws) => ws.map((w) => w.t).join(" ");
    const ends = (ws) => !STOP.has(ws[ws.length - 1].t) || ws.length === 1;
    const wins = [];
    for (let n = after.length; n >= 1; n--) {
      const w = after.slice(0, n);
      if (ends(w)) wins.push({ toks: w, from: cStart, to: w[n - 1].end, side: "after" });
    }
    for (let n = back.length; n >= 1; n--) {
      const w = back.slice(back.length - n);
      if (!STOP.has(w[0].t)) wins.push({ toks: w, from: w[0].start, to: cEnd, side: "before" });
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
        if (exactWordAt.has(w.toks[0].start) || w.toks.every((t) => STOP.has(t.t) || FILLER.has(t.t) || entityWordsAll.has(stem(t.t)) || dimWordsAll.has(stem(t.t)))) continue;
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
      const stop = run.findIndex((t, i) => i > 0 && STOP.has(t.t));
      value = stop < 0 ? run : run.slice(0, stop);
    } else {
      let i = run.length - 1;
      while (i > 0 && wordOfValue(run[i - 1])) i--;
      value = run.slice(i);
    }
    if (!value.some((t) => !NOT_VALUE.has(t.t))) continue;
    const known = exactHits(linkedAll, text(value));
    if (!here.length) {
      if (known.some((h) => dims.includes(h.d))) problem("value", `"${text(value)}" is a value of ${known[0].d}, which metric ${metricId} does not reach`, run === after ? cStart : value[0].start, run === after ? value[value.length - 1].end : cEnd);
      continue;
    }
    if (known.some((h) => valueDims.includes(h.d) && !here.includes(h.d)) && cue.phrase === "name") continue;
    const from = run === after ? cStart : value[0].start;
    const to = run === after ? value[value.length - 1].end : cEnd;
    problem("value", noSuch(dimLabel(ont, here[0]), text(value), here), from, to);
    claimed.push([from, to]);
  }
  if (valueDims.length) {
    const toks = tokOffsets(view());
    const taken = new Array(toks.length).fill(false);
    for (let n = 4; n >= 1; n--) for (let i = 0; i + n <= toks.length; i++) {
      if (taken.slice(i, i + n).some(Boolean)) continue;
      const win = toks.slice(i, i + n);
      if (win.every((w) => STOP.has(w.t))) continue;
      if (win.every((w) => NEGATORS.has(w.t) || w.t === "t")) continue;
      if (win.some((w, k) => k > 0 && /\S/.test(s.slice(win[k - 1].end, w.start).replace(/[\s\-/,]/g, "")))) continue;
      const text = win.map((w) => w.t).join(" ");
      const hits = byTrust(prefer(exactHits(valueDims, text), (h) => h.d), text);
      if (hits.length) {
        for (let k = i; k < i + n; k++) taken[k] = true;
        consume(win[0].start, win[n - 1].end);
        addExact(hits, text, win[0].start, win[n - 1].end);
        continue;
      }
      if (exactWordAt.has(win[0].start) || win.some((w) => NEGATORS.has(w.t)) || !win.some(wordOfValue)) continue;
      const part = byTrust(prefer(partialHits(valueDims, text), (h) => h.d), text);
      if (!part.length) continue;
      for (let k = i; k < i + n; k++) taken[k] = true;
      consume(win[0].start, win[n - 1].end);
      if (new Set(part.map((h) => h.d)).size === 1) addPartial(part, text, win.length, win[0].start, win[n - 1].end);
      else addExact(part, text, win[0].start, win[n - 1].end);
    }
  }
  for (const t of allToks) if ((t.t === "exactly" || t.t === "exact") && free(t.start, t.end)) {
    let j = allToks.indexOf(t) + 1;
    while (allToks[j] && skippable(allToks[j].t)) j++;
    if (allToks[j] && (mentions.some((m) => m.start === allToks[j].start) || cons.some((c) => c.start <= allToks[j].start && c.end > allToks[j].start))) consume(t.start, t.end);
  }
  const columnFilters = [];
  const need = /* @__PURE__ */ new Set();
  const columnAt = [];
  {
    const open = (t) => free(t.start, t.end) || mentions.some((m) => !m.negated && t.start >= m.start && t.end <= m.end);
    const seq = (at, words) => {
      let k = at;
      let end = -1;
      for (const w of words) {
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
      return end < 0 ? void 0 : { dims, end };
    };
    const where = (d) => `${dimOf(d).entity}.${dimOf(d).column}`;
    const cannot = (dim, why) => `cannot tell what "no ${dimLabel(ont, dim)}" / "with ${dimLabel(ont, dim)}" means: ${why}. It takes a yes/no column (only 0/1, true/false, yes/no, y/n or t/f), or a text or date column that can be empty; or ask with a value`;
    const apply = (noun, start, positive, absent, said) => {
      const own = noun.dims.filter((d) => dimOf(d).entity === metric.base);
      const pool = prefer(own.length ? own : noun.dims, (x) => x);
      const columns = [...new Set(pool.map(where))];
      const words = s.slice(start, noun.end);
      const dim = columns.length === 1 ? pool[0] : pool.find((d) => d === choices[words]);
      const kinds = (dim ? [dim] : pool).map((d) => ({ d, k: linker.columnKind(d) }));
      const unread2 = kinds.filter((x) => !x.k);
      if (unread2.length) {
        for (const x of unread2) need.add(x.d);
        return { why: cannot(pool[0], "the column has not been read") };
      }
      const yesno = kinds.every((x) => x.k.kind === "yesno");
      if (!positive && !absent && !yesno) return "no";
      if (!dim) {
        out.clarifications.push({ kind: "dimension", mention: words, question: `"${said}" could be about more than one column. Which one?`, interpretations: pool.map((d) => ({ id: d, label: d })) });
        return "done";
      }
      const k = linker.columnKind(dim);
      const add = (filter, reading) => {
        columnFilters.push(filter);
        columnAt.push(start);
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
          const r = apply(noun, t.start, false, absent, `${word2} ${s.slice(t.start, noun.end)}`);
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
          handled = true;
          for (let end = m.end; ; ) {
            const nx = mentions.find((x) => !x.negated && x.dim === m.dim && x.start >= end && /^\s*(?:,\s*)?(?:(?:or|and|nor)\s+|,\s*)(?:(?:in|the|by)\s+)*$/.test(s.slice(end, x.start)));
            if (!nx) break;
            nx.negated = true;
            consume(end, nx.start);
            end = nx.end;
          }
          break;
        }
        if (t.t === "have" || t.t === "has") had = true;
        if (NEGATORS.has(t.t) || !free(t.start, t.end) || !skippable(t.t)) break;
      }
      if (handled) {
        consume(first.start, last.end);
        continue;
      }
      const next = why ? void 0 : k >= 0 ? allToks[k] : void 0;
      problem("negation", why || `the negation "${word2}" is not supported here${next ? ` (before "${next.t}")` : ""}: it can be honoured before a value, a yes/no definition, or as "no <definition>"; a definition can also carry the negative phrase itself`, first.start, last.end);
      if (next) loose.push({ start: next.start, word: next.t });
    }
    for (let i = 0; i < allToks.length; i++) {
      const t = allToks[i];
      if (!free(t.start, t.end)) continue;
      if (!(t.t === "with" || t.t === "having" || (t.t === "has" || t.t === "have") && ["that", "which"].includes(allToks[i - 1]?.t ?? ""))) continue;
      let k = i + 1;
      while (allToks[k] && ["a", "an", "the", "any", "some"].includes(allToks[k].t)) k++;
      const n = allToks[k];
      if (!n || !open(n)) continue;
      const noun = nounAt(k);
      if (!noun || valueBeyond(n.start, noun.end)) continue;
      const r = apply(noun, n.start, true, false, s.slice(t.start, noun.end));
      if (r === "done") {
        drop(n.start, noun.end);
        consume(t.start, noun.end);
      } else if (r !== "no") {
        drop(n.start, noun.end);
        problem("presence", r.why, n.start, noun.end);
      }
    }
    for (const m of mentions.filter((x) => x.negated)) {
      for (const n of m.notes) {
        const at = out.interpretation.indexOf(n);
        if (at >= 0) out.interpretation.splice(at, 1);
      }
      m.def.definition = `${m.dim} NOT IN [${m.labels.slice(0, 8).join(", ")}]`;
      out.interpretation.push(`"not ${m.text}" -> ${m.dim} is none of [${m.labels.join(", ")}] (rows with no value are counted)`);
    }
  }
  if (need.size) out.need = [...need];
  for (const t of tokOffsets(view())) {
    if (t.t !== "or") continue;
    const sides = [...mentions.map((m) => ({ start: m.start, end: m.end, dim: m.dim })), ...cons.map((c) => ({ start: c.start, end: c.end, dim: `number ${c.start}` }))];
    const l = sides.filter((x) => x.end <= t.start).sort((a, b) => b.end - a.end)[0];
    const r = sides.filter((x) => x.start >= t.end).sort((a, b) => a.start - b.start)[0];
    if (l && r && l.dim !== r.dim) {
      problems.push({ kind: "or", message: '"or" between two different definitions is not supported (both would have to hold)' });
      loose.push({ start: t.start, word: "or" });
      consume(t.start, t.end);
    }
  }
  const asList = (v) => Array.isArray(v) ? v : [v];
  for (const m of mentions) {
    const op = m.negated ? "neq" : m.labels.length === 1 ? "eq" : "in";
    const f = filters.find((x) => x.dimension === m.dim && (m.negated ? x.op === "neq" : x.op === "eq" || x.op === "in") && typeof asList(x.value)[0] === "string");
    if (f) {
      const all = [.../* @__PURE__ */ new Set([...asList(f.value), ...m.labels])];
      f.value = all;
      if (!m.negated) f.op = "in";
    } else filters.push({ dimension: m.dim, op, value: m.labels.length === 1 ? m.labels[0] : m.labels });
  }
  filters.push(...columnFilters);
  if (out.clarifications.length) return { ...out, status: "ambiguous", reason: "ambiguous_" + out.clarifications[0].kind };
  const usedDims = /* @__PURE__ */ new Set([...filters.map((f) => f.dimension), ...groupBy, ...time?.dimension ? [time.dimension] : []]);
  for (const r of exprRefs(metric.expr)) for (const [id, d] of Object.entries(ont.dimensions)) if (`${d.entity}.${d.column}` === r) usedDims.add(id);
  const usedEntities = /* @__PURE__ */ new Set([metric.base, ...[...usedDims, ...(metric.where ?? []).map((w) => w.dimension)].map((d) => dimOf(d).entity)]);
  for (const jn of joinPath(ont, metricId, new Set(usedEntities)).joins) {
    usedEntities.add(ont.joins[jn].from);
    usedEntities.add(ont.joins[jn].to);
  }
  const usedWords = /* @__PURE__ */ new Set([...[...usedDims].flatMap((id) => contentTokens(dimWords(ont, id).join(" "))), ...[...usedEntities].flatMap((e) => entityWordsOf(ont, e))]);
  const usedRoots = new Set([...usedDims].flatMap((id) => dateColumnWords(dimOf(id).column).filter((w) => /ed$/.test(w)).map(verbRoot)));
  for (const t of tokOffsets(view())) if (t.t === "where") {
    let j = allToks.findIndex((x) => x.start === t.start) + 1;
    while (allToks[j] && free(allToks[j].start, allToks[j].end) && (skippable(allToks[j].t) || usedWords.has(stem(allToks[j].t)))) j++;
    const n = allToks[j];
    if (n && (mentions.some((m) => m.start === n.start || m.cueStart === n.start) || columnAt.includes(n.start) || cons.some((c) => c.start <= n.start && c.end > n.start))) consume(t.start, t.end);
  }
  const rowNouns = new Set(Object.values(ont.dimensions).filter((d) => d.entity === metric.base && /^(item|record|entry)$/i.test(d.column)).map((d) => d.column.toLowerCase()));
  const baseWords = new Set(entityWordsOf(ont, metric.base));
  const rowNoun = (t) => {
    if (!rowNouns.has(stem(t.t))) return false;
    const i = allToks.findIndex((x) => x.start === t.start);
    return i > 0 && baseWords.has(stem(allToks[i - 1].t));
  };
  const left = [...tokOffsets(view()).filter((t) => !STOP.has(t.t) && !FILLER.has(t.t) && !usedWords.has(stem(t.t)) && !usedRoots.has(verbRoot(t.t)) && !rowNoun(t)).map((t) => ({ start: t.start, word: t.t })), ...loose].sort((a, b) => a.start - b.start);
  out.ignored = [...new Set(left.map((x) => x.word))];
  if (out.ignored.length) {
    out.interpretation.push(`ignored words (not part of any definition): ${out.ignored.join(", ")}`);
    if (problems.length) out.problems = problems;
    out.suggestions = nearest(ont, linker, out.ignored, metric.base);
  }
  out.query = { metric: metricId, ...filters.length ? { filters } : {}, ...groupBy.length ? { groupBy } : {}, ...time ? { time } : {} };
  return out;
}

// src/planner.ts
var OPS = ["eq", "in", "gt", "gte", "lt", "lte", "neq", "empty", "present"];
var DATE = /^\d{4}-\d{2}-\d{2}$/;
function validateSemanticQuery(ont, q) {
  const issues = [];
  if (!q || typeof q !== "object") return ["semantic query must be an object"];
  const sq = q;
  const m = ont.metrics[sq.metric];
  if (!m) return [`unknown metric "${String(sq.metric)}"`];
  const reach = new Set(reachableDimensions(ont, sq.metric));
  for (const [i, f] of (sq.filters ?? []).entries()) {
    const d = ont.dimensions[f.dimension];
    if (!d) {
      issues.push(`filters[${i}]: unknown dimension "${f.dimension}"`);
      continue;
    }
    if (!reach.has(f.dimension)) issues.push(`filters[${i}]: dimension ${f.dimension} is not reachable from metric ${sq.metric}`);
    if (!OPS.includes(f.op)) issues.push(`filters[${i}]: bad operator "${String(f.op)}"`);
    if (f.op === "empty" || f.op === "present") continue;
    const vals = f.op === "in" ? Array.isArray(f.value) ? f.value : [NaN] : f.op === "neq" && Array.isArray(f.value) ? f.value : [f.value];
    for (const v of vals) if (typeof v === "boolean" && ["eq", "in", "neq"].includes(f.op) ? false : d.type === "number" ? typeof v !== "number" || !Number.isFinite(v) : d.type === "string" ? typeof v !== "string" : typeof v !== "string" && typeof v !== "number") issues.push(`filters[${i}]: value ${JSON.stringify(v)} does not fit ${d.type} dimension ${f.dimension}`);
    if (d.type === "string" && f.op !== "eq" && f.op !== "in" && f.op !== "neq") issues.push(`filters[${i}]: only eq/in on string dimension ${f.dimension}`);
  }
  for (const g of sq.groupBy ?? []) {
    const d = ont.dimensions[g];
    if (!d) issues.push(`groupBy: unknown dimension "${g}"`);
    else if (!reach.has(g)) issues.push(`groupBy: ${g} is not reachable from metric ${sq.metric}`);
    else if (d.type === "date") issues.push(`groupBy: date dimension ${g} is not supported`);
  }
  if (sq.time) {
    if (sq.time.dimension !== void 0 && m.timeCandidates?.length && !m.timeCandidates.includes(sq.time.dimension)) issues.push(`time.dimension: ${sq.time.dimension} is not one of ${m.timeCandidates.join(", ")}`);
    if (!m.time) issues.push(`metric ${sq.metric} has no time dimension`);
    if (!DATE.test(sq.time.from) || !DATE.test(sq.time.to) || sq.time.from > sq.time.to) issues.push("time: from/to must be YYYY-MM-DD with from <= to");
  }
  if (sq.limit !== void 0 && !(Number.isInteger(sq.limit) && sq.limit >= 1 && sq.limit <= maxRows(ont))) issues.push(`limit: integer 1..${maxRows(ont)}`);
  if (sq.orderBy !== void 0 && !["value_desc", "value_asc", "group"].includes(sq.orderBy)) issues.push("orderBy: value_desc|value_asc|group");
  return issues;
}
var RulePlanner = class {
  name = "rules";
  async plan(i) {
    const q = i.resolution.query;
    if (!q) throw new Error("nothing resolved to plan");
    return { ...q, ...q.groupBy?.length ? { orderBy: "value_desc" } : {} };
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
    const q = i.resolution.query;
    const ont = i.ontology;
    const dims = reachableDimensions(ont, q.metric).map((id) => {
      const d = ont.dimensions[id];
      return { id, type: d.type, ...d.unit ? { unit: d.unit } : {}, ...d.description ? { description: d.description } : {} };
    });
    const payload = { question: i.question, metric: { id: q.metric, definition: metricText(ont, q.metric), unit: ont.metrics[q.metric].unit }, resolvedFilters: q.filters ?? [], resolvedGroupBy: q.groupBy ?? [], resolvedTime: q.time ?? null, allowedDimensions: dims };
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
async function compile(ont, sq, source, linker) {
  const issues = validateSemanticQuery(ont, sq);
  if (issues.length) throw new PlanRefusal("refused", "invalid_query", issues);
  const m = ont.metrics[sq.metric];
  const dim = (id) => ont.dimensions[id];
  const filterDims = (sq.filters ?? []).map((f) => f.dimension);
  const groupBy = sq.groupBy ?? [];
  const metricWhere = m.where ?? [];
  const timeDim = sq.time?.dimension && m.timeCandidates?.includes(sq.time.dimension) ? sq.time.dimension : m.time;
  const extra = new Set([...filterDims, ...groupBy, ...metricWhere.map((w) => w.dimension), ...sq.time && timeDim ? [timeDim] : []].map((d) => dim(d).entity));
  const { joins, unreachable } = joinPath(ont, sq.metric, extra);
  if (unreachable.length) throw new PlanRefusal("refused", "unreachable_entity", unreachable, `no join path from ${m.base} to ${unreachable.join(", ")}`);
  const order = [m.base];
  for (const jn of joins) {
    const j = ont.joins[jn];
    if (!order.includes(j.from)) order.push(j.from);
    if (!order.includes(j.to)) order.push(j.to);
  }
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
    const j = ont.joins[jn];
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
  const have = new Set(await source.tables());
  const missing = [];
  for (const e of order) {
    const t = ont.entities[e].table;
    const want = [...cols.get(e)];
    if (!have.has(t)) {
      missing.push(t, ...want.map((c) => `${t}.${c}`));
      continue;
    }
    const present = new Set(await source.columns(t));
    for (const c of want) if (!present.has(c)) missing.push(`${t}.${c}`);
  }
  if (missing.length) throw new PlanRefusal("unanswerable", "missing_schema", missing, `metric ${sq.metric} needs ${missing.join(", ")}, which this source does not have`);
  for (const e of order) for (const c of cols.get(e)) if (isExcluded(ont, ont.entities[e].table, c)) throw new PlanRefusal("refused", "excluded_column", [`${ont.entities[e].table}.${c}`]);
  const where = new Map(order.map((e) => [e, []]));
  const push = (d, w) => {
    where.get(dim(d).entity).push({ col: dim(d).column, ...w });
  };
  const local = /* @__PURE__ */ new Map();
  const expand = (d, op, value) => {
    if (op === "neq" || op === "empty" || op === "present") {
      const list = op !== "neq" ? [] : Array.isArray(value) ? value : [value];
      const values = linker.has(d) ? [...new Set(list.map(String).flatMap((l) => linker.rawsFor(d, l)))] : list;
      local.set(dim(d).entity, [...local.get(dim(d).entity) ?? [], { col: dim(d).column, op, values }]);
      return;
    }
    if ((op === "eq" || op === "in") && linker.has(d) && (op === "in" ? value : [value]).every((v) => typeof v === "string")) {
      const labels = (op === "in" ? value : [value]).map(String);
      const raws = [...new Set(labels.flatMap((l) => linker.rawsFor(d, l)))];
      push(d, raws.length === 1 ? { op: "eq", value: raws[0] } : { op: "in", value: raws });
    } else push(d, { op, value });
  };
  for (const w of metricWhere) expand(w.dimension, w.op, w.value);
  for (const f of sq.filters ?? []) expand(f.dimension, f.op, f.value);
  if (sq.time && timeDim) {
    const fmt = dim(timeDim).format ?? "iso";
    const lo = fmt === "epoch_ms" ? toMs(sq.time.from) : sq.time.from;
    const hi = fmt === "epoch_ms" ? toMs(exclusiveEnd(sq.time)) : exclusiveEnd(sq.time);
    push(timeDim, { op: "gte", value: lo });
    push(timeDim, { op: "lt", value: hi });
  }
  const cap = maxRows(ont) + 1;
  const steps = [];
  const explain = [];
  const fetchStep = (e) => {
    const table = ont.entities[e].table;
    const columns = [...cols.get(e)].sort();
    const w = where.get(e);
    const sql = renderSelect(table, columns, w, cap);
    const after = local.get(e);
    steps.push({ kind: "fetch", entity: e, table, columns, where: w, limit: cap, sql, ...after ? { local: after } : {} });
    explain.push(`${explain.length + 1}. [pushed down] ${sql}`);
    for (const l of after ?? []) explain.push(`${explain.length + 1}. [in code, after the joins] ${l.op === "empty" ? `keep rows where ${table}.${l.col} has no value` : l.op === "present" ? `keep rows where ${table}.${l.col} has a value` : `drop rows where ${table}.${l.col} is one of ${l.values.map((v) => JSON.stringify(v)).join(", ")} (rows with no value are kept)`}`);
  };
  fetchStep(m.base);
  for (const jn of joins) {
    const j = ont.joins[jn];
    fetchStep(j.to);
    const keys = j.on.map((o) => `${j.from}.${o.left} = ${j.to}.${o.right}${o.normalize ? ` (compared after value-linking normalisation of ${o.normalize})` : ""}`).join(" AND ");
    const text = `JOIN ${j.from} -> ${j.to} ON ${keys}${j.asof ? `; AS-OF: latest ${j.to}.${j.asof.right} <= ${j.asof.left ?? "now (latest overall)"}` : ""} (inner join, in code)`;
    const js = { kind: "join", join: jn, from: j.from, to: j.to, on: j.on, ...j.asof ? { asof: j.asof } : {}, text, reportUnmatched: (where.get(j.to) ?? []).length === 0 };
    steps.push(js);
    explain.push(`${explain.length + 1}. [in code] ${text}`);
  }
  const aggText = `${m.agg.toUpperCase()}(${exprText(m.expr)})${groupBy.length ? ` GROUP BY ${groupBy.join(", ")}` : ""}${sq.orderBy ? ` ORDER BY ${sq.orderBy}` : ""}${sq.limit ? ` LIMIT ${sq.limit}` : ""}`;
  steps.push({ kind: "aggregate", agg: m.agg, ...m.expr !== void 0 ? { expr: m.expr } : {}, groupBy, text: aggText });
  explain.push(`${explain.length + 1}. [in code] ${aggText}`);
  return { metric: sq.metric, base: m.base, steps, explain };
}
function validatePlan(ont, plan) {
  const issues = [];
  const tables = new Set(Object.values(ont.entities).map((e) => e.table));
  for (const s of plan.steps) if (s.kind === "fetch") {
    if (!tables.has(s.table)) issues.push(`table ${s.table} is not in the ontology`);
    if (!s.columns.length) issues.push(`fetch of ${s.table} names no columns`);
    for (const c of [...s.columns, ...s.where.map((w) => w.col), ...(s.local ?? []).map((l) => l.col)]) if (isExcluded(ont, s.table, c)) issues.push(`excluded column ${s.table}.${c}`);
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
    const key = s.groupBy.map((d) => bandOf(ont, d, r[dimCol(d)]) ?? (linker.has(d) ? linker.canonical(d, r[dimCol(d)]) : r[dimCol(d)]));
    const k = JSON.stringify(key);
    let a = acc.get(k);
    if (!a) {
      a = { key, sum: 0, n: 0, min: Infinity, max: -Infinity, distinct: /* @__PURE__ */ new Set() };
      acc.set(k, a);
    }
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
  if (!acc.size && !s.groupBy.length) acc.set("[]", { key: [], sum: 0, n: 0, min: Infinity, max: -Infinity, distinct: /* @__PURE__ */ new Set() });
  const round2 = (x) => Math.round(x * 1e6) / 1e6;
  const groups = [...acc.values()].map((a) => ({ key: a.key, n: a.n, value: s.agg === "sum" ? round2(a.sum) : s.agg === "count" ? a.n : s.agg === "count_distinct" ? a.distinct.size : !a.n ? null : s.agg === "avg" ? round2(a.sum / a.n) : s.agg === "min" ? a.min : a.max }));
  return { groups, nullSkipped };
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
  const run = async () => {
    const warnings = [];
    const fetched = {};
    const pending = /* @__PURE__ */ new Map();
    let rows = [];
    let joined = 0;
    const later = [];
    const blank = (v) => v === null || v === void 0 || v === "";
    for (const s of plan.steps) {
      if (s.kind === "fetch") {
        const raw = await source.fetch(s.table, { columns: s.columns, where: s.where, limit: s.limit, signal: ctl.signal });
        if (raw.length > maxRows(ont)) throw new PlanRefusal("refused", "row_cap", [s.table], `${s.table} returned more than the ${maxRows(ont)}-row cap; add filters`);
        fetched[s.table] = raw.length;
        for (const l of s.local ?? []) later.push({ ...l, col: `${s.entity}.${l.col}` });
        const pre = raw.map((r) => {
          const o = {};
          for (const c of s.columns) o[`${s.entity}.${c}`] = r[c];
          return o;
        });
        if (s.entity === plan.base) rows = pre;
        else pending.set(s.entity, pre);
      } else if (s.kind === "join") {
        const r = join(rows, pending.get(s.to) ?? [], s, linker);
        rows = r.rows;
        joined = rows.length;
        if (r.unmatched && s.reportUnmatched) warnings.push(`${r.unmatched} ${s.from} row(s) had no matching ${s.to} row (join dropped them) - check the ${s.to} data for gaps`);
        else if (r.unmatched && s.asof) warnings.push(`${r.unmatched} ${s.from} row(s) had no ${s.to} row effective on or before their date`);
      } else {
        if (later.length) {
          rows = rows.filter((r) => later.every((l) => l.op === "empty" ? blank(r[l.col]) : l.op === "present" ? !blank(r[l.col]) : blank(r[l.col]) || !l.values.some((v) => String(v) === String(r[l.col]))));
          if (joined) joined = rows.length;
        }
        const a = aggregate(rows, s, linker, ont);
        if (a.nullSkipped) warnings.push(`${a.nullSkipped} row(s) had a missing/non-numeric value in the metric expression and were skipped`);
        return { groups: a.groups, warnings, fetched, rowsJoined: later.length ? rows.length : joined || rows.length };
      }
    }
    throw new Error("plan has no aggregate step");
  };
  try {
    return await Promise.race([run(), timeout]);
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
      const o = {};
      for (const k of Object.keys(x).sort()) {
        const y = x[k];
        if (y !== void 0) o[k] = norm(y);
      }
      return o;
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
  for (const s of plan.steps) if (s.kind === "fetch") add("entity", s.entity);
  add("metric", sq.metric);
  const dims = [...(sq.filters ?? []).map((f) => f.dimension), ...sq.groupBy ?? [], ...(m.where ?? []).map((w) => w.dimension), ...sq.time && m.time ? [sq.time.dimension && m.timeCandidates?.includes(sq.time.dimension) ? sq.time.dimension : m.time] : []];
  const joinsUsed = plan.steps.filter((s) => s.kind === "join").map((s) => s.join);
  for (const jn of joinsUsed) for (const o of ont.joins[jn].on) if (o.normalize) dims.push(o.normalize);
  for (const d of dims) if (ont.dimensions[d]) add("dimension", d);
  for (const jn of joinsUsed) add("join", jn);
  return out;
}
function sourcesOfPlan(ont, plan, sq, fallback) {
  const fetches = plan.steps.filter((s) => s.kind === "fetch");
  return { ...tablesColumns(fetches), joins: plan.steps.filter((s) => s.kind === "join").map((s) => s.join), definitions: definitionsOfPlan(ont, plan, sq, fallback), ontologyRevision: ontologyRevision(ont), ontologyHash: ontologyHash(ont) };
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
function droppedAnswer(r) {
  const problems = r.problems ?? [];
  const reason = problems.some((p) => p.kind === "value") ? "unknown_value" : problems.some((p) => p.kind === "negation") ? "negation_not_supported" : "dropped_words";
  const missing = problems.length ? problems.map((p) => p.message) : [`a definition for ${r.ignored.map((w) => `"${w}"`).join(", ")}`];
  const summary = `Cannot answer: ${problems.length ? problems.map((p) => p.message).join("; ") : `no definition for ${r.ignored.map((w) => `"${w}"`).join(", ")}`}. Not used: ${r.ignored.join(", ")}. No figure is given, because it would answer a different question.${r.suggestions?.length ? " " + r.suggestions.join(" ") : ""}`;
  return { status: "unanswerable", reason, missing, droppedWords: [...r.ignored], partial: true, ignored: [...r.ignored], summary };
}
var OntologyEngine = class {
  constructor(o) {
    this.o = o;
    this.pendingOnce = [...o.onceNotices ?? []];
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
  nowOverride;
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
    this.ready ??= (async () => {
      this.guarded.purpose = "values";
      try {
        await this.linker.build(this.guarded);
      } finally {
        this.guarded.purpose = "answer";
      }
    })();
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
  record(question, a, before, ctx = {}) {
    if (this.o.unreviewed) {
      const w = unreviewedWarning(this.o.unreviewed.source);
      a.warnings = [w, ...a.warnings.filter((x) => x !== w)];
      a.unreviewed = true;
    }
    const extra = [...this.o.notices ?? [], ...this.pendingOnce.splice(0)];
    if (extra.length) a.warnings = [...a.warnings, ...extra.filter((x) => !a.warnings.includes(x))];
    for (const d of a.definitionsUsed) {
      const t = this.trustOfUsed(d);
      if (t) d.trust = t;
      else if (d.kind === "time" && a.semanticQuery?.metric) {
        const td = a.semanticQuery.time?.dimension ?? this.ontology.metrics[a.semanticQuery.metric]?.time;
        if (td && this.ontology.dimensions[td]) d.trust = trustOf(this.ontology, "dimension", td, this.fallbackTrust);
      }
    }
    const log = this.guarded.log.slice(before);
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
    this.audit.push(e);
    if (this.o.auditFile) {
      try {
        appendJsonl(this.o.auditFile, e);
      } catch {
      }
    }
    return a;
  }
  /** `allowPartial` (0.2.1, default off): answer even though words of the question were not used (`partial` / `ignored` name them), as 0.2.0 did */
  async ask(question, opts = {}) {
    const before = this.guarded.log.length;
    const cx = { ...opts.choices ? { choices: opts.choices } : {}, ...opts.allowPartial ? { allowPartial: true } : {}, kind: "ask" };
    try {
      await this.init();
    } catch (e) {
      return this.record(question, { ...empty(), status: "refused", question, reason: "source_error", summary: `Could not read the data source: ${e.message}` }, before, cx);
    }
    const read = () => resolve(question, this.ontology, this.linker, { now: this.now(), defaultTrust: this.fallbackTrust, ...opts.choices ? { choices: opts.choices } : {} });
    this.linker.forget(true);
    let r = read();
    for (let i = 0; i < 3 && r.need?.length; i++) {
      await this.linker.classify(this.guarded, r.need);
      r = read();
    }
    const base = { ...empty(), question, interpretation: r.interpretation, definitionsUsed: r.definitions };
    if (r.status === "refused") return this.record(question, { ...base, status: "refused", reason: r.reason ?? "refused", summary: `Refused: ${r.interpretation[0] ?? "this question cannot be run"}` }, before, cx);
    if (r.status === "ambiguous") return this.record(question, { ...base, status: "ambiguous", reason: r.reason ?? "ambiguous", clarifications: r.clarifications, summary: r.clarifications.map((c) => `${c.question} ${c.interpretations.map((i) => `[${i.id}] ${i.label}`).join(" | ")}`).join(" ") }, before, cx);
    if (r.status === "unanswerable") return this.record(question, { ...base, status: "unanswerable", reason: r.reason ?? "unanswerable", missing: r.missing, ...r.reason === "no_metric" && r.ignored.length ? { unmatchedWords: r.ignored } : {}, summary: `Cannot answer: missing ${r.missing.join("; ")}.${r.interpretation[0] ? " " + r.interpretation[0] : ""}` }, before, cx);
    if (r.ignored.length && !opts.allowPartial) return this.record(question, { ...base, ...droppedAnswer(r) }, before, cx);
    let sq;
    try {
      sq = await this.planner.plan({ question, resolution: r, ontology: this.ontology, linker: this.linker });
    } catch (e) {
      return this.record(question, { ...base, status: "refused", reason: "plan_failed", summary: `Planning failed: ${e.message}` }, before, cx);
    }
    return this.finish(question, sq, r, before, cx);
  }
  /** run a SemanticQuery directly (the data_sql surface) */
  async run(sq) {
    const before = this.guarded.log.length;
    const issues = validateSemanticQuery(this.ontology, sq);
    if (issues.length) return this.record(null, { ...empty(), status: "refused", reason: "invalid_query", summary: `Invalid semantic query: ${issues.join("; ")}` }, before, { kind: "query" });
    try {
      await this.init();
    } catch (e) {
      return this.record(null, { ...empty(), status: "refused", reason: "source_error", summary: `Could not read the data source: ${e.message}` }, before, { kind: "query" });
    }
    const defs = [{ id: sq.metric, kind: "metric", definition: metricText(this.ontology, sq.metric) }];
    for (const f of sq.filters ?? []) defs.push({ id: f.dimension, kind: "dimension", definition: `${this.ontology.dimensions[f.dimension].entity}.${this.ontology.dimensions[f.dimension].column}` });
    if (sq.time) defs.push({ id: "time", kind: "time", definition: `${sq.time.label}: ${sq.time.from} to ${sq.time.to} inclusive` });
    const r = { status: "resolved", clarifications: [], missing: [], interpretation: [], definitions: defs, ignored: [], query: sq };
    return this.finish(null, sq, r, before, { kind: "query" });
  }
  async finish(question, sq, r, before, cx = {}) {
    const ont = this.ontology;
    const m = ont.metrics[sq.metric];
    const base = { ...empty(), status: "ok", ...question ? { question } : {}, interpretation: r.interpretation, definitionsUsed: [...r.definitions], semanticQuery: sq, summary: "" };
    try {
      const plan = await compile(ont, sq, this.guarded, this.linker);
      base.explain = plan.explain;
      const unrevJoins = [];
      for (const s of plan.steps) if (s.kind === "join") {
        const j = ont.joins[s.join];
        const keys = j.on.map((x) => `${x.left}=${x.right}`).join(",");
        base.definitionsUsed.push({ id: s.join, kind: "join", definition: `${j.from} -> ${j.to} on ${keys}${j.asof ? ` as-of ${j.asof.right}` : ""}${j.unreviewed ? " (PROPOSED by the draft, UNREVIEWED)" : ""}` });
        if (j.unreviewed) unrevJoins.push(`${j.from} -> ${j.to} on ${keys}`);
      }
      const bad = validatePlan(ont, plan);
      if (bad.length) return this.record(question, { ...base, status: "refused", reason: "plan_rejected", summary: `Plan rejected: ${bad.join("; ")}` }, before, cx);
      const res = await execute(ont, plan, this.guarded, this.linker);
      base.warnings = [...res.warnings, ...this.linker.problems];
      if (unrevJoins.length) {
        base.unreviewedJoins = unrevJoins;
        base.warnings.unshift(`UNREVIEWED JOIN: this answer uses ${unrevJoins.length === 1 ? "a join" : "joins"} the draft proposed from a shared column and nobody has confirmed (${unrevJoins.join("; ")}). If the key repeats in the joined table the figure can count rows more than once. Check it in the draft and delete the "unreviewed": true line from the join once it is right.`);
      }
      const gdims = sq.groupBy ?? [];
      const unit = m.unit;
      let groups = res.groups;
      const ord = sq.orderBy ?? (gdims.length ? "value_desc" : void 0);
      if (ord === "value_desc") groups = [...groups].sort((a, b) => (b.value ?? -Infinity) - (a.value ?? -Infinity));
      else if (ord === "value_asc") groups = [...groups].sort((a, b) => (a.value ?? Infinity) - (b.value ?? Infinity));
      else if (ord === "group") groups = [...groups].sort((a, b) => JSON.stringify(a.key).localeCompare(JSON.stringify(b.key)));
      if (sq.limit) groups = groups.slice(0, sq.limit);
      base.columns = [...gdims.map((d) => ({ name: d, ...ont.dimensions[d].unit ? { unit: ont.dimensions[d].unit } : {} })), { name: sq.metric, ...unit ? { unit } : {} }];
      for (const c of base.columns) if (c.unit) base.units[c.name] = c.unit;
      base.rows = groups.map((g) => {
        const o = {};
        gdims.forEach((d, i) => {
          o[d] = g.key[i];
        });
        o[sq.metric] = g.value;
        return o;
      });
      if (sq.time) base.interpretedTime = { from: sq.time.from, to: sq.time.to, kind: sq.time.kind, label: sq.time.label };
      const label = m.label ?? sq.metric.replace(/_/g, " ");
      const flt = (sq.filters ?? []).map((f) => f.op === "empty" ? `${f.dimension} is empty` : f.op === "present" ? `${f.dimension} is not empty` : `${f.dimension} ${{ eq: "=", in: "in", gt: ">", gte: ">=", lt: "<", lte: "<=", neq: "!=" }[f.op]} ${JSON.stringify(f.value)}`).join(", ");
      const scope = `${flt ? ` where ${flt}` : ""}${sq.time ? ` during ${sq.time.from}..${sq.time.to} (${sq.time.kind})` : ""}`;
      base.summary = gdims.length ? `${label}${scope}, by ${gdims.join(", ")}: ${base.rows.length} group(s)${base.rows[0] ? `; highest ${gdims.map((d) => String(base.rows[0][d])).join(" / ")} = ${formatValue(groups[0].value, unit)}` : ""}.` : `${label}${scope} = ${formatValue(groups[0]?.value ?? null, unit)} (from ${res.rowsJoined} row(s)).`;
      if (r.ignored.length) {
        base.partial = true;
        base.ignored = [...r.ignored];
        base.warnings = [`PARTIAL: these words of the question were not used by any definition: ${r.ignored.join(", ")}. The figure answers the question without them; rephrase, or check the interpretation.`, ...base.warnings];
      }
      return this.record(question, base, before, { ...cx, sources: sourcesOfPlan(ont, plan, sq, this.fallbackTrust) });
    } catch (e) {
      if (e instanceof PlanRefusal) return this.record(question, { ...base, status: e.status, reason: e.reason, missing: e.missing, summary: e.status === "unanswerable" ? `Cannot answer: missing ${e.missing.join(", ")}. ${e.message}` : `Refused: ${e.message}` }, before, cx);
      return this.record(question, { ...base, status: "refused", reason: "source_error", summary: `The data source failed: ${e.message}` }, before, cx);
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
  async columns(table) {
    return this.db.prepare(`PRAGMA table_info(${ident(table)})`).all().map((r) => r.name);
  }
  async distinct(table, column, limit) {
    const c = ident(column);
    return this.db.prepare(`SELECT DISTINCT ${c} AS v FROM ${ident(table)} ORDER BY ${c} LIMIT ${Math.max(1, Math.floor(limit))}`).all().map((r) => r.v);
  }
  async columnType(table, column) {
    return this.db.prepare(`PRAGMA table_info(${ident(table)})`).all().find((r) => r.name === column)?.type || void 0;
  }
  async fetch(table, opts = {}) {
    const params = [];
    const conds = (opts.where ?? []).map((w) => {
      const c = ident(w.col);
      if (w.op === "in") {
        const vs = w.value;
        if (!vs.length) return "0";
        params.push(...vs);
        return `${c} IN (${vs.map(() => "?").join(",")})`;
      }
      params.push(w.value);
      return `${c} ${SYM2[w.op]} ?`;
    });
    const cols = opts.columns?.length ? opts.columns.map(ident).join(", ") : "*";
    const sql = `SELECT ${cols} FROM ${ident(table)}${conds.length ? " WHERE " + conds.join(" AND ") : ""}${opts.limit !== void 0 ? ` LIMIT ${Math.max(0, Math.floor(opts.limit))}` : ""}`;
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
  const bare = s.replace(/'(?:[^']|'')*'/g, "''");
  if (bare.includes(";")) throw new StdbError("refused", "multiple statements are not allowed");
  if (/\b(insert|update|delete|drop|alter|create|truncate|grant|revoke|call|exec|execute|replace|attach|pragma)\b/i.test(bare)) throw new StdbError("refused", "write / DDL keywords are not allowed");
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
    const r = await this.sql(`SELECT COUNT(*) AS n FROM ${ident(table)}${w}`);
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
    const r = await this.sql(`SELECT * FROM ${ident(table)} LIMIT 0`);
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
  const key = p.apiKeyEnv ? process.env[p.apiKeyEnv] : void 0;
  return new ModelPlanner({ baseUrl: p.baseUrl, model: p.model, ...key ? { apiKey: key } : {} });
}
async function openEngine(name, cfg = loadConfig(), o = {}) {
  const id = name ?? pickSource(cfg, o.cwd).name;
  const entry = id ? cfg.sources[id] : void 0;
  if (!id || !entry) throw new Error(`unknown data source "${name ?? ""}"; configured: ${Object.keys(cfg.sources).join(", ") || "(none)"}${Object.keys(cfg.sources).length ? "" : " \u2014 connect one with: nexus-ontology connect --sqlite <file> | --stdb <database>"}`);
  const stale = typeof entry.reviewed === "boolean" && entry.ontology ? await (await import("./setup-IIA22PZV.js")).refreshStaleDraft(id, entry, { env: o.env ?? process.env, ...o.cwd ? { cwd: o.cwd } : {} }) : {};
  const src = await openSource(entry.source);
  const ontology = o.ontology ?? (entry.ontology ? loadOntology(entry.ontology) : src.ontology);
  if (!ontology) throw new Error(`source "${id}" needs an "ontology" file`);
  const now = entry.now ? new Date(entry.now) : src.now;
  const auditFile = o.audit === false || truthy((o.env ?? process.env)["ONTOLOGY_READONLY"]) && !cfg.auditFile ? void 0 : auditFileFor(cfg, entry, o.env ?? process.env);
  return new OntologyEngine({ ontology, source: src.source, planner: plannerFromConfig(cfg), sourceName: id, ...now ? { now } : {}, ...auditFile ? { auditFile } : {}, ...entry.reviewed === false ? { unreviewed: { source: id } } : {}, ...stale.notice ? { notices: [stale.notice] } : {}, ...stale.once ? { onceNotices: [stale.once] } : {} });
}

export {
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
  STOP,
  FILLER,
  editDistance,
  stem,
  contentTokens,
  unreviewedWarning,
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
//# sourceMappingURL=chunk-JC6H4H2O.js.map
