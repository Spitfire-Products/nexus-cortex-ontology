#!/usr/bin/env node
import {
  createOntologyMCP
} from "./chunk-P2CGCPPP.js";
import "./chunk-HAG3L5RH.js";
import "./chunk-CWTRKMYI.js";
import "./chunk-BP33D4KJ.js";
import "./chunk-PHNSI3PQ.js";

// src/server.ts
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
var server = createOntologyMCP();
await server.connect(new StdioServerTransport());
for (const sig of ["SIGINT", "SIGTERM"]) process.on(sig, () => {
  void server.close().finally(() => process.exit(0));
});
//# sourceMappingURL=server.js.map
