import type { Hono } from "hono";
import { getConfig, updateConfig } from "../db/config";
import {
  getFilaments, getPrinters, getQuote, getQuoteFilaments, getQuoteItemsWithProducts, getQuotes,
  type Printer, type Quote,
} from "../db/quotes";
import {
  type ProductionAssignment, type ProductionBatch, type ProductionBlock, type ProductionJob, type ProductionLine,
  addBlock, createProductionJob, deleteBatch, endBlockNow, extendBatch, getBlocks, removeBlock, unstartBatch, updateBatch, finishBatch, getAllBatches, getAssignments, getBatchesForJob, getJobByQuote, getLines,
  getLiveJobs, getQuotesToPlan, moveJob, postponeBatch, printerBacklogMinutes, removeJob, replanJob, replanProduction, startBatch,
  type LineInput, type LinePlanInput, type PrinterOption,
} from "../db/production";
import {
  type WorkHours, WORK_HOURS_CONFIG_KEY, addDays, formatClock, formatDayClock, formatDuration, formatHHMM, fromLocal,
  loadWorkHours, localDateKey, localDayStart, localMinuteOfDay, parseHHMM, serializeWorkHours, weekdayName,
} from "../lib/production-schedule";
import { type SessionData, requireRole } from "../lib/session";
import { escapeHtml, formString, formStringArray } from "../lib/html";
import { money, quoteFolio } from "../lib/formatting";
import { renderShipmentSection } from "./shipment-admin";

const MIN = 60_000;
const EDIT_ROLES = ["superusuario", "admin", "editor"] as const;
const JOB_COLORS = ["#0f766e", "#6d28d9", "#be185d", "#b45309", "#1d4ed8", "#4d7c0f", "#c2410c", "#0e7490"];

type Layout = (title: string, content: string, session?: SessionData) => string;

const esc = (value: unknown) => escapeHtml(String(value ?? ""));
const num = (value: unknown, fallback = 0) => {
  const n = Number.parseFloat(String(value ?? "").replace(",", "."));
  return Number.isFinite(n) ? n : fallback;
};

// ── Datos de un pedido ───────────────────────────────────────────────────────

interface QuoteLineBasics { itemId: number; name: string; quantity: number; gPerPiece: number; minPerPiece: number }

interface QuoteBasics {
  quote: Quote;
  pieces: number;
  gPerPiece: number;
  minPerPiece: number;
  lines: QuoteLineBasics[];
}

const quoteBasics = (quote: Quote): QuoteBasics => {
  const items = getQuoteItemsWithProducts(quote.id);
  const lines: QuoteLineBasics[] = items.map((item) => ({
    itemId: item.id,
    name: item.product_name,
    quantity: item.quantity,
    gPerPiece: item.override_filament_grams ?? item.product_filament_grams ?? 0,
    minPerPiece: item.override_print_time_mins ?? item.product_print_time_mins ?? 0,
  }));
  const pieces = lines.reduce((s, l) => s + l.quantity, 0) || quote.total_pieces;
  const grams = lines.reduce((s, l) => s + l.quantity * l.gPerPiece, 0);
  const mins = lines.reduce((s, l) => s + l.quantity * l.minPerPiece, 0);
  return {
    quote, pieces, lines,
    gPerPiece: pieces > 0 ? grams / pieces : 0,
    minPerPiece: pieces > 0 ? mins / pieces : 0,
  };
};

// ── Tablero ──────────────────────────────────────────────────────────────────

interface Question {
  kind: "finished" | "started";
  batch: ProductionBatch;
  job: ProductionJob;
  quote: Quote;
  printer: Printer;
  total: number;
  due: number;
}

interface Board {
  now: number;
  hours: WorkHours;
  printers: Printer[];
  jobs: { job: ProductionJob; quote: Quote; lines: ProductionLine[]; assignments: ProductionAssignment[]; batches: ProductionBatch[]; color: string }[];
  lineName: Map<number, string>;
  blocks: ProductionBlock[];
  toPlan: QuoteBasics[];
  questions: Question[];
  batchesByPrinter: Map<number, ProductionBatch[]>;
}

const iso = (value: string | null) => (value ? Date.parse(value) : NaN);

const buildBoard = (now: number): Board => {
  const hours = loadWorkHours(getConfig());
  const printers = getPrinters();
  const jobsRaw = getLiveJobs();
  const jobs = jobsRaw.map((job, index) => ({
    job,
    quote: getQuote(job.quote_id)!,
    lines: getLines(job.id),
    assignments: getAssignments(job.id, true),
    batches: getBatchesForJob(job.id),
    color: JOB_COLORS[index % JOB_COLORS.length]!,
  }));
  const liveIds = new Set(jobs.map((j) => j.job.id));
  const all = getAllBatches().filter((b) => liveIds.has(b.job_id));
  const batchesByPrinter = new Map<number, ProductionBatch[]>();
  for (const b of all) {
    const list = batchesByPrinter.get(b.printer_id) || [];
    list.push(b);
    batchesByPrinter.set(b.printer_id, list);
  }
  const jobById = new Map(jobs.map((j) => [j.job.id, j]));
  const questions: Question[] = [];
  const blocksNow = getBlocks(now);
  for (const printer of printers) {
    const mine = batchesByPrinter.get(printer.id) || [];
    const printing = mine.find((b) => b.status === "printing");
    if (printing) {
      const end = iso(printing.started_at) + printing.est_minutes * MIN;
      const owner = jobById.get(printing.job_id);
      if (owner && now >= end) questions.push({ kind: "finished", batch: printing, job: owner.job, quote: owner.quote, printer, total: mine.filter((b) => b.job_id === printing.job_id).length, due: end });
      continue;
    }
    const next = mine
      .filter((b) => b.status === "planned" && b.planned_start)
      .sort((a, b) => iso(a.planned_start) - iso(b.planned_start) || a.id - b.id)[0];
    const occupied = blocksNow.some((x) => x.printer_id === printer.id && iso(x.start_at) <= now && iso(x.end_at) > now);
    if (!occupied && next && iso(next.planned_start) <= now && !(next.hold_until && iso(next.hold_until) > now)) {
      const owner = jobById.get(next.job_id);
      if (owner) questions.push({ kind: "started", batch: next, job: owner.job, quote: owner.quote, printer, total: mine.filter((b) => b.job_id === next.job_id).length, due: iso(next.planned_start) });
    }
  }
  const toPlan = getQuotesToPlan().map((id) => getQuote(id)).filter((q): q is Quote => !!q).map(quoteBasics);
  const lineName = new Map<number, string>();
  for (const j of jobs) for (const l of j.lines) lineName.set(l.id, l.name);
  return { now, hours, printers, jobs, lineName, blocks: getBlocks(now), toPlan, questions, batchesByPrinter };
};

// ── Piezas de interfaz ───────────────────────────────────────────────────────

