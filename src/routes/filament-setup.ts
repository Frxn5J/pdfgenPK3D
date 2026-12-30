// Alta guiada de filamento: 1) foto, 2) temperatura de la torre, 3) asistente de calibración.
import type { Hono } from "hono";
import { createFilament, getFilament, saveFilamentCalibration, setFilamentLook, setFilamentTemperature, type Filament } from "../db/quotes";
import { CALIBRATION_CSS, CALIBRATION_FIELDS, CALIBRATION_SCRIPT, CALIBRATION_SECTIONS } from "../lib/filament-calibration";
import { MATERIALS, colorFamily, isHexColor } from "../lib/filament-color";
import { escapeHtml, formFile, formString, saveImageUpload } from "../lib/html";
import { type SessionData, requireRole } from "../lib/session";

type Layout = (title: string, content: string, session?: SessionData) => string;

const EDIT_ROLES = ["superusuario", "admin", "editor"] as const;
const TEMP_MIN = 150;
const TEMP_MAX = 350;

const num = (value: unknown) => {
  const n = Number.parseFloat(formString(value).replace(",", "."));
  return Number.isFinite(n) ? n : null;
};

const validTemp = (value: unknown) => {
  const t = num(value);
  return t !== null && t >= TEMP_MIN && t <= TEMP_MAX ? Math.round(t) : null;
};

const INPUT = "mt-1 block w-full px-3 py-2 border border-gray-300 rounded-md text-sm bg-white";
const PRIMARY = "bg-blue-600 hover:bg-blue-700 text-white font-semibold text-sm px-5 py-2.5 rounded-md";

const steps = (current: number) => `
  <ol class="flex flex-wrap gap-2 text-sm font-semibold" aria-label="Pasos del alta">
    ${["Foto", "Torre de temperatura", "Calibración"].map((name, i) => `
      <li ${i + 1 === current ? 'aria-current="step"' : ""} class="px-3 py-1 rounded-full ${i + 1 === current ? "bg-blue-600 text-white" : "bg-gray-200 text-gray-700"}">${i + 1}. ${name}</li>`).join("")}
  </ol>`;

const errorBox = (error?: string) =>
  error ? `<p role="alert" class="bg-red-50 border border-red-200 text-red-800 rounded-md px-3 py-2 text-sm">${escapeHtml(error)}</p>` : "";

const photo = (f: Filament) =>
  f.photo_url ? `<img src="${escapeHtml(f.photo_url)}" alt="Foto de ${escapeHtml(f.color)}" class="w-24 h-24 object-cover rounded-lg border">` : "";

// Toma el color de la foto: mediana de un recuadro (centro, o donde se toque).
const COLOR_PICKER_SCRIPT = `
(function () {
  var file = document.querySelector('[data-photo]');
  var img = document.querySelector('[data-preview]');
  var hex = document.querySelector('[name="color_hex"]');
  var picker = document.querySelector('[data-picker]');
  var set = function (value) { hex.value = value; picker.value = value; };
  var sample = function (fx, fy, size) {
    var w = 400, h = Math.max(1, Math.round(400 * img.naturalHeight / img.naturalWidth));
    var canvas = document.createElement('canvas');
    canvas.width = w; canvas.height = h;
    var ctx = canvas.getContext('2d', { willReadFrequently: true });
    ctx.drawImage(img, 0, 0, w, h);
    var side = Math.max(5, Math.round(Math.min(w, h) * size));
    var x = Math.min(w - side, Math.max(0, Math.round(fx * w - side / 2)));
    var y = Math.min(h - side, Math.max(0, Math.round(fy * h - side / 2)));
    var data = ctx.getImageData(x, y, side, side).data;
    var channels = [[], [], []];
    for (var i = 0; i < data.length; i += 4) for (var c = 0; c < 3; c++) channels[c].push(data[i + c]);
    set('#' + channels.map(function (v) {
      v.sort(function (a, b) { return a - b; });
      return ('0' + v[v.length >> 1].toString(16)).slice(-2);
    }).join(''));
  };
  var fromFile = false;
  file.addEventListener('change', function () {
    if (!file.files[0]) return;
    fromFile = true;
    set('#000000'); hex.value = '';
    img.src = URL.createObjectURL(file.files[0]);
    img.classList.remove('hidden');
  });
  img.addEventListener('load', function () { if (fromFile) sample(0.5, 0.5, 0.2); });
  img.addEventListener('click', function (e) {
    var box = img.getBoundingClientRect();
    sample((e.clientX - box.left) / box.width, (e.clientY - box.top) / box.height, 0.04);
  });
  picker.addEventListener('input', function () { set(picker.value); });
})();`;

