// SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Spitfire-Commercial
// Copyright (c) 2025-2026 Spitfire Products. See LICENSE and LICENSE-COMMERCIAL.md.
/**
 * 0.2.11: four forms of question that the word readers refuse, each read as a WHOLE or not at all. Nothing here reads data or gives a figure: it says which form
 * a question has and which columns its words name; the engine decides, and only where the usual reading gives no answer.
 *  - the top place: "who published the most", "which author wrote the most documents"
 *  - a negated period: "documents not revised in the last two years"
 *  - what needs something: "how many documents need review this month"
 *  - one record's cell: "who wrote AB-1", "when is the next review of AB-1", "is AB-1 current"
 * 0.2.12: and where "no." means number (`numberWords`), which column points at another record, and the one-word negations.
 */
import type { Ontology } from './types.js';
import { NEGATORS, dateColumnWords, dimLabel, dimWords, findCodes, humanize, verbRoot } from './language.js';
import { stem, tokenize } from './util.js';

const key = (s: string): string => tokenize(s.toLowerCase()).map(stem).join(' ');
/** the question without its closing marks and without a polite lead-in */
const bare = (q: string): string => q.toLowerCase().replace(/[’]/g, "'").replace(/[\s?.!]+$/u, '').replace(/\s+/g, ' ').trim()
  .replace(/^(?:(?:please|so|ok|okay|hi|hello|hey)[,!]? )*(?:(?:(?:can|could|would) you (?:please )?(?:tell|show) me|tell me|show me|do you know) )?/, '');

/** the nouns a table is called by */
export const nounsOf = (ont: Ontology, entity: string): string[] => [humanize(entity), ...(ont.entities[entity]!.synonyms ?? [])].map((x) => x.toLowerCase());
/** the dimensions one of whose own words is this phrase */
export const columnsNamed = (ont: Ontology, phrase: string): string[] => Object.keys(ont.dimensions).filter((id) => dimWords(ont, id).some((w) => key(w) === key(phrase)));
/** the column a verb names the person of: "who wrote" asks the author. Only these, and a column the file itself calls by the verb */
const PERSON: Record<string, string[]> = {
  wrote: ['author', 'writer', 'written by', 'wrote'], written: ['author', 'writer', 'written by', 'wrote'], authored: ['author', 'authored by', 'authored'],
  created: ['creator', 'created by'], made: ['creator', 'made by', 'maker'], holds: ['owner', 'holder', 'held by'],
  published: ['publisher', 'published by'], approved: ['approver', 'approved by'], owns: ['owner', 'owned by'], owned: ['owner', 'owned by'],
  released: ['releaser', 'released by'], reviewed: ['reviewer', 'reviewed by'], signed: ['signer', 'signatory', 'signed by'], 'signed off': ['signer', 'signed off by'],
  issued: ['issuer', 'issued by'], closed: ['closer', 'closed by'], completed: ['completed by'], rejected: ['rejecter', 'rejected by'],
};
/** verbs of authorship and ownership: with no definition for the verb, the plain count per that person's column IS the reading (the other verbs say which rows count) */
export const AUTHORSHIP = new Set(['wrote', 'written', 'authored', 'created', 'made', 'owns', 'owned', 'holds']);
export const personWords = (verb: string): string[] => PERSON[verb] ?? [];
export const personColumns = (ont: Ontology, verb: string): string[] => [...new Set(personWords(verb).flatMap((w) => columnsNamed(ont, w)))].filter((id) => ont.dimensions[id]!.type === 'string');

/** does a date column record when this was done? Only a column that says so in the past ("revised_on"): a "next_review" date does not say when it was reviewed */
const records = (column: string, verb: string): boolean => dateColumnWords(column).some((w) => /ed$/.test(w) && verbRoot(w) === verbRoot(verb));

/** is this date column named for the verb? ("published_on", or a column the file calls "published date") */
export const verbDate = (ont: Ontology, id: string, verb: string): boolean => records(ont.dimensions[id]!.column, verb) || dimWords(ont, id).some((w) => [verb, `${verb} date`].some((x) => key(w) === key(x)));

