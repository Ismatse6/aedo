"""El modelo de lenguaje: traduce y averigua quién habla. Va en su propio proceso y comparte la tarjeta con la voz."""

from __future__ import annotations

import contextlib
import os
import secrets
import socket
import subprocess
import threading
import time
from pathlib import Path

import httpx

from . import registry
from .engines import NO_WINDOW, WINDOWS, EngineError, Manager
from .hardware import gpu
from .registry import Spec
from .text import tr

REST = 300  # segundos sin trabajo antes de soltar la tarjeta
COURTESY = 90  # lo que se espera, tras la última frase leída, para quitarle el sitio a la voz


class Busy(Exception):
    """La voz necesita la tarjeta: hay que volver a intentarlo más tarde."""


class Mind:
    def __init__(self, manager: Manager):
        self.manager = manager
        manager.mind = self
        self.lock = threading.Lock()  # una pregunta a la vez
        self.spec: Spec | None = None
        self.proc: subprocess.Popen | None = None
        self.http: httpx.Client | None = None
        self.log = None
        self.stopped = False  # el servidor se apaga: ya no arranca nada más
        self.moved = False  # se ha cerrado a propósito, para dejar sitio a la voz
        self.used = 0.0
        self.timer: threading.Timer | None = None

    # Qué hay

    def installed(self) -> list[Spec]:
        """Los que se pueden usar, el mejor primero."""
        return sorted((s for s in registry.TEXTS if self.manager.installed(s)), key=lambda s: -s.rank)

    def current(self) -> Spec | None:
        return self.spec if self.proc and self.proc.poll() is None else None

    def _voice(self) -> Spec | None:
        """La voz con la que hay que convivir: la que está cargada, o la que se cargará."""
        return registry.BY_ID.get(self.manager.current() or self.manager.store.read().engine or "")

    def apart(self, spec: Spec) -> bool:
        """No cabe junto a la voz: se turnan."""
        return not registry.together(self._voice(), spec, gpu())

    def translator(self, lang: str) -> Spec | None:
        """De los que saben ese idioma, el mejor de los que caben junto a la voz. Turnarse en cada página dejaría cortes al escuchar."""
        have = [s for s in self.installed() if registry.speaks(s, lang)]
        return next((s for s in have if not self.apart(s)), have[0] if have else None)

    def reader(self) -> Spec | None:
        """El que sabe reconocer personajes."""
        return next((s for s in self.installed() if s.extra.get("cast")), None)

    # Preguntar

    def chat(
        self,
        spec: Spec,
        text: str,
        *,
        schema: dict | None = None,
        most: int = 2000,
        heat: float = 0,
        probs: bool = False,
        patience: float = COURTESY,
    ) -> tuple[str, list[tuple[str, float]]]:
        """La respuesta y, con `probs`, lo seguro que estaba de cada trozo."""
        with self.lock:
            self._ready(spec, patience)
            body = {
                "messages": [{"role": "user", "content": text}],
                "temperature": heat,
                "max_tokens": most,
                "chat_template_kwargs": {"enable_thinking": False},
                **({"logprobs": True} if probs else {}),
            }
            if schema:
                body["response_format"] = {"type": "json_schema", "json_schema": {"name": "r", "schema": schema, "strict": True}}
            try:
                r = self.http.post("/v1/chat/completions", json=body)
                r.raise_for_status()
                choice = r.json()["choices"][0]
            except httpx.HTTPStatusError as e:
                raise EngineError(
                    tr("El modelo de lenguaje no ha podido con el texto.", "The language model could not handle the text.")
                ) from e
            except (httpx.HTTPError, ValueError, KeyError) as e:
                if self.moved:
                    raise Busy from e
                self._drop()
                raise EngineError(
                    tr("El modelo de lenguaje se ha cerrado de forma inesperada.", "The language model closed unexpectedly.")
                ) from e
            finally:
                self.used = time.monotonic()
        seen = (choice.get("logprobs") or {}).get("content") or []
        return choice["message"].get("content") or "", [(x["token"], x["logprob"]) for x in seen]

    def _ready(self, spec: Spec, patience: float) -> None:
        if self.stopped:
            raise Busy
        if self.current() is spec:
            return
        self._drop()
        home = self.manager.dir(spec)
        name = "llama-server.exe" if WINDOWS else "llama-server"
        program = next((home / "bin").rglob(name), None)
        if not program:
            raise EngineError(tr(f"Hay que volver a instalar {spec.name}.", f"{spec.name} has to be installed again."))
        with socket.socket() as s:
            s.bind(("127.0.0.1", 0))
            port = s.getsockname()[1]
        key = secrets.token_hex(16)
        with self.manager.lend(lambda: self.apart(spec), patience) as free:
            if not free or self.stopped:
                raise Busy
            self._launch(self._command(program, home, spec, port), spec, key)
            if self.stopped:  # `close` ha podido pasar justo antes de que hubiera algo que cerrar
                self._drop()
                raise Busy
        self.http = httpx.Client(
            base_url=f"http://127.0.0.1:{port}", headers={"Authorization": f"Bearer {key}"}, timeout=600, trust_env=False
        )
        end = time.monotonic() + 300
        while time.monotonic() < end and self.proc.poll() is None:
            with contextlib.suppress(httpx.HTTPError):
                if self.http.get("/health", timeout=2).status_code == 200:
                    if not self.timer:
                        self._later(REST)
                    return
            time.sleep(0.2)
        moved = self.moved
        self._drop()
        if moved:
            raise Busy
        raise EngineError(tr("El modelo de lenguaje no ha arrancado.", "The language model did not start."))

    @staticmethod
    def _command(program: Path, home: Path, spec: Spec, port: int) -> list[str]:
        return [
            str(program), "-m", str(home / "texto.gguf"), "--host", "127.0.0.1", "--port", str(port),
            "-c", str(spec.extra["ctx"]), "-np", "1", "-fa", "on", "--jinja", "--offline", "--no-webui", "--cache-ram", "0",
            # Lo que no quepa en la tarjeta va al procesador, en vez de no arrancar.
            "--fit-target", "256",
        ]  # fmt: skip

    def _launch(self, command: list[str], spec: Spec, key: str) -> None:
        self.moved = False
        try:
            self.log = open(self.manager.logs / f"{spec.id}.log", "w", encoding="utf-8", errors="replace")  # noqa: SIM115
            self.proc = subprocess.Popen(
                command,
                env={**os.environ, "LLAMA_API_KEY": key},
                stdin=subprocess.DEVNULL,
                stdout=self.log,
                stderr=self.log,
                **NO_WINDOW,
            )
        except OSError as e:
            self._drop()
            raise EngineError(tr("El modelo de lenguaje no ha arrancado.", "The language model did not start.")) from e
        self.spec = spec

    # Dejar sitio

    def make_room(self, voice: Spec) -> None:
        """Se va a cargar una voz. Quien escucha va delante."""
        now, proc = self.current(), self.proc
        if now and proc and not registry.together(voice, now, gpu()):
            self.moved = True
            proc.kill()
            proc.wait()

    def _drop(self) -> None:
        if self.http:
            self.http.close()
        if self.proc:
            self.proc.kill()
            self.proc.wait()
        if self.log:
            self.log.close()
        self.http = self.proc = self.log = self.spec = None

    def _later(self, seconds: float) -> None:
        self.timer = threading.Timer(seconds, self._rest)
        self.timer.daemon = True
        self.timer.start()

    def _rest(self) -> None:
        with self.lock:
            self.timer = None
            left = REST - (time.monotonic() - self.used)
            if left > 1 and self.proc:
                self._later(left)
            else:
                self._drop()

    def close(self, spec: Spec | None = None) -> None:
        """Con `spec`, solo si es ese el que está en marcha."""
        if spec and self.spec is not spec:
            return
        self.stopped = self.stopped or not spec
        if proc := self.proc:
            self.moved = True
            proc.kill()  # la pregunta a medias termina ya
        with self.lock:
            if self.timer:
                self.timer.cancel()
                self.timer = None
            self._drop()
