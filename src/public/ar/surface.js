// Decide cuándo una superficie detectada es de fiar. Sin DOM ni WebXR, para poder probarlo.
// En teléfonos modestos las primeras detecciones suelen ser falsas (flotando o en el piso):
// no se deja colocar hasta que el teléfono se haya movido y el punto se quede quieto y plano.

const FRAMES = 30; // cuadros seguidos sobre el mismo punto
const TRAVEL = 0.25; // metros que hay que mover el teléfono para que mida la profundidad

export function createSurface() {
  let samples = [], last = null, travelled = 0;
  return {
    reset() {
      samples = [];
      last = null;
      travelled = 0;
    },
    /**
     * camera y point son [x, y, z] en metros; up es la parte vertical de la normal
     * (1 = plano horizontal). point va en null si no se detecta nada.
     */
    update(camera, point, up) {
      if (last) travelled += Math.min(0.05, Math.hypot(...camera.map((v, i) => v - last[i])));
      last = [...camera];
      if (!point || up < 0.93) {
        samples = [];
        return { state: "searching" };
      }
      samples.push([...point]);
      if (samples.length > FRAMES) samples.shift();
      const distance = Math.hypot(...point.map((v, i) => v - camera[i]));
      if (travelled < TRAVEL) return { state: "moving", distance };
      const mean = [0, 1, 2].map((i) => samples.reduce((n, s) => n + s[i], 0) / samples.length);
      const spread = Math.max(...samples.map((s) => Math.hypot(...s.map((v, i) => v - mean[i]))));
      const steady = samples.length === FRAMES && spread < 0.01 + distance * 0.02;
      return { state: steady ? "ready" : "settling", distance };
    },
  };
}