const PLANNER_CSS = `
<style>
  .pp { --ink:#0f172a; --ink2:#334155; --mut:#566377; --line:#e2e8f0; --soft:#f8fafc; --ok:#15803d; --okbg:#dcfce7; --warn:#92400e; --warnbg:#fef3c7; --bad:#b91c1c; --badbg:#fee2e2; --info:#075985; --infobg:#e0f2fe; --r:14px; font-family:inherit; color:var(--ink); }
  .pp *, .pp *::before, .pp *::after { box-sizing:border-box; }
  .pp h1, .pp h2, .pp h3 { font-family:inherit; letter-spacing:-.02em; margin:0; }
  .pp p { margin:0; }
  .pp-h1 { font-size:28px; font-weight:800; line-height:1.1; color:var(--ink); }
  .pp-h2 { font-size:16px; font-weight:800; color:var(--ink); }
  .pp-muted { color:var(--mut); font-size:13px; line-height:1.5; }
  .pp-sub { color:var(--mut); font-size:14px; margin-top:6px; max-width:62ch; }
  .pp-head { display:flex; flex-wrap:wrap; align-items:flex-end; justify-content:space-between; gap:16px; margin-bottom:20px; }
  .pp-head-actions { display:flex; flex-wrap:wrap; gap:10px; align-items:center; }
  .pp-card { background:#fff; border:1px solid var(--line); border-radius:var(--r); box-shadow:0 1px 2px rgba(15,23,42,.05); }
  .pp-panel { background:#fff; border:1px solid var(--line); border-radius:18px; box-shadow:0 1px 2px rgba(15,23,42,.05); overflow:hidden; }
  .pp-panel-h { display:flex; flex-wrap:wrap; align-items:center; justify-content:space-between; gap:12px; padding:16px 20px; border-bottom:1px solid var(--line); }
  .pp-btn { display:inline-flex; align-items:center; justify-content:center; gap:8px; min-height:40px; padding:0 16px; border-radius:10px; font:inherit; font-size:13.5px; font-weight:700; border:1px solid transparent; cursor:pointer; text-decoration:none; background:var(--ink); color:#fff; white-space:nowrap; }
  .pp-btn:hover { background:#1e293b; }
  .pp-btn.ok { background:#15803d; } .pp-btn.ok:hover { background:#166534; }
  .pp-btn.ghost { background:#fff; color:var(--ink); border-color:#cbd5e1; } .pp-btn.ghost:hover { background:var(--soft); border-color:#94a3b8; }
  .pp-btn.warn { background:#fff; color:var(--warn); border-color:#fcd34d; } .pp-btn.warn:hover { background:#fffbeb; }
  .pp-btn.bad { background:#fff; color:var(--bad); border-color:#fecaca; } .pp-btn.bad:hover { background:#fef2f2; }
  .pp-btn.sm { min-height:34px; padding:0 12px; font-size:12.5px; border-radius:8px; }
  .pp-btn[disabled] { opacity:.45; cursor:not-allowed; }
  .pp-in { min-height:40px; width:100%; border:1px solid #cbd5e1; border-radius:10px; padding:0 12px; font:inherit; font-size:14px; background:#fff; color:var(--ink); }
  .pp :focus-visible { outline:3px solid #22c55e; outline-offset:2px; }
  .pp-lbl { display:block; font-size:12px; font-weight:700; color:var(--ink2); }
  .pp-lbl .pp-in { margin-top:6px; }
  .pp-chip { display:inline-flex; align-items:center; gap:6px; height:24px; padding:0 10px; border-radius:99px; font-size:12px; font-weight:700; background:#f1f5f9; color:var(--ink2); white-space:nowrap; }
  .pp-chip::before { content:""; width:7px; height:7px; border-radius:50%; background:currentColor; }
  .pp-chip.on { background:var(--okbg); color:var(--ok); } .pp-chip.wait { background:var(--warnbg); color:var(--warn); }
  .pp-chip.free { background:var(--infobg); color:var(--info); } .pp-chip.ask { background:var(--badbg); color:var(--bad); }
  .pp-bar { height:8px; border-radius:99px; background:#e2e8f0; overflow:hidden; display:flex; }
  .pp-bar i { display:block; height:100%; background:#22c55e; } .pp-bar i.scrap { background:#f87171; }
  .pp-dot { display:inline-block; width:10px; height:10px; border-radius:3px; margin-right:6px; vertical-align:-1px; }
  .pp-tabs { display:inline-flex; gap:4px; padding:4px; background:#e2e8f0; border-radius:12px; flex-wrap:wrap; margin-bottom:20px; }
  .pp-tab { display:inline-flex; align-items:center; gap:8px; min-height:38px; padding:0 16px; border-radius:9px; font-size:13.5px; font-weight:700; color:#475569; text-decoration:none; }
  .pp-tab[aria-current] { background:#fff; color:var(--ink); box-shadow:0 1px 2px rgba(15,23,42,.15); }
  .pp-tab .n { background:var(--ink); color:#fff; border-radius:99px; font-size:11px; padding:2px 7px; }
  .pp-seg { display:inline-flex; gap:2px; padding:3px; background:#f1f5f9; border-radius:10px; }
  .pp-seg a { display:inline-flex; align-items:center; min-height:32px; padding:0 12px; border-radius:7px; font-size:12.5px; font-weight:700; color:var(--mut); text-decoration:none; }
  .pp-seg a[aria-current] { background:#fff; color:var(--ink); box-shadow:0 1px 2px rgba(15,23,42,.15); }

  /* resumen del día */
  .pp-stats { display:grid; grid-template-columns:repeat(4,minmax(0,1fr)); gap:14px; margin-bottom:20px; }
  .pp-stat { padding:16px 18px; }
  .pp-stat small { display:block; font-size:12.5px; font-weight:700; color:var(--mut); }
  .pp-stat b { display:block; margin-top:6px; font-size:24px; font-weight:800; letter-spacing:-.03em; line-height:1.1; }
  .pp-stat span { display:block; margin-top:4px; font-size:12.5px; color:var(--mut); }

  /* preguntas */
  .pp-attn { margin-bottom:20px; border:1px solid #fcd34d; background:#fffbeb; border-radius:18px; padding:16px; }
  .pp-attn-grid { display:grid; grid-template-columns:repeat(auto-fit,minmax(340px,1fr)); gap:12px; margin-top:12px; }
  .pp-ask { background:#fff; border:1px solid #fde68a; border-radius:14px; padding:14px; display:grid; gap:10px; align-content:start; }
  .pp-ask-top { display:flex; justify-content:space-between; gap:8px; align-items:center; }
  .pp-ask-q { font-size:15px; font-weight:800; line-height:1.3; }
  .pp-ask-row { display:flex; flex-wrap:wrap; gap:8px; align-items:center; }
  .pp-ask details > summary { list-style:none; cursor:pointer; font-size:12.5px; font-weight:700; color:var(--info); text-decoration:underline; }
  .pp-ask details > summary::-webkit-details-marker { display:none; }
  .pp-ask details form { margin-top:10px; display:flex; flex-wrap:wrap; gap:10px; align-items:end; background:var(--soft); border-radius:10px; padding:10px; }

  /* tablero principal */
  .pp-main { display:grid; grid-template-columns:minmax(0,1fr) 380px; gap:20px; align-items:start; }
  .pp-orders { display:grid; gap:20px; }
  .pp-orders-list { display:grid; gap:10px; padding:14px; }
  .pp-job { position:relative; width:100%; text-align:left; font:inherit; color:inherit; background:#fff; border:1px solid var(--line); border-left:5px solid var(--c, #0f766e); border-radius:12px; padding:12px 14px; cursor:pointer; display:grid; gap:8px; }
  .pp-job:hover { border-color:#94a3b8; border-left-color:var(--c, #0f766e); background:var(--soft); }
  .pp-job-top { display:flex; justify-content:space-between; gap:8px; align-items:baseline; }
  .pp-job-top b { font-size:15px; font-weight:800; } .pp-job-top span { font-size:12.5px; color:var(--mut); }
  .pp-job-meta { display:flex; flex-wrap:wrap; gap:6px 12px; font-size:12.5px; color:var(--mut); }
  .pp-todo { border:1px dashed #94a3b8; border-radius:12px; padding:12px 14px; display:grid; gap:8px; background:#fff; }
  .pp-empty { padding:28px 18px; text-align:center; color:var(--mut); font-size:13.5px; }
  .pp-empty b { display:block; color:var(--ink); font-size:14.5px; margin-bottom:4px; }

  /* línea de tiempo */
  .pp-time { display:grid; grid-template-columns:230px minmax(0,1fr); }
  .pp-lanes { border-right:1px solid var(--line); background:#fff; position:relative; z-index:2; }
  .pp-lane-head { height:52px; border-bottom:1px solid var(--line); display:flex; align-items:flex-end; padding:0 16px 8px; font-size:12px; font-weight:700; color:var(--mut); }
  .pp-lane { height:112px; border-bottom:1px solid var(--line); padding:10px 14px; display:grid; align-content:center; gap:4px; overflow:hidden; }
  .pp-lane:last-child, .pp-trackrow:last-child { border-bottom:0; }
  .pp-lane-name { display:flex; justify-content:space-between; align-items:center; gap:8px; font-weight:800; font-size:14px; }
  .pp-lane small { font-size:12px; color:var(--mut); line-height:16px; min-height:16px; white-space:nowrap; overflow:hidden; text-overflow:ellipsis; }
  .pp-lane > * { min-height:0; flex-shrink:0; }
  .pp-scroll { overflow-x:auto; position:relative; }
  .pp-canvas { position:relative; }
  .pp-axis-day { position:absolute; top:0; height:26px; border-left:1px solid var(--line); padding:6px 8px 0; font-size:12px; font-weight:800; color:var(--ink2); }
  .pp-axis-hour { position:absolute; top:26px; height:26px; border-left:1px solid #edf2f7; padding:6px 0 0 5px; font-size:11px; font-weight:600; color:var(--mut); }
  .pp-trackrow { position:relative; height:112px; border-bottom:1px solid var(--line); }
  .pp-gridline { position:absolute; top:0; bottom:0; width:1px; background:#edf2f7; }
  .pp-daymark { position:absolute; top:0; bottom:0; width:1px; background:var(--line); }
  .pp-off { position:absolute; top:0; bottom:0; background:repeating-linear-gradient(135deg, rgba(148,163,184,.14) 0 6px, rgba(148,163,184,.05) 6px 12px); }
  .pp-now { position:absolute; top:0; bottom:0; width:2px; background:#ef4444; z-index:4; pointer-events:none; }
  .pp-now::before { content:"ahora"; position:absolute; top:28px; left:4px; font-size:10px; font-weight:800; color:#fff; background:#ef4444; padding:1px 6px; border-radius:5px; }
  .pp-b { position:absolute; top:12px; bottom:12px; border-radius:10px; padding:6px 10px; font:inherit; font-size:12.5px; font-weight:800; line-height:1.25; text-align:left; overflow:hidden; white-space:nowrap; z-index:2; cursor:pointer; color:var(--ink); border:2px dashed var(--c); background:color-mix(in srgb, var(--c) 14%, #fff); }
  .pp-b:hover { filter:brightness(.96); box-shadow:0 4px 12px rgba(15,23,42,.18); z-index:3; }
  .pp-b small { display:block; font-size:11px; font-weight:600; opacity:.85; overflow:hidden; text-overflow:ellipsis; }
  .pp-b.printing { color:#fff; border:2px solid var(--c); background:var(--c) repeating-linear-gradient(135deg, rgba(255,255,255,.16) 0 8px, transparent 8px 16px); }
  .pp-b.done { color:#475569; border:1px solid #cbd5e1; background:#e2e8f0; }
  .pp-b.failed { color:var(--bad); border:1px solid #fecaca; background:repeating-linear-gradient(135deg, #fee2e2 0 6px, #fff 6px 12px); }
  .pp-b.blocked { color:#334155; border:1px solid #94a3b8; background:repeating-linear-gradient(45deg, #e2e8f0 0 8px, #cbd5e1 8px 16px); cursor:default; }
  .pp-b.cl { border-top-left-radius:0; border-bottom-left-radius:0; } .pp-b.cr { border-top-right-radius:0; border-bottom-right-radius:0; }
  @media (prefers-reduced-motion: no-preference) { .pp-b.printing { animation:pp-stripes 3s linear infinite; background-size:auto, 22px 22px; } @keyframes pp-stripes { to { background-position:0 0, 22px 0; } } }
  .pp-legend { display:flex; flex-wrap:wrap; gap:6px 16px; padding:12px 20px; border-top:1px solid var(--line); font-size:12.5px; color:var(--mut); }

  /* lista */
  .pp-table { width:100%; border-collapse:collapse; font-size:13.5px; }
  .pp-table th { text-align:left; font-size:12px; font-weight:700; color:var(--mut); padding:10px 16px; background:var(--soft); border-bottom:1px solid var(--line); white-space:nowrap; }
  .pp-table td { padding:12px 16px; border-bottom:1px solid var(--line); vertical-align:middle; }
  .pp-table tr:last-child td { border-bottom:0; }
  .pp-table tr.now td { background:#fff7ed; }

  /* ventanas */
  dialog.pp-dialog { border:0; border-radius:20px; padding:0; width:min(680px,94vw); max-height:90vh; box-shadow:0 30px 80px rgba(15,23,42,.45); color:var(--ink); font-family:inherit; }
  dialog.pp-dialog::backdrop { background:rgba(15,23,42,.55); }
  .pp-dlg-head { display:flex; justify-content:space-between; align-items:flex-start; gap:12px; padding:20px 22px 14px; border-bottom:1px solid var(--line); position:sticky; top:0; background:#fff; z-index:2; }
  .pp-dlg-body { padding:18px 22px 22px; display:grid; gap:18px; }
  .pp-x { width:36px; height:36px; border-radius:10px; border:1px solid var(--line); background:#fff; cursor:pointer; font-size:18px; line-height:1; color:var(--mut); flex:none; }
  .pp-x:hover { background:var(--soft); }
  .pp-sec { display:grid; gap:10px; }
  .pp-sec > h3 { font-size:13px; font-weight:800; color:var(--ink2); }
  .pp-fields { display:grid; grid-template-columns:repeat(3,minmax(0,1fr)); gap:12px; }
  .pp-brow { display:flex; justify-content:space-between; gap:10px; align-items:center; padding:10px 12px; border:1px solid var(--line); border-radius:10px; font-size:13px; }
  .pp-menu { position:relative; }
  .pp-menu > summary { list-style:none; } .pp-menu > summary::-webkit-details-marker { display:none; }
  .pp-menu-list { position:absolute; right:0; top:calc(100% + 6px); min-width:300px; background:#fff; border:1px solid var(--line); border-radius:12px; box-shadow:0 20px 40px -10px rgba(15,23,42,.35); padding:6px; z-index:30; }
  .pp-menu-list a { display:flex; justify-content:space-between; gap:12px; padding:10px 12px; border-radius:8px; color:var(--ink); text-decoration:none; font-size:13.5px; font-weight:700; }
  .pp-menu-list a:hover { background:#f1f5f9; }
  @media (max-width:1180px) { .pp-main { grid-template-columns:minmax(0,1fr); } .pp-stats { grid-template-columns:repeat(2,minmax(0,1fr)); } }
  @media (max-width:720px) { .pp-time { grid-template-columns:150px minmax(0,1fr); } .pp-fields { grid-template-columns:minmax(0,1fr); } .pp-h1 { font-size:24px; } }
</style>`;

export const renderProductionTabs = (current: string, counts: { unpaid: number; finished: number; toAsk?: number }) => `
  <nav class="pp-tabs" aria-label="Secciones de producción">
    <a class="pp-tab" href="/admin/production?tab=cronograma"${current === "cronograma" ? ' aria-current="page"' : ""}>Cronograma${counts.toAsk ? `<span class="n" style="background:#dc2626">${counts.toAsk}</span>` : ""}</a>
    <a class="pp-tab" href="/admin/production?tab=pagos"${current === "pagos" ? ' aria-current="page"' : ""}>Pendientes de pago <span class="n">${counts.unpaid}</span></a>
    <a class="pp-tab" href="/admin/production?tab=finalizadas"${current === "finalizadas" ? ' aria-current="page"' : ""}>Finalizadas <span class="n">${counts.finished}</span></a>
  </nav>`;

const agoSelect = (name = "ago", label = "¿Cuándo pasó?", full = false) => `
  <select name="${name}" class="pp-in"${full ? "" : ' style="width:auto"'} aria-label="${label}">
    <option value="0">Ahora mismo</option><option value="10">Hace 10 min</option><option value="20">Hace 20 min</option>
    <option value="30">Hace 30 min</option><option value="60">Hace 1 h</option><option value="120">Hace 2 h</option>
    <option value="240">Hace 4 h</option><option value="480">Hace 8 h</option>
  </select>`;

const hidden = (back: string) => `<input type="hidden" name="return_to" value="${esc(back)}">`;

// ── Preguntas ────────────────────────────────────────────────────────────────

