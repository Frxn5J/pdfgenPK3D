import { describe, test, expect, beforeAll, beforeEach } from "bun:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { db, initDb, getPrinters, getQuote, getBatchesForJob, getJobByQuote, replaceProductPriceTiers, createFilament, getFilaments } from "../src/db/schema";
import { buildServer } from "../src/mcp/server";

let client: Client;

beforeAll(async () => {
  initDb();
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  client = new Client({ name: "test", version: "1.0.0" });
  await Promise.all([buildServer().connect(serverSide), client.connect(clientSide)]);
});

beforeEach(() => {
  db.run(`DELETE FROM production_blocks`);
  db.run(`DELETE FROM production_batches`);
  db.run(`DELETE FROM production_assignments`);
  db.run(`DELETE FROM production_lines`);
  db.run(`DELETE FROM production_jobs`);
});

/** Llama una herramienta y devuelve el JSON (o el texto del error). */
const call = async (name: string, args: Record<string, unknown> = {}) => {
  const res = (await client.callTool({ name, arguments: args })) as { isError?: boolean; content: { type: string; text: string }[] };
  const raw = res.content[0]!.text;
  let data: any = raw;
  try { data = JSON.parse(raw); } catch { /* texto de error */ }
  return { isError: res.isError === true, data };
};

const newProduct = (name: string, opts: { grams?: number; mins?: number } = {}) => {
  const row = db.query<{ id: number }, [string, number, number]>(
    `INSERT INTO products (name, filament_grams, print_time_mins, use_default_pricing) VALUES (?, ?, ?, 0) RETURNING id`,
  ).get(name, opts.grams ?? 0, opts.mins ?? 0)!;
  replaceProductPriceTiers(row.id, [
    { min_volume: 1, max_volume: 24, price: 50, delivery_time: "4 a 7 días" },
    { min_volume: 25, max_volume: 100, price: 40, delivery_time: "7 a 10 días" },
    { min_volume: 101, max_volume: 500, price: 30, delivery_time: "10 a 15 días" },
    { min_volume: 501, max_volume: null, price: 25, delivery_time: "A cotizar" },
  ]);
  return row.id;
};

const paidQuote = async (items: { product_id: number; quantity: number }[]) => {
  const { data } = await call("create_quote", { customer_name: "Taller de prueba", postal_code: "78000", items });
  await call("set_quote_status", { quote_id: data.quote_id, status: "produccion" });
  return data.quote_id as number;
};

describe("catálogo de herramientas", () => {
  test("expone las herramientas con sus anotaciones de seguridad", async () => {
    const { tools } = await client.listTools();
    const byName = new Map(tools.map((t) => [t.name, t]));
    for (const name of ["create_quote", "plan_order", "get_production_board", "finish_batch", "register_payment", "set_work_hours"]) {
      expect(byName.has(name)).toBe(true);
    }
    expect(byName.get("get_production_board")!.annotations?.readOnlyHint).toBe(true);
    expect(byName.get("remove_order_plan")!.annotations?.destructiveHint).toBe(true);
    expect(byName.get("delete_batch")!.annotations?.destructiveHint).toBe(true);
    expect(byName.get("create_quote")!.annotations?.destructiveHint).toBe(false);
  });
});

