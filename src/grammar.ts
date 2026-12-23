// SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Spitfire-Commercial
// Copyright (c) 2025-2026 Spitfire Products. See LICENSE and LICENSE-COMMERCIAL.md.
/**
 * Is this STOP / FILLER word grammar HERE? Four outcomes, and a figure only in the first two (0.2.6):
 *  (1) grammar, proven: it is no condition the question could mean and no column's name, and it stands in a grammatical position: skipped;
 *  (2) a condition, proven: a stored value or a yes/no column's name, in a position where only a condition can stand: applied, and the answer says so;
 *  (3) both (`both`): the word is a condition AND could be grammar where it stands ("how many have we made", "not done now"): the resolver asks back;
 *  (4) neither: a content word nothing reads, reported.
 * The one exception to "a value is never just grammar": the fixed frame of the sentence ("show me", "do we have", "how many"), where no condition can stand;
 * the answer says how the word was read. A column name is never taken for grammar: only the words of a longer phrase of a definition belong to that phrase.
 */
import { LIMITERS, NEGATORS, type Tok } from './language.js';
import { FILLER, STOP } from './util.js';

const set = (words: string): ReadonlySet<string> => new Set(words.split(' '));
const CLASSES = {
  art: set('a an the'),
  det: set('those these this all any its their our my'),
  struct: set('of in on at for to and or with by per from than what which how much many that as'),
  copula: set('is are was were be am'),
  aux: set('do does did have has had can could would will been being'),
  pron: set('it we you i they them us me there'),
  participle: set('done made got'),
  verb: set('get find need want know let exist exists make makes making show give tell list'),
  adverb: set('now currently ever so far also altogether'),
  polite: set('please hello hi thanks thank'),
  operator: set('total sum'),
};
type Cls = keyof typeof CLASSES;
const classOf = (w: string): Cls => (Object.keys(CLASSES) as Cls[]).find((c) => CLASSES[c].has(w)) ?? 'adverb';
const PREP = set('in on at for from by with of to');
/** words after which a clause of its own begins: the word before one of them ends its clause */
const BREAK = set('and or in on at for by from with of than per that which who where please during since between before after until excluding except without');
const COPULAS = set('is are was were');
const PEOPLE = set('we you they i');
const REQUEST = set('show give tell let get find list');
/** what may stand between a participle and the auxiliary that makes it one ("have WE made", "were NOT YET done") */
const CHAIN = set('do does did have has had was were been be being am is are got we you they i it there now currently ever so far also not yet');
const AUXILIARY = set('do does did have has had was were been be being am got');

export interface GrammarContext {
  /** the question, preprocessed */ s: string; toks: Tok[];
  /** not yet used by a time phrase or a code */ free: (t: Tok) => boolean;
  /** a short code written in capitals that is stored so ("AT", "IN"): never a small word */ code: (t: Tok) => boolean;
  /** a word of a stored value of several words ("to do"): it is that value's, never judged alone */ fixed: (t: Tok) => boolean;
  /** is the word at this token a column's name used as such (followed by its value, "status done")? */ naming: (k: number) => boolean;
  /** does an entity noun start at this token? */ noun: (k: number) => boolean;
  /** could the question mean this word as a condition: a stored value, or the name of a yes/no column? */ isValue: (word: string) => boolean;
  /** is it the name of some other column? (no condition by itself, and no grammar either) */ isName: (word: string) => boolean;
  /** the words that name a dimension (a "cue": "status done", "the X department") */ cues: string[];
  /** phrases of the definitions (metric synonyms, dimension and entity words): a word inside one of SEVERAL words belongs to it */ phrases: string[];
  timeStart?: number;
}
export interface GrammarReading {
  /** token starts of the words that are NOT grammar here */ content: Set<number>;
  /** token starts of the conditions that could as well be grammar where they stand: one reading is never chosen for them */ both: Set<number>;
  /** token starts of the words read as grammar */ grammar: Set<number>;
  /** words read as grammar where they could have been meant as a condition: the answer says so */ said: string[];
  /** words skipped as grammar that a column with no value list could still hold */ probe: string[];
}

