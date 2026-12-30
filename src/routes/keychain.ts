// Herramienta "Imagen a llavero". Todo el procesamiento ocurre en el navegador
// (src/public/keychain); aquí se sirve la página y se guardan los diseños.
import type { Hono } from "hono";
import { createKeychainDesign, deleteKeychainDesign, getKeychainState, getKeychainThumbnail, listKeychainDesigns, updateKeychainDesign } from "../db/keychain";
import { getFilaments } from "../db/quotes";
import { isHexColor } from "../lib/filament-color";
import { requireRole, type SessionData } from "../lib/session";

type Layout = (title: string, content: string, session?: SessionData) => string;

// La herramienta ocupa lo que queda debajo del menú del panel, que sigue a la mano.
// El z-index 0 encierra sus capas para que los menús desplegables queden encima.
const CSS = `
body { display: flex; flex-direction: column; height: 100vh; height: 100dvh; min-height: 0; overflow: hidden; }
body > main { flex: 1; min-height: 0; position: relative; width: 100%; max-width: none !important; margin: 0 !important; padding: 0 !important; }
.kc { position: absolute; inset: 0; z-index: 0; display: flex; flex-direction: column; background: #f4f5f6; color: #1f2933; font-size: 13px; }
.kc [hidden] { display: none !important; }
.kc button, .kc input, .kc select { font: inherit; color: inherit; }
.kc button { cursor: pointer; }
.kc button:disabled { opacity: .35; cursor: default; }
.kc :focus-visible { outline: 3px solid #00ae42; outline-offset: 1px; }
.kc-top { display: flex; align-items: center; gap: 12px; height: 48px; padding: 0 14px; background: #fff; box-shadow: 0 1px 6px rgba(0,0,0,.08); z-index: 3; }
.kc-top a { font-size: 22px; text-decoration: none; color: inherit; line-height: 1; }
.kc .kc-title { font-size: 15px; font-weight: 600; border: 1px solid transparent; background: none; width: min(320px, 40vw); }
.kc .kc-title:hover, .kc .kc-title:focus { border-color: #d1d5db; }
.kc-status { color: #6b7280; }
.kc-top .kc-go { margin-left: auto; }
.kc-btn { border: 1px solid #d1d5db; border-radius: 6px; padding: 7px 16px; font-weight: 700; background: #fff; }
.kc .kc-go { background: #00ae42; border-color: #00ae42; color: #fff; }
.kc-body { position: relative; flex: 1; min-height: 0; }
.kc-checker { background: repeating-conic-gradient(#e9eaec 0 25%, #fff 0 50%) 0 0 / 12px 12px; }
.kc-screen { position: absolute; inset: 0; overflow: auto; display: flex; padding: 24px; }
.kc-screen > * { margin: auto; }
.kc-card { background: #fff; border-radius: 8px; box-shadow: 0 8px 30px rgba(0,0,0,.12); width: min(920px, 100%); }
.kc-card > h2 { margin: 0; padding: 16px 24px; font-size: 17px; font-weight: 700; border-bottom: 1px solid #e5e7eb; }
.kc-foot { display: flex; justify-content: flex-end; gap: 12px; padding: 14px 24px; border-top: 1px solid #e5e7eb; }
.kc-drop { display: flex; flex-direction: column; align-items: center; gap: 14px; width: min(620px, 100%); border: 2px dashed #d1d5db; border-radius: 8px; padding: 70px 20px; text-align: center; cursor: pointer; background: #fff; }
.kc-drop:focus-within { outline: 3px solid #00ae42; }
.kc-drop strong { font-size: 19px; }
.kc-home { width: min(920px, 100%); }
.kc-home .kc-drop { width: 100%; box-sizing: border-box; }
.kc-designs { display: grid; grid-template-columns: repeat(auto-fill, minmax(160px, 1fr)); gap: 12px; margin: 0; padding: 0; list-style: none; }
.kc-designs li { background: #fff; border-radius: 8px; box-shadow: 0 2px 10px rgba(0,0,0,.08); padding: 8px; display: grid; gap: 4px; min-width: 0; }
.kc .kc-open { display: grid; gap: 4px; border: 0; background: none; padding: 0; text-align: left; min-width: 0; }
.kc-open img { width: 100%; aspect-ratio: 1; object-fit: contain; border-radius: 6px; }
.kc-open strong { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.kc .kc-delete { border: 0; background: none; color: #b91c1c; justify-self: start; padding: 2px 0; }
.kc h1 { font-size: 28px; font-weight: 800; text-align: center; margin: 0 0 24px; }
.kc-pre { display: grid; gap: 28px; padding: 24px; grid-template-columns: minmax(0, 1fr); }
@media (min-width: 820px) { .kc-pre { grid-template-columns: minmax(0, 1.3fr) minmax(0, 1fr); } }
#kc-crop { max-width: 100%; max-height: 56vh; margin: 0 auto; display: block; touch-action: none; cursor: crosshair; }
.kc h3 { font-size: 14px; font-weight: 700; margin: 14px 0 8px; }
.kc h3:first-child { margin-top: 0; }
.kc-ratios { display: flex; flex-wrap: wrap; gap: 4px; }
.kc-ratios label { display: flex; flex-direction: column; align-items: center; gap: 4px; min-width: 48px; padding: 6px; border-radius: 6px; cursor: pointer; }
.kc-ratios input { position: absolute; opacity: 0; }
.kc-ratios i { display: block; background: #dcdde0; border: 1px solid #9ca3af; border-radius: 2px; }
.kc-ratios label:has(:checked) { background: #eef0f2; font-weight: 700; }
.kc-ratios label:has(:focus-visible) { outline: 3px solid #00ae42; }
.kc-row { display: flex; align-items: center; justify-content: space-between; gap: 8px; margin-top: 8px; }
.kc input[type="number"], .kc select, .kc input[type="text"] { border: 1px solid #d1d5db; border-radius: 6px; padding: 4px 8px; background: #fff; }
.kc input[type="number"] { width: 72px; }
.kc input[type="range"] { flex: 1; min-width: 0; accent-color: #00ae42; }
.kc input[type="checkbox"] { width: 15px; height: 15px; accent-color: #00ae42; vertical-align: -3px; }
#kc-preview-canvas { display: block; width: 100%; height: 55vh; object-fit: contain; }
.kc-stage { position: absolute; inset: 0; }
#kc-2d { width: 100%; height: 100%; display: block; touch-action: none; }
.kc-tools { position: absolute; left: 10px; top: 10px; display: flex; flex-direction: column; gap: 8px; z-index: 2; }
.kc-box { background: #fff; border-radius: 8px; box-shadow: 0 2px 10px rgba(0,0,0,.1); }
.kc-bar { display: flex; flex-direction: column; gap: 2px; padding: 5px; width: 44px; }
.kc-tool { position: relative; width: 34px; height: 34px; border: 0; border-radius: 6px; background: none; display: grid; place-items: center; }
.kc-tool:hover { background: #f1f2f4; }
.kc-tool[aria-pressed="true"] { background: #00ae42; color: #fff !important; }
.kc-tool svg { width: 20px; height: 20px; fill: none; stroke: currentColor; stroke-width: 1.8; stroke-linecap: round; stroke-linejoin: round; }
.kc-tool[data-tip]:hover::after, .kc-tool[data-tip]:focus-visible::after { content: attr(data-tip); position: absolute; left: 44px; top: 2px; width: max-content; max-width: 250px; white-space: pre-line; text-align: left; background: #454545; color: #fff; border-radius: 6px; padding: 7px 10px; font-size: 12px; line-height: 1.45; pointer-events: none; z-index: 5; }
.kc-groups { width: 170px; max-height: 200px; overflow: auto; padding: 6px 0; }
.kc-groups strong { display: block; padding: 4px 12px 8px; }
.kc-groups button { display: flex; gap: 8px; align-items: center; width: 100%; border: 0; border-top: 1px solid #eef0f2; background: none; padding: 9px 12px; text-align: left; }
.kc-groups .kc-num { background: #333; color: #fff; border-radius: 50%; }
.kc-tabs { position: absolute; right: 10px; top: 10px; display: flex; gap: 8px; z-index: 2; }
.kc-tabs button { background: #fff; border: 1px solid #d1d5db; border-radius: 8px; padding: 8px 12px; font-weight: 700; color: #6b7280; }
.kc-tabs button[aria-selected="true"] { color: #00ae42; border-color: #00ae42; }
.kc-panel { position: absolute; right: 10px; top: 58px; width: 224px; max-height: calc(100% - 250px); min-height: 160px; overflow: auto; padding: 14px; z-index: 2; }
.kc-slots { display: flex; flex-wrap: wrap; gap: 6px; }
.kc-num { display: inline-grid; place-items: center; min-width: 24px; height: 24px; border-radius: 6px; border: 1px solid rgba(0,0,0,.2); font-size: 12px; font-weight: 700; flex: none; }
button.kc-num { padding: 0 3px; }
button.kc-num[aria-pressed="true"] { outline: 3px solid #00ae42; outline-offset: 1px; }
.kc-match { display: grid; grid-template-columns: 1fr 1fr; gap: 0 10px; margin: 0; padding: 0; list-style: none; }
.kc-match li { display: flex; align-items: center; justify-content: space-between; gap: 4px; padding: 6px 0; border-bottom: 1px solid #eef0f2; }
.kc-dot { width: 22px; height: 22px; border-radius: 50%; border: 1px solid rgba(0,0,0,.2); flex: none; }
.kc .kc-match select { appearance: none; width: 28px; height: 24px; padding: 0; text-align: center; font-size: 12px; font-weight: 700; cursor: pointer; }
.kc-link { border: 0; background: none; color: #00ae42 !important; font-weight: 600; padding: 8px 0 0; }
.kc-pop { border: 1px solid #e5e7eb; border-radius: 8px; padding: 8px; margin-top: 8px; display: grid; gap: 6px; }
.kc-pop input[type="color"] { width: 100%; height: 30px; }
.kc-pop select { width: 100%; }
.kc hr { border: 0; border-top: 1px solid #e5e7eb; margin: 14px 0; }
.kc-mm { display: inline-flex; align-items: center; gap: 4px; color: #6b7280; }
.kc .kc-mm input { color: #1f2933; }
.kc-mini { position: absolute; right: 10px; bottom: 10px; width: 224px; height: 170px; z-index: 2; border-radius: 8px; overflow: hidden; background: #454545; }
.kc-mini.kc-big { inset: 0; width: auto; height: auto; border-radius: 0; z-index: 1; }
#kc-3d { width: 100%; height: 100%; display: block; touch-action: none; }
.kc-mini button { position: absolute; left: 8px; top: 8px; border: 0; border-radius: 6px; background: rgba(255,255,255,.8); width: 28px; height: 28px; }
.kc-mini.kc-big button { left: auto; right: 244px; top: 10px; }
.kc-dims { position: absolute; left: 50%; bottom: 14px; transform: translateX(-50%); display: flex; gap: 8px; align-items: center; background: #333; color: #fff; border-radius: 10px; padding: 6px 12px; z-index: 2; white-space: nowrap; }
.kc .kc-dims input { background: #444; border-color: #555; color: #fff; width: 76px; }
.kc-msg { position: absolute; left: 50%; top: 12px; transform: translateX(-50%); max-width: min(520px, 60%); background: #fffbeb; border: 1px solid #fcd34d; border-radius: 8px; padding: 8px 12px; z-index: 4; }
.kc-error { background: #fef2f2; border-color: #fca5a5; color: #991b1b; }
.kc dialog { border: 0; border-radius: 8px; padding: 0; width: min(560px, 94vw); max-height: 92vh; box-shadow: 0 20px 60px rgba(0,0,0,.35); color: inherit; }
.kc dialog::backdrop { background: rgba(0,0,0,.45); }
.kc dialog h2 { margin: 0; padding: 14px 20px; font-size: 17px; font-weight: 700; border-bottom: 1px solid #e5e7eb; }
.kc-dialog-body { padding: 18px 20px; display: grid; gap: 12px; text-align: center; }
.kc-counts { display: flex; justify-content: center; gap: 4px; background: #e5e7eb; border-radius: 6px; padding: 4px; margin: 0 auto; }
.kc-counts button { border: 0; border-radius: 4px; padding: 8px 16px; font-weight: 700; background: #f3f4f6; }
.kc-counts button[aria-pressed="true"] { background: #fff; color: #00ae42 !important; }
#kc-auto-canvas { width: 100%; height: 260px; object-fit: contain; }
.kc-pairs { display: flex; flex-wrap: wrap; gap: 12px; justify-content: center; }
.kc-pairs span { display: inline-flex; align-items: center; gap: 5px; }
@media (max-width: 720px) { .kc-groups, .kc-mini:not(.kc-big) { display: none; } .kc-panel { max-height: 45%; } }
`;

