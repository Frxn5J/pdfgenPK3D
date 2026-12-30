// Imagen a llavero: colores, máscaras, mallas y exportación. Sin DOM, para poder probarlo.
// Las etiquetas son un Int16Array (un valor por pixel): -1 = transparente, 0..n = color.

// ── Colores ────────────────────────────────────────────────────────────────

export const hexToRgb = (hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
export const rgbToHex = (rgb) => "#" + rgb.map((v) => Math.round(v).toString(16).padStart(2, "0")).join("");

// OKLab: las distancias se parecen a como las ve el ojo.
export const toLab = ([r, g, b]) => {
  const lin = (v) => ((v /= 255) <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
  const R = lin(r), G = lin(g), B = lin(b);
  const l = Math.cbrt(0.4122214708 * R + 0.5363325363 * G + 0.0514459929 * B);
  const m = Math.cbrt(0.2119034982 * R + 0.6806995451 * G + 0.1073969566 * B);
  const s = Math.cbrt(0.0883024619 * R + 0.2817188376 * G + 0.6299787005 * B);
  return [
    0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
    1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
    0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s,
  ];
};

const dist2 = (a, b) => (a[0] - b[0]) ** 2 + (a[1] - b[1]) ** 2 + (a[2] - b[2]) ** 2;

export const nearest = (lab, labs) => {
  let best = 0;
  for (let i = 1; i < labs.length; i++) if (dist2(lab, labs[i]) < dist2(lab, labs[best])) best = i;
  return best;
};

// k-means determinista: agrupa primero en cubetas de 5 bits por canal y siembra
// con el color más común y luego los más lejanos (así no se pierden los trazos oscuros).
export function quantize(rgba, k) {
  const bins = new Map();
  for (let i = 0; i < rgba.length; i += 4) {
    if (rgba[i + 3] < 128) continue;
    const key = ((rgba[i] >> 3) << 10) | ((rgba[i + 1] >> 3) << 5) | (rgba[i + 2] >> 3);
    let bin = bins.get(key);
    if (!bin) bins.set(key, (bin = { n: 0, r: 0, g: 0, b: 0 }));
    bin.n++; bin.r += rgba[i]; bin.g += rgba[i + 1]; bin.b += rgba[i + 2];
  }
  const labels = new Int16Array(rgba.length / 4).fill(-1);
  if (!bins.size) return { labels, palette: [] };

  const points = [...bins].map(([key, b]) => {
    const rgb = [b.r / b.n, b.g / b.n, b.b / b.n];
    return { key, n: b.n, rgb, lab: toLab(rgb), c: 0 };
  }).sort((a, b) => b.n - a.n);

  const centers = [points[0].lab];
  while (centers.length < Math.min(k, points.length)) {
    let pick = null, score = 0;
    for (const p of points) {
      const s = dist2(p.lab, centers[nearest(p.lab, centers)]) * Math.sqrt(p.n);
      if (s > score) { score = s; pick = p; }
    }
    if (!pick) break;
    centers.push(pick.lab);
  }

  const rgbs = centers.map(() => [0, 0, 0, 0]);
  for (let round = 0; round < 12; round++) {
    for (const s of rgbs) s.fill(0);
    for (const p of points) {
      p.c = nearest(p.lab, centers);
      const s = rgbs[p.c];
      s[0] += p.rgb[0] * p.n; s[1] += p.rgb[1] * p.n; s[2] += p.rgb[2] * p.n; s[3] += p.n;
    }
    rgbs.forEach((s, i) => { if (s[3]) centers[i] = toLab([s[0] / s[3], s[1] / s[3], s[2] / s[3]]); });
  }

  const used = rgbs.map((s, i) => ({ s, i })).filter((x) => x.s[3]);
  const remap = new Map(used.map((x, index) => [x.i, index]));
  const byKey = new Map(points.map((p) => [p.key, remap.get(p.c)]));
  for (let i = 0, j = 0; i < rgba.length; i += 4, j++) {
    if (rgba[i + 3] < 128) continue;
    labels[j] = byKey.get(((rgba[i] >> 3) << 10) | ((rgba[i + 1] >> 3) << 5) | (rgba[i + 2] >> 3));
  }
  return { labels, palette: used.map(({ s }) => rgbToHex([s[0] / s[3], s[1] / s[3], s[2] / s[3]])) };
}

// Junta una paleta en n colores ("Auto Matching"). Devuelve, para cada color, el índice
// del color de la paleta que lo representa: el más abundante de su grupo.
export function mergePalette(palette, counts, n) {
  const labs = palette.map((hex) => toLab(hexToRgb(hex)));
  const order = labs.map((_, i) => i).sort((a, b) => counts[b] - counts[a]);
  const centers = order.slice(0, 1).map((i) => labs[i]);
  while (centers.length < Math.min(n, palette.length)) {
    let pick = -1, score = 0;
    for (const i of order) {
      const s = dist2(labs[i], centers[nearest(labs[i], centers)]) * Math.sqrt(counts[i] + 1);
      if (s > score) { score = s; pick = i; }
    }
    if (pick < 0) break;
    centers.push(labs[pick]);
  }
  const group = labs.map((lab) => nearest(lab, centers));
  const leader = new Map();
  for (const i of order) if (!leader.has(group[i])) leader.set(group[i], i);
  return group.map((g) => leader.get(g));
}

// Gira un mapa de etiquetas. `source[i]` dice de qué pixel original salió cada uno.
export function rotateLabels(labels, w, h, degrees) {
  const rad = (degrees * Math.PI) / 180, cos = Math.cos(rad), sin = Math.sin(rad);
  const W = Math.max(1, Math.ceil(Math.abs(w * cos) + Math.abs(h * sin) - 1e-6));
  const H = Math.max(1, Math.ceil(Math.abs(w * sin) + Math.abs(h * cos) - 1e-6));
  const out = new Int16Array(W * H).fill(-1);
  const source = new Int32Array(W * H).fill(-1);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const dx = x + 0.5 - W / 2, dy = y + 0.5 - H / 2;
      const sx = Math.floor(dx * cos + dy * sin + w / 2), sy = Math.floor(-dx * sin + dy * cos + h / 2);
      if (sx < 0 || sy < 0 || sx >= w || sy >= h) continue;
      source[y * W + x] = sy * w + sx;
      out[y * W + x] = labels[sy * w + sx];
    }
  }
  // Se recorta a lo visible: el recuadro de transformar y las medidas salen de aquí.
  let x0 = W, x1 = -1, y0 = H, y1 = -1;
  for (let i = 0; i < out.length; i++) {
    if (out[i] < 0) continue;
    const x = i % W, y = Math.floor(i / W);
    x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y);
  }
  if (x1 < 0) return { labels: out, source, w: W, h: H };
  const w2 = x1 - x0 + 1, h2 = y1 - y0 + 1;
  const cut = (from, to) => {
    for (let y = 0; y < h2; y++) to.set(from.subarray((y + y0) * W + x0, (y + y0) * W + x0 + w2), y * w2);
    return to;
  };
  return { labels: cut(out, new Int16Array(w2 * h2)), source: cut(source, new Int32Array(w2 * h2)), w: w2, h: h2 };
}

