// Clientes con cuenta en el admin: alta, enlace único de registro, y qué cotizaciones son de cada uno.
import type { Hono } from "hono";
import { getConfig } from "../db/config";
import { getQuote } from "../db/quotes";
import {
  INVITE_DAYS, assignQuoteToCustomer, createCustomer, createInvite, customerStatus, getCustomer, getCustomerByEmail, getCustomerQuotes,
  isValidEmail, listCustomers, revokeCustomerSessions, updateCustomer, type Customer, type CustomerStatus,
} from "../db/customers";
import { resolveOrigin } from "../lib/seo";
import { type SessionData, requireRole } from "../lib/session";
import { escapeHtml, formString } from "../lib/html";
import { formatDate, money, quoteFolio } from "../lib/formatting";
import type { Quote } from "../db/quotes";

type AdminLayoutFn = (title: string, content: string, session?: SessionData) => string;
const esc = (v: unknown) => escapeHtml(String(v ?? ""));
const EDIT_ROLES = ["superusuario", "admin", "editor"] as const;

const STATUS_LABEL: Record<CustomerStatus, [string, string]> = {
  registrado: ["Con cuenta", "bg-green-100 text-green-800"],
  invitado: ["Enlace enviado", "bg-blue-100 text-blue-800"],
  invitacion_vencida: ["Enlace vencido", "bg-yellow-100 text-yellow-800"],
  sin_invitacion: ["Sin enlace", "bg-gray-100 text-gray-700"],
};
const QUOTE_STATUS: Record<string, string> = { new: "Nueva", no_despachado: "Sin despachar", despachado: "Cotización enviada", produccion: "En producción", finalizado: "Finalizado", spam: "Spam" };
const badge = (c: Customer) => {
  const [label, cls] = STATUS_LABEL[customerStatus(c)];
  return `<span class="inline-block px-2 py-0.5 rounded-full text-xs font-bold ${cls}">${label}</span>`;
};

/** 10 dígitos de México -> 52 + número; otro formato se deja solo con dígitos. */
export const whatsappDigits = (value: string | null | undefined) => {
  const d = (value || "").replace(/\D/g, "");
  return d.length === 10 ? `52${d}` : d;
};

const input = "mt-1 block w-full px-3 py-2 border border-gray-300 rounded-md text-sm";
const label = "block text-sm font-semibold text-gray-700";
const btn = "inline-flex items-center px-4 py-2 rounded-md text-sm font-bold text-white bg-blue-600 hover:bg-blue-700";
const btnGhost = "inline-flex items-center px-3 py-2 rounded-md text-sm font-semibold border border-gray-300 bg-white hover:bg-gray-50";

const quotesTable = (customerId: number, quotes: Quote[]) => quotes.length ? `
  <div class="overflow-x-auto"><table class="min-w-full text-sm">
    <thead><tr class="text-left text-xs text-gray-500"><th class="py-2 pr-4">Folio</th><th class="py-2 pr-4">Fecha</th><th class="py-2 pr-4">Estado</th><th class="py-2 pr-4 text-right">Total</th><th></th></tr></thead>
    <tbody>${quotes.map((q) => `<tr class="border-t">
      <td class="py-2 pr-4"><a class="text-blue-700 font-semibold hover:underline" href="/admin/quotes/${q.id}">${esc(quoteFolio(q))}</a></td>
      <td class="py-2 pr-4">${esc(formatDate(q.created_at))}</td>
      <td class="py-2 pr-4">${esc(QUOTE_STATUS[q.status] || q.status)}</td>
      <td class="py-2 pr-4 text-right">${esc(money(q.grand_total))}</td>
      <td class="py-2 text-right"><form method="post" action="/admin/clientes/${customerId}/cotizacion/${q.id}/quitar" onsubmit="return confirm('¿Quitar esta cotización de la cuenta del cliente?')"><button class="text-red-700 text-xs font-semibold hover:underline" type="submit">Quitar</button></form></td>
    </tr>`).join("")}</tbody></table></div>` : `<p class="text-sm text-gray-500">Todavía no tiene cotizaciones. Agrega una con su folio.</p>`;

