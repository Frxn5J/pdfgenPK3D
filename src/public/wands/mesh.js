// Genera la varita como sólido de revolución deformado: cada renglón es un anillo de
// vértices, así la malla queda cerrada sin operaciones booleanas. Cada triángulo lleva
// el número de color de una paleta. No toca el DOM: también corre en los tests.
import { LIMITS, PART_IDS, PRESETS } from "./design.js";

export const QUALITY = { compact: { segments: 120, step: 0.8 }, balanced: { segments: 180, step: 0.5 }, fine: { segments: 260, step: 0.35 } };
const TAU = Math.PI * 2;
const GOLD = "#E4BD68";
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
const frac = (v) => v - Math.floor(v);

export const shade = (hex, k = 0.62) =>
  "#" + [1, 3, 5].map((i) => Math.round(parseInt(hex.slice(i, i + 2), 16) * k).toString(16).padStart(2, "0")).join("").toUpperCase();

// ── Medidas y perfil ───────────────────────────────────────────────────────

export function layout(design) {
  const { pommel, handle, guard } = design.lengths;
  const shaft = Math.max(LIMITS.shaftMin, design.total - pommel - handle - guard);
  const lengths = { pommel, handle, guard, shaft };
  let z = 0;
  const ranges = {};
  for (const id of PART_IDS) {
    ranges[id] = [z, z + lengths[id]];
    z += lengths[id];
  }
  return { lengths, ranges, total: z };
}

export const nodesOf = (design, id) => design.parts[id].nodes ?? PRESETS[id][design.parts[id].preset].nodes;

// Interpola el perfil: curva suave, salvo en los nodos marcados como esquina.
export function radiusAt(nodes, t) {
  let i = 0;
  while (i < nodes.length - 2 && t > nodes[i + 1][0]) i++;
  const [t0, r0, c0] = nodes[i], [t1, r1, c1] = nodes[i + 1];
  const u = clamp((t - t0) / (t1 - t0 || 1), 0, 1);
  const slope = (a, b) => (nodes[b][1] - nodes[a][1]) / (nodes[b][0] - nodes[a][0] || 1);
  const straight = slope(i, i + 1);
  const m0 = c0 || i === 0 ? straight : slope(i - 1, i + 1);
  const m1 = c1 || i + 2 >= nodes.length ? straight : slope(i, i + 2);
  const h = t1 - t0, u2 = u * u, u3 = u2 * u;
  const r = (2 * u3 - 3 * u2 + 1) * r0 + (u3 - 2 * u2 + u) * h * m0 + (-2 * u3 + 3 * u2) * r1 + (u3 - u2) * h * m1;
  return clamp(r, ...LIMITS.radius);
}

// Multiplicador del radio según el ángulo (en vueltas, 0 a 1).
export function sectionFactor(section, turn, custom) {
  const a = turn * TAU;
  if (section === "square") return 0.95 * (Math.cos(a) ** 4 + Math.sin(a) ** 4) ** -0.25;
  if (section === "oval") return 1 / Math.hypot(Math.cos(a) / 1.18, Math.sin(a) / 0.82);
  if (section === "diamond") return 1.15 * (Math.abs(Math.cos(a)) ** 1.3 + Math.abs(Math.sin(a)) ** 1.3) ** (-1 / 1.3);
  if (section === "lobes") return 1 + 0.16 * Math.cos(3 * a);
  if (section === "points") return 0.82 + 0.36 * Math.abs(Math.cos(2 * a)) ** 3;
  if (section === "flutes") return 1 + 0.12 * Math.cos(6 * a);
  if (section === "custom") {
    const n = custom.length, x = frac(turn) * n, i = Math.floor(x), u = x - i;
    const [p0, p1, p2, p3] = [-1, 0, 1, 2].map((k) => custom[(i + k + n) % n]);
    return 0.5 * (2 * p1 + (p2 - p0) * u + (2 * p0 - 5 * p1 + 4 * p2 - p3) * u * u + (3 * p1 - p0 - 3 * p2 + p3) * u * u * u);
  }
  return 1;
}

