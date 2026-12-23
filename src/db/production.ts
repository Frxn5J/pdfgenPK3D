import { db } from "./client";
import { getConfig } from "./config";
import { applyQuoteSchedule, getQuote, getQuoteFilaments } from "./quotes";
import {
  type BalanceOption, type BatchStatus, type PlanBatch,
  type BusyBlock, balanceAssignments, computePlan, loadWorkHours, printingExpectedEnd, splitIntoBatches,
} from "../lib/production-schedule";

// Planificador de producción. Un pedido (job) se divide en líneas, una por cada
// pieza/producto del pedido, porque cada una tiene su propia placa y su propio
// tiempo. Cada línea se reparte entre las impresoras elegidas en tandas (una placa
// = una tanda). Solo se guardan hechos (qué se asignó, qué empezó, qué terminó y
// cuántas piezas buenas salieron): las horas planeadas se recalculan con
// `replanProduction` cada vez que algo cambia, así el cronograma refleja la realidad.

export interface ProductionJob {
  id: number;
  quote_id: number;
  target_pieces: number;
  good_pieces: number;
  scrap_pieces: number;
  g_per_piece: number;
  min_per_piece: number;
  priority: number;
  status: "planned" | "done";
  created_at: string;
}

export interface ProductionLine {
  id: number;
  job_id: number;
  quote_item_id: number | null;
  name: string;
  target_pieces: number;
  good_pieces: number;
  scrap_pieces: number;
  g_per_piece: number;
  min_per_piece: number;
  sort_order: number;
}

export interface ProductionAssignment {
  id: number;
  job_id: number;
  line_id: number;
  printer_id: number;
  pieces_assigned: number;
  pieces_per_plate: number;
  minutes_per_plate: number;
  active: number;
}

export interface ProductionBatch {
  id: number;
  job_id: number;
  line_id: number;
  assignment_id: number;
  printer_id: number;
  seq: number;
  planned_pieces: number;
  est_minutes: number;
  status: BatchStatus;
  planned_start: string | null;
  planned_end: string | null;
  started_at: string | null;
  finished_at: string | null;
  good_pieces: number | null;
  hold_until: string | null;
  note: string | null;
}

export interface ProductionBlock { id: number; printer_id: number; start_at: string; end_at: string; note: string | null }

/** Cuántas piezas de una línea caben en una placa de una impresora y cuánto tarda esa placa. */
export type PrinterOption = BalanceOption;

export interface LineInput {
  quoteItemId: number | null;
  name: string;
  targetPieces: number;
  gPerPiece: number;
  minPerPiece: number;
  options: PrinterOption[];
}

export interface FilamentEntry { filament_id: number; grams_used: number }

const MIN = 60_000;
const toIso = (ms: number) => new Date(ms).toISOString();
const toMs = (value: string | null) => (value ? Date.parse(value) : null);
const posInt = (value: number, fallback = 1) => (Number.isFinite(value) && value >= 1 ? Math.floor(value) : fallback);

// ── Lecturas ─────────────────────────────────────────────────────────────────

export const getJobs = () => db.query<ProductionJob, []>(`SELECT * FROM production_jobs ORDER BY priority ASC, id ASC`).all();
export const getJob = (id: number) => db.query<ProductionJob, [number]>(`SELECT * FROM production_jobs WHERE id = ?`).get(id) || null;
export const getJobByQuote = (quoteId: number) => db.query<ProductionJob, [number]>(`SELECT * FROM production_jobs WHERE quote_id = ?`).get(quoteId) || null;
export const getLines = (jobId: number) => db.query<ProductionLine, [number]>(`SELECT * FROM production_lines WHERE job_id = ? ORDER BY sort_order ASC, id ASC`).all(jobId);
export const getLine = (id: number) => db.query<ProductionLine, [number]>(`SELECT * FROM production_lines WHERE id = ?`).get(id) || null;
export const getAssignments = (jobId: number, onlyActive = false) =>
  db.query<ProductionAssignment, [number]>(`SELECT * FROM production_assignments WHERE job_id = ? ${onlyActive ? "AND active = 1" : ""} ORDER BY id ASC`).all(jobId);
