// SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Spitfire-Commercial
// Copyright (c) 2025-2026 Spitfire Products. See LICENSE and LICENSE-COMMERCIAL.md.
/** Time phrases -> concrete date ranges, BY CODE relative to an injected `now` (never by a model). Calendar AND fiscal quarters. All UTC; ranges are inclusive dates. */
import type { TimeCfg, TimeRange } from './types.js';
import { addDaysIso, isoDate, ymd } from './util.js';

const MONTHS = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december'];
const NUM_WORDS: Record<string, number> = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12 };
/**
 * 0.2.10: a month is its name, its three-letter abbreviation or "sept", with or without a dot, and nothing that only starts like one ("Marx", "Mars", "Junk",
 * "Decor" were read as March, June and December). "may be", "may have", "may need" are the verb.
 */
const MONTH_RE = `(${[...MONTHS, 'sept', ...MONTHS.map((m) => m.slice(0, 3))].join('|')})(?![\\p{L}\\p{M}\\p{N}])(?<!\\bmay(?=\\s+(?:be|have|need)\\b))(?:\\.(?![\\p{L}\\p{N}]))?`;
export interface TimeMatch { range: TimeRange; matched: string; }

function quarterStart(now: Date, kind: 'calendar' | 'fiscal', fyStart: number, offset: number): { y: number; m: number } {
  const base = kind === 'fiscal' ? fyStart - 1 : 0; const m0 = now.getUTCMonth();
  const since = (m0 - base + 12) % 12; const qStartM = m0 - (since % 3);
  const d = new Date(Date.UTC(now.getUTCFullYear(), qStartM + 3 * offset, 1)); return { y: d.getUTCFullYear(), m: d.getUTCMonth() };
}
const monthName = (y: number, m: number): string => `${MONTHS[m]!.slice(0, 3)} ${y}`;
function quarterRange(now: Date, kind: 'calendar' | 'fiscal', fyStart: number, offset: number): TimeRange {
  const { y, m } = quarterStart(now, kind, fyStart, offset); const from = ymd(y, m, 1); const to = ymd(y, m + 3, 0);
  const extra = kind === 'fiscal' ? ` (fiscal year starts month ${fyStart})` : '';
  return { from, to, kind: `${kind}_quarter`, label: `${kind} quarter ${monthName(y, m)} - ${monthName(new Date(Date.UTC(y, m + 2, 1)).getUTCFullYear(), (m + 2) % 12)}${extra}` };
}
const monthRange = (now: Date, offset: number): TimeRange => { const d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + offset, 1)); const y = d.getUTCFullYear(), m = d.getUTCMonth(); return { from: ymd(y, m, 1), to: ymd(y, m + 1, 0), kind: 'calendar_month', label: `month ${monthName(y, m)}` }; };
function yearRange(now: Date, kind: 'calendar' | 'fiscal', fyStart: number, offset: number): TimeRange {
  const startM = kind === 'fiscal' ? fyStart - 1 : 0; let y = now.getUTCFullYear(); if (now.getUTCMonth() < startM) y -= 1; y += offset;
  return { from: ymd(y, startM, 1), to: ymd(y + 1, startM, 0), kind: `${kind}_year`, label: `${kind} year starting ${monthName(y, startM)}` };
}
function weekRange(now: Date, offset: number): TimeRange { const dow = (now.getUTCDay() + 6) % 7; const mon = addDaysIso(isoDate(now), -dow + 7 * offset); return { from: mon, to: addDaysIso(mon, 6), kind: 'calendar_week', label: `week of ${mon} (Mon-Sun)` }; }

/** 0.2.12: the calendar day `n` units before `day`: the same day of the month, or the last day of a month that has no such day */
export function unitsBefore(day: string, unit: 'week' | 'month' | 'quarter' | 'year', n: number): string {
  const [y, m, d] = day.split('-').map(Number) as [number, number, number];
  if (unit === 'week') { const back = addDaysIsoSafe(day, -7 * n); return back < EARLIEST ? EARLIEST : back; }
  const months = y * 12 + (m - 1) - n * (unit === 'month' ? 1 : unit === 'quarter' ? 3 : 12); const year = Math.floor(months / 12); const month = months - year * 12;
  if (year < 100) return EARLIEST;
  return ymd(year, month, Math.min(d, Number(ymd(year, month + 1, 0).slice(8))));
}
const EARLIEST = '0100-01-01';
const addDaysIsoSafe = (day: string, n: number): string => (Math.abs(n) > 700_000 ? EARLIEST : addDaysIso(day, n));