// ───────────── the top place ─────────────
export interface TopAsk { /** the words asked about, as the person wrote them */ mention: string; /** the columns that could be meant */ dims: string[];
  /** the counted noun ("documents"), '' when none was said */ noun: string; /** a period or a condition after it */ rest: string;
  /** the verb of the question ("published"); '' for "which <column> has the most" */ verb: string;
  /** the column named is not the one of the person who did it ("which type published the most"): the verb is not read */ notAgent?: true }
const VERBS = 'published|wrote|written|authored|created|made|owns|owned|holds|approved|released|reviewed|signed off|signed|issued|closed|completed|rejected';
/** the verbs of the one-record form ("who wrote AB-1") */
const CELL_VERBS = 'published|wrote|written|authored|approved|owns|owned';
const OPENS = /(?:^| )(?=(?:in|on|with|without|since|this|last|past|during|for|that|which|where|from) )/;
/** "who published the most ...", "which <column> <verb | has> the most ..." */
export function parseTop(question: string, ont: Ontology): TopAsk | undefined {
  const q = bare(question);
  const who = new RegExp(`^who(?: has)? (${VERBS}) (?:the )?most(?: (.+))?$`).exec(q);
  const which = who ? null : new RegExp(`^(?:which|what) (.+?) (?:(has|have) (${VERBS}) |(has|have|${VERBS}) )(?:the )?most(?: (.+))?$`).exec(q);
  let dims: string[]; let tail: string; let mention: string; let verb = ''; let notAgent = false;
  if (who) { verb = who[1]!; dims = personColumns(ont, verb); tail = who[2] ?? ''; mention = `who ${verb} the most`; }
  else if (which) {
    const said = which[3] ?? which[4]!; verb = said === 'has' || said === 'have' ? '' : said;
    dims = columnsNamed(ont, which[1]!).filter((id) => ont.dimensions[id]!.type !== 'date');
    // "which author published the most" is not "who wrote": the verb has to be the column's own
    if (verb) { const own = dims.filter((id) => personColumns(ont, verb).includes(id)); if (own.length) dims = own; else notAgent = true; }
    tail = which[5] ?? ''; mention = `which ${which[1]} ${which[2] ? `${which[2]} ` : ''}${said} the most`;
  } else return undefined;
  if (!dims.length) return undefined;
  const at = OPENS.exec(tail); const noun = (at ? tail.slice(0, at.index) : tail).trim(); const rest = (at ? tail.slice(at.index) : '').trim();
  // "the most recent", "the most often": not a count of things; "by ..." would be a second grouping
  if (/^(?:recent|recently|often|common|commonly|frequent|frequently|latest|new|times)(?: |$)/.test(noun) || /(?:^| )(?:by|per|each|most|least|than)(?: |$)/.test(tail)) return undefined;
  return { mention, dims, noun, rest, verb, ...(notAgent ? { notAgent: true as const } : {}) };
}

/** the forms of a verb a definition may be called by. A closed list: "publisher" or "author" are not forms of "published" or "authored" */
const FORMS: Record<string, string[]> = {
  published: ['publish', 'publishes', 'published', 'publishing'], wrote: ['write', 'writes', 'writing', 'wrote', 'written'], written: ['write', 'writes', 'writing', 'wrote', 'written'],
  authored: ['authored', 'authoring'], approved: ['approve', 'approves', 'approved', 'approving'], owns: ['own', 'owns', 'owned', 'owning'], owned: ['own', 'owns', 'owned', 'owning'],
  // (a form that is also a noun, "issues", "reviews", "releases", is left out: a count of those things is no definition of the verb)
  created: ['create', 'creates', 'created', 'creating'], made: ['made'], holds: ['holds', 'held', 'holding'], released: ['released', 'releasing'], reviewed: ['reviewed', 'reviewing'],
  signed: ['signed', 'signing'], 'signed off': ['signed', 'signing'], issued: ['issued', 'issuing'], closed: ['closed', 'closing'], completed: ['completed', 'completing'], rejected: ['rejected', 'rejecting'],
};
/**
 * The counts of the file whose name or synonym holds the verb of "who <verb> the most". `exact` = called "<verb>", or "<noun> <verb>" / "<verb> <noun>".
 * `plain` = a name of nothing but the verb and the counted thing. `narrow` = the name says more ("published by access code"): never chosen unasked.
 * A name that negates ("not published") is no definition of the verb.
 */
