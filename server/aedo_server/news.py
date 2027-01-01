"""Mira una vez al día si hay una versión nueva. Solo avisa: instalarla lo decide quien administra el servidor."""

from __future__ import annotations

import re
import threading

import httpx

from . import __version__
from .config import BETA, SITE

DAY = 86400


def rank(version: str) -> tuple[int, ...]:
    return tuple(int(n) for n in version.split("."))


def newest(timeout: float = 15) -> str | None:
    """La versión publicada, si es posterior a esta. Una beta no avisa: la siguiente se instala a mano."""
    if BETA:
        return None
    try:
        v = httpx.get(f"{SITE}/dl/app.json", timeout=timeout, headers={"User-Agent": "Aedo-Server"}).json()["version"]
    except (httpx.HTTPError, ValueError, KeyError, TypeError):
        return None
    good = isinstance(v, str) and re.fullmatch(r"\d{1,4}\.\d{1,4}\.\d{1,4}", v)
    return v if good and rank(v) > rank(__version__) else None


class News:
    def __init__(self):
        self.version: str | None = None
        self.stop = threading.Event()
        threading.Thread(target=self._loop, daemon=True).start()

    def _loop(self) -> None:
        while not self.stop.is_set():
            self.version = newest() or self.version
            self.stop.wait(DAY)

    def close(self) -> None:
        self.stop.set()