// Paso 1 del alta. Con `current` sirve para poner foto y color a un filamento que ya existe.
const photoPage = (error?: string, current?: Filament) => `
  <div class="max-w-xl mx-auto space-y-4 px-4">
    <h1 class="text-2xl font-bold text-gray-800">${current ? escapeHtml(current.color) : "Dar de alta un filamento"}</h1>
    ${current ? "" : steps(1)}
    ${errorBox(error)}
    <form action="/admin/filaments/${current ? `${current.id}/color` : "new"}" method="post" enctype="multipart/form-data" class="bg-white shadow rounded-lg p-6 space-y-4">
      <label class="block text-sm font-bold text-gray-700">Foto del plástico bajo luz blanca ${current?.photo_url ? "(opcional, ya tiene una)" : "*"}
        <input type="file" name="photo" accept="image/*" ${current?.photo_url ? "" : "required"} class="${INPUT}" data-photo>
      </label>
      <p class="text-xs text-gray-500">Usa luz blanca, sin flash ni sombras, y que el plástico llene el centro de la foto. Toca el plástico en la imagen para tomar el color de ese punto.</p>
      <img data-preview alt="Foto del plástico" crossorigin="anonymous" ${current?.photo_url ? `src="${escapeHtml(current.photo_url)}"` : ""} class="${current?.photo_url ? "" : "hidden"} max-w-full max-h-72 rounded-lg border cursor-crosshair">
      <label class="block text-sm font-bold text-gray-700">Color detectado (tócalo para corregirlo)
        <input type="color" data-picker value="${escapeHtml(current?.color_hex || "#000000")}" class="mt-1 block w-24 h-12 border border-gray-300 rounded-md">
      </label>
      <input type="hidden" name="color_hex" value="${escapeHtml(current?.color_hex || "")}">
      <div class="grid grid-cols-2 gap-3">
        <label class="block text-sm font-bold text-gray-700">Material *
          <select name="material" class="${INPUT}">${MATERIALS.map((m) => `<option ${m === current?.material ? "selected" : ""}>${m}</option>`).join("")}</select>
        </label>
        <label class="block text-sm font-bold text-gray-700">Color que ve el cliente
          <input type="text" name="color_name" maxlength="40" value="${escapeHtml(current?.color_name || "")}" placeholder="Ej: Azul cielo" class="${INPUT}">
        </label>
      </div>
      ${current ? "" : `
      <label class="block text-sm font-bold text-gray-700">Marca y nombre interno *
        <input type="text" name="color" required maxlength="80" placeholder="Ej: Elegoo PLA Negro" class="${INPUT}">
      </label>
      <div class="grid grid-cols-2 gap-3">
        <label class="block text-sm font-bold text-gray-700">Precio por kg (MXN) *
          <input type="number" name="price" required min="0" step="0.01" value="380" class="${INPUT}">
        </label>
        <label class="block text-sm font-bold text-gray-700">Gramos en inventario *
          <input type="number" name="stock_grams" required min="0" step="0.1" value="1000" class="${INPUT}">
        </label>
      </div>`}
      <div class="flex justify-between items-center">
        <a href="/admin/production-settings" class="text-sm text-gray-600 underline">Cancelar</a>
        <button type="submit" class="${PRIMARY}">${current ? "Guardar" : "Siguiente"}</button>
      </div>
    </form>
  </div>
  <script>${COLOR_PICKER_SCRIPT}</script>`;

