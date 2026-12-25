// SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Spitfire-Commercial
// 0.2.10: a symbol is read with its meaning or the question is refused and names it; only a month's own name or abbreviation is a month; "how to" after a polite
// lead-in; a `choices` value that is no string; an ordering without a count column of ones. A small invented job list in memory.
import { beforeAll, describe, expect, it } from 'vitest';
import { OntologyEngine } from '../src/engine.js';
import { Linker } from '../src/linker.js';
import { validateOntology } from '../src/ontology.js';
import { resolve } from '../src/resolver.js';
import { MemorySource } from '../src/source.js';
import { readSymbols } from '../src/symbols.js';
import type { Answer, Ontology } from '../src/types.js';

const NOW = new Date('2026-03-18T12:00:00Z');
const STATUS = ['open', 'open', 'open', 'done', 'held'];   // (open and not open must differ in number)
const REGION = ['north', 'south', 'east']; const CUSTOMER = ['Smith & Sons', 'Acme', 'Borel'];
const KIND = ['R&D', 'N/A', 'A+', '50% cotton', 'scrap/waste', 'repair'];
/** 96 jobs; opened_on runs through the twelve months up to March 2026 */
const jobs = Array.from({ length: 96 }, (_, i) => {
  const month = i % 12; const year = month <= 2 ? 2026 : 2025; const code = `A-${1000 + i}/3`;
  return { job_id: i + 1, job_number: code, status: STATUS[i % 5]!, region: REGION[i % 3]!, customer: CUSTOMER[(i >> 2) % 3]!, kind: KIND[(i >> 1) % 6]!, hours: (i * 7) % 40, opened_on: `${year}-${String(month + 1).padStart(2, '0')}-${String((i % 5) + 2).padStart(2, '0')}` };
});
type Job = (typeof jobs)[number];
const count = (f: (j: Job) => boolean): number => jobs.filter(f).length;

const ontology = validateOntology({
  version: 1, name: 'jobs-0210',
  entities: { job: { table: 'jobs', primaryKey: 'job_id', synonyms: ['job', 'jobs'] } },
  dimensions: {
    'job.job_number': { entity: 'job', column: 'job_number', type: 'string', synonyms: ['job number'], values: { sample: true } },
    'job.status': { entity: 'job', column: 'status', type: 'string', synonyms: ['status'], values: { sample: true } },
    'job.region': { entity: 'job', column: 'region', type: 'string', synonyms: ['region'], values: { sample: true } },
    'job.customer': { entity: 'job', column: 'customer', type: 'string', synonyms: ['customer'], values: { sample: true } },
    'job.kind': { entity: 'job', column: 'kind', type: 'string', synonyms: ['kind'], values: { sample: true } },
    'job.hours': { entity: 'job', column: 'hours', type: 'number', synonyms: ['hours'] },
    'job.opened_on': { entity: 'job', column: 'opened_on', type: 'date', synonyms: ['opened date'] },
  },
  metrics: { job_count: { base: 'job', agg: 'count', synonyms: ['jobs', 'job count'], time: 'job.opened_on' } },
}) as Ontology;
const engine = new OntologyEngine({ ontology, source: new MemorySource({ jobs }), now: NOW, timezone: 'UTC' });
const linker = new Linker(ontology);
beforeAll(async () => { await linker.build(new MemorySource({ jobs })); });

const ask = (q: string): Promise<Answer> => engine.ask(q);
const figure = (a: Answer): unknown => (a.status === 'ok' ? a.rows[0]?.['job_count'] : `${a.status}/${a.reason}`);
const ok = async (q: string, n: number): Promise<void> => { const a = await ask(q); expect(figure(a), `${q} -> ${a.summary}`).toBe(n); };
const symbolRefusal = async (q: string, symbol: string): Promise<void> => {
  const a = await ask(q); expect(a.status, `${q} -> ${a.summary}`).not.toBe('ok'); expect(a.rows, q).toEqual([]); expect(a.words?.unsupported, q).toContain(symbol);
};

const open = count((j) => j.status === 'open'); const notOpen = jobs.length - open;