// ── Regiones ───────────────────────────────────────────────────────────────

// Pixeles conectados (por lado) con la misma etiqueta que `start`.
export function region(labels, w, start, seen = new Uint8Array(labels.length)) {
  const value = labels[start];
  const cells = [start];
  seen[start] = 1;
  for (let n = 0; n < cells.length; n++) {
    const i = cells[n];
    const x = i % w;
    for (const j of [x > 0 ? i - 1 : -1, x < w - 1 ? i + 1 : -1, i - w, i + w]) {
      if (j >= 0 && j < labels.length && !seen[j] && labels[j] === value) { seen[j] = 1; cells.push(j); }
    }
  }
  return cells;
}

// Vuelve a asignar los pixeles de `pending` creciendo desde los vecinos estables.
// Los que no tocan ninguno (manchas sueltas sobre transparente) quedan en `leftover`.
function absorb(out, w, pending, leftover) {
  const waiting = new Uint8Array(out.length);
  for (const i of pending) waiting[i] = 1;
  while (pending.length) {
    const found = [], left = [];
    for (const i of pending) {
      const x = i % w;
      const next = [x > 0 ? i - 1 : -1, x < w - 1 ? i + 1 : -1, i - w, i + w].find((j) => j >= 0 && j < out.length && out[j] >= 0 && !waiting[j]);
      next === undefined ? left.push(i) : found.push([i, out[next]]);
    }
    if (!found.length) break;
    for (const [i, v] of found) { out[i] = v; waiting[i] = 0; }
    pending = left;
  }
  if (leftover !== undefined) for (const i of pending) out[i] = leftover;
  return out;
}

// Elimina manchas menores a minPixels: las absorben las regiones grandes vecinas o,
// si están sueltas sobre transparente, desaparecen.
export function cleanSpecks(labels, w, minPixels) {
  const seen = new Uint8Array(labels.length);
  const small = [];
  for (let i = 0; i < labels.length; i++) {
    if (seen[i] || labels[i] < 0) continue;
    const cells = region(labels, w, i, seen);
    if (cells.length < minPixels) for (const cell of cells) small.push(cell);
  }
  return absorb(labels.slice(), w, small, -1);
}

// El suavizado de la imagen deja franjas de un color intermedio entre dos regiones.
// Un color que casi no tiene interior es una franja: sus pixeles los absorben los vecinos.
export function dropFringes(labels, w) {
  const total = new Map(), inner = new Map();
  for (let i = 0; i < labels.length; i++) {
    const v = labels[i];
    if (v < 0) continue;
    total.set(v, (total.get(v) || 0) + 1);
    const x = i % w;
    if (x > 0 && x < w - 1 && labels[i - 1] === v && labels[i + 1] === v && labels[i - w] === v && labels[i + w] === v) inner.set(v, (inner.get(v) || 0) + 1);
  }
  const fringe = new Set([...total].filter(([v, n]) => (inner.get(v) || 0) < n * 0.15).map(([v]) => v));
  if (fringe.size === total.size) return labels;
  const pending = [];
  for (let i = 0; i < labels.length; i++) if (fringe.has(labels[i])) pending.push(i);
  return absorb(labels.slice(), w, pending);
}

// ── Máscaras ───────────────────────────────────────────────────────────────

// Distancia euclidiana al cuadrado a la máscara (Felzenszwalb y Huttenlocher).
export function distanceSq(mask, w, h) {
  const INF = 1e12;
  const out = new Float64Array(w * h);
  for (let i = 0; i < out.length; i++) out[i] = mask[i] ? 0 : INF;
  const size = Math.max(w, h);
  const f = new Float64Array(size), d = new Float64Array(size), v = new Int32Array(size), z = new Float64Array(size + 1);
  const pass = (n) => {
    let k = 0;
    v[0] = 0; z[0] = -INF; z[1] = INF;
    for (let q = 1; q < n; q++) {
      let s;
      while ((s = (f[q] + q * q - f[v[k]] - v[k] * v[k]) / (2 * q - 2 * v[k])) <= z[k]) k--;
      v[++k] = q; z[k] = s; z[k + 1] = INF;
    }
    for (let q = 0, j = 0; q < n; q++) {
      while (z[j + 1] < q) j++;
      d[q] = (q - v[j]) ** 2 + f[v[j]];
    }
  };
  for (let x = 0; x < w; x++) {
    for (let y = 0; y < h; y++) f[y] = out[y * w + x];
    pass(h);
    for (let y = 0; y < h; y++) out[y * w + x] = d[y];
  }
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) f[x] = out[y * w + x];
    pass(w);
    for (let x = 0; x < w; x++) out[y * w + x] = d[x];
  }
  return out;
}