// ── Ruido y texturas ───────────────────────────────────────────────────────

const hash = (x, y, z) => frac(Math.sin(x * 127.1 + y * 311.7 + z * 74.7) * 43758.5453);
const smooth = (t) => t * t * (3 - 2 * t);
function noise(x, y, z) {
  const i = Math.floor(x), j = Math.floor(y), k = Math.floor(z);
  const u = smooth(x - i), v = smooth(y - j), w = smooth(z - k);
  const mix = (a, b, t) => a + (b - a) * t;
  const plane = (kk) => mix(mix(hash(i, j, kk), hash(i + 1, j, kk), u), mix(hash(i, j + 1, kk), hash(i + 1, j + 1, kk), u), v);
  return mix(plane(k), plane(k + 1), w);
}

// Devuelve [relieve en mm, ¿zona oscura?]. El ruido se muestrea sobre el cilindro,
// así la textura no tiene costura.
function texture(tex, turn, z) {
  if (tex.type === "smooth") return [0, false];
  const s = tex.scale, R = 9;
  const x = Math.cos(turn * TAU) * R + tex.seed * 13, y = Math.sin(turn * TAU) * R;
  const at = (fx, fz) => noise(x * fx * s, y * fx * s, z * fz * s);
  let g;
  if (tex.type === "wood") g = 0.5 + 0.5 * Math.sin((at(0.22, 0.025) * 6 + at(0.5, 0.04)) * TAU);
  else if (tex.type === "bark") g = Math.abs(at(0.55, 0.09) * 2 - 1) ** 0.6;
  else if (tex.type === "stone") g = at(0.4, 0.4) * 0.65 + at(1, 1) * 0.35;
  else if (tex.type === "marble") g = Math.min(1, Math.abs(Math.sin(z * 0.12 * s + at(0.25, 0.07) * 9)) * 3);
  else if (tex.type === "brushed") g = at(1.4, 0.02);
  else g = Math.min(1, at(0.9, 0.9) * 1.5);
  let h = tex.raise * 1.6 * (g - 0.5) + tex.fine * 0.22 * (at(1.3, 1.3) - 0.5);
  const crack = tex.cracks > 0 && Math.abs(at(0.3, 0.07) - 0.5) < tex.cracks * 0.12;
  if (crack) h -= 0.55;
  return [h, crack || (tex.contrast > 0 && g < tex.contrast * 0.38)];
}

// ── Detalles ───────────────────────────────────────────────────────────────
// Cada uno recibe { u: vuelta 0-1, t: 0-1 en la pieza, C: perímetro mm, L: largo mm, R }
// y devuelve [relieve en mm (negativo talla), color o null para el de la pieza].

const around = (a) => Math.abs(frac(a + 0.5) - 0.5); // distancia circular en vueltas
const ridge = (d, width, height, color = null) => (d < width ? [height * Math.sqrt(1 - (d / width) ** 2), color] : [0, null]);
const best = (list) => list.reduce((a, b) => (Math.abs(b[0]) > Math.abs(a[0]) ? b : a), [0, null]);
// Distancia en mm a la hélice u = phase + turns·t (repetida `count` veces).
const helix = ({ u, t, C, L }, turns, phase, count = 1) => {
  const d = around((u - phase - turns * t) * count) / count;
  return (d * C) / Math.hypot(1, (turns * C) / L);
};
// Elipse en la superficie desplegada: u en vueltas, z en mm, ejes en mm.
const blob = ({ u, t, C, L }, cu, ct, rx, rz, angle = 0) => {
  const x = (((u - cu + 1.5) % 1) - 0.5) * C, y = (t - ct) * L, c = Math.cos(angle), s = Math.sin(angle);
  return Math.hypot((x * c + y * s) / rx, (y * c - x * s) / rz);
};
const dome = (d, height, color) => (d < 1 ? [height * (0.45 + 0.55 * Math.sqrt(1 - d * d)), color] : [0, null]);
// Las capas posteriores tapan a las anteriores cuando sobresalen más.
const sculpt = (...layers) => layers.reduce((a, b) => (b[0] > 0 && b[0] >= a[0] ? b : a), [0, null]);

