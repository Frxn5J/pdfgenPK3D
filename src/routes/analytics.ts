import type { Context, Hono } from "hono";
import { getCookie } from "hono/cookie";
import { getConfig, updateConfig } from "../db/config";
import {
  analyticsEnabled, clearAnalytics, getAnalyticsReport, getAnalyticsSalt, localDayHour, purgeOldAnalytics, recordEvent,
  type AnalyticsReport, type CountRow,
} from "../db/analytics";
import {
  browserOf, classifySource, cleanText, deviceOf, isBot, isClientEvent, normalizePath, pathFromUrl, resolveRange, sanitizeProps,
  visitorId, pct, TRACKED_PATHS,
} from "../lib/analytics";
import { formatDayClock, loadWorkHours, localDateKey } from "../lib/production-schedule";
import { type SessionData, requireRole } from "../lib/session";
import { escapeHtml } from "../lib/html";

// ── Recolección (parte pública) ──────────────────────────────────────────────

const clientIp = (c: Context): string =>
  (c.req.header("x-forwarded-for") || "").split(",")[0]?.trim() || c.req.header("x-real-ip") || "unknown";

/** Quien pide no ser medido (DNT / GPC), un robot o el propio administrador no cuenta. */
const shouldSkip = (c: Context): boolean => {
  if (c.req.header("dnt") === "1" || c.req.header("sec-gpc") === "1") return true;
  if (getCookie(c, "admin_session")) return true;
  return isBot(c.req.header("user-agent"));
};

interface Identity { visitor: string; device: string; browser: string; ts: number }

const identify = (c: Context, config: Record<string, string>): Identity => {
  const ua = c.req.header("user-agent") || "";
  const hours = loadWorkHours(config);
  const ts = Date.now();
  const day = localDayHour(ts, hours).day;
  return {
    visitor: visitorId(getAnalyticsSalt(config), day, clientIp(c), ua),
    device: deviceOf(ua),
    browser: browserOf(ua),
    ts,
  };
};

/** Cuenta una visita a las páginas públicas. Nunca rompe la respuesta de la página. */
export const trackPageview = async (c: Context, next: () => Promise<void>) => {
  await next();
  try {
    if (c.req.method !== "GET" || c.res.status !== 200) return;
    if (!(c.res.headers.get("content-type") || "").includes("text/html")) return;
    const path = normalizePath(c.req.path);
    if (!path) return;
    const config = getConfig();
    if (!analyticsEnabled(config) || shouldSkip(c)) return;
    const who = identify(c, config);
    const query = c.req.query();
    const host = (c.req.header("host") || new URL(c.req.url).host).toLowerCase();
    const source = classifySource(c.req.header("referer"), host, { source: query.utm_source, medium: query.utm_medium });
    recordEvent({
      ts: who.ts, type: "pageview", name: "pageview", path, visitor: who.visitor, device: who.device, browser: who.browser,
      source: source.source, refHost: source.refHost,
      utmSource: cleanText(query.utm_source, 40).toLowerCase(), utmMedium: cleanText(query.utm_medium, 40).toLowerCase(),
      utmCampaign: cleanText(query.utm_campaign, 60).toLowerCase(),
    }, loadWorkHours(config));
    purgeOldAnalytics(localDateKey(who.ts, loadWorkHours(config)));
  } catch (error) {
    console.error("[analytics] pageview", error);
  }
};

/** Evento que ocurre en el servidor (por ejemplo, una cotización guardada). */
export const trackServerEvent = (c: Context, name: string, props: Record<string, string | number> = {}, path = "/catalogo") => {
  try {
    const config = getConfig();
    if (!analyticsEnabled(config) || shouldSkip(c)) return;
    const who = identify(c, config);
    recordEvent({
      ts: who.ts, type: "event", name, path, visitor: who.visitor, device: who.device, browser: who.browser,
      source: "", refHost: "", props: sanitizeProps(props),
    }, loadWorkHours(config));
  } catch (error) {
    console.error("[analytics] server event", error);
  }
};

const beaconHits = new Map<string, { count: number; reset: number }>();
const beaconLimited = (ip: string): boolean => {
  const now = Date.now();
  if (beaconHits.size > 5000) {
    for (const [key, hit] of beaconHits) if (hit.reset <= now) beaconHits.delete(key);
  }
  const hit = beaconHits.get(ip);
  if (!hit || hit.reset <= now) {
    beaconHits.set(ip, { count: 1, reset: now + 60_000 });
    return false;
  }
  hit.count += 1;
  return hit.count > 120;
};

