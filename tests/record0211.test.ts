// SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Spitfire-Commercial
// 0.2.11: a record is named by its own identifier in its own table and by nothing else; a part of a stored value is asked, never counted; a negated period whose
// verb is also a stored value is asked; a choice that is offered can be run. Invented documents, forms and orders.
import { describe, expect, it } from 'vitest';
import { OntologyEngine } from '../src/engine.js';
import { validateOntology } from '../src/ontology.js';
import { MemorySource } from '../src/source.js';
import type { Answer, Row } from '../src/types.js';

const NOW = new Date('2026-12-25T17:00:00Z');
const show = (a: Answer): string => `${a.question} -> ${a.status}/${a.reason ?? ''} ${a.summary}`;
const dim = (entity: string, column: string, synonyms: string[], type = 'string'): Record<string, unknown> => ({ entity, column, type, synonyms, ...(type === 'string' ? { values: { sample: true } } : {}) });
const make = (data: Record<string, Row[]>, entities: Record<string, unknown>, dimensions: Record<string, unknown>, metrics: Record<string, unknown>): OntologyEngine =>
  new OntologyEngine({ ontology: validateOntology({ version: 1, name: 'record-0211', entities, dimensions, metrics }), source: new MemorySource(data), now: NOW, timezone: 'UTC' });

const DOCS: Row[] = [
  { id: 1, code: 'AB-1', replaces: 'OLD-1', title: 'about ZZ-9', author: 'Ana', publisher: 'Lee' },
  { id: 2, code: 'AB-10', replaces: 'AB-1', title: 'guard check', author: 'Bo', publisher: 'Mia' },
  { id: 3, code: 'AB-4', replaces: 'OLD-4', title: 'coolant', author: 'Cy', publisher: 'Lee' },
];
const FORMS: Row[] = [{ id: 1, form_code: 'AB-4', author: 'Kim' }, { id: 2, form_code: 'FM-7', author: 'Kim' }];
const library = (): OntologyEngine => make({ docs: DOCS, forms: FORMS },
  { document: { table: 'docs', primaryKey: 'id', synonyms: ['document', 'documents'] }, form: { table: 'forms', primaryKey: 'id', synonyms: ['form', 'forms'] } },
  { 'document.code': dim('document', 'code', ['code']), 'document.replaces': dim('document', 'replaces', ['replaces', 'previous code']), 'document.title': dim('document', 'title', ['title']),
    'document.author': dim('document', 'author', ['author']), 'document.publisher': dim('document', 'publisher', ['publisher']), 'form.code': dim('form', 'form_code', ['form code']), 'form.author': dim('form', 'author', ['author']) },
  { document_count: { base: 'document', agg: 'count', synonyms: ['documents'] }, form_count: { base: 'form', agg: 'count', synonyms: ['forms'] } });

const one = async (e: OntologyEngine, q: string, entity: string, code: string, column: string, value: string, choices?: Record<string, string>): Promise<void> => {
  const a = await e.ask(q, choices ? { choices } : {}); expect([a.status, a.rows[0]?.[`${entity}.${column}`]], show(a)).toEqual(['ok', value]);
  expect(a.record, show(a)).toMatchObject({ entity, identifier: `${entity}.code`, value: code }); expect(a.summary).toContain(`${entity} ${code}: ${column} = ${value}`);
};
const no = async (e: OntologyEngine, q: string, says?: string): Promise<void> => {
  const a = await e.ask(q); expect(a.status, show(a)).not.toBe('ok'); expect(a.rows, show(a)).toEqual([]); if (says) expect(a.missing?.[0] ?? a.summary, show(a)).toContain(says);
};

