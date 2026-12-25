#!/usr/bin/env node
import {
  createOntologyMCP
} from "./chunk-DXBAH42M.js";
import "./chunk-MNISHQGN.js";
import "./chunk-GSLWR4SS.js";
import "./chunk-7TO5OKDT.js";
import "./chunk-K4J2NN6B.js";

// src/server.ts
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
var server = createOntologyMCP();
await server.connect(new StdioServerTransport());
for (const sig of ["SIGINT", "SIGTERM"]) process.on(sig, () => {
  void server.close().finally(() => process.exit(0));
});
//# sourceMappingURL=server.js.map
