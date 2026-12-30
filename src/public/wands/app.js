// Taller de varitas: plantillas, forma, superficie, accesorios y exportación.
import {
  LIMITS, MATERIALS, PART_IDS, PART_LABELS, PATTERNS, PRESETS, SECTIONS, STARTERS, TEXTURES,
} from "./design.js";
import { buildWand, detailAt, layout, nodesOf, radiusAt, reduceColors, sectionFactor } from "./mesh.js";
import { ACCESSORIES, ACCESSORY_DEFAULTS, BODY_COLORS, TRIM_COLORS, buildAccessory, packPlates } from "./accessories.js";
import { createThumbnailer, createView } from "./view.js";
import { PALETTES, PRINTERS } from "../maps/geo.js";
import { to3MF, toSTL } from "../maps/export.js";
import { rects, textRaster } from "../maps/raster.js";

const $ = (s) => document.querySelector(s);
const esc = (t) => String(t ?? "").replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
const copy = (o) => structuredClone(o);
const inventory = JSON.parse($("#wd-filaments").textContent);

const state = {
  view: "starters", // starters | edit | export
  back: "starters",
  tab: "shape",
  part: "pommel",
  starter: 0,
  design: copy(STARTERS[0].design),
  node: -1,
  surface: [...PART_IDS],
  draw: { target: "whole", tool: "color", on3d: false, color: "#000000", width: 4, depth: 1, turns: 3 },
  accessory: "stand",
  accessories: Object.fromEntries(Object.keys(ACCESSORIES).map((k) => [k, { ...ACCESSORY_DEFAULTS }])),
  export: { format: "3mf", quality: "balanced", cuts: [], limit: 8, custom: 6, merges: {}, history: [], picked: [], printer: "A1", nozzle: 0.4 },
  open: { length: true, preset: true, advanced: false, material: true, detail: true, tip: true, texture: true, flat: true, layers: true },
};

// ── Aviso y motor de accesorios ─────────────────────────────────────────────

function toast(message) {
  $("#wd-error").textContent = message;
  $("#wd-error").hidden = !message;
}

let wasmReady = null;
const manifold = () => (wasmReady ??= import("/vendor/manifold-3d/manifold.js").then(async ({ default: Module }) => {
  const wasm = await Module({ locateFile: () => "/vendor/manifold-3d/manifold.wasm" });
  wasm.setup();
  return wasm;
}));

const nameRects = (kind) => {
  const name = state.accessories[kind].name.trim() || state.design.name;
  return kind === "named" ? rects(textRaster(name)) : null;
};
const bedLength = () => PRINTERS[state.export.printer].bed[0] - 10;
const accessory = async (kind) => buildAccessory(await manifold(), kind, state.design, state.accessories[kind], nameRects(kind), bedLength());

// ── Vista ───────────────────────────────────────────────────────────────────

const view = createView($("#wd-view"), { onDraw: (points) => addStroke(points) });
let timer = 0, turn = 0;

function refresh(delay = 60) {
  clearTimeout(timer);
  timer = setTimeout(update, delay);
}

// Primero se muestra una versión rápida y enseguida llega la fina desde el worker.
const sharp = new Worker("/public/wands/worker.js", { type: "module" });
let waiting = 0;
sharp.onmessage = ({ data }) => { if (data.id === turn) show(data.wand); };

function show(wand) {
  if (state.view === "export") wand = reduceColors(wand, colorLimit(), state.export.merges);
  view.setWand(wand, state.design.textures[state.part].sheen);
  $("#wd-colors").textContent = `Colores · ${wand.palette.length}`;
}

async function update() {
  const current = ++turn;
  const exporting = state.view === "export";
  const cuts = exporting ? state.export.cuts : [];
  show(buildWand(state.design, { quality: "compact", cuts }));
  clearTimeout(waiting);
  waiting = setTimeout(() => sharp.postMessage({ id: current, design: state.design, options: { quality: "fine", cuts } }), 300);
  $("#wd-name").textContent = state.design.name;
  const length = `${layout(state.design).total.toFixed(1)} mm`;
  for (const node of document.querySelectorAll("[data-length]")) node.textContent = length;
  const showing = state.view === "edit" && state.tab === "accessories";
  if (!showing) return view.setAccessory(null);
  try {
    const result = await accessory(state.accessory);
    if (current !== turn) return;
    view.setAccessory(result);
    $("#wd-parts-count") && ($("#wd-parts-count").textContent = `${result.parts.length} piezas`);
  } catch (error) {
    toast(`No se pudo armar el accesorio: ${error.message}`);
  }
}

// ── Miniaturas ──────────────────────────────────────────────────────────────

const thumbs = [];
function makeThumbnails() {
  const draw = createThumbnailer();
  let i = 0;
  const next = () => {
    if (i >= STARTERS.length) return;
    thumbs[i] = draw(buildWand(STARTERS[i].design, { quality: "balanced" }));
    const image = document.querySelector(`[data-thumb="${i}"]`);
    if (image) image.src = thumbs[i];
    i++;
    setTimeout(next, 10);
  };
  next();
}

const presetIcon = (nodes) => {
  const top = [], bottom = [];
  for (let i = 0; i <= 40; i++) {
    const t = i / 40, r = radiusAt(nodes, t) * 1.5;
    top.push(`${5 + t * 90},${20 - Math.min(18, r)}`);
    bottom.unshift(`${5 + t * 90},${20 + Math.min(18, r)}`);
  }
  return `<svg viewBox="0 0 100 40" aria-hidden="true"><polygon points="${[...top, ...bottom].join(" ")}"/></svg>`;
};

const sectionIcon = (key, custom) => {
  const points = Array.from({ length: 48 }, (_, i) => {
    const t = i / 48, r = 14 * sectionFactor(key, t, custom);
    return `${20 + r * Math.cos(t * Math.PI * 2)},${20 - r * Math.sin(t * Math.PI * 2)}`;
  });
  return `<svg viewBox="0 0 40 40" aria-hidden="true"><polygon points="${points.join(" ")}"/></svg>`;
};

