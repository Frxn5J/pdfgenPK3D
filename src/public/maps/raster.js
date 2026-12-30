// Texto y SVG a geometría: se pintan en un canvas y se leen sus pixeles.

function read(canvas) {
  const { width: w, height: h } = canvas;
  const rgba = canvas.getContext("2d").getImageData(0, 0, w, h).data;
  const mask = new Uint8Array(w * h);
  for (let i = 0; i < mask.length; i++) mask[i] = rgba[i * 4 + 3] > 127 ? 1 : 0;
  return { w, h, mask };
}

// Un rectángulo por cada tramo continuo de pixeles, con la Y hacia arriba.
export function rects({ w, h, mask }) {
  const out = [];
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      if (!mask[y * w + x]) continue;
      const start = x;
      while (x < w && mask[y * w + x]) x++;
      const top = h - y, bottom = top - 1.02; // leve traslape para que se unan
      out.push([[start, bottom], [x, bottom], [x, top], [start, top]]);
    }
  }
  return out;
}

export function textRaster(text) {
  const canvas = document.createElement("canvas");
  const font = "800 96px system-ui, sans-serif";
  const context = canvas.getContext("2d");
  context.font = font;
  canvas.width = Math.min(3000, Math.ceil(context.measureText(text).width) + 24);
  canvas.height = 140;
  context.font = font;
  context.textBaseline = "middle";
  context.fillText(text, 12, 70);
  return read(canvas);
}

export async function svgRaster(svgText, size = 320) {
  const doc = new DOMParser().parseFromString(svgText, "image/svg+xml");
  const svg = doc.documentElement;
  if (svg.nodeName !== "svg") throw new Error("El archivo no es un SVG válido.");
  const box = (svg.getAttribute("viewBox") ?? "").split(/[\s,]+/).map(Number);
  const w = box[2] || parseFloat(svg.getAttribute("width")) || 100;
  const h = box[3] || parseFloat(svg.getAttribute("height")) || 100;
  if (!box[2]) svg.setAttribute("viewBox", `0 0 ${w} ${h}`);
  const scale = size / Math.max(w, h);
  svg.setAttribute("width", String(w * scale));
  svg.setAttribute("height", String(h * scale));
  const url = URL.createObjectURL(new Blob([new XMLSerializer().serializeToString(svg)], { type: "image/svg+xml" }));
  try {
    const image = new Image();
    image.src = url;
    await image.decode();
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(w * scale));
    canvas.height = Math.max(1, Math.round(h * scale));
    canvas.getContext("2d").drawImage(image, 0, 0, canvas.width, canvas.height);
    const result = read(canvas);
    if (!result.mask.some(Boolean)) throw new Error("El SVG no tiene nada dibujado.");
    return result;
  } finally {
    URL.revokeObjectURL(url);
  }
}

// Polígonos centrados cuyo lado mayor mide 1.
export function unitPolygons(raster) {
  const list = rects(raster);
  const points = list.flat();
  const xs = points.map((p) => p[0]), ys = points.map((p) => p[1]);
  const [x0, x1] = xs.reduce(([a, b], v) => [Math.min(a, v), Math.max(b, v)], [Infinity, -Infinity]);
  const [y0, y1] = ys.reduce(([a, b], v) => [Math.min(a, v), Math.max(b, v)], [Infinity, -Infinity]);
  const span = Math.max(x1 - x0, y1 - y0) || 1;
  return list.map((r) => r.map(([x, y]) => [(x - (x0 + x1) / 2) / span, (y - (y0 + y1) / 2) / span]));
}