export const getBatch = (id: number) => db.query<ProductionBatch, [number]>(`SELECT * FROM production_batches WHERE id = ?`).get(id) || null;
export const getBatchesForJob = (jobId: number) => db.query<ProductionBatch, [number]>(`SELECT * FROM production_batches WHERE job_id = ? ORDER BY seq ASC, id ASC`).all(jobId);
/** Ocupaciones que todavía no terminan (o que empiezan más adelante). */
export const getBlocks = (sinceMs = Date.now()) =>
  db.query<ProductionBlock, [string]>(`SELECT * FROM production_blocks WHERE end_at > ? ORDER BY start_at ASC, id ASC`).all(new Date(sinceMs).toISOString());
export const getAllBatches = () => db.query<ProductionBatch, []>(`SELECT * FROM production_batches ORDER BY id ASC`).all();

/** Tandas de pedidos que siguen en producción (las que importan para el cronograma). */
const getLiveBatches = () => db.query<ProductionBatch & { priority: number }, []>(`
  SELECT b.*, j.priority AS priority
  FROM production_batches b
  JOIN production_jobs j ON j.id = b.job_id
  JOIN quotes q ON q.id = j.quote_id
  WHERE q.status = 'produccion'
  ORDER BY b.id ASC
`).all();

/** Minutos de trabajo que cada impresora ya tiene comprometidos (imprimiendo + pendientes). */
export function printerBacklogMinutes(now = Date.now(), excludePlannedOfJob?: number): Record<number, number> {
  const out: Record<number, number> = {};
  for (const b of getLiveBatches()) {
    if (b.status === "printing") {
      const end = printingExpectedEnd({ startedAt: toMs(b.started_at), estMinutes: b.est_minutes });
      out[b.printer_id] = (out[b.printer_id] ?? 0) + Math.max(0, (end - now) / MIN);
    } else if (b.status === "planned" && b.job_id !== excludePlannedOfJob) {
      out[b.printer_id] = (out[b.printer_id] ?? 0) + b.est_minutes;
    }
  }
  return out;
}

// ── Cálculo de lo planeado ───────────────────────────────────────────────────

export function replanProduction(now = Date.now()) {
  const hours = loadWorkHours(getConfig());
  const live = getLiveBatches();
  const input: PlanBatch[] = live
    .filter((b) => b.status === "planned" || b.status === "printing")
    .map((b) => ({
      id: b.id,
      printerId: b.printer_id,
      jobId: b.job_id,
      jobPriority: b.priority,
      seq: b.seq,
      estMinutes: b.est_minutes,
      status: b.status,
      startedAt: toMs(b.started_at),
      holdUntil: toMs(b.hold_until),
    }));
  const blocks: BusyBlock[] = getBlocks(now).map((b) => ({ printerId: b.printer_id, start: Date.parse(b.start_at), end: Date.parse(b.end_at) }));
  const plan = computePlan(input, now, hours, blocks);
  const update = db.prepare(`UPDATE production_batches SET planned_start = ?, planned_end = ? WHERE id = ?`);
  db.transaction(() => {
    for (const b of live) {
      if (b.status !== "planned") continue;
      const slot = plan.get(b.id);
      if (slot) update.run(toIso(slot.start), toIso(slot.end), b.id);
    }
  })();
}

const batchMinutes = (a: ProductionAssignment, pieces: number) =>
  pieces >= a.pieces_per_plate ? Math.max(1, Math.round(a.minutes_per_plate)) : Math.max(1, Math.round((a.minutes_per_plate * pieces) / a.pieces_per_plate));

const nextSeq = (jobId: number) => (db.query<{ m: number | null }, [number]>(`SELECT MAX(seq) AS m FROM production_batches WHERE job_id = ?`).get(jobId)?.m ?? 0) + 1;

