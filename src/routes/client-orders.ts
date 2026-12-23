import type { Context, Hono } from "hono";
import { deleteCookie, getCookie, setCookie } from "hono/cookie";
import { getConfig } from "../db/config";
import { getQuote, getQuoteItems, type Quote } from "../db/quotes";
import { getBatchesForJob, getJobByQuote } from "../db/production";
import { getShipmentByQuote, getShipmentEvents, refreshShipment, type Shipment } from "../db/shipments";
import {
  type Customer, assignQuoteToCustomer, completeRegistration, getCustomer, getCustomerByEmail, getCustomerByInvite, getCustomerQuotes,
  getQuotePayments, isValidEmail, normalizeEmail, setCustomerPassword, touchCustomerLogin,
} from "../db/customers";
import { CLIENT_COOKIE, CLIENT_COOKIE_DAYS, passwordProblem, signClientSession, verifyClientSession } from "../lib/client-access";
import { type OrderView, buildOrderView } from "../lib/order-progress";
import { type WorkHours, loadWorkHours } from "../lib/production-schedule";
import { ESTAFETA_TRACK_PAGE, formatGuide } from "../lib/tracking";
import { escapeHtml } from "../lib/html";
import { formatDate, money, quoteFolio } from "../lib/formatting";

const esc = (value: unknown) => escapeHtml(String(value ?? ""));
const DAY = 86_400_000;
/** Un pedido entregado se sigue mostrando en "En curso" 7 días. */
const KEEP_DELIVERED_DAYS = 7;

type PageRenderer = (title: string, content: string) => string;

// ── Sesión y límites ─────────────────────────────────────────────────────────

const clientIp = (c: Context): string =>
  (c.req.header("x-forwarded-for") || "").split(",")[0]?.trim() || c.req.header("x-real-ip") || "unknown";

const attempts = new Map<string, { count: number; reset: number }>();
/** 10 intentos cada 15 minutos por clave (IP o correo). */
export const authLimited = (key: string, now = Date.now()): boolean => {
  if (attempts.size > 5000) for (const [k, v] of attempts) if (v.reset <= now) attempts.delete(k);
  const hit = attempts.get(key);
  if (!hit || hit.reset <= now) {
    attempts.set(key, { count: 1, reset: now + 15 * 60_000 });
    return false;
  }
  hit.count += 1;
  return hit.count > 10;
};
export const resetAuthLimits = () => attempts.clear();

/** Cliente con sesión válida (la versión de sesión debe coincidir con la guardada). */
export async function currentCustomer(c: Context): Promise<Customer | null> {
  const session = await verifyClientSession(getCookie(c, CLIENT_COOKIE));
  if (!session) return null;
  const customer = getCustomer(session.id);
  return customer && customer.password_hash && customer.session_version === session.v ? customer : null;
}

const isHttps = (c: Context) => (c.req.header("x-forwarded-proto") || new URL(c.req.url).protocol.replace(":", "")) === "https";

async function startSession(c: Context, customer: Customer) {
  const token = await signClientSession(customer.id, customer.session_version);
  setCookie(c, CLIENT_COOKIE, token, { path: "/", httpOnly: true, secure: isHttps(c), sameSite: "Lax", maxAge: CLIENT_COOKIE_DAYS * 86_400 });
}

// Contraseña de relleno para que entrar con un correo que no existe tarde lo mismo que con uno real.
let dummyHash: Promise<string> | null = null;
const decoyHash = () => (dummyHash ??= Bun.password.hash("relleno-sin-uso-" + Math.random()));

// ── Datos del cliente ────────────────────────────────────────────────────────

const isInProgress = (quote: Quote, shipment: Shipment | null, now: number): boolean => {
  if (quote.status === "produccion") return true;
  if (quote.status === "finalizado" && shipment) {
    if (!shipment.delivered_at) return true;
    return now - Date.parse(shipment.delivered_at) <= KEEP_DELIVERED_DAYS * DAY;
  }
  return false;
};

interface OrderEntry { view: OrderView; quote: Quote; items: ReturnType<typeof getQuoteItems>; payments: ReturnType<typeof getQuotePayments> }

const buildEntry = (quote: Quote, shipment: Shipment | null, hours: WorkHours, now: number): OrderEntry => {
  const items = getQuoteItems(quote.id);
  const job = getJobByQuote(quote.id);
  const view = buildOrderView({
    quoteId: quote.id,
    folio: quoteFolio(quote),
    items: items.map((i) => ({ name: i.product_name, quantity: i.quantity })),
    job: job ? { target_pieces: job.target_pieces, good_pieces: job.good_pieces, created_at: job.created_at.includes("T") ? job.created_at : `${job.created_at.replace(" ", "T")}Z`, status: job.status } : null,
    batches: job ? getBatchesForJob(job.id) : [],
    shipment,
    shipmentEvents: shipment ? getShipmentEvents(shipment.id) : [],
    hours,
    now,
  });
  return { view, quote, items, payments: getQuotePayments(quote.id) };
};

const loadInProgress = (customerId: number, hours: WorkHours, now: number): OrderEntry[] =>
  getCustomerQuotes(customerId)
    .map((q) => ({ q, s: getShipmentByQuote(q.id) }))
    .filter(({ q, s }) => isInProgress(q, s, now))
    .map(({ q, s }) => buildEntry(q, s, hours, now));

const QUOTE_STATE: Record<string, string> = {
  new: "En revisión", no_despachado: "En revisión", despachado: "Cotización enviada, pendiente de pago", produccion: "En producción", finalizado: "Finalizado",
};