const patternIcons = new Map();
function patternIcon(name, base) {
  const key = `${name}${base}`;
  if (patternIcons.has(key)) return patternIcons.get(key);
  const canvas = document.createElement("canvas");
  canvas.width = 360; canvas.height = 144;
  const context = canvas.getContext("2d");
  const R = 10, L = 60;
  for (let x = 0; x < 360; x++) {
    for (let y = 0; y < 144; y++) {
      const u = 0.75 + (y / 144 - 0.5) * 0.55, t = x / 360;
      const [h, color] = detailAt(name, { u: (u + 1) % 1, t, C: Math.PI * 2 * R, L, R });
      context.fillStyle = color && h > 0.05 ? color : base;
      context.fillRect(x, y, 1, 1);
      // Sombreado según el relieve y la curva del cilindro.
      const light = clamp(h * 0.16, -0.45, 0.3) - Math.abs(y / 144 - 0.42) * 0.7;
      context.fillStyle = light > 0 ? `rgba(255,255,255,${light})` : `rgba(0,0,0,${-light})`;
      context.fillRect(x, y, 1, 1);
    }
  }
  const url = canvas.toDataURL();
  patternIcons.set(key, url);
  return url;
}

// ── Plantillas HTML ─────────────────────────────────────────────────────────

const get = (path) => path.split(".").reduce((o, k) => o?.[k], state);
const set = (path, value) => {
  const keys = path.split(".");
  const last = keys.pop();
  keys.reduce((o, k) => o[k], state)[last] = value;
};

const fold = (key, title, body) => `<details data-fold="${key}" ${state.open[key] ? "open" : ""}><summary>${title}</summary>${body}</details>`;

const stepper = (label, path, step, big = step * 10) =>
  `<div class="wd-row"><span>${label}</span><div class="wd-stepper">
    <button type="button" data-step="${path}" data-by="${-big}">−${big}</button><button type="button" data-step="${path}" data-by="${-step}" aria-label="Menos">−</button>
    <input type="number" data-number="${path}" value="${get(path)}" step="${step}" aria-label="${label}">
    <button type="button" data-step="${path}" data-by="${step}" aria-label="Más">+</button><button type="button" data-step="${path}" data-by="${big}">+${big}</button></div></div>`;

const slider = (label, path, min, max, step, show = (v) => v) =>
  `<label class="wd-slider"><span>${label}</span><output>${show(get(path))}</output><input type="range" data-set="${path}" data-percent="${show(1) === "100%"}" min="${min}" max="${max}" step="${step}" value="${get(path)}"></label>`;
const percent = (v) => `${Math.round(v * 100)}%`;

const toggle = (label, path) =>
  `<div class="wd-row"><span>${label}</span><button type="button" class="wd-switch" role="switch" aria-checked="${Boolean(get(path))}" aria-label="${label}" data-toggle="${path}"><i></i></button></div>`;

const chooser = (path, value, body, extra = "") =>
  `<button type="button" class="wd-card ${extra}" data-choose="${path}" data-value="${value}" aria-pressed="${String(get(path)) === String(value)}">${body}</button>`;

function swatches(path, list, custom = true) {
  const current = String(get(path)).toUpperCase();
  return `<div class="wd-swatches">${list.map(([name, hex]) => `<button type="button" class="wd-swatch" style="background:${hex}" data-choose="${path}" data-value="${hex}" title="${esc(name)}" aria-label="${esc(name)}" aria-pressed="${current === hex.toUpperCase()}"></button>`).join("")}
    ${custom ? `<input type="color" class="wd-swatch" data-set="${path}" value="${current.slice(0, 7)}" aria-label="Color personalizado" title="Color personalizado">` : ""}</div>`;
}

const bambu = () => `<details><summary>Ver Bambu PLA y mis filamentos</summary>PALETTE</details>`;
function fullPalette(path) {
  const groups = { ...PALETTES };
  if (inventory.length) groups["Mis filamentos"] = inventory.map((f) => [f.name, f.color_hex]);
  return bambu().replace("PALETTE", Object.entries(groups).map(([name, list]) => `<p class="wd-cap">${name}</p>${swatches(path, list, false)}`).join(""));
}

const colorName = (hex) => [...Object.values(MATERIALS).flat(), ...Object.values(PALETTES).flat()].find(([, h]) => h.toUpperCase() === hex.toUpperCase())?.[0] ?? hex;

function starters() {
  const s = STARTERS[state.starter];
  return `
  <p class="wd-cap">${esc(s.note)}</p><h2 class="wd-title">${esc(state.design.name)}</h2>
  <div class="wd-grid2"><button type="button" class="wd-primary" data-go="edit">Personalizar →</button><button type="button" class="wd-btn" data-go="export">Exportar varita ↓</button></div>
  <button type="button" class="wd-btn wd-wide" id="wd-random">Varita al azar</button>
  <p class="wd-cap">Plantillas</p>
  <div class="wd-grid2">${STARTERS.map((item, i) => `<button type="button" class="wd-card wd-starter" data-starter="${i}" aria-pressed="${state.starter === i}" title="${esc(item.note)}"><img data-thumb="${i}" src="${thumbs[i] ?? "data:image/gif;base64,R0lGODlhAQABAAAAACwAAAAAAQABAAA="}" alt=""><span>${item.name}</span></button>`).join("")}</div>`;
}

const tabs = () => `<div class="wd-tabs">${[["shape", "Forma"], ["surface", "Superficie"], ["accessories", "Accesorios"]].map(([k, l]) => `<button type="button" data-tab="${k}" aria-pressed="${state.tab === k}">${l}</button>`).join("")}</div>`;

const nav = (prev, prevAction, next, nextAction) =>
  `<div class="wd-nav"><button type="button" class="wd-btn" data-${prevAction}>← ${prev}</button><button type="button" class="wd-primary" data-${nextAction}>${next} →</button></div>`;