const insertBatches = (job: ProductionJob, a: ProductionAssignment, pieces: number) => {
  const insert = db.prepare(`
    INSERT INTO production_batches (job_id, line_id, assignment_id, printer_id, seq, planned_pieces, est_minutes)
    VALUES (?, ?, ?, ?, ?, ?, ?)
  `);
  let seq = nextSeq(job.id);
  for (const spec of splitIntoBatches(pieces, a.pieces_per_plate, a.minutes_per_plate)) {
    insert.run(job.id, a.line_id, a.id, a.printer_id, seq++, spec.pieces, spec.minutes);
  }
};

/** Suma de las líneas en el pedido y estado (terminado cuando todas las piezas buenas están listas). */
export function syncJobTotals(jobId: number) {
  const lines = getLines(jobId);
  const batches = getBatchesForJob(jobId);
  const open = batches.some((b) => b.status === "planned" || b.status === "printing");
  const target = lines.reduce((s, l) => s + l.target_pieces, 0);
  const good = lines.reduce((s, l) => s + l.good_pieces, 0);
  const scrap = lines.reduce((s, l) => s + l.scrap_pieces, 0);
  const done = !open && lines.length > 0 && lines.every((l) => l.good_pieces >= l.target_pieces);
  db.run(`UPDATE production_jobs SET target_pieces = ?, good_pieces = ?, scrap_pieces = ?, status = ? WHERE id = ?`, [target, good, scrap, done ? "done" : "planned", jobId]);
}

/**
 * Deja las tandas pendientes de una línea exactamente en lo que falta por
 * fabricar: agrega tandas si hay merma, recorta si se produjo de más y completa
 * primero las placas que quedaron a medias.
 */
export function reconcileLine(lineId: number, now = Date.now(), protectBatchId?: number) {
  const line = getLine(lineId);
  if (!line) return;
  const job = getJob(line.job_id);
  if (!job) return;
  const batches = getBatchesForJob(job.id).filter((b) => b.line_id === lineId);
  const inFlight = batches.filter((b) => b.status === "printing").reduce((sum, b) => sum + b.planned_pieces, 0);
  const need = Math.max(0, line.target_pieces - line.good_pieces - inFlight);
  const planned = batches.filter((b) => b.status === "planned");
  const plannedSum = planned.reduce((sum, b) => sum + b.planned_pieces, 0);
  // La tanda que acabas de editar a mano no se vuelve a tocar: el ajuste se hace en las demás.
  const adjustable = planned.filter((b) => b.id !== protectBatchId);
  const assignments = getAssignments(job.id).filter((a) => a.line_id === lineId);
  const active = assignments.filter((a) => a.active === 1);
  const assignmentById = new Map(assignments.map((a) => [a.id, a]));

  if (plannedSum > need) {
    let excess = plannedSum - need;
    for (const b of [...adjustable].sort((x, y) => y.seq - x.seq || y.id - x.id)) {
      if (excess <= 0) break;
      const a = assignmentById.get(b.assignment_id);
      if (b.planned_pieces <= excess) {
        db.run(`DELETE FROM production_batches WHERE id = ?`, [b.id]);
        excess -= b.planned_pieces;
      } else {
        const pieces = b.planned_pieces - excess;
        db.run(`UPDATE production_batches SET planned_pieces = ?, est_minutes = ? WHERE id = ?`, [pieces, a ? batchMinutes(a, pieces) : b.est_minutes, b.id]);
        excess = 0;
      }
    }
  } else if (plannedSum < need && active.length > 0) {
    let missing = need - plannedSum;
    // 1) Completa placas incompletas que aún no empiezan.
    for (const b of [...adjustable].sort((x, y) => y.seq - x.seq || y.id - x.id)) {
      const a = assignmentById.get(b.assignment_id);
      if (!a || missing <= 0) continue;
      const room = a.pieces_per_plate - b.planned_pieces;
      if (room > 0) {
        const add = Math.min(room, missing);
        db.run(`UPDATE production_batches SET planned_pieces = ?, est_minutes = ? WHERE id = ?`, [b.planned_pieces + add, batchMinutes(a, b.planned_pieces + add), b.id]);
        missing -= add;
      }
    }
    // 2) El resto va placa por placa a la impresora que la termine primero.
    if (missing > 0) {
      const backlog = printerBacklogMinutes(now);
      const split = balanceAssignments(
        [{ key: lineId, pieces: missing, options: active.map((a) => ({ printerId: a.printer_id, piecesPerPlate: a.pieces_per_plate, minutesPerPlate: a.minutes_per_plate })) }],
        backlog,
      ).get(lineId);
      for (const a of active) {
        const pieces = split?.get(a.printer_id) ?? 0;
        if (pieces > 0) insertBatches(job, a, pieces);
      }
    }
  }
};

