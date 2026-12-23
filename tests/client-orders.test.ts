import { describe, test, expect, beforeAll, beforeEach } from "bun:test";
import { app } from "../src/app";
import { signSession } from "../src/lib/session";
import {
  db, initDb, createQuote, updateQuoteStatus, getPrinters, createProductionJob, getBatchesForJob, startBatch, finishBatch,
  getShipmentByQuote, getShipmentEvents, saveShipment, refreshShipment, setManualStage, removeShipment, getShipmentsToCheck,
  INVITE_DAYS, assignQuoteToCustomer, completeRegistration, createCustomer, createInvite, customerStatus, getCustomer, getCustomerByEmail, getCustomerByInvite,
  getCustomerQuotes, getQuote, hashToken, isValidEmail, revokeCustomerSessions, setCustomerPassword,
} from "../src/db/schema";
import {
  CHECKPOINTS, fetchEstafetaTracking, formatGuide, isValidGuide, normalizeGuide, parseEstafeta, parseEventDate, stageFromEvents,
  stageFromText, trackPercent, type TrackResult,
} from "../src/lib/tracking";
import { buildOrderView, type ProgressBatch, type ProgressInput } from "../src/lib/order-progress";
import { DEFAULT_WORK_HOURS } from "../src/lib/production-schedule";
import { CLIENT_COOKIE, passwordProblem, signClientSession, verifyClientSession } from "../src/lib/client-access";
import { resetAuthLimits } from "../src/routes/client-orders";

const GUIDE = "8018171234";

// El HTML siguiente imita la estructura que usa Estafeta (clases `timeline-entry`), armado a mano:
// no es una respuesta real. La primera guía real que se consulte confirmará el formato.
const historyHtml = (rows: Array<[string, string]>) => `<div class="timeline-centered">${rows.map(([date, text]) =>
  `<article class="timeline-entry"><div class="timeline-entry-inner"><div class="timeline-time"><span>${date}</span></div><div class="timeline-label"><p>${text}</p></div></div></article>`).join("")}</div>`;
const pageHtml = `<div class="shipmentsDiv1"><div class="shipmentInfoHistory" data-shipment-index="${GUIDE}"></div></div>`;

describe("lib/tracking", () => {
  test("normaliza y valida guías", () => {
    expect(normalizeGuide(" 8018-1712 34 ")).toBe("8018171234");
    expect(isValidGuide("8018171234")).toBe(true);
    expect(isValidGuide("ABCDEFGHIJKLMNOPQRSTUV")).toBe(true);
    expect(isValidGuide("123")).toBe(false);
    expect(isValidGuide("80181712345")).toBe(false);
    expect(formatGuide("8018171234")).toBe("8018 1712 34");
  });

  test("reconoce el punto del trayecto en el texto de Estafeta", () => {
    expect(stageFromText("Envío recolectado en sucursal").stage).toBe(1);
    expect(stageFromText("Llegada a Centro de Distribución Guadalajara").stage).toBe(2);
    expect(stageFromText("En tránsito a destino").stage).toBe(2);
    expect(stageFromText("Salida a entrega, en ruta de reparto").stage).toBe(3);
    expect(stageFromText("Entregado a Juan Pérez").stage).toBe(4);
    expect(stageFromText("Guía generada").stage).toBe(0);
    expect(stageFromText("Algo que no entendemos").stage).toBeNull();
    const retry = stageFromText("Intento de entrega fallido, domicilio cerrado");
    expect(retry).toEqual({ stage: 3, exception: true });
  });

  test("lee fechas con hora en varios formatos, en hora de México", () => {
    expect(parseEventDate("21/12/2026 05:50", -360)).toBe(Date.UTC(2026, 11, 21, 11, 50));
    expect(parseEventDate("2026-12-21 17:05", -360)).toBe(Date.UTC(2026, 11, 21, 23, 5));
    expect(parseEventDate("Lunes, 21 de diciembre de 2026 8:30", -360)).toBe(Date.UTC(2026, 11, 21, 14, 30));
    expect(parseEventDate("sin fecha", -360)).toBeNull();
    expect(parseEventDate("45/99/2026", -360)).toBeNull();
  });

  test("arma los eventos desde el historial y detecta guías sin información", () => {
    const html = historyHtml([["21/12/2026 05:50", "Llegada a Centro de Distribución Guadalajara"], ["18/12/2026 16:40", "Envío recolectado"]]);
    const parsed = parseEstafeta(pageHtml, html, -360);
    expect(parsed.notFound).toBe(false);
    expect(parsed.waybill).toBe(GUIDE);
    expect(parsed.events).toHaveLength(2);
    expect(parsed.events[0]).toMatchObject({ stage: 2, at: Date.UTC(2026, 11, 21, 11, 50) });
    expect(parsed.events[0]!.label).toContain("Guadalajara");
    expect(parsed.events[1]!.stage).toBe(1);
    expect(stageFromEvents(parsed.events)).toBe(2);

    const none = parseEstafeta(`<div class="Container TimeLineErrorSeparator"><div class="row TimeLineErrorRow"></div></div>`, `<div class="HistoryNoInfo">sin información</div>`, -360);
    expect(none.notFound).toBe(true);
    expect(none.events).toEqual([]);
  });

  test("los porcentajes del trayecto siguen los 5 puntos", () => {
    expect(CHECKPOINTS).toHaveLength(5);
    expect([0, 1, 2, 3, 4].map(trackPercent)).toEqual([10, 30, 55, 80, 100]);
    expect(trackPercent(9)).toBe(100);
    expect(trackPercent(-3)).toBe(10);
  });

  test("consulta a Estafeta en dos pasos y reenvía la cookie de sesión", async () => {
    const calls: Array<{ url: string; init?: RequestInit }> = [];
    const fake = async (url: string, init?: RequestInit) => {
      calls.push({ url, init });
      if (url.includes("searchByGet")) return new Response(pageHtml, { status: 200, headers: { "set-cookie": "ASP.NET_SessionId=abc; path=/; HttpOnly" } });
      return new Response(historyHtml([["21/12/2026 05:50", "En tránsito"]]), { status: 200 });
    };
    const result = await fetchEstafetaTracking(GUIDE, { fetchImpl: fake });
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.events[0]!.stage).toBe(2);
    expect(calls).toHaveLength(2);
    expect(calls[0]!.url).toContain(`wayBill=${GUIDE}`);
    expect(calls[1]!.url).toContain("GetTrackingItemHistory");
    expect(String((calls[1]!.init!.headers as Record<string, string>).cookie)).toContain("ASP.NET_SessionId=abc");
    expect(String(calls[1]!.init!.body)).toBe(`waybill=${GUIDE}`);
  });

  test("distingue guía sin información, error de Estafeta y falta de conexión", async () => {
    const notFound = await fetchEstafetaTracking(GUIDE, {
      fetchImpl: async (url) => new Response(url.includes("searchByGet") ? `<div class="TimeLineErrorRow"></div>` : `<div class="HistoryNoInfo">sin información</div>`),
    });
    expect(notFound).toMatchObject({ ok: true, notFound: true, events: [] });
    const http = await fetchEstafetaTracking(GUIDE, { fetchImpl: async () => new Response("no", { status: 503 }) });
    expect(http).toEqual({ ok: false, error: "Estafeta respondió 503" });
    const down = await fetchEstafetaTracking(GUIDE, { fetchImpl: async () => { throw new Error("getaddrinfo ENOTFOUND"); } });
    expect(down.ok).toBe(false);
    const slow = await fetchEstafetaTracking(GUIDE, {
      timeoutMs: 20,
      fetchImpl: (_url, init) => new Promise((_res, rej) => init!.signal!.addEventListener("abort", () => rej(Object.assign(new Error("abort"), { name: "AbortError" })))),
    });
    expect(slow).toEqual({ ok: false, error: "Estafeta tardó demasiado en responder" });
  });
});

