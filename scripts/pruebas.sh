#!/bin/bash
# Todas las pruebas en este ordenador, sin gastar minutos de GitHub. Con --rapido, sin Safari ni Firefox.
# Safari (WebKit) y Firefox corren en la imagen oficial de Playwright, con podman: la primera vez descarga unos 2 GB.
set -u
cd "$(dirname "$0")/.."
LOG=$(mktemp -d)
SINK= PREVIEW=
end() { [ -z "$SINK" ] || pactl unload-module "$SINK"; [ -z "$PREVIEW" ] || kill "$PREVIEW" 2>/dev/null; }
trap end EXIT
FAILED=0 PIDS=() NAMES=()
go() { local name=$1; shift; "$@" >"$LOG/$name.log" 2>&1 & PIDS+=($!); NAMES+=("$name"); }
collect() {
  for i in "${!PIDS[@]}"; do
    if wait "${PIDS[$i]}"; then echo "✓ ${NAMES[$i]}  $(grep -E '^ +(Tests +)?[0-9]+ (passed|skipped|flaky)|[0-9]+ passed.* in' "$LOG/${NAMES[$i]}.log" | tr -s ' \n' ' ')"
    else FAILED=1; echo "✗ ${NAMES[$i]}  $LOG/${NAMES[$i]}.log"; grep -E '^ +\[[a-z]+\] ›|^FAILED|error TS|FAIL ' "$LOG/${NAMES[$i]}.log" | sort -u | head -20; fi
  done
  PIDS=() NAMES=()
}

go app sh -c 'cd app && npm test'
go servidor sh -c 'cd server && uv run pytest -q'
go estilo sh -c 'cd server && uv run ruff check'
go compilar sh -c 'cd app && npm run build && node ../scripts/home.mjs && node ../scripts/guide.mjs'
collect
[ $FAILED = 0 ] || exit 1

if ! curl -fso /dev/null http://127.0.0.1:5274/; then
  (cd app && exec npx vite preview --host 127.0.0.1 --strictPort) >"$LOG/vista.log" 2>&1 & PREVIEW=$!
  until curl -fso /dev/null http://127.0.0.1:5274/; do kill -0 $PREVIEW 2>/dev/null || { cat "$LOG/vista.log"; exit 1; }; sleep 0.3; done
fi
browser() { (cd app && npx playwright test --project="$1" --shard="$2" --workers=2 --output="$LOG/$1-${2%/*}"); }
for p in escritorio movil; do for s in 1/2 2/2; do go "$p-${s%/*}" browser $p $s; done; done
collect

if [ "${1:-}" != --rapido ]; then
  V=$(node -p "require('./app/node_modules/@playwright/test/package.json').version")
  # Con uno a la vez en cada caja: con más, el ordenador se satura y fallan por lentas.
  # Sin una salida de sonido, aunque sea muda, los audios no avanzan.
  SINK=$(pactl load-module module-null-sink sink_name=aedo_pruebas)
  box() {
    podman run --rm --network host --ipc host --security-opt label=disable --userns keep-id \
      -v "$PWD:/w" -v "$XDG_RUNTIME_DIR/pulse/native:/pulse" -v "$LOG:/log" -w /w/app \
      -e HOME=/tmp -e PULSE_SERVER=unix:/pulse -e PULSE_SINK=aedo_pruebas -e PW_ALL=1 -e PW_CHANNEL=chromium \
      "mcr.microsoft.com/playwright:v$V-noble" npx playwright test "${@:3}" --project="$1" --shard="$2" --workers=1 --retries=1 --output="/log/$1-${2%/*}"
  }
  for p in iphone firefox; do for s in 1/3 2/3 3/3; do go "$p-${s%/*}" box $p $s; done; done
  collect
fi
exit $FAILED