describe('a record is named by its own identifier in its own table', () => {
  it('a noun before the code is the table that is read', async () => {
    const e = library();
    await one(e, 'who wrote document AB-4', 'document', 'AB-4', 'author', 'Cy'); await one(e, 'who wrote the form AB-4', 'form', 'AB-4', 'author', 'Kim');
    await no(e, 'who wrote form AB-1', 'no form record has the form code "AB-1"'); await no(e, 'who published form AB-4', 'form "AB-4"');
    await no(e, 'who wrote document FM-7', 'no document record has the code "FM-7"'); await no(e, 'who wrote invoice AB-1');
  });
  it('a column that only holds the code never names a record', async () => {
    const e = library();
    await no(e, 'who wrote OLD-1', 'it stands in document.replaces'); await no(e, 'who wrote ZZ-9'); await no(e, 'who wrote the document OLD-4', 'document.replaces');
    await one(e, 'who wrote AB-1', 'document', 'AB-1', 'author', 'Ana');
  });
  it('one code in two tables is asked, and each choice offered answers', async () => {
    const e = library(); const a = await e.ask('who wrote AB-4');
    expect([a.status, a.clarifications?.[0]?.interpretations.map((i) => i.id)], show(a)).toEqual(['ambiguous', ['document', 'form']]);
    await one(e, 'who wrote AB-4', 'document', 'AB-4', 'author', 'Cy', { 'AB-4': 'document' }); await one(e, 'who wrote AB-4', 'form', 'AB-4', 'author', 'Kim', { 'AB-4': 'form' });
    const b = await e.ask('who published AB-4'); expect(b.clarifications?.[0]?.question, show(b)).toContain('a document and of a form');
    expect(b.clarifications?.[0]?.interpretations.map((i) => i.id)).toEqual(['document']);
  });
  it('a key that is another table\'s, or a number column that repeats, is no identifier', async () => {
    const e = make({ orders: [{ customer_id: 'C-1', note_no: 'N-1', owner: 'Ana' }, { customer_id: 'C-2', note_no: 'N-1', owner: 'Bo' }], customers: [{ customer_id: 'C-1' }] },
      { order: { table: 'orders', primaryKey: 'customer_id', synonyms: ['orders'] }, customer: { table: 'customers', primaryKey: 'customer_id', synonyms: ['customers'] } },
      { 'order.customer_id': dim('order', 'customer_id', ['customer id']), 'order.note_no': dim('order', 'note_no', ['number']), 'order.owner': dim('order', 'owner', ['owner']), 'customer.customer_id': dim('customer', 'customer_id', ['customer']) },
      { order_count: { base: 'order', agg: 'count', synonyms: ['orders'] } });
    await no(e, 'who owns order C-1'); await no(e, 'who owns order N-1');
  });
});

const approvals = (statuses: string[]): OntologyEngine => make({ docs: statuses.map((status, i) => ({ id: i + 1, status })) },
  { document: { table: 'docs', primaryKey: 'id', synonyms: ['document', 'documents'] } }, { 'document.status': dim('document', 'status', ['status']) },
  { document_count: { base: 'document', agg: 'count', synonyms: ['documents'] } });

