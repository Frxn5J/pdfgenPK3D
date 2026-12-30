// Panel "Links de realidad aumentada": lee el archivo en el navegador, lo convierte a GLB y lo publica.
import { unzipSync } from "/vendor/three/examples/jsm/libs/fflate.module.js";
import { bounds, read3MF, readSTL, rotate, simplify, toGLB } from "./model.js";

const $ = (id) => document.getElementById(id);
const make = (tag, props = {}, ...children) => {
  const el = Object.assign(document.createElement(tag), props);
  el.append(...children);
  return el;
};
const filaments = JSON.parse($("ar-filaments").textContent);

let parts = [], hidden = new Set(), colors = new Map(), turns = [0, 0];
let glb = null, previewUrl = "", isStl = false;

const say = (text, error = false) => {
  $("ar-status").textContent = text;
  $("ar-status").className = error ? "text-sm text-red-700" : "text-sm text-gray-600";
};

function render() {
  const visible = parts.filter((p) => !hidden.has(p.object));
  glb = null;
  $("ar-create").disabled = true;
  if (!visible.length) return say("Deja marcada al menos una pieza.", true);
  const turned = rotate(visible.map((p) => ({ ...p, color: colors.get(p.color) })), ...turns);
  glb = toGLB(turned);
  URL.revokeObjectURL(previewUrl);
  previewUrl = URL.createObjectURL(new Blob([glb], { type: "model/gltf-binary" }));
  $("ar-preview").src = previewUrl;
  const [x, y, z] = bounds(turned).size.map((v) => (v / 10).toFixed(1));
  $("ar-size").textContent = `${x} × ${y} cm, ${z} cm de alto`;
  $("ar-create").disabled = false;
  say("");
}

function controls() {
  const objects = [...new Set(parts.map((p) => p.object))];
  $("ar-objects-box").hidden = objects.length < 2;
  $("ar-objects").replaceChildren(...objects.map((name) => {
    const check = make("input", { type: "checkbox", checked: true });
    check.addEventListener("change", () => {
      check.checked ? hidden.delete(name) : hidden.add(name);
      render();
    });
    return make("label", { className: "flex items-center gap-2 text-sm" }, check, name);
  }));

  $("ar-colors").replaceChildren(...[...colors.keys()].map((original, i) => {
    const input = make("input", { type: "color", value: colors.get(original), className: "h-9 w-12 shrink-0 cursor-pointer" });
    const select = make("select", { className: "min-w-0 flex-1 rounded border border-gray-300 p-2 text-sm" },
      make("option", { value: "", textContent: "Elegir de mis filamentos…" }),
      ...filaments.map((f) => make("option", { value: f.color_hex, textContent: f.name })));
    input.setAttribute("aria-label", `Color ${i + 1}`);
    select.setAttribute("aria-label", `Filamento para el color ${i + 1}`);
    const apply = (value) => {
      colors.set(original, value);
      input.value = value;
      render();
    };
    input.addEventListener("change", () => apply(input.value));
    select.addEventListener("change", () => select.value && apply(select.value));
    return make("div", { className: "flex items-center gap-2" }, input, select);
  }));
}

$("ar-file").addEventListener("change", async () => {
  const file = $("ar-file").files[0];
  if (!file) return;
  $("ar-result").hidden = true;
  $("ar-editor").hidden = true;
  say("Leyendo el archivo…");
  try {
    const bytes = new Uint8Array(await file.arrayBuffer());
    // Deja pintar el aviso antes de ponerse a calcular.
    await new Promise((done) => setTimeout(done, 30));
    isStl = /\.stl$/i.test(file.name);
    if (!isStl && !/\.3mf$/i.test(file.name)) throw new Error("Sube un archivo .stl o .3mf.");
    parts = simplify(isStl ? readSTL(bytes, filaments[0]?.color_hex) : read3MF(bytes, unzipSync));
    hidden = new Set();
    turns = [0, 0];
    colors = new Map(parts.map((p) => [p.color, p.color]));
    if (!$("ar-name").value) $("ar-name").value = file.name.replace(/(\.gcode)?\.(stl|3mf)$/i, "");
    $("ar-editor").hidden = false;
    controls();
    render();
  } catch (error) {
    say(error.message || "No se pudo leer el archivo.", true);
  }
});

$("ar-turn-x").addEventListener("click", () => { turns[0]++; render(); });
$("ar-turn-y").addEventListener("click", () => { turns[1]++; render(); });

const share = (url, name) => `https://wa.me/?text=${encodeURIComponent(`Mira en tu mesa cómo va a quedar "${name}": ${url}`)}`;

async function copy(url, button) {
  try {
    await navigator.clipboard.writeText(url);
    button.textContent = "Copiado";
  } catch {
    prompt("Copia el link:", url);
  }
}

$("ar-create").addEventListener("click", async () => {
  if (!glb) return;
  const name = $("ar-name").value.trim() || "Modelo";
  const form = new FormData();
  form.set("name", name);
  form.set("model", new File([glb], "modelo.glb", { type: "model/gltf-binary" }));
  $("ar-create").disabled = true;
  say("Subiendo…");
  try {
    const res = await fetch("/admin/herramientas/ar", { method: "POST", body: form });
    // Con la sesión vencida el panel redirige al login y fetch lo vería como un 200.
    if (res.redirected) throw new Error("Tu sesión venció: vuelve a entrar.");
    if (!res.ok) throw new Error(await res.text());
    const url = new URL((await res.json()).path, location.origin).href;
    $("ar-link").value = url;
    $("ar-open").href = url;
    $("ar-whatsapp").href = share(url, name);
    $("ar-copy").textContent = "Copiar";
    $("ar-result").hidden = false;
    say("Link creado.");
    addRow(url, name);
  } catch (error) {
    say(error.message || "No se pudo crear el link.", true);
  }
  $("ar-create").disabled = false;
});

$("ar-copy").addEventListener("click", () => copy($("ar-link").value, $("ar-copy")));

// ── Links ya creados ───────────────────────────────────────────────────────

function wire(row) {
  const url = new URL(row.dataset.path, location.origin).href;
  row.querySelector("[data-open]").href = url;
  row.querySelector("[data-whatsapp]").href = share(url, row.dataset.name);
  row.querySelector("[data-copy]").addEventListener("click", (e) => copy(url, e.currentTarget));
  row.querySelector("[data-delete]").addEventListener("click", async () => {
    if (!confirm(`¿Borrar "${row.dataset.name}"? El link que mandaste dejará de funcionar.`)) return;
    const res = await fetch(`/admin/herramientas/ar/${row.dataset.id}`, { method: "DELETE" });
    res.ok && !res.redirected ? row.remove() : say("No se pudo borrar.", true);
  });
}

function addRow(url, name) {
  const row = $("ar-row").content.firstElementChild.cloneNode(true);
  const path = new URL(url).pathname;
  Object.assign(row.dataset, { path, name, id: path.split("/").pop() });
  row.querySelector("[data-title]").textContent = name;
  wire(row);
  $("ar-list").prepend(row);
  $("ar-empty")?.remove();
}

document.querySelectorAll("#ar-list > li[data-id]").forEach(wire);
