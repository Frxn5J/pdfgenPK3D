# syntax=docker/dockerfile:1

# ── Etapa 1: dependencias de producción ─────────────────────────────────────
FROM oven/bun:1 AS builder

WORKDIR /app
COPY package.json bun.lock ./
# Solo dependencias de runtime: Tailwind se carga por CDN, así que postcss/tailwind
# (devDependencies) no hacen falta y la imagen queda mucho más ligera.
RUN bun install --frozen-lockfile --production

COPY . .

# ── Etapa 2: imagen final ───────────────────────────────────────────────────
FROM oven/bun:1-slim

# gosu: baja de root a "bun" en el entrypoint. tini: proceso 1 que reenvía SIGTERM y
# limpia zombies; sin él Bun (PID 1) ignora el SIGTERM de Coolify y cada redeploy
# espera 10 s hasta un SIGKILL.
RUN apt-get update \
    && apt-get install -y --no-install-recommends ca-certificates gosu tini \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app
COPY --from=builder /app .

# Punto de montaje del volumen: base SQLite, imágenes subidas y caché.
RUN mkdir -p /app/data/uploads && chown -R bun:bun /app/data

COPY entrypoint.sh /usr/local/bin/entrypoint.sh
# sed: si el archivo llegó con saltos de línea de Windows (CRLF), `#!/bin/sh\r` hace que
# el contenedor falle al arrancar con "no such file or directory".
RUN sed -i 's/\r$//' /usr/local/bin/entrypoint.sh && chmod +x /usr/local/bin/entrypoint.sh

ENV NODE_ENV=production \
    PORT=3000

EXPOSE 3000

# Bun no trae curl en la imagen slim, así que el health check lo hace el propio Bun.
HEALTHCHECK --interval=30s --timeout=5s --start-period=30s --retries=3 \
    CMD ["bun", "-e", "fetch('http://127.0.0.1:'+(process.env.PORT||3000)+'/healthz').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"]

# Arranca como root para corregir permisos del volumen montado y luego baja a "bun".
ENTRYPOINT ["/usr/bin/tini", "--", "/usr/local/bin/entrypoint.sh"]
CMD ["bun", "run", "index.ts"]
