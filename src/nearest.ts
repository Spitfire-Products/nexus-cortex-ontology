// SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Spitfire-Commercial
// Copyright (c) 2025-2026 Spitfire Products. See LICENSE and LICENSE-COMMERCIAL.md.
/** For a word no definition used: the definitions and values that are closest to it, so the person can rephrase (or add the missing definition). */
import type { Ontology } from './types.js';
import type { Linker } from './linker.js';
import { dimLabel, dimWords, humanize } from './language.js';
import { STOP, editDistance, stem, tokenize } from './util.js';

export function nearest(ont: Ontology, linker: Linker, words: string[], base: string): string[] {
  const phrases: Array<{ what: string; text: string }> = [];
  for (const [id, m] of Object.entries(ont.metrics)) for (const p of [...m.synonyms, humanize(id)]) phrases.push({ what: `metric "${m.synonyms[0] ?? humanize(id)}"`, text: p });
  for (const id of Object.keys(ont.dimensions)) {
    for (const p of dimWords(ont, id)) phrases.push({ what: `dimension "${dimLabel(ont, id)}"`, text: p });
    if (linker.has(id)) for (const c of linker.clusters(id).slice(0, 200)) phrases.push({ what: `${dimLabel(ont, id)} "${c.label}"`, text: c.label });
  }
  const close = new Set<string>();
  for (const w of words) {
    if (w.length < 4 || /\d/.test(w)) continue;
    const root = stem(w.toLowerCase());
    for (const p of phrases) if (tokenize(p.text.toLowerCase()).some((t) => !STOP.has(t) && t.length >= 4 && (stem(t) === root || (t[0] === root[0] && editDistance(stem(t), root) <= (root.length >= 8 ? 2 : 1))))) { close.add(p.what); if (close.size >= 6) break; }
    if (close.size >= 6) break;
  }
  if (close.size) return [`Closest definitions: ${[...close].join(', ')}.`];
  const dims = [...new Set(Object.entries(ont.dimensions).filter(([, d]) => d.entity === base).map(([id]) => dimLabel(ont, id)))];
  return dims.length ? [`Definitions on ${humanize(base)}: ${dims.slice(0, 12).join(', ')}${dims.length > 12 ? ', …' : ''}.`] : [];
}
