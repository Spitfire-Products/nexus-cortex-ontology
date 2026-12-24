#!/usr/bin/env node
import {
  createOntologyMCP
} from "./chunk-TFBECIIC.js";
import "./chunk-YIO4XYXU.js";
import "./chunk-QVZDE4ZD.js";
import "./chunk-OMQO4LTM.js";
import "./chunk-FQTCR3RE.js";

// src/server.ts
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
var server = createOntologyMCP();
await server.connect(new StdioServerTransport());
for (const sig of ["SIGINT", "SIGTERM"]) process.on(sig, () => {
  void server.close().finally(() => process.exit(0));
});
//# sourceMappingURL=server.js.map
