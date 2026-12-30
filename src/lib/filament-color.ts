// Color de filamento: familia para agrupar el menú de clientes.

export const MATERIALS = ["PLA", "PLA+", "PETG", "ABS", "ASA", "TPU"] as const;

export const COLOR_FAMILIES = [
  "Blanco", "Gris", "Negro", "Rojo", "Rosa", "Naranja", "Amarillo", "Verde", "Azul", "Morado", "Café y beige",
] as const;

export type ColorFamily = (typeof COLOR_FAMILIES)[number];

export const isHexColor = (value: string) => /^#[0-9a-f]{6}$/i.test(value);

export const colorFamily = (hex: string): ColorFamily => {
  const [r = 0, g = 0, b = 0] = [1, 3, 5].map((i) => Number.parseInt(hex.slice(i, i + 2), 16) / 255);
  const max = Math.max(r, g, b);
  const chroma = max - Math.min(r, g, b);
  const light = max - chroma / 2;
  if (max < 0.22) return "Negro";
  if (chroma < 0.12) return light > 0.75 ? "Blanco" : light < 0.25 ? "Negro" : "Gris";
  const sector = max === r ? ((g - b) / chroma + 6) % 6 : max === g ? (b - r) / chroma + 2 : (r - g) / chroma + 4;
  const hue = sector * 60;
  if (hue < 15 || hue >= 345) return light > 0.65 ? "Rosa" : "Rojo";
  if (hue < 45) return light < 0.4 || (light > 0.6 && chroma < 0.4) ? "Café y beige" : "Naranja";
  if (hue < 70) return light > 0.65 && chroma < 0.35 ? "Café y beige" : "Amarillo";
  if (hue < 165) return "Verde";
  if (hue < 255) return "Azul";
  if (hue < 290) return "Morado";
  return "Rosa";
};
