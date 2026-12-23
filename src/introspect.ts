// SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Spitfire-Commercial
// Copyright (c) 2025-2026 Spitfire Products. See LICENSE and LICENSE-COMMERCIAL.md.
/** Draft an ontology from a schema (tables, columns, optional types): the part a person used to write by hand. Deterministic heuristics, every guess listed in the report for review. The draft always passes validateOntology. */
import type { DataSource, Dimension, Metric, Ontology, JoinDef } from './types.js';
import { VERSION } from './version.js';

export interface SchemaColumn { name: string; type?: string; /** 0.2.1: the data holds only yes / no (0/1) here */ flag?: boolean; }
export interface SchemaTable { name: string; columns: SchemaColumn[]; primaryKey?: string; }
export interface SchemaInfo { tables: SchemaTable[]; }
export interface IntrospectOptions { name?: string; description?: string; stripPrefix?: boolean; }
export interface IntrospectReport { tables: number; entities: number; dimensions: number; metrics: number; joins: number; excludedColumns: number; skippedTables: string[]; reviewNotes: string[]; }

const SECRET = /(token|secret|password|passwd|credential|api_?key|private_?key|ssn|salt|hash)/i;
/** a column or key name that looks like a credential (introspect excludes it from the ontology; setup never samples its values) */
export const isSecretName = (name: string): boolean => SECRET.test(name);
const UNITS: Array<[RegExp, string]> = [[/_in$/, 'in'], [/_ft$/, 'ft'], [/_mm$/, 'mm'], [/_cm$/, 'cm'], [/_m$/, 'm'], [/_lb$|_lbs$/, 'lb'], [/_kg$/, 'kg'], [/_hours?$|_hrs?$/, 'h'], [/_min$|_minutes$/, 'min'], [/_pct$|_percent$/, '%'], [/_usd$/, 'USD']];
const SUMMABLE = /(qty|quantity|count|cost|price|amount|total|hours?|hrs|length|weight|pieces|units|minutes|spend|revenue|value|on_?hand|stock|balance)/i;
const RATE = /(_per_|^per_|(^|_)(rate|price|unit_cost|ratio|percent|pct|margin|factor)($|_))/i;
const EPOCH = /(^|_)(at|ts|timestamp|time|date|created|updated|seen|started|ended|occurred|effective|recorded)(_ms)?$|_at$|_ms$/i;
/** a column name that says yes / no */
const FLAG_NAME = /^(is|has|was|can|should|needs?|allows?)_|_(flag|yn|enabled)$/i;
/** how many rows `schemaFromSource` reads per table to tell what a column holds (the row cap of a draft) */
export const SCHEMA_ROWS = 100_000;
const ISO = /^\d{4}-\d{2}-\d{2}([T ]\d{2}:\d{2}(:\d{2})?)?/;
const words = (s: string): string[] => s.replace(/([a-z0-9])([A-Z])/g, '$1_$2').toLowerCase().split(/[_\s]+/).filter(Boolean);
const singular = (w: string): string => (w.endsWith('ies') ? w.slice(0, -3) + 'y' : w.endsWith('sses') ? w.slice(0, -2) : w.endsWith('s') && !w.endsWith('ss') && !w.endsWith('us') ? w.slice(0, -1) : w);
const base = (t: string): string => t.replace(/^Option<(.*)>$/, '$1').trim();
const kind = (t: string | undefined, name: string): 'string' | 'number' | 'date' | 'bool' | 'other' => {
  const b = base(t ?? '');
  if (/^(Timestamp|DateTime|ScheduleAt)/.test(b)) return 'date';
  if (/^(u|i)(8|16|32|64|128|size)$|^f(32|64)$/.test(b)) return (/^(u|i)64$/.test(b) && EPOCH.test(name) && !/(timeout|duration|interval|delay|ttl|budget|limit|max|min)/i.test(name)) ? 'date' : 'number';
  if (/^(String|&str|str|Identity|ConnectionId)$/.test(b)) return 'string';
  if (b === 'bool') return 'bool';
  if (!t) return /(_at|_ms|date|timestamp)$/i.test(name) ? 'date' : /(qty|count|cost|price|amount|_in|_ft|hours)/i.test(name) ? 'number' : 'string';
  return 'other';
};