const icon = (paths: string) => `<svg viewBox="0 0 24 24" aria-hidden="true">${paths}</svg>`;
const ICONS = {
  block: icon('<path d="M6 3l13 8-6 1.5 3.5 6.5-3 1.5-3.5-6.5L6 18z" fill="currentColor"/>'),
  color: icon('<path d="M6 3l13 8-6 1.5 3.5 6.5-3 1.5-3.5-6.5L6 18z"/><circle cx="18" cy="5" r="2.5" fill="currentColor"/>'),
  transform: icon('<path d="M4 9V4h5M15 4h5v5M20 15v5h-5M9 20H4v-5M4 4l5 5M20 4l-5 5M20 20l-5-5M4 20l5-5"/>'),
  undo: icon('<path d="M9 14L4 9l5-5M4 9h10a6 6 0 010 12h-3"/>'),
  redo: icon('<path d="M15 14l5-5-5-5M20 9H10a6 6 0 000 12h3"/>'),
  cube: icon('<path d="M12 3l8 4.5v9L12 21l-8-4.5v-9zM4 7.5l8 4.5 8-4.5M12 12v9"/>'),
  hand: icon('<path d="M8 13V5.5a1.5 1.5 0 013 0V11V4.5a1.5 1.5 0 013 0V11V6a1.5 1.5 0 013 0v8c0 4-2.5 7-6 7-3 0-4-1.5-7-6.5-1-1.8 1.2-3 2.5-1.2z"/>'),
  zoomIn: icon('<circle cx="10" cy="10" r="6"/><path d="M15 15l5 5M7 10h6M10 7v6"/>'),
  zoomOut: icon('<circle cx="10" cy="10" r="6"/><path d="M15 15l5 5M7 10h6"/>'),
};

