#!/usr/bin/env node
import {
  createOntologyMCP
} from "./chunk-4RRENXXM.js";
import "./chunk-GWHHWSB3.js";
import "./chunk-OKMJVVAA.js";
import "./chunk-HCA7JAO4.js";
import "./chunk-EBQKDMAM.js";

// src/server.ts
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
var server = createOntologyMCP();
await server.connect(new StdioServerTransport());
for (const sig of ["SIGINT", "SIGTERM"]) process.on(sig, () => {
  void server.close().finally(() => process.exit(0));
});
//# sourceMappingURL=server.js.map
