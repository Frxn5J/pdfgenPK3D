// Mapa y marco de selección: mover, redimensionar y girar el área.
import { Map as MapView, NavigationControl, setWorkerUrl } from "/vendor/maplibre-gl/dist/maplibre-gl.mjs";
import { projector, shapePoints, normalize } from "./geo.js";

setWorkerUrl("/vendor/maplibre-gl/dist/maplibre-gl-worker.mjs");

export const MIN_SIZE = 100, MAX_SIZE = 5000;
const clampSize = (m) => Math.round(Math.min(MAX_SIZE, Math.max(MIN_SIZE, m)) / 10) * 10;
const NS = "http://www.w3.org/2000/svg";

export function createPicker(container, area, onChange) {
  const map = new MapView({
    container,
    style: "https://tiles.openfreemap.org/styles/liberty",
    center: [area.center.lng, area.center.lat],
    zoom: 15,
    attributionControl: { compact: true },
    pitchWithRotate: false,
  });
  map.addControl(new NavigationControl({ showCompass: true }), "top-right");
  map.on("load", () => {
    map.addSource("satellite", {
      type: "raster",
      tiles: ["https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}"],
      tileSize: 256,
      maxzoom: 19,
      attribution: "Imagery © Esri",
    });
    const labels = map.getStyle().layers.find((l) => l.type === "symbol")?.id;
    map.addLayer({ id: "satellite", type: "raster", source: "satellite", layout: { visibility: "none" } }, labels);
  });

  const svg = document.createElementNS(NS, "svg");
  svg.setAttribute("class", "m3-sel");
  map.getCanvasContainer().append(svg);
  const node = (tag, attrs, parent = svg) => {
    const el = document.createElementNS(NS, tag);
    for (const [key, value] of Object.entries(attrs)) el.setAttribute(key, value);
    parent.append(el);
    return el;
  };
  const dim = node("path", { class: "m3-dim", "fill-rule": "evenodd" });
  const box = node("path", { class: "m3-box" });
  const fill = node("path", { class: "m3-fill" });
  const stem = node("line", { class: "m3-stem" });
  const corners = Array.from({ length: 4 }, () => node("circle", { class: "m3-corner", r: 7 }));
  const knob = node("circle", { class: "m3-knob", r: 8 });
  const move = node("g", { class: "m3-move" });
  node("circle", { r: 15 }, move);
  node("path", { d: "M0-8V8M-8 0H8M-3-5L0-8 3-5M-3 5L0 8 3 5M-5-3L-8 0-5 3M5-3L8 0 5 3" }, move);
  const sketch = node("path", { class: "m3-sketch" });
  const label = document.createElement("div");
  label.className = "m3-width";
  container.append(label);

  let points = null; // vértices mientras se dibuja una forma propia
  let locked = false;

  const screen = (x, y) => {
    const p = map.project(projector(area.center, area.rotation).toGeo(x, y));
    return [p.x, p.y];
  };
  const path = (list) => `M${list.map((p) => p.map((v) => v.toFixed(1)).join(" ")).join("L")}Z`;

  function draw() {
    const shape = shapePoints(area.shape, area.custom);
    const outline = shape.map(([x, y]) => screen(x * area.size, y * area.size));
    const xs = shape.map((p) => p[0] * area.size), ys = shape.map((p) => p[1] * area.size);
    const [x0, x1, y0, y1] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
    const frame = [screen(x0, y1), screen(x1, y1), screen(x1, y0), screen(x0, y0)];
    const { clientWidth: w, clientHeight: h } = container;
    dim.setAttribute("d", `M-10-10H${w + 10}V${h + 10}H-10Z${path(outline)}`);
    fill.setAttribute("d", path(outline));
    box.setAttribute("d", path(frame));
    frame.forEach(([x, y], i) => { corners[i].setAttribute("cx", x); corners[i].setAttribute("cy", y); });
    const [cx, cy] = screen(0, 0);
    move.setAttribute("transform", `translate(${cx} ${cy})`);
    const top = [(frame[0][0] + frame[1][0]) / 2, (frame[0][1] + frame[1][1]) / 2];
    const d = Math.hypot(top[0] - cx, top[1] - cy) || 1;
    const k = [top[0] + ((top[0] - cx) / d) * 36, top[1] + ((top[1] - cy) / d) * 36];
    stem.setAttribute("x1", top[0]); stem.setAttribute("y1", top[1]);
    stem.setAttribute("x2", k[0]); stem.setAttribute("y2", k[1]);
    knob.setAttribute("cx", k[0]); knob.setAttribute("cy", k[1]);
    const rotates = area.shape !== "round";
    stem.style.display = knob.style.display = rotates ? "" : "none";
    const low = Math.max(frame[2][1], frame[3][1], frame[0][1], frame[1][1]);
    label.style.left = `${cx}px`;
    label.style.top = `${low + 12}px`;
    label.textContent = `${area.size} m de ancho`;
    sketch.setAttribute("d", points?.length ? `M${points.map((p) => { const s = map.project(p); return `${s.x} ${s.y}`; }).join("L")}` : "");
    svg.classList.toggle("is-sketching", Boolean(points));
    svg.classList.toggle("is-locked", locked);
    label.hidden = Boolean(points);
  }

  const at = (event) => {
    const r = container.getBoundingClientRect();
    return [event.clientX - r.left, event.clientY - r.top];
  };

  function startDrag(event, kind) {
    // El botón derecho se deja pasar al mapa para girarlo.
    if (event.button !== 0 || locked || points) return;
    event.preventDefault();
    event.stopPropagation();
    const [cx, cy] = screen(0, 0);
    const from = at(event);
    const size = area.size, radius = Math.hypot(from[0] - cx, from[1] - cy) || 1;
    const onMove = (e) => {
      const p = at(e);
      if (kind === "move") {
        const geo = map.unproject([cx + p[0] - from[0], cy + p[1] - from[1]]);
        area.center = { lng: geo.lng, lat: geo.lat };
      } else if (kind === "size") {
        area.size = clampSize((size * Math.hypot(p[0] - cx, p[1] - cy)) / radius);
      } else {
        const angle = (Math.atan2(p[0] - cx, cy - p[1]) * 180) / Math.PI + map.getBearing();
        const step = e.shiftKey ? 1 : 5;
        area.rotation = (Math.round(angle / step) * step + 360) % 360;
      }
      draw();
      onChange(kind);
    };
    const onUp = () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
  }

  for (const [el, kind] of [[fill, "move"], [move, "move"], [knob, "rotate"], ...corners.map((c) => [c, "size"])]) {
    el.addEventListener("pointerdown", (e) => startDrag(e, kind));
    // MapLibre usa mouse/touch: hay que detenerlos para que no arrastre el mapa a la vez.
    el.addEventListener("mousedown", (e) => { if (e.button === 0 && !points) e.stopPropagation(); });
    el.addEventListener("touchstart", (e) => { if (!points) e.stopPropagation(); }, { passive: true });
  }

  map.on("move", draw);
  map.on("resize", draw);
  map.on("click", (e) => {
    if (!points) return;
    points.push([e.lngLat.lng, e.lngLat.lat]);
    draw();
    onChange("sketch");
  });
  draw();

  // Encuadra el área por encima del panel de controles, dejando ver el botón de giro.
  function fit(duration = 700) {
    const geo = projector(area.center, area.rotation), r = area.size * 0.55;
    const bottom = Math.min(230, container.clientHeight * 0.42);
    map.fitBounds([geo.toGeo(-r, -r), geo.toGeo(r, r)], { padding: { top: 60, bottom, left: 30, right: 30 }, duration });
  }
  map.once("load", () => fit(0));

  return {
    map,
    draw,
    fit: () => fit(),
    centre() {
      const c = map.getCenter();
      area.center = { lng: c.lng, lat: c.lat };
      draw();
      onChange("move");
    },
    satellite(on) {
      if (!map.getLayer("satellite")) return;
      map.setLayoutProperty("satellite", "visibility", on ? "visible" : "none");
      // Los edificios del mapa base se dibujan encima de la foto: se ocultan.
      for (const layer of map.getStyle().layers) {
        if (layer["source-layer"] === "building") map.setLayoutProperty(layer.id, "visibility", on ? "none" : "visible");
      }
    },
    lock(on) {
      locked = on;
      draw();
    },
    sketchStart() {
      points = [];
      draw();
    },
    sketchCount: () => points?.length ?? 0,
    sketchCancel() {
      points = null;
      draw();
    },
    // Cierra la forma dibujada y la vuelve el área seleccionada.
    sketchFinish() {
      if (!points || points.length < 3) return false;
      const lngs = points.map((p) => p[0]), lats = points.map((p) => p[1]);
      const center = { lng: (Math.min(...lngs) + Math.max(...lngs)) / 2, lat: (Math.min(...lats) + Math.max(...lats)) / 2 };
      const local = points.map(([lng, lat]) => projector(center).toLocal(lng, lat));
      const xs = local.map((p) => p[0]), ys = local.map((p) => p[1]);
      const span = Math.max(Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys));
      Object.assign(area, { center, rotation: 0, shape: "custom", custom: normalize(local), size: clampSize(span) });
      points = null;
      draw();
      onChange("shape");
      return true;
    },
  };
}
