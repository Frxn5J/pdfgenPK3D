import { describe, test, expect, beforeAll, beforeEach } from "bun:test";
import { db, initDb } from "../src/db/schema";
import {
  createQuote, getFilaments, getPrinters, getQuote, getQuoteFilaments, updateQuoteStatus,
  createProductionJob, finishBatch, getBatchesForJob, getJob, getJobs, getLines, getQuotesToPlan, moveJob,
  postponeBatch, removeJob, replanJob, replanProduction, startBatch, extendBatch, printerBacklogMinutes,
} from "../src/db/schema";

beforeAll(() => { initDb(); });
// Cada prueba parte de un taller vacío: las impresoras compartidas no deben arrastrar tandas de otras.
beforeEach(() => {
  db.run(`DELETE FROM production_blocks`);
  db.run(`DELETE FROM production_batches`);
  db.run(`DELETE FROM production_assignments`);
  db.run(`DELETE FROM production_lines`);
  db.run(`DELETE FROM production_jobs`);
});

const newPaidQuote = (pieces: number) => {
  const id = createQuote({
    customer_name: "Cliente de prueba", postal_code: "78000", total_pieces: pieces, subtotal: pieces * 25,
    shipping_provider: "Estafeta", shipping_cost: 0, shipping_free_threshold: null, grand_total: pieces * 25,
    whatsapp_number: "4961266304", message: "",
    items: [{ product_id: null, product_name: "Llavero", quantity: pieces, unit_price: 25, subtotal: pieces * 25, pricing_min_volume: 25, pricing_max_volume: 100, delivery_time: null }],
  });
  updateQuoteStatus(id, "produccion");
  return id;
};

const [printerA, printerB] = (() => { initDb(); const p = getPrinters(); return [p[0]!.id, p[1]!.id]; })();
const NOW = Date.UTC(2026, 11, 18, 16, 0); // viernes 10:00 hora de México

// A: 5 piezas por placa en 100 min. B: 10 por placa en 120 min. Para 25 piezas el reparto automático
// da A = 10 piezas (2 placas) y B = 15 piezas (una placa completa y una de 5).
const options = [
  { printerId: printerA, piecesPerPlate: 5, minutesPerPlate: 100 },
  { printerId: printerB, piecesPerPlate: 10, minutesPerPlate: 120 },
];
const plan = (quoteId: number, filaments: { filament_id: number; grams_used: number }[] = []) =>
  createProductionJob({ quoteId, lines: [{ quoteItemId: null, name: "Llavero", targetPieces: 25, gPerPiece: 4, minPerPiece: 20, options }], filaments }, NOW);

describe("planear un pedido", () => {
  test("el sistema calcula solo las piezas de cada impresora y arma las tandas", () => {
    const quote = newPaidQuote(25);
    expect(getQuotesToPlan()).toContain(quote);
    const jobId = plan(quote);
    expect(getQuotesToPlan()).not.toContain(quote);
    const batches = getBatchesForJob(jobId);
    const a = batches.filter((b) => b.printer_id === printerA);
    const b = batches.filter((b) => b.printer_id === printerB);
    expect(a.map((x) => x.planned_pieces)).toEqual([5, 5]);
    expect(b.map((x) => x.planned_pieces)).toEqual([10, 5]);
    expect(batches.reduce((s, x) => s + x.planned_pieces, 0)).toBe(25);
    expect(a.every((x) => x.planned_start && x.planned_end)).toBe(true);
    expect(a[1]!.planned_start).toBe(a[0]!.planned_end);
    expect(a[0]!.planned_start).toBe(new Date(NOW).toISOString());
  });

  test("la placa incompleta dura proporcionalmente", () => {
    const jobId = plan(newPaidQuote(25));
    const partial = getBatchesForJob(jobId).find((b) => b.printer_id === printerB && b.planned_pieces === 5)!;
    expect(partial.est_minutes).toBe(60);
  });

  test("lo que ya tiene pendiente una impresora se toma en cuenta para repartir", () => {
    plan(newPaidQuote(25));
    expect(printerBacklogMinutes(NOW)[printerA]).toBe(200);
    // El segundo pedido recibe menos piezas en la impresora que ya va cargada.
    const second = plan(newPaidQuote(25));
    const a = getBatchesForJob(second).filter((b) => b.printer_id === printerA).reduce((s, b) => s + b.planned_pieces, 0);
    const b = getBatchesForJob(second).filter((b) => b.printer_id === printerB).reduce((s, b) => s + b.planned_pieces, 0);
    expect(a + b).toBe(25);
    expect(b).toBeGreaterThan(a);
  });

  test("pide las piezas por placa de cada pieza del pedido", () => {
    const quote = newPaidQuote(25);
    expect(() => createProductionJob({ quoteId: quote, lines: [{ quoteItemId: null, name: "Llavero", targetPieces: 25, gPerPiece: 4, minPerPiece: 20, options: [{ printerId: printerA, piecesPerPlate: 0, minutesPerPlate: 0 }] }], filaments: [] }, NOW)).toThrow(/caben por placa/);
    expect(getJobs().length).toBe(0);
  });

  test("no deja planear dos veces el mismo pedido", () => {
    const quote = newPaidQuote(25);
    plan(quote);
    expect(() => plan(quote)).toThrow();
  });

  test("reserva el filamento y lo regresa si se quita el pedido sin imprimir", () => {
    const quote = newPaidQuote(25);
    const filament = getFilaments()[0]!;
    const before = getFilaments().find((f) => f.id === filament.id)!.stock_grams;
    const jobId = plan(quote, [{ filament_id: filament.id, grams_used: 100 }]);
    expect(getFilaments().find((f) => f.id === filament.id)!.stock_grams).toBe(before - 100);
    removeJob(jobId, NOW);
    expect(getFilaments().find((f) => f.id === filament.id)!.stock_grams).toBe(before);
    expect(getJobs().length).toBe(0);
  });
});

