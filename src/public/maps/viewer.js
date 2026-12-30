// Vista 3D: cama de la impresora, capas por color, selección y manijas.
import * as THREE from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import { TransformControls } from "three/addons/controls/TransformControls.js";

export function createViewer(container, { onPick, onTransform }) {
  const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
  renderer.setPixelRatio(window.devicePixelRatio);
  container.append(renderer.domElement);
  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(35, 1, 1, 4000);
  camera.up.set(0, 0, 1);
  camera.position.set(0, -360, 330);
  const orbit = new OrbitControls(camera, renderer.domElement);
  scene.add(new THREE.HemisphereLight(0xffffff, 0x8a9096, 1.9));
  const sun = new THREE.DirectionalLight(0xffffff, 1.3);
  sun.position.set(-150, -100, 300);
  scene.add(sun);

  const bed = new THREE.Group(), model = new THREE.Group(), mapGroup = new THREE.Group(), frameGroup = new THREE.Group();
  model.add(mapGroup, frameGroup);
  scene.add(bed, model);

  const draw = () => renderer.render(scene, camera);
  const gizmo = new TransformControls(camera, renderer.domElement);
  scene.add(gizmo.getHelper());
  gizmo.addEventListener("change", draw);
  gizmo.addEventListener("dragging-changed", (e) => {
    orbit.enabled = !e.value;
    if (e.value) return;
    onTransform({ x: model.position.x, y: model.position.y, rotation: (model.rotation.z * 180) / Math.PI, scale: model.scale.x });
    model.scale.setScalar(1);
  });
  gizmo.addEventListener("objectChange", () => {
    if (gizmo.mode === "scale") {
      const s = [model.scale.x, model.scale.y, model.scale.z].reduce((a, v) => (Math.abs(v - 1) > Math.abs(a - 1) ? v : a), 1);
      model.scale.setScalar(Math.max(0.2, s));
    }
    if (gizmo.mode === "translate") model.position.z = 0;
  });
  orbit.addEventListener("change", draw);

  new ResizeObserver(() => {
    const { clientWidth: w, clientHeight: h } = container;
    if (!w || !h) return;
    renderer.setSize(w, h);
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
    draw();
  }).observe(container);

  const clear = (group) => {
    for (const child of [...group.children]) {
      child.geometry.dispose();
      child.material.dispose();
      group.remove(child);
    }
  };
  const mesh = (positions, indices, color) => {
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute("position", new THREE.BufferAttribute(positions, 3));
    geometry.setIndex(new THREE.BufferAttribute(indices, 1));
    return new THREE.Mesh(geometry, new THREE.MeshLambertMaterial({ color, flatShading: true }));
  };

  let layers = {}, colorOf = () => "#ffffff", selection = [];

  function paint() {
    clear(mapGroup);
    for (const [name, data] of Object.entries(layers)) {
      // Los elementos con color propio (edificios editados, figuras) van en su malla.
      const groups = new Map();
      for (const r of data.ranges) {
        const selected = selection.includes(r.id);
        const color = selected ? "#f59e0b" : colorOf(name, r.color);
        if (!groups.has(color)) groups.set(color, []);
        groups.get(color).push(r);
      }
      for (const [color, ranges] of groups) {
        let indices = data.indices;
        const owners = ranges.map((r) => ({ id: r.id, count: r.count }));
        if (groups.size > 1) {
          indices = new Uint32Array(ranges.reduce((n, r) => n + r.count * 3, 0));
          let at = 0;
          for (const r of ranges) {
            indices.set(data.indices.subarray(r.start * 3, (r.start + r.count) * 3), at);
            at += r.count * 3;
          }
        }
        const object = mesh(data.positions, indices, color);
        object.userData = { layer: name, owners };
        mapGroup.add(object);
      }
    }
    draw();
  }

  // Clic sin arrastre: identifica a qué elemento pertenece el triángulo tocado.
  let down = null;
  renderer.domElement.addEventListener("pointerdown", (e) => (down = [e.clientX, e.clientY]));
  renderer.domElement.addEventListener("pointerup", (e) => {
    if (!down || Math.hypot(e.clientX - down[0], e.clientY - down[1]) > 4) return;
    const r = renderer.domElement.getBoundingClientRect();
    const ray = new THREE.Raycaster();
    ray.setFromCamera(new THREE.Vector2(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1), camera);
    const hit = ray.intersectObjects(mapGroup.children)[0];
    if (!hit) return onPick(null, e);
    let face = hit.faceIndex;
    const owner = hit.object.userData.owners.find((o) => (face -= o.count) < 0);
    onPick({ id: owner?.id, layer: hit.object.userData.layer }, e);
  });

  return {
    draw,
    setBed([w, d]) {
      clear(bed);
      const plate = new THREE.Mesh(new THREE.BoxGeometry(w, d, 2), new THREE.MeshLambertMaterial({ color: "#c9ccd0" }));
      plate.position.z = -1.05;
      const points = [];
      for (let x = -w / 2; x <= w / 2; x += 20) points.push(x, -d / 2, 0, x, d / 2, 0);
      for (let y = -d / 2; y <= d / 2; y += 20) points.push(-w / 2, y, 0, w / 2, y, 0);
      const geometry = new THREE.BufferGeometry();
      geometry.setAttribute("position", new THREE.Float32BufferAttribute(points, 3));
      bed.add(plate, new THREE.LineSegments(geometry, new THREE.LineBasicMaterial({ color: "#9aa0a6" })));
      draw();
    },
    setMap(next, color) {
      layers = next;
      colorOf = color;
      paint();
    },
    recolor(color) {
      colorOf = color;
      paint();
    },
    select(ids) {
      selection = ids;
      paint();
    },
    // `lift` sube el mapa cuando descansa sobre el fondo del marco.
    setFrame(parts, colors, lift) {
      clear(frameGroup);
      parts?.forEach((p, i) => frameGroup.add(mesh(p.positions, p.indices, colors[i])));
      mapGroup.position.z = parts ? lift : 0;
      draw();
    },
    setPlacement({ x, y, rotation }) {
      model.position.set(x, y, 0);
      model.rotation.set(0, 0, (rotation * Math.PI) / 180);
      draw();
    },
    handles(mode) {
      if (mode === "off") gizmo.detach();
      else {
        gizmo.attach(model);
        gizmo.setMode(mode);
        gizmo.showX = gizmo.showY = mode !== "rotate";
        gizmo.showZ = mode === "rotate";
      }
      draw();
    },
    height() {
      const box = new THREE.Box3().setFromObject(model);
      return Number.isFinite(box.max.z) ? box.max.z - box.min.z : 0;
    },
  };
}