const faceted = (u, R, n, offset = 0) => {
  const a = (frac((u + offset) * n) - 0.5) * (TAU / n);
  return R * (Math.cos(Math.PI / n) / Math.cos(a) - 1) * 1.3;
};
const star = (c, turns, size) => {
  const x = around(c.u * turns) / turns * c.C, y = Math.abs(c.t - 0.5) * c.L;
  return Math.sqrt(x / size) + Math.sqrt(y / size);
};

const DETAILS = {
  none: () => [0, null],
  roots: (c) => best([0, 1, 2].map((i) => {
    const wobble = 0.09 * Math.sin(c.t * TAU * (1.5 + i * 0.4) + i * 2);
    const branch = c.t > 0.45 ? (c.t - 0.45) * 0.35 : 0;
    const d = Math.min(around(c.u - i / 3 - wobble), around(c.u - i / 3 - wobble - branch)) * c.C;
    return ridge(d, 1.3 - c.t * 0.5, -0.9);
  })),
  sunburst: (c) => best([0, 0.12, 0.24].map((k) => {
    const d = Math.abs(Math.abs(c.t - 0.5) - k - around(c.u * 4) * 0.55) * c.L;
    return ridge(d, 0.9, 0.7, GOLD);
  })),
  tracery: (c) => best([-1, 1].map((sign) => ridge(around((c.u - sign * 0.17 * Math.sin(c.t * TAU)) * 3) * c.C / 3, 0.9, 0.7, GOLD))),
  vine: (c) => {
    const stems = best([-1, 1].map((sign) => ridge(around(c.u - sign * 0.2 * Math.sin(c.t * TAU * 2) - c.t) * c.C, 1.2, 0.9, GOLD)));
    const leaves = [0.18, 0.4, 0.62, 0.84].map((t, i) => dome(blob(c, frac(t + (i % 2 ? 0.22 : -0.22)), t, 1.6, 3.4, i % 2 ? 0.7 : -0.7), 0.8, GOLD));
    return sculpt(stems, ...leaves);
  },
  turned: (c) => best([0.22, 0.52, 0.7].map((t) => ridge(Math.abs(c.t - t) * c.L, 0.9, 0.8, GOLD))),
  knurl: (c) => {
    if (c.t < 0.08 || c.t > 0.92) return [0, null];
    const n = Math.round(c.C / 3), z = (c.t * c.L) / 3;
    const d = Math.min(Math.abs(frac(c.u * n + z) - 0.5), Math.abs(frac(c.u * n - z) - 0.5));
    return [d < 0.18 ? -0.7 : 0, null];
  },
  serpent: (c) => {
    const green = "#8FC9A8";
    const body = c.t > 0.05 && c.t < 0.82 ? ridge(helix(c, 1.6, 0.1), 3.1 * (0.45 + c.t * 0.7), 2.6, green) : [0, null];
    const scales = body[0] > 0 && frac((c.u + c.t * 3) * 14) < 0.18 ? [body[0] - 0.35, "#1D7C6A"] : body;
    const hu = frac(0.1 + 1.6 * 0.83);
    return sculpt(scales, dome(blob(c, hu, 0.83, 3.8, 5.5, -0.5), 3.2, green), dome(blob(c, hu - 0.06, 0.85, 0.9, 0.9), 3.8, "#000000"), dome(blob(c, hu + 0.06, 0.85, 0.9, 0.9), 3.8, "#000000"));
  },
  koi: (c) => {
    const white = "#FFFFFF", red = "#C12E1F";
    return sculpt(
      dome(blob(c, 0.25, 0.5, c.C * 0.2, c.L * 0.3, 0.15), 2.2, white),
      dome(blob(c, 0.25, 0.14, 2.2, 9, 0.6), 1.3, red), dome(blob(c, 0.25, 0.14, 2.2, 9, -0.6), 1.3, red),
      dome(blob(c, 0.42, 0.55, 2, 6.5, -0.9), 1.3, red), dome(blob(c, 0.08, 0.55, 2, 6.5, 0.9), 1.3, red),
      dome(blob(c, 0.22, 0.66, 3, 6), 2.7, red), dome(blob(c, 0.3, 0.42, 2.6, 5), 2.6, "#FF6A13"), dome(blob(c, 0.23, 0.31, 1.8, 3), 2.4, red),
      dome(blob(c, 0.19, 0.76, 0.9, 0.9), 2.9, "#000000"), dome(blob(c, 0.31, 0.76, 0.9, 0.9), 2.9, "#000000"),
      // La misma pareja del otro lado.
      dome(blob(c, 0.75, 0.48, c.C * 0.14, c.L * 0.2, -0.2), 1.6, white), dome(blob(c, 0.75, 0.55, 2.4, 4), 2, red),
    );
  },
  fox: (c) => {
    const orange = "#FF9016", white = "#FFFFFF", dark = "#000000";
    return sculpt(
      dome(blob(c, 0.55, 0.3, 4.5, c.L * 0.24, 0.45), 2.2, orange), dome(blob(c, 0.66, 0.1, 3.4, 7, 0.6), 2.5, white),
      dome(blob(c, 0.25, 0.68, c.C * 0.15, c.L * 0.14), 2.8, orange), dome(blob(c, 0.25, 0.6, 3.5, 6), 3.3, white),
      dome(blob(c, 0.16, 0.83, 2.2, 7, 0.45), 3, orange), dome(blob(c, 0.34, 0.83, 2.2, 7, -0.45), 3, orange),
      dome(blob(c, 0.19, 0.7, 1.2, 0.9, 0.4), 3.4, dark), dome(blob(c, 0.31, 0.7, 1.2, 0.9, -0.4), 3.4, dark),
      dome(blob(c, 0.25, 0.55, 1.2, 1.2), 3.8, dark),
    );
  },
  owl: (c) => {
    const white = "#FFFFFF", dark = "#000000", gold = "#FEC600";
    const body = dome(blob(c, 0.25, 0.45, c.C * 0.26, c.L * 0.34), 2, white);
    const feathers = body[0] > 0 && c.t < 0.55 && Math.abs(frac(c.t * 16 + around(c.u * 12)) - 0.5) < 0.1 ? [body[0] - 0.45, "#A6A9AA"] : body;
    return sculpt(
      feathers,
      dome(blob(c, 0.1, 0.42, 3, c.L * 0.22, -0.15), 2.6, "#D1D3D5"), dome(blob(c, 0.4, 0.42, 3, c.L * 0.22, 0.15), 2.6, "#D1D3D5"),
      dome(blob(c, 0.25, 0.73, c.C * 0.22, c.L * 0.13), 2.8, white),
      dome(blob(c, 0.15, 0.75, 2.6, 2.6), 3.2, gold), dome(blob(c, 0.35, 0.75, 2.6, 2.6), 3.2, gold),
      dome(blob(c, 0.15, 0.75, 1.1, 1.1), 3.7, dark), dome(blob(c, 0.35, 0.75, 1.1, 1.1), 3.7, dark),
      dome(blob(c, 0.25, 0.69, 1.1, 2.6), 3.8, gold),
    );
  },
  twist: (c) => ridge(helix(c, 1.1, 0, 3), c.C * 0.11, -1.8),
  braid: (c) => best([-1, 1].flatMap((sign) => [0, 1 / 3, 2 / 3].map((phase) => ridge(around(c.u - phase - sign * c.t * 1.2) * c.C, 1.5, 0.9)))),
  faceted: (c) => [faceted(c.u, c.R, 6), null],
  crystal: (c) => [faceted(c.u, c.R, 7, Math.abs(frac(c.t * 3) - 0.5) * 0.14), null],
  spiral: (c) => ridge(helix(c, c.L / 38, 0, 2), 1.3, 0.9, "#D6CCA3"),
  filigree: (c) => best([-1, 1].map((sign) => ridge(helix(c, (sign * c.L) / 55, 0, 2), 0.75, 0.6, GOLD))),
  ribbon: (c) => (helix(c, c.L / 70, 0.1) < 2.4 ? [0.7, GOLD] : [0, null]),
  grooves: (c) => ridge(helix(c, c.L / 45, 0, 4), 1.1, -0.8),
  leaf: (c) => {
    const green = "#3F8E43";
    const stem = ridge(around(c.u - 0.16 * Math.sin((c.t * c.L) / 9) - c.t * 0.6) * c.C, 0.9, 0.8, green);
    const count = Math.max(2, Math.round(c.L / 17)), i = Math.round(c.t * count - 0.5), t = (i + 0.5) / count;
    const u = frac(t * 0.6 + 0.16 * Math.sin((t * c.L) / 9) + (i % 2 ? 0.16 : -0.16));
    return sculpt(stem, dome(blob(c, u, t, 2, 4.2, i % 2 ? 0.8 : -0.8), 1, green));
  },
  tide: (c) => best([0, 1, 2].map((i) => {
    const wave = Math.sin(c.u * TAU * 2 + i * 1.7) * 0.05;
    return ridge(Math.abs(frac(c.t * 2.5 - wave - i / 3) - 0.5) * (c.L / 2.5), 1.1, 0.7, i === 1 ? GOLD : null);
  })),
  fluted: (c) => (c.t < 0.08 || c.t > 0.92 ? [0, null] : ridge(around(c.u * 10) * c.C / 10, c.C / 28, -0.8)),
  bands: (c) => best([0.2, 0.5, 0.8].map((t) => (Math.abs(c.t - t) * c.L < 1.1 ? [0.8, GOLD] : [0, null]))),
  starguard: (c) => {
    const d = star(c, 4, c.L * 1.6);
    return d < 1 ? [5 * (1 - d), GOLD] : [0, null];
  },
  starinlay: (c) => (star(c, 4, c.L * 1.1) < 1 ? [0.6, GOLD] : [0, null]),
  orb: (c) => {
    const d = blob({ ...c, u: frac(c.u * 2) / 2 + 0.25 }, 0.5, 0.5, c.L * 0.36, c.L * 0.36);
    if (d < 0.65) return [1.6 * Math.sqrt(1 - (d / 0.65) ** 2) + 0.4, "#000000"];
    return d < 1.1 ? [1.2, GOLD] : [0, null];
  },
};

