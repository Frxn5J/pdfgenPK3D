// Convierte la respuesta de Overpass en capas, en metros locales (ver geo.js).
import { signedArea } from "./geo.js";

const MAIN = /^(motorway|trunk|primary|secondary|tertiary)(_link)?$/;
const LOCAL = /^(residential|unclassified|living_street|road|pedestrian)$/;
const PATH = /^(footway|cycleway|path|steps|bridleway|track|corridor)$/;
const roadType = (highway) =>
  MAIN.test(highway) ? "main" : LOCAL.test(highway) ? "local" : highway === "service" ? "service" : PATH.test(highway) ? "path" : null;

const WATER_WIDTH = { river: 25, canal: 10, stream: 3, ditch: 1.5, drain: 1.5 };

const num = (value) => {
  const n = parseFloat(String(value ?? "").replace(",", "."));
  return Number.isFinite(n) ? n : 0;
};

const area = (points) => Math.abs(signedArea(points));
const centroid = (points) => [
  points.reduce((s, p) => s + p[0], 0) / points.length,
  points.reduce((s, p) => s + p[1], 0) / points.length,
];

export function inside(point, points) {
  const [x, y] = point;
  let hit = false;
  for (let i = 0, j = points.length - 1; i < points.length; j = i++) {
    const [xi, yi] = points[i], [xj, yj] = points[j];
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) hit = !hit;
  }
  return hit;
}

// Une los tramos de una relación hasta formar anillos cerrados.
export function joinRings(segments) {
  const key = (p) => `${p[0].toFixed(2)},${p[1].toFixed(2)}`;
  const open = segments.filter((s) => s.length > 1).map((s) => [...s]);
  const rings = [];
  while (open.length) {
    let chain = open.pop();
    for (;;) {
      const end = key(chain[chain.length - 1]);
      if (end === key(chain[0])) break;
      const i = open.findIndex((s) => key(s[0]) === end || key(s[s.length - 1]) === end);
      if (i < 0) break;
      const [next] = open.splice(i, 1);
      if (key(next[0]) !== end) next.reverse();
      chain = chain.concat(next.slice(1));
    }
    if (chain.length > 3 && key(chain[0]) === key(chain[chain.length - 1])) rings.push(chain.slice(0, -1));
  }
  return rings;
}

// ── Costa ──────────────────────────────────────────────────────────────────
// OSM dibuja la costa con la tierra a la izquierda y el mar a la derecha; el mar no
// viene como polígono, así que se cierra contra el borde del área.

function clipSegment([x1, y1], [x2, y2], r) {
  let t0 = 0, t1 = 1;
  const dx = x2 - x1, dy = y2 - y1;
  for (const [p, q] of [[-dx, x1 + r], [dx, r - x1], [-dy, y1 + r], [dy, r - y1]]) {
    if (p === 0) { if (q < 0) return null; continue; }
    const t = q / p;
    if (p < 0) { if (t > t1) return null; if (t > t0) t0 = t; }
    else { if (t < t0) return null; if (t < t1) t1 = t; }
  }
  return [[x1 + t0 * dx, y1 + t0 * dy], [x1 + t1 * dx, y1 + t1 * dy], t0 > 0, t1 < 1];
}

function clipLine(points, r) {
  const out = [];
  let current = null;
  for (let i = 0; i + 1 < points.length; i++) {
    const clipped = clipSegment(points[i], points[i + 1], r);
    if (!clipped) { current = null; continue; }
    const [a, b, entered, exited] = clipped;
    if (!current || entered) out.push((current = [a]));
    current.push(b);
    if (exited) current = null;
  }
  return out;
}

