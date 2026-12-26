#!/bin/sh
# Compila la app, la mete dentro del servidor y genera el paquete instalable en server/dist.
set -eu
cd "$(dirname "$0")/.."
(cd app && { [ -d node_modules ] || npm ci; } && npm run build)
rm -rf server/aedo_server/web
cp -r app/dist server/aedo_server/web
rm -rf server/dist
(cd server && uv build --wheel --out-dir dist)
ls -lh server/dist