const CSS = `
.mp { --mp-ink: var(--heading-text); --mp-text: var(--body-text); --mp-muted: var(--muted-text); --mp-line: var(--card-border); --mp-surf: var(--card-bg); --mp-acc: var(--pk-green); --mp-acc-fg: #04210f; --mp-acc-text: var(--pk-green-text); --mp-ship: #1d6fc4; --mp-ship-fg: #ffffff; --mp-ship-text: #1d6fc4; --mp-track: color-mix(in srgb, var(--card-border) 75%, transparent); --mp-err: #b3261e; min-height: 100vh; font-family: var(--ln-font-body, var(--font-body)); color: var(--mp-text); }
:root[data-theme="dark"] .mp { --mp-ship: #6db7ff; --mp-ship-fg: #07182b; --mp-ship-text: #6db7ff; --mp-err: #ffb4a8; }
.mp *, .mp *::before, .mp *::after { box-sizing: border-box; }
.mp a { color: inherit; }
.mp a:focus-visible, .mp button:focus-visible, .mp input:focus-visible { outline: 3px solid var(--mp-ship-text); outline-offset: 2px; }
.mp-top { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: .6rem 1.75rem; padding: .85rem 1.5rem; background: var(--cover-bg); color: var(--cover-text); }
.mp-top a, .mp-top button { color: inherit; text-decoration: none; font-weight: 600; font-size: .92rem; }
.mp-brand { font-weight: 800; font-size: 1.1rem; letter-spacing: .01em; }
.mp-nav { display: flex; flex-wrap: wrap; gap: .25rem 1.4rem; }
.mp-nav a { padding: .6rem 0; opacity: .82; }
.mp-nav a[aria-current="page"] { opacity: 1; border-bottom: 2px solid var(--cover-text); }
.mp-tools { display: flex; align-items: center; gap: .6rem; }
.mp-tbtn { min-height: 44px; padding: 0 .9rem; border-radius: .4rem; border: 1px solid currentColor; background: none; cursor: pointer; font-family: inherit; }
.mp-main { max-width: 1120px; margin: 0 auto; padding: 2.25rem 1.5rem 4rem; }
.mp-title { display: flex; flex-wrap: wrap; align-items: flex-end; justify-content: space-between; gap: .5rem 2rem; margin-bottom: 1.5rem; }
.mp h1 { margin: 0; font-size: clamp(1.7rem, 4vw, 2rem); font-weight: 800; letter-spacing: -.015em; color: var(--mp-ink); }
.mp-sub { margin: .3rem 0 0; color: var(--mp-muted); max-width: 52ch; }
.mp-upd { margin: 0; font-size: .82rem; color: var(--mp-muted); text-align: right; }
.mp-grid { display: flex; flex-wrap: wrap; gap: 2.25rem 3.5rem; align-items: flex-start; }
.mp-list { flex: 1 1 300px; max-width: 380px; min-width: 0; border-top: 1px solid var(--mp-line); }
.mp-row { display: block; padding: 1rem 1.1rem; border-bottom: 1px solid var(--mp-line); text-decoration: none; color: var(--mp-ink); }
.mp-row:hover { background: color-mix(in srgb, var(--mp-line) 35%, transparent); }
.mp-row[aria-current="true"] { background: var(--mp-surf); box-shadow: inset 0 0 0 2px var(--mp-acc); }
.mp-row-top { display: flex; justify-content: space-between; align-items: baseline; gap: .75rem; }
.mp-row b { font-size: .98rem; }
.mp-row small { display: block; color: var(--mp-muted); font-size: .8rem; }
.mp-pct { flex: none; font-size: 1.5rem; font-weight: 800; font-variant-numeric: tabular-nums; }
.mp-mini { display: flex; gap: 4px; height: 8px; margin-top: .75rem; }
.mp-mini i { flex: 1; border-radius: 2px; background: var(--mp-track); }
.mp-row-state { display: block; font-size: .84rem; font-weight: 600; margin-top: .5rem; }
.mp-detail { flex: 2 1 480px; min-width: 0; }
.mp-folio { margin: 0; font-size: .82rem; color: var(--mp-muted); }
.mp h2 { margin: .1rem 0 0; font-size: 1.5rem; font-weight: 800; line-height: 1.25; color: var(--mp-ink); }
.mp-head { display: flex; flex-wrap: wrap; align-items: flex-end; gap: 1.1rem 2.75rem; margin-top: 1.25rem; }
.mp-big { margin: 0; font-size: .95rem; color: var(--mp-muted); }
.mp-big b { display: block; font-size: 4.25rem; line-height: .9; font-weight: 800; letter-spacing: -.04em; color: var(--mp-ink); font-variant-numeric: tabular-nums; }
.mp-facts { flex: 1 1 260px; display: flex; flex-wrap: wrap; gap: 0 1.75rem; margin: 0; }
.mp-facts div { flex: 1 1 140px; border-top: 1px solid var(--mp-line); padding: .6rem 0 .25rem; }
.mp-facts dt { font-size: .82rem; color: var(--mp-muted); }
.mp-facts dd { margin: .1rem 0 0; font-size: 1rem; font-weight: 700; color: var(--mp-ink); }
.mp-rail { list-style: none; margin: 2.25rem 0 0; padding: 0; }
.mp-st { position: relative; padding: 0 0 2.5rem 3.75rem; }
.mp-dot { position: absolute; left: 0; top: 0; width: 32px; height: 32px; border-radius: 50%; display: flex; align-items: center; justify-content: center; font-weight: 700; font-size: .82rem; border: 2px solid var(--mp-muted); color: var(--mp-muted); background: var(--products-bg); }
.mp-dot.is-active { border: 3px solid var(--mp-acc); color: var(--mp-ink); }
.mp-dot.is-done { background: var(--mp-acc); border-color: var(--mp-acc); color: var(--mp-acc-fg); }
.mp-dot.is-ship.is-done { background: var(--mp-ship); border-color: var(--mp-ship); color: var(--mp-ship-fg); }
.mp-line { position: absolute; left: 14px; top: 40px; bottom: 6px; width: 4px; border-radius: 2px; background: var(--mp-track); overflow: hidden; }
.mp-line i { display: block; width: 100%; border-radius: 2px; transition: height .8s ease; background: repeating-linear-gradient(180deg, var(--mp-acc) 0 5px, color-mix(in srgb, var(--mp-acc) 70%, #000) 5px 6px); }
.mp h3 { margin: .1rem 0 0; font-size: 1.15rem; font-weight: 800; color: var(--mp-ink); }
.mp-st.is-todo h3 { color: var(--mp-muted); }
.mp-st p { margin: .15rem 0 0; font-size: .9rem; color: var(--mp-muted); }
.mp-count { margin: 1rem 0 0 !important; font-size: .95rem !important; }
.mp-count b { font-size: 2.1rem; font-weight: 800; color: var(--mp-ink); margin-right: .45rem; letter-spacing: -.02em; font-variant-numeric: tabular-nums; }
.mp-pack { list-style: none; margin: 1rem 0 0; padding: 0; font-size: .92rem; }
.mp-pack li { display: flex; justify-content: space-between; gap: 1rem; padding: .5rem 0; border-top: 1px solid var(--mp-line); }
.mp-pack li span:last-child { color: var(--mp-muted); }
.mp-track { margin-top: 1.25rem; padding: 1.25rem 1.4rem; background: var(--mp-surf); border: 1px solid var(--mp-line); border-top: 3px solid var(--mp-ship); }
.mp-track-h { display: flex; flex-wrap: wrap; justify-content: space-between; align-items: baseline; gap: .35rem 1.5rem; }
.mp-track h4 { margin: 0; font-size: 1.05rem; font-weight: 800; color: var(--mp-ink); }
.mp-track-pct { margin: 0; font-size: .95rem; color: var(--mp-text); }
.mp-track-pct b { font-size: 1.75rem; font-weight: 800; margin-right: .35rem; font-variant-numeric: tabular-nums; color: var(--mp-ink); }
.mp-route { display: flex; gap: 4px; margin-top: 1.25rem; }
.mp-route i { flex: 1 1 0; height: 14px; border-radius: 2px; background: var(--mp-track); }
.mp-route-l { display: flex; gap: 4px; margin-top: .5rem; }
.mp-route-l div { flex: 1 1 0; min-width: 0; font-size: .78rem; }
.mp-route-l b { display: block; color: var(--mp-ink); }
.mp-route-l .is-todo b { color: var(--mp-muted); }
.mp-route-l span { color: var(--mp-muted); }
.mp-now { margin: 1.1rem 0 0; font-size: .95rem; }
.mp-actions { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: .75rem 1.5rem; margin-top: 1.1rem; }
.mp-btn { display: inline-flex; align-items: center; justify-content: center; min-height: 44px; padding: 0 1.1rem; border-radius: .4rem; font-weight: 700; font-size: .9rem; text-decoration: none; border: 1px solid transparent; cursor: pointer; font-family: inherit; }
.mp-btn.is-ship { background: var(--mp-ship); color: var(--mp-ship-fg) !important; }
.mp-btn.is-acc { background: var(--mp-acc); color: var(--mp-acc-fg) !important; }
.mp-btn.is-line { border-color: var(--mp-ink); color: var(--mp-ink); }
.mp-alert { margin-top: 1.1rem; padding: .8rem 1rem; border: 1px solid var(--mp-err); border-radius: .4rem; font-size: .9rem; }
.mp-alert p { margin: 0 0 .6rem; color: var(--mp-text); }
.mp-hist { margin-top: .5rem; }
.mp-hist h3 { font-size: 1rem; }
.mp-hist ul { list-style: none; margin: .5rem 0 0; padding: 0; }
.mp-hist li { display: flex; flex-wrap: wrap; gap: .1rem 1.25rem; padding: .6rem 0; border-top: 1px solid var(--mp-line); font-size: .9rem; }
.mp-hist li span:first-child { flex: 0 0 9.5rem; color: var(--mp-muted); font-variant-numeric: tabular-nums; }
.mp-hist li span:last-child { flex: 1 1 14rem; min-width: 0; }
.mp-help { margin: 2rem 0 0; font-size: .9rem; color: var(--mp-muted); }
.mp-help a { color: var(--mp-ink); font-weight: 600; }
.mp-empty { border-top: 1px solid var(--mp-line); padding: 2.25rem 0; }
.mp-empty h2 { font-size: 1.3rem; }
.mp-empty p { color: var(--mp-muted); max-width: 52ch; }
.mp-form { max-width: 440px; margin-top: 1rem; }
.mp-form label { display: block; margin-top: 1rem; font-weight: 600; font-size: .92rem; color: var(--mp-ink); }
.mp-form input { display: block; width: 100%; min-height: 48px; margin-top: .35rem; padding: 0 .85rem; border: 1px solid color-mix(in srgb, var(--mp-muted) 60%, transparent); border-radius: .4rem; background: var(--mp-surf); color: var(--mp-ink); font: inherit; font-size: 1rem; }
.mp-form small { display: block; margin-top: .3rem; color: var(--mp-muted); font-size: .82rem; }
.mp-form .mp-btn { margin-top: 1.25rem; }
.mp-err { margin: 1rem 0 0; color: var(--mp-err); font-weight: 600; font-size: .92rem; }
.mp-status { font-size: .82rem; color: var(--mp-muted); }
.mp-tabs { display: flex; flex-wrap: wrap; gap: .25rem 1.6rem; margin: 0 0 1.75rem; border-bottom: 1px solid var(--mp-line); }
.mp-tabs a { display: inline-flex; align-items: center; min-height: 44px; text-decoration: none; font-weight: 600; font-size: .95rem; color: var(--mp-muted); border-bottom: 3px solid transparent; margin-bottom: -1px; }
.mp-tabs a[aria-current="page"] { color: var(--mp-ink); border-bottom-color: var(--mp-acc); }
.mp-q { border-top: 1px solid var(--mp-line); }
.mp-q details { border-bottom: 1px solid var(--mp-line); }
.mp-q summary { display: flex; flex-wrap: wrap; justify-content: space-between; align-items: baseline; gap: .3rem 1.5rem; padding: 1rem .25rem; cursor: pointer; list-style: none; min-height: 44px; color: var(--mp-ink); }
.mp-q summary::-webkit-details-marker { display: none; }
.mp-q summary:hover { background: color-mix(in srgb, var(--mp-line) 35%, transparent); }
.mp-q-body { padding: 0 .25rem 1.25rem; }
.mp-scroll { overflow-x: auto; }
.mp-table { width: 100%; border-collapse: collapse; font-size: .9rem; margin-top: .5rem; }
.mp-table th { text-align: left; font-weight: 600; color: var(--mp-muted); font-size: .8rem; padding: .35rem .5rem .35rem 0; border-bottom: 1px solid var(--mp-line); white-space: nowrap; }
.mp-table td { padding: .5rem .5rem .5rem 0; border-bottom: 1px solid var(--mp-line); vertical-align: top; }
.mp-table .r { text-align: right; font-variant-numeric: tabular-nums; }
.mp-table tfoot td { font-weight: 600; }
.mp-ok { margin: 0 0 1.25rem; color: var(--mp-acc-text); font-weight: 600; }
@media (prefers-reduced-motion: reduce) { .mp-line i { transition: none; } }
`;