export function introspect(schema: SchemaInfo, opts: IntrospectOptions = {}): { ontology: Ontology; report: IntrospectReport } {
  const notes: string[] = []; const skipped: string[] = []; const excludeTables: string[] = [];
  // a short module prefix (sf_, eb_, so_ ...) is dropped from the entity id (the table keeps it) when 2+ tables share it or every table has one
  const pfx = (n: string): string => /^([a-z]{2,3})_/.exec(n)?.[1] ?? '';
  const counts = new Map<string, number>(); for (const t of schema.tables) { const p = pfx(t.name); if (p) counts.set(p, (counts.get(p) ?? 0) + 1); }
  const everyPrefixed = schema.tables.length > 1 && schema.tables.every((t) => pfx(t.name));
  const stripOf = (n: string): string => { const p = pfx(n); return opts.stripPrefix !== false && p && ((counts.get(p) ?? 0) >= 2 || everyPrefixed) ? p + '_' : ''; };
  if (schema.tables.some((t) => stripOf(t.name))) notes.push('entity ids drop a short shared table prefix such as sf_ (the table name keeps it)');
  const ents: Ontology['entities'] = {}; const idOf = new Map<string, string>(); const used = new Set<string>();
  for (const t of schema.tables) {
    if (!t.columns.length || !/^[A-Za-z_]\w*$/.test(t.name)) { skipped.push(t.name); continue; }
    if (t.primaryKey && SECRET.test(t.primaryKey)) { skipped.push(t.name); excludeTables.push(t.name); notes.push(`${t.name}: keyed by a secret-looking column (${t.primaryKey}) — table excluded whole`); continue; }
    const pre = stripOf(t.name); const w = words(t.name.slice(pre.length)); w[w.length - 1] = singular(w[w.length - 1] ?? '');
    let id = w.join('_') || t.name; while (used.has(id)) id += '_x'; used.add(id); idOf.set(t.name, id);
    const cols = t.columns.map((c) => c.name);
    const pk = t.primaryKey ?? (cols.includes('id') ? 'id' : cols.find((c) => c === `${singular(t.name.slice(pre.length))}_id`) ?? cols.find((c) => /_id$/.test(c)) ?? cols[0]!);
    if (SECRET.test(pk)) { skipped.push(t.name); excludeTables.push(t.name); notes.push(`${t.name}: guessed key "${pk}" looks secret — table excluded whole`); used.delete(id); idOf.delete(t.name); continue; }
    ents[id] = { table: t.name, primaryKey: pk, synonyms: [id.replace(/_/g, ' '), t.name.slice(stripOf(t.name).length).replace(/_/g, ' ')].filter((x, i, a) => a.indexOf(x) === i) };
    if (!t.primaryKey && !cols.includes('id')) notes.push(`${t.name}: primary key guessed as "${pk}"`);
  }
  const joins: Record<string, JoinDef> = {}; const dims: Record<string, Dimension> = {}; const mets: Record<string, Metric> = {}; const exclude: string[] = [];
  const byEntity = new Map(schema.tables.map((t) => [idOf.get(t.name) ?? '', t]));
  for (const t of schema.tables) {
    const eid = idOf.get(t.name); if (!eid) continue;
    for (const c of t.columns) {
      if (SECRET.test(c.name)) { exclude.push(`${t.name}.${c.name}`); continue; }
      const fk = /^(.+)_id$/.exec(c.name);
      if (fk) {
        const x = fk[1]!;
        const cands = [...idOf.entries()].filter(([tn, tid]) => tid !== eid && (tid === x || tn === x || tn === x + 's' || tid === singular(x) || tid.endsWith('_' + x) || tid.endsWith('_' + singular(x)) || tn.endsWith('_' + x) || tn.endsWith('_' + x + 's'))).sort((a, b) => a[1].length - b[1].length);
        const tgt = cands[0]; if (cands.length > 1 && tgt) notes.push(`${t.name}.${c.name}: ${cands.length} plausible targets, linked to ${tgt[1]}`); else if (tgt && tgt[1] !== x && tgt[1] !== singular(x)) notes.push(`${t.name}.${c.name}: linked to ${tgt[1]} by suffix`);
        if (tgt) { const to = tgt[1]; const tpk = ents[to]!.primaryKey; joins[`${eid}_to_${to}`] = { from: eid, to, on: [{ left: c.name, right: tpk }], cardinality: 'many_to_one', description: `guessed from ${t.name}.${c.name}` }; continue; }
      }
      if (!fk && kind(c.type, c.name) === 'string' && c.name !== ents[eid]!.primaryKey) {
        const tgt2 = [...idOf.entries()].find(([, tid]) => tid !== eid && (tid === c.name || tid === singular(c.name)));
        if (tgt2) { const to = tgt2[1]; joins[`${eid}_to_${to}`] = { from: eid, to, on: [{ left: c.name, right: ents[to]!.primaryKey }], cardinality: 'many_to_one', description: `guessed: ${t.name}.${c.name} is named like entity ${to}` }; notes.push(`${t.name}.${c.name}: linked to ${to} because the column is named like the entity`); continue; }
      }
      if (c.name === ents[eid]!.primaryKey) continue;
      const k = kind(c.type, c.name); if (k === 'other' || k === 'bool') continue;
      const dim: Dimension = { entity: eid, column: c.name, type: k, synonyms: [words(c.name).join(' ')] };
      // epoch milliseconds only for a column that holds NUMBERS; an empty date-named column says nothing about its format
      if (k === 'date' && c.type !== undefined && !/^(Timestamp|DateTime)/.test(base(c.type))) { dim.format = 'epoch_ms'; notes.push(`${t.name}.${c.name}: read as epoch milliseconds (name pattern)`); }
      else if (k === 'date' && c.type === undefined) notes.push(`${t.name}.${c.name}: no value to look at, read as a date written yyyy-mm-dd (add "format": "epoch_ms" if it stores milliseconds)`);
      const yesNo = k === 'number' && (c.flag ?? FLAG_NAME.test(c.name));
      if (yesNo) { const phrase = `${words(c.name).join(' ')} flag`.replace(/ flag flag$/, ' flag'); dim.synonyms = [...new Set([...dim.synonyms!, phrase])]; notes.push(`${t.name}.${c.name}: a yes/no column: filtered on, never totalled or averaged`); }
      if (k === 'number') { const u = UNITS.find(([re]) => re.test(c.name)); if (u) { dim.unit = u[1]; notes.push(`${t.name}.${c.name}: unit "${u[1]}" from the name suffix`); } }
      dims[`${eid}.${c.name}`] = dim;
      if (yesNo) {
        // no total / average / minimum / maximum of a yes / no
      } else if (k === 'number' && /(^|_)id$/i.test(c.name)) {
        // a key or a reference to another table (customer_id, parent_id): a dimension to filter and join on, never a measure — no total / average / min / max (0.1.4, field report)
      } else if (k === 'number' && RATE.test(c.name)) {
        const mid = `${eid}_${c.name}_avg`; const ws = words(c.name);
        mets[mid] = { label: `average ${ws.join(' ')} of ${eid.replace(/_/g, ' ')}`, base: eid, agg: 'avg', expr: `${eid}.${c.name}`, ...(dim.unit ? { unit: dim.unit } : {}), synonyms: [`average ${ws.join(' ')}`, `avg ${ws.join(' ')}`, `mean ${ws.join(' ')}`] };
        notes.push(`${t.name}.${c.name}: looks like a rate — averaged, not summed`);
      } else if (k === 'number' && SUMMABLE.test(c.name)) {
        const mid = `${eid}_${c.name}_total`; const ws = words(c.name);
        mets[mid] = { label: `total ${ws.join(' ')} of ${eid.replace(/_/g, ' ')}`, base: eid, agg: 'sum', expr: `${eid}.${c.name}`, ...(dim.unit ? { unit: dim.unit } : {}), synonyms: [`total ${ws.join(' ')}`, `${ws.join(' ')} of ${eid.replace(/_/g, ' ')}`] };
      }
      // every numeric measure can be averaged and bounded ("average springback", "maximum wall"): field report 2026-12-11, a draft with only counts and sums could not answer them
      if (k === 'number' && !yesNo && !RATE.test(c.name) && !/(^|_)id$/i.test(c.name)) {
        const ws = words(c.name); const label = ws.join(' '); const short = ws.filter((w) => !['in', 'ft', 'mm', 'cm', 'deg', 'min', 'pct', 'usd'].includes(w)).join(' ');
        for (const [agg, names] of [['avg', ['average', 'avg', 'mean']], ['min', ['minimum', 'min', 'lowest', 'smallest']], ['max', ['maximum', 'max', 'highest', 'largest']]] as const) {
          const mid = `${eid}_${c.name}_${agg}`; if (mets[mid]) continue;
          mets[mid] = { label: `${names[0]} ${label} of ${eid.replace(/_/g, ' ')}`, base: eid, agg, expr: `${eid}.${c.name}`, ...(dim.unit ? { unit: dim.unit } : {}), synonyms: [...new Set(names.flatMap((n) => [`${n} ${label}`, ...(short && short !== label ? [`${n} ${short}`] : [])]))] };
        }
      }
    }
    const dateDim = Object.entries(dims).find(([, d]) => d.entity === eid && d.type === 'date')?.[0];
    mets[`${eid}_count`] = { label: `number of ${eid.replace(/_/g, ' ')}s`, base: eid, agg: 'count', synonyms: [`number of ${eid.replace(/_/g, ' ')}`, `${eid.replace(/_/g, ' ')} count`, `how many ${eid.replace(/_/g, ' ')}`], ...(dateDim ? { time: dateDim } : {}) };
    for (const m of Object.values(mets)) if (m.base === eid && !m.time && dateDim) m.time = dateDim;
    // two or more date columns: nobody has said which one "this month" means, so the draft does not pick one silently
    const dates = Object.entries(dims).filter(([, d]) => d.entity === eid && d.type === 'date').map(([id]) => id);
    if (dates.length > 1) {
      for (const m of Object.values(mets)) if (m.base === eid) m.timeCandidates = dates;
      notes.push(`${t.name}: ${dates.length} date columns (${dates.map((d) => dims[d]!.column).join(', ')}): a period ("this month") uses the one the question's verb names, else it asks. To settle it, set "time" on the ${eid} metrics and delete their "timeCandidates".`);
    }
  }
  { // two or more tables share an `x_id` column but no entity is named x: say why no join was drafted (the reader may expect one)
    const owners = new Map<string, string[]>();
    for (const t of schema.tables) { if (!idOf.get(t.name)) continue; for (const c of t.columns) { if (!/_id$/.test(c.name) || SECRET.test(c.name)) continue; if (Object.values(joins).some((j) => j.from === idOf.get(t.name) && j.on.some((o) => o.left === c.name))) continue; owners.set(c.name, [...(owners.get(c.name) ?? []), t.name]); } }
    for (const [col, ts] of owners) {
      if (ts.length < 2) continue;
      const ents2 = ts.map((tn) => idOf.get(tn)!);
      const linked = (a: string, b: string): boolean => Object.values(joins).some((j) => (j.from === a && j.to === b) || (j.from === b && j.to === a));   // a declared relationship in either direction (or one proposed a moment ago)
      // 0.1.2: propose the join, marked unreviewed (a person reading the draft had no join for an obvious shared key). Both directions (joins are followed forward only).
      // At most 4 tables per shared column (12 joins): beyond that a note only, the draft stays reviewable. An answer that uses such a join says so.
      if (ts.length <= 4) {
        const added: string[] = [];
        for (const a of ents2) for (const b of ents2) {
          if (a === b || Object.values(joins).some((j) => j.from === a && j.to === b)) continue;
          if (linked(a, b) && !Object.values(joins).some((j) => j.unreviewed && j.from === b && j.to === a)) continue;   // only our own proposal in the other direction may be mirrored
          joins[`${a}_to_${b}`] = { from: a, to: b, on: [{ left: col, right: col }], unreviewed: true, description: `PROPOSED, UNREVIEWED: ${a} and ${b} both have a column ${col}, so they are joined on it. Check that ${col} means the same thing in both tables and that ${b}.${col} is not repeated (a repeated key counts the ${a} figures more than once). When it is right, delete the line "unreviewed": true from this join.` };
          added.push(`${a}->${b}`);
        }
        if (added.length) { notes.push(`${col} appears in ${ts.join(', ')} but no entity is named ${col.replace(/_id$/, '')}: ${added.length} join${added.length === 1 ? '' : 's'} PROPOSED on it (${added.join(', ')}), marked "unreviewed": true — answers that use one say so. Check the key means the same thing in both tables, then delete the "unreviewed" line in the draft.`); continue; }
      }
      notes.push(`${col} appears in ${ts.join(', ')} but no entity is named ${col.replace(/_id$/, '')}, so no join was drafted between them: if they describe the same thing, add a join (or an entity for ${col.replace(/_id$/, '')}) in the draft.`);
    }
  }
  void byEntity;
  const ontology: Ontology = { version: 1, draftedBy: VERSION, name: opts.name ?? 'draft', ...(opts.description ? { description: opts.description } : { description: 'DRAFT generated by nexus-ontology introspect — review every guess listed in the report before relying on it.' }), entities: ents, ...(Object.keys(joins).length ? { joins } : {}), dimensions: dims, metrics: mets, governance: { ...(excludeTables.length ? { excludeTables } : {}), excludeColumns: exclude, maxRows: 100000, timeoutMs: 30000 } };
  return { ontology, report: { tables: schema.tables.length, entities: Object.keys(ents).length, dimensions: Object.keys(dims).length, metrics: Object.keys(mets).length, joins: Object.keys(joins).length, excludedColumns: exclude.length, skippedTables: skipped, reviewNotes: notes } };
}

