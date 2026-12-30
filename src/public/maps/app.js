// Flujo del generador de mapas 3D: elegir área, personalizar, ver y exportar.
import { LAYERS, PALETTES, PRINTERS, ROAD_TYPES, projector, shapePoints } from "./geo.js";
import { parseOSM, summarize } from "./osm.js";
import { DEFAULTS } from "./engine.js";
import { EDGES, FRAME_DEFAULTS, LOOKS, TEXTURES } from "./frame.js";
import { createPicker, MAX_SIZE, MIN_SIZE } from "./picker.js";
import { createViewer } from "./viewer.js";
import { svgRaster, textRaster, rects, unitPolygons } from "./raster.js";

const $ = (selector) => document.querySelector(selector);
const esc = (text) => String(text ?? "").replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const inventory = JSON.parse($("#m3-filaments").textContent);

const area = { center: { lng: -100.9764, lat: 22.1517 }, size: 600, rotation: 0, shape: "square", custom: null };
const state = {
  step: 1,
  name: "San Luis Potosí",
  settings: structuredClone(DEFAULTS),
  frame: { ...FRAME_DEFAULTS },
  frameSvg: null,
  colors: Object.fromEntries(Object.entries(LAYERS).map(([key, value]) => [key, value.color])),
  multicolor: true,
  colorTarget: "terrain",
  openLayer: null,
  panel: "city",
  printer: "A1",
  placement: { x: 0, y: 0, rotation: 0 },
  handles: "off",
  selected: [],
  shapeIndex: null,
  summary: null,
  relief: 0,
  frameSize: null,
};

// ── Worker ──────────────────────────────────────────────────────────────────

let worker, sequence = 0, pending = new Map(), sceneData = null;

function startWorker() {
  worker?.terminate();
  for (const { reject } of pending.values()) reject(new Error("cancelado"));
  pending = new Map();
  worker = new Worker("/public/maps/worker.js", { type: "module" });
  worker.onmessage = ({ data }) => {
    const request = pending.get(data.id);
    pending.delete(data.id);
    data.error ? request?.reject(new Error(data.error)) : request?.resolve(data.result);
  };
  worker.onerror = (event) => {
    for (const { reject } of pending.values()) reject(new Error(event.message || "No se pudo iniciar el motor 3D."));
    pending.clear();
  };
}

const call = (type, payload) => new Promise((resolve, reject) => {
  const id = ++sequence;
  pending.set(id, { resolve, reject });
  worker.postMessage({ id, type, ...payload });
});

// ── Avisos ──────────────────────────────────────────────────────────────────

function toast(message) {
  const box = $("#m3-error");
  box.textContent = message;
  box.hidden = !message;
}

let abort = null;
function busy(title, detail) {
  $("#m3-busy").hidden = !title;
  if (!title) return;
  $("#m3-busy-title").textContent = title;
  $("#m3-busy-detail").textContent = detail ?? "";
}

// ── Datos ───────────────────────────────────────────────────────────────────

const cache = new Map();

async function fetchOSM(signal) {
  const geo = projector(area.center, area.rotation);
  const r = area.size / 2;
  const corners = [[-r, -r], [r, -r], [r, r], [-r, r]].map(([x, y]) => geo.toGeo(x, y));
  const lngs = corners.map((c) => c[0]), lats = corners.map((c) => c[1]);
  const query = new URLSearchParams({
    s: Math.min(...lats).toFixed(5), w: Math.min(...lngs).toFixed(5),
    n: Math.max(...lats).toFixed(5), e: Math.max(...lngs).toFixed(5),
  }).toString();
  if (cache.has(query)) return cache.get(query);
  const response = await fetch(`/admin/herramientas/mapa3d/datos?${query}`, { signal });
  if (!response.ok) throw new Error(await response.text());
  const json = await response.json();
  cache.set(query, json);
  return json;
}

// Elevación desde los mosaicos abiertos "terrarium" (metros codificados en RGB).
async function fetchElevation(signal) {
  const geo = projector(area.center, area.rotation);
  const zoom = Math.max(8, Math.min(14, Math.floor(Math.log2((40075016 * Math.cos((area.center.lat * Math.PI) / 180)) / area.size))));
  const tiles = new Map();
  const tile = (x, y) => {
    const key = `${x}/${y}`;
    if (!tiles.has(key)) {
      tiles.set(key, fetch(`https://s3.amazonaws.com/elevation-tiles-prod/terrarium/${zoom}/${key}.png`, { signal })
        .then((r) => (r.ok ? r.blob() : Promise.reject(new Error("relieve no disponible"))))
        .then(async (blob) => {
          const bitmap = await createImageBitmap(blob, { colorSpaceConversion: "none", premultiplyAlpha: "none" });
          const canvas = new OffscreenCanvas(256, 256);
          const context = canvas.getContext("2d", { willReadFrequently: true });
          context.drawImage(bitmap, 0, 0);
          return context.getImageData(0, 0, 256, 256).data;
        }));
    }
    return tiles.get(key);
  };
  const n = 96, data = new Array(n * n);
  const jobs = [];
  for (let j = 0; j < n; j++) {
    for (let i = 0; i < n; i++) {
      const [lng, lat] = geo.toGeo((i / (n - 1) - 0.5) * area.size, (j / (n - 1) - 0.5) * area.size);
      const scale = 2 ** zoom, rad = (lat * Math.PI) / 180;
      const px = ((lng + 180) / 360) * scale, py = ((1 - Math.asinh(Math.tan(rad)) / Math.PI) / 2) * scale;
      const x = Math.floor(px), y = Math.floor(py);
      jobs.push(tile(x, y).then((pixels) => {
        const at = (Math.floor((py - y) * 256) * 256 + Math.floor((px - x) * 256)) * 4;
        data[j * n + i] = Math.max(0, pixels[at] * 256 + pixels[at + 1] + pixels[at + 2] / 256 - 32768);
      }));
    }
  }
  await Promise.all(jobs);
  return { n, size: area.size, data };
}

