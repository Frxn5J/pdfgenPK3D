// Imagen a llavero: subir → preparar → vista previa → editor → descargar.
// Desde el editor el diseño se guarda solo; la pantalla de subida lista los guardados.
import { buildKeychain, cleanSpecks, dropFringes, hexToRgb, mergePalette, nearest, quantize, region, rotateLabels, toLab, to3MF, toSTL, vectorize } from "./core.js";
import { createView } from "./view3d.js";

const $ = (id) => document.getElementById(id);
const MAX_SOURCE = 1600; // lado máximo de la imagen de trabajo
const RESOLUTION = 900; // lado máximo de la rejilla del modelo
const DETECTED = 16; // colores que se detectan antes del Auto Matching
const inventory = JSON.parse($("kc-filaments").textContent);
const view = createView($("kc-3d"));

let source = null, adjusted = null, crop = null; // imagen original, ajustada y recorte
let art = null; // {labels, w, h} sin girar; cada etiqueta es un color detectado
let palette = []; // colores detectados
let slots = []; // colores de filamento (el número es la posición + 1)
let match = []; // filamento de cada color detectado
let plate = 0, rim = 0; // filamento de la placa y del borde
let groups = []; // {pixels}
let size = 50, angle = 0; // lado mayor en mm y giro
let rotated = null, model = null, paths = [];
let tool = "block", selection = new Set(), selectionPath = null, popSlot = -1;
let zoom = 1, pan = [0, 0];
let past = [], future = [];
let current = { id: null }; // diseño abierto; id null mientras no se haya guardado
const API = "/admin/herramientas/llavero/disenos";

const canvasOf = (w, h) => Object.assign(document.createElement("canvas"), { width: w, height: h });
const context = (c) => c.getContext("2d", { willReadFrequently: true });
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
const number = (id, lo, hi) => clamp(parseFloat($(id).value) || lo, lo, hi);
const make = (tag, props = {}) => Object.assign(document.createElement(tag), props);
const textOn = (hex) => (toLab(hexToRgb(hex))[0] > 0.65 ? "#111111" : "#ffffff");

const show = (step) => {
  for (const s of ["upload", "prepare", "preview", "edit"]) $("kc-" + s).hidden = s !== step;
  $("kc-download").hidden = step !== "edit";
  $("kc-top").hidden = step === "upload"; // en la lista basta el menú del panel
  if (step === "upload") {
    history.replaceState(null, "", location.pathname);
    $("kc-status").textContent = "";
    $("kc-file").value = "";
    renderDesigns();
  }
};
const fail = (message) => { $("kc-error").textContent = message; $("kc-error").hidden = !message; };

// ── Subir ──────────────────────────────────────────────────────────────────

async function load(file) {
  fail("");
  if (!file) return;
  if (!/^image\/(png|jpeg|webp)$/.test(file.type)) return fail("Sube una imagen PNG, JPG o WebP.");
  if (file.size > 20 * 1024 * 1024) return fail("La imagen pesa más de 20 MB.");
  let bitmap;
  try { bitmap = await createImageBitmap(file); } catch { return fail("No se pudo leer la imagen."); }
  const scale = Math.min(1, MAX_SOURCE / Math.max(bitmap.width, bitmap.height));
  source = canvasOf(Math.round(bitmap.width * scale), Math.round(bitmap.height * scale));
  context(source).drawImage(bitmap, 0, 0, source.width, source.height);
  current = { id: null };
  dirty = false;
  // Un diseño nuevo no hereda la placa ni el borde del anterior.
  resetSettings();
  $("kc-title").value = file.name.replace(/\.[^.]+$/, "") || "llavero";
  $("kc-keep-bg").checked = true;
  for (const input of document.querySelectorAll("[data-adjust], [data-adjust-number]")) input.value = 0;
  crop = { x: 0, y: 0, w: source.width, h: source.height };
  document.querySelector('[name="kc-ratio"][value="libre"]').checked = true;
  $("kc-circle").checked = false;
  show("prepare");
  adjust();
}

$("kc-file").addEventListener("change", (e) => load(e.target.files[0]));
for (const type of ["dragover", "drop"]) {
  $("kc-upload").addEventListener(type, (e) => {
    e.preventDefault();
    if (type === "drop") load(e.dataTransfer.files[0]);
  });
}

// ── Preparar ───────────────────────────────────────────────────────────────

function adjust() {
  const value = (key) => Number(document.querySelector(`[data-adjust="${key}"]`).value) / 100;
  const exposure = 2 ** value("exposure"), contrast = 1 + value("contrast"), saturation = 1 + value("saturation");
  const brightness = value("brightness") * 128, warmth = value("warmth") * 40;
  const highlights = value("highlights") * 90, shadows = value("shadows") * 90;
  adjusted = canvasOf(source.width, source.height);
  const image = context(source).getImageData(0, 0, source.width, source.height);
  const d = image.data;
  for (let i = 0; i < d.length; i += 4) {
    const r = d[i] * exposure + brightness + warmth, g = d[i + 1] * exposure + brightness, b = d[i + 2] * exposure + brightness - warmth;
    const luma = 0.299 * r + 0.587 * g + 0.114 * b;
    const light = clamp(luma / 255, 0, 1);
    const tone = highlights * light * light + shadows * (1 - light) * (1 - light);
    d[i] = (luma + (r - luma) * saturation - 128) * contrast + 128 + tone;
    d[i + 1] = (luma + (g - luma) * saturation - 128) * contrast + 128 + tone;
    d[i + 2] = (luma + (b - luma) * saturation - 128) * contrast + 128 + tone;
  }
  context(adjusted).putImageData(image, 0, 0);
  drawCrop();
}