describe('a part of a stored value', () => {
  const asked = async (values: string[], word: string): Promise<void> => {
    const a = await approvals([...values, 'Zulu']).ask(`how many ${word} documents`); expect([a.status, a.rows], `${values} ${show(a)}`).toEqual(['ambiguous', []]);
  };
  const read = async (values: string[], word: string, value: string): Promise<void> => {
    const a = await approvals([...values, 'Zulu']).ask(`how many ${word} documents`); expect([a.status, a.rows[0]?.['document_count']], show(a)).toEqual(['ok', values.length]);
    expect(a.summary).toContain(`"${word}" read as the stored value "${value}".`);
  };
  it('is read without asking when it heads the only value that holds it, or the rest is in brackets', async () => {
    await read(['Quality (QMS)', 'Quality (QMS)'], 'Quality', 'Quality (QMS)'); await read(['Mara Quill'], 'Mara', 'Mara Quill'); await read(['(North) Depot'], 'Depot', '(North) Depot');
    await asked(['Quality (QMS)', 'Quality control'], 'Quality'); await asked(['Mara Quill', 'Mara Stone'], 'Mara');
    await asked(['Approved (pending QA)'], 'approved'); await asked(['Quality (QMS)'], 'QMS'); await asked(['Senior Mara'], 'Mara');
    for (const v of ['Not Approved', 'Never Approved', 'Non-approved', 'Pre-approved', 'To be approved']) await asked([v], 'approved');
    await asked(['Not Approved', 'Never Approved', 'Non-approved', 'Pre-approved', 'To be approved'], 'approved');
  });
  it('a listed word in the rest is asked: 62 pairs from the list', async () => {
    const LIST = ['not', 'non', 'no', 'never', 'un', 'pre', 'post', 'to be', 'pending', 'partial', 'partially', 'half', 'ex', 'former', 'formerly', 'without', 'except', 'excluding', 'anti', 'draft', 'provisional',
      'conditional', 'conditionally', 'rejected', 'cancelled', 'canceled', 'void', 'expired', 'superseded', 'withdrawn'];
    let pairs = 0;
    for (const [i, w] of LIST.entries()) {
      await asked([i % 2 ? `Zorin (${w} hold)` : `Zorin ${w}`], 'Zorin'); await asked([i % 2 ? `Zorin - ${w.toUpperCase()}` : `Zorin [${w}]`], 'Zorin'); pairs += 2;
    }
    await read(['Zorin Station'], 'Zorin', 'Zorin Station'); await read(['Zorin (Unit 4)'], 'Zorin', 'Zorin (Unit 4)'); pairs += 2;
    expect(pairs).toBe(62);
  });
  it('is otherwise asked among the values that hold it, never counted; each choice is run', async () => {
    for (const v of ['Not Approved', 'Never Approved', 'Non-approved', 'Pre-approved', 'To be approved']) {
      const e = approvals([v, v, 'Rejected']); const a = await e.ask('how many approved documents');
      expect([a.status, a.rows, a.clarifications?.[0]?.interpretations.map((i) => i.id)], show(a)).toEqual(['ambiguous', [], [`document.status=${v}`]]);
      const b = await e.ask('how many approved documents', { choices: { approved: `document.status=${v}` } }); expect([b.status, b.rows[0]?.['document_count']], show(b)).toEqual(['ok', 2]);
    }
    const e = approvals(['Not Approved', 'Pre-approved', 'Rejected']); const a = await e.ask('how many approved documents');
    for (const i of a.clarifications![0]!.interpretations) { const b = await e.ask('how many approved documents', { choices: { approved: i.id } }); expect([b.status, b.rows[0]?.['document_count']], show(b)).toEqual(['ok', i.id.includes('~') ? 2 : 1]); }
  });
  it('a whole value said twice is that value', async () => {
    const a = await approvals(['Approved', 'Rejected']).ask('how many approved approved documents'); expect([a.status, a.rows[0]?.['document_count']], show(a)).toEqual(['ok', 1]);
  });
  it('a whole value is that value', async () => {
    const a = await approvals(['Approved', 'Not Approved']).ask('how many approved documents'); expect([a.status, a.rows[0]?.['document_count']], show(a)).toEqual(['ok', 1]);
  });
});

