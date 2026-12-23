// Debe importarse ANTES que cualquier módulo de base de datos: src/db/client.ts
// crea y resuelve `data/` contra process.cwd() al cargarse. Un cliente MCP puede
// arrancar este proceso desde cualquier carpeta, así que siempre nos paramos en la
// raíz del proyecto. Una ruta relativa en CATALOG_DB_PATH se resuelve contra la
// carpeta desde la que se lanzó, antes de movernos.
import { isAbsolute, join, resolve } from "node:path";

const dbPath = process.env.CATALOG_DB_PATH;
if (dbPath && dbPath !== ":memory:" && !isAbsolute(dbPath)) {
  process.env.CATALOG_DB_PATH = resolve(dbPath);
}
process.chdir(join(import.meta.dir, "..", ".."));

// stdout es el canal del protocolo MCP: un solo console.log suelto lo corrompe. El scraper
// de MakerWorld, el LLM y el rastreo escriben con console.log, así que todo va a stderr.
console.log = console.info = console.debug = (...args: unknown[]) => console.error(...args);