export function seaPolygons(coastlines, r) {
  const key = (p) => `${p[0].toFixed(2)},${p[1].toFixed(2)}`;
  // Une los tramos en cadenas respetando su dirección.
  const chains = coastlines.map((c) => [...c]);
  for (let joined = true; joined; ) {
    joined = false;
    for (let i = 0; i < chains.length && !joined; i++) {
      const end = key(chains[i][chains[i].length - 1]);
      const j = chains.findIndex((c, k) => k !== i && key(c[0]) === end);
      if (j >= 0) { chains[i] = chains[i].concat(chains[j].slice(1)); chains.splice(j, 1); joined = true; }
    }
  }
  const open = [], islands = [];
  for (const chain of chains) {
    const closed = key(chain[0]) === key(chain[chain.length - 1]);
    if (closed && chain.every(([x, y]) => Math.abs(x) <= r && Math.abs(y) <= r)) islands.push(chain.slice(0, -1));
    else open.push(...clipLine(chain, r));
  }
  const onEdge = ([x, y]) => Math.max(Math.abs(x), Math.abs(y)) > r - 0.01;
  const usable = open.filter((c) => onEdge(c[0]) && onEdge(c[c.length - 1]));
  // Posición sobre el borde, en sentido horario desde la esquina superior izquierda (0 a 4).
  const along = ([x, y]) => {
    if (y > r - 0.01) return (x + r) / (2 * r);
    if (x > r - 0.01) return 1 + (r - y) / (2 * r);
    if (y < -r + 0.01) return 2 + (r - x) / (2 * r);
    return 3 + (y + r) / (2 * r);
  };
  const corners = [[r, r], [r, -r], [-r, -r], [-r, r]]; // en las posiciones 1, 2, 3 y 4
  const ahead = (from, to) => (to - from + 4) % 4;
  const outers = [], used = new Set();
  for (let first = 0; first < usable.length; first++) {
    if (used.has(first)) continue;
    let polygon = [], i = first;
    while (!used.has(i)) {
      used.add(i);
      polygon = polygon.concat(usable[i]);
      const exit = along(polygon[polygon.length - 1]);
      let next = first, best = ahead(exit, along(usable[first][0]));
      usable.forEach((c, k) => {
        const d = ahead(exit, along(c[0]));
        if (!used.has(k) && d < best) { next = k; best = d; }
      });
      corners
        .map((corner, k) => [ahead(exit, k + 1), corner])
        .filter(([d]) => d > 0 && d < best)
        .sort((a, b) => a[0] - b[0])
        .forEach(([, corner]) => polygon.push(corner));
      i = next;
    }
    outers.push(polygon);
  }
  if (!outers.length && islands.some((i) => signedArea(i) > 0)) outers.push([[-r, -r], [r, -r], [r, r], [-r, r]]);
  return outers.map((outer) => [outer, ...islands]);
}

// ── Capas ──────────────────────────────────────────────────────────────────

function buildingInfo(tags, id, rings) {
  const levels = num(tags["building:levels"]);
  const roofShape = tags["roof:shape"] ?? "";
  const known = num(tags.height) || num(tags["building:height"]) || (levels ? levels * 3.2 : 0);
  // Sin altura en OSM: varía un poco entre edificios para que no queden todos iguales.
  const h = known || 6 + (id % 5) * 0.9;
  const landmark = h >= 30 || /^(cathedral|church|mosque|temple|stadium|palace|castle|train_station)$/.test(tags.building)
    || tags.tourism === "attraction" || tags.amenity === "place_of_worship" || Boolean(tags.wikidata && h >= 20);
  return {
    id, rings, h, landmark,
    minH: num(tags.min_height) || num(tags["building:min_level"]) * 3.2,
    roof: ["pyramidal", "gabled", "hipped", "dome", "onion"].includes(roofShape) ? roofShape : "",
    roofH: num(tags["roof:height"]) || Math.min(h * 0.35, 6),
    part: Boolean(tags["building:part"]),
    name: tags.name ?? "",
  };
}