function drawCrop() {
  const c = $("kc-crop");
  c.width = adjusted.width; c.height = adjusted.height;
  const ctx = context(c);
  ctx.drawImage(adjusted, 0, 0);
  ctx.fillStyle = "rgba(0,0,0,.45)";
  ctx.beginPath();
  ctx.rect(0, 0, c.width, c.height);
  if ($("kc-circle").checked) ctx.ellipse(crop.x + crop.w / 2, crop.y + crop.h / 2, crop.w / 2, crop.h / 2, 0, 0, Math.PI * 2);
  else ctx.rect(crop.x, crop.y, crop.w, crop.h);
  ctx.fill("evenodd");
  ctx.strokeStyle = "#00ae42";
  ctx.lineWidth = Math.max(2, c.width / 300);
  ctx.strokeRect(crop.x, crop.y, crop.w, crop.h);
}

const ratioValue = () => {
  if ($("kc-circle").checked) return 1;
  const r = document.querySelector('[name="kc-ratio"]:checked').value;
  return r === "libre" ? 0 : Number(r);
};

function centerCrop() {
  const ratio = ratioValue();
  let w = source.width, h = source.height;
  if (ratio) { if (w / h > ratio) w = h * ratio; else h = w / ratio; }
  crop = { x: (source.width - w) / 2, y: (source.height - h) / 2, w, h };
  drawCrop();
}
for (const input of document.querySelectorAll('[name="kc-ratio"]')) input.addEventListener("change", () => { $("kc-circle").checked = false; centerCrop(); });
$("kc-circle").addEventListener("change", centerCrop);
$("kc-crop-reset").addEventListener("click", centerCrop);

// Arrastrar sobre la imagen marca un recorte nuevo.
let cropStart = null;
const cropPoint = (e) => {
  const box = $("kc-crop").getBoundingClientRect();
  return [clamp((e.clientX - box.left) * source.width / box.width, 0, source.width), clamp((e.clientY - box.top) * source.height / box.height, 0, source.height)];
};
$("kc-crop").addEventListener("pointerdown", (e) => { cropStart = cropPoint(e); $("kc-crop").setPointerCapture(e.pointerId); });
$("kc-crop").addEventListener("pointerup", () => (cropStart = null));
$("kc-crop").addEventListener("pointermove", (e) => {
  if (!cropStart) return;
  const [x, y] = cropPoint(e);
  const ratio = ratioValue();
  let w = Math.abs(x - cropStart[0]), h = Math.abs(y - cropStart[1]);
  if (ratio) { if (w / h > ratio) w = h * ratio; else h = w / ratio; }
  if (w < 16 || h < 16) return;
  crop = {
    x: clamp(x < cropStart[0] ? cropStart[0] - w : cropStart[0], 0, source.width - w),
    y: clamp(y < cropStart[1] ? cropStart[1] - h : cropStart[1], 0, source.height - h),
    w, h,
  };
  drawCrop();
});

for (const input of document.querySelectorAll("[data-adjust], [data-adjust-number]")) {
  input.addEventListener("change", () => {
    const key = input.dataset.adjust || input.dataset.adjustNumber;
    const value = clamp(Number(input.value) || 0, -100, 100);
    document.querySelector(`[data-adjust="${key}"]`).value = value;
    document.querySelector(`[data-adjust-number="${key}"]`).value = value;
    adjust();
  });
}
$("kc-adjust-reset").addEventListener("click", () => {
  for (const input of document.querySelectorAll("[data-adjust], [data-adjust-number]")) input.value = 0;
  adjust();
});
$("kc-cancel").addEventListener("click", () => show("upload"));

// Borra el fondo conectado a las orillas, con tolerancia al color de partida.
function removeBackground(image, tolerance) {
  const { data: d, width: w, height: h } = image;
  const seen = new Uint8Array(w * h);
  const queue = [];
  const push = (i, ref) => {
    if (seen[i]) return;
    const p = i * 4;
    if (d[p + 3] >= 128 && Math.hypot(d[p] - ref[0], d[p + 1] - ref[1], d[p + 2] - ref[2]) > tolerance) return;
    seen[i] = 1;
    queue.push([i, ref]);
  };
  const corner = (i) => [d[i * 4], d[i * 4 + 1], d[i * 4 + 2]];
  const refs = [0, w - 1, (h - 1) * w, h * w - 1].map(corner);
  for (let x = 0; x < w; x++) for (const i of [x, (h - 1) * w + x]) for (const ref of refs) push(i, ref);
  for (let y = 0; y < h; y++) for (const i of [y * w, y * w + w - 1]) for (const ref of refs) push(i, ref);
  while (queue.length) {
    const [i, ref] = queue.pop();
    const x = i % w;
    if (x > 0) push(i - 1, ref);
    if (x < w - 1) push(i + 1, ref);
    if (i >= w) push(i - w, ref);
    if (i < w * (h - 1)) push(i + w, ref);
  }
  for (let i = 0; i < seen.length; i++) if (seen[i]) d[i * 4 + 3] = 0;
}