export function verbCounts(ont: Ontology, verb: string, base: string, noun: string): { exact: string[]; plain: string[]; narrow: string[]; /** counts of other tables that hold the verb */ elsewhere: string[] } {
  const forms = FORMS[verb] ?? [verb]; const words = (x: string): string[] => tokenize(x.toLowerCase().replace(/[_.]/g, ' '));
  const things = new Set([...nounsOf(ont, base), noun, 'count', 'number of the', 'all'].flatMap(words).map(stem));
  const exact: string[] = []; const plain: string[] = []; const narrow: string[] = []; const elsewhere: string[] = [];
  for (const [id, m] of Object.entries(ont.metrics)) {
    if (m.agg !== 'count') continue;
    // ("signed off": the name has to hold both words, and is then read without the "off")
    const names = [id, ...m.synonyms].map(words).filter((w) => !verb.endsWith(' off') || w.includes('off')).map((w) => (verb.endsWith(' off') ? w.filter((x) => x !== 'off') : w))
      .filter((w) => w.some((x) => forms.includes(x)) && !w.some((x) => NEGATORS.has(x)));
    if (!names.length || words(id).some((x) => NEGATORS.has(x))) continue;
    if (noun && names.some((w) => forms.some((f) => w.join(' ') === `${words(noun).join(' ')} ${f}` || w.join(' ') === `${f} ${words(noun).join(' ')}`))) exact.push(id);
    else if (!noun && m.base === base && names.some((w) => w.length === 1)) exact.push(id);
    if (m.base !== base) { elsewhere.push(id); continue; }
    (names.some((w) => w.every((x) => forms.includes(x) || things.has(stem(x)))) ? plain : narrow).push(id);
  }
  return { exact, plain, narrow, elsewhere };
}

// ───────────── a negated period ─────────────
export interface NotSinceAsk { verb: string; dims: string[]; /** the period as written ("in the last two years") */ period: string; /** the question without the negation and the period */ rest: string; said: string;
  /** what the question says about rows with no date ("counting / leaving out those with no revised date"), when it does */ empties?: 'counted' | 'left_out' }
