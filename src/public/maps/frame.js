// Catálogo del marco: perfiles del borde, texturas de la cara y estilos prearmados.

const smooth = (t) => t * t * (3 - 2 * t);
const arc = (t) => Math.sqrt(Math.max(0, 1 - (1 - t) ** 2));

// Altura relativa (0 a 1) según t: 0 en el borde interior, 1 en el exterior.
export const EDGES = {
  flat: { label: "Plano", z: () => 1 },
  chamfer: { label: "Chaflán", z: (t) => Math.min(1, 0.4 + Math.min(t, 1 - t) * 4) },
  rounded: { label: "Redondeado", z: (t) => 0.3 + 0.7 * arc(Math.min(1, Math.min(t, 1 - t) * 3)) },
  stepped: { label: "Escalonado", z: (t) => (t < 0.33 ? 0.45 : t < 0.66 ? 0.72 : 1) },
  cove: { label: "Cóncavo", z: (t) => (t < 0.6 ? 1 - 0.7 * arc(t / 0.6) : 1) },
  bevel: { label: "Bisel", pro: true, z: (t) => 0.2 + 0.8 * t },
  scoop: { label: "Cuchara", pro: true, z: (t) => 1 - 0.7 * Math.sin(Math.PI * t) },
  ogee: { label: "Gola", pro: true, z: (t) => 0.3 + 0.7 * smooth(t) },
  bead: { label: "Moldura", pro: true, z: (t) => (t < 0.3 ? 0.45 + 0.55 * Math.sin((Math.PI * t) / 0.3) : 0.6 + 0.4 * (t > 0.55)) },
  tiered: { label: "Niveles", pro: true, z: (t) => 0.3 + 0.175 * Math.min(4, Math.floor(t * 5)) },
};

const frac = (v) => v - Math.floor(v);
const hash = (x, y) => frac(Math.sin(x * 127.1 + y * 311.7) * 43758.5453);
const noise = (x, y) => {
  const i = Math.floor(x), j = Math.floor(y), u = smooth(x - i), v = smooth(y - j);
  return (hash(i, j) * (1 - u) + hash(i + 1, j) * u) * (1 - v) + (hash(i, j + 1) * (1 - u) + hash(i + 1, j + 1) * u) * v;
};
// Distancias a los dos puntos más cercanos de una rejilla desordenada.
function voronoi(x, y) {
  let a = 9, b = 9;
  for (let j = -1; j <= 1; j++) {
    for (let i = -1; i <= 1; i++) {
      const cx = Math.floor(x) + i, cy = Math.floor(y) + j;
      const d = Math.hypot(cx + hash(cx, cy) - x, cy + hash(cy, cx) - y);
      if (d < a) { b = a; a = d; } else if (d < b) b = d;
    }
  }
  return [a, b];
}

