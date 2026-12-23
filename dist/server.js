#!/usr/bin/env node
import {
  createOntologyMCP
} from "./chunk-PZIIOBW2.js";
import "./chunk-3G5YCPJV.js";
import "./chunk-JZD57AFR.js";
import "./chunk-6VYYECCR.js";
import "./chunk-COX3TGDA.js";

// src/server.ts
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
var server = createOntologyMCP();
await server.connect(new StdioServerTransport());
for (const sig of ["SIGINT", "SIGTERM"]) process.on(sig, () => {
  void server.close().finally(() => process.exit(0));
});
//# sourceMappingURL=server.js.map