const renderQuestion = (q: Question, board: Board, back: string) => {
  const { hours } = board;
  const folio = quoteFolio(q.quote);
  const lineName = board.lineName.get(q.batch.line_id);
  const multi = (board.jobs.find((j) => j.job.id === q.job.id)?.lines.length ?? 1) > 1;
  const what = `${esc(folio)} · ${q.batch.planned_pieces} pzas${multi && lineName ? ` de «${esc(lineName)}»` : ""}`;
  const top = `<div class="pp-ask-top"><span class="pp-chip ask">${esc(q.printer.name)}</span><span class="pp-muted">${q.kind === "started" ? "Debía empezar" : "Debía terminar"} ${formatClock(q.due, hours)}</span></div>`;
  if (q.kind === "started") {
    return `
    <article class="pp-ask" aria-label="Pregunta sobre ${esc(q.printer.name)}">
      ${top}
      <p class="pp-ask-q">¿Ya empezó a imprimir ${what}?</p>
      <div class="pp-ask-row">
        <form action="/admin/production/batch/${q.batch.id}/start" method="post">${hidden(back)}<input type="hidden" name="ago" value="0"><button class="pp-btn ok sm" type="submit">Sí, ya está imprimiendo</button></form>
        <form action="/admin/production/batch/${q.batch.id}/postpone" method="post" class="pp-ask-row" style="gap:6px">${hidden(back)}
          <span class="pp-muted">Aún no:</span>
          <button class="pp-btn warn sm" type="submit" name="minutes" value="15">+15 min</button>
          <button class="pp-btn warn sm" type="submit" name="minutes" value="30">+30 min</button>
          <button class="pp-btn warn sm" type="submit" name="minutes" value="60">+1 h</button>
          <button class="pp-btn warn sm" type="submit" name="minutes" value="1440">Mañana</button>
        </form>
      </div>
      <details><summary>Empezó hace un rato…</summary>
        <form action="/admin/production/batch/${q.batch.id}/start" method="post">${hidden(back)}<label class="pp-lbl">Empezó${agoSelect()}</label><button class="pp-btn sm" type="submit">Registrar</button></form>
      </details>
    </article>`;
  }
  return `
    <article class="pp-ask" aria-label="Pregunta sobre ${esc(q.printer.name)}">
      ${top}
      <p class="pp-ask-q">¿Ya terminó ${what}?</p>
      <div class="pp-ask-row">
        <form action="/admin/production/batch/${q.batch.id}/finish" method="post">${hidden(back)}<input type="hidden" name="good" value="${q.batch.planned_pieces}"><input type="hidden" name="ago" value="0"><button class="pp-btn ok sm" type="submit">Sí, salieron las ${q.batch.planned_pieces}</button></form>
        <form action="/admin/production/batch/${q.batch.id}/extend" method="post" class="pp-ask-row" style="gap:6px">${hidden(back)}
          <span class="pp-muted">Sigue:</span>
          <button class="pp-btn warn sm" type="submit" name="minutes" value="30">+30 min</button>
          <button class="pp-btn warn sm" type="submit" name="minutes" value="60">+1 h</button>
          <button class="pp-btn warn sm" type="submit" name="minutes" value="120">+2 h</button>
        </form>
        <form action="/admin/production/batch/${q.batch.id}/finish" method="post">${hidden(back)}<input type="hidden" name="good" value="0"><input type="hidden" name="ago" value="0"><button class="pp-btn bad sm" type="submit">Falló, se perdió todo</button></form>
      </div>
      <details><summary>Salieron menos piezas o terminó antes…</summary>
        <form action="/admin/production/batch/${q.batch.id}/finish" method="post">${hidden(back)}
          <label class="pp-lbl">Piezas buenas<input type="number" name="good" min="0" max="${q.batch.planned_pieces * 2}" value="${q.batch.planned_pieces}" class="pp-in" style="width:96px"></label>
          <label class="pp-lbl">Terminó${agoSelect()}</label>
          <label class="pp-lbl">Nota, opcional<input type="text" name="note" maxlength="120" class="pp-in" placeholder="Ej: se despegaron 2"></label>
          <button class="pp-btn sm" type="submit">Registrar</button>
        </form>
      </details>
    </article>`;
};

// ── Estado de cada impresora ─────────────────────────────────────────────────

const printerState = (board: Board, printer: Printer) => {
  const { now, hours } = board;
  const mine = board.batchesByPrinter.get(printer.id) || [];
  const printing = mine.find((b) => b.status === "printing");
  const ask = board.questions.find((q) => q.printer.id === printer.id);
  const next = mine.filter((b) => b.status === "planned" && b.planned_start).sort((a, b) => iso(a.planned_start) - iso(b.planned_start))[0];
  const activeBlock = board.blocks.find((x) => x.printer_id === printer.id && iso(x.start_at) <= now && iso(x.end_at) > now);
  const owner = (jobId: number) => board.jobs.find((j) => j.job.id === jobId);
  let chip = `<span class="pp-chip free">Libre</span>`;
  let line = next && owner(next.job_id) ? `Sigue ${esc(quoteFolio(owner(next.job_id)!.quote))} · ${formatDayClock(iso(next.planned_start), hours)}` : "Sin tandas pendientes";
  let progress = "";
  if (printing) {
    const start = iso(printing.started_at);
    const end = start + printing.est_minutes * MIN;
    const pct = Math.max(3, Math.min(100, Math.round(((now - start) / (end - start)) * 100)));
    const o = owner(printing.job_id);
    chip = ask ? `<span class="pp-chip ask">¿Terminó?</span>` : `<span class="pp-chip on">Imprimiendo</span>`;
    line = `${o ? esc(quoteFolio(o.quote)) : ""} · ${printing.planned_pieces} pzas · ${end > now ? `termina ${formatClock(end, hours)}` : `debía terminar ${formatClock(end, hours)}`}`;
    progress = `<div class="pp-bar" role="progressbar" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${pct}" aria-label="Avance de la tanda"><i style="width:${pct}%"></i></div>`;
  } else if (activeBlock) {
    chip = `<span class="pp-chip wait">Ocupada</span>`;
    line = `Con otra cosa hasta ${formatClock(iso(activeBlock.end_at), hours)}${activeBlock.note ? ` · ${esc(activeBlock.note)}` : ""}`;
  } else if (ask) {
    chip = `<span class="pp-chip ask">¿Empezó?</span>`;
  } else if (next) {
    chip = `<span class="pp-chip wait">En espera</span>`;
  }
  return { chip, line, progress, printing, next, activeBlock, ask };
};

// ── Línea de tiempo por impresora ────────────────────────────────────────────

const SPANS: Record<number, { label: string; pxPerHour: number; hourEvery: number }> = {
  1: { label: "Día", pxPerHour: 56, hourEvery: 1 },
  3: { label: "3 días", pxPerHour: 26, hourEvery: 3 },
  7: { label: "Semana", pxPerHour: 11, hourEvery: 0 },
};

const renderTimeline = (board: Board, dateKey: string, span: number) => {
  const { hours, now } = board;
  const cfg = SPANS[span] || SPANS[1]!;
  const start = fromLocal(dateKey, 0, hours);
  const total = span * 1440 * MIN;
  const end = start + total;
  const width = Math.round(span * 24 * cfg.pxPerHour);
  const px = (ms: number) => ((ms - start) / total) * width;
  const colorOf = new Map(board.jobs.map((j) => [j.job.id, j.color]));
  const jobOf = new Map(board.jobs.map((j) => [j.job.id, j]));

  // Marcas de día, horas y horario fuera de jornada.
  let axis = "";
  let guides = "";
  let off = "";
  for (let d = 0; d < span; d++) {
    const dayKey = addDays(dateKey, d);
    const dayStart = fromLocal(dayKey, 0, hours);
    const [, m, dd] = dayKey.split("-");
    axis += `<div class="pp-axis-day" style="left:${px(dayStart)}px;width:${24 * cfg.pxPerHour}px">${weekdayName(dayStart + 12 * 60 * MIN, hours)} ${dd}/${m}</div>`;
    guides += `<div class="pp-daymark" style="left:${px(dayStart)}px"></div>`;
    if (cfg.hourEvery) {
      for (let h = 0; h < 24; h += cfg.hourEvery) {
        axis += `<div class="pp-axis-hour" style="left:${px(dayStart + h * 60 * MIN)}px">${h}:00</div>`;
        if (h > 0) guides += `<div class="pp-gridline" style="left:${px(dayStart + h * 60 * MIN)}px"></div>`;
      }
    }
    const range = hours.days[new Date(dayStart + hours.offsetMinutes * MIN + 12 * 60 * MIN).getUTCDay()];
    const seg = (a: number, b: number) => `<div class="pp-off" style="left:${px(dayStart + a * MIN)}px;width:${px(dayStart + b * MIN) - px(dayStart + a * MIN)}px"></div>`;
    if (!range) off += seg(0, 1440);
    else {
      if (range[0] > 0) off += seg(0, range[0]);
      if (range[1] < 1440) off += seg(range[1], 1440);
    }
  }

  const rows = board.printers.map((printer) => {
    const items: string[] = [];
    const mine = board.batchesByPrinter.get(printer.id) || [];
    for (const b of mine) {
      const owner = jobOf.get(b.job_id);
      if (!owner) continue;
      let s = NaN; let e = NaN;
      if (b.status === "planned") { s = iso(b.planned_start); e = iso(b.planned_end); }
      else if (b.status === "printing") { s = iso(b.started_at); e = Math.max(s + b.est_minutes * MIN, now); }
      else { s = iso(b.started_at); e = iso(b.finished_at); }
      if (!Number.isFinite(s) || !Number.isFinite(e) || e <= start || s >= end) continue;
      const same = mine.filter((x) => x.job_id === b.job_id && x.line_id === b.line_id);
      const idx = same.findIndex((x) => x.id === b.id) + 1;
      const piece = owner.lines.length > 1 ? (board.lineName.get(b.line_id) || "") : "";
      const left = Math.max(s, start); const right = Math.min(e, end);
      const pieces = b.status === "done" && b.good_pieces !== null ? `${b.good_pieces}/${b.planned_pieces}` : String(b.planned_pieces);
      items.push(`<button type="button" data-open="batch-${b.id}" class="pp-b ${b.status}${s < start ? " cl" : ""}${e > end ? " cr" : ""}" style="left:${px(left)}px;width:${Math.max(6, px(right) - px(left))}px;--c:${colorOf.get(b.job_id) || JOB_COLORS[0]}" title="${esc(`${quoteFolio(owner.quote)} · ${owner.quote.customer_name}${piece ? ` · ${piece}` : ""}: ${pieces} pzas, ${formatDayClock(s, hours)} a ${formatDayClock(e, hours)}`)}"><span>${esc(quoteFolio(owner.quote))}</span><small>${piece ? `${esc(piece)} · ` : ""}T${idx}/${same.length} · ${pieces} pzas</small></button>`);
    }
    for (const x of board.blocks.filter((y) => y.printer_id === printer.id)) {
      const s = iso(x.start_at); const e = iso(x.end_at);
      if (e <= start || s >= end) continue;
      const left = Math.max(s, start); const right = Math.min(e, end);
      items.push(`<div class="pp-b blocked${s < start ? " cl" : ""}${e > end ? " cr" : ""}" style="left:${px(left)}px;width:${Math.max(6, px(right) - px(left))}px" title="${esc(`Ocupada${x.note ? `: ${x.note}` : ""} · ${formatDayClock(s, hours)} a ${formatDayClock(e, hours)}`)}"><span>Ocupada</span><small>${esc(x.note || "otra cosa")}</small></div>`);
    }
    return `<div class="pp-trackrow" style="width:${width}px">${off}${guides}${items.join("")}</div>`;
  }).join("");

  const lanes = board.printers.map((printer) => {
    const st = printerState(board, printer);
    return `
      <div class="pp-lane">
        <div class="pp-lane-name"><span>${esc(printer.name)}</span>${st.chip}</div>
        <small>${st.line}</small>${st.progress}
        <div><button type="button" class="pp-btn ghost sm" data-open="busy-${printer.id}">Ocupar un rato</button></div>
      </div>`;
  }).join("");

  const nowLeft = now >= start && now < end ? px(now) : -1;
  return `
    <div class="pp-time">
      <div class="pp-lanes"><div class="pp-lane-head">Impresoras</div>${lanes}</div>
      <div class="pp-scroll" data-now="${nowLeft}">
        <div class="pp-canvas" style="width:${width}px">
          <div style="position:relative;height:52px;border-bottom:1px solid var(--line)">${axis}</div>
          ${nowLeft >= 0 ? `<div class="pp-now" style="left:${nowLeft}px"></div>` : ""}
          ${rows}
        </div>
      </div>
    </div>`;
};

// ── Lista por hora ───────────────────────────────────────────────────────────