// Recorta a lo visible, reescala a la rejilla del modelo y detecta colores.
function convert() {
  const cut = canvasOf(Math.round(crop.w), Math.round(crop.h));
  const ctx = context(cut);
  if ($("kc-circle").checked) {
    ctx.beginPath();
    ctx.ellipse(cut.width / 2, cut.height / 2, cut.width / 2, cut.height / 2, 0, 0, Math.PI * 2);
    ctx.clip();
  }
  ctx.drawImage(adjusted, -Math.round(crop.x), -Math.round(crop.y));
  const image = ctx.getImageData(0, 0, cut.width, cut.height);
  if (!$("kc-keep-bg").checked) removeBackground(image, number("kc-tolerance", 1, 200));
  ctx.putImageData(image, 0, 0);

  let x0 = cut.width, x1 = -1, y0 = cut.height, y1 = -1;
  for (let y = 0; y < cut.height; y++) {
    for (let x = 0; x < cut.width; x++) {
      if (image.data[(y * cut.width + x) * 4 + 3] < 128) continue;
      x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y);
    }
  }
  if (x1 < 0) return fail("No quedó nada visible. Baja la tolerancia del fondo o cambia el recorte.");
  fail("");
  const w = x1 - x0 + 1, h = y1 - y0 + 1;
  const scale = RESOLUTION / Math.max(w, h);
  const small = canvasOf(Math.max(1, Math.round(w * scale)), Math.max(1, Math.round(h * scale)));
  context(small).imageSmoothingQuality = "high";
  context(small).drawImage(cut, x0, y0, w, h, 0, 0, small.width, small.height);

  const result = quantize(context(small).getImageData(0, 0, small.width, small.height).data, DETECTED);
  size = 50;
  const minPixels = Math.round(number("kc-speck", 0, 50) / (size / RESOLUTION) ** 2);
  const labels = cleanSpecks(dropFringes(result.labels, small.width), small.width, minPixels);

  // Sólo se conservan los colores que sobrevivieron a la limpieza.
  const present = new Set(labels);
  const used = result.palette.map((_, i) => i).filter((i) => present.has(i));
  if (!used.length) return fail("La limpieza de motas borró toda la imagen. Bájala.");
  const index = new Map(used.map((old, i) => [old, i]));
  // Girar 0° recorta el hueco que dejan las motas borradas: los 50 mm son de lo visible.
  const trimmed = rotateLabels(labels.map((v) => (v < 0 ? -1 : index.get(v))), small.width, small.height, 0);
  art = { labels: trimmed.labels, w: trimmed.w, h: trimmed.h };
  palette = used.map((i) => result.palette[i]);
  resetMatching();
  plate = rim = darkSlot();
  groups = []; past = []; future = []; angle = 0; selection = new Set(); selectionPath = null; popSlot = -1;
  $("kc-angle").value = 0;
  $("kc-image").value = $("kc-image-pre").value;
  show("preview");
  drawFlat($("kc-preview-canvas"), palette);
}
$("kc-confirm").addEventListener("click", convert);
$("kc-retry").addEventListener("click", () => show("prepare"));
$("kc-accept").addEventListener("click", () => {
  show("edit");
  zoom = 1; pan = [0, 0]; model = null;
  rebuild();
  openAuto();
});

// ── Vectores en pantalla ───────────────────────────────────────────────────

// Encadena las líneas por sus extremos para formar contornos cerrados.
function toPath(lines) {
  const path = new Path2D();
  const key = (p) => p[0] + "," + p[1];
  const ends = new Map();
  lines.forEach((line, i) => {
    for (const p of [line[0], line[line.length - 1]]) {
      const list = ends.get(key(p));
      if (list) list.push(i); else ends.set(key(p), [i]);
    }
  });
  const done = new Set();
  lines.forEach((first, i) => {
    if (done.has(i)) return;
    done.add(i);
    const ring = [...first];
    for (;;) {
      const tail = key(ring[ring.length - 1]);
      const next = ends.get(tail).find((j) => !done.has(j));
      if (next === undefined) break;
      done.add(next);
      const line = lines[next];
      ring.push(...(key(line[0]) === tail ? line : [...line].reverse()).slice(1));
    }
    ring.forEach(([x, y], n) => (n ? path.lineTo(x, y) : path.moveTo(x, y)));
    path.closePath();
  });
  return path;
}

// Sólo la imagen (sin placa). `colors` da el color con que se ve cada color detectado.
function drawFlat(canvas, colors) {
  const map = Int16Array.from(art.labels, (v) => (v < 0 ? -1 : colors.indexOf(colors[v])));
  const lines = vectorize(map, art.w, art.h);
  canvas.width = art.w; canvas.height = art.h;
  const ctx = context(canvas);
  for (const value of new Set(map)) {
    if (value < 0) continue;
    const path = toPath(lines.filter((c) => (c.a === value) !== (c.b === value)).map((c) => c.points));
    ctx.fillStyle = ctx.strokeStyle = colors[value];
    ctx.fill(path, "evenodd");
    ctx.lineWidth = 0.6; // tapa las rendijas del suavizado entre bloques
    ctx.stroke(path);
  }
}

// ── Colores ────────────────────────────────────────────────────────────────

const colorsNow = () => match.map((slot) => slots[slot]);

function resetMatching() {
  slots = [...palette];
  match = palette.map((_, i) => i);
}

function darkSlot() {
  const dark = slots.findIndex((hex) => toLab(hexToRgb(hex))[0] < 0.3);
  return dark >= 0 ? dark : slots.push("#000000") - 1;
}

const counts = () => {
  const n = new Array(palette.length).fill(0);
  for (const v of art.labels) if (v >= 0) n[v]++;
  return n;
};

let autoCount = 4;
function autoResult() {
  const leaders = mergePalette(palette, counts(), autoCount);
  const stock = $("kc-inventory").checked ? inventory.filter((f) => f.stock_grams > 0) : [];
  const labs = stock.map((f) => toLab(hexToRgb(f.color_hex)));
  return leaders.map((leader) => (stock.length ? stock[nearest(toLab(hexToRgb(palette[leader])), labs)].color_hex : palette[leader]));
}

const dot = (hex) => {
  const d = make("span", { className: "kc-dot", title: hex });
  d.style.background = hex;
  return d;
};
const badge = (hex, n, tag = "span") => {
  const b = make(tag, { className: "kc-num", textContent: n });
  if (tag === "button") b.type = "button";
  b.style.background = hex;
  b.style.color = textOn(hex);
  return b;
};

