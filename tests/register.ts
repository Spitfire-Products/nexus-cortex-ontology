// SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Spitfire-Commercial
// A small INVENTED library register (departments, documents, revisions) with its hand-written ontology, for the 0.2.1 tests. Expected figures are
// counted from these rows by the tests themselves (plain filters), never by the engine.
import { OntologyEngine, type EngineOptions } from '../src/engine.js';
import { MemorySource } from '../src/source.js';
import { validateOntology } from '../src/ontology.js';
import type { Answer, Ontology, Row } from '../src/types.js';

export const departments: Row[] = [
  { department_id: 1, name: 'Cartography', kind: 'public' }, { department_id: 2, name: 'Periodicals', kind: 'public' },
  { department_id: 3, name: 'Conservation', kind: 'staff' }, { department_id: 4, name: 'Rare Books department', kind: 'staff' },
];
const doc = (document_id: number, department_id: number, code: string, type: string, approved_by: string | null, owner: string | null, is_numbered: number, has_scan: number, effective_date: string | null): Row =>
  ({ document_id, department_id, code, type, approved_by, owner, is_numbered, has_scan, effective_date });
export const documents: Row[] = [
  doc(1, 1, 'LIB-GD-001', 'guide', 'Mara Quill', 'Periodicals', 1, 1, '2026-02-10'),
  doc(2, 1, 'LIB-GD-002', 'guide', 'Mara Quill', null, 1, 0, '2026-11-03'),
  doc(3, 2, 'LIB-GD-010', 'manual', 'Tom Reed', 'Cartography', 1, 1, '2025-06-30'),
  doc(4, 2, '', 'manual', null, null, 0, 0, null),
  doc(5, 3, '', 'guide', 'Tom Reed', 'Mara Quill', 0, 0, '2024-01-15'),
  doc(6, 3, 'A-1042/3', 'guide', null, null, 1, 0, '2026-03-01'),
  doc(7, 4, '', 'manual', 'Mara Quill', 'Periodicals', 0, 1, '2026-12-01'),
];
export const revisions: Row[] = [
  { revision_id: 1, code: 'LIB-GD-001', released_by: 'Mara Quill', released_at: '2026-12-01T09:00:00Z' },
  { revision_id: 2, code: 'LIB-GD-001', released_by: 'Ines Park', released_at: '2026-01-05T09:00:00Z' },
  { revision_id: 3, code: 'LIB-GD-010', released_by: 'Ines Park', released_at: '2026-12-04T09:00:00Z' },
];
export const registerOntology = (): Ontology => ({
  version: 1, name: 'library register (invented)',
  entities: { department: { table: 'departments', primaryKey: 'department_id', synonyms: ['department', 'departments'] }, document: { table: 'documents', primaryKey: 'document_id', synonyms: ['document', 'documents', 'register'] }, revision: { table: 'revisions', primaryKey: 'revision_id', synonyms: ['revision', 'revisions'] } },
  joins: { document_to_department: { from: 'document', to: 'department', on: [{ left: 'department_id', right: 'department_id' }] } },
  dimensions: {
    'department.name': { entity: 'department', column: 'name', type: 'string', synonyms: ['department'], values: { sample: true, normalize: { strip: ['department'] } } },
    'document.code': { entity: 'document', column: 'code', type: 'string', synonyms: ['document number', 'number'], values: { sample: true } },
    'document.type': { entity: 'document', column: 'type', type: 'string', synonyms: ['type'], values: { sample: true } },
    'document.approved_by': { entity: 'document', column: 'approved_by', type: 'string', synonyms: ['approver', 'approved by'], values: { sample: true } },
    'document.owner': { entity: 'document', column: 'owner', type: 'string', synonyms: ['owner', 'owned by'], values: { sample: true }, trust: 'draft' },
    'document.is_numbered': { entity: 'document', column: 'is_numbered', type: 'number', synonyms: ['numbered flag'] },
    'document.has_scan': { entity: 'document', column: 'has_scan', type: 'number', synonyms: ['scan flag'] },
    'document.effective_date': { entity: 'document', column: 'effective_date', type: 'date', synonyms: ['effective date'] },
    'revision.code': { entity: 'revision', column: 'code', type: 'string', synonyms: ['document number', 'number'], values: { sample: true } },
    'revision.released_by': { entity: 'revision', column: 'released_by', type: 'string', synonyms: ['released by'], values: { sample: true } },
    'revision.released_at': { entity: 'revision', column: 'released_at', type: 'date', synonyms: ['released at'] },
  },
  metrics: {
    document_count: { base: 'document', agg: 'count', synonyms: ['documents', 'document count'], joins: ['document_to_department'], time: 'document.effective_date' },
    revision_count: { base: 'revision', agg: 'count', synonyms: ['revisions', 'revision count'], time: 'revision.released_at' },
    department_count: { base: 'department', agg: 'count', synonyms: ['departments', 'department count'] },
  },
});
export const NOW = new Date('2026-12-15T12:00:00Z');
export const register = (patch?: (o: Ontology) => void, data: Record<string, Row[]> = { departments, documents, revisions }, extra: Partial<EngineOptions> = {}): OntologyEngine => {
  const o = registerOntology(); patch?.(o); return new OntologyEngine({ ontology: validateOntology(o), source: new MemorySource(data), now: NOW, ...extra });
};
/** the one figure of an answer */
export const figure = (a: Answer): unknown => (a.rows.length === 1 ? Object.values(a.rows[0]!).pop() : a.rows);
export const count = (pred: (d: Row) => boolean, rows: Row[] = documents): number => rows.filter(pred).length;
/** grouped answers as { group: value } */
export const grouped = (a: Answer): Record<string, unknown> => Object.fromEntries(a.rows.map((r) => { const v = Object.values(r); return [String(v[0]), v[1]]; }));