describe("un pedido con varias piezas", () => {
  const mixed = (quoteId: number) => createProductionJob({
    quoteId,
    lines: [
      { quoteItemId: null, name: "Figura difícil", targetPieces: 12, gPerPiece: 30, minPerPiece: 60, options: [
        { printerId: printerA, piecesPerPlate: 4, minutesPerPlate: 240 }, { printerId: printerB, piecesPerPlate: 4, minutesPerPlate: 240 }] },
      { quoteItemId: null, name: "Llavero fácil", targetPieces: 40, gPerPiece: 4, minPerPiece: 2, options: [
        { printerId: printerA, piecesPerPlate: 20, minutesPerPlate: 40 }, { printerId: printerB, piecesPerPlate: 20, minutesPerPlate: 40 }] },
    ],
    filaments: [],
  }, NOW);

  test("cada pieza tiene sus propias placas y tiempos", () => {
    const jobId = mixed(newPaidQuote(52));
    const [hard, easy] = getLines(jobId);
    const batches = getBatchesForJob(jobId);
    const of = (lineId: number) => batches.filter((b) => b.line_id === lineId);
    expect(of(hard!.id).reduce((s, b) => s + b.planned_pieces, 0)).toBe(12);
    expect(of(easy!.id).reduce((s, b) => s + b.planned_pieces, 0)).toBe(40);
    expect(of(hard!.id).every((b) => b.est_minutes === 240)).toBe(true);
    expect(of(easy!.id).every((b) => b.est_minutes === 40)).toBe(true);
    expect(getJob(jobId)!.target_pieces).toBe(52);
  });

  test("la pieza fácil rellena y las impresoras terminan parejas", () => {
    const jobId = mixed(newPaidQuote(52));
    const load = (printer: number) => getBatchesForJob(jobId).filter((b) => b.printer_id === printer).reduce((s, b) => s + b.est_minutes, 0);
    expect(Math.abs(load(printerA) - load(printerB))).toBeLessThan(240);
  });

  test("la merma de una pieza solo reprograma esa pieza y cobra su propio filamento", () => {
    const quote = newPaidQuote(52);
    const filament = getFilaments()[0]!;
    const stock0 = getFilaments().find((f) => f.id === filament.id)!.stock_grams;
    const jobId = createProductionJob({
      quoteId: quote,
      lines: [
        { quoteItemId: null, name: "Figura difícil", targetPieces: 12, gPerPiece: 30, minPerPiece: 60, options: [{ printerId: printerA, piecesPerPlate: 4, minutesPerPlate: 240 }] },
        { quoteItemId: null, name: "Llavero fácil", targetPieces: 40, gPerPiece: 4, minPerPiece: 2, options: [{ printerId: printerB, piecesPerPlate: 20, minutesPerPlate: 40 }] },
      ],
      filaments: [{ filament_id: filament.id, grams_used: 500 }],
    }, NOW);
    const [hard, easy] = getLines(jobId);
    const first = getBatchesForJob(jobId).find((b) => b.line_id === hard!.id)!;
    startBatch(first.id, NOW, NOW);
    finishBatch(first.id, 2, NOW + 240 * 60_000, null, NOW + 240 * 60_000);
    const after = getBatchesForJob(jobId).filter((b) => b.status === "planned");
    expect(after.filter((b) => b.line_id === hard!.id).reduce((s, b) => s + b.planned_pieces, 0)).toBe(10);
    expect(after.filter((b) => b.line_id === easy!.id).reduce((s, b) => s + b.planned_pieces, 0)).toBe(40);
    // 2 piezas perdidas × 30 g de la pieza difícil (no los 4 g de la fácil).
    expect(getFilaments().find((f) => f.id === filament.id)!.stock_grams).toBe(stock0 - 500 - 60);
    expect(getLines(jobId)[0]!.scrap_pieces).toBe(2);
    expect(getLines(jobId)[1]!.scrap_pieces).toBe(0);
  });

  test("el pedido termina cuando todas sus piezas están completas", () => {
    const jobId = mixed(newPaidQuote(52));
    for (const b of getBatchesForJob(jobId)) {
      finishBatch(b.id, b.planned_pieces, NOW + 900 * 60_000, null, NOW + 900 * 60_000);
      if (b.id !== getBatchesForJob(jobId).slice(-1)[0]!.id) expect(getJob(jobId)!.status).toBe("planned");
    }
    expect(getJob(jobId)!.status).toBe("done");
    expect(getJob(jobId)!.good_pieces).toBe(52);
  });
});

