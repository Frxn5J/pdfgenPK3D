// Arma la geometría fuera del hilo de la página para que no se congele.
import Module from "/vendor/manifold-3d/manifold.js";
import { createEngine } from "./engine.js";
import { place, to3MF, toSTL } from "./export.js";

const ready = Module({ locateFile: () => "/vendor/manifold-3d/manifold.wasm" }).then((wasm) => {
  wasm.setup();
  return { wasm, engine: createEngine(wasm), frames: createEngine(wasm) };
});

let scene = null; // { data, elevation, shape, sizeM }
let layers = null;

const actions = {
  scene(engines, message) {
    scene = message.scene;
    layers = null;
  },
  build({ engine }, { settings }) {
    ({ layers } = engine.build(scene.data, scene.elevation, scene.shape, scene.sizeM, settings));
    return Object.fromEntries(Object.entries(layers).map(([name, items]) => [name, engine.merged(items)]));
  },
  // El marco usa su propio motor: se puede rehacer sin liberar las capas del mapa.
  frame({ frames }, { settings, frame, extra }) {
    frames.free();
    const result = frames.frame(scene.shape, settings, frame, extra);
    const parts = frames.frameObject(result, { frame: "#000000", text: "#000000" }).parts;
    return { width: result.width, height: result.height, parts: parts.map((p) => ({ positions: Float32Array.from(p.mesh.vertices), indices: Uint32Array.from(p.mesh.triangles) })) };
  },
  async export({ engine, frames }, { settings, frame, extra, colors, format, what, placement, printer, nozzle }) {
    const plates = [];
    if (what !== "frame") plates.push(engine.solids(layers, colors, scene.shape, settings).map((o) => place(o, format === "3mf" ? { rotation: placement.rotation, x: placement.x, y: placement.y } : placement)));
    if (what === "frame" || (what === "all" && frame.on)) {
      frames.free();
      plates.push([frames.frameObject(frames.frame(scene.shape, settings, frame, extra), colors)]);
    }
    if (format === "3mf") return to3MF(plates, { printer, nozzle });
    return toSTL(plates[0]);
  },
};

self.onmessage = async ({ data: message }) => {
  try {
    const engines = await ready;
    const result = await actions[message.type](engines, message);
    self.postMessage({ id: message.id, result });
  } catch (error) {
    self.postMessage({ id: message.id, error: String(error?.message ?? error) });
  }
};
