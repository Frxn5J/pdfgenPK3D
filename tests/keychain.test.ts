import { describe, test, expect, beforeAll } from "bun:test";
import { app } from "../src/app";
import { signSession } from "../src/lib/session";
import { initDb } from "../src/db/schema";
// @ts-ignore módulo de navegador sin tipos
import { buildKeychain, cleanSpecks, dropFringes, quantize, toSTL, to3MF, vectorize, mergePalette, rotateLabels, fitNozzle } from "../src/public/keychain/core.js";

let AUTH: Record<string, string> = {};

beforeAll(async () => {
  initDb();
  const token = await signSession({ id: 0, username: "tester", role: "superusuario", exp: Date.now() + 3600_000 });
  AUTH = { cookie: `admin_session=${token}` };
});

// Cerrada y orientada: cada arista dirigida aparece una vez y su inversa también.
const isWatertight = ({ triangles }: { triangles: number[] }) => {
  const edges = new Set<string>();
  for (let i = 0; i < triangles.length; i += 3) {
    for (let k = 0; k < 3; k++) {
      const edge = `${triangles[i + k]}>${triangles[i + ((k + 1) % 3)]}`;
      if (edges.has(edge)) return false;
      edges.add(edge);
    }
  }
  return [...edges].every((e) => edges.has(e.split(">").reverse().join(">")));
};

// Volumen con signo: positivo si las caras miran hacia afuera.
const volume = ({ vertices: v, triangles: t }: { vertices: number[]; triangles: number[] }) => {
  let sum = 0;
  for (let i = 0; i < t.length; i += 3) {
    const [a, b, c] = [0, 1, 2].map((k) => v.slice(t[i + k]! * 3, t[i + k]! * 3 + 3)) as [number[], number[], number[]];
    sum += a[0]! * (b[1]! * c[2]! - b[2]! * c[1]!) - a[1]! * (b[0]! * c[2]! - b[2]! * c[0]!) + a[2]! * (b[0]! * c[1]! - b[1]! * c[0]!);
  }
  return sum / 6;
};

// Imagen ruidosa de 3 colores con huecos y diagonales: el peor caso para la malla.
const noisyArt = () => {
  const w = 40, h = 30;
  let seed = 7;
  const random = () => (seed = (seed * 48271) % 2147483647) / 2147483647;
  const labels = Int16Array.from({ length: w * h }, () => Math.floor(random() * 4) - 1);
  return { labels, w, h };
};

const OPTIONS = {
  size: 50, plateThickness: 1, plateColor: "#000000", imageThickness: 1, stroke: true, strokeWidth: 2,
  strokeThickness: 1, strokeColor: "#000000", hook: true, hookAngle: 90, facedown: true,
  colors: ["#ff0000", "#00ff00", "#0000ff"],
};

