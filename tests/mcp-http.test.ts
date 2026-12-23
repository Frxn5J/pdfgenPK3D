import { describe, test, expect, beforeAll, afterAll, beforeEach } from "bun:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { app } from "../src/app";
import { db, initDb } from "../src/db/schema";
import { resetMcpRateLimit } from "../src/mcp/http";

const TOKEN = "token-de-prueba-largo-y-aleatorio-123456";
const saved = process.env.MCP_TOKEN;

beforeAll(() => { initDb(); });
afterAll(() => { if (saved === undefined) delete process.env.MCP_TOKEN; else process.env.MCP_TOKEN = saved; });
beforeEach(() => { process.env.MCP_TOKEN = TOKEN; resetMcpRateLimit(); });

const rpc = (body: unknown, headers: Record<string, string> = {}, method = "POST", ip = "10.0.0.1") =>
  app.request("/mcp", {
    method,
    headers: { "content-type": "application/json", accept: "application/json, text/event-stream", "x-forwarded-for": ip, ...headers },
    body: method === "POST" ? JSON.stringify(body) : undefined,
  });
const auth = { authorization: `Bearer ${TOKEN}` };
const listTools = { jsonrpc: "2.0", id: 1, method: "tools/list", params: {} };

describe("POST /mcp: acceso", () => {
  test("sin MCP_TOKEN el endpoint no existe", async () => {
    delete process.env.MCP_TOKEN;
    expect((await rpc(listTools, auth)).status).toBe(404);
  });

  test("un token demasiado corto no habilita el endpoint", async () => {
    process.env.MCP_TOKEN = "corto";
    expect((await rpc(listTools, { authorization: "Bearer corto" })).status).toBe(404);
  });

  test("rechaza peticiones sin token o con token incorrecto", async () => {
    const none = await rpc(listTools);
    expect(none.status).toBe(401);
    expect(none.headers.get("www-authenticate")).toContain("Bearer");
    expect((await rpc(listTools, { authorization: "Bearer otro-token-distinto-pero-largo-123" })).status).toBe(401);
    expect((await rpc(listTools, { authorization: TOKEN })).status).toBe(401); // sin la palabra Bearer
  });

  test("tras 10 intentos fallidos bloquea esa IP, incluso con el token bueno, pero no a las demás", async () => {
    for (let i = 0; i < 10; i++) expect((await rpc(listTools, { authorization: "Bearer mal-mal-mal-mal-mal-mal-mal" }, "POST", "10.9.9.9")).status).toBe(401);
    expect((await rpc(listTools, auth, "POST", "10.9.9.9")).status).toBe(429);
    expect((await rpc(listTools, auth, "POST", "10.8.8.8")).status).toBe(200);
  });

  test("rechaza peticiones desde un navegador (header Origin) aunque traigan el token", async () => {
    expect((await rpc(listTools, { ...auth, origin: "https://sitio-malicioso.example" })).status).toBe(403);
  });

  test("solo acepta POST", async () => {
    const res = await rpc(null, auth, "GET");
    expect(res.status).toBe(405);
    expect(res.headers.get("allow")).toBe("POST");
  });

  test("no consume la sesión ni el logger de otras rutas: /healthz sigue libre", async () => {
    expect((await app.request("/healthz")).status).toBe(200);
  });
});

describe("POST /mcp: protocolo", () => {
  test("tools/list devuelve las herramientas del sistema", async () => {
    const res = await rpc(listTools, auth);
    expect(res.status).toBe(200);
    const body = await res.json() as any;
    const names: string[] = body.result.tools.map((t: any) => t.name);
    expect(names.length).toBeGreaterThanOrEqual(44);
    for (const n of ["create_quote", "plan_order", "get_production_board", "search_and_import_makerworld"]) expect(names).toContain(n);
  });

  test("tools/call ejecuta una herramienta contra la base real", async () => {
    const res = await rpc({ jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "list_printers", arguments: {} } }, auth);
    const body = await res.json() as any;
    expect(body.result.isError).toBeFalsy();
    const data = JSON.parse(body.result.content[0].text);
    const rows = db.query<{ n: number }, []>(`SELECT COUNT(*) AS n FROM printers`).get()!.n;
    expect(data.printers).toHaveLength(rows);
  });

  test("un JSON inválido da error de protocolo, no un 500", async () => {
    const res = await app.request("/mcp", { method: "POST", headers: { ...auth, "content-type": "application/json", accept: "application/json, text/event-stream" }, body: "{no es json" });
    expect(res.status).toBeLessThan(500);
    expect(res.status).toBeGreaterThanOrEqual(400);
  });
});

describe("cliente MCP real por HTTP", () => {
  test("se conecta como Claude Code: initialize, listar y llamar herramientas", async () => {
    const server = Bun.serve({ port: 0, fetch: app.fetch });
    try {
      const client = new Client({ name: "prueba-http", version: "1.0.0" });
      const transport = new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${server.port}/mcp`), { requestInit: { headers: auth } });
      await client.connect(transport);
      expect(client.getInstructions()).toContain("PIXKEY3D");
      expect((await client.listTools()).tools.length).toBeGreaterThanOrEqual(44);
      const res = (await client.callTool({ name: "get_shipping_and_tax_rules", arguments: {} })) as any;
      expect(JSON.parse(res.content[0].text).iva_rate).toBe(0.16);
      const bad = (await client.callTool({ name: "get_quote", arguments: { quote_id: 987654 } })) as any;
      expect(bad.isError).toBe(true);
      await client.close();

      const intruder = new Client({ name: "intruso", version: "1.0.0" });
      await expect(intruder.connect(new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${server.port}/mcp`), { requestInit: { headers: { authorization: "Bearer incorrecto-incorrecto-incorrecto" } } }))).rejects.toThrow();
    } finally {
      server.stop(true);
    }
  });
});