/** Registra el receptor de eventos del navegador y el contador de visitas en el router público. */
export const registerAnalyticsCollector = (router: Hono) => {
  router.use("*", trackPageview);

  router.post("/api/e", async (c) => {
    try {
      if (shouldSkip(c) || beaconLimited(clientIp(c))) return c.body(null, 204);
      const raw = await c.req.text();
      if (raw.length > 2000) return c.body(null, 204);
      const body = JSON.parse(raw) as Record<string, unknown>;
      const name = String(body.n ?? "");
      if (!isClientEvent(name)) return c.body(null, 204);
      const path = pathFromUrl(String(body.p ?? ""));
      if (!path) return c.body(null, 204);
      const config = getConfig();
      if (!analyticsEnabled(config)) return c.body(null, 204);
      const props = sanitizeProps(body.d);
      if (name === "engage") {
        const secs = Math.min(3600, Math.max(0, Number(props.secs) || 0));
        if (secs < 1) return c.body(null, 204);
        props.secs = Math.round(secs);
        props.scroll = Math.min(100, Math.max(0, Math.round(Number(props.scroll) || 0)));
      }
      const who = identify(c, config);
      recordEvent({
        ts: who.ts, type: "event", name, path, visitor: who.visitor, device: who.device, browser: who.browser,
        source: "", refHost: "", props,
      }, loadWorkHours(config));
    } catch {
      // Un evento mal formado se ignora: nunca debe molestar a quien navega.
    }
    return c.body(null, 204);
  });
};

/** Script que se inserta en las páginas públicas. Va dentro de una plantilla HTML. */
export const TRACKING_SCRIPT = `
<script>
(function () {
  if (navigator.doNotTrack === '1' || navigator.globalPrivacyControl) return;
  var path = location.pathname;
  var send = function (n, d) {
    try {
      var body = JSON.stringify({ n: n, p: path, d: d || {} });
      if (navigator.sendBeacon) navigator.sendBeacon('/api/e', new Blob([body], { type: 'text/plain' }));
      else fetch('/api/e', { method: 'POST', body: body, keepalive: true });
    } catch (e) {}
  };
  window.pkTrack = send;
  var started = Date.now(), maxScroll = 0, sent = false;
  var onScroll = function () {
    var doc = document.documentElement;
    var total = doc.scrollHeight - window.innerHeight;
    var pct = total > 0 ? Math.round(((window.scrollY || doc.scrollTop) / total) * 100) : 100;
    if (pct > maxScroll) maxScroll = Math.min(100, pct);
  };
  window.addEventListener('scroll', onScroll, { passive: true });
  onScroll();
  var visibleMs = 0, shownAt = document.visibilityState === 'visible' ? Date.now() : 0;
  var flush = function () {
    if (sent) return;
    if (shownAt) { visibleMs += Date.now() - shownAt; shownAt = 0; }
    var secs = Math.round(visibleMs / 1000);
    if (secs < 1) return;
    sent = true;
    send('engage', { secs: secs, scroll: maxScroll });
  };
  document.addEventListener('visibilitychange', function () {
    if (document.visibilityState === 'hidden') flush();
    else { shownAt = Date.now(); sent = false; }
  });
  window.addEventListener('pagehide', flush);
  document.addEventListener('click', function (event) {
    var t = event.target;
    if (!(t instanceof Element)) return;
    var wa = t.closest('[data-wa], a[href*="wa.me/"], a[href*="api.whatsapp.com"]');
    if (wa) {
      send('wa_click', { src: wa.getAttribute('data-wa') || 'enlace' });
      return;
    }
    var feat = t.closest('[data-track="feat_click"]');
    if (feat) send('feat_click', { name: feat.getAttribute('data-name') || '' });
  }, true);
})();
</script>`;

// ── Tablero de métricas (admin) ──────────────────────────────────────────────

type AdminLayoutFn = (title: string, content: string, session?: SessionData) => string;

const esc = (value: unknown) => escapeHtml(String(value ?? ""));
const fmt = (n: number) => Math.round(n).toLocaleString("es-MX");

const PAGE_LABELS: Record<string, string> = {
  "/": "Inicio", "/catalogo": "Catálogo", "/aviso-privacidad": "Aviso de privacidad", "/terminos": "Términos", "/imprimir": "Catálogo imprimible",
};
const SRC_LABELS: Record<string, string> = {
  nav: "Menú superior", hero: "Portada", precios: "Precios (empresas)", proceso: "Sección Proceso", ubicacion: "Ubicación y teléfono",
  banner: "Banner final", pie: "Pie de página", carrito: "Carrito del catálogo", flotante: "Botón flotante", enlace: "Otro enlace",
};

