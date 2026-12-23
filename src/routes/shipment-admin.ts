// Envío de cada pedido en el admin: guardar la guía de Estafeta (generada con Envíos Perros),
// consultar su rastreo y, si Estafeta no responde, fijar el punto del trayecto a mano.
import type { Hono } from "hono";
import { getConfig } from "../db/config";
import { getQuote } from "../db/quotes";
import { effectiveStage, getShipmentByQuote, getShipmentEvents, refreshShipment, removeShipment, saveShipment, setManualStage } from "../db/shipments";
import { CHECKPOINTS, ESTAFETA_TRACK_PAGE, formatGuide } from "../lib/tracking";
import { formatDayClock, loadWorkHours } from "../lib/production-schedule";
import { requireRole } from "../lib/session";
import { escapeHtml, formString } from "../lib/html";

const esc = (v: unknown) => escapeHtml(String(v ?? ""));
const EDIT_ROLES = ["superusuario", "admin", "editor"] as const;

const safeBack = (value: unknown, fallback: string) => {
  const target = typeof value === "string" ? value : "";
  return target.startsWith("/admin/") && !target.startsWith("//") ? target : fallback;
};

const BOX = "margin-top:14px;padding:14px 16px;border:1px solid #d1d5db;border-radius:10px;background:#fff;color:#111827;font-size:13px";
const INPUT = "border:1px solid #cbd5e1;border-radius:8px;padding:8px 10px;font-size:14px;background:#fff;color:#111827";
const BTN = "border:0;border-radius:8px;padding:9px 14px;font-weight:700;font-size:13px;cursor:pointer;background:#0f766e;color:#fff";
const BTN_GHOST = "border:1px solid #94a3b8;border-radius:8px;padding:8px 12px;font-weight:600;font-size:13px;cursor:pointer;background:#fff;color:#111827";

/** Bloque "Envío con Estafeta" para el cuadro de un pedido. */
export function renderShipmentSection(quoteId: number, back: string): string {
  const shipment = getShipmentByQuote(quoteId);
  const hidden = `<input type="hidden" name="return_to" value="${esc(back)}">`;
  if (!shipment) {
    return `
    <section style="${BOX}" aria-label="Envío">
      <h3 style="margin:0 0 4px;font-size:14px;font-weight:800">Envío con Estafeta</h3>
      <p style="margin:0 0 10px;color:#475569">Cuando generes la guía en Envíos Perros, escríbela aquí. El cliente verá el rastreo en Mis pedidos.</p>
      <form action="/admin/production/${quoteId}/shipment" method="post" style="display:flex;flex-wrap:wrap;gap:8px;align-items:center">
        ${hidden}
        <input name="guide" required maxlength="40" placeholder="Número de guía (10 o 22 caracteres)" aria-label="Número de guía" style="${INPUT};flex:1 1 240px">
        <button type="submit" style="${BTN}">Guardar guía y marcar como enviado</button>
      </form>
    </section>`;
  }
  const hours = loadWorkHours(getConfig());
  const events = getShipmentEvents(shipment.id);
  const stage = effectiveStage(shipment);
  const checked = shipment.last_checked_at ? formatDayClock(Date.parse(shipment.last_checked_at), hours) : "nunca";
  const options = [`<option value="auto"${shipment.manual_stage === null ? " selected" : ""}>Automático (lo que diga Estafeta)</option>`]
    .concat(CHECKPOINTS.map((label, i) => `<option value="${i}"${shipment.manual_stage === i ? " selected" : ""}>${esc(label)}</option>`)).join("");
  return `
    <section style="${BOX}" aria-label="Envío">
      <h3 style="margin:0 0 6px;font-size:14px;font-weight:800">Envío con Estafeta</h3>
      <p style="margin:0">Guía <b>${esc(formatGuide(shipment.tracking_number))}</b> · enviado ${esc(formatDayClock(Date.parse(shipment.shipped_at), hours))}</p>
      <p style="margin:4px 0 0">Punto actual: <b>${esc(CHECKPOINTS[stage])}</b>${shipment.manual_stage !== null ? " (fijado a mano)" : ""}${shipment.status_text ? `. Último evento: ${esc(shipment.status_text)}` : ""}</p>
      <p style="margin:4px 0 0;color:#475569">Última consulta: ${esc(checked)} · ${events.length} evento${events.length === 1 ? "" : "s"} guardado${events.length === 1 ? "" : "s"}</p>
      ${shipment.last_error ? `<p style="margin:6px 0 0;color:#b91c1c;font-weight:700">Falló la última consulta: ${esc(shipment.last_error)}</p>` : ""}
      <div style="display:flex;flex-wrap:wrap;gap:8px;align-items:center;margin-top:10px">
        <form action="/admin/production/${quoteId}/shipment/refresh" method="post">${hidden}<button type="submit" style="${BTN}">Consultar ahora</button></form>
        <a href="${ESTAFETA_TRACK_PAGE}" target="_blank" rel="noopener noreferrer" style="${BTN_GHOST};text-decoration:none;display:inline-block">Abrir en Estafeta</a>
        <form action="/admin/production/${quoteId}/shipment/remove" method="post" onsubmit="return confirm('¿Quitar la guía? El cliente dejará de ver el rastreo.');">${hidden}<button type="submit" style="${BTN_GHOST};color:#b91c1c">Quitar guía</button></form>
      </div>
      <form action="/admin/production/${quoteId}/shipment/stage" method="post" style="display:flex;flex-wrap:wrap;gap:8px;align-items:center;margin-top:10px">
        ${hidden}
        <label for="stage-${quoteId}" style="font-weight:600">Fijar el punto a mano</label>
        <select id="stage-${quoteId}" name="stage" style="${INPUT}">${options}</select>
        <button type="submit" style="${BTN_GHOST}">Guardar</button>
      </form>
      ${shipment.last_raw ? `<details style="margin-top:10px"><summary style="cursor:pointer;font-weight:600">Qué respondió Estafeta</summary><p style="margin:6px 0 0;white-space:pre-wrap;word-break:break-word;color:#475569;font-size:12px">${esc(shipment.last_raw)}</p></details>` : ""}
    </section>`;
}

