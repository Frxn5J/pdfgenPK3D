import { describe, test, expect, beforeAll, beforeEach } from "bun:test";
import { app } from "../src/app";
import { signSession } from "../src/lib/session";
import { db, initDb, createQuote, updateQuoteStatus, getPrinters, getJobByQuote, getBatchesForJob, getLines, getBlocks } from "../src/db/schema";

let AUTH: Record<string, string> = {};

beforeAll(async () => {
  initDb();
  const token = await signSession({ id: 0, username: "tester", role: "superusuario", exp: Date.now() + 3600_000 });
  AUTH = { cookie: `admin_session=${token}` };
});

beforeEach(() => {
  db.run(`DELETE FROM production_blocks`);
  db.run(`DELETE FROM production_batches`);
  db.run(`DELETE FROM production_assignments`);
  db.run(`DELETE FROM production_lines`);
  db.run(`DELETE FROM production_jobs`);
});

const paidQuote = (pieces = 20) => {
  const id = createQuote({
    customer_name: "Ruta de prueba", postal_code: "78000", total_pieces: pieces, subtotal: pieces * 25,
    shipping_provider: "Estafeta", shipping_cost: 0, shipping_free_threshold: null, grand_total: pieces * 25,
    whatsapp_number: "4961266304", message: "",
    items: [{ product_id: null, product_name: "Llavero", quantity: pieces, unit_price: 25, subtotal: pieces * 25, pricing_min_volume: 25, pricing_max_volume: 100, delivery_time: null }],
  });
  updateQuoteStatus(id, "produccion");
  return id;
};

const post = (path: string, fields: Record<string, string>) => {
  const body = new URLSearchParams(fields);
  return app.request(path, { method: "POST", headers: { ...AUTH, "content-type": "application/x-www-form-urlencoded" }, body: body.toString(), redirect: "manual" });
};

