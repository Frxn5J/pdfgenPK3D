// Herramienta "Taller de varitas". El diseño y los archivos se arman en el navegador
// (src/public/wands); aquí sólo se sirve la página.
import type { Hono } from "hono";
import { getFilaments } from "../db/quotes";
import { isHexColor } from "../lib/filament-color";
import type { SessionData } from "../lib/session";

type Layout = (title: string, content: string, session?: SessionData) => string;

const CSS = `
body { display: flex; flex-direction: column; height: 100vh; height: 100dvh; min-height: 0; overflow: hidden; }
body > main { flex: 1; min-height: 0; position: relative; width: 100%; max-width: none !important; margin: 0 !important; padding: 0 !important; }
.wd { --bg: #151210; --card: #231b15; --line: #4a3728; --ink: #f6e7d0; --mute: #b8a48a; --gold: #f5cd92;
  position: absolute; inset: 0; z-index: 0; display: flex; flex-direction: column; background: var(--bg); color: var(--ink); font-size: 13px; color-scheme: dark; }
.wd [hidden] { display: none !important; }
.wd button, .wd input, .wd select { font: inherit; color: inherit; }
.wd button, .wd summary { cursor: pointer; }
.wd button:disabled { opacity: .4; cursor: default; }
.wd :focus-visible { outline: 3px solid var(--gold); outline-offset: 1px; }
.wd h1, .wd h2, .wd h3 { font-family: Georgia, serif; font-weight: 400; margin: 14px 0 8px; }
.wd h2 { font-size: 24px; } .wd h3 { font-size: 19px; }
.wd .wd-title { font-size: 34px; margin-top: 4px; }
.wd-top { display: flex; align-items: center; justify-content: space-between; padding: 8px 20px; border-bottom: 1px solid var(--line); }
.wd-top h1 { margin: 0; font-size: 21px; }
.wd-body { flex: 1; min-height: 0; display: grid; grid-template-columns: minmax(0, 1fr) 460px; }
.wd-stage { position: relative; min-width: 0; min-height: 0; overflow: hidden;
  background: radial-gradient(ellipse 30% 7% at 50% 92%, rgba(245,190,110,.45), transparent 70%), radial-gradient(ellipse at 72% 22%, rgba(70,100,150,.35), transparent 45%), radial-gradient(ellipse at 50% 100%, #4a2a14, #17110e 65%); }
#wd-view { position: absolute; inset: 0; touch-action: none; }
#wd-view canvas { display: block; }
.wd-label { position: absolute; left: 36px; top: 30px; pointer-events: none; text-shadow: 0 2px 8px #000; }
.wd-label strong { display: block; font: italic 46px Georgia, serif; }
.wd-zoom { position: absolute; right: 12px; bottom: 34px; display: flex; gap: 6px; }
.wd-hint { position: absolute; left: 16px; right: 16px; bottom: 8px; display: flex; justify-content: space-between; color: var(--mute); font-size: 12px; pointer-events: none; }
.wd-side { overflow: auto; padding: 16px 20px 30px; border-left: 1px solid var(--line); }
.wd-btn, .wd-zoom button { background: var(--card); border: 1px solid var(--line); border-radius: 9px; padding: 9px 12px; }
.wd .wd-primary { background: var(--gold); color: #2a1c0e; border: 0; border-radius: 9px; padding: 11px 14px; font-weight: 700; }
.wd-wide { display: block; width: 100%; margin: 10px 0; }
.wd-grid2, .wd-grid3, .wd-grid4, .wd-grid5 { display: grid; gap: 8px; margin: 8px 0; grid-template-columns: repeat(2, minmax(0, 1fr)); }
.wd-grid3 { grid-template-columns: repeat(3, minmax(0, 1fr)); }
.wd-grid4 { grid-template-columns: repeat(4, minmax(0, 1fr)); }
.wd-grid5 { grid-template-columns: repeat(5, minmax(0, 1fr)); }
.wd-card { display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 4px; min-width: 0; background: var(--card); border: 1px solid var(--line); border-radius: 10px; padding: 8px 4px; text-align: center; }
.wd-card strong { font-size: 12px; font-weight: 600; }
.wd-card small { color: var(--mute); font-size: 11px; }
.wd-card img { max-width: 100%; border-radius: 6px; }
.wd-card svg { width: 100%; max-width: 90px; height: 34px; fill: #b07f52; stroke: #e0b98c; stroke-width: .6; }
.wd-card[aria-pressed="true"] { border: 2px solid var(--gold); background: #5b412b; }
.wd-starter img { width: 100%; aspect-ratio: 300 / 190; }
.wd-starter span { font: 16px Georgia, serif; }
.wd-acc { min-height: 70px; }
.wd .wd-cap { text-transform: uppercase; font-size: 11px; letter-spacing: .1em; color: var(--gold); margin: 14px 0 6px; }
.wd-note { color: var(--mute); margin: 6px 0; font-size: 12px; }
.wd-warn { border-left: 3px solid #f5a35c; padding-left: 10px; color: #f8c394; }
.wd-tabs { display: grid; grid-template-columns: repeat(3, 1fr); gap: 6px; border: 1px solid var(--line); border-radius: 12px; padding: 5px; }
.wd-tabs button, .wd-chips button, .wd-chip-wide { border: 1px solid var(--line); background: var(--card); border-radius: 8px; padding: 9px; font-weight: 700; }
.wd-tabs button[aria-pressed="true"], .wd-chips button[aria-pressed="true"] { background: var(--gold); color: #2a1c0e; }
.wd-chip-wide { width: 100%; }
.wd-chip-wide[aria-pressed="true"] { background: #6b4223; border-color: var(--gold); }
.wd-chips { display: flex; gap: 6px; margin-bottom: 10px; }
.wd-nav { display: flex; justify-content: space-between; gap: 10px; margin: 14px 0; }
.wd details { border-top: 1px solid var(--line); padding: 8px 0; }
.wd summary { color: var(--gold); font-size: 15px; padding: 4px 0; }
.wd-row { display: flex; align-items: center; justify-content: space-between; gap: 10px; margin: 8px 0; }
.wd select, .wd input[type="text"], .wd input[type="number"] { background: var(--card); border: 1px solid var(--line); border-radius: 8px; padding: 8px 10px; }
.wd-stepper { display: flex; gap: 4px; }
.wd-stepper button { background: var(--card); border: 1px solid var(--line); border-radius: 8px; min-width: 34px; padding: 6px; font-weight: 700; }
.wd .wd-stepper input { width: 72px; text-align: center; padding: 6px; }
.wd-slider { display: grid; grid-template-columns: 150px 52px minmax(0, 1fr); align-items: center; gap: 8px; margin: 8px 0; }
.wd-slider input { width: 100%; accent-color: var(--gold); }
.wd-switch { width: 42px; height: 23px; border-radius: 999px; border: 1px solid var(--line); background: var(--card); padding: 2px; flex: none; }
.wd-switch i { display: block; width: 17px; height: 17px; border-radius: 50%; background: var(--mute); transition: transform .15s; }
.wd-switch[aria-checked="true"] { background: #9a5a2a; }
.wd-switch[aria-checked="true"] i { transform: translateX(19px); background: #ffe2b0; }
.wd-swatches { display: flex; flex-wrap: wrap; gap: 7px; margin: 8px 0; }
.wd .wd-swatch { width: 30px; height: 30px; border-radius: 50%; border: 1px solid #8a735c; padding: 0; background-clip: padding-box; }
.wd input[type="color"].wd-swatch { overflow: hidden; border: 2px dashed var(--mute); background: none; }
.wd .wd-swatch[aria-pressed="true"] { outline: 3px solid var(--gold); outline-offset: 1px; }
.wd .wd-big { width: 38px; height: 38px; color: #fff; text-shadow: 0 0 4px #000; }
.wd hr { border: 0; border-top: 1px solid var(--line); margin: 12px 0; }
#wd-profile, #wd-radial { display: block; width: 100%; background: #1b1511; border-radius: 10px; touch-action: none; user-select: none; }
#wd-radial { max-width: 220px; margin: 8px auto; }
#wd-profile line { stroke: #ffffff14; }
#wd-profile polyline { fill: none; stroke: #d9c6ab; stroke-width: 2; }
#wd-radial polygon { fill: #6b4a30; stroke: #e0b98c; }
#wd-profile circle, #wd-profile rect, #wd-radial circle { fill: var(--card); stroke: var(--ink); stroke-width: 2; cursor: grab; }
#wd-profile .on { fill: var(--gold); }
#wd-flat { display: block; width: 100%; height: 420px; border-radius: 10px; touch-action: none; cursor: crosshair; }
.wd-layers { list-style: none; margin: 0 0 8px; padding: 0; }
.wd-layers li { display: flex; gap: 8px; align-items: center; padding: 4px 0; }
.wd-layers span { flex: 1; }
.wd-layers button { background: none; border: 0; color: var(--gold); }
.wd-msg { position: absolute; left: 50%; top: 10px; transform: translateX(-50%); z-index: 5; margin: 0; background: #4a1d18; border: 1px solid #c4594a; border-radius: 10px; padding: 8px 14px; }
@media (max-width: 860px) {
  .wd-body { grid-template-columns: minmax(0, 1fr); grid-template-rows: 45% minmax(0, 1fr); }
  .wd-side { border-left: 0; border-top: 1px solid var(--line); }
  .wd-label { left: 16px; top: 12px; } .wd-label strong { font-size: 28px; }
  .wd-hint span:first-child { display: none; }
}
@media (prefers-reduced-motion: reduce) { .wd-switch i { transition: none; } }
`;

