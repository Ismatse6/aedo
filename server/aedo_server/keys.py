"""Quién llama. La app firma cada petición con su clave, que así no viaja por la red.

La firma cubre el método, la dirección, la hora y un número que no se repite: quien la copie no puede volver a usarla.
El servidor contesta con otra firma que solo puede hacer quien conoce esa clave, y con ella la app sabe que habla con el
suyo y no con otro ordenador que ha encontrado en la misma dirección. No cifra: para eso están Tailscale o el túnel.
"""

from __future__ import annotations

import hmac
import re
import secrets
import time
from hashlib import sha256

from .config import Device, Store

WINDOW = 120  # segundos que puede ir mal el reloj; a quien vaya peor se le dice la hora
SHAPE = re.compile(r"([0-9a-f]{16})\.(\d{1,12})\.([0-9a-f]{16,64})\.([0-9a-f]{64})")


def mac(digest: str, message: str) -> str:
    return hmac.new(digest.encode(), message.encode("utf-8", "surrogatepass"), sha256).hexdigest()


def name_of(digest: str) -> str:
    """Con lo que un dispositivo dice cuál es, sin enseñar nada de su clave."""
    return sha256(f"aedo:{digest}".encode()).hexdigest()[:16]


def sign(digest: str, method: str, path: str, query: str, at: int, nonce: str) -> str:
    return mac(digest, f"{method}\n{path}\n{query}\n{at}\n{nonce}")


class Keys:
    """Capa que reconoce al dispositivo antes de que nadie atienda la petición."""

    def __init__(self, app, store: Store):
        self.app = app
        self.store = store
        self.used: dict[str, float] = {}

    def _check(self, scope, value: str) -> tuple[Device | None, str | None]:
        """El dispositivo y la firma con la que contestarle. Sin dispositivo pero con firma, su reloj va mal."""
        kind, _, rest = value.partition(" ")
        rest = rest.strip()
        if kind.lower() == "bearer":  # otros programas, y las versiones de la app anteriores a esta
            return self.store.find_token(rest), None
        if kind.lower() != "aedo" or not (m := SHAPE.fullmatch(rest)):
            return None, None
        name, at, nonce, signature = m[1], int(m[2]), m[3], m[4]
        dev = next((d for d in self.store.read().devices if secrets.compare_digest(name_of(d.token), name)), None)
        if not dev:
            return None, None
        query = scope.get("query_string", b"").decode("latin-1")
        if not secrets.compare_digest(sign(dev.token, scope["method"], scope["path"], query, at, nonce), signature):
            return None, None
        proof, now = mac(dev.token, f"yes\n{signature}"), time.time()
        if abs(now - at) > WINDOW:
            return None, proof
        self.used = {k: t for k, t in self.used.items() if t > now} if len(self.used) > 5000 else self.used
        if self.used.get(signature, 0) > now:
            return None, None
        self.used[signature] = now + 2 * WINDOW
        self.store.touch(dev)
        return dev, proof

    async def __call__(self, scope, receive, send):
        if scope["type"] != "http":
            return await self.app(scope, receive, send)
        value = next((v for k, v in scope["headers"] if k == b"authorization"), b"").decode("latin-1")
        dev, proof = self._check(scope, value)
        scope["aedo.device"], scope["aedo.late"] = dev, bool(proof and not dev)

        async def reply(message):
            if message["type"] == "http.response.start":
                message["headers"] = [*message.get("headers", []), (b"x-aedo-proof", proof.encode())]
            await send(message)

        await self.app(scope, receive, reply if proof else send)
