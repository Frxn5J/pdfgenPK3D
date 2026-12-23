import { randomBytes } from "node:crypto";
import { db } from "./client";
import { getConfig, updateConfig } from "./config";
import { loadWorkHours, localDateKey, localMinuteOfDay, type WorkHours } from "../lib/production-schedule";
import { ANALYTICS_RETENTION_DAYS, addDaysKey, daysBetween, pct, type DateRange } from "../lib/analytics";

export interface AnalyticsEventInput {
  ts: number;
  type: "pageview" | "event";
  name: string;
  path: string;
  visitor: string;
  device: string;
  browser: string;
  source: string;
  refHost: string;
  utmSource?: string;
  utmMedium?: string;
  utmCampaign?: string;
  props?: Record<string, string | number>;
}

export const analyticsEnabled = (config: Record<string, string> = getConfig()) => config.analytics_enabled !== "0";

/** Sal para el identificador anónimo del día. Se crea la primera vez que hace falta. */
export const getAnalyticsSalt = (config: Record<string, string> = getConfig()): string => {
  if (config.analytics_salt) return config.analytics_salt;
  const salt = randomBytes(16).toString("hex");
  updateConfig({ analytics_salt: salt });
  return salt;
};

/** Día y hora locales del negocio (mismo huso que el planificador de producción). */
export const localDayHour = (ms: number, hours: WorkHours) => ({
  day: localDateKey(ms, hours),
  hour: Math.floor(localMinuteOfDay(ms, hours) / 60),
});

