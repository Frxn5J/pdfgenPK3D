// Rastreo de guías Estafeta. Todo lo que toca la red está en fetchEstafetaTracking;
// el resto son funciones puras para poder probarlas sin conexión.

export const CHECKPOINTS = ["Guía generada", "Recolectado", "En tránsito", "En reparto", "Entregado"] as const;
/** Porcentaje del trayecto al llegar a cada punto. */
export const CHECKPOINT_PCT = [10, 30, 55, 80, 100] as const;

export const ESTAFETA_TRACK_PAGE = "https://www.estafeta.com/rastrear-envio";
const ESTAFETA_SEARCH = "https://cs.estafeta.com/es/Tracking/searchByGet";
const ESTAFETA_HISTORY = "https://cs.estafeta.com/es/Tracking/GetTrackingItemHistory";

/** Guía de 10 caracteres o código de rastreo de 22, sin espacios ni guiones. */
export const normalizeGuide = (value: string): string => value.replace(/[\s-]/g, "").toUpperCase();
export const isValidGuide = (value: string): boolean => /^[A-Z0-9]{10}$/.test(value) || /^[A-Z0-9]{22}$/.test(value);

/** "8018171234" -> "8018 1712 34" para mostrarla. */
export const formatGuide = (value: string): string => value.replace(/(.{4})(?=.)/g, "$1 ").trim();

const plain = (text: string) => text.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();

export interface StageGuess { stage: number | null; exception: boolean }

/** Convierte el texto de un evento de Estafeta en uno de los 5 puntos del trayecto. */
export const stageFromText = (text: string): StageGuess => {
  const t = plain(text);
  const exception = /intento de entrega|no se pudo entregar|no entregado|direccion (incorrecta|incompleta)|domicilio (cerrado|no localizado)|rechaz|siniestro|devolucion|retenid|incidencia|excepcion|visita improductiva/.test(t);
  if (exception) return { stage: 3, exception: true };
  if (/entregado|entrega exitosa|entrega realizada|recibido por|entrega en sucursal/.test(t)) return { stage: 4, exception: false };
  if (/en ruta|reparto|en camino|salida a entrega|ruta de entrega|proceso de entrega|saldra a entrega/.test(t)) return { stage: 3, exception: false };
  if (/transito|centro de distribucion|centro de operaciones|llegada|salida de|clasificacion|sucursal destino|arribo|traslado|transferencia|en proceso/.test(t)) return { stage: 2, exception: false };
  if (/recolect|recibido en|recepcion|en poder de estafeta|ingreso a estafeta|documentacion recibida|envio recibido/.test(t)) return { stage: 1, exception: false };
  if (/guia generada|generacion de guia|envio registrado|pendiente de recolec/.test(t)) return { stage: 0, exception: false };
  return { stage: null, exception: false };
};

export interface TrackEvent { at: number | null; atText: string; label: string; stage: number | null; exception: boolean }

// ── Lectura del HTML de Estafeta ─────────────────────────────────────────────

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", aacute: "á", eacute: "é", iacute: "í", oacute: "ó", uacute: "ú", ntilde: "ñ", Aacute: "Á", Eacute: "É", Iacute: "Í", Oacute: "Ó", Uacute: "Ú", Ntilde: "Ñ", uuml: "ü" };
const decode = (s: string) => s
  .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
  .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16)))
  .replace(/&([a-zA-Z]+);/g, (m, name) => ENTITIES[name] ?? m);

/** Texto visible por líneas: sin scripts, estilos ni etiquetas. */
export const htmlToLines = (html: string): string[] =>
  decode(
    html
      .replace(/<(script|style)[\s\S]*?<\/\1>/gi, " ")
      .replace(/<!--[\s\S]*?-->/g, " ")
      .replace(/<\/(div|p|li|tr|h\d|section|article|ul|ol|table)>|<br\s*\/?>/gi, "\n")
      .replace(/<[^>]+>/g, " "),
  )
    .split("\n")
    .map((l) => l.replace(/\s+/g, " ").trim())
    .filter(Boolean);

const MONTHS: Record<string, number> = { enero: 1, febrero: 2, marzo: 3, abril: 4, mayo: 5, junio: 6, julio: 7, agosto: 8, septiembre: 9, setiembre: 9, octubre: 10, noviembre: 11, diciembre: 12, ene: 1, feb: 2, mar: 3, abr: 4, may: 5, jun: 6, jul: 7, ago: 8, sep: 9, oct: 10, nov: 11, dic: 12 };

/** Busca fecha y hora en un texto y devuelve el instante UTC (ms). `offsetMinutes` es el huso local (−360 en México). */
export const parseEventDate = (text: string, offsetMinutes: number): number | null => {
  const t = plain(text);
  let y = 0, m = 0, d = 0;
  let match = t.match(/(\d{1,2})[\/-](\d{1,2})[\/-](\d{4})/);
  if (match) { d = +match[1]!; m = +match[2]!; y = +match[3]!; }
  else if ((match = t.match(/(\d{4})-(\d{2})-(\d{2})/))) { y = +match[1]!; m = +match[2]!; d = +match[3]!; }
  else if ((match = t.match(/(\d{1,2}) de ([a-z]+)(?: de)? (\d{4})/))) { d = +match[1]!; m = MONTHS[match[2]!] || 0; y = +match[3]!; }
  if (!y || !m || !d || m > 12 || d > 31) return null;
  const time = t.match(/(\d{1,2}):(\d{2})/);
  const hh = time ? +time[1]! : 12;
  const mm = time ? +time[2]! : 0;
  return Date.UTC(y, m - 1, d, hh, mm) - offsetMinutes * 60_000;
};