// ── Paso 1 → 2: escanear ────────────────────────────────────────────────────

async function scan() {
  toast("");
  abort = new AbortController();
  busy("Escaneando la zona", "Leyendo datos del mapa…");
  try {
    const osm = await fetchOSM(abort.signal);
    busy("Escaneando la zona", "Midiendo el relieve…");
    const elevation = await fetchElevation(abort.signal).catch((error) => {
      if (error.name === "AbortError") throw error;
      toast("No se pudo leer el relieve: el terreno saldrá plano.");
      return null;
    });
    const shape = shapePoints(area.shape, area.custom);
    const data = parseOSM(osm, projector(area.center, area.rotation), area.size);
    state.summary = summarize(data, shape, area.size);
    state.relief = elevation ? Math.round(elevation.data.reduce((m, v) => Math.max(m, v), 0) - elevation.data.reduce((m, v) => Math.min(m, v), Infinity)) : 0;
    state.settings.edits = {};
    state.settings.shapes = [];
    state.selected = [];
    sceneData = { data, elevation, shape, sizeM: area.size };
    startWorker();
    await call("scene", { scene: sceneData });
    setStep(2);
  } catch (error) {
    if (error.name !== "AbortError") toast(error.message || "No se pudieron leer los datos del mapa.");
  } finally {
    abort = null;
    busy(null);
  }
}

// ── Armado ──────────────────────────────────────────────────────────────────

let viewer = null, building = false, queued = false, framing = false, frameQueued = false, built = false;

const colorFor = (layer, own) => (state.multicolor ? own ?? state.colors[layer] : state.colors.terrain);

async function rebuild() {
  if (building) { queued = true; return; }
  building = true;
  $("#m3-status").textContent = "Armando…";
  try {
    const layers = await call("build", { settings: state.settings });
    viewer.setMap(layers, colorFor);
    built = true;
    $("#m3-status").textContent = "";
    if (state.panel === "size") renderPanel();
  } catch (error) {
    if (error.message !== "cancelado") toast(`No se pudo armar el modelo: ${error.message}`);
    $("#m3-status").textContent = "";
  }
  building = false;
  busy(null);
  if (queued) { queued = false; rebuild(); }
}

let timer = 0, frameTimer = 0;
const scheduleBuild = () => { clearTimeout(timer); timer = setTimeout(rebuild, 250); };
const scheduleFrame = () => { clearTimeout(frameTimer); frameTimer = setTimeout(refreshFrame, 250); };

const frameExtra = () => ({
  text: state.frame.text.trim() ? rects(textRaster(state.frame.text.trim())) : null,
  pattern: state.frameSvg,
});
const frameColors = () => [state.multicolor ? state.colors.frame : state.colors.terrain, state.multicolor ? state.colors.text : state.colors.terrain];

async function refreshFrame() {
  $("#m3-frame-toggle").setAttribute("aria-pressed", state.frame.on);
  if (!state.frame.on) {
    state.frameSize = null;
    viewer.setFrame(null);
    return;
  }
  if (framing) { frameQueued = true; return; }
  framing = true;
  $("#m3-status").textContent = "Armando el marco…";
  try {
    const result = await call("frame", { settings: state.settings, frame: state.frame, extra: frameExtra() });
    state.frameSize = [result.width, result.height];
    viewer.setFrame(state.frame.on ? result.parts : null, frameColors(), state.frame.back ? state.frame.backThickness : 0);
    if (state.panel === "frame" || state.panel === "size") renderPanel();
  } catch (error) {
    if (error.message !== "cancelado") toast(`No se pudo armar el marco: ${error.message}`);
  }
  $("#m3-status").textContent = "";
  framing = false;
  if (frameQueued) { frameQueued = false; refreshFrame(); }
}

// ── Exportar ────────────────────────────────────────────────────────────────

let exportRequest = null;

function askExport(format, what) {
  exportRequest = { format, what };
  if (format === "stl") return runExport();
  $("#m3-printer").value = state.printer;
  $("#m3-export").showModal();
}

function fits(printer) {
  const [w, d] = PRINTERS[printer].bed;
  const size = state.settings.widthMm;
  const frame = state.frame.on && state.frameSize ? state.frameSize : [0, 0];
  return Math.max(size, frame[0]) <= w && Math.max(size, frame[1]) <= d;
}

