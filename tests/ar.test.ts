import { describe, test, expect, beforeAll } from "bun:test";
import { app } from "../src/app";
import { signSession } from "../src/lib/session";
import { initDb } from "../src/db/schema";
// @ts-ignore módulos de navegador sin tipos
import { bounds, read3MF, readSTL, rotate, simplify, toGLB } from "../src/public/ar/model.js";
// @ts-ignore
import { createSurface } from "../src/public/ar/surface.js";
// @ts-ignore
import { toSTL, to3MF as keychain3MF } from "../src/public/keychain/core.js";
// @ts-ignore
import { to3MF as bambu3MF } from "../src/public/maps/export.js";
// @ts-ignore
import { unzipSync } from "../node_modules/three/examples/jsm/libs/fflate.module.js";

let AUTH: Record<string, string> = {};

beforeAll(async () => {
  initDb();
  const token = await signSession({ id: 0, username: "tester", role: "superusuario", exp: Date.now() + 3600_000 });
  AUTH = { cookie: `admin_session=${token}` };
});

// Tetraedro de 10 × 20 × 30 mm.
const mesh = {
  vertices: [0, 0, 0, 10, 0, 0, 0, 20, 0, 0, 0, 30],
  triangles: [0, 2, 1, 0, 1, 3, 0, 3, 2, 1, 2, 3],
};

const size = (parts: any) => bounds(parts).size.map((v: number) => Math.round(v * 100) / 100);

const glbJson = (glb: Uint8Array) => {
  const length = new DataView(glb.buffer).getUint32(12, true);
  return JSON.parse(new TextDecoder().decode(glb.subarray(20, 20 + length)));
};

describe("modelo para realidad aumentada", () => {
  test("lee STL binario y de texto", () => {
    const binary = readSTL(toSTL([{ mesh }]), "#ff0000");
    expect(size(binary)).toEqual([10, 20, 30]);
    const ascii = `solid a\nfacet normal 0 0 1\nouter loop\nvertex 0 0 0\nvertex 5 0 0\nvertex 0 5 0\nendloop\nendfacet\nendsolid a`;
    expect(size(readSTL(new TextEncoder().encode(ascii)))).toEqual([5, 5, 0]);
  });

  test("lee el 3MF del llavero con sus colores", () => {
    const parts = read3MF(keychain3MF([{ name: "Placa", color: "#ff0000", mesh }, { name: "Borde", color: "#0000ff", mesh }]), unzipSync);
    expect(parts.map((p: any) => p.color).sort()).toEqual(["#0000ff", "#ff0000"]);
    expect(size(parts)).toEqual([10, 20, 30]);
  });

  test("lee un 3MF de Bambu comprimido por partes, con pintura y varias placas", async () => {
    const painted = { name: "Pintada", palette: ["#ff0000", "#00ff00"], mesh: { ...mesh, paint: [0, 1, 1, 0] } };
    const bytes = await bambu3MF([[{ name: "Uno & dos", parts: [painted] }], [{ name: "Tres", parts: [{ name: "a", color: "#0000ff", mesh }] }]]);
    const parts = read3MF(bytes, unzipSync);
    expect([...new Set(parts.map((p: any) => p.object))]).toEqual(["1. Uno & dos", "2. Tres"]);
    expect(parts.map((p: any) => [p.color, p.pos.length / 9]).sort()).toEqual([["#0000ff", 4], ["#00ff00", 2], ["#ff0000", 2]]);
  });

  test("el GLB sale en metros, parado y apoyado en el piso", () => {
    const glb = toGLB([{ color: "#ff0000", pos: readSTL(toSTL([{ mesh }]))[0].pos }]);
    expect(new DataView(glb.buffer).getUint32(8, true)).toBe(glb.length);
    const position = glbJson(glb).accessors[0];
    expect(position.min.map((v: number) => +v.toFixed(3))).toEqual([-0.005, 0, -0.01]);
    expect(position.max.map((v: number) => +v.toFixed(3))).toEqual([0.005, 0.03, 0.01]);
  });

  test("girar cambia qué medida queda de alto", () => {
    expect(size(rotate(readSTL(toSTL([{ mesh }])), 1))).toEqual([10, 30, 20]);
    expect(size(rotate(readSTL(toSTL([{ mesh }])), 0, 1))).toEqual([30, 20, 10]);
  });

  test("simplifica las mallas pesadas sin cambiar el tamaño de forma notable", () => {
    const pos: number[] = [];
    for (let x = 0; x < 100; x++) {
      for (let y = 0; y < 100; y++) pos.push(x, y, 0, x + 1, y, 0, x + 1, y + 1, 0, x, y, 0, x + 1, y + 1, 0, x, y + 1, 0);
    }
    const [out] = simplify([{ color: "#000000", pos: Float32Array.from(pos) }], 2000);
    expect(out.pos.length / 9).toBeLessThanOrEqual(2000);
    expect(out.pos.length).toBeGreaterThan(0);
    expect(size([out])[0]).toBeGreaterThan(95);
  });

  test("al simplificar no abre rendijas entre colores", () => {
    const strip = (x0: number, x1: number) => {
      const pos: number[] = [];
      for (let x = x0; x < x1; x++) {
        for (let y = 0; y < 60; y++) pos.push(x, y, 0, x + 1, y, 0, x + 1, y + 1, 0, x, y, 0, x + 1, y + 1, 0, x, y + 1, 0);
      }
      return Float32Array.from(pos);
    };
    // Partido en dos colores debe quedar exactamente igual que de un solo color.
    const whole = simplify([{ pos: strip(0, 60) }], 1000);
    const split = simplify([{ pos: strip(0, 30) }, { pos: strip(30, 60) }], 1000);
    expect(split.flatMap((p: any) => [...p.pos])).toEqual([...whole[0].pos]);
  });
});