const DEVICE_LABELS: Record<string, string> = { movil: "Móvil", tablet: "Tableta", escritorio: "Escritorio" };
const deviceLabel = (value: string) => DEVICE_LABELS[value] || value;

const delta = (current: number, previous: number): { text: string; tone: "up" | "down" | "flat" } => {
  if (previous === 0) return current === 0 ? { text: "sin cambio", tone: "flat" } : { text: "nuevo", tone: "up" };
  const change = Math.round(((current - previous) / previous) * 100);
  if (change === 0) return { text: "igual que antes", tone: "flat" };
  return { text: `${change > 0 ? "+" : "−"}${Math.abs(change)}%`, tone: change > 0 ? "up" : "down" };
};

const deltaBadge = (current: number, previous: number) => {
  const d = delta(current, previous);
  return `<span class="mx-delta mx-${d.tone}" title="Periodo anterior: ${fmt(previous)}">${d.text}</span>`;
};

const METRICS_CSS = `
<style>
  .mx { --mx-ink:#0f172a; --mx-mute:#64748b; --mx-line:#e2e8f0; --mx-card:#fff; --mx-blue:#2563eb; --mx-green:#15803d; --mx-wa:#16a34a; --mx-soft:#f1f5f9; color:var(--mx-ink); }
  .mx * { box-sizing:border-box; }
  .mx h1 { font-size:1.55rem; font-weight:800; margin:0; }
  .mx h2 { font-size:1rem; font-weight:700; margin:0 0 .15rem; }
  .mx .mx-sub { color:var(--mx-mute); font-size:.85rem; margin:0 0 .9rem; }
  .mx-head { display:flex; flex-wrap:wrap; gap:1rem; align-items:flex-end; justify-content:space-between; margin-bottom:1rem; }
  .mx-ranges { display:flex; flex-wrap:wrap; gap:.4rem; align-items:center; }
  .mx-chip { border:1px solid var(--mx-line); background:var(--mx-card); color:var(--mx-ink); border-radius:999px; padding:.4rem .85rem; font-size:.84rem; font-weight:600; text-decoration:none; }
  .mx-chip[aria-current="true"] { background:var(--mx-ink); color:#fff; border-color:var(--mx-ink); }
  .mx-form { display:flex; flex-wrap:wrap; gap:.4rem; align-items:center; }
  .mx-form input, .mx-form select { border:1px solid var(--mx-line); border-radius:.5rem; padding:.35rem .55rem; font-size:.84rem; background:#fff; }
  .mx-form button { border:0; border-radius:.5rem; padding:.4rem .8rem; font-size:.84rem; font-weight:700; background:var(--mx-blue); color:#fff; cursor:pointer; }
  .mx-card { background:var(--mx-card); border:1px solid var(--mx-line); border-radius:.9rem; padding:1.1rem 1.2rem; }
  .mx-grid { display:grid; gap:1rem; margin-bottom:1rem; }
  .mx-g2 { grid-template-columns:repeat(auto-fit,minmax(min(100%,420px),1fr)); }
  .mx-g5 { grid-template-columns:repeat(auto-fit,minmax(150px,1fr)); }
  .mx-hero { display:grid; gap:1rem; grid-template-columns:minmax(0,1.1fr) minmax(0,1.9fr); margin-bottom:1rem; }
  @media (max-width:860px) { .mx-hero { grid-template-columns:1fr; } }
  .mx-wa { background:#f0fdf4; border-color:#bbf7d0; }
  .mx-big { font-size:3rem; font-weight:800; line-height:1; letter-spacing:-.02em; color:var(--mx-green); }
  .mx-label { color:var(--mx-mute); font-size:.8rem; font-weight:600; margin-bottom:.35rem; }
  .mx-val { font-size:1.7rem; font-weight:800; line-height:1.1; }
  .mx-note { color:var(--mx-mute); font-size:.78rem; margin-top:.35rem; }
  .mx-delta { display:inline-block; font-size:.74rem; font-weight:700; border-radius:999px; padding:.1rem .5rem; margin-left:.4rem; vertical-align:middle; }
  .mx-up { background:#dcfce7; color:#166534; } .mx-down { background:#fee2e2; color:#991b1b; } .mx-flat { background:var(--mx-soft); color:var(--mx-mute); }
  .mx-fun { display:grid; gap:.55rem; }
  .mx-fun-row { display:grid; grid-template-columns:minmax(150px,1.1fr) 3fr 4.6rem; gap:.7rem; align-items:center; font-size:.86rem; }
  .mx-bar { height:1.35rem; background:var(--mx-soft); border-radius:.35rem; overflow:hidden; }
  .mx-bar > i { display:block; height:100%; background:var(--mx-blue); border-radius:.35rem; min-width:2px; }
  .mx-fun-row.mx-last .mx-bar > i { background:var(--mx-wa); }
  .mx-fun-num { text-align:right; font-weight:700; font-variant-numeric:tabular-nums; }
  .mx-fun-num small { display:block; color:var(--mx-mute); font-weight:500; font-size:.72rem; }
  .mx table { width:100%; border-collapse:collapse; font-size:.85rem; }
  .mx th { text-align:left; color:var(--mx-mute); font-weight:600; font-size:.76rem; padding:.3rem .4rem; border-bottom:1px solid var(--mx-line); white-space:nowrap; }
  .mx td { padding:.45rem .4rem; border-bottom:1px solid var(--mx-soft); vertical-align:middle; }
  .mx th.r, .mx td.r { text-align:right; font-variant-numeric:tabular-nums; }
  .mx .mx-tbl-wrap { overflow-x:auto; }
  .mx-inbar { display:flex; align-items:center; gap:.5rem; }
  .mx-inbar span.mx-track { flex:1; height:.5rem; background:var(--mx-soft); border-radius:.25rem; overflow:hidden; min-width:40px; }
  .mx-inbar span.mx-track i { display:block; height:100%; background:var(--mx-blue); }
  .mx-inbar b { min-width:2.2rem; text-align:right; font-variant-numeric:tabular-nums; }
  .mx-empty { color:var(--mx-mute); font-size:.85rem; padding:.6rem 0; }
  .mx svg text { font-family:inherit; fill:var(--mx-mute); font-size:11px; }
  .mx-legend { display:flex; gap:1rem; font-size:.8rem; color:var(--mx-mute); margin:.3rem 0 .4rem; flex-wrap:wrap; }
  .mx-legend i { display:inline-block; width:.8rem; height:.8rem; border-radius:.2rem; margin-right:.3rem; vertical-align:-1px; }
  .mx-banner { border:1px dashed var(--mx-line); background:#fffbeb; border-color:#fde68a; color:#78350f; border-radius:.7rem; padding:.7rem .9rem; font-size:.86rem; margin-bottom:1rem; }
  .mx-actions { display:flex; gap:.6rem; flex-wrap:wrap; align-items:center; }
  .mx-actions button { border:1px solid var(--mx-line); background:#fff; border-radius:.5rem; padding:.4rem .8rem; font-size:.84rem; font-weight:600; cursor:pointer; }
  .mx-actions button.mx-danger { color:#991b1b; border-color:#fecaca; }
  .mx-tag { display:inline-block; font-size:.72rem; font-weight:700; padding:.05rem .45rem; border-radius:999px; background:var(--mx-soft); color:var(--mx-mute); }
  .mx-tag.wa { background:#dcfce7; color:#166534; }
</style>`;

