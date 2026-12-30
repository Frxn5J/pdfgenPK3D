import { describe, test, expect, beforeAll } from "bun:test";
import Module from "manifold-3d";
import { app } from "../src/app";
import { signSession } from "../src/lib/session";
import { initDb } from "../src/db/schema";
import { overpassQuery, parseBounds } from "../src/routes/maps";
// @ts-ignore módulos de navegador sin tipos
import { projector, shapePoints, signedArea, LAYERS } from "../src/public/maps/geo.js";
// @ts-ignore
import { parseOSM, seaPolygons, summarize } from "../src/public/maps/osm.js";
// @ts-ignore
import { createEngine, DEFAULTS } from "../src/public/maps/engine.js";
// @ts-ignore
import { EDGES, FRAME_DEFAULTS, TEXTURES } from "../src/public/maps/frame.js";
// @ts-ignore
import { to3MF, toSTL } from "../src/public/maps/export.js";

const SIZE = 400;
const center = { lng: -100.9764, lat: 22.1517 };
let AUTH: Record<string, string> = {};
let engine: any;

beforeAll(async () => {
  initDb();
  const token = await signSession({ id: 0, username: "tester", role: "superusuario", exp: Date.now() + 3600_000 });
  AUTH = { cookie: `admin_session=${token}` };
  const wasm = await Module();
  wasm.setup();
  engine = createEngine(wasm);
});

// Zona inventada: dos edificios, dos calles, un parque y un lago.
function scene() {
  const geo = projector(center);
  const line = (points: number[][]) => points.map(([x, y]) => {
    const [lon, lat] = geo.toGeo(x, y);
    return { lon, lat };
  });
  const box = (x: number, y: number, w: number, h: number) => line([[x, y], [x + w, y], [x + w, y + h], [x, y + h], [x, y]]);
  const way = (id: number, tags: object, geometry: object[]) => ({ type: "way", id, tags, geometry });
  return parseOSM({
    elements: [
      way(1, { building: "yes", height: "40" }, box(-120, 30, 60, 40)),
      way(2, { building: "house", "roof:shape": "gabled" }, box(40, 40, 30, 20)),
      way(3, { highway: "primary" }, line([[-250, 0], [250, 0]])),
      way(4, { highway: "footway" }, line([[0, -250], [0, 250]])),
      way(5, { leisure: "park" }, box(-150, -150, 120, 100)),
      way(6, { natural: "water" }, box(40, -150, 100, 100)),
    ],
  }, geo, SIZE);
}

const elevation = { n: 32, size: SIZE, data: Array.from({ length: 1024 }, (_, i) => 1800 + (i % 32)) };

// Cerrada: cada arista dirigida tiene su inversa.
function openEdges({ vertices, triangles }: { vertices: ArrayLike<number>; triangles: ArrayLike<number> }) {
  const key = (v: number) => `${vertices[v * 3]},${vertices[v * 3 + 1]},${vertices[v * 3 + 2]}`;
  const edges = new Map<string, number>();
  for (let i = 0; i < triangles.length; i += 3) {
    for (let k = 0; k < 3; k++) {
      const a = key(triangles[i + k]!), b = key(triangles[i + ((k + 1) % 3)]!);
      const edge = a < b ? `${a}|${b}` : `${b}|${a}`;
      edges.set(edge, (edges.get(edge) ?? 0) + (a < b ? 1 : -1));
    }
  }
  return [...edges.values()].filter((n) => n !== 0).length;
}

const colors = Object.fromEntries(Object.entries(LAYERS).map(([k, v]: [string, any]) => [k, v.color]));

