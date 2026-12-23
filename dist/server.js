#!/usr/bin/env node
import {
  createOntologyMCP
} from "./chunk-4GM3JGQF.js";
import "./chunk-KQBVN7XC.js";
import "./chunk-W6CF72CF.js";
import "./chunk-KCI225BR.js";
import "./chunk-C7D6N4R7.js";

// src/server.ts
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
var server = createOntologyMCP();
await server.connect(new StdioServerTransport());
for (const sig of ["SIGINT", "SIGTERM"]) process.on(sig, () => {
  void server.close().finally(() => process.exit(0));
});
//# sourceMappingURL=server.js.map
