// SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Spitfire-Commercial
// Copyright (c) 2025-2026 Spitfire Products. See LICENSE and LICENSE-COMMERCIAL.md.
/** The package version, repeated here because the bundled CLI and MCP server cannot read package.json from where they run. The release script and tests/nextSteps.test.ts refuse a mismatch with package.json. */
export const VERSION = '0.2.10';
/** The package version in which the DRAFTING code (`connect` -> introspect) last changed. A draft written by this version or a later one is current; only an older one is re-drafted / flagged. 0.2.1 changed it (date typing from every row, two date columns, unmatched joins, yes/no columns), so older drafts are re-drafted or flagged. */
export const DRAFTER_VERSION = '0.2.1';
