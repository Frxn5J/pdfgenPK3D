// Avance de un pedido visto por el cliente. Función pura: recibe lo que hay en la
// base (cotización, producción, envío) y devuelve lo que se dibuja en el panel.
import {
  type WorkHours, formatClock, formatDayClock, localDateKey, weekdayName,
} from "./production-schedule";
import { CHECKPOINTS, CHECKPOINT_PCT, formatGuide, trackPercent } from "./tracking";

const MIN = 60_000;

export interface ProgressBatch {
  status: string;
  planned_start: string | null;
  planned_end: string | null;
  started_at: string | null;
  finished_at: string | null;
  est_minutes: number;
  planned_pieces: number;
  good_pieces: number | null;
}

export interface ProgressShipment {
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
}

export interface ProgressInput {
  quoteId: number;
  folio: string;
  items: Array<{ name: string; quantity: number }>;
  job: { target_pieces: number; good_pieces: number; created_at: string; status: string } | null;
  batches: ProgressBatch[];
  shipment: ProgressShipment | null;
  shipmentEvents: Array<{ at_ms: number | null; at_text: string; label: string; stage: number | null }>;
  hours: WorkHours;
  now: number;
}

export type SegmentState = "done" | "active" | "todo";
export interface Segment { title: string; sub: string; state: SegmentState; fill: number; shipped: boolean }
export interface Checkpoint { label: string; time: string; state: "done" | "current" | "todo" }
export interface HistoryRow { when: string; text: string }

export interface TrackView {
  guide: string;
  carrier: string;
  stageIdx: number;
  pct: number;
  checkpoints: Checkpoint[];
  nowText: string;
  exception: boolean;
  status: "pending" | "ok" | "empty" | "stale";
  lastOk: string;
  delivered: boolean;
}

export interface OrderView {
  id: number;
  folio: string;
  name: string;
  qty: number;
  stage: 0 | 1 | 2 | 3;
  stageLabel: string;
  shipped: boolean;
  delivered: boolean;
  pct: number;
  segments: Segment[];
  piecesDone: number;
  piecesTotal: number;
  etaLabel: string;
  etaValue: string;
  next: string;
  pack: Array<{ t: string; state: string }>;
  history: HistoryRow[];
  track: TrackView | null;
}

const ts = (value: string | null) => (value ? Date.parse(value) : NaN);
const clamp = (n: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, n));

const dayOnly = (ms: number, hours: WorkHours) => {
  const [, m, d] = localDateKey(ms, hours).split("-");
  return `${weekdayName(ms, hours)} ${d}/${m}`;
};

export const summarizeItems = (items: Array<{ name: string; quantity: number }>): string => {
  if (!items.length) return "Tu pedido";
  if (items.length === 1) return items[0]!.name;
  return `${items[0]!.name} y ${items.length - 1} más`;
};

