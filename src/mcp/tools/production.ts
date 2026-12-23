import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import {
  addBlock, createProductionJob, db, deleteBatch, endBlockNow, extendBatch, finishBatch, getAllBatches, getAssignments, getBatch, getBatchesForJob,
  getBlocks, getFilaments, getJob, getJobByQuote, getJobs, getLines, getLiveJobs, getPrinters, getQuote, getQuoteItemsWithProducts,
  getQuotesToPlan, moveJob, postponeBatch, printerBacklogMinutes, removeBlock, removeJob, replanJob, replanProduction, startBatch, unstartBatch,
  updateBatch, updateConfig, type LineInput, type LinePlanInput, type PrinterOption, type ProductionJob,
} from "../../db/schema";
import {
  formatDayClock, formatDuration, formatHHMM, parseHHMM, printingExpectedEnd, serializeWorkHours, WORK_HOURS_CONFIG_KEY, type DayHours, type WorkHours,
} from "../../lib/production-schedule";
import { defineTool, id, parseWhen, when, workHours } from "../util";

const WEEKDAYS = ["domingo", "lunes", "martes", "miércoles", "jueves", "viernes", "sábado"];

const printerNames = () => new Map(getPrinters().map((p) => [p.id, p.name]));

const describeBatch = (b: ReturnType<typeof getAllBatches>[number], hours: WorkHours, names = printerNames()) => {
  const startedMs = b.started_at ? Date.parse(b.started_at) : null;
  const expectedEnd = b.status === "printing" && startedMs !== null ? new Date(printingExpectedEnd({ startedAt: startedMs, estMinutes: b.est_minutes })).toISOString() : null;
  return {
    batch_id: b.id,
    job_id: b.job_id,
    line_id: b.line_id,
    printer: { id: b.printer_id, name: names.get(b.printer_id) ?? `#${b.printer_id}` },
    seq: b.seq,
    status: b.status,
    pieces: b.planned_pieces,
    duration: formatDuration(b.est_minutes),
    est_minutes: b.est_minutes,
    start: when(b.status === "printing" ? b.started_at : b.planned_start, hours),
    end: when(b.status === "printing" ? expectedEnd : b.planned_end ?? b.finished_at, hours),
    held_until: when(b.hold_until, hours),
    good_pieces: b.good_pieces,
    note: b.note,
  };
};

/** Resumen legible de un pedido en producción: líneas, impresoras elegidas, tandas con su horario y cuándo termina. */
export function describeJob(job: ProductionJob, hours: WorkHours = workHours()) {
  const names = printerNames();
  const batches = getBatchesForJob(job.id);
  const quote = getQuote(job.quote_id);
  const assignments = getAssignments(job.id, true);
  const open = batches.filter((b) => b.status === "planned" || b.status === "printing");
  const endMs = open.reduce((max, b) => {
    const end = b.status === "printing" && b.started_at ? printingExpectedEnd({ startedAt: Date.parse(b.started_at), estMinutes: b.est_minutes }) : b.planned_end ? Date.parse(b.planned_end) : 0;
    return Math.max(max, end);
  }, 0);
  return {
    job_id: job.id,
    quote_id: job.quote_id,
    customer: quote?.customer_name ?? null,
    priority: job.priority,
    status: job.status,
    pieces: { target: job.target_pieces, good: job.good_pieces, scrap: job.scrap_pieces },
    estimated_finish: endMs ? when(new Date(endMs).toISOString(), hours) : null,
    lines: getLines(job.id).map((l) => ({
      line_id: l.id,
      quote_item_id: l.quote_item_id,
      name: l.name,
      target: l.target_pieces,
      good: l.good_pieces,
      scrap: l.scrap_pieces,
      grams_per_piece: l.g_per_piece,
      minutes_per_piece: l.min_per_piece,
      printers: assignments.filter((a) => a.line_id === l.id).map((a) => ({
        printer_id: a.printer_id, name: names.get(a.printer_id) ?? null, pieces_per_plate: a.pieces_per_plate, minutes_per_plate: a.minutes_per_plate, pieces_assigned: a.pieces_assigned,
      })),
    })),
    batches: batches.map((b) => describeBatch(b, hours, names)),
  };
}