describe("lo que pasa en la impresora", () => {
  test("una impresora no puede tener dos tandas imprimiendo", () => {
    const jobId = plan(newPaidQuote(25));
    const [first, second] = getBatchesForJob(jobId).filter((b) => b.printer_id === printerA);
    startBatch(first!.id, NOW, NOW);
    expect(() => startBatch(second!.id, NOW, NOW)).toThrow();
  });

  test("al empezar, la siguiente tanda se recalcula desde el fin esperado de la actual", () => {
    const jobId = plan(newPaidQuote(25));
    const [first, second] = getBatchesForJob(jobId).filter((b) => b.printer_id === printerA);
    const late = NOW + 30 * 60_000; // empezó 30 min tarde
    startBatch(first!.id, late, late);
    const reloaded = getBatchesForJob(jobId).find((b) => b.id === second!.id)!;
    expect(reloaded.planned_start).toBe(new Date(late + 100 * 60_000).toISOString());
  });

  test("merma: lo que no salió bien se vuelve a programar", () => {
    const jobId = plan(newPaidQuote(25));
    const first = getBatchesForJob(jobId).find((b) => b.printer_id === printerA)!;
    startBatch(first.id, NOW, NOW);
    finishBatch(first.id, 3, NOW + 100 * 60_000, "se despegó una pieza", NOW + 100 * 60_000);
    const job = getJob(jobId)!;
    expect(job.good_pieces).toBe(3);
    expect(job.scrap_pieces).toBe(2);
    const pending = getBatchesForJob(jobId).filter((b) => b.status === "planned");
    expect(pending.reduce((s, b) => s + b.planned_pieces, 0)).toBe(25 - 3);
    expect(job.status).toBe("planned");
  });

  test("merma de una tanda completa: se reprograma y el material perdido se descuenta", () => {
    const quote = newPaidQuote(25);
    const filament = getFilaments()[1]!;
    const stock0 = getFilaments().find((f) => f.id === filament.id)!.stock_grams;
    const jobId = plan(quote, [{ filament_id: filament.id, grams_used: 100 }]);
    const first = getBatchesForJob(jobId).find((b) => b.printer_id === printerB)!;
    startBatch(first.id, NOW, NOW);
    finishBatch(first.id, 0, NOW + 120 * 60_000, "falló la adherencia", NOW + 120 * 60_000);
    const batches = getBatchesForJob(jobId);
    expect(batches.find((b) => b.id === first.id)!.status).toBe("failed");
    expect(getJob(jobId)!.scrap_pieces).toBe(10);
    expect(getFilaments().find((f) => f.id === filament.id)!.stock_grams).toBe(stock0 - 100 - 40);
    expect(getQuoteFilaments(quote)[0]!.grams_used).toBe(140);
    expect(batches.filter((b) => b.status === "planned").reduce((s, b) => s + b.planned_pieces, 0)).toBe(25);
  });

  test("si salen piezas de más se recortan las tandas pendientes", () => {
    const jobId = plan(newPaidQuote(25));
    const first = getBatchesForJob(jobId).find((b) => b.printer_id === printerB)!;
    finishBatch(first.id, 12, NOW + 120 * 60_000, null, NOW + 120 * 60_000);
    const pending = getBatchesForJob(jobId).filter((b) => b.status === "planned");
    expect(pending.reduce((s, b) => s + b.planned_pieces, 0)).toBe(13);
  });

  test("'todavía no' y 'sigue imprimiendo' mueven el cronograma", () => {
    const jobId = plan(newPaidQuote(25));
    const [first, second] = getBatchesForJob(jobId).filter((b) => b.printer_id === printerA);
    const hold = NOW + 90 * 60_000;
    postponeBatch(first!.id, hold, NOW);
    expect(getBatchesForJob(jobId).find((b) => b.id === first!.id)!.planned_start).toBe(new Date(hold).toISOString());
    startBatch(first!.id, hold, hold);
    extendBatch(first!.id, 45, hold);
    expect(getBatchesForJob(jobId).find((b) => b.id === second!.id)!.planned_start).toBe(new Date(hold + 145 * 60_000).toISOString());
  });
});

