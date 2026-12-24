// SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Spitfire-Commercial
// 0.2.1, item 4: a negation is honoured (value != x, flag = false, column empty) or the question is unanswerable. It is never ignored.
import { describe, expect, it } from 'vitest';
import { count, departments, documents, figure, register, revisions } from './register.js';

const ask = (q: string, patch?: Parameters<typeof register>[0], data?: Parameters<typeof register>[1]) => register(patch, data).ask(q);

describe('a negation before a value', () => {
  it('"not in X", "except X", "other than X", "excluding X", "not approved by X"', async () => {
    const notCarto = count((d) => d['department_id'] !== 1);
    for (const q of ['how many documents are not in Cartography', 'how many documents except Cartography', 'documents other than Cartography', 'documents excluding the Cartography department', 'how many documents aren\'t in Cartography']) {
      const a = await ask(q); expect(a.status, q).toBe('ok'); expect(figure(a), q).toBe(notCarto); expect(a.semanticQuery!.filters, q).toEqual([{ dimension: 'department.name', op: 'neq', value: 'Cartography' }]);
      expect(a.interpretation.join(' '), q).toMatch(/is none of \[Cartography\]/); expect(a.summary, q).toContain('department.name != "Cartography"');
    }
    const by = await ask('documents not approved by Mara Quill'); expect(figure(by)).toBe(count((d) => d['approved_by'] !== 'Mara Quill'));   // a row with no approver counts
  });
  it('"not in A or B" excludes both', async () => {
    const a = await ask('how many documents not in Cartography or Periodicals'); expect(a.status).toBe('ok'); expect(figure(a)).toBe(count((d) => d['department_id'] !== 1 && d['department_id'] !== 2));
    expect(a.explain.join('\n')).toMatch(/\[in code, after the joins\] drop rows where departments\.name is one of "Cartography", "Periodicals"/);
  });
});

describe('a negation before a yes/no definition, and "no <thing>"', () => {
  it('"not numbered" and "without a scan" are the flag at 0', async () => {
    for (const q of ['how many documents are not numbered', 'documents that have not been numbered', 'documents that are not numbered']) { const a = await ask(q); expect(a.status, q).toBe('ok'); expect(figure(a), q).toBe(count((d) => d['is_numbered'] === 0)); }
    for (const q of ['documents without a scan', 'how many documents do not have a scan', 'documents with no scan']) { const a = await ask(q); expect(a.status, q).toBe('ok'); expect(figure(a), q).toBe(count((d) => d['has_scan'] === 0)); }
  });
  it('a column that holds more than yes and no is not honoured as a flag', async () => {
    const odd = documents.map((d) => (d['document_id'] === 1 ? { ...d, is_numbered: 7 } : d));
    const a = await ask('how many documents are not numbered', undefined, { departments, documents: odd, revisions }); expect(a.status).toBe('unanswerable'); expect(a.reason).toBe('negation_not_supported');
  });
  it('"no approver" and "without a date" are an empty column', async () => {
    const a = await ask('how many documents with no approver'); expect(a.status).toBe('ok'); expect(figure(a)).toBe(count((d) => d['approved_by'] === null)); expect(a.semanticQuery!.filters).toEqual([{ dimension: 'document.approved_by', op: 'empty', value: null }]);
    expect(figure(await ask('documents without an effective date'))).toBe(count((d) => d['effective_date'] === null));
    expect(figure(await ask('documents without a number'))).toBe(count((d) => d['code'] === ''));
  });
  it('a definition of its own for the negative phrase wins', async () => {
    const own = (o: Parameters<NonNullable<Parameters<typeof register>[0]>>[0]): void => { o.metrics['unnumbered'] = { base: 'document', agg: 'count', synonyms: ['documents not numbered'], where: [{ dimension: 'document.type', op: 'eq', value: 'manual' }] }; };
    const a = await ask('documents not numbered', own); expect(a.semanticQuery!.metric).toBe('unnumbered'); expect(figure(a)).toBe(count((d) => d['type'] === 'manual'));
    // … but only for what it negates: here "not" belongs to the department, not to "numbered"
    const b = await ask('numbered documents not in Cartography', own); expect(b.semanticQuery?.metric).not.toBe('unnumbered'); expect(b.status).toBe('unanswerable');
  });
});

describe('a row with no partner over a link', () => {
  const loose = { departments, documents: documents.map((d) => (d['document_id'] === 7 ? { ...d, department_id: null } : d)), revisions };
  // 0.2.7: the rows of a count are fixed by the count itself. The register's "documents" declares the join to departments, so a document with none is not one of
  // its rows (asked alone it is not counted either), and a negation does not add it. A count that declares no such join keeps it, as before.
  const bare: Parameters<typeof register>[0] = (o) => { delete o.metrics['document_count']!.joins; };
  it('is counted by a negation across a link the question brings in, not over a join of the count\'s own', async () => {
    const q = 'how many documents are not in Cartography';
    for (const [patch, n, without] of [[bare, count((d) => d['department_id'] !== 1, loose.documents), 1], [undefined, count((d) => d['department_id'] !== null && d['department_id'] !== 1, loose.documents), 0]] as const) {
      const a = await ask(q, patch, loose); expect(a.status, q).toBe('ok'); expect(figure(a), q).toBe(n);
      const b = await ask('documents without a department', patch, loose); expect(b.status).toBe('ok'); expect(figure(b)).toBe(without);
      const whole = figure(await ask('how many documents', patch, loose)); const inside = figure(await ask('how many documents in Cartography', patch, loose));
      expect(Number(a && figure(a)) + Number(inside)).toBe(whole);
    }
  });
});

describe('a negation that cannot be honoured for certain', () => {
  it('before a time, a number, a verb of the metric or a thing of another table: unanswerable, never ignored', async () => {
    for (const q of ['how many documents not this year', 'documents never approved', 'how many documents not released', 'departments with no documents', 'how many documents are not laminated', 'how many documents or not']) {
      const a = await ask(q); expect(a.status, q).not.toBe('ok'); expect(a.rows, q).toEqual([]);
    }
    // 0.2.3: "without a department" is the missing LINK, and is honoured
    const linkless = await ask('documents without a department', (o) => { delete o.metrics['document_count']!.joins; }, { departments, documents: documents.map((d) => (d['document_id'] === 7 ? { ...d, department_id: null } : d)), revisions }); expect(linkless.status).toBe('ok'); expect(figure(linkless)).toBe(1);
    const a = await ask('how many documents not this year'); expect(a.reason).toBe('negation_not_supported'); expect(a.missing!.join(' ')).toMatch(/negation "not" is not supported/); expect(a.droppedWords).toContain('not');
  });
});
