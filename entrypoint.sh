#!/bin/sh
# Patrón canónico Docker para contenedores que necesitan:
#   1. Arrancar como root para corregir ownership de volúmenes montados.
#   2. Ejecutar la app como usuario sin privilegios.
#
# El volumen de datos (catalog_data) puede tener ownership de root si lo creó una imagen
# anterior o Coolify. gosu hace el cambio de usuario de forma segura (equivale a
# `sudo -u bun`, pero sin dejar un proceso intermedio: el comando pasa a ser el proceso).
set -e

DATA_DIR=/app/data

# Corregir ownership si el volumen fue montado con permisos de root
chown -R bun:bun "$DATA_DIR"
mkdir -p "$DATA_DIR/uploads"

# Bajar al usuario bun y ejecutar el comando (bun run index.ts)
exec gosu bun "$@"
