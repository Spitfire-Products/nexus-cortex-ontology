// SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Spitfire-Commercial
// Copyright (c) 2025-2026 Spitfire Products. See LICENSE and LICENSE-COMMERCIAL.md.
/**
 * 0.2.10: every character of a question that is not a letter, a digit or whitespace, BEFORE the words are read. The readers keep letters and digits only, so
 * a symbol that carries meaning ("!= open", "!open", "≠ open") was dropped and the opposite of the question was answered. Each one is now
 *  (1) part of a stored value, a definition's phrase or a record code, matched first;
 *  (2) punctuation that says nothing: a final ? . ! …, quotes around a phrase, a comma after a word, an apostrophe or a hyphen inside a word, the dot of a
 *      decimal or of an abbreviation, the punctuation of a greeting that opens the question, the inch mark after a number, round brackets in pairs around
 *      words (the question is read without them; refused where the question also joins or negates anything, or the pair holds a symbol that is not read);
 *  (3) READ with its meaning, written in words ("!= open" -> "not open"), where the engine has that operation;
 *  (4) else UNREAD: the question is refused and the symbol is named.
 * Nothing else is passed on. No data access beyond the values the linker already holds.
 */
import type { Ontology } from './types.js';
import type { Linker } from './linker.js';
import { NEGATORS, dimWords, escRe, findCodes, humanize } from './language.js';

export interface SymbolReading {
  /** the question with every read symbol written in words; the very question where nothing was rewritten */ question: string;
  /** the symbols written in words, with the word */ read: Array<{ symbol: string; as: string }>;
  /** the symbols that are not read: no figure */ unread: string[];
  /** one sentence for each cause of the refusal */ why?: string[];
}

const SYMBOL = /[^\p{L}\p{M}\p{N}\s]/gu;
const HAS_SYMBOL = /[^\p{L}\p{M}\p{N}\s]/u;
const HAS_WORD = /[\p{L}\p{N}]/u;
/** may stand between an operator and the word it is about */
const QUOTE = `["'“‘«„\`]?`;

export const symbolSentence = (symbol: string): string => `the symbol "${symbol}" is not read: say it in words, for example "not open"`;
/** 0.2.10: round brackets in a question that joins or negates: they can say which conditions belong together, and the readers have no brackets */
export const GROUPING = 'brackets that group conditions are not read: ask it as separate questions, or say it without brackets';

