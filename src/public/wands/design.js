// Catálogo del taller de varitas: formas, secciones, materiales, detalles y plantillas.

export const PART_IDS = ["pommel", "handle", "guard", "shaft"];
export const PART_LABELS = { pommel: "Pomo", handle: "Mango", guard: "Guarda", shaft: "Asta" };
export const LIMITS = { total: [150, 450], pommel: [6, 60], handle: [30, 180], guard: [4, 60], radius: [1.5, 20], shaftMin: 60 };

// Perfil: nodos [t, radio en mm, esquina] con t de 0 (abajo) a 1 (arriba de la pieza).
const p = (name, ...nodes) => ({ name, nodes: nodes.map(([t, r, corner]) => [t, r, corner ? 1 : 0]) });

export const PRESETS = {
  pommel: [
    p("Bellota", [0, 6], [0.2, 10.5], [0.55, 11], [0.72, 9, 1], [0.8, 10.5], [1, 9.5]),
    p("Moneda", [0, 9, 1], [0.15, 11], [0.45, 11, 1], [0.55, 9, 1], [1, 9.5]),
    p("Perla", [0, 5], [0.2, 9], [0.5, 10.5], [0.78, 8.5], [1, 9]),
    p("Campana", [0, 12, 1], [0.15, 12], [0.4, 10], [0.7, 9], [1, 9.5]),
    p("Brote", [0, 4], [0.25, 7], [0.55, 9.5], [0.8, 8], [1, 9]),
    p("Corona", [0, 5], [0.2, 11, 1], [0.35, 8, 1], [0.6, 11, 1], [0.75, 8.5], [1, 9.5]),
    p("Collar redondo", [0, 5], [0.25, 8], [0.45, 10, 1], [0.6, 7.5, 1], [0.8, 10], [1, 9]),
    p("Doble cuenta", [0, 5], [0.22, 10.1], [0.45, 7, 1], [0.72, 10], [1, 8.5]),
  ],
  handle: [
    p("Palma", [0, 9.5], [0.3, 11], [0.65, 10], [1, 9]),
    p("Carrete", [0, 9], [0.15, 9], [0.5, 7], [0.85, 9], [1, 8.5]),
    p("Junco", [0, 9], [0.5, 9.5], [1, 9]),
    p("Cuentas", [0, 9.5], [0.17, 10.5], [0.33, 9, 1], [0.5, 10.5], [0.67, 9, 1], [0.83, 10.5], [1, 9]),
    p("Entallado", [0, 9], [0.45, 7], [1, 9]),
    p("Cónico largo", [0, 10.1], [1, 9]),
    p("Talle entallado", [0, 9], [0.3, 7.4], [0.7, 8.4], [1, 9]),
    p("Talle acanalado", [0, 9.95], [0.08, 9, 1], [0.92, 9.4, 1], [1, 9]),
  ],
  guard: [
    p("Collar", [0, 8], [0.2, 11, 1], [0.8, 11, 1], [1, 7]),
    p("Pétalo", [0, 7], [0.45, 11], [0.75, 9], [1, 7]),
    p("Puño", [0, 10, 1], [0.6, 10, 1], [1, 7]),
    p("Nudo", [0, 7], [0.3, 10.5], [0.5, 8], [0.7, 10.5], [1, 7]),
    p("Cuello", [0, 9], [0.5, 7], [1, 7.5]),
    p("Corona", [0, 8], [0.3, 9], [0.75, 12, 1], [0.85, 8, 1], [1, 7]),
    p("Anillo redondo", [0, 7], [0.25, 10], [0.5, 11], [0.75, 10], [1, 7]),
    p("Doble aro", [0, 7], [0.25, 10.6], [0.5, 8, 1], [0.75, 10.6], [1, 7]),
  ],
  shaft: [
    p("Cónica", [0, 7], [0.5, 4], [1, 1.4]),
    p("Bastón", [0, 7], [0.1, 4.5], [1, 2.5]),
    p("Aguja", [0, 7], [0.12, 4], [0.4, 2.4], [1, 1.2]),
    p("Bambú", [0, 7], [0.24, 4.5], [0.26, 5.5, 1], [0.28, 4.3], [0.53, 3.6], [0.55, 4.6, 1], [0.57, 3.4], [0.8, 2.6], [0.82, 3.6, 1], [0.84, 2.4], [1, 2]),
    p("Abultada", [0, 6], [0.3, 8], [0.65, 4], [1, 1.6]),
    p("Cónica larga", [0, 7.1], [1, 1.4]),
    p("Talle entallado", [0, 7], [0.25, 3], [0.55, 4], [1, 1.4]),
    p("Talle acanalado", [0, 7], [0.1, 5, 1], [0.9, 3, 1], [1, 1.4]),
  ],
};