function renderAuto() {
  const colors = autoResult();
  for (const b of document.querySelectorAll("[data-count]")) b.setAttribute("aria-pressed", String(Number(b.dataset.count) === autoCount));
  drawFlat($("kc-auto-canvas"), colors);
  const unique = [...new Set(colors)];
  $("kc-pairs").replaceChildren(...palette.map((hex, i) => {
    const pair = make("span");
    pair.append(dot(hex), "→", badge(colors[i], unique.indexOf(colors[i]) + 1));
    return pair;
  }));
}
function openAuto() {
  $("kc-auto").showModal();
  renderAuto();
}
for (const b of document.querySelectorAll("[data-count]")) b.addEventListener("click", () => { autoCount = Number(b.dataset.count); renderAuto(); });
$("kc-inventory").addEventListener("change", renderAuto);
$("kc-auto-open").addEventListener("click", openAuto);
$("kc-auto-cancel").addEventListener("click", () => $("kc-auto").close());
$("kc-auto-ok").addEventListener("click", () => {
  const colors = autoResult();
  commit();
  const plateColor = slots[plate], rimColor = slots[rim];
  slots = [...new Set(colors)];
  match = colors.map((c) => slots.indexOf(c));
  // La placa y el borde conservan su color, aunque haya que sumar un filamento.
  const keep = (hex) => {
    if (slots.includes(hex)) return slots.indexOf(hex);
    return toLab(hexToRgb(hex))[0] < 0.3 ? darkSlot() : slots.push(hex) - 1;
  };
  plate = keep(plateColor); rim = keep(rimColor);
  popSlot = -1;
  $("kc-auto").close();
  rebuild();
});

function renderPanel() {
  const list = slots.map((hex, i) => {
    const b = badge(hex, i + 1, "button");
    b.setAttribute("aria-pressed", String(popSlot === i));
    b.title = selection.size ? `Aplicar el filamento ${i + 1} a la selección` : `Cambiar el filamento ${i + 1}`;
    b.addEventListener("click", () => {
      if (selection.size) return paint(i);
      popSlot = popSlot === i ? -1 : i;
      renderPanel();
    });
    return b;
  });
  const add = make("button", { type: "button", className: "kc-num", textContent: "+", title: "Agregar un filamento" });
  add.addEventListener("click", () => { commit(); popSlot = slots.push("#ffffff") - 1; renderPanel(); touch(); });
  $("kc-slots").replaceChildren(...list, add);

  $("kc-pop").hidden = popSlot < 0 || popSlot >= slots.length;
  if (!$("kc-pop").hidden) {
    $("kc-pop-number").textContent = popSlot + 1;
    $("kc-pop-color").value = slots[popSlot];
    $("kc-pop-inventory").hidden = !inventory.length;
    $("kc-pop-inventory").replaceChildren(new Option("Color libre", ""), ...inventory.map((f) => new Option(f.name + (f.stock_grams > 0 ? "" : " (agotado)"), f.color_hex)));
    $("kc-pop-inventory").value = inventory.some((f) => f.color_hex === slots[popSlot]) ? slots[popSlot] : "";
  }

  const styled = (select, value) => {
    select.replaceChildren(...slots.map((hex, i) => {
      const option = new Option(i + 1, i);
      option.style.background = hex;
      option.style.color = textOn(hex);
      return option;
    }));
    select.value = value;
    select.style.background = slots[value];
    select.style.color = textOn(slots[value]);
  };
  $("kc-match").replaceChildren(...palette.map((hex, i) => {
    const row = make("li");
    const select = make("select");
    select.setAttribute("aria-label", `Filamento para el color ${i + 1}`);
    styled(select, match[i]);
    select.addEventListener("change", () => { commit(); match[i] = Number(select.value); rebuild(); });
    row.append(dot(hex), "→", select);
    return row;
  }));
  styled($("kc-plate-color"), plate);
  styled($("kc-stroke-color"), rim);
  renderGroups();
}

function setSlot(hex) {
  if (popSlot < 0 || !hex) return;
  commit();
  slots[popSlot] = hex;
  rebuild();
}
$("kc-pop-color").addEventListener("change", (e) => setSlot(e.target.value));
$("kc-pop-inventory").addEventListener("change", (e) => setSlot(e.target.value));
$("kc-match-reset").addEventListener("click", () => {
  commit();
  resetMatching();
  plate = rim = darkSlot();
  popSlot = -1;
  rebuild();
});
$("kc-plate-color").addEventListener("change", (e) => { commit(); plate = Number(e.target.value); rebuild(); });
$("kc-stroke-color").addEventListener("change", (e) => { commit(); rim = Number(e.target.value); rebuild(); });

// ── Historial ──────────────────────────────────────────────────────────────

const snapshot = () => ({ labels: art.labels.slice(), palette: [...palette], slots: [...slots], match: [...match], plate, rim });
function commit() {
  past.push(snapshot());
  if (past.length > 30) past.shift();
  future = [];
}
function travel(from, to) {
  if (!from.length) return;
  to.push(snapshot());
  const s = from.pop();
  art.labels = s.labels; palette = s.palette; slots = s.slots; match = s.match; plate = s.plate; rim = s.rim;
  popSlot = -1;
  rebuild();
}
$("kc-undo").addEventListener("click", () => travel(past, future));
$("kc-redo").addEventListener("click", () => travel(future, past));

// ── Selección y grupos ─────────────────────────────────────────────────────

// Pinta los bloques seleccionados con un filamento.
function paint(slot) {
  commit();
  // Se usa un color detectado que ya vaya a ese filamento; si no hay, se crea.
  let label = match.indexOf(slot);
  if (label < 0) { label = palette.push(slots[slot]) - 1; match.push(slot); }
  for (const i of selection) art.labels[i] = label;
  rebuild();
}

