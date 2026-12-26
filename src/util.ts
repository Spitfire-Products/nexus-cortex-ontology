// SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Spitfire-Commercial
// Copyright (c) 2025-2026 Spitfire Products. See LICENSE and LICENSE-COMMERCIAL.md.
/** Small shared helpers: tokenising, normalising, SQL rendering of pushed-down SELECTs, where evaluation. */
import type { Row, WhereClause } from './types.js';

// ───────────── lookups by a name from outside ─────────────
/**
 * 0.2.9: the entry of this name, and nothing an object merely inherits ("constructor", "toString", "__proto__"). Every lookup in a plain object by a name that
 * comes from outside (a word of a question, a `choices` key, a source or definition name, an id of a file or a query) goes through here.
 */
export const ownEntry = <T>(all: Readonly<Record<string, T>> | null | undefined, key: unknown): T | undefined => (typeof key === 'string' && all && Object.prototype.hasOwnProperty.call(all, key) ? all[key] : undefined);
/** 0.2.9: the cell of a row; nothing where the row has no such column and only the object it is made from knows the name */
export const cell = (row: Row, column: string): unknown => (Object.prototype.hasOwnProperty.call(row, column) || !(column in Object.prototype) ? row[column] : undefined);

export const STOP = new Set(['the', 'a', 'an', 'of', 'in', 'on', 'at', 'for', 'to', 'and', 'or', 'with', 'was', 'were', 'is', 'are', 'be', 'by', 'per', 'what', 'which', 'how', 'much', 'many', 'show', 'me', 'give', 'tell', 'total', 'sum', 'all', 'that', 'those', 'these', 'this', 'than', 'from', 'it', 'our', 'we', 'did', 'do', 'does', 'any', 'have', 'has', 'had', 'there']);

/**
 * Words that can be plain grammar, neither a filter nor part of a definition (0.1.2: `[ok, partial — not used: done]` on "how many bends were done" had no filter
 * to lose). 0.2.5: none of them, nor any of STOP, is skipped on sight any more: `grammar.ts` decides where one is grammar. "existing" and "overall" left the
 * list: they only ever described WHICH rows were meant.
 */
export const FILLER = new Set(['done', 'made', 'did', 'do', 'does', 'have', 'has', 'had', 'there', 'any', 'all', 'please', 'show', 'give', 'list', 'tell', 'ever', 'so', 'far', 'now', 'currently', 'can', 'could', 'would', 'you', 'we', 'i', 'there', 'been', 'being', 'get', 'got', 'find', 'need', 'want', 'know', 'let', 'altogether', 'will', 'am', 'as', 'its', 'their', 'them', 'they', 'us', 'my', 'also', 'exist', 'exists', 'hello', 'hi', 'thanks', 'thank', 'make', 'makes', 'making', 'solely', 'exclusively', 'alone']);

/** 0.2.11: the zero-width characters (U+200B, U+200C, U+200D, U+2060, U+FEFF) are invisible and come with pasted text: they are taken out of a question before anything reads it, wherever they stand */
export const stripInvisible = (s: string): string => s.replace(/[\u200B\u200C\u200D\u2060\uFEFF]/g, '');

