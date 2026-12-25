#!/usr/bin/env node
import {
  createOntologyMCP
} from "./chunk-HRZNOLN5.js";
import "./chunk-X635EB4K.js";
import "./chunk-WCTPS4R2.js";
import "./chunk-7Q7AYLRO.js";
import "./chunk-HVTQI2O6.js";

// src/server.ts
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
var server = createOntologyMCP();
await server.connect(new StdioServerTransport());
for (const sig of ["SIGINT", "SIGTERM"]) process.on(sig, () => {
  void server.close().finally(() => process.exit(0));
});
//# sourceMappingURL=server.js.map
