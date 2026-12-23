import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import {
  assignQuoteToCustomer, createCustomer, createFilament, createPayment, createPrinter, customerStatus, db, getCustomer, getFilaments, getFinancialSummary,
  getPayments, getPrinters, getQuote, getShipmentByQuote, getShipmentEvents, isValidEmail, listCustomers, saveShipment, setManualStage, updateQuoteStatus,
} from "../../db/schema";
import { effectiveStage } from "../../db/shipments";
import { CHECKPOINTS, formatGuide } from "../../lib/tracking";
import { QUOTE_STATUSES } from "./quotes";
import { defineTool, id, round } from "../util";

const today = () => new Date().toISOString().slice(0, 10);
const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Fecha AAAA-MM-DD");

const describeShipment = (quoteId: number) => {
  const s = getShipmentByQuote(quoteId);
  if (!s) return null;
  const stage = effectiveStage(s);
  return {
    quote_id: quoteId,
    carrier: s.carrier,
    guide: formatGuide(s.tracking_number),
    stage,
    stage_name: CHECKPOINTS[stage] ?? null,
    manual_stage: s.manual_stage,
    delivered_at: s.delivered_at,
    status_text: s.status_text,
    last_checked_at: s.last_checked_at,
    last_error: s.last_error,
    events: getShipmentEvents(s.id).map((e) => ({ when: e.at_text, label: e.label })),
  };
};

