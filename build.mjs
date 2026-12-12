// SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Spitfire-Commercial
// Copyright (c) 2025-2026 Spitfire Products. See LICENSE and LICENSE-COMMERCIAL.md.
// Bundle @nexus-cortex/ontology. zod + the MCP SDK stay EXTERNAL (peers): the server that registers the tools must share one zod instance with them.
import * as esbuild from 'esbuild';
await esbuild.build({
  entryPoints: { index: 'src/index.ts', cli: 'src/cli.ts', server: 'src/server.ts' },
  outdir: 'dist', bundle: true, platform: 'node', format: 'esm', target: 'node20', splitting: true, sourcemap: true,
  external: ['zod', '@modelcontextprotocol/sdk', 'node:*'], logLevel: 'warning',
});
console.log('[build] @nexus-cortex/ontology → dist/');
