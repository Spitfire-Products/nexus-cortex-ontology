// SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Spitfire-Commercial
// Copyright (c) 2025-2026 Spitfire Products. See LICENSE and LICENSE-COMMERCIAL.md.
/**
 * 0.2.8: "newest ...", "oldest ...", "top 5 ...". One strict sentence shape: an ordering word, then what is ordered (read like any question, with every word
 * used), then perhaps "by <column>". The column is one the definitions single out, or the person chooses it; it is never picked silently.
 */
import type { Ontology } from './types.js';
import type { Linker } from './linker.js';
import { dimLabel, dimWords, hasFlagName, humanize } from './language.js';
import { preprocess, stem, tokenize } from './util.js';

export interface OrderAsk { /** the words that ask for the order ("newest", "top 5"): the key of a `choices` answer */ mention: string; word: string; direction: 'asc' | 'desc'; n?: number; top: boolean; /** what is ordered, in the question's words */ rest: string; by?: string }

const SUP = 'newest|latest|most recent|oldest|earliest';
const LEAD = '(?:(?:what|which) (?:is|are|was|were) |(?:show|give|tell|list|get|find)(?: me| us)? )?(?:the )?';
/** 0.2.9: the number words read as the number of an ordering */
const NUMBER_WORDS = ['one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'eleven', 'twelve'];
const WORD = NUMBER_WORDS.join('|');
/** after "latest 3" such a word makes the number a size or a span, not how many rows are meant */
const MEASURE = '(?:in|mm|cm|ft|days?|weeks?|months?|quarters?|years?)(?![a-z0-9])|\\d';
const NUMBER_FORMS: Array<{ re: RegExp; /** the number stands after the ordering word, next to what is ordered */ adjacent: boolean; top?: boolean }> = [
  { re: new RegExp(`^(?<lead>${LEAD})(?<sup>${SUP}) (?<num>[1-9]\\d{0,2}|${WORD}) (?<rest>(?!${MEASURE}).+)$`), adjacent: true },
  { re: new RegExp(`^(?<lead>${LEAD})(?<num>${WORD}) (?<sup>${SUP}) (?<rest>.+)$`), adjacent: false },
  { re: new RegExp(`^(?<lead>${LEAD})(?<sup>top|bottom) (?<num>${WORD}) (?<rest>.+)$`), adjacent: true, top: true },
];
/**
 * 0.2.9: "latest 3 recipes", "three latest recipes" and "top three recipes" written as "3 latest recipes" / "top 3 recipes", so that they are the SAME question.
 * Not where the number and the word after it are a stored value or a phrase of the definitions ("one piece", "three phase"): then the question stays as written.
 */
function numberFirst(s: string, ont: Ontology, holds: (phrase: string) => boolean): string {
  for (const f of NUMBER_FORMS) {
    const g = f.re.exec(s)?.groups; if (!g) continue;
    const num = g['num']!; const at = NUMBER_WORDS.indexOf(num); const n = at >= 0 ? at + 1 : Number(num);
    if (f.adjacent) {
      const phrase = `${num} ${tokenize(g['rest']!)[0] ?? ''}`;
      const defined = [...Object.values(ont.metrics).flatMap((m) => [...m.synonyms, ...(m.label ? [m.label] : [])]), ...Object.keys(ont.dimensions).flatMap((id) => dimWords(ont, id)), ...Object.entries(ont.entities).flatMap(([id, e]) => [humanize(id), ...(e.synonyms ?? [])])];
      if (holds(phrase) || defined.some((p) => ` ${tokenize(p.toLowerCase()).join(' ')} `.includes(` ${phrase} `))) return s;
    }
    return f.top ? `${g['lead']}${g['sup']} ${n} ${g['rest']}` : `${g['lead']}${n} ${g['sup']} ${g['rest']}`;
  }
  return s;
}
export function parseOrdering(question: string, ont: Ontology, /** is this phrase a stored value of the data? */ holds: (phrase: string) => boolean = () => false): OrderAsk | undefined {
  const s = numberFirst(preprocess(question).replace(/\s+/g, ' ').trim().replace(/\s*[?!.]+$/, ''), ont, holds);
  const lead = LEAD;
  const before = new RegExp(`^${lead}(?:(?<sup>${SUP})|(?<top>top|bottom) (?<n1>[1-9]\\d{0,2})|(?<n2>[1-9]\\d{0,2}) (?<sup2>${SUP})) (?<rest>.+)$`).exec(s);
  const after = new RegExp(`^(?:which|what) (?<rest>.+?) (?:is|was) (?:the )?(?<sup>${SUP})$`).exec(s);
  const g = (before ?? after)?.groups; if (!g) return undefined;
  const word = g['sup'] ?? g['sup2'] ?? g['top']!; const count = g['n1'] ?? g['n2'];
  let rest = g['rest']!; let by: string | undefined;
  const split = /^(.+) by (?:the )?(.+)$/.exec(rest); if (split) { rest = split[1]!; by = split[2]!; }
  // a definition that holds the word in its own phrase ("latest batch") is read as that definition
  const phrases = [...Object.values(ont.metrics).flatMap((m) => [...m.synonyms, ...(m.label ? [m.label] : [])]), ...Object.keys(ont.dimensions).flatMap((id) => dimWords(ont, id))].map((x) => ` ${tokenize(x.toLowerCase()).join(' ')} `);
  const said = ` ${tokenize(s).join(' ')} `;
  if (phrases.some((p) => ` ${p.trim()} `.includes(` ${word} `) && said.includes(p))) return undefined;
  const n = count ? Number(count) : undefined; const top = g['top'] !== undefined;
  // "newest documents" says no number: how many is meant is not certain
  if (n === undefined) { const words = tokenize(rest); const noun = words.find((w) => Object.entries(ont.entities).some(([id, e]) => [humanize(id), ...(e.synonyms ?? [])].some((x) => stem(x.toLowerCase()) === stem(w)))) ?? words[0] ?? ''; if (/[^s]s$/.test(noun)) return undefined; }
  return { mention: top ? `${word} ${n}` : word, word, direction: ['oldest', 'earliest', 'bottom'].includes(word) ? 'asc' : 'desc', ...(n !== undefined ? { n } : {}), top, rest, ...(by ? { by } : {}) };
}

/** 0.2.9: where a column's name ends and the question goes on: the words a period or a condition opens with */
const GOES_ON = /^(?:this|last|past|previous|prior|current|today|yesterday|since|between|during|before|after|in|on|from|for|of|with|without|having|that|which|where|whose|not|no|excluding|except|missing|lacking|q[1-4]|(?:19|20)\d{2})(?![a-z0-9])/;
/** is this what a column that can be ordered by is called (or "date")? */
function namesColumn(ont: Ontology, words: string): boolean {
  const want = tokenize(words).map(stem).join(' '); if (want === 'date') return true;
  return Object.keys(ont.dimensions).some((id) => ont.dimensions[id]!.type !== 'string' && [dimLabel(ont, id), ...dimWords(ont, id)].some((w) => tokenize(w).map(stem).join(' ') === want));
}
/**
 * 0.2.9: "top 4 jobs by hours this month": what stands after the column goes back to what is ordered ("jobs this month"), which then has to be read as a count with
 * every word used, like any other. Only where all of the words after "by" name no column, and what follows the longest column name opens a period or a condition.
 */
export function conditionAfterColumn(ont: Ontology, o: OrderAsk): OrderAsk {
  if (!o.by || namesColumn(ont, o.by)) return o;
  const parts = `${o.rest} by ${o.by}`.split(' by ');
  for (let i = 1; i < parts.length; i++) {
    const tail = parts.slice(i).join(' by ').replace(/^the /, '').split(' ');
    for (let k = tail.length - 1; k >= 1; k--) {
      const column = tail.slice(0, k).join(' '); if (!namesColumn(ont, column)) continue;
      const more = tail.slice(k).join(' ');
      return GOES_ON.test(more) ? { ...o, rest: `${parts.slice(0, i).join(' by ')} ${more}`, by: column.replace(/[,;:]+$/, '') } : o;
    }
  }
  return o;
}

const dimsOf = (ont: Ontology, entity: string): string[] => Object.keys(ont.dimensions).filter((id) => ont.dimensions[id]!.entity === entity);
/** the number columns that could be ordered by: no key, and no yes/no column (their kinds are asked of the source first: `linker.classify`) */
export const numberColumns = (ont: Ontology, entity: string): string[] => dimsOf(ont, entity).filter((id) => { const d = ont.dimensions[id]!; return d.type === 'number' && !/(^|_)id$/i.test(d.column) && d.column !== ont.entities[entity]!.primaryKey && !hasFlagName(d); });
/** the columns that say which row is meant: a number, code, name or title; else the key, where it is a definition */
export function identityColumns(ont: Ontology, entity: string): string[] {
  const all = dimsOf(ont, entity).filter((id) => ont.dimensions[id]!.type !== 'date');
  const named = all.filter((id) => /(^|_)(number|code|name|title|label)$/i.test(ont.dimensions[id]!.column));
  return named.length ? named : all.filter((id) => ont.dimensions[id]!.column === ont.entities[entity]!.primaryKey);
}

/** the columns this ordering can mean, and why when the definitions single one out */
export function orderColumns(ont: Ontology, linker: Linker, entity: string, o: OrderAsk): { columns: string[]; why?: string } {
  const dates = dimsOf(ont, entity).filter((id) => ont.dimensions[id]!.type === 'date');
  const numbers = numberColumns(ont, entity).filter((id) => { const k = linker.columnKind(id); return !!k && k.kind === 'other' && !k.expected && k.doubt === undefined && !!k.hasValues; });
  // "the date" of a thing: a column of the table that the definitions call just that ("date", "<noun> date"), also through a second dimension over the column
  const nouns = [humanize(entity), ...(ont.entities[entity]!.synonyms ?? [])].map((x) => x.toLowerCase());
  const called = dimsOf(ont, entity).filter((id) => (ont.dimensions[id]!.synonyms ?? []).some((x) => x.toLowerCase() === 'date' || nouns.some((n) => x.toLowerCase() === `${n} date`)));
  const marked = dates.filter((id) => called.some((c) => ont.dimensions[c]!.column === ont.dimensions[id]!.column));
  if (o.by) {
    const want = tokenize(o.by).map(stem).join(' ');
    if (want === 'date') return marked.length === 1 ? { columns: marked, why: 'the column the definitions call "date"' } : { columns: dates };
    return { columns: [...dates, ...numbers].filter((id) => [dimLabel(ont, id), ...dimWords(ont, id)].some((w) => tokenize(w).map(stem).join(' ') === want)) };
  }
  const pool = o.top ? [...dates, ...numbers] : dates;
  if (!o.top && marked.length === 1) return { columns: marked, why: dates.length > 1 ? 'the column the definitions call "date"' : 'the one date column' };
  return { columns: pool, ...(pool.length === 1 ? { why: o.top ? 'the one column to order by' : 'the one date column' } : {}) };
}
