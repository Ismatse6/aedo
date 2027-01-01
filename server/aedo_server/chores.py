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
RETRY = 2  # segundos hasta volver a probar si ya hay sitio
PIECE = 400  # resultados que se entregan cada vez


class Work(Protocol):
    """Lo que hay que hacer, por partes que duran segundos."""

    kind: str
    title: str
    total: int
    done: int

    def over(self) -> bool: ...
    def finite(self) -> bool: ...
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
    waits: str = ""  # `voice`: la voz está usando la tarjeta; `room`: espera a que haya sitio en ella
    until: float = 0.0  # mientras espera no se vuelve a probar hasta entonces, y los demás pueden seguir
    busy: bool = False  # hay una parte a medias, o hecha y sin apuntar todavía
    how: str | None = None  # qué hacer si no cabe con la voz (`Mind.how`)
    model: str | None = None  # el que lo está haciendo
    touched: float = field(default_factory=time.monotonic)  # la última vez que alguien lo ha pedido o ha leído en él

    @property
    def over(self) -> bool:
        return self.closed or self.error is not None or self.done

    @property
    def done(self) -> bool:
        """Está todo hecho, y lo último ya se puede recoger."""
        return self.work.over() and not self.busy


class Chores:
    def __init__(self, mind: Mind):
        self.mind = mind
        mind.ready = self._ready
        self.all: dict[tuple[str, str], Chore] = {}
        self.news = threading.Condition()
        self.now: Chore | None = None  # el que se está haciendo, para contarlo
        self.at: Chore | None = None  # el que tiene el modelo, o lo está intentando
        self.stopped = False
        self.thread: threading.Thread | None = None

    def add(self, owner: str, name: str, tag: str, work: Work, rev: int = 0, how: str | None = None) -> Chore:
        self._close(owner, name)
        c = Chore(owner, tag, work, rev=rev, how=how)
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

    def move(self, c: Chore, at: tuple[int, int], whole: bool, rev: int = 0, how: str | None = None) -> None:
        with self.news:
            if rev < c.rev:
                return
            c.rev = rev
            c.how = how or c.how
            c.moves += 1
            c.touched = time.monotonic()
            c.work.move(at, whole)
            c.resting = False
            c.until = 0
            self.news.notify_all()

    def drop(self, owner: str, name: str) -> bool:
        """Ya no lo quiere nadie. Si no queda nada más, el modelo suelta la tarjeta sin acabar la pregunta."""
        c = self._close(owner, name)
        with self.news:  # aquí dentro no se puede elegir otro trabajo: solo se corta el que ya no hace falta
            if c and self.at and self.at.closed:
                if all(x.waits for x in self._pending()):
                    self.mind.cut()
                else:
                    self.mind.cuts += 1  # detrás va otro: que acabe la frase si está en ella, pero que no empiece nada más
        return c is not None

    def _close(self, owner: str, name: str) -> Chore | None:
        with self.news:
            c = self.all.pop((owner, name), None)
            if c:
                c.closed = True
                self.news.notify_all()
            return c

    def state(self, c: Chore) -> str:
        """Qué pasa con él: se está haciendo, espera a la voz o a tener sitio, va detrás de otro, el administrador lo ha parado
        o no le hace falta nada más por ahora."""
        if c.resting or c.over:
            return "resting"
        if self.paused:
            return "paused"
        if c.waits and not (self.now is c and self.mind.working):
            return c.waits
        return "working" if self.now in (c, None) else "queued"

    @property
    def paused(self) -> bool:
        return self.mind.manager.store.read().paused

    def pause(self, on: bool) -> None:
        """Para o sigue con todos. Al parar, el modelo suelta la tarjeta en el momento."""
        self.mind.manager.store.update(paused=on)
        with self.news:
            if on:
                self.mind.cut()
            self.news.notify_all()

    def left(self, c: Chore) -> float | None:
        """Los segundos que le quedan, contando los que van delante. None si no hay manera de saberlo."""
        with self.news:
            if self.paused:
                return None
            # Los que esperan a tener sitio no hacen esperar a los demás.
            row = sorted((x for x in self._pending() if not x.waits), key=self._turn, reverse=True)
            if c not in row:
                return None
            own = [self._own(x) for x in row[: row.index(c) + 1]]
            return None if own[-1] is None else sum(x or 0 for x in own)

    def _own(self, c: Chore) -> float | None:
        if not c.work.finite():
            return None
        model = c.model or next((s.id for s in self.mind.installed()), "")
        rate, _ = self.mind.manager.pace.of(f"{model}.{c.work.kind}", self.mind.beside())
        return (c.work.total - c.work.done) / rate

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
                "over": c.done and len(items) == len(c.made),
                "state": self.state(c),
                "left": self.left(c),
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

    def _ready(self) -> None:
        """El modelo ya tiene la tarjeta: quien esperaba lo ve al momento."""
        with self.news:
            self.now = self.at
            self.news.notify_all()

    def _pending(self) -> list[Chore]:
        return [c for c in self.all.values() if not c.over and not c.resting]

    def _next(self) -> Chore | None:
        """Primero quien espera para leer, y después el último que alguien ha pedido o abierto: de uno en uno, sin alternarlos."""
        now = time.monotonic()
        return max((c for c in self._pending() if c.until <= now), key=self._turn, default=None)

    @staticmethod
    def _turn(c: Chore) -> tuple[bool, float]:
        return c.work.urgent(), c.touched

    def _loop(self) -> None:
        while True:
            with self.news:
                if self.stopped:
                    return
                for k in [k for k, x in self.all.items() if time.time() - x.seen > KEEP]:
                    self.all.pop(k).closed = True
                # Antes de mirar si están parados: lo que se corte desde aquí también corta lo que se elija ahora.
                self.mind.since = self.mind.cuts
                paused = self.paused
                was, c = self.now, None if paused else self._next()
                self.at = c
                if not (c and c.waits):
                    self.now = c
                if self.now is not was:
                    self.news.notify_all()
                if not c and self.mind.spec is None:
                    soon = min((x.until for x in self._pending()), default=None) if not paused else None
                    self.news.wait(600 if soon is None else max(0.05, soon - time.monotonic()))
                    continue
                if c:
                    c.busy = True
                moves = c.moves if c else 0
            if not c:
                # Sin trabajo no ocupa la tarjeta ni un momento. Tampoco si a los que quedan no les sirve este.
                self.mind.rest()
                continue
            made, wrong = None, None
            try:
                made = self._step(c)
            except Exception as e:  # noqa: BLE001  un libro que falla no deja sin traducir a los demás
                wrong = e
                if not isinstance(e, (EngineError, Busy)):
                    log.exception("Un trabajo con texto ha fallado")
            with self.news:
                c.busy = False
                if isinstance(wrong, Busy):
                    if not self.paused:
                        c.waits = wrong.why
                        c.until = time.monotonic() + RETRY
                elif wrong:
                    # Un tropiezo no estropea un libro; tres seguidos son una avería.
                    c.falls += 1
                    if c.falls >= 3:
                        known = isinstance(wrong, EngineError)
                        c.error = said(wrong) if known else tr("El modelo de lenguaje ha fallado.", "The language model failed.")
                    elif not self.stopped:
                        self.news.wait(0.5)
                else:
                    c.falls = 0
                    c.waits = ""
                    # Si la lectura se ha movido mientras tanto, hay que volver a mirarlo.
                    c.resting = made is None and c.moves == moves
                    c.made += made or []
                self.news.notify_all()

    def _step(self, c: Chore) -> list | None:
        """Una parte, y lo que ha costado: así se sabe lo que falta."""
        mind, work, voice = self.mind, c.work, self.mind.manager
        mind.how = c.how
        done, worked, start = work.done, mind.worked, time.monotonic()
        made = work.step(mind)
        if mind.spec:
            c.model = mind.spec.id
            shared = voice.speaking or voice.used > start
            voice.pace.add(f"{c.model}.{work.kind}", work.done - done, mind.worked - worked, shared)
        return made
