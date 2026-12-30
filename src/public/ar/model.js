// Archivo de impresión (STL o 3MF) a GLB para realidad aumentada. Sin DOM, para poder probarlo.
// Cada pieza es { object, color, pos }: triángulos sueltos en milímetros, con Z hacia arriba.

const DEFAULT_COLOR = "#b8bcc2";
const UNIT_MM = { micron: 0.001, millimeter: 1, centimeter: 10, inch: 25.4, foot: 304.8, meter: 1000 };
// Arriba de esto el celular batalla: se simplifica.
export const MAX_TRIANGLES = 150_000;

// ── STL ────────────────────────────────────────────────────────────────────

export function readSTL(bytes, color = DEFAULT_COLOR) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const count = bytes.length >= 84 ? view.getUint32(80, true) : 0;
  let pos;
  if (count && bytes.length === 84 + count * 50) {
    pos = new Float32Array(count * 9);
    for (let i = 0; i < count; i++) {
      for (let k = 0; k < 9; k++) pos[i * 9 + k] = view.getFloat32(84 + i * 50 + 12 + k * 4, true);
    }
  } else {
    const text = new TextDecoder().decode(bytes);
    const values = [];
    for (const m of text.matchAll(/^\s*vertex\s+(\S+)\s+(\S+)\s+(\S+)/gm)) values.push(+m[1], +m[2], +m[3]);
    pos = Float32Array.from(values.slice(0, values.length - (values.length % 9)));
  }
  if (!pos.length) throw new Error("El STL no tiene triángulos.");
  return [{ object: "Modelo", color, pos }];
}

// ── 3MF ────────────────────────────────────────────────────────────────────

