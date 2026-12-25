import {
  SetupError,
  defaultWho,
  mutateOntology,
  needWritable,
  resolveSource,
  withLock
} from "./chunk-WCTPS4R2.js";
import {
  OntologyError,
  appendJsonl,
  canonicalJson,
  contentTokens,
  ownEntry,
  readJsonl,
  sha256,
  siblingPath,
  validateOntology
} from "./chunk-HVTQI2O6.js";

// src/proposals.ts
import fs from "node:fs";
var PROPOSAL_KINDS = ["add_synonym", "add_value_alias", "add_metric", "add_join", "add_dimension", "edit_description"];
var MAX_PENDING = 100;
var MAX_CHANGE_BYTES = 8e3;
var MAX_TEXT = 500;
var proposalsFile = (ontologyFile) => siblingPath(ontologyFile, "proposals");
function readProposals(file) {
  const lines = readJsonl(file);
  const out = /* @__PURE__ */ new Map();
  for (const l of lines) {
    if (l.type === "proposal" && typeof l.id === "string" && !out.has(l.id)) {
      const { type: _t, status: _s, ...rest } = l;
      out.set(l.id, { ...rest, status: "pending" });
    } else if (l.type === "review" && out.has(l.id)) {
      const p = out.get(l.id);
      p.status = l.status;
      p.reviewedBy = l.by;
      p.reviewedAt = l.when;
      if (l.note !== void 0) p.note = l.note;
      if (l.revision !== void 0) p.revision = l.revision;
    }
  }
  return [...out.values()];
}
var proposalId = (kind, target, change) => "p-" + sha256(canonicalJson({ kind, target, change })).slice(0, 8);
var isObj = (v) => !!v && typeof v === "object" && !Array.isArray(v);
var str = (v, what, max = 120) => {
  if (typeof v !== "string" || !v.trim()) throw new SetupError("invalid-proposal", `${what} must be a non-empty string.`);
  if (v.length > max) throw new SetupError("invalid-proposal", `${what} is too long (${max} characters at most).`);
  return v.trim();
};
var norm = (s) => s.toLowerCase().replace(/\s+/g, " ").trim();
var humanize = (s) => s.replace(/_/g, " ");
var targetOf = (t) => {
  if (String(t).trim() === "ontology") return { kind: "ontology", id: "" };
  const m = /^(entity|metric|dimension|join)[.:](.+)$/.exec(String(t).trim());
  if (!m) throw new SetupError("invalid-proposal", `target "${t}" must be metric:<id>, dimension:<id>, entity:<id>, join:<id> or ontology.`);
  return { kind: m[1], id: m[2] };
};
var UNSAFE_KEY = /^(__proto__|constructor|prototype)$/;
var BUCKET = { entity: "entities", metric: "metrics", dimension: "dimensions", join: "joins" };
var phrasesOf = (id, d) => [...Array.isArray(d["synonyms"]) ? d["synonyms"] : [], humanize(id), ...typeof d["label"] === "string" ? [d["label"]] : []].map(norm);
function edited(def, note, ref) {
  if (def["trust"] === "certified") {
    def["trust"] = "reviewed";
    delete def["certifiedBy"];
    delete def["certifiedAt"];
    note.push(`${ref} was certified; the change cleared the certification (it is now reviewed). Certify it again if the change is right.`);
  }
}
function applyChange(raw, p) {
  const notes = [];
  const t = targetOf(p.target);
  const c = p.change;
  if (!isObj(c)) throw new SetupError("invalid-proposal", "change must be an object.");
  const bucket = (k) => {
    const b = raw[BUCKET[k]] ??= {};
    return b;
  };
  if (UNSAFE_KEY.test(t.id)) throw new SetupError("invalid-proposal", `"${t.id}" is not a usable id.`);
  const existing = () => {
    if (t.kind === "ontology") return raw;
    const b = raw[BUCKET[t.kind]];
    const d = b && Object.prototype.hasOwnProperty.call(b, t.id) ? b[t.id] : void 0;
    if (!isObj(d)) throw new SetupError("invalid-proposal", `there is no ${t.kind} "${t.id}" in this ontology.`);
    return d;
  };
  switch (p.kind) {
    case "add_synonym": {
      if (t.kind !== "metric" && t.kind !== "dimension" && t.kind !== "entity") throw new SetupError("invalid-proposal", "add_synonym targets a metric, a dimension or an entity.");
      const syn = str(c["synonym"], "change.synonym", 80);
      const d = existing();
      if (phrasesOf(t.id, d).includes(norm(syn))) throw new SetupError("invalid-proposal", `"${syn}" already names ${t.kind} ${t.id}.`);
      const excluded = raw["governance"]?.["excludeTerms"];
      if (Array.isArray(excluded) && excluded.some((x) => contentTokens(String(x)).join(" ") && contentTokens(syn).join(" ").includes(contentTokens(String(x)).join(" ")))) throw new SetupError("invalid-proposal", `"${syn}" contains a term that governance excludes from this ontology.`);
      d["synonyms"] = [...Array.isArray(d["synonyms"]) ? d["synonyms"] : [], syn];
      edited(d, notes, `${t.kind} ${t.id}`);
      if (t.kind === "metric") {
        for (const [oid, om] of Object.entries(raw["metrics"])) if (oid !== t.id && isObj(om) && phrasesOf(oid, om).includes(norm(syn))) notes.push(`"${syn}" is also a phrase of metric ${oid}: a question that uses exactly these words is ambiguous between the two unless one is certified (the more trusted wins).`);
      }
      return notes;
    }
    case "add_value_alias": {
      if (t.kind !== "dimension") throw new SetupError("invalid-proposal", "add_value_alias targets a dimension.");
      const d = existing();
      if (d["type"] !== "string") throw new SetupError("invalid-proposal", `dimension ${t.id} is not a string dimension: value spellings apply to text columns.`);
      const value = str(c["value"], "change.value");
      const alias = str(c["alias"], "change.alias");
      if (UNSAFE_KEY.test(value) || UNSAFE_KEY.test(alias)) throw new SetupError("invalid-proposal", "that value or alias is not usable.");
      const values = d["values"] = isObj(d["values"]) ? d["values"] : {};
      const canon = values["canonical"] = isObj(values["canonical"]) ? values["canonical"] : {};
      const all = Object.entries(canon).flatMap(([k, v]) => [k, ...Array.isArray(v) ? v : []]).map((x) => norm(String(x)));
      if (all.includes(norm(alias))) throw new SetupError("invalid-proposal", `"${alias}" is already a spelling of a value of ${t.id}.`);
      const before = ownEntry(canon, value);
      canon[value] = [...Array.isArray(before) ? before : [], alias];
      edited(d, notes, `dimension ${t.id}`);
      return notes;
    }
    case "add_metric":
    case "add_dimension":
    case "add_join": {
      const want = p.kind === "add_metric" ? "metric" : p.kind === "add_dimension" ? "dimension" : "join";
      if (t.kind !== want) throw new SetupError("invalid-proposal", `${p.kind} targets ${want}:<new id>.`);
      if (!/^[A-Za-z_][A-Za-z0-9_.]*$/.test(t.id)) throw new SetupError("invalid-proposal", `"${t.id}" is not a usable id.`);
      const def = c[want];
      if (!isObj(def)) throw new SetupError("invalid-proposal", `change.${want} must be the definition (an object).`);
      const b = bucket(want);
      if (ownEntry(b, t.id) !== void 0) throw new SetupError("invalid-proposal", `${want} "${t.id}" already exists: propose an edit, not an addition.`);
      const copy = JSON.parse(JSON.stringify(def));
      for (const k of ["certifiedBy", "certifiedAt", "unreviewed"]) delete copy[k];
      copy["trust"] = "reviewed";
      b[t.id] = copy;
      return notes;
    }
    case "edit_description": {
      const text = str(c["description"], "change.description", MAX_TEXT);
      const d = existing();
      d["description"] = text;
      if (t.kind !== "ontology") edited(d, notes, `${t.kind} ${t.id}`);
      return notes;
    }
    default:
      throw new SetupError("invalid-proposal", `unknown kind "${p.kind}". Kinds: ${PROPOSAL_KINDS.join(", ")}.`);
  }
}
function checkChange(ontology, p) {
  const raw = JSON.parse(JSON.stringify(ontology));
  try {
    const notes = applyChange(raw, p);
    validateOntology(JSON.parse(JSON.stringify(raw)));
    return { problems: [], notes };
  } catch (e) {
    return { problems: e instanceof OntologyError ? e.issues : [e.message], notes: [] };
  }
}
function proposalFromInput(i) {
  if (!PROPOSAL_KINDS.includes(i.kind)) throw new SetupError("invalid-proposal", `kind must be one of ${PROPOSAL_KINDS.join(", ")}.`);
  const target = str(i.target, "target", 160);
  targetOf(target);
  if (!isObj(i.change)) throw new SetupError("invalid-proposal", "change must be an object.");
  if (Buffer.byteLength(JSON.stringify(i.change)) > MAX_CHANGE_BYTES) throw new SetupError("invalid-proposal", `change is too large (${MAX_CHANGE_BYTES} bytes at most).`);
  const reason = str(i.reason, "reason", MAX_TEXT);
  let evidence;
  if (i.evidence !== void 0) {
    if (!isObj(i.evidence)) throw new SetupError("invalid-proposal", "evidence must be an object.");
    const e = i.evidence;
    evidence = { ...Array.isArray(e.questions) ? { questions: e.questions.slice(0, 10).map((q) => String(q).slice(0, 200)) } : {}, ...typeof e.count === "number" && Number.isFinite(e.count) ? { count: e.count } : {}, ...typeof e.rule === "string" ? { rule: e.rule.slice(0, 80) } : {}, ...Array.isArray(e.auditIds) ? { auditIds: e.auditIds.slice(0, 20).map((x) => String(x).slice(0, 40)) } : {} };
  }
  return { type: "proposal", by: str(i.by ?? "agent", "by", 60), kind: i.kind, target, change: i.change, reason, ...evidence ? { evidence } : {}, status: "pending" };
}
function propose(source, input, o = {}) {
  const env = o.env ?? process.env;
  needWritable(env, "record a proposal");
  const src = resolveSource(source, o);
  const file = proposalsFile(src.ontologyFile);
  const base = proposalFromInput(input);
  const id = proposalId(base.kind, base.target, base.change);
  const known = readProposals(file).find((p) => p.id === id);
  if (known) return { id, raised: false, state: known, file, notes: [], message: known.status === "rejected" ? `This proposal was rejected${known.reviewedBy ? ` by ${known.reviewedBy}` : ""}${known.note ? `: ${known.note}` : ""}; it is not raised again.` : known.status === "accepted" ? "This change was already accepted and applied." : `It is already waiting for review (proposal ${id}).` };
  const ont = JSON.parse(readOntologyText(src.ontologyFile));
  const chk = checkChange(ont, base);
  if (chk.problems.length) throw new SetupError("invalid-proposal", `The proposed change would not be valid, so it was not recorded:
 - ${chk.problems.join("\n - ")}`);
  if (readProposals(file).filter((p) => p.status === "pending").length >= MAX_PENDING) throw new SetupError("too-many-proposals", `${MAX_PENDING} proposals are already waiting for review. A person should review them (nexus-ontology proposals ${src.name}) before more are added.`);
  const { status: _s, ...rest } = base;
  const line = { ...rest, status: "pending", id, when: (o.now ?? /* @__PURE__ */ new Date()).toISOString() };
  appendJsonl(file, line);
  const { type: _ty, ...restNoType } = rest;
  const state = { ...restNoType, id, when: line.when, status: "pending" };
  return { id, raised: true, state, file, notes: chk.notes, message: `Proposal ${id} recorded. Nothing in the ontology changed. A person must review it: nexus-ontology review ${src.name} ${id} --accept   (or --reject --note "why")` };
}
function readOntologyText(file) {
  try {
    return fs.readFileSync(file, "utf8");
  } catch (e) {
    throw new SetupError("invalid-draft", `The ontology file ${file} cannot be read (${e.message}).`);
  }
}
function listProposals(source, o = {}) {
  const src = resolveSource(source, o);
  const file = proposalsFile(src.ontologyFile);
  const all = readProposals(file);
  let revision = 0;
  try {
    revision = JSON.parse(fs.readFileSync(src.ontologyFile, "utf8")).revision ?? 0;
  } catch {
  }
  const want = o.status ?? "pending";
  return { source: src.name, file, ontologyRevision: revision, proposals: want === "all" ? all : all.filter((p) => p.status === want), counts: { pending: all.filter((p) => p.status === "pending").length, accepted: all.filter((p) => p.status === "accepted").length, rejected: all.filter((p) => p.status === "rejected").length } };
}
async function reviewProposal(source, id, o) {
  const env = o.env ?? process.env;
  needWritable(env, "review a proposal");
  const src = resolveSource(source, o);
  const file = proposalsFile(src.ontologyFile);
  const by = o.by?.trim() || defaultWho(env);
  const when = (o.now ?? /* @__PURE__ */ new Date()).toISOString();
  const find = () => {
    const list = readProposals(file);
    const byPrefix = list.filter((x) => x.id.startsWith(id));
    const p2 = list.find((x) => x.id === id) ?? (byPrefix.length === 1 ? byPrefix[0] : void 0);
    if (!p2) throw new SetupError("proposal-not-found", `No proposal "${id}" for "${src.name}". nexus-ontology proposals ${src.name} --status all lists them.`);
    if (p2.status !== "pending") throw new SetupError("proposal-closed", `Proposal ${p2.id} was already ${p2.status}${p2.reviewedBy ? ` by ${p2.reviewedBy}` : ""}.`);
    return p2;
  };
  if (o.decision === "reject") {
    const p2 = await withLock(src.ontologyFile, () => {
      const q = find();
      appendJsonl(file, { type: "review", id: q.id, when, by, status: "rejected", ...o.note ? { note: o.note.slice(0, MAX_TEXT) } : {} });
      return q;
    });
    return { id: p2.id, decision: "rejected", source: src.name, kind: p2.kind, target: p2.target, by, ...o.note ? { note: o.note } : {}, notes: [] };
  }
  let p;
  let notes = [];
  let revision;
  const opts = {
    who: by,
    what: `accept proposal ${id}`,
    now: o.now ?? /* @__PURE__ */ new Date(),
    afterWrite: (r) => {
      revision = r.revisionAfter;
      appendJsonl(file, { type: "review", id: p.id, when, by, status: "accepted", revision: r.revisionAfter, ...o.note ? { note: o.note.slice(0, MAX_TEXT) } : {} });
    }
  };
  const res = await mutateOntology(src.ontologyFile, opts, (raw) => {
    p = find();
    notes = applyChange(raw, p);
    opts.what = `accept proposal ${p.id}: ${p.kind} ${p.target}`;
    opts.detail = { action: "accept", proposal: p.id, kind: p.kind, target: p.target, change: p.change, reason: p.reason, proposedBy: p.by, ...o.note ? { note: o.note } : {} };
    return notes;
  });
  return { id: p.id, decision: "accepted", source: src.name, kind: p.kind, target: p.target, by, ...o.note ? { note: o.note } : {}, ...revision !== void 0 ? { revision } : {}, revisionBefore: res.revisionBefore, hashAfter: res.hashAfter, notes, changelog: res.changelog };
}
async function acceptAll(source, o) {
  if (!PROPOSAL_KINDS.includes(o.kind)) throw new SetupError("bad-argument", `--accept-all needs --kind <${PROPOSAL_KINDS.join("|")}>: there is no way to accept every kind at once.`);
  const list = listProposals(source, { ...o, status: "pending" });
  const accepted = [];
  const failed = [];
  const mine = list.proposals.filter((p) => p.kind === o.kind);
  for (const p of mine) {
    try {
      accepted.push(await reviewProposal(source, p.id, { ...o, decision: "accept" }));
    } catch (e) {
      failed.push({ id: p.id, error: e.message });
    }
  }
  return { accepted, failed, skipped: list.proposals.length - mine.length };
}
function formatProposals(l) {
  const L = [`Proposals for "${l.source}" (ontology revision ${l.ontologyRevision}): ${l.counts.pending} pending, ${l.counts.accepted} accepted, ${l.counts.rejected} rejected.   file: ${l.file}`];
  for (const p of l.proposals) {
    L.push("", `  ${p.id}  [${p.status}]  ${p.kind}  ${p.target}   (by ${p.by}, ${p.when})`, `      change: ${JSON.stringify(p.change)}`, `      why: ${p.reason}`);
    if (p.evidence?.questions?.length) L.push(`      evidence${p.evidence.count !== void 0 ? ` (${p.evidence.count}x)` : ""}${p.evidence.rule ? ` [${p.evidence.rule}]` : ""}: ${p.evidence.questions.slice(0, 3).map((q) => `"${q}"`).join("; ")}`);
    if (p.status !== "pending") L.push(`      ${p.status} by ${p.reviewedBy ?? "?"} ${p.reviewedAt ?? ""}${p.note ? ` \u2014 ${p.note}` : ""}${p.revision !== void 0 ? ` (revision ${p.revision})` : ""}`);
    else L.push(`      accept: nexus-ontology review ${l.source} ${p.id} --accept      reject: nexus-ontology review ${l.source} ${p.id} --reject --note "why"`);
  }
  if (!l.proposals.length) L.push("", l.counts.pending ? "  (none with that status)" : "  Nothing is waiting for review. Proposals come from the agent (data_propose) and from usage: nexus-ontology learn " + l.source);
  return L.join("\n");
}
var formatReview = (r) => r.decision === "rejected" ? `Rejected proposal ${r.id} (${r.kind} ${r.target}) by ${r.by}${r.note ? `: ${r.note}` : ""}. It will not be raised again.` : `Accepted proposal ${r.id} (${r.kind} ${r.target}) by ${r.by}. Ontology revision ${r.revisionBefore} -> ${r.revision}; logged in ${r.changelog}.${r.notes.length ? "\n" + r.notes.map((n) => `  note: ${n}`).join("\n") : ""}`;

export {
  PROPOSAL_KINDS,
  proposalsFile,
  readProposals,
  proposalId,
  applyChange,
  checkChange,
  proposalFromInput,
  propose,
  listProposals,
  reviewProposal,
  acceptAll,
  formatProposals,
  formatReview
};
//# sourceMappingURL=chunk-X635EB4K.js.map