describe('a negation written as a symbol', () => {
  it('is read as "not <value>", with the figure of the worded form', async () => {
    expect(open).not.toBe(notOpen);
    await ok('how many jobs not open', notOpen);
    for (const q of ['how many jobs != open', 'how many jobs !=open', 'how many jobs!=open', 'how many jobs ≠ open', 'how many jobs <> open', 'how many jobs !open', 'how many jobs ~open', 'how many jobs -open', 'how many jobs not= open', 'how many jobs =/= open', 'how many jobs !== open', 'how many jobs != "open"', 'how many jobs !"open"', 'how many jobs with status <> open', 'how many jobs with status != open?', 'how many jobs that are != open', 'how many jobs is != open', 'HOW MANY JOBS != OPEN']) {
      const a = await ask(q); expect(figure(a), `${q} -> ${a.summary}`).toBe(notOpen); expect(a.question).toBe(q);
      expect(a.interpretation.join(' '), q).toMatch(/-> read as "not"/i); expect(a.try).toBeUndefined();
    }
    await ok('how many jobs != north', count((j) => j.region !== 'north'));
    expect(engine.audit.at(-1)!.question).toBe('how many jobs != north');
  });
  it('that cannot be read refuses and names the symbol', async () => {
    const cases: Array<[string, string]> = [['how many jobs - open', '-'], ['how many jobs ! open', '!'], ['how many jobs != 5', '!='], ['how many jobs !=', '!='], ['how many jobs not != open', '!='],
      ['how many jobs != not open', '!='], ['how many jobs !!open', '!!'], ['how many jobs -- open', '--'], ['how many jobs ¬open', '¬'], ['how many jobs ~= open', '~='], ['how many jobs != today', 'not']];
    for (const [q, symbol] of cases) { if (symbol === 'not') { const a = await ask(q); expect(a.status, q).not.toBe('ok'); expect(a.words?.unsupported, q).toContain('!='); } else await symbolRefusal(q, symbol); }
    const a = await ask('how many jobs ¬open');
    expect([a.status, a.reason]).toEqual(['unanswerable', 'symbol_not_read']);
    expect(a.missing).toEqual(['the symbol "¬" is not read: say it in words, for example "not open"']);
    expect((await engine.ask('how many jobs ¬open', { allowPartial: true })).status).toBe('unanswerable');
  });
  it('is applied by `resolve` too', () => {
    const r = resolve('how many jobs != open', ontology, linker, { now: NOW }); expect(r.query?.filters).toEqual([{ dimension: 'job.status', op: 'neq', value: 'open' }]);
    const bad = resolve('how many jobs % open', ontology, linker, { now: NOW }); expect([bad.status, bad.reason, bad.ignored]).toEqual(['unanswerable', 'symbol_not_read', ['%']]);
  });
});

/** ASCII punctuation, then other symbols and the runs that look like one operator */
const SYMBOLS = [...'!"#$%&\'()*+,-./:;<=>?@[\\]^_`{|}~', '≠', '≤', '≥', '→', '←', '⇒', '↔', '↑', '↓', '×', '÷', '±', '−', '√', '∞', '≈', '∑', '∈', '∩', '∪', '∧', '∨', '¬', '€', '£', '¥', '₹', '¢', '°', '§', '¶', '•', '·', '★', '✓', '✗',
  '©', '®', '™', '†', '‰', '…', '—', '–', '😀', '🔥', '👍', '⚠️', '“', '”', '‘', '’', '«', '»', '¿', '¡', '=>', '->', '=<', '||', '&&', '--', '!!', '??', '**', '<=>', '>>', '<<', '::', '//', '😀😀'];
const NEGATIONS = ['!', '-', '~', '≠'];
const PLACES: Array<[string, (c: string) => string]> = [
  ['before a value', (c) => `how many jobs ${c}open`], ['before a value, spaced', (c) => `how many jobs ${c} open`], ['after "in"', (c) => `how many jobs in ${c}`], ['after "in", before a value', (c) => `how many jobs in ${c}north`],
  ['between two values', (c) => `how many open ${c} north jobs`], ['between two values, attached', (c) => `how many jobs open${c}north`], ['at the end', (c) => `how many open jobs ${c}`], ['at the end, attached', (c) => `how many open jobs${c}`],
];