export function dilate(mask, w, h, radius) {
  const d = distanceSq(mask, w, h);
  return Uint8Array.from(d, (v) => (v <= radius * radius ? 1 : 0));
}

export function countPieces(mask, w) {
  const labels = Int16Array.from(mask, (v) => (v ? 1 : 0));
  const seen = new Uint8Array(mask.length);
  let pieces = 0;
  for (let i = 0; i < mask.length; i++) if (mask[i] && !seen[i]) { region(labels, w, i, seen); pieces++; }
  return pieces;
}

// Dos pixeles del mismo material que sólo se tocan en la esquina darían una arista
// compartida por cuatro caras: se rellena uno de los otros dos.
function joinDiagonals(map, w, h) {
  const m = map.slice();
  for (let round = 0, changed = true; changed && round < 10; round++) {
    changed = false;
    for (let y = 0; y < h - 1; y++) {
      for (let x = 0; x < w - 1; x++) {
        const a = y * w + x, b = a + 1, c = a + w, d = c + 1;
        if (m[a] >= 0 && m[d] >= 0 && ((m[b] < 0 && m[c] < 0) || (m[a] === m[d] && m[b] !== m[a] && m[c] !== m[a]))) { m[b] = m[a]; changed = true; }
        else if (m[b] >= 0 && m[c] >= 0 && ((m[a] < 0 && m[d] < 0) || (m[b] === m[c] && m[a] !== m[b] && m[d] !== m[b]))) { m[a] = m[b]; changed = true; }
      }
    }
  }
  return m;
}

// ── Boquilla ───────────────────────────────────────────────────────────────

// Qué pixeles alcanza a cubrir un círculo de radio R que quepa dentro de su material.
function printableArea(map, w, h, R) {
  const edge = new Uint8Array(map.length);
  for (let i = 0; i < map.length; i++) {
    const x = i % w, v = map[i];
    edge[i] = x === 0 || x === w - 1 || i < w || i >= w * (h - 1) ||
      map[i - 1] !== v || map[i + 1] !== v || map[i - w] !== v || map[i + w] !== v ? 1 : 0;
  }
  const depth = distanceSq(edge, w, h);
  const core = Uint8Array.from(map, (v, i) => (v >= 0 && depth[i] >= R * R ? 1 : 0));
  const near = distanceSq(core, w, h);
  return { depth, covered: Uint8Array.from(near, (d) => (d <= R * R ? 1 : 0)) };
}

// Ajusta el mapa a lo que la boquilla puede imprimir. `minWidth` va en pixeles.
// Los trazos delgados se engrosan (en el orden de `order`: el último gana) y las
// motas y puntas que ni así cuentan se funden con el material vecino.
export function fitNozzle(map, w, h, minWidth, order) {
  if (minWidth <= 1) return map.slice(); // menos de un pixel: no hay nada que ajustar
  const R = Math.max(1, Math.round((minWidth - 1) / 2));
  const first = printableArea(map, w, h, R);
  const out = map.slice();

  // Ejes de los trazos delgados. Se mide cada mancha completa (no sus trocitos sin
  // cubrir), para que una línea de ancho irregular no salga punteada.
  const seen = new Uint8Array(map.length);
  const ridges = new Map(); // material → pixeles del eje donde no cabe la boquilla
  const around = [-w - 1, -w, -w + 1, -1, 1, w - 1, w, w + 1];
  for (let start = 0; start < map.length; start++) {
    const value = map[start];
    if (value < 0 || seen[start]) continue;
    const piece = [start];
    seen[start] = 1;
    for (let k = 0; k < piece.length; k++) {
      for (const step of around) {
        const j = piece[k] + step;
        if (map[j] === value && !seen[j]) { seen[j] = 1; piece.push(j); }
      }
    }
    if (piece.length < 0.6 * minWidth * minWidth) continue; // mota: se funde
    let list = ridges.get(value);
    if (!list) ridges.set(value, (list = []));
    for (const i of piece) {
      if (!first.covered[i] && around.every((step) => map[i + step] !== value || first.depth[i + step] <= first.depth[i])) list.push(i);
    }
  }

  const disk = [];
  for (let y = -R; y <= R; y++) for (let x = -R; x <= R; x++) if (x * x + y * y <= R * R + R) disk.push([x, y]);
  for (const value of order) {
    for (const i of ridges.get(value) || []) {
      for (const [dx, dy] of disk) {
        const x = (i % w) + dx, y = Math.floor(i / w) + dy;
        if (x >= 0 && y >= 0 && x < w && y < h) out[y * w + x] = value;
      }
    }
  }

  // Lo que aún no cabe toma el material imprimible más cercano.
  // Un pixel de tolerancia: en diagonal, un trazo recién engrosado no llega justo a R.
  const { covered } = printableArea(out, w, h, Math.max(1, R - 1));
  const result = out.map((v, i) => (v >= 0 && covered[i] ? v : -1));
  const queue = [];
  for (let i = 0; i < result.length; i++) if (result[i] >= 0) queue.push(i);
  for (let k = 0; k < queue.length; k++) {
    const i = queue[k];
    for (const j of [i - 1, i + 1, i - w, i + w]) {
      if (j >= 0 && j < result.length && out[j] >= 0 && result[j] < 0) { result[j] = result[i]; queue.push(j); }
    }
  }
  return result;
}

// ── Vectores ───────────────────────────────────────────────────────────────

const SNAP = 4; // los puntos caen en cuartos de pixel

