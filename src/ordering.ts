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
export function parseOrdering(question: string, ont: Ontology): OrderAsk | undefined {
  const s = preprocess(question).replace(/\s+/g, ' ').trim().replace(/\s*[?!.]+$/, '');
  const lead = '(?:(?:what|which) (?:is|are|was|were) |(?:show|give|tell|list|get|find)(?: me| us)? )?(?:the )?';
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
