// Vista 3D de la varita y sus accesorios.
import * as THREE from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";

// Geometría sin vértices compartidos para que cada triángulo tenga su color.
function painted(positions, triangles, paint, palette) {
  const out = new Float32Array(triangles.length * 3), colors = new Float32Array(triangles.length * 3);
  const rgb = palette.map((hex) => new THREE.Color(hex));
  for (let i = 0; i < triangles.length; i++) {
    out.set(positions.subarray(triangles[i] * 3, triangles[i] * 3 + 3), i * 3);
    const c = rgb[paint ? paint[(i / 3) | 0] : 0];
    colors.set([c.r, c.g, c.b], i * 3);
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute("position", new THREE.BufferAttribute(out, 3));
  geometry.setAttribute("color", new THREE.BufferAttribute(colors, 3));
  geometry.setAttribute("normal", new THREE.BufferAttribute(normals(positions, triangles), 3));
  return geometry;
}

// Sombreado suave, conservando las aristas vivas (uniones, facetas y puntas).
function normals(positions, triangles) {
  const smooth = new Float32Array(positions.length), faces = new Float32Array(triangles.length);
  for (let i = 0; i < triangles.length; i += 3) {
    const a = triangles[i] * 3, b = triangles[i + 1] * 3, c = triangles[i + 2] * 3;
    const ux = positions[b] - positions[a], uy = positions[b + 1] - positions[a + 1], uz = positions[b + 2] - positions[a + 2];
    const vx = positions[c] - positions[a], vy = positions[c + 1] - positions[a + 1], vz = positions[c + 2] - positions[a + 2];
    const n = [uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx];
    const length = Math.hypot(...n) || 1;
    for (let k = 0; k < 3; k++) {
      faces[i + k] = n[k] / length;
      smooth[a + k] += n[k]; smooth[b + k] += n[k]; smooth[c + k] += n[k];
    }
  }
  const out = new Float32Array(triangles.length * 3);
  for (let i = 0; i < triangles.length; i++) {
    const at = triangles[i] * 3, face = i - (i % 3);
    const length = Math.hypot(smooth[at], smooth[at + 1], smooth[at + 2]) || 1;
    const dot = (smooth[at] * faces[face] + smooth[at + 1] * faces[face + 1] + smooth[at + 2] * faces[face + 2]) / length;
    for (let k = 0; k < 3; k++) out[i * 3 + k] = dot > 0.72 ? smooth[at + k] / length : faces[face + k];
  }
  return out;
}

function lights(scene) {
  scene.add(new THREE.HemisphereLight(0xfff4e0, 0x3a2a1c, 1.7));
  const key = new THREE.DirectionalLight(0xffe2b0, 2);
  key.position.set(200, -300, 250);
  const rim = new THREE.DirectionalLight(0x9fc4ff, 0.9);
  rim.position.set(-250, 120, 80);
  scene.add(key, rim);
}

const material = (sheen) => new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.85 - sheen * 0.6, metalness: sheen * 0.25 });

