#!/bin/sh
# Trae las bibliotecas compiladas por el flujo «Motor de voz» a la web y escribe su lista para registry.py.
# Uso: scripts/voz-descargar.sh <número de ejecución>
set -eu
cd "$(dirname "$0")/.."
TMP=$(mktemp -d)
gh run download "$1" -D "$TMP"
mkdir -p site/public/dl/voz
for d in "$TMP"/*/; do cp "$d"* site/public/dl/voz/; done
for f in site/public/dl/voz/*.xz; do echo "$(basename "$f") $(wc -c <"$f") $(sha256sum "$f" | cut -d' ' -f1)"; done
