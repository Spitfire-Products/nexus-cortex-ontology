// SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Spitfire-Commercial
// 0.2.1, item 3: a code (letters / digits with separators) is ONE token: it matches a stored value whole, or the question is unanswerable.
import { describe, expect, it } from 'vitest';
import { findCodes } from '../src/language.js';
import { count, departments, documents, figure, register, revisions } from './register.js';

describe('a code matches whole or not at all', () => {
  it('a code that exists filters exactly (any case), whatever its separators are', async () => {
    for (const q of ['how many revisions of LIB-GD-001', 'revisions for lib-gd-001', 'LIB-GD-001 revisions']) { const a = await register().ask(q); expect(a.status, q).toBe('ok'); expect(figure(a), q).toBe(2); expect(a.semanticQuery!.filters, q).toEqual([{ dimension: 'revision.code', op: 'eq', value: 'LIB-GD-001' }]); }
    const b = await register().ask('how many documents A-1042/3'); expect(b.status).toBe('ok'); expect(figure(b)).toBe(1);
    const two = await register().ask('how many revisions of LIB-GD-001 or LIB-GD-010'); expect(two.status).toBe('ok'); expect(figure(two)).toBe(3);
    expect((await register().ask('how many revisions of LIB-GD-001 or LIB-GD-777')).status).toBe('unanswerable');   // one of them does not exist
  });
  it('a code that does not exist is "no such <dimension>", never the values that share its pieces', async () => {
    for (const code of ['LIB-GD-999', 'LIB-GD-01', 'LIB-GD-0010', 'A-1042']) {
      const a = await register().ask(`how many documents ${code}`); expect(a.status, code).toBe('unanswerable'); expect(a.reason, code).toBe('unknown_value'); expect(a.rows, code).toEqual([]);
      expect(a.droppedWords, code).toEqual([code.toLowerCase()]); expect(a.missing!.join(' '), code).toMatch(new RegExp(`no such (document number|value): "${code}"`));
    }
  });
  it('the words before it do not change that', async () => {
    const a = await register().ask('which revision of LIB-GD-999 is in force'); expect(a.status).toBe('unanswerable'); expect(a.droppedWords).toContain('lib-gd-999');
    const b = await register().ask('how many documents with number LIB-GD-002'); expect(b.status).toBe('ok'); expect(figure(b)).toBe(1);
  });
  it('a code only an unrelated table holds is "no such value" here; a column a join ties to it gives 0', async () => {
    // 0.2.3: revisions and documents are not joined, so the same column name says nothing about them
    const a = await register().ask('how many revisions of LIB-GD-002'); expect(a.status).toBe('unanswerable'); expect(a.reason).toBe('unknown_value'); expect(a.rows).toEqual([]);
    const tied = await register((o) => { o.joins!['revision_to_document'] = { from: 'revision', to: 'document', on: [{ left: 'code', right: 'code' }], cardinality: 'many_to_one' }; }).ask('how many revisions of LIB-GD-002');
    expect(tied.status).toBe('ok'); expect(figure(tied)).toBe(count((r) => r['code'] === 'LIB-GD-002', revisions));
  });
  it('a column that is not value-linked cannot confirm a code: unanswerable, not guessed', async () => {
    const a = await register((o) => { delete o.dimensions['document.code']!.values; delete o.dimensions['revision.code']!.values; }, { departments, documents, revisions }).ask('how many documents LIB-GD-001');
    expect(a.status).toBe('unanswerable'); expect(a.missing!.join(' ')).toMatch(/no value-linked definition holds it/);
  });
  it('dates, quarters, ranges, fractions and "30-day" are not codes', () => {
    expect(findCodes('since 2026-01-01 in 2026-q3 over 2-4 and 3/4 in a 30-day 2-in pipe 2026/03').map((c) => c.text)).toEqual([]);
    expect(findCodes('lib-gd-001, sop-12 and a-1042/3; m-tb1').map((c) => c.text)).toEqual(['lib-gd-001', 'sop-12', 'a-1042/3', 'm-tb1']);
  });
});
