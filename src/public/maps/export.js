// Escritura de 3MF (con la estructura de Bambu Studio) y STL.
import { PRINTERS } from "./geo.js";

// Mueve las mallas: gira alrededor del origen y traslada. No modifica la entrada.
export function place(object, { x = 0, y = 0, rotation = 0 }) {
  const a = (rotation * Math.PI) / 180, c = Math.cos(a), s = Math.sin(a);
  return {
    ...object,
    parts: object.parts.map((p) => {
      const v = Float32Array.from(p.mesh.vertices);
      for (let i = 0; i < v.length; i += 3) {
        const [px, py] = [v[i], v[i + 1]];
        v[i] = px * c - py * s + x;
        v[i + 1] = px * s + py * c + y;
      }
      return { ...p, mesh: { vertices: v, triangles: p.mesh.triangles } };
    }),
  };
}

export function toSTL(objects) {
  const meshes = objects.flatMap((o) => o.parts.map((p) => p.mesh));
  const total = meshes.reduce((n, m) => n + m.triangles.length / 3, 0);
  const view = new DataView(new ArrayBuffer(84 + total * 50));
  view.setUint32(80, total, true);
  let at = 84;
  for (const { vertices: v, triangles: t } of meshes) {
    for (let i = 0; i < t.length; i += 3) {
      const [a, b, c] = [t[i] * 3, t[i + 1] * 3, t[i + 2] * 3];
      const [ux, uy, uz] = [v[b] - v[a], v[b + 1] - v[a + 1], v[b + 2] - v[a + 2]];
      const [wx, wy, wz] = [v[c] - v[a], v[c + 1] - v[a + 1], v[c + 2] - v[a + 2]];
      const n = [uy * wz - uz * wy, uz * wx - ux * wz, ux * wy - uy * wx];
      const len = Math.hypot(...n) || 1;
      for (let k = 0; k < 3; k++) view.setFloat32(at + k * 4, n[k] / len, true);
      [a, b, c].forEach((p, j) => { for (let k = 0; k < 3; k++) view.setFloat32(at + 12 + j * 12 + k * 4, v[p + k], true); });
      at += 50;
    }
  }
  return new Uint8Array(view.buffer);
}

const CRC = Array.from({ length: 256 }, (_, n) => {
  for (let k = 0; k < 8; k++) n = n & 1 ? 0xedb88320 ^ (n >>> 1) : n >>> 1;
  return n >>> 0;
});

