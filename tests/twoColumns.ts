// SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Spitfire-Commercial
// 0.2.7: seeded questions about a value that TWO columns hold in different spellings, a definition named like that value, a second two-way word after a
// choice and "not A or B". Every offered choice is walked. The truth of each reading is plain SQL. Invented data only.
import type { Answer } from '../src/types.js';

export interface Db { exec(s: string): void; prepare(s: string): { run(...a: unknown[]): unknown; all(...a: unknown[]): unknown[] }; close(): void }
export interface Asker { ask(question: string, opts?: { choices?: Record<string, string> }): Promise<Answer> }
export interface Tally { asks: number; ok: number; asked: number; refused: number; deadEnds: string[]; wrong: string[]; /** questions whose first answer is no figure and no choice */ refusedQuestions: string[]; questions: number }
export const newTally = (): Tally => ({ asks: 0, ok: 0, asked: 0, refused: 0, deadEnds: [], wrong: [], refusedQuestions: [], questions: 0 });

const rng = (seed: number): (() => number) => { let a = seed >>> 0; return () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; };

/** the two spellings of one word: the kind column writes one noun, the shelf column its plural, in the case of the seed */
const WORDS = [['Procedure', 'procedures'], ['Form', 'forms'], ['Manual', 'manuals'], ['Work instruction', 'work instructions']] as const;
const cased = (seed: number, w: string): string => (seed % 3 === 0 ? w.toUpperCase() : seed % 3 === 1 ? w : w[0]!.toUpperCase() + w.slice(1));
/** what the definition called "procedures" counts, by seed: the kind, the state, or two conditions (no complement), or no such definition */
export type Definition = 'kind' | 'state' | 'two' | 'none';
export const definitionOf = (seed: number): Definition => (['kind', 'state', 'none', 'two'] as const)[seed % 4]!;

export function buildTwoColumns(seed: number, db: Db): { ontology: Record<string, unknown>; shelf: string[] } {
  const r = rng(seed); const pick = <T>(xs: T[]): T => xs[Math.floor(r() * xs.length)]!;
  const shelf = WORDS.map((w) => cased(seed, w[1]));
  db.exec('CREATE TABLE documents (id INTEGER PRIMARY KEY, kind TEXT, shelf TEXT, state TEXT, done INTEGER)');
  const ins = db.prepare('INSERT INTO documents (kind, shelf, state, done) VALUES (?, ?, ?, ?)');
  for (let i = 0; i < 60 + Math.floor(r() * 30); i++) {
    const k = i < 4 ? i : Math.floor(r() * 4); const s = i < 4 ? i : Math.floor(r() * 4);
    ins.run(r() < 0.08 && i >= 4 ? null : WORDS[k]![0], r() < 0.15 && i >= 4 ? pick(['quality', null]) : shelf[r() < 0.6 ? k : s]!, i < 4 ? ['done', 'held', 'open', 'new'][i]! : pick(['done', 'held', 'open', 'new', 'released']), r() < 0.4 ? 1 : 0);
  }
  const col = (column: string): unknown => ({ entity: 'document', column, type: 'string', synonyms: [column], values: { sample: true } });
  const kind = definitionOf(seed);
  const where = kind === 'kind' ? [{ dimension: 'document.kind', op: 'eq', value: 'Procedure' }] : kind === 'state' ? [{ dimension: 'document.state', op: 'eq', value: 'released' }]
    : [{ dimension: 'document.kind', op: 'eq', value: 'Procedure' }, { dimension: 'document.state', op: 'eq', value: 'released' }];
  return { shelf, ontology: {
    version: 1, name: 'two columns (invented)', entities: { document: { table: 'documents', primaryKey: 'id', synonyms: ['document', 'documents'] } },
    dimensions: { 'document.kind': col('kind'), 'document.shelf': col('shelf'), 'document.state': col('state'), 'document.done': { entity: 'document', column: 'done', type: 'number', synonyms: ['done'] } },
    metrics: {
      document_count: { base: 'document', agg: 'count', synonyms: ['documents', 'number of documents'] },
      ...(kind === 'none' ? {} : { procedure_count: { base: 'document', agg: 'count', synonyms: ['procedures', 'procedure documents'], where } }),
    },
  } };
}