function profileEditor() {
  const nodes = nodesOf(state.design, state.part);
  const length = layout(state.design).lengths[state.part];
  const x = (r) => 20 + (r / LIMITS.radius[1]) * 260, y = (t) => 150 - t * 140;
  const curve = Array.from({ length: 80 }, (_, i) => `${x(radiusAt(nodes, i / 79))},${y(i / 79)}`).join(" ");
  return `<p class="wd-note">Radio de ${LIMITS.radius[0]} a ${LIMITS.radius[1]} mm. Arrastra los puntos; haz clic en la gráfica para agregar uno. Arriba es la unión superior (${length.toFixed(1)} mm).</p>
    <svg id="wd-profile" viewBox="0 0 300 160" role="application" aria-label="Perfil de la pieza">
      ${[0, 0.25, 0.5, 0.75, 1].map((t) => `<line x1="0" x2="300" y1="${y(t)}" y2="${y(t)}"/>`).join("")}
      <polyline points="${curve}"/>
      ${nodes.map(([t, r, corner], i) => corner
        ? `<rect data-node="${i}" x="${x(r) - 5}" y="${y(t) - 5}" width="10" height="10" class="${state.node === i ? "on" : ""}"/>`
        : `<circle data-node="${i}" cx="${x(r)}" cy="${y(t)}" r="6" class="${state.node === i ? "on" : ""}"/>`).join("")}
    </svg>
    <p class="wd-note">${state.node >= 0 && nodes[state.node] ? `Punto: radio ${nodes[state.node][1].toFixed(1)} mm · altura ${(nodes[state.node][0] * length).toFixed(1)} mm` : "Elige un punto."}</p>
    <div class="wd-grid3"><button type="button" class="wd-btn" id="wd-node-corner">Esquina / suave</button><button type="button" class="wd-btn" id="wd-node-delete">Borrar punto</button><button type="button" class="wd-btn" id="wd-node-reset">Restablecer</button></div>`;
}

function customSection(path) {
  const values = get(path);
  const points = values.map((v, i) => {
    const a = (i / values.length) * Math.PI * 2;
    return `<circle data-radial="${i}" cx="${80 + v * 45 * Math.cos(a)}" cy="${80 - v * 45 * Math.sin(a)}" r="6"/>`;
  }).join("");
  const outline = Array.from({ length: 96 }, (_, i) => {
    const t = i / 96, r = 45 * sectionFactor("custom", t, values);
    return `${80 + r * Math.cos(t * Math.PI * 2)},${80 - r * Math.sin(t * Math.PI * 2)}`;
  }).join(" ");
  return `<svg id="wd-radial" viewBox="0 0 160 160" role="application" aria-label="Sección personalizada"><polygon points="${outline}"/>${points}</svg>`;
}

function shapeTab() {
  const id = state.part, part = state.design.parts[id], base = `design.parts.${id}`;
  const i = PART_IDS.indexOf(id);
  const plan = layout(state.design);
  const patterns = Object.entries(PATTERNS).filter(([, [, parts]]) => parts.includes(id));
  return `
  ${fold("length", "Largo y tamaño de impresión", `${stepper("Largo total · mm", "design.total", 1)}${stepper("Pomo · mm", "design.lengths.pommel", 1)}${stepper("Mango · mm", "design.lengths.handle", 1)}${stepper("Guarda · mm", "design.lengths.guard", 1)}<div class="wd-row"><span>Asta · largo restante</span><span>${plan.lengths.shaft.toFixed(1)} mm</span></div>`)}
  <h2>${PART_LABELS[id]}</h2>
  <div class="wd-chips">${PART_IDS.map((p) => `<button type="button" data-part="${p}" aria-pressed="${p === id}">${PART_LABELS[p]}</button>`).join("")}</div>
  ${id === "shaft" ? fold("tip", "Punta y color", `${toggle("Usar tapa en la punta", "design.tip.on")}${state.design.tip.on ? `${swatches("design.tip.color", MATERIALS.Metal)}${fullPalette("design.tip.color")}${slider("Largo de la tapa · mm", "design.tip.length", 3, 60, 1)}` : ""}`) : ""}
  ${fold("preset", "1 · Forma base", `<div class="wd-grid3">${PRESETS[id].map((p, n) => {
    const radii = p.nodes.map((node) => node[1]);
    return `<button type="button" class="wd-card wd-shape" data-preset="${n}" aria-pressed="${part.preset === n && !part.nodes}">${presetIcon(p.nodes)}<strong>${p.name}</strong><small>Ø ${+(2 * Math.min(...radii)).toFixed(1)}–${+(2 * Math.max(...radii)).toFixed(1)} mm</small></button>`;
  }).join("")}</div>`)}
  ${fold("advanced", "2 · Modelado avanzado", state.open.advanced ? profileEditor() : "")}
  ${fold("material", "3 · Material y color", `
    <label class="wd-row"><span>Material</span><select data-set="${base}.material">${Object.keys(MATERIALS).map((m) => `<option ${m === part.material ? "selected" : ""}>${m}</option>`).join("")}</select></label>
    <div class="wd-row"><span>Color</span><strong>${esc(colorName(part.color))}</strong></div>
    ${swatches(`${base}.color`, MATERIALS[part.material])}${fullPalette(`${base}.color`)}`)}
  ${fold("detail", "Detalle tallado", `
    ${id === "shaft" ? slider("Alcance del detalle", `${base}.reach`, 0.05, 1, 0.01, percent) : ""}
    ${toggle("Tallado", `${base}.carving`)}${slider("Intensidad", `${base}.amount`, 0.1, 1.5, 0.05, percent)}${toggle("Oscurecer hendiduras", `${base}.darken`)}
    <div class="wd-grid3">${patterns.map(([key, [label]]) => chooser(`${base}.pattern`, key, `<img src="${patternIcon(key, part.color)}" alt=""><strong>${label}</strong>`)).join("")}</div>
    <hr><div class="wd-grid3">${Object.entries(SECTIONS).map(([key, label]) => chooser(`${base}.section`, key, `${sectionIcon(key, part.custom)}<strong>${label}</strong>`)).join("")}</div>
    ${part.section === "custom" ? customSection(`${base}.custom`) : ""}
    ${part.section !== "circle" ? `${slider("Intensidad de la sección", `${base}.detail`, 0, 1.5, 0.05, percent)}${slider("Vueltas de espiral", `${base}.turns`, -5, 5, 0.25)}` : ""}
    ${slider("Rotación · grados", `${base}.rotation`, 0, 359, 1)}`)}
  <div class="wd-nav"><button type="button" class="wd-btn" ${i ? `data-part="${PART_IDS[i - 1]}"` : 'data-go="starters"'}>← ${i ? PART_LABELS[PART_IDS[i - 1]] : "Plantillas"}</button>
    <button type="button" class="wd-primary" ${i < 3 ? `data-part="${PART_IDS[i + 1]}"` : 'data-tab="surface"'}>${i < 3 ? PART_LABELS[PART_IDS[i + 1]] : "Superficie"} →</button></div>`;
}