/** Cuadro "Cliente" que se muestra dentro de cada cotización del admin. */
export function renderQuoteCustomerCard(quote: Quote): string {
  const customer = quote.customer_id ? getCustomer(quote.customer_id) : null;
  if (customer) {
    return `
    <div class="bg-white shadow rounded-lg p-6 space-y-3">
      <h2 class="text-lg font-bold text-gray-800 border-b pb-2">Cliente</h2>
      <p class="text-sm"><a class="text-blue-700 font-bold hover:underline" href="/admin/clientes/${customer.id}">${esc(customer.name)}</a> ${badge(customer)}</p>
      <p class="text-xs text-gray-500">Esta cotización aparece en su cuenta de «Mis pedidos».</p>
      <form method="post" action="/admin/quotes/${quote.id}/cliente"><input type="hidden" name="customer_id" value=""><button class="text-red-700 text-xs font-semibold hover:underline" type="submit">Quitar de este cliente</button></form>
    </div>`;
  }
  const options = listCustomers().map((c) => `<option value="${c.id}">${esc(c.name)}${c.email ? ` (${esc(c.email)})` : ""}</option>`).join("");
  return `
    <div class="bg-white shadow rounded-lg p-6 space-y-3">
      <h2 class="text-lg font-bold text-gray-800 border-b pb-2">Cliente</h2>
      <p class="text-xs text-gray-500">Asígnala a un cliente para que la vea en su cuenta con el avance y el rastreo.</p>
      <form method="post" action="/admin/quotes/${quote.id}/cliente" class="space-y-2">
        <label class="${label}" for="cq-${quote.id}">Cliente existente</label>
        <select id="cq-${quote.id}" name="customer_id" class="${input}" required><option value="">Elige un cliente</option>${options}</select>
        <button class="${btn}" type="submit">Asignar</button>
      </form>
      <form method="post" action="/admin/quotes/${quote.id}/cliente" class="pt-3 border-t">
        <input type="hidden" name="customer_id" value="nuevo">
        <button class="${btnGhost}" type="submit">Crear cliente con los datos de esta cotización</button>
      </form>
    </div>`;
}

/** Select de clientes para el formulario de cotización manual (rellena nombre y código postal). */
export function renderCustomerPicker(): string {
  const customers = listCustomers();
  if (!customers.length) return "";
  return `
    <div class="md:col-span-2">
      <label class="${label}" for="mq-customer">Cliente con cuenta (opcional)</label>
      <select name="customer_id" id="mq-customer" class="${input}">
        <option value="">Cliente nuevo o sin cuenta</option>
        ${customers.map((c) => `<option value="${c.id}" data-name="${esc(c.name)}" data-cp="${esc(c.postal_code || "")}" data-wa="${esc(c.whatsapp || "")}">${esc(c.name)}</option>`).join("")}
      </select>
      <p class="text-xs text-gray-500 mt-1">Si eliges uno, la cotización queda en su cuenta y se rellenan sus datos.</p>
      <script>
        document.getElementById('mq-customer').addEventListener('change', function () {
          var o = this.options[this.selectedIndex];
          if (!o.value) return;
          var f = this.form;
          if (f.customer_name) f.customer_name.value = o.dataset.name || '';
          if (f.postal_code && o.dataset.cp) f.postal_code.value = o.dataset.cp;
          if (f.whatsapp_number && o.dataset.wa) f.whatsapp_number.value = o.dataset.wa;
        });
      </script>
    </div>`;
}

const listPage = (customers: ReturnType<typeof listCustomers>, error: string) => `
  <div class="max-w-5xl mx-auto space-y-6">
    <div><h1 class="text-2xl font-extrabold text-gray-900">Clientes</h1>
    <p class="text-sm text-gray-500 mt-1">Cada cliente tiene su cuenta en «Mis pedidos». Le mandas un enlace único para que la cree y ahí ve todo lo suyo.</p></div>
    ${error ? `<p class="text-sm font-semibold text-red-700 bg-red-50 border border-red-200 rounded-md px-3 py-2" role="alert">${esc(error)}</p>` : ""}
    <form method="post" action="/admin/clientes" class="bg-white shadow rounded-lg p-6 grid grid-cols-1 md:grid-cols-4 gap-3 items-end">
      <div class="md:col-span-2"><label class="${label}" for="n-name">Nombre *</label><input id="n-name" name="name" required maxlength="120" class="${input}"></div>
      <div><label class="${label}" for="n-wa">WhatsApp</label><input id="n-wa" name="whatsapp" maxlength="30" placeholder="10 dígitos" class="${input}"></div>
      <div><label class="${label}" for="n-cp">Código postal</label><input id="n-cp" name="postal_code" maxlength="10" class="${input}"></div>
      <div class="md:col-span-3"><label class="${label}" for="n-mail">Correo (opcional, lo confirma al registrarse)</label><input id="n-mail" name="email" type="email" maxlength="120" class="${input}"></div>
      <div><button class="${btn} w-full justify-center" type="submit">Crear cliente</button></div>
    </form>
    <div class="bg-white shadow rounded-lg overflow-x-auto">
      ${customers.length ? `<table class="min-w-full text-sm">
        <thead><tr class="text-left text-xs text-gray-500 border-b"><th class="p-3">Cliente</th><th class="p-3">WhatsApp</th><th class="p-3">Correo</th><th class="p-3">Cuenta</th><th class="p-3 text-right">Pedidos</th><th></th></tr></thead>
        <tbody>${customers.map((c) => `<tr class="border-b last:border-0">
          <td class="p-3 font-semibold">${esc(c.name)}</td><td class="p-3">${esc(c.whatsapp || "")}</td><td class="p-3">${esc(c.email || "")}</td>
          <td class="p-3">${badge(c)}</td><td class="p-3 text-right">${c.active_count} en curso, ${c.quote_count} en total</td>
          <td class="p-3 text-right"><a class="text-blue-700 font-semibold hover:underline" href="/admin/clientes/${c.id}">Abrir</a></td></tr>`).join("")}</tbody></table>`
        : `<p class="p-6 text-sm text-gray-500">Todavía no hay clientes. Crea el primero arriba, o desde una cotización con «Crear cliente con los datos de esta cotización».</p>`}
    </div>
  </div>`;