const check = `<svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 8.5l3.2 3L13 4.5"/></svg>`;

const miniBar = (o: OrderView) => o.segments.map((s) => {
  const color = s.shipped ? "var(--mp-ship)" : "var(--mp-acc)";
  const bg = s.state === "done" ? color : s.state === "active" ? `linear-gradient(90deg, ${color} ${s.fill}%, var(--mp-track) ${s.fill}%)` : "var(--mp-track)";
  return `<i style="background:${bg}"></i>`;
}).join("");

const renderRow = (o: OrderView, selected: boolean) => `
  <a class="mp-row" href="/mis-pedidos?p=${o.id}" aria-current="${selected}">
    <span class="mp-row-top"><span><b>${esc(o.name)}</b><small>${esc(o.folio)}, ${o.qty} piezas</small></span><span class="mp-pct">${o.pct}%</span></span>
    <span class="mp-mini" aria-hidden="true">${miniBar(o)}</span>
    <span class="mp-row-state">${esc(o.stageLabel)}</span>
  </a>`;

const renderTrack = (o: OrderView) => {
  const t = o.track!;
  const route = t.checkpoints.map((c, i) => {
    // Cada tramo se llena según el porcentaje del trayecto, que avanza por tramos de 20 puntos.
    const frac = Math.max(0, Math.min(1, (t.pct / 100) * 5 - i));
    return `<i style="background:linear-gradient(90deg,var(--mp-ship) ${Math.round(frac * 100)}%,var(--mp-track) ${Math.round(frac * 100)}%)"></i>`;
  }).join("");
  const labels = t.checkpoints.map((c) => `<div class="${c.state === "todo" ? "is-todo" : ""}"><b>${esc(c.label)}</b><span>${esc(c.time)}</span></div>`).join("");
  const guideLine = `Guía ${esc(t.guide)}. Generada con Envíos Perros.`;
  const link = `<a class="mp-btn is-ship" href="${ESTAFETA_TRACK_PAGE}" target="_blank" rel="noopener noreferrer">Abrir rastreo en Estafeta</a>`;
  let body: string;
  if (t.status === "stale") {
    body = `<div class="mp-alert" role="alert"><p><b>No pudimos consultar Estafeta ahora.</b> ${t.lastOk ? `Mostramos el último dato guardado (${esc(t.lastOk)}). ` : ""}Lo intentamos de nuevo en unos minutos.</p><a class="mp-btn is-line" href="${ESTAFETA_TRACK_PAGE}" target="_blank" rel="noopener noreferrer">Abrir rastreo en Estafeta</a></div>`;
  } else {
    const now = t.status === "pending" ? "Estamos consultando a Estafeta por primera vez."
      : t.status === "empty" ? "Estafeta todavía no registra movimientos. Es normal en las primeras horas después de entregar el paquete."
      : t.delivered ? "Tu paquete fue entregado."
      : `Ahora: <b>${esc(t.nowText)}</b>.`;
    body = `<p class="mp-now">${now}</p>${t.exception ? `<p class="mp-now"><b>Estafeta no pudo entregar en el último intento.</b> Escríbenos por WhatsApp para coordinar.</p>` : ""}<div class="mp-actions"><span></span>${link}</div>`;
  }
  return `
    <div class="mp-track">
      <div class="mp-track-h"><h4>Rastreo con ${esc(t.carrier)}</h4><p class="mp-track-pct"><b>${t.pct}%</b>del trayecto</p></div>
      <p style="margin:.2rem 0 0;font-size:.82rem;color:var(--mp-muted)">${guideLine}</p>
      <div class="mp-route" role="img" aria-label="Trayecto al ${t.pct} por ciento">${route}</div>
      <div class="mp-route-l">${labels}</div>
      ${body}
    </div>`;
};