describe('no character of a question is dropped in silence', () => {
  it(`${SYMBOLS.length} symbols in ${PLACES.length} places: a figure only when the symbol was read, or says nothing`, async () => {
    const wrong: string[] = []; let figures = 0; let refusals = 0;
    for (const c of SYMBOLS) for (const [place, make] of PLACES) {
      const q = make(c); const a = await ask(q); const attached = place === 'before a value';
      // the worded forms this symbol may stand for here: nothing (punctuation) or a word
      const worded: string[] = [];
      if (c === ',') worded.push(make(' '));
      if (['?', '!', '.', '…', '??', '!!'].includes(c) && make('\u0000').trimEnd().endsWith('\u0000')) worded.push(make(''));   // the symbol ends the question
      if (NEGATIONS.includes(c) && (attached || c === '≠' || place === 'after "in", before a value')) worded.push(make(' not '));
      if (c === '&') worded.push(make(' and '));
      // inside a word: a hyphen, an apostrophe; a possessive after "jobs"
      if (place === 'between two values, attached' && ['-', '_', '–', "'", '’'].includes(c)) worded.push(make(' '));
      if (place === 'at the end, attached' && ["'", '’'].includes(c)) worded.push(make(''));
      if (a.status === 'ok') {
        figures++; const got = figure(a); const want: unknown[] = []; for (const w of worded) want.push(figure(await ask(w.replace(/\s+/g, ' ').trim())));
        if (!want.includes(got)) wrong.push(`${JSON.stringify(q)} [${place}] answered ${String(got)}; worded ${JSON.stringify(worded)} = ${JSON.stringify(want)}`);
      } else { refusals++; if (!a.words?.unsupported.includes(c)) wrong.push(`${JSON.stringify(q)} [${place}] ${a.status}/${a.reason} does not name the symbol: ${JSON.stringify(a.words)}`); }
    }
    expect(wrong).toEqual([]);
    expect(figures + refusals).toBe(SYMBOLS.length * PLACES.length); expect(refusals).toBeGreaterThan(SYMBOLS.length * 6);
  }, 120_000);
  it('an emoji, a currency sign or an invisible character is named', async () => {
    await symbolRefusal('how many jobs in 😀', '😀'); await symbolRefusal('how many jobs ✓', '✓'); await symbolRefusal('how many jobs hours over $5', '$');
    // (0.2.11: the zero-width characters are taken out of the question; another invisible character is still named)
    await ok('how many open\u200B jobs', open); await symbolRefusal('how many open\u00AD jobs', 'U+00AD');
  });
  it('punctuation that says nothing is left alone', async () => {
    for (const q of ['how many open jobs?', 'how many open jobs?!', 'how many open jobs...', 'how many "open" jobs', "how many 'open' jobs", 'how many “open” jobs', 'how many ‘open’ jobs?', 'how many `open` jobs', 'hi! how many open jobs', 'so: how many open jobs', 'how many open jobs, please', 'how many open jobs? thanks', 'how many open jobs. thank you!']) await ok(q, open);
    for (const q of ["how many jobs aren't open", 'how many jobs that aren’t open']) await ok(q, notOpen);
    expect(readSymbols("how many jobs that aren't the customers' open jobs, e.g. 2.5 in U.S. today's", ontology, linker).unread).toEqual([]);
    expect(readSymbols('how many "open" jobs', ontology, linker).question).toBe('how many "open" jobs');
  });
  it('a stored value or a record code that holds a symbol is matched first', async () => {
    for (const kind of ['A+', 'N/A', '50% cotton', 'scrap/waste']) await ok(`how many ${kind} jobs`, count((j) => j.kind === kind));
    // ("R&D" needs its column's name, as on 0.2.9: the value is not read from its two letters alone)
    for (const q of ['how many jobs with kind R&D', 'how many jobs with kind r & d']) await ok(q, count((j) => j.kind === 'R&D'));
    await ok('how many jobs for Smith & Sons', count((j) => j.customer === 'Smith & Sons'));
    await ok('how many jobs with kind != repair', count((j) => j.kind !== 'repair'));
    await ok('how many jobs A-1005/3', 1);
    for (const [q, s] of [['how many jobs 50%', '%'], ['how many open/held jobs', '/'], ['how many c# jobs', '#'], ['how many jobs in 1/2', '/'], ['how many jobs @north', '@'], ['how many jobs #5', '#']] as const) await symbolRefusal(q, s);
  });
  it('a comparison is read before a number, "=" and ":" after a column', async () => {
    const over = count((j) => j.hours > 5);
    await ok('how many jobs with hours over 5', over);
    for (const q of ['how many jobs with hours > 5', 'how many jobs with hours>5']) await ok(q, over);
    await ok('how many jobs with hours >= 5', count((j) => j.hours >= 5)); await ok('how many jobs with hours ≥ 5', count((j) => j.hours >= 5));
    await ok('how many jobs with hours ≤ 5', count((j) => j.hours <= 5)); await ok('how many jobs with hours < 5', count((j) => j.hours < 5));
    for (const q of ['how many jobs with status = open', 'how many jobs with status: open', 'how many jobs with status == open']) await ok(q, open);
    for (const [q, s] of [['how many jobs with hours => 5', '=>'], ['how many jobs with hours =< 5', '=<'], ['how many jobs with hours > = 5', '>'], ['how many jobs > 2026-03-01', '>'], ['how many jobs < today', '<'], ['how many jobs > march', '>'],
      ['how many jobs = open', '='], ['how many jobs with hours = 5', '='], ['how many jobs with hours -5', '-'], ['how many jobs: open', ':']] as const) await symbolRefusal(q, s);
  });
});