export function reconcileJob(jobId: number, now = Date.now()) {
  for (const line of getLines(jobId)) reconcileLine(line.id, now);
  syncJobTotals(jobId);
}

// ── Crear y replanificar pedidos ─────────────────────────────────────────────

const validOptions = (options: PrinterOption[]) =>
  options.filter((o) => Number.isFinite(o.printerId) && o.printerId > 0 && o.piecesPerPlate >= 1 && o.minutesPerPlate >= 1)
    .map((o) => ({ printerId: o.printerId, piecesPerPlate: Math.floor(o.piecesPerPlate), minutesPerPlate: Math.round(o.minutesPerPlate) }));

/**
 * Reparte lo que falta de cada línea entre sus impresoras, todas juntas para que
 * terminen parejo y respetando lo que cada impresora ya tiene pendiente.
 * Reemplaza solo las tandas que todavía no empiezan.
 */
function planLines(job: ProductionJob, entries: { line: ProductionLine; options: PrinterOption[] }[], now: number) {
  if (entries.length === 0) return;
  const ids = entries.map((e) => e.line.id);
  const marks = ids.map(() => "?").join(",");
  db.run(`DELETE FROM production_batches WHERE job_id = ? AND status = 'planned' AND line_id IN (${marks})`, [job.id, ...ids]);
  db.run(`UPDATE production_assignments SET active = 0 WHERE job_id = ? AND line_id IN (${marks})`, [job.id, ...ids]);

  const batches = getBatchesForJob(job.id);
  const remainingOf = (line: ProductionLine) => {
    const inFlight = batches.filter((b) => b.line_id === line.id && b.status === "printing").reduce((s, b) => s + b.planned_pieces, 0);
    return Math.max(0, line.target_pieces - line.good_pieces - inFlight);
  };
  const prepared = entries.map((e) => ({ ...e, options: validOptions(e.options), remaining: remainingOf(e.line) }));
  // Primero lo más pesado: así lo ligero rellena los huecos y las impresoras terminan parejas.
  prepared.sort((a, b) => b.remaining * Math.max(1, b.line.min_per_piece) - a.remaining * Math.max(1, a.line.min_per_piece));

  const split = balanceAssignments(
    prepared.map((p) => ({ key: p.line.id, pieces: p.remaining, options: p.options })),
    printerBacklogMinutes(now, job.id),
  );
  const insertAssignment = db.prepare(`
    INSERT INTO production_assignments (job_id, line_id, printer_id, pieces_assigned, pieces_per_plate, minutes_per_plate)
    VALUES (?, ?, ?, ?, ?, ?) RETURNING id
  `);
  for (const p of prepared) {
    for (const o of p.options) {
      const pieces = split.get(p.line.id)?.get(o.printerId) ?? 0;
      const row = insertAssignment.get(job.id, p.line.id, o.printerId, pieces, o.piecesPerPlate, o.minutesPerPlate) as { id: number };
      if (pieces > 0) {
        insertBatches(job, { id: row.id, job_id: job.id, line_id: p.line.id, printer_id: o.printerId, pieces_assigned: pieces, pieces_per_plate: o.piecesPerPlate, minutes_per_plate: o.minutesPerPlate, active: 1 }, pieces);
      }
    }
  }
}