describe("mapas 3D: geometría", () => {
  test("las formas del área son antihorarias y caben en el cuadro", () => {
    for (const name of ["square", "round", "triangle", "hexagon", "heart", "star"]) {
      const points = shapePoints(name);
      expect(signedArea(points)).toBeGreaterThan(0);
      expect(Math.max(...points.flat().map(Math.abs))).toBeLessThanOrEqual(0.5001);
    }
  });

  test("resume las capas encontradas", () => {
    const summary = summarize(scene(), shapePoints("square"), SIZE);
    expect(summary.landmarks).toBe(1);
    expect(summary.buildings).toBe(1);
    expect(summary.roofs).toBe(1);
    expect(summary.grass).toBe(1);
    expect(summary.water).toBe(1);
  });

  test("arma capas y exporta partes cerradas, también como rompecabezas", () => {
    const shape = shapePoints("heart");
    const settings = structuredClone(DEFAULTS);
    const { layers } = engine.build(scene(), elevation, shape, SIZE, settings);
    for (const name of ["terrain", "roads", "water", "grass", "landmarks", "buildings", "trees"]) expect(layers[name]).toBeDefined();
    const [map] = engine.solids(layers, colors, shape, settings);
    for (const part of map.parts) expect(openEdges(part.mesh)).toBe(0);
    settings.puzzle = { on: true, rows: 2, cols: 2 };
    const pieces = engine.solids(layers, colors, shape, settings);
    expect(pieces).toHaveLength(4);
    for (const part of pieces[0].parts) expect(openEdges(part.mesh)).toBe(0);
  });

  test("ocultar calles y quitar un edificio los saca del modelo", () => {
    const settings = structuredClone(DEFAULTS);
    settings.roads.show = false;
    settings.edits = { 10: { removed: true } };
    const { layers } = engine.build(scene(), null, shapePoints("square"), SIZE, settings);
    expect(layers.roads).toBeUndefined();
    expect(layers.landmarks).toBeUndefined();
  });

  test("cada borde y textura da un marco válido con texto y ranura", () => {
    const shape = shapePoints("round");
    const settings = { ...structuredClone(DEFAULTS), widthMm: 100 };
    const text = [[[0, 0], [30, 0], [30, 6], [0, 6]]];
    const textures = Object.keys(TEXTURES);
    Object.keys(EDGES).forEach((edge, i) => {
      engine.free();
      const frame = engine.frame(shape, settings, { ...FRAME_DEFAULTS, edge, texture: textures[i % textures.length] }, { text });
      expect(frame.body.status()).toBe("NoError");
      expect(frame.body.volume()).toBeGreaterThan(1000);
      expect(Math.round(frame.width)).toBe(131);
      expect(frame.text).not.toBeNull();
    });
  });

  test("cierra el mar contra la costa dejando el agua a la derecha", () => {
    // Costa de sur a norte: el mar queda al este.
    const [[outer]] = seaPolygons([[[0, -200], [0, 200]]], 100);
    expect(outer.every((p: number[]) => p[0]! >= 0)).toBe(true);
    expect(Math.abs(signedArea(outer))).toBeCloseTo(100 * 200);
  });

  test("escribe 3MF y STL", async () => {
    const shape = shapePoints("square");
    const { layers } = engine.build(scene(), null, shape, SIZE, structuredClone(DEFAULTS));
    const objects = engine.solids(layers, colors, shape, structuredClone(DEFAULTS));
    const file = await to3MF([objects], { printer: "A1 mini", nozzle: 0.2 });
    expect([...file.slice(0, 2)]).toEqual([0x50, 0x4b]);
    const stl = toSTL(objects);
    expect(stl.length).toBe(84 + new DataView(stl.buffer).getUint32(80, true) * 50);
  });
});

describe("mapas 3D: rutas", () => {
  test("la página pide sesión y se sirve con ella", async () => {
    expect((await app.request("/admin/herramientas/mapa3d")).status).toBe(302);
    const page = await app.request("/admin/herramientas/mapa3d", { headers: AUTH });
    expect(page.status).toBe(200);
    expect(await page.text()).toContain("/public/maps/app.js");
  });

  test("sirve las librerías del navegador", async () => {
    for (const path of ["three/build/three.module.js", "manifold-3d/manifold.wasm", "maplibre-gl/dist/maplibre-gl.mjs"]) {
      expect((await app.request(`/vendor/${path}`)).status).toBe(200);
    }
    expect((await app.request("/vendor/three/../hono/package.json")).status).toBe(404);
  });

  test("rechaza zonas inválidas o demasiado grandes", async () => {
    expect(parseBounds({ s: "22.1", w: "-101", n: "22.11", e: "-100.99" })).not.toBeNull();
    expect(parseBounds({ s: "22", w: "-101", n: "22.2", e: "-100.9" })).toBeNull();
    expect(parseBounds({ s: "", w: "", n: "", e: "" })).toBeNull();
    expect(overpassQuery([1, 2, 3, 4])).toContain('way["building"](1,2,3,4);');
    const response = await app.request("/admin/herramientas/mapa3d/datos?s=1", { headers: AUTH });
    expect(response.status).toBe(400);
  });
});