async function runExport() {
  const { format, what } = exportRequest;
  const nozzle = Number($("#m3-nozzle").value);
  if (format === "3mf") state.printer = $("#m3-printer").value;
  $("#m3-export").close();
  busy("Exportando", "Uniendo las piezas por color…");
  try {
    const colors = state.multicolor ? state.colors : Object.fromEntries(Object.keys(state.colors).map((k) => [k, state.colors.terrain]));
    const settings = state.multicolor ? state.settings : {
      ...state.settings,
      edits: Object.fromEntries(Object.entries(state.settings.edits).map(([k, v]) => [k, { ...v, color: undefined }])),
      shapes: state.settings.shapes.map((s) => ({ ...s, color: undefined })),
    };
    if (!state.multicolor) await call("build", { settings });
    const bytes = await call("export", {
      settings, frame: state.frame, extra: frameExtra(), colors, format, what,
      placement: state.placement, printer: state.printer, nozzle,
    });
    const link = document.createElement("a");
    link.href = URL.createObjectURL(new Blob([bytes], { type: format === "3mf" ? "model/3mf" : "model/stl" }));
    link.download = `${state.name.replace(/[^\p{L}\p{N}]+/gu, "-") || "mapa"}${what === "frame" ? "-marco" : ""}.${format}`;
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 10000);
  } catch (error) {
    if (error.message !== "cancelado") toast(`No se pudo exportar: ${error.message}`);
  }
  busy(null);
}

// ── Plantillas ──────────────────────────────────────────────────────────────

const get = (path) => path.split(".").reduce((o, k) => o?.[k], state);
const set = (path, value) => {
  const keys = path.split(".");
  const last = keys.pop();
  keys.reduce((o, k) => (o[k] ??= {}), state)[last] = value;
};

const slider = (label, path, min, max, step = 1, fallback = 100) =>
  `<label class="m3-slider"><span>${label}</span><input type="range" data-set="${path}" min="${min}" max="${max}" step="${step}" value="${get(path) ?? fallback}"><output>${get(path) ?? fallback}</output></label>`;

const toggle = (label, path) =>
  `<div class="m3-row"><span>${label}</span><button type="button" class="m3-switch" role="switch" aria-checked="${Boolean(get(path))}" aria-label="${label}" data-toggle="${path}"><i></i></button></div>`;

const choice = (path, value, title, note = "", extra = "") =>
  `<button type="button" class="m3-card" data-choose="${path}" data-value="${value}" aria-pressed="${get(path) === value}">${extra}<strong>${title}</strong>${note ? `<small>${note}</small>` : ""}</button>`;

const colorName = (hex) =>
  [...Object.values(PALETTES).flat()].find(([, h]) => h.toLowerCase() === hex.toLowerCase())?.[0]
  ?? inventory.find((f) => f.color_hex.toLowerCase() === hex.toLowerCase())?.name ?? hex;

function swatches(path) {
  const current = String(get(path) ?? "").toLowerCase();
  const button = ([name, hex]) => `<button type="button" class="m3-swatch" style="background:${hex}" data-choose="${path}" data-value="${hex}" aria-label="${esc(name)}" title="${esc(name)}" aria-pressed="${current === hex.toLowerCase()}"></button>`;
  const groups = { ...PALETTES };
  if (inventory.length) groups["Mis filamentos"] = inventory.map((f) => [f.name, f.color_hex]);
  return Object.entries(groups).map(([name, list]) => `<p class="m3-cap">${name}</p><div class="m3-swatches">${list.map(button).join("")}</div>`).join("");
}

const treeCards = () => `<div class="m3-grid3">
  ${choice("settings.trees.style", "classic", "Clásico", "", '<i class="m3-tree classic"></i>')}
  ${choice("settings.trees.style", "leafy", "Frondoso", "", '<i class="m3-tree leafy"></i>')}
  ${choice("settings.trees.style", "grand", "Grande", "", '<i class="m3-tree grand"></i>')}
</div>`;

const terrainCards = () => `<div class="m3-grid2">
  ${choice("settings.terrain.mode", "smooth", "Suave", "Sin baches, con pendientes")}
  ${choice("settings.terrain.mode", "flat", "Plano", "Un solo nivel")}
</div>`;

function customise() {
  const s = state.summary;
  const rows = [
    ["terrain", state.relief ? `${state.relief} m de desnivel` : "Zona plana", true],
    ["landmarks", `${s.landmarks} destacados o altos`, s.landmarks],
    ["buildings", `${s.buildings} edificios · ${s.roofs} techos con forma`, s.buildings],
    ["roads", `${s.roadKm.toFixed(1)} km`, s.roadKm > 0],
    ["trees", `${s.trees} árboles mapeados`, s.trees || s.grass],
    ["grass", `${s.grass} áreas`, s.grass],
    ["water", `${s.water} cuerpos`, s.water],
  ].filter(([, , show]) => show);
  return `
  <header><h2>Personaliza tu modelo</h2><p>${area.size} m · ${rows.length} capas encontradas. Toca una capa para elegir su color de filamento.</p></header>
  <div class="m3-scroll">
    ${rows.map(([key, note]) => `
      <div class="m3-layer">
        <button type="button" data-layer="${key}" aria-expanded="${state.openLayer === key}">
          <i style="background:${state.colors[key]}"></i>
          <span><strong>${LAYERS[key].label}</strong><small>${note}</small></span>
          <em>${esc(colorName(state.colors[key]))}</em>
        </button>
        ${state.openLayer === key ? `<div class="m3-palette">${swatches(`colors.${key}`)}</div>` : ""}
      </div>`).join("")}
    ${s.trees || s.grass ? `<div class="m3-block"><h3>Estilo de árbol</h3><p>En parques, bosques y árboles mapeados · 6 mm de alto</p>${treeCards()}</div>` : ""}
    <div class="m3-block"><h3>Forma del terreno</h3><p>${state.relief} m de cambio de altura en esta zona.</p>${terrainCards()}
      ${slider("Relieve (%)", "settings.terrain.relief", 0, 400, 10, 150)}<p>Exagera las colinas para que se noten al imprimir.</p></div>
  </div>
  <footer><button type="button" class="m3-primary" id="m3-generate">Generar modelo 3D</button></footer>`;
}