const offLine = (p, a, b) => {
  const dx = b[0] - a[0], dy = b[1] - a[1];
  const t = Math.min(1, Math.max(0, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / (dx * dx + dy * dy || 1)));
  return Math.hypot(p[0] - a[0] - t * dx, p[1] - a[1] - t * dy);
};

// Douglas-Peucker; con `force` conserva al menos un punto intermedio.
function simplify(points, tolerance, force) {
  if (points.length < 3) return points;
  const a = points[0], b = points[points.length - 1];
  let far = 0, at = 1;
  for (let i = 1; i < points.length - 1; i++) {
    const d = offLine(points[i], a, b);
    if (d > far) { far = d; at = i; }
  }
  if (far <= tolerance && !force) return [a, b];
  return [...simplify(points.slice(0, at + 1), tolerance), ...simplify(points.slice(at), tolerance).slice(1)];
}

// Quita la escalera de pixeles sin mover los extremos (donde se juntan varias regiones).
function smoothChain(path, closed) {
  const mid = (p, q) => [(p[0] + q[0]) / 2, (p[1] + q[1]) / 2];
  const base = [];
  if (!closed) base.push(path[0]);
  for (let i = 0; i + 1 < path.length; i++) base.push(mid(path[i], path[i + 1]));
  if (!closed) base.push(path[path.length - 1]);
  let points = base;
  const n = points.length;
  for (let round = 0; round < 8; round++) {
    points = points.map((p, i) => {
      if (!closed && (i === 0 || i === n - 1)) return p;
      const q = points[(i + n - 1) % n], r = points[(i + 1) % n];
      const x = p[0] / 2 + (q[0] + r[0]) / 4, y = p[1] / 2 + (q[1] + r[1]) / 4;
      // Nunca se aleja más de un pixel del contorno original.
      const k = Math.min(1, 1 / (Math.hypot(x - base[i][0], y - base[i][1]) || 1));
      return [base[i][0] + (x - base[i][0]) * k, base[i][1] + (y - base[i][1]) * k];
    });
  }
  const loop = closed || (path[0][0] === path[path.length - 1][0] && path[0][1] === path[path.length - 1][1]);
  if (closed) points = [...points, points[0]];
  let out;
  if (loop) {
    const third = Math.floor(points.length / 3);
    out = [
      ...simplify(points.slice(0, third + 1), 0.6, true),
      ...simplify(points.slice(third, 2 * third + 1), 0.6, true).slice(1),
      ...simplify(points.slice(2 * third), 0.6, true).slice(1),
    ];
  } else {
    out = simplify(points, 0.6, path.length > 2);
  }
  return out.map(([x, y]) => [Math.round(x * SNAP) / SNAP, Math.round(y * SNAP) / SNAP]);
}

// Fronteras entre materiales como líneas suaves: { points, a, b } (a y b: los dos lados).
export function vectorize(map, w, h) {
  const W = w + 1;
  const at = (x, y) => (x < 0 || y < 0 || x >= w || y >= h ? -1 : map[y * w + x]);
  // Direcciones: derecha, abajo, izquierda, arriba.
  const step = [1, W, -1, -W];
  const links = new Uint8Array(W * (h + 1));
  for (let y = 0; y <= h; y++) {
    for (let x = 0; x <= w; x++) {
      const v = y * W + x;
      if (x < w && at(x, y - 1) !== at(x, y)) { links[v] |= 1; links[v + 1] |= 4; }
      if (y < h && at(x - 1, y) !== at(x, y)) { links[v] |= 2; links[v + W] |= 8; }
    }
  }
  const degree = (v) => [1, 2, 4, 8].reduce((n, bit) => n + (links[v] & bit ? 1 : 0), 0);
  const used = new Uint8Array(links.length);
  const point = (v) => [v % W, Math.floor(v / W)];
  const chains = [];
  const walk = (start, dir, closed) => {
    const [x, y] = point(start);
    const [a, b] = [
      [at(x, y - 1), at(x, y)], [at(x - 1, y), at(x, y)],
      [at(x - 1, y - 1), at(x - 1, y)], [at(x - 1, y - 1), at(x, y - 1)],
    ][dir];
    const path = [point(start)];
    let v = start;
    for (;;) {
      used[v] |= 1 << dir;
      v += step[dir];
      const back = (dir + 2) % 4;
      used[v] |= 1 << back;
      path.push(point(v));
      if (v === start || degree(v) !== 2) break;
      dir = [0, 1, 2, 3].find((d) => d !== back && links[v] & (1 << d));
    }
    chains.push({ points: smoothChain(path, closed), a, b });
  };
  for (const closed of [false, true]) {
    for (let v = 0; v < links.length; v++) {
      if (!links[v] || (!closed && degree(v) === 2)) continue;
      for (let d = 0; d < 4; d++) if (links[v] & (1 << d) && !(used[v] & (1 << d))) walk(v, d, closed);
    }
  }
  return chains;
}

// ── Mallas ─────────────────────────────────────────────────────────────────

const round = (n) => Math.round(n * 1e6) / 1e6;

