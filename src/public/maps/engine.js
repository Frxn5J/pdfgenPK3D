// Geometría del mapa con Manifold (mallas cerradas). No toca el DOM: corre en el worker
// y en los tests. Unidades de salida: mm, con el mapa centrado en el origen.
import { LAYERS, ROAD_TYPES, signedArea } from "./geo.js";
import { inside } from "./osm.js";
import { EDGES, TEXTURES, tiled } from "./frame.js";

export const DEFAULTS = {
  widthMm: 200,
  terrain: { mode: "smooth", relief: 150, thickness: 100 },
  sizes: { landmarkSize: 100, landmarkHeight: 100, height: 100 },
  roads: { show: true, width: 100, height: 100, types: { main: true, local: true, service: true, path: true } },
  trees: { show: true, size: 100, style: "classic" },
  grass: { show: true },
  water: { show: true, height: 100 },
  edits: {},
  shapes: [],
  puzzle: { on: false, rows: 3, cols: 3 },
};

const BASE_MM = 3;
const GRID = 140;
const MAX_TREES = 2500;

export function createEngine(wasm) {
  const { Manifold, CrossSection, Mesh } = wasm;
  // Los objetos de WASM no los recoge el navegador: se liberan antes de cada armado.
  let garbage = [];
  const T = (object) => (garbage.push(object), object);
  const free = () => {
    for (const object of garbage) object.delete();
    garbage = [];
  };

  const cross = (polygons, rule = "NonZero") => T(new CrossSection(polygons, rule));
  const empty = () => cross([]);
  const unionCS = (list) => (list.length ? T(CrossSection.union(list)) : empty());
  const unionM = (list) => (list.length ? T(Manifold.union(list)) : null);
  const prism = (cs, z0, z1) => T(T(cs.extrude(z1 - z0)).translate([0, 0, z0]));
  const counter = (points) => (signedArea(points) < 0 ? [...points].reverse() : points);
  // Exterior antihorario y huecos horarios, para que la regla NonZero los respete.
  const polygon = (rings) => rings.map((r, i) => (i ? [...counter(r)].reverse() : counter(r)));

  // Engorda líneas: un rectángulo por tramo y un círculo en cada unión.
  function strokes(lines, width) {
    const shapes = [], half = width / 2, seen = new Set();
    const dot = Array.from({ length: 10 }, (_, i) => [half * Math.cos((i / 10) * Math.PI * 2), half * Math.sin((i / 10) * Math.PI * 2)]);
    for (const points of lines) {
      for (let i = 0; i < points.length; i++) {
        const [x, y] = points[i], key = `${x.toFixed(2)},${y.toFixed(2)}`;
        if (!seen.has(key)) { seen.add(key); shapes.push(dot.map(([dx, dy]) => [x + dx, y + dy])); }
        if (i + 1 >= points.length) continue;
        const [x2, y2] = points[i + 1], len = Math.hypot(x2 - x, y2 - y);
        if (len < 1e-4) continue;
        const nx = (-(y2 - y) / len) * half, ny = ((x2 - x) / len) * half;
        shapes.push([[x - nx, y - ny], [x2 - nx, y2 - ny], [x2 + nx, y2 + ny], [x + nx, y + ny]]);
      }
    }
    return cross(shapes);
  }

  // Sólido cuya cara de arriba es z(x, y) en una rejilla de n celdas por lado.
  function heightfield(x0, y0, x1, y1, nx, ny, z, bottom) {
    const verts = [], tris = [], W = nx + 1, count = W * (ny + 1);
    for (const level of [1, 0]) {
      for (let j = 0; j <= ny; j++) {
        for (let i = 0; i <= nx; i++) {
          const x = x0 + ((x1 - x0) * i) / nx, y = y0 + ((y1 - y0) * j) / ny;
          verts.push(x, y, level ? z(x, y) : bottom);
        }
      }
    }
    const at = (i, j) => j * W + i;
    for (let j = 0; j < ny; j++) {
      for (let i = 0; i < nx; i++) {
        const a = at(i, j), b = at(i + 1, j), c = at(i + 1, j + 1), d = at(i, j + 1);
        tris.push(a, b, c, a, c, d, a + count, c + count, b + count, a + count, d + count, c + count);
      }
    }
    // Paredes: recorre el borde en sentido antihorario.
    const edge = [];
    for (let i = 0; i < nx; i++) edge.push(at(i, 0));
    for (let j = 0; j < ny; j++) edge.push(at(nx, j));
    for (let i = nx; i > 0; i--) edge.push(at(i, ny));
    for (let j = ny; j > 0; j--) edge.push(at(0, j));
    edge.forEach((a, i) => {
      const b = edge[(i + 1) % edge.length];
      tris.push(a, a + count, b + count, a, b + count, b);
    });
    return T(new Manifold(new Mesh({ numProp: 3, vertProperties: new Float32Array(verts), triVerts: new Uint32Array(tris) })));
  }

  // Altura del terreno en mm, a partir de la rejilla de elevación en metros.
  function ground(elevation, s, k) {
    const base = (BASE_MM * s.terrain.thickness) / 100;
    if (s.terrain.mode === "flat" || !elevation) return { z: () => base, flat: true, base };
    const { n, size } = elevation;
    let data = Float32Array.from(elevation.data);
    for (let pass = 0; pass < 3; pass++) {
      const next = new Float32Array(data.length);
      for (let j = 0; j < n; j++) {
        for (let i = 0; i < n; i++) {
          let sum = 0, c = 0;
          for (let dj = -1; dj <= 1; dj++) {
            for (let di = -1; di <= 1; di++) {
              const x = i + di, y = j + dj;
              if (x >= 0 && y >= 0 && x < n && y < n) { sum += data[y * n + x]; c++; }
            }
          }
          next[j * n + i] = sum / c;
        }
      }
      data = next;
    }
    let min = Infinity;
    for (const v of data) min = Math.min(min, v);
    const factor = (k * s.terrain.relief) / 100, width = size * k;
    const z = (x, y) => {
      const u = Math.min(n - 1.001, Math.max(0, (x / width + 0.5) * (n - 1)));
      const v = Math.min(n - 1.001, Math.max(0, (y / width + 0.5) * (n - 1)));
      const i = Math.floor(u), j = Math.floor(v), a = u - i, b = v - j;
      const h = data[j * n + i] * (1 - a) * (1 - b) + data[j * n + i + 1] * a * (1 - b)
        + data[(j + 1) * n + i] * (1 - a) * b + data[(j + 1) * n + i + 1] * a * b;
      return base + (h - min) * factor;
    };
    return { z, flat: false, base };
  }

  // Árboles de 1 mm de alto, con la base en el origen.
  function treeModel(style) {
    const ball = (r, x, y, z, seg = 10, sz = 1) => T(T(T(Manifold.sphere(r, seg)).scale([1, 1, sz])).translate([x, y, z]));
    const trunk = (r, h) => T(Manifold.cylinder(h, r * 1.3, r, 8));
    if (style === "leafy") {
      return T(Manifold.union([
        trunk(0.1, 0.55), ball(0.24, 0, 0, 0.68), ball(0.18, 0.18, 0.05, 0.6), ball(0.17, -0.17, 0.08, 0.62),
        ball(0.16, 0, -0.17, 0.66), ball(0.15, 0.04, 0.05, 0.85),
      ]));
    }
    if (style === "grand") {
      const blob = (r, x, y, z) => {
        const points = [];
        for (let i = 0; i < 40; i++) {
          const phi = Math.acos(1 - (2 * (i + 0.5)) / 40), th = i * 2.39996, k = r * (0.8 + 0.35 * ((i * 37) % 11) / 11);
          points.push([x + k * Math.sin(phi) * Math.cos(th), y + k * Math.sin(phi) * Math.sin(th), z + k * Math.cos(phi)]);
        }
        return T(Manifold.hull(points));
      };
      return T(Manifold.union([trunk(0.12, 0.4), blob(0.34, 0, 0, 0.58), blob(0.22, 0.2, 0.1, 0.45), blob(0.22, -0.18, -0.12, 0.5), blob(0.2, 0, 0.05, 0.8)]));
    }
    return ball(0.26, 0, 0, 0.5, 12, 1.92);
  }

  function building(b, s, k, g, clip) {
    const edit = s.edits[b.id] ?? {};
    if (edit.removed) return null;
    const size = (b.landmark ? s.sizes.landmarkSize / 100 : 1) * ((edit.scale ?? 100) / 100);
    const outer = b.rings[0];
    const cx = outer.reduce((n, p) => n + p[0], 0) / outer.length, cy = outer.reduce((n, p) => n + p[1], 0) / outer.length;
    const [dx, dy] = [edit.dx ?? 0, edit.dy ?? 0];
    const rings = b.rings.map((r) => r.map(([x, y]) => [(cx + (x - cx) * size) * k + dx, (cy + (y - cy) * size) * k + dy]));
    let footprint = T(cross(polygon(rings)).intersect(clip));
    if (footprint.isEmpty() || footprint.area() < 0.15) return null;
    const heights = rings[0].map(([x, y]) => g.z(x, y));
    const low = Math.min(...heights), level = heights.reduce((a, v) => a + v, 0) / heights.length;
    const pct = ((b.landmark ? s.sizes.landmarkHeight : s.sizes.height) / 100) * ((edit.height ?? 100) / 100);
    const top = level + Math.max(0.8, b.h * k * pct);
    const bottom = b.minH > 0 ? level + Math.min(b.minH * k * pct, top - level - 0.4) : low - 0.4;
    const box = footprint.bounds();
    const spanX = box.max[0] - box.min[0], spanY = box.max[1] - box.min[1];
    // Techos con forma sólo en plantas casi convexas; en las demás queda plano.
    const roofH = b.roof ? Math.min(b.roofH * k * pct, (top - bottom) * 0.6) : 0;
    const convex = b.roof && rings.length === 1 && footprint.area() > 0.88 * T(footprint.hull()).area();
    if (roofH < 0.3 || !convex) return prism(footprint, bottom, top);
    const eave = top - roofH;
    const points = footprint.toPolygons()[0];
    const mx = (box.min[0] + box.max[0]) / 2, my = (box.min[1] + box.max[1]) / 2;
    const roof = points.map(([x, y]) => [x, y, eave]);
    if (b.roof === "dome" || b.roof === "onion") {
      for (const t of [0.35, 0.65, 0.88]) {
        const r = Math.cos((t * Math.PI) / 2);
        for (const [x, y] of points) roof.push([mx + (x - mx) * r, my + (y - my) * r, eave + roofH * Math.sin((t * Math.PI) / 2)]);
      }
      roof.push([mx, my, top]);
    } else if (b.roof === "pyramidal") roof.push([mx, my, top]);
    else {
      // Dos aguas: cumbrera a lo largo del lado mayor; a cuatro aguas, más corta.
      const half = (Math.max(spanX, spanY) / 2) * (b.roof === "hipped" ? 0.5 : 0.95);
      if (spanX >= spanY) roof.push([mx - half, my, top], [mx + half, my, top]);
      else roof.push([mx, my - half, top], [mx, my + half, top]);
    }
    return T(Manifold.union(prism(footprint, bottom, eave + 0.01), T(Manifold.hull(roof))));
  }

  // Figuras puestas a mano (corazón, estrella, pin o un SVG propio).
  function shapeSolid(shape, g) {
    const points = shape.polys.flat();
    if (!points.length) return null;
    let cs = cross(shape.polys, "NonZero");
    cs = T(T(T(cs.simplify(0.002)).scale(shape.size)).rotate(shape.rotation ?? 0));
    cs = T(cs.translate([shape.x, shape.y]));
    const z = g.z(shape.x, shape.y);
    return prism(cs, z - 0.6, z + shape.height);
  }

  function scatter(data, k, blocked, clip) {
    const rings = blocked.toPolygons().map((r) => {
      const xs = r.map((p) => p[0]), ys = r.map((p) => p[1]);
      return { r, x0: Math.min(...xs), x1: Math.max(...xs), y0: Math.min(...ys), y1: Math.max(...ys) };
    });
    const free = ([x, y]) => {
      let hits = 0;
      for (const o of rings) if (x >= o.x0 && x <= o.x1 && y >= o.y0 && y <= o.y1 && inside([x, y], o.r)) hits++;
      return hits % 2 === 0;
    };
    const outline = clip.toPolygons();
    const within = (p) => outline.some((r) => inside(p, r));
    const spots = data.trees.map(([x, y]) => [x * k, y * k]);
    const step = Math.max(2.4, 11 * k);
    const rand = (a, b) => Math.abs(Math.sin(a * 12.9898 + b * 78.233) * 43758.5453) % 1;
    for (const rings2 of data.wood) {
      const outer = rings2[0].map(([x, y]) => [x * k, y * k]);
      const holes = rings2.slice(1).map((r) => r.map(([x, y]) => [x * k, y * k]));
      const xs = outer.map((p) => p[0]), ys = outer.map((p) => p[1]);
      const bounds = clip.bounds();
      for (let x = Math.max(Math.min(...xs), bounds.min[0]); x < Math.min(Math.max(...xs), bounds.max[0]); x += step) {
        for (let y = Math.max(Math.min(...ys), bounds.min[1]); y < Math.min(Math.max(...ys), bounds.max[1]); y += step) {
          const p = [x + (rand(x, y) - 0.5) * step * 0.7, y + (rand(y, x) - 0.5) * step * 0.7];
          if (inside(p, outer) && !holes.some((h) => inside(p, h))) spots.push(p);
        }
      }
    }
    const kept = spots.filter((p) => within(p) && free(p));
    const skip = Math.max(1, kept.length / MAX_TREES);
    return Array.from({ length: Math.floor(kept.length / skip) }, (_, i) => kept[Math.floor(i * skip)]);
  }

  // Arma todas las capas. Devuelve { layers: { nombre: [{ id, solid, color? }] } }.
  function build(data, elevation, shape, sizeM, settings) {
    free();
    const s = settings, W = s.widthMm, k = W / sizeM;
    const g = ground(elevation, s, k);
    const half = W / 2 + 2;
    const clip = cross([shape.map(([x, y]) => [x * W, y * W])]);
    const toMm = (rings) => rings.map((r) => r.map(([x, y]) => [x * k, y * k]));
    const cells = g.flat ? 1 : GRID;
    const surface = (offset, bottom) => heightfield(-half, -half, half, half, cells, cells, (x, y) => g.z(x, y) + offset, bottom);
    // Banda que sigue al terreno, desde `below` por debajo hasta `above` por encima.
    const inlay = (cs, above, below) => {
      if (cs.isEmpty()) return null;
      const box = cs.bounds();
      if (!Number.isFinite(box.min[0])) return null;
      const band = T(surface(above, -1).subtract(surface(-below, -2)));
      const solid = T(band.intersect(prism(cs, -1, band.boundingBox().max[2] + 1)));
      return solid.isEmpty() ? null : solid;
    };

    let water = empty();
    if (s.water.show) {
      const areas = data.water.map((rings) => cross(polygon(toMm(rings))));
      const rivers = data.waterLines.map((l) => strokes(toMm([l.pts]), Math.max(0.6, l.width * k)));
      water = T(unionCS([...areas, ...rivers]).intersect(clip));
    }

    let roads = empty();
    if (s.roads.show) {
      const list = [];
      for (const [type, { width }] of Object.entries(ROAD_TYPES)) {
        if (!s.roads.types[type]) continue;
        const lines = data.roads.filter((r) => r.type === type).map((r) => r.pts);
        if (lines.length) list.push(strokes(toMm(lines), Math.max(0.5, (width * k * s.roads.width) / 100)));
      }
      roads = T(unionCS(list).intersect(clip));
    }

    const landmarks = [], small = [];
    for (const b of data.buildings) {
      const solid = building(b, s, k, g, clip);
      const color = s.edits[b.id]?.color;
      if (solid && !solid.isEmpty()) (b.landmark ? landmarks : small).push({ id: b.id, solid, color, name: b.name });
    }
    const footprints = unionCS(data.buildings.filter((b) => !s.edits[b.id]?.removed && !b.minH).map((b) => cross(polygon(toMm(b.rings)))));

    water = T(water.subtract(roads));
    const green = s.grass.show
      ? T(T(T(unionCS(data.green.map((rings) => cross(polygon(toMm(rings))))).intersect(clip)).subtract(roads)).subtract(water))
      : empty();
    const grass = T(green.subtract(footprints));

    const layers = {};
    const add = (name, solid, id = name) => { if (solid) layers[name] = [{ id, solid }]; };
    add("roads", inlay(roads, (0.6 * s.roads.height) / 100, 0.6));
    add("water", inlay(water, 0.1, (0.9 * s.water.height) / 100));
    add("grass", inlay(grass, 0.35, 0.6));

    let terrain = T(surface(0, 0).intersect(prism(clip, -1, surface(0, 0).boundingBox().max[2] + 1)));
    for (const name of ["roads", "water", "grass"]) if (layers[name]) terrain = T(terrain.subtract(layers[name][0].solid));
    layers.terrain = [{ id: "terrain", solid: terrain }];
    if (landmarks.length) layers.landmarks = landmarks;
    if (small.length) layers.buildings = small;

    if (s.trees.show) {
      const model = treeModel(s.trees.style), size = (6 * s.trees.size) / 100;
      const scaled = T(model.scale(size));
      const spots = scatter(data, k, unionCS([roads, water, footprints]), clip);
      if (spots.length) layers.trees = spots.map(([x, y], i) => ({ id: `tree${i}`, solid: T(scaled.translate([x, y, g.z(x, y) - 0.3])) }));
    }

    const shapes = s.shapes.map((sh, i) => ({ id: `shape${i}`, solid: shapeSolid(sh, g), color: sh.color })).filter((o) => o.solid);
    if (shapes.length) layers.shapes = shapes;
    return { layers };
  }

  // ── Marco ────────────────────────────────────────────────────────────────

  function frame(shape, settings, frameSettings, extra = {}) {
    const f = frameSettings, W = settings.widthMm;
    const map = cross([shape.map(([x, y]) => [x * W, y * W])]);
    const inner = T(map.offset(f.clearance, "Miter", 4));
    let outer = T(inner.offset(f.width, "Miter", 4));
    if (f.soft) outer = T(T(outer.offset(-f.width * 0.6, "Miter", 4)).offset(f.width * 0.6, "Round", 2, 48));
    const ring = T(outer.subtract(inner));
    const T0 = f.thickness;
    const relief = Math.min(4, T0 * 0.4), depth = 1;
    const tex = f.texture === "svg" && extra.pattern ? tiled(extra.pattern) : TEXTURES[f.texture]?.f;
    const profile = EDGES[f.edge] ?? EDGES.flat;
    let body;
    if (f.edge === "flat" && !tex) body = prism(ring, 0, T0);
    else {
      const edges = [];
      for (const poly of inner.toPolygons()) poly.forEach((a, i) => edges.push([a, poly[(i + 1) % poly.length]]));
      const distance = (x, y) => {
        let best = Infinity;
        for (const [[x1, y1], [x2, y2]] of edges) {
          const dx = x2 - x1, dy = y2 - y1, t = Math.max(0, Math.min(1, ((x - x1) * dx + (y - y1) * dy) / (dx * dx + dy * dy || 1)));
          best = Math.min(best, (x - x1 - t * dx) ** 2 + (y - y1 - t * dy) ** 2);
        }
        return Math.sqrt(best);
      };
      const box = outer.bounds();
      const step = 0.7;
      const nx = Math.ceil((box.max[0] - box.min[0]) / step), ny = Math.ceil((box.max[1] - box.min[1]) / step);
      const z = (x, y) => T0 - relief * (1 - profile.z(Math.min(1, distance(x, y) / f.width))) - (tex ? depth * (1 - tex(x, y)) : 0);
      body = T(heightfield(box.min[0], box.min[1], box.max[0], box.max[1], nx, ny, z, 0).intersect(prism(ring, -1, T0 + 1)));
    }
    if (f.back) {
      body = T(body.add(prism(T(inner.offset(0.5, "Miter", 4)), 0, f.backThickness)));
      if (f.hook) {
        const top = inner.bounds().max[1], y = top - 18;
        const hole = T(T(CrossSection.circle(4.5, 32)).translate([0, y]));
        const slot = cross([[[-2.2, y], [2.2, y], [2.2, y + 8], [-2.2, y + 8]]]);
        const cap = T(T(CrossSection.circle(2.2, 24)).translate([0, y + 8]));
        const key = unionCS([hole, slot, cap]);
        // Cabeza del tornillo por dentro: la ranura se ensancha arriba de la boca.
        body = T(body.subtract(prism(key, -1, f.backThickness - 1)));
        body = T(body.subtract(prism(T(key.offset(1.8, "Round", 2, 24)), 1, Math.max(1.6, f.backThickness - 0.8))));
      }
    }
    let text = null;
    if (extra.text?.length) {
      let cs = cross(extra.text);
      const box = cs.bounds();
      const w = box.max[0] - box.min[0], h = box.max[1] - box.min[1];
      const scale = Math.min((f.width * 0.6) / h, (W * 0.85) / w);
      const bounds = outer.bounds();
      cs = T(T(T(cs.translate([-(box.min[0] + w / 2), -(box.min[1] + h / 2)])).scale(scale)).translate([0, bounds.min[1] + f.width / 2]));
      cs = T(cs.intersect(ring));
      if (!cs.isEmpty()) {
        text = prism(cs, T0 - relief - depth, T0 + 0.8);
        body = T(body.subtract(text));
      }
    }
    const size = outer.bounds();
    return { body, text, width: size.max[0] - size.min[0], height: size.max[1] - size.min[1] };
  }

  // ── Rompecabezas ─────────────────────────────────────────────────────────

  // Borde con lengüeta entre dos puntos; `dir` decide hacia qué lado sale.
  function jigsawEdge(a, b, dir) {
    const [dx, dy] = [b[0] - a[0], b[1] - a[1]];
    const at = (u, v) => [a[0] + dx * u - dy * v * dir, a[1] + dy * u + dx * v * dir];
    const curve = [[0.38, 0], [0.42, 0.04], [0.39, 0.1], [0.37, 0.16], [0.41, 0.21], [0.5, 0.23], [0.59, 0.21], [0.63, 0.16], [0.61, 0.1], [0.58, 0.04], [0.62, 0]];
    return [a, ...curve.map(([u, v]) => at(u, v)), b];
  }

  function puzzlePieces(shape, W, rows, cols) {
    const clip = cross([shape.map(([x, y]) => [x * W, y * W])]);
    const box = clip.bounds();
    const w = (box.max[0] - box.min[0]) / cols, h = (box.max[1] - box.min[1]) / rows;
    const p = (i, j) => [box.min[0] + i * w, box.min[1] + j * h];
    const dir = (i, j) => ((i * 7 + j * 3) % 2 ? 1 : -1);
    const horizontal = (i, j) => (j === 0 || j === rows ? [p(i, j), p(i + 1, j)] : jigsawEdge(p(i, j), p(i + 1, j), dir(i, j)));
    const vertical = (i, j) => (i === 0 || i === cols ? [p(i, j), p(i, j + 1)] : jigsawEdge(p(i, j), p(i, j + 1), dir(i, j + 1)));
    const pieces = [];
    for (let j = 0; j < rows; j++) {
      for (let i = 0; i < cols; i++) {
        const outline = [
          ...horizontal(i, j), ...vertical(i + 1, j).slice(1),
          ...horizontal(i, j + 1).reverse().slice(1), ...vertical(i, j).reverse().slice(1, -1),
        ];
        const cs = T(T(cross([outline]).intersect(clip)).offset(-0.12, "Round", 2, 16));
        if (!cs.isEmpty()) pieces.push(cs);
      }
    }
    return pieces;
  }

  // ── Salida ───────────────────────────────────────────────────────────────

  // Malla para la vista: junta los sólidos sin operaciones booleanas.
  function merged(items) {
    const meshes = items.map((o) => o.solid.getMesh());
    const positions = new Float32Array(meshes.reduce((n, m) => n + (m.vertProperties.length / m.numProp) * 3, 0));
    const indices = new Uint32Array(meshes.reduce((n, m) => n + m.triVerts.length, 0));
    const ranges = [];
    let v = 0, t = 0;
    meshes.forEach((m, i) => {
      const count = m.vertProperties.length / m.numProp;
      for (let k = 0; k < count; k++) for (let a = 0; a < 3; a++) positions[(v + k) * 3 + a] = m.vertProperties[k * m.numProp + a];
      for (let k = 0; k < m.triVerts.length; k++) indices[t + k] = m.triVerts[k] + v;
      ranges.push({ id: items[i].id, start: t / 3, count: m.triVerts.length / 3, color: items[i].color, name: items[i].name });
      v += count;
      t += m.triVerts.length;
    });
    return { positions, indices, ranges };
  }

  // Une cada capa por color y quita los traslapes. Devuelve los objetos a exportar:
  // [{ name, parts: [{ name, color, mesh: { vertices, triangles } }] }].
  function solids(layers, colors, shape, settings) {
    // De menor a mayor prioridad: cada capa cede el volumen que ocupan las de después.
    const order = ["terrain", "grass", "water", "roads", "trees", "landmarks", "buildings", "shapes"];
    const groups = new Map();
    for (const name of order) {
      for (const item of layers[name] ?? []) {
        const color = item.color ?? colors[name] ?? LAYERS[name].color;
        const key = `${order.indexOf(name)}|${color}`;
        if (!groups.has(key)) groups.set(key, { name: LAYERS[name].label, color, list: [] });
        groups.get(key).list.push(item.solid);
      }
    }
    const parts = [];
    let taken = null;
    for (const group of [...groups.values()].reverse()) {
      let solid = unionM(group.list);
      const next = taken ? T(taken.add(solid)) : solid;
      if (taken) solid = T(solid.subtract(taken));
      taken = next;
      if (!solid.isEmpty()) parts.unshift({ name: group.name, color: group.color, solid });
    }
    const mesh = (solid) => {
      const m = solid.getMesh();
      const vertices = new Float32Array((m.vertProperties.length / m.numProp) * 3);
      for (let i = 0; i * 3 < vertices.length; i++) for (let a = 0; a < 3; a++) vertices[i * 3 + a] = m.vertProperties[i * m.numProp + a];
      return { vertices, triangles: m.triVerts };
    };
    const object = (name, list) => ({ name, parts: list.map((p) => ({ name: p.name, color: p.color, mesh: mesh(p.solid) })) });
    if (!settings.puzzle.on) return [object("Mapa", parts)];
    return puzzlePieces(shape, settings.widthMm, settings.puzzle.rows, settings.puzzle.cols)
      .map((cs, i) => {
        const cut = prism(cs, -5, 500);
        const list = parts.map((p) => ({ ...p, solid: T(p.solid.intersect(cut)) })).filter((p) => !p.solid.isEmpty());
        return object(`Pieza ${i + 1}`, list);
      })
      .filter((o) => o.parts.length);
  }

  // Marco como objeto exportable.
  function frameObject(result, colors) {
    const list = [{ name: "Marco", color: colors.frame, solid: result.body }];
    if (result.text) list.push({ name: "Texto", color: colors.text, solid: result.text });
    return {
      name: "Marco",
      parts: list.map((p) => {
        const m = p.solid.getMesh();
        return { name: p.name, color: p.color, mesh: { vertices: m.vertProperties, triangles: m.triVerts } };
      }),
    };
  }

  return { build, frame, merged, solids, frameObject, puzzlePieces, free };
}