const tool = (id: string, name: keyof typeof ICONS, label: string, tip: string, pressed?: boolean) =>
  `<button type="button" class="kc-tool" id="${id}" aria-label="${label}" data-tip="${label}&#10;${tip}"${pressed === undefined ? "" : ` aria-pressed="${pressed}"`}>${ICONS[name]}</button>`;

const ratio = (value: string, label: string, w: number, h: number) =>
  `<label><input type="radio" name="kc-ratio" value="${value}" ${value === "libre" ? "checked" : ""}><i style="width:${w}px;height:${h}px"></i>${label}</label>`;

const slider = (key: string, label: string) =>
  `<div class="kc-row"><label for="kc-a-${key}" style="width:104px;flex:none">${label}</label><input type="range" id="kc-a-${key}" data-adjust="${key}" min="-100" max="100" value="0"><input type="number" data-adjust-number="${key}" min="-100" max="100" value="0" aria-label="${label}"></div>`;

const mm = (id: string, label: string, value: number, min: number, max: number, step: number) =>
  `<div class="kc-row"><label for="${id}">${label}</label><span class="kc-mm"><input type="number" id="${id}" value="${value}" min="${min}" max="${max}" step="${step}">mm</span></div>`;

const page = (filamentsJson: string) => `
<style>${CSS}</style>
<div class="kc">
  <header class="kc-top" id="kc-top" hidden>
    <a href="/admin" aria-label="Volver al panel">←</a>
    <input type="text" class="kc-title" id="kc-title" aria-label="Nombre del diseño" maxlength="120" value="llavero">
    <span class="kc-status" id="kc-status" role="status"></span>
    <button type="button" class="kc-btn kc-go" id="kc-download" hidden>Descargar</button>
  </header>
  <div class="kc-body">
    <p id="kc-error" role="alert" class="kc-msg kc-error" hidden></p>

    <section id="kc-upload" class="kc-screen">
      <div class="kc-home">
        <h1>Haz tu llavero subiendo una imagen</h1>
        <label class="kc-drop" id="kc-drop">
          <strong>Arrastra una imagen o haz clic para subirla</strong>
          <span class="kc-status">PNG, JPG o WebP de hasta 20 MB. La imagen original no se sube; el diseño se guarda solo en el panel.</span>
          <span class="kc-btn kc-go">Buscar archivo</span>
          <input type="file" id="kc-file" accept="image/png,image/jpeg,image/webp" class="sr-only">
        </label>
        <h3 id="kc-designs-title" style="margin-top:28px" hidden></h3>
        <ul class="kc-designs" id="kc-designs"></ul>
      </div>
    </section>

    <section id="kc-prepare" class="kc-screen" hidden>
      <div class="kc-card">
        <h2>Preparar imagen</h2>
        <div class="kc-pre">
          <div>
            <div class="kc-checker"><canvas id="kc-crop" aria-label="Arrastra para marcar el recorte"></canvas></div>
            <p class="kc-status">Arrastra sobre la imagen para marcar el recorte.</p>
          </div>
          <div>
            <h3>Proporción de recorte</h3>
            <div class="kc-ratios">
              ${ratio("libre", "Libre", 26, 26)}${ratio("1", "1:1", 26, 26)}${ratio("1.3333", "4:3", 28, 21)}${ratio("1.5", "3:2", 28, 19)}${ratio("1.7778", "16:9", 28, 16)}
            </div>
            <div class="kc-row"><label><input type="checkbox" id="kc-circle"> Recorte circular</label><button type="button" class="kc-link" id="kc-crop-reset">Centrar</button></div>
            <div class="kc-row"><label for="kc-keep-bg">Conservar fondo</label><input type="checkbox" id="kc-keep-bg" checked></div>
            <div class="kc-row"><label for="kc-tolerance">Tolerancia al quitar fondo</label><input type="number" id="kc-tolerance" value="40" min="1" max="200"></div>
            ${mm("kc-image-pre", "Grosor de imagen", 1, 0.2, 5, 0.2)}
            <div class="kc-row"><label for="kc-speck">Limpiar motas (mm²)</label><input type="number" id="kc-speck" value="0.3" min="0" max="50" step="0.5"></div>
            <h3>Ajustes de imagen</h3>
            ${slider("exposure", "Exposición")}${slider("contrast", "Contraste")}${slider("saturation", "Saturación")}${slider("brightness", "Brillo")}
            ${slider("warmth", "Balance de blancos")}${slider("highlights", "Luces")}${slider("shadows", "Sombras")}
            <button type="button" class="kc-link" id="kc-adjust-reset">Restablecer ajustes</button>
          </div>
        </div>
        <div class="kc-foot">
          <button type="button" class="kc-btn" id="kc-cancel">Cancelar</button>
          <button type="button" class="kc-btn kc-go" id="kc-confirm">Confirmar</button>
        </div>
      </div>
    </section>

    <section id="kc-preview" class="kc-screen" hidden>
      <div class="kc-card">
        <h2>Vista previa de la conversión</h2>
        <div class="kc-checker"><canvas id="kc-preview-canvas" aria-label="Imagen convertida a vectores"></canvas></div>
        <div class="kc-foot">
          <button type="button" class="kc-btn" id="kc-retry">Reintentar</button>
          <button type="button" class="kc-btn kc-go" id="kc-accept">Confirmar</button>
        </div>
      </div>
    </section>

    <section id="kc-edit" hidden>
      <div class="kc-stage kc-checker"><canvas id="kc-2d" aria-label="Editor del llavero"></canvas></div>
      <div class="kc-tools">
        <div class="kc-box kc-bar" role="toolbar" aria-label="Edición">
          ${tool("kc-t-block", "block", "Seleccionar bloque (S)", "Uno o varios bloques con Ctrl", true)}
          ${tool("kc-t-color", "color", "Seleccionar mismo color (C)", "Todos los bloques del color con un clic", false)}
          ${tool("kc-t-transform", "transform", "Seleccionar imagen y accesorio (A)", "Escalar, girar o mover el accesorio", false)}
          ${tool("kc-undo", "undo", "Deshacer (Ctrl+Z)", "")}
          ${tool("kc-redo", "redo", "Rehacer (Ctrl+Y)", "")}
        </div>
        <div class="kc-box kc-bar" role="toolbar" aria-label="Vista">
          ${tool("kc-fit", "cube", "Centrar vista", "")}
          ${tool("kc-t-hand", "hand", "Mover lienzo (H)", "", false)}
          ${tool("kc-zoom-in", "zoomIn", "Acercar", "")}
          ${tool("kc-zoom-out", "zoomOut", "Alejar", "")}
        </div>
        <div class="kc-box kc-groups">
          <strong>Grupos</strong>
          <div id="kc-groups"></div>
          <button type="button" id="kc-group-add">+ Crear grupo</button>
        </div>
      </div>
      <p id="kc-warning" role="status" class="kc-msg" hidden></p>
      <div class="kc-tabs" role="tablist">
        <button type="button" role="tab" id="kc-tab-color" aria-selected="true" aria-controls="kc-panel-color">Color</button>
        <button type="button" role="tab" id="kc-tab-plate" aria-selected="false" aria-controls="kc-panel-plate">Placa y grosor</button>
      </div>
      <div class="kc-box kc-panel" id="kc-panel-color" role="tabpanel">
        <h3>Color de filamento</h3>
        <div class="kc-slots" id="kc-slots"></div>
        <div class="kc-pop" id="kc-pop" hidden>
          <label for="kc-pop-color">Color del filamento <b id="kc-pop-number"></b></label>
          <input type="color" id="kc-pop-color">
          <select id="kc-pop-inventory" aria-label="Usar un filamento del inventario"></select>
        </div>
        <h3>Correspondencia de color</h3>
        <ul class="kc-match" id="kc-match"></ul>
        <div class="kc-row"><button type="button" class="kc-link" id="kc-auto-open">Auto Matching</button><button type="button" class="kc-link" id="kc-match-reset">Restablecer</button></div>
      </div>
      <div class="kc-box kc-panel" id="kc-panel-plate" role="tabpanel" hidden>
        <h3>Impresora</h3>
        <div class="kc-row"><label for="kc-nozzle">Boquilla</label><select id="kc-nozzle"><option value="0.2">0.2 mm</option><option value="0.4" selected>0.4 mm</option><option value="0.6">0.6 mm</option><option value="0.8">0.8 mm</option></select></div>
        <div class="kc-row"><label><input type="checkbox" id="kc-fit-nozzle" checked> Adaptar los detalles</label></div>
        <p class="kc-status" id="kc-nozzle-note"></p>
        <hr>
        <h3>Placa</h3>
        ${mm("kc-plate", "Grosor", 1, 0.4, 6, 0.2)}
        <div class="kc-row"><label for="kc-plate-color">Color</label><select id="kc-plate-color"></select></div>
        <hr>
        <label><input type="checkbox" id="kc-facedown"> Modo boca abajo</label>
        <p class="kc-status">La cara de la imagen se imprime contra la cama.</p>
        <div class="kc-row"><label><input type="checkbox" id="kc-hook"> Accesorio</label></div>
        <div id="kc-attachment-options" hidden>
          <div class="kc-row"><label for="kc-attachment">Tipo</label><select id="kc-attachment"><option value="hook">Argolla</option><option value="bookmark">Marcapáginas</option><option value="hole">Agujero</option></select></div>
          <div class="kc-row"><label for="kc-hook-angle">Posición</label><input type="range" id="kc-hook-angle" min="0" max="359" value="90"></div>
          <div id="kc-bookmark-options" hidden>${mm("kc-bookmark-length", "Largo", 60, 20, 150, 5)}</div>
        </div>
        <div class="kc-row"><label><input type="checkbox" id="kc-stroke"> Borde</label></div>
        <div id="kc-stroke-options" hidden>
          ${mm("kc-stroke-width", "Ancho", 2, 0.4, 10, 0.2)}
          ${mm("kc-stroke-thickness", "Grosor", 1, 0.2, 5, 0.2)}
          <div class="kc-row"><label for="kc-stroke-color">Color</label><select id="kc-stroke-color"></select></div>
        </div>
        <hr>
        ${mm("kc-image", "Grosor de imagen", 1, 0.2, 5, 0.2)}
      </div>
      <div class="kc-mini" id="kc-mini">
        <canvas id="kc-3d" aria-label="Vista 3D del llavero"></canvas>
        <button type="button" id="kc-expand" aria-label="Ampliar la vista 3D" aria-pressed="false">⛶</button>
      </div>
      <div class="kc-dims" id="kc-dims" hidden>
        <label>An <input type="number" id="kc-width" min="10" max="200" step="0.5"></label>
        <label>Al <input type="number" id="kc-height" min="10" max="200" step="0.5"></label>
        <label>Giro° <input type="number" id="kc-angle" value="0" min="-180" max="180" step="1"></label>
      </div>
    </section>
  </div>

  <dialog id="kc-auto" aria-labelledby="kc-auto-title">
    <h2 id="kc-auto-title">Auto Matching</h2>
    <div class="kc-dialog-body">
      <div class="kc-counts">${[4, 8, 12, 16].map((n) => `<button type="button" data-count="${n}" aria-pressed="${n === 4}">${n} colores</button>`).join("")}</div>
      <p>Los colores se juntan en la cantidad elegida. Después puedes cambiarlos a mano.</p>
      <label><input type="checkbox" id="kc-inventory"> Usar los colores de mis filamentos</label>
      <div class="kc-checker"><canvas id="kc-auto-canvas" aria-label="Resultado"></canvas></div>
      <div class="kc-pairs" id="kc-pairs"></div>
    </div>
    <div class="kc-foot">
      <button type="button" class="kc-btn" id="kc-auto-cancel">Cancelar</button>
      <button type="button" class="kc-btn kc-go" id="kc-auto-ok">Confirmar</button>
    </div>
  </dialog>

  <dialog id="kc-save" aria-labelledby="kc-save-title">
    <h2 id="kc-save-title">Descarga tu llavero</h2>
    <div class="kc-dialog-body">
      <p id="kc-info"></p>
      <button type="button" class="kc-btn kc-go" id="kc-3mf">Descargar 3MF</button>
      <button type="button" class="kc-btn" id="kc-stl">Descargar STL</button>
      <p class="kc-status">El 3MF lleva un filamento por color y sale configurado para una A1 con la boquilla elegida.</p>
      <p id="kc-limit" class="kc-status"></p>
    </div>
    <div class="kc-foot"><button type="button" class="kc-btn" id="kc-save-close">Cerrar</button></div>
  </dialog>
</div>
<script type="application/json" id="kc-filaments">${filamentsJson}</script>
<script type="module" src="/public/keychain/app.js"></script>`;