const page = (filamentsJson: string) => `
<style>${CSS}</style>
<script type="importmap">{"imports":{"three":"/vendor/three/build/three.module.js","three/addons/":"/vendor/three/examples/jsm/"}}</script>
<div class="wd">
  <header class="wd-top"><h1>✧ Taller de varitas</h1><button type="button" class="wd-btn" id="wd-colors">Colores</button></header>
  <p id="wd-error" role="alert" class="wd-msg" hidden></p>
  <div class="wd-body">
    <div class="wd-stage">
      <div id="wd-view" role="img" aria-label="Vista 3D de la varita"></div>
      <div class="wd-label"><span class="wd-note">DISEÑO ACTUAL</span><strong id="wd-name"></strong><span data-length></span></div>
      <div class="wd-zoom">
        <button type="button" id="wd-grip">Ver mango</button><button type="button" id="wd-zoom-out" aria-label="Alejar">−</button>
        <button type="button" id="wd-fit">Ajustar</button><button type="button" id="wd-zoom-in" aria-label="Acercar">+</button>
      </div>
      <div class="wd-hint"><span>Arrastra para girar · clic derecho o Shift para desplazar · rueda para acercar</span><span data-length></span></div>
    </div>
    <aside class="wd-side" id="wd-side"></aside>
  </div>
</div>
<script type="application/json" id="wd-filaments">${filamentsJson}</script>
<script type="module" src="/public/wands/app.js"></script>`;

export function registerWands(router: Hono<any>, layout: Layout) {
  router.get("/herramientas/varitas", (c) => {
    const filaments = getFilaments()
      .filter((f) => f.color_hex && isHexColor(f.color_hex))
      .map((f) => ({ name: f.color, color_hex: f.color_hex!.toUpperCase() }));
    return c.html(layout("Taller de varitas", page(JSON.stringify(filaments).replace(/</g, "\\u003c")), c.get("session") as SessionData | undefined));
  });
}
