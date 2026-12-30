// Bases y estuche para exhibir la varita, hechos con Manifold (piezas cerradas).
// Cada parte sale en su posición de impresión y con la posición de armado para la vista.
import { radiusAt, nodesOf, surface } from "./mesh.js";

export const ACCESSORIES = {
  stand: { label: "Base horizontal", body: "#9D5B3A", trim: "#F7E6DE" },
  named: { label: "Base con nombre", body: "#9D5B3A", trim: "#F7E6DE" },
  pedestal: { label: "Pedestal vertical", body: "#9D5B3A", trim: "#F7E6DE" },
  box: { label: "Estuche de regalo", body: "#9D5B3A", trim: "#F7E6DE" },
};
export const BODY_COLORS = ["#9D5B3A", "#B86644", "#C58C55", "#704038", "#000000", "#4F3F24"];
export const TRIM_COLORS = ["#F7E6DE", "#E4BD68", "#FFFFFF", "#000000"];
export const ACCESSORY_DEFAULTS = { added: false, body: "#9D5B3A", trim: "#F7E6DE", contrast: true, clearance: 2, lift: 16, name: "" };

// `text` son los polígonos del nombre (ver maps/raster.js); `bed` el lado útil de la cama.
export function buildAccessory(wasm, kind, design, options, text, bed = 250) {
  const { Manifold, CrossSection } = wasm;
  const garbage = [];
  const T = (o) => (garbage.push(o), o);
  const cube = (x, y, z, sx, sy, sz) => T(T(Manifold.cube([sx, sy, sz])).translate([x, y, z]));
  const rounded = (w, d, h, r, z = 0) => {
    const cs = T(T(CrossSection.square([w - 2 * r, d - 2 * r], true)).offset(r, "Round", 2, 32));
    return T(T(cs.extrude(h)).translate([0, 0, z]));
  };
  // Cilindro acostado a lo largo de X.
  const rod = (x, y, z, r, length) => T(T(T(Manifold.cylinder(length, r, r, 48, true)).rotate([0, 90, 0])).translate([x, y, z]));

  const { plan, at } = surface(design);
  const radius = (z) => at(0, z)[0];
  const maxRadius = (z0, z1) => {
    let r = 2;
    for (let z = z0; z <= z1; z += 2) for (let i = 0; i < 16; i++) r = Math.max(r, at(i / 16, z)[0]);
    return r;
  };
  const total = plan.total;
  const widest = maxRadius(0, total);
  // Posición en X de una altura de la varita acostada y centrada.
  const along = (z) => z - total / 2;
  const gap = options.clearance;
  const parts = []; // { name, color, solid, at: [x,y,z] de armado }
  const body = options.body, trim = options.contrast ? options.trim : options.body;
  const add = (name, solid, position, color = body) => parts.push({ name, solid, color, at: position });
  const supports = [plan.ranges.handle[0] + plan.lengths.handle * 0.45, plan.ranges.shaft[0] + plan.lengths.shaft * 0.55];

  // Soporte con muesca en U y espiga que entra a presión en la base.
  const saddle = (z, lift) => {
    const r = radius(z) + gap, height = lift + r;
    let solid = cube(-5, -Math.max(12, r + 5), 0, 10, 2 * Math.max(12, r + 5), height);
    solid = T(solid.subtract(T(Manifold.union(rod(0, 0, height, r, 14), cube(-7, -r, height, 14, 2 * r, r + 2)))));
    return T(solid.add(cube(-3, -8, -3, 6, 16, 3.01)));
  };

  if (kind === "stand" || kind === "named") {
    const length = Math.round(total * 0.72), width = 54, h = 7;
    let base = rounded(length, width, h, 8);
    const offset = (along(supports[0]) + along(supports[1])) / 2;
    for (const z of supports) base = T(base.subtract(cube(along(z) - offset - 3.15, -8.15, h - 3.2, 6.3, 16.3, 4)));
    let line = T(rounded(length - 7, width - 7, 0.8, 5, h).subtract(rounded(length - 10, width - 10, 3, 4, h - 1)));
    const diamond = T(T(T(CrossSection.square([8, 8], true)).rotate(45)).extrude(0.8));
    line = T(line.add(T(diamond.translate([0, -width / 4, h]))));
    add("Base", base, [offset, 0, 0]);
    add("Filete", line, [offset, 0, 0], trim);
    supports.forEach((z, i) => add(`Soporte ${i + 1}`, saddle(z, options.lift), [along(z), 0, h]));
    if (kind === "named" && text?.length) {
      let cs = T(new CrossSection(text, "NonZero"));
      const box = cs.bounds();
      const w = box.max[0] - box.min[0], th = box.max[1] - box.min[1];
      const scale = Math.min(11 / th, (length * 0.5) / w);
      cs = T(T(T(cs.translate([-(box.min[0] + w / 2), -(box.min[1] + th / 2)])).scale(scale)).translate([0, width / 4 - 2]));
      add("Nombre", T(T(cs.extrude(1.2)).translate([0, 0, h - 0.01])), [offset, 0, 0], trim);
    }
  } else if (kind === "pedestal") {
    const h = 9, pommelR = maxRadius(0, plan.lengths.pommel) + gap;
    const ringZ = plan.ranges.guard[1] + 4, columnH = ringZ + options.lift;
    let base = T(Manifold.cylinder(h, 40, 36, 64));
    base = T(base.subtract(T(T(Manifold.cylinder(h, pommelR, pommelR, 48)).translate([0, 0, 3]))));
    const back = -(maxRadius(0, ringZ) + 9);
    base = T(base.subtract(cube(-6.15, back - 4.15, h - 5, 12.3, 8.3, 6)));
    const trimRing = T(T(Manifold.cylinder(0.8, 33, 33, 64).subtract(T(Manifold.cylinder(3, 31, 31, 64)))).translate([0, 0, h]));
    let column = cube(-6, back - 4, h - 5, 12, 8, columnH);
    const holdR = radius(ringZ) + gap, holdZ = h - 5 + columnH - 6;
    let arm = cube(-5, back - 4, holdZ, 10, -back + 4, 6);
    let collar = T(T(Manifold.cylinder(6, holdR + 3, holdR + 3, 48)).translate([0, 0, holdZ]));
    // El frente del aro queda abierto para meter la varita.
    const cut = T(T(T(Manifold.cylinder(10, holdR, holdR, 48)).translate([0, 0, holdZ - 2])).add(cube(-holdR * 0.8, 0, holdZ - 2, holdR * 1.6, holdR + 5, 10)));
    column = T(T(column.add(T(arm.add(collar)))).subtract(cut));
    add("Base", base, [0, 0, 0]);
    add("Aro", trimRing, [0, 0, 0], trim);
    add("Columna", column, [0, 0, 0]);
  } else {
    const inner = [total + 8, 2 * (widest + gap) + 6], wall = 3, deep = widest + gap + 5;
    const tray = T(rounded(inner[0] + 2 * wall, inner[1] + 2 * wall, deep + 2, 6).subtract(cube(-inner[0] / 2, -inner[1] / 2, 2, inner[0], inner[1], deep + 2)));
    let lid = rounded(inner[0] + 2 * wall, inner[1] + 2 * wall, 3, 6);
    const lip = T(cube(-inner[0] / 2 + 0.25, -inner[1] / 2 + 0.25, 3, inner[0] - 0.5, inner[1] - 0.5, 3)
      .subtract(cube(-inner[0] / 2 + 2.25, -inner[1] / 2 + 2.25, 2, inner[0] - 4.5, inner[1] - 4.5, 6)));
    lid = T(lid.add(lip));
    add("Caja", tray, [0, 0, 0]);
    supports.forEach((z, i) => {
      const r = radius(z) + gap, height = Math.max(3, deep - r);
      let solid = cube(along(z) - 4, -inner[1] / 2, 1.9, 8, inner[1], height + r * 0.6);
      solid = T(solid.subtract(rod(along(z), 0, 2 + height + r, r, 12)));
      add(`Apoyo ${i + 1}`, solid, [0, 0, 0], trim);
    });
    add("Tapa", lid, [0, inner[1] + 2 * wall + 14, 0]);
  }

  // Lo que no cabe en la cama se parte a lo largo; las mitades se pegan.
  const split = [];
  for (const part of parts) {
    const box = part.solid.boundingBox();
    const n = Math.ceil((box.max[0] - box.min[0]) / bed);
    if (n <= 1) { split.push(part); continue; }
    const size = (box.max[0] - box.min[0]) / n;
    for (let i = 0; i < n; i++) {
      const slab = cube(box.min[0] + i * size, box.min[1] - 1, box.min[2] - 1, size, box.max[1] - box.min[1] + 2, box.max[2] - box.min[2] + 2);
      const solid = T(part.solid.intersect(slab));
      if (!solid.isEmpty()) split.push({ ...part, name: `${part.name} ${i + 1}/${n}`, solid, section: i });
    }
  }

  const result = split.map((part) => {
    const m = part.solid.getMesh();
    const positions = new Float32Array((m.vertProperties.length / m.numProp) * 3);
    for (let i = 0; i * 3 < positions.length; i++) for (let a = 0; a < 3; a++) positions[i * 3 + a] = m.vertProperties[i * m.numProp + a];
    return { name: part.name, color: part.color.toUpperCase(), at: part.at, positions, triangles: Uint32Array.from(m.triVerts) };
  });
  for (const object of garbage) object.delete();
  // Cómo descansa la varita sobre este accesorio, para la vista.
  const h = kind === "box" ? 2 : 7;
  const rest = kind === "pedestal"
    ? { upright: true, position: [0, 0, 3] }
    : { upright: false, position: [-total / 2, 0, kind === "box" ? h + widest + gap + 3 : h + options.lift + radiusAt(nodesOf(design, "handle"), 0.45)] };
  return { parts: result, rest };
}

