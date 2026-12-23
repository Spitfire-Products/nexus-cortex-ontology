// SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Spitfire-Commercial
// 0.2.1, items 5 and 8: "by which X" keeps its grouping; "X per Y" groups X by Y where both an X count and a Y count exist.
import { describe, expect, it } from 'vitest';
import { documents, grouped, register, revisions } from './register.js';

const tally = (rows: Array<Record<string, unknown>>, key: (r: Record<string, unknown>) => string): Record<string, number> => rows.reduce<Record<string, number>>((m, r) => { m[key(r)] = (m[key(r)] ?? 0) + 1; return m; }, {});
const DEPT: Record<number, string> = { 1: 'Cartography', 2: 'Periodicals', 3: 'Conservation', 4: 'Rare Books department' };

describe('by which X', () => {
  it('"by which released by" / "and by what type" group', async () => {
    const a = await register().ask('how many revisions this month and by which released by'); expect(a.status).toBe('ok'); expect(a.semanticQuery!.groupBy).toEqual(['revision.released_by']);
    expect(grouped(a)).toEqual(tally(revisions.filter((r) => String(r['released_at']).startsWith('2026-12')), (r) => String(r['released_by'])));
    const b = await register().ask('how many documents by what type'); expect(b.semanticQuery!.groupBy).toEqual(['document.type']);
  });
});

describe('X per Y with a count of X and a count of Y', () => {
  it('"how many documents per department" groups, it does not ask which metric; "how many departments" still counts departments', async () => {
    const n = await register().ask('how many departments'); expect(n.semanticQuery!.metric).toBe('department_count'); expect(n.rows[0]!['department_count']).toBe(4);
    for (const q of ['how many documents per department', 'documents by department', 'how many documents for each department', 'documents in each department']) {
      const a = await register().ask(q); expect(a.status, q).toBe('ok'); expect(a.semanticQuery!.metric, q).toBe('document_count'); expect(a.semanticQuery!.groupBy, q).toEqual(['department.name']);
      expect(grouped(a), q).toEqual(tally(documents, (d) => DEPT[d['department_id'] as number]!));
    }
  });
  it('"per <thing>" that cannot be grouped is reported, not answered as a total', async () => {
    const a = await register().ask('how many documents per revision'); expect(a.status).toBe('unanswerable'); expect(a.droppedWords).toEqual(['per', 'revision']); expect(a.reason).toBe('operator_not_supported');
  });
});