export interface JobInput {
  quoteId: number;
  lines: LineInput[];
  filaments: FilamentEntry[];
}

const syncLegacyQuoteFields = (quoteId: number, filaments: FilamentEntry[] | null) => {
  const job = getJobByQuote(quoteId);
  const batches = job ? getBatchesForJob(job.id) : [];
  const first = batches.find((b) => b.status === "planned" || b.status === "printing") ?? batches[0];
  const entries = filaments ?? getQuoteFilaments(quoteId).map((f) => ({ filament_id: f.filament_id, grams_used: f.grams_used }));
  applyQuoteSchedule(quoteId, first?.printer_id ?? null, first ? (first.started_at || first.planned_start) : null, entries);
};

export function createProductionJob(input: JobInput, now = Date.now()): number {
  const quote = getQuote(input.quoteId);
  if (!quote) throw new Error("Pedido no encontrado.");
  if (getJobByQuote(input.quoteId)) throw new Error("Este pedido ya está en el plan.");
  const lines = input.lines.filter((l) => l.targetPieces >= 1);
  if (lines.length === 0) throw new Error("El pedido no tiene piezas por fabricar.");
  for (const l of lines) {
    if (validOptions(l.options).length === 0) throw new Error(`Indica cuántas piezas de «${l.name}» caben por placa en al menos una impresora.`);
  }
  const priority = (db.query<{ m: number | null }, []>(`SELECT MAX(priority) AS m FROM production_jobs`).get()?.m ?? 0) + 1;
  const jobId = db.transaction(() => {
    const row = db.query<{ id: number }, [number, number, number]>(`
      INSERT INTO production_jobs (quote_id, target_pieces, priority) VALUES (?, ?, ?) RETURNING id
    `).get(input.quoteId, lines.reduce((s, l) => s + posInt(l.targetPieces), 0), priority)!;
    const insertLine = db.prepare(`
      INSERT INTO production_lines (job_id, quote_item_id, name, target_pieces, g_per_piece, min_per_piece, sort_order)
      VALUES (?, ?, ?, ?, ?, ?, ?) RETURNING id
    `);
    const entries = lines.map((l, index) => {
      const lineRow = insertLine.get(row.id, l.quoteItemId, l.name, posInt(l.targetPieces), Math.max(0, l.gPerPiece), Math.max(0, l.minPerPiece), index) as { id: number };
      return { line: getLine(lineRow.id)!, options: l.options };
    });
    planLines(getJob(row.id)!, entries, now);
    syncJobTotals(row.id);
    return row.id;
  })();
  replanProduction(now);
  syncLegacyQuoteFields(input.quoteId, input.filaments);
  return jobId;
}

export interface LinePlanInput { lineId: number; targetPieces?: number; options: PrinterOption[] }

/** Vuelve a repartir lo que falta de un pedido (las tandas ya impresas se respetan). */
export function replanJob(jobId: number, inputs: LinePlanInput[], filaments: FilamentEntry[] | null, now = Date.now()) {
  const job = getJob(jobId);
  if (!job) throw new Error("Pedido no encontrado.");
  const lines = new Map(getLines(jobId).map((l) => [l.id, l]));
  for (const input of inputs) {
    const line = lines.get(input.lineId);
    if (!line) continue;
    const remaining = Math.max(0, (input.targetPieces ?? line.target_pieces) - line.good_pieces);
    if (remaining > 0 && validOptions(input.options).length === 0) throw new Error(`Indica cuántas piezas de «${line.name}» caben por placa en al menos una impresora.`);
  }
  db.transaction(() => {
    for (const input of inputs) {
      if (input.targetPieces !== undefined) db.run(`UPDATE production_lines SET target_pieces = ? WHERE id = ?`, [posInt(input.targetPieces), input.lineId]);
    }
    const entries = inputs.filter((i) => lines.has(i.lineId)).map((i) => ({ line: getLine(i.lineId)!, options: i.options }));
    planLines(getJob(jobId)!, entries, now);
    reconcileJob(jobId, now);
  })();
  replanProduction(now);
  syncLegacyQuoteFields(job.quote_id, filaments);
}

