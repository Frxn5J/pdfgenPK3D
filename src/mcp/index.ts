// Servidor MCP por stdio. Arranque: `bun run src/mcp/index.ts` (ver .mcp.json).
// stdout es el canal del protocolo: todo lo demás debe ir a stderr.
import "./env";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { initDb } from "../db/schema";
import { buildServer } from "./server";

initDb();
const server = buildServer();
await server.connect(new StdioServerTransport());
console.error(`[pixkey3d-mcp] listo · base de datos: ${process.env.CATALOG_DB_PATH || "data/catalog.sqlite"}`);
