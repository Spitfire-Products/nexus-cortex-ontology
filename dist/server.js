#!/usr/bin/env node
import {
  createOntologyMCP
} from "./chunk-4NXIAVDW.js";
import "./chunk-WRSEVEIW.js";
import "./chunk-G4CBWKJA.js";
import "./chunk-HJIJCA43.js";

// src/server.ts
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
var server = createOntologyMCP();
await server.connect(new StdioServerTransport());
for (const sig of ["SIGINT", "SIGTERM"]) process.on(sig, () => {
  void server.close().finally(() => process.exit(0));
});
//# sourceMappingURL=server.js.map
