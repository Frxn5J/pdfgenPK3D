import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import {
  assignQuoteToCustomer, createQuote, db, getCategories, getConfig, getCustomer, getDefaultPriceTiers, getJobByQuote, getProductPriceTiers,
  getProducts, getQuote, getQuoteFilaments, getQuoteItemsWithProducts, getQuotePayments, getQuotes, getShipmentByQuote, updateQuoteItemPrintValues,
  updateQuoteIva, updateQuoteMessage, updateQuoteStatus,
} from "../../db/schema";
import { buildQuoteMessage, getShippingSettings, normalizeWhatsappNumber, priceQuote, type PricedProduct } from "../../lib/quote-pricing";
import { effectiveStage } from "../../db/shipments";
import { defineTool, id, round, workHours } from "../util";
import { describeJob } from "./production";

export const QUOTE_STATUSES = ["no_despachado", "despachado", "produccion", "finalizado", "spam"] as const;

const STATUS_HELP =
  "new / no_despachado = recién cotizada, aún sin enviar al cliente (las cotizaciones nuevas nacen como «new»); despachado = cotización enviada, esperando anticipo; " +
  "produccion = anticipo recibido, el pedido se puede planear en las impresoras; finalizado = entregado y liquidado; spam = descartada.";

const productsWithTiers = () => {
  const defaults = getDefaultPriceTiers();
  return getProducts().map((product) => ({
    product,
    priceTiers: product.use_default_pricing ? defaults : getProductPriceTiers(product.id),
  }));
};