describe("Planificador de producción", () => {
  test("exige sesión", async () => {
    const res = await app.request("/admin/production");
    expect(res.status).toBe(302);
    expect(res.headers.get("location")).toBe("/admin/login");
  });

  test("el cronograma es la pestaña por defecto y lista pedidos pagados por planear", async () => {
    const id = paidQuote();
    const res = await app.request("/admin/production", { headers: AUTH });
    expect(res.status).toBe(200);
    const html = await res.text();
    expect(html).toContain("Planificador de producción");
    expect(html).toContain(`/admin/production/plan/${id}`);
  });

  test("planear exige indicar cuántas piezas caben por placa", async () => {
    const id = paidQuote();
    const printer = getPrinters()[0]!;
    const res = await post(`/admin/production/plan/${id}`, { line_count: "1", line_0_name: "Llavero", target_0: "20", [`use_${printer.id}`]: "on", [`ppp_0_${printer.id}`]: "", [`min_0_${printer.id}`]: "60" });
    expect(res.status).toBe(302);
    expect(res.headers.get("location")).toContain(`/admin/production/plan/${id}?error=`);
    expect(getJobByQuote(id)).toBeNull();
  });

  test("planar un pedido con dos piezas: cada una con su placa y el reparto sale solo", async () => {
    const id = paidQuote(30);
    const [a, b] = getPrinters();
    const res = await post(`/admin/production/plan/${id}`, {
      line_count: "2",
      line_0_name: "Figura difícil", target_0: "10", minpp_0: "60", gpp_0: "30",
      line_1_name: "Llavero fácil", target_1: "20", minpp_1: "2", gpp_1: "4",
      [`use_${a!.id}`]: "on", [`use_${b!.id}`]: "on",
      [`ppp_0_${a!.id}`]: "5", [`ppp_0_${b!.id}`]: "5",
      [`ppp_1_${a!.id}`]: "20", [`ppp_1_${b!.id}`]: "20", [`min_1_${a!.id}`]: "40",
    });
    expect(res.status).toBe(302);
    expect(res.headers.get("location")).toBe("/admin/production?tab=cronograma");
    const job = getJobByQuote(id)!;
    const lines = getLines(job.id);
    expect(lines.map((l) => [l.name, l.target_pieces])).toEqual([["Figura difícil", 10], ["Llavero fácil", 20]]);
    const batches = getBatchesForJob(job.id);
    // Minutos por placa de la figura difícil: se sugirieron solos (5 piezas × 60 min).
    expect(batches.filter((x) => x.line_id === lines[0]!.id).every((x) => x.est_minutes === 300)).toBe(true);
    expect(batches.filter((x) => x.line_id === lines[0]!.id).reduce((s, x) => s + x.planned_pieces, 0)).toBe(10);
    expect(batches.filter((x) => x.line_id === lines[1]!.id).reduce((s, x) => s + x.planned_pieces, 0)).toBe(20);
  });

  test("planear crea tandas y las muestra en el cronograma", async () => {
    const id = paidQuote(20);
    const printer = getPrinters()[0]!;
    const res = await post(`/admin/production/plan/${id}`, { line_count: "1", line_0_name: "Llavero", target_0: "20", gpp_0: "5", minpp_0: "10", [`use_${printer.id}`]: "on", [`ppp_0_${printer.id}`]: "8", [`min_0_${printer.id}`]: "80" });
    expect(res.status).toBe(302);
    expect(res.headers.get("location")).toBe("/admin/production?tab=cronograma");
    const job = getJobByQuote(id)!;
    expect(getBatchesForJob(job.id).map((b) => b.planned_pieces)).toEqual([8, 8, 4]);
    const html = await (await app.request("/admin/production?tab=cronograma", { headers: AUTH })).text();
    expect(html).toContain("COT-");
    expect(html).toContain("En el plan");
  });

  test("responder 'ya terminó' con merma reprograma las piezas faltantes", async () => {
    const id = paidQuote(20);
    const printer = getPrinters()[0]!;
    await post(`/admin/production/plan/${id}`, { line_count: "1", line_0_name: "Llavero", target_0: "20", [`use_${printer.id}`]: "on", [`ppp_0_${printer.id}`]: "10", [`min_0_${printer.id}`]: "100" });
    const job = getJobByQuote(id)!;
    const first = getBatchesForJob(job.id)[0]!;
    await post(`/admin/production/batch/${first.id}/start`, { ago: "100" });
    const res = await post(`/admin/production/batch/${first.id}/finish`, { good: "6", ago: "0" });
    expect(res.status).toBe(302);
    const after = getBatchesForJob(job.id);
    expect(after.find((b) => b.id === first.id)!.status).toBe("done");
    expect(after.filter((b) => b.status === "planned").reduce((s, b) => s + b.planned_pieces, 0)).toBe(14);
  });

  test("el horario de trabajo solo lo edita admin y se guarda", async () => {
    const res = await post("/admin/production/hours", {
      open_1: "on", from_1: "08:00", to_1: "20:00", offset_hours: "-6",
    });
    expect(res.status).toBe(302);
    const html = await (await app.request("/admin/production/hours", { headers: AUTH })).text();
    expect(html).toContain('value="08:00"');
    expect(html).toContain('value="20:00"');
  });

  test("return_to externo se ignora", async () => {
    const id = paidQuote();
    const printer = getPrinters()[0]!;
    await post(`/admin/production/plan/${id}`, { line_count: "1", line_0_name: "Llavero", target_0: "20", [`use_${printer.id}`]: "on", [`ppp_0_${printer.id}`]: "10", [`min_0_${printer.id}`]: "100" });
    const job = getJobByQuote(id)!;
    const res = await post(`/admin/production/job/${job.id}/move`, { dir: "1", return_to: "https://evil.example/" });
    expect(res.headers.get("location")).toBe("/admin/production?tab=cronograma");
  });

  const planned = async (pieces = 20, ppp = 10) => {
    const id = paidQuote(pieces);
    const printer = getPrinters()[0]!;
    await post(`/admin/production/plan/${id}`, { line_count: "1", line_0_name: "Llavero", target_0: String(pieces), [`use_${printer.id}`]: "on", [`ppp_0_${printer.id}`]: String(ppp), [`min_0_${printer.id}`]: "100" });
    return { printer, job: getJobByQuote(id)! };
  };

  test("ocupar la impresora por un rato mueve las tandas y se puede liberar", async () => {
    const { printer, job } = await planned();
    const before = getBatchesForJob(job.id)[0]!.planned_start!;
    const res = await post("/admin/production/block", { printer_id: String(printer.id), hours: "300", note: "Pieza de otro cliente" });
    expect(res.status).toBe(302);
    const blocks = getBlocks();
    expect(blocks).toHaveLength(1);
    expect(blocks[0]!.note).toBe("Pieza de otro cliente");
    expect(getBatchesForJob(job.id)[0]!.planned_start! > before).toBe(true);
    const page = await (await app.request("/admin/production?tab=cronograma", { headers: AUTH })).text();
    expect(page).toContain("Ocupada");
    expect(page).toContain("Pieza de otro cliente");
    await post(`/admin/production/block/${blocks[0]!.id}/end`, {});
    expect(getBlocks().length).toBe(0);
  });

  test("un rato de ocupación sin horas es rechazado", async () => {
    const { printer } = await planned();
    const res = await post("/admin/production/block", { printer_id: String(printer.id), hours: "0" });
    expect(res.headers.get("location")).toContain("error=");
    expect(getBlocks().length).toBe(0);
  });

  test("editar, devolver a pendiente y quitar tandas desde la pantalla", async () => {
    const { printer, job } = await planned(20, 10);
    const [first, second] = getBatchesForJob(job.id);
    let res = await post(`/admin/production/batch/${second!.id}/edit`, { pieces: "4", minutes: "50", printer_id: String(printer.id) });
    expect(res.status).toBe(302);
    expect(getBatchesForJob(job.id).find((b) => b.id === second!.id)!.planned_pieces).toBe(4);
    expect(getBatchesForJob(job.id).filter((b) => b.status === "planned").reduce((s, b) => s + b.planned_pieces, 0)).toBe(20);
    await post(`/admin/production/batch/${first!.id}/start`, { ago: "0" });
    res = await post(`/admin/production/batch/${first!.id}/unstart`, {});
    expect(getBatchesForJob(job.id).find((b) => b.id === first!.id)!.status).toBe("planned");
    res = await post(`/admin/production/batch/${second!.id}/delete`, {});
    expect(getBatchesForJob(job.id).find((b) => b.id === second!.id)).toBeUndefined();
    expect(getBatchesForJob(job.id).filter((b) => b.status === "planned").reduce((s, b) => s + b.planned_pieces, 0)).toBe(20);
    const page = await (await app.request("/admin/production?tab=cronograma", { headers: AUTH })).text();
    expect(page).toContain("Editar esta tanda");
  });
});
