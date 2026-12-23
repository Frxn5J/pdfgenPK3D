import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { getConfig } from "../db/schema";
import { formatDayClock, fromLocal, loadWorkHours, type WorkHours } from "../lib/production-schedule";

export const workHours = (): WorkHours => loadWorkHours(getConfig());

const text = (value: unknown) => (typeof value === "string" ? value : JSON.stringify(value, null, 2));

/** Ids numéricos positivos: los modelos a veces mandan "12" como texto. */
export const id = (what: string) => z.coerce.number().int().positive().describe(what);

export interface ToolSpec<S extends z.ZodRawShape> {
  title: string;
  description: string;
  input?: S;
  /** Solo consulta: no cambia nada. */
  readOnly?: boolean;
  /** Sale a internet (MakerWorld, proveedor de IA). */
  openWorld?: boolean;
  /** Borra o descarta datos que no se pueden recuperar fácilmente. */
  destructive?: boolean;
}

/** Registra una herramienta; cualquier error del dominio vuelve como `isError` con su mensaje en español. */
export function defineTool<S extends z.ZodRawShape>(
  server: McpServer,
  name: string,
  spec: ToolSpec<S>,
  handler: (args: z.infer<z.ZodObject<S>>) => unknown | Promise<unknown>,
) {
  (server as any).registerTool(
    name,
    {
      title: spec.title,
      description: spec.description,
      inputSchema: spec.input ?? {},
      annotations: {
        readOnlyHint: spec.readOnly === true,
        destructiveHint: spec.readOnly ? false : spec.destructive === true,
        openWorldHint: spec.openWorld === true,
      },
    },
    async (args: z.infer<z.ZodObject<S>>) => {
      try {
        return { content: [{ type: "text" as const, text: text(await handler(args ?? ({} as any))) }] };
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        return { isError: true, content: [{ type: "text" as const, text: message }] };
      }
    },
  );
}

/**
 * Fecha/hora que escribe una persona o un modelo: ISO con zona ("2026-12-23T09:00:00-06:00"),
 * "YYYY-MM-DD HH:MM" en hora local del taller, o "now"/"ahora".
 */
export function parseWhen(value: string, hours: WorkHours = workHours()): number {
  const raw = value.trim();
  if (/^(now|ahora)$/i.test(raw)) return Date.now();
  const local = /^(\d{4}-\d{2}-\d{2})[ T](\d{1,2}):(\d{2})$/.exec(raw);
  if (local) return fromLocal(local[1]!, Number(local[2]) * 60 + Number(local[3]), hours);
  const ms = Date.parse(raw);
  if (!Number.isFinite(ms)) throw new Error(`Fecha no válida: «${value}». Usa "2026-12-23 09:00" (hora del taller) o ISO con zona.`);
  return ms;
}

export const when = (iso: string | null | undefined, hours: WorkHours) =>
  iso ? { at: iso, local: formatDayClock(Date.parse(iso), hours) } : null;

export const round = (value: number, digits = 2) => {
  const k = 10 ** digits;
  return Math.round(value * k) / k;
};