// Las figuras se esculpen en la vuelta 0.25; se giran para que miren al frente de la vista.
const FIGURES = new Set(["serpent", "koi", "fox", "owl"]);
export const detailAt = (name, context) =>
  (DETAILS[name] ?? DETAILS.none)(FIGURES.has(name) ? { ...context, u: frac(context.u - 0.5) } : context);

// ── Dibujo a mano ──────────────────────────────────────────────────────────

// Índice de tramos por altura para no revisar todos en cada vértice.
function strokeIndex(design) {
  const buckets = new Map();
  design.strokes.forEach((stroke, order) => {
    if (stroke.hidden) return;
    const reach = stroke.width * (stroke.tool === "knot" ? 1.5 : 0.5) + 0.2;
    const points = stroke.points.length > 1 ? stroke.points : [stroke.points[0], stroke.points[0]];
    for (let i = 0; i + 1 < points.length; i++) {
      const a = points[i], b = points[i + 1];
      for (let k = Math.floor((Math.min(a[1], b[1]) - reach) / 3); k <= Math.floor((Math.max(a[1], b[1]) + reach) / 3); k++) {
        if (!buckets.has(k)) buckets.set(k, []);
        buckets.get(k).push({ a, b, stroke, order });
      }
    }
  });
  return buckets;
}