describe('round brackets in a question with no connective and no negation say nothing', () => {
  it('ten questions with brackets equal their unbracketed form in status, figure and rows', async () => {
    const cases: Array<[string, string]> = [['how many (open) jobs', 'how many open jobs'], ['how many jobs (open)', 'how many jobs open'], ['how many jobs (last month)', 'how many jobs last month'],
      ['how many jobs (in march)', 'how many jobs in march'], ['how many jobs (with hours over 5)', 'how many jobs with hours over 5'], ['how many jobs in (march 2026)?', 'how many jobs in march 2026?'], ['how many jobs (in the north)', 'how many jobs in the north'],
      ['how many ((open)) jobs (north)?', 'how many open jobs north?'], ['top 3 jobs (by hours)', 'top 3 jobs by hours'], ['can you tell me (how to) open a job', 'can you tell me how to open a job']];
    expect(cases.length).toBe(10);
    for (const [q, plain] of cases) {
      const a = await ask(q); const b = await ask(plain);
      expect([a.status, a.reason, a.rows, a.columns], `${q} -> ${a.summary}`).toEqual([b.status, b.reason, b.rows, b.columns]); expect(a.question).toBe(q);
    }
    await ok('how many (open) jobs', open);
    expect(readSymbols('how many (open) jobs?', ontology, linker).question).toBe('how many open jobs?');
  });
  it('a comma of a greeting, of a number or before a closing word of politeness does not count', async () => {
    for (const [q, plain] of [['so: how many (open) jobs', 'so: how many open jobs'], ['how many (open) jobs, please', 'how many open jobs, please'], ['hi, how many (open) jobs, thanks', 'hi, how many open jobs, thanks'],
      ['how many (open) jobs with hours under 1,000', 'how many open jobs with hours under 1,000']] as const) {
      const a = await ask(q); const b = await ask(plain); expect(a.status, `${q} -> ${a.summary}`).toBe('ok'); expect(a.rows, q).toEqual(b.rows);
    }
  });
  it('unpaired, empty or crossed brackets and other brackets are refused and named', async () => {
    for (const [q, s] of [['how many (open jobs', '('], ['how many open) jobs', ')'], ['how many ((open) jobs', '('], ['how many (open)) jobs', ')'], ['how many )open( jobs', ')'], ['how many ([open)] jobs', '['],
      ['how many [open] jobs', '['], ['how many {open} jobs', '{'], ['how many open jobs ()', '()'], ['how many (open %) jobs', '(']] as const) await symbolRefusal(q, s);
  });
});

