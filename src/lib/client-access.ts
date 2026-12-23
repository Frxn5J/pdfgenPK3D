// Sesión de los clientes en "Mis pedidos": cookie firmada con su id y la versión de sesión.
// Al cambiar la contraseña o usar un enlace nuevo, la versión sube y las sesiones viejas dejan de valer.
import { ensureSessionSecret } from "./session";

export const CLIENT_COOKIE = "pk_cliente";
export const CLIENT_COOKIE_DAYS = 30;

const enc = new TextEncoder();
const b64url = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const fromB64url = (s: string) => Uint8Array.from(atob(s.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0));

// Prefijo propio: una firma de esta cookie nunca vale como sesión de administrador, ni al revés.
const key = (usage: "sign" | "verify") => crypto.subtle.importKey("raw", enc.encode("cliente:" + ensureSessionSecret()), { name: "HMAC", hash: "SHA-256" }, false, [usage]);

export interface ClientSession { id: number; v: number }

export async function signClientSession(id: number, version: number, nowMs = Date.now()): Promise<string> {
  const body = b64url(enc.encode(JSON.stringify({ id, v: version, exp: nowMs + CLIENT_COOKIE_DAYS * 86_400_000 })));
  const sig = await crypto.subtle.sign("HMAC", await key("sign"), enc.encode(body));
  return `${body}.${b64url(new Uint8Array(sig))}`;
}

export async function verifyClientSession(token: string | undefined, nowMs = Date.now()): Promise<ClientSession | null> {
  try {
    if (!token) return null;
    const [body, sig] = token.split(".");
    if (!body || !sig) return null;
    if (!(await crypto.subtle.verify("HMAC", await key("verify"), fromB64url(sig), enc.encode(body)))) return null;
    const data = JSON.parse(new TextDecoder().decode(fromB64url(body))) as { id?: unknown; v?: unknown; exp?: unknown };
    if (typeof data.exp !== "number" || data.exp < nowMs) return null;
    if (!Number.isInteger(data.id) || !Number.isInteger(data.v)) return null;
    return { id: data.id as number, v: data.v as number };
  } catch {
    return null;
  }
}

export const MIN_PASSWORD = 8;
export const MAX_PASSWORD = 128;
export const passwordProblem = (password: string): string =>
  password.length < MIN_PASSWORD ? `La contraseña debe tener al menos ${MIN_PASSWORD} caracteres.` : password.length > MAX_PASSWORD ? "La contraseña es demasiado larga." : "";
