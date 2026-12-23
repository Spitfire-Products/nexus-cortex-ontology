// SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Spitfire-Commercial
// 0.2.1, items 1 and 2: `ok` means every content word was used and every named value exists; otherwise `unanswerable`, `droppedWords`, no figure.
import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { createOntologyMCP } from '../src/mcp.js';
import { replay } from '../src/replay.js';
import { count, departments, documents, figure, grouped, register, registerOntology, revisions } from './register.js';
import { MemorySource } from '../src/source.js';
import { OntologyEngine } from '../src/engine.js';

const noFigure = (a: { rows: unknown[]; columns: unknown[]; summary: string; status: string }): void => { expect(a.status).toBe('unanswerable'); expect(a.rows).toEqual([]); expect(a.columns).toEqual([]); expect(a.summary).not.toMatch(/ = \d/); };

describe('a word nothing used: no figure', () => {
  it('an unknown column ("average reading time") names the words and is not the plain total', async () => {
    const a = await register().ask('what is the average reading time of documents'); noFigure(a);
    // 0.2.3: "average" is an operator, so it is the reason
    expect(a.reason).toBe('operator_not_supported'); expect(a.droppedWords).toEqual(['average', 'reading', 'time']); expect(a.partial).toBe(true); expect(a.ignored).toEqual(a.droppedWords);
    expect(a.summary).toMatch(/"average" is not supported.*Not used: average, reading, time\./); expect(a.semanticQuery).toBeUndefined(); expect(a.sources!.tables).toEqual([]); expect(a.trust).toBeUndefined();
  });
  it('allowPartial gives the old answer: the figure, partial, ignored and the PARTIAL warning', async () => {
    const e = register(); noFigure(await e.ask('how many documents were laminated'));
    const p = await e.ask('how many documents were laminated', { allowPartial: true });
    expect(p.status).toBe('ok'); expect(figure(p)).toBe(documents.length); expect(p.partial).toBe(true); expect(p.ignored).toEqual(['laminated']); expect(p.droppedWords).toBeUndefined(); expect(p.warnings.join(' ')).toMatch(/PARTIAL: .*laminated/);
  });
  it('words that used to be swallowed without a trace are reported: "cost", "part", "tube", a stray number, a word of an unused definition', async () => {
    for (const [q, w] of [['how many documents cost', 'cost'], ['how many documents part', 'part'], ['how many documents tube', 'tube'], ['how many documents 7', '7'], ['how many documents and their owner', 'owner'], ['how many documents approved by approver zed', 'zed']] as const) {
      const a = await register().ask(q); noFigure(a); expect(a.droppedWords, q).toContain(w);
    }
  });
  it('a word that stands close to a definition says which one', async () => {
    const a = await register().ask('how many documents by aprover'); noFigure(a); expect(a.summary).toMatch(/Closest definitions: .*"approver"/);
  });
  it('a letter outside a-z does not fall out of the question', async () => {
    const a = await register().ask('how many documents şöyle'); noFigure(a); expect(a.droppedWords).toEqual(['şöyle']);
  });
  it('plain grammar is not a content word ("during", "are there", "number of", "that exist"); a stray number beside it still is', async () => {
    noFigure(await register().ask('how many documents exist 7'));
    for (const q of ['how many documents are there', 'what is the number of documents', 'how many documents exist in total', 'please show me the count of documents']) { const a = await register().ask(q); expect(a.status, q).toBe('ok'); expect(figure(a), q).toBe(documents.length); }
    const t = await register().ask('how many documents during 2026'); expect(t.status).toBe('ok'); expect(figure(t)).toBe(count((d) => String(d['effective_date'] ?? '').startsWith('2026')));
  });
});