function flatCanvas() {
  return `<canvas id="wd-flat" width="480" height="640" aria-label="Dibujo sobre la varita desplegada"></canvas>`;
}

function paintFlat(live) {
  const canvas = $("#wd-flat");
  if (!canvas) return;
  const context = canvas.getContext("2d");
  const plan = layout(state.design);
  const [z0, z1] = state.draw.target === "whole" ? [0, plan.total] : plan.ranges[state.draw.target];
  const y = (z) => canvas.height - ((z - z0) / (z1 - z0)) * canvas.height;
  context.fillStyle = "#241b14";
  context.fillRect(0, 0, canvas.width, canvas.height);
  context.strokeStyle = "rgba(230,170,110,.35)";
  context.lineWidth = 1;
  for (let i = 0; i <= 12; i++) context.strokeRect((i / 12) * canvas.width, 0, 0, canvas.height);
  for (const id of PART_IDS) context.strokeRect(0, y(plan.ranges[id][1]), canvas.width, 0);
  const line = (points, color, width) => {
    context.strokeStyle = color;
    context.lineWidth = Math.max(2, width * 4);
    context.lineCap = "round";
    for (let i = 0; i + 1 < points.length; i++) {
      const [a, b] = [points[i], points[i + 1]];
      // Cruzar el borde continúa del otro lado.
      const d = b[0] - a[0] - Math.round(b[0] - a[0]);
      for (const shift of [-1, 0, 1]) {
        context.beginPath();
        context.moveTo((a[0] + shift) * canvas.width, y(a[1]));
        context.lineTo((a[0] + d + shift) * canvas.width, y(b[1]));
        context.stroke();
      }
    }
    if (points.length === 1) context.fillRect(points[0][0] * canvas.width - 3, y(points[0][1]) - 3, 6, 6);
  };
  context.fillStyle = state.draw.color;
  for (const s of state.design.strokes) if (!s.hidden) line(s.points, s.color ?? (s.tool === "carve" ? "#000" : "#ddd"), s.width);
  if (live) line(live, state.draw.tool === "carve" ? "#000" : state.draw.color, state.draw.width);
}

const TOOLS = { color: "Color", carve: "Tallar", add: "Agregar material", knot: "Nudo" };

function surfaceTab() {
  const first = state.surface[0] ?? "pommel";
  const t = `design.textures.${first}`;
  const d = state.draw;
  const texture = state.design.textures[first];
  return `
  ${nav("Asta", 'part="shaft" data-tab="shape"', "Accesorios", 'tab="accessories"')}
  ${fold("texture", "Textura y veta", `
    <button type="button" class="wd-chip-wide" data-surface="all" aria-pressed="${state.surface.length === 4}">Varita completa</button>
    <div class="wd-grid2">${PART_IDS.map((p) => `<button type="button" class="wd-chip-wide" data-surface="${p}" aria-pressed="${state.surface.includes(p)}">${PART_LABELS[p]}</button>`).join("")}</div>
    <p class="wd-note">Elige una o varias piezas: los cambios se aplican a todas las elegidas.</p>
    <label class="wd-row"><span>Textura</span><select data-texture="type">${Object.entries(TEXTURES).map(([k, l]) => `<option value="${k}" ${texture.type === k ? "selected" : ""}>${l}</option>`).join("")}</select></label>
    <button type="button" class="wd-btn" id="wd-shuffle">↻ Cambiar variación</button>
    ${slider("Escala del patrón", `${t}.scale`, 0.4, 3, 0.1, (v) => `${v}×`)}${slider("Contraste", `${t}.contrast`, 0, 1, 0.01, percent)}${slider("Relieve", `${t}.raise`, 0, 1, 0.01, percent)}
    ${slider("Brillo · sólo vista", `${t}.sheen`, 0, 1, 0.01, percent)}${slider("Detalle fino", `${t}.fine`, 0, 1, 0.01, percent)}${slider("Grietas", `${t}.cracks`, 0, 1, 0.01, percent)}
    <p class="wd-note">El relieve cambia la forma. El contraste agrega un tono más oscuro que se imprime como otro color.</p>`)}
  <h2>Dibuja en la varita</h2>
  <p class="wd-cap">Zona</p><div class="wd-grid5">${["whole", ...PART_IDS].map((k) => chooser("draw.target", k, `<strong>${k === "whole" ? "Completa" : PART_LABELS[k]}</strong>`)).join("")}</div>
  <p class="wd-cap">Herramienta</p><div class="wd-grid4">${Object.entries(TOOLS).map(([k, l]) => chooser("draw.tool", k, `<strong>${l}</strong>`)).join("")}</div>
  ${toggle("Dibujar sobre el modelo 3D", "draw.on3d")}
  ${d.tool === "color" ? `<p class="wd-cap">Color del trazo</p>${swatches("draw.color", MATERIALS.Básico)}${fullPalette("draw.color")}` : ""}
  ${stepper("Ancho del pincel · mm", "draw.width", 0.5, 2)}
  ${d.tool === "color" ? "" : stepper("Profundidad · mm", "draw.depth", 0.2, 1)}
  ${fold("flat", "Dibujo en plano", `${stepper("Vueltas de espiral", "draw.turns", 1, 2)}<button type="button" class="wd-btn" id="wd-spiral">Agregar espiral</button><p class="wd-note">↔ Los lados se unen alrededor de la varita.</p>${flatCanvas()}`)}
  ${fold("layers", "Trazos", state.design.strokes.length
    ? `<ul class="wd-layers">${state.design.strokes.map((s, i) => `<li><span>${i + 1}. ${TOOLS[s.tool]}</span><button type="button" data-stroke-toggle="${i}">${s.hidden ? "Mostrar" : "Ocultar"}</button><button type="button" data-stroke-delete="${i}">Borrar</button></li>`).join("")}</ul><button type="button" class="wd-btn" id="wd-clear">Borrar todos</button>`
    : "<p class='wd-note'>Aún no hay trazos.</p>")}
  ${nav("Asta", 'part="shaft" data-tab="shape"', "Accesorios", 'tab="accessories"')}`;
}

