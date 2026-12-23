// SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Spitfire-Commercial
// Copyright (c) 2025-2026 Spitfire Products. See LICENSE and LICENSE-COMMERCIAL.md.
/**
 * The CLOSED list of operator words (0.2.3). Each one changes what a question asks for, so none is ever ignored: the resolver implements it at the place it
 * stands, or the answer is `unanswerable` with reason `operator_not_supported`. An operator inside a definition's own phrase or a stored value is part of
 * that phrase or value.
 */
import type { Tok } from './language.js';

const PAIRS = ['at least', 'at most', 'more than', 'less than', 'fewer than', 'other than', 'as of', 'this day', 'this week', 'this month', 'this quarter', 'this year', 'next day', 'next week', 'next month', 'next quarter', 'next year'];
export const OPERATOR_WORDS: ReadonlySet<string> = new Set(['or', 'either', 'neither', 'nor', 'both', 'and', 'except', 'excluding', 'only', 'just', 'within', 'during', 'over', 'under', 'above', 'below', 'between',
  'top', 'bottom', 'first', 'last', 'latest', 'newest', 'oldest', 'each', 'every', 'per', 'by', 'average', 'mean', 'median', 'total', 'sum', 'percent', 'percentage', 'share', 'ratio',
  'versus', 'vs', 'compared', 'since', 'until', 'till', 'before', 'after', 'today', 'yesterday', 'tomorrow']);

export interface Operator { word: string; start: number; end: number; tokens: Tok[] }
/** every operator occurrence in the question, pairs first ("at least" is one operator) */
export function operatorsIn(toks: Tok[]): Operator[] {
  const out: Operator[] = [];
  for (let i = 0; i < toks.length; i++) {
    const a = toks[i]!; const b = toks[i + 1]; const pair = b ? `${a.t} ${b.t}` : '';
    if (b && PAIRS.includes(pair)) { out.push({ word: pair, start: a.start, end: b.end, tokens: [a, b] }); i++; continue; }
    if (OPERATOR_WORDS.has(a.t)) out.push({ word: a.t, start: a.start, end: a.end, tokens: [a] });
  }
  return out;
}