/** Build a SchemaInfo from any DataSource: column names always, types by sampling up to `sample` rows (number -> f64 / u64 for large integers, ISO date strings -> Timestamp, else String). Read-only (fetch with a limit). `only` restricts the tables; secret-looking columns are named but their values are never fetched. */
export async function schemaFromSource(source: DataSource, sample: number = SCHEMA_ROWS, only?: readonly string[]): Promise<SchemaInfo> {
  const tables: SchemaTable[] = [];
  for (const name of (await source.tables()).filter((t) => !only || only.includes(t))) {
    const cols = await source.columns(name); let rows: Array<Record<string, unknown>> = [];
    const readable = cols.filter((c) => !SECRET.test(c));
    try { rows = readable.length ? await source.fetch(name, { columns: readable, limit: sample }) : []; } catch { rows = []; }
    tables.push({ name, columns: cols.map((c) => {
      // every non-empty value of the rows read, not only the first ones: a column whose first rows are empty must not be typed from its name
      const vals = rows.map((r) => r[c]).filter((v) => v !== null && v !== undefined && v !== '');
      if (!vals.length) return { name: c };
      if (vals.every((v) => typeof v === 'number')) {
        const flag = vals.every((v) => v === 0 || v === 1) && (FLAG_NAME.test(c) || !(SUMMABLE.test(c) || UNITS.some(([re]) => re.test(c)) || RATE.test(c)));
        return { name: c, type: vals.every((v) => Number.isInteger(v) && (v as number) > 1e11) ? 'u64' : 'f64', flag };
      }
      // a date column with a few stray words ("TBD") is still a date column
      const dates = vals.filter((v) => typeof v === 'string' && ISO.test(v)).length;
      if (dates === vals.length || (dates >= 0.95 * vals.length && /(_at|_on|date|timestamp)$/i.test(c))) return { name: c, type: 'Timestamp' };
      return { name: c, type: 'String' };
    }) });
  }
  return { tables };
}
