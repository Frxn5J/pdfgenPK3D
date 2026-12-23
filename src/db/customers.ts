import { createHash, randomBytes } from "node:crypto";
import { db } from "./client";
import type { Quote } from "./quotes";

export interface Customer {
  id: number;
  name: string;
  whatsapp: string | null;
  email: string | null;
  postal_code: string | null;
  password_hash: string | null;
  registered_at: string | null;
  invite_hash: string | null;
  invite_expires_at: string | null;
  session_version: number;
  last_login_at: string | null;
  created_at: string;
}

/** El enlace de registro vale 14 días y se usa una sola vez. */
export const INVITE_DAYS = 14;

export type CustomerStatus = "registrado" | "invitado" | "invitacion_vencida" | "sin_invitacion";

export const hashToken = (token: string) => createHash("sha256").update(token).digest("hex");

export const normalizeEmail = (value: string) => value.trim().toLowerCase();
export const isValidEmail = (value: string) => value.length <= 120 && /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(value);

export const getCustomer = (id: number) => db.query<Customer, [number]>(`SELECT * FROM customers WHERE id = ?`).get(id) || null;
export const getCustomerByEmail = (email: string) =>
  db.query<Customer, [string]>(`SELECT * FROM customers WHERE lower(email) = ?`).get(normalizeEmail(email)) || null;

export interface CustomerRow extends Customer { quote_count: number; active_count: number }
export const listCustomers = () => db.query<CustomerRow, []>(`
  SELECT c.*,
         (SELECT COUNT(*) FROM quotes q WHERE q.customer_id = c.id AND q.status <> 'spam') AS quote_count,
         (SELECT COUNT(*) FROM quotes q WHERE q.customer_id = c.id AND q.status = 'produccion') AS active_count
  FROM customers c ORDER BY c.id DESC
`).all();

export function createCustomer(input: { name: string; whatsapp?: string; email?: string; postal_code?: string }): Customer {
  const email = input.email ? normalizeEmail(input.email) : null;
  const row = db.query<{ id: number }, [string, string | null, string | null, string | null]>(
    `INSERT INTO customers (name, whatsapp, email, postal_code) VALUES (?, ?, ?, ?) RETURNING id`,
  ).get(input.name.trim().slice(0, 120), (input.whatsapp || "").trim().slice(0, 30) || null, email || null, (input.postal_code || "").trim().slice(0, 10) || null)!;
  return getCustomer(row.id)!;
}

export function updateCustomer(id: number, data: { name?: string; whatsapp?: string; email?: string; postal_code?: string }) {
  const current = getCustomer(id);
  if (!current) return;
  db.run(`UPDATE customers SET name = ?, whatsapp = ?, email = ?, postal_code = ? WHERE id = ?`, [
    (data.name ?? current.name).trim().slice(0, 120) || current.name,
    data.whatsapp !== undefined ? data.whatsapp.trim().slice(0, 30) || null : current.whatsapp,
    data.email !== undefined ? normalizeEmail(data.email) || null : current.email,
    data.postal_code !== undefined ? data.postal_code.trim().slice(0, 10) || null : current.postal_code,
    id,
  ]);
}

export function customerStatus(c: Customer, now = Date.now()): CustomerStatus {
  if (c.registered_at && !c.invite_hash) return "registrado";
  if (c.invite_hash) return c.invite_expires_at && Date.parse(c.invite_expires_at) > now ? "invitado" : "invitacion_vencida";
  return c.registered_at ? "registrado" : "sin_invitacion";
}

/** Crea un enlace nuevo (el anterior deja de servir). Solo aquí se conoce el token completo. */
export function createInvite(customerId: number, now = Date.now()): string {
  const token = randomBytes(32).toString("base64url");
  db.run(`UPDATE customers SET invite_hash = ?, invite_expires_at = ? WHERE id = ?`, [
    hashToken(token), new Date(now + INVITE_DAYS * 86_400_000).toISOString(), customerId,
  ]);
  return token;
}

export function getCustomerByInvite(token: string, now = Date.now()): Customer | null {
  if (!/^[A-Za-z0-9_-]{20,80}$/.test(token)) return null;
  const c = db.query<Customer, [string]>(`SELECT * FROM customers WHERE invite_hash = ?`).get(hashToken(token));
  if (!c || !c.invite_expires_at || Date.parse(c.invite_expires_at) <= now) return null;
  return c;
}

/** Cierra el registro: guarda correo y contraseña, gasta el enlace y cierra las sesiones anteriores. */
export function completeRegistration(customerId: number, email: string, passwordHash: string, now = Date.now()) {
  db.run(
    `UPDATE customers SET email = ?, password_hash = ?, registered_at = COALESCE(registered_at, ?), invite_hash = NULL, invite_expires_at = NULL,
       session_version = session_version + 1, last_login_at = ? WHERE id = ?`,
    [normalizeEmail(email), passwordHash, new Date(now).toISOString(), new Date(now).toISOString(), customerId],
  );
  return getCustomer(customerId)!;
}

export function setCustomerPassword(customerId: number, passwordHash: string) {
  db.run(`UPDATE customers SET password_hash = ?, session_version = session_version + 1 WHERE id = ?`, [passwordHash, customerId]);
  return getCustomer(customerId)!;
}

export const touchCustomerLogin = (id: number, now = Date.now()) =>
  db.run(`UPDATE customers SET last_login_at = ? WHERE id = ?`, [new Date(now).toISOString(), id]);

/** Cierra todas las sesiones abiertas de un cliente. */
export const revokeCustomerSessions = (id: number) => db.run(`UPDATE customers SET session_version = session_version + 1 WHERE id = ?`, [id]);

export const assignQuoteToCustomer = (quoteId: number, customerId: number | null) =>
  db.run(`UPDATE quotes SET customer_id = ? WHERE id = ?`, [customerId, quoteId]);

export const getCustomerQuotes = (customerId: number) =>
  db.query<Quote, [number]>(`SELECT * FROM quotes WHERE customer_id = ? AND status <> 'spam' ORDER BY id DESC`).all(customerId);

export const getQuotePayments = (quoteId: number) =>
  db.query<{ id: number; amount: number; payment_method: string; date: string; notes: string | null }, [number]>(
    `SELECT id, amount, payment_method, date, notes FROM payments WHERE quote_id = ? ORDER BY date ASC, id ASC`,
  ).all(quoteId);
