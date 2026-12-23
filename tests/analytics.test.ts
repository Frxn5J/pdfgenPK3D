import { describe, test, expect, beforeAll, beforeEach } from "bun:test";
import { app } from "../src/app";
import { signSession } from "../src/lib/session";
import { db, initDb, getConfig, updateConfig } from "../src/db/schema";
import { getAnalyticsReport, recordEvent, localDayHour, purgeOldAnalytics } from "../src/db/analytics";
import { loadWorkHours } from "../src/lib/production-schedule";
import {
  browserOf, classifySource, cleanText, deviceOf, isBot, normalizePath, pathFromUrl, resolveRange, sanitizeProps, visitorId,
  addDaysKey, daysBetween,
} from "../src/lib/analytics";

const PHONE_UA = "Mozilla/5.0 (iPhone; CPU iPhone OS 17_4 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.4 Mobile/15E148 Safari/604.1";
const DESKTOP_UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36";

describe("lib/analytics", () => {
  test("detecta robots y vistas previas de enlaces", () => {
    expect(isBot("")).toBe(true);
    expect(isBot(undefined)).toBe(true);
    expect(isBot("Googlebot/2.1 (+http://www.google.com/bot.html)")).toBe(true);
    expect(isBot("WhatsApp/2.23.20.0 A")).toBe(true);
    expect(isBot("facebookexternalhit/1.1")).toBe(true);
    expect(isBot("curl/8.4.0 something long")).toBe(true);
    expect(isBot(PHONE_UA)).toBe(false);
    expect(isBot(DESKTOP_UA)).toBe(false);
  });

  test("clasifica dispositivo y navegador", () => {
    expect(deviceOf(PHONE_UA)).toBe("movil");
    expect(deviceOf(DESKTOP_UA)).toBe("escritorio");
    expect(deviceOf("Mozilla/5.0 (iPad; CPU OS 17_0 like Mac OS X) AppleWebKit Safari")).toBe("tablet");
    expect(deviceOf("Mozilla/5.0 (Linux; Android 13; SM-X700) AppleWebKit Chrome/120 Safari")).toBe("tablet");
    expect(deviceOf("Mozilla/5.0 (Linux; Android 13; Pixel 7) AppleWebKit Chrome/120 Mobile Safari")).toBe("movil");
    expect(browserOf(DESKTOP_UA)).toBe("Chrome");
    expect(browserOf(PHONE_UA)).toBe("Safari");
    expect(browserOf("Mozilla/5.0 Edg/124.0 Chrome/124 Safari/537")).toBe("Edge");
    expect(browserOf("Mozilla/5.0 (iPhone) Mobile [FBAN/FBIOS;FBAV/450]")).toBe("Facebook");
    expect(browserOf("Mozilla/5.0 Firefox/125.0")).toBe("Firefox");
  });

  test("clasifica el origen: UTM, buscadores, redes, directo e interno", () => {
    const host = "pixkey3d.com";
    expect(classifySource("", host)).toMatchObject({ source: "Directo", medium: "directo" });
    expect(classifySource("https://www.google.com/", host)).toMatchObject({ source: "Google", medium: "organico" });
    expect(classifySource("https://www.google.com.mx/search?q=x", host)).toMatchObject({ source: "Google" });
    expect(classifySource("https://l.facebook.com/l.php?u=1", host)).toMatchObject({ source: "Facebook", medium: "social" });
    expect(classifySource("https://www.instagram.com/", host)).toMatchObject({ source: "Instagram", medium: "social" });
    expect(classifySource("https://pixkey3d.com/catalogo", host)).toMatchObject({ source: "Interno" });
    expect(classifySource("https://www.pixkey3d.com/", host)).toMatchObject({ source: "Interno" });
    expect(classifySource("https://blog.ejemplo.mx/nota", host)).toMatchObject({ source: "blog.ejemplo.mx", medium: "referido" });
    expect(classifySource("https://www.google.com/", host, { source: "facebook", medium: "cpc" })).toMatchObject({ source: "Facebook", medium: "cpc" });
    expect(classifySource("", host, { source: "boletin" })).toMatchObject({ source: "boletin", medium: "campaña" });
    expect(classifySource("no es una url", host)).toMatchObject({ source: "Directo" });
  });

  test("el visitante es anónimo, estable en el día y distinto al día siguiente", () => {
    const a = visitorId("sal", "2026-12-19", "1.2.3.4", DESKTOP_UA);
    expect(a).toMatch(/^[0-9a-f]{16}$/);
    expect(visitorId("sal", "2026-12-19", "1.2.3.4", DESKTOP_UA)).toBe(a);
    expect(visitorId("sal", "2026-12-20", "1.2.3.4", DESKTOP_UA)).not.toBe(a);
    expect(visitorId("sal", "2026-12-19", "1.2.3.5", DESKTOP_UA)).not.toBe(a);
    expect(visitorId("otra", "2026-12-19", "1.2.3.4", DESKTOP_UA)).not.toBe(a);
    expect(a).not.toContain("1.2.3.4");
  });

  test("limpia lo que llega del navegador", () => {
    expect(cleanText("  hola\n<b>mundo</b>\t  ")).toBe("hola b mundo /b");
    expect(cleanText("x".repeat(500), 10)).toHaveLength(10);
    const props = sanitizeProps({ name: "Llavero\nrojo", qty: 3.14159, "bad key": "x", nested: { a: 1 }, arr: [1], ok: true, secs: "12" });
    expect(props.name).toBe("Llavero rojo");
    expect(props.qty).toBe(3.14);
    expect(props.secs).toBe("12");
    expect("bad key" in props).toBe(false);
    expect("nested" in props).toBe(false);
    expect("arr" in props).toBe(false);
    expect("ok" in props).toBe(false);
    expect(sanitizeProps("texto")).toEqual({});
    expect(sanitizeProps(null)).toEqual({});
  });

  test("solo cuenta páginas públicas conocidas", () => {
    expect(normalizePath("/")).toBe("/");
    expect(normalizePath("/catalogo/")).toBe("/catalogo");
    expect(normalizePath("/catalogo?x=1")).toBe("/catalogo");
    expect(normalizePath("/admin/login")).toBeNull();
    expect(normalizePath("/api/quotes")).toBeNull();
    expect(pathFromUrl("https://pixkey3d.com/catalogo?utm=1")).toBe("/catalogo");
    expect(pathFromUrl("/")).toBe("/");
    expect(pathFromUrl("/otra")).toBeNull();
    expect(pathFromUrl("http://[bad")).toBeNull();
  });

  test("resuelve rangos y el periodo anterior", () => {
    const today = "2026-12-19";
    const week = resolveRange({}, today);
    expect(week).toMatchObject({ key: "7", from: "2026-12-13", to: "2026-12-19", days: 7, prevFrom: "2026-12-06", prevTo: "2026-12-12" });
    expect(resolveRange({ range: "today" }, today)).toMatchObject({ from: today, to: today, days: 1, prevFrom: "2026-12-18", prevTo: "2026-12-18" });
    expect(resolveRange({ range: "yesterday" }, today)).toMatchObject({ from: "2026-12-18", to: "2026-12-18" });
    expect(resolveRange({ range: "30" }, today).days).toBe(30);
    expect(resolveRange({ range: "raro" }, today).days).toBe(7);
    const custom = resolveRange({ range: "custom", from: "2026-12-10", to: "2026-12-12" }, today);
    expect(custom).toMatchObject({ from: "2026-12-10", to: "2026-12-12", days: 3, prevFrom: "2026-12-07", prevTo: "2026-12-09" });
    // invertido y en el futuro
    expect(resolveRange({ range: "custom", from: "2026-12-12", to: "2027-01-30" }, today)).toMatchObject({ from: "2026-12-12", to: today });
    // fecha inválida cae al valor por defecto
    expect(resolveRange({ range: "custom", from: "ayer", to: "hoy" }, today).days).toBe(7);
    expect(daysBetween("2026-12-01", "2026-12-19")).toBe(18);
    expect(addDaysKey("2026-12-31", 1)).toBe("2027-01-01");
  });
});