const DESIGNS = "/herramientas/llavero/disenos";
const MAX_STATE = 20 * 1024 * 1024;
const MAX_THUMBNAIL = 1024 * 1024;

// Lee un archivo del formulario y comprueba que empiece con la firma esperada.
async function blob(value: unknown, magic: number[], max: number): Promise<Uint8Array | null> {
  if (!(value instanceof File) || value.size > max) return null;
  const bytes = new Uint8Array(await value.arrayBuffer());
  return magic.every((byte, i) => bytes[i] === byte) ? bytes : null;
}

// Devuelve sólo los campos enviados; null si alguno no es válido.
async function designForm(body: Record<string, unknown>) {
  const data: { name?: string; thumbnail?: Uint8Array; state?: Uint8Array } = {};
  if (typeof body.name === "string") data.name = body.name.trim().slice(0, 120) || "llavero";
  if (body.thumbnail !== undefined) {
    const thumbnail = await blob(body.thumbnail, [0x89, 0x50, 0x4e, 0x47], MAX_THUMBNAIL);
    if (!thumbnail) return null;
    data.thumbnail = thumbnail;
  }
  if (body.state !== undefined) {
    const state = await blob(body.state, [0x1f, 0x8b], MAX_STATE);
    if (!state) return null;
    data.state = state;
  }
  return data;
}

