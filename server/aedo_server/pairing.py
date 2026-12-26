"""Códigos de un solo uso para enlazar dispositivos."""

from __future__ import annotations

import json
import secrets
import threading
import time
from pathlib import Path

# Sin 0/O, 1/I/L ni vocales: no se confunden al leerlos ni forman palabras.
ALPHABET = "BCDFGHJKMNPQRSTVWXZ23456789"
TTL = 15 * 60
MAX_FAILS = 12
# Por el túnel llega cualquiera de internet: menos intentos cada uno, y un tope entre todos que no frena a los de casa.
PUBLIC_FAILS = 5
PUBLIC_ALL = 40


def normalize(code: str) -> str:
    return "".join(c for c in code.upper() if c.isalnum())


class Pairing:
    """Los códigos viven en un archivo para que `aedo-server pair` sirva con el servicio ya en marcha."""

    def __init__(self, root: Path):
        self.path = root / "pairing.json"
        self.lock = threading.Lock()
        self.fails: list[tuple[float, str, bool]] = []

    def _load(self) -> dict[str, tuple[float, str]]:
        """Cada código, con cuándo caduca y quién lo pidió."""
        try:
            now = time.time()
            return {k: (v[0], str(v[1])) for k, v in json.loads(self.path.read_text()).items() if v[0] > now}
        except (OSError, ValueError, AttributeError, TypeError, IndexError):
            return {}

    def _save(self, codes: dict[str, tuple[float, str]]) -> None:
        self.path.touch(mode=0o600, exist_ok=True)
        self.path.write_text(json.dumps(codes))

    def new(self, by: str = "") -> str:
        with self.lock:
            codes = self._load()
            code = "".join(secrets.choice(ALPHABET) for _ in range(8))
            codes[code] = (time.time() + TTL, by)
            self._save(dict(sorted(codes.items(), key=lambda x: x[1][0])[-5:]))
            return f"{code[:4]}-{code[4:]}"

    def blocked(self, source: str = "", public: bool = False) -> bool:
        now = time.time()
        self.fails = [f for f in self.fails if now - f[0] < 600]
        mine = sum(s == source for _, s, _ in self.fails)
        return mine >= (PUBLIC_FAILS if public else MAX_FAILS) or (public and sum(p for *_, p in self.fails) >= PUBLIC_ALL)

    def redeem(self, code: str, source: str = "", public: bool = False) -> str | None:
        """Quién invitó, o None si el código no vale."""
        with self.lock:
            codes = self._load()
            wanted = normalize(code)
            hit = next((c for c in codes if secrets.compare_digest(c.encode(), wanted.encode())), None)
            if hit is None:
                self.fails.append((time.time(), source, public))
                return None
            _, by = codes.pop(hit)
            self._save(codes)
            return by
