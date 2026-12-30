// Herramienta "Mapas 3D". La geometría se arma en el navegador (src/public/maps); aquí
// se sirve la página y se consultan OpenStreetMap y el buscador de lugares.
import type { Hono } from "hono";
import { getFilaments } from "../db/quotes";
import { isHexColor } from "../lib/filament-color";
import type { SessionData } from "../lib/session";

type Layout = (title: string, content: string, session?: SessionData) => string;

const USER_AGENT = "map3d-tool/1.0";
const OVERPASS = ["https://overpass-api.de/api/interpreter", "https://overpass.kumi.systems/api/interpreter"];
// Lado máximo de la consulta en km: 5 km de área, con margen por el giro.
const MAX_KM = 7.5;
const cache = new Map<string, string>();

export function parseBounds(query: Record<string, string>) {
  const [s, w, n, e] = ["s", "w", "n", "e"].map((k) => (query[k]?.trim() ? Number(query[k]) : NaN)) as [number, number, number, number];
  if (![s, w, n, e].every(Number.isFinite) || s < -85 || n > 85 || w < -180 || e > 180 || s >= n || w >= e) return null;
  const height = (n - s) * 110.54, width = (e - w) * 111.32 * Math.cos((((s + n) / 2) * Math.PI) / 180);
  return height > MAX_KM || width > MAX_KM ? null : ([s, w, n, e] as const);
}

export function overpassQuery(bounds: readonly [number, number, number, number]) {
  const filters = [
    'way["building"]', 'relation["building"]', 'way["building:part"]', 'way["highway"]',
    'way["natural"~"^(water|wood|scrub|grassland|coastline|beach)$"]', 'relation["natural"~"^(water|wood)$"]',
    'way["waterway"]', 'relation["waterway"="riverbank"]',
    'way["leisure"~"^(park|garden|pitch|golf_course)$"]', 'relation["leisure"~"^(park|garden)$"]',
    'way["landuse"~"^(grass|forest|meadow|recreation_ground|village_green|cemetery|reservoir|basin)$"]',
    'relation["landuse"~"^(grass|forest|reservoir|basin)$"]', 'node["natural"="tree"]',
  ];
  const box = `(${bounds.join(",")})`;
  return `[out:json][timeout:90][maxsize:268435456];(${filters.map((f) => `${f}${box};`).join("")});out body geom qt;`;
}

async function overpass(query: string): Promise<string | null> {
  for (const url of OVERPASS) {
    try {
      const response = await fetch(url, {
        method: "POST",
        headers: { "user-agent": USER_AGENT },
        body: new URLSearchParams({ data: query }),
        signal: AbortSignal.timeout(100_000),
      });
      const text = response.ok ? await response.text() : "";
      // Cuando se agota el tiempo responde 200 con un aviso y datos incompletos.
      if (text && !text.includes('"remark": "runtime error')) return text;
    } catch {
      // Se intenta con el siguiente servidor.
    }
  }
  return null;
}

