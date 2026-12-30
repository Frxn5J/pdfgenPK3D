import { describe, test, expect, beforeAll } from "bun:test";
import * as fs from "fs";
import { join } from "path";
import { app } from "../src/app";
import { signSession } from "../src/lib/session";
import { initDb, getFilament, getFilaments } from "../src/db/schema";

let AUTH: Record<string, string> = {};

beforeAll(async () => {
  initDb();
  const token = await signSession({ id: 0, username: "tester", role: "superusuario", exp: Date.now() + 3600_000 });
  AUTH = { cookie: `admin_session=${token}` };
});

const send = (path: string, body: FormData) => app.request(path, { method: "POST", headers: AUTH, body, redirect: "manual" });
const form = (fields: Record<string, string | Blob>) => {
  const data = new FormData();
  for (const [k, v] of Object.entries(fields)) data.append(k, v);
  return data;
};

describe("Alta guiada de filamento", () => {
  test("exige la foto", async () => {
    const before = getFilaments().length;
    const res = await send("/admin/filaments/new", form({ color: "PLA sin foto", price: "380", stock_grams: "1000" }));
    expect(await res.text()).toContain("Falta la foto del plástico.");
    expect(getFilaments().length).toBe(before);
  });

  test("el menú de clientes agrupa por color y oculta lo agotado y lo interno", async () => {
    const png = new File([new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])], "r.png", { type: "image/png" });
    const add = (color: string, color_name: string, color_hex: string, stock_grams: string) =>
      send("/admin/filaments/new", form({ photo: png, color, color_name, color_hex, stock_grams, price: "400", material: "PETG" }));
    const before = getFilaments().length;
    await add("MarcaInterna rojo", "Rojo cereza", "#c01020", "500");
    await add("Agotado", "Verde agotado", "#10a040", "0");
    expect((await (await add("Sin color", "x", "rojo", "10")).text())).toContain("Falta el color");
    expect(getFilaments().length).toBe(before + 2);
    for (const f of getFilaments().slice(before)) if (f.photo_url!.startsWith("/uploads/")) fs.rmSync(join(process.cwd(), "data", f.photo_url!), { force: true });

    const res = await app.request("/colores");
    expect(res.status).toBe(200);
    const html = await res.text();
    expect(html).toContain("Rojo cereza");
    expect(html).toContain("background:#c01020");
    expect(html).not.toContain("MarcaInterna");
    expect(html).not.toContain("Verde agotado");
  });

  test("foto, temperatura y calibración", async () => {
    const png = new File([new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])], "rollo.png", { type: "image/png" });
    const created = await send("/admin/filaments/new", form({ photo: png, color: "PLA Azul <b>", price: "400", stock_grams: "0", material: "PLA", color_hex: "#1d4ed8", color_name: "" }));
    expect(created.status).toBe(302);
    const id = Number(created.headers.get("location")!.match(/filaments\/(\d+)\/temperatura/)![1]);
    const saved = getFilament(id)!;
    expect(saved.stock_grams).toBe(0);
    expect(saved.color_name).toBe("Azul"); // sin nombre, usa la familia del color
    if (saved.photo_url!.startsWith("/uploads/")) fs.rmSync(join(process.cwd(), "data", saved.photo_url!), { force: true });

    // Sin temperatura no se llega al asistente.
    const early = await app.request(`/admin/filaments/${id}/calibracion`, { headers: AUTH });
    expect(early.headers.get("location")).toBe(`/admin/filaments/${id}/temperatura`);

    const bad = await send(`/admin/filaments/${id}/temperatura`, form({ temp: "20" }));
    expect(bad.status).toBe(200);
    expect(getFilament(id)!.nozzle_temp).toBeNull();

    const ok = await send(`/admin/filaments/${id}/temperatura`, form({ temp: "215" }));
    expect(ok.headers.get("location")).toBe(`/admin/filaments/${id}/calibracion`);

    await send(`/admin/filaments/${id}/calibracion`, form({ temp: "215", flow0: "0.98", chip: "2", tube: "17", otro: "x" }));
    expect(JSON.parse(getFilament(id)!.calibration!)).toEqual({ flow0: "0.98", chip: "2", tube: "17" });

    const page = await (await app.request(`/admin/filaments/${id}/calibracion`, { headers: AUTH })).text();
    expect(page).toContain('"temp":"215"');
    expect(page).toContain('id="chip" name="chip"');
    expect(page).not.toContain("PLA Azul <b>");
  });
});