describe('round brackets in a question that joins or negates are refused', () => {
  it('never a figure: the brackets are named with one sentence', async () => {
    const grouped = ['how many jobs open or (held and north)', 'how many jobs not (open or held)', 'how many jobs (open or held) and north', 'how many jobs north and (open or done)', 'how many jobs != (open or held)',
      'how many jobs excluding (north, south)', 'how many jobs open, (held and north)', 'how many jobs (not open) or held', 'how many jobs (excluding held) and north', 'how many jobs ((open or held) and north)', "how many jobs that aren't (open & north)", 'how many jobs other than (open or held)',
      'how many jobs not (open) or held', 'how many jobs held, (not open)', 'how many jobs not (open)', 'how many jobs (not open)', 'how many jobs (!= open)', 'how many jobs != (open)', 'how many jobs (open or held)', 'how many jobs north (open or held)', 'how many (open) jobs or held', 'how many jobs north and (not open)', 'how many (open) jobs, north'];
    for (const q of grouped) {
      const a = await ask(q); expect([a.status, a.reason, a.rows.length], `${q} -> ${a.summary}`).toEqual(['unanswerable', 'symbol_not_read', 0]);
      expect(a.words?.unsupported, q).toEqual(['(', ')']); expect(a.missing, q).toEqual(['brackets that group conditions are not read: ask it as separate questions, or say it without brackets']); expect(a.try).toBeUndefined();
    }
    // a negation symbol that is itself not read: both are named
    for (const q of ['how many jobs !(open)', 'how many jobs - (open)']) { await symbolRefusal(q, '('); await symbolRefusal(q, ')'); }
    expect(resolve('how many jobs open or (held and north)', ontology, linker, { now: NOW }).reason).toBe('symbol_not_read');
  });
});

const FULL = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december'];
const inMonth = (m: number): number => count((j) => Number(j.opened_on.slice(5, 7)) === m + 1);
const NEAR = ['marx', 'mars', 'marc', 'junk', 'decor', 'janet', 'janitor', 'jane', 'febuary', 'february2', 'febr', 'mare', 'marco', 'margin', 'marlin', 'apricot', 'apron', 'aprils', 'mayor', 'maybe', 'maya', 'junior', 'juniper', 'jungle', 'julie', 'julius', 'jules', 'augur', 'augusta', 'augment',
  'sepia', 'septum', 'septic', 'octopus', 'octane', 'octet', 'nova', 'novel', 'novice', 'novato', 'december2', 'decode', 'deck', 'decaf', 'janus', 'marchand', 'marchers', 'juneau', 'julys', 'augie', 'octavia', 'novak', 'decca', 'marsh', 'market', 'mark', 'juno', 'jan2', 'sepsis', 'octagon', 'fergus', 'feb2'];

describe('a period word is a month only when it is one', () => {
  it('24 real forms, in any case, with or without a dot', async () => {
    let n = 0;
    for (const [m, name] of FULL.entries()) for (const word of [name, name.slice(0, 3)]) {
      n++;
      // every month holds as many jobs: the period itself says which month was read
      const read = async (q: string): Promise<void> => { const a = await ask(q); expect(figure(a), `${q} -> ${a.summary}`).toBe(inMonth(m)); expect(a.interpretedTime?.from.slice(5, 7), q).toBe(String(m + 1).padStart(2, '0')); };
      for (const q of [`how many jobs in ${word}`, `how many jobs in ${word.toUpperCase()}`, `how many jobs in ${word[0]!.toUpperCase()}${word.slice(1)}.`, ...(word.length === 3 && name !== 'may' ? [`how many jobs in ${word}. ${m <= 2 ? 2026 : 2025}`] : [])]) await read(q);
    }
    expect(n).toBe(24);
    for (const q of ['how many jobs in Sept', 'how many jobs in sept. 2025']) expect((await ask(q)).interpretedTime?.from, q).toBe('2025-09-01'); await ok('how many open jobs in March 2026', count((j) => j.status === 'open' && j.opened_on.startsWith('2026-03')));
  });
  it(`${NEAR.length} near misses are unknown words`, async () => {
    expect(NEAR.length).toBeGreaterThanOrEqual(60);
    for (const w of NEAR) { const a = await ask(`how many jobs in ${w}`); expect(a.status, `${w} -> ${a.summary}`).not.toBe('ok'); expect(a.words?.unknown, w).toContain(w); }
  });
  it('"may" the verb is not May', async () => {
    for (const q of ['how many jobs may be open', 'how many jobs in may be open', 'how many jobs may need work', 'may i see how many jobs are open']) { const a = await ask(q); expect(a.semanticQuery?.time, `${q} -> ${a.summary}`).toBeUndefined(); }
  });
});