describe('the verbs of a top place', () => {
  const rows: Row[] = [['Ana', 'Ana', 'Lee', 'draft'], ['Ana', 'Bo', 'Lee', 'draft'], ['Ana', 'Bo', 'Mia', 'published'], ['Bo', 'Bo', 'Mia', 'published'], ['Bo', 'Cy', 'Mia', 'published']]
    .map(([author, owner, publisher, status], i) => ({ id: i + 1, author: author!, creator: author!, owner: owner!, publisher: publisher!, approver: owner!, status: status! }));
  const e = (more: Record<string, unknown> = {}): OntologyEngine => make({ docs: rows }, { document: { table: 'docs', primaryKey: 'id', synonyms: ['document', 'documents'] } },
    Object.fromEntries(['author', 'creator', 'owner', 'publisher', 'approver', 'status'].map((c) => [`document.${c}`, dim('document', c, [c])])),
    { document_count: { base: 'document', agg: 'count', synonyms: ['documents'] }, ...more });
  const top = async (eng: OntologyEngine, q: string, column: string, who: string, n: number, id = 'document_count'): Promise<Answer> => {
    const a = await eng.ask(q); expect([a.status, a.rows.map((r) => [r[`document.${column}`], r[id]])], show(a)).toEqual(['ok', [[who, n]]]); return a;
  };
  it('authorship and ownership: the plain count per the person, drafts included, and nothing about a status', async () => {
    for (const [q, column, who, n] of [['who wrote the most', 'author', 'Ana', 3], ['who authored the most documents', 'author', 'Ana', 3], ['who has written the most', 'author', 'Ana', 3], ['who created the most', 'creator', 'Ana', 3],
      ['who made the most documents', 'creator', 'Ana', 3], ['who owns the most', 'owner', 'Bo', 3], ['who holds the most documents', 'owner', 'Bo', 3]] as const) {
      const a = await top(e(), q, column, who, n); expect(a.summary).toContain(`documents per ${column}`); expect(a.summary).not.toMatch(/status|published|draft/);
    }
    const said = await e().ask('who wrote the most'); expect(said.summary.endsWith('Counted: documents per author.')).toBe(true);
  });
  it('a column that is not the one of the person who did it is refused, with a definition of the verb too', async () => {
    const def = { document_written_count: { base: 'document', agg: 'count', synonyms: ['written documents', 'wrote'] }, document_published_count: { base: 'document', agg: 'count', synonyms: ['published documents', 'published'] } };
    for (const eng of [e(), e(def)]) for (const [q, w] of [['which publisher wrote the most', 'wrote'], ['which author published the most', 'published'], ['which status published the most', 'published'], ['which author owns the most', 'owns']] as const) await refused(eng, q, w);
  });
  it('authorship with a definition of the verb: the definition', async () => {
    const def = { document_written_count: { base: 'document', agg: 'count', synonyms: ['written documents', 'wrote'], where: [{ dimension: 'document.status', op: 'eq', value: 'published' }] } };
    const a = await top(e(def), 'who wrote the most', 'author', 'Bo', 2, 'document_written_count'); expect(a.summary).toContain('Counted with the definition "written documents"'); expect(a.definitionsUsed[0]?.id).toBe('document_written_count');   // (0.2.12: named by its words, the id stays a field)
  });
  it('status verbs: the definition, else a stored status that is the verb, else refused; a verb of neither list is refused', async () => {
    await top(e(), 'who published the most', 'publisher', 'Mia', 3);
    const def = { document_approved_count: { base: 'document', agg: 'count', synonyms: ['approved documents', 'approved'], where: [{ dimension: 'document.status', op: 'eq', value: 'draft' }] } };
    await refused(e(), 'who approved the most', 'approved');
    const a = await e(def).ask('who approved the most'); expect([a.status, a.rows.map((r) => r['document_approved_count'])], show(a)).toEqual(['ok', [1, 1]]);
    for (const [q, w] of [['who released the most', 'released'], ['who reviewed the most', 'reviewed'], ['who signed off the most', 'signed'], ['who audited the most', 'audited']] as const) await refused(e(), q, w);
  });
  const refused = async (eng: OntologyEngine, q: string, verb: string): Promise<void> => {
    const a = await eng.ask(q); expect([a.status === 'ok', a.rows], show(a)).toEqual([false, []]); expect(`${a.summary} ${a.missing}`, show(a)).toContain(verb);
  };
});

