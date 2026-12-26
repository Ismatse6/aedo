"""Páginas escaneadas: el texto se reconoce en este ordenador y la imagen no se guarda."""

from __future__ import annotations

import base64
import threading
import time

from .engines import EngineError, Manager, Worker
from .registry import OCR
from .text import tr

REST = 120  # segundos sin páginas antes de cerrar el proceso


class Reader:
    def __init__(self, manager: Manager):
        self.manager = manager
        self.lock = threading.Lock()
        self.worker: Worker | None = None
        self.timer: threading.Timer | None = None
        self.used = 0.0

    def read(self, image: bytes) -> dict:
        m = self.manager
        if not m.installed(OCR):
            raise EngineError(tr("Falta instalar el lector de escaneados.", "The scan reader is not installed."))
        with self.lock:
            for attempt in (0, 1):
                if not self.worker or not self.worker.alive():
                    self.worker = Worker(OCR, m.python(OCR), m.script(OCR), {}, m.logs / "ocr.log")
                    self.worker.wait_ready(120)
                try:
                    head, _ = self.worker.ask({"image": base64.b64encode(image).decode()}, 120)
                    break
                except (EOFError, OSError, ValueError) as e:
                    self._close()
                    if attempt:
                        raise EngineError(tr("No se ha podido leer la página.", "The page could not be read.")) from e
            self.used = time.monotonic()
            if not self.timer:
                self._later(REST)
        return {k: head[k] for k in ("width", "height", "lines")}

    def _later(self, seconds: float) -> None:
        self.timer = threading.Timer(seconds, self._rest)
        self.timer.daemon = True
        self.timer.start()

    def _rest(self) -> None:
        with self.lock:
            self.timer = None
            left = REST - (time.monotonic() - self.used)
            if left > 1 and self.worker:
                self._later(left)
            else:
                self._close()

    def _close(self) -> None:
        if self.worker:
            self.worker.close()
        self.worker = None

    def close(self) -> None:
        with self.lock:
            if self.timer:
                self.timer.cancel()
                self.timer = None
            self._close()