/** 0.2.12: the period's kind as words for a person (the kind itself stays in `interpretedTime`) */
export const periodWords = (kind: string): string => (kind.startsWith('rolling_') ? 'today included' : kind === 'previous_days' ? 'today not included' : kind.endsWith('_ytd') ? `${kind.slice(0, -4)} year to date` : kind.replace(/_/g, ' '));

/** a count no calendar holds, or none at all, is not a period; "last day" / "past day" with no number has no one meaning (yesterday, today, the last 24 hours) and is left for the resolver to refuse */
function readable(rel: RegExpExecArray): boolean {
  const [, , dir, count, , unit] = rel; if (dir === 'this' || dir === 'current') return true;
  if (count !== undefined) { const n = NUM_WORDS[count] ?? Number(count); return n >= 1 && n <= 100_000; }
  return !(unit === 'day' && (dir === 'last' || dir === 'past'));
}

/** Find a time phrase in the (preprocessed, lower-cased) question. Returns the range and the exact text matched so the caller can consume it. */
export function parseTime(q: string, cfg: TimeCfg | undefined, now: Date): TimeMatch | undefined {
  const fyStart = cfg?.fiscalYearStartMonth ?? 1; const today = isoDate(now);
  const qual = (a?: string, b?: string): 'calendar' | 'fiscal' => ((a ?? b) === 'fiscal' ? 'fiscal' : (a ?? b) === 'calendar' ? 'calendar' : cfg?.defaultQuarter ?? 'calendar');
  let m: RegExpExecArray | null;

  // explicit ISO dates
  if ((m = /\bbetween\s+(\d{4}-\d{2}-\d{2})\s+and\s+(\d{4}-\d{2}-\d{2})\b/.exec(q))) return { matched: m[0], range: { from: m[1]!, to: m[2]!, kind: 'date_range', label: `${m[1]} to ${m[2]} (inclusive)` } };
  if ((m = /\bsince\s+(\d{4}-\d{2}-\d{2})\b/.exec(q))) return { matched: m[0], range: { from: m[1]!, to: today, kind: 'date_range', label: `${m[1]} to ${today}` } };
  if ((m = /\b(?:on\s+)?(\d{4}-\d{2}-\d{2})\b/.exec(q))) return { matched: m[0], range: { from: m[1]!, to: m[1]!, kind: 'date_range', label: m[1]! } };

  // quarter labels: "q3 2026", "2026 q3", "fiscal q3", "q3"
  if ((m = /\b(?:(fiscal|calendar)\s+)?(?:(\d{4})\s*[- ]?\s*q([1-4])|q([1-4])(?:\s*(?:of\s+)?(\d{4}))?)\b/.exec(q))) {
    const kind = qual(m[1]); const qn = Number(m[3] ?? m[4]); let year = m[2] ?? m[5] ? Number(m[2] ?? m[5]) : undefined;
    const base = kind === 'fiscal' ? fyStart - 1 : 0; const startOf = (y: number): { y: number; m: number } => { const d = new Date(Date.UTC(y, base + (qn - 1) * 3, 1)); return { y: d.getUTCFullYear(), m: d.getUTCMonth() }; };
    if (year === undefined) { year = now.getUTCFullYear(); if (new Date(Date.UTC(startOf(year).y, startOf(year).m, 1)) > now) year -= 1; }
    const s = startOf(year); return { matched: m[0], range: { from: ymd(s.y, s.m, 1), to: ymd(s.y, s.m + 3, 0), kind: `${kind}_quarter`, label: `${kind} Q${qn} ${year}${kind === 'fiscal' ? ` (fiscal year starts month ${fyStart}; year = start year)` : ''}` } };
  }
  if (/\b(?:year to date|ytd)\b/.test(q)) { const k = qual(/\bfiscal\b/.test(q) ? 'fiscal' : undefined); const y = yearRange(now, k, fyStart, 0); const mm = /\b(?:year to date|ytd)\b/.exec(q)![0]; return { matched: mm, range: { ...y, to: today, kind: `${k}_ytd`, label: `${k} year to date (${y.from} to ${today})` } }; }

  // relative: last/previous/this + [fiscal|calendar] + unit, optionally with a count
  const rel = /\b(?:(fiscal|calendar)\s+)?(last|past|previous|prior|this|current)\s+(?:(\d+|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve)\s+)?(?:(fiscal|calendar)\s+)?(quarter|month|year|week|day)s?\b/.exec(q);
  if (rel && readable(rel)) {
    const dir = rel[2]!; const n = rel[3] ? (NUM_WORDS[rel[3]] ?? Number(rel[3])) : 1; const unit = rel[5]!; const k = qual(rel[1], rel[4]); const cur = dir === 'this' || dir === 'current';
    const off = cur ? 0 : -1; let range: TimeRange | undefined;
    // 0.2.12: "last / past N weeks | months | quarters | years", with a number: from the same calendar day N units ago up to and including today. Without a number, with
    // "previous" / "prior", or with "fiscal" / "calendar": whole periods before the current one, as before
    if ((dir === 'last' || dir === 'past') && rel[3] && unit !== 'day' && !rel[1] && !rel[4]) {
      const from = unitsBefore(today, unit as 'week' | 'month' | 'quarter' | 'year', n);
      return { matched: rel[0], range: { from, to: today, kind: `rolling_${unit}s`, label: `last ${n} ${unit}${n === 1 ? '' : 's'} (${from} to ${today}, today included)` } };
    }
    if (unit === 'quarter') range = n === 1 || cur ? quarterRange(now, k, fyStart, off) : (() => { const a = quarterRange(now, k, fyStart, -n); const b = quarterRange(now, k, fyStart, -1); return { from: a.from, to: b.to, kind: `${k}_quarters`, label: `last ${n} ${k} quarters (${a.from} to ${b.to})` }; })();
    else if (unit === 'month') range = n === 1 || cur ? monthRange(now, off) : (() => { const a = monthRange(now, -n); const b = monthRange(now, -1); return { from: a.from, to: b.to, kind: 'calendar_months', label: `last ${n} months (${a.from} to ${b.to})` }; })();
    else if (unit === 'year') range = n === 1 || cur ? yearRange(now, k, fyStart, off) : (() => { const a = yearRange(now, k, fyStart, -n); const b = yearRange(now, k, fyStart, -1); return { from: a.from, to: b.to, kind: `${k}_years`, label: `last ${n} ${k} years (${a.from} to ${b.to})` }; })();
    else if (unit === 'week') range = n === 1 || cur ? weekRange(now, off) : (() => { const a = weekRange(now, -n); const b = weekRange(now, -1); return { from: a.from, to: b.to, kind: 'calendar_weeks', label: `last ${n} weeks (${a.from} to ${b.to})` }; })();
    else if (cur) range = { from: today, to: today, kind: 'day', label: today };
    // "previous day / week": whole ones before the current one
    else if (dir === 'previous' || dir === 'prior') { const from = addDaysIso(today, -n); const to = addDaysIso(today, -1); range = n === 1 ? { from, to, kind: 'day', label: from } : { from, to, kind: 'previous_days', label: `previous ${n} days (${from} to ${to}, today not included)` }; }
    // "last / past N days": the N calendar days that end today
    else { const from = addDaysIso(today, 1 - n); range = { from, to: today, kind: 'rolling_days', label: `last ${n} day${n === 1 ? '' : 's'} (${from} to ${today}, today included)` }; }
    return { matched: rel[0], range };
  }
  if ((m = /\byesterday\b/.exec(q))) { const y = addDaysIso(today, -1); return { matched: m[0], range: { from: y, to: y, kind: 'day', label: y } }; }
  if ((m = /\btoday\b/.exec(q))) return { matched: m[0], range: { from: today, to: today, kind: 'day', label: today } };

  // "in march 2026", "in march"
  if ((m = new RegExp(`\\b(?:in|during|for|of)\\s+${MONTH_RE}(?:\\s+(\\d{4})(?![\\p{L}\\p{N}]))?`, 'u').exec(q))) {
    const mi = MONTHS.findIndex((x) => x.startsWith(m![1]!.slice(0, 3))); let y = m[2] ? Number(m[2]) : now.getUTCFullYear(); if (!m[2] && new Date(Date.UTC(y, mi, 1)) > now) y -= 1;
    return { matched: m[0], range: { from: ymd(y, mi, 1), to: ymd(y, mi + 1, 0), kind: 'calendar_month', label: `month ${monthName(y, mi)}` } };
  }
  if ((m = /\b(?:in|during|for)\s+((?:19|20)\d{2})\b/.exec(q))) { const y = Number(m[1]); return { matched: m[0], range: { from: ymd(y, 0, 1), to: ymd(y, 12, 0), kind: 'calendar_year', label: `calendar year ${y}` } }; }
  return undefined;
}
// ───────────── time zones (0.2.3) ─────────────
/** is this a zone name `Intl` knows? */
export function isZone(z: string): boolean { try { new Intl.DateTimeFormat('en-US', { timeZone: z }); return true; } catch { return false; } }
/** the zone when none is configured: the TZ environment variable, else the system's */
export function defaultZone(env: Record<string, string | undefined> = process.env): string { const tz = env['TZ']; return tz && isZone(tz) ? tz : Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'; }
export const isUtc = (z: string): boolean => /^(etc\/)?(utc|uct|gmt|universal|zulu)$/i.test(z);
const formats = new Map<string, Intl.DateTimeFormat>();
/** the wall clock of `zone` at the instant `at`, as a Date whose UTC fields read like that clock */
export function wallClock(at: Date, zone: string): Date {
  if (isUtc(zone)) return at;
  let f = formats.get(zone); if (!f) formats.set(zone, (f = new Intl.DateTimeFormat('en-US', { timeZone: zone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' })));
  const p = Object.fromEntries(f.formatToParts(at).map((x) => [x.type, x.value])) as Record<string, string>;
  return new Date(Date.UTC(Number(p['year']), Number(p['month']) - 1, Number(p['day']), Number(p['hour']), Number(p['minute']), Number(p['second'])));
}
/** the day of a stored value as a date column reads it: a column of epoch milliseconds holds numbers, every other date column holds text (or a Date). undefined = not readable */
export function storedDay(v: unknown, zone: string, epoch: boolean): string | undefined {
  if (!epoch) return typeof v === 'number' ? undefined : localDay(v, zone);
  return typeof v === 'number' || typeof v === 'bigint' || (typeof v === 'string' && /^-?\d+$/.test(v)) ? localDay(Number(v), zone) : undefined;
}
/** the calendar day in `zone` of a stored value: a plain date is that day; a date-time is an instant (no zone written = UTC); a number is epoch milliseconds */
export function localDay(v: unknown, zone: string): string | undefined {
  if (v === null || v === undefined || v === '') return undefined;
  if (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v)) return isDay(v) ? v : undefined;
  const ms = typeof v === 'number' ? v : v instanceof Date ? v.getTime() : instantOf(String(v));
  return Math.abs(ms) <= 8.64e15 ? isoDate(wallClock(new Date(ms), zone)) : undefined;   // (NaN and out-of-range numbers are not days)
}
/** a stored date-time as an instant: `T` or a space, no zone written = UTC, an offset as "+05:30", "+0530" or "+05" (0.2.4: "+05", "+00" and " UTC" were not read, and the row was left out) */
function instantOf(v: string): number {
  const iso = /^(\d{4}-\d{2}-\d{2})[T ](\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?)\s*(?:z|utc|gmt|([+-]\d{2})(?::?(\d{2}))?)?$/i.exec(v.trim());
  // 0.2.5: nothing else is guessed at (0.2.4 let the platform's date parser have a go, so "12/05/2026" was a day in one zone and left out in UTC)
  return iso && isDay(iso[1]) ? Date.parse(`${iso[1]}T${iso[2]}${iso[3] ? `${iso[3]}:${iso[4] ?? '00'}` : 'Z'}`) : NaN;
}
/** a calendar day written YYYY-MM-DD that exists ("2026-02-30" does not) */
export function isDay(v: unknown): v is string { if (typeof v !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(v)) return false; const t = Date.parse(`${v}T00:00:00Z`); return !Number.isNaN(t) && isoDate(new Date(t)) === v; }

/** half-open upper bound (next day) for a compare on a timestamp column */
export const exclusiveEnd = (r: TimeRange): string => addDaysIso(r.to, 1);