function registerDesigns(router: Hono<any>) {
  const canWrite = requireRole(["superusuario", "admin", "editor"]);
  const idOf = (value: string) => (/^\d+$/.test(value) ? Number(value) : 0);

  router.get(DESIGNS, (c) => c.json(listKeychainDesigns()));

  router.get(`${DESIGNS}/:id/miniatura`, (c) => {
    const thumbnail = getKeychainThumbnail(idOf(c.req.param("id")));
    if (!thumbnail) return c.text("No existe.", 404);
    return new Response(new Uint8Array(thumbnail), { headers: { "content-type": "image/png", "cache-control": "private, max-age=86400" } });
  });

  router.get(`${DESIGNS}/:id/estado`, (c) => {
    const design = getKeychainState(idOf(c.req.param("id")));
    if (!design) return c.text("No existe.", 404);
    return new Response(new Uint8Array(design.state), {
      headers: { "content-type": "application/octet-stream", "cache-control": "no-store", "x-design-name": encodeURIComponent(design.name) },
    });
  });

  router.post(DESIGNS, canWrite, async (c) => {
    const data = await designForm(await c.req.parseBody());
    if (!data?.thumbnail || !data.state) return c.text("Diseño no válido.", 400);
    return c.json({ id: createKeychainDesign(data.name ?? "llavero", data.thumbnail, data.state) }, 201);
  });

  router.post(`${DESIGNS}/:id`, canWrite, async (c) => {
    const data = await designForm(await c.req.parseBody());
    if (!data) return c.text("Diseño no válido.", 400);
    const id = idOf(c.req.param("id"));
    return updateKeychainDesign(id, data) ? c.json({ id }) : c.text("No existe.", 404);
  });

  router.delete(`${DESIGNS}/:id`, canWrite, (c) =>
    deleteKeychainDesign(idOf(c.req.param("id"))) ? c.body(null, 204) : c.text("No existe.", 404));
}

export function registerKeychain(router: Hono<any>, layout: Layout) {
  registerDesigns(router);
  router.get("/herramientas/llavero", (c) => {
    const filaments = getFilaments()
      .filter((f) => f.color_hex && isHexColor(f.color_hex))
      .map((f) => ({ name: f.color, color_hex: f.color_hex!.toLowerCase(), stock_grams: f.stock_grams }));
    return c.html(layout("Imagen a llavero", page(JSON.stringify(filaments).replace(/</g, "\\u003c")), c.get("session") as SessionData | undefined));
  });
}
