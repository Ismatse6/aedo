"""El modelo de lenguaje: traduce y averigua quién habla. Va en su propio proceso y comparte la tarjeta con la voz."""

from __future__ import annotations

import contextlib
import os
import secrets
import socket
import subprocess
import threading
import time
from collections.abc import Callable
from pathlib import Path

import httpx

from . import registry
from .card import Look, look
from .engines import NO_WINDOW, WINDOWS, EngineError, Manager
from .registry import Spec
from .text import tr

COURTESY = 90  # lo que se espera, tras la última frase leída, para quitarle el sitio a la voz


class Busy(Exception):
    """La voz necesita la tarjeta, o no hay sitio en ella (`room`): hay que volver a intentarlo más tarde."""

    def __init__(self, why: str = "voice"):
        super().__init__(why)
        self.why = why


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
        # Las veces que se le ha quitado la tarjeta, y las que iban al elegir el trabajo de ahora. Si no coinciden, ese trabajo no
        # sigue, aunque se cortara antes de que hubiera un proceso que cerrar.
        self.cuts = self.since = 0
        # Qué hacer si no cabe junto a la voz, según quien ha pedido el trabajo: turnarse con ella (`turn`), esperar a que haya
        # sitio (`wait`) o usar el pequeño (`small`). Sin decirlo, el pequeño si sabe hacerlo, y si no, turnarse.
        self.how: str | None = None
        self.worked = 0.0  # segundos contestando preguntas, sin contar lo que se espera
        self._seen: tuple[float, Look] | None = None
        self.ready: Callable[[], None] = lambda: None  # se llama al cargarse un modelo

    # Qué hay

    def installed(self) -> list[Spec]:
        """Los que se pueden usar, el mejor primero."""
        return sorted((s for s in registry.TEXTS if self.manager.installed(s)), key=lambda s: -s.rank)

    def current(self) -> Spec | None:
        return self.spec if self.proc and self.proc.poll() is None else None

    @property
    def working(self) -> bool:
        """Está contestando, y no solo esperando a tener la tarjeta."""
        return self.lock.locked() and self.current() is not None

    def beside(self) -> bool:
        """Va a la vez que una voz que alguien escucha, y los dos más despacio."""
        return self.manager.listened() and self.manager.current() is not None

    def _voice(self) -> Spec | None:
        """La voz con la que hay que convivir: la que está cargada, o la que se cargará. Una que no usa la tarjeta no estorba."""
        voice = registry.BY_ID.get(self.manager.current() or self.manager.store.read().engine or "")
        return voice if voice and voice.vram_mb else None

    def look(self) -> Look:
        """Cómo está la tarjeta. Preguntarlo cuesta: una respuesta vale un momento."""
        if not self._seen or time.monotonic() - self._seen[0] > 1:
            voice, proc, spec = self.manager.worker, self.proc, self.current()
            loaded = [(voice.spec, voice.proc.pid)] if voice else []
            self._seen = time.monotonic(), look([*loaded, (spec, proc.pid)] if spec and proc else loaded, self.manager.vram)
        return self._seen[1]

    def apart(self, spec: Spec) -> bool:
        """No cabe junto a la voz: se turnan."""
        voice = self._voice()
        if not voice or (self.current() is spec and self.manager.current()):
            return False
        return not self.look().room(voice, spec)

    def fits(self, spec: Spec) -> bool:
        """Puede empezar ya sin quitarle el sitio a nadie."""
        now, voice = self.look(), self._voice()
        loaded = voice and self.manager.current()
        return self.current() is spec or now.room(voice, spec) or (not loaded and now.alone(spec))

    def plan(self, kind: str, lang: str = "") -> dict | None:
        """Lo que pasaría al encargar algo ahora: qué modelo lo haría, si cabe, y a qué velocidad. Si no cabe, qué se puede hacer."""
        best = self.reader() if kind == "cast" else self.translator(lang, "turn")
        if not best:
            return None
        now, m = self.look(), self.manager
        voice, alone = self._voice(), now.alone(best)
        fits = self.current() is best or now.room(voice, best) or (alone and not voice)
        small = self.translator(lang, "small") if kind == "translate" else None

        def way(how: str | None, spec: Spec, shared: bool) -> dict:
            pace, sure = m.pace.of(f"{spec.id}.{kind}", shared)
            if now.gpu.busy > 30 and not m.speaking and not self.working:
                pace *= max(0.3, 1 - now.gpu.busy / 100)  # otro programa está usando la tarjeta
            return {"how": how, "name": spec.name, "mb": spec.vram_mb, "pace": pace, "sure": sure}

        ways = [way(None, best, self.beside())]
        if not fits:
            ways = [way("turn", best, False), way("wait", best, False)]
            if small and small is not best:
                ways.append(way("small", small, self.beside()))
        return {
            "fits": fits,
            "loaded": self.current() is best,
            # Por qué no cabe: por la voz, o por lo que ocupan otros programas.
            "why": None if fits else "voice" if alone else "others",
            "total_mb": now.gpu.vram_total_mb,
            "used_mb": now.used,
            "ways": ways,
        }

    def translator(self, lang: str, how: str | None = None) -> Spec | None:
        """De los que saben ese idioma, el mejor de los que caben junto a la voz. Turnarse en cada página dejaría cortes al escuchar."""
        have = [s for s in self.installed() if registry.speaks(s, lang)]
        if how and have:
            return have[-1] if how == "small" else have[0]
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
            self._check()
            self._ready(spec, patience)
            self._check()
            body = {
                "messages": [{"role": "user", "content": text}],
                "temperature": heat,
                "max_tokens": most,
                "chat_template_kwargs": {"enable_thinking": False},
                **({"logprobs": True} if probs else {}),
            }
            if schema:
                body["response_format"] = {"type": "json_schema", "json_schema": {"name": "r", "schema": schema, "strict": True}}
            start = time.monotonic()
            try:
                r = self.http.post("/v1/chat/completions", json=body)
                r.raise_for_status()
                choice = r.json()["choices"][0]
            except httpx.HTTPStatusError as e:
                raise EngineError(
                    tr("El modelo de lenguaje no ha podido con el texto.", "The language model could not handle the text.")
                ) from e
            except (httpx.HTTPError, ValueError, KeyError) as e:
                self._check()
                self._drop()
                raise EngineError(
                    tr("El modelo de lenguaje se ha cerrado de forma inesperada.", "The language model closed unexpectedly.")
                ) from e
            finally:
                self.worked += time.monotonic() - start
        seen = (choice.get("logprobs") or {}).get("content") or []
        return choice["message"].get("content") or "", [(x["token"], x["logprob"]) for x in seen]

    def _check(self) -> None:
        """Se ha quitado de en medio a propósito desde que se eligió el trabajo: no es una avería, y ya volverá."""
        if self.stopped or self.cuts != self.since:
            self.since = self.cuts
            raise Busy

    def _ready(self, spec: Spec, patience: float) -> None:
        if self.current() is spec:
            return self.ready()
        if self.how == "wait" and not self.fits(spec):
            raise Busy("room")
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
            if not free:
                raise Busy
            self._check()
            self._drop()
            self._launch(self._command(program, home, spec, port), spec, key)
            try:
                self._check()  # se ha podido cortar justo antes de que hubiera algo que cerrar
            except Busy:
                self._drop()
                raise
        self.http = httpx.Client(
            base_url=f"http://127.0.0.1:{port}", headers={"Authorization": f"Bearer {key}"}, timeout=600, trust_env=False
        )
        end = time.monotonic() + 300
        while time.monotonic() < end and self.proc.poll() is None and self.cuts == self.since:
            with contextlib.suppress(httpx.HTTPError):
                if self.http.get("/health", timeout=2).status_code == 200:
                    return self.ready()
            time.sleep(0.2)
        self._drop()
        self._check()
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
        self._seen = None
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

    def crowded(self, voice: Spec) -> bool:
        """Cargar esa voz le quitaría la tarjeta al modelo."""
        now = self.current()
        return bool(now and voice.vram_mb) and self.manager.current() != voice.id and not self.look().room(voice, now)

    def make_room(self, voice: Spec) -> None:
        """Se va a cargar una voz. Quien escucha va delante."""
        now = self.current()
        if now and voice.vram_mb and not self.look().room(voice, now):
            self.cut()

    def cut(self) -> None:
        """Suelta la tarjeta ya, aunque esté contestando. El trabajo sigue después por donde iba."""
        self.cuts += 1
        if proc := self.proc:
            proc.kill()
            proc.wait()
            self._seen = None
            self.cuts += 1  # también para quien haya empezado a usarlo justo mientras se cerraba

    def rest(self) -> None:
        """No queda nada que hacer."""
        with self.lock:
            self._drop()

    def _drop(self) -> None:
        if self.http:
            self.http.close()
        if self.proc:
            self.proc.kill()
            self.proc.wait()
        if self.log:
            self.log.close()
        self.http = self.proc = self.log = self.spec = self._seen = None

    def close(self, spec: Spec | None = None) -> None:
        """Con `spec`, solo si es ese el que está en marcha."""
        if spec and self.spec is not spec:
            return
        self.stopped = self.stopped or not spec
        self.cuts += 1
        if proc := self.proc:
            proc.kill()  # la pregunta a medias termina ya
        with self.lock:
            self._drop()
