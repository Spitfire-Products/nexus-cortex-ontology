// SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Spitfire-Commercial
// Copyright (c) 2025-2026 Spitfire Products. See LICENSE and LICENSE-COMMERCIAL.md.
/**
 * 0.2.8: a refusal a page can act on. Nothing here gives or changes a figure: it names the question's own words that caused a refusal, says when a question
 * asks for content instead of a count (`not_a_count`), and writes OTHER questions that the engine then has to answer before they are suggested.
 */
import type { Answer, Ontology, QuestionWords } from './types.js';
import type { Linker } from './linker.js';
import { NEGATORS, dimLabel, dimWords, escRe, findCodes, humanize, skippable } from './language.js';
import { OPERATOR_WORDS } from './operators.js';
import { checkRefusal } from './resolver.js';
import { parseTime } from './time.js';
import { preprocess, stem, tokenize } from './util.js';

/** words that ask for a figure, a ranking or a list: a question holding one is never `not_a_count` */
const FIGURE = new Set(['number', 'count', 'counts', 'total', 'totals', 'sum', 'average', 'avg', 'mean', 'median', 'top', 'bottom', 'most', 'least', 'fewest', 'first', 'last', 'newest', 'oldest', 'latest', 'earliest', 'recent',
  'longest', 'shortest', 'largest', 'smallest', 'biggest', 'highest', 'lowest', 'list', 'all', 'per', 'each', 'every', 'percent', 'percentage', 'share', 'ratio', 'amount', 'quantity', 'more', 'fewer', 'less']);
const ASKING = new Set(['who', 'whom', 'whose', 'when', 'where', 'why', 'what', 'which', 'how']);
const grammar = (w: string): boolean => skippable(w) || ASKING.has(w) || NEGATORS.has(w) || w.length < 2 || /^\d/.test(w);

interface Vocabulary { /** every word of any definition phrase */ words: Set<string>; /** words of the counts' own phrases */ metricWords: Set<string>; phrases: string[][]; nouns: string[][]; entityOfNoun: (w: string) => string | undefined; value: (text: string) => boolean; known: (w: string) => boolean }
export function vocabulary(ont: Ontology, linker: Linker): Vocabulary {
  const cut = (x: string): string[] => tokenize(x.toLowerCase()).map(stem);
  const metricPhrases = Object.entries(ont.metrics).flatMap(([id, m]) => [...m.synonyms, ...(m.label ? [m.label] : []), humanize(id)]).map(cut);
  const entity = Object.entries(ont.entities).flatMap(([id, e]) => [humanize(id), ...(e.synonyms ?? [])].map((x) => ({ id, words: cut(x) })));
  const phrases = [...metricPhrases, ...entity.map((e) => e.words), ...Object.keys(ont.dimensions).flatMap((id) => dimWords(ont, id)).map(cut), ...(ont.governance?.excludeTerms ?? []).map(cut)].filter((p) => p.length);
  // a noun: a table's own name, or a count named by one plural word ("soups")
  const nouns = [...entity.map((e) => e.words), ...Object.values(ont.metrics).filter((m) => m.agg === 'count').flatMap((m) => m.synonyms).filter((x) => /^\p{L}+[^s]s$|^\p{L}+sses$/u.test(x.toLowerCase())).map((x) => [stem(x.toLowerCase().replace(/sses$/, 'ss'))])];
  const words = new Set(phrases.flat().filter((w) => !grammar(w)));
  const value = (text: string): boolean => Object.keys(ont.dimensions).some((d) => linker.has(d) && linker.lookup(d, text).length > 0);
  return {
    words, metricWords: new Set(metricPhrases.flat().filter((w) => !grammar(w))), phrases, nouns, value,
    entityOfNoun: (w) => entity.find((e) => e.words.length === 1 && e.words[0] === stem(w))?.id,
    known: (w) => words.has(stem(w)) || value(w),
  };
}

