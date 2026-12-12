#!/usr/bin/env node
import {
  createOntologyMCP
} from "./chunk-K4T66RUX.js";
import "./chunk-ZIQ6IFUW.js";
import "./chunk-A4ZJBUXB.js";
import "./chunk-3RUPL27Y.js";

// src/server.ts
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
var server = createOntologyMCP();
await server.connect(new StdioServerTransport());
for (const sig of ["SIGINT", "SIGTERM"]) process.on(sig, () => {
  void server.close().finally(() => process.exit(0));
});
//# sourceMappingURL=server.js.map
