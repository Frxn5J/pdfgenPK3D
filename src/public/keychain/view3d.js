// Vista 3D mínima en WebGL: cama con rejilla, piezas de color, girar y acercar.
import { hexToRgb } from "./core.js";

const VERT = `attribute vec3 p; uniform mat4 m; varying vec3 v; void main() { v = p; gl_Position = m * vec4(p, 1.0); }`;
// La normal sale de las derivadas: sombreado plano sin duplicar vértices.
const FRAG = `#extension GL_OES_standard_derivatives : enable
precision mediump float; varying vec3 v; uniform vec3 c; uniform float lit;
void main() {
  vec3 n = normalize(cross(dFdx(v), dFdy(v)));
  float l = 0.62 + 0.38 * abs(dot(n, normalize(vec3(0.3, -0.5, 0.8))));
  gl_FragColor = vec4(mix(c, max(c, vec3(0.14)) * l, lit), 1.0);
}`;

const mul = (a, b) => {
  const out = new Float32Array(16);
  for (let col = 0; col < 4; col++) for (let row = 0; row < 4; row++) for (let k = 0; k < 4; k++) out[col * 4 + row] += a[k * 4 + row] * b[col * 4 + k];
  return out;
};

export function createView(canvas) {
  const gl = canvas.getContext("webgl", { antialias: true });
  if (!gl || !gl.getExtension("OES_standard_derivatives")) return null;
  const program = gl.createProgram();
  for (const [type, source] of [[gl.VERTEX_SHADER, VERT], [gl.FRAGMENT_SHADER, FRAG]]) {
    const shader = gl.createShader(type);
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    gl.attachShader(program, shader);
  }
  gl.linkProgram(program);
  gl.useProgram(program);
  const at = gl.getAttribLocation(program, "p");
  const uniform = (name) => gl.getUniformLocation(program, name);
  const um = uniform("m"), uc = uniform("c"), ulit = uniform("lit");
  gl.enableVertexAttribArray(at);

  const buffer = (data) => {
    const b = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, b);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(data), gl.STATIC_DRAW);
    return { b, count: data.length / 3 };
  };
  const lines = [];
  for (let i = -100; i <= 100; i += 10) lines.push(i, -100, -0.05, i, 100, -0.05, -100, i, -0.05, 100, i, -0.05);
  const grid = buffer(lines);

  let meshes = [], center = [0, 0, 0];
  let yaw = 0, pitch = 0.75, distance = 140, framed = 0;

  const draw = () => {
    const w = canvas.clientWidth, h = canvas.clientHeight;
    if (!w || !h) return;
    const ratio = window.devicePixelRatio || 1;
    canvas.width = w * ratio; canvas.height = h * ratio;
    gl.viewport(0, 0, canvas.width, canvas.height);
    gl.clearColor(0.27, 0.27, 0.27, 1);
    gl.enable(gl.DEPTH_TEST);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    const f = 1 / Math.tan(0.35), near = 1, far = 2000;
    const projection = [f * h / w, 0, 0, 0, 0, f, 0, 0, 0, 0, (far + near) / (near - far), -1, 0, 0, (2 * far * near) / (near - far), 0];
    const cy = Math.cos(yaw), sy = Math.sin(yaw), cp = Math.cos(pitch), sp = Math.sin(pitch);
    const move = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, -center[0], -center[1], -center[2], 1];
    const spin = [cy, sy, 0, 0, -sy, cy, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
    const tilt = [1, 0, 0, 0, 0, cp, -sp, 0, 0, sp, cp, 0, 0, 0, -distance, 1];
    gl.uniformMatrix4fv(um, false, mul(projection, mul(tilt, mul(spin, move))));

    const bind = (b) => { gl.bindBuffer(gl.ARRAY_BUFFER, b); gl.vertexAttribPointer(at, 3, gl.FLOAT, false, 0, 0); };
    gl.uniformMatrix4fv(um, false, mul(projection, mul(tilt, spin)));
    bind(grid.b);
    gl.uniform3f(uc, 0.45, 0.45, 0.45); gl.uniform1f(ulit, 0);
    gl.drawArrays(gl.LINES, 0, grid.count);
    gl.uniformMatrix4fv(um, false, mul(projection, mul(tilt, mul(spin, move))));
    gl.uniform1f(ulit, 1);
    for (const m of meshes) {
      bind(m.b);
      gl.uniform3f(uc, ...m.color);
      gl.drawArrays(gl.TRIANGLES, 0, m.count);
    }
  };

  let drag = null;
  canvas.addEventListener("pointerdown", (e) => { drag = [e.clientX, e.clientY]; canvas.setPointerCapture(e.pointerId); });
  canvas.addEventListener("pointerup", () => (drag = null));
  canvas.addEventListener("pointermove", (e) => {
    if (!drag) return;
    yaw += (e.clientX - drag[0]) * 0.01;
    pitch = Math.min(1.55, Math.max(0, pitch - (e.clientY - drag[1]) * 0.01));
    drag = [e.clientX, e.clientY];
    draw();
  });
  canvas.addEventListener("wheel", (e) => {
    e.preventDefault();
    distance = Math.min(600, Math.max(30, distance * (e.deltaY > 0 ? 1.1 : 0.9)));
    draw();
  }, { passive: false });

  return {
    draw,
    setParts(parts) {
      for (const m of meshes) gl.deleteBuffer(m.b);
      const low = [Infinity, Infinity, 0], high = [-Infinity, -Infinity, 0];
      meshes = parts.map(({ color, mesh }) => {
        const data = new Float32Array(mesh.triangles.length * 3);
        mesh.triangles.forEach((v, i) => {
          for (let k = 0; k < 3; k++) {
            const value = mesh.vertices[v * 3 + k];
            data[i * 3 + k] = value;
            if (k < 2) { low[k] = Math.min(low[k], value); high[k] = Math.max(high[k], value); }
          }
        });
        return { ...buffer(data), color: hexToRgb(color).map((n) => n / 255) };
      });
      if (parts.length) {
        center = [(low[0] + high[0]) / 2, (low[1] + high[1]) / 2, 0];
        // Encuadra el modelo la primera vez y cuando cambia de tamaño.
        const span = Math.round(Math.max(high[0] - low[0], high[1] - low[1]));
        if (span !== framed) { framed = span; distance = span * 1.9; }
      }
      draw();
    },
  };
}