const ENTITY = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };
const unescapeXml = (text) => text.replace(/&(#x[0-9a-f]+|#\d+|\w+);/gi, (all, e) =>
  e[0] === "#" ? String.fromCodePoint(e[1] === "x" ? parseInt(e.slice(2), 16) : +e.slice(1)) : ENTITY[e] ?? all);

const attrs = (text) => {
  const out = {};
  for (const m of text.matchAll(/([\w:]+)\s*=\s*"([^"]*)"/g)) out[m[1]] = m[2];
  return out;
};

// Elementos <tag …>contenido</tag> o <tag …/> (ninguno de los que se leen se anida en sí mismo).
function* elements(xml, tag) {
  for (const m of xml.matchAll(new RegExp(`<(?:\\w+:)?${tag}(?=[\\s/>])([^>]*?)(?:/>|>([\\s\\S]*?)</(?:\\w+:)?${tag}>)`, "g"))) {
    yield { at: attrs(m[1]), body: m[2] ?? "" };
  }
}

const hex = (value) => (/^#[0-9a-f]{6}/i.test(value ?? "") ? value.slice(0, 7).toLowerCase() : null);

// Código con que Bambu pinta un triángulo entero con el filamento n (índice n-1).
const PAINT = ["4", "8", "0C", "1C", "2C", "3C", "4C", "5C", "6C", "7C", "8C", "9C", "AC", "BC", "CC", "DC"];

const matrix = (text) => (text ? text.trim().split(/\s+/).map(Number) : null);

function transform(pos, m) {
  if (!m) return;
  for (let i = 0; i < pos.length; i += 3) {
    const x = pos[i], y = pos[i + 1], z = pos[i + 2];
    for (let k = 0; k < 3; k++) pos[i + k] = x * m[k] + y * m[3 + k] + z * m[6 + k] + m[9 + k];
  }
}

/** `unzip` es unzipSync de fflate. */
export function read3MF(bytes, unzip) {
  let files;
  try {
    files = unzip(bytes, { filter: (f) => /\.(model|config)$/i.test(f.name) });
  } catch {
    throw new Error("No se pudo abrir el 3MF.");
  }
  const decoder = new TextDecoder();
  const read = (path) => {
    const data = files[path.replace(/^\//, "")];
    return data ? decoder.decode(data) : "";
  };

  let filaments = [];
  try {
    filaments = JSON.parse(read("Metadata/project_settings.config")).filament_colour?.map(hex) ?? [];
  } catch {}

  // Qué filamento usa cada objeto y cada parte (formato Bambu / Orca).
  const extruderOf = (xml) => [...elements(xml, "metadata")].find((e) => e.at.key === "extruder")?.at.value;
  const nameOf = (xml) => [...elements(xml, "metadata")].find((e) => e.at.key === "name")?.at.value;
  const settings = new Map();
  for (const { at, body } of elements(read("Metadata/model_settings.config"), "object")) {
    const parts = new Map();
    for (const part of elements(body, "part")) parts.set(part.at.id, { extruder: extruderOf(part.body), subtype: part.at.subtype });
    const own = body.replace(/<part[\s\S]*?<\/part>/g, "");
    settings.set(at.id, { extruder: extruderOf(own), name: nameOf(own), parts });
  }

  // Cada archivo .model trae sus propios ids.
  const models = new Map();
  const load = (path) => {
    if (models.has(path)) return models.get(path);
    const xml = read(path);
    if (!xml) throw new Error("Al 3MF le falta una parte del modelo.");
    const palettes = new Map();
    for (const tag of ["basematerials", "colorgroup"]) {
      for (const { at, body } of elements(xml, tag)) {
        palettes.set(at.id, [...elements(body, tag === "basematerials" ? "base" : "color")].map((e) => hex(e.at.displaycolor ?? e.at.color)));
      }
    }
    const objects = new Map();
    for (const { at, body } of elements(xml, "object")) objects.set(at.id, { at, body });
    const unit = /<model[^>]*\bunit="(\w+)"/.exec(xml)?.[1];
    const model = { xml, objects, palettes, scale: UNIT_MM[unit] ?? 1 };
    models.set(path, model);
    return model;
  };

  const rootPath = "3D/3dmodel.model";
  const out = [];

  // Junta las mallas de un objeto y de sus componentes, separadas por color.
  function walk(path, id, config, extruder, depth) {
    const model = load(path);
    const object = model.objects.get(id);
    if (!object || depth > 8) return [];
    const components = [...elements(object.body, "component")];
    if (components.length) {
      return components.flatMap(({ at }) => {
        const part = config?.parts.get(at.objectid);
        if (part?.subtype && part.subtype !== "normal_part") return [];
        const pieces = walk(at["p:path"]?.replace(/^\//, "") ?? path, at.objectid, config, part?.extruder ?? extruder, depth + 1);
        const m = matrix(at.transform);
        for (const piece of pieces) transform(piece.pos, m);
        return pieces;
      });
    }
    const vertices = [];
    for (const m of object.body.matchAll(/<vertex\s([^>]*?)\/?>/g)) {
      const at = attrs(m[1]);
      vertices.push(at.x * model.scale, at.y * model.scale, at.z * model.scale);
    }
    const base = filaments[(Number(extruder) || 1) - 1];
    const material = (pid, index) => model.palettes.get(pid)?.[Number(index) || 0];
    const own = material(object.at.pid, object.at.pindex);
    const groups = new Map();
    for (const m of object.body.matchAll(/<triangle\s([^>]*?)\/?>/g)) {
      const at = attrs(m[1]);
      const painted = at.paint_color ? filaments[PAINT.indexOf(at.paint_color.toUpperCase())] : null;
      const color = painted ?? material(at.pid ?? object.at.pid, at.p1 ?? object.at.pindex) ?? base ?? own ?? DEFAULT_COLOR;
      let pos = groups.get(color);
      if (!pos) groups.set(color, (pos = []));
      for (const v of [at.v1, at.v2, at.v3]) pos.push(vertices[v * 3], vertices[v * 3 + 1], vertices[v * 3 + 2]);
    }
    return [...groups].map(([color, pos]) => ({ color, pos: Float32Array.from(pos) }));
  }

  const build = [...elements(load(rootPath).xml, "build")][0]?.body ?? "";
  let n = 0;
  for (const { at } of elements(build, "item")) {
    if (at.printable === "0") continue;
    const config = settings.get(at.objectid);
    const pieces = walk(at["p:path"]?.replace(/^\//, "") ?? rootPath, at.objectid, config, config?.extruder, 0);
    const object = `${++n}. ${unescapeXml(config?.name ?? "Objeto")}`;
    const m = matrix(at.transform);
    for (const piece of pieces) {
      transform(piece.pos, m);
      out.push({ object, ...piece });
    }
  }
  if (!out.some((p) => p.pos.length)) throw new Error("El 3MF no tiene piezas para imprimir.");
  return out;
}

// ── Simplificar ────────────────────────────────────────────────────────────

// Junta los vértices que caen en la misma celda de una rejilla y tira los triángulos que se colapsan.
function cluster(pos, cell, seen) {
  const out = [];
  for (let i = 0; i < pos.length; i += 9) {
    const corners = [0, 3, 6].map((o) => {
      const key = `${Math.round(pos[i + o] / cell)},${Math.round(pos[i + o + 1] / cell)},${Math.round(pos[i + o + 2] / cell)}`;
      let point = seen.get(key);
      if (!point) seen.set(key, (point = [pos[i + o], pos[i + o + 1], pos[i + o + 2]]));
      return point;
    });
    const [a, b, c] = corners;
    if (a !== b && b !== c && a !== c) out.push(...a, ...b, ...c);
  }
  return Float32Array.from(out);
}

export function bounds(parts) {
  const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
  for (const { pos } of parts) {
    for (let i = 0; i < pos.length; i++) {
      const k = i % 3;
      if (pos[i] < min[k]) min[k] = pos[i];
      if (pos[i] > max[k]) max[k] = pos[i];
    }
  }
  return { min, max, size: max.map((v, k) => v - min[k]) };
}

export function simplify(parts, limit = MAX_TRIANGLES) {
  const count = (list) => list.reduce((n, p) => n + p.pos.length / 9, 0);
  if (count(parts) <= limit) return parts;
  let out = parts;
  for (let cell = Math.max(...bounds(parts).size) / 600; count(out) > limit; cell *= 1.3) {
    // La rejilla es común a todas las piezas: si no, quedan rendijas entre un color y otro.
    const seen = new Map();
    out = parts.map((p) => ({ ...p, pos: cluster(p.pos, cell, seen) }));
  }
  return out;
}

/** Cuartos de vuelta sobre X y luego sobre Y, para parar o acostar la pieza. */
export function rotate(parts, x = 0, y = 0) {
  const turn = (pos, a, b, times) => {
    for (let t = 0; t < times % 4; t++) {
      for (let i = 0; i < pos.length; i += 3) {
        const v = pos[i + a];
        pos[i + a] = -pos[i + b];
        pos[i + b] = v;
      }
    }
  };
  return parts.map((p) => {
    const pos = Float32Array.from(p.pos);
    turn(pos, 1, 2, x);
    turn(pos, 2, 0, y);
    return { ...p, pos };
  });
}

// ── GLB ────────────────────────────────────────────────────────────────────

const linear = (v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);

/** GLB en metros, Y hacia arriba, centrado y apoyado en el piso: así sale a tamaño real en AR. */
export function toGLB(parts) {
  const { min, max } = bounds(parts);
  const mid = [(min[0] + max[0]) / 2, (min[1] + max[1]) / 2];
  const byColor = new Map();
  for (const p of parts) {
    if (!p.pos.length) continue;
    const key = p.color.toLowerCase();
    if (!byColor.has(key)) byColor.set(key, []);
    byColor.get(key).push(p.pos);
  }
  if (!byColor.size) throw new Error("No hay piezas para mostrar.");

  const chunks = [], views = [], accessors = [], materials = [], primitives = [];
  let offset = 0;
  const accessor = (data, extra) => {
    views.push({ buffer: 0, byteOffset: offset, byteLength: data.byteLength, target: 34962 });
    accessors.push({ bufferView: views.length - 1, componentType: 5126, count: data.length / 3, type: "VEC3", ...extra });
    chunks.push(data);
    offset += data.byteLength;
    return accessors.length - 1;
  };

  for (const [color, list] of byColor) {
    const length = list.reduce((n, pos) => n + pos.length, 0);
    const position = new Float32Array(length), normal = new Float32Array(length);
    const low = [Infinity, Infinity, Infinity], high = [-Infinity, -Infinity, -Infinity];
    let at = 0;
    for (const pos of list) {
      for (let i = 0; i < pos.length; i += 3, at += 3) {
        position[at] = (pos[i] - mid[0]) / 1000;
        position[at + 1] = (pos[i + 2] - min[2]) / 1000;
        position[at + 2] = (mid[1] - pos[i + 1]) / 1000;
        for (let k = 0; k < 3; k++) {
          low[k] = Math.min(low[k], position[at + k]);
          high[k] = Math.max(high[k], position[at + k]);
        }
      }
    }
    for (let i = 0; i < length; i += 9) {
      const u = [0, 1, 2].map((k) => position[i + 3 + k] - position[i + k]);
      const v = [0, 1, 2].map((k) => position[i + 6 + k] - position[i + k]);
      const n = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
      const len = Math.hypot(...n);
      for (let c = 0; c < 9; c++) normal[i + c] = len ? n[c % 3] / len : c % 3 === 1 ? 1 : 0;
    }
    const rgb = [1, 3, 5].map((i) => linear(parseInt(color.slice(i, i + 2), 16) / 255));
    materials.push({ pbrMetallicRoughness: { baseColorFactor: [...rgb, 1], metallicFactor: 0, roughnessFactor: 0.65 }, doubleSided: true });
    primitives.push({
      attributes: { POSITION: accessor(position, { min: low, max: high }), NORMAL: accessor(normal) },
      material: materials.length - 1,
    });
  }

  const json = new TextEncoder().encode(JSON.stringify({
    asset: { version: "2.0", generator: "PIXKEY3D" },
    scene: 0, scenes: [{ nodes: [0] }], nodes: [{ mesh: 0 }], meshes: [{ primitives }],
    materials, accessors, bufferViews: views, buffers: [{ byteLength: offset }],
  }));
  const jsonLength = Math.ceil(json.length / 4) * 4;
  const glb = new Uint8Array(12 + 8 + jsonLength + 8 + offset);
  const view = new DataView(glb.buffer);
  [0x46546c67, 2, glb.length, jsonLength, 0x4e4f534a].forEach((v, i) => view.setUint32(i * 4, v, true));
  glb.fill(0x20, 20, 20 + jsonLength);
  glb.set(json, 20);
  view.setUint32(20 + jsonLength, offset, true);
  view.setUint32(24 + jsonLength, 0x004e4942, true);
  let at = 28 + jsonLength;
  for (const data of chunks) {
    glb.set(new Uint8Array(data.buffer), at);
    at += data.byteLength;
  }
  return glb;
}