describe("Imagen a llavero: geometría", () => {
  for (const facedown of [true, false]) {
    test(`todas las piezas son sólidos cerrados (boca abajo: ${facedown})`, () => {
      const model = buildKeychain(noisyArt(), { ...OPTIONS, facedown });
      expect(model.parts.length).toBe(5);
      for (const part of model.parts) {
        expect(isWatertight(part.mesh)).toBe(true);
        expect(volume(part.mesh)).toBeGreaterThan(0);
      }
    });
  }

  test("el borde y la argolla agrandan la placa y queda en una pieza", () => {
    const art = { labels: new Int16Array(400 * 400), w: 400, h: 400 };
    const model = buildKeychain(art, { ...OPTIONS, colors: ["#ff0000"] });
    expect(model.widthMm).toBeCloseTo(54, 0);
    expect(model.heightMm).toBeGreaterThan(58);
    expect(model.height).toBe(2);
    expect(model.pieces).toBe(1);
  });

  test("reduce a los colores pedidos y respeta lo transparente", () => {
    const rgba = new Uint8ClampedArray([255, 0, 0, 255, 250, 5, 5, 255, 0, 0, 255, 255, 0, 0, 0, 0]);
    const { labels, palette } = quantize(rgba, 2);
    expect(palette.length).toBe(2);
    expect(labels[0]).toBe(labels[1]!);
    expect(labels[0]).not.toBe(labels[2]!);
    expect(labels[3]).toBe(-1);
  });

  test("limpia motas: se absorben o desaparecen", () => {
    const labels = Int16Array.from([0, 0, 0, -1, -1, 0, 1, 0, -1, 2, 0, 0, 0, -1, -1]);
    const out = cleanSpecks(labels, 5, 3);
    expect(out[6]).toBe(0);
    expect(out[9]).toBe(-1);
  });

  test("los contornos son vectores: un círculo no queda en escalera", () => {
    const w = 200;
    const labels = Int16Array.from({ length: w * w }, (_, i) => (Math.hypot((i % w) - 100, Math.floor(i / w) - 100) < 80 ? 0 : -1));
    const [line] = vectorize(labels, w, w);
    expect(line.points.length).toBeLessThan(120);
    for (const [x, y] of line.points) expect(Math.abs(Math.hypot(x - 100.5, y - 100.5) - 80)).toBeLessThan(1);
  });

  test("un casi negro comparte filamento con la placa negra", () => {
    const art = { labels: new Int16Array(100), w: 10, h: 10 };
    const model = buildKeychain(art, { ...OPTIONS, colors: ["#030303"] });
    expect(new Set(model.parts.map((p: any) => p.color)).size).toBe(1);
  });

  test("auto matching junta los colores parecidos", () => {
    const map = mergePalette(["#ff0000", "#f00505", "#0000ff", "#0505f0"], [10, 5, 8, 2], 2);
    expect(map).toEqual([0, 0, 2, 2]);
  });

  test("girar 90° intercambia ancho y alto sin perder pixeles", () => {
    const turned = rotateLabels(Int16Array.from([0, 1, 2, 3, 4, 5]), 3, 2, 90);
    expect([turned.w, turned.h]).toEqual([2, 3]);
    expect([...turned.labels].sort()).toEqual([0, 1, 2, 3, 4, 5]);
  });

  test("absorbe la franja de suavizado entre dos colores", () => {
    const row = [0, 0, 0, 0, 2, 1, 1, 1, 1];
    const out = dropFringes(Int16Array.from(Array(6).fill(row).flat()), row.length);
    expect(out.includes(2)).toBe(false);
    expect(out.includes(0) && out.includes(1)).toBe(true);
  });

  test("STL y 3MF salen completos, con un filamento por color", () => {
    const { parts } = buildKeychain(noisyArt(), OPTIONS);
    const triangles = parts.reduce((n: number, p: any) => n + p.mesh.triangles.length / 3, 0);
    expect(toSTL(parts).length).toBe(84 + triangles * 50);
    const text = new TextDecoder().decode(to3MF(parts));
    expect(text).toContain("3D/3dmodel.model");
    // placa y borde comparten negro: 4 filamentos en total.
    expect(new Set([...text.matchAll(/key="extruder" value="(\d+)"/g)].map((m) => m[1])).size).toBe(4);
  });
});

describe("Imagen a llavero: accesorios", () => {
  const square = () => ({ labels: new Int16Array(200 * 200), w: 200, h: 200 });
  const build = (extra: object) => buildKeychain(square(), { ...OPTIONS, stroke: false, facedown: false, ...extra });
  const plate = (model: ReturnType<typeof build>) => model.parts.find((p: { name: string }) => p.name === "Placa")!;

  test("sin accesorio ni borde la placa es la silueta", () => {
    const model = build({ hook: false });
    expect(model.widthMm).toBeCloseTo(50, 0);
    expect(model.heightMm).toBeCloseTo(50, 0);
  });

  test("el agujero atraviesa sin agrandar la pieza", () => {
    const solid = build({ hook: false }), holed = build({ attachment: "hole" });
    expect(holed.heightMm).toBeCloseTo(solid.heightMm, 1);
    // Área que desaparece de la placa de 1 mm: un círculo de 1.9 mm de radio.
    const removed = volume(plate(solid).mesh) - volume(plate(holed).mesh);
    expect(removed).toBeGreaterThan(Math.PI * 1.75 ** 2); // el suavizado encoge un poco el círculo
    expect(removed).toBeLessThan(Math.PI * 2 ** 2);
    for (const part of holed.parts) expect(isWatertight(part.mesh)).toBe(true);
  });

  for (const hookAngle of [270, 0, 135]) {
    test(`el marcapáginas es una lengüeta delgada (${hookAngle}°)`, () => {
      const model = build({ attachment: "bookmark", bookmarkLength: 60, hookAngle });
      for (const part of model.parts) expect(isWatertight(part.mesh)).toBe(true);
      expect(model.pieces).toBe(1);
      if (hookAngle === 270) expect(model.heightMm).toBeGreaterThan(105);
      if (hookAngle === 0) expect(model.widthMm).toBeGreaterThan(105);
      // La lengüeta no lleva imagen encima.
      const image = model.parts.find((p: { name: string }) => p.name.startsWith("Color"))!;
      expect(volume(image.mesh)).toBeCloseTo(50 * 50, -2);
    });
  }
});