describe("lib/order-progress", () => {
  const NOW = Date.UTC(2026, 11, 21, 20, 0); // lunes 14:00 en México
  const batch = (o: Partial<ProgressBatch>): ProgressBatch => ({
    status: "planned", planned_start: null, planned_end: null, started_at: null, finished_at: null, est_minutes: 60, planned_pieces: 15, good_pieces: null, ...o,
  });
  const base = (over: Partial<ProgressInput>): ProgressInput => ({
    quoteId: 7, folio: "COT-007", items: [{ name: "Llavero Gato", quantity: 120 }], job: null, batches: [], shipment: null, shipmentEvents: [],
    hours: DEFAULT_WORK_HOURS, now: NOW, ...over,
  });
  const job = (good: number, over: Record<string, unknown> = {}) => ({ target_pieces: 120, good_pieces: good, created_at: new Date(NOW - 3 * 3600_000).toISOString(), status: "planned", ...over });

  test("sin plan de producción es un pedido tomado", () => {
    const v = buildOrderView(base({}));
    expect(v).toMatchObject({ stage: 0, pct: 5, stageLabel: "Pedido tomado", name: "Llavero Gato", qty: 120 });
    expect(v.segments.map((s) => s.state)).toEqual(["active", "todo", "todo", "todo"]);
  });

  test("con tandas planeadas sin empezar es un pedido programado y el porcentaje sube con el reloj", () => {
    const planned = [batch({ planned_start: new Date(NOW + 2 * 3600_000).toISOString(), planned_end: new Date(NOW + 3 * 3600_000).toISOString() })];
    const v = buildOrderView(base({ job: job(0), batches: planned }));
    expect(v.stage).toBe(1);
    expect(v.pct).toBeGreaterThanOrEqual(10);
    expect(v.pct).toBeLessThanOrEqual(15);
    expect(v.next).toContain("Empieza");
    const later = buildOrderView(base({ job: job(0), batches: planned, now: NOW + 3_400_000 }));
    expect(later.pct).toBeGreaterThanOrEqual(v.pct);
  });

  test("en fabricación el porcentaje sale de las piezas buenas", () => {
    const batches = [
      batch({ status: "done", started_at: new Date(NOW - 7200_000).toISOString(), finished_at: new Date(NOW - 3600_000).toISOString(), good_pieces: 15 }),
      batch({ status: "printing", started_at: new Date(NOW - 1800_000).toISOString(), est_minutes: 60 }),
      batch({ planned_start: new Date(NOW + 3600_000).toISOString(), planned_end: new Date(NOW + 7200_000).toISOString() }),
    ];
    const v = buildOrderView(base({ job: job(60), batches }));
    expect(v.stage).toBe(2);
    expect(v.pct).toBe(15 + Math.round(75 * 0.5));
    expect(v.piecesDone).toBe(60);
    expect(v.piecesTotal).toBe(120);
    expect(v.next).toContain("La tanda en curso termina");
    expect(v.segments[2]).toMatchObject({ state: "active", fill: 50 });
    expect(v.history.some((h) => h.text.includes("15 piezas más listas"))).toBe(true);
    expect(v.etaLabel).toBe("Termina de fabricarse");
  });

  test("todo fabricado y sin guía queda en finalización", () => {
    const v = buildOrderView(base({ job: job(120, { status: "done" }), batches: [batch({ status: "done", finished_at: new Date(NOW - 600_000).toISOString(), good_pieces: 120 })] }));
    expect(v).toMatchObject({ stage: 3, pct: 92, shipped: false, etaValue: "Listo para enviar" });
    expect(v.pack).toHaveLength(3);
    expect(v.track).toBeNull();
  });

  test("con guía es un pedido enviado y muestra el rastreo", () => {
    const shipment = { carrier: "Estafeta", tracking_number: GUIDE, shipped_at: new Date(NOW - 86400_000).toISOString(), stage: 2, manual_stage: null, status_text: "En tránsito", exception: 0, delivered_at: null, last_checked_at: new Date(NOW - 60_000).toISOString(), last_ok_at: new Date(NOW - 60_000).toISOString(), last_error: null };
    const events = [{ at_ms: NOW - 3600_000, at_text: "21/12/2026", label: "Llegó a Guadalajara", stage: 2 }];
    const v = buildOrderView(base({ job: job(120, { status: "done" }), shipment, shipmentEvents: events }));
    expect(v).toMatchObject({ stage: 3, shipped: true, delivered: false, pct: 100, stageLabel: "Enviado" });
    expect(v.track).toMatchObject({ pct: 55, stageIdx: 2, status: "ok", guide: "8018 1712 34" });
    expect(v.track!.checkpoints.map((c) => c.state)).toEqual(["done", "done", "current", "todo", "todo"]);
    expect(v.history[0]!.text).toBe("Llegó a Guadalajara");
  });

  test("distingue entregado, sin movimientos y error de consulta", () => {
    const shipment = { carrier: "Estafeta", tracking_number: GUIDE, shipped_at: new Date(NOW - 86400_000).toISOString(), stage: 0, manual_stage: null, status_text: null, exception: 0, delivered_at: null, last_checked_at: new Date(NOW).toISOString(), last_ok_at: new Date(NOW).toISOString(), last_error: null };
    const j = job(120, { status: "done" });
    expect(buildOrderView(base({ job: j, shipment })).track!.status).toBe("empty");
    expect(buildOrderView(base({ job: j, shipment: { ...shipment, last_checked_at: null, last_ok_at: null } })).track!.status).toBe("pending");
    const stale = buildOrderView(base({ job: j, shipment: { ...shipment, last_error: "Estafeta respondió 503" } })).track!;
    expect(stale.status).toBe("stale");
    const delivered = buildOrderView(base({ job: j, shipment: { ...shipment, manual_stage: 4, delivered_at: new Date(NOW).toISOString() } }));
    expect(delivered).toMatchObject({ delivered: true, stageLabel: "Entregado", etaLabel: "Entregado" });
    expect(delivered.track!.pct).toBe(100);
  });

  test("resume varios productos en un nombre", () => {
    expect(buildOrderView(base({ items: [{ name: "A", quantity: 5 }, { name: "B", quantity: 5 }, { name: "C", quantity: 5 }] })).name).toBe("A y 2 más");
  });
});