describe("cotizaciones", () => {
  test("dry_run calcula igual que la web y no guarda nada", async () => {
    const a = newProduct("Llavero A");
    const b = newProduct("Llavero B");
    const before = db.query<{ n: number }, []>(`SELECT COUNT(*) AS n FROM quotes`).get()!.n;
    const { data } = await call("create_quote", {
      customer_name: "Ana", postal_code: "78000", dry_run: true,
      items: [{ product_id: a, quantity: 20 }, { product_id: b, quantity: 10 }, { product_id: a, quantity: 5 }],
    });
    expect(data.saved).toBe(false);
    expect(data.totals.total_pieces).toBe(35);
    // 35 piezas en total → escalón de 25 a 100 piezas ($40) para todas las partidas, también las de 20 y 5.
    expect(data.lines.map((l: any) => [l.product_id, l.quantity, l.unit_price])).toEqual([[a, 25, 40], [b, 10, 40]]);
    expect(data.totals.subtotal).toBe(1400);
    expect(data.totals.shipping.cost).toBe(150);
    expect(data.totals.grand_total).toBe(1550);
    expect(db.query<{ n: number }, []>(`SELECT COUNT(*) AS n FROM quotes`).get()!.n).toBe(before);
  });

  test("guarda con folio en el mensaje y suma IVA solo si piden factura", async () => {
    const p = newProduct("Llavero IVA");
    const { data } = await call("create_quote", { customer_name: "Luis", postal_code: "78000", requires_invoice: true, items: [{ product_id: p, quantity: 30 }] });
    expect(data.saved).toBe(true);
    expect(data.totals.iva).toBe(192); // 16% de 1200
    expect(data.totals.grand_total).toBe(1200 + 192 + 150);
    expect(data.message).toContain(`Folio: #${data.quote_id}`);
    const saved = getQuote(data.quote_id)!;
    expect(saved.status).toBe("new");
    expect(saved.grand_total).toBe(1542);
    expect(saved.message).toContain(`Folio: #${data.quote_id}`);

    const off = await call("set_quote_invoice", { quote_id: data.quote_id, requires_invoice: false });
    expect(off.data).toEqual({ quote_id: data.quote_id, iva: 0, grand_total: 1350 });
  });

  test("envío gratis desde el umbral de piezas", async () => {
    const p = newProduct("Llavero grande");
    const { data } = await call("create_quote", { customer_name: "Mayorista", postal_code: "78000", dry_run: true, items: [{ product_id: p, quantity: 600 }] });
    expect(data.totals.shipping.cost).toBe(0);
    expect(data.totals.needs_manual_quote).toBe(false);
    expect(data.totals.subtotal).toBe(600 * 25);
  });

  test("un producto sin escalones de precio queda «A cotizar»", async () => {
    const p = newProduct("Sin precio");
    replaceProductPriceTiers(p, []);
    const { data } = await call("create_quote", { customer_name: "Pidiendo", postal_code: "78000", dry_run: true, items: [{ product_id: p, quantity: 5 }] });
    expect(data.totals.needs_manual_quote).toBe(true);
    expect(data.lines[0].unit_price).toBeNull();
    expect(data.message).toContain("A cotizar");
  });

  test("las cotizaciones nuevas aparecen al filtrar por no_despachado", async () => {
    const p = newProduct("Filtro");
    const { data } = await call("create_quote", { customer_name: "Filtrada", postal_code: "78000", items: [{ product_id: p, quantity: 1 }] });
    const list = await call("list_quotes", { status: "no_despachado", limit: 200 });
    expect(list.data.quotes.map((q: any) => q.id)).toContain(data.quote_id);
  });

  test("rechaza productos que no existen y códigos postales inválidos", async () => {
    const unknown = await call("create_quote", { customer_name: "X", postal_code: "78000", items: [{ product_id: 999999, quantity: 1 }] });
    expect(unknown.isError).toBe(true);
    expect(unknown.data).toContain("999999");
    const badZip = await call("create_quote", { customer_name: "X", postal_code: "abc", items: [{ product_id: 1, quantity: 1 }] });
    expect(badZip.isError).toBe(true);
  });

  test("get_quote y list_quotes devuelven lo guardado", async () => {
    const p = newProduct("Llavero lista", { grams: 4, mins: 20 });
    const { data } = await call("create_quote", { customer_name: "Zoe Única", postal_code: "78000", items: [{ product_id: p, quantity: 3 }] });
    const list = await call("list_quotes", { search: "zoe única" });
    expect(list.data.quotes.map((q: any) => q.id)).toContain(data.quote_id);
    const full = await call("get_quote", { quote_id: data.quote_id });
    expect(full.data.items[0]).toMatchObject({ name: "Llavero lista", quantity: 3, grams_per_piece: 4, minutes_per_piece: 20 });
    expect(full.data.production).toBeNull();
    expect((await call("get_quote", { quote_id: 999999 })).isError).toBe(true);
  });
});