const section = (n, title, body, aside = "") => `<section><h4><b>${n}</b>${title}<small>${aside}</small></h4>${body}</section>`;

const PANELS = {
  city: ["Manipular ciudad", () => {
    const t = state.settings.roads.types;
    return section(1, "Edificios", `<p class="m3-cap">Destacados</p>${slider("Tamaño", "settings.sizes.landmarkSize", 50, 200)}${slider("Altura", "settings.sizes.landmarkHeight", 25, 400)}<p class="m3-cap">Demás edificios</p>${slider("Altura", "settings.sizes.height", 25, 400)}`, "100 = tamaño real")
      + section(2, "Suelo", `<p class="m3-cap">Colinas</p>${terrainCards()}${slider("Relieve", "settings.terrain.relief", 0, 400, 10, 150)}${slider("Grosor del suelo", "settings.terrain.thickness", 50, 400, 10)}`)
      + section(3, "Calles, árboles y agua", `${slider("Ancho de calles", "settings.roads.width", 50, 300, 5)}${slider("Alto de calles", "settings.roads.height", 50, 300, 5)}${slider("Tamaño de árboles", "settings.trees.size", 50, 250, 5)}${treeCards()}${toggle("Mostrar agua", "settings.water.show")}${state.settings.water.show ? slider("Grosor del agua", "settings.water.height", 50, 300, 10) : ""}`)
      + section(4, "Mostrar u ocultar", `
        <div class="m3-grid3">${[["roads", "Calles"], ["trees", "Árboles"], ["grass", "Pasto"]].map(([k, label]) => `<button type="button" class="m3-card" data-toggle="settings.${k}.show" aria-pressed="${state.settings[k].show}"><strong>${label}</strong></button>`).join("")}</div>
        <div class="m3-block"><h3>Tipos de calle <small>${Object.values(t).filter(Boolean).length}/4 visibles</small></h3>
          <div class="m3-row"><span>Optimizar calles<small>Sólo avenidas principales</small></span><button type="button" class="m3-switch" role="switch" aria-label="Optimizar calles" aria-checked="${t.main && !t.local && !t.service && !t.path}" id="m3-optimize"><i></i></button></div>
          ${Object.entries(ROAD_TYPES).map(([key, r]) => `<div class="m3-row"><span>${r.label}</span><button type="button" class="m3-eye" data-toggle="settings.roads.types.${key}" aria-pressed="${t[key]}">${t[key] ? "Visible" : "Oculta"}</button></div>`).join("")}
        </div>
        <p>Lo oculto tampoco sale en la descarga. No se borra: vuelve a activarlo cuando quieras.</p>`);
  }],
  edit: ["Editar edificios", () => {
    const ids = state.selected;
    const removed = Object.values(state.settings.edits).filter((e) => e.removed).length;
    if (!ids.length) {
      return `<p>Haz clic en un edificio de la vista 3D. Con Ctrl eliges varios.</p>${Object.keys(state.settings.edits).length ? `<button type="button" class="m3-btn" id="m3-edit-reset">Restaurar todos${removed ? ` (${removed} quitados)` : ""}</button>` : ""}`;
    }
    const edit = state.settings.edits[ids[0]] ?? {};
    const field = (label, key, min, max, step, fallback) => `<label class="m3-slider"><span>${label}</span><input type="range" data-edit="${key}" min="${min}" max="${max}" step="${step}" value="${edit[key] ?? fallback}"><output>${edit[key] ?? fallback}</output></label>`;
    return `<p><strong>${ids.length} ${ids.length === 1 ? "edificio seleccionado" : "edificios seleccionados"}</strong></p>
      ${field("Tamaño (%)", "scale", 30, 300, 5, 100)}${field("Altura (%)", "height", 20, 500, 5, 100)}${field("Mover X (mm)", "dx", -20, 20, 0.5, 0)}${field("Mover Y (mm)", "dy", -20, 20, 0.5, 0)}
      <p class="m3-cap">Color</p>
      <div class="m3-swatches">${PALETTES["Bambu PLA Basic"].map(([name, hex]) => `<button type="button" class="m3-swatch" style="background:${hex}" data-edit-color="${hex}" title="${name}" aria-label="${name}" aria-pressed="${edit.color === hex}"></button>`).join("")}</div>
      <div class="m3-grid2"><button type="button" class="m3-btn m3-danger" id="m3-edit-remove">Quitar</button><button type="button" class="m3-btn" id="m3-edit-clear">Restaurar</button></div>`;
  }],
  shapes: ["Figuras y SVG", () => {
    const list = state.settings.shapes;
    const i = list[state.shapeIndex] ? state.shapeIndex : list.length - 1;
    const current = list[i];
    return `<p>Corazones, estrellas, pines o tu logotipo, de pie sobre el mapa.</p>
      <div class="m3-grid3">${[["heart", "Corazón"], ["star", "Estrella"], ["pin", "Pin"], ["round", "Círculo"], ["square", "Cuadro"], ["hexagon", "Hexágono"]].map(([k, l]) => `<button type="button" class="m3-card" data-add="${k}"><strong>${l}</strong></button>`).join("")}</div>
      <label class="m3-btn m3-file">Subir SVG<input type="file" id="m3-shape-svg" accept=".svg,image/svg+xml" class="sr-only"></label>
      ${current ? `<div class="m3-chips">${list.map((s, n) => `<button type="button" data-shape="${n}" aria-pressed="${n === i}">${n + 1}. ${esc(s.label)}</button>`).join("")}</div>
        ${slider("Posición X (mm)", `settings.shapes.${i}.x`, -150, 150, 0.5, 0)}${slider("Posición Y (mm)", `settings.shapes.${i}.y`, -150, 150, 0.5, 0)}
        ${slider("Tamaño (mm)", `settings.shapes.${i}.size`, 3, 80, 0.5, 14)}${slider("Altura (mm)", `settings.shapes.${i}.height`, 1, 60, 0.5, 10)}${slider("Giro (°)", `settings.shapes.${i}.rotation`, 0, 359, 1, 0)}
        ${swatches(`settings.shapes.${i}.color`)}
        <button type="button" class="m3-btn m3-danger" data-remove-shape="${i}">Quitar figura</button>` : ""}`;
  }],
  color: ["Color", () => `
    ${toggle("Impresión multicolor", "multicolor")}
    ${toggle("Capa de agua", "settings.water.show")}
    <div class="m3-chips">${Object.entries(LAYERS).map(([key, l]) => `<button type="button" data-choose="colorTarget" data-value="${key}" aria-pressed="${state.colorTarget === key}">${l.label}</button>`).join("")}</div>
    <div class="m3-block"><h3>${LAYERS[state.colorTarget].label}</h3>${swatches(`colors.${state.colorTarget}`)}<p>${esc(colorName(state.colors[state.colorTarget]))} · ${state.colors[state.colorTarget]}</p></div>
    ${state.multicolor ? "" : "<p>Con multicolor apagado todo sale en el color del terreno.</p>"}`],
  size: ["Tamaño e impresora", () => {
    const [bw, bd, bh] = PRINTERS[state.printer].bed;
    const w = state.settings.widthMm, h = Math.round(viewer?.height() ?? 0);
    const max = Math.floor(Math.min(bw, bd) - 4 - (state.frame.on ? (state.frame.width + state.frame.clearance) * 2 : 0));
    const ok = fits(state.printer) && h <= bh;
    return `<p class="m3-cap">Impresora</p>
      <select data-select="printer" aria-label="Impresora">${Object.keys(PRINTERS).map((p) => `<option ${p === state.printer ? "selected" : ""}>${p}</option>`).join("")}</select>
      <p class="m3-cap">Tamaño de impresión · proporcional</p>
      <div class="m3-grid3">${[["Ancho", w, "w"], ["Fondo", w, "d"], ["Alto", h, "h"]].map(([l, v, k]) => `<label class="m3-num"><span>${l} (mm)</span><input type="number" data-dim="${k}" value="${v}" min="1"></label>`).join("")}</div>
      ${slider("Ancho (mm)", "settings.widthMm", 50, 340, 1, 200)}
      <div class="m3-chips">${[100, 150, 200].map((v) => `<button type="button" data-width="${v}" aria-pressed="${w === v}">${v} mm</button>`).join("")}<button type="button" data-width="${max}">Máx</button></div>
      <p class="m3-fit ${ok ? "" : "is-bad"}">${ok ? `Cabe en la cama de la ${state.printer}` : `No cabe en la ${state.printer}: reduce el tamaño o cambia de impresora`}<small>${bw} × ${bd} × ${bh} mm</small></p>
      <p class="m3-cap">Colocación</p>
      <div class="m3-grid3"><button type="button" class="m3-btn" id="m3-centre">Centrar</button><button type="button" class="m3-btn" id="m3-turn">Girar 90°</button><button type="button" class="m3-btn" id="m3-reset">Restablecer</button></div>
      <p class="m3-cap">Manijas en la vista</p>
      <div class="m3-chips">${[["off", "Ninguna"], ["translate", "Mover"], ["rotate", "Girar"], ["scale", "Escalar"]].map(([v, l]) => `<button type="button" data-handles="${v}" aria-pressed="${state.handles === v}">${l}</button>`).join("")}</div>`;
  }],
  frame: ["Marco", () => {
    const f = state.frame;
    const [bw, bd] = PRINTERS[state.printer].bed;
    const size = state.frameSize;
    const ok = size && size[0] <= bw && size[1] <= bd;
    return `${toggle("Marco", "frame.on")}
      ${f.on ? `
      ${size ? `<p class="m3-fit ${ok ? "" : "is-bad"}">${ok ? `Cabe en tu ${state.printer}` : `No cabe en tu ${state.printer}`}<small>Marco ${Math.round(size[0])} × ${Math.round(size[1])} mm · ${f.thickness} mm de grosor</small></p>` : ""}
      ${section(1, "Elige un estilo", `<div class="m3-grid2">${LOOKS.map((l) => `<button type="button" class="m3-card m3-look" data-look="${l.id}" aria-pressed="${f.look === l.id}"><i style="background:${l.color}"></i><span><strong>${l.label}</strong><small>${l.note}</small></span></button>`).join("")}</div>`, `${LOOKS.length} estilos`)}
      ${section(2, "Borde y textura", `<p class="m3-cap">Forma del borde</p><div class="m3-grid5">${Object.entries(EDGES).map(([k, e]) => choice("frame.edge", k, e.label)).join("")}</div>
        <p class="m3-cap">Textura de la cara</p><div class="m3-grid3">${Object.entries(TEXTURES).map(([k, t]) => choice("frame.texture", k, t.label)).join("")}</div>
        <label class="m3-btn m3-file">${state.frameSvg ? "Cambiar tu SVG" : "Subir tu SVG como patrón"}<input type="file" id="m3-frame-svg" accept=".svg,image/svg+xml" class="sr-only"></label>`)}
      ${section(3, "Color del marco", swatches("colors.frame"), esc(colorName(state.colors.frame)))}
      ${section(4, "Texto", `<input type="text" data-set="frame.text" value="${esc(f.text)}" maxlength="40" placeholder="Un nombre o fecha en la parte de abajo" aria-label="Texto del marco">${f.text ? `<p class="m3-cap">Color del texto</p>${swatches("colors.text")}` : ""}`, "opcional")}
      <details ${state.more ? "open" : ""}><summary>Más opciones</summary>${slider("Ancho (mm)", "frame.width", 6, 40, 1, 15)}${slider("Grosor (mm)", "frame.thickness", 5, 30, 1, 12)}${slider("Holgura (mm)", "frame.clearance", 0, 1.5, 0.1, 0.3)}
        ${toggle("Fondo", "frame.back")}${f.back ? `${slider("Grosor del fondo (mm)", "frame.backThickness", 1, 6, 0.5, 3)}${toggle("Ranura para colgar", "frame.hook")}` : ""}</details>
      <p>La descarga 3MF de arriba ya incluye el marco (en la placa 2). O descárgalo solo:</p>
      <div class="m3-grid2"><button type="button" class="m3-btn" data-export="3mf">Sólo marco (3MF)</button><button type="button" class="m3-btn" data-export="stl">Sólo marco (STL)</button></div>` : "<p>Agrega un marco a la medida del mapa, con texto y ranura para colgarlo.</p>"}`;
  }],
  puzzle: ["Rompecabezas", () => `
    <p>Corta la ciudad en piezas que embonan.</p>
    ${toggle("Rompecabezas", "settings.puzzle.on")}
    ${state.settings.puzzle.on ? `${slider("Filas", "settings.puzzle.rows", 2, 6, 1, 3)}${slider("Columnas", "settings.puzzle.cols", 2, 6, 1, 3)}<p>${state.settings.puzzle.rows * state.settings.puzzle.cols} piezas. El corte se aplica al descargar; el marco no se corta.</p>` : ""}`],
};