function accessoriesTab() {
  const kind = state.accessory, a = state.accessories[kind], base = `accessories.${kind}`;
  const added = Object.values(state.accessories).filter((x) => x.added).length;
  return `
  ${nav("Superficie", 'tab="surface"', "Exportar", 'go="export"')}
  <h2>Accesorios</h2><p class="wd-note">Elige uno para probarlo con tu varita. Cada accesorio agregado sale en su propia placa. ${added} agregados.</p>
  <div class="wd-grid2">${Object.entries(ACCESSORIES).map(([k, info]) => chooser("accessory", k, `<strong>${info.label}</strong>${state.accessories[k].added ? "<small>✓ Agregado</small>" : ""}`, "wd-acc")).join("")}</div>
  <p class="wd-cap" id="wd-parts-count"></p>
  <h3>${ACCESSORIES[kind].label}</h3>
  <button type="button" class="wd-primary wd-wide" data-toggle="${base}.added">${a.added ? "✓ En la placa · quitar" : "+ Agregar a la placa"}</button>
  <p class="wd-cap">Cuerpo</p>${swatches(`${base}.body`, BODY_COLORS.map((c) => [c, c]))}${fullPalette(`${base}.body`)}
  ${toggle("Detalle en contraste", `${base}.contrast`)}
  ${a.contrast ? `<p class="wd-cap">Detalle</p>${swatches(`${base}.trim`, TRIM_COLORS.map((c) => [c, c]))}` : ""}
  ${kind === "named" ? `<label class="wd-row"><span>Nombre</span><input type="text" data-set="${base}.name" maxlength="30" value="${esc(a.name)}" placeholder="${esc(state.design.name)}"></label>` : ""}
  ${slider("Holgura radial · mm", `${base}.clearance`, 0.2, 4, 0.1)}
  ${kind === "stand" || kind === "named" || kind === "pedestal" ? slider("Altura del soporte · mm", `${base}.lift`, 6, 40, 1) : ""}
  <p class="wd-note">Imprime en plano. Las piezas con espiga entran a presión; pega sólo las uniones partidas.</p>`;
}

const colorLimit = () => {
  const { limit, custom } = state.export;
  return limit === "custom" ? custom : limit === 0 ? Infinity : limit;
};

function exportView() {
  const e = state.export;
  const plan = layout(state.design);
  const wand = reduceColors(buildWand(state.design, { quality: "compact", cuts: e.cuts }), colorLimit(), e.merges);
  const tallest = Math.max(...wand.pieces.map((p) => p.z1 - p.z0 + (p.z1 < plan.total ? 8 : 0)));
  const height = PRINTERS[e.printer].bed[2];
  const card = (path, value, label) => chooser(path, value, `<strong>${label}</strong>`);
  return `
  <button type="button" class="wd-btn" data-go="${state.back}">← ${state.back === "edit" ? "Volver a editar" : "Volver a plantillas"}</button>
  <h2 class="wd-title">Exporta tu varita</h2><p>${esc(state.design.name)} · ${plan.total.toFixed(0)} mm</p>
  <p class="wd-cap">Tipo de archivo</p><div class="wd-grid3">${card("export.format", "3mf", "3MF a color")}${card("export.format", "stl", "STL")}</div>
  <p class="wd-cap">Calidad de malla</p><div class="wd-grid3">${card("export.quality", "compact", "Ligera")}${card("export.quality", "balanced", "Equilibrada")}${card("export.quality", "fine", "Detalle fino")}</div>
  <p class="wd-cap">Piezas</p><div class="wd-grid4">
    <button type="button" class="wd-card" data-cut="full" aria-pressed="${!e.cuts.length}"><strong>Completa</strong></button>
    ${[["pommel", "Separar pomo / mango"], ["handle", "Separar mango / guarda"], ["guard", "Separar guarda / asta"]].map(([id, label]) => `<button type="button" class="wd-card" data-cut="${id}" aria-pressed="${e.cuts.includes(id)}"><strong>${label}</strong></button>`).join("")}</div>
  <p class="wd-note">Las uniones llevan espiga y caja para pegar o ensamblar a presión.</p>
  ${stepper("Largo de la varita (mm)", "design.total", 1)}
  <p class="${tallest > height ? "wd-warn" : "wd-note"}">Pieza más alta: ${tallest.toFixed(0)} mm / altura de la impresora: ${height} mm.${tallest > height ? " No cabe: separa piezas, reduce el largo o cambia de impresora. Puedes exportar de todos modos." : ""}</p>
  ${e.format === "3mf" ? `
    <p class="wd-cap">Límite de colores</p><div class="wd-grid5">${card("export.limit", 1, "Un color")}${card("export.limit", 4, "1 AMS · 4")}${card("export.limit", 8, "2 AMS · 8")}${card("export.limit", "custom", "A mi gusto")}${card("export.limit", 0, "Originales")}</div>
    ${e.limit === "custom" ? stepper("Número de colores", "export.custom", 1, 2) : ""}
    <p class="wd-note">${wand.palette.length} colores. Para fusionar: toca primero el que se queda y luego los que se reemplazan.</p>
    <div class="wd-swatches">${wand.palette.map((c) => `<button type="button" class="wd-swatch wd-big" style="background:${c}" data-pick="${c}" aria-label="${esc(colorName(c))}" title="${esc(colorName(c))}" aria-pressed="${e.picked.includes(c)}">${e.picked[0] === c ? "★" : ""}</button>`).join("")}</div>
    <div class="wd-grid3"><button type="button" class="wd-btn" id="wd-merge" ${e.picked.length < 2 ? "disabled" : ""}>Fusionar en ★</button><button type="button" class="wd-btn" id="wd-unmerge" ${e.history.length ? "" : "disabled"}>Deshacer fusión</button></div>
    ${wand.palette.length > 1 ? "<p class='wd-note'>Impresa de pie, cada color extra suma muchos cambios de filamento y purga. Con un color o contraste en 0 se imprime mucho más rápido.</p>" : ""}` : ""}
  <div class="wd-row"><span>Impresora</span><select data-set="export.printer" aria-label="Impresora">${Object.entries(PRINTERS).map(([name, p]) => `<option value="${name}" ${name === e.printer ? "selected" : ""}>${name} · ${p.bed[2]} mm · ${tallest > p.bed[2] ? "no cabe" : "cabe"}</option>`).join("")}</select></div>
  <label class="wd-row"><span>Boquilla</span><select data-set="export.nozzle"><option value="0.4" ${e.nozzle == 0.4 ? "selected" : ""}>0.4 mm</option><option value="0.2" ${e.nozzle == 0.2 ? "selected" : ""}>0.2 mm</option></select></label>
  <button type="button" class="wd-primary wd-wide" id="wd-export">Exportar ↓</button>`;
}

