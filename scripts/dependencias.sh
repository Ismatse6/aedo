#!/bin/sh
# Pone al día las dependencias del servidor y las deja fijas en server/pyproject.toml, también las que piden las demás.
# Con --fijar no busca versiones nuevas: solo copia las de uv.lock.
set -eu
cd "$(dirname "$0")/../server"
write() { uv run --no-project --python 3.12 python - "$@" <<'PY'
import pathlib, re, sys
p = pathlib.Path("pyproject.toml")
rows = [x.strip().replace(" ; ", "; ") for x in sys.argv[1].splitlines() if x.strip() and x.strip()[0] != "#"]
body = "".join(f'  "{x}",\n' for x in rows)
p.write_text(re.sub(r"\ndependencies = \[\n.*?\n\]", lambda _: f"\ndependencies = [\n{body}]", p.read_text(), count=1, flags=re.S))
PY
}
if [ "${1:-}" != --fijar ]; then
  write "starlette
uvicorn
httpx
numpy
soundfile
segno
uv"
  uv lock --upgrade
fi
write "$(uv export --frozen --no-dev --no-emit-project --no-hashes --no-annotate -q)"
uv lock