export const SECTIONS = {
  circle: "Círculo", square: "Cuadrada redonda", oval: "Óvalo", diamond: "Diamante",
  lobes: "Tres lóbulos", points: "Cuatro puntas", flutes: "Seis canales", custom: "Personalizada",
};

export const MATERIALS = {
  Madera: [["Negro nogal", "#4F3F24"], ["Palo de rosa", "#4C241C"], ["Café arcilla", "#995F11"], ["Abeto blanco", "#918669"], ["Abedul", "#D6CCA3"], ["Ocre", "#C98935"]],
  Metal: [["Oro", "#E4BD68"], ["Plata", "#A6A9AA"], ["Azul cobalto", "#39699E"], ["Verde óxido", "#1D7C6A"], ["Champaña", "#B39B84"], ["Cobre", "#AA6443"], ["Gris hierro", "#43403D"]],
  Básico: [["Blanco jade", "#FFFFFF"], ["Negro", "#000000"], ["Gris", "#8E9089"], ["Rojo", "#C12E1F"], ["Naranja", "#FF6A13"], ["Amarillo", "#F4EE2A"], ["Verde", "#00AE42"], ["Cian", "#0086D6"], ["Azul", "#0A2989"], ["Morado", "#5E43B7"], ["Turquesa", "#00B1B7"]],
};

export const TEXTURES = { smooth: "Lisa", wood: "Veta de madera", bark: "Corteza", stone: "Piedra", marble: "Mármol", brushed: "Metal cepillado", leather: "Cuero" };

const ALL = ["pommel", "handle", "guard", "shaft"];
export const PATTERNS = {
  none: ["Ninguno", ALL],
  roots: ["Raíces bifurcadas", ALL],
  sunburst: ["Destello deco", ALL],
  tracery: ["Tracería lunar", ALL],
  vine: ["Enredadera dorada", ["handle", "shaft"]],
  turned: ["Oro torneado", ["pommel", "guard"]],
  knurl: ["Moleteado diamante", ["handle"]],
  serpent: ["Serpiente", ["handle"]],
  koi: ["Pez koi", ["handle"]],
  fox: ["Zorro", ["handle"]],
  owl: ["Búho", ["handle"]],
  twist: ["Raíz torcida", ["handle"]],
  braid: ["Trenzado", ["handle"]],
  faceted: ["Facetado", ALL],
  crystal: ["Facetas de cristal", ["handle", "shaft"]],
  spiral: ["Espiral en relieve", ["handle", "shaft"]],
  filigree: ["Filigrana de oro", ["handle", "shaft"]],
  ribbon: ["Listón de oro", ["handle", "shaft"]],
  grooves: ["Estrías en espiral", ["handle", "shaft"]],
  leaf: ["Hojas y enredadera", ["handle", "shaft"]],
  tide: ["Marea", ["handle", "shaft"]],
  fluted: ["Acanalado", ALL],
  bands: ["Bandas metálicas", ["pommel", "guard"]],
  starguard: ["Guarda estrella", ["pommel", "guard"]],
  starinlay: ["Estrella incrustada", ["pommel", "guard"]],
  orb: ["Orbe enmarcado", ["guard"]],
};

export const DEFAULT_TEXTURE = { type: "wood", scale: 1, contrast: 0.65, raise: 0.17, sheen: 0.26, fine: 0.65, cracks: 0.07, seed: 7 };

const part = (preset, color, extra = {}) => ({
  preset, nodes: null, material: "Madera", color, pattern: "none", carving: true, amount: 1, darken: true,
  section: "circle", custom: [1, 1, 1, 1, 1, 1, 1, 1], detail: 1, turns: 1, rotation: 0, reach: 0.32, ...extra,
});

export function baseDesign() {
  return {
    name: "Zarza", total: 350.5, lengths: { pommel: 18.5, handle: 90, guard: 14.5 },
    parts: { pommel: part(0, "#995F11"), handle: part(0, "#995F11"), guard: part(1, "#995F11"), shaft: part(0, "#995F11") },
    tip: { on: false, color: "#E4BD68", length: 10 },
    textures: Object.fromEntries(PART_IDS.map((id) => [id, { ...DEFAULT_TEXTURE }])),
    strokes: [],
  };
}

