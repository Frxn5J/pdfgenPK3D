// El MCP por HTTP: el mismo servidor de src/mcp/server.ts, atendido por la app web en POST /mcp.
// Así arranca junto con el contenedor, sin procesos extra ni `docker exec`, y comparte
// dominio, TLS y red interna (incluido FlareSolverr) con el resto del sistema.
//
// Es una puerta de escritura a toda la base (cotizaciones, pagos, producción, catálogo),
// así que va cerrada: sin MCP_TOKEN el endpoint ni existe (404), y con él exige
// `Authorization: Bearer <token>` en cada petición.
import { createHash, timingSafeEqual } from "node:crypto";
import type { Context } from "hono";
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import { buildServer } from "./server";

/** Un token más corto se puede adivinar; mejor no arrancar el endpoint que dejarlo débil. */
export const MIN_TOKEN_LENGTH = 24;
const MAX_BODY_BYTES = 1_000_000;

// Intentos fallidos por IP: 10 en 15 minutos y se bloquea esa IP un rato.
const WINDOW_MS = 15 * 60_000;
const MAX_FAILURES = 10;
const failures = new Map<string, number[]>();

const clientIp = (c: Context) => (c.req.header("x-forwarded-for") || "").split(",")[0]?.trim() || c.req.header("x-real-ip") || "unknown";

const recentFailures = (ip: string, now: number) => {
  const list = (failures.get(ip) ?? []).filter((t) => now - t < WINDOW_MS);
  if (list.length) failures.set(ip, list); else failures.delete(ip);
  return list;
};

const sha = (value: string) => createHash("sha256").update(value).digest();

/** Compara en tiempo constante (sobre hashes del mismo largo) para no filtrar el token por tiempos de respuesta. */
const tokenMatches = (given: string, expected: string) => timingSafeEqual(sha(given), sha(expected));

export const mcpEnabled = () => (process.env.MCP_TOKEN || "").trim().length >= MIN_TOKEN_LENGTH;

const json = (status: number, body: unknown, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", "cache-control": "no-store", ...headers } });

const rpcError = (status: number, message: string, headers?: Record<string, string>) =>
  json(status, { jsonrpc: "2.0", error: { code: -32000, message }, id: null }, headers);

export async function handleMcpHttp(c: Context): Promise<Response> {
  const token = (process.env.MCP_TOKEN || "").trim();
  if (token.length < MIN_TOKEN_LENGTH) return c.notFound(); // apagado: no se delata que existe

  const ip = clientIp(c);
  const now = Date.now();
  if (recentFailures(ip, now).length >= MAX_FAILURES) return rpcError(429, "Demasiados intentos. Espera unos minutos.", { "retry-after": "900" });

  const auth = c.req.header("authorization") || "";
  const bearer = /^Bearer\s+(.+)$/i.exec(auth)?.[1]?.trim() ?? "";
  if (!bearer || !tokenMatches(bearer, token)) {
    failures.set(ip, [...recentFailures(ip, now), now]);
    return rpcError(401, "No autorizado.", { "www-authenticate": 'Bearer realm="pixkey3d-mcp"' });
  }

  // Los clientes MCP no son navegadores y no mandan Origin: si viene, es una página web
  // intentando usar el token desde el navegador de alguien.
  if (c.req.header("origin")) return rpcError(403, "Origen no permitido.");
  if (c.req.method !== "POST") return rpcError(405, "Usa POST.", { allow: "POST" });
  if (Number(c.req.header("content-length") || 0) > MAX_BODY_BYTES) return rpcError(413, "Petición demasiado grande.");

  // Sin sesiones: cada petición es independiente (una sola instancia, nada que recordar entre llamadas).
  const server = buildServer();
  const transport = new WebStandardStreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
  try {
    await server.connect(transport);
    return await transport.handleRequest(c.req.raw);
  } catch (error) {
    console.error("[mcp-http] error:", error instanceof Error ? error.message : error);
    return rpcError(500, "Error interno del servidor MCP.");
  } finally {
    await server.close().catch(() => {});
  }
}

/** Solo para pruebas: olvida los intentos fallidos. */
export const resetMcpRateLimit = () => failures.clear();