const renderAgenda = (board: Board) => {
  const { hours, now } = board;
  const jobOf = new Map(board.jobs.map((j) => [j.job.id, j]));
  const rows: { start: number; html: string }[] = [];
  for (const printer of board.printers) {
    for (const b of board.batchesByPrinter.get(printer.id) || []) {
      if (b.status === "done" || b.status === "failed") continue;
      const owner = jobOf.get(b.job_id);
      if (!owner) continue;
      const s = b.status === "printing" ? iso(b.started_at) : iso(b.planned_start);
      const e = b.status === "printing" ? iso(b.started_at) + b.est_minutes * MIN : iso(b.planned_end);
      if (!Number.isFinite(s)) continue;
      const same = (board.batchesByPrinter.get(printer.id) || []).filter((x) => x.job_id === b.job_id && x.line_id === b.line_id);
      rows.push({ start: s, html: `
        <tr${b.status === "planned" && s <= now ? ' class="now"' : ""}>
          <td><b>${esc(printer.name)}</b></td>
          <td><span class="pp-dot" style="background:${owner.color}"></span><b>${esc(quoteFolio(owner.quote))}</b> <span class="pp-muted">${esc(owner.quote.customer_name)}</span></td>
          <td>${esc(board.lineName.get(b.line_id) || "")}</td>
          <td>T${same.findIndex((x) => x.id === b.id) + 1}/${same.length}</td>
          <td>${b.planned_pieces}</td>
          <td>${formatDayClock(s, hours)}</td>
          <td>${formatDayClock(e, hours)}</td>
          <td>${b.status === "printing" ? `<span class="pp-chip on">Imprimiendo</span>` : s <= now ? `<span class="pp-chip ask">Debía empezar</span>` : `<span class="pp-chip free">Programada</span>`}</td>
          <td style="text-align:right"><button type="button" class="pp-btn ghost sm" data-open="batch-${b.id}">Editar</button></td>
        </tr>` });
    }
  }
  for (const x of board.blocks) {
    const printer = board.printers.find((p) => p.id === x.printer_id);
    if (!printer) continue;
    rows.push({ start: iso(x.start_at), html: `
        <tr>
          <td><b>${esc(printer.name)}</b></td>
          <td class="pp-muted" colspan="4">Ocupada con otra cosa${x.note ? `: ${esc(x.note)}` : ""}</td>
          <td>${formatDayClock(iso(x.start_at), hours)}</td><td>${formatDayClock(iso(x.end_at), hours)}</td>
          <td><span class="pp-chip wait">Ocupada</span></td><td></td>
        </tr>` });
  }
  rows.sort((a, b) => a.start - b.start);
  if (rows.length === 0) return `<div class="pp-empty"><b>No hay tandas programadas</b>Planea un pedido pagado para generar el cronograma.</div>`;
  return `<div style="overflow-x:auto"><table class="pp-table"><thead><tr><th>Impresora</th><th>Pedido</th><th>Pieza</th><th>Tanda</th><th>Piezas</th><th>Inicio</th><th>Fin</th><th>Estado</th><th></th></tr></thead><tbody>${rows.slice(0, 60).map((r) => r.html).join("")}</tbody></table></div>`;
};

// ── Ventanas de detalle ──────────────────────────────────────────────────────

const dialogShell = (id: string, title: string, subtitle: string, body: string) => `
  <dialog class="pp-dialog" id="${id}" aria-labelledby="${id}-t">
    <div class="pp-dlg-head"><div><h2 class="pp-h2" id="${id}-t" style="font-size:19px">${title}</h2><p class="pp-muted" style="margin-top:4px">${subtitle}</p></div><button type="button" class="pp-x" data-close aria-label="Cerrar">×</button></div>
    <div class="pp-dlg-body">${body}</div>
  </dialog>`;

const renderBatchDialog = (b: ProductionBatch, entry: Board["jobs"][number], board: Board, back: string) => {
  const { hours } = board;
  const printer = board.printers.find((p) => p.id === b.printer_id);
  const same = (board.batchesByPrinter.get(b.printer_id) || []).filter((x) => x.job_id === b.job_id && x.line_id === b.line_id);
  const idx = same.findIndex((x) => x.id === b.id) + 1;
  const lineName = board.lineName.get(b.line_id) || "";
  const printing = b.status === "printing";
  const closed = b.status === "done" || b.status === "failed";
  const when = printing ? `Imprimiendo desde ${formatDayClock(iso(b.started_at), hours)}`
    : closed ? `${b.status === "done" ? "Terminada" : "Falló"} ${b.finished_at ? formatDayClock(iso(b.finished_at), hours) : ""}`
    : b.planned_start ? `Programada ${formatDayClock(iso(b.planned_start), hours)} a ${formatClock(iso(b.planned_end), hours)}` : "Sin hora";
  const title = `${esc(quoteFolio(entry.quote))} · ${entry.lines.length > 1 ? `${esc(lineName)} · ` : ""}tanda ${idx} de ${same.length}`;
  const sub = `${esc(entry.quote.customer_name)} · ${esc(printer?.name || "")} · ${when}`;
  if (closed) {
    return dialogShell(`batch-${b.id}`, title, sub, `<p class="pp-muted">Salieron <b>${b.good_pieces ?? 0}</b> de ${b.planned_pieces} piezas buenas.${b.note ? ` Nota: ${esc(b.note)}` : ""}</p>`);
  }
  const editForm = `
    <form action="/admin/production/batch/${b.id}/edit" method="post" class="pp-sec">
      ${hidden(back)}
      <h3>Editar esta tanda</h3>
      <div class="pp-fields">
        <label class="pp-lbl">Piezas<input type="number" name="pieces" min="1" value="${b.planned_pieces}" class="pp-in" required></label>
        <label class="pp-lbl">${printing ? "Minutos en total" : "Minutos"}<input type="number" name="minutes" min="1" value="${b.est_minutes}" class="pp-in" required></label>
        <label class="pp-lbl">Impresora<select name="printer_id" class="pp-in" ${printing ? "disabled" : ""}>${board.printers.map((p) => `<option value="${p.id}" ${p.id === b.printer_id ? "selected" : ""}>${esc(p.name)}</option>`).join("")}</select></label>
      </div>
      <div class="pp-ask-row">
        <button class="pp-btn" type="submit">Guardar cambios</button>
        ${printing
          ? `<button class="pp-btn warn" type="submit" formaction="/admin/production/batch/${b.id}/unstart" formnovalidate>Devolver a pendiente</button>`
          : `<button class="pp-btn bad" type="submit" formaction="/admin/production/batch/${b.id}/delete" formnovalidate onclick="return confirm('¿Quitar esta tanda? Sus piezas se reparten en las demás.');">Quitar tanda</button>`}
      </div>
      <p class="pp-muted">Las piezas que sobren o falten se reacomodan en las demás tandas del pedido.${printing ? " A una tanda que ya imprime solo se le cambian piezas y minutos." : ""}</p>
    </form>`;
  const register = printing ? `
    <form action="/admin/production/batch/${b.id}/finish" method="post" class="pp-sec">
      ${hidden(back)}
      <h3>Registrar que terminó</h3>
      <div class="pp-fields">
        <label class="pp-lbl">Piezas buenas<input type="number" name="good" min="0" value="${b.planned_pieces}" class="pp-in"></label>
        <label class="pp-lbl">Terminó${agoSelect("ago", "¿Cuándo terminó?", true)}</label>
        <label class="pp-lbl">Nota<input type="text" name="note" maxlength="120" class="pp-in" placeholder="Opcional"></label>
      </div>
      <div class="pp-ask-row"><button class="pp-btn ok" type="submit">Ya terminó</button><span class="pp-muted">Si salieron menos piezas, el resto se reprograma solo.</span></div>
    </form>` : `
    <form action="/admin/production/batch/${b.id}/start" method="post" class="pp-sec">
      ${hidden(back)}
      <h3>Registrar que ya empezó</h3>
      <div class="pp-ask-row"><label class="pp-lbl">Empezó${agoSelect("ago", "¿Cuándo empezó?")}</label><button class="pp-btn ok" type="submit" style="align-self:end">Ya está imprimiendo</button></div>
    </form>`;
  return dialogShell(`batch-${b.id}`, title, sub, `${register}${editForm}`);
};

const renderJobDialog = (entry: Board["jobs"][number], board: Board, back: string, index: number, total: number) => {
  const { job, quote, batches } = entry;
  const { hours } = board;
  const done = job.status === "done";
  const open = batches.filter((b) => b.status === "planned" || b.status === "printing").sort((a, b) => (a.status === "printing" ? -1 : 0) - (b.status === "printing" ? -1 : 0) || iso(a.planned_start) - iso(b.planned_start));
  const lines = entry.lines.map((l) => {
    const pct = Math.min(100, Math.round((l.good_pieces / Math.max(1, l.target_pieces)) * 100));
    return `<div><div style="display:flex;justify-content:space-between;gap:10px"><b>${esc(l.name)}</b><span class="pp-muted">${l.good_pieces}/${l.target_pieces}${l.scrap_pieces ? ` · <span style="color:#b91c1c;font-weight:700">${l.scrap_pieces} de merma</span>` : ""}</span></div><div class="pp-bar" style="margin-top:6px" role="progressbar" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${pct}" aria-label="Avance de ${esc(l.name)}"><i style="width:${pct}%"></i></div></div>`;
  }).join("");
  const batchRows = open.map((b) => {
    const printer = board.printers.find((p) => p.id === b.printer_id);
    const same = batches.filter((x) => x.line_id === b.line_id && x.printer_id === b.printer_id);
    return `<div class="pp-brow"><span><b>${entry.lines.length > 1 ? `${esc(board.lineName.get(b.line_id) || "")} · ` : ""}T${same.findIndex((x) => x.id === b.id) + 1}/${same.length}</b> · ${esc(printer?.name || "")} · ${b.planned_pieces} pzas<br><span class="pp-muted">${b.status === "printing" ? `Imprimiendo desde ${formatClock(iso(b.started_at), hours)}` : `${formatDayClock(iso(b.planned_start), hours)} a ${formatClock(iso(b.planned_end), hours)}`}</span></span><button type="button" class="pp-btn ghost sm" data-open="batch-${b.id}">Editar</button></div>`;
  }).join("");
  const liquidation = done ? `
    <form action="/admin/production/${quote.id}/finish" method="post" enctype="multipart/form-data" class="pp-sec">
      <h3>Registrar liquidación y cerrar el pedido</h3>
      <div class="pp-fields">
        <label class="pp-lbl" style="grid-column:span 2">Comprobante<input type="file" name="final_proof" accept="image/*" required class="pp-in" style="padding-top:8px"></label>
        <label class="pp-lbl">Monto<input type="number" name="final_amount" step="0.01" min="0" required class="pp-in" placeholder="$0.00"></label>
        <label class="pp-lbl">Método<select name="final_method" class="pp-in"><option value="transferencia">Transferencia</option><option value="efectivo">Efectivo</option><option value="tarjeta">Tarjeta</option><option value="paypal">PayPal</option><option value="mercadopago">MercadoPago</option><option value="otro">Otro</option></select></label>
        <label class="pp-lbl" style="grid-column:span 2">Referencia, opcional<input type="text" name="final_reference" class="pp-in"></label>
      </div>
      <div><button class="pp-btn ok" type="submit">Registrar liquidación y finalizar</button></div>
    </form>` : "";
  const body = `
    <div class="pp-sec"><h3>Avance</h3>${lines}</div>
    ${liquidation}
    <div id="envio-${quote.id}">${renderShipmentSection(quote.id, back)}</div>
    ${open.length ? `<div class="pp-sec"><h3>Tandas pendientes y en curso (${open.length})</h3>${batchRows}</div>` : ""}
    <div class="pp-sec"><h3>Acciones</h3>
      <div class="pp-ask-row">
        <form action="/admin/production/job/${job.id}/move" method="post">${hidden(back)}<input type="hidden" name="dir" value="-1"><button class="pp-btn ghost sm" type="submit" ${index === 0 ? "disabled" : ""}>Subir prioridad</button></form>
        <form action="/admin/production/job/${job.id}/move" method="post">${hidden(back)}<input type="hidden" name="dir" value="1"><button class="pp-btn ghost sm" type="submit" ${index === total - 1 ? "disabled" : ""}>Bajar prioridad</button></form>
        ${done ? "" : `<a class="pp-btn ghost sm" href="/admin/production/plan/${quote.id}">Editar plan</a>`}
        <a class="pp-btn ghost sm" href="/admin/quotes/${quote.id}">Ver cotización</a>
        <form action="/admin/production/job/${job.id}/remove" method="post" onsubmit="return confirm('¿Quitar ${esc(quoteFolio(quote))} del plan? Las tandas pendientes se cancelan.');">${hidden(back)}<button class="pp-btn bad sm" type="submit">Quitar del plan</button></form>
      </div>
    </div>`;
  return dialogShell(`job-${job.id}`, `${esc(quoteFolio(quote))} · ${esc(quote.customer_name)}`, `${job.good_pieces} de ${job.target_pieces} piezas buenas${job.scrap_pieces ? ` · ${job.scrap_pieces} de merma` : ""}`, body);
};