function select(pixels, add) {
  if (!add) selection = new Set();
  const remove = add && pixels.length && selection.has(pixels[0]);
  for (const i of pixels) remove ? selection.delete(i) : selection.add(i);
  updateSelection();
  renderPanel();
  draw();
}

function updateSelection() {
  if (!selection.size || !rotated) return (selectionPath = null);
  const map = Int16Array.from(rotated.source, (s) => (s >= 0 && selection.has(s) ? 0 : -1));
  selectionPath = toPath(vectorize(map, rotated.w, rotated.h).map((c) => c.points));
}

const blockCount = () => {
  const seen = new Uint8Array(art.labels.length);
  let n = 0;
  for (let i = 0; i < art.labels.length; i++) if (art.labels[i] >= 0 && !seen[i]) { region(art.labels, art.w, i, seen); n++; }
  return n;
};

let blocks = 0;
function renderGroups() {
  const row = (label, text, action) => {
    const b = make("button", { type: "button" });
    b.append(make("span", { className: "kc-num", textContent: label }), text);
    b.addEventListener("click", action);
    return b;
  };
  $("kc-groups").replaceChildren(
    row("01", `Sin agrupar (${blocks})`, () => select([], false)),
    ...groups.map((g, i) => row(String(i + 2).padStart(2, "0"), `Grupo ${i + 1}`, () => select(g.pixels, false))),
  );
  $("kc-group-add").disabled = !selection.size;
}
$("kc-group-add").addEventListener("click", () => {
  if (!selection.size) return;
  groups.push({ pixels: [...selection] });
  renderGroups();
  touch();
});

// ── Modelo ─────────────────────────────────────────────────────────────────

const pxMm = () => size / Math.max(art.w, art.h);

const options = () => ({
  size: pxMm() * Math.max(rotated.w, rotated.h),
  plateThickness: number("kc-plate", 0.4, 6),
  plateColor: slots[plate],
  imageThickness: number("kc-image", 0.2, 5),
  stroke: $("kc-stroke").checked,
  strokeWidth: number("kc-stroke-width", 0.4, 10),
  strokeThickness: number("kc-stroke-thickness", 0.2, 5),
  strokeColor: slots[rim],
  hook: $("kc-hook").checked,
  attachment: $("kc-attachment").value,
  bookmarkLength: number("kc-bookmark-length", 20, 150),
  hookAngle: Number($("kc-hook-angle").value),
  facedown: $("kc-facedown").checked,
  colors: colorsNow(),
  nozzle: $("kc-fit-nozzle").checked ? Number($("kc-nozzle").value) : 0,
});

let pending = 0;
function rebuild(changed = true) {
  blocks = blockCount();
  renderPanel();
  $("kc-status").textContent = "Actualizando…";
  clearTimeout(pending);
  // El retraso deja que el navegador pinte el aviso antes del cálculo.
  pending = setTimeout(build, 30);
  if (changed) touch();
}

function build() {
  clearTimeout(pending);
  pending = 0;
  rotated = rotateLabels(art.labels, art.w, art.h, angle);
  model = buildKeychain(rotated, { ...options(), facedown: false });
  paths = model.parts.map((p) => ({ color: p.color, path: toPath(p.lines) }));
  updateSelection();
  draw();
  view?.setParts(model.parts);
  $("kc-status").textContent = dirty ? "Sin guardar" : "Guardado";
  $("kc-nozzle-note").textContent = $("kc-fit-nozzle").checked
    ? `Los trazos finos se engrosan a unos ${$("kc-nozzle").value} mm. Se ajustó el ${(model.adjusted * 100).toFixed(1)} % de la pieza.`
    : "Sin adaptar: los detalles muy finos pueden no salir impresos.";
  $("kc-width").value = (rotated.w * pxMm()).toFixed(2);
  $("kc-height").value = (rotated.h * pxMm()).toFixed(2);
  $("kc-warning").hidden = model.pieces <= 1;
  $("kc-warning").textContent = `La placa quedó en ${model.pieces} piezas separadas. Activa el borde o sube su ancho, o borra los bloques sueltos.`;
}
// El marcapáginas sale por abajo; la argolla y el agujero, por arriba.
$("kc-attachment").addEventListener("change", () => { $("kc-hook-angle").value = $("kc-attachment").value === "bookmark" ? 270 : 90; });
for (const id of ["kc-nozzle", "kc-fit-nozzle", "kc-plate", "kc-image", "kc-stroke", "kc-stroke-width", "kc-stroke-thickness", "kc-hook", "kc-attachment", "kc-bookmark-length", "kc-hook-angle", "kc-facedown"]) {
  $(id).addEventListener("change", () => { syncOptions(); rebuild(); });
}

// ── Lienzo ─────────────────────────────────────────────────────────────────

const stage = () => $("kc-2d").getBoundingClientRect();
// Pixeles de pantalla por pixel de la rejilla: ajustado al espacio libre, por el zoom.
const scale = () => {
  const box = stage();
  const { w, h } = rotated ?? art; // girada ocupa más
  // La imagen va al centro; el marco crece si el accesorio sobresale mucho.
  const b = model?.bounds ?? { minX: 0, minY: 0, maxX: w, maxY: h };
  const wide = 2 * Math.max(w / 2 - b.minX, b.maxX - w / 2), tall = 2 * Math.max(h / 2 - b.minY, b.maxY - h / 2);
  return zoom * Math.min(box.width / Math.max(w * 1.7, wide * 1.2), box.height / Math.max(h * 1.45, tall * 1.2));
};
// Posición en pantalla del centro de la imagen.
const origin = () => {
  const box = stage();
  return [box.width / 2 + pan[0], box.height / 2 + pan[1]];
};
// Pantalla → coordenadas de la imagen girada.
const toArt = (e) => {
  const box = stage(), [ox, oy] = origin(), k = scale();
  return [(e.clientX - box.left - ox) / k + rotated.w / 2, (e.clientY - box.top - oy) / k + rotated.h / 2];
};
const handles = () => {
  const [ox, oy] = origin(), k = scale();
  const w = (rotated.w * k) / 2, h = (rotated.h * k) / 2;
  return { corners: [[ox - w, oy - h], [ox + w, oy - h], [ox + w, oy + h], [ox - w, oy + h]], turn: [ox, oy + h + 24] };
};

