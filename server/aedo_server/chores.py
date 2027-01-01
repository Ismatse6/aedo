"""Trabajos con el texto de un libro: traducirlo o averiguar quién habla. Siguen aunque el móvil se vaya.

Nada de esto llega al disco: ni el texto ni lo que sale de él. Si el servidor se reinicia, el móvil vuelve a pedir lo que le falte.
"""

from __future__ import annotations

import logging
import threading
import time
from dataclasses import dataclass, field
from typing import Protocol

from .engines import EngineError
from .mind import Busy, Mind
from .text import localized, said, tr

log = logging.getLogger("aedo")
PER_DEVICE = 20
KEEP = 86400  # lo que espera un trabajo sin que nadie lo recoja
PIECE = 400  # resultados que se entregan cada vez


class Work(Protocol):
    """Lo que hay que hacer, por partes que duran segundos."""

    total: int
    done: int

    def over(self) -> bool: ...
    def urgent(self) -> bool:
        """Hay alguien esperando a leer justo lo siguiente."""

    def step(self, mind: Mind) -> list | None:
        """Una parte. None: por ahora no hace falta más, hasta que la lectura avance."""

    def move(self, at: tuple[int, int], whole: bool) -> None: ...


@dataclass
class Chore:
    owner: str
    tag: str
    work: Work
    made: list = field(default_factory=list)
    taken: int = 0  # los anteriores ya están en el móvil, y aquí se olvidan
    seen: float = field(default_factory=time.time)
    error: str | None = None
    closed: bool = False
    resting: bool = False
    rev: int = 0  # el último cambio de lectura que ha mandado la app: pueden llegar desordenados
    moves: int = 0
    falls: int = 0  # tropiezos seguidos
    waits: bool = False  # la voz está usando la tarjeta
    touched: float = field(default_factory=time.monotonic)  # la última vez que alguien lo ha pedido o ha leído en él

    @property
    def over(self) -> bool:
        return self.closed or self.error is not None or self.work.over()


class Chores:
    def __init__(self, mind: Mind):
        self.mind = mind
        self.all: dict[tuple[str, str], Chore] = {}
        self.news = threading.Condition()
        self.now: Chore | None = None  # el que se está haciendo
        self.stopped = False
        self.thread: threading.Thread | None = None

    def add(self, owner: str, name: str, tag: str, work: Work, rev: int = 0) -> Chore:
        self.drop(owner, name)
        c = Chore(owner, tag, work, rev=rev)
        with self.news:
            # El más olvidado deja su sitio: quien lo quiera lo volverá a pedir.
            while len(mine := [k for k in self.all if k[0] == owner]) >= PER_DEVICE:
                self.all.pop(min(mine, key=lambda k: self.all[k].seen)).closed = True
            self.all[owner, name] = c
            if not self.thread:
                self.thread = threading.Thread(target=self._loop, daemon=True)
                self.thread.start()
            self.news.notify_all()
        return c

    def get(self, owner: str, name: str) -> Chore | None:
        with self.news:
            if c := self.all.get((owner, name)):
                c.seen = time.time()
            return c

    def move(self, c: Chore, at: tuple[int, int], whole: bool, rev: int = 0) -> None:
        with self.news:
            if rev < c.rev:
                return
            c.rev = rev
            c.moves += 1
            c.touched = time.monotonic()
            c.work.move(at, whole)
            c.resting = False
            self.news.notify_all()

    def drop(self, owner: str, name: str) -> bool:
        with self.news:
            c = self.all.pop((owner, name), None)
            if c:
                c.closed = True
                self.news.notify_all()
            return c is not None

    def state(self, c: Chore) -> str:
        """Qué pasa con él: se está haciendo, espera a la voz, va detrás de otro o no le hace falta nada más por ahora."""
        if c.resting or c.over:
            return "resting"
        if c.waits:
            return "voice"
        return "working" if self.now in (c, None) else "queued"

    def mark(self, c: Chore) -> str:
        """Cambia con lo que la app enseña de él, aunque no haya nada nuevo que recoger."""
        return f"{c.work.done}-{self.state(c)}"

    def wait(self, c: Chore, start: int, seconds: float, mark: str | None = None) -> None:
        """Hasta que haya algo nuevo. Con `mark`, también si ya no va por donde la app cree."""
        until = time.monotonic() + seconds
        start = max(start, c.taken)
        with self.news:
            while (
                not self.stopped
                and not c.over
                and c.taken + len(c.made) <= start
                and mark in (None, self.mark(c))
                and (left := until - time.monotonic()) > 0
            ):
                self.news.wait(left)

    def take(self, c: Chore, start: int, spanish: bool = True) -> dict:
        """Lo que hay desde un punto. Pedirlo confirma que lo anterior ha llegado."""
        with self.news:
            start = min(c.taken + len(c.made), max(start, c.taken))
            del c.made[: start - c.taken]
            c.taken = start
            items = c.made[:PIECE]
            return {
                "tag": c.tag,
                "total": c.work.total,
                "done": c.work.done,
                "next": start + len(items),
                "over": c.work.over() and len(items) == len(c.made),
                "state": self.state(c),
                "mark": self.mark(c),
                "error": localized(c.error, spanish),
                "items": items,
            }

    def close(self) -> None:
        with self.news:
            self.stopped = True
            self.news.notify_all()
        self.mind.close()
        if self.thread:
            self.thread.join(5)

    # El trabajo

    def _next(self) -> Chore | None:
        """Primero quien espera para leer, y después el último que alguien ha pedido o abierto: de uno en uno, sin alternarlos."""
        ready = [c for c in self.all.values() if not c.over and not c.resting]
        return max(ready, key=lambda c: (c.work.urgent(), c.touched), default=None)

    def _loop(self) -> None:
        while True:
            with self.news:
                if self.stopped:
                    return
                for k in [k for k, x in self.all.items() if time.time() - x.seen > KEEP]:
                    self.all.pop(k).closed = True
                was, c = self.now, self._next()
                self.now = c
                if c is not was:
                    self.news.notify_all()
                if not c:
                    self.news.wait(600)
                    continue
                moves = c.moves
            try:
                made = c.work.step(self.mind)
            except Busy:
                with self.news:
                    if not c.waits:
                        c.waits = True
                        self.news.notify_all()
                    if not self.stopped:
                        self.news.wait(2)
                continue
            except Exception as e:  # noqa: BLE001  un libro que falla no deja sin traducir a los demás
                known = isinstance(e, EngineError)
                if not known:
                    log.exception("Un trabajo con texto ha fallado")
                with self.news:
                    # Un tropiezo no estropea un libro; tres seguidos son una avería.
                    c.falls += 1
                    if c.falls >= 3:
                        c.error = said(e) if known else tr("El modelo de lenguaje ha fallado.", "The language model failed.")
                        self.news.notify_all()
                    elif not self.stopped:
                        self.news.wait(0.5)
                continue
            with self.news:
                c.falls = 0
                c.waits = False
                # Si la lectura se ha movido mientras tanto, hay que volver a mirarlo.
                c.resting = made is None and c.moves == moves
                c.made += made or []
                self.news.notify_all()
