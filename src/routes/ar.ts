// Realidad aumentada: el panel publica un GLB (src/public/ar lo arma en el navegador)
// y el cliente abre /ar/<id> para ponerlo sobre su mesa a tamaño real.
import type { Hono } from "hono";
import { createArModel, deleteArModel, getArFile, getArModel, listArModels } from "../db/ar";
import { getConfig } from "../db/config";
import { getFilaments } from "../db/quotes";
import { isHexColor } from "../lib/filament-color";
import { escapeHtml } from "../lib/html";
import { normalizeWhatsappNumber } from "../lib/quote-pricing";
import { requireRole, type SessionData } from "../lib/session";

type Layout = (title: string, content: string, session?: SessionData) => string;

const MAX_GLB = 25 * 1024 * 1024;
const VIEWER = `<script type="module" src="/vendor/@google/model-viewer/dist/model-viewer.min.js"></script>`;

const button = "rounded border border-gray-300 bg-white px-3 py-2 text-sm font-semibold hover:bg-gray-50";

const row = (id: string, name: string) => `
<li class="flex flex-wrap items-center gap-2 py-3" data-id="${escapeHtml(id)}" data-path="/ar/${escapeHtml(id)}" data-name="${escapeHtml(name)}">
  <span class="mr-auto min-w-0 break-words font-medium" data-title>${escapeHtml(name)}</span>
  <a class="${button}" data-open target="_blank" rel="noopener">Ver</a>
  <button type="button" class="${button}" data-copy>Copiar link</button>
  <a class="${button}" data-whatsapp target="_blank" rel="noopener">WhatsApp</a>
  <button type="button" class="${button} text-red-700" data-delete>Borrar</button>
</li>`;

function adminPage(filamentsJson: string) {
  const models = listArModels();
  return `
<div class="mx-auto max-w-5xl space-y-6 p-4">
  <div>
    <h1 class="text-2xl font-bold">Realidad aumentada</h1>
    <p class="text-gray-600">Sube el archivo que vas a imprimir y manda el link: el cliente ve la pieza sobre su mesa, a tamaño real.</p>
  </div>

  <section class="space-y-4 rounded-lg bg-white p-4 shadow">
    <label class="block text-sm font-semibold">Archivo STL o 3MF
      <input type="file" id="ar-file" accept=".stl,.3mf" class="mt-1 block w-full text-sm">
    </label>
    <p id="ar-status" class="text-sm text-gray-600" role="status"></p>

    <div id="ar-editor" class="grid gap-4 md:grid-cols-2" hidden>
      <div class="space-y-2">
        <model-viewer id="ar-preview" camera-controls shadow-intensity="1" alt="Vista previa del modelo"
          style="width:100%;height:360px;background:#eef0f2;border-radius:8px"></model-viewer>
        <p id="ar-size" class="text-sm font-semibold"></p>
        <div class="flex gap-2">
          <button type="button" id="ar-turn-x" class="${button}">Girar al frente</button>
          <button type="button" id="ar-turn-y" class="${button}">Girar de lado</button>
        </div>
      </div>
      <div class="space-y-4">
        <label class="block text-sm font-semibold">Nombre que verá el cliente
          <input type="text" id="ar-name" maxlength="120" class="mt-1 w-full rounded border border-gray-300 p-2 font-normal">
        </label>
        <fieldset class="space-y-2"><legend class="text-sm font-semibold">Colores</legend><div id="ar-colors" class="space-y-2"></div></fieldset>
        <fieldset id="ar-objects-box" class="space-y-1" hidden><legend class="text-sm font-semibold">Piezas que se muestran</legend><div id="ar-objects" class="max-h-40 overflow-auto"></div></fieldset>
        <button type="button" id="ar-create" class="w-full rounded bg-blue-600 px-4 py-3 font-bold text-white disabled:opacity-40" disabled>Crear link</button>
        <div id="ar-result" class="space-y-2" hidden>
          <input type="text" id="ar-link" readonly aria-label="Link para el cliente" class="w-full rounded border border-gray-300 p-2 text-sm">
          <div class="flex flex-wrap gap-2">
            <button type="button" id="ar-copy" class="${button}">Copiar</button>
            <a id="ar-whatsapp" class="${button}" target="_blank" rel="noopener">Mandar por WhatsApp</a>
            <a id="ar-open" class="${button}" target="_blank" rel="noopener">Ver como cliente</a>
          </div>
        </div>
      </div>
    </div>
  </section>

  <section class="rounded-lg bg-white p-4 shadow">
    <h2 class="text-lg font-bold">Links creados</h2>
    <ul id="ar-list" class="divide-y divide-gray-200">${models.map((m) => row(m.id, m.name)).join("")}</ul>
    ${models.length ? "" : `<p id="ar-empty" class="py-3 text-sm text-gray-600">Todavía no hay links.</p>`}
  </section>
</div>
<template id="ar-row">${row("", "")}</template>
<script type="application/json" id="ar-filaments">${filamentsJson}</script>
${VIEWER}
<script type="module" src="/public/ar/app.js"></script>`;
}

