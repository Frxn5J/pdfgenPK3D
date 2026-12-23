import { db } from "./client";
import { getConfig } from "./config";
import { loadWorkHours } from "../lib/production-schedule";
import { fetchEstafetaTracking, isValidGuide, normalizeGuide, stageFromEvents, type TrackResult } from "../lib/tracking";

export interface Shipment {
  id: number;
  quote_id: number;
  carrier: string;
  tracking_number: string;
  shipped_at: string;
  stage: number;
  manual_stage: number | null;
  status_text: string | null;
  exception: number;
  delivered_at: string | null;
  last_checked_at: string | null;
  last_ok_at: string | null;
  last_error: string | null;
  last_raw: string | null;
  created_at: string;
}

export interface ShipmentEvent { id: number; shipment_id: number; at_ms: number | null; at_text: string; label: string; stage: number | null }

const MIN = 60_000;
/** Cada guía se consulta como máximo una vez cada 10 minutos. */
export const MIN_CHECK_INTERVAL_MIN = 10;
/** Dejamos de consultar una guía 45 días después del envío. */
const MAX_TRACK_DAYS = 45;

export const getShipmentByQuote = (quoteId: number) =>
  db.query<Shipment, [number]>(`SELECT * FROM shipments WHERE quote_id = ?`).get(quoteId) || null;
export const getShipment = (id: number) =>
  db.query<Shipment, [number]>(`SELECT * FROM shipments WHERE id = ?`).get(id) || null;

/** Eventos del más reciente al más antiguo. */
export const getShipmentEvents = (shipmentId: number) =>
  db.query<ShipmentEvent, [number]>(`SELECT * FROM shipment_events WHERE shipment_id = ? ORDER BY COALESCE(at_ms, 0) DESC, id DESC`).all(shipmentId);

export type SaveShipmentResult = { ok: true; shipment: Shipment } | { ok: false; error: string };

/** Guarda o corrige la guía de un pedido. Si cambia el número, se borra el historial anterior. */
export function saveShipment(quoteId: number, guideInput: string, nowMs = Date.now()): SaveShipmentResult {
  const guide = normalizeGuide(guideInput);
  if (!isValidGuide(guide)) return { ok: false, error: "La guía debe tener 10 o 22 letras y números." };
  const existing = getShipmentByQuote(quoteId);
  if (existing) {
    if (existing.tracking_number !== guide) {
      db.run(`DELETE FROM shipment_events WHERE shipment_id = ?`, [existing.id]);
      db.run(
        `UPDATE shipments SET tracking_number = ?, stage = 0, manual_stage = NULL, status_text = NULL, exception = 0, delivered_at = NULL,
           last_checked_at = NULL, last_ok_at = NULL, last_error = NULL, last_raw = NULL WHERE id = ?`,
        [guide, existing.id],
      );
    }
    return { ok: true, shipment: getShipment(existing.id)! };
  }
  db.run(`INSERT INTO shipments (quote_id, tracking_number, shipped_at) VALUES (?, ?, ?)`, [quoteId, guide, new Date(nowMs).toISOString()]);
  return { ok: true, shipment: getShipmentByQuote(quoteId)! };
}

export const removeShipment = (quoteId: number) => db.run(`DELETE FROM shipments WHERE quote_id = ?`, [quoteId]);

/** El administrador fija el punto del trayecto a mano (0 a 4), o null para volver al automático. */
export function setManualStage(quoteId: number, stage: number | null, nowMs = Date.now()) {
  const shipment = getShipmentByQuote(quoteId);
  if (!shipment) return;
  const manual = stage === null ? null : Math.max(0, Math.min(4, Math.round(stage)));
  db.run(`UPDATE shipments SET manual_stage = ? WHERE id = ?`, [manual, shipment.id]);
  syncStage(shipment.id, nowMs);
}

/** Punto del trayecto que se muestra: el manual manda sobre el automático. */
export const effectiveStage = (s: Pick<Shipment, "stage" | "manual_stage">) => s.manual_stage ?? s.stage;