/** one way to read a question: the SQL condition, and the choices it goes with (mention -> id): a chosen id that names another reading rules it out */
export interface Reading { sql: string; ids: string[] }
export interface Question { q: string; readings: Reading[] }

export function twoColumnQuestions(seed: number, shelf: string[]): Question[] {
  const out: Question[] = []; const def = definitionOf(seed);
  const notIn = (column: string, ...vs: string[]): string => `(${column} IS NULL OR ${column} NOT IN (${vs.map((v) => `'${v}'`).join(',')}))`;
  const readingsOf = (i: number): Array<{ is: string; not: string; id: string; column: string; value: string }> => [['kind', WORDS[i]![0]], ['shelf', shelf[i]!]].map(([c, v]) => ({ column: c!, value: v!, is: `${c} = '${v}'`, not: notIn(c!, v!), id: `document.${c}=${v}` }));
  /** "not <word>": each column's reading; the definition of that word too */
  const negation = (i: number, group = ''): Reading[] => {
    const rs: Reading[] = readingsOf(i).map((x) => ({ sql: x.not + group, ids: [x.id, 'document_count'] }));
    if (i === 0 && (def === 'kind' || def === 'state')) rs.push({ sql: (def === 'kind' ? notIn('kind', 'Procedure') : notIn('state', 'released')) + group, ids: ['procedure_count'] });
    return rs;
  };
  for (let i = 0; i < 4; i++) {
    const w = shelf[i]!.toLowerCase(); const one = WORDS[i]![0].toLowerCase();
    for (const q of [`how many documents are not ${w}`, `documents that are not ${w}`, `how many documents that aren't ${w}`, `how many documents that weren't ${w}`,
      `how many documents excluding ${w}`, `how many documents except ${w}`, `how many documents other than ${w}`, `how many no ${w} documents`, ...(i === 0 ? [`how many are not ${w}`] : [])]) {
      // "procedures documents" is the definition's own two words: it is the reading of them, so "no" of them is the rows it does not count
      const own = /procedures documents/.test(q) && (def === 'kind' || def === 'state');
      out.push({ q, readings: own ? negation(i).filter((x) => x.ids.includes('procedure_count')).map((x) => ({ sql: x.sql, ids: [] })) : negation(i) });
    }
    out.push({ q: `how many documents are not a ${one}`, readings: readingsOf(i).map((x) => ({ sql: x.not, ids: [x.id, 'document_count'] })).concat(i === 0 && (def === 'kind' || def === 'state') ? [{ sql: def === 'kind' ? notIn('kind', 'Procedure') : notIn('state', 'released'), ids: ['procedure_count'] }] : []) });
  }
  // two words, each of two columns: "or" after "not" and after an excluding word = none of them; "and" after "not" = none, or only the first
  for (const [i, j] of [[0, 1], [1, 2], [2, 3], [3, 0]] as const) {
    const a = shelf[i]!.toLowerCase(); const b = shelf[j]!.toLowerCase();
    const none: Reading[] = []; const first: Reading[] = [];
    for (const x of readingsOf(i)) for (const y of readingsOf(j)) { none.push({ sql: `${x.not} AND ${y.not}`, ids: [x.id, y.id, 'scope:all', 'document_count'] }); first.push({ sql: `${x.not} AND ${y.is}`, ids: [x.id, y.id, 'scope:first', 'document_count'] }); }
    if (i === 0 && (def === 'kind' || def === 'state')) for (const y of readingsOf(j)) none.push({ sql: `${def === 'kind' ? notIn('kind', 'Procedure') : notIn('state', 'released')} AND ${y.not}`, ids: [y.id, 'procedure_count', 'scope:all'] });
    for (const q of [`how many documents not ${a} or ${b}`, `how many documents excluding ${a} or ${b}`, `how many documents excluding ${a} and ${b}`]) out.push({ q, readings: none.map((r) => ({ sql: r.sql, ids: r.ids })) });
    out.push({ q: `how many documents not ${a} and ${b}`, readings: [...none, ...first] });
  }
  // a word that is a state and a yes/no column
  const neither: Reading[] = [{ sql: notIn('state', 'done', 'held'), ids: ['document.state=done'] }];
  out.push({ q: 'how many documents not done or held', readings: neither }, { q: "how many documents that weren't done or held", readings: neither }, { q: 'how many documents not held or done', readings: neither });
  out.push({ q: 'how many documents excluding done or held', readings: [...neither, { sql: `(done = 0) AND ${notIn('state', 'held')}`, ids: ['document.done=yes'] }] });
  out.push({ q: 'how many held done documents', readings: [{ sql: "state = 'held' AND done = 1", ids: ['document.done=yes'] }] });
  out.push({ q: 'how many documents not done', readings: [{ sql: notIn('state', 'done'), ids: ['document.state=done'] }, { sql: 'done = 0', ids: ['document.done=yes'] }] });
  out.push({ q: 'how many documents not done and held', readings: [
    { sql: notIn('state', 'done', 'held'), ids: ['document.state=done', 'scope:all'] }, { sql: `done = 0 AND ${notIn('state', 'held')}`, ids: ['document.done=yes', 'scope:all'] },
    { sql: `${notIn('state', 'done')} AND state = 'held'`, ids: ['document.state=done', 'scope:first'] }, { sql: "done = 0 AND state = 'held'", ids: ['document.done=yes', 'scope:first'] }] });
  return out;
}