function clientPage(name: string, id: string) {
  const config = getConfig();
  const phone = normalizeWhatsappNumber(config.quote_whatsapp_number || "");
  const reply = `https://wa.me/${phone}?text=${encodeURIComponent(`Hola, ya vi en realidad aumentada "${name}".`)}`;
  return `<!DOCTYPE html>
<html lang="es">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex, nofollow">
<title>${escapeHtml(name)} en realidad aumentada | PIXKEY3D</title>
<meta property="og:title" content="${escapeHtml(name)}: míralo en tu mesa">
<meta property="og:description" content="Así va a quedar tu pieza, a tamaño real.">
<style>
  * { box-sizing: border-box; }
  body { margin: 0; min-height: 100vh; min-height: 100dvh; display: flex; flex-direction: column; font-family: Montserrat, Arial, sans-serif; background: #f4f5f6; color: #1f2933; }
  header, footer { padding: 14px 16px; text-align: center; }
  h1 { margin: 0; font-size: 20px; overflow-wrap: anywhere; }
  p { margin: 6px 0 0; font-size: 14px; color: #4b5563; }
  model-viewer { flex: 1; width: 100%; min-height: 320px; --poster-color: transparent; }
  .ar, footer a { display: inline-block; border: 0; border-radius: 999px; padding: 14px 26px; font: inherit; font-weight: 700; text-decoration: none; }
  .ar { position: absolute; left: 50%; bottom: 16px; transform: translateX(-50%); white-space: nowrap; background: #111827; color: #fff; }
  footer a { margin-top: 10px; background: #15803d; color: #fff; }
  [hidden] { display: none !important; }
  #xr-start { align-self: center; border: 0; border-radius: 999px; padding: 14px 26px; font: inherit; font-weight: 700; background: #111827; color: #fff; }
  #xr { position: fixed; inset: 0; display: flex; flex-direction: column; justify-content: space-between; gap: 12px; padding: 16px; touch-action: none; user-select: none; }
  #xr p { margin: 0; padding: 12px 14px; border-radius: 12px; background: rgba(17,24,39,.85); color: #fff; font-size: 15px; text-align: center; }
  #xr div { display: flex; justify-content: center; flex-wrap: wrap; gap: 10px; }
  #xr button { border: 0; border-radius: 999px; padding: 14px 22px; font: inherit; font-weight: 700; background: #fff; color: #111827; }
  #xr #xr-place { background: #15803d; color: #fff; }
  #xr button:disabled { opacity: .45; }
</style>
<script type="importmap">{"imports":{"three":"/vendor/three/build/three.module.js","three/addons/":"/vendor/three/examples/jsm/"}}</script>
</head>
<body>
<header><h1>${escapeHtml(name)}</h1><p id="hint">Gíralo con el dedo para verlo por todos lados.</p></header>
<model-viewer src="/ar/${escapeHtml(id)}/modelo.glb" alt="${escapeHtml(name)}" camera-controls auto-rotate shadow-intensity="1"
  ar ar-modes="scene-viewer quick-look" ar-scale="fixed" ar-placement="floor">
  <button type="button" slot="ar-button" class="ar">Ver en mi mesa</button>
</model-viewer>
<button type="button" id="xr-start" hidden>Ver en mi mesa</button>
<div id="xr" hidden>
  <p id="xr-text" role="status">Abriendo la cámara…</p>
  <div>
    <button type="button" id="xr-again" hidden>Volver a colocar</button>
    <button type="button" id="xr-place" disabled>Colocar aquí</button>
    <button type="button" id="xr-exit">Salir</button>
  </div>
</div>
<footer>
  <p>Los colores pueden variar un poco respecto al filamento real.</p>
  <a href="${escapeHtml(reply)}">Responder por WhatsApp</a>
</footer>
${VIEWER}
<script type="module">
  import { setupAR } from "/public/ar/place.js";
  const viewer = document.querySelector("model-viewer");
  // Android con WebXR: cámara propia, que busca la superficie antes de colocar la pieza.
  setupAR(viewer.getAttribute("src"), (message) => (document.getElementById("hint").textContent = message)).then((ready) => {
    if (!ready) return;
    viewer.removeAttribute("ar");
    document.getElementById("xr-start").hidden = false;
  }, () => {});
  viewer.addEventListener("load", () => {
    if (!viewer.canActivateAR && document.getElementById("xr-start").hidden) document.getElementById("hint").textContent =
      "Para verlo sobre tu mesa abre este link en Safari (iPhone) o Chrome (Android) desde tu celular.";
  });
  viewer.addEventListener("error", () => {
    document.getElementById("hint").textContent = "No se pudo cargar el modelo. Recarga la página.";
  });
</script>
</body>
</html>`;
}