function renderPanel() {
  const [title, body] = PANELS[state.panel];
  const panel = $("#m3-panel");
  const scroll = panel.querySelector(".m3-scroll")?.scrollTop ?? 0;
  const same = panel.dataset.panel === state.panel;
  panel.dataset.panel = state.panel;
  panel.innerHTML = `<header><h2>${title}</h2></header><div class="m3-scroll">${body()}</div>`;
  if (same) panel.querySelector(".m3-scroll").scrollTop = scroll;
  for (const button of document.querySelectorAll("#m3-rail [data-panel]")) button.setAttribute("aria-pressed", button.dataset.panel === state.panel);
}

const renderCustomise = () => {
  const node = $("#m3-custom");
  const scroll = node.querySelector(".m3-scroll")?.scrollTop ?? 0;
  node.innerHTML = customise();
  node.querySelector(".m3-scroll").scrollTop = scroll;
};
const render = () => (state.step === 2 ? renderCustomise() : state.step === 3 ? renderPanel() : null);

function setStep(step) {
  state.step = step;
  $(".m3").dataset.step = step;
  for (const item of document.querySelectorAll(".m3-steps li")) item.toggleAttribute("data-current", Number(item.dataset.step) === step);
  $("#m3-name").textContent = state.name;
  picker.lock(step !== 1);
  render();
}

