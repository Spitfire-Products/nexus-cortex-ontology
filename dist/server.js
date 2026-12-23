#!/usr/bin/env node
import {
  createOntologyMCP
} from "./chunk-MYQCR546.js";
import "./chunk-MGB55LPU.js";
import "./chunk-QAAGMDYH.js";
import "./chunk-GXNOZWET.js";
import "./chunk-JC6H4H2O.js";

// src/server.ts
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
var server = createOntologyMCP();
await server.connect(new StdioServerTransport());
for (const sig of ["SIGINT", "SIGTERM"]) process.on(sig, () => {
  void server.close().finally(() => process.exit(0));
});
//# sourceMappingURL=server.js.map