export function removeJob(jobId: number, now = Date.now()) {
  const job = getJob(jobId);
  if (!job) return;
  const used = getBatchesForJob(jobId).some((b) => b.status !== "planned");
  db.transaction(() => {
    db.run(`DELETE FROM production_batches WHERE job_id = ?`, [jobId]);
    db.run(`DELETE FROM production_assignments WHERE job_id = ?`, [jobId]);
    db.run(`DELETE FROM production_lines WHERE job_id = ?`, [jobId]);
    db.run(`DELETE FROM production_jobs WHERE id = ?`, [jobId]);
  })();
  // Si todavía no se imprimió nada, el filamento reservado regresa al inventario.
  if (!used) applyQuoteSchedule(job.quote_id, null, null, []);
  replanProduction(now);
}

export function moveJob(jobId: number, direction: -1 | 1, now = Date.now()) {
  const jobs = getJobs();
  const index = jobs.findIndex((j) => j.id === jobId);
  const other = jobs[index + direction];
  if (index < 0 || !other) return;
  const current = jobs[index]!;
  db.transaction(() => {
    db.run(`UPDATE production_jobs SET priority = ? WHERE id = ?`, [other.priority, current.id]);
    db.run(`UPDATE production_jobs SET priority = ? WHERE id = ?`, [current.priority, other.id]);
    // Si tenían la misma prioridad el intercambio no cambiaría nada: se separan.
    if (other.priority === current.priority) db.run(`UPDATE production_jobs SET priority = priority + ? WHERE id = ?`, [direction, current.id]);
  })();
  replanProduction(now);
}

// ── Lo que pasa en las impresoras ────────────────────────────────────────────

export const printerCurrentBatch = (printerId: number) =>
  db.query<ProductionBatch, [number]>(`SELECT * FROM production_batches WHERE printer_id = ? AND status = 'printing' ORDER BY id ASC LIMIT 1`).get(printerId) || null;

export function startBatch(batchId: number, startedAtMs: number, now = Date.now()) {
  const batch = getBatch(batchId);
  if (!batch || batch.status !== "planned") throw new Error("Esa tanda ya no está pendiente.");
  if (printerCurrentBatch(batch.printer_id)) throw new Error("La impresora ya tiene una tanda imprimiendo. Marca primero que terminó.");
  db.run(`UPDATE production_batches SET status = 'printing', started_at = ?, hold_until = NULL WHERE id = ?`, [toIso(startedAtMs), batchId]);
  replanProduction(now);
  syncLegacyQuoteFields(getJob(batch.job_id)!.quote_id, null);
}

export function postponeBatch(batchId: number, holdUntilMs: number, now = Date.now()) {
  const batch = getBatch(batchId);
  if (!batch || batch.status !== "planned") return;
  db.run(`UPDATE production_batches SET hold_until = ? WHERE id = ?`, [toIso(holdUntilMs), batchId]);
  replanProduction(now);
}

export function extendBatch(batchId: number, extraMinutes: number, now = Date.now()) {
  const batch = getBatch(batchId);
  if (!batch || batch.status !== "printing") return;
  db.run(`UPDATE production_batches SET est_minutes = est_minutes + ? WHERE id = ?`, [posInt(extraMinutes), batchId]);
  replanProduction(now);
}

