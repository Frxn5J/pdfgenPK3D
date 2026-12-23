// Analítica propia, sin cookies ni servicios externos. Aquí viven solo funciones puras
// (clasificar visitantes, fuentes de tráfico, limpiar datos del navegador).
import { createHash } from "node:crypto";

export const ANALYTICS_RETENTION_DAYS = 400;

/** Eventos que el navegador puede reportar. Todo lo demás se descarta. */
export const CLIENT_EVENTS = [
  "wa_click", "wa_open", "add_to_cart", "quote_modal", "engage", "search", "filter", "feat_click",
] as const;
export type ClientEvent = typeof CLIENT_EVENTS[number];
export const isClientEvent = (name: string): name is ClientEvent => (CLIENT_EVENTS as readonly string[]).includes(name);

/** Rutas públicas que cuentan como visita. */
export const TRACKED_PATHS = ["/", "/catalogo", "/aviso-privacidad", "/terminos", "/imprimir"] as const;
export const normalizePath = (path: string): string | null => {
  const clean = (path.split("?")[0] || "/").replace(/\/+$/, "") || "/";
  return (TRACKED_PATHS as readonly string[]).includes(clean) ? clean : null;
};

const BOT_RE = /bot|crawl|spider|slurp|facebookexternalhit|whatsapp|telegram|preview|fetch|curl|wget|python|axios|node-fetch|go-http|java\/|headless|lighthouse|pingdom|uptime|monitor|scrapy|httpclient|okhttp\/|postman|insomnia|google-inspectiontool|bingpreview|embedly|skypeuripreview|discord|slack|quora|pinterest|vkshare|mediapartners|adsbot|chrome-lighthouse/i;

/** true si el User-Agent es de un robot, un previsualizador de enlaces o está vacío. */
export const isBot = (ua: string | undefined | null): boolean => {
  const value = (ua || "").trim();
  if (value.length < 12) return true;
  return BOT_RE.test(value);
};

export type DeviceKind = "movil" | "tablet" | "escritorio";

export const deviceOf = (ua: string | undefined | null): DeviceKind => {
  const value = ua || "";
  if (/ipad|tablet|playbook|silk|(android(?!.*mobile))/i.test(value)) return "tablet";
  if (/mobi|iphone|ipod|android|windows phone|blackberry|opera mini/i.test(value)) return "movil";
  return "escritorio";
};