function strokeAt(buckets, id, u, z, R) {
  let height = 0, color = null, top = -1;
  for (const { a, b, stroke, order } of buckets.get(Math.floor(z / 3)) ?? []) {
    if (stroke.target !== "whole" && stroke.target !== id) continue;
    const C = TAU * R;
    const wrap = (v) => (v - Math.round(v)) * C;
    const px = wrap(u - a[0]), py = z - a[1], bx = wrap(b[0] - a[0]), by = b[1] - a[1];
    const t = clamp((px * bx + py * by) / (bx * bx + by * by || 1), 0, 1);
    const d = Math.hypot(px - bx * t, py - by * t);
    const radius = stroke.width * (stroke.tool === "knot" ? 1.5 : 0.5);
    if (d > radius) continue;
    const curve = Math.sqrt(1 - (d / radius) ** 2);
    if (stroke.tool === "carve") height = Math.min(height, -stroke.depth * curve);
    else if (stroke.tool === "add" || stroke.tool === "knot") height = Math.max(height, stroke.depth * curve);
    if (order > top && stroke.color) { top = order; color = stroke.color; }
  }
  return [height, color];
}

// ── Superficie ─────────────────────────────────────────────────────────────

export function surface(design) {
  const plan = layout(design);
  const buckets = strokeIndex(design);
  const partAt = (z) => PART_IDS.find((id) => z < plan.ranges[id][1]) ?? "shaft";

  // Radio y color en la vuelta `u` y la altura `z`. `id` fija la pieza en las juntas.
  function at(u, z, id = partAt(z)) {
    const part = design.parts[id];
    const [z0, z1] = plan.ranges[id];
    const L = z1 - z0, t = clamp((z - z0) / L, 0, 1);
    let R = radiusAt(nodesOf(design, id), t);
    const turn = u + part.rotation / 360 + (part.section === "circle" ? 0 : part.turns * t);
    let r = R * (1 + (sectionFactor(part.section, turn, part.custom) - 1) * part.detail);
    let color = part.color;

    const tex = design.textures[id];
    const [bump, dark] = texture(tex, u, z);
    r += bump;
    if (dark) color = shade(part.color, 1 - 0.55 * Math.max(0.4, tex.contrast));

    if (part.carving && part.pattern !== "none") {
      const fade = id === "shaft" ? clamp((part.reach - t) * 12, 0, 1) : 1;
      const [h, own] = detailAt(part.pattern, { u, t, C: TAU * R, L, R });
      const applied = h * part.amount * fade;
      r += applied;
      if (own && applied > 0.05) color = own;
      else if (part.darken && applied < -0.3) color = shade(part.color);
    }

    const [extra, painted] = strokeAt(buckets, id, u, z, R);
    r += extra;
    if (painted) color = painted;

    if (design.tip.on && z > plan.total - design.tip.length) color = design.tip.color;
    return [Math.max(1.1, r), color];
  }
  return { plan, at, partAt };
}