const CSS = `
body { display: flex; flex-direction: column; height: 100vh; height: 100dvh; min-height: 0; overflow: hidden; }
body > main { flex: 1; min-height: 0; position: relative; width: 100%; max-width: none !important; margin: 0 !important; padding: 0 !important; }
.m3 { --bg: #f4f6f5; --card: #fff; --ink: #1f2933; --mute: #6b7280; --line: #e3e6e8; --accent: #178f58; --soft: #e8f5ee;
  position: absolute; inset: 0; z-index: 0; display: flex; flex-direction: column; background: var(--bg); color: var(--ink); font-size: 13px; user-select: none; -webkit-user-select: none; }
.m3 input { user-select: text; -webkit-user-select: text; }
.m3 .m3-btn[aria-pressed="true"] { border-color: var(--accent); color: var(--accent); background: var(--soft); }
.m3.is-dark { --bg: #15181a; --card: #212528; --ink: #eceff1; --mute: #9aa3ab; --line: #353b40; --soft: #1d3a2c; }
.m3 [hidden] { display: none !important; }
.m3 button, .m3 input, .m3 select { font: inherit; color: inherit; }
.m3 button, .m3 summary { cursor: pointer; }
.m3 :focus-visible { outline: 3px solid var(--accent); outline-offset: 1px; }
.m3 input[type="text"], .m3 input[type="number"], .m3 input[type="search"], .m3 select { background: var(--card); border: 1px solid var(--line); border-radius: 10px; padding: 8px 10px; width: 100%; }
.m3-top { display: flex; align-items: center; gap: 14px; padding: 10px 14px; background: var(--card); border-bottom: 1px solid var(--line); flex-wrap: wrap; }
.m3-top h1 { margin: 0; font-size: 15px; font-weight: 700; line-height: 1.2; }
.m3-top h1 small { display: block; color: var(--accent); font-size: 10px; letter-spacing: .08em; }
.m3-steps { display: flex; gap: 16px; margin: 0 auto; padding: 0; list-style: none; color: var(--mute); }
.m3-steps b { display: inline-grid; place-items: center; width: 20px; height: 20px; border-radius: 50%; background: var(--line); margin-right: 6px; font-size: 11px; }
.m3-steps [data-current] { color: var(--ink); font-weight: 600; }
.m3-steps [data-current] b { background: var(--accent); color: #fff; }
.m3-btn { display: inline-block; text-align: center; background: var(--card); border: 1px solid var(--line); border-radius: 999px; padding: 8px 14px; cursor: pointer; }
.m3 .m3-primary { background: var(--accent); border: 0; color: #fff; border-radius: 999px; padding: 10px 20px; font-weight: 700; }
.m3 .m3-danger { color: #c0392b; }
.m3[data-step="1"] .m3-final, .m3[data-step="2"] .m3-final { display: none; }
.m3-body { position: relative; flex: 1; min-height: 0; }
.m3-msg { position: absolute; left: 50%; top: 12px; transform: translateX(-50%); z-index: 9; max-width: min(520px, 90%); background: #fef2f2; border: 1px solid #fca5a5; color: #991b1b; border-radius: 10px; padding: 8px 14px; margin: 0; }
#m3-map { position: absolute; inset: 0; }
.m3[data-step="2"] #m3-map { right: 360px; }
.m3[data-step="3"] #m3-map, .m3[data-step="3"] .m3-pick { display: none; }
.m3[data-step="2"] .m3-pick, .m3:not([data-step="2"]) .m3-custom, .m3:not([data-step="3"]) .m3-preview { display: none; }
.m3-sel { position: absolute; inset: 0; width: 100%; height: 100%; overflow: hidden; pointer-events: none; z-index: 2; }
.m3-sel .m3-dim { fill: rgba(20,28,30,.38); }
.m3-sel .m3-fill { fill: rgba(30,170,130,.14); stroke: #fff; stroke-width: 2; pointer-events: all; cursor: move; }
.m3-sel .m3-box { fill: none; stroke: #fff; stroke-width: 1; stroke-dasharray: 5 4; }
.m3-sel .m3-stem { stroke: #fff; stroke-dasharray: 4 3; stroke-width: 1.5; }
.m3-sel .m3-corner { fill: #fff; stroke: #1e9e68; stroke-width: 3; pointer-events: all; cursor: nwse-resize; }
.m3-sel .m3-knob { fill: #1e9e68; stroke: #fff; stroke-width: 2; pointer-events: all; cursor: grab; }
.m3-sel .m3-move { pointer-events: all; cursor: move; }
.m3-sel .m3-move circle { fill: #1e9e68; stroke: #fff; stroke-width: 2; }
.m3-sel .m3-move path { fill: none; stroke: #fff; stroke-width: 1.6; }
.m3-sel .m3-sketch { fill: rgba(30,170,130,.2); stroke: #fff; stroke-width: 2; }
.m3-sel.is-sketching > :not(.m3-sketch), .m3-sel.is-locked .m3-corner, .m3-sel.is-locked .m3-knob, .m3-sel.is-locked .m3-move, .m3-sel.is-locked .m3-stem { display: none; }
.m3-sel.is-locked .m3-fill { pointer-events: none; }
.m3-width { position: absolute; transform: translateX(-50%); background: #fff; color: #1f2933; border-radius: 999px; padding: 4px 12px; font-family: ui-monospace, monospace; font-size: 12px; white-space: nowrap; z-index: 3; pointer-events: none; }
.m3-find { position: absolute; left: 14px; top: 12px; z-index: 4; display: grid; gap: 8px; width: min(500px, calc(100% - 70px)); }
.m3-find > div:first-child { display: flex; gap: 8px; }
.m3-find form { flex: 1; min-width: 0; }
.m3-find .m3-btn { border-radius: 12px; }
.m3-find ul { list-style: none; margin: 0; padding: 4px; background: var(--card); border-radius: 12px; max-height: 260px; overflow: auto; }
.m3-find li { padding: 4px; }
.m3-find li button { border: 0; background: none; text-align: left; width: 100%; padding: 4px 6px; }
.m3-try { display: flex; flex-wrap: wrap; gap: 2px; align-items: center; background: var(--card); border-radius: 12px; padding: 6px 10px; }
.m3-try button { border: 0; background: none; white-space: nowrap; padding: 4px 8px; }
.m3-dock { position: absolute; left: 50%; bottom: 14px; transform: translateX(-50%); z-index: 4; width: min(760px, calc(100% - 20px)); background: var(--card); border-radius: 18px; padding: 14px 16px; box-shadow: 0 10px 30px rgba(0,0,0,.22); display: grid; gap: 12px; }
.m3-shapes { display: flex; gap: 2px; flex-wrap: wrap; align-items: center; }
.m3-shapes button, .m3-chips button { border: 1px solid transparent; background: none; border-radius: 999px; padding: 6px 12px; color: var(--mute); }
.m3-shapes button[aria-pressed="true"], .m3-chips button[aria-pressed="true"] { border-color: var(--accent); background: var(--soft); color: var(--accent); font-weight: 600; }
.m3-shapes .m3-btn { margin-left: auto; border-color: var(--line); }
.m3-two { display: grid; grid-template-columns: repeat(auto-fit, minmax(240px, 1fr)); gap: 12px; }
.m3-slider { display: grid; grid-template-columns: 116px 1fr 46px; align-items: center; gap: 8px; border: 1px solid var(--line); border-radius: 10px; padding: 6px 10px; margin: 6px 0; }
.m3-slider input { width: 100%; min-width: 0; accent-color: var(--accent); }
.m3-slider output { text-align: right; font-weight: 700; font-family: ui-monospace, monospace; }
.m3-dock .m3-slider { margin: 0; grid-template-columns: 90px 1fr 46px; }
.m3-foot { display: flex; gap: 12px; align-items: center; justify-content: space-between; border-top: 1px solid var(--line); padding-top: 10px; color: var(--mute); }
.m3-custom { position: absolute; top: 0; bottom: 0; right: 0; width: 360px; background: var(--card); border-left: 1px solid var(--line); display: flex; flex-direction: column; z-index: 4; }
.m3-custom header, .m3-panel header { padding: 14px 16px; border-bottom: 1px solid var(--line); }
.m3 h2 { margin: 0; font-size: 17px; font-weight: 700; }
.m3 h3 { margin: 0 0 6px; font-size: 13px; font-weight: 700; }
.m3 h3 small, .m3 h4 small { font-weight: 400; color: var(--mute); margin-left: auto; float: right; }
.m3 header p, .m3 .m3-scroll p { color: var(--mute); margin: 6px 0; }
.m3-scroll { flex: 1; min-height: 0; overflow: auto; padding: 12px 16px; }
.m3-custom footer { padding: 12px 16px; border-top: 1px solid var(--line); }
.m3-custom footer button { width: 100%; }
.m3-layer, .m3-block { border: 1px solid var(--line); border-radius: 12px; margin-bottom: 10px; }
.m3-block { padding: 12px; margin-top: 10px; }
.m3-layer > button { display: flex; gap: 12px; align-items: center; width: 100%; border: 0; background: none; padding: 12px; text-align: left; }
.m3-layer i { width: 28px; height: 28px; border-radius: 8px; border: 1px solid rgba(128,128,128,.4); flex: none; }
.m3-layer span { display: grid; flex: 1; }
.m3 small { color: var(--mute); font-size: 11px; }
.m3-layer em { color: var(--mute); font-style: normal; font-size: 12px; }
.m3-palette { border-top: 1px solid var(--line); padding: 4px 12px 12px; }
.m3 .m3-cap { text-transform: uppercase; font-size: 10px; letter-spacing: .08em; font-weight: 700; color: var(--mute); margin: 12px 0 6px; }
.m3-swatches { display: flex; flex-wrap: wrap; gap: 6px; }
.m3-swatch { width: 26px; height: 26px; border-radius: 7px; border: 1px solid rgba(128,128,128,.45); padding: 0; }
.m3-swatch[aria-pressed="true"] { outline: 3px solid var(--accent); outline-offset: 1px; }
.m3-grid2, .m3-grid3, .m3-grid5 { display: grid; gap: 6px; margin: 8px 0; grid-template-columns: repeat(2, minmax(0, 1fr)); }
.m3-grid3 { grid-template-columns: repeat(3, minmax(0, 1fr)); }
.m3-grid5 { grid-template-columns: repeat(3, minmax(0, 1fr)); }
.m3-card { display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 4px; background: none; border: 1px solid var(--line); border-radius: 10px; padding: 9px 6px; text-align: center; min-width: 0; }
.m3-card strong { font-size: 12px; font-weight: 600; }
.m3-card[aria-pressed="true"] { border-color: var(--accent); background: var(--soft); }
.m3-look { flex-direction: row; justify-content: flex-start; text-align: left; gap: 8px; }
.m3-look i { width: 30px; height: 30px; border-radius: 4px; border: 1px solid rgba(128,128,128,.4); box-shadow: inset 0 0 0 9px transparent; flex: none; }
.m3-look span { display: grid; min-width: 0; }
.m3-tree { display: block; height: 44px; width: 30px; background: #3f8e43; }
.m3-tree.classic { border-radius: 50% / 55% 55% 35% 35%; width: 24px; }
.m3-tree.leafy { clip-path: polygon(50% 0, 85% 8%, 100% 34%, 78% 55%, 58% 52%, 60% 100%, 40% 100%, 42% 52%, 22% 55%, 0 34%, 15% 8%); }
.m3-tree.grand { clip-path: polygon(30% 0, 70% 4%, 100% 30%, 92% 66%, 62% 76%, 60% 100%, 40% 100%, 38% 76%, 8% 66%, 0 30%); }
.m3-preview { position: absolute; inset: 0; }
#m3-view { position: absolute; inset: 0; overflow: hidden; }
#m3-view canvas { display: block; }
.m3-rail { position: absolute; left: 12px; top: 12px; z-index: 3; display: flex; flex-direction: column; gap: 4px; background: var(--card); border-radius: 14px; padding: 6px; box-shadow: 0 6px 20px rgba(0,0,0,.14); }
.m3-rail button { width: 66px; border: 1px solid transparent; background: none; border-radius: 10px; padding: 8px 2px; font-size: 10px; line-height: 1.25; }
.m3-rail button[aria-pressed="true"] { border-color: var(--accent); background: var(--soft); color: var(--accent); font-weight: 700; }
.m3-panel { position: absolute; left: 100px; top: 12px; bottom: 12px; width: 316px; z-index: 3; display: flex; flex-direction: column; background: var(--card); border-radius: 16px; box-shadow: 0 6px 20px rgba(0,0,0,.14); }
.m3 h4 { display: flex; align-items: center; gap: 8px; margin: 14px 0 6px; font-size: 13px; font-weight: 700; }
.m3 h4 b { display: inline-grid; place-items: center; width: 20px; height: 20px; border-radius: 50%; background: var(--soft); color: var(--accent); font-size: 11px; }
.m3-row { display: flex; align-items: center; justify-content: space-between; gap: 8px; margin: 8px 0; }
.m3-row > span { display: grid; }
.m3-switch { width: 40px; height: 22px; border-radius: 999px; border: 0; background: var(--line); padding: 2px; flex: none; }
.m3-switch i { display: block; width: 18px; height: 18px; border-radius: 50%; background: #fff; transition: transform .15s; }
.m3-switch[aria-checked="true"] { background: var(--accent); }
.m3-switch[aria-checked="true"] i { transform: translateX(18px); }
.m3-eye { border: 1px solid var(--line); background: none; border-radius: 999px; padding: 3px 10px; color: var(--mute); }
.m3-eye[aria-pressed="true"] { color: var(--accent); border-color: var(--accent); }
.m3-chips { display: flex; flex-wrap: wrap; gap: 4px; margin: 8px 0; }
.m3-chips button { border-color: var(--line); }
.m3-num { display: grid; gap: 2px; font-size: 11px; color: var(--mute); }
.m3 .m3-fit { border: 1px solid var(--accent); background: var(--soft); border-radius: 10px; padding: 8px 10px; color: var(--ink); display: grid; }
.m3 .m3-fit.is-bad { border-color: #d97706; background: rgba(217,119,6,.14); }
.m3-file { display: block; margin: 8px 0; }
.m3 summary { font-weight: 700; margin: 12px 0 6px; }
.m3-status { position: absolute; right: 14px; bottom: 12px; z-index: 3; color: var(--mute); }
.m3-busy { position: absolute; inset: 0; z-index: 8; display: grid; place-items: center; background: rgba(20,25,28,.35); backdrop-filter: blur(3px); }
.m3-busy > div { background: var(--card); border-radius: 16px; padding: 24px 32px; text-align: center; min-width: 260px; }
.m3-spin { width: 40px; height: 40px; margin: 0 auto 14px; border-radius: 50%; border: 3px solid var(--line); border-top-color: var(--accent); animation: m3-spin 1s linear infinite; }
@keyframes m3-spin { to { transform: rotate(360deg); } }
@media (prefers-reduced-motion: reduce) { .m3-spin { animation-duration: 3s; } .m3-switch i { transition: none; } }
.m3 dialog { border: 0; border-radius: 14px; padding: 20px; width: min(420px, 92vw); background: var(--card); color: var(--ink); }
.m3 dialog::backdrop { background: rgba(0,0,0,.45); }
.m3 dialog label { display: grid; gap: 4px; margin: 12px 0; }
.m3 dialog footer { display: flex; justify-content: flex-end; gap: 8px; }
@media (max-width: 760px) {
  .m3-steps { display: none; }
  .m3[data-step="2"] #m3-map { display: none; }
  .m3-custom { width: 100%; }
  .m3-rail { flex-direction: row; overflow-x: auto; right: 8px; left: 8px; top: 8px; }
  .m3-panel { left: 8px; right: 8px; width: auto; top: 55%; bottom: 8px; }
  .m3-dock { max-height: 55%; overflow: auto; }
  .m3-foot > p:first-child { display: none; }
}
`;