/** the word of the question a value id (or the yes/no column "done") answers */
const wordOf = (id: string): string => (id === 'document.done=yes' ? 'done' : id.split('=')[1]!.toLowerCase().replace(/s$/, ''));
/** a reading goes with the choices made when no chosen id names something else: another column of its own words, another scope, another definition */
function goesWith(reading: Reading, choices: Record<string, string>, all: Reading[]): boolean {
  return Object.values(choices).every((id) => {
    if (reading.ids.includes(id)) return true;
    // an id that no reading of this question has is no reading of it
    if (!all.some((r) => r.ids.includes(id))) return false;
    if (id === 'document_count' || id === 'procedure_count' || id.startsWith('scope:')) return false;
    // a value of another word than the ones this reading holds
    const column = id.split('=')[0]!; const word = wordOf(id);
    return !reading.ids.some((x) => x.includes('=') && wordOf(x) === word && x.split('=')[0] !== column) && !(reading.ids.includes('procedure_count') && word === 'procedure');
  });
}

/** ask every question, take every choice of every question back, and hold each figure to the SQL truth of what was chosen */
export async function runTwoColumns(engine: Asker, db: Db, questions: Question[], at: string, tally: Tally): Promise<void> {
  const count = (where: string): number => Number((db.prepare(`SELECT count(*) AS n FROM documents WHERE ${where}`).all()[0] as { n: number }).n);
  for (const x of questions) {
    tally.questions++;
    const walk = async (choices: Record<string, string>, depth: number): Promise<void> => {
      const a = await engine.ask(x.q, Object.keys(choices).length ? { choices } : {}); tally.asks++;
      const how = `${at} "${x.q}" ${JSON.stringify(choices)}`;
      if (a.status === 'ok') {
        tally.ok++;
        const got = a.rows.length === 1 ? Object.values(a.rows[0]!).at(-1) : undefined;
        // one figure: every reading the choices leave open has to give it
        const open = x.readings.filter((r) => goesWith(r, choices, x.readings)); const truths = [...new Set(open.map((r) => count(r.sql)))];
        if (truths.length !== 1 || truths[0] !== got) tally.wrong.push(`${how} -> ${String(got)}, truth ${truths.join(' | ') || 'none'}`);
        return;
      }
      if (a.status === 'ambiguous') {
        tally.asked++;
        const c = a.clarifications![0]!;
        if (c.mention in choices || depth > 5) { tally.deadEnds.push(`asked again: ${how}`); return; }
        for (const i of c.interpretations) await walk({ ...choices, [c.mention]: i.id }, depth + 1);
        return;
      }
      tally.refused++;
      if (Object.keys(choices).length) tally.deadEnds.push(`${how} -> ${a.status}/${a.reason ?? ''}`); else tally.refusedQuestions.push(`${at} "${x.q}"`);
    };
    await walk({}, 0);
  }
}