// Extruye entre z0 y z1 lo encerrado por las líneas (regla par/impar). El área se corta
// en trapecios horizontales y cada arista se divide en todos los puntos de su renglón,
// así el sólido queda cerrado, sin uniones en T.
export function extrude(lines, h, px, z0, z1) {
  const edges = [], marks = new Map();
  const mark = (x, y) => {
    let set = marks.get(y);
    if (!set) marks.set(y, (set = new Set()));
    set.add(x);
  };
  for (const points of lines) {
    for (let i = 0; i + 1 < points.length; i++) {
      let [x1, y1] = points[i], [x2, y2] = points[i + 1];
      mark(x1, y1); mark(x2, y2);
      if (y1 === y2) continue;
      if (y1 > y2) [x1, y1, x2, y2] = [x2, y2, x1, y1];
      edges.push({ x1, y1, x2, y2 });
    }
  }
  edges.sort((p, q) => p.y1 - q.y1);
  const rows = [...marks.keys()].sort((p, q) => p - q);
  const xAt = (e, y) => round(y === e.y1 ? e.x1 : y === e.y2 ? e.x2 : e.x1 + ((e.x2 - e.x1) * (y - e.y1)) / (e.y2 - e.y1));

  const slabs = [];
  let active = [], next = 0;
  for (let r = 0; r + 1 < rows.length; r++) {
    const top = rows[r], bottom = rows[r + 1];
    while (next < edges.length && edges[next].y1 <= top) active.push(edges[next++]);
    active = active.filter((e) => e.y2 > top);
    const cut = active.map((e) => ({ t: xAt(e, top), b: xAt(e, bottom) })).sort((p, q) => p.t + p.b - q.t - q.b);
    const spans = [];
    for (let i = 0; i + 1 < cut.length; i += 2) {
      const l = cut[i], rt = cut[i + 1];
      if (l.t === rt.t && l.b === rt.b) continue;
      spans.push({ l, r: rt });
      mark(l.t, top); mark(rt.t, top); mark(l.b, bottom); mark(rt.b, bottom);
    }
    slabs.push(spans);
  }
  const sorted = new Map([...marks].map(([y, set]) => [y, [...set].sort((p, q) => p - q)]));

  const vertices = [], triangles = [], cache = new Map();
  const vertex = (x, y, up) => {
    const key = x + "," + y + "," + up;
    let id = cache.get(key);
    if (id === undefined) {
      id = vertices.length / 3;
      vertices.push(x * px, (h - y) * px, up ? z1 : z0);
      cache.set(key, id);
    }
    return id;
  };
  // Pared desde p hasta q, con el interior a la izquierda (visto desde arriba).
  const wall = (p, q) => {
    const p0 = vertex(p[0], p[1], 0), q0 = vertex(q[0], q[1], 0), p1 = vertex(p[0], p[1], 1), q1 = vertex(q[0], q[1], 1);
    triangles.push(p0, q0, q1, p0, q1, p1);
  };

  slabs.forEach((spans, r) => {
    const top = rows[r], bottom = rows[r + 1];
    for (const { l, r: rt } of spans) {
      const low = sorted.get(bottom).filter((x) => x >= l.b && x <= rt.b).map((x) => [x, bottom]);
      const high = sorted.get(top).filter((x) => x >= l.t && x <= rt.t).reverse().map((x) => [x, top]);
      const ring = [...low, ...high];
      for (const up of [1, 0]) {
        const ids = ring.map(([x, y]) => vertex(x, y, up));
        const face = (a, b, c) => (up ? triangles.push(a, b, c) : triangles.push(a, c, b));
        if (ids.length === 3) { face(ids[0], ids[1], ids[2]); continue; }
        const center = vertex((l.t + l.b + rt.t + rt.b) / 4, (top + bottom) / 2, up);
        ids.forEach((id, i) => face(center, id, ids[(i + 1) % ids.length]));
      }
      wall([rt.b, bottom], [rt.t, top]);
      wall([l.t, top], [l.b, bottom]);
    }
  });

  // Paredes horizontales: donde hay material a un lado del renglón y no al otro.
  rows.forEach((y, r) => {
    const before = (slabs[r - 1] || []).map((s) => [s.l.b, s.r.b]);
    const after = (slabs[r] || []).map((s) => [s.l.t, s.r.t]);
    const xs = sorted.get(y);
    for (let i = 0; i + 1 < xs.length; i++) {
      const middle = (xs[i] + xs[i + 1]) / 2;
      const inside = (spans) => spans.some(([a, b]) => middle > a && middle < b);
      const above = inside(before), below = inside(after);
      if (below && !above) wall([xs[i + 1], y], [xs[i], y]);
      else if (above && !below) wall([xs[i], y], [xs[i + 1], y]);
    }
  });
  return { vertices, triangles };
}

// ── Llavero ────────────────────────────────────────────────────────────────

const HOOK_OUTER = 3.6; // mm de radio
const HOOK_HOLE = 1.9;
const HOLE_WALL = 1.2; // mm de material alrededor del agujero
const BOOKMARK_HALF = 4; // mm: medio ancho de la lengüeta del marcapáginas