export const recordEvent = (event: AnalyticsEventInput, hours: WorkHours = loadWorkHours(getConfig())) => {
  const { day, hour } = localDayHour(event.ts, hours);
  db.run(
    `INSERT INTO analytics_events (ts, day, hour, type, name, path, visitor, device, browser, source, ref_host, utm_source, utm_medium, utm_campaign, props)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      event.ts, day, hour, event.type, event.name, event.path, event.visitor, event.device, event.browser,
      event.source, event.refHost, event.utmSource || "", event.utmMedium || "", event.utmCampaign || "",
      JSON.stringify(event.props || {}),
    ],
  );
};

let lastPurgeDay = "";
/** Borra lo anterior al periodo de retención; corre como máximo una vez al día. */
export const purgeOldAnalytics = (today: string): number => {
  if (lastPurgeDay === today) return 0;
  lastPurgeDay = today;
  const cutoff = addDaysKey(today, -ANALYTICS_RETENTION_DAYS);
  const result = db.run(`DELETE FROM analytics_events WHERE day < ?`, [cutoff]);
  return Number(result.changes || 0);
};

export const clearAnalytics = () => db.run(`DELETE FROM analytics_events`);

// ── Consultas del tablero ────────────────────────────────────────────────────

export interface Overview {
  pageviews: number;
  visitors: number;
  catalogVisitors: number;
  waPeople: number;
  waClicks: number;
  quotesSaved: number;
  cartPeople: number;
  avgSecs: number;
}

export interface FunnelStep { key: string; label: string; people: number; ofFirst: number; ofPrev: number }
export interface DailyPoint { day: string; pageviews: number; visitors: number; wa: number }
export interface PageRow { path: string; pageviews: number; visitors: number; avgSecs: number; avgScroll: number; waPeople: number }
export interface SourceRow { source: string; visitors: number; waPeople: number; quotes: number }
export interface CampaignRow { campaign: string; source: string; medium: string; visitors: number; waPeople: number }
export interface CountRow { label: string; count: number; people: number }
export interface RecentRow { ts: number; name: string; path: string; device: string; source: string; detail: string }

export interface AnalyticsReport {
  range: DateRange;
  pathFilter: string;
  overview: Overview;
  previous: Overview;
  daily: DailyPoint[];
  hours: number[];
  funnel: FunnelStep[];
  pages: PageRow[];
  sources: SourceRow[];
  campaigns: CampaignRow[];
  devices: CountRow[];
  browsers: CountRow[];
  waButtons: CountRow[];
  products: CountRow[];
  searches: CountRow[];
  filters: CountRow[];
  features: CountRow[];
  recent: RecentRow[];
  totalEvents: number;
}

const scope = (from: string, to: string, path: string) => ({
  where: `day BETWEEN ? AND ?${path ? " AND path = ?" : ""}`,
  args: path ? [from, to, path] : [from, to],
});

const one = <T>(sql: string, args: (string | number)[]): T => db.query(sql).get(...args) as T;
const all = <T>(sql: string, args: (string | number)[]): T[] => db.query(sql).all(...args) as T[];

const people = (from: string, to: string, path: string, condition: string): number => {
  const s = scope(from, to, path);
  return one<{ n: number }>(`SELECT COUNT(DISTINCT day || visitor) AS n FROM analytics_events WHERE ${s.where} AND ${condition}`, s.args).n || 0;
};

const WA_NAMES = `name IN ('wa_click','wa_open')`;

export const getOverview = (from: string, to: string, path = ""): Overview => {
  const s = scope(from, to, path);
  const pv = one<{ views: number; people: number }>(
    `SELECT COUNT(*) AS views, COUNT(DISTINCT day || visitor) AS people FROM analytics_events WHERE ${s.where} AND type = 'pageview'`, s.args,
  );
  const waClicks = one<{ n: number }>(`SELECT COUNT(*) AS n FROM analytics_events WHERE ${s.where} AND ${WA_NAMES}`, s.args).n || 0;
  const secs = one<{ avg: number | null }>(
    `SELECT AVG(json_extract(props, '$.secs')) AS avg FROM analytics_events WHERE ${s.where} AND name = 'engage'`, s.args,
  ).avg;
  return {
    pageviews: pv.views || 0,
    visitors: pv.people || 0,
    catalogVisitors: people(from, to, path, `type = 'pageview' AND path = '/catalogo'`),
    waPeople: people(from, to, path, WA_NAMES),
    waClicks,
    quotesSaved: one<{ n: number }>(`SELECT COUNT(*) AS n FROM analytics_events WHERE ${s.where} AND name = 'quote_saved'`, s.args).n || 0,
    cartPeople: people(from, to, path, `name = 'add_to_cart'`),
    avgSecs: Math.round(secs || 0),
  };
};

const group = (from: string, to: string, path: string, name: string, prop: string, limit = 10, lower = false): CountRow[] => {
  const s = scope(from, to, path);
  const expr = `json_extract(props, '$.${prop}')`;
  const key = lower ? `lower(${expr})` : expr;
  return all<{ label: string; count: number; people: number }>(
    `SELECT ${key} AS label, COUNT(*) AS count, COUNT(DISTINCT day || visitor) AS people
     FROM analytics_events WHERE ${s.where} AND name = ? AND ${expr} IS NOT NULL AND ${expr} <> ''
     GROUP BY label ORDER BY count DESC, label LIMIT ${limit}`,
    [...s.args, name],
  );
};

const distribution = (from: string, to: string, path: string, column: "device" | "browser"): CountRow[] => {
  const s = scope(from, to, path);
  return all<{ label: string; count: number; people: number }>(
    `SELECT ${column} AS label, COUNT(*) AS count, COUNT(DISTINCT day || visitor) AS people
     FROM analytics_events WHERE ${s.where} AND type = 'pageview' GROUP BY ${column} ORDER BY people DESC, count DESC LIMIT 8`,
    s.args,
  );
};

const buildFunnel = (from: string, to: string, path: string): FunnelStep[] => {
  const steps: Array<[string, string, string]> = [
    ["visit", "Entraron al sitio", `type = 'pageview'`],
    ["catalog", "Vieron el catálogo", `type = 'pageview' AND path = '/catalogo'`],
    ["cart", "Agregaron un producto", `name = 'add_to_cart'`],
    ["modal", "Pidieron cotizar (llenan sus datos)", `name = 'quote_modal'`],
    ["saved", "Cotización guardada", `name = 'quote_saved'`],
    ["wa", "Abrieron WhatsApp (cualquier botón)", WA_NAMES],
  ];
  const counts = steps.map(([, , cond]) => people(from, to, path, cond));
  const first = counts[0] || 0;
  return steps.map(([key, label], i) => ({
    key, label, people: counts[i]!,
    ofFirst: pct(counts[i]!, first),
    ofPrev: i === 0 ? 100 : pct(counts[i]!, counts[i - 1]!),
  }));
};

export const getAnalyticsReport = (range: DateRange, pathFilter = ""): AnalyticsReport => {
  const { from, to } = range;
  const s = scope(from, to, pathFilter);

  const overview = getOverview(from, to, pathFilter);
  const previous = getOverview(range.prevFrom, range.prevTo, pathFilter);

  const dailyRows = all<{ day: string; views: number; people: number; wa: number }>(
    `SELECT day,
            SUM(type = 'pageview') AS views,
            COUNT(DISTINCT CASE WHEN type = 'pageview' THEN visitor END) AS people,
            COUNT(DISTINCT CASE WHEN ${WA_NAMES} THEN visitor END) AS wa
     FROM analytics_events WHERE ${s.where} GROUP BY day`,
    s.args,
  );
  const byDay = new Map(dailyRows.map((r) => [r.day, r]));
  const daily: DailyPoint[] = [];
  for (let i = 0, n = daysBetween(from, to); i <= n; i++) {
    const day = addDaysKey(from, i);
    const r = byDay.get(day);
    daily.push({ day, pageviews: r?.views || 0, visitors: r?.people || 0, wa: r?.wa || 0 });
  }

  const hours = new Array<number>(24).fill(0);
  for (const r of all<{ hour: number; n: number }>(
    `SELECT hour, COUNT(*) AS n FROM analytics_events WHERE ${s.where} AND type = 'pageview' GROUP BY hour`, s.args,
  )) hours[r.hour] = r.n;

  const pages = all<PageRow>(
    `SELECT p.path AS path, p.views AS pageviews, p.people AS visitors,
            COALESCE(ROUND(e.secs), 0) AS avgSecs, COALESCE(ROUND(e.scroll), 0) AS avgScroll,
            COALESCE(w.people, 0) AS waPeople
     FROM (SELECT path, COUNT(*) AS views, COUNT(DISTINCT day || visitor) AS people
           FROM analytics_events WHERE ${s.where} AND type = 'pageview' GROUP BY path) p
     LEFT JOIN (SELECT path, AVG(json_extract(props, '$.secs')) AS secs, AVG(json_extract(props, '$.scroll')) AS scroll
                FROM analytics_events WHERE ${s.where} AND name = 'engage' GROUP BY path) e ON e.path = p.path
     LEFT JOIN (SELECT path, COUNT(DISTINCT day || visitor) AS people
                FROM analytics_events WHERE ${s.where} AND ${WA_NAMES} GROUP BY path) w ON w.path = p.path
     ORDER BY p.views DESC`,
    [...s.args, ...s.args, ...s.args],
  );

  const sources = all<SourceRow>(
    `WITH fpv AS (
       SELECT day, visitor, source, MIN(ts) AS t FROM analytics_events WHERE ${s.where} AND type = 'pageview' GROUP BY day, visitor
     ), wa AS (
       SELECT DISTINCT day, visitor FROM analytics_events WHERE ${s.where} AND ${WA_NAMES}
     ), q AS (
       SELECT DISTINCT day, visitor FROM analytics_events WHERE ${s.where} AND name = 'quote_saved'
     )
     SELECT fpv.source AS source, COUNT(*) AS visitors,
            SUM(CASE WHEN wa.visitor IS NOT NULL THEN 1 ELSE 0 END) AS waPeople,
            SUM(CASE WHEN q.visitor IS NOT NULL THEN 1 ELSE 0 END) AS quotes
     FROM fpv
     LEFT JOIN wa ON wa.day = fpv.day AND wa.visitor = fpv.visitor
     LEFT JOIN q ON q.day = fpv.day AND q.visitor = fpv.visitor
     GROUP BY fpv.source ORDER BY visitors DESC, source LIMIT 12`,
    [...s.args, ...s.args, ...s.args],
  );

  const campaigns = all<CampaignRow>(
    `WITH fpv AS (
       SELECT day, visitor, utm_campaign, utm_source, utm_medium, MIN(ts) AS t FROM analytics_events
       WHERE ${s.where} AND type = 'pageview' AND utm_campaign <> '' GROUP BY day, visitor
     ), wa AS (
       SELECT DISTINCT day, visitor FROM analytics_events WHERE ${s.where} AND ${WA_NAMES}
     )
     SELECT fpv.utm_campaign AS campaign, fpv.utm_source AS source, fpv.utm_medium AS medium,
            COUNT(*) AS visitors, SUM(CASE WHEN wa.visitor IS NOT NULL THEN 1 ELSE 0 END) AS waPeople
     FROM fpv LEFT JOIN wa ON wa.day = fpv.day AND wa.visitor = fpv.visitor
     GROUP BY fpv.utm_campaign, fpv.utm_source, fpv.utm_medium ORDER BY visitors DESC LIMIT 10`,
    [...s.args, ...s.args],
  );

  const recent = all<{ ts: number; name: string; path: string; device: string; source: string; props: string }>(
    `SELECT ts, name, path, device, source, props FROM analytics_events
     WHERE ${s.where} AND name IN ('wa_click','wa_open','quote_saved') ORDER BY ts DESC, id DESC LIMIT 15`,
    s.args,
  ).map((r) => {
    let props: Record<string, unknown> = {};
    try { props = JSON.parse(r.props); } catch {}
    const detail = r.name === "quote_saved"
      ? `${props.pieces ?? "?"} piezas${props.total ? ` · $${Number(props.total).toLocaleString("es-MX")}` : ""}`
      : String(props.src || "sitio");
    return { ts: r.ts, name: r.name, path: r.path, device: r.device, source: r.source, detail };
  });

  return {
    range, pathFilter, overview, previous, daily, hours,
    funnel: buildFunnel(from, to, pathFilter),
    pages, sources, campaigns,
    devices: distribution(from, to, pathFilter, "device"),
    browsers: distribution(from, to, pathFilter, "browser"),
    waButtons: group(from, to, pathFilter, "wa_click", "src", 12),
    products: group(from, to, pathFilter, "add_to_cart", "name", 12),
    searches: group(from, to, pathFilter, "search", "q", 12, true),
    filters: group(from, to, pathFilter, "filter", "value", 10),
    features: group(from, to, pathFilter, "feat_click", "name", 10),
    recent,
    totalEvents: one<{ n: number }>(`SELECT COUNT(*) AS n FROM analytics_events`, []).n || 0,
  };
};
