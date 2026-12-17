#!/usr/bin/env node
import {
  createOntologyMCP
} from "./chunk-IL6ZLFOD.js";
import "./chunk-U52VQ2XM.js";
import "./chunk-B5ITUNGE.js";
import "./chunk-A2JTL3QW.js";
import "./chunk-ZP75UYKB.js";

// src/server.ts
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
var server = createOntologyMCP();
await server.connect(new StdioServerTransport());
for (const sig of ["SIGINT", "SIGTERM"]) process.on(sig, () => {
  void server.close().finally(() => process.exit(0));
});
//# sourceMappingURL=server.js.map