const rangeChips = (report: AnalyticsReport) => {
  const items: Array<[string, string]> = [["today", "Hoy"], ["yesterday", "Ayer"], ["7", "7 días"], ["30", "30 días"], ["90", "90 días"]];
  const page = report.pathFilter ? `&page=${encodeURIComponent(report.pathFilter)}` : "";
  return items
    .map(([key, label]) => `<a class="mx-chip" href="/admin/metricas?range=${key}${page}" aria-current="${report.range.key === key}">${label}</a>`)
    .join("");
};

const inBar = (value: number, max: number, text: string) =>
  `<div class="mx-inbar"><span class="mx-track"><i style="width:${max > 0 ? Math.max(2, Math.round((value / max) * 100)) : 0}%"></i></span><b>${text}</b></div>`;

const dayLabel = (day: string) => `${day.slice(8, 10)}/${day.slice(5, 7)}`;

const dailyChart = (report: AnalyticsReport): string => {
  const data = report.daily;
  const W = 760, H = 220, L = 34, R = 10, T = 12, B = 26;
  const max = Math.max(4, ...data.map((d) => Math.max(d.visitors, d.wa)));
  const niceMax = max <= 10 ? Math.ceil(max / 2) * 2 : Math.ceil(max / 5) * 5;
  const step = (W - L - R) / data.length;
  const y = (v: number) => T + (H - T - B) * (1 - v / niceMax);
  const bars = data.map((d, i) => {
    const x = L + i * step + step * 0.15;
    const w = Math.max(2, step * 0.7);
    const top = y(d.visitors);
    return `<rect x="${x.toFixed(1)}" y="${top.toFixed(1)}" width="${w.toFixed(1)}" height="${(H - B - top).toFixed(1)}" rx="2" fill="#2563eb"><title>${dayLabel(d.day)}: ${d.visitors} visitantes · ${d.wa} a WhatsApp</title></rect>`;
  }).join("");
  const points = data.map((d, i) => `${(L + i * step + step / 2).toFixed(1)},${y(d.wa).toFixed(1)}`).join(" ");
  const dots = data.length <= 45
    ? data.map((d, i) => `<circle cx="${(L + i * step + step / 2).toFixed(1)}" cy="${y(d.wa).toFixed(1)}" r="3" fill="#16a34a" stroke="#fff" stroke-width="1.5"/>`).join("")
    : "";
  const every = Math.max(1, Math.ceil(data.length / 10));
  const xLabels = data.map((d, i) => (i % every === 0 ? `<text x="${(L + i * step + step / 2).toFixed(1)}" y="${H - 8}" text-anchor="middle">${dayLabel(d.day)}</text>` : "")).join("");
  const ticks = [0, niceMax / 2, niceMax].map((v) => `<line x1="${L}" x2="${W - R}" y1="${y(v).toFixed(1)}" y2="${y(v).toFixed(1)}" stroke="#e2e8f0"/><text x="${L - 6}" y="${(y(v) + 4).toFixed(1)}" text-anchor="end">${fmt(v)}</text>`).join("");
  return `<svg viewBox="0 0 ${W} ${H}" width="100%" role="img" aria-label="Visitantes y personas que abrieron WhatsApp por día">${ticks}${bars}<polyline points="${points}" fill="none" stroke="#16a34a" stroke-width="2.5" stroke-linejoin="round"/>${dots}${xLabels}</svg>`;
};

