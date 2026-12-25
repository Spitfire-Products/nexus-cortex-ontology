#!/usr/bin/env node
import {
  createOntologyMCP
} from "./chunk-6VIJ2G54.js";
import "./chunk-4YJMGK3W.js";
import "./chunk-S6FU2JAN.js";
import "./chunk-43KD6K6H.js";
import "./chunk-ERQINWPP.js";

// src/server.ts
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
var server = createOntologyMCP();
await server.connect(new StdioServerTransport());
for (const sig of ["SIGINT", "SIGTERM"]) process.on(sig, () => {
  void server.close().finally(() => process.exit(0));
});
//# sourceMappingURL=server.js.map