const SHAPES = [["square", "Cuadrado"], ["round", "Círculo"], ["triangle", "Triángulo"], ["hexagon", "Hexágono"], ["heart", "Corazón"], ["star", "Estrella"], ["custom", "Personalizada"]];
const PLACES = [
  ["San Luis Potosí", "22.1517,-100.9764"], ["CDMX", "19.4327,-99.1332"], ["Guadalajara", "20.6767,-103.3475"], ["Monterrey", "25.6692,-100.3099"],
  ["París", "48.8584,2.2945"], ["Nueva York", "40.7549,-73.984"], ["Londres", "51.501,-0.1247"], ["Tokio", "35.6595,139.7005"], ["Ámsterdam", "52.3731,4.8922"],
];
const PANELS = [["city", "Ciudad"], ["edit", "Editar edificios"], ["shapes", "Figuras y SVG"], ["color", "Color"], ["size", "Tamaño"], ["frame", "Marco"], ["puzzle", "Rompe­cabezas"]];

const page = (filamentsJson: string) => `
<link rel="stylesheet" href="/vendor/maplibre-gl/dist/maplibre-gl.css">
<style>${CSS}</style>
<script type="importmap">{"imports":{"three":"/vendor/three/build/three.module.js","three/addons/":"/vendor/three/examples/jsm/"}}</script>
<div class="m3" data-step="1">
  <header class="m3-top">
    <button type="button" class="m3-btn" id="m3-back">← Atrás</button>
    <h1><small>GENERADOR DE MAPAS 3D</small><span id="m3-name">San Luis Potosí</span></h1>
    <ol class="m3-steps"><li data-step="1" data-current><b>1</b>Elegir zona</li><li data-step="2"><b>2</b>Personalizar</li><li data-step="3"><b>3</b>Ver y exportar</li></ol>
    <button type="button" class="m3-btn m3-final" id="m3-theme" aria-label="Cambiar entre claro y oscuro">☀</button>
    <button type="button" class="m3-btn m3-final" id="m3-frame-toggle" aria-pressed="false">Marco</button>
    <button type="button" class="m3-primary m3-final" id="m3-3mf">Descargar 3MF</button>
    <button type="button" class="m3-btn m3-final" id="m3-stl">STL</button>
  </header>
  <div class="m3-body">
    <p id="m3-error" role="alert" class="m3-msg" hidden></p>
    <div id="m3-map"></div>

    <div class="m3-pick">
      <div class="m3-find">
        <div>
          <form id="m3-search" role="search"><input type="search" id="m3-query" placeholder="Busca una ciudad, lugar o dirección y presiona Enter" aria-label="Buscar lugar" maxlength="200"></form>
          <button type="button" class="m3-btn" id="m3-satellite">Satélite</button>
          <button type="button" class="m3-btn" id="m3-locate" aria-label="Usar mi ubicación">◎</button>
        </div>
        <ul id="m3-results" hidden></ul>
        <div class="m3-try">${PLACES.map(([name, at]) => `<button type="button" data-place="${at}">${name}</button>`).join("")}</div>
      </div>
      <div class="m3-dock">
        <div class="m3-shapes">
          ${SHAPES.map(([key, label]) => `<button type="button" data-area-shape="${key}" aria-pressed="${key === "square"}">${label}</button>`).join("")}
          <button type="button" class="m3-btn" id="m3-recentre">Centrar</button>
        </div>
        <div class="m3-row" id="m3-sketch" hidden>
          <span>Haz clic en el mapa para marcar cada esquina (mínimo 3).</span>
          <button type="button" class="m3-btn" id="m3-sketch-cancel">Cancelar</button>
          <button type="button" class="m3-primary" id="m3-sketch-done">Cerrar forma</button>
        </div>
        <div class="m3-two">
          <label class="m3-slider"><span>Tamaño (m)</span><input type="range" id="m3-size" min="100" max="5000" step="10" value="600"><output>600</output></label>
          <label class="m3-slider"><span>Giro (°)</span><input type="range" id="m3-rotation" min="0" max="359" step="1" value="0"><output>0</output></label>
        </div>
        <div class="m3-foot">
          <div>Arrastra el marco para moverlo · las esquinas cambian el tamaño · el botón gira (Shift: 1°) · clic derecho gira el mapa<br><small id="m3-scale"></small></div>
          <button type="button" class="m3-primary" id="m3-use">Usar esta zona</button>
        </div>
      </div>
    </div>

    <aside class="m3-custom" id="m3-custom"></aside>

    <div class="m3-preview">
      <div id="m3-view"></div>
      <nav class="m3-rail" id="m3-rail" aria-label="Herramientas del modelo">${PANELS.map(([key, label]) => `<button type="button" data-panel="${key}">${label}</button>`).join("")}</nav>
      <aside class="m3-panel" id="m3-panel"></aside>
      <p class="m3-status"><span id="m3-status" role="status"></span> Arrastra para girar · rueda para acercar · clic derecho para desplazar</p>
    </div>

    <div class="m3-busy" id="m3-busy" hidden>
      <div role="status"><div class="m3-spin"></div><h2 id="m3-busy-title"></h2><p id="m3-busy-detail"></p><button type="button" class="m3-btn" id="m3-cancel">Cancelar</button></div>
    </div>
  </div>

  <dialog id="m3-export" aria-labelledby="m3-export-title">
    <h2 id="m3-export-title">Impresora y boquilla</h2>
    <label>Impresora<select id="m3-printer"><option>A1 mini</option><option selected>A1</option><option>P1S</option><option>X1 Carbon</option><option>P2S</option><option>H2S</option><option>H2D</option></select></label>
    <label>Boquilla<select id="m3-nozzle"><option value="0.4">0.4 mm</option><option value="0.2">0.2 mm</option></select></label>
    <footer><button type="button" class="m3-btn" id="m3-export-cancel">Cancelar</button><button type="button" class="m3-primary" id="m3-export-ok">Descargar</button></footer>
  </dialog>
</div>
<script type="application/json" id="m3-filaments">${filamentsJson}</script>
<script type="module" src="/public/maps/app.js"></script>`;