const hoursChart = (hours: number[]): string => {
  const max = Math.max(1, ...hours);
  const W = 760, H = 130, L = 8, B = 20, T = 6;
  const step = (W - L * 2) / 24;
  const peak = hours.indexOf(Math.max(...hours));
  const bars = hours.map((v, i) => {
    const h = (H - B - T) * (v / max);
    return `<rect x="${(L + i * step + 2).toFixed(1)}" y="${(H - B - h).toFixed(1)}" width="${(step - 4).toFixed(1)}" height="${Math.max(h, v ? 2 : 0).toFixed(1)}" rx="2" fill="${i === peak && v > 0 ? "#1d4ed8" : "#93c5fd"}"><title>${String(i).padStart(2, "0")}:00 · ${v} vistas</title></rect>`;
  }).join("");
  const labels = hours.map((_, i) => (i % 3 === 0 ? `<text x="${(L + i * step + step / 2).toFixed(1)}" y="${H - 5}" text-anchor="middle">${i}h</text>` : "")).join("");
  return `<svg viewBox="0 0 ${W} ${H}" width="100%" role="img" aria-label="Vistas por hora del día">${bars}${labels}</svg>`;
};

const countTable = (rows: CountRow[], empty: string, labelOf: (label: string) => string = esc, head = ["", "Veces", "Personas"]) => {
  if (!rows.length) return `<p class="mx-empty">${empty}</p>`;
  const max = Math.max(...rows.map((r) => r.count));
  return `<div class="mx-tbl-wrap"><table><thead><tr><th>${head[0]}</th><th>${head[1]}</th><th class="r">${head[2]}</th></tr></thead><tbody>${rows
    .map((r) => `<tr><td>${labelOf(r.label)}</td><td style="min-width:110px">${inBar(r.count, max, fmt(r.count))}</td><td class="r">${fmt(r.people)}</td></tr>`).join("")}</tbody></table></div>`;
};

const shareTable = (rows: CountRow[]) => {
  if (!rows.length) return `<p class="mx-empty">Sin datos todavía.</p>`;
  const total = rows.reduce((sum, r) => sum + r.people, 0);
  return `<div class="mx-tbl-wrap"><table><tbody>${rows
    .map((r) => `<tr><td>${esc(r.label)}</td><td style="min-width:120px">${inBar(r.people, total, `${pct(r.people, total)}%`)}</td><td class="r">${fmt(r.people)}</td></tr>`).join("")}</tbody></table></div>`;
};