function draw() {
  if (!model || $("kc-edit").hidden) return;
  const c = $("kc-2d");
  const box = stage(), ratio = window.devicePixelRatio || 1;
  c.width = box.width * ratio; c.height = box.height * ratio;
  const ctx = c.getContext("2d");
  const k = scale(), [ox, oy] = origin();
  ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
  ctx.translate(ox, oy);
  ctx.scale(k, k);
  ctx.translate(-model.left - rotated.w / 2, -model.top - rotated.h / 2);
  for (const { color, path } of paths) {
    ctx.fillStyle = color;
    ctx.fill(path, "evenodd");
  }
  if (selectionPath) {
    ctx.translate(model.left, model.top);
    for (const [width, color] of [[4, "#ffffff"], [2, "#00ae42"]]) {
      ctx.lineWidth = width / k;
      ctx.strokeStyle = color;
      ctx.stroke(selectionPath);
    }
  }
  if (tool === "transform") {
    ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
    const { corners, turn } = handles();
    ctx.strokeStyle = "#7aa7e0";
    ctx.fillStyle = "#ffffff";
    ctx.lineWidth = 1;
    ctx.strokeRect(corners[0][0], corners[0][1], corners[2][0] - corners[0][0], corners[2][1] - corners[0][1]);
    for (const [x, y] of corners) { ctx.fillRect(x - 5, y - 5, 10, 10); ctx.strokeRect(x - 5, y - 5, 10, 10); }
    ctx.beginPath(); ctx.arc(turn[0], turn[1], 7, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
  }
}

function setTool(next) {
  tool = next;
  for (const t of ["block", "color", "transform", "hand"]) $("kc-t-" + t).setAttribute("aria-pressed", String(t === tool));
  $("kc-dims").hidden = tool !== "transform";
  $("kc-2d").style.cursor = tool === "hand" ? "grab" : tool === "transform" ? "move" : "default";
  draw();
}
for (const t of ["block", "color", "transform", "hand"]) $("kc-t-" + t).addEventListener("click", () => setTool(t));

function zoomBy(factor) {
  const next = clamp(zoom * factor, 0.3, 20);
  pan = pan.map((v) => (v * next) / zoom);
  zoom = next;
  draw();
}
$("kc-zoom-in").addEventListener("click", () => zoomBy(1.3));
$("kc-zoom-out").addEventListener("click", () => zoomBy(1 / 1.3));
$("kc-fit").addEventListener("click", () => { zoom = 1; pan = [0, 0]; draw(); });
$("kc-2d").addEventListener("wheel", (e) => {
  e.preventDefault();
  zoomBy(e.deltaY > 0 ? 1 / 1.15 : 1.15);
}, { passive: false });

const setSize = (value) => { size = clamp(value, 20, 200); rebuild(); };
const setAngle = (value) => {
  angle = ((((Math.round(value) + 180) % 360) + 360) % 360) - 180;
  $("kc-angle").value = angle;
  rebuild();
};
const sideRatio = () => Math.max(art.w, art.h);
$("kc-width").addEventListener("change", (e) => setSize((Number(e.target.value) * sideRatio()) / rotated.w));
$("kc-height").addEventListener("change", (e) => setSize((Number(e.target.value) * sideRatio()) / rotated.h));
$("kc-angle").addEventListener("change", (e) => setAngle(Number(e.target.value) || 0));

let drag = null;
$("kc-2d").addEventListener("pointerdown", (e) => {
  if (!model) return;
  const box = stage();
  const screen = [e.clientX - box.left, e.clientY - box.top];
  const [x, y] = toArt(e);
  const near = (p) => Math.hypot(p[0] - screen[0], p[1] - screen[1]) < 10;
  $("kc-2d").setPointerCapture(e.pointerId);

  if (tool === "hand" || e.button === 1) return (drag = { type: "pan", from: [e.clientX - pan[0], e.clientY - pan[1]] });
  if (tool === "transform") {
    const [ox, oy] = origin();
    const { corners, turn } = handles();
    if (near(turn)) return (drag = { type: "turn" });
    if (corners.some(near)) return (drag = { type: "scale", start: Math.hypot(screen[0] - ox, screen[1] - oy), size });
    const hook = model.hookAt;
    if (hook && Math.hypot(x - hook.x, y - hook.y) <= hook.radius) return (drag = { type: "hook" });
    return (drag = { type: "pan", from: [e.clientX - pan[0], e.clientY - pan[1]] });
  }
  const ax = Math.floor(x), ay = Math.floor(y);
  const pixel = ax >= 0 && ay >= 0 && ax < rotated.w && ay < rotated.h ? rotated.source[ay * rotated.w + ax] : -1;
  const label = pixel >= 0 ? art.labels[pixel] : -1;
  const add = e.ctrlKey || e.metaKey || e.shiftKey;
  if (label < 0) return select([], add);
  if (tool === "color") {
    const slot = match[label];
    const pixels = [pixel];
    art.labels.forEach((v, i) => { if (v >= 0 && match[v] === slot && i !== pixel) pixels.push(i); });
    select(pixels, add);
  } else {
    select(region(art.labels, art.w, pixel), add);
  }
});
$("kc-2d").addEventListener("pointermove", (e) => {
  if (!drag) return;
  if (drag.type === "pan") { pan = [e.clientX - drag.from[0], e.clientY - drag.from[1]]; return draw(); }
  const box = stage(), [ox, oy] = origin();
  const dx = e.clientX - box.left - ox, dy = e.clientY - box.top - oy;
  if (drag.type === "turn") drag.value = (Math.atan2(dy, dx) * 180) / Math.PI - 90;
  if (drag.type === "scale") drag.value = (drag.size * Math.hypot(dx, dy)) / drag.start;
  if (drag.type === "hook") drag.value = ((Math.atan2(-dy, dx) * 180) / Math.PI + 360) % 360;
  $("kc-status").textContent = drag.type === "turn" ? `Giro ${Math.round(drag.value)}°` : drag.type === "scale" ? `Lado mayor ${clamp(drag.value, 20, 200).toFixed(1)} mm` : "Moviendo accesorio…";
});
// Girar, escalar y mover la argolla se calculan al soltar.
$("kc-2d").addEventListener("pointerup", () => {
  const done = drag;
  drag = null;
  if (done?.value === undefined) return;
  if (done.type === "turn") setAngle(done.value);
  if (done.type === "scale") setSize(done.value);
  if (done.type === "hook") { $("kc-hook-angle").value = Math.round(done.value) % 360; rebuild(); }
});

document.addEventListener("keydown", (e) => {
  if ($("kc-edit").hidden || document.querySelector("dialog[open]") || /INPUT|SELECT/.test(e.target.tagName)) return;
  const key = e.key.toLowerCase();
  if (e.ctrlKey || e.metaKey) {
    if (key === "z") { e.preventDefault(); e.shiftKey ? travel(future, past) : travel(past, future); }
    if (key === "y") { e.preventDefault(); travel(future, past); }
    return;
  }
  const tools = { s: "block", c: "color", a: "transform", h: "hand" };
  if (tools[key]) setTool(tools[key]);
  if (key === "escape") select([], false);
});

// ── Paneles y vista 3D ─────────────────────────────────────────────────────

for (const tab of ["color", "plate"]) {
  $("kc-tab-" + tab).addEventListener("click", () => {
    for (const other of ["color", "plate"]) {
      $("kc-tab-" + other).setAttribute("aria-selected", String(other === tab));
      $("kc-panel-" + other).hidden = other !== tab;
    }
  });
}
$("kc-expand").addEventListener("click", () => {
  const big = $("kc-mini").classList.toggle("kc-big");
  $("kc-expand").setAttribute("aria-pressed", String(big));
  view?.draw();
});
if (!view) $("kc-mini").hidden = true;
window.addEventListener("resize", () => { draw(); view?.draw(); });

// ── Descarga ───────────────────────────────────────────────────────────────

$("kc-download").addEventListener("click", () => {
  if (!model) return;
  const filaments = new Set(model.parts.map((p) => p.color)).size;
  $("kc-info").textContent = `${model.widthMm.toFixed(1)} × ${model.heightMm.toFixed(1)} × ${model.height.toFixed(1)} mm · ${filaments} filamentos`;
  $("kc-limit").textContent = filaments > 4 ? `Usa ${filaments} filamentos y un AMS lleva 4. Con Auto Matching puedes bajar la cantidad.` : "";
  $("kc-save").showModal();
});
$("kc-save-close").addEventListener("click", () => $("kc-save").close());

function download(format) {
  const fresh = buildKeychain(rotated, options());
  const data = format === "3mf" ? to3MF(fresh.parts, Number($("kc-nozzle").value)) : toSTL(fresh.parts);
  const link = make("a", { download: `${$("kc-title").value.trim() || "llavero"}-llavero.${format}` });
  link.href = URL.createObjectURL(new Blob([data], { type: format === "3mf" ? "model/3mf" : "model/stl" }));
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 1000);
}
$("kc-3mf").addEventListener("click", () => download("3mf"));
$("kc-stl").addEventListener("click", () => download("stl"));