// ── Base de datos ────────────────────────────────────────────────────────────

const HOURS = () => loadWorkHours(getConfig());
const at = (day: string, hh: number, mm = 0) => {
  const [y, m, d] = day.split("-").map(Number);
  // Hora local = UTC − 6 por defecto.
  return Date.UTC(y!, m! - 1, d!, hh + 6, mm);
};

const seed = (partial: { day: string; hh?: number; visitor: string; type?: "pageview" | "event"; name?: string; path?: string; source?: string; device?: string; props?: Record<string, string | number>; utmCampaign?: string }) =>
  recordEvent({
    ts: at(partial.day, partial.hh ?? 10), type: partial.type ?? "pageview", name: partial.name ?? "pageview",
    path: partial.path ?? "/", visitor: partial.visitor, device: partial.device ?? "movil", browser: "Safari",
    source: partial.source ?? "Directo", refHost: "", utmCampaign: partial.utmCampaign, props: partial.props,
  }, HOURS());

beforeAll(() => initDb());
beforeEach(() => {
  db.run(`DELETE FROM analytics_events`);
  updateConfig({ analytics_enabled: "1" });
});

describe("db/analytics", () => {
  const range = resolveRange({ range: "custom", from: "2026-12-10", to: "2026-12-12" }, "2026-12-19");

  test("calcula visitantes únicos, vistas y personas que abrieron WhatsApp", () => {
    // Ana: 2 vistas + 3 toques a WhatsApp (cuenta como 1 persona). Beto: 1 vista, sin contacto.
    seed({ day: "2026-12-10", visitor: "ana" });
    seed({ day: "2026-12-10", visitor: "ana", path: "/catalogo" });
    for (const src of ["hero", "nav", "hero"]) seed({ day: "2026-12-10", visitor: "ana", type: "event", name: "wa_click", props: { src } });
    seed({ day: "2026-12-11", visitor: "beto" });
    // Ana al día siguiente es otra persona en la cuenta (el código cambia cada día).
    seed({ day: "2026-12-11", visitor: "ana2" });
    seed({ day: "2026-12-11", visitor: "ana2", type: "event", name: "wa_open", props: { src: "carrito" } });
    // Fuera del rango
    seed({ day: "2026-12-15", visitor: "zeta" });

    const r = getAnalyticsReport(range);
    expect(r.overview.pageviews).toBe(4);
    expect(r.overview.visitors).toBe(3);
    expect(r.overview.waPeople).toBe(2);
    expect(r.overview.waClicks).toBe(4);
    expect(r.overview.catalogVisitors).toBe(1);
    expect(r.daily).toHaveLength(3);
    expect(r.daily[0]).toEqual({ day: "2026-12-10", pageviews: 2, visitors: 1, wa: 1 });
    expect(r.daily[1]).toEqual({ day: "2026-12-11", pageviews: 2, visitors: 2, wa: 1 });
    expect(r.daily[2]).toEqual({ day: "2026-12-12", pageviews: 0, visitors: 0, wa: 0 });
  });

  test("el mismo código en dos días distintos cuenta dos veces", () => {
    seed({ day: "2026-12-10", visitor: "igual" });
    seed({ day: "2026-12-11", visitor: "igual" });
    expect(getAnalyticsReport(range).overview.visitors).toBe(2);
  });

  test("arma el embudo con personas distintas en cada paso", () => {
    for (const v of ["a", "b", "c", "d"]) seed({ day: "2026-12-10", visitor: v });
    for (const v of ["a", "b", "c"]) seed({ day: "2026-12-10", visitor: v, path: "/catalogo" });
    for (const v of ["a", "b"]) seed({ day: "2026-12-10", visitor: v, type: "event", name: "add_to_cart", path: "/catalogo", props: { name: "Llavero", qty: 5 } });
    seed({ day: "2026-12-10", visitor: "a", type: "event", name: "quote_modal", path: "/catalogo" });
    seed({ day: "2026-12-10", visitor: "a", type: "event", name: "quote_saved", path: "/catalogo", props: { pieces: 30, total: 900 } });
    seed({ day: "2026-12-10", visitor: "a", type: "event", name: "wa_open", path: "/catalogo", props: { src: "carrito" } });

    const f = getAnalyticsReport(range).funnel;
    expect(f.map((s) => s.people)).toEqual([4, 3, 2, 1, 1, 1]);
    expect(f[0]!.ofFirst).toBe(100);
    expect(f[1]!.ofFirst).toBe(75);
    expect(f[2]!.ofPrev).toBe(66.7);
    expect(f[5]!.ofFirst).toBe(25);
  });

  test("atribuye contactos al origen de la primera visita del día", () => {
    seed({ day: "2026-12-10", visitor: "g1", source: "Google" });
    seed({ day: "2026-12-10", visitor: "g1", type: "event", name: "wa_click", props: { src: "hero" } });
    seed({ day: "2026-12-10", visitor: "g2", source: "Google" });
    seed({ day: "2026-12-10", visitor: "f1", source: "Facebook", utmCampaign: "navidad" });
    seed({ day: "2026-12-10", visitor: "f1", type: "event", name: "quote_saved", path: "/catalogo", props: { pieces: 10 } });
    seed({ day: "2026-12-10", visitor: "f1", type: "event", name: "wa_open", path: "/catalogo", props: { src: "carrito" } });

    const r = getAnalyticsReport(range);
    const google = r.sources.find((s) => s.source === "Google")!;
    const facebook = r.sources.find((s) => s.source === "Facebook")!;
    expect(google).toMatchObject({ visitors: 2, waPeople: 1, quotes: 0 });
    expect(facebook).toMatchObject({ visitors: 1, waPeople: 1, quotes: 1 });
    expect(r.campaigns).toHaveLength(1);
    expect(r.campaigns[0]).toMatchObject({ campaign: "navidad", visitors: 1, waPeople: 1 });
  });

  test("resume botones, productos, búsquedas, filtros, horas y páginas", () => {
    seed({ day: "2026-12-10", hh: 9, visitor: "a" });
    seed({ day: "2026-12-10", hh: 21, visitor: "b", path: "/catalogo" });
    seed({ day: "2026-12-10", hh: 21, visitor: "c", path: "/catalogo" });
    seed({ day: "2026-12-10", visitor: "a", type: "event", name: "wa_click", props: { src: "hero" } });
    seed({ day: "2026-12-10", visitor: "b", type: "event", name: "wa_click", props: { src: "hero" } });
    seed({ day: "2026-12-10", visitor: "b", type: "event", name: "wa_click", props: { src: "nav" } });
    seed({ day: "2026-12-10", visitor: "b", type: "event", name: "add_to_cart", path: "/catalogo", props: { name: "Llavero Gato", qty: 10 } });
    seed({ day: "2026-12-10", visitor: "c", type: "event", name: "add_to_cart", path: "/catalogo", props: { name: "Llavero Gato", qty: 5 } });
    seed({ day: "2026-12-10", visitor: "c", type: "event", name: "search", path: "/catalogo", props: { q: "Perro" } });
    seed({ day: "2026-12-10", visitor: "b", type: "event", name: "search", path: "/catalogo", props: { q: "perro" } });
    seed({ day: "2026-12-10", visitor: "b", type: "event", name: "filter", path: "/catalogo", props: { value: "Anime" } });
    seed({ day: "2026-12-10", visitor: "a", type: "event", name: "engage", props: { secs: 30, scroll: 80 } });
    seed({ day: "2026-12-10", visitor: "x", type: "event", name: "engage", props: { secs: 90, scroll: 40 } });

    const r = getAnalyticsReport(range);
    expect(r.waButtons[0]).toMatchObject({ label: "hero", count: 2, people: 2 });
    expect(r.waButtons[1]).toMatchObject({ label: "nav", count: 1 });
    expect(r.products[0]).toMatchObject({ label: "Llavero Gato", count: 2, people: 2 });
    expect(r.searches).toHaveLength(1);
    expect(r.searches[0]).toMatchObject({ label: "perro", count: 2 });
    expect(r.filters[0]).toMatchObject({ label: "Anime", count: 1 });
    expect(r.hours[9]).toBe(1);
    expect(r.hours[21]).toBe(2);
    expect(r.hours.reduce((a, b) => a + b, 0)).toBe(3);
    const home = r.pages.find((p) => p.path === "/")!;
    const catalog = r.pages.find((p) => p.path === "/catalogo")!;
    expect(home).toMatchObject({ pageviews: 1, visitors: 1, avgSecs: 60, avgScroll: 60 });
    expect(catalog).toMatchObject({ pageviews: 2, visitors: 2 });
    expect(r.overview.avgSecs).toBe(60);
  });

  test("filtra por página y compara contra el periodo anterior", () => {
    seed({ day: "2026-12-10", visitor: "a" });
    seed({ day: "2026-12-10", visitor: "b", path: "/catalogo" });
    // periodo anterior (07 a 09)
    seed({ day: "2026-12-08", visitor: "p1", path: "/catalogo" });
    seed({ day: "2026-12-08", visitor: "p2", path: "/catalogo" });
    seed({ day: "2026-12-08", visitor: "p3" });

    const all = getAnalyticsReport(range);
    expect(all.overview.visitors).toBe(2);
    expect(all.previous.visitors).toBe(3);
    const catalog = getAnalyticsReport(range, "/catalogo");
    expect(catalog.overview.visitors).toBe(1);
    expect(catalog.previous.visitors).toBe(2);
  });

  test("lista los últimos contactos con su detalle", () => {
    seed({ day: "2026-12-10", hh: 10, visitor: "a", type: "event", name: "wa_click", props: { src: "nav" } });
    seed({ day: "2026-12-10", hh: 11, visitor: "b", type: "event", name: "quote_saved", path: "/catalogo", props: { pieces: 40, total: 1200 } });
    const recent = getAnalyticsReport(range).recent;
    expect(recent.map((r) => r.name)).toEqual(["quote_saved", "wa_click"]);
    expect(recent[0]!.detail).toContain("40 piezas");
    expect(recent[1]!.detail).toBe("nav");
  });

  test("un periodo sin datos devuelve ceros, no errores", () => {
    const r = getAnalyticsReport(range);
    expect(r.overview).toMatchObject({ pageviews: 0, visitors: 0, waPeople: 0, avgSecs: 0 });
    expect(r.funnel.every((s) => s.people === 0 && s.ofFirst === 0)).toBe(true);
    expect(r.pages).toEqual([]);
    expect(r.sources).toEqual([]);
  });

  test("usa el día local del negocio para agrupar", () => {
    // 03:00 UTC del día 11 = 21:00 del día 10 hora local (UTC−6).
    const info = localDayHour(Date.UTC(2026, 11, 11, 3, 0), HOURS());
    expect(info).toEqual({ day: "2026-12-10", hour: 21 });
  });

  test("purga lo que pasó el periodo de retención, una vez al día", () => {
    seed({ day: "2025-01-01", visitor: "viejo" });
    seed({ day: "2026-12-10", visitor: "nuevo" });
    expect(purgeOldAnalytics("2026-12-19")).toBe(1);
    expect(purgeOldAnalytics("2026-12-19")).toBe(0);
    const left = db.query(`SELECT visitor FROM analytics_events`).all() as { visitor: string }[];
    expect(left.map((r) => r.visitor)).toEqual(["nuevo"]);
  });
});

