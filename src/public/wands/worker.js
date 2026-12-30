// Arma la varita en alta resolución fuera del hilo de la página.
import { buildWand } from "./mesh.js";

self.onmessage = ({ data: { id, design, options } }) => {
  const wand = buildWand(design, options);
  self.postMessage({ id, wand }, wand.pieces.flatMap((p) => [p.positions.buffer, p.triangles.buffer, p.paint.buffer]));
};