describe("cronograma de impresoras", () => {
  test("no deja planear un pedido que aún no está en producción", async () => {
    const p = newProduct("Pieza", { mins: 10 });
    const { data } = await call("create_quote", { customer_name: "Sin pagar", postal_code: "78000", items: [{ product_id: p, quantity: 10 }] });
    const printers = getPrinters();
    const res = await call("plan_order", { quote_id: data.quote_id, printer_ids: [printers[0]!.id], lines: [{ quote_item_id: 1, pieces_per_plate: 5 }] });
    expect(res.isError).toBe(true);
    expect(res.data).toContain("produccion");
  });

  test("plan_order reparte entre impresoras, crea tandas y aparece en el tablero", async () => {
    const p = newProduct("Soporte", { grams: 10, mins: 12 });
    const quote = await paidQuote([{ product_id: p, quantity: 40 }]);
    const [a, b] = getPrinters();
    const item = (await call("get_quote", { quote_id: quote })).data.items[0];
    const res = await call("plan_order", {
      quote_id: quote, printer_ids: [a!.id, b!.id],
      lines: [{ quote_item_id: item.item_id, pieces_per_plate: 8, per_printer: [{ printer_id: b!.id, pieces_per_plate: 4, minutes_per_plate: 30 }] }],
    });
    expect(res.isError).toBe(false);
    expect(res.data.mode).toBe("created");
    const batches = res.data.plan.batches;
    expect(batches.reduce((s: number, x: any) => s + x.pieces, 0)).toBe(40);
    expect(batches.every((x: any) => x.status === "planned" && x.start && x.end)).toBe(true);
    // Sin minutes_per_plate, una placa de 8 piezas dura 8 × 12 min = 96 min en la impresora A.
    expect(batches.find((x: any) => x.printer.id === a!.id && x.pieces === 8)!.est_minutes).toBe(96);
    expect(res.data.warnings.join(" ")).toContain("No se reservó filamento");

    const board = (await call("get_production_board")).data;
    expect(board.jobs.map((j: any) => j.quote_id)).toContain(quote);
    expect(board.orders_waiting_for_plan.map((o: any) => o.quote_id)).not.toContain(quote);
    const printerA = board.printers.find((x: any) => x.id === a!.id);
    expect(printerA.queued_batches).toBeGreaterThan(0);
    expect(printerA.free_at.local).toMatch(/\d{2}:\d{2}/);
  });

  test("exige configurar todas las partidas y valida impresoras y filamentos", async () => {
    const p1 = newProduct("Uno", { mins: 5 });
    const p2 = newProduct("Dos", { mins: 5 });
    const quote = await paidQuote([{ product_id: p1, quantity: 10 }, { product_id: p2, quantity: 10 }]);
    const items = (await call("get_quote", { quote_id: quote })).data.items;
    const printer = getPrinters()[0]!.id;

    const partial = await call("plan_order", { quote_id: quote, printer_ids: [printer], lines: [{ quote_item_id: items[0].item_id, pieces_per_plate: 5 }] });
    expect(partial.isError).toBe(true);
    expect(partial.data).toContain("Faltan partidas");

    const badPrinter = await call("plan_order", { quote_id: quote, printer_ids: [999999], lines: items.map((i: any) => ({ quote_item_id: i.item_id, pieces_per_plate: 5 })) });
    expect(badPrinter.isError).toBe(true);

    const noMinutes = newProduct("Sin tiempo");
    const q2 = await paidQuote([{ product_id: noMinutes, quantity: 10 }]);
    const it2 = (await call("get_quote", { quote_id: q2 })).data.items[0];
    const res = await call("plan_order", { quote_id: q2, printer_ids: [printer], lines: [{ quote_item_id: it2.item_id, pieces_per_plate: 5 }] });
    expect(res.isError).toBe(true);
    expect(res.data).toContain("minutes_per_plate");
    expect(getJobByQuote(q2)).toBeNull();
  });

  test("reserva filamento del inventario y avisa si no alcanza", async () => {
    createFilament("Rojo MCP", 300, 100);
    const filament = getFilaments().find((f) => f.color === "Rojo MCP")!;
    const p = newProduct("Con filamento", { grams: 5, mins: 10 });
    const quote = await paidQuote([{ product_id: p, quantity: 10 }]);
    const item = (await call("get_quote", { quote_id: quote })).data.items[0];
    const res = await call("plan_order", {
      quote_id: quote, printer_ids: [getPrinters()[0]!.id], lines: [{ quote_item_id: item.item_id, pieces_per_plate: 5 }],
      filaments: [{ filament_id: filament.id, grams: 150 }],
    });
    expect(res.data.warnings.join(" ")).toContain("Inventario insuficiente");
    expect(getFilaments().find((f) => f.id === filament.id)!.stock_grams).toBe(-50);
    const listed = (await call("list_filaments")).data.filaments.find((f: any) => f.id === filament.id);
    expect(listed.stock_grams).toBe(-50);
  });

  test("ciclo del taller: empezar, cerrar con merma (se reprograma) y quitar el plan", async () => {
    const p = newProduct("Ciclo", { grams: 2, mins: 10 });
    const quote = await paidQuote([{ product_id: p, quantity: 10 }]);
    const item = (await call("get_quote", { quote_id: quote })).data.items[0];
    const printer = getPrinters()[0]!.id;
    const planned = await call("plan_order", { quote_id: quote, printer_ids: [printer], lines: [{ quote_item_id: item.item_id, pieces_per_plate: 5 }] });
    const [first, second] = planned.data.plan.batches;
    expect(planned.data.plan.batches).toHaveLength(2);

    expect((await call("start_batch", { batch_id: first.batch_id })).data.status).toBe("printing");
    // La impresora ya está ocupada: no se puede arrancar la siguiente.
    expect((await call("start_batch", { batch_id: second.batch_id })).isError).toBe(true);

    // Salieron 3 buenas de 5: faltan 2 y deben volver a programarse solas.
    const done = await call("finish_batch", { batch_id: first.batch_id, good_pieces: 3, note: "se despegó" });
    expect(done.data.job.pieces).toEqual({ target: 10, good: 3, scrap: 2 });
    const open = getBatchesForJob(done.data.job.job_id).filter((b) => b.status === "planned").reduce((s, b) => s + b.planned_pieces, 0);
    expect(open).toBe(7);

    const removed = await call("remove_order_plan", { job_id: done.data.job.job_id });
    expect(removed.data.removed).toBe(true);
    expect(getJobByQuote(quote)).toBeNull();
    expect(getQuote(quote)!.status).toBe("produccion");
  });

  test("replanificar un pedido ya planeado respeta lo impreso", async () => {
    const p = newProduct("Reprogramar", { mins: 10 });
    const quote = await paidQuote([{ product_id: p, quantity: 20 }]);
    const item = (await call("get_quote", { quote_id: quote })).data.items[0];
    const [a, b] = getPrinters();
    const first = await call("plan_order", { quote_id: quote, printer_ids: [a!.id], lines: [{ quote_item_id: item.item_id, pieces_per_plate: 10 }] });
    await call("start_batch", { batch_id: first.data.plan.batches[0].batch_id });
    const again = await call("plan_order", { quote_id: quote, printer_ids: [b!.id], lines: [{ quote_item_id: item.item_id, pieces_per_plate: 10 }] });
    expect(again.data.mode).toBe("replanned");
    const batches = again.data.plan.batches;
    expect(batches.find((x: any) => x.status === "printing").printer.id).toBe(a!.id);
    expect(batches.find((x: any) => x.status === "planned").printer.id).toBe(b!.id);
  });

  test("ocupar una impresora empuja el cronograma y liberarla lo regresa", async () => {
    const p = newProduct("Bloqueo", { mins: 10 });
    const quote = await paidQuote([{ product_id: p, quantity: 5 }]);
    const item = (await call("get_quote", { quote_id: quote })).data.items[0];
    const printer = getPrinters()[0]!.id;
    const args = { quote_id: quote, printer_ids: [printer], lines: [{ quote_item_id: item.item_id, pieces_per_plate: 5 }] };
    const base = (await call("plan_order", args)).data.plan.batches[0];

    const end = new Date(Date.now() + 72 * 3_600_000).toISOString();
    const block = await call("block_printer", { printer_id: printer, start: "now", end, note: "mantenimiento" });
    expect(block.isError).toBe(false);
    const schedule = (await call("get_printer_schedule", { printer_id: printer })).data;
    expect(schedule.blocks).toHaveLength(1);
    expect(Date.parse(schedule.batches[0].start.at)).toBeGreaterThanOrEqual(Date.parse(end));
    expect(Date.parse(schedule.batches[0].start.at)).toBeGreaterThan(Date.parse(base.start.at));

    await call("unblock_printer", { block_id: block.data.block_id });
    const freed = (await call("get_printer_schedule", { printer_id: printer })).data;
    expect(freed.blocks).toHaveLength(0);
    // El cronograma se recalcula con la hora actual: vuelve al mismo sitio salvo por los milisegundos transcurridos.
    expect(Math.abs(Date.parse(freed.batches[0].start.at) - Date.parse(base.start.at))).toBeLessThan(5000);
  });

  test("set_work_hours cambia solo los días indicados y valida el formato", async () => {
    const before = (await call("get_production_board")).data.work_hours;
    const res = await call("set_work_hours", { days: [{ weekday: 3, open: "08:00", close: "20:00" }, { weekday: 0, closed: true }] });
    expect(res.data.days[3].hours).toBe("08:00–20:00");
    expect(res.data.days[0].hours).toBe("cerrado");
    expect(res.data.days[2].hours).toBe(before.days[2].hours);
    const bad = await call("set_work_hours", { days: [{ weekday: 1, open: "18:00", close: "09:00" }] });
    expect(bad.isError).toBe(true);
    await call("set_work_hours", { days: before.days.map((d: any) => (d.hours === "cerrado" ? { weekday: d.weekday, closed: true } : { weekday: d.weekday, open: d.hours.split("–")[0], close: d.hours.split("–")[1] })) });
  });

  test("las fechas aceptan hora del taller, ISO con zona y 'now'; rechazan basura", async () => {
    const p = newProduct("Fechas", { mins: 10 });
    const quote = await paidQuote([{ product_id: p, quantity: 5 }]);
    const item = (await call("get_quote", { quote_id: quote })).data.items[0];
    const printer = getPrinters()[0]!.id;
    const plan = await call("plan_order", { quote_id: quote, printer_ids: [printer], lines: [{ quote_item_id: item.item_id, pieces_per_plate: 5 }] });
    const batch = plan.data.plan.batches[0].batch_id;
    const hold = await call("postpone_batch", { batch_id: batch, hold_until: "2030-01-07 10:00" });
    // 10:00 en México (UTC-6) = 16:00 UTC; el 7 de enero de 2030 es lunes (laborable).
    expect(hold.data.held_until.at).toBe("2030-01-07T16:00:00.000Z");
    expect((await call("postpone_batch", { batch_id: batch, hold_until: "mañana temprano" })).isError).toBe(true);
  });
});