export function registerMaps(router: Hono<any>, layout: Layout) {
  router.get("/herramientas/mapa3d", (c) => {
    const filaments = getFilaments()
      .filter((f) => f.color_hex && isHexColor(f.color_hex))
      .map((f) => ({ name: f.color, color_hex: f.color_hex!.toUpperCase() }));
    return c.html(layout("Mapas 3D", page(JSON.stringify(filaments).replace(/</g, "\\u003c")), c.get("session") as SessionData | undefined));
  });

  router.get("/herramientas/mapa3d/datos", async (c) => {
    const bounds = parseBounds(c.req.query());
    if (!bounds) return c.text("La zona no es válida o es demasiado grande (máximo 5 km).", 400);
    const key = bounds.join(",");
    let body = cache.get(key) ?? null;
    if (!body) {
      body = await overpass(overpassQuery(bounds));
      if (!body) return c.text("OpenStreetMap está saturado. Espera un momento o elige una zona más pequeña.", 502);
      // Sólo se guardan las últimas consultas medianas para no llenar la memoria.
      if (body.length < 8_000_000) {
        cache.set(key, body);
        if (cache.size > 6) cache.delete(cache.keys().next().value!);
      }
    }
    return c.body(body, 200, { "content-type": "application/json", "cache-control": "private, max-age=3600" });
  });

  router.get("/herramientas/mapa3d/buscar", async (c) => {
    const q = c.req.query("q")?.trim().slice(0, 200);
    if (!q) return c.json([]);
    const url = `https://nominatim.openstreetmap.org/search?${new URLSearchParams({ q, format: "jsonv2", limit: "6", "accept-language": "es" })}`;
    try {
      const response = await fetch(url, { headers: { "user-agent": USER_AGENT }, signal: AbortSignal.timeout(10_000) });
      if (!response.ok) throw new Error(String(response.status));
      const results = (await response.json()) as { display_name: string; lat: string; lon: string }[];
      return c.json(results.map((r) => ({ label: r.display_name, lat: Number(r.lat), lng: Number(r.lon) })));
    } catch {
      return c.text("El buscador no respondió. Intenta de nuevo.", 502);
    }
  });
}