export const browserOf = (ua: string | undefined | null): string => {
  const value = ua || "";
  if (/FBAN|FBAV|FB_IAB/i.test(value)) return "Facebook";
  if (/Instagram/i.test(value)) return "Instagram";
  if (/TikTok|musical_ly|BytedanceWebview/i.test(value)) return "TikTok";
  if (/EdgA?\/|Edg\//i.test(value)) return "Edge";
  if (/OPR\/|Opera/i.test(value)) return "Opera";
  if (/SamsungBrowser/i.test(value)) return "Samsung";
  if (/Firefox|FxiOS/i.test(value)) return "Firefox";
  if (/CriOS|Chrome\//i.test(value)) return "Chrome";
  if (/Safari\//i.test(value)) return "Safari";
  return "Otro";
};

export interface SourceInfo { source: string; refHost: string; medium: string }

const SEARCH_HOSTS: Record<string, string> = {
  google: "Google", bing: "Bing", duckduckgo: "DuckDuckGo", yahoo: "Yahoo", ecosia: "Ecosia", brave: "Brave",
};
const SOCIAL_HOSTS: Record<string, string> = {
  facebook: "Facebook", fb: "Facebook", instagram: "Instagram", tiktok: "TikTok", youtube: "YouTube", youtu: "YouTube",
  twitter: "X", x: "X", t: "Telegram", pinterest: "Pinterest", linkedin: "LinkedIn", reddit: "Reddit", whatsapp: "WhatsApp",
  wa: "WhatsApp", threads: "Threads", l: "Facebook", lm: "Facebook", m: "Facebook",
};

// Acortadores y dominios de una letra que no se pueden detectar por nombre.
const SHORT_HOSTS: Record<string, string> = {
  "t.co": "X", "t.me": "Telegram", "wa.me": "WhatsApp", "fb.me": "Facebook", "youtu.be": "YouTube", "lnkd.in": "LinkedIn",
  "l.instagram.com": "Instagram", "lm.facebook.com": "Facebook", "l.facebook.com": "Facebook", "m.facebook.com": "Facebook",
};

const cleanHost = (value: string): string => {
  try {
    return new URL(value).hostname.toLowerCase().replace(/^www\./, "");
  } catch {
    return "";
  }
};

/** Decide de dónde llegó la persona: UTM primero, después el referer. */
export const classifySource = (referer: string | undefined | null, siteHost: string, utm: { source?: string; medium?: string } = {}): SourceInfo => {
  const utmSource = (utm.source || "").trim().toLowerCase().slice(0, 40);
  const utmMedium = (utm.medium || "").trim().toLowerCase().slice(0, 40);
  const refHost = cleanHost(referer || "");
  const own = siteHost.toLowerCase().replace(/^www\./, "").split(":")[0] || "";

  if (utmSource) {
    const pretty = SOCIAL_HOSTS[utmSource] || SEARCH_HOSTS[utmSource] || utmSource;
    const medium = utmMedium || (SOCIAL_HOSTS[utmSource] ? "social" : SEARCH_HOSTS[utmSource] ? "organico" : "campaña");
    return { source: pretty, refHost, medium };
  }
  if (!refHost) return { source: "Directo", refHost: "", medium: "directo" };
  if (own && (refHost === own || refHost.endsWith(`.${own}`))) return { source: "Interno", refHost, medium: "interno" };

  if (SHORT_HOSTS[refHost]) return { source: SHORT_HOSTS[refHost]!, refHost, medium: "social" };
  // Se revisan todas las partes menos la terminal, así google.com.mx también cuenta como Google.
  const labels = refHost.split(".").slice(0, -1);
  const search = labels.find((l) => SEARCH_HOSTS[l]);
  if (search) return { source: SEARCH_HOSTS[search]!, refHost, medium: "organico" };
  const social = labels.find((l) => l.length > 2 && SOCIAL_HOSTS[l]);
  if (social) return { source: SOCIAL_HOSTS[social]!, refHost, medium: "social" };
  return { source: refHost, refHost, medium: "referido" };
};

/**
 * Identificador anónimo que cambia cada día: sin cookie, sin guardar la IP.
 * Sirve para contar visitantes únicos del mismo día, no para seguir a alguien entre días.
 */
export const visitorId = (salt: string, dayKey: string, ip: string, ua: string): string =>
  createHash("sha256").update(`${salt}|${dayKey}|${ip}|${ua}`).digest("hex").slice(0, 16);

/** Limpia un texto que viene del navegador: sin saltos, sin control, con tope de largo. */
export const cleanText = (value: unknown, max = 80): string =>
  String(value ?? "").replace(/[\u0000-\u001f\u007f<>]/g, " ").replace(/\s+/g, " ").trim().slice(0, max);

/** Acepta solo claves simples y valores cortos; descarta lo demás. */
export const sanitizeProps = (input: unknown): Record<string, string | number> => {
  const out: Record<string, string | number> = {};
  if (!input || typeof input !== "object" || Array.isArray(input)) return out;
  let count = 0;
  for (const [key, raw] of Object.entries(input as Record<string, unknown>)) {
    if (count >= 8) break;
    if (!/^[a-z_]{1,24}$/i.test(key)) continue;
    if (typeof raw === "number" && Number.isFinite(raw)) {
      out[key] = Math.round(Math.max(-1e9, Math.min(1e9, raw)) * 100) / 100;
      count++;
    } else if (typeof raw === "string") {
      out[key] = cleanText(raw, 80);
      count++;
    }
  }
  return out;
};

/** Pasa "/catalogo?x=1" o una URL completa a la ruta limpia que se guarda. */
export const pathFromUrl = (value: string): string | null => {
  try {
    const parsed = value.startsWith("/") ? new URL(value, "http://x") : new URL(value);
    return normalizePath(parsed.pathname);
  } catch {
    return null;
  }
};

export const pct = (part: number, total: number): number => (total > 0 ? Math.round((part / total) * 1000) / 10 : 0);

// ── Rangos de fechas del tablero ─────────────────────────────────────────────

export interface DateRange {
  key: string;
  label: string;
  from: string;
  to: string;
  prevFrom: string;
  prevTo: string;
  days: number;
}

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const dayNumber = (dateKey: string) => {
  const [y, m, d] = dateKey.split("-").map(Number);
  return Math.floor(Date.UTC(y!, (m || 1) - 1, d || 1) / 86_400_000);
};
export const daysBetween = (from: string, to: string) => dayNumber(to) - dayNumber(from);

/** Convierte lo que llega en la URL en un rango válido (máximo 400 días). */
export const resolveRange = (
  query: { range?: string; from?: string; to?: string },
  today: string,
): DateRange => {
  let key = query.range || "7";
  let from = today;
  let to = today;
  if (key === "custom" && DATE_RE.test(query.from || "") && DATE_RE.test(query.to || "")) {
    from = query.from!;
    to = query.to!;
    if (from > to) [from, to] = [to, from];
    if (to > today) to = today;
    if (from > to) from = to;
  } else if (key === "today") {
    from = today;
  } else if (key === "yesterday") {
    from = to = addDaysKey(today, -1);
  } else {
    if (!["7", "30", "90"].includes(key)) key = "7";
    from = addDaysKey(today, -(Number(key) - 1));
  }
  if (daysBetween(from, to) > ANALYTICS_RETENTION_DAYS - 1) from = addDaysKey(to, -(ANALYTICS_RETENTION_DAYS - 1));
  const days = daysBetween(from, to) + 1;
  const prevTo = addDaysKey(from, -1);
  const prevFrom = addDaysKey(prevTo, -(days - 1));
  const labels: Record<string, string> = { today: "Hoy", yesterday: "Ayer", "7": "Últimos 7 días", "30": "Últimos 30 días", "90": "Últimos 90 días" };
  return { key, label: labels[key] || `${from} a ${to}`, from, to, prevFrom, prevTo, days };
};

const addDaysKey = (dateKey: string, delta: number) => {
  const [y, m, d] = dateKey.split("-").map(Number);
  return new Date(Date.UTC(y!, (m || 1) - 1, (d || 1) + delta)).toISOString().slice(0, 10);
};
export { addDaysKey };