export function createView(container, { onDraw }) {
  const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
  renderer.setPixelRatio(window.devicePixelRatio);
  container.append(renderer.domElement);
  const scene = new THREE.Scene();
  lights(scene);
  const camera = new THREE.PerspectiveCamera(30, 1, 1, 5000);
  camera.up.set(0, 0, 1);
  const orbit = new OrbitControls(camera, renderer.domElement);
  orbit.screenSpacePanning = true;
  const wand = new THREE.Group(), extras = new THREE.Group();
  scene.add(wand, extras);
  const render = () => renderer.render(scene, camera);
  orbit.addEventListener("change", render);

  let height = 350, drawing = false, stroke = null;
  const fit = (z = height / 2, span = height) => {
    const half = Math.tan((camera.fov * Math.PI) / 360);
    const distance = (span * 0.56) / half / Math.min(1, camera.aspect * 1.6);
    orbit.target.set(0, 0, z);
    camera.position.set(0, -distance, z + distance * 0.06);
    orbit.update();
    render();
  };

  new ResizeObserver(() => {
    const { clientWidth: w, clientHeight: h } = container;
    if (!w || !h) return;
    renderer.setSize(w, h);
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
    render();
  }).observe(container);

  const clear = (group) => {
    for (const mesh of [...group.children]) {
      mesh.geometry.dispose();
      mesh.material.dispose();
      group.remove(mesh);
    }
  };

  // Punto de la varita bajo el puntero, como [vuelta, altura].
  const locate = (event) => {
    const r = renderer.domElement.getBoundingClientRect();
    const ray = new THREE.Raycaster();
    ray.setFromCamera(new THREE.Vector2(((event.clientX - r.left) / r.width) * 2 - 1, -((event.clientY - r.top) / r.height) * 2 + 1), camera);
    const hit = ray.intersectObjects(wand.children)[0];
    if (!hit) return null;
    const p = wand.worldToLocal(hit.point.clone());
    return [((Math.atan2(p.y, p.x) / (Math.PI * 2)) + 1) % 1, p.z];
  };
  renderer.domElement.addEventListener("pointerdown", (event) => {
    if (!drawing || event.button !== 0 || event.shiftKey) return;
    const point = locate(event);
    if (!point) return;
    orbit.enabled = false;
    stroke = [point];
    renderer.domElement.setPointerCapture(event.pointerId);
  }, true);
  renderer.domElement.addEventListener("pointermove", (event) => {
    if (!stroke) return;
    const point = locate(event);
    if (point) stroke.push(point);
  });
  renderer.domElement.addEventListener("pointerup", () => {
    if (!stroke) return;
    orbit.enabled = true;
    onDraw(stroke);
    stroke = null;
  });

  return {
    fit: () => fit(),
    grip: (z, span) => fit(z, span),
    zoom(factor) {
      camera.position.sub(orbit.target).multiplyScalar(factor).add(orbit.target);
      orbit.update();
      render();
    },
    draw3d(on) {
      drawing = on;
      renderer.domElement.style.cursor = on ? "crosshair" : "";
    },
    setWand({ palette, pieces }, sheen) {
      clear(wand);
      let top = 0;
      for (const piece of pieces) {
        const mesh = new THREE.Mesh(painted(piece.positions, piece.triangles, piece.paint, palette), material(sheen));
        mesh.position.z = piece.z0;
        mesh.updateMatrixWorld();
        wand.add(mesh);
        top = Math.max(top, piece.z1);
      }
      const changed = Math.abs(top - height) > 1;
      height = top;
      if (changed) fit();
      render();
    },
    // `rest` dice cómo descansa la varita sobre el accesorio; null la deja de pie.
    setAccessory(result) {
      clear(extras);
      wand.position.set(0, 0, 0);
      wand.rotation.set(0, 0, 0);
      if (result) {
        for (const part of result.parts) {
          const mesh = new THREE.Mesh(painted(part.positions, part.triangles, null, [part.color]), material(0.2));
          mesh.position.set(...part.at);
          extras.add(mesh);
        }
        const { upright, position } = result.rest;
        wand.position.set(...position);
        if (!upright) wand.rotation.y = Math.PI / 2;
      }
      render();
    },
    frameAccessory(length) {
      orbit.target.set(0, 0, 20);
      camera.position.set(0, -length * 1.6, length * 0.9);
      orbit.update();
      render();
    },
  };
}

// Dibuja miniaturas con un solo contexto WebGL reutilizable.
export function createThumbnailer(width = 300, height = 190) {
  const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, preserveDrawingBuffer: true });
  renderer.setPixelRatio(2);
  renderer.setSize(width, height);
  const scene = new THREE.Scene();
  lights(scene);
  const camera = new THREE.OrthographicCamera(-width / 2, width / 2, height / 2, -height / 2, 1, 2000);
  camera.position.set(0, 0, 500);
  return ({ palette, pieces }) => {
    const [piece] = pieces;
    const mesh = new THREE.Mesh(painted(piece.positions, piece.triangles, piece.paint, palette), material(0.3));
    const length = piece.z1;
    const scale = (width * 0.95) / length;
    // Acostada en diagonal y engrosada para que se distinga.
    mesh.geometry.translate(0, 0, -length / 2);
    mesh.geometry.rotateY(Math.PI / 2);
    mesh.scale.set(scale, scale * 1.7, scale * 1.7);
    mesh.rotation.z = 0.33;
    scene.add(mesh);
    renderer.render(scene, camera);
    scene.remove(mesh);
    mesh.geometry.dispose();
    mesh.material.dispose();
    return renderer.domElement.toDataURL("image/png");
  };
}
