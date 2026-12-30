// Cámara de realidad aumentada para Android (WebXR): primero se busca la superficie,
// y el cliente decide cuándo y dónde poner la pieza. iPhone usa el visor de Apple.
import * as THREE from "three";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { createSurface } from "./surface.js";

const $ = (id) => document.getElementById(id);

export async function setupAR(url, onError) {
  if (!(await navigator.xr?.isSessionSupported("immersive-ar").catch(() => false))) return false;

  const overlay = $("xr"), text = $("xr-text"), put = $("xr-place"), again = $("xr-again");
  // El modelo se baja antes: pedir la cámara tiene que pasar en el mismo toque del botón.
  const model = (await new GLTFLoader().loadAsync(url)).scene;
  const size = new THREE.Box3().setFromObject(model).getSize(new THREE.Vector3());
  const radius = THREE.MathUtils.clamp(Math.max(size.x, size.z) * 0.6, 0.04, 0.3);

  const scene = new THREE.Scene();
  const light = new THREE.DirectionalLight(0xffffff, 1.6);
  light.position.set(1, 3, 2);
  scene.add(new THREE.HemisphereLight(0xffffff, 0x777777, 2), light);

  const reticle = new THREE.Mesh(
    new THREE.RingGeometry(radius * 0.85, radius, 48).rotateX(-Math.PI / 2),
    new THREE.MeshBasicMaterial({ color: 0xffffff }),
  );
  reticle.matrixAutoUpdate = false;
  const holder = new THREE.Group(), turn = new THREE.Group();
  turn.add(model);
  holder.add(turn);
  scene.add(reticle, holder);

  const renderer = new THREE.WebGLRenderer({ alpha: true, antialias: true });
  renderer.xr.enabled = true;
  renderer.xr.setReferenceSpaceType("local");
  // Menos pixeles: en teléfonos modestos el seguimiento mejora si el dibujo pesa poco.
  renderer.xr.setFramebufferScaleFactor(0.7);
  const camera = new THREE.PerspectiveCamera();
  const surface = createSurface();

  let session = null, placed = false, wanted = false, anchor = null, since = 0;

  const say = (message) => {
    if (text.textContent !== message) text.textContent = message;
  };

  function search() {
    placed = false;
    wanted = false;
    anchor?.delete?.();
    anchor = null;
    holder.visible = false;
    surface.reset();
    since = performance.now();
    put.hidden = false;
    put.disabled = true;
    again.hidden = true;
  }

  function frame(source, xrFrame) {
    const space = renderer.xr.getReferenceSpace();
    const viewer = xrFrame.getViewerPose(space);
    if (!viewer) return say("Mueve el teléfono despacio.");

    if (placed) {
      // El ancla corrige el punto cuando el teléfono entiende mejor el cuarto.
      const pose = anchor && xrFrame.trackedAnchors?.has(anchor) && xrFrame.getPose(anchor.anchorSpace, space);
      if (pose) holder.position.copy(pose.transform.position);
    } else {
      const hit = source && xrFrame.getHitTestResults(source)[0];
      const pose = hit?.getPose(space);
      const { x, y, z } = viewer.transform.position;
      const point = pose && [pose.transform.position.x, pose.transform.position.y, pose.transform.position.z];
      const found = surface.update([x, y, z], point, pose ? pose.transform.matrix[5] : 0);
      const ready = found.state === "ready";

      reticle.visible = Boolean(pose);
      if (pose) reticle.matrix.fromArray(pose.transform.matrix);
      reticle.material.color.set(ready ? 0x22c55e : 0xffffff);
      put.disabled = !ready;

      const cm = found.distance ? Math.round(found.distance * 20) * 5 : 0;
      if (ready) say(`Superficie a ${cm} cm. Si es tu mesa, toca "Colocar aquí".`);
      else if (found.state === "searching" && performance.now() - since > 12000) say("¿No la encuentra? Prende más luz o pon una revista o un papel con dibujos sobre la mesa.");
      else if (found.state === "searching") say("Apunta a la mesa y mueve el teléfono despacio, de lado a lado.");
      else say("Sigue moviendo despacio, con el círculo sobre la mesa.");

      if (wanted && ready) {
        placed = true;
        holder.position.copy(pose.transform.position);
        holder.visible = true;
        reticle.visible = false;
        put.hidden = true;
        again.hidden = false;
        say("Listo, a tamaño real. Arrastra el dedo para girarlo.");
        hit.createAnchor?.().then((a) => (placed ? (anchor = a) : a.delete()), () => {});
      }
      wanted = false;
    }
    renderer.render(scene, camera);
  }

  put.addEventListener("click", () => (wanted = true));
  again.addEventListener("click", search);
  $("xr-exit").addEventListener("click", () => session?.end());

  let dragX = null;
  overlay.addEventListener("pointerdown", (e) => (dragX = e.clientX));
  overlay.addEventListener("pointerup", () => (dragX = null));
  overlay.addEventListener("pointermove", (e) => {
    if (dragX === null) return;
    turn.rotation.y += (e.clientX - dragX) * 0.012;
    dragX = e.clientX;
  });

  async function start() {
    if (session) return;
    overlay.hidden = false;
    try {
      session = await navigator.xr.requestSession("immersive-ar", {
        requiredFeatures: ["hit-test", "dom-overlay"],
        optionalFeatures: ["anchors"],
        domOverlay: { root: overlay },
      });
      session.addEventListener("end", () => {
        session = null;
        anchor = null;
        overlay.hidden = true;
        renderer.setAnimationLoop(null);
      });
      await renderer.xr.setSession(session);
      const viewerSpace = await session.requestReferenceSpace("viewer");
      const source = await session.requestHitTestSource({ space: viewerSpace });
      turn.rotation.y = 0;
      search();
      renderer.setAnimationLoop((_, xrFrame) => xrFrame && frame(source, xrFrame));
    } catch {
      session?.end();
      overlay.hidden = true;
      onError("No se pudo abrir la cámara. Acepta el permiso e inténtalo otra vez.");
    }
  }

  $("xr-start").addEventListener("click", start);
  return true;
}
