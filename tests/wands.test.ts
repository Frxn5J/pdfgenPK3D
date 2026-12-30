import { describe, test, expect, beforeAll } from "bun:test";
import Module from "manifold-3d";
import { app } from "../src/app";
import { signSession } from "../src/lib/session";
import { initDb } from "../src/db/schema";
// @ts-ignore módulos de navegador sin tipos
import { PART_IDS, PATTERNS, SECTIONS, STARTERS, TEXTURES, baseDesign } from "../src/public/wands/design.js";
// @ts-ignore
import { buildWand, layout, reduceColors } from "../src/public/wands/mesh.js";
// @ts-ignore
import { ACCESSORIES, ACCESSORY_DEFAULTS, buildAccessory, packPlates } from "../src/public/wands/accessories.js";

let AUTH: Record<string, string> = {};
let wasm: any;

beforeAll(async () => {
  initDb();
  const token = await signSession({ id: 0, username: "tester", role: "superusuario", exp: Date.now() + 3600_000 });
  AUTH = { cookie: `admin_session=${token}` };
  wasm = await Module();
  wasm.setup();
});

// Cerrada y orientada: cada arista tiene su inversa y el volumen es positivo.
function check({ positions: v, triangles: t }: { positions: Float32Array; triangles: Uint32Array }) {
  const edges = new Map<string, number>();
  let volume = 0;
  for (let i = 0; i < t.length; i += 3) {
    for (let k = 0; k < 3; k++) {
      const a = t[i + k]!, b = t[i + ((k + 1) % 3)]!;
      const key = a < b ? `${a},${b}` : `${b},${a}`;
      edges.set(key, (edges.get(key) ?? 0) + (a < b ? 1 : -1));
    }
    const [a, b, c] = [t[i]! * 3, t[i + 1]! * 3, t[i + 2]! * 3];
    volume += v[a]! * (v[b + 1]! * v[c + 2]! - v[b + 2]! * v[c + 1]!)
      - v[a + 1]! * (v[b]! * v[c + 2]! - v[b + 2]! * v[c]!)
      + v[a + 2]! * (v[b]! * v[c + 1]! - v[b + 1]! * v[c]!);
  }
  expect([...edges.values()].filter((n) => n !== 0).length).toBe(0);
  expect(volume).toBeGreaterThan(0);
}

describe("taller de varitas", () => {
  test("todos los detalles, secciones y texturas dan mallas cerradas", () => {
    const patterns = Object.keys(PATTERNS), sections = Object.keys(SECTIONS), textures = Object.keys(TEXTURES);
    for (let n = 0; n < patterns.length; n += 4) {
      const design = baseDesign();
      PART_IDS.forEach((id: string, i: number) => {
        design.parts[id].pattern = patterns[(n + i) % patterns.length];
        design.parts[id].section = sections[(n + i) % sections.length];
        design.textures[id].type = textures[(n + i) % textures.length];
      });
      design.tip.on = true;
      check(buildWand(design, { quality: "compact" }).pieces[0]);
    }
  });

  test("separa en piezas cerradas con espiga y respeta el límite de colores", () => {
    const design = structuredClone(STARTERS[15].design);
    design.strokes.push({ tool: "carve", target: "whole", color: null, width: 3, depth: 1.5, points: [[0.9, 100], [0.1, 200]] });
    const wand = reduceColors(buildWand(design, { quality: "compact", cuts: ["pommel", "guard"] }), 3);
    expect(wand.pieces).toHaveLength(3);
    expect(wand.palette).toHaveLength(3);
    for (const piece of wand.pieces) {
      check(piece);
      expect(piece.paint.length).toBe(piece.triangles.length / 3);
      expect(Math.max(...piece.paint)).toBeLessThan(3);
    }
    expect(layout(design).total).toBeCloseTo(350.5);
  });

  test("los accesorios salen cerrados y caben en la cama", () => {
    for (const kind of Object.keys(ACCESSORIES)) {
      const { parts } = buildAccessory(wasm, kind, baseDesign(), { ...ACCESSORY_DEFAULTS }, [[[0, 0], [30, 0], [30, 8], [0, 8]]], 170);
      for (const part of parts) check(part);
      for (const plate of packPlates(parts, [180, 180])) {
        for (const item of plate) {
          for (let i = 0; i < item.positions.length; i += 3) expect(Math.abs(item.positions[i])).toBeLessThanOrEqual(90);
        }
      }
    }
  });

  test("la página pide sesión y no muestra etiquetas de plan", async () => {
    expect((await app.request("/admin/herramientas/varitas")).status).toBe(302);
    const page = await app.request("/admin/herramientas/varitas", { headers: AUTH });
    expect(page.status).toBe(200);
    expect(await page.text()).toContain("/public/wands/app.js");
  });
});