// Capas: placa (contorno completo) y encima la imagen por color y el borde.
// Todas las medidas de `o` van en mm; el ángulo del accesorio, en grados (90 = arriba).
// o.nozzle (mm) adapta los detalles al ancho de línea de esa boquilla; 0 no toca nada.
// o.hook activa el accesorio; o.attachment es "hook" (argolla), "hole" (agujero) o "bookmark".
export function buildKeychain(art, o) {
  const px = o.size / Math.max(art.w, art.h);
  const lineWidth = o.nozzle ? o.nozzle * 1.05 : 0; // 0.4 mm imprime líneas de 0.42 mm
  const strokeWidth = o.stroke ? Math.max(o.strokeWidth, lineWidth) : 0;
  const type = o.hook ? o.attachment || "hook" : "none";
  const rad = (o.hookAngle * Math.PI) / 180;
  const dx = Math.cos(rad), dy = -Math.sin(rad);
  const length = type === "bookmark" ? o.bookmarkLength || 60 : 0;
  const margin = Math.ceil((strokeWidth + lineWidth + (type === "hook" ? HOOK_OUTER * 2 + 1 : 0)) / px) + 3;
  // La lengüeta sólo agranda la rejilla hacia donde apunta.
  const extra = (along) => (length ? Math.ceil((Math.max(0, along) * length + BOOKMARK_HALF) / px) : 0);
  const left = margin + extra(-dx), top = margin + extra(-dy);
  const w = art.w + left + margin + extra(dx), h = art.h + top + margin + extra(dy);
  const labels = new Int16Array(w * h).fill(-1);
  for (let y = 0; y < art.h; y++) labels.set(art.labels.subarray(y * art.w, (y + 1) * art.w), (y + top) * w + left);

  const inArt = Uint8Array.from(labels, (v) => (v >= 0 ? 1 : 0));
  const body = strokeWidth ? dilate(inArt, w, h, strokeWidth / px) : inArt;
  const hook = new Uint8Array(w * h);
  const hole = new Uint8Array(w * h);
  const tab = new Uint8Array(w * h);
  let hookAt = null;

  // Marca los pixeles a `radius` o menos del segmento.
  const capsule = (mask, ax, ay, bx, by, radius) => {
    const len = (bx - ax) ** 2 + (by - ay) ** 2 || 1;
    const x1 = Math.min(w - 1, Math.ceil(Math.max(ax, bx) + radius)), y1 = Math.min(h - 1, Math.ceil(Math.max(ay, by) + radius));
    for (let y = Math.max(0, Math.floor(Math.min(ay, by) - radius)); y <= y1; y++) {
      for (let x = Math.max(0, Math.floor(Math.min(ax, bx) - radius)); x <= x1; x++) {
        const t = Math.min(1, Math.max(0, ((x - ax) * (bx - ax) + (y - ay) * (by - ay)) / len));
        if (Math.hypot(x - ax - t * (bx - ax), y - ay - t * (by - ay)) <= radius) mask[y * w + x] = 1;
      }
    }
  };

  if (type !== "none") {
    // Punto del borde que más sobresale en esa dirección, cerca del eje central.
    const mx = left + art.w / 2, my = top + art.h / 2;
    let ax = mx, ay = my, far = -Infinity;
    for (const halfWidth of [1.5 / px, Infinity]) {
      for (let i = 0; i < body.length; i++) {
        if (!body[i]) continue;
        const x = (i % w) - mx, y = Math.floor(i / w) - my;
        const along = x * dx + y * dy;
        if (along > far && Math.abs(x * dy - y * dx) <= halfWidth) { far = along; ax = mx + x; ay = my + y; }
      }
      if (far > -Infinity) break;
    }
    let cx, cy, radius;
    if (type === "hook") {
      radius = HOOK_OUTER / px;
      cx = ax + dx * radius * 0.75; cy = ay + dy * radius * 0.75;
      capsule(hook, cx, cy, ax - dx * radius * 0.6, ay - dy * radius * 0.6, radius);
      capsule(hole, cx, cy, cx, cy, HOOK_HOLE / px);
    } else if (type === "hole") {
      // Entra desde la orilla hasta que el agujero quede rodeado de material.
      const r = HOOK_HOLE / px, ring = (HOOK_HOLE + HOLE_WALL) / px;
      const solid = (x, y) => Array.from({ length: 24 }, (_, k) => (k * Math.PI) / 12).every((a) =>
        body[Math.round(y + Math.sin(a) * ring) * w + Math.round(x + Math.cos(a) * ring)]);
      let depth = ring;
      while (depth < far && !solid(ax - dx * depth, ay - dy * depth)) depth += 0.5 / px;
      if (depth >= far) depth = ring;
      cx = ax - dx * depth; cy = ay - dy * depth; radius = ring;
      capsule(hole, cx, cy, cx, cy, r);
    } else {
      radius = BOOKMARK_HALF / px;
      const reach = length / px - radius;
      capsule(tab, ax - dx * radius, ay - dy * radius, ax + dx * reach, ay + dy * reach, radius);
      cx = ax + (dx * reach) / 2; cy = ay + (dy * reach) / 2;
    }
    hookAt = { x: cx - left, y: cy - top, radius };
  }

  // Mapa de materiales: -1 vacío, 0..n color de la imagen, n+1 borde y argolla.
  // Todas las capas salen de las mismas líneas, así que sus orillas coinciden.
  // Un color casi igual al de la placa o el borde usa ese mismo filamento.
  const base = [o.plateColor, ...(o.stroke ? [o.strokeColor] : [])];
  const chosen = o.colors.map((color) => base.find((b) => dist2(toLab(hexToRgb(color)), toLab(hexToRgb(b))) < 0.12 ** 2) ?? color);
  const colors = [...new Set(chosen)];
  const rim = colors.length;
  const raw = new Int16Array(w * h).fill(-1);
  for (let i = 0; i < raw.length; i++) {
    if (hole[i]) continue;
    if (inArt[i]) raw[i] = colors.indexOf(chosen[labels[i]]);
    else if (body[i] || hook[i]) raw[i] = rim;
    else if (tab[i]) raw[i] = rim + 1; // sólo placa: la lengüeta queda delgada
  }
  let adjusted = 0; // parte de la pieza que cambió para poder imprimirse
  let fitted = raw;
  if (lineWidth) {
    // Se engrosa de claro a oscuro: en los empates ganan los trazos oscuros.
    const light = [...colors, o.stroke ? o.strokeColor : o.plateColor, o.plateColor].map((c) => toLab(hexToRgb(c))[0]);
    const order = light.map((_, i) => i).sort((a, b) => light[b] - light[a]);
    fitted = fitNozzle(raw, w, h, lineWidth / px, order);
    let changed = 0, total = 0;
    for (let i = 0; i < fitted.length; i++) {
      if (hole[i]) fitted[i] = -1;
      if (raw[i] >= 0) total++;
      if (raw[i] !== fitted[i]) changed++;
    }
    adjusted = total ? changed / total : 0;
  }
  const map = joinDiagonals(fitted, w, h);
  const plate = Uint8Array.from(map, (v) => (v >= 0 ? 1 : 0));
  const lines = vectorize(map, w, h);
  const outline = (inside) => lines.filter((c) => inside(c.a) !== inside(c.b)).map((c) => c.points);

  const rimColor = o.stroke ? o.strokeColor : o.plateColor;
  const rimHeight = o.stroke ? o.strokeThickness : o.imageThickness;
  const layers = [
    { name: "Placa", color: o.plateColor, lines: outline((m) => m >= 0), z0: 0, z1: o.plateThickness },
    { name: "Borde", color: rimColor, lines: outline((m) => m === rim), z0: o.plateThickness, z1: o.plateThickness + rimHeight },
    // Colores que terminan en el mismo filamento forman una sola pieza.
    ...colors.map((color, i) => ({
      name: "Color " + color, color, lines: outline((m) => m === i),
      z0: o.plateThickness, z1: o.plateThickness + o.imageThickness,
    })),
  ];

  const parts = layers
    .map((l) => ({ name: l.name, color: l.color.toLowerCase(), lines: l.lines, mesh: extrude(l.lines, h, px, l.z0, l.z1) }))
    .filter((p) => p.mesh.triangles.length);
  const height = Math.max(o.plateThickness + rimHeight, o.plateThickness + o.imageThickness);

  // Boca abajo: giro de 180° sobre el eje Y, así la cara queda contra la cama.
  if (o.facedown) {
    for (const { mesh } of parts) {
      for (let i = 0; i < mesh.vertices.length; i += 3) {
        mesh.vertices[i] = w * px - mesh.vertices[i];
        mesh.vertices[i + 2] = height - mesh.vertices[i + 2];
      }
    }
  }

  let minX = w, maxX = 0, minY = h, maxY = 0;
  for (let i = 0; i < plate.length; i++) {
    if (!plate[i]) continue;
    const x = i % w, y = Math.floor(i / w);
    minX = Math.min(minX, x); maxX = Math.max(maxX, x); minY = Math.min(minY, y); maxY = Math.max(maxY, y);
  }
  return {
    parts, height, px, left, top, hookAt, plate, w, h, adjusted,
    bounds: { minX: minX - left, minY: minY - top, maxX: maxX + 1 - left, maxY: maxY + 1 - top }, // respecto a la imagen
    pieces: countPieces(plate, w),
    widthMm: Math.max(0, maxX - minX + 1) * px,
    heightMm: Math.max(0, maxY - minY + 1) * px,
  };
}