describe("lib/client-access", () => {
  test("firma y verifica la sesión del cliente", async () => {
    initDb();
    const token = await signClientSession(7, 3);
    expect(await verifyClientSession(token)).toEqual({ id: 7, v: 3 });
    expect(await verifyClientSession(undefined)).toBeNull();
    expect(await verifyClientSession("basura")).toBeNull();
    const [body, sig] = token.split(".");
    expect(await verifyClientSession(`${body}.${sig!.slice(0, -2)}AA`)).toBeNull();
    const forged = btoa(JSON.stringify({ id: 1, v: 1, exp: Date.now() + 1e9 })).replace(/=+$/, "");
    expect(await verifyClientSession(`${forged}.${sig}`)).toBeNull();
    expect(await verifyClientSession(await signClientSession(7, 3, Date.now() - 40 * 86_400_000))).toBeNull();
  });

  test("la firma de un cliente no sirve como sesión de administrador", async () => {
    const token = await signClientSession(1, 1);
    const { verifySession } = await import("../src/lib/session");
    expect(await verifySession(token)).toBeNull();
  });

  test("pide contraseñas de 8 a 128 caracteres", () => {
    expect(passwordProblem("corta")).toContain("al menos 8");
    expect(passwordProblem("suficientemente larga")).toBe("");
    expect(passwordProblem("x".repeat(129))).toContain("demasiado larga");
  });
});

describe("db/customers", () => {
  beforeEach(() => { db.run(`UPDATE quotes SET customer_id = NULL`); db.run(`DELETE FROM customers`); });

  test("el enlace de registro es único, se guarda cifrado, se usa una vez y vence", () => {
    const c = createCustomer({ name: "Ana Pérez", whatsapp: "4961112233" });
    expect(customerStatus(c)).toBe("sin_invitacion");
    const now = Date.UTC(2026, 11, 21, 12, 0);
    const token = createInvite(c.id, now);
    expect(token).toMatch(/^[A-Za-z0-9_-]{40,}$/);
    const stored = getCustomer(c.id)!;
    expect(stored.invite_hash).toBe(hashToken(token));
    expect(JSON.stringify(stored)).not.toContain(token);
    expect(customerStatus(stored, now)).toBe("invitado");
    expect(getCustomerByInvite(token, now + 86_400_000)?.id).toBe(c.id);
    expect(getCustomerByInvite("corto", now)).toBeNull();
    expect(getCustomerByInvite("x".repeat(43), now)).toBeNull();
    expect(getCustomerByInvite(token, now + (INVITE_DAYS + 1) * 86_400_000)).toBeNull();
    expect(customerStatus(stored, now + (INVITE_DAYS + 1) * 86_400_000)).toBe("invitacion_vencida");

    const second = createInvite(c.id, now);
    expect(getCustomerByInvite(token, now)).toBeNull();
    expect(getCustomerByInvite(second, now)?.id).toBe(c.id);

    const done = completeRegistration(c.id, "  Ana@Correo.com ", "hash-de-prueba", now);
    expect(done).toMatchObject({ email: "ana@correo.com", invite_hash: null, session_version: 2 });
    expect(customerStatus(done, now)).toBe("registrado");
    expect(getCustomerByInvite(second, now)).toBeNull();
  });

  test("no permite el mismo correo en dos clientes, sin importar mayúsculas", () => {
    const a = createCustomer({ name: "A", email: "Mismo@Correo.com" });
    expect(getCustomerByEmail("mismo@correo.com")?.id).toBe(a.id);
    expect(() => createCustomer({ name: "B", email: "mismo@correo.com" })).toThrow();
    expect(createCustomer({ name: "C" }).email).toBeNull();
    expect(createCustomer({ name: "D" }).email).toBeNull();
    expect(isValidEmail("ana@correo.com")).toBe(true);
    expect(isValidEmail("ana@correo")).toBe(false);
    expect(isValidEmail("sin arroba")).toBe(false);
  });

  test("cambiar la contraseña o cerrar sesiones sube la versión de sesión", () => {
    const c = createCustomer({ name: "Luis" });
    completeRegistration(c.id, "luis@correo.com", "h1");
    const v = getCustomer(c.id)!.session_version;
    expect(setCustomerPassword(c.id, "h2").session_version).toBe(v + 1);
    revokeCustomerSessions(c.id);
    expect(getCustomer(c.id)!.session_version).toBe(v + 2);
  });

  test("asigna cotizaciones y no lista las que son spam", () => {
    const c = createCustomer({ name: "Marta" });
    const ok = newQuote("produccion");
    const spam = newQuote("spam");
    assignQuoteToCustomer(ok, c.id);
    assignQuoteToCustomer(spam, c.id);
    expect(getCustomerQuotes(c.id).map((q) => q.id)).toEqual([ok]);
    assignQuoteToCustomer(ok, null);
    expect(getCustomerQuotes(c.id)).toEqual([]);
  });
});

// ── Base de datos ────────────────────────────────────────────────────────────

const newQuote = (status: string, opts: { name?: string; cp?: string; item?: string; pieces?: number } = {}) => {
  const pieces = opts.pieces ?? 30;
  const id = createQuote({
    customer_name: opts.name ?? "Cliente Panel", postal_code: opts.cp ?? "78000", total_pieces: pieces, subtotal: pieces * 25,
    shipping_provider: "Estafeta", shipping_cost: 0, shipping_free_threshold: null, grand_total: pieces * 25,
    whatsapp_number: "4961266304", message: "",
    items: [{ product_id: null, product_name: opts.item ?? "Llavero Trionda", quantity: pieces, unit_price: 25, subtotal: pieces * 25, pricing_min_volume: 25, pricing_max_volume: 100, delivery_time: null }],
  });
  updateQuoteStatus(id, status);
  return id;
};

const planJob = (quoteId: number, pieces = 30) => {
  const printer = getPrinters()[0]!;
  return createProductionJob({
    quoteId,
    lines: [{ quoteItemId: null, name: "Llavero", targetPieces: pieces, gPerPiece: 4, minPerPiece: 10, options: [{ printerId: printer.id, piecesPerPlate: 10, minutesPerPlate: 60 }] }],
    filaments: [],
  }, Date.now());
};

beforeAll(() => initDb());
beforeEach(() => {
  resetAuthLimits();
  for (const t of ["shipment_events", "shipments", "production_blocks", "production_batches", "production_assignments", "production_lines", "production_jobs"]) db.run(`DELETE FROM ${t}`);
});

