"""Encargos: el audio de un libro entero, o de una parte, que se prepara aunque el móvil se vaya.

El texto solo está en la memoria. El audio espera en el disco a que el móvil lo recoja, y entonces se borra.
"""

from __future__ import annotations

import collections
import json
import secrets
import shutil
import struct
import threading
import time
from dataclasses import dataclass, field
from pathlib import Path

from .audio import encode
from .engines import BEHIND, EngineError, Job, Manager
from .speech import ask, finish
from .text import localized, said, tr

MAX_LINES = 60_000
PER_DEVICE = 20
PIECE = 3_000_000  # lo que se entrega cada vez, en bytes
KEEP = 3 * 86400  # lo que espera un encargo sin que nadie lo recoja
ROOM = 1_000_000_000  # siempre queda al menos esto libre en el disco
AHEAD = 3
COURTESY = 90
LETTERS = 15.5  # las que se leen en un segundo


@dataclass
class Batch:
    owner: str
    tag: str
    engine: str
    voice: dict
    lang: str
    lines: list[tuple[str, str, float, dict | None]]  # con su voz, si es la de un personaje
    dir: Path
    made: list[tuple[int, float]] = field(default_factory=list)  # tamaño y segundos de cada frase; 0 si no se ha podido
    taken: int = 0
    seen: float = field(default_factory=time.time)
    error: str | None = None
    closed: bool = False

    @property
    def over(self) -> bool:
        return self.closed or self.error is not None or len(self.made) >= len(self.lines)


