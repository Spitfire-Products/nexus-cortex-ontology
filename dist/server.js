#!/usr/bin/env node
import {
  createOntologyMCP
} from "./chunk-GA4UFP2D.js";
import "./chunk-XA44AU2W.js";
import "./chunk-OWI2CHDH.js";
import "./chunk-ZPJQUTUH.js";

// src/server.ts
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
var server = createOntologyMCP();
await server.connect(new StdioServerTransport());
for (const sig of ["SIGINT", "SIGTERM"]) process.on(sig, () => {
  void server.close().finally(() => process.exit(0));
});
//# sourceMappingURL=server.js.map