const detailPage = (c: Customer, notice: string, error: string) => {
  const status = customerStatus(c);
  const quotes = getCustomerQuotes(c.id);
  return `
  <div class="max-w-4xl mx-auto space-y-6">
    <div><a class="text-sm text-blue-700 hover:underline" href="/admin/clientes">Todos los clientes</a>
    <h1 class="text-2xl font-extrabold text-gray-900 mt-1">${esc(c.name)} ${badge(c)}</h1></div>
    ${notice ? `<p class="text-sm font-semibold text-green-800 bg-green-50 border border-green-200 rounded-md px-3 py-2" role="status">${esc(notice)}</p>` : ""}
    ${error ? `<p class="text-sm font-semibold text-red-700 bg-red-50 border border-red-200 rounded-md px-3 py-2" role="alert">${esc(error)}</p>` : ""}

    <section class="bg-white shadow rounded-lg p-6 space-y-3" aria-label="Acceso a Mis pedidos">
      <h2 class="text-lg font-bold text-gray-800 border-b pb-2">Acceso a Mis pedidos</h2>
      <p class="text-sm text-gray-600">${
        status === "registrado" ? `Ya tiene cuenta${c.last_login_at ? ` y entró por última vez el ${esc(formatDate(c.last_login_at))}` : ""}. Si olvidó su contraseña, genera un enlace nuevo: con él crea una contraseña nueva.`
        : status === "invitado" ? "Ya le generaste un enlace y sigue vigente. Por seguridad solo se muestra al crearlo: si lo perdiste, genera otro (el anterior deja de servir)."
        : status === "invitacion_vencida" ? "El enlace venció. Genera uno nuevo."
        : "Todavía no tiene enlace. Genera uno y mándaselo por WhatsApp para que cree su cuenta."}</p>
      <div class="flex flex-wrap gap-2">
        <form method="post" action="/admin/clientes/${c.id}/enlace"><button class="${btn}" type="submit">${status === "registrado" ? "Generar enlace para nueva contraseña" : "Generar enlace de registro"}</button></form>
        ${status === "registrado" ? `<form method="post" action="/admin/clientes/${c.id}/sesiones" onsubmit="return confirm('¿Cerrar todas sus sesiones abiertas?')"><button class="${btnGhost}" type="submit">Cerrar sus sesiones</button></form>` : ""}
      </div>
      <p class="text-xs text-gray-500">El enlace sirve una sola vez y vale ${INVITE_DAYS} días.</p>
    </section>

    <section class="bg-white shadow rounded-lg p-6" aria-label="Datos">
      <h2 class="text-lg font-bold text-gray-800 border-b pb-2 mb-3">Datos</h2>
      <form method="post" action="/admin/clientes/${c.id}/editar" class="grid grid-cols-1 md:grid-cols-2 gap-3">
        <div><label class="${label}" for="e-name">Nombre *</label><input id="e-name" name="name" required maxlength="120" value="${esc(c.name)}" class="${input}"></div>
        <div><label class="${label}" for="e-wa">WhatsApp</label><input id="e-wa" name="whatsapp" maxlength="30" value="${esc(c.whatsapp || "")}" class="${input}"></div>
        <div><label class="${label}" for="e-mail">Correo</label><input id="e-mail" name="email" type="email" maxlength="120" value="${esc(c.email || "")}" class="${input}"></div>
        <div><label class="${label}" for="e-cp">Código postal</label><input id="e-cp" name="postal_code" maxlength="10" value="${esc(c.postal_code || "")}" class="${input}"></div>
        <div class="md:col-span-2"><button class="${btn}" type="submit">Guardar datos</button></div>
      </form>
    </section>

    <section class="bg-white shadow rounded-lg p-6 space-y-3" aria-label="Cotizaciones">
      <h2 class="text-lg font-bold text-gray-800 border-b pb-2">Cotizaciones y pedidos</h2>
      ${quotesTable(c.id, quotes)}
      <form method="post" action="/admin/clientes/${c.id}/cotizacion" class="flex flex-wrap gap-2 items-end pt-3 border-t">
        <div><label class="${label}" for="a-folio">Agregar por folio</label><input id="a-folio" name="folio" required placeholder="COT-012" maxlength="20" class="${input}"></div>
        <button class="${btnGhost}" type="submit">Agregar cotización</button>
      </form>
    </section>
  </div>`;
};