// ── Rutas ────────────────────────────────────────────────────────────────────

let AUTH: Record<string, string> = {};
beforeAll(async () => {
  const token = await signSession({ id: 0, username: "tester", role: "superusuario", exp: Date.now() + 3600_000 });
  AUTH = { cookie: `admin_session=${token}` };
});

const visit = (path: string, headers: Record<string, string> = {}) =>
  app.request(path, { headers: { "user-agent": DESKTOP_UA, "x-forwarded-for": "9.9.9.9", ...headers } });
const beacon = (payload: unknown, headers: Record<string, string> = {}) =>
  app.request("/api/e", {
    method: "POST",
    headers: { "user-agent": DESKTOP_UA, "x-forwarded-for": "9.9.9.9", "content-type": "text/plain", ...headers },
    body: typeof payload === "string" ? payload : JSON.stringify(payload),
  });
const rows = () => db.query(`SELECT * FROM analytics_events ORDER BY id`).all() as any[];

describe("recolección", () => {
  test("cuenta una visita al inicio y al catálogo, con origen y dispositivo", async () => {
    expect((await visit("/")).status).toBe(200);
    expect((await visit("/catalogo?utm_source=facebook&utm_campaign=Navidad", { referer: "https://l.facebook.com/" })).status).toBe(200);
    const r = rows();
    expect(r.map((x) => x.path)).toEqual(["/", "/catalogo"]);
    expect(r[0]).toMatchObject({ type: "pageview", device: "escritorio", browser: "Chrome", source: "Directo" });
    expect(r[1]).toMatchObject({ source: "Facebook", utm_source: "facebook", utm_campaign: "navidad" });
    expect(r[0].visitor).toBe(r[1].visitor);
    expect(JSON.stringify(r)).not.toContain("9.9.9.9");
  });

  test("no cuenta robots, administrador, 'No rastrear', rutas ajenas ni medición pausada", async () => {
    await visit("/", { "user-agent": "Googlebot/2.1 (+http://www.google.com/bot.html)" });
    await visit("/", { cookie: AUTH.cookie! });
    await visit("/", { dnt: "1" });
    await visit("/", { "sec-gpc": "1" });
    await visit("/no-existe");
    await visit("/robots.txt");
    expect(rows()).toHaveLength(0);
    updateConfig({ analytics_enabled: "0" });
    await visit("/");
    expect(rows()).toHaveLength(0);
  });

  test("el sitio incluye el script de medición y marca los botones de WhatsApp", async () => {
    const home = await (await visit("/")).text();
    expect(home).toContain("/api/e");
    expect(home).toContain("window.pkTrack");
    expect(home).toContain('data-wa="nav"');
    expect(home).toContain('data-wa="hero"');
    const catalog = await (await visit("/catalogo")).text();
    expect(catalog).toContain("pkTrack('add_to_cart'");
    expect(catalog).toContain("pkTrack('quote_modal'");
    expect(catalog).toContain("pkTrack('wa_open'");
    const privacy = await (await visit("/aviso-privacidad")).text();
    expect(privacy).toContain("Estadísticas anónimas del sitio");
    expect(privacy).toContain("window.pkTrack");
  });

  test("el receptor acepta eventos permitidos y los limpia", async () => {
    const res = await beacon({ n: "wa_click", p: "/", d: { src: "hero", extra: { x: 1 }, "mala clave": "x" } });
    expect(res.status).toBe(204);
    await beacon({ n: "add_to_cart", p: "/catalogo", d: { name: "Llavero\n<b>Gato</b>", qty: 5 } });
    const r = rows();
    expect(r).toHaveLength(2);
    expect(JSON.parse(r[0].props)).toEqual({ src: "hero" });
    expect(JSON.parse(r[1].props)).toEqual({ name: "Llavero b Gato /b", qty: 5 });
    expect(r[0]).toMatchObject({ type: "event", name: "wa_click", path: "/" });
  });

  test("el receptor descarta eventos desconocidos, rutas ajenas, texto roto, bots y cuerpos enormes", async () => {
    expect((await beacon({ n: "borrar_todo", p: "/" })).status).toBe(204);
    expect((await beacon({ n: "wa_click", p: "/admin/usuarios" })).status).toBe(204);
    expect((await beacon("{no es json")).status).toBe(204);
    expect((await beacon({ n: "wa_click", p: "/", d: { src: "x".repeat(5000) } })).status).toBe(204);
    expect((await beacon({ n: "wa_click", p: "/" }, { "user-agent": "bingbot/2.0 (+http://www.bing.com/bingbot.htm)" })).status).toBe(204);
    expect((await beacon({ n: "wa_click", p: "/" }, { cookie: AUTH.cookie! })).status).toBe(204);
    expect(rows()).toHaveLength(0);
  });

  test("el tiempo en la página se acota y se ignora si es cero", async () => {
    await beacon({ n: "engage", p: "/", d: { secs: 0, scroll: 50 } });
    await beacon({ n: "engage", p: "/", d: { secs: 99999, scroll: 500 } });
    const r = rows();
    expect(r).toHaveLength(1);
    expect(JSON.parse(r[0].props)).toEqual({ secs: 3600, scroll: 100 });
  });

  test("limita la cantidad de eventos por minuto desde la misma IP", async () => {
    for (let i = 0; i < 130; i++) await beacon({ n: "wa_click", p: "/", d: { src: "hero" } }, { "x-forwarded-for": "7.7.7.7" });
    expect(rows().length).toBe(120);
  });

  test("guardar una cotización registra quote_saved con piezas y total", async () => {
    const product = db.query(`SELECT id FROM products LIMIT 1`).get() as { id: number } | null;
    if (!product) return; // sin catálogo de prueba no hay nada que cotizar
    const res = await app.request("/api/quotes", {
      method: "POST",
      headers: { "user-agent": DESKTOP_UA, "x-forwarded-for": "8.8.4.4", "content-type": "application/json" },
      body: JSON.stringify({ customerName: "Prueba", postalCode: "78000", items: [{ productId: product.id, quantity: 12 }] }),
    });
    expect(res.status).toBe(200);
    const saved = rows().find((r) => r.name === "quote_saved");
    expect(saved).toBeTruthy();
    expect(JSON.parse(saved.props).pieces).toBe(12);
  });
});