// Valida y guarda lo que define cómo ve el cliente un filamento. Lanza si falta algo.
const readLook = async (body: Record<string, unknown>, currentPhoto: string | null) => {
  const file = formFile(body.photo);
  if (!file && !currentPhoto) throw new Error("Falta la foto del plástico.");
  const colorHex = formString(body.color_hex).toLowerCase();
  if (!isHexColor(colorHex)) throw new Error("Falta el color: toca el plástico en la foto o elígelo.");
  const material = MATERIALS.find((m) => m === formString(body.material)) ?? MATERIALS[0];
  const colorName = formString(body.color_name).trim().slice(0, 40) || colorFamily(colorHex);
  const photoUrl = file ? await saveImageUpload(file, "filaments", "filament") : currentPhoto;
  return { photoUrl, colorHex, colorName, material };
};

const temperaturePage = (f: Filament, error?: string) => `
  <div class="max-w-xl mx-auto space-y-4 px-4">
    <h1 class="text-2xl font-bold text-gray-800">${escapeHtml(f.color)}</h1>
    ${steps(2)}
    ${errorBox(error)}
    <form action="/admin/filaments/${f.id}/temperatura" method="post" class="bg-white shadow rounded-lg p-6 space-y-4">
      ${photo(f)}
      <p class="text-sm text-gray-600">Imprime la torre de temperatura con este filamento y escribe la temperatura del tramo que salió mejor.</p>
      <label class="block text-sm font-bold text-gray-700">Temperatura ganadora de la torre (°C) *
        <input type="number" name="temp" required min="${TEMP_MIN}" max="${TEMP_MAX}" step="1" inputmode="numeric" value="${f.nozzle_temp ?? ""}" placeholder="220" class="${INPUT}">
      </label>
      <div class="flex justify-between items-center">
        <a href="/admin/production-settings" class="text-sm text-gray-600 underline">Seguir después</a>
        <button type="submit" class="${PRIMARY}">Siguiente</button>
      </div>
    </form>
  </div>`;

const savedValues = (f: Filament): Record<string, string> => {
  let saved: Record<string, string> = {};
  try { saved = JSON.parse(f.calibration || "{}"); } catch {}
  return { flow0: "0.98", ...saved, fil: f.color, temp: String(f.nozzle_temp ?? "") };
};

const calibrationPage = (f: Filament, saved: boolean) => `
  <style>${CALIBRATION_CSS}</style>
  <div class="cal px-4 space-y-4">
    ${steps(3)}
    <form id="cal-form" action="/admin/filaments/${f.id}/calibracion" method="post" class="wrap">
      <header>
        <div class="flex items-center gap-4">${photo(f)}<div>
          <h1>${escapeHtml(f.color)}: resultados de la placa</h1>
          <p>Mide cada prueba, anota lo que veas y a la derecha salen los ajustes que hay que guardar en Bambu Studio. Puedes guardar a medias y seguir después.</p>
        </div></div>
      </header>
      <div>${CALIBRATION_SECTIONS}</div>
      <aside class="card" aria-live="polite">
        <h2>Ajustes para guardar</h2><div id="out"></div>
        <button type="submit" class="main">Guardar calibración</button><button type="button" id="copy">Copiar ajustes</button>
        <p class="note" id="msg" role="status">${saved ? "Calibración guardada." : "Guarda para conservar lo que anotes."}</p>
        <div id="dump"></div>
        <p class="note"><a href="/admin/production-settings" class="underline">Volver a filamentos</a></p>
      </aside>
    </form>
  </div>
  <script>
    (function (values) {
      Object.keys(values).forEach(function (id) { var el = document.getElementById(id); if (el) el.value = values[id]; });
    })(${JSON.stringify(savedValues(f)).replace(/</g, "\\u003c")});
    document.getElementById('fil').readOnly = true;
  </script>
  <script>${CALIBRATION_SCRIPT}</script>`;

