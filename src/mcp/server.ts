import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { registerBusinessTools } from "./tools/business";
import { registerProductionTools } from "./tools/production";
import { liveMakerWorld, registerMakerWorldTools, type MakerWorldDeps } from "./tools/makerworld";
import { registerQuoteTools } from "./tools/quotes";

const INSTRUCTIONS = `
Servidor MCP de PIXKEY3D (cotizaciones y cronograma de impresoras 3D). Opera directamente sobre la base de datos del sistema.

Flujo normal de un pedido:
1. list_products → create_quote (con dry_run=true para revisar el total antes de guardar).
2. Estados: no_despachado → despachado (cotización enviada) → produccion (anticipo recibido; register_payment con set_status=produccion) → finalizado.
3. Un pedido en «produccion» se planea con plan_order: elige impresoras y di cuántas piezas caben por placa. El sistema reparte las piezas, arma las tandas y las acomoda en el horario de trabajo.
4. En el taller: start_batch cuando una placa empieza, finish_batch con las piezas buenas al terminar (la merma se reprograma sola y descuenta filamento).
5. Para entender el estado de todo, empieza por get_production_board.

Catálogo: para llenarlo desde MakerWorld usa search_and_import_makerworld (busca y agrega), import_makerworld_product (un link) o import_makerworld_collection. Cada producto nuevo usa la tabla de precios general; revisa los avisos (warnings) del resultado y corrige con update_product.

Las horas se muestran en la zona del taller; al escribirlas usa "2026-12-23 09:00" (hora del taller) o ISO con zona.
`.trim();

/** Quien lo use debe haber llamado antes a initDb() (el servidor web y el stdio ya lo hacen). */
export function buildServer(options: { makerworld?: MakerWorldDeps } = {}) {
  const server = new McpServer({ name: "pixkey3d", version: "1.0.0" }, { instructions: INSTRUCTIONS });
  registerQuoteTools(server);
  registerProductionTools(server);
  registerBusinessTools(server);
  registerMakerWorldTools(server, options.makerworld ?? liveMakerWorld);
  return server;
}