const renderBusyDialog = (printer: Printer, board: Board, back: string) => {
  const { hours, now } = board;
  const mine = board.blocks.filter((x) => x.printer_id === printer.id);
  const printing = (board.batchesByPrinter.get(printer.id) || []).some((b) => b.status === "printing");
  const list = mine.length ? `<div class="pp-sec"><h3>Ocupaciones registradas</h3>${mine.map((x) => `
    <div class="pp-brow"><span><b>${iso(x.start_at) <= now ? `Ocupada hasta ${formatClock(iso(x.end_at), hours)}` : `${formatDayClock(iso(x.start_at), hours)} a ${formatClock(iso(x.end_at), hours)}`}</b>${x.note ? ` · ${esc(x.note)}` : ""}</span>
      <form action="/admin/production/block/${x.id}/end" method="post">${hidden(back)}<button class="pp-btn ghost sm" type="submit">${iso(x.start_at) <= now ? "Ya la desocupé" : "Quitar"}</button></form></div>`).join("")}</div>` : "";
  const body = `
    ${list}
    <form action="/admin/production/block" method="post" class="pp-sec">
      ${hidden(back)}<input type="hidden" name="printer_id" value="${printer.id}">
      <h3>Ocupar ${esc(printer.name)} con otra cosa</h3>
      <div class="pp-fields" style="grid-template-columns:repeat(2,minmax(0,1fr))">
        <label class="pp-lbl">Desde (vacío = ahora)<input type="time" name="at" class="pp-in"></label>
        <label class="pp-lbl">Cuántas horas<input type="number" name="hours" min="0.25" step="0.25" value="1" required class="pp-in"></label>
      </div>
      <label class="pp-lbl">Para qué, opcional<input type="text" name="note" maxlength="80" class="pp-in" placeholder="Ej: pieza de otro cliente, mantenimiento"></label>
      ${printing ? `<p class="pp-muted" style="background:#fffbeb;border-radius:10px;padding:10px 12px">Esta impresora está imprimiendo una tanda. Si la necesitas ya, primero marca esa tanda como terminada o devuélvela a pendiente.</p>` : ""}
      <div><button class="pp-btn ok" type="submit">Ocupar y recalcular el cronograma</button></div>
    </form>`;
  return dialogShell(`busy-${printer.id}`, `Ocupar ${esc(printer.name)}`, "El cronograma rodea el rato que la uses para otra cosa.", body);
};

// ── Tarjetas de pedidos ──────────────────────────────────────────────────────

const renderJobCard = (entry: Board["jobs"][number], board: Board) => {
  const { job, quote, batches, color } = entry;
  const { hours } = board;
  const goodPct = Math.min(100, Math.round((job.good_pieces / Math.max(1, job.target_pieces)) * 100));
  const scrapPct = Math.min(100 - goodPct, Math.round((job.scrap_pieces / Math.max(1, job.target_pieces)) * 100));
  const open = batches.filter((b) => b.status === "planned" || b.status === "printing");
  const lastEnd = open.reduce((m, b) => Math.max(m, b.status === "printing" ? iso(b.started_at) + b.est_minutes * MIN : iso(b.planned_end) || 0), 0);
  const done = job.status === "done";
  return `
    <button type="button" class="pp-job" style="--c:${color}" data-open="job-${job.id}" aria-label="Abrir ${esc(quoteFolio(quote))}">
      <div class="pp-job-top"><b>${esc(quoteFolio(quote))}</b><span>${esc(quote.customer_name)}</span></div>
      <div class="pp-bar" role="progressbar" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${goodPct}" aria-label="Piezas buenas"><i style="width:${goodPct}%"></i><i class="scrap" style="width:${scrapPct}%"></i></div>
      <div class="pp-job-meta">
        <span><b style="color:var(--ink)">${job.good_pieces}</b>/${job.target_pieces} pzas</span>
        ${job.scrap_pieces ? `<span style="color:var(--bad);font-weight:700">${job.scrap_pieces} de merma</span>` : ""}
        ${done ? `<span class="pp-chip on">Lista para liquidar</span>` : lastEnd ? `<span>Termina ${formatDayClock(lastEnd, hours)}</span>` : ""}
      </div>
    </button>`;
};

const renderToPlan = (basics: QuoteBasics) => {
  const { quote } = basics;
  const items = basics.lines.slice(0, 2).map((l) => `${esc(l.name)} ×${l.quantity}`).join(", ") + (basics.lines.length > 2 ? ` y ${basics.lines.length - 2} más` : "");
  const totalMin = basics.pieces * basics.minPerPiece;
  return `
    <article class="pp-todo">
      <div class="pp-job-top"><b style="font-size:15px;font-weight:800">${esc(quoteFolio(quote))}</b><span class="pp-chip on">Pagado</span></div>
      <p class="pp-muted"><b style="color:var(--ink)">${esc(quote.customer_name)}</b> · ${basics.pieces} piezas<br>${items}</p>
      <p class="pp-muted">${totalMin > 0 ? `≈ ${formatDuration(totalMin)} de impresión · ${Math.round(basics.pieces * basics.gPerPiece)} g` : "Sin tiempos de impresión en el catálogo: los pedirá el plan."}</p>
      <div><a class="pp-btn ok sm" href="/admin/production/plan/${quote.id}">Planear este pedido</a></div>
    </article>`;
};

export const getProductionTabCounts = () => {
  const quotes = getQuotes(200);
  return {
    unpaid: quotes.filter((q) => q.status === "despachado").length,
    finished: quotes.filter((q) => q.status === "finalizado").length,
  };
};

export function renderPlannerContent(params: { date?: string; now?: number; error?: string; span?: string; view?: string }): string {
  const now = params.now ?? Date.now();
  const board = buildBoard(now);
  const { hours } = board;
  const today = localDateKey(now, hours);
  const dateKey = /^\d{4}-\d{2}-\d{2}$/.test(params.date || "") ? params.date! : today;
  const span = [1, 3, 7].includes(Number(params.span)) ? Number(params.span) : 1;
  const view = params.view === "lista" ? "lista" : "tiempo";
  const query = (over: Record<string, string | number | null>) => {
    const q: Record<string, string> = { tab: "cronograma" };
    if (dateKey !== today) q.date = dateKey;
    if (span !== 1) q.span = String(span);
    if (view !== "tiempo") q.view = view;
    for (const [k, v] of Object.entries(over)) { if (v === null) delete q[k]; else q[k] = String(v); }
    return `/admin/production?${new URLSearchParams(q).toString()}`;
  };
  const back = query({});
  const counts = getProductionTabCounts();
  const printingNow = board.printers.filter((p) => (board.batchesByPrinter.get(p.id) || []).some((b) => b.status === "printing")).length;
  const allEnds = board.jobs.flatMap((j) => j.batches.filter((b) => b.status === "planned" || b.status === "printing").map((b) => (b.status === "printing" ? iso(b.started_at) + b.est_minutes * MIN : iso(b.planned_end) || 0)));
  const finishAll = allEnds.length ? Math.max(...allEnds) : 0;
  const totalScrap = board.jobs.reduce((s, j) => s + j.job.scrap_pieces, 0);
  const todayRange = hours.days[new Date(fromLocal(today, 720, hours) + hours.offsetMinutes * MIN).getUTCDay()];
  const [, mm, dd] = dateKey.split("-");
  const endKey = addDays(dateKey, span - 1).split("-");
  const rangeLabel = span === 1 ? `${weekdayName(fromLocal(dateKey, 720, hours), hours)} ${dd}/${mm}` : `${dd}/${mm} al ${endKey[2]}/${endKey[1]}`;

  const plannable = board.toPlan;
  const planMenu = plannable.length === 0
    ? `<span class="pp-btn ok" style="opacity:.45;cursor:not-allowed" title="No hay pedidos pagados por planear">Planear pedido</span>`
    : plannable.length === 1
      ? `<a class="pp-btn ok" href="/admin/production/plan/${plannable[0]!.quote.id}">Planear ${esc(quoteFolio(plannable[0]!.quote))}</a>`
      : `<details class="pp-menu"><summary class="pp-btn ok" role="button">Planear pedido ▾</summary><div class="pp-menu-list">${plannable.map((p) => `<a href="/admin/production/plan/${p.quote.id}"><span>${esc(quoteFolio(p.quote))} · ${esc(p.quote.customer_name)}</span><span class="pp-muted">${p.pieces} pzas</span></a>`).join("")}</div></details>`;

  const dialogs = [
    ...board.jobs.map((j, i) => renderJobDialog(j, board, back, i, board.jobs.length)),
    ...board.jobs.flatMap((j) => j.batches.map((b) => renderBatchDialog(b, j, board, back))),
    ...board.printers.map((p) => renderBusyDialog(p, board, back)),
  ].join("");

  return `
  ${PLANNER_CSS}
  <div class="pp px-4 sm:px-0">
    <header class="pp-head">
      <div>
        <h1 class="pp-h1">Producción</h1>
        <p class="pp-sub">Planea los pedidos pagados por impresora y por tanda. El cronograma se recalcula solo cuando hay merma, retrasos o cuando ocupas una impresora.</p>
      </div>
      <div class="pp-head-actions">
        <a class="pp-btn ghost" href="/admin/production/hours">Horario de trabajo</a>
        <a class="pp-btn ghost" href="/admin/production-settings">Impresoras y filamentos</a>
        ${planMenu}
      </div>
    </header>
    ${renderProductionTabs("cronograma", { ...counts, toAsk: board.questions.length })}
    ${params.error ? `<div class="pp-attn" style="border-color:#fecaca;background:#fef2f2;color:#991b1b" role="alert"><b>No se pudo completar:</b> ${esc(params.error)}</div>` : ""}

    <section class="pp-stats" aria-label="Resumen">
      <div class="pp-card pp-stat"><small>Imprimiendo ahora</small><b>${printingNow} de ${board.printers.length}</b><span>impresoras en trabajo</span></div>
      <div class="pp-card pp-stat"><small>Pedidos en el plan</small><b>${board.jobs.length}</b><span>${board.toPlan.length ? `${board.toPlan.length} pagado${board.toPlan.length === 1 ? "" : "s"} por planear` : "todo lo pagado está planeado"}</span></div>
      <div class="pp-card pp-stat"><small>Todo terminado</small><b>${finishAll ? formatDayClock(finishAll, hours) : "—"}</b><span>${finishAll ? `en ${formatDuration((finishAll - now) / MIN)}` : "sin tandas pendientes"}</span></div>
      <div class="pp-card pp-stat"><small>Merma acumulada</small><b${totalScrap ? ' style="color:#b91c1c"' : ""}>${totalScrap} pzas</b><span>de los pedidos en curso</span></div>
    </section>

    ${board.questions.length ? `
    <section class="pp-attn" aria-labelledby="pp-ask">
      <h2 class="pp-h2" id="pp-ask">Necesito tu respuesta <span class="pp-chip ask" style="margin-left:6px">${board.questions.length}</span></h2>
      <div class="pp-attn-grid">${board.questions.map((q) => renderQuestion(q, board, back)).join("")}</div>
    </section>` : ""}

    <div class="pp-main">
      <section class="pp-panel" aria-labelledby="pp-tl">
        <div class="pp-panel-h">
          <div>
            <h2 class="pp-h2" id="pp-tl">Cronograma <span class="pp-muted" style="font-weight:600">${rangeLabel}</span></h2>
            <p class="pp-muted" style="margin-top:2px">${todayRange ? `Hoy se trabaja de ${formatHHMM(todayRange[0])} a ${formatHHMM(todayRange[1])}${hours.overnight ? ", pero una tanda puede terminar de noche" : ", y cada tanda debe terminar antes del cierre"}.` : "Hoy no se trabaja; las tandas arrancan el siguiente día laboral."}</p>
          </div>
          <div class="pp-ask-row">
            <div class="pp-seg" role="group" aria-label="Ventana de tiempo">${[1, 3, 7].map((n) => `<a href="${query({ span: n === 1 ? null : n })}"${span === n ? ' aria-current="true"' : ""}>${SPANS[n]!.label}</a>`).join("")}</div>
            <div class="pp-seg" role="group" aria-label="Vista"><a href="${query({ view: null })}"${view === "tiempo" ? ' aria-current="true"' : ""}>Tiempo</a><a href="${query({ view: "lista" })}"${view === "lista" ? ' aria-current="true"' : ""}>Lista</a></div>
            <div class="pp-ask-row" style="gap:6px">
              <a class="pp-btn ghost sm" href="${query({ date: addDays(dateKey, -span) })}" aria-label="Anterior">‹</a>
              <a class="pp-btn ghost sm" href="${query({ date: null })}">Hoy</a>
              <a class="pp-btn ghost sm" href="${query({ date: addDays(dateKey, span) })}" aria-label="Siguiente">›</a>
            </div>
            <form action="/admin/production/replan" method="post">${hidden(back)}<button class="pp-btn ghost sm" type="submit" title="Recalcula todas las horas desde este momento">Recalcular</button></form>
          </div>
        </div>
        ${board.printers.length === 0 ? `<div class="pp-empty"><b>Aún no hay impresoras</b><a href="/admin/production-settings" style="text-decoration:underline">Agrega una</a> para poder planear.</div>` : view === "lista" ? renderAgenda(board) : renderTimeline(board, dateKey, span)}
        ${view === "tiempo" && board.jobs.length ? `<div class="pp-legend" aria-label="Pedidos por color">${board.jobs.map((j) => `<span><span class="pp-dot" style="background:${j.color}"></span>${esc(quoteFolio(j.quote))} ${esc(j.quote.customer_name)}</span>`).join("")}<span><span class="pp-dot" style="background:#cbd5e1"></span>Terminada</span><span><span class="pp-dot" style="background:repeating-linear-gradient(45deg,#e2e8f0 0 3px,#94a3b8 3px 6px)"></span>Ocupada con otra cosa</span></div>` : ""}
      </section>

      <aside class="pp-orders" aria-label="Pedidos">
        <section class="pp-panel" aria-labelledby="pp-toplan">
          <div class="pp-panel-h"><h2 class="pp-h2" id="pp-toplan">Por planear <span class="pp-chip free" style="margin-left:6px">${board.toPlan.length}</span></h2></div>
          ${board.toPlan.length ? `<div class="pp-orders-list">${board.toPlan.map(renderToPlan).join("")}</div>` : `<div class="pp-empty"><b>Todo lo pagado está planeado</b>Cuando subas el comprobante de un anticipo, el pedido aparece aquí. <a href="/admin/production?tab=pagos" style="text-decoration:underline">Ver pendientes de pago</a></div>`}
        </section>
        <section class="pp-panel" aria-labelledby="pp-jobs">
          <div class="pp-panel-h"><h2 class="pp-h2" id="pp-jobs">En el plan <span class="pp-chip on" style="margin-left:6px">${board.jobs.length}</span></h2><span class="pp-muted">Toca uno para ver o editar</span></div>
          ${board.jobs.length ? `<div class="pp-orders-list">${board.jobs.map((j) => renderJobCard(j, board)).join("")}</div>` : `<div class="pp-empty"><b>Aún no hay pedidos planeados</b>Elige un pedido pagado y define impresoras, piezas por placa y filamento.</div>`}
        </section>
      </aside>
    </div>
    ${dialogs}
  </div>
  <script>
    (function () {
      document.addEventListener('click', function (e) {
        var open = e.target.closest && e.target.closest('[data-open]');
        if (open) {
          var current = open.closest('dialog');
          if (current) current.close();
          var dlg = document.getElementById(open.getAttribute('data-open'));
          if (dlg && dlg.showModal) dlg.showModal();
          return;
        }
        if (e.target.closest && e.target.closest('[data-close]')) { var d = e.target.closest('dialog'); if (d) d.close(); return; }
        if (e.target.tagName === 'DIALOG') e.target.close();
      });
      var scroller = document.querySelector('.pp-scroll');
      if (scroller) { var n = parseFloat(scroller.getAttribute('data-now')); if (n > 0) scroller.scrollLeft = Math.max(0, n - 180); }
      // Refresca solo si no estás escribiendo ni con una ventana abierta, para que las preguntas aparezcan a tiempo.
      setInterval(function () {
        var el = document.activeElement;
        var typing = el && /^(INPUT|SELECT|TEXTAREA)$/.test(el.tagName);
        if (!typing && !document.hidden && !document.querySelector('dialog[open]') && !document.querySelector('details[open]')) location.reload();
      }, 120000);
    })();
  </script>`;
}

