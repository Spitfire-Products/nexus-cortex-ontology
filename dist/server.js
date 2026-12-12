#!/usr/bin/env node
import {
  createOntologyMCP
} from "./chunk-DW3EULVT.js";
import "./chunk-Y4NOKLTM.js";
import "./chunk-6MO6D5RI.js";
import "./chunk-VDGI7ZEI.js";

// src/server.ts
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
var server = createOntologyMCP();
await server.connect(new StdioServerTransport());
for (const sig of ["SIGINT", "SIGTERM"]) process.on(sig, () => {
  void server.close().finally(() => process.exit(0));
});
//# sourceMappingURL=server.js.map