// ── Malla ──────────────────────────────────────────────────────────────────

const PEG = 8, CLEARANCE = 0.18;

// `cuts` son los nombres de las piezas después de las cuales se separa la varita.
// Devuelve { palette, pieces: [{ name, positions, triangles, paint, z0, z1 }] }.
export function buildWand(design, { quality = "balanced", cuts = [] } = {}) {
  const { segments: N, step } = QUALITY[quality];
  const { plan, at, partAt } = surface(design);
  const palette = [];
  const slot = (hex) => {
    const key = hex.toUpperCase();
    const i = palette.indexOf(key);
    return i < 0 ? palette.push(key) - 1 : i;
  };
  // Alturas de corte: uniones elegidas.
  const limits = [0, ...PART_IDS.slice(0, 3).filter((id) => cuts.includes(id)).map((id) => plan.ranges[id][1]), plan.total];

  const pieces = [];
  for (let n = 0; n + 1 < limits.length; n++) {
    const z0 = limits[n], z1 = limits[n + 1];
    const positions = [], triangles = [], paint = [];
    const vertex = (x, y, z) => positions.push(x, y, z - z0) / 3 - 1;
    const tri = (a, b, c, color) => { triangles.push(a, b, c); paint.push(color); };
    const band = (lower, upper, color) => {
      for (let i = 0; i < N; i++) {
        const j = (i + 1) % N, c = typeof color === "function" ? color(i) : color;
        tri(lower[i], lower[j], upper[j], c);
        tri(lower[i], upper[j], upper[i], c);
      }
    };
    const fan = (ring, z, color, up) => {
      const center = vertex(0, 0, z);
      for (let i = 0; i < N; i++) {
        const j = (i + 1) % N;
        up ? tri(ring[i], ring[j], center, color) : tri(ring[j], ring[i], center, color);
      }
    };
    const circle = (r, z) => Array.from({ length: N }, (_, i) => vertex(r * Math.cos((i / N) * TAU), r * Math.sin((i / N) * TAU), z));

    // Renglones: uno cada `step` mm, más dos pegados a cada junta para que quede nítida.
    const heights = new Set([z0, z1]);
    for (let z = z0 + step; z < z1 - step / 3; z += step) heights.add(z);
    for (const [, end] of Object.values(plan.ranges)) {
      for (const z of [end - 0.04, end + 0.04]) if (z > z0 && z < z1) heights.add(z);
    }
    const rows = [...heights].sort((a, b) => a - b).map((z) => {
      const probe = clamp(z, z0 + 0.001, z1 - 0.001);
      const id = partAt(probe);
      const colors = [];
      const ring = Array.from({ length: N }, (_, i) => {
        const [r, color] = at(i / N, probe, id);
        const a = (i / N) * TAU;
        colors.push(slot(color));
        return vertex(r * Math.cos(a), r * Math.sin(a), z);
      });
      return { z, probe, id, ring, colors };
    });
    // Los renglones de los extremos van de un solo color: ahí se cosen las tapas.
    for (const row of [rows[0], rows[rows.length - 1]]) row.colors.fill(row.colors[0]);

    // Donde un triángulo toca dos colores se corta justo por el borde, para que las
    // líneas salgan lisas y no en escalera. El punto de corte lo comparten los vecinos.
    const cutsCache = new Map();
    const border = (p, q) => {
      const [a, b] = p.v < q.v ? [p, q] : [q, p];
      const key = `${a.v},${b.v}`;
      let found = cutsCache.get(key);
      if (found !== undefined) return found;
      let du = b.u - a.u;
      du -= Math.round(du);
      let lo = 0, hi = 1;
      for (let i = 0; i < 4; i++) {
        const mid = (lo + hi) / 2;
        if (slot(at(a.u + du * mid, a.z + (b.z - a.z) * mid)[1]) === a.c) lo = mid;
        else hi = mid;
      }
      const t = clamp((lo + hi) / 2, 0.08, 0.92);
      const mix = (k) => positions[a.v * 3 + k] * (1 - t) + positions[b.v * 3 + k] * t;
      found = positions.push(mix(0), mix(1), mix(2)) / 3 - 1;
      cutsCache.set(key, found);
      return found;
    };
    const split = (a, b, c) => {
      if (a.c === b.c && b.c === c.c) return tri(a.v, b.v, c.v, a.c);
      if (a.c !== b.c && b.c !== c.c && a.c !== c.c) {
        const ab = border(a, b), bc = border(b, c), ca = border(c, a);
        const center = positions.push(...[0, 1, 2].map((k) => (positions[ab * 3 + k] + positions[bc * 3 + k] + positions[ca * 3 + k]) / 3)) / 3 - 1;
        tri(a.v, ab, center, a.c); tri(a.v, center, ca, a.c);
        tri(b.v, bc, center, b.c); tri(b.v, center, ab, b.c);
        tri(c.v, ca, center, c.c); tri(c.v, center, bc, c.c);
        return;
      }
      // Se rota para que el vértice de color distinto quede al final.
      if (b.c === c.c) return split(b, c, a);
      if (a.c === c.c) return split(c, a, b);
      const p = border(a, c), q = border(b, c);
      tri(a.v, b.v, q, a.c);
      tri(a.v, q, p, a.c);
      tri(p, q, c.v, c.c);
    };
    for (let k = 0; k + 1 < rows.length; k++) {
      const lower = rows[k], upper = rows[k + 1];
      const corner = (row, i, u) => ({ v: row.ring[i], c: row.colors[i], u, z: row.probe });
      for (let i = 0; i < N; i++) {
        const j = (i + 1) % N;
        const a = corner(lower, i, i / N), b = corner(lower, j, j / N), c = corner(upper, j, j / N), d = corner(upper, i, i / N);
        split(a, b, c);
        split(a, c, d);
      }
    }

    const bottom = rows[0], top = rows[rows.length - 1];
    const colorOf = (row, z) => slot(at(0, clamp(z, z0 + 0.001, z1 - 0.001), row.id)[1]);
    const joint = (z) => {
      let r = 20;
      for (const probe of [z - 0.05, z + 0.05]) for (let i = 0; i < 24; i++) r = Math.min(r, at(i / 24, probe)[0]);
      return Math.max(1.2, r * 0.55);
    };
    const color0 = colorOf(bottom, z0), color1 = colorOf(top, z1);
    if (n > 0) {
      // Caja para recibir la espiga de la pieza de abajo.
      const r = joint(z0), mouth = circle(r, z0), roof = circle(r, z0 + PEG + 0.4);
      band(mouth, bottom.ring, color0);
      band(roof, mouth, color0);
      fan(roof, z0 + PEG + 0.4, color0, false);
    } else fan(bottom.ring, z0, color0, false);
    if (n + 2 < limits.length) {
      const r = joint(z1) - CLEARANCE, base = circle(r, z1), end = circle(r, z1 + PEG);
      band(top.ring, base, color1);
      band(base, end, color1);
      fan(end, z1 + PEG, color1, true);
    } else {
      // Punta redondeada.
      const [r] = at(0, z1 - 0.001);
      let last = top.ring;
      for (const k of [0.4, 0.75]) {
        const ring = circle(r * Math.cos((k * Math.PI) / 2), z1 + r * Math.sin((k * Math.PI) / 2));
        band(last, ring, color1);
        last = ring;
      }
      fan(last, z1 + r, color1, true);
    }
    const ids = PART_IDS.filter((id) => plan.ranges[id][0] >= z0 - 0.01 && plan.ranges[id][1] <= z1 + 0.01);
    pieces.push({
      ids, z0, z1,
      positions: Float32Array.from(positions), triangles: Uint32Array.from(triangles), paint: Uint16Array.from(paint),
    });
  }
  return { palette, pieces };
}