const renderStations = (o: OrderView) => o.segments.map((s, i) => {
  const dotClass = `mp-dot is-${s.state}${s.shipped ? " is-ship" : ""}`;
  const dot = s.state === "done" ? check : String(i + 1);
  const line = i < 3 ? `<span class="mp-line" aria-hidden="true"><i style="height:${s.fill}%"></i></span>` : "";
  let extra = "";
  if (i === 2) extra = `<p class="mp-count"><b>${o.piecesDone}</b>de ${o.piecesTotal} piezas listas</p>`;
  if (i === 3 && !o.shipped) extra = `<ul class="mp-pack">${o.pack.map((p) => `<li><span>${esc(p.t)}</span><span>${esc(p.state)}</span></li>`).join("")}</ul>`;
  if (i === 3 && o.track) extra = renderTrack(o);
  return `
    <li class="mp-st is-${s.state}"${s.state === "active" ? ' aria-current="step"' : ""}>
      <span class="${dotClass}">${dot}</span>${line}
      <h3>${esc(s.title)}</h3>
      <p>${esc(s.sub)}</p>
      ${extra}
    </li>`;
}).join("");

const renderDetail = (e: OrderEntry, wa: string) => {
  const o = e.view;
  const q = e.quote;
  const paid = e.payments.reduce((s, p) => s + p.amount, 0);
  const rows = e.items.map((i) => `<tr><td>${esc(i.product_name)}</td><td class="r">${i.quantity}</td><td class="r">${esc(money(i.unit_price))}</td><td class="r">${esc(money(i.subtotal))}</td></tr>`).join("");
  const foot = [
    ["Subtotal", money(q.subtotal)],
    q.shipping_cost > 0 ? ["Envío", money(q.shipping_cost)] : ["Envío", "Gratis"],
    ...(q.iva > 0 ? [["IVA", money(q.iva)]] : []),
    ["Total", money(q.grand_total)],
    ...(e.payments.length ? [["Pagado", money(paid)], ["Saldo", money(Math.max(0, q.grand_total - paid))]] : []),
  ].map(([k, v]) => `<tr><td colspan="3" class="r">${esc(k)}</td><td class="r">${esc(v)}</td></tr>`).join("");
  return `
  <section class="mp-detail" aria-label="Detalle de ${esc(o.folio)}">
    <p class="mp-folio">${esc(o.folio)}, ${o.qty} piezas</p>
    <h2>${esc(o.name)}</h2>
    <div class="mp-head">
      <p class="mp-big"><b>${o.pct}%</b>del pedido terminado</p>
      <dl class="mp-facts">
        <div><dt>${esc(o.etaLabel)}</dt><dd>${esc(o.etaValue)}</dd></div>
        <div><dt>Siguiente paso</dt><dd>${esc(o.next)}</dd></div>
      </dl>
    </div>
    <ol class="mp-rail" aria-label="Recorrido del pedido">${renderStations(o)}</ol>
    <div class="mp-hist">
      <h3>Historial</h3>
      ${o.history.length ? `<ul>${o.history.map((h) => `<li><span>${esc(h.when)}</span><span>${esc(h.text)}</span></li>`).join("")}</ul>` : `<p>Todavía no hay movimientos.</p>`}
    </div>
    <div class="mp-hist">
      <h3>Detalle del pedido</h3>
      <div class="mp-scroll"><table class="mp-table"><thead><tr><th>Producto</th><th class="r">Piezas</th><th class="r">Precio</th><th class="r">Subtotal</th></tr></thead><tbody>${rows}</tbody><tfoot>${foot}</tfoot></table></div>
    </div>
    <p class="mp-help">¿Algo no cuadra con este pedido? <a href="${esc(wa)}" target="_blank" rel="noopener noreferrer">Escríbenos por WhatsApp</a>.</p>
  </section>`;
};