export interface ParsedTracking { notFound: boolean; events: TrackEvent[]; preview: string; waybill: string | null }

/** Lee la página de resultado y el detalle de historial de Estafeta. */
export const parseEstafeta = (pageHtml: string, historyHtml: string, offsetMinutes: number): ParsedTracking => {
  const notFound = /TimeLineErrorRow|styleNoInfo/.test(pageHtml) && !/timeline-entry/.test(historyHtml);
  const waybill = pageHtml.match(/data-shipment-index="([A-Za-z0-9]+)"/)?.[1] ?? null;
  const events: TrackEvent[] = [];
  const re = /class="[^"]*(?<![-\w])timeline-entry(?![-\w])[^"]*"/g;
  const starts: number[] = [];
  for (let m = re.exec(historyHtml); m; m = re.exec(historyHtml)) starts.push(m.index);
  starts.forEach((start, i) => {
    const lines = htmlToLines(historyHtml.slice(start, starts[i + 1] ?? historyHtml.length));
    const text = lines.join(" ");
    if (!text) return;
    const at = parseEventDate(text, offsetMinutes);
    const dateLine = lines.find((l) => /\d{1,2}[\/-]\d{1,2}[\/-]\d{4}|\d{4}-\d{2}-\d{2}|\d{1,2} de [A-Za-zñáéíóú]+/.test(l)) || "";
    const label = lines.filter((l) => l !== dateLine && !/^\d{1,2}:\d{2}(\s?(a\.?\s?m\.?|p\.?\s?m\.?))?$/i.test(l)).join(", ").slice(0, 240);
    if (!label) return;
    const guess = stageFromText(label);
    events.push({ at, atText: (dateLine || lines[0] || "").slice(0, 80), label, stage: guess.stage, exception: guess.exception });
  });
  const preview = (events.length ? historyHtml : pageHtml).length ? htmlToLines(events.length ? historyHtml : pageHtml).join(" | ").slice(0, 1500) : "";
  return { notFound, events, preview, waybill };
};

// ── Consulta a Estafeta (única parte con red) ────────────────────────────────

export type TrackResult =
  | { ok: true; notFound: boolean; events: TrackEvent[]; preview: string }
  | { ok: false; error: string };

type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

export async function fetchEstafetaTracking(
  guide: string,
  opts: { fetchImpl?: FetchLike; offsetMinutes?: number; timeoutMs?: number } = {},
): Promise<TrackResult> {
  const doFetch: FetchLike = opts.fetchImpl ?? ((url, init) => fetch(url, init));
  const offset = opts.offsetMinutes ?? -360;
  const timeout = opts.timeoutMs ?? 15_000;
  const headers: Record<string, string> = { "user-agent": "PIXKEY3D-rastreo/1.0", accept: "text/html" };

  const call = async (url: string, init: RequestInit) => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeout);
    try {
      return await doFetch(url, { ...init, signal: controller.signal });
    } finally {
      clearTimeout(timer);
    }
  };

  try {
    const first = await call(`${ESTAFETA_SEARCH}?wayBill=${encodeURIComponent(guide)}&wayBillType=0&isShipmentDetail=false`, { headers });
    if (!first.ok) return { ok: false, error: `Estafeta respondió ${first.status}` };
    const pageHtml = await first.text();
    const cookies = (first.headers.getSetCookie?.() ?? []).map((c) => c.split(";")[0]).join("; ");
    const waybill = pageHtml.match(/data-shipment-index="([A-Za-z0-9]+)"/)?.[1] ?? guide;

    const second = await call(ESTAFETA_HISTORY, {
      method: "POST",
      headers: { ...headers, "content-type": "application/x-www-form-urlencoded", "x-requested-with": "XMLHttpRequest", ...(cookies ? { cookie: cookies } : {}) },
      body: new URLSearchParams({ waybill }).toString(),
    });
    const historyHtml = second.ok ? await second.text() : "";
    const parsed = parseEstafeta(pageHtml, historyHtml, offset);
    if (!parsed.notFound && !parsed.events.length && !/HistoryNoInfo|no hay informaci/i.test(historyHtml) && !historyHtml.trim()) {
      return { ok: false, error: "No pudimos leer el historial de Estafeta" };
    }
    return { ok: true, notFound: parsed.notFound, events: parsed.events, preview: parsed.preview };
  } catch (error) {
    const message = error instanceof Error ? (error.name === "AbortError" ? "Estafeta tardó demasiado en responder" : error.message) : "Error desconocido";
    return { ok: false, error: message.slice(0, 200) };
  }
}

/** Punto del trayecto alcanzado: el mayor entre los eventos reconocidos (o 0 si hay guía). */
export const stageFromEvents = (events: Array<{ stage: number | null }>): number =>
  events.reduce((max, e) => (e.stage !== null && e.stage > max ? e.stage : max), 0);

/** Porcentaje del trayecto: el del punto alcanzado. */
export const trackPercent = (stage: number): number => CHECKPOINT_PCT[Math.max(0, Math.min(4, stage))]!;