// ── Exportación ────────────────────────────────────────────────────────────

export function toSTL(parts) {
  const total = parts.reduce((n, p) => n + p.mesh.triangles.length / 3, 0);
  const view = new DataView(new ArrayBuffer(84 + total * 50));
  view.setUint32(80, total, true);
  let at = 84;
  for (const { mesh: { vertices: v, triangles: t } } of parts) {
    for (let i = 0; i < t.length; i += 3) {
      const [a, b, c] = [t[i] * 3, t[i + 1] * 3, t[i + 2] * 3];
      const u = [0, 1, 2].map((k) => v[b + k] - v[a + k]), s = [0, 1, 2].map((k) => v[c + k] - v[a + k]);
      const n = [u[1] * s[2] - u[2] * s[1], u[2] * s[0] - u[0] * s[2], u[0] * s[1] - u[1] * s[0]];
      const len = Math.hypot(...n) || 1;
      const values = [...n.map((x) => x / len), v[a], v[a + 1], v[a + 2], v[b], v[b + 1], v[b + 2], v[c], v[c + 1], v[c + 2]];
      values.forEach((value, k) => view.setFloat32(at + k * 4, value, true));
      at += 50;
    }
  }
  return new Uint8Array(view.buffer);
}

const CRC = Array.from({ length: 256 }, (_, n) => {
  for (let k = 0; k < 8; k++) n = n & 1 ? 0xedb88320 ^ (n >>> 1) : n >>> 1;
  return n >>> 0;
});

// ZIP sin compresión, suficiente para un 3MF.
export function zip(files) {
  const enc = new TextEncoder();
  const chunks = [], directory = [];
  let offset = 0;
  const header = (size, fields) => {
    const view = new DataView(new ArrayBuffer(size));
    for (const [at, bytes, value] of fields) bytes === 2 ? view.setUint16(at, value, true) : view.setUint32(at, value, true);
    return new Uint8Array(view.buffer);
  };
  for (const [path, text] of Object.entries(files)) {
    const name = enc.encode(path), data = enc.encode(text);
    let crc = 0xffffffff;
    for (const byte of data) crc = CRC[(crc ^ byte) & 255] ^ (crc >>> 8);
    crc = (crc ^ 0xffffffff) >>> 0;
    const common = (base) => [[base, 4, crc], [base + 4, 4, data.length], [base + 8, 4, data.length], [base + 12, 2, name.length]];
    const local = header(30, [[0, 4, 0x04034b50], [4, 2, 20], [12, 2, 33], ...common(14)]);
    directory.push(header(46, [[0, 4, 0x02014b50], [4, 2, 20], [6, 2, 20], [14, 2, 33], ...common(16), [42, 4, offset]]), name);
    chunks.push(local, name, data);
    offset += local.length + name.length + data.length;
  }
  const dirSize = directory.reduce((n, c) => n + c.length, 0);
  const count = Object.keys(files).length;
  const end = header(22, [[0, 4, 0x06054b50], [8, 2, count], [10, 2, count], [12, 4, dirSize], [16, 4, offset]]);
  const all = [...chunks, ...directory, end];
  const out = new Uint8Array(all.reduce((n, c) => n + c.length, 0));
  let at = 0;
  for (const c of all) { out.set(c, at); at += c.length; }
  return out;
}

