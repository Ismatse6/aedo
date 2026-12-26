#!/bin/sh
# Instala el servidor de voz de Aedo en Linux y macOS. No necesita permisos de administrador.
#   curl -fsSL https://aedo.fyi/install.sh | sh
# Las opciones se pasan a «aedo-server setup»:  ... | sh -s -- --yes --share tunnel
set -eu

SITE="${AEDO_SITE:-https://aedo.fyi}"

case "${LC_ALL:-${LC_MESSAGES:-${LANG:-}}}" in es*) ES=1 ;; *) ES=0 ;; esac
case "${AEDO_LANG:-}" in es*) ES=1 ;; ?*) ES=0 ;; esac
say() { if [ "$ES" = 1 ]; then printf '  %s\n' "$1"; else printf '  %s\n' "$2"; fi; }
die() { say "$1" "$2" >&2; exit 1; }

# Todo va dentro de una función para que una descarga cortada no ejecute medio programa.
main() {
  case "$(uname -s)" in
    Linux | Darwin) ;;
    *) die "Este instalador es para Linux y macOS. En Windows, usa install.ps1." "This installer is for Linux and macOS. On Windows, use install.ps1." ;;
  esac
  [ "$(id -u)" != 0 ] || [ -n "${AEDO_ALLOW_ROOT:-}" ] || die "No lo ejecutes con sudo: Aedo se instala solo para tu usuario." "Do not run it with sudo: Aedo is installed for your user only."
  command -v curl >/dev/null 2>&1 || die "Falta curl. Instálalo y vuelve a intentarlo." "curl is missing. Install it and try again."

  PATH="$HOME/.local/bin:$PATH"
  export PATH
  if ! command -v uv >/dev/null 2>&1; then
    say "Descargando uv, que se ocupa de Python…" "Downloading uv, which takes care of Python…"
    curl -LsSf https://astral.sh/uv/0.14.0/install.sh | UV_INSTALL_DIR="$HOME/.local/bin" INSTALLER_PRINT_QUIET=1 sh ||
      die "No se ha podido descargar uv." "uv could not be downloaded."
  fi

  wheel="$(curl -fsSL "$SITE/dl/latest.txt")" || die "No se ha podido conectar con $SITE" "Could not connect to $SITE"
  say "Instalando el servidor de Aedo…" "Installing the Aedo server…"
  uv tool install --quiet --force --reinstall-package aedo-server --refresh-package aedo-server --python 3.12 "$SITE/dl/$wheel" ||
    die "La instalación ha fallado." "The installation failed."
  # Para que la orden aedo-server se encuentre también en las próximas terminales.
  uv tool update-shell >/dev/null 2>&1 || true

  bin="$(uv tool dir --bin)/aedo-server"
  # La entrada de este programa es la propia descarga: las preguntas se leen de la terminal.
  if (exec </dev/tty) 2>/dev/null; then
    exec "$bin" setup "$@" </dev/tty
  else
    exec "$bin" setup --yes "$@"
  fi
}

main "$@"