/** "... not revised in the last two years": only a period that runs up to now, so that "not" has one meaning (nothing on or after its first day) */
export function parseNotSince(question: string, ont: Ontology): NotSinceAsk | undefined {
  let q = bare(question);
  const tailed = /^(.+?),? (counting|leaving out) (?:those|the ones) with no (.+)$/.exec(q); if (tailed) q = tailed[1]!;
  const m = /^(.*?)(?: (?:that|which))?(?: (?:were|was|have|has|had|are|is|did))?(?: not| never|n't)(?: been)? (\p{L}+ed) ((?:(?:in|within|during|over) (?:the )?(?:last|past) (?:(?:\d+|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve) )?(?:days?|weeks?|months?|quarters?|years?))|since \d{4}-\d{2}-\d{2})((?: .*)?)$/u
    .exec(q.replace(/\b(were|was|have|has|had|are|is|did)n't\b/g, '$1 not'));
  if (!m) return undefined;
  const head = m[1]!.trim(); const verb = m[2]!; const period = m[3]!; const tail = m[4]!.trim();
  const rest = `${head} ${tail}`.trim();
  // another negation or an "or" beside it could be read two ways
  if (!head || /(?:^| )(?:not|no|never|without|except|excluding|or|nor|neither|but|other)(?: |$)|n't/.test(rest)) return undefined;
  // the file's own definition first: a date it calls "last <verb>"; else the dates whose column records the verb, or that the file calls by it
  const dated = Object.keys(ont.dimensions).filter((id) => ont.dimensions[id]!.type === 'date');
  const called = (id: string, ...names: string[]): boolean => dimWords(ont, id).some((w) => names.some((x) => key(w) === key(x)));
  const last = dated.filter((id) => called(id, `last ${verb}`, `last ${verb} date`));
  let dims = last.length ? last : dated.filter((id) => records(ont.dimensions[id]!.column, verb) || called(id, verb, `${verb} date`));
  if (tailed) dims = dims.filter((id) => key(dimLabel(ont, id)) === key(tailed[3]!));
  if (!dims.length) return undefined;
  return { verb, dims, period, rest, said: `not ${verb} ${period}`, ...(tailed ? { empties: tailed[2] === 'counting' ? 'counted' as const : 'left_out' as const } : {}) };
}

// ───────────── what needs something ─────────────
export interface NeedAsk { entity: string; /** the word needed ("review") */ word: string; /** "this month", or '' */ period: string; phrase: string }
/** "how many documents need review (this month)": nothing but the noun, the word and the period */
export function parseNeed(question: string, ont: Ontology): NeedAsk | undefined {
  const m = /^(?:(?:how many|which|what|number of|count of|list) )?(.+?) (need|needs|require|requires|are due for|is due for|due for) (?:a |an )?(\p{L}+)(?: (this (?:week|month|quarter|year)))?$/u.exec(bare(question));
  if (!m) return undefined;
  const entity = Object.keys(ont.entities).find((e) => nounsOf(ont, e).some((n) => key(n) === key(m[1]!)));
  return entity ? { entity, word: m[3]!, period: m[4] ?? '', phrase: `${m[2]} ${m[3]}` } : undefined;
}
/** the date columns of a table whose own words hold the word */
export const dateColumnsWith = (ont: Ontology, entity: string, word: string): string[] =>
  Object.entries(ont.dimensions).filter(([id, d]) => d.entity === entity && d.type === 'date' && dimWords(ont, id).some((w) => tokenize(w).map(stem).includes(stem(word)))).map(([id]) => id);

// ───────────── one record's cell ─────────────
export interface CellAsk {
  /** the record code, as the question writes it */ code: string;
  /** `column`: the cell of these words; `is`: whether the record is "<word>" */ kind: 'column' | 'is';
  /** the two follow-ups of a yes / no that was asked back, the value in quotes: "is the <column> of X the stored value "V"" and "is X other than "V"" */ said?: 'value' | 'other';
  /** the dimensions the words name (empty = no column is called so) */ dims: string[];
  /** the words that ask ("who wrote", "next review date", "current") */ words: string;
  /** what would be missing */ lacking: string;
  /** the tables the noun before the code names ("form AB-1"); absent = no noun was said */ entities?: string[];
}
// a record is named by its own identifier in its own table, and by nothing else
const ID_WORDS = ['identifier', 'number', 'code', 'ref', 'key', 'num', 'no', 'id', 'nr'];
/** columns that hold text or point at another record: never an identifier, whatever a definition calls them */
const NEVER_OWN = new Set(['title', 'note', 'notes', 'description', 'comment', 'comments', 'remark', 'remarks', 'summary', 'text', 'replaces', 'replaced', 'supersedes', 'superseded', 'parent', 'previous', 'prev', 'related', 'see', 'original', 'old', 'new', 'next', 'merged', 'copied', 'moved']);
const columnTokens = (column: string): string[] => column.replace(/([a-z0-9])([A-Z])/g, '$1 $2').toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean);
/**
 * What a column is to one table, by the definitions and its name. `key`: the entity's declared key and named like its own identifier. `unique`: an identifier only
 * when no two rows of the data hold the same value (another declared key, a column named like an identifier, a column a definition calls "code" / "id" / "number").
 * undefined: never an identifier of this table.
 */
export function identifierKind(ont: Ontology, id: string): 'key' | 'unique' | undefined {
  const d = ont.dimensions[id]!; if (d.type !== 'string') return undefined;
  const parts = columnTokens(d.column); if (!parts.length || parts.some((t) => NEVER_OWN.has(t))) return undefined;
  const namesOf = (e: string): string[] => [e, ont.entities[e]!.table, ...nounsOf(ont, e)].map((n) => columnTokens(n).join(''));
  const own = namesOf(d.entity);
  // "doc" of "document": a shortening of the table's own name
  const isOwn = (w: string): boolean => own.some((n) => n === w || stem(n) === stem(w) || (w.length >= 3 && n.startsWith(w)));
  const last = parts[parts.length - 1]!; let before: string | undefined;
  if (ID_WORDS.includes(last)) before = parts.slice(0, -1).join('');
  else { const tail = parts.length === 1 ? ID_WORDS.find((w) => last.length > w.length && last.endsWith(w) && isOwn(last.slice(0, -w.length))) : undefined; if (tail) before = last.slice(0, -tail.length); }
  const ownName = before !== undefined && (before === '' || isOwn(before));
  const declared = ont.entities[d.entity]!.primaryKey.trim() === d.column;
  // another table's name in it: that table's identifier, held here
  if (!ownName && Object.keys(ont.entities).some((e) => e !== d.entity && parts.some((t) => namesOf(e).some((n) => stem(n) === stem(t))))) return undefined;
  if (declared) return ownName ? 'key' : 'unique';
  if (ownName) return 'unique';
  const calls = new Set(['code', 'id', 'number', ...nounsOf(ont, d.entity).flatMap((n) => ID_WORDS.map((w) => `${n} ${w}`))].map(key));
  return before === undefined && (d.synonyms ?? []).some((x) => calls.has(key(x))) ? 'unique' : undefined;
}

/** the question about ONE record: its code and the column asked for, and nothing else */
export function parseCell(question: string, ont: Ontology): CellAsk | undefined {
  const text = question.replace(/[’]/g, "'"); const lower = text.toLowerCase(); if (lower.length !== text.length) return undefined;
  const codes = findCodes(lower); if (codes.length !== 1) return undefined;
  const at = codes[0]!; const code = text.slice(at.start, at.end);
  // the noun before the code is part of naming the record ("the document AB-1")
  const nouns = Object.keys(ont.entities).flatMap((e) => nounsOf(ont, e)).sort((a, b) => b.length - a.length); let named: string[] | undefined;
  let head = lower.slice(0, at.start).replace(/\s+/g, ' '); const tail = lower.slice(at.end).replace(/[\s?.!]+$/u, '').replace(/\s+/g, ' ').trim();
  for (const n of nouns) if (head.endsWith(` ${n} `) || head === `${n} `) { named = Object.keys(ont.entities).filter((e) => nounsOf(ont, e).includes(n)); head = head.slice(0, -n.length - 1).replace(/(?:^| )the $/, ' '); break; }
  const q = `${bare(`${head}@`)}${tail ? ` ${tail}` : ''}`;
  const about = named ? { entities: named } : {};
  const column = (words: string, dims: string[], lacking = `no column is called "${words}"`): CellAsk => ({ code, kind: 'column', dims, words, lacking, ...about });
  let m: RegExpExecArray | null;
  if ((m = new RegExp(`^who (${CELL_VERBS}) @$`).exec(q))) return column(`who ${m[1]}`, personColumns(ont, m[1]!), `no column says who ${m[1] === 'written' ? 'wrote' : m[1]} it (none is called ${personWords(m[1]!).map((w) => `"${w}"`).join(', ')})`);
  if ((m = /^(?:who is|who's) (?:the )?(.+?) (?:of|for) @$/.exec(q))) return column(m[1]!, columnsNamed(ont, m[1]!));
  if ((m = /^when (?:is|was) (?:the )?(.+?) (?:of|for) @$/.exec(q)) || (m = /^when (?:is|was) @'s (.+)$/.exec(q))) {
    const words = m[1]!; const dated = [...columnsNamed(ont, words), ...columnsNamed(ont, `${words} date`)].filter((id) => ont.dimensions[id]!.type === 'date');
    return column(words, [...new Set(dated)], `no date column is called "${words}"`);
  }
  if ((m = /^when was @ (?:last )?(\p{L}+ed)$/u.exec(q))) {
    const verb = m[1]!; const dims = Object.entries(ont.dimensions).filter(([, d]) => d.type === 'date' && records(d.column, verb)).map(([id]) => id);
    return column(`when ${verb}`, dims, `no date column records when it was ${verb}`);
  }
  if ((m = /^is (?:the )?(.+?) of @ the stored value "([^"]+)"$/.exec(q))) { const dims = columnsNamed(ont, m[1]!); return dims.length ? { code, kind: 'is', said: 'value', dims, words: m[2]!, lacking: '', ...about } : undefined; }
  if ((m = /^is @ other than "([^"]+)"$/.exec(q))) return { code, kind: 'is', said: 'other', dims: [], words: m[1]!, lacking: '', ...about };
  if ((m = /^is @ (\p{L}+(?: \p{L}+)?)$/u.exec(q))) return { code, kind: 'is', dims: [], words: m[1]!, lacking: '', ...about };
  // "what is the status of AB-1", "author of AB-1": only a column's own name (anything else is not this form)
  if ((m = /^(?:(?:what is|what's) )?(?:the )?(.+?) (?:of|for) @$/.exec(q))) { const dims = columnsNamed(ont, m[1]!); return dims.length ? column(m[1]!, dims) : undefined; }
  return undefined;
}

// ───────────── "no." that means number (0.2.12) ─────────────
export interface NumberWord {
  /** where the word stands in the question */ start: number; end: number;
  /** the word as written with what follows it ("no. AB-1") */ mention: string;
  /** the question with the word taken out: "form AB-1" */ without: string;
  /** the question with "not" in its place */ negated: string;
  /** the words before it are a column that could be negated ("grade no 5"), or a column of the counted table holds what follows: both readings are possible */ both: boolean;
  /** a bare number straight after a table's noun ("jobs no 5"): no column says which number, so there is no reading at all */ unread?: true;
}
/** after the number: a unit or a span makes it a quantity, not a record's number */
const UNIT_AFTER = /^\s*(?:(?:mm|cm|ft|inch|inches|days?|weeks?|months?|quarters?|years?|hours?|minutes?|times|percent)(?![\p{L}\p{N}])|%|or\s+(?:more|less|fewer)(?![\p{L}]))/iu;
/**
 * "no", "no.", "nr", "nr." and "#" mean NUMBER where they directly follow an entity noun or a column's word and stand directly before a token with a digit ("form no. AB-1",
 * "code # 17"). Read as a negation before, "forms no. AB-1" counted every OTHER form. `holds` = does this column hold the token; `written` = is a stored value
 * spelled like this, spaces and dots aside ("No 5")?
 */
export function numberWords(question: string, ont: Ontology, holds: (dim: string, token: string) => boolean, written: (spelling: string) => boolean): NumberWord[] {
  const lower = question.toLowerCase(); if (lower.length !== question.length) return [];
  const out: NumberWord[] = [];
  const ending = (head: string, phrase: string): boolean => head.endsWith(phrase) && !/[\p{L}\p{N}_]/u.test(head[head.length - phrase.length - 1] ?? '');
  for (const m of lower.matchAll(/(?:(?<![\p{L}\p{N}_])(?:no|nr)(?![\p{L}\p{N}_])\.?|#)\s*/gu)) {
    const start = m.index!; const end = start + m[0].length;
    const token = /^[\p{L}\p{N}]+(?:[-_/.][\p{L}\p{N}]+)*/u.exec(lower.slice(end))?.[0];
    if (!token || !/\p{N}/u.test(token) || /^\d{4}-\d{2}(?:-\d{2})?$/.test(token) || UNIT_AFTER.test(lower.slice(end + token.length)) || UNIT_AFTER.test(token.replace(/^\d+[-]?/, ''))) continue;
    const word = m[0].trim().replace(/\.$/, '');
    // a stored value may itself be written so ("No 5")
    if (written(`${m[0]}${token}`)) continue;
    const head = lower.slice(0, start).replace(/\s+/g, ' ').trimEnd();
    const nouns = Object.keys(ont.entities).filter((e) => nounsOf(ont, e).some((n) => ending(head, n)));
    const columns = Object.keys(ont.dimensions).filter((id) => dimWords(ont, id).some((w) => ending(head, w) || (w.endsWith(' number') && ending(head, w.slice(0, -7)))));
    if (!nouns.length && !columns.length) continue;
    // the negation could be meant: of a column named before the word, or of a column of the named table that holds the token (a column that points at a record is not one)
    const named = columns.filter((id) => { const d = ont.dimensions[id]!; return !identifierKind(ont, id) && (d.type === 'number' || holds(id, token)); });
    const held = columns.length ? [] : Object.keys(ont.dimensions).filter((id) => { const d = ont.dimensions[id]!; return nouns.includes(d.entity) && d.type === 'string' && !identifierKind(ont, id) && !pointsElsewhere(ont, id) && holds(id, token); });
    // a BARE number is no code: without the word it would be read as any stored "5". After "<words> number" of a record's own number column it is that column's
    // value; after another column's name it is that column's; after a table's noun alone there is nothing it can name
    let put = ''; let unread = false;
    if (/^\d+(?:\.\d+)?$/.test(token)) {
      if (Object.keys(ont.dimensions).some((id) => identifierKind(ont, id) && dimWords(ont, id).some((w) => w.endsWith(' number') && ending(head, w.slice(0, -7))))) put = 'number ';
      else if (!columns.length) { if (word === '#') continue; unread = true; }   // ("#5" is refused as a symbol already)
    }
    const tail = question.slice(end); const lead = question.slice(0, start).replace(/\s*$/, ' ');
    out.push({ start, end, mention: question.slice(start, end + token.length).trim(), without: `${lead}${put}${tail}`, negated: `${lead}not ${tail}`, both: !put && named.length + held.length > 0, ...(unread ? { unread: true as const } : {}) });
  }
  return out;
}

// ───────────── a column that holds text, or points at another record (0.2.12) ─────────────
const POINTING = new Set([...NEVER_OWN, 'replacement', 'linked', 'link', 'links', 'refers', 'references', 'referenced', 'obsoletes', 'predecessor', 'successor', 'child', 'children', 'cites', 'mentions']);
export const pointsElsewhere = (ont: Ontology, id: string): boolean => columnTokens(ont.dimensions[id]!.column).some((t) => POINTING.has(t));

/** 0.2.12: one word that carries its negation as a prefix, and the word without it (printed in the README): "is AB-3 unapproved" is asked back as "not approved" is */
export const PREFIXED: Readonly<Record<string, string>> = Object.fromEntries([
  ...['approved', 'signed', 'verified', 'confirmed', 'resolved', 'reviewed', 'published', 'released', 'checked', 'available', 'acceptable', 'satisfactory', 'safe', 'controlled', 'paid', 'assigned', 'completed', 'current', 'authorised', 'authorized'].map((w) => [`un${w}`, w]),
  ...['active', 'complete', 'valid', 'correct', 'accurate', 'effective'].map((w) => [`in${w}`, w]),
  ...['approved', 'allowed', 'qualified', 'continued'].map((w) => [`dis${w}`, w]),
  ...['conforming', 'compliant', 'conformant', 'active', 'current', 'approved'].map((w) => [`non${w}`, w]),
]);