describe("Imagen a llavero: boquilla", () => {
  // A 50 mm en 400 pixeles, 0.42 mm son 3.4 pixeles.
  const size = 400;
  const art = () => {
    const labels = new Int16Array(size * size); // fondo claro
    for (let x = 50; x < 350; x++) labels[200 * size + x] = 1; // trazo oscuro de 0.125 mm
    labels[100 * size + 100] = 1; // mota de un pixel
    return { labels, w: size, h: size };
  };
  const build = (nozzle: number) => buildKeychain(art(), { ...OPTIONS, plateColor: "#888888", stroke: false, hook: false, facedown: false, colors: ["#ffffff", "#000000"], nozzle });
  const dark = (model: ReturnType<typeof build>) => model.parts.find((p: { color: string; name: string }) => p.name === "Color #000000")!;

  for (const nozzle of [0.2, 0.4, 0.8]) {
    test(`el trazo fino queda del ancho de una boquilla de ${nozzle} mm`, () => {
      const model = build(nozzle);
      const ys = dark(model).mesh.vertices.filter((_: number, i: number) => i % 3 === 1);
      const width = Math.max(...ys) - Math.min(...ys); // la mota desaparece: sólo queda el trazo
      expect(width).toBeGreaterThan(nozzle * 0.8);
      expect(width).toBeLessThan(nozzle + 0.2); // la rejilla del test es gruesa
      for (const part of model.parts) expect(isWatertight(part.mesh)).toBe(true);
    });
  }

  test("un trazo de ancho irregular no queda punteado", () => {
    // Alterna tramos de 1 y 5 pixeles de ancho: antes los delgados se borraban.
    const labels = new Int16Array(size * size);
    for (let col = 50; col < 350; col++) {
      const half = Math.floor(col / 12) % 2 ? 2 : 0;
      for (let row = 200 - half; row <= 200 + half; row++) labels[row * size + col] = 1;
    }
    const map = fitNozzle(labels, size, size, 7, [0, 1]);
    for (let col = 52; col < 348; col++) {
      let thickness = 0;
      for (let row = 190; row <= 210; row++) if (map[row * size + col] === 1) thickness++;
      expect(thickness).toBeGreaterThanOrEqual(5);
    }
  });

  test("un trazo diagonal delgado sobrevive completo", () => {
    const labels = new Int16Array(size * size);
    for (let i = 50; i < 350; i++) for (const d of [0, 1]) labels[i * size + Math.round(i * 0.6) + 40 + d] = 1;
    const map = fitNozzle(labels, size, size, 7, [0, 1]);
    for (let i = 55; i < 345; i++) expect(map[i * size + Math.round(i * 0.6) + 40]).toBe(1);
  });

  test("apagado no cambia nada", () => {
    const model = build(0);
    expect(model.adjusted).toBe(0);
    const ys = dark(model).mesh.vertices.filter((_: number, i: number) => i % 3 === 1);
    expect(Math.max(...ys) - Math.min(...ys)).toBeLessThan(0.2); // el trazo sigue de 0.125 mm
  });

  test("el 3MF lleva el perfil de la boquilla", () => {
    const text = new TextDecoder().decode(to3MF(build(0.6).parts, 0.6));
    expect(text).toContain("Bambu Lab A1 0.6 nozzle");
    expect(text).toContain("0.30mm Standard @BBL A1 0.6 nozzle");
  });
});