describe("tablero de métricas", () => {
  test("exige sesión", async () => {
    const res = await app.request("/admin/metricas", { redirect: "manual" });
    expect(res.status).toBe(302);
    expect(res.headers.get("location")).toBe("/admin/login");
  });

  test("solo superusuario y admin pueden verlo", async () => {
    const token = await signSession({ id: 0, username: "ed", role: "editor", exp: Date.now() + 3600_000 });
    const res = await app.request("/admin/metricas", { headers: { cookie: `admin_session=${token}` }, redirect: "manual" });
    expect(res.status).not.toBe(200);
  });

  test("muestra el aviso de primer uso cuando no hay datos", async () => {
    const res = await app.request("/admin/metricas", { headers: AUTH });
    expect(res.status).toBe(200);
    const html = await res.text();
    expect(html).toContain("Métricas del sitio");
    expect(html).toContain("Todavía no hay datos");
    expect(html).toContain("Personas que entraron a cotizar por WhatsApp");
  });

  test("muestra números, embudo, gráfica y tablas con datos del día", async () => {
    const today = localDayHour(Date.now(), HOURS()).day;
    seed({ day: today, visitor: "a", source: "Google" });
    seed({ day: today, visitor: "a", path: "/catalogo" });
    seed({ day: today, visitor: "a", type: "event", name: "wa_click", props: { src: "hero" } });
    seed({ day: today, visitor: "a", type: "event", name: "add_to_cart", path: "/catalogo", props: { name: "Llavero <Gato>", qty: 3 } });
    seed({ day: today, visitor: "b", source: "Directo" });
    const res = await app.request("/admin/metricas?range=7", { headers: AUTH });
    const html = await res.text();
    expect(res.status).toBe(200);
    expect(html).not.toContain("Todavía no hay datos");
    expect(html).toContain("<svg");
    expect(html).toContain("Entraron al sitio");
    expect(html).toContain("Abrieron WhatsApp");
    expect(html).toContain("Portada");
    expect(html).toContain("Google");
    expect(html).toContain("Llavero &lt;Gato&gt;");
    expect(html).not.toContain("Llavero <Gato>");
  });

  test("acepta rango personalizado y filtro de página, e ignora valores raros", async () => {
    const ok = await app.request("/admin/metricas?range=custom&from=2026-01-01&to=2026-01-31&page=/catalogo", { headers: AUTH });
    expect(ok.status).toBe(200);
    expect(await ok.text()).toContain("Catálogo");
    const weird = await app.request("/admin/metricas?range=zzz&from=x&page=/admin", { headers: AUTH });
    expect(weird.status).toBe(200);
  });

  test("el menú de administración enlaza a las métricas", async () => {
    const html = await (await app.request("/admin/metricas", { headers: AUTH })).text();
    expect(html).toContain('href="/admin/metricas"');
  });

  test("se puede pausar, reanudar y borrar la medición", async () => {
    seed({ day: "2026-12-10", visitor: "a" });
    const post = (accion: string) =>
      app.request("/admin/metricas/estado", {
        method: "POST", redirect: "manual",
        headers: { ...AUTH, "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({ accion }).toString(),
      });
    expect((await post("pausar")).status).toBe(302);
    expect(getConfig().analytics_enabled).toBe("0");
    const paused = await (await app.request("/admin/metricas", { headers: AUTH })).text();
    expect(paused).toContain("La medición está en pausa");
    await post("reanudar");
    expect(getConfig().analytics_enabled).toBe("1");
    await post("borrar");
    expect(rows()).toHaveLength(0);
  });
});
