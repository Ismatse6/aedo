#!/bin/sh
# Genera los iconos PNG a partir de los SVG. Necesita rsvg-convert, ImageMagick o Chrome.
set -e
cd "$(dirname "$0")"
r() {
  if command -v rsvg-convert >/dev/null; then rsvg-convert -w "$2" -h "$2" "$1" -o "$3"
  else magick -background none -density 1200 "$1" -resize "$2x$2" -strip "$3"; fi
}
r icono.svg 192 ../app/public/icon-192.png
r icono.svg 512 ../app/public/icon-512.png
r icono-maskable.svg 512 ../app/public/icon-maskable.png
r icono-cuadrado.svg 180 ../app/public/icon-180.png
# En las pestañas, a 16 píxeles, se queda con dos cuerdas para que se distingan.
cp favicon.svg ../app/public/favicon.svg
