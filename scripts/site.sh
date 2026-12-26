#!/bin/sh
# Prepara la web pública en site/public: la portada, la app, la guía y los archivos del instalador.
set -eu
cd "$(dirname "$0")/.."
[ "${1:-}" = "--no-build" ] || ./scripts/build.sh
OUT=site/public
rm -rf $OUT/app $OUT/dl/*.whl $OUT/fonts $OUT/guide $OUT/es
cp -r app/dist $OUT/app
mkdir -p $OUT/dl $OUT/fonts
cp server/dist/*.whl $OUT/dl/
# Las bibliotecas del motor de voz tienen que estar todas: el servidor las pide y comprueba su huella.
mkdir -p $OUT/dl/voz
sed -n 's/^ *("[a-z0-9]*", "[a-z0-9_]*", "\([^"]*\)", [0-9]*, "\([0-9a-f]*\)"),$/\1 \2/p' server/aedo_server/registry.py | while read -r name sum; do
  f=libqwen-$(sed -n 's/.*libqwen-\(.*\)-{name}.*/\1/p' server/aedo_server/registry.py | head -1)-$name.xz
  [ -f "$OUT/dl/voz/$f" ] || curl -fsSL -o "$OUT/dl/voz/$f" "https://aedo.fyi/dl/voz/$f"
  echo "$sum  $OUT/dl/voz/$f" | shasum -a 256 -c -
done
[ -f $OUT/dl/voz/LICENCIAS.txt ] || curl -fsSL -o $OUT/dl/voz/LICENCIAS.txt https://aedo.fyi/dl/voz/LICENCIAS.txt
(cd server/dist && ls ./*.whl | sed 's|^\./||') >$OUT/dl/latest.txt
# La app de Android pregunta aquí si hay una versión más nueva. Antes hay que compilarla, con scripts/apk.sh.
node scripts/version.mjs
F=app/node_modules/@fontsource-variable
cp $F/commissioner/files/commissioner-latin-full-normal.woff2 $OUT/fonts/commissioner.woff2
cp $F/literata/files/literata-latin-opsz-normal.woff2 $OUT/fonts/literata.woff2
cp $F/literata/files/literata-latin-opsz-italic.woff2 $OUT/fonts/literata-italic.woff2
cp app/public/icon.svg app/public/favicon.svg $OUT/
node scripts/home.mjs
node scripts/guide.mjs