export const renderMetricsContent = (report: AnalyticsReport, enabled: boolean, hoursCfg: ReturnType<typeof loadWorkHours>, saved = ""): string => {
  const o = report.overview;
  const p = report.previous;
  const hasData = o.pageviews > 0 || o.waClicks > 0;
  const waRate = pct(o.waPeople, o.visitors);
  const pagesPerVisit = o.visitors ? (o.pageviews / o.visitors).toFixed(1) : "0";
  const range = report.range;
  const custom = range.key === "custom";

  const kpi = (label: string, value: string, now: number, before: number, note = "") =>
    `<div class="mx-card"><div class="mx-label">${label}</div><div class="mx-val">${value}${deltaBadge(now, before)}</div>${note ? `<div class="mx-note">${note}</div>` : ""}</div>`;

  const pageSelect = `<select name="page" aria-label="Página">
      <option value="">Todas las páginas</option>
      ${TRACKED_PATHS.filter((x) => x !== "/imprimir").map((path) => `<option value="${path}"${report.pathFilter === path ? " selected" : ""}>${PAGE_LABELS[path]}</option>`).join("")}
    </select>`;

  const maxSource = Math.max(1, ...report.sources.map((s) => s.visitors));
  const sourcesHtml = report.sources.length
    ? `<div class="mx-tbl-wrap"><table><thead><tr><th>Origen</th><th>Visitantes</th><th class="r">A WhatsApp</th><th class="r">Cotizaron</th></tr></thead><tbody>${report.sources
      .map((s) => `<tr><td>${esc(s.source)}</td><td style="min-width:110px">${inBar(s.visitors, maxSource, fmt(s.visitors))}</td><td class="r">${fmt(s.waPeople)}</td><td class="r">${fmt(s.quotes)}</td></tr>`).join("")}</tbody></table></div>`
    : `<p class="mx-empty">Sin visitas en este periodo.</p>`;

  const campaignsHtml = report.campaigns.length
    ? `<div class="mx-tbl-wrap"><table><thead><tr><th>Campaña</th><th>Origen</th><th class="r">Visitantes</th><th class="r">A WhatsApp</th></tr></thead><tbody>${report.campaigns
      .map((c) => `<tr><td>${esc(c.campaign)}</td><td>${esc(c.source || "—")}${c.medium ? ` <span class="mx-tag">${esc(c.medium)}</span>` : ""}</td><td class="r">${fmt(c.visitors)}</td><td class="r">${fmt(c.waPeople)}</td></tr>`).join("")}</tbody></table></div>`
    : `<p class="mx-empty">Sin campañas. Agrega <code>?utm_source=facebook&amp;utm_campaign=nombre</code> al enlace que compartas y aparecerá aquí.</p>`;

  const pagesHtml = report.pages.length
    ? `<div class="mx-tbl-wrap"><table><thead><tr><th>Página</th><th class="r">Vistas</th><th class="r">Visitantes</th><th class="r">Tiempo prom.</th><th class="r">Scroll prom.</th><th class="r">A WhatsApp</th></tr></thead><tbody>${report.pages
      .map((r) => `<tr><td><b>${esc(PAGE_LABELS[r.path] || r.path)}</b> <span class="mx-tag">${esc(r.path)}</span></td><td class="r">${fmt(r.pageviews)}</td><td class="r">${fmt(r.visitors)}</td><td class="r">${r.avgSecs ? `${Math.floor(r.avgSecs / 60)}:${String(r.avgSecs % 60).padStart(2, "0")}` : "—"}</td><td class="r">${r.avgScroll ? `${r.avgScroll}%` : "—"}</td><td class="r">${fmt(r.waPeople)}</td></tr>`).join("")}</tbody></table></div>`
    : `<p class="mx-empty">Sin visitas en este periodo.</p>`;

  const recentHtml = report.recent.length
    ? `<div class="mx-tbl-wrap"><table><thead><tr><th>Cuándo</th><th>Qué hizo</th><th>Detalle</th><th>Dispositivo</th></tr></thead><tbody>${report.recent
      .map((r) => `<tr><td>${esc(formatDayClock(r.ts, hoursCfg))}</td><td>${r.name === "quote_saved" ? `<span class="mx-tag">Guardó cotización</span>` : `<span class="mx-tag wa">${r.name === "wa_open" ? "Abrió WhatsApp con su pedido" : "Tocó WhatsApp"}</span>`}</td><td>${esc(r.name === "quote_saved" ? r.detail : SRC_LABELS[r.detail] || r.detail)}</td><td>${esc(deviceLabel(r.device))}</td></tr>`).join("")}</tbody></table></div>`
    : `<p class="mx-empty">Cuando alguien toque un botón de WhatsApp o guarde una cotización, aparecerá aquí.</p>`;

  const funnelHtml = report.funnel
    .map((step, i, arr) => `<div class="mx-fun-row${i === arr.length - 1 ? " mx-last" : ""}"><div>${esc(step.label)}</div><div class="mx-bar"><i style="width:${step.ofFirst}%"></i></div><div class="mx-fun-num">${fmt(step.people)}<small>${i === 0 ? "100%" : `${step.ofFirst}% del total`}</small></div></div>`)
    .join("");

  const banner = !enabled
    ? `<div class="mx-banner"><b>La medición está en pausa.</b> No se está guardando nada nuevo. Puedes reanudarla al final de esta página.</div>`
    : report.totalEvents === 0
      ? `<div class="mx-banner"><b>Todavía no hay datos.</b> La medición acaba de activarse: las visitas y los toques a WhatsApp se irán sumando desde ahora. Entra al sitio desde otro navegador (sin iniciar sesión aquí) para probar.</div>`
      : "";

  return `${METRICS_CSS}
<div class="mx">
  <div class="mx-head">
    <div><h1>Métricas del sitio</h1><p class="mx-sub" style="margin:.2rem 0 0">${esc(range.label)}${range.days > 1 ? ` · ${esc(dayLabel(range.from))} a ${esc(dayLabel(range.to))}` : ""}${report.pathFilter ? ` · ${esc(PAGE_LABELS[report.pathFilter] || report.pathFilter)}` : ""}. Comparado con los ${range.days} día${range.days === 1 ? "" : "s"} anteriores.</p></div>
    <div class="mx-ranges">${rangeChips(report)}
      <form class="mx-form" method="get" action="/admin/metricas">
        <input type="hidden" name="range" value="custom">
        <input type="date" name="from" value="${esc(range.from)}" aria-label="Desde"${custom ? "" : ""}>
        <input type="date" name="to" value="${esc(range.to)}" aria-label="Hasta">
        ${pageSelect}
        <button type="submit">Ver</button>
      </form>
    </div>
  </div>
  ${saved ? `<div class="mx-banner" style="background:#f0fdf4;border-color:#bbf7d0;color:#166534">${esc(saved)}</div>` : ""}
  ${banner}

  <div class="mx-hero">
    <div class="mx-card mx-wa">
      <div class="mx-label">Personas que entraron a cotizar por WhatsApp</div>
      <div class="mx-big">${fmt(o.waPeople)}${deltaBadge(o.waPeople, p.waPeople)}</div>
      <div class="mx-note"><b>${waRate}%</b> de quienes visitaron el sitio · ${fmt(o.waClicks)} toques en total · ${fmt(o.quotesSaved)} cotizaciones guardadas</div>
    </div>
    <div class="mx-card">
      <h2>Del primer vistazo a WhatsApp</h2>
      <p class="mx-sub">Personas distintas en cada paso. El último cuenta también a quienes tocaron WhatsApp sin pasar por el catálogo.</p>
      <div class="mx-fun">${funnelHtml}</div>
    </div>
  </div>

  <div class="mx-grid mx-g5">
    ${kpi("Visitantes", fmt(o.visitors), o.visitors, p.visitors, "Personas distintas por día")}
    ${kpi("Vistas de página", fmt(o.pageviews), o.pageviews, p.pageviews, `${pagesPerVisit} por visitante`)}
    ${kpi("Vieron el catálogo", fmt(o.catalogVisitors), o.catalogVisitors, p.catalogVisitors, `${pct(o.catalogVisitors, o.visitors)}% de los visitantes`)}
    ${kpi("Agregaron al carrito", fmt(o.cartPeople), o.cartPeople, p.cartPeople, `${pct(o.cartPeople, o.catalogVisitors)}% de quienes vieron el catálogo`)}
    <div class="mx-card"><div class="mx-label">Tiempo en la página</div><div class="mx-val">${o.avgSecs ? `${Math.floor(o.avgSecs / 60)}:${String(o.avgSecs % 60).padStart(2, "0")}` : "—"}</div><div class="mx-note">Promedio por visita (min:seg)</div></div>
  </div>

  <div class="mx-card" style="margin-bottom:1rem">
    <h2>Visitantes y contactos por día</h2>
    <div class="mx-legend"><span><i style="background:#2563eb"></i>Visitantes</span><span><i style="background:#16a34a"></i>Personas que abrieron WhatsApp</span></div>
    ${hasData ? dailyChart(report) : `<p class="mx-empty">Sin datos en este periodo.</p>`}
  </div>

  <div class="mx-grid mx-g2">
    <div class="mx-card"><h2>¿De dónde llegan?</h2><p class="mx-sub">Origen de la primera visita de cada persona cada día.</p>${sourcesHtml}</div>
    <div class="mx-card"><h2>¿Qué botón de WhatsApp funciona?</h2><p class="mx-sub">Toques por ubicación del botón.</p>${countTable(report.waButtons, "Aún nadie ha tocado un botón de WhatsApp.", (l) => esc(SRC_LABELS[l] || l), ["Botón", "Toques", "Personas"])}</div>
  </div>

  <div class="mx-card" style="margin-bottom:1rem"><h2>Páginas</h2><p class="mx-sub">Tiempo y scroll se miden cuando la persona sale o cambia de pestaña.</p>${pagesHtml}</div>

  <div class="mx-grid mx-g2">
    <div class="mx-card"><h2>Productos que agregan al carrito</h2><p class="mx-sub">Lo que más interesa en el catálogo.</p>${countTable(report.products, "Todavía nadie agrega productos.", esc, ["Producto", "Veces", "Personas"])}</div>
    <div class="mx-card"><h2>Qué buscan en el catálogo</h2><p class="mx-sub">Útil para saber qué producto les falta.</p>${countTable(report.searches, "Todavía nadie usa el buscador.", esc, ["Búsqueda", "Veces", "Personas"])}</div>
  </div>

  <div class="mx-grid mx-g2">
    <div class="mx-card"><h2>Categorías que filtran</h2>${countTable(report.filters, "Sin filtros usados.", esc, ["Categoría", "Veces", "Personas"])}</div>
    <div class="mx-card"><h2>Productos destacados que tocan (inicio)</h2>${countTable(report.features, "Sin toques en destacados.", esc, ["Producto", "Veces", "Personas"])}</div>
  </div>

  <div class="mx-grid mx-g2">
    <div class="mx-card"><h2>Dispositivos</h2>${shareTable(report.devices.map((d) => ({ ...d, label: deviceLabel(d.label) })))}<h2 style="margin-top:1rem">Navegadores</h2>${shareTable(report.browsers)}</div>
    <div class="mx-card"><h2>Campañas</h2>${campaignsHtml}</div>
  </div>

  <div class="mx-card" style="margin-bottom:1rem"><h2>¿A qué hora entran?</h2><p class="mx-sub">Vistas por hora del día (hora de tu negocio).</p>${hasData ? hoursChart(report.hours) : `<p class="mx-empty">Sin datos en este periodo.</p>`}</div>

  <div class="mx-card" style="margin-bottom:1rem"><h2>Últimos contactos</h2><p class="mx-sub">Toques a WhatsApp y cotizaciones guardadas en este periodo.</p>${recentHtml}</div>

  <div class="mx-card">
    <h2>Cómo se mide y qué se guarda</h2>
    <p class="mx-sub" style="margin-bottom:.6rem">No se usan cookies ni servicios externos. No se guarda la IP ni datos personales: cada visitante es un código anónimo que cambia todos los días, así que una misma persona que vuelve otro día cuenta otra vez. Se ignoran robots, vistas previas de enlaces, tu propia sesión de administrador y a quien tenga activado «No rastrear». Los datos se borran solos después de 400 días.</p>
    <div class="mx-actions">
      <form method="post" action="/admin/metricas/estado"><input type="hidden" name="accion" value="${enabled ? "pausar" : "reanudar"}"><button type="submit">${enabled ? "Pausar medición" : "Reanudar medición"}</button></form>
      <form method="post" action="/admin/metricas/estado" onsubmit="return confirm('¿Borrar todas las métricas guardadas? Esto no se puede deshacer.')"><input type="hidden" name="accion" value="borrar"><button type="submit" class="mx-danger">Borrar todas las métricas</button></form>
    </div>
  </div>
</div>`;
};