export function registerArClient(router: Hono<any>) {
  router.get("/ar/:id", (c) => {
    const model = getArModel(c.req.param("id"));
    if (!model) return c.text("Este link ya no está disponible.", 404);
    return c.html(clientPage(model.name, model.id), 200, { "Cache-Control": "no-store" });
  });

  // Sin sesión: el visor de AR de Android descarga este archivo por su cuenta.
  router.get("/ar/:id/modelo.glb", (c) => {
    const glb = getArFile(c.req.param("id"));
    if (!glb) return c.text("No existe.", 404);
    const headers: Record<string, string> = { "content-type": "model/gltf-binary", "cache-control": "private, max-age=86400", vary: "Accept-Encoding" };
    // Comprimido pesa unas diez veces menos, y ni el proxy ni Cloudflare comprimen este tipo de archivo.
    const gzip = /\bgzip\b/.test(c.req.header("accept-encoding") ?? "");
    if (gzip) headers["content-encoding"] = "gzip";
    return new Response(gzip ? Bun.gzipSync(new Uint8Array(glb)) : new Uint8Array(glb), { headers });
  });
}

export function registerAr(router: Hono<any>, layout: Layout) {
  const canWrite = requireRole(["superusuario", "admin", "editor"]);

  router.get("/herramientas/ar", (c) => {
    const filaments = getFilaments()
      .filter((f) => f.color_hex && isHexColor(f.color_hex))
      .map((f) => ({ name: f.color, color_hex: f.color_hex!.toLowerCase() }));
    return c.html(layout("Realidad aumentada", adminPage(JSON.stringify(filaments).replace(/</g, "\\u003c")), c.get("session") as SessionData | undefined));
  });

  router.post("/herramientas/ar", canWrite, async (c) => {
    const body = await c.req.parseBody();
    const file = body.model;
    if (!(file instanceof File)) return c.text("Falta el modelo.", 400);
    if (file.size > MAX_GLB) return c.text("El modelo pesa demasiado: quita piezas o redúcelo en el laminador.", 413);
    const glb = new Uint8Array(await file.arrayBuffer());
    if (new TextDecoder().decode(glb.subarray(0, 4)) !== "glTF") return c.text("Modelo no válido.", 400);
    const name = (typeof body.name === "string" ? body.name.trim().slice(0, 120) : "") || "Modelo";
    return c.json({ path: `/ar/${createArModel(name, glb)}` }, 201);
  });

  router.delete("/herramientas/ar/:id", canWrite, (c) =>
    deleteArModel(c.req.param("id")) ? c.body(null, 204) : c.text("No existe.", 404));
}