function render() {
  const side = $("#wd-side");
  const key = `${state.view}|${state.tab}|${state.part}`;
  const scroll = side.scrollTop;
  side.innerHTML = state.view === "starters" ? starters()
    : state.view === "export" ? exportView()
    : tabs() + (state.tab === "shape" ? shapeTab() : state.tab === "surface" ? surfaceTab() : accessoriesTab());
  side.scrollTop = side.dataset.key === key ? scroll : 0;
  side.dataset.key = key;
  paintFlat();
  view.draw3d(state.view === "edit" && state.tab === "surface" && state.draw.on3d);
}

// ── Acciones ────────────────────────────────────────────────────────────────

const NUMBER_LIMITS = {
  "design.total": LIMITS.total, "design.lengths.pommel": LIMITS.pommel, "design.lengths.handle": LIMITS.handle,
  "design.lengths.guard": LIMITS.guard, "draw.width": [0.5, 20], "draw.depth": [0.2, 4], "draw.turns": [1, 30], "export.custom": [1, 16],
};

function setNumber(path, value) {
  if (!Number.isFinite(value)) return render();
  let [lo, hi] = NUMBER_LIMITS[path];
  // El asta no puede quedar más corta que el mínimo.
  const l = state.design.lengths;
  if (path === "design.total") lo = Math.max(lo, l.pommel + l.handle + l.guard + LIMITS.shaftMin);
  if (path.startsWith("design.lengths.")) hi = Math.min(hi, state.design.total - (l.pommel + l.handle + l.guard - get(path)) - LIMITS.shaftMin);
  set(path, Math.round(clamp(value, lo, hi) * 10) / 10);
  render();
  if (path.startsWith("design.")) refresh();
  else if (path.startsWith("export.")) refresh();
}

function addStroke(points) {
  const d = state.draw;
  state.design.strokes.push({
    tool: d.tool, target: d.target, color: d.tool === "color" ? d.color : null,
    width: d.width, depth: d.depth, points: d.tool === "knot" ? [points[0]] : points,
  });
  render();
  refresh();
}

function choose(path, raw) {
  const value = path === "export.limit" && raw !== "custom" ? Number(raw) : raw;
  set(path, value);
  if (path === "export.limit") Object.assign(state.export, { merges: {}, history: [], picked: [] });
  render();
  refresh(0);
}

function go(where) {
  if (where === "export") {
    state.back = state.view === "export" ? state.back : state.view;
    Object.assign(state.export, { merges: {}, history: [], picked: [] });
  }
  state.view = where;
  render();
  refresh(0);
}

function randomize() {
  const pick = (list) => list[Math.floor(Math.random() * list.length)];
  const design = copy(pick(STARTERS).design);
  design.name = "Al azar";
  const material = pick(Object.values(MATERIALS));
  const colors = [pick(material)[1], pick(MATERIALS.Metal)[1], pick(material)[1]];
  PART_IDS.forEach((id, i) => {
    const part = design.parts[id];
    part.preset = Math.floor(Math.random() * PRESETS[id].length);
    part.pattern = pick(["none", ...Object.entries(PATTERNS).filter(([, [, parts]]) => parts.includes(id)).map(([k]) => k)]);
    part.section = pick(["circle", "circle", "circle", "square", "lobes", "flutes", "points"]);
    part.turns = pick([0, 0.5, 1, 2]);
    part.color = colors[[1, 0, 1, 2][i]];
  });
  state.design = design;
  render();
  refresh(0);
}