describe('the yes / no form reads its predicate as the count does', () => {
  const families: Array<[string, string, string]> = [['Not Approved', 'not approved', 'Approved'], ['Not Signed', 'not signed', 'Signed'], ['Not Required', 'not required', 'Required'], ['Not Started', 'not started', 'Started'],
    ['Not Current', 'not current', 'Current'], ['Never Approved', 'never approved', 'Approved'], ['No Response', 'no response', 'Response'], ['Non approved', 'non approved', 'Approved']];
  const lib = (statuses: Array<string | null>, more: Record<string, unknown> = {}): OntologyEngine => make({ docs: statuses.map((status, i) => ({ id: i + 1, code: `AB-${i + 1}`, status })) },
    { document: { table: 'docs', primaryKey: 'id', synonyms: ['document', 'documents'] } }, { 'document.code': dim('document', 'code', ['code']), 'document.status': dim('document', 'status', ['status']) },
    { document_count: { base: 'document', agg: 'count', synonyms: ['documents'] }, ...more });
  it('a negated predicate is asked back for every record, never a yes or a no; each question offered gets its own answer', async () => {
    for (const [negated, words, plain] of families) {
      const statuses = [plain, negated, 'Pending', null]; const e = lib(statuses);
      for (const [i, status] of statuses.entries()) {
        const q = `is AB-${i + 1} ${words}`; const a = await e.ask(q);
        expect([a.status, a.rows, a.clarifications?.[0]?.interpretations.map((x) => x.id)], show(a)).toEqual(['ambiguous', [], [`document.status=${negated}`, `not:document.status=${plain}`]]);
        const [value, other] = a.clarifications![0]!.interpretations;
        expect([value!.ask, other!.ask]).toEqual([`is the status of document AB-${i + 1} the stored value "${negated}"`, `is document AB-${i + 1} other than "${plain}"`]);
        for (const [x, want] of [[value!, status === negated], [other!, status !== plain]] as const) {
          for (const b of [await e.ask(x.ask!), await e.ask(q, { choices: { [words]: x.id } })]) expect([b.status, Object.values(b.rows[0] ?? {}).at(-1)], show(b)).toEqual(['ok', want ? 'yes' : 'no']);
        }
      }
      // the predicate with no negation is answered as before
      const yes = await e.ask(`is AB-1 ${plain.toLowerCase()}`); expect([yes.status, yes.rows[0]?.[plain.toLowerCase()]], show(yes)).toEqual(['ok', 'yes']);
      const no = await e.ask(`is AB-3 ${plain.toLowerCase()}`); expect([no.status, no.rows[0]?.[plain.toLowerCase()]], show(no)).toEqual(['ok', 'no']);
    }
  });
  it('a negated value with no plain value beside it is still asked; a definition of the phrase is the file\'s own word', async () => {
    const a = await lib(['Not Approved', 'Pending']).ask('is AB-2 not approved'); expect([a.status, a.rows], show(a)).toEqual(['ambiguous', []]);
    const own = { document_unapproved_count: { base: 'document', agg: 'count', synonyms: ['not approved documents'], where: [{ dimension: 'document.status', op: 'eq', value: 'Pending' }] } };
    const b = await lib(['Draft', 'Pending'], own).ask('is AB-2 not approved'); expect([b.status, b.rows[0]?.['not approved']], show(b)).toEqual(['ok', 'yes']);
    const both = await lib(['Not Approved', 'Pending'], own).ask('is AB-2 not approved'); expect([both.status, both.rows], show(both)).toEqual(['ambiguous', []]);
  });
  it('a word that heads the only value holding it is read, and said; a listed word is not', async () => {
    const a = await lib(['Quality (QMS)', 'Pending']).ask('is AB-1 quality'); expect([a.status, a.rows[0]?.['quality']], show(a)).toEqual(['ok', 'yes']);
    expect(a.summary).toContain('"quality" read as the stored value "Quality (QMS)".');
    for (const w of ['unsigned', 'revoked', 'denied', 'awaiting']) await no(lib([`Approved ${w}`, 'Pending']), 'is AB-2 approved');
  });
});

describe('a table whose identifier column is not read', () => {
  const e = (): OntologyEngine => make({ docs: [{ id: 1, code: 'AB-1', author: 'Ana' }, { id: 2, code: 'AB-2', author: 'Bo' }], forms: [{ id: 1, form_code: 'AB-1', author: 'Kim' }, { id: 2, form_code: 'AB-7', author: 'Lu' }] },
    { document: { table: 'docs', primaryKey: 'id', synonyms: ['document', 'documents'] }, form: { table: 'forms', primaryKey: 'id', synonyms: ['form', 'forms'] } },
    { 'document.code': { entity: 'document', column: 'code', type: 'string', synonyms: ['code'], values: { sample: false } }, 'document.author': dim('document', 'author', ['author']), 'form.code': dim('form', 'form_code', ['form code']), 'form.author': dim('form', 'author', ['author']) },
    { document_count: { base: 'document', agg: 'count', synonyms: ['documents'] }, form_count: { base: 'form', agg: 'count', synonyms: ['forms'] } });
  it('is not searched for a bare code: nothing is offered for it, the answer names the table read, and naming it is refused', async () => {
    for (const choices of [undefined, { 'AB-7': 'document' }]) {
      const a = await e().ask('who wrote AB-7', choices ? { choices } : {}); expect(a.clarifications, show(a)).toBeUndefined();
      expect([a.status, a.record?.entity, a.rows[0]?.['form.author']], show(a)).toEqual(['ok', 'form', 'Lu']); expect(a.summary).toContain('form AB-7: author = Lu');
    }
    const b = await e().ask('who wrote AB-1'); expect([b.status, b.record?.entity, b.rows[0]?.['form.author']], show(b)).toEqual(['ok', 'form', 'Kim']);
    await no(e(), 'who wrote document AB-7'); await no(e(), 'who wrote document AB-1');
  });
});