export function registerFilamentSetup(router: Hono<any>, layout: Layout) {
  const render = (c: any, title: string, content: string) => c.html(layout(title, content, c.get("session") as SessionData | undefined));
  const find = (c: any) => getFilament(Number.parseInt(c.req.param("id"), 10));
  const list = "/admin/production-settings";

  router.get("/filaments/new", requireRole([...EDIT_ROLES]), (c) => render(c, "Alta de filamento", photoPage()));

  router.post("/filaments/new", requireRole([...EDIT_ROLES]), async (c) => {
    const body = await c.req.parseBody() as Record<string, unknown>;
    const color = formString(body.color).trim();
    const price = num(body.price);
    const stock = num(body.stock_grams);
    const retry = (message: string) => render(c, "Alta de filamento", photoPage(message));
    if (!color || price === null || price < 0 || stock === null || stock < 0) return retry("Revisa el nombre, el precio y los gramos.");
    let look;
    try {
      look = await readLook(body, null);
    } catch (error) {
      return retry(error instanceof Error ? error.message : "No se pudo guardar la foto.");
    }
    const id = createFilament(color, price, stock);
    setFilamentLook(id, look);
    return c.redirect(`/admin/filaments/${id}/temperatura`);
  });

  router.get("/filaments/:id/color", requireRole([...EDIT_ROLES]), (c) => {
    const f = find(c);
    return f ? render(c, "Color del filamento", photoPage(undefined, f)) : c.redirect(list);
  });

  router.post("/filaments/:id/color", requireRole([...EDIT_ROLES]), async (c) => {
    const f = find(c);
    if (!f) return c.redirect(list);
    try {
      setFilamentLook(f.id, await readLook(await c.req.parseBody() as Record<string, unknown>, f.photo_url));
    } catch (error) {
      return render(c, "Color del filamento", photoPage(error instanceof Error ? error.message : "No se pudo guardar.", f));
    }
    return c.redirect(list);
  });

  router.get("/filaments/:id/temperatura", requireRole([...EDIT_ROLES]), (c) => {
    const f = find(c);
    return f ? render(c, "Torre de temperatura", temperaturePage(f)) : c.redirect(list);
  });

  router.post("/filaments/:id/temperatura", requireRole([...EDIT_ROLES]), async (c) => {
    const f = find(c);
    if (!f) return c.redirect(list);
    const temp = validTemp((await c.req.parseBody() as Record<string, unknown>).temp);
    if (temp === null) return render(c, "Torre de temperatura", temperaturePage(f, `Escribe una temperatura entre ${TEMP_MIN} y ${TEMP_MAX} °C.`));
    setFilamentTemperature(f.id, temp);
    return c.redirect(`/admin/filaments/${f.id}/calibracion`);
  });

  router.get("/filaments/:id/calibracion", requireRole([...EDIT_ROLES]), (c) => {
    const f = find(c);
    if (!f) return c.redirect(list);
    if (f.nozzle_temp === null) return c.redirect(`/admin/filaments/${f.id}/temperatura`);
    return render(c, "Calibración de filamento", calibrationPage(f, c.req.query("ok") === "1"));
  });

  router.post("/filaments/:id/calibracion", requireRole([...EDIT_ROLES]), async (c) => {
    const f = find(c);
    if (!f) return c.redirect(list);
    const body = await c.req.parseBody() as Record<string, unknown>;
    const values: Record<string, string> = {};
    // fil y temp viven en sus propias columnas.
    for (const key of CALIBRATION_FIELDS) {
      const value = formString(body[key]).trim().slice(0, 40);
      if (value && key !== "fil" && key !== "temp") values[key] = value;
    }
    const temp = validTemp(body.temp);
    if (temp !== null) setFilamentTemperature(f.id, temp);
    saveFilamentCalibration(f.id, JSON.stringify(values));
    return c.redirect(`/admin/filaments/${f.id}/calibracion?ok=1`);
  });
}