const LEADS = ['can you tell me', 'could you tell me', 'can you please show me', 'could you show me', 'tell me', 'please show me', 'i need to know', 'i want to know', 'do you know', 'hi, can you tell me', 'would you tell me', 'let me know', 'will you show us'];
const CONTENT = ['how to open a job', 'how i open a job', 'how do i close a job', 'how can i open a job', 'what the procedure is for open jobs'];
const COUNTING: Array<[string, () => number]> = [['how many jobs are open', () => open], ['how many open jobs there are', () => open], ['the number of open jobs', () => open], ['how many jobs are not open', () => notOpen], ['how many north jobs we have', () => count((j) => j.region === 'north')]];

describe('a question for content after a polite lead-in', () => {
  it('30 content questions get no figure', async () => {
    const asked = LEADS.flatMap((l) => CONTENT.map((c) => `${l} ${c}`)).filter((_, i) => i % 2 === 0).slice(0, 30);
    expect(new Set(asked).size).toBe(30);
    for (const q of [...asked, 'can you tell me how to open a job', 'could you show me how I open a job', 'tell me how to open a job', 'I need to know how to open a job', 'do you know how to open a job?']) {
      const a = await ask(q); expect([a.status, a.reason], `${q} -> ${a.summary}`).toEqual(['unanswerable', 'not_a_count']); expect(a.rows).toEqual([]);
    }
  });
  it('30 counting questions are answered as without the lead-in', async () => {
    const asked = LEADS.flatMap((lead) => COUNTING.map((c) => ({ lead, c }))).filter((_, i) => i % 2 === 0).slice(0, 30);
    expect(asked.length).toBe(30);
    for (const { lead, c: [body, n] } of asked) { const plain = await ask(body.startsWith('the ') ? body.slice(4) : body); const led = await ask(`${lead} ${body}`); expect(figure(led), `${lead} ${body} -> ${led.summary}`).toBe(figure(plain)); expect(figure(led), body).toBe(n()); }
  });
});

describe('a choice that is no string, and an ordering without its column of ones', () => {
  it('`invalid_choice` names the key', async () => {
    for (const value of [null, 3, { a: 1 }, undefined, ['x'], true]) {
      const a = await engine.ask('how many open jobs', { choices: { 'last month': value } as unknown as Record<string, string> });
      expect([a.status, a.reason, a.rows.length]).toEqual(['refused', 'invalid_choice', 0]); expect(a.summary).toContain('"last month"'); expect(a.warnings).toEqual([]);
    }
    for (const all of ['x', ['a'], 5]) { const a = await engine.ask('how many open jobs', { choices: all as unknown as Record<string, string> }); expect([a.status, a.reason]).toEqual(['refused', 'invalid_choice']); }
  });
  it('one row each: no count column; rows of several: it stays', async () => {
    const a = await ask('top 3 jobs by hours'); expect(a.status, a.summary).toBe('ok');
    expect(a.columns.map((c) => c.name)).toEqual(['job.job_number', 'job.hours']);
    for (const r of a.rows) expect(Object.keys(r)).toEqual(['job.job_number', 'job.hours']);
    const twice = new OntologyEngine({ ontology, source: new MemorySource({ jobs: [...jobs, ...jobs.map((j) => ({ ...j, job_id: j.job_id + 1000 }))] }), now: NOW, timezone: 'UTC' });
    const b = await twice.ask('top 3 jobs by hours'); expect(b.status, b.summary).toBe('ok');
    expect(b.columns.map((c) => c.name)).toEqual(['job.job_number', 'job.hours', 'job_count']); for (const r of b.rows) expect(r['job_count']).toBe(2);
  });
});