describe("db/shipments", () => {
  test("guarda la guía, rechaza las inválidas y reinicia el historial si cambia", () => {
    const q = newQuote("produccion");
    expect(saveShipment(q, "123")).toMatchObject({ ok: false });
    const saved = saveShipment(q, "8018-1712 34");
    expect(saved.ok).toBe(true);
    expect(getShipmentByQuote(q)).toMatchObject({ tracking_number: GUIDE, carrier: "Estafeta", stage: 0 });
    db.run(`INSERT INTO shipment_events (shipment_id, at_ms, at_text, label, stage) VALUES (?, 1, 'x', 'Evento viejo', 2)`, [getShipmentByQuote(q)!.id]);
    expect(saveShipment(q, GUIDE).ok).toBe(true);
    expect(getShipmentEvents(getShipmentByQuote(q)!.id)).toHaveLength(1);
    expect(saveShipment(q, "9999999999").ok).toBe(true);
    expect(getShipmentEvents(getShipmentByQuote(q)!.id)).toHaveLength(0);
    removeShipment(q);
    expect(getShipmentByQuote(q)).toBeNull();
  });

  const result = (events: Array<[string, number | null, number | null]>): TrackResult => ({
    ok: true, notFound: false, preview: "vista previa",
    events: events.map(([label, stage, at]) => ({ at, atText: `t${at}`, label, stage, exception: false })),
  });

  test("consulta, guarda eventos nuevos sin duplicar y avanza el punto del trayecto", async () => {
    const q = newQuote("produccion");
    saveShipment(q, GUIDE);
    const id = getShipmentByQuote(q)!.id;
    const t0 = Date.UTC(2026, 11, 21, 12, 0);
    const fetcher = async () => result([["Envío recolectado", 1, 1000], ["Llegada a centro", 2, 2000]]);
    expect(await refreshShipment(id, { now: t0, fetcher })).toEqual({ checked: true, ok: true });
    expect(getShipmentByQuote(q)).toMatchObject({ stage: 2, status_text: "Llegada a centro", last_error: null, delivered_at: null });
    await refreshShipment(id, { now: t0 + 20 * 60_000, fetcher });
    expect(getShipmentEvents(id)).toHaveLength(2);

    const delivered = async () => result([["Entregado", 4, 3000], ["Llegada a centro", 2, 2000], ["Envío recolectado", 1, 1000]]);
    await refreshShipment(id, { now: t0 + 60 * 60_000, fetcher: delivered });
    const s = getShipmentByQuote(q)!;
    expect(s.stage).toBe(4);
    expect(s.delivered_at).toBeTruthy();
    expect(getShipmentsToCheck(t0 + 2 * 3600_000).map((x) => x.id)).not.toContain(id);
  });

  test("no repite la consulta antes de 10 minutos, salvo que se fuerce", async () => {
    const q = newQuote("produccion");
    saveShipment(q, GUIDE);
    const id = getShipmentByQuote(q)!.id;
    let calls = 0;
    const fetcher = async () => { calls++; return result([]); };
    const t0 = Date.UTC(2026, 11, 21, 12, 0);
    await refreshShipment(id, { now: t0, fetcher });
    expect(await refreshShipment(id, { now: t0 + 5 * 60_000, fetcher })).toEqual({ checked: false, ok: true });
    expect(calls).toBe(1);
    await refreshShipment(id, { now: t0 + 5 * 60_000, fetcher, force: true });
    await refreshShipment(id, { now: t0 + 16 * 60_000, fetcher });
    expect(calls).toBe(3);
  });

  test("si falla la consulta guarda el error y conserva lo anterior", async () => {
    const q = newQuote("produccion");
    saveShipment(q, GUIDE);
    const id = getShipmentByQuote(q)!.id;
    const t0 = Date.UTC(2026, 11, 21, 12, 0);
    await refreshShipment(id, { now: t0, fetcher: async () => result([["Llegada a centro", 2, 2000]]) });
    const out = await refreshShipment(id, { now: t0 + 30 * 60_000, fetcher: async () => ({ ok: false, error: "Estafeta respondió 503" }) });
    expect(out).toEqual({ checked: true, ok: false });
    expect(getShipmentByQuote(q)).toMatchObject({ stage: 2, last_error: "Estafeta respondió 503" });
    await refreshShipment(id, { now: t0 + 60 * 60_000, fetcher: async () => result([["Llegada a centro", 2, 2000]]) });
    expect(getShipmentByQuote(q)!.last_error).toBeNull();
  });

  test("el punto fijado a mano manda sobre el de Estafeta, y 'auto' lo devuelve", async () => {
    const q = newQuote("produccion");
    saveShipment(q, GUIDE);
    const id = getShipmentByQuote(q)!.id;
    await refreshShipment(id, { now: Date.now(), fetcher: async () => result([["Llegada a centro", 2, 2000]]) });
    setManualStage(q, 4);
    expect(getShipmentByQuote(q)).toMatchObject({ manual_stage: 4 });
    expect(getShipmentByQuote(q)!.delivered_at).toBeTruthy();
    setManualStage(q, null);
    expect(getShipmentByQuote(q)).toMatchObject({ manual_stage: null, delivered_at: null });
  });
});

// ── Rutas del cliente ────────────────────────────────────────────────────────

const PASS = "contraseña-segura-1";
let seq = 0;
const form = (path: string, fields: Record<string, string>, headers: Record<string, string> = {}) =>
  app.request(path, { method: "POST", redirect: "manual", headers: { "content-type": "application/x-www-form-urlencoded", "x-forwarded-for": "5.5.5.5", ...headers }, body: new URLSearchParams(fields).toString() });
const cookieOf = (res: Response) => (res.headers.getSetCookie().find((c) => c.startsWith(`${CLIENT_COOKIE}=`)) || "").split(";")[0] || "";

/** Crea un cliente ya registrado y devuelve su cookie de sesión. */
const registered = async (name = "Cliente Panel") => {
  const customer = createCustomer({ name });
  const token = createInvite(customer.id);
  const email = `cliente${++seq}@correo.com`;
  const res = await form(`/registro/${token}`, { email, password: PASS, password2: PASS });
  return { customer: getCustomer(customer.id)!, token, email, cookie: cookieOf(res), res };
};
const own = (quoteId: number, customerId: number) => assignQuoteToCustomer(quoteId, customerId);