describe('a negated period whose verb is also a stored value', () => {
  it('is asked: the value, or the date', async () => {
    const e = make({ docs: [{ id: 1, status: 'published', published_on: '2025-03-01', created_on: '2025-01-01' }, { id: 2, status: 'draft', published_on: null, created_on: '2025-02-01' }, { id: 3, status: 'published', published_on: '2020-01-01', created_on: '2020-01-01' }] },
      { document: { table: 'docs', primaryKey: 'id', synonyms: ['document', 'documents'] } },
      { 'document.status': dim('document', 'status', ['status']), 'document.published_on': dim('document', 'published_on', ['published date'], 'date'), 'document.created_on': dim('document', 'created_on', ['created date'], 'date') },
      { document_count: { base: 'document', agg: 'count', synonyms: ['documents'], time: 'document.created_on' } });
    for (const q of ['how many documents were not published in the last two years', 'how many documents were never published in the last two years']) {
      const a = await e.ask(q); expect([a.status, a.rows, a.clarifications?.[0]?.interpretations.map((i) => i.id)], show(a)).toEqual(['ambiguous', [], ['value', 'date']]);
      const mention = a.clarifications![0]!.mention;
      const value = await e.ask(q, { choices: { [mention]: 'value' } }); expect(value.status, show(value)).toBe('ok');
      const date = await e.ask(q, { choices: { [mention]: 'date' } }); expect([date.status, date.clarifications?.[0]?.interpretations.map((i) => i.id)], show(date)).toEqual(['ambiguous', ['counted', 'left_out']]);
      const counted = await e.ask(q, { choices: { [mention]: 'date', 'no published date': 'counted' } }); expect([counted.status, counted.rows[0]?.['document_count']], show(counted)).toEqual(['ok', 2]);
    }
  });
});

describe('an offered column can be run', () => {
  it('a column of a table that the counted noun does not reach is not offered', async () => {
    const e = new OntologyEngine({ ontology: validateOntology({ version: 1, name: 'offer-0211',
      entities: { document: { table: 'docs', primaryKey: 'id', synonyms: ['documents'] }, order: { table: 'orders', primaryKey: 'oid', synonyms: ['orders'] } },
      joins: { order_document: { from: 'order', to: 'document', on: [{ left: 'doc_id', right: 'id' }], cardinality: 'many_to_one' } },
      dimensions: { 'document.approver': dim('document', 'approver', ['approver']), 'order.approver': dim('order', 'approver', ['approver']) },
      metrics: { document_count: { base: 'document', agg: 'count', synonyms: ['documents'] }, order_count: { base: 'order', agg: 'count', synonyms: ['orders'] }, document_approved_count: { base: 'document', agg: 'count', synonyms: ['approved documents', 'approved'] } } }),
      source: new MemorySource({ docs: [{ id: 1, approver: 'Dee' }, { id: 2, approver: 'Dee' }], orders: [{ oid: 1, doc_id: 1, approver: 'Cy' }] }), now: NOW, timezone: 'UTC' });
    const q = 'who approved the most documents'; const a = await e.ask(q);
    const offered = a.status === 'ambiguous' ? a.clarifications![0]!.interpretations : [];
    expect(offered.map((i) => i.id), show(a)).not.toContain('order.approver');
    const b = offered.length ? await e.ask(q, { choices: { [a.clarifications![0]!.mention]: offered[0]!.id } }) : a;
    expect([b.status, b.rows[0]?.['document.approver']], show(b)).toEqual(['ok', 'Dee']);
  });
});