export const registerShipmentAdmin = (router: Hono) => {
  const guard = requireRole([...EDIT_ROLES]);
  const quoteIdOf = (c: any) => {
    const id = Number.parseInt(c.req.param("id"), 10);
    return Number.isInteger(id) && id > 0 && getQuote(id) ? id : null;
  };
  const fallback = (id: number) => `/admin/production?tab=cronograma#envio-${id}`;

  router.post("/production/:id/shipment", guard, async (c) => {
    const id = quoteIdOf(c);
    if (!id) return c.text("Pedido no encontrado.", 404);
    const body = await c.req.parseBody() as Record<string, unknown>;
    const result = saveShipment(id, formString(body.guide));
    if (!result.ok) return c.text(result.error, 400);
    // Primera consulta en cuanto se guarda la guía; si Estafeta tarda, no se espera.
    refreshShipment(result.shipment.id, { force: true }).catch((error) => console.error("[rastreo] consulta falló:", error));
    return c.redirect(safeBack(body.return_to, fallback(id)));
  });

  router.post("/production/:id/shipment/refresh", guard, async (c) => {
    const id = quoteIdOf(c);
    if (!id) return c.text("Pedido no encontrado.", 404);
    const body = await c.req.parseBody() as Record<string, unknown>;
    const shipment = getShipmentByQuote(id);
    if (shipment) await refreshShipment(shipment.id, { force: true });
    return c.redirect(safeBack(body.return_to, fallback(id)));
  });

  router.post("/production/:id/shipment/stage", guard, async (c) => {
    const id = quoteIdOf(c);
    if (!id) return c.text("Pedido no encontrado.", 404);
    const body = await c.req.parseBody() as Record<string, unknown>;
    const raw = formString(body.stage);
    const stage = Number.parseInt(raw, 10);
    if (raw === "auto") setManualStage(id, null);
    else if (Number.isInteger(stage) && stage >= 0 && stage <= 4) setManualStage(id, stage);
    return c.redirect(safeBack(body.return_to, fallback(id)));
  });

  router.post("/production/:id/shipment/remove", guard, async (c) => {
    const id = quoteIdOf(c);
    if (!id) return c.text("Pedido no encontrado.", 404);
    const body = await c.req.parseBody() as Record<string, unknown>;
    removeShipment(id);
    return c.redirect(safeBack(body.return_to, fallback(id)));
  });
};