export function registerBusinessTools(server: McpServer) {
  // ── Impresoras y filamentos ────────────────────────────────────────────────
  defineTool(server, "list_printers", {
    title: "Listar impresoras",
    description: "Impresoras registradas con su costo de operación. Sus id se usan para planear producción.",
    readOnly: true,
  }, () => ({ printers: getPrinters() }));

  defineTool(server, "list_filaments", {
    title: "Listar filamentos e inventario",
    description: "Colores de filamento con precio por kilo y gramos en inventario (puede ser negativo si se sobre-asignó).",
    readOnly: true,
  }, () => ({ filaments: getFilaments().map((f) => ({ id: f.id, color: f.color, price_per_kg: f.price_per_kg, stock_grams: round(f.stock_grams, 1) })) }));

  defineTool(server, "create_printer", {
    title: "Dar de alta una impresora",
    description: "Registra una impresora nueva. monthly_cost y prints_per_month sirven para repartir su costo fijo entre las impresiones.",
    input: {
      name: z.string().min(1).max(80),
      power_cost_per_hour: z.number().min(0).default(0),
      monthly_cost: z.number().min(0).default(0),
      prints_per_month: z.number().min(1).default(1),
    },
  }, ({ name, power_cost_per_hour, monthly_cost, prints_per_month }) => {
    createPrinter(name.trim(), power_cost_per_hour, monthly_cost, prints_per_month);
    return { printers: getPrinters() };
  });

  defineTool(server, "create_filament", {
    title: "Dar de alta un filamento",
    description: "Registra un color de filamento con su precio por kilo y los gramos que hay en inventario.",
    input: { color: z.string().min(1).max(80), price_per_kg: z.number().min(0), stock_grams: z.number().min(0).default(0) },
  }, ({ color, price_per_kg, stock_grams }) => {
    createFilament(color.trim(), price_per_kg, stock_grams);
    return { filaments: getFilaments() };
  });

  // ── Clientes ───────────────────────────────────────────────────────────────
  defineTool(server, "list_customers", {
    title: "Listar clientes",
    description: "Clientes registrados con su número de cotizaciones y cuántas están en producción.",
    readOnly: true,
    input: { search: z.string().optional().describe("Texto en nombre, correo o WhatsApp"), limit: z.coerce.number().int().min(1).max(200).default(50) },
  }, ({ search, limit }) => {
    const needle = search?.trim().toLowerCase();
    const rows = listCustomers()
      .filter((c) => !needle || `${c.name} ${c.email ?? ""} ${c.whatsapp ?? ""}`.toLowerCase().includes(needle))
      .slice(0, limit)
      .map((c) => ({ id: c.id, name: c.name, whatsapp: c.whatsapp, email: c.email, postal_code: c.postal_code, status: customerStatus(c), quotes: c.quote_count, in_production: c.active_count }));
    return { count: rows.length, customers: rows };
  });

  defineTool(server, "create_customer", {
    title: "Crear un cliente",
    description: "Da de alta un cliente. El correo no puede repetirse.",
    input: {
      name: z.string().min(1).max(120),
      whatsapp: z.string().max(30).optional(),
      email: z.string().max(120).optional(),
      postal_code: z.string().max(10).optional(),
    },
  }, (input) => {
    if (input.email && !isValidEmail(input.email.trim().toLowerCase())) throw new Error("El correo no es válido.");
    const customer = createCustomer(input);
    return { id: customer.id, name: customer.name, whatsapp: customer.whatsapp, email: customer.email };
  });

  defineTool(server, "assign_quote_to_customer", {
    title: "Ligar una cotización a un cliente",
    description: "Asocia una cotización con un cliente registrado (customer_id=null la desliga). El cliente la verá en su portal.",
    input: { quote_id: id("Folio"), customer_id: z.coerce.number().int().positive().nullable() },
  }, ({ quote_id, customer_id }) => {
    if (!getQuote(quote_id)) throw new Error(`No existe la cotización #${quote_id}.`);
    if (customer_id !== null && !getCustomer(customer_id)) throw new Error(`No existe el cliente ${customer_id}.`);
    assignQuoteToCustomer(quote_id, customer_id);
    return { quote_id, customer_id };
  });

  // ── Pagos y finanzas ───────────────────────────────────────────────────────
  defineTool(server, "register_payment", {
    title: "Registrar un pago de una cotización",
    description:
      "Registra un pago (anticipo, liquidación u otro) contra una cotización. Opcionalmente cambia su estado en el mismo paso: " +
      "lo normal es set_status=produccion al recibir el anticipo y finalizado al liquidar.",
    input: {
      quote_id: id("Folio"),
      amount: z.number().positive(),
      payment_method: z.string().min(1).max(40).default("transferencia"),
      reference: z.string().max(120).optional(),
      date: isoDate.optional().describe("Por defecto hoy"),
      notes: z.string().max(200).optional().describe("Por ejemplo «Anticipo» o «Liquidación»"),
      set_status: z.enum(QUOTE_STATUSES).optional(),
    },
  }, ({ quote_id, amount, payment_method, reference, date, notes, set_status }) => {
    const quote = getQuote(quote_id);
    if (!quote) throw new Error(`No existe la cotización #${quote_id}.`);
    createPayment({ quote_id, amount, payment_method, reference, date: date ?? today(), notes });
    if (set_status) updateQuoteStatus(quote_id, set_status);
    const paid = db.query<{ total: number | null }, [number]>(`SELECT SUM(amount) AS total FROM payments WHERE quote_id = ?`).get(quote_id)?.total ?? 0;
    return { quote_id, status: set_status ?? quote.status, paid_total: round(paid), grand_total: quote.grand_total, balance: round(quote.grand_total - paid) };
  });

  defineTool(server, "list_payments", {
    title: "Listar pagos",
    description: "Pagos registrados, opcionalmente en un rango de fechas.",
    readOnly: true,
    input: { from: isoDate.optional(), to: isoDate.optional(), limit: z.coerce.number().int().min(1).max(500).default(50) },
  }, ({ from, to, limit }) => ({ payments: getPayments({ from, to, limit }) }));

  defineTool(server, "get_financial_summary", {
    title: "Resumen financiero",
    description: "Ingresos, gastos, costo de producción, utilidad neta, pedidos pagados y por cobrar, en un rango de fechas (todo el historial si no se indica).",
    readOnly: true,
    input: { from: isoDate.optional(), to: isoDate.optional() },
  }, ({ from, to }) => getFinancialSummary(from, to));

  // ── Envíos ─────────────────────────────────────────────────────────────────
  defineTool(server, "get_shipment", {
    title: "Ver el envío de una cotización",
    description: "Guía, etapa del trayecto (Guía generada → Recolectado → En tránsito → En reparto → Entregado) y eventos guardados. No consulta a la paquetería en ese momento.",
    readOnly: true,
    input: { quote_id: id("Folio") },
  }, ({ quote_id }) => describeShipment(quote_id) ?? { quote_id, shipment: null });

  defineTool(server, "save_shipment", {
    title: "Registrar la guía de envío",
    description: "Guarda la guía Estafeta (10 o 22 caracteres alfanuméricos) de una cotización. El servidor web la rastrea solo cada 15 minutos mientras esté corriendo.",
    input: { quote_id: id("Folio"), guide: z.string().min(10).max(40) },
  }, ({ quote_id, guide }) => {
    if (!getQuote(quote_id)) throw new Error(`No existe la cotización #${quote_id}.`);
    const result = saveShipment(quote_id, guide);
    if (!result.ok) throw new Error(result.error);
    return describeShipment(quote_id);
  });

  defineTool(server, "set_shipment_stage", {
    title: "Fijar la etapa del envío a mano",
    description: "0 Guía generada, 1 Recolectado, 2 En tránsito, 3 En reparto, 4 Entregado. null vuelve al avance automático.",
    input: { quote_id: id("Folio"), stage: z.coerce.number().int().min(0).max(4).nullable() },
  }, ({ quote_id, stage }) => {
    if (!getShipmentByQuote(quote_id)) throw new Error(`La cotización #${quote_id} no tiene guía registrada.`);
    setManualStage(quote_id, stage);
    return describeShipment(quote_id);
  });
}