class Batches:
    def __init__(self, root: Path, manager: Manager):
        self.root = root / "encargos"
        self.manager = manager
        # El texto de los encargos de antes ya no está: el móvil vuelve a pedir lo que le falte.
        shutil.rmtree(self.root, ignore_errors=True)
        self.all: dict[tuple[str, str], Batch] = {}
        self.news = threading.Condition()
        self.now: Batch | None = None  # el que se está haciendo
        self.stopped = False
        self.thread: threading.Thread | None = None

    def add(
        self,
        owner: str,
        name: str,
        tag: str,
        engine: str,
        voice: dict,
        lang: str,
        lines: list[tuple[str, str, float, dict | None]],
    ) -> Batch:
        self.drop(owner, name)
        b = Batch(owner, tag, engine, voice, lang, lines, self.root / secrets.token_hex(8))
        b.dir.mkdir(parents=True, exist_ok=True)
        with self.news:
            if sum(o == owner for o, _ in self.all) >= PER_DEVICE:
                shutil.rmtree(b.dir, ignore_errors=True)
                raise EngineError(tr("Hay demasiadas descargas a la vez.", "There are too many downloads at once."))
            self.all[owner, name] = b
            if not self.thread:
                self.thread = threading.Thread(target=self._loop, daemon=True)
                self.thread.start()
            self.news.notify_all()
        return b

    def get(self, owner: str, name: str) -> Batch | None:
        with self.news:
            if b := self.all.get((owner, name)):
                b.seen = time.time()
            return b

    def drop(self, owner: str, name: str) -> bool:
        with self.news:
            b = self.all.pop((owner, name), None)
            if b:
                b.closed = True
                self.news.notify_all()
        if b:
            shutil.rmtree(b.dir, ignore_errors=True)
        return b is not None

    def wait(self, b: Batch, start: int, seconds: float) -> None:
        """Hasta que haya algo nuevo desde esa frase."""
        until = time.monotonic() + seconds
        start = max(start, b.taken)
        with self.news:
            while not self.stopped and not b.over and len(b.made) <= start and (left := until - time.monotonic()) > 0:
                self.news.wait(left)

    def take(self, b: Batch, start: int, spanish: bool = True) -> bytes:
        """Las frases listas desde una dada. Pedirlas confirma que las anteriores ya están en el móvil, y se borran aquí."""
        ready = len(b.made)
        start = min(ready, max(start, b.taken))
        for i in range(b.taken, start):
            (b.dir / str(i)).unlink(missing_ok=True)
        b.taken = start
        items, data, i = [], bytearray(), start
        while i < ready and len(data) < PIECE:
            size, seconds = b.made[i]
            items.append([b.lines[i][0], size, round(seconds, 3)])
            if size:
                data += (b.dir / str(i)).read_bytes()
            i += 1
        head = {
            "tag": b.tag,
            "total": len(b.lines),
            "ready": ready,
            "next": i,
            "error": localized(b.error, spanish),
            "paused": self.manager.store.read().paused,
            "left": self.left(b),
            "items": items,
        }
        text = json.dumps(head).encode()
        return struct.pack(">I", len(text)) + text + data

    def left(self, b: Batch) -> float:
        """Los segundos que le quedan, por las letras que faltan."""
        pace, _ = self.manager.pace.of(b.engine, False)
        return sum(len(text) for _, text, *_ in b.lines[len(b.made) :]) / LETTERS / pace

    def wake(self) -> None:
        """El administrador ha parado los trabajos, o les ha dejado seguir."""
        with self.news:
            self.news.notify_all()

    def close(self) -> None:
        with self.news:
            self.stopped = True
            self.news.notify_all()
        if self.thread:
            self.thread.join(5)
        shutil.rmtree(self.root, ignore_errors=True)

    # El trabajo

    def _loop(self) -> None:
        while True:
            with self.news:
                if self.stopped:
                    return
                # Primero quien está esperando, y después quien lo dejó encargado y se fue.
                b = max((x for x in self.all.values() if not x.over), key=lambda x: x.seen, default=None)
                self.now = b
                if not b:
                    self.news.wait(600)
                old = [k for k, x in self.all.items() if time.time() - x.seen > KEEP]
            for k in old:
                self.drop(*k)
            if b and not b.closed:
                try:
                    self._make(b)
                except (EngineError, OSError) as e:
                    self._tell(b, error=said(e) if isinstance(e, EngineError) else str(e))

    def _tell(self, b: Batch, made: tuple[int, float] | None = None, error: str | None = None) -> None:
        with self.news:
            if made:
                b.made.append(made)
            b.error = error
            self.news.notify_all()

    def _polite(self, b: Batch) -> None:
        """Si alguien escucha con otro motor, cambiarlo a cada frase los dejaría a los dos sin voz: se espera a que acabe."""
        m = self.manager
        with self.news:
            while (
                not self.stopped
                and not b.closed
                and (m.store.read().paused or (m.current() not in (None, b.engine) and time.monotonic() - m.heard < COURTESY))
            ):
                self.news.wait(5)

    def _wait(self, b: Batch, jobs: list[Job]) -> bool:
        for j in jobs:
            while not j.done.wait(0.5):
                if self.stopped or b.closed:
                    return False
        return True

    def _make(self, b: Batch) -> None:
        asked: collections.deque[list[Job]] = collections.deque()
        following = len(b.made)
        streak = 0
        try:
            while not b.closed and not self.stopped and len(b.made) < len(b.lines):
                self._polite(b)
                if b.closed or self.stopped:
                    return
                # Unas cuantas por delante, para que la tarjeta no pare mientras se comprime la anterior.
                while len(asked) < AHEAD and following < len(b.lines):
                    _, text, _, voice = b.lines[following]
                    asked.append(ask(self.manager, text, b.engine, voice or b.voice, b.lang, BEHIND))
                    following += 1
                i = len(b.made)
                _, text, pause, voice = b.lines[i]
                jobs = asked[0]
                if not self._wait(b, jobs):
                    return
                if any(j.error for j in jobs):
                    self._polite(b)
                    if b.closed or self.stopped:
                        return
                    asked[0] = jobs = ask(self.manager, text, b.engine, voice or b.voice, b.lang, BEHIND)
                    if not self._wait(b, jobs):
                        return
                asked.popleft()
                if bad := next((j.error for j in jobs if j.error), None):
                    # Una frase imposible no estropea un libro; varias seguidas son una avería.
                    streak += 1
                    if streak >= 5:
                        raise EngineError(bad)
                    self._tell(b, (0, 0.0))
                    continue
                streak = 0
                if shutil.disk_usage(b.dir).free < ROOM:
                    raise EngineError(
                        tr("El ordenador del servidor no tiene espacio libre.", "The server's computer has no free space.")
                    )
                x, sr = finish(jobs, pause)
                data = encode(x, sr, "mp3")
                (b.dir / str(i)).write_bytes(data)
                self._tell(b, (len(data), len(x) / sr))
        except FileNotFoundError:
            if not b.closed:
                raise
        finally:
            for jobs in asked:
                for j in jobs:
                    self.manager.abandon(j)