const applyFilamentScrap = (quoteId: number, grams: number) => {
  if (!(grams > 0)) return;
  const entries = getQuoteFilaments(quoteId);
  const main = [...entries].sort((a, b) => b.grams_used - a.grams_used)[0];
  if (!main) return;
  db.run(`UPDATE quote_filaments SET grams_used = grams_used + ? WHERE id = ?`, [grams, main.id]);
  db.run(`UPDATE filaments SET stock_grams = stock_grams - ? WHERE id = ?`, [grams, main.filament_id]);
};

/**
 * Cierra una tanda con las piezas buenas que salieron. Lo que faltó (merma) se
 * vuelve a programar solo y el material perdido se descuenta del inventario.
 */
export function finishBatch(batchId: number, goodPieces: number, finishedAtMs: number, note: string | null = null, now = Date.now()) {
  const batch = getBatch(batchId);
  if (!batch || (batch.status !== "printing" && batch.status !== "planned")) throw new Error("Esa tanda ya estaba cerrada.");
  const job = getJob(batch.job_id);
  const line = getLine(batch.line_id);
  if (!job || !line) throw new Error("Pedido no encontrado.");
  const good = Math.max(0, Math.min(99999, Math.floor(goodPieces || 0)));
  const scrap = Math.max(0, batch.planned_pieces - good);
  db.transaction(() => {
    db.run(
      `UPDATE production_batches SET status = ?, started_at = COALESCE(started_at, ?), finished_at = ?, good_pieces = ?, note = ?, hold_until = NULL WHERE id = ?`,
      [good > 0 ? "done" : "failed", toIso(finishedAtMs - batch.est_minutes * MIN), toIso(finishedAtMs), good, note, batchId],
    );
    db.run(`UPDATE production_lines SET good_pieces = good_pieces + ?, scrap_pieces = scrap_pieces + ? WHERE id = ?`, [good, scrap, line.id]);
    if (scrap > 0) applyFilamentScrap(job.quote_id, scrap * line.g_per_piece);
    reconcileLine(line.id, now);
    syncJobTotals(job.id);
  })();
  replanProduction(now);
}

// ── Ocupar una impresora por ratos ───────────────────────────────────────────

/** Marca la impresora como ocupada con otra cosa entre `startMs` y `endMs`; el cronograma la rodea. */
export function addBlock(printerId: number, startMs: number, endMs: number, note: string | null, now = Date.now()) {
  if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || endMs <= startMs) throw new Error("El rato de ocupación debe terminar después de empezar.");
  db.run(`INSERT INTO production_blocks (printer_id, start_at, end_at, note) VALUES (?, ?, ?, ?)`, [printerId, toIso(startMs), toIso(endMs), note]);
  replanProduction(now);
}

export function removeBlock(blockId: number, now = Date.now()) {
  db.run(`DELETE FROM production_blocks WHERE id = ?`, [blockId]);
  replanProduction(now);
}

/** "Ya la desocupé": el bloque termina en este momento. */
export function endBlockNow(blockId: number, now = Date.now()) {
  const block = db.query<ProductionBlock, [number]>(`SELECT * FROM production_blocks WHERE id = ?`).get(blockId);
  if (!block) return;
  if (Date.parse(block.start_at) >= now) db.run(`DELETE FROM production_blocks WHERE id = ?`, [blockId]);
  else db.run(`UPDATE production_blocks SET end_at = ? WHERE id = ?`, [toIso(now), blockId]);
  replanProduction(now);
}

// ── Editar tandas ya planeadas o en curso ────────────────────────────────────

const ensureAssignment = (jobId: number, template: ProductionAssignment, printerId: number): ProductionAssignment => {
  const found = getAssignments(jobId, true).find((a) => a.line_id === template.line_id && a.printer_id === printerId);
  if (found) return found;
  const row = db.query<{ id: number }, [number, number, number, number, number]>(`
    INSERT INTO production_assignments (job_id, line_id, printer_id, pieces_assigned, pieces_per_plate, minutes_per_plate)
    VALUES (?, ?, ?, 0, ?, ?) RETURNING id
  `).get(jobId, template.line_id, printerId, template.pieces_per_plate, template.minutes_per_plate)!;
  return { ...template, id: row.id, printer_id: printerId, pieces_assigned: 0, active: 1 };
};