// ── Formulario para planear un pedido ────────────────────────────────────────

interface FormLine {
  idx: number;
  lineId: number | null;
  itemId: number | null;
  name: string;
  target: number;
  done: number;
  minPer: number;
  gPer: number;
  options: Map<number, { ppp: number; min: number }>;
}

const renderPlanForm = (quoteId: number, error?: string): string | null => {
  const quote = getQuote(quoteId);
  if (!quote) return null;
  const basics = quoteBasics(quote);
  const job = getJobByQuote(quoteId);
  const printers = getPrinters();
  const filaments = getFilaments();
  const now = Date.now();
  const hours = loadWorkHours(getConfig());
  const backlog = printerBacklogMinutes(now, job?.id);
  const assignments = job ? getAssignments(job.id, true) : [];
  const batches = job ? getBatchesForJob(job.id) : [];

  const lines: FormLine[] = job
    ? getLines(job.id).map((l, idx) => {
        const inFlight = batches.filter((b) => b.line_id === l.id && b.status === "printing").reduce((s, b) => s + b.planned_pieces, 0);
        const options = new Map<number, { ppp: number; min: number }>();
        for (const a of assignments.filter((x) => x.line_id === l.id)) options.set(a.printer_id, { ppp: a.pieces_per_plate, min: a.minutes_per_plate });
        return { idx, lineId: l.id, itemId: l.quote_item_id, name: l.name, target: l.target_pieces, done: l.good_pieces + inFlight, minPer: l.min_per_piece, gPer: l.g_per_piece, options };
      })
    : basics.lines.map((l, idx) => ({ idx, lineId: null, itemId: l.itemId, name: l.name, target: l.quantity, done: 0, minPer: Math.round(l.minPerPiece * 10) / 10, gPer: Math.round(l.gPerPiece * 10) / 10, options: new Map<number, { ppp: number; min: number }>() }));

  const selectedPrinters = new Set<number>(job ? assignments.map((a) => a.printer_id) : printers.map((p) => p.id));
  const existingFilaments = getQuoteFilaments(quoteId);
  const totalGrams = Math.round(lines.reduce((s, l) => s + l.target * l.gPer, 0));
  const filamentRows = existingFilaments.length
    ? existingFilaments.map((f) => ({ id: f.filament_id, grams: Math.round(f.grams_used) }))
    : [{ id: filaments[0]?.id ?? 0, grams: totalGrams }];

  const backlogLabel = (id: number) => {
    const m = backlog[id] ?? 0;
    return m < 1 ? "Libre ahora" : `Ocupada ≈ ${formatDuration(m)}`;
  };

  const printerChecks = printers.map((p) => `
    <label class="pp-check">
      <input type="checkbox" name="use_${p.id}" ${selectedPrinters.has(p.id) ? "checked" : ""} data-use value="${p.id}">
      <span><b>${esc(p.name)}</b><br><span class="pp-muted">${backlogLabel(p.id)}</span></span>
    </label>`).join("");

  const lineCards = lines.map((l) => `
    <section class="pp-card pp-line" data-line data-done="${l.done}">
      <input type="hidden" name="line_${l.idx}_id" value="${l.lineId ?? ""}">
      <input type="hidden" name="line_${l.idx}_item" value="${l.itemId ?? ""}">
      <input type="hidden" name="line_${l.idx}_name" value="${esc(l.name)}">
      <div class="pp-line-head">
        <div>
          <h3 class="pp-h2" style="font-size:18px">${esc(l.name)}</h3>
          <p class="pp-muted" data-line-hint>${l.done ? `Ya hay ${l.done} piezas hechas o imprimiéndose.` : ""}</p>
        </div>
        <div class="pp-line-nums">
          <label class="pp-lbl">Piezas<input type="number" name="target_${l.idx}" min="${Math.max(1, l.done)}" value="${l.target}" class="pp-in" data-target required></label>
          <label class="pp-lbl">Min por pieza<input type="number" name="minpp_${l.idx}" min="0" step="0.1" value="${l.minPer}" class="pp-in" data-minpp></label>
          <label class="pp-lbl">g por pieza<input type="number" name="gpp_${l.idx}" min="0" step="0.1" value="${l.gPer}" class="pp-in" data-gpp></label>
        </div>
      </div>
      <div class="pp-cells">
        ${printers.map((p) => {
          const o = l.options.get(p.id);
          return `
        <div class="pp-cell" data-cell data-printer="${p.id}">
          <p class="pp-cell-name">${esc(p.name)}</p>
          <label class="pp-lbl">¿Cuántas piezas caben por placa?<input type="number" name="ppp_${l.idx}_${p.id}" min="1" value="${o?.ppp ?? ""}" placeholder="Ej: 10" class="pp-in" data-ppp></label>
          <label class="pp-lbl">Minutos por placa<input type="number" name="min_${l.idx}_${p.id}" min="1" value="${o?.min ?? ""}" placeholder="Se sugiere sola" class="pp-in" data-min></label>
          <p class="pp-cell-res" data-result aria-live="polite"></p>
        </div>`;
        }).join("")}
      </div>
      <div class="pp-line-foot">
        <button type="button" class="pp-btn ghost sm" data-copy>Usar los mismos datos en todas las impresoras</button>
        <span class="pp-muted">Deja vacía la impresora que no debe imprimir esta pieza.</span>
      </div>
    </section>`).join("");

  const filamentOptions = (selected: number) => filaments.map((f) => `<option value="${f.id}" ${f.id === selected ? "selected" : ""}>${esc(f.color)} · ${Math.round(f.stock_grams)} g en inventario</option>`).join("");
  const filamentRowHtml = (id: number, grams: number) => `
    <div class="pp-frow" data-filament-row>
      <select name="filament_ids" class="pp-in" aria-label="Filamento">${filamentOptions(id)}</select>
      <input type="number" name="filament_grams" value="${grams}" min="0" step="1" class="pp-in" aria-label="Gramos">
      <span class="pp-muted">g</span>
      <button type="button" class="pp-btn bad sm" data-remove-filament aria-label="Quitar filamento">Quitar</button>
    </div>`;

  return `
  ${PLANNER_CSS}
  <style>
    .pp-form-grid { display:grid; grid-template-columns:minmax(0,1fr) 360px; gap:22px; align-items:start; }
    .pp-form-main { display:grid; gap:22px; }
    .pp-form-side { position:sticky; top:16px; display:grid; gap:16px; }
    .pp-step-h { display:flex; gap:12px; align-items:center; margin-bottom:12px; }
    .pp-step-n { width:28px; height:28px; border-radius:50%; background:var(--ink); color:#fff; display:grid; place-items:center; font-weight:800; font-size:13px; flex:none; }
    .pp-checks { display:grid; grid-template-columns:repeat(auto-fit,minmax(200px,1fr)); gap:10px; }
    .pp-check { display:flex; gap:12px; align-items:center; background:#fff; border:1px solid var(--line); border-radius:12px; padding:12px 14px; cursor:pointer; }
    .pp-check:has(input:checked) { border-color:#15803d; background:#f0fdf4; }
    .pp-check input { width:20px; height:20px; accent-color:#15803d; flex:none; }
    .pp-check b { font-size:14px; }
    .pp-line { padding:20px; display:grid; gap:16px; }
    .pp-line-head { display:flex; flex-wrap:wrap; justify-content:space-between; gap:14px; align-items:flex-start; }
    .pp-line-nums { display:grid; grid-template-columns:repeat(3,92px); gap:10px; }
    .pp-cells { display:grid; gap:10px; }
    .pp-cell { display:grid; grid-template-columns:150px minmax(0,1fr) minmax(0,1fr); gap:12px; align-items:end; background:var(--soft); border:1px solid var(--line); border-radius:12px; padding:12px 14px; }
    .pp-cell[hidden] { display:none; }
    .pp-cell-name { font-weight:800; font-size:14px; align-self:center; }
    .pp-cell-res { grid-column:1 / -1; font-size:12.5px; color:var(--ink2); }
    .pp-line-foot { display:flex; flex-wrap:wrap; gap:12px; align-items:center; }
    .pp-frow { display:grid; grid-template-columns:minmax(0,1fr) 92px auto auto; gap:8px; align-items:center; }
    .pp-sumline { font-size:13px; line-height:1.5; padding:10px 12px; background:var(--soft); border-radius:10px; }
    @media (max-width:1100px) { .pp-form-grid { grid-template-columns:minmax(0,1fr); } .pp-form-side { position:static; } }
    @media (max-width:720px) { .pp-cell { grid-template-columns:minmax(0,1fr); } .pp-line-nums { grid-template-columns:repeat(3,minmax(0,1fr)); } .pp-frow { grid-template-columns:minmax(0,1fr) 80px auto; } .pp-frow .pp-muted { display:none; } }
  </style>
  <div class="pp px-4 sm:px-0">
    <header class="pp-head">
      <div>
        <a href="/admin/production?tab=cronograma" class="pp-muted" style="text-decoration:underline">‹ Volver al cronograma</a>
        <h1 class="pp-h1" style="margin-top:8px">${job ? "Editar plan de" : "Planear"} ${esc(quoteFolio(quote))} <span class="pp-muted" style="font-size:16px;font-weight:600">${esc(quote.customer_name)}</span></h1>
        <p class="pp-sub">${basics.lines.map((l) => `${esc(l.name)} ×${l.quantity}`).join(" · ")}</p>
      </div>
    </header>
    ${error ? `<div class="pp-attn" style="border-color:#fecaca;background:#fef2f2;color:#991b1b" role="alert">${esc(error)}</div>` : ""}
    ${job && lines.some((l) => l.done > 0) ? `<div class="pp-attn">Ya se fabricaron o están imprimiéndose algunas piezas. Este cambio solo reparte las que faltan.</div>` : ""}
    <form action="/admin/production/plan/${quote.id}" method="post" id="plan-form">
      <input type="hidden" name="line_count" value="${lines.length}">
      <div class="pp-form-grid">
        <div class="pp-form-main">
          <section aria-labelledby="st1">
            <div class="pp-step-h"><span class="pp-step-n">1</span><h2 class="pp-h2" id="st1">¿Qué impresoras participan?</h2></div>
            <div class="pp-checks">${printers.length ? printerChecks : `<p class="pp-muted">No hay impresoras. <a style="text-decoration:underline" href="/admin/production-settings">Agrega una primero</a>.</p>`}</div>
          </section>
          <section aria-labelledby="st2">
            <div class="pp-step-h"><span class="pp-step-n">2</span><h2 class="pp-h2" id="st2">Para cada pieza: ¿cuántas caben por placa?</h2></div>
            <p class="pp-muted" style="margin-bottom:12px;font-size:13.5px">Cada pieza se imprime en placas aparte porque cambian el tamaño y el tiempo. <b>Las piezas de cada impresora las calcula el sistema</b>: va placa por placa y manda cada una a la impresora que la termine primero, contando lo que ya tiene pendiente.</p>
            <div style="display:grid;gap:16px">${lineCards}</div>
          </section>
        </div>
        <aside class="pp-form-side" aria-label="Resumen del plan">
          <section class="pp-card" style="padding:18px" aria-labelledby="pp-result">
            <h2 class="pp-h2" id="pp-result">Así quedaría el reparto</h2>
            <div style="display:grid;gap:8px;margin-top:12px" data-summary aria-live="polite"></div>
          </section>
          <section class="pp-card" style="padding:18px;display:grid;gap:10px">
            <h2 class="pp-h2">Filamento</h2>
            <div style="display:grid;gap:8px" id="filament-list">${filamentRows.map((r) => filamentRowHtml(r.id, r.grams)).join("")}</div>
            <template id="filament-tpl">${filamentRowHtml(filaments[0]?.id ?? 0, 0)}</template>
            <div><button type="button" class="pp-btn ghost sm" id="add-filament">Agregar otro color</button></div>
            <p class="pp-muted" data-filament-hint></p>
            <p class="pp-muted">Se descuenta del inventario al guardar. Si hay merma, el material perdido se descuenta solo.</p>
          </section>
          <div style="display:grid;gap:10px">
            <button class="pp-btn ok" type="submit" style="min-height:48px;font-size:14.5px">${job ? "Guardar y recalcular cronograma" : "Crear cronograma"}</button>
            <a class="pp-btn ghost" href="/admin/production?tab=cronograma" style="min-height:44px">Cancelar</a>
          </div>
        </aside>
      </div>
    </form>
  </div>
  <script>
  (function () {
    var form = document.getElementById('plan-form');
    var cards = Array.prototype.slice.call(form.querySelectorAll('[data-line]'));
    var BACKLOG = ${JSON.stringify(backlog)};
    var NAMES = ${JSON.stringify(Object.fromEntries(printers.map((p) => [p.id, p.name])))};
    function num(el) { return Math.max(0, parseFloat(el && el.value) || 0); }
    function fmt(m) { m = Math.round(m); var h = Math.floor(m / 60); var r = m % 60; return (h ? h + ' h ' : '') + (r || !h ? r + ' min' : ''); }
    function plateMin(o, n) { return n >= o.ppp ? o.min : Math.max(1, Math.round(o.min * n / o.ppp)); }
    function selected() { return Array.prototype.slice.call(form.querySelectorAll('[data-use]')).filter(function (c) { return c.checked; }).map(function (c) { return c.value; }); }

    function update() {
      var sel = selected();
      var prepared = cards.map(function (card) {
        var opts = [];
        card.querySelectorAll('[data-cell]').forEach(function (cell) {
          var on = sel.indexOf(cell.dataset.printer) >= 0;
          cell.hidden = !on;
          cell.querySelectorAll('input').forEach(function (i) { i.disabled = !on; });
          if (!on) return;
          var ppp = num(cell.querySelector('[data-ppp]')), min = num(cell.querySelector('[data-min]'));
          if (ppp >= 1 && min >= 1) opts.push({ pid: cell.dataset.printer, ppp: Math.floor(ppp), min: min, cell: cell });
        });
        var target = num(card.querySelector('[data-target]'));
        var remaining = Math.max(0, target - (parseFloat(card.dataset.done) || 0));
        var firstPpp = card.querySelector('[data-cell]:not([hidden]) [data-ppp]');
        if (firstPpp) firstPpp.setCustomValidity(opts.length || !remaining ? '' : 'Indica cuántas piezas caben por placa en al menos una impresora.');
        return { card: card, opts: opts, remaining: remaining, minpp: num(card.querySelector('[data-minpp]')), assigned: {} };
      });
      var finish = {};
      sel.forEach(function (pid) { finish[pid] = BACKLOG[pid] || 0; });
      prepared.slice().sort(function (a, b) { return b.remaining * Math.max(1, b.minpp) - a.remaining * Math.max(1, a.minpp); }).forEach(function (p) {
        var left = p.remaining;
        while (left > 0 && p.opts.length) {
          var best = p.opts[0], bestEnd = Infinity;
          p.opts.forEach(function (o) { var e = finish[o.pid] + plateMin(o, Math.min(o.ppp, left)); if (e < bestEnd - 1e-9) { best = o; bestEnd = e; } });
          var n = Math.min(best.ppp, left);
          finish[best.pid] = bestEnd; p.assigned[best.pid] = (p.assigned[best.pid] || 0) + n; left -= n;
        }
      });
      var work = {}, pieces = {};
      prepared.forEach(function (p) {
        p.card.querySelectorAll('[data-cell]').forEach(function (cell) {
          var out = cell.querySelector('[data-result]');
          if (cell.hidden) return;
          var o = p.opts.filter(function (x) { return x.pid === cell.dataset.printer; })[0];
          if (!o) { out.textContent = 'No imprime esta pieza.'; return; }
          var n = p.assigned[o.pid] || 0;
          if (!n) { out.textContent = 'Sin piezas (las demás impresoras terminan antes).'; return; }
          var full = Math.floor(n / o.ppp), rest = n - full * o.ppp;
          var minutes = full * o.min + (rest ? plateMin(o, rest) : 0);
          out.innerHTML = '<b>' + n + ' piezas</b> · ' + (full + (rest ? 1 : 0)) + ' tanda' + (full + (rest ? 1 : 0) === 1 ? '' : 's') + ' · ≈ ' + fmt(minutes);
          work[o.pid] = (work[o.pid] || 0) + minutes; pieces[o.pid] = (pieces[o.pid] || 0) + n;
        });
        var hint = p.card.querySelector('[data-line-hint]');
        if (hint && !(parseFloat(p.card.dataset.done) > 0)) hint.textContent = p.remaining ? p.remaining + ' piezas por repartir.' : '';
      });
      var html = sel.map(function (pid) {
        var w = work[pid] || 0, b = BACKLOG[pid] || 0;
        return '<p class="pp-sumline"><b>' + NAMES[pid] + ':</b> ' + (pieces[pid] || 0) + ' piezas · ≈ ' + fmt(w) + ' de impresión' + (b >= 1 ? ' + ' + fmt(b) + ' que ya tiene pendientes' : '') + ' → libre en ≈ ' + fmt(w + b) + '</p>';
      }).join('');
      form.querySelector('[data-summary]').innerHTML = html || '<p class="pp-muted">Elige al menos una impresora.</p>';
      var grams = 0; cards.forEach(function (c) { grams += num(c.querySelector('[data-target]')) * num(c.querySelector('[data-gpp]')); });
      var sum = 0; form.querySelectorAll('[name="filament_grams"]').forEach(function (i) { sum += num(i); });
      form.querySelector('[data-filament-hint]').textContent = 'Estimado para el pedido: ' + Math.round(grams) + ' g · asignado: ' + Math.round(sum) + ' g.';
    }

    cards.forEach(function (card) {
      var minpp = card.querySelector('[data-minpp]');
      card.querySelectorAll('[data-cell]').forEach(function (cell) {
        var ppp = cell.querySelector('[data-ppp]'), min = cell.querySelector('[data-min]');
        min.addEventListener('input', function () { min.dataset.touched = '1'; });
        ppp.addEventListener('input', function () { if (!min.dataset.touched && num(minpp) > 0) min.value = num(ppp) >= 1 ? Math.max(1, Math.round(num(ppp) * num(minpp))) : ''; });
      });
      minpp.addEventListener('input', function () {
        card.querySelectorAll('[data-cell]').forEach(function (cell) {
          var ppp = cell.querySelector('[data-ppp]'), min = cell.querySelector('[data-min]');
          if (!min.dataset.touched && num(ppp) >= 1) min.value = Math.max(1, Math.round(num(ppp) * num(minpp)));
        });
      });
      card.querySelector('[data-copy]').addEventListener('click', function () {
        var source = Array.prototype.slice.call(card.querySelectorAll('[data-cell]:not([hidden])')).filter(function (c) { return num(c.querySelector('[data-ppp]')) >= 1; })[0];
        if (!source) return;
        card.querySelectorAll('[data-cell]:not([hidden])').forEach(function (c) {
          c.querySelector('[data-ppp]').value = source.querySelector('[data-ppp]').value;
          c.querySelector('[data-min]').value = source.querySelector('[data-min]').value;
        });
        update();
      });
    });
    form.addEventListener('input', update);
    form.addEventListener('change', update);
    document.getElementById('add-filament').addEventListener('click', function () {
      document.getElementById('filament-list').appendChild(document.getElementById('filament-tpl').content.cloneNode(true));
      update();
    });
    form.addEventListener('click', function (e) {
      var btn = e.target.closest && e.target.closest('[data-remove-filament]');
      if (btn) { btn.closest('[data-filament-row]').remove(); update(); }
    });
    update();
  })();
  </script>`;
};