// Acomoda las piezas sueltas en placas (filas de izquierda a derecha).
export function packPlates(items, [bedX, bedY]) {
  const plates = [];
  let plate = null, x = 0, y = 0, row = 0;
  const margin = 4;
  for (const item of items) {
    let [x0, x1, y0, y1] = [Infinity, -Infinity, Infinity, -Infinity], z0 = Infinity;
    const v = item.positions;
    for (let i = 0; i < v.length; i += 3) {
      x0 = Math.min(x0, v[i]); x1 = Math.max(x1, v[i]); y0 = Math.min(y0, v[i + 1]); y1 = Math.max(y1, v[i + 1]); z0 = Math.min(z0, v[i + 2]);
    }
    const w = x1 - x0, d = y1 - y0;
    if (plate && x + w > bedX - margin) { x = margin; y += row + margin; row = 0; }
    if (!plate || y + d > bedY - margin) { plates.push((plate = [])); x = margin; y = margin; row = 0; }
    plate.push({ item, dx: x - x0 - bedX / 2, dy: y - y0 - bedY / 2, dz: -z0 });
    x += w + margin;
    row = Math.max(row, d);
  }
  // Centra cada placa en la cama.
  return plates.map((list) => {
    let [x0, x1, y0, y1] = [Infinity, -Infinity, Infinity, -Infinity];
    const moved = list.map(({ item, dx, dy, dz }) => {
      const v = Float32Array.from(item.positions);
      for (let i = 0; i < v.length; i += 3) {
        v[i] += dx; v[i + 1] += dy; v[i + 2] += dz;
        x0 = Math.min(x0, v[i]); x1 = Math.max(x1, v[i]); y0 = Math.min(y0, v[i + 1]); y1 = Math.max(y1, v[i + 1]);
      }
      return { ...item, positions: v };
    });
    for (const item of moved) {
      for (let i = 0; i < item.positions.length; i += 3) {
        item.positions[i] -= (x0 + x1) / 2;
        item.positions[i + 1] -= (y0 + y1) / 2;
      }
    }
    return moved;
  });
}