async function deflate(data) {
  const stream = new Blob([data]).stream().pipeThrough(new CompressionStream("deflate-raw"));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

export async function zip(files) {
  const enc = new TextEncoder();
  const chunks = [], directory = [];
  let offset = 0;
  const header = (size, fields) => {
    const view = new DataView(new ArrayBuffer(size));
    for (const [at, bytes, value] of fields) bytes === 2 ? view.setUint16(at, value, true) : view.setUint32(at, value, true);
    return new Uint8Array(view.buffer);
  };
  for (const [path, content] of Object.entries(files)) {
    const name = enc.encode(path), data = typeof content === "string" ? enc.encode(content) : content;
    let crc = 0xffffffff;
    for (const byte of data) crc = CRC[(crc ^ byte) & 255] ^ (crc >>> 8);
    crc = (crc ^ 0xffffffff) >>> 0;
    const packed = await deflate(data);
    const common = (base) => [[base, 4, crc], [base + 4, 4, packed.length], [base + 8, 4, data.length], [base + 12, 2, name.length]];
    const local = header(30, [[0, 4, 0x04034b50], [4, 2, 20], [8, 2, 8], [12, 2, 33], ...common(14)]);
    directory.push(header(46, [[0, 4, 0x02014b50], [4, 2, 20], [6, 2, 20], [10, 2, 8], [14, 2, 33], ...common(16), [42, 4, offset]]), name);
    chunks.push(local, name, packed);
    offset += local.length + name.length + packed.length;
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

// Código de inicio del perfil "Bambu PLA Basic", tal como lo guarda Bambu Studio.
const START_GCODE = "; filament start gcode\n{if  (bed_temperature[current_extruder] >55)||(bed_temperature_initial_layer[current_extruder] >55)}M106 P3 S200\n{elsif(bed_temperature[current_extruder] >50)||(bed_temperature_initial_layer[current_extruder] >50)}M106 P3 S150\n{elsif(bed_temperature[current_extruder] >45)||(bed_temperature_initial_layer[current_extruder] >45)}M106 P3 S50\n{endif}\n\n{if activate_air_filtration[current_extruder] && support_air_filtration}\nM106 P3 S{during_print_exhaust_fan_speed_num[current_extruder]} \n{endif}";

// Códigos con los que Bambu Studio marca el filamento de un triángulo pintado.
const PAINT = ["4", "8", "0C", "1C", "2C", "3C", "4C", "5C", "6C", "7C", "8C", "9C", "AC", "BC", "CC", "DC"];

const escapeXml = (text) => String(text).replace(/[<>&"]/g, (c) => `&#${c.charCodeAt(0)};`);
const fixed = (n) => +n.toFixed(4);

// `plates` es una lista de placas; cada placa, una lista de objetos ya centrados en (0, 0).
export async function to3MF(plates, { printer = "A1", nozzle = 0.4 } = {}) {
  const spec = PRINTERS[printer] ?? PRINTERS.A1;
  const [bedX, bedY, bedZ] = spec.bed;
  const suffix = nozzle === 0.4 ? "" : ` ${nozzle} nozzle`;
  const layer = nozzle === 0.2 ? "0.10" : "0.20";
  const filament = `Bambu PLA Basic @BBL ${spec.filamentTag ?? spec.tag}${suffix}`;
  // Una parte puede venir de un color (`color`) o pintada: `palette` y un índice por triángulo.
  const colors = [...new Set(plates.flat().flatMap((o) => o.parts.flatMap((p) => (p.palette ?? [p.color]).map((c) => c.toUpperCase()))))];
  if (colors.length > PAINT.length) throw new Error(`Bambu admite hasta ${PAINT.length} colores: usa un límite de colores menor.`);
  const uuid = (n, kind) => `${String(n).padStart(8, "0")}-${kind}-4000-8000-000000000000`;
  const xml = '<?xml version="1.0" encoding="UTF-8"?>\n';
  const open = '<model unit="millimeter" xml:lang="en-US" xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02" xmlns:p="http://schemas.microsoft.com/3dmanufacturing/production/2015/06" requiredextensions="p">';
  const rels = (targets) => `${xml}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${targets.map((t, i) => `<Relationship Target="${t}" Id="rel-${i + 1}" Type="http://schemas.microsoft.com/3dmanufacturing/2013/01/3dmodel"/>`).join("")}</Relationships>`;

  const files = {}, models = [], resources = [], items = [], settings = [], plateXml = [];
  let id = 0, objectNumber = 0;
  plates.forEach((objects, plate) => {
    // Bambu coloca las placas en columnas separadas una quinta parte de la cama.
    const cols = Math.ceil(Math.sqrt(plates.length));
    const originX = (plate % cols) * bedX * 1.2, originY = -Math.floor(plate / cols) * bedY * 1.2;
    const instances = [];
    for (const object of objects) {
      const path = `/3D/Objects/object_${++objectNumber}.model`;
      const meshes = [], components = [], parts = [];
      for (const part of object.parts) {
        const partId = ++id;
        const { vertices: v, triangles: t } = part.mesh;
        const vs = [], ts = [];
        for (let k = 0; k < v.length; k += 3) vs.push(`<vertex x="${fixed(v[k])}" y="${fixed(v[k + 1])}" z="${fixed(v[k + 2])}"/>`);
        const slots = part.palette?.map((c) => colors.indexOf(c.toUpperCase()));
        const base = slots ? slots[0] : colors.indexOf(part.color.toUpperCase());
        for (let k = 0; k < t.length; k += 3) {
          const slot = slots ? slots[part.mesh.paint[k / 3]] : base;
          ts.push(`<triangle v1="${t[k]}" v2="${t[k + 1]}" v3="${t[k + 2]}"${slot === base ? "" : ` paint_color="${PAINT[slot]}"`}/>`);
        }
        meshes.push(`<object id="${partId}" p:uuid="${uuid(partId, "0001")}" type="model"><mesh><vertices>${vs.join("")}</vertices><triangles>${ts.join("")}</triangles></mesh></object>`);
        components.push(`<component p:path="${path}" objectid="${partId}" p:uuid="${uuid(partId, "0003")}"/>`);
        parts.push(`<part id="${partId}" subtype="normal_part"><metadata key="name" value="${escapeXml(part.name)}"/><metadata key="extruder" value="${base + 1}"/></part>`);
      }
      const assembly = ++id;
      files[path.slice(1)] = `${xml}${open}<resources>${meshes.join("\n")}</resources><build/></model>`;
      models.push(path);
      resources.push(`<object id="${assembly}" p:uuid="${uuid(assembly, "0002")}" type="model"><components>${components.join("")}</components></object>`);
      items.push(`<item objectid="${assembly}" p:uuid="${uuid(assembly, "0005")}" transform="1 0 0 0 1 0 0 0 1 ${fixed(originX + bedX / 2)} ${fixed(originY + bedY / 2)} 0" printable="1"/>`);
      settings.push(`<object id="${assembly}"><metadata key="name" value="${escapeXml(object.name)}"/><metadata key="extruder" value="1"/>${parts.join("")}</object>`);
      instances.push(`<model_instance><metadata key="object_id" value="${assembly}"/><metadata key="instance_id" value="0"/><metadata key="identify_id" value="${assembly + 100}"/></model_instance>`);
    }
    plateXml.push(`<plate><metadata key="plater_id" value="${plate + 1}"/><metadata key="plater_name" value=""/><metadata key="locked" value="false"/>${instances.join("")}</plate>`);
  });

  return zip({
    "[Content_Types].xml": `${xml}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="model" ContentType="application/vnd.ms-package.3dmanufacturing-3dmodel+xml"/></Types>`,
    "_rels/.rels": rels(["/3D/3dmodel.model"]),
    "3D/3dmodel.model": `${xml}${open}\n<metadata name="Application">BambuStudio-01.07.04.52</metadata>\n<resources>${resources.join("\n")}</resources>\n<build p:uuid="${uuid(0, "0004")}">${items.join("")}</build>\n</model>`,
    "3D/_rels/3dmodel.model.rels": rels(models),
    ...files,
    "Metadata/model_settings.config": `${xml}<config>${settings.join("\n")}${plateXml.join("")}</config>`,
    "Metadata/project_settings.config": JSON.stringify({
      filament_colour: colors,
      filament_settings_id: colors.map(() => filament),
      filament_diameter: colors.map(() => "1.75"),
      filament_is_support: colors.map(() => "0"),
      filament_start_gcode: colors.map(() => START_GCODE),
      printer_settings_id: `${spec.machine} ${nozzle} nozzle`,
      print_settings_id: `${layer}mm Standard @BBL ${spec.tag}${suffix}`,
      printable_area: ["0x0", `${bedX}x0`, `${bedX}x${bedY}`, `0x${bedY}`],
      nozzle_diameter: [String(nozzle)],
      printable_height: String(bedZ),
    }),
  });
}
