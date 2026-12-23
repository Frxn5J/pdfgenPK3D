// Cálculo de cotizaciones: precio por volumen, envío, IVA y mensaje de WhatsApp.
// Es la única fuente de estas reglas: la usan tanto la web pública (/api/quotes)
// como el servidor MCP, para que ambos cotizan exactamente igual.

export const currency = new Intl.NumberFormat("es-MX", { style: "currency", currency: "MXN" });

export const normalizeWhatsappNumber = (value: string) => {
  const digits = value.replace(/\D/g, "");
  if (digits.length === 10) return `52${digits}`;
  return digits || "524961266304";
};

export const numberConfig = (value: unknown, fallback: number) => {
  const parsed = Number.parseFloat(String(value ?? ""));
  return Number.isFinite(parsed) ? parsed : fallback;
};

export const integerConfig = (value: unknown, fallback: number) => {
  const parsed = Number.parseInt(String(value ?? ""), 10);
  return Number.isFinite(parsed) ? parsed : fallback;
};

export const getShippingSettings = (config: Record<string, string>) => {
  const freeMinPieces = integerConfig(config.free_shipping_min_pieces, 501);
  const correosMaxPieces = integerConfig(config.shipping_correos_max_pieces, 200);
  return {
    provider: String(config.shipping_provider || "Estafeta").trim() || "Estafeta",
    price: Math.max(0, numberConfig(config.shipping_price, 150)),
    expressPrice: Math.max(0, numberConfig(config.shipping_express_price, 300)),
    correosPrice: Math.max(0, numberConfig(config.shipping_correos_price, 50)),
    correosMaxPieces: correosMaxPieces > 0 ? correosMaxPieces : null,
    freeMinPieces: freeMinPieces > 0 ? freeMinPieces : null,
  };
};

export type ShippingMethod = "standard" | "express" | "correos";

export const normalizeShippingMethod = (value: unknown): ShippingMethod =>
  value === "express" || value === "correos" ? value : "standard";

export const shippingMethodLabel = (settings: ReturnType<typeof getShippingSettings>, method: ShippingMethod) =>
  method === "express" ? `${settings.provider} Express` : method === "correos" ? "Correos de México" : settings.provider;

export const shippingForPieces = (config: Record<string, string>, totalPieces: number, method: unknown = "standard") => {
  const settings = getShippingSettings(config);
  const requested = normalizeShippingMethod(method);
  const correosAllowed = settings.correosMaxPieces == null || totalPieces < settings.correosMaxPieces;
  const effective: ShippingMethod = requested === "correos" && !correosAllowed ? "standard" : requested;
  const base = effective === "express" ? settings.expressPrice : effective === "correos" ? settings.correosPrice : settings.price;
  const cost = settings.freeMinPieces && totalPieces >= settings.freeMinPieces ? 0 : base;
  return { ...settings, method: effective, provider: shippingMethodLabel(settings, effective), cost };
};

export const tierForQuantity = <T extends { min_volume: number; max_volume: number | null }>(tiers: T[], totalPieces: number) => {
  const sorted = [...tiers].sort((a, b) => a.min_volume - b.min_volume);
  if (sorted.length === 0) return null;
  const inRange = sorted.find((tier) => totalPieces >= tier.min_volume && (!tier.max_volume || totalPieces <= tier.max_volume));
  if (inRange) return inRange;
  // Fuera de rango por arriba (501+ con max null se cotiza): no hay precio cerrado.
  const last = sorted[sorted.length - 1]!;
  if (!last.max_volume && totalPieces > last.min_volume) return null;
  return sorted[0]!;
};

export type QuoteLine = {
  productId: number;
  productName: string;
  quantity: number;
  unitPrice: number;
  subtotal: number;
  tier: { min_volume: number; max_volume: number | null; delivery_time: string } | null;
};

export const IVA_RATE = 0.16;
export const roundMoney = (value: number) => Math.round(value * 100) / 100;

export interface PricedProduct {
  product: { id: number; name: string };
  priceTiers: { min_volume: number; max_volume: number | null; price: number; delivery_time: string }[];
  quantity: number;
}

/** Precio de un pedido completo: el escalón se elige con el total de piezas, no por producto. */
export function priceQuote(config: Record<string, string>, selected: PricedProduct[], opts: { requiresInvoice?: boolean; shippingMethod?: unknown } = {}) {
  const totalPieces = selected.reduce((sum, item) => sum + item.quantity, 0);
  const lines: QuoteLine[] = selected.map(({ product, priceTiers, quantity }) => {
    const tier = tierForQuantity(priceTiers, totalPieces);
    const unitPrice = tier ? Number(tier.price) : 0;
    return {
      productId: product.id,
      productName: product.name,
      quantity,
      unitPrice,
      subtotal: unitPrice * quantity,
      tier: tier ? { min_volume: tier.min_volume, max_volume: tier.max_volume, delivery_time: tier.delivery_time } : null,
    };
  });
  const subtotal = lines.reduce((sum, line) => sum + line.subtotal, 0);
  const iva = opts.requiresInvoice ? roundMoney(subtotal * IVA_RATE) : 0;
  const shipping = shippingForPieces(config, totalPieces, opts.shippingMethod);
  const grandTotal = subtotal + iva + shipping.cost;
  return { totalPieces, lines, subtotal, iva, shipping, grandTotal, hasMissingPrice: lines.some((line) => !line.tier) };
}

export const buildQuoteMessage = (input: {
  quoteId?: number;
  customerName: string;
  postalCode: string;
  requiresInvoice?: boolean;
  totalPieces: number;
  lines: QuoteLine[];
  subtotal: number;
  iva?: number;
  shippingProvider: string;
  shippingCost: number;
  grandTotal: number;
}) => {
  const hasMissingPrice = input.lines.some((line) => !line.tier);
  const lines = input.lines.map((line, index) => {
    const unit = line.tier ? currency.format(line.unitPrice) : "A cotizar";
    const subtotal = line.tier ? currency.format(line.subtotal) : "A cotizar";
    const delivery = line.tier?.delivery_time ? ` · Entrega: ${line.tier.delivery_time}` : "";
    return `${index + 1}. ${line.productName} - ${line.quantity} piezas - ${unit} c/u - ${subtotal}${delivery}`;
  }).join("\n");
  const ivaLine = input.requiresInvoice ? `IVA (16%): ${hasMissingPrice ? "A cotizar" : currency.format(input.iva || 0)}\n` : "";
  const ivaNote = input.requiresInvoice
    ? "Precios unitarios antes de IVA. Total con IVA del 16% incluido.\n"
    : "Precios antes de IVA. Sin factura no se suma IVA.\n";

  return `Hola PIXKEY3D, quiero cotizar este pedido:\n\n${input.quoteId ? `Folio: #${input.quoteId}\n` : ""}Nombre: ${input.customerName}\nCódigo postal: ${input.postalCode}${input.requiresInvoice ? "\nRequiere factura: Sí" : ""}\n\nProductos (precios antes de IVA):\n${lines}\n\nTotal de piezas: ${input.totalPieces}\nSubtotal estimado (antes de IVA): ${hasMissingPrice ? "A cotizar" : currency.format(input.subtotal)}\n${ivaLine}${ivaNote}Envío estimado (${input.shippingProvider}): ${input.shippingCost > 0 ? currency.format(input.shippingCost) : "Gratis"}\nTotal estimado: ${hasMissingPrice ? "A cotizar" : currency.format(input.grandTotal)}\n\nQuedo pendiente de la cotización final con envío.`;
};