/** where the question (brackets blanked) joins conditions, and where it negates */
function connectives(q: string, benign: Uint8Array, greeting: number): { joins: number[]; nots: number[] } {
  const joins: number[] = []; const nots: number[] = [];
  for (const m of q.matchAll(/(?<![\p{L}\p{N}])(?:and|or|nor|but)(?![\p{L}\p{N}])/giu)) joins.push(m.index!);
  for (const m of q.matchAll(/[&+]/g)) joins.push(m.index!);
  // a comma of a list: not one of the greeting, of a number, or before a closing word of politeness
  for (const m of q.matchAll(/,/g)) { const i = m.index!; if (i >= greeting && !(/\d$/.test(q.slice(0, i)) && /^\d{3}(?!\d)/.test(q.slice(i + 1))) && !/^\s*(?:(?:please|thanks|thank you)(?![\p{L}\p{N}]))?[\s?!.…]*$/iu.test(q.slice(i + 1))) joins.push(i); }
  for (const m of q.matchAll(/(?<![\p{L}\p{N}])([\p{L}]+(?:['’]t)?)(?![\p{L}\p{N}])/gu)) { const w = m[1]!.toLowerCase(); if (!benign[m.index!] && (NEGATORS.has(w) || /n['’]t$/.test(w) || (w === 'other' && /^\s+than(?![\p{L}])/iu.test(q.slice(m.index! + m[0].length))))) nots.push(m.index!); }
  return { joins, nots };
}

/** the stored values and the phrases of the definitions that hold a symbol ("R&D", "scrap/waste", "50% cotton") */
function literals(ont: Ontology, linker: Linker): string[] {
  const out: string[] = [];
  const add = (x: unknown): void => { if (typeof x === 'string' && HAS_SYMBOL.test(x) && HAS_WORD.test(x)) out.push(x.trim()); };
  for (const [id, m] of Object.entries(ont.metrics)) { for (const x of m.synonyms) add(x); add(m.label); add(humanize(id)); }
  for (const [id, e] of Object.entries(ont.entities)) { add(humanize(id)); for (const x of e.synonyms ?? []) add(x); }
  for (const [id, d] of Object.entries(ont.dimensions)) {
    for (const x of dimWords(ont, id)) add(x);
    for (const [label, aliases] of Object.entries(d.values?.canonical ?? {})) { add(label); for (const x of aliases) add(x); }
    if (linker.has(id)) for (const c of linker.clusters(id)) { add(c.label); for (const x of c.raws) add(x); }
  }
  for (const x of ont.governance?.excludeTerms ?? []) add(x);
  return [...new Set(out)];
}

/** read the symbols of a question */
export function readSymbols(question: string, ont: Ontology, linker: Linker): SymbolReading {
  let q = question; const same: SymbolReading = { question, read: [], unread: [] };
  if (!HAS_SYMBOL.test(q.replace(/[?!.…\s]+$/u, ''))) return same;   // (nothing but the end of a question)
  const benign = new Uint8Array(q.length);
  const mark = (a: number, b: number): void => { benign.fill(1, a, b); };
  const markAll = (re: RegExp): void => { for (const m of q.matchAll(re)) mark(m.index!, m.index! + m[0].length); };

  // 1. stored values and definition phrases, then record codes: matched whole, before any symbol is judged
  const lower = q.toLowerCase();
  for (const phrase of literals(ont, linker)) {
    const parts = phrase.toLowerCase().split(/(\s+|[^\p{L}\p{M}\p{N}\s])/u).filter(Boolean);
    if (parts.some((p) => HAS_WORD.test(p) && !lower.includes(p))) continue;
    const body = parts.map((p) => (/^\s+$/.test(p) ? '\\s*' : HAS_SYMBOL.test(p) ? `\\s*${escRe(p)}\\s*` : escRe(p))).join('').replace(/^\\s\*|\\s\*$/g, '');
    const head = /^[\p{L}\p{N}]/u.test(phrase) ? '(?<![\\p{L}\\p{N}])' : ''; const tail = /[\p{L}\p{N}]$/u.test(phrase) ? '(?![\\p{L}\\p{N}])' : '';
    markAll(new RegExp(`${head}${body}${tail}`, 'giu'));
  }
  if (lower.length === q.length) for (const c of findCodes(lower)) mark(c.start, c.end);

  // round brackets in pairs, with a word inside, say nothing: they become spaces (the same length, so that every offset stays). Unpaired or empty ones stay
  const pairs: Array<[number, number]> = []; const opened: number[] = [];
  for (let i = 0; i < q.length; i++) {
    if (benign[i]) continue;
    if (q[i] === '(') opened.push(i);
    else if (q[i] === ')') { const a = opened.pop(); if (a !== undefined && HAS_WORD.test(q.slice(a + 1, i))) pairs.push([a, i]); }
  }
  if (pairs.length) { const c = q.split(''); for (const [a, b] of pairs) { c[a] = ' '; c[b] = ' '; } q = c.join(''); }

  // 2. punctuation that says nothing
  markAll(/(?<=[\p{L}\p{M}\p{N}])[-_‐‑](?=[\p{L}\p{N}])/gu);   // a hyphen inside a word, a date
  markAll(/(?<=\p{L})–(?=\p{L})/gu);
  markAll(/(?<![\p{L}\p{N}_])__[\p{L}\p{N}]+(?:_[\p{L}\p{N}]+)*__(?![\p{L}\p{N}_])/gu);   // a name such as __proto__ is one word
  markAll(/(?<=\d)\.(?=\d)/gu);
  markAll(/(?<![\p{L}\p{N}])(?:jan|feb|mar|apr|jun|jul|aug|sep|sept|oct|nov|dec|vs|no|st|mr|mrs|ms|dr|inc|co|ltd|corp|approx|dept|etc|excl|incl|\p{L})\./giu);
  markAll(/(?<=\d\s?(?:in|mm|cm|ft))\./giu);
  // the greeting that opens the question, with the punctuation that hangs on it ("hi! how many"; "so !open" is not this)
  const greeting = /^\s*(?:(?:please|so|ok|okay|hi|hello|hey|thanks|thank you)(?![\p{L}\p{N}])[,!:.]*(?:\s+|$))+/iu.exec(q)?.[0].length ?? 0; mark(0, greeting);
  // the end of the question (a word of politeness may still follow: "...? thanks")
  const end = /(?:[?!.…]["'”’»)\]]*\s*)+(?:(?:thanks|thank you|please)(?![\p{L}\p{N}])[\s?!.…]*)?$/iu.exec(q);
  if (end) for (let i = end.index; i < q.length; i++) if ('?!.…'.includes(q[i]!)) mark(i, i + 1);
  // a comma after a word separates
  const first = q.search(HAS_WORD); if (first >= 0) for (let i = first; i < q.length; i++) if (q[i] === ',') mark(i, i + 1);
  // quotes around a phrase: both of a pair, or neither
  for (const [open, close] of [['"', '"'], ["'", "'"], ['`', '`'], ['“', '”'], ['‘', '’'], ['«', '»'], ['„', '“']] as const) {
    for (let i = 0; i < q.length; i++) {
      if (q[i] !== open || benign[i] || HAS_WORD.test(q[i - 1] ?? '') || !/^\S/.test(q.slice(i + 1))) continue;
      for (let j = i + 2; j < q.length; j++) if (q[j] === close && !benign[j] && /\S/.test(q[j - 1]!) && !HAS_WORD.test(q[j + 1] ?? '')) { mark(i, i + 1); mark(j, j + 1); break; }
    }
  }

  // the inch mark, after the pairs (a quoted phrase may end with a number)
  for (const m of q.matchAll(/(?<=\d\s{0,2})(?:''|["”″])/gu)) mark(m.index!, m.index! + m[0].length);   // 2" = inches
  // apostrophes, after the pairs: a closing quote after an "s" is one half of a pair, not a possessive
  markAll(/(?<=[\p{L}\p{M}\p{N}])['’](?=\p{L})/gu);   // don't, today's
  markAll(/(?<=[sS])['’](?![\p{L}\p{N}])/gu);   // customers'

  // 3. what carries a meaning
  const columns = Object.entries(ont.dimensions).map(([id, d]) => ({ type: d.type, re: new RegExp(`(?<![\\p{L}\\p{N}])(?:${[...new Set(dimWords(ont, id))].map(escRe).join('|') || '(?!)'})$`, 'iu') }));
  const caps = q === q.toUpperCase() && q !== q.toLowerCase();
  const read: SymbolReading['read'] = []; const unread: string[] = []; const unreadAt: number[] = []; const edits: Array<{ a: number; b: number; to: string }> = [];
  const negatedAt: number[] = [];
  const write = (a: number, b: number, word: string): void => { if (word === 'not') negatedAt.push(a); read.push({ symbol: q.slice(a, b), as: word }); edits.push({ a, b, to: ` ${caps ? word.toUpperCase() : word} ` }); };
  const starts = (rest: string, what: string): boolean => new RegExp(`^\\s*${QUOTE}${what}`, 'u').test(rest);
  const negatorBefore = (before: string): boolean => { const w = /([\p{L}\p{N}]+(?:['’]t)?)\s*$/u.exec(before)?.[1]?.toLowerCase(); return !!w && (NEGATORS.has(w) || /n['’]t$/.test(w)); };
  /** a negation is written once, before a word that is not itself one */
  const negates = (before: string, rest: string): boolean => starts(rest, '[\\p{L}\\p{N}]') && !negatorBefore(before) && !NEGATORS.has(/^[^\p{L}\p{N}]*([\p{L}\p{N}]+)/u.exec(rest)?.[1]?.toLowerCase() ?? '');
  SYMBOL.lastIndex = 0;
  let done = 0;
  for (const m of q.matchAll(SYMBOL)) {
    const i = m.index!; if (i < done || benign[i]) continue;
    const before = q.slice(0, i); const at = (op: string): boolean => q.startsWith(op, i) && ![...Array(op.length).keys()].some((k) => benign[i + k]);
    const after = (op: string): string => q.slice(i + op.length);
    const multi = ['!==', '=/=', '!=', '<>', '≠'].find(at);
    if (multi && !/[!=<>~]$/.test(before) && negates(before, after(multi))) { write(i, i + multi.length, 'not'); done = i + multi.length; continue; }
    const one = ['!', '-', '~'].find(at);
    // directly before a word, and not after one: "!open", "-open" (a spaced dash, "a - b", is not this; nor is the minus of a number)
    if (one && (i === 0 || /[\s([]$/.test(before)) && new RegExp(`^${QUOTE}\\p{L}`, 'u').test(after(one)) && negates(before, after(one))) { write(i, i + 1, 'not'); done = i + 1; continue; }
    const cmp = ['>=', '<=', '≥', '≤', '>', '<'].find(at);
    // a comparison stands before a number, never before a date
    if (cmp && !/[<>=!~-]$/.test(before) && /^\s*\d+(?:,\d{3})*(?:\.\d+)?(?![\d\-/:]|[.,]\d)/.test(after(cmp))) {
      if (cmp === '≥') write(i, i + 1, 'at least'); else if (cmp === '≤') write(i, i + 1, 'at most');   // (the others are written in words by `preprocess`)
      done = i + cmp.length; continue;
    }
    const eq = ['==', '=', ':'].find(at);
    if (eq) {
      // "not= open" says "not" itself
      if (eq === '=' && /(?<![\p{L}\p{N}])not$/iu.test(before) && starts(after(eq), '\\p{L}')) { read.push({ symbol: 'not=', as: 'not' }); edits.push({ a: i, b: i + 1, to: ' ' }); done = i + 1; continue; }
      // "status = open", "approver: Mara": after a column's own name
      const head = before.trimEnd(); const column = columns.filter((c) => c.re.test(head));
      if (column.length && !/[!<>=~]$/.test(before) && (starts(after(eq), '\\p{L}') || ((eq === ':' || column.some((c) => c.type !== 'number')) && starts(after(eq), '[\\p{L}\\p{N}]')))) {
        if (eq === '==') edits.push({ a: i, b: i + 2, to: '=' });
        done = i + eq.length; continue;
      }
    }
    // "open & held"; "+" only where the list after a negation already reads it as "and"
    const joins = at('&') || (at('+') && [...before.matchAll(/[\p{L}\p{N}]+/gu)].some((w) => NEGATORS.has(w[0].toLowerCase())));
    if (joins && /[\p{L}\p{N}"'”’]\s*$/u.test(before) && starts(q.slice(i + 1), '[\\p{L}\\p{N}]')) { write(i, i + 1, 'and'); done = i + 1; continue; }
    // not read: the whole run of symbols is named
    let j = i; while (j < q.length) { const c = String.fromCodePoint(q.codePointAt(j)!); if (benign[j] || /\s/u.test(c) || (/[\p{L}\p{N}]/u.test(c))) break; j += c.length; }
    const run = q.slice(i, j); done = j; unreadAt.push(i);
    const shown = /^[\p{C}\p{M}]+$/u.test(run) ? [...run].map((c) => `U+${c.codePointAt(0)!.toString(16).toUpperCase().padStart(4, '0')}`).join(' ') : run;
    if (!unread.includes(shown)) unread.push(shown);
  }
  // brackets that hold a symbol which is not read are named with it
  if (pairs.some(([a, b]) => unreadAt.some((i) => i > a && i < b))) for (const x of ['(', ')']) if (!unread.includes(x)) unread.push(x);
  // ONE rule for round brackets, not a list of cases: the readers have no brackets, so a pair says nothing only in a question that joins no conditions and negates
  // nothing, inside the pair or outside it
  const { joins, nots } = pairs.length ? connectives(q, benign, greeting) : { joins: [], nots: [] };
  const grouped = pairs.length > 0 && (joins.length > 0 || nots.length > 0 || negatedAt.length > 0 || unread.some((x) => /[!~¬≠]|<>|^[-–—]+$/u.test(x)));
  if (unread.length || grouped) {
    const why = [...unread.filter((x) => !(grouped && (x === '(' || x === ')'))).map(symbolSentence), ...(grouped ? [GROUPING] : [])];
    return { question, read, unread: grouped ? [...new Set([...unread, '(', ')'])] : unread, why };
  }
  if (!edits.length && !pairs.length) return { question, read, unread };
  let out = ''; let from = 0;
  for (const e of edits) { out += q.slice(from, e.a) + e.to; from = e.b; }
  let text = (out + q.slice(from)).replace(/ {2,}/g, ' ').trim();
  if (pairs.length) text = text.replace(/ (?=[?!.,…]+(?: |$))/g, '');   // ("(open)?" reads as "open?")
  return { question: text, read, unread };
}