// Una plantilla: preajuste, color, detalle y sección por pieza, más la textura común.
function starter(name, note, pieces, texture = {}, tip) {
  const design = baseDesign();
  design.name = name;
  PART_IDS.forEach((id, i) => {
    const [preset, color, pattern = "none", section = "circle", extra = {}] = pieces[i];
    Object.assign(design.parts[id], { preset, color, pattern, section, ...extra });
    Object.assign(design.textures[id], texture);
  });
  if (tip) design.tip = { on: true, color: tip, length: 10 };
  return { name, note, design };
}

const metal = { type: "brushed", cracks: 0, raise: 0.05, contrast: 0.2, fine: 0.2 };
const smooth = { type: "smooth", cracks: 0, raise: 0, contrast: 0, fine: 0 };
const GOLD = "#E4BD68";

export const STARTERS = [
  starter("Zarza", "Raíz torcida en madera", [[0, "#995F11"], [0, "#995F11", "twist"], [1, "#995F11", "turned"], [0, "#995F11"]]),
  starter("Verdor", "Palo de rosa y oro", [[2, GOLD], [1, "#4C241C", "roots"], [0, GOLD], [0, "#4C241C"]]),
  starter("Tinta", "Torneada en grafito", [[1, "#43403D"], [2, "#43403D", "none"], [2, "#43403D", "bands"], [1, "#43403D"]], metal),
  starter("Esterlina", "Plata moleteada", [[7, "#FFFFFF"], [2, "#A6A9AA", "knurl"], [6, "#FFFFFF"], [0, "#43403D"]], metal),
  starter("Sauco", "Madera vieja con raíces", [[2, "#4C241C"], [3, "#4C241C", "roots"], [4, "#4C241C"], [4, "#4C241C"]], { type: "bark", raise: 0.3 }),
  starter("Aurelio", "Ónix y latón", [[5, GOLD], [5, "#000000", "filigree"], [2, GOLD, "bands"], [1, "#43403D", "spiral", "circle", { reach: 0.3 }]], smooth),
  starter("Véspera", "Azul con tracería", [[2, "#FFFFFF"], [4, "#0A2989", "tracery"], [3, "#39699E"], [2, "#0A2989", "vine"]], smooth),
  starter("Marfil", "Hueso trenzado", [[4, "#FFFFFF"], [3, "#FFFFFF", "braid"], [6, "#D6CCA3"], [0, "#D6CCA3"]], smooth),
  starter("Obsidiana", "Cristal ahumado", [[4, "#43403D", "faceted"], [0, "#000000", "crystal"], [3, "#D6CCA3"], [5, "#43403D"]], metal),
  starter("Jade", "Verde con estrella", [[1, GOLD], [5, "#1D7C6A", "fluted"], [0, GOLD, "starguard"], [0, "#1D7C6A"]], smooth),
  starter("Arboleda", "Nogal con ribete dorado", [[2, "#4F3F24"], [0, "#4F3F24", "twist"], [3, "#D6CCA3"], [4, "#918669", "filigree"]], { type: "bark" }),
  starter("Lucero", "Blanca estrellada", [[4, "#FFFFFF"], [1, "#FFFFFF", "grooves"], [0, "#43403D", "starguard"], [5, "#FFFFFF"]], smooth),
  starter("Eclipse", "Negra con destellos", [[2, GOLD], [5, "#000000", "ribbon"], [4, GOLD], [2, "#000000"]], smooth, GOLD),
  starter("Marea", "Vidrio de mar y cobre", [[7, "#AA6443"], [4, "#00B1B7", "tide"], [2, "#AA6443", "bands"], [4, "#00B1B7"]], smooth),
  starter("Sierpe", "Serpiente enroscada", [[1, GOLD], [2, "#000000", "serpent"], [4, GOLD], [5, "#1D7C6A"]], smooth),
  starter("Estanque", "Koi sobre turquesa", [[2, "#FFFFFF"], [2, "#00B1B7", "koi"], [2, "#AA6443"], [2, "#00B1B7", "tide"]], smooth),
  starter("Brasa", "Zorro de fuego", [[0, "#AA6443"], [2, "#4C241C", "fox"], [1, "#AA6443"], [0, "#4C241C"]], { type: "wood", cracks: 0 }),
  starter("Pluma", "Búho de medianoche", [[2, "#FFFFFF"], [2, "#5E43B7", "owl"], [4, "#FFFFFF"], [2, "#5E43B7", "spiral"]], smooth),
];
