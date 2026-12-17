// src/config.ts
import fs5 from "node:fs";
import os2 from "node:os";
import path3 from "node:path";

// src/util.ts
var STOP = /* @__PURE__ */ new Set(["the", "a", "an", "of", "in", "on", "at", "for", "to", "and", "or", "with", "was", "were", "is", "are", "be", "by", "per", "what", "which", "how", "much", "many", "show", "me", "give", "tell", "total", "sum", "all", "that", "those", "these", "this", "than", "from", "it", "our", "we", "did", "do", "does", "any", "have", "has", "had", "there"]);
var FILLER = /* @__PURE__ */ new Set(["done", "made", "did", "do", "does", "have", "has", "had", "there", "any", "all", "please", "show", "give", "list", "tell", "ever", "so", "far", "now", "currently", "can", "could", "would", "you", "we", "i", "there", "been", "being", "get", "got", "find", "need", "want", "know", "let"]);
function preprocess(q) {
  return q.toLowerCase().replace(/(\d),(?=\d{3}\b)/g, "$1").replace(/(\d)\s*(?:"|”|″|''|inches|inch)(?![a-z])/g, "$1 in ").replace(/(\d)\s*(?:millimeters?|millimetres?)\b/g, "$1 mm ").replace(/\b(inches|inch)\b/g, "in").replace(/>=/g, " at least ").replace(/<=/g, " at most ").replace(/>/g, " over ").replace(/</g, " under ");
}
var tokenize = (s) => s.match(/[a-z0-9]+(?:\.[0-9]+)?/g) ?? [];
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
  async fetch(table, opts = {}) {
    if (!opts.columns?.length) throw new Error("refused: fetch must name its columns (no SELECT *)");
    this.check(table, [...opts.columns, ...(opts.where ?? []).map((w) => w.col)]);
    const rows = await this.inner.fetch(table, opts);
    this.log.push({ table, columns: [...opts.columns], sql: renderSelect(table, opts.columns, opts.where, opts.limit), rows: rows.length, purpose: this.purpose });
    return rows;
  }
};

// src/linker.ts
var Linker = class {
  constructor(ont) {
    this.ont = ont;
    for (const [id, d] of Object.entries(ont.dimensions)) if (d.values) this.idx.set(id, this.seed(id, d.values.canonical ?? {}, d.values.normalize?.strip ?? []));
  }
  idx = /* @__PURE__ */ new Map();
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
var tokOffsets = (s) => [...s.matchAll(/[a-z0-9]+(?:\.[0-9]+)?/g)].map((m) => ({ t: m[0], start: m.index, end: m.index + m[0].length }));
var humanize = (s) => s.replace(/_/g, " ");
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
var escRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
function dimWords(ont, id) {
  const d = ont.dimensions[id];
  return [...d.synonyms ?? [], ...d.bands ? [] : [humanize(d.column).replace(/ (in|mm|cm|ft)$/, "")]].map((x) => x.toLowerCase());
}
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
function resolve(question, ont, linker, opts) {
  const out = { status: "resolved", clarifications: [], missing: [], interpretation: [], definitions: [], ignored: [] };
  const ref = checkRefusal(question, ont);
  if (ref) return { ...out, status: "refused", reason: ref.reason, interpretation: [ref.detail] };
  const s = preprocess(question);
  const mask = new Array(s.length).fill(false);
  const consume = (a, b) => {
    for (let i = Math.max(0, a); i < Math.min(s.length, b); i++) mask[i] = true;
  };
  const view = () => [...s].map((c, i) => mask[i] ? " " : c).join("");
  const choices = opts.choices ?? {};
  const dt = opts.defaultTrust ?? "reviewed";
  const moreTrusted = (xs, kind, id, word) => {
    if (xs.length < 2) return xs;
    const best = Math.max(...xs.map((x) => trustRank(trustOf(ont, kind, id(x), dt))));
    const top2 = xs.filter((x) => trustRank(trustOf(ont, kind, id(x), dt)) === best);
    if (top2.length < xs.length) out.interpretation.push(`"${word}" fits ${xs.map((x) => `${kind} ${id(x)} (${trustOf(ont, kind, id(x), dt)})`).join(" and ")}: the more trusted ${top2.length === 1 ? "definition was" : "definitions were"} used (certified > reviewed > draft)`);
    return top2;
  };
  let time;
  {
    const v = view();
    const tm = parseTime(v, ont.time, opts.now);
    if (tm) {
      const i = v.indexOf(tm.matched);
      consume(i, i + tm.matched.length);
      time = tm.range;
    }
  }
  const toks0 = tokOffsets(view());
  const stems = toks0.map((t) => STOP.has(t.t) ? "" : stem(t.t));
  const cands = [];
  for (const [id, m] of Object.entries(ont.metrics)) {
    let best;
    for (const syn of [...m.synonyms, humanize(id), ...m.label ? [m.label] : []]) {
      const ct = contentTokens(syn);
      if (!ct.length) continue;
      const pos = ct.map((c) => stems.flatMap((x, i) => x === c ? [i] : []));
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
        const c = { id, score: ct.length, span, idx };
        if (!best || c.score > best.score || c.score === best.score && c.span < best.span) best = c;
      }
    }
    if (best) cands.push(best);
  }
  const top = Math.max(0, ...cands.map((c) => c.score));
  const tiedAll = cands.filter((c) => c.score === top);
  const unmatched = [...new Set(toks0.map((t) => t.t).filter((t) => !STOP.has(t) && !/^\d/.test(t) && !["tube", "tubes", "part", "parts", "what", "was", "were"].includes(t)))];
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
  } else if (/(?<![a-z0-9])how much(?![a-z0-9])/.test(s) && !/(?<![a-z0-9])how many(?![a-z0-9])/.test(s)) {
    const w = whereOf(ont, metric.base, s, choices);
    if (w?.clarification) return { ...out, status: "ambiguous", reason: "ambiguous_where", clarifications: [w.clarification], interpretation: out.interpretation };
    if (w?.dimension) whereGroup = w.dimension;
    else if (w?.note) out.interpretation.push(w.note);
  }
  for (const i of chosen.idx) consume(toks0[i].start, toks0[i].end);
  out.definitions.push({ id: metricId, kind: "metric", definition: metricText(ont, metricId) });
  if (picked) out.interpretation.push(`"${mention}" interpreted as metric ${metricId} (your choice)`);
  const others = cands.filter((c) => c.id !== metricId && !tiedAll.some((t) => t.id === c.id));
  if (others.length) out.interpretation.push(`also matched but not used (one metric per question): ${others.map((c) => c.id).join(", ")}`);
  const reach = reachableDimensions(ont, metricId);
  const dimOf = (id) => ont.dimensions[id];
  const sure = new Set(reachableDimensions(ont, metricId, { reviewedOnly: true }));
  const prefer = (xs, id) => {
    const f = xs.filter((x) => sure.has(id(x)));
    return f.length ? f : xs;
  };
  const filters = [];
  const groupBy = [];
  if (whereGroup) {
    groupBy.push(whereGroup);
    const wi = s.search(/(?<![a-z0-9])where(?![a-z0-9])/);
    if (wi >= 0) consume(wi, wi + 5);
    out.interpretation.push(`"where" -> grouped by ${whereGroup}`);
    out.definitions.push({ id: whereGroup, kind: "dimension", definition: `${dimOf(whereGroup).entity}.${dimOf(whereGroup).column}` });
  }
  if (time) {
    if (!metric.time) return { ...out, status: "unanswerable", reason: "no_time_dimension", missing: [`a time dimension for metric ${metricId} (its source has no date column)`], interpretation: out.interpretation };
    time = { ...time, dimension: metric.time };
    out.definitions.push({ id: "time", kind: "time", definition: `${time.label}: ${time.from} to ${time.to} inclusive on ${metric.time}` });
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
      const word = m[1];
      const spec = CMP.find((c2) => c2[0] === word);
      if (spec[1] === "between" && m[4] === void 0) continue;
      if (spec[1] !== "between" && m[4] !== void 0) {
      }
      const start = m.index;
      let end = start + m[0].length;
      const c = { start, end, op: spec[1], word, strict: spec[2], a: Number(m[2]), unit: m[3] ?? m[5] };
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
  {
    const gdims = reach.filter((id) => dimOf(id).type !== "date");
    const gwords = new Map(gdims.map((id) => [id, dimWords(ont, id)]));
    const all = [...new Set([...gwords.values()].flat())].sort((a, b) => b.length - a.length);
    if (all.length) {
      const v = view();
      const re = new RegExp(`(?<![a-z0-9])(?:grouped by|group by|split by|broken down by|broken out by|for each|for every|by each|by|per|each|every)\\s+(${all.map(escRe).join("|")})(?![a-z0-9])`, "g");
      for (const m of v.matchAll(re)) {
        const hits = moreTrusted(prefer(gdims.filter((id) => gwords.get(id).includes(m[1])), (x) => x), "dimension", (x) => x, m[1]);
        consume(m.index, m.index + m[0].length);
        let g = hits.length === 1 ? hits[0] : hits.find((d) => d === (choices[m[1]] ?? choices[`by ${m[1]}`]));
        if (!g) {
          out.clarifications.push({ kind: "dimension", mention: `by ${m[1]}`, question: `Group by which "${m[1]}"?`, interpretations: hits.map((d) => ({ id: d, label: d })) });
          continue;
        }
        if (!groupBy.includes(g)) {
          groupBy.push(g);
          out.interpretation.push(`grouped by ${g}`);
          out.definitions.push({ id: g, kind: "dimension", definition: `${dimOf(g).entity}.${dimOf(g).column}` });
        }
      }
    }
  }
  const valueDims = reach.filter((id) => linker.has(id));
  if (valueDims.length) {
    const toks = tokOffsets(view());
    const taken = new Array(toks.length).fill(false);
    for (let n = 4; n >= 1; n--) for (let i = 0; i + n <= toks.length; i++) {
      if (taken.slice(i, i + n).some(Boolean)) continue;
      const win = toks.slice(i, i + n);
      if (win.every((w) => STOP.has(w.t))) continue;
      if (win.some((w, k) => k > 0 && /\S/.test(s.slice(win[k - 1].end, w.start).replace(/[\s\-/,]/g, "")))) continue;
      const text = win.map((w) => w.t).join(" ");
      const byTrust = (hs) => new Set(hs.map((h) => h.d)).size > 1 ? moreTrusted(hs, "dimension", (h) => h.d, text) : hs;
      let hits = byTrust(prefer(valueDims.flatMap((d) => linker.lookup(d, text).map((cl) => ({ d, cl }))), (h) => h.d));
      if (!hits.length) {
        const part = byTrust(prefer(valueDims.flatMap((d) => linker.lookupPartial(d, text).map((cl) => ({ d, cl }))), (h) => h.d));
        if (!part.length) continue;
        if (new Set(part.map((h) => h.d)).size === 1) {
          const d = part[0].d;
          const labels = [...new Set(part.map((h) => h.cl.label))];
          for (let k = i; k < i + n; k++) taken[k] = true;
          consume(win[0].start, win[n - 1].end);
          const f2 = filters.find((x) => x.dimension === d && (x.op === "eq" || x.op === "in") && typeof (Array.isArray(x.value) ? x.value[0] : x.value) === "string");
          if (f2) {
            f2.value = [.../* @__PURE__ */ new Set([...Array.isArray(f2.value) ? f2.value : [f2.value], ...labels])];
            f2.op = "in";
          } else filters.push({ dimension: d, op: labels.length === 1 ? "eq" : "in", value: labels.length === 1 ? labels[0] : labels });
          out.interpretation.push(`"${text}" -> ${d} in [${labels.slice(0, 6).join(", ")}${labels.length > 6 ? ", \u2026" : ""}] (${labels.length} value${labels.length === 1 ? "" : "s"} containing ${win.length > 1 ? "all of these words" : "this word"}, not an exact match)`);
          out.definitions.push({ id: `${d}~${text}`, kind: "value", definition: `${d} values containing "${text}": ${labels.slice(0, 8).join(", ")}` });
          continue;
        }
        hits = part;
      }
      for (let k = i; k < i + n; k++) taken[k] = true;
      consume(win[0].start, win[n - 1].end);
      let pick2 = hits.length === 1 ? hits[0] : hits.find((h) => `${h.d}=${h.cl.label}` === choices[text]);
      if (!pick2) {
        out.clarifications.push({ kind: "value", mention: text, question: `"${text}" matches more than one value. Which do you mean?`, interpretations: hits.map((h) => ({ id: `${h.d}=${h.cl.label}`, label: `${h.cl.label} (${h.d})` })) });
        continue;
      }
      const f = filters.find((x) => x.dimension === pick2.d && (x.op === "eq" || x.op === "in") && typeof (Array.isArray(x.value) ? x.value[0] : x.value) === "string");
      if (f) {
        f.value = [.../* @__PURE__ */ new Set([...Array.isArray(f.value) ? f.value : [f.value], pick2.cl.label])];
        f.op = "in";
      } else filters.push({ dimension: pick2.d, op: "eq", value: pick2.cl.label });
      out.interpretation.push(`"${text}" -> ${pick2.d} = ${pick2.cl.label}${[...pick2.cl.raws].filter((r) => r !== pick2.cl.label).length ? ` (also stored as: ${[...pick2.cl.raws].filter((r) => r !== pick2.cl.label).slice(0, 6).join(", ")})` : ""}`);
      out.definitions.push({ id: `${pick2.d}=${pick2.cl.label}`, kind: "value", definition: `${pick2.d} IN [${[...pick2.cl.raws].slice(0, 8).join(", ")}]` });
    }
  }
  if (out.clarifications.length) return { ...out, status: "ambiguous", reason: "ambiguous_" + out.clarifications[0].kind };
  const entityWords = new Set(Object.values(ont.entities).flatMap((e) => contentTokens([e.table, ...e.synonyms ?? []].join(" "))));
  const dimWordSet = new Set(Object.keys(ont.dimensions).flatMap((id) => contentTokens(dimWords(ont, id).join(" "))));
  out.ignored = [...new Set(tokOffsets(view()).map((t) => t.t).filter((t) => !STOP.has(t) && !/^\d/.test(t) && !FILLER.has(t) && !entityWords.has(stem(t)) && !dimWordSet.has(stem(t)) && !["tube", "tubes", "part", "parts", "cost", "costs"].includes(t)))];
  if (out.ignored.length) out.interpretation.push(`ignored words (not part of any definition): ${out.ignored.join(", ")}`);
  out.query = { metric: metricId, ...filters.length ? { filters } : {}, ...groupBy.length ? { groupBy } : {}, ...time ? { time } : {} };
  return out;
}

// src/planner.ts
var OPS = ["eq", "in", "gt", "gte", "lt", "lte"];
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
    const vals = f.op === "in" ? Array.isArray(f.value) ? f.value : [NaN] : [f.value];
    for (const v of vals) if (d.type === "number" ? typeof v !== "number" || !Number.isFinite(v) : d.type === "string" ? typeof v !== "string" : typeof v !== "string" && typeof v !== "number") issues.push(`filters[${i}]: value ${JSON.stringify(v)} does not fit ${d.type} dimension ${f.dimension}`);
    if (d.type === "string" && f.op !== "eq" && f.op !== "in") issues.push(`filters[${i}]: only eq/in on string dimension ${f.dimension}`);
  }
  for (const g of sq.groupBy ?? []) {
    const d = ont.dimensions[g];
    if (!d) issues.push(`groupBy: unknown dimension "${g}"`);
    else if (!reach.has(g)) issues.push(`groupBy: ${g} is not reachable from metric ${sq.metric}`);
    else if (d.type === "date") issues.push(`groupBy: date dimension ${g} is not supported`);
  }
  if (sq.time) {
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
  const extra = new Set([...filterDims, ...groupBy, ...metricWhere.map((w) => w.dimension), ...sq.time && m.time ? [m.time] : []].map((d) => dim(d).entity));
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
  for (const d of [...filterDims, ...groupBy, ...metricWhere.map((w) => w.dimension), ...sq.time && m.time ? [m.time] : []]) need(dim(d).entity, dim(d).column);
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
  const expand = (d, op, value) => {
    if ((op === "eq" || op === "in") && linker.has(d)) {
      const labels = (op === "in" ? value : [value]).map(String);
      const raws = [...new Set(labels.flatMap((l) => linker.rawsFor(d, l)))];
      push(d, raws.length === 1 ? { op: "eq", value: raws[0] } : { op: "in", value: raws });
    } else push(d, { op, value });
  };
  for (const w of metricWhere) expand(w.dimension, w.op, w.value);
  for (const f of sq.filters ?? []) expand(f.dimension, f.op, f.value);
  if (sq.time && m.time) {
    const fmt = dim(m.time).format ?? "iso";
    const lo = fmt === "epoch_ms" ? toMs(sq.time.from) : sq.time.from;
    const hi = fmt === "epoch_ms" ? toMs(exclusiveEnd(sq.time)) : exclusiveEnd(sq.time);
    push(m.time, { op: "gte", value: lo });
    push(m.time, { op: "lt", value: hi });
  }
  const cap = maxRows(ont) + 1;
  const steps = [];
  const explain = [];
  const fetchStep = (e) => {
    const table = ont.entities[e].table;
    const columns = [...cols.get(e)].sort();
    const w = where.get(e);
    const sql = renderSelect(table, columns, w, cap);
    steps.push({ kind: "fetch", entity: e, table, columns, where: w, limit: cap, sql });
    explain.push(`${explain.length + 1}. [pushed down] ${sql}`);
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
    for (const s of plan.steps) {
      if (s.kind === "fetch") {
        const raw = await source.fetch(s.table, { columns: s.columns, where: s.where, limit: s.limit, signal: ctl.signal });
        if (raw.length > maxRows(ont)) throw new PlanRefusal("refused", "row_cap", [s.table], `${s.table} returned more than the ${maxRows(ont)}-row cap; add filters`);
        fetched[s.table] = raw.length;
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
        const a = aggregate(rows, s, linker, ont);
        if (a.nullSkipped) warnings.push(`${a.nullSkipped} row(s) had a missing/non-numeric value in the metric expression and were skipped`);
        return { groups: a.groups, warnings, fetched, rowsJoined: joined || rows.length };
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
  const dims = [...(sq.filters ?? []).map((f) => f.dimension), ...sq.groupBy ?? [], ...(m.where ?? []).map((w) => w.dimension), ...sq.time && m.time ? [m.time] : []];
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
        const td = this.ontology.metrics[a.semanticQuery.metric]?.time;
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
  async ask(question, opts = {}) {
    const before = this.guarded.log.length;
    const cx = { ...opts.choices ? { choices: opts.choices } : {}, kind: "ask" };
    try {
      await this.init();
    } catch (e) {
      return this.record(question, { ...empty(), status: "refused", question, reason: "source_error", summary: `Could not read the data source: ${e.message}` }, before, cx);
    }
    const r = resolve(question, this.ontology, this.linker, { now: this.now(), defaultTrust: this.fallbackTrust, ...opts.choices ? { choices: opts.choices } : {} });
    const base = { ...empty(), question, interpretation: r.interpretation, definitionsUsed: r.definitions };
    if (r.status === "refused") return this.record(question, { ...base, status: "refused", reason: r.reason ?? "refused", summary: `Refused: ${r.interpretation[0] ?? "this question cannot be run"}` }, before, cx);
    if (r.status === "ambiguous") return this.record(question, { ...base, status: "ambiguous", reason: r.reason ?? "ambiguous", clarifications: r.clarifications, summary: r.clarifications.map((c) => `${c.question} ${c.interpretations.map((i) => `[${i.id}] ${i.label}`).join(" | ")}`).join(" ") }, before, cx);
    if (r.status === "unanswerable") return this.record(question, { ...base, status: "unanswerable", reason: r.reason ?? "unanswerable", missing: r.missing, ...r.reason === "no_metric" && r.ignored.length ? { unmatchedWords: r.ignored } : {}, summary: `Cannot answer: missing ${r.missing.join("; ")}.${r.interpretation[0] ? " " + r.interpretation[0] : ""}` }, before, cx);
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
      const flt = (sq.filters ?? []).map((f) => `${f.dimension} ${{ eq: "=", in: "in", gt: ">", gte: ">=", lt: "<", lte: "<=" }[f.op]} ${JSON.stringify(f.value)}`).join(", ");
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
var configFiles = (env = process.env, cwd = process.cwd()) => [env["ONTOLOGY_CONFIG"], path3.join(cwd, ".cortex", "ontology.json"), path3.join(homeOf(env), ".cortex", "ontology.json")].filter((x) => !!x);
function loadConfig(file, env = process.env, cwd = process.cwd()) {
  for (const f of file ? [file] : configFiles(env, cwd)) {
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
  const stale = typeof entry.reviewed === "boolean" && entry.ontology ? await (await import("./setup-H5LGXT5V.js")).refreshStaleDraft(id, entry, { env: o.env ?? process.env, ...o.cwd ? { cwd: o.cwd } : {} }) : {};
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
//# sourceMappingURL=chunk-ZP75UYKB.js.map