export interface BatchPatch { pieces?: number; minutes?: number; printerId?: number }

/**
 * Cambia una tanda a mano. Pendiente: piezas, minutos e impresora. En curso:
 * piezas y minutos totales. Las piezas que sobren o falten se reacomodan en las
 * demás tandas del pedido para que el total no cambie.
 */
export function updateBatch(batchId: number, patch: BatchPatch, now = Date.now()) {
  const batch = getBatch(batchId);
  if (!batch || (batch.status !== "planned" && batch.status !== "printing")) throw new Error("Solo se pueden editar tandas pendientes o en curso.");
  const job = getJob(batch.job_id);
  if (!job) throw new Error("Pedido no encontrado.");
  const pieces = patch.pieces === undefined ? batch.planned_pieces : posInt(patch.pieces, 0);
  const minutes = patch.minutes === undefined ? batch.est_minutes : posInt(patch.minutes, 0);
  if (pieces < 1) throw new Error("La tanda necesita al menos 1 pieza.");
  if (minutes < 1) throw new Error("La tanda necesita al menos 1 minuto.");
  let printerId = batch.printer_id;
  let assignmentId = batch.assignment_id;
  if (patch.printerId && patch.printerId !== batch.printer_id) {
    if (batch.status === "printing") throw new Error("Una tanda que ya está imprimiendo no se puede pasar a otra impresora. Detenla y se reprograma lo que falte.");
    const template = getAssignments(job.id).find((a) => a.id === batch.assignment_id);
    if (!template) throw new Error("No se encontró la configuración de la placa.");
    const target = ensureAssignment(job.id, template, patch.printerId);
    printerId = patch.printerId;
    assignmentId = target.id;
  }
  db.transaction(() => {
    db.run(`UPDATE production_batches SET planned_pieces = ?, est_minutes = ?, printer_id = ?, assignment_id = ? WHERE id = ?`, [pieces, minutes, printerId, assignmentId, batchId]);
    reconcileLine(batch.line_id, now, batchId);
    syncJobTotals(job.id);
  })();
  replanProduction(now);
}

/** Quita una tanda pendiente; sus piezas se reparten en las demás tandas del pedido. */
export function deleteBatch(batchId: number, now = Date.now()) {
  const batch = getBatch(batchId);
  if (!batch || batch.status !== "planned") throw new Error("Solo se pueden quitar tandas pendientes.");
  db.transaction(() => {
    db.run(`DELETE FROM production_batches WHERE id = ?`, [batchId]);
    reconcileLine(batch.line_id, now);
    syncJobTotals(batch.job_id);
  })();
  replanProduction(now);
}

/** "Me equivoqué, todavía no empezó": la tanda en curso vuelve a pendiente. */
export function unstartBatch(batchId: number, now = Date.now()) {
  const batch = getBatch(batchId);
  if (!batch || batch.status !== "printing") throw new Error("Esa tanda no está imprimiendo.");
  db.run(`UPDATE production_batches SET status = 'planned', started_at = NULL WHERE id = ?`, [batchId]);
  replanProduction(now);
}

// ── Consultas de apoyo para la vista ─────────────────────────────────────────

/** Pedidos pagados (en producción) que todavía no tienen plan. */
export const getQuotesToPlan = () => db.query<{ id: number }, []>(`
  SELECT q.id FROM quotes q
  WHERE q.status = 'produccion' AND NOT EXISTS (SELECT 1 FROM production_jobs j WHERE j.quote_id = q.id)
  ORDER BY q.id ASC
`).all().map((r) => r.id);

export const getLiveJobs = () => db.query<ProductionJob, []>(`
  SELECT j.* FROM production_jobs j JOIN quotes q ON q.id = j.quote_id
  WHERE q.status = 'produccion' ORDER BY j.priority ASC, j.id ASC
`).all();