// ── Límite de colores ──────────────────────────────────────────────────────

const rgb = (hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
const distance = (a, b) => {
  const [p, q] = [rgb(a), rgb(b)];
  return (p[0] - q[0]) ** 2 * 3 + (p[1] - q[1]) ** 2 * 4 + (p[2] - q[2]) ** 2 * 2;
};

// Reduce la paleta a `limit` colores (conserva los que más se ven y más se distinguen)
// y aplica las fusiones hechas a mano ({ colorViejo: colorNuevo }).
export function reduceColors({ palette, pieces }, limit = Infinity, merges = {}) {
  const area = palette.map(() => 0);
  for (const piece of pieces) for (const c of piece.paint) area[c]++;
  const follow = (hex) => {
    let color = hex;
    for (let i = 0; i < 40 && merges[color] && merges[color] !== color; i++) color = merges[color];
    return color;
  };
  const weight = new Map();
  palette.forEach((hex, i) => area[i] && weight.set(follow(hex), (weight.get(follow(hex)) ?? 0) + area[i]));
  const all = [...weight.keys()].sort((a, b) => weight.get(b) - weight.get(a));
  const kept = all.slice(0, 1);
  while (kept.length < Math.min(limit, all.length)) {
    let choice = null, score = -1;
    for (const color of all) {
      if (kept.includes(color)) continue;
      const value = Math.sqrt(weight.get(color)) * Math.min(...kept.map((k) => distance(k, color)));
      if (value > score) { choice = color; score = value; }
    }
    kept.push(choice);
  }
  const target = palette.map((hex) => {
    const color = follow(hex);
    if (kept.includes(color)) return kept.indexOf(color);
    return kept.reduce((b, k, i) => (distance(k, color) < distance(kept[b], color) ? i : b), 0);
  });
  return { palette: kept, pieces: pieces.map((p) => ({ ...p, paint: p.paint.map((c) => target[c]) })) };
}