const requireBatch = (batchId: number) => {
  const batch = getBatch(batchId);
  if (!batch) throw new Error(`No existe la tanda ${batchId}.`);
  return batch;
};

const requireJob = (jobId: number) => {
  const job = getJob(jobId);
  if (!job) throw new Error(`No existe el pedido en producción ${jobId}.`);
  return job;
};

const requirePrinter = (printerId: number) => {
  if (!getPrinters().some((p) => p.id === printerId)) throw new Error(`No existe la impresora ${printerId}. Usa list_printers.`);
};

const whenArg = (what: string) => z.string().describe(`${what}. Formato "2026-12-23 09:00" (hora del taller), ISO con zona, o "now".`);

export function registerProductionTools(server: McpServer) {
  defineTool(server, "get_production_board", {
    title: "Tablero de producción",
    description:
      "Vista completa del cronograma: qué imprime cada impresora ahora, qué le toca después y cuándo queda libre; cada pedido planeado con sus tandas y horarios; " +
      "pedidos pagados que aún no se planean; ocupaciones manuales; y el horario de trabajo. Es el mejor punto de partida para cualquier pregunta sobre producción.",
    readOnly: true,
  }, () => {
    const hours = workHours();
    const now = Date.now();
    const names = printerNames();
    const live = getLiveJobs();
    const liveIds = new Set(live.map((j) => j.id));
    const open = getAllBatches().filter((b) => liveIds.has(b.job_id) && (b.status === "planned" || b.status === "printing"));
    const backlog = printerBacklogMinutes(now);
    return {
      now: { at: new Date(now).toISOString(), local: formatDayClock(now, hours) },
      work_hours: describeWorkHours(hours),
      printers: getPrinters().map((p) => {
        const mine = open.filter((b) => b.printer_id === p.id);
        const printing = mine.find((b) => b.status === "printing") ?? null;
        const queue = mine.filter((b) => b.status === "planned").sort((a, b) => (a.planned_start ?? "").localeCompare(b.planned_start ?? ""));
        const freeMs = mine.reduce((max, b) => {
          const end = b.status === "printing" && b.started_at ? printingExpectedEnd({ startedAt: Date.parse(b.started_at), estMinutes: b.est_minutes }) : b.planned_end ? Date.parse(b.planned_end) : 0;
          return Math.max(max, end);
        }, now);
        return {
          id: p.id,
          name: p.name,
          printing_now: printing && describeBatch(printing, hours, names),
          queued_batches: queue.length,
          backlog: formatDuration(backlog[p.id] ?? 0),
          free_at: when(new Date(freeMs).toISOString(), hours),
          next_batches: queue.slice(0, 5).map((b) => describeBatch(b, hours, names)),
        };
      }),
      jobs: live.map((j) => describeJob(j, hours)),
      orders_waiting_for_plan: getQuotesToPlan().map((qid) => {
        const q = getQuote(qid)!;
        return { quote_id: qid, customer: q.customer_name, pieces: q.total_pieces };
      }),
      printer_blocks: getBlocks(now).map((b) => ({ block_id: b.id, printer: names.get(b.printer_id) ?? b.printer_id, start: when(b.start_at, hours), end: when(b.end_at, hours), note: b.note })),
    };
  });

  defineTool(server, "get_printer_schedule", {
    title: "Cronograma de una impresora",
    description: "Todas las tandas pendientes o en curso de una impresora, en orden cronológico, junto con sus ocupaciones manuales y cuándo queda libre.",
    readOnly: true,
    input: { printer_id: id("ID de la impresora (ver list_printers)") },
  }, ({ printer_id }) => {
    requirePrinter(printer_id);
    const hours = workHours();
    const now = Date.now();
    const names = printerNames();
    const liveIds = new Set(getLiveJobs().map((j) => j.id));
    const quotes = new Map(getJobs().map((j) => [j.id, getQuote(j.quote_id)?.customer_name ?? null]));
    const batches = getAllBatches()
      .filter((b) => b.printer_id === printer_id && liveIds.has(b.job_id) && (b.status === "planned" || b.status === "printing"))
      .map((b) => ({ ...describeBatch(b, hours, names), customer: quotes.get(b.job_id) ?? null, _sort: b.status === "printing" && b.started_at ? b.started_at : b.planned_start ?? "9999" }))
      .sort((a, b) => a._sort.localeCompare(b._sort))
      .map(({ _sort, ...rest }) => rest);
    const lastEnd = batches.reduce((max, b) => Math.max(max, b.end ? Date.parse(b.end.at) : 0), now);
    return {
      printer: { id: printer_id, name: names.get(printer_id) },
      free_at: when(new Date(lastEnd).toISOString(), hours),
      batches,
      blocks: getBlocks(now).filter((b) => b.printer_id === printer_id).map((b) => ({ block_id: b.id, start: when(b.start_at, hours), end: when(b.end_at, hours), note: b.note })),
    };
  });

  defineTool(server, "plan_order", {
    title: "Planear un pedido en las impresoras (crear o reprogramar cronograma)",
    description:
      "Crea el cronograma de un pedido pagado (estado «produccion»): reparte las piezas de cada partida entre las impresoras elegidas para que terminen parejas, " +
      "las divide en tandas (una placa = una tanda) y las acomoda en el horario de trabajo respetando lo que cada impresora ya tiene pendiente. " +
      "Si el pedido ya estaba planeado, reparte de nuevo solo lo que falta (lo ya impreso se respeta). " +
      "Por cada partida hay que decir cuántas piezas caben en una placa; los minutos por placa salen de los minutos por pieza del producto si no se indican.",
    input: {
      quote_id: id("Folio del pedido (debe estar en estado produccion)"),
      printer_ids: z.array(id("ID de impresora")).min(1).describe("Impresoras a usar para este pedido"),
      lines: z.array(z.object({
        quote_item_id: id("item_id de la partida (ver get_quote)"),
        pieces_per_plate: z.coerce.number().int().min(1).describe("Piezas que caben en una placa"),
        minutes_per_plate: z.number().min(1).optional().describe("Minutos que tarda una placa llena. Si falta: pieces_per_plate × minutos por pieza"),
        target_pieces: z.coerce.number().int().min(0).optional().describe("Piezas a fabricar. Por defecto la cantidad cotizada; 0 omite la partida"),
        per_printer: z.array(z.object({
          printer_id: id("ID de impresora"),
          pieces_per_plate: z.coerce.number().int().min(1).optional(),
          minutes_per_plate: z.number().min(1).optional(),
        })).optional().describe("Ajustes para una impresora en particular (otro tamaño de cama o velocidad)"),
      })).min(1),
      filaments: z.array(z.object({ filament_id: id("ID de filamento"), grams: z.number().positive() })).optional()
        .describe("Filamento a reservar del inventario. Si se omite no se reserva (y, al reprogramar, queda lo que ya había)"),
    },
  }, ({ quote_id, printer_ids, lines, filaments }) => {
    const quote = getQuote(quote_id);
    if (!quote) throw new Error(`No existe la cotización #${quote_id}.`);
    if (quote.status !== "produccion") throw new Error(`La cotización #${quote_id} está en «${quote.status}». Solo se planean pedidos en «produccion»: cambia el estado con set_quote_status cuando llegue el anticipo.`);
    const printers = new Map(getPrinters().map((p) => [p.id, p]));
    for (const pid of printer_ids) if (!printers.has(pid)) throw new Error(`No existe la impresora ${pid}. Usa list_printers.`);
    const stock = new Map(getFilaments().map((f) => [f.id, f]));
    for (const f of filaments ?? []) if (!stock.has(f.filament_id)) throw new Error(`No existe el filamento ${f.filament_id}. Usa list_filaments.`);

    const items = getQuoteItemsWithProducts(quote_id);
    const itemById = new Map(items.map((i) => [i.id, i]));
    for (const l of lines) if (!itemById.has(l.quote_item_id)) throw new Error(`La partida ${l.quote_item_id} no pertenece a la cotización #${quote_id}.`);
    const missing = items.filter((i) => !lines.some((l) => l.quote_item_id === i.id));
    if (missing.length) throw new Error(`Faltan partidas por configurar: ${missing.map((i) => `${i.id} («${i.product_name}», ${i.quantity} pzas)`).join(", ")}. Mándalas en lines (con target_pieces: 0 para omitirlas).`);

    const built = lines.map((l) => {
      const item = itemById.get(l.quote_item_id)!;
      const minPerPiece = item.override_print_time_mins ?? item.product_print_time_mins ?? 0;
      const gPerPiece = item.override_filament_grams ?? item.product_filament_grams ?? 0;
      const options: PrinterOption[] = printer_ids.map((pid) => {
        const o = l.per_printer?.find((x) => x.printer_id === pid);
        const ppp = o?.pieces_per_plate ?? l.pieces_per_plate;
        const minutes = Math.round(o?.minutes_per_plate ?? l.minutes_per_plate ?? ppp * minPerPiece);
        if (minutes < 1) throw new Error(`Indica minutes_per_plate para «${item.product_name}» en ${printers.get(pid)!.name}: el producto no tiene minutos por pieza (usa minutes_per_plate o set_item_print_values).`);
        return { printerId: pid, piecesPerPlate: ppp, minutesPerPlate: minutes };
      });
      return { item, target: l.target_pieces ?? item.quantity, gPerPiece, minPerPiece, options };
    });

    const entries = (filaments ?? []).map((f) => ({ filament_id: f.filament_id, grams_used: f.grams }));
    const existing = getJobByQuote(quote_id);
    let jobId: number;
    let mode: "created" | "replanned";
    if (existing) {
      const prodLines = getLines(existing.id);
      const inputs: LinePlanInput[] = [];
      for (const b of built) {
        const pl = prodLines.find((x) => x.quote_item_id === b.item.id);
        if (!pl) throw new Error(`La partida «${b.item.product_name}» no estaba en el plan original; quita el plan con remove_job y vuelve a planear el pedido.`);
        inputs.push({ lineId: pl.id, targetPieces: b.target >= 1 ? b.target : undefined, options: b.options });
      }
      replanJob(existing.id, inputs, filaments ? entries : null);
      jobId = existing.id;
      mode = "replanned";
    } else {
      const input: LineInput[] = built.filter((b) => b.target >= 1).map((b) => ({
        quoteItemId: b.item.id, name: b.item.product_name, targetPieces: b.target, gPerPiece: b.gPerPiece, minPerPiece: b.minPerPiece, options: b.options,
      }));
      jobId = createProductionJob({ quoteId: quote_id, lines: input, filaments: entries });
      mode = "created";
    }

    const warnings: string[] = [];
    if (!filaments) warnings.push("No se reservó filamento del inventario (no mandaste filaments).");
    for (const f of filaments ?? []) {
      const have = stock.get(f.filament_id)!;
      if (have.stock_grams - f.grams < 0) warnings.push(`Inventario insuficiente de «${have.color}»: había ${Math.round(have.stock_grams)} g y el pedido pide ${Math.round(f.grams)} g.`);
    }
    return { mode, plan: describeJob(getJob(jobId)!), warnings };
  });

  defineTool(server, "get_order_plan", {
    title: "Ver el plan de un pedido",
    description: "Cronograma de un pedido ya planeado: tandas, impresoras, horarios y avance.",
    readOnly: true,
    input: { quote_id: id("Folio del pedido") },
  }, ({ quote_id }) => {
    const job = getJobByQuote(quote_id);
    if (!job) throw new Error(`La cotización #${quote_id} todavía no está planeada.`);
    return describeJob(job);
  });

  defineTool(server, "remove_order_plan", {
    title: "Quitar un pedido del plan",
    description: "Borra el plan de producción de un pedido (sus tandas y asignaciones). Si todavía no se imprimió nada, el filamento reservado regresa al inventario. No cambia el estado de la cotización.",
    destructive: true,
    input: { job_id: id("job_id del plan (ver get_production_board)") },
  }, ({ job_id }) => {
    const job = requireJob(job_id);
    removeJob(job_id);
    return { removed: true, quote_id: job.quote_id };
  });

  defineTool(server, "move_order_priority", {
    title: "Subir o bajar la prioridad de un pedido",
    description: "Intercambia la prioridad con el pedido vecino y recalcula el cronograma. direction=-1 lo adelanta (más prioridad); 1 lo atrasa.",
    input: { job_id: id("job_id del plan"), direction: z.union([z.literal(-1), z.literal(1)]) },
  }, ({ job_id, direction }) => {
    requireJob(job_id);
    moveJob(job_id, direction);
    return { jobs_in_priority_order: getLiveJobs().map((j) => ({ job_id: j.id, quote_id: j.quote_id, priority: j.priority })) };
  });

  defineTool(server, "start_batch", {
    title: "Marcar que una tanda empezó a imprimir",
    description: "Pasa una tanda pendiente a «imprimiendo». La impresora no puede tener otra tanda en curso.",
    input: { batch_id: id("ID de la tanda"), started_at: whenArg("Hora real de inicio").default("now") },
  }, ({ batch_id, started_at }) => {
    requireBatch(batch_id);
    startBatch(batch_id, parseWhen(started_at));
    return describeBatch(getBatch(batch_id)!, workHours());
  });

  defineTool(server, "finish_batch", {
    title: "Cerrar una tanda con las piezas buenas",
    description:
      "Termina una tanda e indica cuántas piezas salieron buenas. Lo que faltó (merma) se vuelve a programar solo y el material perdido se descuenta del inventario. " +
      "good_pieces=0 la marca como fallida.",
    input: {
      batch_id: id("ID de la tanda"),
      good_pieces: z.coerce.number().int().min(0),
      finished_at: whenArg("Hora real de término").default("now"),
      note: z.string().max(500).optional(),
    },
  }, ({ batch_id, good_pieces, finished_at, note }) => {
    requireBatch(batch_id);
    finishBatch(batch_id, good_pieces, parseWhen(finished_at), note ?? null);
    const batch = getBatch(batch_id)!;
    return { batch: describeBatch(batch, workHours()), job: describeJob(getJob(batch.job_id)!) };
  });

  defineTool(server, "postpone_batch", {
    title: "Posponer una tanda",
    description: "Una tanda pendiente no empezará antes de la hora indicada; el cronograma se recalcula.",
    input: { batch_id: id("ID de la tanda"), hold_until: whenArg("No empezar antes de") },
  }, ({ batch_id, hold_until }) => {
    requireBatch(batch_id);
    postponeBatch(batch_id, parseWhen(hold_until));
    return describeBatch(getBatch(batch_id)!, workHours());
  });

  defineTool(server, "extend_batch", {
    title: "Alargar una tanda en curso",
    description: "Suma minutos al tiempo estimado de una tanda que ya está imprimiendo (por ejemplo, va más lenta de lo previsto).",
    input: { batch_id: id("ID de la tanda"), extra_minutes: z.coerce.number().int().min(1) },
  }, ({ batch_id, extra_minutes }) => {
    requireBatch(batch_id);
    extendBatch(batch_id, extra_minutes);
    return describeBatch(getBatch(batch_id)!, workHours());
  });

  defineTool(server, "update_batch", {
    title: "Editar una tanda",
    description:
      "Cambia piezas, minutos o impresora de una tanda. Pendiente: las tres cosas. En curso: solo piezas y minutos. " +
      "Las piezas que sobren o falten se reacomodan en las demás tandas del pedido para que el total no cambie.",
    input: {
      batch_id: id("ID de la tanda"),
      pieces: z.coerce.number().int().min(1).optional(),
      minutes: z.coerce.number().int().min(1).optional(),
      printer_id: z.coerce.number().int().positive().optional(),
    },
  }, ({ batch_id, pieces, minutes, printer_id }) => {
    requireBatch(batch_id);
    if (printer_id !== undefined) requirePrinter(printer_id);
    updateBatch(batch_id, { pieces, minutes, printerId: printer_id });
    return describeJob(getJob(getBatch(batch_id)!.job_id)!);
  });

  defineTool(server, "delete_batch", {
    title: "Quitar una tanda pendiente",
    description: "Elimina una tanda que todavía no empieza; sus piezas se reparten en las demás tandas del pedido.",
    destructive: true,
    input: { batch_id: id("ID de la tanda") },
  }, ({ batch_id }) => {
    const batch = requireBatch(batch_id);
    deleteBatch(batch_id);
    return describeJob(getJob(batch.job_id)!);
  });

  defineTool(server, "unstart_batch", {
    title: "Deshacer «empezó a imprimir»",
    description: "Una tanda marcada como imprimiendo por error vuelve a pendiente.",
    input: { batch_id: id("ID de la tanda") },
  }, ({ batch_id }) => {
    requireBatch(batch_id);
    unstartBatch(batch_id);
    return describeBatch(getBatch(batch_id)!, workHours());
  });

  defineTool(server, "block_printer", {
    title: "Ocupar una impresora por un rato",
    description: "Marca una impresora como ocupada (mantenimiento, trabajo propio, calibración) entre dos horas; el cronograma la rodea.",
    input: { printer_id: id("ID de la impresora"), start: whenArg("Inicio"), end: whenArg("Fin"), note: z.string().max(200).optional() },
  }, ({ printer_id, start, end, note }) => {
    requirePrinter(printer_id);
    addBlock(printer_id, parseWhen(start), parseWhen(end), note ?? null);
    const row = db.query<{ id: number }, []>(`SELECT id FROM production_blocks ORDER BY id DESC LIMIT 1`).get();
    return { block_id: row?.id, printer_id };
  });

  defineTool(server, "unblock_printer", {
    title: "Liberar una impresora ocupada",
    description: "Quita una ocupación manual. Con end_now=true solo la termina en este momento (si ya empezó); si no, la borra.",
    input: { block_id: id("ID de la ocupación (ver get_production_board)"), end_now: z.boolean().default(false) },
  }, ({ block_id, end_now }) => {
    if (end_now) endBlockNow(block_id); else removeBlock(block_id);
    return { block_id, done: true };
  });

  defineTool(server, "replan_production", {
    title: "Recalcular todo el cronograma",
    description: "Vuelve a calcular los horarios planeados de todas las tandas pendientes con la hora actual. Úsala si el cronograma quedó viejo.",
  }, () => {
    replanProduction();
    return { replanned: true, now: formatDayClock(Date.now(), workHours()) };
  });

  defineTool(server, "set_work_hours", {
    title: "Configurar el horario de trabajo",
    description:
      "Cambia en qué horas se puede arrancar una tanda (alguien tiene que cargar la placa). Solo se modifican los días que mandes. " +
      "overnight=true permite que una tanda termine fuera de horario (impresión nocturna). Recalcula el cronograma.",
    input: {
      days: z.array(z.object({
        weekday: z.coerce.number().int().min(0).max(6).describe("0=domingo … 6=sábado"),
        open: z.string().optional().describe("HH:MM"),
        close: z.string().optional().describe("HH:MM"),
        closed: z.boolean().optional().describe("true = ese día no se trabaja"),
      })).optional(),
      overnight: z.boolean().optional(),
      utc_offset_minutes: z.coerce.number().int().min(-720).max(840).optional().describe("Zona horaria del taller contra UTC; México centro = -360"),
    },
  }, ({ days, overnight, utc_offset_minutes }) => {
    const current = workHours();
    const next: WorkHours = { ...current, days: [...current.days] };
    for (const d of days ?? []) {
      if (d.closed) { next.days[d.weekday] = null; continue; }
      const open = d.open ? parseHHMM(d.open) : null;
      const close = d.close ? parseHHMM(d.close) : null;
      if (open === null || close === null || close <= open) throw new Error(`Horario inválido para ${WEEKDAYS[d.weekday]}: manda open y close como HH:MM (close después de open) o closed=true.`);
      next.days[d.weekday] = [open, close];
    }
    if (overnight !== undefined) next.overnight = overnight;
    if (utc_offset_minutes !== undefined) next.offsetMinutes = utc_offset_minutes;
    updateConfig({ [WORK_HOURS_CONFIG_KEY]: serializeWorkHours(next) });
    replanProduction();
    return describeWorkHours(workHours());
  });
}

export const describeWorkHours = (hours: WorkHours) => ({
  utc_offset_minutes: hours.offsetMinutes,
  overnight_printing: hours.overnight,
  days: hours.days.map((d: DayHours, i) => ({ weekday: i, name: WEEKDAYS[i], hours: d ? `${formatHHMM(d[0])}–${formatHHMM(d[1])}` : "cerrado" })),
});