describe("detección de la superficie", () => {
  // La cámara va y viene de lado mientras mira un punto de la mesa.
  const scan = (surface: any, frames: number, point: (i: number) => number[] | null, up = 1) => {
    let found;
    for (let i = 0; i < frames; i++) found = surface.update([Math.sin(i / 5) * 0.1, 0.4, 0], point(i), up);
    return found;
  };
  const table = () => [0, 0, -0.3];

  test("sólo deja colocar con el teléfono ya movido y el punto quieto", () => {
    const surface = createSurface();
    expect(surface.update([0, 0.4, 0], table(), 1).state).toBe("moving");
    const found = scan(surface, 80, table);
    expect(found.state).toBe("ready");
    expect(found.distance).toBeGreaterThan(0.4);
  });

  test("no acepta puntos que brincan, paredes ni la nada", () => {
    expect(scan(createSurface(), 80, (i) => [0, i % 2 ? 0 : -0.7, -0.3]).state).toBe("settling");
    expect(scan(createSurface(), 80, table, 0.1).state).toBe("searching");
    expect(scan(createSurface(), 80, () => null).state).toBe("searching");
  });

  test("sin mover el teléfono no basta con que el punto esté quieto", () => {
    const surface = createSurface();
    let found;
    for (let i = 0; i < 80; i++) found = surface.update([0, 0.4, 0], table(), 1);
    expect(found!.state).toBe("moving");
  });
});

describe("links de realidad aumentada", () => {
  const upload = (bytes: Uint8Array, headers = AUTH) => {
    const body = new FormData();
    body.set("name", "Gorila <MX>");
    body.set("model", new File([bytes as BlobPart], "modelo.glb"));
    return app.request("/admin/herramientas/ar", { method: "POST", headers, body });
  };
  const glb = () => toGLB(readSTL(toSTL([{ mesh }])));

  test("se crea, el cliente lo abre sin sesión y al borrarlo deja de existir", async () => {
    const created = await upload(glb());
    expect(created.status).toBe(201);
    const { path } = (await created.json()) as { path: string };
    expect(path).toMatch(/^\/ar\/[0-9a-f]{32}$/);

    const page = await app.request(path);
    const html = await page.text();
    expect(html).toContain("Gorila &lt;MX&gt;");
    expect(html).toContain('ar-scale="fixed"');
    const file = await app.request(`${path}/modelo.glb`);
    expect(file.headers.get("content-type")).toBe("model/gltf-binary");
    expect(new Uint8Array(await file.arrayBuffer())).toEqual(glb());

    const zipped = await app.request(`${path}/modelo.glb`, { headers: { "accept-encoding": "gzip, br" } });
    expect(zipped.headers.get("content-encoding")).toBe("gzip");
    expect(Bun.gunzipSync(new Uint8Array(await zipped.arrayBuffer()))).toEqual(glb());

    const admin = await app.request("/admin/herramientas/ar", { headers: AUTH });
    expect(await admin.text()).toContain(path);

    const removed = await app.request(`/admin/herramientas/ar/${path.split("/").pop()}`, { method: "DELETE", headers: AUTH });
    expect(removed.status).toBe(204);
    expect((await app.request(path)).status).toBe(404);
  });

  test("sin sesión no se publica y sólo se aceptan GLB", async () => {
    expect((await upload(glb(), {})).status).not.toBe(201);
    expect((await upload(new TextEncoder().encode("hola"))).status).toBe(400);
  });

  test("el visor se sirve desde el propio sitio", async () => {
    expect((await app.request("/vendor/@google/model-viewer/dist/model-viewer.min.js")).status).toBe(200);
  });
});