const linkPage = (c: Customer, url: string) => {
  const first = c.name.split(" ")[0] || c.name;
  const text = `Hola ${first}, este es tu enlace para crear tu cuenta en PIXKEY3D y seguir tus pedidos: ${url}\nSirve una sola vez y vale ${INVITE_DAYS} días.`;
  const wa = whatsappDigits(c.whatsapp);
  return `
  <div class="max-w-2xl mx-auto space-y-5">
    <div><a class="text-sm text-blue-700 hover:underline" href="/admin/clientes/${c.id}">Volver a ${esc(c.name)}</a>
    <h1 class="text-2xl font-extrabold text-gray-900 mt-1">Enlace para ${esc(c.name)}</h1></div>
    <div class="bg-white shadow rounded-lg p-6 space-y-4">
      <p class="text-sm text-gray-600">Cópialo y mándaselo. <b>Solo se muestra ahora</b>: si lo pierdes, genera otro y este deja de servir.</p>
      <label class="${label}" for="link">Enlace de registro</label>
      <input id="link" readonly value="${esc(url)}" class="${input} font-mono" onfocus="this.select()">
      <div class="flex flex-wrap gap-2">
        <button type="button" class="${btn}" id="copy">Copiar enlace</button>
        ${wa ? `<a class="${btnGhost}" target="_blank" rel="noopener noreferrer" href="https://wa.me/${wa}?text=${encodeURIComponent(text)}">Enviar por WhatsApp</a>` : `<span class="text-xs text-gray-500 self-center">Agrega su WhatsApp en sus datos para enviarlo desde aquí.</span>`}
      </div>
      <p id="copied" class="text-sm text-green-700 font-semibold" role="status"></p>
    </div>
  </div>
  <script>
    document.getElementById('copy').addEventListener('click', function () {
      var el = document.getElementById('link');
      var done = function () { document.getElementById('copied').textContent = 'Enlace copiado.'; };
      if (navigator.clipboard) navigator.clipboard.writeText(el.value).then(done, function () { el.select(); document.execCommand('copy'); done(); });
      else { el.select(); document.execCommand('copy'); done(); }
    });
  </script>`;
};