// ── Diseños guardados ──────────────────────────────────────────────────────

const SETTINGS = ["kc-nozzle", "kc-fit-nozzle", "kc-plate", "kc-image", "kc-stroke", "kc-stroke-width", "kc-stroke-thickness", "kc-hook", "kc-attachment", "kc-bookmark-length", "kc-hook-angle", "kc-facedown"];
// Las opciones de cada casilla sólo se ven cuando está marcada.
function syncOptions() {
  $("kc-attachment-options").hidden = !$("kc-hook").checked;
  $("kc-bookmark-options").hidden = $("kc-attachment").value !== "bookmark";
  $("kc-stroke-options").hidden = !$("kc-stroke").checked;
}
function resetSettings() {
  for (const id of SETTINGS) {
    const input = $(id);
    if (input.tagName === "SELECT") input.selectedIndex = Math.max(0, [...input.options].findIndex((o) => o.defaultSelected));
    else { input.value = input.defaultValue; input.checked = input.defaultChecked; }
  }
  syncOptions();
}
const field = (id) => ($(id).type === "checkbox" ? "checked" : "value");
let dirty = false, saveTimer = 0, saving = Promise.resolve();

// Con la sesión vencida el panel redirige al login y fetch lo vería como un 200.
async function api(path, init) {
  const res = await fetch(API + path, init);
  if (res.redirected) throw new Error("Tu sesión venció. Vuelve a entrar al panel.");
  if (res.status === 403) throw new Error("Tu usuario es de sólo lectura.");
  if (!res.ok) throw new Error("El servidor respondió " + res.status + ".");
  return res;
}

const gzip = (text) => new Response(new Blob([text]).stream().pipeThrough(new CompressionStream("gzip"))).blob();
const gunzip = (blob) => new Response(blob.stream().pipeThrough(new DecompressionStream("gzip"))).json();