async function exportFile() {
  const e = state.export;
  toast("");
  const button = $("#wd-export");
  button.disabled = true;
  button.textContent = "Exportando…";
  await new Promise((r) => setTimeout(r, 30));
  try {
    const wand = reduceColors(buildWand(state.design, { quality: e.quality, cuts: e.cuts }), e.format === "stl" ? 1 : colorLimit(), e.merges);
    const bed = PRINTERS[e.printer].bed;
    const items = wand.pieces.map((p) => ({ ...p, name: p.ids.map((id) => PART_LABELS[id]).join(" y ") }));
    const plates = packPlates(items, bed).map((list) => list.map((p) => ({
      name: p.name,
      parts: [{ name: p.name, color: wand.palette[0], palette: wand.palette, mesh: { vertices: p.positions, triangles: p.triangles, paint: p.paint } }],
    })));
    for (const [kind, options] of Object.entries(state.accessories)) {
      if (!options.added) continue;
      const { parts } = await accessory(kind);
      for (const list of packPlates(parts, bed)) {
        plates.push(list.map((p) => {
          // Con un solo color (o STL) todo usa el filamento de la varita.
          const color = e.format === "stl" || e.limit === 1 ? wand.palette[0] : p.color;
          return { name: p.name, parts: [{ name: p.name, color, mesh: { vertices: p.positions, triangles: p.triangles } }] };
        }));
      }
    }
    let bytes;
    if (e.format === "3mf") bytes = await to3MF(plates, { printer: e.printer, nozzle: Number(e.nozzle) });
    else {
      // En STL no hay placas: cada una se recorre hacia un lado.
      const flat = plates.flatMap((objects, i) => objects.map((o) => ({
        ...o,
        parts: o.parts.map((p) => {
          const vertices = Float32Array.from(p.mesh.vertices);
          for (let k = 0; k < vertices.length; k += 3) vertices[k] += i * (bed[0] + 20);
          return { ...p, mesh: { vertices, triangles: p.mesh.triangles } };
        }),
      })));
      bytes = toSTL(flat);
    }
    const link = document.createElement("a");
    link.href = URL.createObjectURL(new Blob([bytes], { type: e.format === "3mf" ? "model/3mf" : "model/stl" }));
    link.download = `varita-${state.design.name.replace(/[^\p{L}\p{N}]+/gu, "-")}.${e.format}`;
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 10000);
  } catch (error) {
    toast(`No se pudo exportar: ${error.message}`);
  }
  button.disabled = false;
  button.textContent = "Exportar ↓";
}

// ── Eventos ─────────────────────────────────────────────────────────────────

const side = $("#wd-side");

side.addEventListener("click", (event) => {
  const el = event.target.closest("button");
  if (!el || el.disabled) return;
  const d = el.dataset;
  // Los botones de navegación pueden llevar pieza y pestaña a la vez.
  if (d.part || d.tab) {
    if (d.part) state.part = d.part;
    if (d.tab) state.tab = d.tab;
    state.node = -1;
    render();
    refresh(0);
    if (d.tab === "accessories") view.frameAccessory(state.design.total);
    else if (d.tab) view.fit();
  } else if (d.go) { go(d.go); if (d.go !== "edit") view.fit(); }
  else if (d.starter) {
    state.starter = Number(d.starter);
    state.design = copy(STARTERS[state.starter].design);
    render();
    refresh(0);
  } else if (d.choose) {
    choose(d.choose, d.value);
    if (d.choose === "accessory") view.frameAccessory(state.design.total);
  } else if (d.toggle) { set(d.toggle, !get(d.toggle)); render(); refresh(0); }
  else if (d.step) setNumber(d.step, get(d.step) + Number(d.by));
  else if (d.preset) {
    Object.assign(state.design.parts[state.part], { preset: Number(d.preset), nodes: null });
    state.node = -1;
    render();
    refresh(0);
  } else if (d.surface) {
    if (d.surface === "all") state.surface = [...PART_IDS];
    else if (state.surface.length === 4) state.surface = [d.surface];
    else if (state.surface.includes(d.surface)) state.surface = state.surface.length > 1 ? state.surface.filter((p) => p !== d.surface) : state.surface;
    else state.surface = PART_IDS.filter((p) => p === d.surface || state.surface.includes(p));
    render();
  } else if (d.cut) {
    const cuts = state.export.cuts;
    state.export.cuts = d.cut === "full" ? [] : cuts.includes(d.cut) ? cuts.filter((c) => c !== d.cut) : [...cuts, d.cut];
    render();
    refresh(0);
  } else if (d.pick) {
    const picked = state.export.picked;
    state.export.picked = picked.includes(d.pick) ? picked.filter((c) => c !== d.pick) : [...picked, d.pick];
    render();
  } else if (d.strokeToggle) {
    const s = state.design.strokes[d.strokeToggle];
    s.hidden = !s.hidden;
    render();
    refresh();
  } else if (d.strokeDelete) { state.design.strokes.splice(Number(d.strokeDelete), 1); render(); refresh(); }
  else if (el.id === "wd-clear") { state.design.strokes = []; render(); refresh(); }
  else if (el.id === "wd-random") randomize();
  else if (el.id === "wd-export") exportFile();
  else if (el.id === "wd-merge") {
    const e = state.export;
    const [keep, ...others] = e.picked;
    e.history.push({ ...e.merges });
    for (const color of others) e.merges[color] = keep;
    e.picked = [];
    render();
    refresh(0);
  } else if (el.id === "wd-unmerge") { state.export.merges = state.export.history.pop(); state.export.picked = []; render(); refresh(0); }
  else if (el.id === "wd-shuffle") {
    for (const id of state.surface) state.design.textures[id].seed = 1 + Math.floor(Math.random() * 999);
    refresh(0);
  } else if (el.id === "wd-spiral") {
    const plan = layout(state.design);
    const [z0, z1] = state.draw.target === "whole" ? [0, plan.total] : plan.ranges[state.draw.target];
    const turns = state.draw.turns, n = turns * 24;
    addStroke(Array.from({ length: n + 1 }, (_, i) => [((i / n) * turns) % 1, z0 + ((z1 - z0) * i) / n]));
  } else if (el.id === "wd-node-corner" || el.id === "wd-node-delete" || el.id === "wd-node-reset") {
    const part = state.design.parts[state.part];
    if (el.id === "wd-node-reset") part.nodes = null;
    else if (state.node >= 0) {
      const nodes = copy(nodesOf(state.design, state.part));
      if (el.id === "wd-node-corner") nodes[state.node][2] ^= 1;
      // Los extremos no se borran: marcan las uniones.
      else if (state.node > 0 && state.node < nodes.length - 1) nodes.splice(state.node, 1);
      part.nodes = nodes;
    }
    if (el.id !== "wd-node-corner") state.node = -1;
    render();
    refresh(0);
  }
});