export const registerMetrics = (router: Hono, layout: AdminLayoutFn) => {
  const roles = ["superusuario", "admin"] as const;

  router.get("/metricas", requireRole([...roles]), (c) => {
    const config = getConfig();
    const hours = loadWorkHours(config);
    const today = localDateKey(Date.now(), hours);
    const q = c.req.query();
    const range = resolveRange({ range: q.range, from: q.from, to: q.to }, today);
    const pathFilter = q.page ? normalizePath(q.page) || "" : "";
    const report = getAnalyticsReport(range, pathFilter);
    const saved = q.ok === "pausa" ? "Medición en pausa." : q.ok === "activa" ? "Medición reanudada." : q.ok === "borrado" ? "Métricas borradas." : "";
    return c.html(layout("Métricas del sitio", renderMetricsContent(report, analyticsEnabled(config), hours, saved), (c as any).get("session") as SessionData | undefined));
  });

  router.post("/metricas/estado", requireRole([...roles]), async (c) => {
    const body = await c.req.parseBody() as Record<string, unknown>;
    const action = String(body.accion || "");
    if (action === "pausar") updateConfig({ analytics_enabled: "0" });
    else if (action === "reanudar") updateConfig({ analytics_enabled: "1" });
    else if (action === "borrar") clearAnalytics();
    else return c.redirect("/admin/metricas");
    return c.redirect(`/admin/metricas?ok=${action === "pausar" ? "pausa" : action === "reanudar" ? "activa" : "borrado"}`);
  });
};
