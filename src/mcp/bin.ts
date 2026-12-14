#!/usr/bin/env node
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { compose } from "../compose.js";
import { createMcpServer } from "./server.js";

// stdout carries the MCP messages, so progress lines go to stderr.
const reelsight = compose(process.env, (text) => process.stderr.write(text));
await createMcpServer(reelsight).connect(new StdioServerTransport());