function generate() {
  built = false;
  setStep(3);
  busy("Construyendo el modelo", "Levantando edificios, calles y terreno…");
  viewer ??= createViewer($("#m3-view"), { onPick, onTransform });
  viewer.setBed(PRINTERS[state.printer].bed);
  viewer.setPlacement(state.placement);
  rebuild();
  refreshFrame();
}

function onPick(hit, event) {
  if (state.panel !== "edit") return;
  if (!hit || !["landmarks", "buildings"].includes(hit.layer)) state.selected = [];
  else if (event.ctrlKey || event.metaKey) state.selected = state.selected.includes(hit.id) ? state.selected.filter((i) => i !== hit.id) : [...state.selected, hit.id];
  else state.selected = [hit.id];
  viewer.select(state.selected);
  renderPanel();
}

function onTransform({ x, y, rotation, scale }) {
  if (state.handles === "scale") {
    state.settings.widthMm = Math.round(Math.min(340, Math.max(50, state.settings.widthMm * scale)));
    scheduleBuild();
    scheduleFrame();
  } else state.placement = { x: Math.round(x * 10) / 10, y: Math.round(y * 10) / 10, rotation: Math.round(rotation) };
  viewer.setPlacement(state.placement);
  renderPanel();
}

// Decide qué hay que rehacer según lo que cambió.
function changed(path) {
  if (path.startsWith("colors.") && !path.includes("shapes")) {
    viewer?.recolor(colorFor);
    if (/colors\.(frame|text)/.test(path)) scheduleFrame();
    return;
  }
  if (path === "multicolor") { viewer?.recolor(colorFor); scheduleFrame(); return; }
  if (path === "printer") { viewer?.setBed(PRINTERS[state.printer].bed); return; }
  if (state.step !== 3) return;
  if (path.startsWith("frame.")) { scheduleFrame(); return; }
  if (path.startsWith("settings.")) {
    if (path.startsWith("settings.puzzle")) return;
    scheduleBuild();
    if (path === "settings.widthMm") scheduleFrame();
  }
}