describe("Imagen a llavero: diseños guardados", () => {
  const BASE = "/admin/herramientas/llavero/disenos";
  const png = new Blob([new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1])]);
  const gz = new Blob([Bun.gzipSync(new TextEncoder().encode('{"version":1}'))]);
  const form = (fields: Record<string, string | Blob>) => {
    const data = new FormData();
    for (const [key, value] of Object.entries(fields)) data.set(key, value);
    return data;
  };

  test("se crean, listan, renombran, abren y eliminan", async () => {
    const created = await app.request(BASE, { method: "POST", headers: AUTH, body: form({ name: "Nevería", state: gz, thumbnail: png }) });
    expect(created.status).toBe(201);
    const { id } = (await created.json()) as { id: number };

    const renamed = await app.request(`${BASE}/${id}`, { method: "POST", headers: AUTH, body: form({ name: "Nevería Galy" }) });
    expect(renamed.status).toBe(200);
    const list = (await (await app.request(BASE, { headers: AUTH })).json()) as { id: number; name: string }[];
    expect(list.find((d) => d.id === id)?.name).toBe("Nevería Galy");

    const state = await app.request(`${BASE}/${id}/estado`, { headers: AUTH });
    expect(decodeURIComponent(state.headers.get("x-design-name")!)).toBe("Nevería Galy");
    expect(new TextDecoder().decode(Bun.gunzipSync(new Uint8Array(await state.arrayBuffer())))).toBe('{"version":1}');
    expect((await app.request(`${BASE}/${id}/miniatura`, { headers: AUTH })).headers.get("content-type")).toBe("image/png");

    expect((await app.request(`${BASE}/${id}`, { method: "DELETE", headers: AUTH })).status).toBe(204);
    expect((await app.request(`${BASE}/${id}/estado`, { headers: AUTH })).status).toBe(404);
  });

  test("no hay tope de cantidad", async () => {
    const before = ((await (await app.request(BASE, { headers: AUTH })).json()) as unknown[]).length;
    const ids: number[] = [];
    for (let i = 0; i < 120; i++) {
      const res = await app.request(BASE, { method: "POST", headers: AUTH, body: form({ name: `d${i}`, state: gz, thumbnail: png }) });
      ids.push(((await res.json()) as { id: number }).id);
    }
    expect(((await (await app.request(BASE, { headers: AUTH })).json()) as unknown[]).length).toBe(before + 120);
    for (const id of ids) await app.request(`${BASE}/${id}`, { method: "DELETE", headers: AUTH });
  });

  test("rechaza archivos inválidos, sin sesión y a usuarios de sólo lectura", async () => {
    const bad = await app.request(BASE, { method: "POST", headers: AUTH, body: form({ state: png, thumbnail: png }) });
    expect(bad.status).toBe(400);
    expect((await app.request(BASE, { redirect: "manual" })).status).toBe(302);
    const token = await signSession({ id: 0, username: "v", role: "visor", exp: Date.now() + 3600_000 });
    const denied = await app.request(BASE, { method: "POST", headers: { cookie: `admin_session=${token}` }, body: form({ state: gz, thumbnail: png }) });
    expect(denied.status).toBe(403);
  });
});

describe("Imagen a llavero: panel", () => {
  test("pide sesión", async () => {
    const res = await app.request("/admin/herramientas/llavero", { redirect: "manual" });
    expect(res.status).toBe(302);
  });

  test("sirve la página y sus módulos", async () => {
    const res = await app.request("/admin/herramientas/llavero", { headers: AUTH });
    const html = await res.text();
    expect(html).toContain("Imagen a llavero");
    expect(html).toContain('href="/admin/herramientas/llavero"');
    for (const file of ["app.js", "core.js", "view3d.js"]) {
      expect((await app.request(`/public/keychain/${file}`)).status).toBe(200);
    }
  });
});