function syncStage(shipmentId: number, nowMs: number) {
  const shipment = getShipment(shipmentId);
  if (!shipment) return;
  const stage = effectiveStage(shipment);
  const deliveredAt = stage >= 4 ? shipment.delivered_at ?? new Date(nowMs).toISOString() : null;
  db.run(`UPDATE shipments SET delivered_at = ? WHERE id = ?`, [deliveredAt, shipmentId]);
}

type Fetcher = (guide: string, offsetMinutes: number) => Promise<TrackResult>;

/** Consulta Estafeta y guarda lo nuevo. Devuelve si realmente se hizo la consulta. */
export async function refreshShipment(
  shipmentId: number,
  opts: { force?: boolean; now?: number; fetcher?: Fetcher } = {},
): Promise<{ checked: boolean; ok: boolean }> {
  const now = opts.now ?? Date.now();
  const shipment = getShipment(shipmentId);
  if (!shipment) return { checked: false, ok: false };
  const last = shipment.last_checked_at ? Date.parse(shipment.last_checked_at) : 0;
  if (!opts.force && now - last < MIN_CHECK_INTERVAL_MIN * MIN) return { checked: false, ok: true };

  const offset = loadWorkHours(getConfig()).offsetMinutes;
  const fetcher: Fetcher = opts.fetcher ?? ((guide, off) => fetchEstafetaTracking(guide, { offsetMinutes: off }));
  // Se marca la consulta antes de salir a la red: dos peticiones a la vez no repiten la llamada.
  db.run(`UPDATE shipments SET last_checked_at = ? WHERE id = ?`, [new Date(now).toISOString(), shipmentId]);
  const result = await fetcher(shipment.tracking_number, offset);

  if (!result.ok) {
    db.run(`UPDATE shipments SET last_error = ? WHERE id = ?`, [result.error, shipmentId]);
    return { checked: true, ok: false };
  }

  const insert = db.prepare(`INSERT OR IGNORE INTO shipment_events (shipment_id, at_ms, at_text, label, stage) VALUES (?, ?, ?, ?, ?)`);
  db.transaction(() => {
    for (const e of result.events) insert.run(shipmentId, e.at, e.atText, e.label, e.stage);
  })();
  const stored = getShipmentEvents(shipmentId);
  const stage = stageFromEvents(stored);
  const latest = stored[0];
  const exception = result.events.length ? Number(result.events.some((e, i) => i === 0 && e.exception)) : 0;
  db.run(
    `UPDATE shipments SET stage = ?, status_text = ?, exception = ?, last_ok_at = ?, last_error = NULL, last_raw = ? WHERE id = ?`,
    [stage, latest?.label ?? null, exception, new Date(now).toISOString(), result.preview.slice(0, 1500), shipmentId],
  );
  syncStage(shipmentId, now);
  return { checked: true, ok: true };
}

/** Guías en camino que toca revisar: sin entregar, enviadas hace menos de 45 días. */
export const getShipmentsToCheck = (now = Date.now()) =>
  db.query<Shipment, [string]>(`SELECT * FROM shipments WHERE delivered_at IS NULL AND shipped_at >= ? ORDER BY id ASC`)
    .all(new Date(now - MAX_TRACK_DAYS * 86_400_000).toISOString());

/** Revisa todas las guías pendientes, una a una para no saturar a Estafeta. */
export async function refreshDueShipments(opts: { now?: number; fetcher?: Fetcher } = {}) {
  const now = opts.now ?? Date.now();
  let checked = 0;
  for (const shipment of getShipmentsToCheck(now)) {
    const r = await refreshShipment(shipment.id, { now, fetcher: opts.fetcher });
    if (r.checked) checked++;
  }
  return checked;
}

let timer: ReturnType<typeof setInterval> | null = null;
/** Arranca la revisión periódica (cada 15 minutos). Se llama una vez desde index.ts. */
export function startShipmentTracking(everyMs = 15 * MIN) {
  if (timer) return;
  timer = setInterval(() => {
    refreshDueShipments().catch((error) => console.error("[rastreo] revisión periódica falló:", error));
  }, everyMs);
  (timer as { unref?: () => void }).unref?.();
}