function editSelected(changes) {
  for (const id of state.selected) state.settings.edits[id] = { ...state.settings.edits[id], ...changes };
  scheduleBuild();
}

const PIN = [[[0, -0.5], [0.22, -0.05], [0.3, 0.2], [0.2, 0.42], [0, 0.5], [-0.2, 0.42], [-0.3, 0.2], [-0.22, -0.05]]];

function addShape(label, polys) {
  state.settings.shapes.push({ label, polys, x: 0, y: 0, size: 14, height: 14, rotation: 0, color: LAYERS.shapes.color });
  state.shapeIndex = state.settings.shapes.length - 1;
  scheduleBuild();
  renderPanel();
}

async function readSvg(input, done) {
  const file = input.files?.[0];
  if (!file) return;
  toast("");
  try {
    if (file.size > 1024 * 1024) throw new Error("El SVG pesa más de 1 MB.");
    done(await svgRaster(await file.text()), file.name);
  } catch (error) {
    toast(error.message || "No se pudo leer el SVG.");
  }
}

// ── Eventos ─────────────────────────────────────────────────────────────────

const root = $(".m3");

root.addEventListener("input", (event) => {
  const el = event.target;
  if (el.dataset.set) {
    const value = el.type === "range" ? Number(el.value) : el.value;
    set(el.dataset.set, value);
    if (el.type === "range") el.nextElementSibling.textContent = value;
    changed(el.dataset.set);
  } else if (el.dataset.edit) {
    el.nextElementSibling.textContent = el.value;
    editSelected({ [el.dataset.edit]: Number(el.value) });
  }
});

root.addEventListener("change", (event) => {
  const el = event.target;
  if (el.dataset.select) { set(el.dataset.select, el.value); changed(el.dataset.select); renderPanel(); }
  else if (el.dataset.dim) {
    const value = Number(el.value), current = el.dataset.dim === "h" ? viewer.height() : state.settings.widthMm;
    if (value > 0 && current > 0) {
      state.settings.widthMm = Math.round(Math.min(340, Math.max(50, state.settings.widthMm * (value / current))));
      changed("settings.widthMm");
    }
    renderPanel();
  } else if (el.id === "m3-shape-svg") readSvg(el, (raster, name) => addShape(name.replace(/\.svg$/i, ""), unitPolygons(raster)));
  else if (el.id === "m3-frame-svg") {
    readSvg(el, (raster) => {
      state.frameSvg = raster;
      state.frame.texture = "svg";
      state.frame.look = "";
      scheduleFrame();
      renderPanel();
    });
  } else if (el.dataset.set && el.type === "range") render();
});

root.addEventListener("toggle", (event) => {
  if (event.target.tagName === "DETAILS") state.more = event.target.open;
}, true);

root.addEventListener("click", (event) => {
  const el = event.target.closest("button");
  if (!el || el.disabled) return;
  const d = el.dataset;
  if (d.choose) {
    set(d.choose, d.value);
    if (d.choose === "frame.texture" && d.value === "svg" && !state.frameSvg) toast("Sube un SVG para usarlo como patrón.");
    if (d.choose === "frame.edge" || d.choose === "frame.texture") { state.frame.look = ""; state.frame.soft = false; }
    changed(d.choose);
    render();
  } else if (d.toggle) {
    set(d.toggle, !get(d.toggle));
    changed(d.toggle);
    render();
  } else if (d.layer) {
    state.openLayer = state.openLayer === d.layer ? null : d.layer;
    renderCustomise();
  } else if (d.panel) {
    state.panel = d.panel;
    if (d.panel !== "edit" && state.selected.length) { state.selected = []; viewer?.select([]); }
    renderPanel();
  } else if (d.width) {
    state.settings.widthMm = Math.max(50, Number(d.width));
    changed("settings.widthMm");
    renderPanel();
  } else if (d.handles) {
    state.handles = d.handles;
    viewer.handles(d.handles);
    renderPanel();
  } else if (d.look) {
    const look = LOOKS.find((l) => l.id === d.look);
    Object.assign(state.frame, { look: look.id, edge: look.edge, texture: look.texture, soft: Boolean(look.soft) });
    state.colors.frame = look.color;
    scheduleFrame();
    renderPanel();
  } else if (d.export) askExport(d.export, "frame");
  else if (d.editColor) { editSelected({ color: d.editColor }); renderPanel(); }
  else if (d.add) addShape(el.textContent.trim(), d.add === "pin" ? PIN : [shapePoints(d.add)]);
  else if (d.shape) { state.shapeIndex = Number(d.shape); renderPanel(); }
  else if (d.removeShape) { state.settings.shapes.splice(Number(d.removeShape), 1); state.shapeIndex = null; scheduleBuild(); renderPanel(); }
  else if (el.id === "m3-generate") generate();
  else if (el.id === "m3-optimize") {
    const t = state.settings.roads.types;
    const on = t.main && !t.local && !t.service && !t.path;
    state.settings.roads.types = { main: true, local: on, service: on, path: on };
    scheduleBuild();
    renderPanel();
  } else if (el.id === "m3-edit-remove") { editSelected({ removed: true }); state.selected = []; viewer.select([]); renderPanel(); }
  else if (el.id === "m3-edit-clear") { for (const id of state.selected) delete state.settings.edits[id]; scheduleBuild(); renderPanel(); }
  else if (el.id === "m3-edit-reset") { state.settings.edits = {}; scheduleBuild(); renderPanel(); }
  else if (el.id === "m3-centre") { state.placement.x = state.placement.y = 0; viewer.setPlacement(state.placement); }
  else if (el.id === "m3-turn") { state.placement.rotation = (state.placement.rotation + 90) % 360; viewer.setPlacement(state.placement); }
  else if (el.id === "m3-reset") { state.placement = { x: 0, y: 0, rotation: 0 }; viewer.setPlacement(state.placement); }
});