// Código de inicio del perfil "Bambu PLA Basic @BBL A1", tal como lo guarda Bambu Studio.
const START_GCODE = "; filament start gcode\n{if  (bed_temperature[current_extruder] >55)||(bed_temperature_initial_layer[current_extruder] >55)}M106 P3 S200\n{elsif(bed_temperature[current_extruder] >50)||(bed_temperature_initial_layer[current_extruder] >50)}M106 P3 S150\n{elsif(bed_temperature[current_extruder] >45)||(bed_temperature_initial_layer[current_extruder] >45)}M106 P3 S50\n{endif}\n\n{if activate_air_filtration[current_extruder] && support_air_filtration}\nM106 P3 S{during_print_exhaust_fan_speed_num[current_extruder]} \n{endif}";

// 3MF con una pieza por capa/color y su número de filamento. Imita la estructura de
// Bambu Studio (piezas en 3D/Objects): sin ella el programa no lee los colores, y
// con la etiqueta "Application" pero sin esta estructura se cierra al abrirlo.
export function to3MF(parts, nozzle = 0.4) {
  // Nombres de los perfiles de Bambu Studio para la A1 con cada boquilla.
  const suffix = nozzle === 0.4 ? "" : ` ${nozzle} nozzle`;
  const layer = { 0.2: "0.10", 0.4: "0.20", 0.6: "0.30", 0.8: "0.40" }[nozzle];
  const filament = `Bambu PLA Basic @BBL A1${nozzle === 0.2 ? suffix : ""}`;
  const colors = [...new Set(parts.map((p) => p.color))];
  const fixed = (n) => +n.toFixed(4);
  const assembly = parts.length + 1;
  const span = [[Infinity, -Infinity], [Infinity, -Infinity]];
  for (const { mesh: { vertices } } of parts) {
    for (let i = 0; i < vertices.length; i += 3) {
      for (const k of [0, 1]) { span[k][0] = Math.min(span[k][0], vertices[i + k]); span[k][1] = Math.max(span[k][1], vertices[i + k]); }
    }
  }
  const [tx, ty] = span.map(([lo, hi]) => fixed(128 - (lo + hi) / 2));
  const uuid = (n, kind) => `${String(n).padStart(8, "0")}-${kind}-4000-8000-000000000000`;
  const xml = '<?xml version="1.0" encoding="UTF-8"?>\n';
  const open = '<model unit="millimeter" xml:lang="en-US" xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02" xmlns:p="http://schemas.microsoft.com/3dmanufacturing/production/2015/06" requiredextensions="p">';
  const relationship = (target) => `${xml}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Target="${target}" Id="rel-1" Type="http://schemas.microsoft.com/3dmanufacturing/2013/01/3dmodel"/></Relationships>`;

  const objects = parts.map((p, i) => {
    const { vertices: v, triangles: t } = p.mesh;
    const vs = [], ts = [];
    for (let k = 0; k < v.length; k += 3) vs.push(`<vertex x="${fixed(v[k])}" y="${fixed(v[k + 1])}" z="${fixed(v[k + 2])}"/>`);
    for (let k = 0; k < t.length; k += 3) ts.push(`<triangle v1="${t[k]}" v2="${t[k + 1]}" v3="${t[k + 2]}"/>`);
    return `<object id="${i + 1}" p:uuid="${uuid(i + 1, "0001")}" type="model"><mesh><vertices>${vs.join("")}</vertices><triangles>${ts.join("")}</triangles></mesh></object>`;
  });
  const main = `${xml}${open}
<metadata name="Application">BambuStudio-01.07.04.52</metadata>
<resources>
<object id="${assembly}" p:uuid="${uuid(assembly, "0002")}" type="model"><components>${parts.map((_, i) => `<component p:path="/3D/Objects/llavero.model" objectid="${i + 1}" p:uuid="${uuid(i + 1, "0003")}"/>`).join("")}</components></object>
</resources>
<build p:uuid="${uuid(assembly, "0004")}"><item objectid="${assembly}" p:uuid="${uuid(assembly, "0005")}" transform="1 0 0 0 1 0 0 0 1 ${tx} ${ty} 0" printable="1"/></build>
</model>`;
  const settings = `${xml}<config><object id="${assembly}"><metadata key="name" value="Llavero"/><metadata key="extruder" value="1"/>
${parts.map((p, i) => `<part id="${i + 1}" subtype="normal_part"><metadata key="name" value="${p.name}"/><metadata key="extruder" value="${colors.indexOf(p.color) + 1}"/></part>`).join("\n")}
</object></config>`;

  return zip({
    "[Content_Types].xml": `${xml}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="model" ContentType="application/vnd.ms-package.3dmanufacturing-3dmodel+xml"/></Types>`,
    "_rels/.rels": relationship("/3D/3dmodel.model"),
    "3D/3dmodel.model": main,
    "3D/_rels/3dmodel.model.rels": relationship("/3D/Objects/llavero.model"),
    "3D/Objects/llavero.model": `${xml}${open}<resources>${objects.join("\n")}</resources><build/></model>`,
    "Metadata/model_settings.config": settings,
    // Mínimo que Bambu Studio exige para abrirlo con colores; con menos claves se cierra.
    // La impresora se puede cambiar después en el programa.
    "Metadata/project_settings.config": JSON.stringify({
      filament_colour: colors.map((c) => c.toUpperCase()),
      filament_settings_id: colors.map(() => filament),
      filament_diameter: colors.map(() => "1.75"),
      filament_is_support: colors.map(() => "0"),
      filament_start_gcode: colors.map(() => START_GCODE), // sin esto no lamina con más de 5
      printer_settings_id: `Bambu Lab A1 ${nozzle} nozzle`,
      print_settings_id: `${layer}mm Standard @BBL A1${suffix}`,
      nozzle_diameter: [String(nozzle)],
      printable_height: "256",
    }),
  });
}