export const registerCustomersAdmin = (router: Hono, layout: AdminLayoutFn) => {
  const guard = requireRole([...EDIT_ROLES]);
  const render = (c: any, title: string, content: string) => c.html(layout(title, content, c.get("session") as SessionData | undefined));
  const idOf = (c: any) => {
    const id = Number.parseInt(c.req.param("id"), 10);
    return Number.isInteger(id) && id > 0 ? id : null;
  };
  const folioToId = (value: string) => {
    const m = value.trim().match(/^(?:cot[\s-]*)?#?(\d{1,7})$/i);
    return m ? Number(m[1]) : null;
  };
  const emailProblem = (email: string, selfId: number | null) => {
    if (!email) return "";
    if (!isValidEmail(email)) return "Ese correo no es válido.";
    const taken = getCustomerByEmail(email);
    return taken && taken.id !== selfId ? "Ese correo ya lo usa otro cliente." : "";
  };

  router.get("/clientes", guard, (c) => render(c, "Clientes", listPage(listCustomers(), c.req.query("error") || "")));

  router.post("/clientes", guard, async (c) => {
    const body = await c.req.parseBody() as Record<string, unknown>;
    const name = formString(body.name).trim();
    const email = formString(body.email).trim().toLowerCase();
    if (!name) return c.redirect("/admin/clientes?error=" + encodeURIComponent("El nombre es obligatorio."));
    const problem = emailProblem(email, null);
    if (problem) return c.redirect("/admin/clientes?error=" + encodeURIComponent(problem));
    const customer = createCustomer({ name, whatsapp: formString(body.whatsapp), email, postal_code: formString(body.postal_code) });
    return c.redirect(`/admin/clientes/${customer.id}`);
  });

  router.get("/clientes/:id", guard, (c) => {
    const id = idOf(c);
    const customer = id ? getCustomer(id) : null;
    if (!customer) return c.notFound();
    return render(c, customer.name, detailPage(customer, c.req.query("ok") || "", c.req.query("error") || ""));
  });

  router.post("/clientes/:id/editar", guard, async (c) => {
    const id = idOf(c);
    if (!id || !getCustomer(id)) return c.notFound();
    const body = await c.req.parseBody() as Record<string, unknown>;
    const name = formString(body.name).trim();
    const email = formString(body.email).trim().toLowerCase();
    const problem = !name ? "El nombre es obligatorio." : emailProblem(email, id);
    if (problem) return c.redirect(`/admin/clientes/${id}?error=${encodeURIComponent(problem)}`);
    updateCustomer(id, { name, whatsapp: formString(body.whatsapp), email, postal_code: formString(body.postal_code) });
    return c.redirect(`/admin/clientes/${id}?ok=${encodeURIComponent("Datos guardados.")}`);
  });

  router.post("/clientes/:id/enlace", guard, (c) => {
    const id = idOf(c);
    const customer = id ? getCustomer(id) : null;
    if (!customer) return c.notFound();
    const token = createInvite(customer.id);
    const origin = resolveOrigin(c, getConfig());
    c.header("Cache-Control", "private, no-store");
    return render(c, "Enlace de registro", linkPage(customer, `${origin}/registro/${token}`));
  });

  router.post("/clientes/:id/sesiones", guard, (c) => {
    const id = idOf(c);
    if (!id || !getCustomer(id)) return c.notFound();
    revokeCustomerSessions(id);
    return c.redirect(`/admin/clientes/${id}?ok=${encodeURIComponent("Sesiones cerradas.")}`);
  });

  router.post("/clientes/:id/cotizacion", guard, async (c) => {
    const id = idOf(c);
    if (!id || !getCustomer(id)) return c.notFound();
    const body = await c.req.parseBody() as Record<string, unknown>;
    const quoteId = folioToId(formString(body.folio));
    const quote = quoteId ? getQuote(quoteId) : null;
    if (!quote) return c.redirect(`/admin/clientes/${id}?error=${encodeURIComponent("No encontramos ese folio.")}`);
    assignQuoteToCustomer(quote.id, id);
    return c.redirect(`/admin/clientes/${id}?ok=${encodeURIComponent(`${quoteFolio(quote)} agregada.`)}`);
  });

  router.post("/clientes/:id/cotizacion/:qid/quitar", guard, (c) => {
    const id = idOf(c);
    const quote = getQuote(Number.parseInt(c.req.param("qid"), 10));
    if (!id || !quote || quote.customer_id !== id) return c.notFound();
    assignQuoteToCustomer(quote.id, null);
    return c.redirect(`/admin/clientes/${id}?ok=${encodeURIComponent("Cotización quitada.")}`);
  });

  // Desde la cotización: asignar a un cliente, quitarla, o crear el cliente con sus datos.
  router.post("/quotes/:id/cliente", guard, async (c) => {
    const quote = getQuote(Number.parseInt(c.req.param("id"), 10));
    if (!quote) return c.notFound();
    const body = await c.req.parseBody() as Record<string, unknown>;
    const choice = formString(body.customer_id);
    if (choice === "nuevo") {
      const business = (getConfig().quote_whatsapp_number || "").replace(/\D/g, "");
      const wa = (quote.whatsapp_number || "").replace(/\D/g, "");
      const customer = createCustomer({ name: quote.customer_name, postal_code: quote.postal_code, whatsapp: wa && wa !== business ? wa : "" });
      assignQuoteToCustomer(quote.id, customer.id);
      return c.redirect(`/admin/clientes/${customer.id}?ok=${encodeURIComponent("Cliente creado y cotización asignada. Genera su enlace de registro.")}`);
    }
    if (!choice) {
      assignQuoteToCustomer(quote.id, null);
      return c.redirect(`/admin/quotes/${quote.id}`);
    }
    const customerId = Number.parseInt(choice, 10);
    if (!Number.isInteger(customerId) || !getCustomer(customerId)) return c.text("Cliente no encontrado.", 404);
    assignQuoteToCustomer(quote.id, customerId);
    return c.redirect(`/admin/quotes/${quote.id}`);
  });
};