/** 0.2.9: the openings that ask how something is done, or whom to ask */
const OPENINGS = "how do i|how to|how can i|how should|what is the procedure|what['’]s the procedure|where do i|who do i";
/** 0.2.10: the polite lead-ins an opening may follow (the README lists them): only ones a counting question is answered after too */
const LEAD_INS = "(?:can|could|would|will) you (?:please )?(?:tell|show) (?:me|us)|(?:tell|show) (?:me|us)|do you know|i (?:need|want) to know|let me know";
/** 0.2.10: the word order an opening takes after a lead-in ("... how I open a job") */
const INDIRECT = 'how i|what the procedure is|(?:where|who) i (?:can|should|need to|have to)';
const HOW_TO = new RegExp(`^[\\s"'“‘(]*(?:(?:please|so|ok|okay|hi|hello|hey)[\\s,!:]+)*(?:(?:${LEAD_INS})[\\s,:]+(?:please[\\s,]+)?(${OPENINGS}|${INDIRECT})|(${OPENINGS}))(?![a-z0-9])`);
/** the words that ask for a figure after all ("how do I find the number of open jobs") */
const COUNTING = /(?<![a-z0-9])(?:how many|how much|number of|count|counts|total|totals|sum|average|avg|mean|median|percent|percentage|ratio|share of|amount of|quantity of)(?![a-z0-9])/;
/**
 * 0.2.9: "how do I open a job" is a question for content also where a noun or a value of the definitions follows ("open" is a status). Such an opening with no
 * counting word, no period and no record code. Returns the words of the opening, or nothing.
 */
export function howTo(question: string, ont: Ontology, now: Date): string[] | undefined {
  const s = preprocess(question); const m = HOW_TO.exec(s);
  return m && !COUNTING.test(s) && !findCodes(s).length && !parseTime(s, ont.time, now) ? wordsOfQuestion((m[1] ?? m[2])!) : undefined;
}

/** the question's words, lower-cased, a code kept whole */
function wordsOfQuestion(question: string): string[] {
  const s = preprocess(question); const codes = findCodes(s);
  const out: Array<{ at: number; w: string }> = codes.map((c) => ({ at: c.start, w: c.text }));
  for (const m of s.matchAll(/[\p{Ll}\p{Lo}\p{Lm}\p{M}\p{N}]+(?:\.[0-9]+)?/gu)) if (!codes.some((c) => m.index! >= c.start && m.index! < c.end)) out.push({ at: m.index!, w: m[0] });
  return out.sort((a, b) => a.at - b.at).map((x) => x.w);
}

/**
 * NOT A COUNT: decided by structure, not by topics. All of:
 *  1. no word that asks for a figure, a ranking or a list ("how many", "count", "top", "newest", "all", "per" ...), no period and no record code;
 *  2. at least one word that no definition phrase and no stored value holds;
 *  3. either nothing of the definitions is named (no whole phrase, no value, no word of a count's own phrases), or only a NOUN is, and the question asks
 *     for what a thing says: "show me the <unknown> <noun>" (one thing) or "<noun> <unknown> <unknown>" ("... mention <something>").
 * Returns the unknown words, or nothing.
 */