describe('unknown values are named, and the words before a value say where to look', () => {
  it('"approved by <nobody>" is unanswerable and says so (it used to be every document)', async () => {
    const a = await register().ask('documents approved by Vera Nobody'); noFigure(a);
    expect((await register().ask('documents approved by Nobody Atall')).reason).toBe('unknown_value');
    expect(a.reason).toBe('unknown_value'); expect(a.missing!.join(' ')).toMatch(/no such approver: "Vera Nobody"/); expect(a.missing!.join(' ')).toMatch(/Mara Quill/); expect(a.droppedWords).toEqual(['approved', 'vera', 'nobody']);
  });
  it('"in the <no such> department" lists the departments', async () => {
    for (const q of ['how many documents in the Legal department', 'how many documents in department Legal']) {
      const a = await register().ask(q); noFigure(a); expect(a.missing!.join(' '), q).toMatch(/no such department: "Legal".*Cartography/); expect(a.droppedWords, q).toContain('legal');
    }
    const ok = await register().ask('how many documents in the Rare Books department'); expect(ok.status).toBe('ok'); expect(figure(ok)).toBe(count((d) => d['department_id'] === 4));
  });
  it('"owned by Periodicals" is the owner, not the department; "in Periodicals" stays the department', async () => {
    const own = await register().ask('how many documents owned by Periodicals'); expect(own.status).toBe('ok'); expect(figure(own)).toBe(count((d) => d['owner'] === 'Periodicals'));
    expect(own.semanticQuery!.filters).toEqual([{ dimension: 'document.owner', op: 'eq', value: 'Periodicals' }]);
    const dep = await register().ask('how many documents in Periodicals'); expect(figure(dep)).toBe(count((d) => d['department_id'] === 2));
    expect(figure(await register().ask('how many documents approved by Mara Quill'))).toBe(count((d) => d['approved_by'] === 'Mara Quill'));
    expect(figure(await register().ask('documents of type manual'))).toBe(count((d) => d['type'] === 'manual'));
  });
  it('"of type <no such type>" is unanswerable', async () => {
    const a = await register().ask('how many documents of type leaflet'); noFigure(a); expect(a.missing!.join(' ')).toMatch(/no such type: "leaflet".*guide, manual/);
  });
  it('one of two named values that does not exist is not quietly left out', async () => {
    const a = await register().ask('documents approved by Mara Quill or Vera Nobody'); noFigure(a); expect(a.droppedWords).toEqual(expect.arrayContaining(['vera', 'nobody']));
    const two = await register().ask('documents approved by Mara Quill or Tom Reed'); expect(figure(two)).toBe(count((d) => d['approved_by'] !== null));
  });
  it('"or" across two different definitions is a real "or" (0.2.3: the union of the rows), never an "and"; mixed with another condition it is refused', async () => {
    const a = await register().ask('documents in Cartography or approved by Tom Reed'); expect(a.status).toBe('ok'); expect(figure(a)).toBe(count((d) => d['department_id'] === 1 || d['approved_by'] === 'Tom Reed'));
    const b = await register().ask('documents in Cartography or approved by Tom Reed with no owner'); noFigure(b); expect(b.reason).toBe('operator_not_supported'); expect(b.droppedWords).toContain('or');
  });
  it('"exactly" takes whole values only', async () => {
    const e = register(); expect(figure(await e.ask('documents approved by Mara'))).toBe(count((d) => d['approved_by'] === 'Mara Quill'));
    noFigure(await e.ask('documents approved by exactly Mara'));
  });
});

describe('the surfaces', () => {
  it('data_query: allowPartial is off by default and can be asked for', async () => {
    const e = new OntologyEngine({ ontology: registerOntology(), source: new MemorySource({ departments, documents, revisions }) });
    const [a, b] = InMemoryTransport.createLinkedPair(); const server = createOntologyMCP({ sources: {} }, async () => e); const client = new Client({ name: 't', version: '0' }); await Promise.all([server.connect(a), client.connect(b)]);
    const call = async (args: Record<string, unknown>) => JSON.parse(((await client.callTool({ name: 'data_query', arguments: args })) as { content: Array<{ text: string }> }).content[0]!.text) as { status: string; rows: unknown[]; droppedWords?: string[]; ignored?: string[] };
    const strict = await call({ question: 'how many laminated documents' }); expect(strict.status).toBe('unanswerable'); expect(strict.droppedWords).toEqual(['laminated']); expect(strict.rows).toEqual([]);
    const loose = await call({ question: 'how many laminated documents', allowPartial: true }); expect(loose.status).toBe('ok'); expect(loose.ignored).toEqual(['laminated']);
    expect(grouped(await register().ask('documents by type'))).toEqual({ guide: 4, manual: 3 });   // a grouped question still groups
    await client.close(); await server.close();
  });
  it('a logged allowPartial question replays as it was asked', async () => {
    const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ont-dw-')));
    const { DatabaseSync } = await import('node:sqlite'); const db = new DatabaseSync(path.join(dir, 'r.sqlite')); db.exec('CREATE TABLE documents (document_id INTEGER PRIMARY KEY, title TEXT)'); db.exec("INSERT INTO documents VALUES (1,'a'),(2,'b')"); db.close();
    fs.writeFileSync(path.join(dir, 'o.json'), JSON.stringify({ version: 1, name: 't', entities: { document: { table: 'documents', primaryKey: 'document_id', synonyms: ['documents'] } }, dimensions: {}, metrics: { document_count: { base: 'document', agg: 'count', synonyms: ['documents'] } } }));
    fs.writeFileSync(path.join(dir, 'c.json'), JSON.stringify({ sources: { s: { source: { type: 'sqlite', path: path.join(dir, 'r.sqlite') }, ontology: path.join(dir, 'o.json') } } }));
    const env = { HOME: dir, ONTOLOGY_CONFIG: path.join(dir, 'c.json') };
    const { openEngine, loadConfig } = await import('../src/config.js'); const e = await openEngine('s', loadConfig(undefined, env, dir), { cwd: dir, env });
    expect((await e.ask('how many laminated documents')).status).toBe('unanswerable');
    expect((await e.ask('how many laminated documents', { allowPartial: true })).status).toBe('ok');
    const r = await replay('s', 'last', { env, cwd: dir }); expect(r.answer.status).toBe('ok'); expect(r.sameResult).toBe(true);
    fs.rmSync(dir, { recursive: true, force: true });
  });
});
