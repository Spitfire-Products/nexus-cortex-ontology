#!/usr/bin/env node
import {
  createOntologyMCP
} from "./chunk-UXAVZKWY.js";
import "./chunk-PHEKQU46.js";
import "./chunk-LSM5PALU.js";
import "./chunk-66G2JAY2.js";
import "./chunk-HEEZMH6T.js";

// src/server.ts
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
var server = createOntologyMCP();
await server.connect(new StdioServerTransport());
for (const sig of ["SIGINT", "SIGTERM"]) process.on(sig, () => {
  void server.close().finally(() => process.exit(0));
});
//# sourceMappingURL=server.js.map
