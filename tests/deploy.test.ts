import { describe, test, expect } from "bun:test";
import { readFileSync } from "node:fs";
import { app } from "../src/app";

const read = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");

describe("health check (Docker / Coolify)", () => {
  test("GET /healthz responde 200 sin cachear y sin pedir sesión", async () => {
    const res = await app.request("/healthz");
    expect(res.status).toBe(200);
    expect(await res.text()).toBe("ok");
    expect(res.headers.get("cache-control")).toBe("no-store");
  });
});

describe("archivos de despliegue", () => {
  test("los scripts y archivos de Docker no tienen saltos de línea de Windows", () => {
    // `#!/bin/sh\r` hace que el contenedor no arranque en Linux.
    for (const file of ["entrypoint.sh", "Dockerfile", "docker-compose.yml", ".dockerignore"]) {
      expect({ file, crlf: read(file).includes("\r") }).toEqual({ file, crlf: false });
    }
  });

  test("el compose no publica puertos al host, persiste los datos y exige la contraseña del admin", () => {
    const compose = (Bun as any).YAML.parse(read("docker-compose.yml"));
    const catalog = compose.services.catalog;
    expect(catalog.ports).toBeUndefined(); // Coolify enruta con su proxy
    expect(catalog.expose).toContain("3000");
    expect(catalog.volumes).toContain("catalog_data:/app/data");
    expect(compose.volumes).toHaveProperty("catalog_data");
    expect(catalog.environment.some((e: string) => e.startsWith("ADMIN_PASSWORD=${ADMIN_PASSWORD:?"))).toBe(true);
    expect(catalog.environment).toContain("FLARESOLVERR_URL=${FLARESOLVERR_URL:-http://flaresolverr:8191/v1}");
    expect(catalog.environment).toContain("MCP_TOKEN=${MCP_TOKEN:-}");
    expect(compose.services.flaresolverr.ports).toBeUndefined(); // solo red interna
  });

  test("el Dockerfile arranca bajo tini, con health check y solo dependencias de producción", () => {
    const dockerfile = read("Dockerfile");
    expect(dockerfile).toContain("--production");
    expect(dockerfile).toContain("HEALTHCHECK");
    expect(dockerfile).toContain("/healthz");
    expect(dockerfile).toContain('ENTRYPOINT ["/usr/bin/tini"');
  });

  test("el .dockerignore deja fuera secretos y datos locales", () => {
    const ignored = read(".dockerignore").split("\n").map((l) => l.trim());
    for (const entry of ["node_modules", "data/", ".env", ".git"]) expect(ignored).toContain(entry);
  });

  test(".env.example documenta toda variable de entorno que lee la app", () => {
    const example = read(".env.example");
    for (const key of ["ADMIN_PASSWORD", "SESSION_SECRET", "FLARESOLVERR_URL", "LLM_API_KEY", "QWEN_IMAGE_BASE_URL", "VAPID_PUBLIC_KEY", "CLOUDINARY_URL", "MCP_TOKEN"]) {
      expect(example).toContain(key);
    }
  });
});