// ── Horario de trabajo ───────────────────────────────────────────────────────

const renderHoursForm = (saved = false) => {
  const hours = loadWorkHours(getConfig());
  const names = ["Domingo", "Lunes", "Martes", "Miércoles", "Jueves", "Viernes", "Sábado"];
  const order = [1, 2, 3, 4, 5, 6, 0];
  return `
  ${PLANNER_CSS}
  <style>
    .pp-day { display:grid; grid-template-columns:150px 150px 150px; gap:12px; align-items:center; padding:12px 0; border-bottom:1px solid var(--line); }
    .pp-day:last-of-type { border-bottom:0; }
    .pp-day label.pp-switch { display:flex; gap:10px; align-items:center; font-weight:800; font-size:14px; }
    .pp-day input[type=checkbox], .pp-opt input[type=checkbox] { width:20px; height:20px; accent-color:#15803d; }
    .pp-opt { display:flex; gap:12px; align-items:flex-start; padding:14px; border:1px solid var(--line); border-radius:12px; background:var(--soft); }
    @media (max-width:560px) { .pp-day { grid-template-columns:1fr 1fr; } .pp-day label.pp-switch { grid-column:1 / -1; } }
  </style>
  <div class="pp px-4 sm:px-0" style="max-width:720px">
    <header class="pp-head">
      <div>
        <a href="/admin/production?tab=cronograma" class="pp-muted" style="text-decoration:underline">‹ Volver al cronograma</a>
        <h1 class="pp-h1" style="margin-top:8px">Horario de trabajo</h1>
        <p class="pp-sub">Las tandas solo arrancan dentro de este horario, porque alguien tiene que cargar la placa. Con impresión nocturna activa pueden terminar fuera de horario.</p>
      </div>
    </header>
    ${saved ? `<div class="pp-attn" style="border-color:#86efac;background:#f0fdf4;color:#166534" role="status">Horario guardado y cronograma recalculado.</div>` : ""}
    <form action="/admin/production/hours" method="post" class="pp-card" style="padding:22px;display:grid;gap:18px">
      <div>
        ${order.map((day) => {
          const range = hours.days[day];
          return `<div class="pp-day">
            <label class="pp-switch"><input type="checkbox" name="open_${day}" ${range ? "checked" : ""}> ${names[day]}</label>
            <input type="time" name="from_${day}" value="${formatHHMM(range?.[0] ?? 540)}" class="pp-in" aria-label="Apertura del ${names[day]}">
            <input type="time" name="to_${day}" value="${formatHHMM(range?.[1] ?? 1080)}" class="pp-in" aria-label="Cierre del ${names[day]}">
          </div>`;
        }).join("")}
      </div>
      <label class="pp-opt"><input type="checkbox" name="overnight" ${hours.overnight ? "checked" : ""}>
        <span><b>Permitir impresión nocturna</b><br><span class="pp-muted">Una tanda puede arrancar antes del cierre y seguir imprimiendo toda la noche. Si lo desactivas, cada tanda debe terminar antes de cerrar.</span></span></label>
      <label class="pp-lbl" style="max-width:260px">Diferencia con la hora UTC (México centro: -6)
        <input type="number" name="offset_hours" step="0.5" min="-12" max="14" value="${hours.offsetMinutes / 60}" class="pp-in"></label>
      <div><button class="pp-btn ok" type="submit" style="min-height:46px;padding:0 22px">Guardar horario</button></div>
    </form>
  </div>`;
};