const stateNow = () => JSON.stringify({
  version: 1, w: art.w, h: art.h, labels: Array.from(art.labels), palette, slots, match, plate, rim,
  groups, size, angle, settings: Object.fromEntries(SETTINGS.map((id) => [id, $(id)[field(id)]])),
});

function thumbnail() {
  const c = canvasOf(320, 320);
  const ctx = context(c);
  const { minX, minY, maxX, maxY } = model.bounds;
  const k = 300 / Math.max(maxX - minX, maxY - minY);
  ctx.translate(160, 160);
  ctx.scale(k, k);
  ctx.translate(-model.left - (minX + maxX) / 2, -model.top - (minY + maxY) / 2);
  for (const { color, path } of paths) {
    ctx.fillStyle = color;
    ctx.fill(path, "evenodd");
  }
  return new Promise((resolve) => c.toBlob(resolve, "image/png"));
}

function touch() {
  dirty = true;
  $("kc-status").textContent = "Sin guardar";
  clearTimeout(saveTimer);
  saveTimer = setTimeout(save, 1500);
}

// Los guardados van en fila para que un diseño nuevo no se cree dos veces.
function save() {
  clearTimeout(saveTimer);
  if (!dirty || !art) return saving;
  if (pending) build();
  dirty = false;
  const design = current;
  const name = $("kc-title").value, state = stateNow(), image = thumbnail();
  const status = (text) => { if (design === current) $("kc-status").textContent = text; };
  status("Guardando…");
  saving = saving.then(async () => {
    try {
      const form = new FormData();
      form.set("name", name);
      form.set("state", await gzip(state), "estado.gz");
      form.set("thumbnail", await image, "miniatura.png");
      const res = await api(design.id ? "/" + design.id : "", { method: "POST", body: form });
      design.id = (await res.json()).id;
      if (design === current) history.replaceState(null, "", "?d=" + design.id);
      status(dirty ? "Sin guardar" : "Guardado");
    } catch (error) {
      if (design === current) { dirty = true; fail("No se pudo guardar. " + error.message); }
      return;
    }
    if (design === current) fail("");
  });
  return saving;
}

async function openDesign(id) {
  fail("");
  $("kc-status").textContent = "Abriendo…";
  let data, name;
  try {
    const res = await api("/" + id + "/estado");
    name = decodeURIComponent(res.headers.get("x-design-name") || "llavero");
    data = await gunzip(await res.blob());
  } catch (error) {
    $("kc-status").textContent = "";
    return fail("No se pudo abrir el diseño. " + error.message);
  }
  current = { id };
  dirty = false;
  art = { labels: Int16Array.from(data.labels), w: data.w, h: data.h };
  ({ palette, slots, match, plate, rim, groups, size, angle } = data);
  resetSettings(); // los ajustes que un diseño viejo no traiga quedan en su valor inicial
  for (const key of SETTINGS) if (key in data.settings) $(key)[field(key)] = data.settings[key];
  syncOptions();
  $("kc-title").value = name;
  $("kc-angle").value = angle;
  past = []; future = []; selection = new Set(); selectionPath = null; popSlot = -1;
  zoom = 1; pan = [0, 0]; model = null; rotated = null;
  history.replaceState(null, "", "?d=" + id);
  show("edit");
  rebuild(false);
}

async function removeDesign(design) {
  if (!confirm(`¿Eliminar "${design.name}"? No se puede deshacer.`)) return;
  try { await api("/" + design.id, { method: "DELETE" }); } catch (error) { return fail("No se pudo eliminar. " + error.message); }
  renderDesigns();
}

async function renderDesigns() {
  let designs;
  try { designs = await (await api("")).json(); } catch (error) { return fail("No se pudieron cargar tus diseños. " + error.message); }
  $("kc-designs-title").hidden = !designs.length;
  $("kc-designs-title").textContent = `Tus diseños (${designs.length})`;
  $("kc-designs").replaceChildren(...designs.map((design) => {
    const open = make("button", { type: "button", className: "kc-open" });
    const image = make("img", { loading: "lazy", alt: "", className: "kc-checker", src: `${API}/${design.id}/miniatura?v=${encodeURIComponent(design.updated_at)}` });
    const date = new Date(design.updated_at).toLocaleString("es-MX", { dateStyle: "medium", timeStyle: "short" });
    open.append(image, make("strong", { textContent: design.name, title: design.name }), make("span", { className: "kc-status", textContent: date }));
    open.addEventListener("click", () => openDesign(design.id));
    const remove = make("button", { type: "button", className: "kc-delete", textContent: "Eliminar" });
    remove.setAttribute("aria-label", `Eliminar ${design.name}`);
    remove.addEventListener("click", () => removeDesign(design));
    const item = make("li");
    item.append(open, remove);
    return item;
  }));
}

$("kc-title").addEventListener("change", () => { if (!$("kc-edit").hidden) touch(); });

// Desde el editor, la flecha vuelve a la lista de diseños en vez de salir al panel.
document.querySelector(".kc-top a").addEventListener("click", async (e) => {
  if ($("kc-upload").hidden === false) return;
  e.preventDefault();
  await save();
  if (dirty && !confirm("Hay cambios sin guardar. ¿Salir de todos modos?")) return;
  dirty = false;
  current = { id: null };
  art = null; model = null; rotated = null;
  clearTimeout(pending); pending = 0;
  fail("");
  show("upload");
});
window.addEventListener("beforeunload", (e) => {
  if (!dirty) return;
  save();
  e.preventDefault();
});

const requested = Number(new URLSearchParams(location.search).get("d"));
if (requested) openDesign(requested).then(() => { if ($("kc-edit").hidden) show("upload"); });
else renderDesigns();