/** Parte que se refresca sola: lista de pedidos en curso y detalle del elegido. */
export const renderPanel = (entries: OrderEntry[], selectedId: number | null, wa: string): string => {
  if (!entries.length) {
    return `<div class="mp-empty"><h2>No tienes pedidos en curso</h2><p>Cuando confirmemos el pago de un pedido, aparece aquí con su avance. Tus cotizaciones y pedidos anteriores están en las otras secciones.</p><a class="mp-btn is-acc" href="/catalogo">Ver el catálogo</a></div>`;
  }
  const selected = entries.find((e) => e.view.id === selectedId) || entries[0]!;
  return `<div class="mp-grid">
    <nav class="mp-list" aria-label="Tus pedidos">${entries.map((e) => renderRow(e.view, e.view.id === selected.view.id)).join("")}</nav>
    ${renderDetail(selected, wa)}
  </div>`;
};

const renderQuoteList = (quotes: Quote[], empty: string) => {
  if (!quotes.length) return `<div class="mp-empty"><p>${esc(empty)}</p></div>`;
  return `<div class="mp-q">${quotes.map((q) => {
    const items = getQuoteItems(q.id);
    const shipment = getShipmentByQuote(q.id);
    const rows = items.map((i) => `<tr><td>${esc(i.product_name)}</td><td class="r">${i.quantity}</td><td class="r">${esc(money(i.unit_price))}</td><td class="r">${esc(money(i.subtotal))}</td></tr>`).join("");
    const payments = getQuotePayments(q.id);
    const paid = payments.reduce((s, p) => s + p.amount, 0);
    const foot = [
      ["Subtotal", money(q.subtotal)], ["Envío", q.shipping_cost > 0 ? money(q.shipping_cost) : "Gratis"], ...(q.iva > 0 ? [["IVA", money(q.iva)]] : []), ["Total", money(q.grand_total)],
      ...(payments.length ? [["Pagado", money(paid)], ["Saldo", money(Math.max(0, q.grand_total - paid))]] : []),
    ].map(([k, v]) => `<tr><td colspan="3" class="r">${esc(k)}</td><td class="r">${esc(v)}</td></tr>`).join("");
    return `<details>
      <summary><span><b>${esc(quoteFolio(q))}</b>, ${q.total_pieces} piezas<small style="display:block;color:var(--mp-muted)">${esc(formatDate(q.created_at))}. ${esc(QUOTE_STATE[q.status] || q.status)}</small></span><b>${esc(money(q.grand_total))}</b></summary>
      <div class="mp-q-body">
        <div class="mp-scroll"><table class="mp-table"><thead><tr><th>Producto</th><th class="r">Piezas</th><th class="r">Precio</th><th class="r">Subtotal</th></tr></thead><tbody>${rows}</tbody><tfoot>${foot}</tfoot></table></div>
        ${shipment ? `<p class="mp-now">Envío con ${esc(shipment.carrier)}, guía ${esc(formatGuide(shipment.tracking_number))}. <a href="${ESTAFETA_TRACK_PAGE}" target="_blank" rel="noopener noreferrer">Abrir rastreo</a></p>` : ""}
      </div>
    </details>`;
  }).join("")}</div>`;
};

