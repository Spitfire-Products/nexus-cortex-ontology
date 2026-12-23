// SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Spitfire-Commercial
// 0.2.3: operator words, the counted thing, time zones and groups without a value, on the invented library register (the broad check is invariant.test.ts).
import { describe, expect, it } from 'vitest';
import { departments, documents, figure, grouped, register, revisions } from './register.js';

describe('an operator that is not built gives no figure, also with allowPartial', () => {
  it('"median", "top N", "before", "a condition on a count"', async () => {
    for (const q of ['median documents', 'top 2 departments by documents', 'documents before 2026-03-01', 'departments with more than 1 document']) {
      for (const allowPartial of [false, true]) {
        const a = await register().ask(q, { allowPartial }); expect(a.status, q).toBe('unanswerable'); expect(a.reason, q).toBe('operator_not_supported'); expect(a.rows, q).toEqual([]);
      }
    }
  });
});

describe('the thing asked about is what is counted', () => {
  it('"departments with documents approved by X" counts departments', async () => {
    const a = await register().ask('how many departments with documents approved by Tom Reed');
    expect(a.status).toBe('ok'); expect(figure(a)).toBe(new Set(documents.filter((d) => d['approved_by'] === 'Tom Reed').map((d) => d['department_id'])).size); expect(a.semanticQuery!.metric).toBe('department_count');
  });
  it('a definition\'s own "without ..." phrase does not turn "departments without" into "departments with a row without"', async () => {
    const e = register((o) => { o.metrics['unscanned_count'] = { base: 'document', agg: 'count', synonyms: ['without scan documents'], where: [{ dimension: 'document.has_scan', op: 'eq', value: 0 }] }; });
    const a = await e.ask('how many departments without scan documents'); expect(a.status).not.toBe('ok'); expect(a.rows).toEqual([]);
  });
});

describe('days are days of the configured zone', () => {
  it('"today" at 7 PM in Los Angeles is not the UTC day; an unknown zone is refused', async () => {
    const now = new Date('2026-12-02T03:00:00Z'); const data = { departments, documents, revisions };
    const local = await register(undefined, data, { now, timezone: 'America/Los_Angeles' }).ask('revisions today');
    expect(local.status).toBe('ok'); expect(figure(local)).toBe(1); expect(local.interpretedTime).toMatchObject({ from: '2026-12-01', to: '2026-12-01', zone: 'America/Los_Angeles' });
    const utc = await register(undefined, data, { now, timezone: 'UTC' }).ask('revisions today'); expect(figure(utc)).toBe(0);
    expect(() => register(undefined, data, { timezone: 'Mars/Olympus' })).toThrow(/unknown time zone/);
  });
});

describe('rows with no value are one group', () => {
  const owners = (a: unknown, b: unknown) => ({ departments, revisions, documents: documents.map((d) => (d['owner'] !== null ? d : { ...d, owner: d['document_id'] === 2 ? a : b })) });
  it('NULL and "" together are one group; "" alone stays ""', async () => {
    const both = await register(undefined, owners('', null)).ask('documents by owner'); expect(both.status).toBe('ok'); expect(grouped(both)['null']).toBe(3); expect(grouped(both)['']).toBeUndefined();
    const text = await register(undefined, owners('', '')).ask('documents by owner'); expect(grouped(text)['']).toBe(3);
  });
});
