#!/usr/bin/env node
import {
  createOntologyMCP
} from "./chunk-CUX6ONUS.js";
import "./chunk-EB2WK7OX.js";
import "./chunk-6YTUHUKP.js";
import "./chunk-U2TFYMQR.js";

// src/server.ts
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
var server = createOntologyMCP();
await server.connect(new StdioServerTransport());
for (const sig of ["SIGINT", "SIGTERM"]) process.on(sig, () => {
  void server.close().finally(() => process.exit(0));
});
//# sourceMappingURL=server.js.map