describe("replanificar y reordenar", () => {
  test("replanificar solo reparte lo que falta", () => {
    const jobId = plan(newPaidQuote(25));
    const first = getBatchesForJob(jobId).find((b) => b.printer_id === printerB)!;
    finishBatch(first.id, 10, NOW + 120 * 60_000, null, NOW + 120 * 60_000);
    const line = getLines(jobId)[0]!;
    replanJob(jobId, [{ lineId: line.id, options: [{ printerId: printerB, piecesPerPlate: 10, minutesPerPlate: 120 }] }], null, NOW + 120 * 60_000);
    const pending = getBatchesForJob(jobId).filter((b) => b.status === "planned");
    expect(pending.every((b) => b.printer_id === printerB)).toBe(true);
    expect(pending.map((b) => b.planned_pieces)).toEqual([10, 5]);
  });

  test("subir de prioridad un pedido adelanta sus tandas", () => {
    const j1 = plan(newPaidQuote(25));
    const j2 = plan(newPaidQuote(25));
    const startOf = (jobId: number) => getBatchesForJob(jobId).filter((b) => b.printer_id === printerB)[0]!.planned_start!;
    expect(startOf(j2) > startOf(j1)).toBe(true);
    moveJob(j2, -1, NOW);
    replanProduction(NOW);
    expect(startOf(j2) < startOf(j1)).toBe(true);
  });

  test("los pedidos finalizados salen del cronograma", () => {
    const quote = newPaidQuote(25);
    plan(quote);
    updateQuoteStatus(quote, "finalizado");
    expect(getQuote(quote)!.status).toBe("finalizado");
    expect(getQuotesToPlan()).not.toContain(quote);
  });
});

import { addBlock, deleteBatch, endBlockNow, getBlocks, removeBlock, unstartBatch, updateBatch } from "../src/db/schema";

describe("ocupar la impresora por ratos", () => {
  test("el cronograma rodea el rato ocupado y se libera al quitarlo", () => {
    const jobId = plan(newPaidQuote(25));
    const before = getBatchesForJob(jobId).filter((b) => b.printer_id === printerA)[0]!;
    expect(before.planned_start).toBe(new Date(NOW).toISOString());
    // Ocupo la impresora A de 10:00 a 12:00 (hora de México = 16:00 a 18:00 UTC).
    addBlock(printerA, NOW, NOW + 120 * 60_000, "Pieza de otro cliente", NOW);
    const moved = getBatchesForJob(jobId).filter((b) => b.printer_id === printerA)[0]!;
    expect(moved.planned_start).toBe(new Date(NOW + 120 * 60_000).toISOString());
    // La impresora B no se ve afectada.
    expect(getBatchesForJob(jobId).filter((b) => b.printer_id === printerB)[0]!.planned_start).toBe(new Date(NOW).toISOString());
    const block = getBlocks(NOW)[0]!;
    removeBlock(block.id, NOW);
    expect(getBatchesForJob(jobId).filter((b) => b.printer_id === printerA)[0]!.planned_start).toBe(new Date(NOW).toISOString());
  });

  test("'ya la desocupé' adelanta las tandas", () => {
    const jobId = plan(newPaidQuote(25));
    addBlock(printerA, NOW, NOW + 240 * 60_000, null, NOW);
    const later = NOW + 60 * 60_000;
    endBlockNow(getBlocks(NOW)[0]!.id, later);
    expect(getBatchesForJob(jobId).filter((b) => b.printer_id === printerA)[0]!.planned_start).toBe(new Date(later).toISOString());
  });

  test("valida que el rato termine después de empezar", () => {
    expect(() => addBlock(printerA, NOW, NOW, null, NOW)).toThrow();
  });
});

