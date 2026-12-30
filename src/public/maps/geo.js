// Constantes y geografía básica del generador de mapas 3D.

// Coordenadas locales en metros, con el centro del área en el origen. `rotation` son los
// grados que se giró el marco sobre el mapa (sentido horario); aquí se deshacen.
export function projector({ lng, lat }, rotation = 0) {
  const kx = 111320 * Math.cos((lat * Math.PI) / 180), ky = 110540;
  const a = (rotation * Math.PI) / 180, c = Math.cos(a), s = Math.sin(a);
  return {
    toLocal(lon, la) {
      const x = (lon - lng) * kx, y = (la - lat) * ky;
      return [x * c - y * s, x * s + y * c];
    },
    toGeo(x, y) {
      return [lng + (x * c + y * s) / kx, lat + (-x * s + y * c) / ky];
    },
  };
}

const ring = (n, fn) => Array.from({ length: n }, (_, i) => fn((i / n) * Math.PI * 2));

// Centra los puntos en su caja y los escala para que el lado mayor mida 1.
export function normalize(points) {
  const xs = points.map((p) => p[0]), ys = points.map((p) => p[1]);
  const [x0, x1, y0, y1] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
  const span = Math.max(x1 - x0, y1 - y0) || 1;
  return points.map(([x, y]) => [(x - (x0 + x1) / 2) / span, (y - (y0 + y1) / 2) / span]);
}

// Formas del área, en sentido antihorario y dentro de un cuadro de lado 1.
export function shapePoints(name, custom) {
  if (name === "round") return ring(96, (t) => [Math.cos(t) / 2, Math.sin(t) / 2]);
  if (name === "triangle") return normalize([[-1, 0], [1, 0], [0, Math.sqrt(3)]]);
  if (name === "hexagon") return ring(6, (t) => [Math.cos(t) / 2, Math.sin(t) / 2]);
  if (name === "heart") {
    return normalize(ring(96, (t) => [
      16 * Math.sin(t) ** 3,
      13 * Math.cos(t) - 5 * Math.cos(2 * t) - 2 * Math.cos(3 * t) - Math.cos(4 * t),
    ]).reverse());
  }
  if (name === "star") {
    return normalize(Array.from({ length: 10 }, (_, i) => {
      const t = Math.PI / 2 + (i * Math.PI) / 5, r = i % 2 ? 0.46 : 1;
      return [r * Math.cos(t), r * Math.sin(t)];
    }));
  }
  if (name === "custom" && custom?.length >= 3) return signedArea(custom) < 0 ? [...custom].reverse() : custom;
  return [[-0.5, -0.5], [0.5, -0.5], [0.5, 0.5], [-0.5, 0.5]];
}

export function signedArea(points) {
  let sum = 0;
  for (let i = 0; i < points.length; i++) {
    const [x1, y1] = points[i], [x2, y2] = points[(i + 1) % points.length];
    sum += x1 * y2 - x2 * y1;
  }
  return sum / 2;
}

export const PRINTERS = {
  "A1 mini": { bed: [180, 180, 180], machine: "Bambu Lab A1 mini", tag: "A1M" },
  A1: { bed: [256, 256, 256], machine: "Bambu Lab A1", tag: "A1" },
  P1S: { bed: [256, 256, 256], machine: "Bambu Lab P1S", tag: "X1C", filamentTag: "X1C" },
  "X1 Carbon": { bed: [256, 256, 256], machine: "Bambu Lab X1 Carbon", tag: "X1C" },
  P2S: { bed: [256, 256, 256], machine: "Bambu Lab P2S", tag: "P2S" },
  H2S: { bed: [340, 320, 340], machine: "Bambu Lab H2S", tag: "H2S" },
  H2D: { bed: [350, 320, 325], machine: "Bambu Lab H2D", tag: "H2D" },
};

export const PALETTES = {
  "Bambu PLA Basic": [
    ["Jade White", "#FFFFFF"], ["Black", "#000000"], ["Silver", "#A6A9AA"], ["Gray", "#8E9089"], ["Light Gray", "#D1D3D5"],
    ["Dark Gray", "#545454"], ["Red", "#C12E1F"], ["Beige", "#F7E6DE"], ["Magenta", "#EC008C"], ["Pink", "#F55A74"],
    ["Hot Pink", "#F5547C"], ["Maroon Red", "#9D2235"], ["Orange", "#FF6A13"], ["Pumpkin Orange", "#FF9016"],
    ["Yellow", "#F4EE2A"], ["Gold", "#E4BD68"], ["Sunflower Yellow", "#FEC600"], ["Bambu Green", "#00AE42"],
    ["Mistletoe Green", "#3F8E43"], ["Bright Green", "#BECF00"], ["Blue", "#0A2989"], ["Blue Grey", "#5B6579"],
    ["Cyan", "#0086D6"], ["Cobalt Blue", "#0056B8"], ["Turquoise", "#00B1B7"], ["Purple", "#5E43B7"],
    ["Indigo Purple", "#482960"], ["Brown", "#9D432C"], ["Bronze", "#847D48"], ["Cocoa Brown", "#6F5034"],
  ],
  "Bambu PLA Pure": [["Pure White", "#FEFEFE"], ["Pure Black", "#101010"], ["Pure Blue", "#A8D8EA"], ["Pure Pink", "#F8CDDA"], ["Pure Orange", "#FFB878"]],
};

export const LAYERS = {
  terrain: { label: "Terreno", color: "#FFFFFF" },
  landmarks: { label: "Edificios principales", color: "#FFFFFF" },
  buildings: { label: "Edificios pequeños", color: "#FFFFFF" },
  roads: { label: "Calles", color: "#000000" },
  trees: { label: "Árboles", color: "#3F8E43" },
  grass: { label: "Pasto y parques", color: "#3F8E43" },
  water: { label: "Agua", color: "#0086D6" },
  shapes: { label: "Figuras", color: "#C12E1F" },
  frame: { label: "Marco", color: "#000000" },
  text: { label: "Texto del marco", color: "#E4BD68" },
};

// Anchos reales aproximados en metros por tipo de calle.
export const ROAD_TYPES = {
  main: { label: "Avenidas principales", width: 14 },
  local: { label: "Calles locales", width: 8 },
  service: { label: "Calles de servicio", width: 4.5 },
  path: { label: "Banquetas y ciclovías", width: 2.5 },
};