const waLink = (config: Record<string, string>) => {
  const num = (config.quote_whatsapp_number || "4961266304").replace(/\D/g, "");
  return `https://wa.me/${num.length === 10 ? `52${num}` : num}`;
};

const themeScript = `
(function(){
  var btn=document.getElementById('mp-theme');
  if(btn){
    var label=function(){btn.textContent=document.documentElement.getAttribute('data-theme')==='dark'?'Tema claro':'Tema oscuro';};
    btn.addEventListener('click',function(){
      var cur=document.documentElement.getAttribute('data-theme');
      var t=cur==='dark'?'light':'dark';
      document.documentElement.setAttribute('data-theme',t);
      try{localStorage.setItem('theme',t);}catch(e){}
      label();
    });
    label();
  }
  var panel=document.getElementById('mp-panel');
  if(!panel) return;
  var statusEl=document.getElementById('mp-status');
  var refresh=function(){
    if(document.hidden) return;
    panel.setAttribute('aria-busy','true');
    if(statusEl) statusEl.textContent='Actualizando';
    fetch('/mis-pedidos/panel'+location.search,{credentials:'same-origin',headers:{'accept':'text/html'}})
      .then(function(r){ if(r.status===401){ location.reload(); throw new Error('sesion'); } if(!r.ok) throw new Error('http '+r.status); return r.text(); })
      .then(function(html){
        if(!panel.contains(document.activeElement)) panel.innerHTML=html;
        var d=new Date();
        if(statusEl) statusEl.textContent='Actualizado a las '+String(d.getHours()).padStart(2,'0')+':'+String(d.getMinutes()).padStart(2,'0');
      })
      .catch(function(){ if(statusEl && statusEl.textContent==='Actualizando') statusEl.textContent='Sin conexión. Mostramos lo último que tenemos.'; })
      .then(function(){ panel.removeAttribute('aria-busy'); });
  };
  setInterval(refresh,30000);
  document.addEventListener('visibilitychange',function(){ if(!document.hidden) refresh(); });
})();`;

const shell = (inner: string, opts: { customer: Customer | null; wa: string; brand: string; active?: "pedidos" }) => `
<style>${CSS}</style>
<div class="mp">
  <header class="mp-top">
    <a class="mp-brand" href="/">${esc(opts.brand)}</a>
    <nav class="mp-nav" aria-label="Principal">
      <a href="/mis-pedidos" aria-current="page">Mis pedidos</a>
      <a href="/catalogo">Catálogo</a>
      <a href="${esc(opts.wa)}" target="_blank" rel="noopener noreferrer">Ayuda por WhatsApp</a>
    </nav>
    <div class="mp-tools">
      <button type="button" id="mp-theme" class="mp-tbtn">Tema oscuro</button>
      ${opts.customer ? `<form method="post" action="/mis-pedidos/salir" style="margin:0"><button type="submit" class="mp-tbtn">Salir</button></form>` : ""}
    </div>
  </header>
  <main class="mp-main">${inner}</main>
</div>
<script>${themeScript}</script>`;

const field = (id: string, label: string, attrs: string, help = "") =>
  `<label for="${id}">${label}</label><input id="${id}" ${attrs}>${help ? `<small>${help}</small>` : ""}`;

const loginForm = (error: string, email = "") => `
  <div class="mp-title"><div><h1>Mis pedidos</h1><p class="mp-sub">Entra con tu correo y contraseña para ver el avance de tus pedidos, tus cotizaciones y tu historial.</p></div></div>
  <form class="mp-form" method="post" action="/mis-pedidos/entrar" novalidate>
    ${field("mp-email", "Correo", `name="email" type="email" autocomplete="username" required value="${esc(email)}"`)}
    ${field("mp-pass", "Contraseña", `name="password" type="password" autocomplete="current-password" required`)}
    ${error ? `<p class="mp-err" role="alert">${esc(error)}</p>` : ""}
    <button class="mp-btn is-acc" type="submit">Entrar</button>
  </form>
  <p class="mp-help">¿Todavía no tienes cuenta? Te mandamos un enlace para crearla junto con tu cotización. Si no lo tienes o olvidaste tu contraseña, <a href="__WA__" target="_blank" rel="noopener noreferrer">escríbenos por WhatsApp</a> y te mandamos uno nuevo.</p>`;