/** "2\"" -> "2 in", "inches" -> "in", thousands separators out. Lower-cased. */
export function preprocess(q: string): string {
  return q.toLowerCase().replace(/(\d),(?=\d{3}\b)/g, '$1').replace(/(\d)\s*(?:"|”|″|''|inches|inch)(?![a-z])/g, '$1 in ').replace(/(\d)\s*(?:millimeters?|millimetres?)\b/g, '$1 mm ').replace(/\b(inches|inch)\b/g, 'in').replace(/>=/g, ' at least ').replace(/<=/g, ' at most ').replace(/>/g, ' over ').replace(/</g, ' under ');
}
/** letters and digits of every script (0.2.1: a word such as "Zoë" is one token, not a fragment) */
export const tokenize = (s: string): string[] => s.match(/[\p{Ll}\p{Lo}\p{Lm}\p{M}\p{N}]+(?:\.[0-9]+)?/gu) ?? [];
/** Damerau-Levenshtein (optimal string alignment) */
export function editDistance(a: string, b: string): number {
  const m = a.length; const n = b.length; const d: number[][] = Array.from({ length: m + 1 }, (_, i) => [i, ...new Array<number>(n).fill(0)]);
  for (let j = 0; j <= n; j++) d[0]![j] = j;
  for (let i = 1; i <= m; i++) for (let j = 1; j <= n; j++) {
    const c = a[i - 1] === b[j - 1] ? 0 : 1; d[i]![j] = Math.min(d[i - 1]![j]! + 1, d[i]![j - 1]! + 1, d[i - 1]![j - 1]! + c);
    if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) d[i]![j] = Math.min(d[i]![j]!, d[i - 2]![j - 2]! + 1);
  }
  return d[m]![n]!;
}
export const stem = (t: string): string => (t.length > 3 && t.endsWith('s') && !t.endsWith('ss') ? t.slice(0, -1) : t);
/** content tokens of a phrase (stop words out, light plural stemming) */
export const contentTokens = (s: string): string[] => tokenize(s.toLowerCase()).filter((t) => !STOP.has(t)).map(stem);
/** normalised value key: tokens minus per-dimension strip words, joined. "AISI 4130" -> "4130" when "aisi" is stripped. */
export function normKey(raw: string, strip: readonly string[] = []): string {
  const s = new Set(strip.map((x) => x.toLowerCase())); return tokenize(String(raw).toLowerCase()).filter((t) => !s.has(t)).join('');
}
/** The one sentence every answer from a not-yet-approved, auto-drafted ontology carries (config entry `reviewed: false`). */
export const unreviewedWarning = (source: string): string => `These definitions were drafted automatically and have not been reviewed; treat the figures as provisional (approve with: nexus-ontology approve ${source}).`;
/** 0.2.12: a name may hold single spaces between its words: every identifier is quoted where it is written */
export const ident = (s: string): string => { if (!/^[A-Za-z_](?: ?[A-Za-z0-9_])*$/.test(s)) throw new Error(`unsafe identifier: ${s}`); return s; };

/** 0.2.11: an identifier as it stands in SQL text, quoted: a table or column may be named with a reserved word ("then", "order", "group") */
export const quoted = (s: string): string => `"${ident(s)}"`;

export function sqlLiteral(v: unknown): string {
  if (v === null || v === undefined) return 'NULL';
  if (typeof v === 'number') { if (!Number.isFinite(v)) throw new Error('non-finite number literal'); return String(v); }
  if (typeof v === 'boolean') return v ? 'true' : 'false';
  return `'${String(v).replace(/'/g, "''")}'`;
}
const SYM: Record<string, string> = { eq: '=', neq: '<>', gt: '>', gte: '>=', lt: '<', lte: '<=' };
/** Render one where clause. IN becomes an OR-chain (SpacetimeDB SQL has no portable IN). */
export function renderWhere(w: WhereClause): string {
  const c = quoted(w.col);
  if (w.op === 'in') { const vs = w.value as unknown[]; if (!vs.length) return 'false'; return vs.length === 1 ? `${c} = ${sqlLiteral(vs[0])}` : '(' + vs.map((v) => `${c} = ${sqlLiteral(v)}`).join(' OR ') + ')'; }
  return `${c} ${ownEntry(SYM, w.op)} ${sqlLiteral(w.value)}`;
}
export function renderSelect(table: string, columns: string[] | undefined, where: WhereClause[] = [], limit?: number): string {
  const cols = columns?.length ? columns.map(quoted).join(', ') : '*';
  let s = `SELECT ${cols} FROM ${quoted(table)}`; if (where.length) s += ' WHERE ' + where.map(renderWhere).join(' AND ');
  if (limit !== undefined) s += ` LIMIT ${Math.max(0, Math.floor(limit))}`; return s;
}

const cmp = (a: unknown, b: unknown): number => (a === b ? 0 : (a as number) < (b as number) ? -1 : 1);
export function matchesWhere(row: Row, w: WhereClause): boolean {
  const v = cell(row, w.col);
  if (v === null || v === undefined) return false;
  switch (w.op) {
    case 'eq': return v === w.value || (typeof v === 'number' && typeof w.value === 'number' && v === w.value);
    case 'neq': return v !== w.value;
    case 'in': return (w.value as unknown[]).includes(v);
    case 'gt': return cmp(v, w.value) > 0; case 'gte': return cmp(v, w.value) >= 0;
    case 'lt': return cmp(v, w.value) < 0; case 'lte': return cmp(v, w.value) <= 0;
  }
}
export const applyWhere = (rows: Row[], where: WhereClause[] = []): Row[] => (where.length ? rows.filter((r) => where.every((w) => matchesWhere(r, w))) : rows);
export const project = (r: Row, cols?: string[]): Row => { if (!cols?.length) return { ...r }; const o: Row = {}; for (const c of cols) o[c] = cell(r, c); return o; };

// ───────────── dates (all UTC) ─────────────
export const isoDate = (d: Date): string => d.toISOString().slice(0, 10);
export const ymd = (y: number, m: number, d: number): string => isoDate(new Date(Date.UTC(y, m, d)));
export const addDaysIso = (iso: string, n: number): string => { const d = new Date(`${iso}T00:00:00Z`); d.setUTCDate(d.getUTCDate() + n); return isoDate(d); };
/** a stored time value (ISO string | epoch ms | Date) -> epoch ms, NaN when unparseable */
export function toMs(v: unknown): number {
  if (typeof v === 'number') return v; if (v instanceof Date) return v.getTime();
  if (typeof v === 'string') { const t = Date.parse(/^\d{4}-\d{2}-\d{2}$/.test(v) ? `${v}T00:00:00Z` : v); return t; }
  return NaN;
}