// ── Rutas ────────────────────────────────────────────────────────────────────

const safeBack = (value: unknown, fallback = "/admin/production?tab=cronograma") => {
  const target = typeof value === "string" ? value : "";
  return target.startsWith("/admin/production") && !target.startsWith("//") ? target : fallback;
};

/** Convierte "hace N minutos" o una hora HH:MM de hoy (si ya pasó) en un instante. */
const resolveMoment = (body: Record<string, unknown>, now: number, hours: WorkHours) => {
  const at = parseHHMM(formString(body.at));
  if (at !== null && formString(body.at)) {
    let t = fromLocal(localDateKey(now, hours), at, hours);
    if (t > now + 2 * MIN) t -= 1440 * MIN;
    return t;
  }
  const ago = Math.max(0, Math.min(7 * 1440, num(formString(body.ago), 0)));
  return now - ago * MIN;
};

export function registerProductionPlanner(router: Hono<any>, layout: Layout) {
  const render = (c: any, title: string, content: string) => c.html(layout(title, content, c.get("session") as SessionData | undefined));
  const fail = (c: any, back: string, error: unknown) => {
    const message = error instanceof Error ? error.message : "No se pudo completar la acción.";
    const sep = back.includes("?") ? "&" : "?";
    return c.redirect(`${back}${sep}error=${encodeURIComponent(message)}`);
  };

  router.get("/production/plan/:quoteId", requireRole([...EDIT_ROLES]), (c) => {
    const id = Number.parseInt(c.req.param("quoteId"), 10);
    const quote = getQuote(id);
    if (!quote || quote.status !== "produccion") return c.redirect("/admin/production?tab=cronograma");
    const html = renderPlanForm(id, c.req.query("error"));
    return html ? render(c, "Planear pedido", html) : c.redirect("/admin/production?tab=cronograma");
  });

  router.post("/production/plan/:quoteId", requireRole([...EDIT_ROLES]), async (c) => {
    const id = Number.parseInt(c.req.param("quoteId"), 10);
    const planUrl = `/admin/production/plan/${id}`;
    const quote = getQuote(id);
    if (!quote || quote.status !== "produccion") return c.redirect("/admin/production?tab=cronograma");
    try {
      const body = await c.req.parseBody({ all: true }) as Record<string, unknown>;
      const selected = getPrinters().filter((p) => formString(body[`use_${p.id}`]));
      if (selected.length === 0) throw new Error("Elige al menos una impresora.");
      const lineCount = Math.min(50, Math.max(0, Math.floor(num(formString(body.line_count), 0))));
      const parsed: { lineId: number | null; itemId: number | null; name: string; target: number; minPer: number; gPer: number; options: PrinterOption[] }[] = [];
      for (let i = 0; i < lineCount; i++) {
        const name = formString(body[`line_${i}_name`]).trim() || `Pieza ${i + 1}`;
        const minPer = num(formString(body[`minpp_${i}`]));
        const options: PrinterOption[] = [];
        for (const p of selected) {
          const ppp = Math.floor(num(formString(body[`ppp_${i}_${p.id}`]), 0));
          if (ppp < 1) continue;
          let minutes = Math.floor(num(formString(body[`min_${i}_${p.id}`]), 0));
          if (minutes < 1 && minPer > 0) minutes = Math.max(1, Math.round(ppp * minPer));
          if (minutes < 1) throw new Error(`Indica cuántos minutos tarda una placa de «${name}» en ${p.name}.`);
          options.push({ printerId: p.id, piecesPerPlate: ppp, minutesPerPlate: minutes });
        }
        parsed.push({
          lineId: Number.parseInt(formString(body[`line_${i}_id`]), 10) || null,
          itemId: Number.parseInt(formString(body[`line_${i}_item`]), 10) || null,
          name, minPer, gPer: num(formString(body[`gpp_${i}`])),
          target: Math.max(0, Math.floor(num(formString(body[`target_${i}`]), 0))),
          options,
        });
      }
      const filamentIds = formStringArray(body.filament_ids);
      const filamentGrams = formStringArray(body.filament_grams);
      const filaments: { filament_id: number; grams_used: number }[] = [];
      for (let i = 0; i < filamentIds.length; i++) {
        const filament_id = Number.parseInt(filamentIds[i] || "", 10);
        const grams_used = num(filamentGrams[i]);
        if (filament_id && grams_used > 0) filaments.push({ filament_id, grams_used });
      }
      const existing = getJobByQuote(id);
      if (existing) {
        const inputs: LinePlanInput[] = parsed.filter((l) => l.lineId).map((l) => ({ lineId: l.lineId!, targetPieces: l.target || undefined, options: l.options }));
        replanJob(existing.id, inputs, filaments);
      } else {
        const lines: LineInput[] = parsed.filter((l) => l.target >= 1).map((l) => ({
          quoteItemId: l.itemId, name: l.name, targetPieces: l.target, gPerPiece: l.gPer, minPerPiece: l.minPer, options: l.options,
        }));
        createProductionJob({ quoteId: id, lines, filaments });
      }
      return c.redirect("/admin/production?tab=cronograma");
    } catch (error) {
      return fail(c, planUrl, error);
    }
  });

  const batchAction = (name: string, handler: (batchId: number, body: Record<string, unknown>, now: number, hours: WorkHours) => void) =>
    router.post(`/production/batch/:id/${name}`, requireRole([...EDIT_ROLES]), async (c) => {
      const body = await c.req.parseBody() as Record<string, unknown>;
      const back = safeBack(body.return_to);
      try {
        handler(Number.parseInt(c.req.param("id"), 10), body, Date.now(), loadWorkHours(getConfig()));
        return c.redirect(back);
      } catch (error) {
        return fail(c, back, error);
      }
    });

  batchAction("start", (id, body, now, hours) => startBatch(id, resolveMoment(body, now, hours), now));
  batchAction("finish", (id, body, now, hours) => {
    const note = formString(body.note).trim().slice(0, 300) || null;
    finishBatch(id, Math.floor(num(formString(body.good), 0)), resolveMoment(body, now, hours), note, now);
  });
  batchAction("extend", (id, body, now) => extendBatch(id, Math.floor(num(formString(body.minutes), 30)), now));
  batchAction("postpone", (id, body, now) => postponeBatch(id, now + Math.max(5, Math.min(2880, Math.floor(num(formString(body.minutes), 30)))) * MIN, now));

  batchAction("edit", (id, body, now) => {
    const printerId = Number.parseInt(formString(body.printer_id), 10);
    updateBatch(id, {
      pieces: Math.floor(num(formString(body.pieces), 0)),
      minutes: Math.floor(num(formString(body.minutes), 0)),
      printerId: printerId > 0 ? printerId : undefined,
    }, now);
  });
  batchAction("delete", (id, _body, now) => deleteBatch(id, now));
  batchAction("unstart", (id, _body, now) => unstartBatch(id, now));

  router.post("/production/block", requireRole([...EDIT_ROLES]), async (c) => {
    const body = await c.req.parseBody() as Record<string, unknown>;
    const back = safeBack(body.return_to);
    try {
      const now = Date.now();
      const hours = loadWorkHours(getConfig());
      const printerId = Number.parseInt(formString(body.printer_id), 10);
      if (!getPrinters().some((p) => p.id === printerId)) throw new Error("Elige una impresora.");
      const duration = Math.round(num(formString(body.hours), 0) * 60);
      if (duration < 5) throw new Error("Indica cuántas horas la ocupas.");
      const atRaw = formString(body.at);
      let start = now;
      if (atRaw) {
        const minute = parseHHMM(atRaw);
        if (minute === null) throw new Error("La hora no es válida.");
        start = fromLocal(localDateKey(now, hours), minute, hours);
        if (start + duration * MIN <= now) start += 1440 * MIN; // esa hora de hoy ya pasó: se entiende mañana
      }
      addBlock(printerId, start, start + duration * MIN, formString(body.note).trim().slice(0, 80) || null, now);
      return c.redirect(back);
    } catch (error) {
      return fail(c, back, error);
    }
  });

  router.post("/production/block/:id/end", requireRole([...EDIT_ROLES]), async (c) => {
    const body = await c.req.parseBody() as Record<string, unknown>;
    endBlockNow(Number.parseInt(c.req.param("id"), 10));
    return c.redirect(safeBack(body.return_to));
  });

  router.post("/production/job/:id/move", requireRole([...EDIT_ROLES]), async (c) => {
    const body = await c.req.parseBody() as Record<string, unknown>;
    moveJob(Number.parseInt(c.req.param("id"), 10), formString(body.dir) === "-1" ? -1 : 1);
    return c.redirect(safeBack(body.return_to));
  });

  router.post("/production/job/:id/remove", requireRole([...EDIT_ROLES]), async (c) => {
    const body = await c.req.parseBody() as Record<string, unknown>;
    removeJob(Number.parseInt(c.req.param("id"), 10));
    return c.redirect(safeBack(body.return_to));
  });

  router.post("/production/replan", requireRole([...EDIT_ROLES]), async (c) => {
    const body = await c.req.parseBody() as Record<string, unknown>;
    replanProduction();
    return c.redirect(safeBack(body.return_to));
  });

  router.get("/production/hours", requireRole(["superusuario", "admin"]), (c) => render(c, "Horario de trabajo", renderHoursForm(c.req.query("saved") === "1")));

  router.post("/production/hours", requireRole(["superusuario", "admin"]), async (c) => {
    const body = await c.req.parseBody() as Record<string, unknown>;
    const current = loadWorkHours(getConfig());
    const days = [0, 1, 2, 3, 4, 5, 6].map((day) => {
      if (!formString(body[`open_${day}`])) return null;
      const from = parseHHMM(formString(body[`from_${day}`]));
      const to = parseHHMM(formString(body[`to_${day}`]));
      return from !== null && to !== null && to > from ? ([from, to] as [number, number]) : current.days[day] ?? null;
    });
    const offset = Math.round(num(formString(body.offset_hours), current.offsetMinutes / 60) * 60);
    const next: WorkHours = { offsetMinutes: Math.max(-720, Math.min(840, offset)), days, overnight: !!formString(body.overnight) };
    updateConfig({ [WORK_HOURS_CONFIG_KEY]: serializeWorkHours(next) });
    replanProduction();
    return c.redirect("/admin/production/hours?saved=1");
  });
}