const registerForm = (customer: Customer, error: string, email = "") => `
  <div class="mp-title"><div><h1>Crea tu cuenta</h1><p class="mp-sub">Hola, ${esc(customer.name)}. Con tu cuenta ves el avance de tus pedidos, el rastreo de tus envíos, tus cotizaciones y tu historial.</p></div></div>
  <form class="mp-form" method="post" action="" novalidate>
    ${field("mp-email", "Correo", `name="email" type="email" autocomplete="username" required value="${esc(email || customer.email || "")}"`, "Es con el que entrarás después.")}
    ${field("mp-pass", "Contraseña", `name="password" type="password" autocomplete="new-password" required minlength="8"`, "Mínimo 8 caracteres.")}
    ${field("mp-pass2", "Repite la contraseña", `name="password2" type="password" autocomplete="new-password" required`)}
    ${error ? `<p class="mp-err" role="alert">${esc(error)}</p>` : ""}
    <button class="mp-btn is-acc" type="submit">${customer.registered_at ? "Guardar contraseña nueva" : "Crear cuenta"}</button>
  </form>`;

const SECTIONS = [["curso", "En curso"], ["cotizaciones", "Cotizaciones"], ["historial", "Historial"], ["cuenta", "Mi cuenta"]] as const;

const accountSection = (customer: Customer, notice: string, error: string) => `
  <div class="mp-account">
    ${notice ? `<p class="mp-ok" role="status">${esc(notice)}</p>` : ""}
    <dl class="mp-facts" style="max-width:640px">
      <div><dt>Nombre</dt><dd>${esc(customer.name)}</dd></div>
      <div><dt>Correo</dt><dd>${esc(customer.email || "")}</dd></div>
      <div><dt>WhatsApp</dt><dd>${esc(customer.whatsapp || "Sin registrar")}</dd></div>
    </dl>
    <p class="mp-help" style="margin-top:.75rem">Para cambiar tu nombre, correo o WhatsApp, <a href="__WA__" target="_blank" rel="noopener noreferrer">escríbenos</a>.</p>
    <h2 style="font-size:1.2rem;margin-top:2rem">Cambiar contraseña</h2>
    <form class="mp-form" method="post" action="/mis-pedidos/cuenta/contrasena" novalidate>
      ${field("mp-cur", "Contraseña actual", `name="current" type="password" autocomplete="current-password" required`)}
      ${field("mp-new", "Contraseña nueva", `name="password" type="password" autocomplete="new-password" required minlength="8"`, "Mínimo 8 caracteres. Al cambiarla se cierran tus otras sesiones.")}
      ${field("mp-new2", "Repite la contraseña nueva", `name="password2" type="password" autocomplete="new-password" required`)}
      ${error ? `<p class="mp-err" role="alert">${esc(error)}</p>` : ""}
      <button class="mp-btn is-acc" type="submit">Guardar contraseña</button>
    </form>
  </div>`;

// ── Rutas ────────────────────────────────────────────────────────────────────