export function notACount(question: string, ont: Ontology, linker: Linker, now: Date): string[] | undefined {
  const s = preprocess(question);
  if (findCodes(s).length || parseTime(s, ont.time, now) || /(?<![a-z0-9])(?:how many|how much)(?![a-z0-9])/.test(s)) return undefined;
  const toks = wordsOfQuestion(question); if (toks.some((t) => FIGURE.has(t))) return undefined;
  const v = vocabulary(ont, linker);
  const foreign = toks.map((t) => !grammar(t) && !v.known(t)); if (!foreign.some(Boolean)) return undefined;
  const stems = toks.map(stem);
  const spans = (list: string[][]): Array<[number, number]> => list.flatMap((p) => stems.flatMap((_, i): Array<[number, number]> => (p.every((w, k) => stems[i + k] === w) ? [[i, i + p.length]] : [])));
  const named = spans(v.phrases.filter((p) => p.some((w) => !grammar(w))));
  for (let n = 1; n <= 4; n++) for (let i = 0; i + n <= toks.length; i++) if (!(n === 1 && grammar(toks[i]!)) && v.value(toks.slice(i, i + n).join(' '))) named.push([i, i + n]);
  const unknown = [...new Set(toks.filter((_, i) => foreign[i]))];
  if (!named.length && !stems.some((w) => v.metricWords.has(w))) return unknown;
  const nouns = spans(v.nouns);
  const isNoun = (i: number): boolean => nouns.some(([a, b]) => i >= a && i < b);
  if (!nouns.length || toks.some((t, i) => !isNoun(i) && !grammar(t) && !foreign[i])) return undefined;
  // "show me the <unknown> <noun>": one thing, named by what it is about
  const [from, to] = nouns[nouns.length - 1]!;
  const one = to === toks.length && !/[^s]s$/.test(toks[to - 1]!) && /^(?:please\s+)?(?:show|find|open|give|get|fetch|display|where\s+is|what\s+is|what's|i\s+need|i\s+want|do\s+we\s+have|is\s+there|can\s+i\s+(?:see|get|have))(?![a-z0-9])/.test(s);
  if (one) { let k = from - 1; let between = 0; while (k >= 0 && foreign[k]) { k--; between++; } if (between && ['the', 'a', 'an'].includes(toks[k] ?? '')) return unknown; }
  // "<noun> <unknown> <unknown>": what the things say
  let k = nouns[0]![1]; if (['that', 'which'].includes(toks[k] ?? '')) k++;
  return foreign[k] && toks.slice(k + 1).some((_, i) => foreign[k + 1 + i]) ? unknown : undefined;
}

const tokensIn = (question: string, list: string[]): string[] => { const wanted = new Set(list.flatMap((x) => wordsOfQuestion(x))); return [...new Set(wordsOfQuestion(question).filter((w) => wanted.has(w)))]; };

/** the question's own words behind an answer that is not `ok` */
export function causeWords(question: string, a: Answer, ont: Ontology, linker: Linker, now: Date): QuestionWords {
  const out: QuestionWords = { unknown: [], unsupported: [], ambiguous: [] };
  const period = (): string[] => { const t = parseTime(preprocess(question), ont.time, now); return t ? tokensIn(question, [t.matched]) : []; };
  if (a.status === 'ambiguous') { out.ambiguous = tokensIn(question, (a.clarifications ?? []).flatMap((c) => (c.mention === 'time' ? period() : [c.mention]))); return out; }
  if (a.reason === 'excluded_term') { const term = checkRefusal(question, ont)?.term; if (term) { const stems = new Set(tokenize(term.toLowerCase()).map(stem)); out.unsupported = wordsOfQuestion(question).filter((w) => stems.has(stem(w))); } return out; }
  if (a.reason === 'no_time_dimension') { out.unsupported = period(); return out; }
  const causes = tokensIn(question, (a.droppedWords ?? a.unmatchedWords ?? a.ignored ?? []).filter((w) => !w.startsWith('(')));
  const v = vocabulary(ont, linker);
  for (const w of causes) (/^\d/.test(w) || FIGURE.has(w) || OPERATOR_WORDS.has(w) || NEGATORS.has(w) || ASKING.has(w) || v.known(w) ? out.unsupported : out.unknown).push(w);
  return out;
}

/** what can be asked about: the columns of the counted table (all tables when none was found) and the counts */
export function knownList(a: Answer, ont: Ontology): { definitions: string[]; metrics: string[] } {
  const used = a.definitionsUsed.find((d) => d.kind === 'metric'); const base = used ? ont.metrics[used.id]?.base : undefined;
  return {
    definitions: [...new Set(Object.entries(ont.dimensions).filter(([, d]) => !base || d.entity === base).map(([id]) => dimLabel(ont, id)))],
    metrics: [...new Set(Object.entries(ont.metrics).map(([id, m]) => m.synonyms[0] ?? humanize(id)))],
  };
}

/** words that hang on a word that is taken out */
const HANGING = ['the', 'a', 'an', 'in', 'on', 'at', 'of', 'for', 'from', 'with', 'by', 'to', 'and', 'or', ...NEGATORS];
function without(question: string, drop: string[]): { question: string; leftOut: string[] } | undefined {
  let text = question.toLowerCase().replace(/\s*[?!.]+\s*$/, ''); const gone = new Set<string>();
  for (const w of drop) {
    const re = new RegExp(`(?<![\\p{L}\\p{N}])((?:(?:${[...new Set(HANGING)].join('|')})\\s+)*)${escRe(w)}(?![\\p{L}\\p{N}])`, 'gu');
    text = text.replace(re, (_, hung: string) => { gone.add(w); for (const h of hung.trim().split(/\s+/)) if (NEGATORS.has(h)) gone.add(h); return ' '; });
  }
  for (;;) { const shorter = text.replace(new RegExp(`(?<![\\p{L}\\p{N}])(?:${[...new Set(HANGING)].join('|')})\\s*$`, 'u'), '').trimEnd(); if (shorter === text) break; text = shorter; }
  text = text.replace(/\s+/g, ' ').trim();
  return text && gone.size ? { question: text, leftOut: tokensIn(question, [...gone]) } : undefined;
}

/** other questions worth trying, best first. NONE is suggested until the engine has answered it. */
export function rewordings(question: string, words: QuestionWords, ont: Ontology, linker: Linker): Array<{ question: string; leftOut: string[] }> {
  const s = preprocess(question); const counting = /(?<![a-z0-9])(?:how many|number of|count of|count|list)(?![a-z0-9])/.test(s);
  const all = [...words.unknown, ...words.unsupported, ...words.ambiguous];
  const out: Array<{ question: string; leftOut: string[] }> = [];
  const push = (x: { question: string; leftOut: string[] } | undefined): void => { if (x && x.question !== s.replace(/\s*[?!.]+\s*$/, '') && !out.some((y) => y.question === x.question)) out.push(x); };
  if (words.unknown.length) push(without(question, words.unknown));
  const v = vocabulary(ont, linker); const toks = wordsOfQuestion(question);
  const noun = toks.find((t) => v.entityOfNoun(t)); const base = noun ? v.entityOfNoun(noun) : undefined;
  // a word of a count's phrase that was not enough on its own ("ready" of "ready for tasting"): that count, asked by its whole phrase.
  // Not where the question asked for something else than a count of rows ("average ...", "longest ...")
  if ((counting || /^(?:what|which)(?![a-z0-9])/.test(s)) && !words.unsupported.some((w) => FIGURE.has(w) || OPERATOR_WORDS.has(w) || NEGATORS.has(w))) {
    const partial = new Set(all.filter((w) => v.metricWords.has(stem(w))).map(stem));
    const cut = (x: string): string[] => tokenize(x.toLowerCase()).map(stem);
    const phrases = Object.values(ont.metrics).filter((m) => m.agg === 'count' && (!base || m.base === base)).flatMap((m) => m.synonyms)
      .filter((x) => !tokenize(x.toLowerCase()).some((w) => NEGATORS.has(w)) && cut(x).some((w) => partial.has(w)))
      // the plainest phrase first: one that names the noun, then the shortest
      .sort((a, b) => Number(!!noun && cut(b).includes(stem(noun))) - Number(!!noun && cut(a).includes(stem(noun))) || cut(a).length - cut(b).length);
    if (phrases[0]) push({ question: `how many ${phrases[0].toLowerCase()}`, leftOut: all.filter((w) => !cut(phrases[0]!).includes(stem(w))) });
  }
  if (counting && all.length) {
    push(without(question, all));
    if (noun) push({ question: `how many ${noun.endsWith('s') ? noun : `${noun}s`}`, leftOut: all });
  }
  return out;
}
