// SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Spitfire-Commercial
// Copyright (c) 2025-2026 Spitfire Products. See LICENSE and LICENSE-COMMERCIAL.md.
/** One DataSource made of several: a question can span databases (events + parts in one, material prices in another). Each table is owned by exactly one part; joins happen in code as always. */
import type { DataSource, FetchOptions, Row } from './types.js';
import { distinctOf } from './source.js';

export class MultiSource implements DataSource {
  readonly kind = 'multi'; private owner = new Map<string, DataSource>(); private loaded: Promise<void> | undefined;
  constructor(private readonly parts: DataSource[]) {}
  private load(): Promise<void> {
    this.loaded ??= (async () => {
      for (const [i, p] of this.parts.entries()) for (const t of await p.tables()) {
        const prev = this.owner.get(t); if (prev) throw new Error(`table "${t}" is provided by more than one source part (part ${this.parts.indexOf(prev)} and part ${i}); table names must be unique across a multi source`);
        this.owner.set(t, p);
      }
    })(); return this.loaded;
  }
  async tables(): Promise<string[]> { await this.load(); return [...this.owner.keys()]; }
  private async of(table: string): Promise<DataSource> { await this.load(); const p = this.owner.get(table); if (!p) throw new Error(`no such table: ${table}`); return p; }
  async count(table: string): Promise<number | undefined> { return (await this.of(table)).count?.(table); }
  async columns(table: string): Promise<string[]> { return (await this.of(table)).columns(table); }
  async fetch(table: string, opts?: FetchOptions): Promise<Row[]> { return (await this.of(table)).fetch(table, opts); }
  async distinct(table: string, column: string, limit: number): Promise<unknown[]> { return distinctOf(await this.of(table), table, column, limit); }
  async columnType(table: string, column: string): Promise<string | undefined> { return (await this.of(table)).columnType?.(table, column); }
}