export const registerClientOrders = (router: Hono, render: PageRenderer) => {
  const noStore = (c: Context) => c.header("Cache-Control", "private, no-store");

  const page = (c: Context, inner: string, customer: Customer | null, title = "Mis pedidos") => {
    const config = getConfig();
    const wa = waLink(config);
    noStore(c);
    return c.html(render(title, shell(inner.replaceAll("__WA__", esc(wa)), { customer, wa, brand: config.company_name || "PIXKEY3D" })));
  };

  const maybeRefreshTracking = (selected: OrderEntry | undefined) => {
    const track = selected?.view.track;
    if (!selected || !track || track.delivered) return;
    const shipment = getShipmentByQuote(selected.view.id);
    if (shipment) refreshShipment(shipment.id).catch((error) => console.error("[rastreo] consulta falló:", error));
  };

  router.get("/mis-pedidos", async (c) => {
    const customer = await currentCustomer(c);
    if (!customer) return page(c, loginForm(""), null);
    const config = getConfig();
    const wa = waLink(config);
    const now = Date.now();
    const hours = loadWorkHours(config);
    const section = SECTIONS.some(([k]) => k === c.req.query("v")) ? c.req.query("v")! : "curso";
    const tabs = `<nav class="mp-tabs" aria-label="Secciones">${SECTIONS.map(([k, label]) => `<a href="/mis-pedidos${k === "curso" ? "" : `?v=${k}`}"${k === section ? ' aria-current="page"' : ""}>${label}</a>`).join("")}</nav>`;
    const first = esc(customer.name.split(" ")[0]);
    let body = "";
    let title = `<div><h1>Hola, ${first}</h1><p class="mp-sub">El porcentaje sube cada vez que termina una tanda en producción.</p></div>`;
    let status = "";
    if (section === "curso") {
      const entries = loadInProgress(customer.id, hours, now);
      const wanted = Number(c.req.query("p")) || null;
      const selected = entries.find((e) => e.view.id === wanted) || entries[0];
      maybeRefreshTracking(selected);
      body = `<div id="mp-panel">${renderPanel(entries, selected?.view.id ?? null, wa)}</div>`;
      status = `<p class="mp-upd"><span id="mp-status" class="mp-status" role="status">Actualizado a las ${new Date(now).toLocaleTimeString("es-MX", { hour: "2-digit", minute: "2-digit", hour12: false, timeZone: "America/Mexico_City" })}</span></p>`;
    } else if (section === "cotizaciones") {
      const quotes = getCustomerQuotes(customer.id).filter((q) => ["new", "no_despachado", "despachado"].includes(q.status));
      title = `<div><h1>Cotizaciones</h1><p class="mp-sub">Lo que cotizaste y aún no está en producción.</p></div>`;
      body = renderQuoteList(quotes, "No tienes cotizaciones pendientes.");
    } else if (section === "historial") {
      const quotes = getCustomerQuotes(customer.id).filter((q) => q.status === "finalizado");
      title = `<div><h1>Historial</h1><p class="mp-sub">Tus pedidos terminados.</p></div>`;
      body = renderQuoteList(quotes, "Todavía no tienes pedidos terminados.");
    } else {
      title = `<div><h1>Mi cuenta</h1></div>`;
      body = accountSection(customer, c.req.query("ok") === "1" ? "Contraseña actualizada. Cerramos tus otras sesiones." : "", "");
    }
    return page(c, `<div class="mp-title">${title}${status}</div>${tabs}${body}`, customer);
  });

  router.get("/mis-pedidos/panel", async (c) => {
    noStore(c);
    const customer = await currentCustomer(c);
    if (!customer) return c.text("Sesión vencida", 401);
    const config = getConfig();
    const entries = loadInProgress(customer.id, loadWorkHours(config), Date.now());
    const wanted = Number(c.req.query("p")) || null;
    const selected = entries.find((e) => e.view.id === wanted) || entries[0];
    maybeRefreshTracking(selected);
    return c.html(renderPanel(entries, selected?.view.id ?? null, waLink(config)));
  });

  router.post("/mis-pedidos/entrar", async (c) => {
    const body = await c.req.parseBody() as Record<string, unknown>;
    const email = normalizeEmail(String(body.email ?? "").slice(0, 120));
    const password = String(body.password ?? "").slice(0, 200);
    if (authLimited(`ip:${clientIp(c)}`) || (email && authLimited(`mail:${email}`))) {
      c.status(429);
      return page(c, loginForm("Demasiados intentos. Espera unos minutos y vuelve a intentar.", email), null);
    }
    const customer = email ? getCustomerByEmail(email) : null;
    // Siempre se verifica una contraseña: así no se nota si el correo existe.
    const ok = await Bun.password.verify(password, customer?.password_hash || (await decoyHash())).catch(() => false);
    if (!customer || !customer.password_hash || !ok) {
      c.status(401);
      return page(c, loginForm("Correo o contraseña incorrectos.", email), null);
    }
    touchCustomerLogin(customer.id);
    await startSession(c, customer);
    return c.redirect("/mis-pedidos");
  });

  router.post("/mis-pedidos/salir", (c) => {
    deleteCookie(c, CLIENT_COOKIE, { path: "/" });
    return c.redirect("/mis-pedidos");
  });

  router.post("/mis-pedidos/cuenta/contrasena", async (c) => {
    const customer = await currentCustomer(c);
    if (!customer) return c.redirect("/mis-pedidos");
    const body = await c.req.parseBody() as Record<string, unknown>;
    const current = String(body.current ?? "").slice(0, 200);
    const password = String(body.password ?? "");
    const problem = !(await Bun.password.verify(current, customer.password_hash!).catch(() => false)) ? "La contraseña actual no es correcta."
      : passwordProblem(password) || (password !== String(body.password2 ?? "") ? "Las contraseñas no coinciden." : "");
    if (problem) {
      c.status(400);
      return page(c, `<div class="mp-title"><div><h1>Mi cuenta</h1></div></div>${accountSection(customer, "", problem)}`, customer);
    }
    const updated = setCustomerPassword(customer.id, await Bun.password.hash(password));
    await startSession(c, updated);
    return c.redirect("/mis-pedidos?v=cuenta&ok=1");
  });

  // Registro con el enlace único que genera el administrador (sirve también para crear una contraseña nueva).
  const invalidLink = (c: Context) => {
    c.status(404);
    return page(c, `<div class="mp-empty"><h2>Este enlace ya no sirve</h2><p>Los enlaces de registro se usan una sola vez y vencen a los 14 días. Escríbenos por WhatsApp y te mandamos uno nuevo.</p><a class="mp-btn is-acc" href="__WA__" target="_blank" rel="noopener noreferrer">Pedir un enlace nuevo</a></div>`, null, "Enlace de registro");
  };

  router.get("/registro/:token", (c) => {
    if (authLimited(`ip:${clientIp(c)}`)) return c.text("Demasiados intentos. Espera unos minutos.", 429);
    const customer = getCustomerByInvite(c.req.param("token"));
    if (!customer) return invalidLink(c);
    return page(c, registerForm(customer, ""), null, customer.registered_at ? "Nueva contraseña" : "Crea tu cuenta");
  });

  router.post("/registro/:token", async (c) => {
    if (authLimited(`ip:${clientIp(c)}`)) return c.text("Demasiados intentos. Espera unos minutos.", 429);
    const customer = getCustomerByInvite(c.req.param("token"));
    if (!customer) return invalidLink(c);
    const body = await c.req.parseBody() as Record<string, unknown>;
    const email = normalizeEmail(String(body.email ?? "").slice(0, 120));
    const password = String(body.password ?? "");
    const taken = email ? getCustomerByEmail(email) : null;
    const problem = !isValidEmail(email) ? "Escribe un correo válido."
      : taken && taken.id !== customer.id ? "Ese correo ya está en uso. Usa otro o escríbenos por WhatsApp."
      : passwordProblem(password) || (password !== String(body.password2 ?? "") ? "Las contraseñas no coinciden." : "");
    if (problem) {
      c.status(400);
      return page(c, registerForm(customer, problem, email), null, "Crea tu cuenta");
    }
    const done = completeRegistration(customer.id, email, await Bun.password.hash(password));
    await startSession(c, done);
    return c.redirect("/mis-pedidos");
  });
};

/** Para guardar a qué cliente pertenece una cotización hecha desde el catálogo con sesión iniciada. */
export async function attachQuoteToSessionCustomer(c: Context, quoteId: number) {
  try {
    const customer = await currentCustomer(c);
    if (customer) assignQuoteToCustomer(quoteId, customer.id);
  } catch (error) {
    console.error("[clientes] no se pudo asignar la cotización:", error);
  }
}