describe("Mis pedidos (cliente)", () => {
  beforeEach(() => { db.run(`UPDATE quotes SET customer_id = NULL`); db.run(`DELETE FROM customers`); });

  test("sin sesión muestra la entrada y no filtra datos", async () => {
    const q = newQuote("produccion", { item: "Producto secreto" });
    const res = await app.request("/mis-pedidos");
    const html = await res.text();
    expect(res.status).toBe(200);
    expect(html).toContain("Correo");
    expect(html).toContain("Contraseña");
    expect(html).not.toContain("Producto secreto");
    expect(html).not.toContain("Folio del pedido");
    expect(html).toContain('name="robots" content="noindex"');
    expect(res.headers.get("cache-control")).toBe("private, no-store");
    expect(await (await app.request(`/mis-pedidos?p=${q}`)).text()).not.toContain("Producto secreto");
    expect((await app.request("/mis-pedidos/panel")).status).toBe(401);
  });

  test("el enlace único deja crear la cuenta y se gasta al usarlo", async () => {
    const customer = createCustomer({ name: "Ana Pérez" });
    const token = createInvite(customer.id);
    const page = await app.request(`/registro/${token}`);
    const html = await page.text();
    expect(page.status).toBe(200);
    expect(html).toContain("Crea tu cuenta");
    expect(html).toContain("Ana Pérez");
    expect(page.headers.get("cache-control")).toBe("private, no-store");

    const res = await form(`/registro/${token}`, { email: "Ana@Correo.com", password: PASS, password2: PASS });
    expect(res.status).toBe(302);
    expect(res.headers.get("location")).toBe("/mis-pedidos");
    const set = res.headers.getSetCookie().find((c) => c.startsWith(CLIENT_COOKIE))!;
    expect(set).toMatch(/HttpOnly/i);
    expect(set).toMatch(/SameSite=Lax/i);
    expect(getCustomer(customer.id)).toMatchObject({ email: "ana@correo.com", invite_hash: null });
    expect(getCustomer(customer.id)!.password_hash).not.toContain(PASS);
    expect((await app.request(`/registro/${token}`)).status).toBe(404);
    expect((await form(`/registro/${token}`, { email: "otro@correo.com", password: PASS, password2: PASS })).status).toBe(404);
  });

  test("rechaza enlaces inventados, vencidos y datos inválidos sin gastar el enlace", async () => {
    expect((await app.request("/registro/inventado")).status).toBe(404);
    expect((await app.request(`/registro/${"a".repeat(43)}`)).status).toBe(404);
    const customer = createCustomer({ name: "Beto" });
    const token = createInvite(customer.id);
    const bads: Array<[Record<string, string>, string]> = [
      [{ email: "no-es-correo", password: PASS, password2: PASS }, "correo válido"],
      [{ email: "beto@correo.com", password: "corta", password2: "corta" }, "al menos 8"],
      [{ email: "beto@correo.com", password: PASS, password2: "otra-cosa-distinta" }, "no coinciden"],
    ];
    for (const [fields, text] of bads) {
      const r = await form(`/registro/${token}`, fields);
      expect(r.status).toBe(400);
      expect(await r.text()).toContain(text);
      expect(r.headers.getSetCookie().some((c) => c.startsWith(CLIENT_COOKIE))).toBe(false);
    }
    expect(getCustomerByInvite(token)?.id).toBe(customer.id);
    createCustomer({ name: "Otro", email: "ocupado@correo.com" });
    const taken = await form(`/registro/${token}`, { email: "OCUPADO@correo.com", password: PASS, password2: PASS });
    expect(taken.status).toBe(400);
    expect(await taken.text()).toContain("ya está en uso");
    db.run(`UPDATE customers SET invite_expires_at = ? WHERE id = ?`, [new Date(Date.now() - 1000).toISOString(), customer.id]);
    expect((await app.request(`/registro/${token}`)).status).toBe(404);
  });

  test("entra con correo y contraseña; los errores no dicen qué falló", async () => {
    const { email } = await registered();
    const ok = await form("/mis-pedidos/entrar", { email: email.toUpperCase(), password: PASS });
    expect(ok.status).toBe(302);
    expect(cookieOf(ok)).toContain(CLIENT_COOKIE);
    const wrongPass = await form("/mis-pedidos/entrar", { email, password: "incorrecta-123" });
    const noUser = await form("/mis-pedidos/entrar", { email: "nadie@correo.com", password: "incorrecta-123" });
    for (const r of [wrongPass, noUser]) {
      expect(r.status).toBe(401);
      expect(r.headers.getSetCookie().some((c) => c.startsWith(CLIENT_COOKIE))).toBe(false);
      expect(await r.text()).toContain("Correo o contraseña incorrectos.");
    }
    // un cliente sin contraseña (solo invitado) no puede entrar
    const pending = createCustomer({ name: "Sin cuenta", email: "pendiente@correo.com" });
    expect((await form("/mis-pedidos/entrar", { email: "pendiente@correo.com", password: PASS })).status).toBe(401);
    expect(pending.id).toBeGreaterThan(0);
  });

  test("limita los intentos de entrada por IP y por correo", async () => {
    const { email } = await registered();
    let last = 0;
    for (let i = 0; i < 12; i++) last = (await form("/mis-pedidos/entrar", { email, password: "mala-contraseña" }, { "x-forwarded-for": "6.6.6.6" })).status;
    expect(last).toBe(429);
    // desde otra IP el mismo correo sigue bloqueado por sus intentos fallidos
    expect((await form("/mis-pedidos/entrar", { email, password: PASS }, { "x-forwarded-for": "8.8.8.8" })).status).toBe(429);
    // otro correo desde otra IP no se ve afectado
    const other = await registered("Otra persona");
    expect((await form("/mis-pedidos/entrar", { email: other.email, password: PASS }, { "x-forwarded-for": "9.9.9.9" })).status).toBe(302);
  });

  test("cada cliente ve solo lo suyo", async () => {
    const a = await registered("Ana");
    const b = await registered("Beto");
    const qa = newQuote("produccion", { item: "Pedido de Ana" });
    const qb = newQuote("produccion", { item: "Pedido de Beto" });
    const stray = newQuote("produccion", { item: "Pedido sin dueño" });
    own(qa, a.customer.id);
    own(qb, b.customer.id);
    const html = await (await app.request(`/mis-pedidos?p=${qb}`, { headers: { cookie: a.cookie } })).text();
    expect(html).toContain("Pedido de Ana");
    expect(html).not.toContain("Pedido de Beto");
    expect(html).not.toContain("Pedido sin dueño");
    const panel = await (await app.request(`/mis-pedidos/panel?p=${qb}`, { headers: { cookie: a.cookie } })).text();
    expect(panel).not.toContain("Pedido de Beto");
    expect(stray).toBeGreaterThan(0);
  });

  test("En curso muestra el avance, el detalle y los importes", async () => {
    const { customer, cookie } = await registered("Carla");
    const q = newQuote("produccion", { item: "Llavero Trionda", pieces: 30 });
    planJob(q);
    own(q, customer.id);
    db.run(`INSERT INTO payments (quote_id, amount, payment_method, date) VALUES (?, 300, 'transferencia', '2026-12-18')`, [q]);
    const res = await app.request("/mis-pedidos", { headers: { cookie } });
    const html = await res.text();
    expect(res.status).toBe(200);
    expect(html).toContain("Hola, Carla");
    expect(html).toContain("Llavero Trionda");
    expect(html).toContain(`COT-${String(q).padStart(3, "0")}`);
    expect(html).toContain("Pedido programado");
    expect(html).toContain("del pedido terminado");
    expect(html).toContain("Finalización y envío");
    expect(html).toContain("Detalle del pedido");
    expect(html).toContain("Pagado");
    expect(html).toContain("Saldo");
    expect(html).toContain('id="mp-panel"');
  });

  test("Cotizaciones, Historial y Mi cuenta", async () => {
    const { customer, cookie, email } = await registered("Diana");
    own(newQuote("despachado", { item: "Cotización enviada" }), customer.id);
    own(newQuote("no_despachado", { item: "Cotización en revisión" }), customer.id);
    const done = newQuote("finalizado", { item: "Pedido terminado" });
    own(done, customer.id);
    saveShipment(done, GUIDE);
    own(newQuote("spam", { item: "Basura" }), customer.id);

    const quotes = await (await app.request("/mis-pedidos?v=cotizaciones", { headers: { cookie } })).text();
    expect(quotes).toContain("Cotización enviada");
    expect(quotes).toContain("pendiente de pago");
    expect(quotes).toContain("En revisión");
    expect(quotes).not.toContain("Pedido terminado");
    expect(quotes).not.toContain("Basura");

    const history = await (await app.request("/mis-pedidos?v=historial", { headers: { cookie } })).text();
    expect(history).toContain("Pedido terminado");
    expect(history).toContain("8018 1712 34");
    expect(history).not.toContain("Cotización enviada");

    const account = await (await app.request("/mis-pedidos?v=cuenta", { headers: { cookie } })).text();
    expect(account).toContain(email);
    expect(account).toContain("Cambiar contraseña");
    const bogus = await app.request("/mis-pedidos?v=otra-cosa", { headers: { cookie } });
    expect(await bogus.text()).toContain("Hola, Diana");
  });

  test("En curso muestra los pedidos entregados solo 7 días", async () => {
    const { customer, cookie } = await registered("Elena");
    const done = newQuote("finalizado", { item: "Entregado hace mucho" });
    own(done, customer.id);
    saveShipment(done, GUIDE);
    db.run(`UPDATE shipments SET manual_stage = 4, stage = 4, delivered_at = ? WHERE quote_id = ?`, [new Date(Date.now() - 20 * 86_400_000).toISOString(), done]);
    expect(await (await app.request("/mis-pedidos", { headers: { cookie } })).text()).not.toContain("Entregado hace mucho");
    db.run(`UPDATE shipments SET delivered_at = ? WHERE quote_id = ?`, [new Date(Date.now() - 2 * 86_400_000).toISOString(), done]);
    const recent = await (await app.request("/mis-pedidos", { headers: { cookie } })).text();
    expect(recent).toContain("Entregado hace mucho");
    expect(recent).toContain("Entregado");
  });

  test("el panel refrescable devuelve solo el fragmento", async () => {
    const { customer, cookie } = await registered("Fabiola");
    const q = newQuote("produccion", { pieces: 30 });
    const jobId = planJob(q, 30);
    const first = getBatchesForJob(jobId)[0]!;
    startBatch(first.id, Date.now() - 1800_000, Date.now());
    finishBatch(first.id, first.planned_pieces, Date.now(), null, Date.now());
    own(q, customer.id);
    const res = await app.request(`/mis-pedidos/panel?p=${q}`, { headers: { cookie } });
    const html = await res.text();
    expect(res.status).toBe(200);
    expect(html).not.toContain("<html");
    expect(html).toContain("En fabricación");
    expect(html).toContain(`<b>${first.planned_pieces}</b>de 30 piezas listas`);
    expect(html).toMatch(/<b>\d+%<\/b>del pedido terminado/);
  });

  test("un pedido enviado muestra el rastreo y el botón a Estafeta", async () => {
    const { customer, cookie } = await registered("Gabriel");
    const q = newQuote("produccion", { item: "Llavero enviado" });
    planJob(q);
    own(q, customer.id);
    saveShipment(q, GUIDE);
    const s = getShipmentByQuote(q)!;
    await refreshShipment(s.id, { fetcher: async () => ({ ok: true, notFound: false, preview: "", events: [{ at: Date.now(), atText: "hoy", label: "Llegada a centro de distribución Guadalajara", stage: 2, exception: false }] }) });
    const html = await (await app.request(`/mis-pedidos?p=${q}`, { headers: { cookie } })).text();
    expect(html).toContain("Rastreo con Estafeta");
    expect(html).toContain("8018 1712 34");
    expect(html).toContain("55%");
    expect(html).toContain("Guadalajara");
    expect(html).toContain("https://www.estafeta.com/rastrear-envio");
    expect(html).not.toContain("No pudimos consultar Estafeta");
  });

  test("si Estafeta falla avisa y muestra el último dato", async () => {
    const { customer, cookie } = await registered("Hilda");
    const q = newQuote("produccion");
    planJob(q);
    own(q, customer.id);
    saveShipment(q, GUIDE);
    const s = getShipmentByQuote(q)!;
    await refreshShipment(s.id, { now: Date.now() - 3600_000, fetcher: async () => ({ ok: true, notFound: false, preview: "", events: [{ at: 1, atText: "a", label: "Envío recolectado", stage: 1, exception: false }] }) });
    await refreshShipment(s.id, { now: Date.now(), fetcher: async () => ({ ok: false, error: "Estafeta respondió 503" }) });
    const html = await (await app.request(`/mis-pedidos?p=${q}`, { headers: { cookie } })).text();
    expect(html).toContain("No pudimos consultar Estafeta ahora");
    expect(html).toContain('role="alert"');
  });

  test("cambiar la contraseña exige la actual y cierra las otras sesiones", async () => {
    const { customer, cookie, email } = await registered("Irene");
    const bad = await form("/mis-pedidos/cuenta/contrasena", { current: "no-es-esta-123", password: "nueva-contraseña-9", password2: "nueva-contraseña-9" }, { cookie });
    expect(bad.status).toBe(400);
    expect(await bad.text()).toContain("La contraseña actual no es correcta.");
    const mismatch = await form("/mis-pedidos/cuenta/contrasena", { current: PASS, password: "nueva-contraseña-9", password2: "distinta-contraseña" }, { cookie });
    expect(mismatch.status).toBe(400);
    const ok = await form("/mis-pedidos/cuenta/contrasena", { current: PASS, password: "nueva-contraseña-9", password2: "nueva-contraseña-9" }, { cookie });
    expect(ok.status).toBe(302);
    const fresh = cookieOf(ok);
    expect((await (await app.request("/mis-pedidos", { headers: { cookie } })).text())).toContain("Contraseña");
    expect(await (await app.request("/mis-pedidos", { headers: { cookie } })).text()).not.toContain("Hola, Irene");
    expect(await (await app.request("/mis-pedidos", { headers: { cookie: fresh } })).text()).toContain("Hola, Irene");
    expect((await form("/mis-pedidos/entrar", { email, password: PASS })).status).toBe(401);
    expect((await form("/mis-pedidos/entrar", { email, password: "nueva-contraseña-9" })).status).toBe(302);
    expect(customer.id).toBeGreaterThan(0);
  });

  test("un enlace nuevo del administrador cierra las sesiones y deja crear otra contraseña", async () => {
    const { customer, cookie, email } = await registered("Julia");
    expect(await (await app.request("/mis-pedidos", { headers: { cookie } })).text()).toContain("Hola, Julia");
    const token = createInvite(customer.id);
    const page = await app.request(`/registro/${token}`);
    expect(await page.text()).toContain("Guardar contraseña nueva");
    const res = await form(`/registro/${token}`, { email, password: "otra-clave-larga-1", password2: "otra-clave-larga-1" });
    expect(res.status).toBe(302);
    expect(await (await app.request("/mis-pedidos", { headers: { cookie } })).text()).not.toContain("Hola, Julia");
    expect((await form("/mis-pedidos/entrar", { email, password: "otra-clave-larga-1" })).status).toBe(302);
  });

  test("salir borra la sesión", async () => {
    const { cookie } = await registered("Karen");
    const res = await form("/mis-pedidos/salir", {}, { cookie });
    expect(res.status).toBe(302);
    expect(res.headers.getSetCookie().join(";")).toMatch(new RegExp(`${CLIENT_COOKIE}=;`));
  });

  test("una cotización hecha desde el catálogo con sesión queda en la cuenta", async () => {
    const product = db.query(`SELECT id FROM products LIMIT 1`).get() as { id: number } | null;
    if (!product) return;
    const { customer, cookie } = await registered("Laura");
    const res = await app.request("/api/quotes", {
      method: "POST",
      headers: { "content-type": "application/json", cookie, "x-forwarded-for": "4.4.4.4", "user-agent": "Mozilla/5.0 Chrome/124" },
      body: JSON.stringify({ customerName: "Laura", postalCode: "78000", items: [{ productId: product.id, quantity: 5 }] }),
    });
    expect(res.status).toBe(200);
    const { id } = await res.json() as { id: number };
    expect(getQuote(id)?.customer_id).toBe(customer.id);
  });

  test("el sitio enlaza a Mis pedidos", async () => {
    const html = await (await app.request("/", { headers: { "user-agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/124" } })).text();
    expect(html).toContain('href="/mis-pedidos"');
    expect(html).toContain("Seguir mi pedido");
    expect(html).toContain("Sigue su avance");
  });
});