describe("editar tandas ya planeadas o en curso", () => {
  test("cambiar las piezas de una tanda pendiente reacomoda las demás sin perder piezas", () => {
    const jobId = plan(newPaidQuote(25));
    const target = getBatchesForJob(jobId).find((b) => b.printer_id === printerB && b.planned_pieces === 10)!;
    updateBatch(target.id, { pieces: 4 }, NOW);
    const after = getBatchesForJob(jobId);
    expect(after.find((b) => b.id === target.id)!.planned_pieces).toBe(4);
    expect(after.filter((b) => b.status === "planned").reduce((s, b) => s + b.planned_pieces, 0)).toBe(25);
  });

  test("mover una tanda pendiente a otra impresora", () => {
    const jobId = plan(newPaidQuote(25));
    const target = getBatchesForJob(jobId).find((b) => b.printer_id === printerA)!;
    updateBatch(target.id, { printerId: printerB }, NOW);
    const moved = getBatchesForJob(jobId).find((b) => b.id === target.id)!;
    expect(moved.printer_id).toBe(printerB);
    expect(getBatchesForJob(jobId).filter((b) => b.status === "planned").reduce((s, b) => s + b.planned_pieces, 0)).toBe(25);
  });

  test("a una tanda en curso se le puede cambiar el tiempo pero no la impresora", () => {
    const jobId = plan(newPaidQuote(25));
    const [first, second] = getBatchesForJob(jobId).filter((b) => b.printer_id === printerA);
    startBatch(first!.id, NOW, NOW);
    updateBatch(first!.id, { minutes: 160 }, NOW);
    expect(getBatchesForJob(jobId).find((b) => b.id === second!.id)!.planned_start).toBe(new Date(NOW + 160 * 60_000).toISOString());
    expect(() => updateBatch(first!.id, { printerId: printerB }, NOW)).toThrow(/otra impresora/);
  });

  test("quitar una tanda pendiente reparte sus piezas en las demás", () => {
    const jobId = plan(newPaidQuote(25));
    const target = getBatchesForJob(jobId).filter((b) => b.printer_id === printerA)[1]!;
    deleteBatch(target.id, NOW);
    expect(getBatchesForJob(jobId).find((b) => b.id === target.id)).toBeUndefined();
    expect(getBatchesForJob(jobId).filter((b) => b.status === "planned").reduce((s, b) => s + b.planned_pieces, 0)).toBe(25);
  });

  test("devolver a pendiente una tanda que se marcó como iniciada por error", () => {
    const jobId = plan(newPaidQuote(25));
    const first = getBatchesForJob(jobId).find((b) => b.printer_id === printerA)!;
    startBatch(first.id, NOW, NOW);
    unstartBatch(first.id, NOW);
    const back = getBatchesForJob(jobId).find((b) => b.id === first.id)!;
    expect(back.status).toBe("planned");
    expect(back.started_at).toBeNull();
    expect(() => updateBatch(back.id, { pieces: 0 }, NOW)).toThrow();
  });

  test("no se editan tandas ya terminadas", () => {
    const jobId = plan(newPaidQuote(25));
    const first = getBatchesForJob(jobId)[0]!;
    finishBatch(first.id, first.planned_pieces, NOW + 60_000, null, NOW + 60_000);
    expect(() => updateBatch(first.id, { pieces: 2 }, NOW)).toThrow();
    expect(() => deleteBatch(first.id, NOW)).toThrow();
  });
});