export function buildOrderView(input: ProgressInput): OrderView {
  const { job, batches, shipment, hours, now } = input;
  const qty = input.items.reduce((s, i) => s + i.quantity, 0);
  const total = job?.target_pieces ?? qty;
  const done = job ? Math.min(job.good_pieces, total) : 0;

  const printing = batches.find((b) => b.status === "printing");
  const anyStarted = batches.some((b) => b.status === "printing" || b.status === "done");
  const open = batches.filter((b) => b.status === "planned" || b.status === "printing");
  const allProduced = !!job && (job.status === "done" || job.good_pieces >= job.target_pieces);

  const trackStage = shipment ? shipment.manual_stage ?? shipment.stage : 0;
  const shipped = !!shipment;
  const delivered = shipped && trackStage >= 4;
  const stage: 0 | 1 | 2 | 3 = shipped ? 3 : !job ? 0 : allProduced ? 3 : anyStarted ? 2 : 1;

  // Primer arranque real o planeado de la producción.
  const startMs = (() => {
    const real = batches.map((b) => ts(b.started_at)).filter(Number.isFinite) as number[];
    if (real.length) return Math.min(...real);
    const planned = batches.map((b) => ts(b.planned_start)).filter(Number.isFinite) as number[];
    return planned.length ? Math.min(...planned) : NaN;
  })();
  const endMs = (() => {
    const ends = open.map((b) => (b.status === "printing" ? ts(b.started_at) + b.est_minutes * MIN : ts(b.planned_end))).filter(Number.isFinite) as number[];
    return ends.length ? Math.max(...ends) : NaN;
  })();

  // Porcentaje: sale de las piezas terminadas, no de la etapa.
  let pct: number;
  if (shipped) pct = 100;
  else if (stage === 0) pct = 5;
  else if (stage === 1) {
    const created = ts(job!.created_at);
    const frac = Number.isFinite(startMs) && Number.isFinite(created) && startMs > created ? clamp((now - created) / (startMs - created), 0, 1) : 0;
    pct = 10 + Math.round(5 * frac);
  } else if (stage === 2) pct = Math.round(15 + 75 * (done / Math.max(1, total)));
  else pct = 92;

  const waitingFill = (() => {
    const created = job ? ts(job.created_at) : NaN;
    return Number.isFinite(startMs) && Number.isFinite(created) && startMs > created ? Math.round(clamp((now - created) / (startMs - created), 0.05, 0.95) * 100) : 50;
  })();

  const seg = (i: number): Segment => {
    const state: SegmentState = i < stage || (i === 3 && shipped) ? "done" : i === stage ? "active" : "todo";
    const fill = state === "done" ? 100 : state === "todo" ? 0 : i === 0 ? 50 : i === 1 ? waitingFill : i === 2 ? Math.round((100 * done) / Math.max(1, total)) : 50;
    const subs = [
      "Pago confirmado",
      stage >= 1 && Number.isFinite(startMs) ? `${startMs <= now ? "Empezó" : "Empieza"} ${formatDayClock(startMs, hours)}` : stage >= 1 ? "Programado" : "Se programa pronto",
      `${done} de ${total} piezas`,
      shipment ? `${delivered ? "Entregado" : "Enviado"} ${dayOnly(delivered && shipment.delivered_at ? Date.parse(shipment.delivered_at) : Date.parse(shipment.shipped_at), hours)} con ${shipment.carrier}` : "Revisión, empaque y guía",
    ];
    return { title: ["Pedido tomado", "Pedido programado", "En fabricación", "Finalización y envío"][i]!, sub: subs[i]!, state, fill, shipped: i === 3 && shipped };
  };
  const segments = [0, 1, 2, 3].map(seg);

  const stageLabel = delivered ? "Entregado" : shipped ? "Enviado" : ["Pedido tomado", "Pedido programado", "En fabricación", "Finalización y envío"][stage]!;

  // Dato de fecha principal.
  let etaLabel = "Entrega";
  let etaValue = "Se confirma al programarlo";
  if (delivered) { etaLabel = "Entregado"; etaValue = dayOnly(shipment!.delivered_at ? Date.parse(shipment!.delivered_at) : now, hours); }
  else if (shipped) { etaLabel = "Enviado"; etaValue = dayOnly(Date.parse(shipment!.shipped_at), hours); }
  else if (stage === 3) { etaLabel = "Estado"; etaValue = "Listo para enviar"; }
  else if (Number.isFinite(endMs)) { etaLabel = "Termina de fabricarse"; etaValue = dayOnly(endMs, hours); }

  // Siguiente paso.
  let next: string;
  if (delivered) next = "Nada pendiente";
  else if (shipped) next = shipment!.exception ? "Estafeta reintenta la entrega" : "Entrega con Estafeta";
  else if (stage === 3) next = "Revisión, empaque y guía de envío";
  else if (stage === 0) next = "Programarlo en producción";
  else if (stage === 1) next = Number.isFinite(startMs) ? `Empieza ${formatDayClock(startMs, hours)}` : "Empezar la producción";
  else if (printing && Number.isFinite(ts(printing.started_at))) next = `La tanda en curso termina hacia las ${formatClock(ts(printing.started_at) + printing.est_minutes * MIN, hours)}`;
  else {
    const nextBatch = open.map((b) => ts(b.planned_start)).filter(Number.isFinite).sort((a, b) => a - b)[0];
    next = nextBatch ? `La siguiente tanda empieza ${formatDayClock(nextBatch, hours)}` : "Terminar las piezas que faltan";
  }

  // Rastreo.
  let track: TrackView | null = null;
  if (shipment) {
    const events = input.shipmentEvents;
    const reachedTime = (i: number): string => {
      if (i === 0) return formatDayClock(Date.parse(shipment.shipped_at), hours);
      const e = events.find((x) => x.stage === i);
      if (e) return e.at_ms ? formatDayClock(e.at_ms, hours) : e.at_text || "Registrado";
      return i <= trackStage ? "Registrado" : "Pendiente";
    };
    const checkpoints: Checkpoint[] = CHECKPOINTS.map((label, i) => ({
      label, time: reachedTime(i), state: i < trackStage ? "done" : i === trackStage ? "current" : "todo",
    }));
    const hasChecked = !!shipment.last_checked_at;
    const status: TrackView["status"] = shipment.last_error ? "stale" : !hasChecked ? "pending" : !events.length && shipment.manual_stage === null ? "empty" : "ok";
    track = {
      guide: formatGuide(shipment.tracking_number),
      carrier: shipment.carrier,
      stageIdx: trackStage,
      pct: trackPercent(trackStage),
      checkpoints,
      nowText: shipment.status_text || (trackStage >= 4 ? "Entregado" : CHECKPOINTS[trackStage]!),
      exception: !!shipment.exception && trackStage < 4,
      status,
      lastOk: shipment.last_ok_at ? formatDayClock(Date.parse(shipment.last_ok_at), hours) : "",
      delivered,
    };
  }

  // Historial del más reciente al más antiguo.
  const hist: Array<{ at: number; text: string }> = [];
  if (job && Number.isFinite(ts(job.created_at))) hist.push({ at: ts(job.created_at), text: "Tu pedido entró al cronograma de producción" });
  for (const b of batches) {
    if (b.status === "done" && Number.isFinite(ts(b.finished_at))) hist.push({ at: ts(b.finished_at), text: `Terminó una tanda, ${b.good_pieces ?? b.planned_pieces} piezas más listas` });
    if (b.status === "printing" && Number.isFinite(ts(b.started_at))) hist.push({ at: ts(b.started_at), text: `Empezó una tanda de ${b.planned_pieces} piezas` });
  }
  if (shipment) {
    hist.push({ at: Date.parse(shipment.shipped_at), text: `Guía generada y paquete entregado a ${shipment.carrier}` });
    for (const e of input.shipmentEvents) if (e.at_ms) hist.push({ at: e.at_ms, text: e.label });
  }
  const history = hist.sort((a, b) => b.at - a.at).slice(0, 12).map((h) => ({ when: formatDayClock(h.at, hours), text: h.text }));

  return {
    id: input.quoteId, folio: input.folio, name: summarizeItems(input.items), qty,
    stage, stageLabel, shipped, delivered, pct, segments,
    piecesDone: done, piecesTotal: total, etaLabel, etaValue, next,
    pack: shipped ? [] : [
      { t: "Revisión de calidad", state: stage === 3 ? "En proceso" : "Pendiente" },
      { t: "Empaque", state: "Pendiente" },
      { t: "Guía de envío", state: "Pendiente" },
    ],
    history, track,
  };
}

export { CHECKPOINT_PCT };