describe("pagos, clientes y envíos", () => {
  test("register_payment suma lo pagado, calcula saldo y cambia el estado", async () => {
    const p = newProduct("Pago");
    const { data } = await call("create_quote", { customer_name: "Pagador", postal_code: "78000", items: [{ product_id: p, quantity: 30 }] });
    const res = await call("register_payment", { quote_id: data.quote_id, amount: 500, notes: "Anticipo", set_status: "produccion" });
    expect(res.data).toMatchObject({ status: "produccion", paid_total: 500, grand_total: 1350, balance: 850 });
    expect(getQuote(data.quote_id)!.status).toBe("produccion");
    const second = await call("register_payment", { quote_id: data.quote_id, amount: 850, notes: "Liquidación", set_status: "finalizado" });
    expect(second.data.balance).toBe(0);
    expect((await call("register_payment", { quote_id: 999999, amount: 10 })).isError).toBe(true);
  });

  test("crea un cliente, lo liga a una cotización y rechaza correos inválidos", async () => {
    const customer = await call("create_customer", { name: "Cliente MCP", email: "Cliente.MCP@Example.com", whatsapp: "4961112233" });
    expect(customer.data.email).toBe("cliente.mcp@example.com");
    expect((await call("create_customer", { name: "Mal correo", email: "no-es-correo" })).isError).toBe(true);
    const p = newProduct("Ligar");
    const { data } = await call("create_quote", { customer_name: "Cliente MCP", postal_code: "78000", customer_id: customer.data.id, items: [{ product_id: p, quantity: 1 }] });
    expect(getQuote(data.quote_id)!.customer_id).toBe(customer.data.id);
    const found = await call("list_customers", { search: "cliente.mcp" });
    expect(found.data.customers[0]).toMatchObject({ id: customer.data.id, quotes: 1 });
  });

  test("guarda una guía Estafeta y valida su formato", async () => {
    const p = newProduct("Envío");
    const { data } = await call("create_quote", { customer_name: "Destino", postal_code: "78000", items: [{ product_id: p, quantity: 1 }] });
    expect((await call("save_shipment", { quote_id: data.quote_id, guide: "corta" })).isError).toBe(true);
    const ok = await call("save_shipment", { quote_id: data.quote_id, guide: "ABCD123456" });
    expect(ok.isError).toBe(false);
    expect(ok.data.stage_name).toBe("Guía generada");
    const moved = await call("set_shipment_stage", { quote_id: data.quote_id, stage: 4 });
    expect(moved.data.stage_name).toBe("Entregado");
  });

  test("get_financial_summary responde sin romperse", async () => {
    const { isError, data } = await call("get_financial_summary", {});
    expect(isError).toBe(false);
    expect(typeof data.totalRevenue).toBe("number");
  });
});
