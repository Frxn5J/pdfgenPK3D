import { Hono } from "hono";
import { serveStatic } from "@hono/node-server/serve-static";
import { logger } from "hono/logger";
import { secureHeaders } from "hono/secure-headers";
import { db, initDb } from "./db/schema";
import { ensureSessionSecret, requireAuth } from "./lib/session";
import { publicRoutes } from "./routes/public";
import { adminRoutes } from "./routes/admin";
import { handleMcpHttp } from "./mcp/http";
import { getCookie, setCookie } from "hono/cookie";
import { join } from "path";
import * as fs from "fs";

// Initialize database
initDb();
// Asegura que el secreto de sesión exista (se genera y persiste si falta).
ensureSessionSecret();

const app = new Hono();

// Health check para Docker/Coolify. Va antes del logger a propósito: se consulta cada
// pocos segundos y no debe llenar el log ni pasar por cabeceras, sesión o analítica.
app.get("/healthz", (c) => {
  try {
    db.query("SELECT 1").get();
    return c.text("ok", 200, { "Cache-Control": "no-store" });
  } catch {
    return c.text("db error", 503, { "Cache-Control": "no-store" });
  }
});

app.use("*", logger());

// Servidor MCP por HTTP (apagado salvo que exista MCP_TOKEN). Autentica por sí mismo con Bearer.
app.all("/mcp", handleMcpHttp);

// Cabeceras de seguridad: HSTS (prod tras TLS), nosniff, anti-clickjacking,
// referrer-policy. La CSP es permisiva en scripts/estilos inline porque las
// páginas usan Tailwind CDN (JIT con eval) y mucho JS/CSS inline; aun así fija
// frame-ancestors 'none', object-src 'none' y base-uri 'self' como defensa.
app.use("*", secureHeaders({
  strictTransportSecurity: "max-age=31536000; includeSubDomains",
  xFrameOptions: "SAMEORIGIN",
  xContentTypeOptions: "nosniff",
  referrerPolicy: "strict-origin-when-cross-origin",
  contentSecurityPolicy: {
    defaultSrc: ["'self'"],
    scriptSrc: ["'self'", "'unsafe-inline'", "'unsafe-eval'", "https://cdn.tailwindcss.com", "https://cdn.jsdelivr.net"],
    styleSrc: ["'self'", "'unsafe-inline'", "https://cdn.tailwindcss.com", "https://fonts.googleapis.com"],
    imgSrc: ["'self'", "data:", "blob:", "https:"],
    fontSrc: ["'self'", "data:", "https://fonts.gstatic.com"],
    // Mapa base, satélite y relieve del generador de mapas 3D; blob: es la vista previa de AR.
    connectSrc: ["'self'", "blob:", "https://tiles.openfreemap.org", "https://server.arcgisonline.com", "https://s3.amazonaws.com"],
    workerSrc: ["'self'", "blob:"],
    objectSrc: ["'none'"],
    baseUri: ["'self'"],
    frameAncestors: ["'none'"],
  },
  permissionsPolicy: {
    camera: [],
    microphone: [],
    geolocation: ["self"],
    payment: [],
  },
}));

// Ensure upload directory exists
const uploadDir = join(process.cwd(), "data", "uploads");
if (!fs.existsSync(uploadDir)) {
  fs.mkdirSync(uploadDir, { recursive: true });
}

// Serve static files
// Comprobantes de pago: privados — solo con sesión de admin.
app.use("/uploads/payments/*", requireAuth);
// ponytail: nombres de upload llevan timestamp -> cache inmutable seguro
app.use("/uploads/*", async (c, next) => {
  await next();
  if (!c.res.ok) return;
  const isPrivate = c.req.path.startsWith("/uploads/payments/");
  c.res.headers.set("Cache-Control", isPrivate ? "private, no-store" : "public, max-age=31536000, immutable");
});
app.use("/public/*", serveStatic({ root: "./src/" }));
app.use("/uploads/*", serveStatic({ root: "./data/" }));
// Librerías del generador de mapas 3D, servidas desde node_modules.
for (const name of ["three", "manifold-3d", "maplibre-gl", "@google/model-viewer"]) {
  app.use(`/vendor/${name}/*`, serveStatic({ root: "./node_modules/", rewriteRequestPath: (path) => path.slice("/vendor".length) }));
}
// For Tailwind output
app.use("/styles.css", serveStatic({ path: "./src/public/styles.css" }));

app.route("/", publicRoutes);
app.route("/admin", adminRoutes);

export { app };