// Relieve de 0 (hundido) a 1 (alto) en función de la posición en mm.
export const TEXTURES = {
  smooth: { label: "Liso" },
  wood: { label: "Veta de madera", f: (x, y) => 0.5 + 0.5 * Math.sin(y * 1.9 + 3 * noise(x / 22, y / 6)) },
  lines: { label: "Líneas", f: (x, y) => (frac(y / 3.2) < 0.55 ? 1 : 0) },
  cracks: { label: "Grietas", f: (x, y) => { const [a, b] = voronoi(x / 7, y / 7); return b - a < 0.09 ? 0 : 1; } },
  hammered: { label: "Martillado", f: (x, y) => Math.min(1, voronoi(x / 5, y / 5)[0] * 1.4) },
  diamond: { label: "Diamante", f: (x, y) => Math.min(1, (Math.abs(frac((x + y) / 5) - 0.5) + Math.abs(frac((x - y) / 5) - 0.5)) * 1.4) },
  leaves: {
    label: "Hojas", pro: true,
    f: (x, y) => {
      const row = Math.floor(y / 6), u = frac(x / 10 + row / 2) - 0.5, v = frac(y / 6) - 0.5;
      const a = row % 2 ? 0.5 : -0.5, p = u * Math.cos(a) - v * 0.6 * Math.sin(a), q = u * Math.sin(a) + v * 0.6 * Math.cos(a);
      return (p / 0.45) ** 2 + (q / 0.17) ** 2 < 1 ? (Math.abs(q) < 0.02 ? 0.5 : 1) : 0;
    },
  },
  waves: { label: "Olas", pro: true, f: (x, y) => 0.5 + 0.5 * Math.sin((y + 2.2 * Math.sin(x / 4)) * 1.5) },
  honeycomb: {
    label: "Panal", pro: true,
    f: (x, y) => {
      const w = 6, h = w * Math.sqrt(3);
      const cell = (ox, oy) => { const u = (frac((x + ox) / w) - 0.5) * w, v = (frac((y + oy) / h) - 0.5) * h; return Math.max(Math.abs(u), Math.abs(u) / 2 + (Math.abs(v) * Math.sqrt(3)) / 2); };
      return Math.min(cell(0, 0), cell(w / 2, h / 2)) > w / 2 - 0.55 ? 0 : 1;
    },
  },
  brick: { label: "Ladrillo", pro: true, f: (x, y) => { const row = Math.floor(y / 4); return frac(y / 4) < 0.2 || frac(x / 9 + row / 2) < 0.09 ? 0 : 1; } },
  weave: {
    label: "Tejido", pro: true,
    f: (x, y) => {
      const odd = (Math.floor(x / 4) + Math.floor(y / 4)) % 2 !== 0;
      return frac((odd ? x : y) / 1.35) < 0.3 ? 0.15 : 0.5 + 0.5 * Math.sin(Math.PI * frac((odd ? y : x) / 4));
    },
  },
  stars: {
    label: "Estrellas", pro: true,
    f: (x, y) => {
      const i = Math.floor(x / 7), j = Math.floor(y / 7), u = x / 7 - i - 0.5, v = y / 7 - j - 0.5;
      const r = Math.hypot(u, v), t = Math.atan2(v, u) + hash(i, j) * 6.28;
      return r < 0.16 + 0.22 * Math.abs(Math.cos(t * 2.5)) ** 6 ? 1 : 0;
    },
  },
  svg: { label: "Tu SVG", pro: true },
};

// Textura a partir de una imagen rasterizada ({ w, h, mask }) repetida cada `tile` mm.
export const tiled = ({ w, h, mask }, tile = 14) => (x, y) =>
  mask[Math.min(h - 1, Math.floor((1 - frac(y / tile)) * h)) * w + Math.min(w - 1, Math.floor(frac(x / tile) * w))];

export const LOOKS = [
  { id: "gallery", label: "Galería", note: "Limpio y plano", edge: "flat", texture: "smooth", color: "#000000" },
  { id: "oak", label: "Roble", note: "Aspecto madera", edge: "flat", texture: "wood", color: "#6F5034" },
  { id: "modern", label: "Moderno", note: "Esquinas suaves", edge: "rounded", texture: "smooth", color: "#FFFFFF", soft: true },
  { id: "antique", label: "Antiguo", note: "Clásico, envejecido", edge: "cove", texture: "cracks", color: "#E4BD68" },
  { id: "botanical", label: "Botánico", note: "Guirnalda de hojas", edge: "chamfer", texture: "leaves", color: "#847D48", pro: true },
  { id: "ocean", label: "Océano", note: "Olas", edge: "rounded", texture: "waves", color: "#5B6579", pro: true },
  { id: "hive", label: "Colmena", note: "Panal", edge: "flat", texture: "honeycomb", color: "#E4BD68", pro: true },
  { id: "loft", label: "Loft", note: "Pared de ladrillo", edge: "flat", texture: "brick", color: "#9D2235", pro: true },
  { id: "baroque", label: "Barroco", note: "Gola y martillado", edge: "ogee", texture: "hammered", color: "#847D48", pro: true },
  { id: "deco", label: "Art Deco", note: "Líneas en niveles", edge: "tiered", texture: "smooth", color: "#000000", pro: true },
  { id: "linen", label: "Lino", note: "Tejido con moldura", edge: "bead", texture: "weave", color: "#F7E6DE", pro: true },
  { id: "starry", label: "Estelar", note: "Estrellas biseladas", edge: "bevel", texture: "stars", color: "#5B6579", pro: true },
];

export const FRAME_DEFAULTS = {
  on: false, look: "gallery", edge: "flat", texture: "smooth", soft: false, width: 15, thickness: 12,
  clearance: 0.3, back: true, backThickness: 3, hook: true, text: "",
};