side.addEventListener("input", (event) => {
  const el = event.target;
  if (!el.dataset.set || el.tagName === "SELECT") return;
  const value = el.type === "range" ? Number(el.value) : el.value;
  set(el.dataset.set, value);
  // Las texturas se aplican a todas las piezas elegidas.
  const match = el.dataset.set.match(/^design\.textures\.\w+\.(\w+)$/);
  if (match) for (const id of state.surface) state.design.textures[id][match[1]] = value;
  if (el.type === "range") {
    const out = el.parentElement.querySelector("output");
    out.textContent = el.dataset.percent === "true" ? percent(value) : el.dataset.set.endsWith(".scale") ? `${value}×` : value;
  }
  refresh(120);
});

side.addEventListener("change", (event) => {
  const el = event.target;
  if (el.dataset.number) setNumber(el.dataset.number, Number(el.value));
  else if (el.dataset.texture) {
    for (const id of state.surface) state.design.textures[id][el.dataset.texture] = el.value;
    render();
    refresh(0);
  } else if (el.tagName === "SELECT" && el.dataset.set) {
    set(el.dataset.set, el.value);
    const material = el.dataset.set.match(/^design\.parts\.(\w+)\.material$/);
    if (material) state.design.parts[material[1]].color = MATERIALS[el.value][0][1];
    render();
    refresh(0);
  } else if (el.type === "color") { render(); refresh(0); }
});

side.addEventListener("toggle", (event) => {
  const key = event.target.dataset?.fold;
  if (!key || state.open[key] === event.target.open) return;
  state.open[key] = event.target.open;
  if (key === "advanced" || key === "flat") render();
}, true);

// Arrastre en el perfil, la sección personalizada y el dibujo en plano.
side.addEventListener("pointerdown", (event) => {
  const profile = event.target.closest("#wd-profile"), radial = event.target.closest("#wd-radial"), flat = event.target.closest("#wd-flat");
  if (!profile && !radial && !flat) return;
  event.preventDefault();
  const target = (profile || radial || flat).getBoundingClientRect();
  const local = (e, w, h) => [((e.clientX - target.left) / target.width) * w, ((e.clientY - target.top) / target.height) * h];
  const follow = (move, up) => {
    const stop = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", stop);
      up?.();
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", stop);
  };

  if (flat) {
    const plan = layout(state.design);
    const [z0, z1] = state.draw.target === "whole" ? [0, plan.total] : plan.ranges[state.draw.target];
    const point = (e) => {
      const [x, y] = local(e, 1, 1);
      return [clamp(x, 0, 0.999), z0 + (1 - clamp(y, 0, 1)) * (z1 - z0)];
    };
    const points = [point(event)];
    paintFlat(points);
    follow((e) => { points.push(point(e)); paintFlat(points); }, () => addStroke(points));
    return;
  }

  if (radial) {
    const index = event.target.dataset.radial;
    if (index === undefined) return;
    const values = state.design.parts[state.part].custom;
    follow((e) => {
      const [x, y] = local(e, 160, 160);
      values[index] = Math.round(clamp(Math.hypot(x - 80, y - 80) / 45, 0.4, 1.6) * 100) / 100;
      $("#wd-radial").outerHTML = customSection(`design.parts.${state.part}.custom`);
      refresh(120);
    }, render);
    return;
  }

  const part = state.design.parts[state.part];
  const nodes = copy(nodesOf(state.design, state.part));
  const length = layout(state.design).lengths[state.part];
  const point = (e) => {
    const [x, y] = local(e, 300, 160);
    return [clamp((150 - y) / 140, 0, 1), Math.round(clamp(((x - 20) / 260) * LIMITS.radius[1], ...LIMITS.radius) * 10) / 10];
  };
  const gap = 1 / length; // los puntos quedan a 1 mm o más
  let index = event.target.dataset.node === undefined ? -1 : Number(event.target.dataset.node);
  if (index < 0) {
    const [t, r] = point(event);
    if (nodes.some((n) => Math.abs(n[0] - t) < gap)) return;
    index = nodes.findIndex((n) => n[0] > t);
    nodes.splice(index, 0, [t, r, 0]);
    part.nodes = nodes;
    refresh();
  }
  state.node = index;
  follow((e) => {
    let [t, r] = point(e);
    if (index === 0) t = 0;
    else if (index === nodes.length - 1) t = 1;
    else t = clamp(t, nodes[index - 1][0] + gap, nodes[index + 1][0] - gap);
    nodes[index] = [t, r, nodes[index][2]];
    part.nodes = nodes;
    $("#wd-profile").parentElement.querySelector("polyline").setAttribute("points", Array.from({ length: 80 }, (_, i) => `${20 + (radiusAt(nodes, i / 79) / LIMITS.radius[1]) * 260},${150 - (i / 79) * 140}`).join(" "));
    refresh(120);
  }, render);
  render();
});

$("#wd-fit").addEventListener("click", () => view.fit());
$("#wd-zoom-in").addEventListener("click", () => view.zoom(0.8));
$("#wd-zoom-out").addEventListener("click", () => view.zoom(1.25));
$("#wd-grip").addEventListener("click", () => {
  const [z0, z1] = layout(state.design).ranges.handle;
  view.grip((z0 + z1) / 2, (z1 - z0) * 1.6);
});
$("#wd-colors").addEventListener("click", () => go("export"));

render();
refresh(0);
view.fit();
setTimeout(makeThumbnails, 200);
