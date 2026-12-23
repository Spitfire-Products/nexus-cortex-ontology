#!/usr/bin/env node
import {
  createOntologyMCP
} from "./chunk-YS5E2H6Z.js";
import "./chunk-A365UOKV.js";
import "./chunk-3I33BKIS.js";
import "./chunk-54WDB5FT.js";
import "./chunk-XCEDYUUU.js";

// src/server.ts
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
var server = createOntologyMCP();
await server.connect(new StdioServerTransport());
for (const sig of ["SIGINT", "SIGTERM"]) process.on(sig, () => {
  void server.close().finally(() => process.exit(0));
});
//# sourceMappingURL=server.js.map