$("#m3-back").addEventListener("click", () => {
  toast("");
  if (state.step === 1) location.href = "/admin";
  else setStep(state.step - 1);
});
$("#m3-theme").addEventListener("click", () => root.classList.toggle("is-dark"));
$("#m3-frame-toggle").addEventListener("click", () => {
  state.frame.on = !state.frame.on;
  state.panel = "frame";
  renderPanel();
  refreshFrame();
});
$("#m3-3mf").addEventListener("click", () => built && askExport("3mf", "all"));
$("#m3-stl").addEventListener("click", () => built && askExport("stl", "all"));
$("#m3-export-ok").addEventListener("click", runExport);
$("#m3-export-cancel").addEventListener("click", () => $("#m3-export").close());
$("#m3-cancel").addEventListener("click", () => {
  if (abort) abort.abort();
  else {
    // Sólo se puede detener el motor reiniciándolo.
    startWorker();
    call("scene", { scene: sceneData });
    busy(null);
    setStep(2);
  }
});

// ── Paso 1: mapa ────────────────────────────────────────────────────────────

const SHAPE_HINT = { round: "diámetro" };

function syncArea() {
  for (const button of document.querySelectorAll("[data-area-shape]")) button.setAttribute("aria-pressed", button.dataset.areaShape === area.shape);
  const size = $("#m3-size"), rotation = $("#m3-rotation");
  size.value = area.size;
  rotation.value = area.rotation;
  size.nextElementSibling.textContent = area.size;
  rotation.nextElementSibling.textContent = area.rotation;
  rotation.closest("label").hidden = area.shape === "round";
  const mm = state.settings.widthMm;
  $("#m3-scale").textContent = `Impresión de ${mm / 10} cm · 1 mm ≈ ${(area.size / mm).toFixed(1)} m (${SHAPE_HINT[area.shape] ?? "ancho"} ${area.size} m)`;
}

const picker = createPicker($("#m3-map"), area, (kind) => {
  if (kind === "sketch") {
    $("#m3-sketch-done").disabled = picker.sketchCount() < 3;
    return;
  }
  if (kind === "move") state.name = "Mi zona";
  syncArea();
});
syncArea();

const sketching = (on) => {
  $("#m3-sketch").hidden = !on;
  if (!on) picker.sketchCancel();
};

for (const button of document.querySelectorAll("[data-area-shape]")) {
  button.addEventListener("click", () => {
    const shape = button.dataset.areaShape;
    if (shape === "custom") {
      sketching(true);
      picker.sketchStart();
      $("#m3-sketch-done").disabled = true;
      return;
    }
    sketching(false);
    area.shape = shape;
    syncArea();
    picker.draw();
  });
}
$("#m3-sketch-done").addEventListener("click", () => { if (picker.sketchFinish()) $("#m3-sketch").hidden = true; });
$("#m3-sketch-cancel").addEventListener("click", () => sketching(false));
for (const [id, key] of [["#m3-size", "size"], ["#m3-rotation", "rotation"]]) {
  $(id).addEventListener("input", (e) => {
    area[key] = Number(e.target.value);
    syncArea();
    picker.draw();
  });
}
$("#m3-size").min = MIN_SIZE;
$("#m3-size").max = MAX_SIZE;
$("#m3-size").value = area.size;
$("#m3-recentre").addEventListener("click", () => picker.centre());
$("#m3-use").addEventListener("click", () => { sketching(false); scan(); });

let satellite = false;
$("#m3-satellite").addEventListener("click", (e) => {
  satellite = !satellite;
  picker.satellite(satellite);
  e.currentTarget.textContent = satellite ? "Mapa" : "Satélite";
});

function goTo(lng, lat, name) {
  area.center = { lng, lat };
  state.name = name;
  picker.fit();
  picker.draw();
}

$("#m3-locate").addEventListener("click", () => {
  navigator.geolocation?.getCurrentPosition(
    (p) => goTo(p.coords.longitude, p.coords.latitude, "Mi ubicación"),
    () => toast("No se pudo obtener tu ubicación."),
  );
});

for (const button of document.querySelectorAll("[data-place]")) {
  button.addEventListener("click", () => {
    const [lat, lng] = button.dataset.place.split(",").map(Number);
    goTo(lng, lat, button.textContent.trim());
  });
}

$("#m3-search").addEventListener("submit", async (event) => {
  event.preventDefault();
  const q = $("#m3-query").value.trim();
  if (!q) return;
  toast("");
  const list = $("#m3-results");
  const response = await fetch(`/admin/herramientas/mapa3d/buscar?q=${encodeURIComponent(q)}`);
  if (!response.ok) return toast(await response.text());
  const results = await response.json();
  list.hidden = false;
  list.innerHTML = results.length
    ? results.map((r, i) => `<li><button type="button" data-result="${i}">${esc(r.label)}</button></li>`).join("")
    : "<li>Sin resultados.</li>";
  list.onclick = (e) => {
    const r = results[e.target.closest("[data-result]")?.dataset.result];
    if (!r) return;
    list.hidden = true;
    goTo(r.lng, r.lat, r.label.split(",")[0]);
  };
});

startWorker();