export function readGrammar(c: GrammarContext): GrammarReading {
  const { s, toks } = c; const out: GrammarReading = { content: new Set(), both: new Set(), grammar: new Set(), said: [], probe: [] };
  const word = (k: number): string => toks[k]?.t ?? '';
  // (a limiting word is judged here only where a column holds it; "other than" is a negation, not that word)
  const candidate = (k: number): boolean => { const t = toks[k]; return !!t && (STOP.has(t.t) || FILLER.has(t.t) || (LIMITERS.has(t.t) && !(t.t === 'other' && toks[k + 1]?.t === 'than') && c.isValue(t.t))); };
  const match = (phrase: string): Array<[number, number]> => {
    const words = phrase.toLowerCase().match(/[\p{L}\p{M}\p{N}]+/gu) ?? []; const found: Array<[number, number]> = [];
    if (words.length) for (let k = 0; k + words.length <= toks.length; k++) if (words.every((w, i) => word(k + i) === w)) found.push([k, k + words.length - 1]);
    return found;
  };
  // a single word that names a column is judged like any other word: only a longer phrase ("handled by", "number of parcels") owns the words inside it
  const owned = new Set<number>(); for (const p of c.phrases) for (const [a, b] of match(p)) if (b > a) for (let k = a; k <= b; k++) owned.add(k);
  const cueSpans = c.cues.flatMap(match).filter(([a]) => !['by', 'per', 'each', 'every'].includes(word(a - 1)));   // ("by colour" groups; it names no value)
  /** a noun here, or after a word or two that could describe it ("done red parcels") */
  const toNoun = (k: number): boolean => { for (let j = k; j < k + 3 && j < toks.length; j++) { if (c.noun(j)) return true; if (candidate(j) || (NEGATORS.has(word(j)) && !c.code(toks[j]!))) return false; } return false; };
  /** does a relative pronoun stand before the verb group that ends at k ("that have been …")? */
  const relative = (k: number): boolean => { let j = k - 1; while (j >= 0 && CHAIN.has(word(j))) j--; return ['that', 'which', 'who'].includes(word(j)); };
  /** "were done", "have been made", "did we do": the participle of the main clause */
  const mainParticiple = (k: number): boolean => {
    let aux = false;
    // (a name may stand inside: "has <name> got"; a noun of the question may not: "did we have parcels done" describes the parcels)
    for (let j = k - 1; j >= 0 && !c.noun(j) && (CHAIN.has(word(j)) || !candidate(j)); j--) {
      if (['that', 'which', 'who', 'not'].includes(word(j)) || (!aux && (word(j) === 'is' || word(j) === 'are'))) return false;
      if (AUXILIARY.has(word(j))) aux = true;
    }
    return aux && !relative(k);
  };

  /** "have WE made": a person of the sentence is the subject of the verb at k */
  const bySomeone = (k: number): boolean => { let j = k - 1; while (j >= 0 && (CHAIN.has(word(j)) || CLASSES.adverb.has(word(j)))) { if (PEOPLE.has(word(j))) return true; j--; } return false; };
  const asked = (k: number): boolean => toks.slice(0, k).some((x) => REQUEST.has(x.t));

  for (const [k, t] of toks.entries()) {
    if (c.fixed(t)) { out.content.add(t.start); continue; }
    if (!candidate(k) || !c.free(t)) continue;
    if (c.code(t)) { out.content.add(t.start); continue; }
    const w = t.t; const cls = classOf(w); const prev = word(k - 1); const next = toks[k + 1];
    const grammar = (): void => { out.grammar.add(t.start); };
    if (owned.has(k) || c.noun(k) || c.naming(k)) { grammar(); continue; }
    const end = !next; const punct = !!next && /[,.;:?!()]/.test(s.slice(t.end, next.start));
    const final = end || punct || BREAK.has(next!.t) || next!.start === c.timeStart;
    const directAfterOpener = (prev === 'many' && word(k - 2) === 'how') || (prev === 'of' && (word(k - 2) === 'number' || word(k - 2) === 'count'));
    const inSlot = (() => { let j = k - 1; while (j >= 0 && candidate(j) && word(j) !== 'many' && word(j) !== 'of') j--; return (word(j) === 'many' && word(j - 1) === 'how') || (word(j) === 'of' && ['number', 'count', 'many'].includes(word(j - 1))); })();
    const conjunction = w === 'and' || w === 'or';   // ("red or with a handler": what follows does not make it a value)
    const note = (): void => { grammar(); if (cls === 'participle' || end || (inSlot && !['how', 'many', 'much'].includes(w)) || (w === 'there' && relative(k))) out.said.push(w); };

    const cue = cueSpans.find(([, b]) => b === k - 1 || (b === k - 2 && (prev === 'is' || prev === 'being')));
    let lead = cue ? cue[0] - 1 : -1; while (['a', 'an', 'the'].includes(word(lead))) lead--;
    const introduced = !!cue && ['with', 'of', 'in', 'for', 'whose', 'having', 'without', 'no', 'not', 'missing', 'lacking'].includes(word(lead));   // "with status …", "of type …", "without a status …"
    // the words that make the sentence a question of this kind: grammar whatever the data holds
    const afterPeople = (cls === 'aux' || cls === 'verb' || cls === 'participle') && PEOPLE.has(prev) && ['do', 'does', 'did', 'can', 'could', 'would', 'will'].includes(word(k - 2)) && !relative(k);
    const existential = w === 'there' && ((COPULAS.has(prev) && !relative(k)) || COPULAS.has(word(k + 1)));
    const summing = (w === 'total' || w === 'all') && prev === 'in' && (end || punct);   // "… in total", "… in all"
    const frame =
      ((PEOPLE.has(w) || (w === 'it' && !c.isValue(w))) && ['do', 'does', 'did', 'can', 'could', 'would', 'will', 'have', 'has'].includes(prev) && !!next)
      || (PEOPLE.has(w) && !introduced && ['have', 'has', 'had', 'do', 'did', 'need', 'want', 'are', 'were', 'can', 'could', 'would', 'will', 'got', 'get', 'know'].includes(word(k + 1)))
      || (cls === 'aux' && PEOPLE.has(word(k + 1)))
      || ((w === 'me' || (w === 'us' && !(next && c.noun(k + 1)))) && REQUEST.has(prev))
      || (w === 'how' && (word(k + 1) === 'many' || word(k + 1) === 'much')) || ((w === 'many' || w === 'much') && prev === 'how')
      || (w === 'of' && (prev === 'number' || prev === 'count') && !!next)
      || (REQUEST.has(w) && (k === 0 || prev === 'please' || prev === 'you') && !!next)
      || (w === 'please' && (k === 0 || REQUEST.has(word(k + 1))))
      || ((w === 'hello' || w === 'hi') && k === 0 && !!next && !c.noun(k + 1))
      || (afterPeople && (cls === 'aux' || (REQUEST.has(w) && ['can', 'could', 'would', 'will'].includes(word(k - 2)))));
    const soft = afterPeople || existential || summing;   // ("did we make", "are there", "in total": grammar, but a column that holds the word makes it two readings)
    const value = c.isValue(w);
    if (frame || (soft && !value)) { note(); if (value) out.said.push(w); continue; }   // (a column holds it too: the answer says how it was read)
    if (soft && (!existential || end || punct)) { out.content.add(t.start); out.both.add(t.start); continue; }
    if (existential) { note(); out.said.push(w); continue; }

    const structural = cls === 'art' || cls === 'struct' || cls === 'copula' || cls === 'aux';
    // "with status <w>", "of type <w>": an auxiliary after a dimension's name is its value only when the name itself is introduced ("does the north depot have")
    const afterCue = !!cue && (conjunction ? end || punct : ['participle', 'verb', 'det', 'operator'].includes(cls) || introduced);   // ("with no team now": the adverb is no team's name)
    let n = k - 1; while (['been', 'being', 'be', 'yet', 'even', 'ever'].includes(word(n))) n--;
    const negated = NEGATORS.has(word(n));
    const describes = !['aux', 'copula', 'art', 'det', 'struct', 'pron'].includes(cls);

    // (0.2.6) "not in AT": the small word between a negation and a code is the preposition
    if (value && negated && PREP.has(w) && !!next && c.code(next)) { grammar(); continue; }

    if (value) {
      // (0.2.6) a column holds a limiting word ("only north"): two readings, unless its column's name says it is the value
      // ("all" / "any" before another value, "all north orders": the sentence's own word as likely as the stored one)
      if (LIMITERS.has(w) || ((w === 'all' || w === 'any') && !!next && !c.noun(k + 1) && c.isValue(next.t))) { out.content.add(t.start); if (!cue) out.both.add(t.start); continue; }
      // "IN parcels", "show me A parcels", "the OR parcels": no sentence puts this word before these nouns as grammar
      const beforeNoun = !!next && c.noun(k + 1) && (cls === 'struct' ? k === 0 || REQUEST.has(prev) || ['me', 'the', 'all', 'our', 'their', 'my', 'these', 'those'].includes(prev)
        : cls === 'art' && w !== 'the' && (next.t.endsWith('s') || ['the', 'all', 'our', 'their', 'my', 'these', 'those'].includes(prev)));
      // ("AT or …": a code written in capitals is no preposition before the word after it)
      const afterPrep = PREP.has(prev) && !(k > 0 && c.code(toks[k - 1]!));
      const content = !structural || beforeNoun || (directAfterOpener && toNoun(k + 1)) || (prev === 'of' && cls !== 'art' && !!next && c.noun(k + 1)) || (afterCue && (final || toNoun(k + 1))) || (negated && final) || (conjunction ? end || punct || afterPrep || COPULAS.has(prev)
        // "in ON": before another word that is a value itself this one is the preposition, unless a preposition already governs it
        : final && (end || punct || afterPrep || COPULAS.has(prev) || !candidate(k + 1) || !c.isValue(next!.t)));
      if (!content) { note(); continue; }
      out.content.add(t.start);
      // could it as well be grammar here? Not after its cue, not as the whole predicate ("were done", "not now"), not as an adjective right before the noun
      const proven = (!!cue && (introduced || !['adverb', 'aux', 'pron'].includes(cls))) || ((COPULAS.has(word(n)) || word(k - 1) === 'be' || word(k - 1) === 'been' || negated) && final);
      const adjective = !!next && toNoun(k + 1) && (directAfterOpener || inSlot || ((cls === 'participle' || cls === 'adverb') && (prev === 'of' || prev === 'the' || k === 0)));
      if (structural || proven || (adjective && cls !== 'operator')) continue;
      const grammatical = cls === 'participle' ? bySomeone(k) || (w === 'got' && /ed$/.test(next?.t ?? ''))
        : cls === 'verb' ? bySomeone(k) || PEOPLE.has(prev) || prev === 'me' || prev === 'us' || prev === 'to' || prev === 'please' || CLASSES.aux.has(prev) || ((w === 'exist' || w === 'exists') && c.noun(k - 1))
          : cls === 'pron' ? (prev === 'of' && !(next && c.noun(k + 1))) || ((prev === 'for' || prev === 'to') && (w === 'me' || w === 'us') && asked(k))
            : cls === 'polite' ? k === 0 || end
              : true;   // adverbs, determiners, "total" / "sum"
      if (grammatical) out.both.add(t.start);
      continue;
    }

    // not a value: still a content word where a value would stand
    const predicate = (prev === 'is' || prev === 'are' || (['was', 'were', 'been', 'got', 'get', 'being'].includes(prev) && relative(k))) && w !== 'there';
    const idiomEnd = (prev === 'in' && (w === 'total' || w === 'all')) || ((prev === 'for' || prev === 'to') && (w === 'me' || w === 'us'));
    // "that are currently in the north region": the adverb (or "all") belongs to what follows, and the answer says it was read so
    const modifies = predicate && !end && PREP.has(next!.t) && (cls === 'adverb' || w === 'all');
    const slot = cls !== 'operator' && directAfterOpener && !!next && c.noun(k + 1) && !((cls === 'art' || cls === 'det') && prev === 'of')
      || (afterCue && (final || toNoun(k + 1)))
      || (negated && (final || (describes && toNoun(k + 1))))
      || (predicate && final && !modifies)
      || (final && PREP.has(prev) && !idiomEnd && !modifies)
      // "done parcels": a participle before a noun describes it; an adverb only when nothing stands between ("how many now parcels")
      || (cls === 'participle' && !mainParticiple(k) && toNoun(k + 1))
      || (cls === 'adverb' && !!next && c.noun(k + 1) && inSlot);
    // "except those in Sales", "not these from May": the pronoun stands for the counted rows
    if (slot && !(negated && (w === 'those' || w === 'these') && !!next && (PREP.has(next.t) || ['that', 'which', 'who'].includes(next.t)))) { out.content.add(t.start); continue; }

    let ok: boolean;
    switch (cls) {
      // "the orders we got", "got approved": the sentence's own verb
      case 'participle': ok = ((end || punct || next!.start === c.timeStart) && PEOPLE.has(prev)) || (w === 'got' && /ed$/.test(next?.t ?? '')) || mainParticiple(k) && (end || punct || (next!.t !== 'and' && next!.t !== 'or' && BREAK.has(next!.t)) || next!.start === c.timeStart || CLASSES.adverb.has(next!.t) || ['yet', 'today', 'yesterday'].includes(next!.t) || (w === 'got' && ['any', 'a', 'an', 'the', 'all'].includes(next!.t))); break;
      case 'verb': ok = w === 'exist' || w === 'exists' ? c.noun(k - 1) || ['that', 'there', 'which', 'currently', 'still', 'ever'].includes(prev)
        : PEOPLE.has(prev) || prev === 'me' || prev === 'us' || CLASSES.aux.has(prev) || prev === 'to' || prev === 'please' || k === 0 || (w.startsWith('mak') && word(k + 1) === 'up'); break;
      case 'art': case 'det': case 'struct': case 'copula': ok = !(end && ['was', 'were', 'been', 'got'].includes(prev)); break;
      case 'polite': ok = k === 0 || end || REQUEST.has(word(k + 1)) || word(k + 1) === 'you' || REQUEST.has(prev) || prev === 'thank'; break;
      default: ok = true;   // pronouns, auxiliaries, adverbs; "total" / "sum" are operators and are judged as such
    }
    if (!ok) { out.content.add(t.start); continue; }
    // a column of this name: the word is no plain grammar (only the frame of the sentence, judged above, is)
    if (!structural && cls !== 'pron' && c.isName(w)) { out.content.add(t.start); continue; }
    note(); if (modifies) out.said.push(w);
    if (cls === 'participle' || cls === 'verb' || cls === 'adverb' || cls === 'polite' || (cls === 'pron' && w !== 'there') || (end && w !== 'there')) out.probe.push(w);
  }
  out.said = [...new Set(out.said)]; out.probe = [...new Set(out.probe)];
  return out;
}