export function registerQuoteTools(server: McpServer) {
  defineTool(server, "list_products", {
    title: "Buscar productos del catálogo",
    description:
      "Lista los productos del catálogo con sus escalones de precio por volumen, gramos de filamento y minutos de impresión por pieza. " +
      "Úsala para obtener los product_id antes de crear una cotización.",
    readOnly: true,
    input: {
      query: z.string().optional().describe("Texto a buscar en el nombre o la descripción"),
      category_id: z.coerce.number().int().optional().describe("Filtra por categoría"),
      limit: z.coerce.number().int().min(1).max(200).default(50),
    },
  }, ({ query, category_id, limit }) => {
    const needle = query?.trim().toLowerCase();
    const categories = new Map(getCategories().map((c) => [c.id, c.name]));
    const rows = productsWithTiers()
      .filter(({ product }) => category_id === undefined || product.category_id === category_id)
      .filter(({ product }) => !needle || `${product.name} ${product.description ?? ""}`.toLowerCase().includes(needle))
      .slice(0, limit)
      .map(({ product, priceTiers }) => ({
        id: product.id,
        name: product.name,
        category: product.category_id ? categories.get(product.category_id) ?? null : null,
        filament_grams: product.filament_grams,
        print_time_mins: product.print_time_mins,
        price_tiers: priceTiers.map((t) => ({ from_pieces: t.min_volume, to_pieces: t.max_volume, unit_price: t.price, delivery: t.delivery_time })),
      }));
    return { count: rows.length, products: rows };
  });

  defineTool(server, "get_shipping_and_tax_rules", {
    title: "Reglas de envío e IVA",
    description: "Costos de envío (Estafeta, express, Correos), umbral de envío gratis, IVA y número de WhatsApp que usan las cotizaciones.",
    readOnly: true,
  }, () => {
    const config = getConfig();
    const s = getShippingSettings(config);
    return {
      iva_rate: 0.16,
      iva_applies_only_when: "el cliente requiere factura",
      shipping: {
        provider: s.provider,
        standard: s.price,
        express: s.expressPrice,
        correos: s.correosPrice,
        correos_only_below_pieces: s.correosMaxPieces,
        free_from_pieces: s.freeMinPieces,
      },
      whatsapp: normalizeWhatsappNumber(config.quote_whatsapp_number || "4961266304"),
    };
  });

  defineTool(server, "create_quote", {
    title: "Crear cotización",
    description:
      "Crea una cotización igual que el carrito de la web: el precio unitario sale del escalón que corresponde al TOTAL de piezas del pedido, " +
      "se suma envío y, si requires_invoice, IVA 16%. Con dry_run=true solo calcula y NO guarda nada. " +
      "Si un producto no tiene ningún escalón de precio, esa partida queda «A cotizar» con unit_price null y needs_manual_quote=true.",
    input: {
      customer_name: z.string().min(1).max(200),
      postal_code: z.string().regex(/^\d{4,5}$/, "Código postal de 4 o 5 dígitos"),
      items: z.array(z.object({ product_id: id("ID del producto (ver list_products)"), quantity: z.coerce.number().int().min(1).max(100000) })).min(1).max(200),
      requires_invoice: z.boolean().default(false),
      shipping_method: z.enum(["standard", "express", "correos"]).default("standard"),
      customer_id: z.coerce.number().int().positive().optional().describe("Cliente registrado al que se liga la cotización"),
      dry_run: z.boolean().default(false).describe("true = solo calcular, no guardar"),
    },
  }, ({ customer_name, postal_code, items, requires_invoice, shipping_method, customer_id, dry_run }) => {
    const catalog = new Map(productsWithTiers().map((entry) => [entry.product.id, entry]));
    const merged = new Map<number, PricedProduct>();
    const unknown: number[] = [];
    for (const item of items) {
      const entry = catalog.get(item.product_id);
      if (!entry) { unknown.push(item.product_id); continue; }
      const prev = merged.get(item.product_id);
      merged.set(item.product_id, { ...entry, quantity: (prev?.quantity ?? 0) + item.quantity });
    }
    if (unknown.length) throw new Error(`Productos que no existen en el catálogo: ${unknown.join(", ")}. Usa list_products.`);
    if (customer_id !== undefined && !getCustomer(customer_id)) throw new Error(`No existe el cliente ${customer_id}.`);

    const config = getConfig();
    const priced = priceQuote(config, [...merged.values()], { requiresInvoice: requires_invoice, shippingMethod: shipping_method });
    const common = {
      customerName: customer_name.trim(), postalCode: postal_code, requiresInvoice: requires_invoice, totalPieces: priced.totalPieces,
      lines: priced.lines, subtotal: priced.subtotal, iva: priced.iva, shippingProvider: priced.shipping.provider,
      shippingCost: priced.shipping.cost, grandTotal: priced.grandTotal,
    };
    const totals = {
      total_pieces: priced.totalPieces,
      subtotal: round(priced.subtotal),
      iva: priced.iva,
      shipping: { method: priced.shipping.method, provider: priced.shipping.provider, cost: priced.shipping.cost },
      grand_total: round(priced.grandTotal),
      needs_manual_quote: priced.hasMissingPrice,
    };
    const lines = priced.lines.map((l) => ({ product_id: l.productId, name: l.productName, quantity: l.quantity, unit_price: l.tier ? l.unitPrice : null, subtotal: round(l.subtotal), delivery: l.tier?.delivery_time ?? null }));
    if (dry_run) return { saved: false, totals, lines, message: buildQuoteMessage(common) };

    const quoteId = createQuote({
      customer_name: common.customerName,
      postal_code,
      total_pieces: priced.totalPieces,
      subtotal: priced.subtotal,
      shipping_provider: priced.shipping.provider,
      shipping_cost: priced.shipping.cost,
      shipping_free_threshold: priced.shipping.freeMinPieces,
      iva: priced.iva,
      grand_total: priced.grandTotal,
      whatsapp_number: normalizeWhatsappNumber(config.quote_whatsapp_number || "4961266304"),
      message: buildQuoteMessage(common),
      items: priced.lines.map((l) => ({
        product_id: l.productId, product_name: l.productName, quantity: l.quantity, unit_price: l.unitPrice, subtotal: l.subtotal,
        pricing_min_volume: l.tier?.min_volume ?? null, pricing_max_volume: l.tier?.max_volume ?? null, delivery_time: l.tier?.delivery_time ?? null,
      })),
    });
    const message = buildQuoteMessage({ ...common, quoteId });
    updateQuoteMessage(quoteId, message);
    if (customer_id !== undefined) assignQuoteToCustomer(quoteId, customer_id);
    return { saved: true, quote_id: quoteId, totals, lines, message };
  });

  defineTool(server, "list_quotes", {
    title: "Listar cotizaciones",
    description: `Cotizaciones recientes, de la más nueva a la más vieja. Estados: ${STATUS_HELP}`,
    readOnly: true,
    input: {
      status: z.enum([...QUOTE_STATUSES, "todos"]).default("todos"),
      search: z.string().optional().describe("Texto en el nombre del cliente o el folio"),
      limit: z.coerce.number().int().min(1).max(200).default(30),
    },
  }, ({ status, search, limit }) => {
    const needle = search?.trim().toLowerCase();
    const rows = getQuotes(1000)
      .filter((q) => status === "todos" || q.status === status || (status === "no_despachado" && q.status === "new"))
      .filter((q) => !needle || q.customer_name.toLowerCase().includes(needle) || String(q.id) === needle.replace(/^#/, ""))
      .slice(0, limit)
      .map((q) => ({ id: q.id, customer: q.customer_name, status: q.status, pieces: q.total_pieces, grand_total: q.grand_total, created_at: q.created_at }));
    return { count: rows.length, quotes: rows };
  });

  defineTool(server, "get_quote", {
    title: "Ver una cotización completa",
    description: "Detalle de una cotización: partidas (con gramos y minutos por pieza), filamento reservado, pagos, plan de impresión, envío y mensaje de WhatsApp.",
    readOnly: true,
    input: { quote_id: id("Folio de la cotización") },
  }, ({ quote_id }) => {
    const quote = getQuote(quote_id);
    if (!quote) throw new Error(`No existe la cotización #${quote_id}.`);
    const hours = workHours();
    const job = getJobByQuote(quote_id);
    const shipment = getShipmentByQuote(quote_id);
    const customer = quote.customer_id ? getCustomer(quote.customer_id) : null;
    return {
      quote: { ...quote, message: undefined },
      customer: customer && { id: customer.id, name: customer.name, whatsapp: customer.whatsapp, email: customer.email },
      items: getQuoteItemsWithProducts(quote_id).map((i) => ({
        item_id: i.id,
        product_id: i.product_id,
        name: i.product_name,
        quantity: i.quantity,
        unit_price: i.unit_price,
        subtotal: i.subtotal,
        grams_per_piece: i.override_filament_grams ?? i.product_filament_grams ?? null,
        minutes_per_piece: i.override_print_time_mins ?? i.product_print_time_mins ?? null,
      })),
      filaments_reserved: getQuoteFilaments(quote_id).map((f) => ({ filament_id: f.filament_id, color: f.color, grams: f.grams_used })),
      payments: getQuotePayments(quote_id),
      production: job ? describeJob(job, hours) : null,
      shipment: shipment && { carrier: shipment.carrier, guide: shipment.tracking_number, stage: effectiveStage(shipment), delivered_at: shipment.delivered_at, status: shipment.status_text },
      whatsapp_message: quote.message,
    };
  });

  defineTool(server, "set_quote_status", {
    title: "Cambiar estado de una cotización",
    description: `Cambia el estado de una cotización. ${STATUS_HELP} Solo en «produccion» el pedido cuenta en el cronograma de las impresoras.`,
    input: { quote_id: id("Folio"), status: z.enum(QUOTE_STATUSES) },
  }, ({ quote_id, status }) => {
    if (!getQuote(quote_id)) throw new Error(`No existe la cotización #${quote_id}.`);
    updateQuoteStatus(quote_id, status);
    return { quote_id, status };
  });

  defineTool(server, "set_quote_invoice", {
    title: "Agregar o quitar IVA",
    description: "Activa o quita el IVA (16% sobre el subtotal) de una cotización ya creada y recalcula el total.",
    input: { quote_id: id("Folio"), requires_invoice: z.boolean() },
  }, ({ quote_id, requires_invoice }) => {
    if (!getQuote(quote_id)) throw new Error(`No existe la cotización #${quote_id}.`);
    updateQuoteIva(quote_id, requires_invoice);
    const q = getQuote(quote_id)!;
    return { quote_id, iva: q.iva, grand_total: q.grand_total };
  });

  defineTool(server, "set_item_print_values", {
    title: "Fijar gramos y minutos de una partida",
    description:
      "Sobrescribe, solo en esta cotización, los gramos de filamento y los minutos de impresión por PIEZA de una partida. " +
      "Hace falta cuando el producto no tiene esos datos y se quiere planear sin pedir los minutos por placa. Manda null para volver al valor del producto.",
    input: {
      item_id: id("item_id de la partida (ver get_quote)"),
      grams_per_piece: z.number().min(0).nullable(),
      minutes_per_piece: z.number().min(0).nullable(),
    },
  }, ({ item_id, grams_per_piece, minutes_per_piece }) => {
    if (!db.query(`SELECT 1 FROM quote_items WHERE id = ?`).get(item_id)) throw new Error(`No existe la partida ${item_id}.`);
    updateQuoteItemPrintValues(item_id, grams_per_piece, minutes_per_piece === null ? null : Math.round(minutes_per_piece));
    return { item_id, grams_per_piece, minutes_per_piece };
  });
}
