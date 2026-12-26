#!/usr/bin/env node
import {
  createOntologyMCP
} from "./chunk-W2JIM2LO.js";
import "./chunk-YAIXCJL5.js";
import "./chunk-G26Z5T4M.js";
import "./chunk-N33X7GUT.js";
import "./chunk-DHRRFXQR.js";

// src/server.ts
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
var server = createOntologyMCP();
await server.connect(new StdioServerTransport());
for (const sig of ["SIGINT", "SIGTERM"]) process.on(sig, () => {
  void server.close().finally(() => process.exit(0));
});
//# sourceMappingURL=server.js.map