// ── Admin ────────────────────────────────────────────────────────────────────

let AUTH: Record<string, string> = {};
beforeAll(async () => {
  const token = await signSession({ id: 0, username: "tester", role: "superusuario", exp: Date.now() + 3600_000 });
  AUTH = { cookie: `admin_session=${token}` };
});
const adminPost = (path: string, fields: Record<string, string>, headers: Record<string, string> = AUTH) =>
  app.request(path, { method: "POST", redirect: "manual", headers: { ...headers, "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams(fields).toString() });

describe("Guía de envío en el admin", () => {
  test("exige sesión y rol de edición", async () => {
    const q = newQuote("produccion");
    expect([302, 401]).toContain((await adminPost(`/admin/production/${q}/shipment`, { guide: GUIDE }, {})).status);
    expect(getShipmentByQuote(q)).toBeNull();
    const viewer = await signSession({ id: 0, username: "v", role: "visor" as any, exp: Date.now() + 3600_000 });
    const res = await adminPost(`/admin/production/${q}/shipment`, { guide: GUIDE }, { cookie: `admin_session=${viewer}` });
    expect(res.status).not.toBe(302);
    expect(getShipmentByQuote(q)).toBeNull();
  });

  test("guarda la guía, la corrige, fija el punto y la quita", async () => {
    const q = newQuote("produccion");
    const saved = await adminPost(`/admin/production/${q}/shipment`, { guide: "8018 1712 34", return_to: "/admin/production?tab=finalizadas" });
    expect(saved.status).toBe(302);
    expect(saved.headers.get("location")).toBe("/admin/production?tab=finalizadas");
    expect(getShipmentByQuote(q)?.tracking_number).toBe(GUIDE);

    const bad = await adminPost(`/admin/production/${q}/shipment`, { guide: "12" });
    expect(bad.status).toBe(400);

    await adminPost(`/admin/production/${q}/shipment/stage`, { stage: "3" });
    expect(getShipmentByQuote(q)?.manual_stage).toBe(3);
    await adminPost(`/admin/production/${q}/shipment/stage`, { stage: "9" });
    expect(getShipmentByQuote(q)?.manual_stage).toBe(3);
    await adminPost(`/admin/production/${q}/shipment/stage`, { stage: "auto" });
    expect(getShipmentByQuote(q)?.manual_stage).toBeNull();

    await adminPost(`/admin/production/${q}/shipment/remove`, {});
    expect(getShipmentByQuote(q)).toBeNull();
    expect((await adminPost("/admin/production/99999/shipment", { guide: GUIDE })).status).toBe(404);
  });

  test("no deja redirigir a sitios externos", async () => {
    const q = newQuote("produccion");
    const res = await adminPost(`/admin/production/${q}/shipment`, { guide: GUIDE, return_to: "https://malo.example/robo" });
    expect(res.headers.get("location")).toBe(`/admin/production?tab=cronograma#envio-${q}`);
  });

  test("el pedido en el cronograma muestra el formulario de envío", async () => {
    const q = newQuote("produccion");
    planJob(q);
    const html = await (await app.request("/admin/production", { headers: AUTH })).text();
    expect(html).toContain("Envío con Estafeta");
    expect(html).toContain(`action="/admin/production/${q}/shipment"`);
  });
});

describe("Clientes en el admin", () => {
  beforeEach(() => { db.run(`UPDATE quotes SET customer_id = NULL`); db.run(`DELETE FROM customers`); });
  const get = (path: string) => app.request(path, { headers: AUTH });

  test("exige sesión y rol de edición", async () => {
    expect([302, 401]).toContain((await app.request("/admin/clientes", { redirect: "manual" })).status);
    const viewer = await signSession({ id: 0, username: "v", role: "visor" as any, exp: Date.now() + 3600_000 });
    const res = await app.request("/admin/clientes", { headers: { cookie: `admin_session=${viewer}` }, redirect: "manual" });
    expect(res.status).not.toBe(200);
  });

  test("crea un cliente, rechaza correos repetidos y abre su ficha", async () => {
    const res = await adminPost("/admin/clientes", { name: "Ana Pérez", whatsapp: "4961112233", email: "ana@correo.com", postal_code: "78000" });
    expect(res.status).toBe(302);
    const customer = getCustomerByEmail("ana@correo.com")!;
    expect(res.headers.get("location")).toBe(`/admin/clientes/${customer.id}`);
    const dup = await adminPost("/admin/clientes", { name: "Otra Ana", email: "ANA@correo.com" });
    expect(dup.headers.get("location")).toContain("error=");
    const noName = await adminPost("/admin/clientes", { name: "  " });
    expect(noName.headers.get("location")).toContain("error=");
    const list = await (await get("/admin/clientes")).text();
    expect(list).toContain("Ana Pérez");
    expect(list).toContain("Sin enlace");
    const detail = await (await get(`/admin/clientes/${customer.id}`)).text();
    expect(detail).toContain("Generar enlace de registro");
    expect((await get("/admin/clientes/99999")).status).toBe(404);
    const edit = await adminPost(`/admin/clientes/${customer.id}/editar`, { name: "Ana P. Ruiz", whatsapp: "4961112233", email: "ana@correo.com", postal_code: "78000" });
    expect(edit.status).toBe(302);
    expect(getCustomer(customer.id)!.name).toBe("Ana P. Ruiz");
  });

  test("el enlace único se muestra una vez y sirve para crear la cuenta", async () => {
    const customer = createCustomer({ name: "Beto Ruiz", whatsapp: "4961112233" });
    const res = await adminPost(`/admin/clientes/${customer.id}/enlace`, {});
    const html = await res.text();
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("private, no-store");
    const token = html.match(/\/registro\/([A-Za-z0-9_-]{40,})"/)?.[1];
    expect(token).toBeTruthy();
    expect(html).toContain("Copiar enlace");
    expect(html).toContain("https://wa.me/524961112233?text=");
    expect(customerStatus(getCustomer(customer.id)!)).toBe("invitado");
    // al volver a la ficha el enlace ya no aparece
    expect(await (await get(`/admin/clientes/${customer.id}`)).text()).not.toContain(token!);

    const reg = await form(`/registro/${token}`, { email: "beto@correo.com", password: PASS, password2: PASS }, { "x-forwarded-for": "3.3.3.3" });
    expect(reg.status).toBe(302);
    expect(customerStatus(getCustomer(customer.id)!)).toBe("registrado");
    const again = await (await get(`/admin/clientes/${customer.id}`)).text();
    expect(again).toContain("Generar enlace para nueva contraseña");
    expect(again).toContain("Cerrar sus sesiones");
  });

  test("agrega y quita cotizaciones por folio", async () => {
    const customer = createCustomer({ name: "Carla" });
    const q = newQuote("produccion");
    for (const folio of [`COT-${String(q).padStart(3, "0")}`, `#${q}`, String(q)]) {
      assignQuoteToCustomer(q, null);
      const res = await adminPost(`/admin/clientes/${customer.id}/cotizacion`, { folio });
      expect(res.headers.get("location")).toContain("ok=");
      expect(getQuote(q)!.customer_id).toBe(customer.id);
    }
    const missing = await adminPost(`/admin/clientes/${customer.id}/cotizacion`, { folio: "COT-99999" });
    expect(missing.headers.get("location")).toContain("error=");
    expect(await (await get(`/admin/clientes/${customer.id}`)).text()).toContain(`/admin/quotes/${q}`);
    const other = createCustomer({ name: "Otra" });
    expect((await adminPost(`/admin/clientes/${other.id}/cotizacion/${q}/quitar`, {})).status).toBe(404);
    expect((await adminPost(`/admin/clientes/${customer.id}/cotizacion/${q}/quitar`, {})).status).toBe(302);
    expect(getQuote(q)!.customer_id).toBeNull();
  });

  test("desde la cotización se asigna, se quita o se crea el cliente con sus datos", async () => {
    const q = newQuote("despachado", { name: "Diana López", cp: "78100" });
    const card = await (await get(`/admin/quotes/${q}`)).text();
    expect(card).toContain("Crear cliente con los datos de esta cotización");

    const created = await adminPost(`/admin/quotes/${q}/cliente`, { customer_id: "nuevo" });
    const customer = db.query(`SELECT * FROM customers WHERE name = 'Diana López'`).get() as { id: number; postal_code: string };
    expect(created.headers.get("location")).toBe(`/admin/clientes/${customer.id}?ok=${encodeURIComponent("Cliente creado y cotización asignada. Genera su enlace de registro.")}`);
    expect(customer.postal_code).toBe("78100");
    expect(getQuote(q)!.customer_id).toBe(customer.id);
    expect(await (await get(`/admin/quotes/${q}`)).text()).toContain("Esta cotización aparece en su cuenta");

    await adminPost(`/admin/quotes/${q}/cliente`, { customer_id: "" });
    expect(getQuote(q)!.customer_id).toBeNull();
    const other = createCustomer({ name: "Elena" });
    await adminPost(`/admin/quotes/${q}/cliente`, { customer_id: String(other.id) });
    expect(getQuote(q)!.customer_id).toBe(other.id);
    expect((await adminPost(`/admin/quotes/${q}/cliente`, { customer_id: "99999" })).status).toBe(404);
    expect((await adminPost(`/admin/quotes/99999/cliente`, { customer_id: "nuevo" })).status).toBe(404);
  });

  test("la cotización manual ofrece elegir un cliente y lo asigna", async () => {
    expect(await (await get("/admin/quotes/new")).text()).not.toContain('id="mq-customer"');
    const customer = createCustomer({ name: "Fabiola Cruz", postal_code: "78200" });
    const html = await (await get("/admin/quotes/new")).text();
    expect(html).toContain('id="mq-customer"');
    expect(html).toContain("Fabiola Cruz");
    const body = new FormData();
    body.set("customer_id", String(customer.id));
    body.set("customer_name", "Fabiola Cruz");
    body.set("postal_code", "78200");
    body.set("item_name", "Llavero a medida");
    body.set("item_quantity", "10");
    body.set("item_unit_price", "30");
    const res = await app.request("/admin/quotes/new", { method: "POST", headers: AUTH, body, redirect: "manual" });
    expect(res.status).toBe(302);
    const id = Number(res.headers.get("location")!.split("/").pop());
    expect(getQuote(id)!.customer_id).toBe(customer.id);
  });

  test("cerrar sus sesiones invalida la cookie del cliente", async () => {
    const { customer, cookie } = await registered("Gloria");
    expect(await (await app.request("/mis-pedidos", { headers: { cookie } })).text()).toContain("Hola, Gloria");
    const res = await adminPost(`/admin/clientes/${customer.id}/sesiones`, {});
    expect(res.status).toBe(302);
    expect(await (await app.request("/mis-pedidos", { headers: { cookie } })).text()).not.toContain("Hola, Gloria");
  });
});