export function parseOSM(json, project, sizeM) {
  const data = { buildings: [], roads: [], water: [], waterLines: [], green: [], wood: [], trees: [], coast: [] };
  const local = (geometry) => (geometry ?? []).filter(Boolean).map((p) => project.toLocal(p.lon, p.lat));
  const buildings = [];
  for (const el of json.elements ?? []) {
    const tags = el.tags ?? {};
    if (el.type === "node") {
      if (tags.natural === "tree") data.trees.push(project.toLocal(el.lon, el.lat));
      continue;
    }
    // Cada polígono es [exterior, ...huecos].
    let polygons = [], line = [];
    if (el.type === "way") {
      line = local(el.geometry);
      const last = line.length - 1;
      if (last > 2 && Math.hypot(line[0][0] - line[last][0], line[0][1] - line[last][1]) < 0.05) polygons = [[line.slice(0, -1)]];
    } else {
      const side = (role) => joinRings((el.members ?? []).filter((m) => m.type === "way" && (m.role || "outer") === role).map((m) => local(m.geometry)));
      const inners = side("inner");
      polygons = side("outer").map((outer) => [outer, ...inners.filter((i) => inside(i[0], outer))]);
    }
    if (tags.natural === "coastline") { if (line.length > 1) data.coast.push(line); continue; }
    if (tags.building || tags["building:part"]) {
      if (tags.building === "no" || tags.location === "underground") continue;
      polygons.forEach((rings, i) => buildings.push(buildingInfo(tags, el.id * 10 + i, rings)));
      continue;
    }
    if (tags.highway) {
      const type = roadType(tags.highway);
      if (type && line.length > 1 && !(tags.tunnel && tags.tunnel !== "no")) data.roads.push({ type, pts: line });
      continue;
    }
    if (tags.natural === "water" || tags.waterway === "riverbank" || /^(reservoir|basin)$/.test(tags.landuse ?? "")) {
      data.water.push(...polygons);
      continue;
    }
    if (tags.waterway) {
      if (WATER_WIDTH[tags.waterway] && line.length > 1 && !tags.tunnel) data.waterLines.push({ pts: line, width: num(tags.width) || WATER_WIDTH[tags.waterway] });
      continue;
    }
    const wooded = tags.natural === "wood" || tags.landuse === "forest" || /^(park|garden)$/.test(tags.leisure ?? "");
    if (wooded) data.wood.push(...polygons);
    if (wooded || tags.leisure || tags.landuse || tags.natural) data.green.push(...polygons);
  }
  // Donde hay edificios detallados por partes, el contorno general sobra.
  const parts = buildings.filter((b) => b.part).map((b) => ({ b, c: centroid(b.rings[0]) }));
  data.buildings = buildings.filter((b) => b.part
    || !parts.some((p) => inside(p.c, b.rings[0]) && area(p.b.rings[0]) <= area(b.rings[0]) * 1.05));
  if (data.coast.length) data.water.push(...seaPolygons(data.coast, sizeM * 0.75));
  return data;
}

// Resumen para la pantalla de personalización, sólo con lo que cae dentro de la forma.
export function summarize(data, shape, sizeM) {
  const outline = shape.map(([x, y]) => [x * sizeM, y * sizeM]);
  const within = (points) => points.some((p) => inside(p, outline)) || outline.some((p) => inside(p, points));
  const buildings = data.buildings.filter((b) => inside(centroid(b.rings[0]), outline));
  let road = 0;
  for (const { pts } of data.roads) {
    for (let i = 0; i + 1 < pts.length; i++) {
      if (inside([(pts[i][0] + pts[i + 1][0]) / 2, (pts[i][1] + pts[i + 1][1]) / 2], outline)) road += Math.hypot(pts[i + 1][0] - pts[i][0], pts[i + 1][1] - pts[i][1]);
    }
  }
  return {
    landmarks: buildings.filter((b) => b.landmark).length,
    buildings: buildings.filter((b) => !b.landmark).length,
    roofs: buildings.filter((b) => b.roof).length,
    roadKm: road / 1000,
    trees: data.trees.filter((t) => inside(t, outline)).length,
    grass: data.green.filter((p) => within(p[0])).length,
    water: data.water.filter((p) => within(p[0])).length + data.waterLines.filter((l) => l.pts.some((p) => inside(p, outline))).length,
  };
}
