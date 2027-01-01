"""Instala los motores, los arranca y reparte el trabajo entre las peticiones."""

from __future__ import annotations

import collections
import contextlib
import hashlib
import heapq
import itertools
import json
import lzma
import os
import re
import shutil
import struct
import subprocess
import sys
import tarfile
import threading
import time
import zipfile
import zlib
from collections.abc import Callable
from dataclasses import dataclass, field
from pathlib import Path

import httpx
import numpy as np

from . import registry
from .audio import level, trim
from .awake import Awake
from .card import Pace
from .config import Store
from .hardware import gpu
from .registry import Spec
from .text import said, tr

WORKERS = Path(__file__).parent / "workers"
WINDOWS = sys.platform == "win32"
NO_WINDOW = {"creationflags": 0x08000000} if WINDOWS else {}
SPARE = 30  # la de lo que se prepara por si acaso, al abrir un libro: nadie lo está escuchando todavía
BEHIND = 60  # la prioridad de las descargas: por detrás de todo lo que alguien esté escuchando


class EngineError(Exception):
    """Un fallo que se puede contar tal cual a quien usa la aplicación."""


class Cancelled(Exception):
    pass


@dataclass(order=True)
class Job:
    priority: int
    order: int
    text: str = field(compare=False)
    voice: dict = field(compare=False)
    lang: str = field(compare=False)
    key: tuple = field(compare=False)
    done: threading.Event = field(compare=False, default_factory=threading.Event)
    waiters: int = field(compare=False, default=0)
    audio: np.ndarray | None = field(compare=False, default=None)
    sample_rate: int = field(compare=False, default=0)
    error: str | None = field(compare=False, default=None)


def uv_bin() -> str:
    try:
        import uv

        return uv.find_uv_bin()
    except (ImportError, FileNotFoundError):
        if found := shutil.which("uv"):
            return found
    raise EngineError(tr("Falta el programa uv. Vuelve a ejecutar el instalador.", "uv is missing. Run the installer again."))


def python() -> str:
    """El Python con el que se crea el entorno de un motor: el de este programa, que el servidor encerrado sí puede ver."""
    base = getattr(sys, "_base_executable", None)
    return base if base and sys.version_info[:2] == (3, 12) else "3.12"


def sha256_of(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as f:
        while chunk := f.read(1 << 20):
            h.update(chunk)
    return h.hexdigest()


class Worker:
    """Un modelo cargado en su propio proceso."""

    def __init__(self, spec: Spec, python: Path, script: Path, options: dict, log: Path):
        self.spec = spec
        self.sample_rate = 0
        self.ids = itertools.count(1)
        env = {**os.environ, "PYTHONUTF8": "1", "PYTHONUNBUFFERED": "1", "HF_HUB_OFFLINE": "1", "TOKENIZERS_PARALLELISM": "false"}
        env.pop("PYTHONPATH", None)
        env.pop("VIRTUAL_ENV", None)
        self.log = open(log, "w", encoding="utf-8", errors="replace")  # noqa: SIM115 - vive tanto como el proceso
        self.proc = subprocess.Popen(
            [str(python), str(script), json.dumps(options)],
            stdin=subprocess.PIPE,
            stdout=subprocess.PIPE,
            stderr=self.log,
            env=env,
            **NO_WINDOW,
        )

    def _read(self) -> tuple[dict, bytes]:
        def exact(n: int) -> bytes:
            data = self.proc.stdout.read(n)
            if len(data) != n:
                raise EOFError
            return data

        a, b = struct.unpack("<II", exact(8))
        return json.loads(exact(a)), exact(b)

    def wait_ready(self, timeout: float) -> None:
        timer = threading.Timer(timeout, self.proc.kill)
        timer.start()
        try:
            head, _ = self._read()
        except EOFError as e:
            raise EngineError(tr("El motor se ha cerrado al arrancar.", "The engine closed while starting.")) from e
        finally:
            timer.cancel()
        if head.get("event") != "ready":
            raise EngineError(friendly(head))
        self.sample_rate = head["sample_rate"]

    def ask(self, req: dict, timeout: float) -> tuple[dict, bytes]:
        rid = next(self.ids)
        timer = threading.Timer(timeout, self.proc.kill)
        timer.start()
        try:
            self.proc.stdin.write(json.dumps({"id": rid, **req}).encode() + b"\n")
            self.proc.stdin.flush()
            while True:
                head, raw = self._read()
                if head.get("id") == rid:
                    break
        finally:
            timer.cancel()
        if not head["ok"]:
            raise EngineError(friendly(head))
        return head, raw

    def speak(self, text: str, voice: dict, lang: str) -> tuple[np.ndarray, int]:
        # La misma frase suena siempre igual, aunque se pida dos veces.
        seed = zlib.crc32(f"{voice['id']}|{text}".encode()) & 0x7FFFFFFF
        head, raw = self.ask({"text": text, "voice": voice, "lang": lang, "seed": seed}, 180)
        return np.frombuffer(raw, dtype=np.float32), head["sample_rate"]

    def alive(self) -> bool:
        return self.proc.poll() is None

    def close(self) -> None:
        try:
            self.proc.stdin.close()
            self.proc.wait(4)
        except (OSError, subprocess.TimeoutExpired):
            self.proc.kill()
            self.proc.wait()
        self.proc.stdout.close()
        self.log.close()


def friendly(head: dict) -> str:
    if head.get("kind") == "oom":
        return tr(
            "No queda memoria en la tarjeta gráfica. Cierra otros programas que la usen o elige un motor más pequeño.",
            "The graphics card is out of memory. Close other programs that use it or choose a smaller engine.",
        )
    return head.get("error") or tr("El motor ha fallado.", "The engine failed.")


class Manager:
    def __init__(self, store: Store):
        self.store = store
        self.root = store.root / "engines"
        self.root.mkdir(parents=True, exist_ok=True)
        self.logs = store.root / "logs"
        self.logs.mkdir(exist_ok=True)
        self.worker: Worker | None = None
        self.starting: Worker | None = None  # el que se está cargando
        self.lock = threading.RLock()  # protege el estado, nunca se retiene durante un trabajo largo
        self.swap = threading.Lock()  # un solo cambio de motor a la vez
        self.busy: dict[str, dict] = {}  # motor -> {"state", "step", "percent"}
        self.errors: dict[str, str] = {}
        self.cancel: set[str] = set()
        self.queue: list[Job] = []
        self.jobs: dict[tuple, Job] = {}
        self.wake = threading.Condition(self.lock)
        self.used = time.monotonic()
        self.speaking = False  # hay una frase a medias
        self.heard = -1e9  # la última frase que alguien pidió para oírla, y no para descargarla
        self.awake = Awake()
        self.pace = Pace(store.root)
        self.mind = None  # el modelo de lenguaje, que comparte la tarjeta con la voz
        self.order = itertools.count()
        self.recent: collections.OrderedDict[tuple, tuple[np.ndarray, int]] = collections.OrderedDict()
        self.stopped = False
        self.thread = threading.Thread(target=self._loop, name="aedo-voz", daemon=True)
        self.thread.start()

    # Estado

    def dir(self, spec: Spec) -> Path:
        return self.root / spec.id

    def python(self, spec: Spec) -> Path:
        return self.dir(spec) / "venv" / ("Scripts/python.exe" if WINDOWS else "bin/python")

    def uses_torch(self, spec: Spec) -> bool:
        """Cómo se instaló este motor. Los de antes de tener esta elección usan PyTorch."""
        if not spec.torch:
            return False
        try:
            return json.loads((self.dir(spec) / "ready.json").read_text()).get("torch", True)
        except (OSError, ValueError):
            return registry.with_torch(gpu())

    def vram(self, spec: Spec) -> int:
        """Los MB de la tarjeta que ocupa: los de cómo se instaló, aunque hoy se instalara de otra manera."""
        if self.installed(spec):
            return spec.torch.vram_mb if self.uses_torch(spec) else spec.vram_mb
        return registry.needs(spec, gpu())[0]

    def installed(self, spec: Spec) -> bool:
        return (self.dir(spec) / "ready.json").exists()

    def current(self) -> str | None:
        return self.worker.spec.id if self.worker and self.worker.alive() else None

    def describe(self, specs: list[Spec] = registry.SPECS) -> list[dict]:
        g = gpu()
        best = registry.recommended(g, specs)
        out = []
        for s in specs:
            vram, disk = registry.needs(s, g)
            if self.installed(s):
                vram, disk = self.vram(s), s.torch.disk_mb if self.uses_torch(s) else s.disk_mb
            with self.lock:
                busy = self.busy.get(s.id)
                state = (
                    busy["state"] if busy
                    else "ready" if self.current() == s.id or (self.mind and self.mind.current() is s)
                    else "error" if s.id in self.errors and self.installed(s)
                    else "installed" if self.installed(s)
                    else "available"
                )  # fmt: skip
                out.append({
                    "id": s.id, "name": s.name, "description": s.description, "tagline": "", "state": state,
                    "recommended": s is best, "fits": registry.fits(s, g), "needs_gpu": s.gpu,
                    "vram_mb": vram, "disk_mb": disk, "license": s.license, "languages": s.languages,
                    "progress": {"step": busy["step"], "percent": busy["percent"]} if busy else None,
                    "error": self.errors.get(s.id),
                    "problem": registry.problem(g) if s.gpu else None,
                })  # fmt: skip
        return out

    def _step(self, spec: Spec, step: str, percent: float | None = None) -> None:
        with self.lock:
            if spec.id in self.busy:
                self.busy[spec.id].update(step=step, percent=percent)
            if spec.id in self.cancel:
                raise Cancelled

    # Instalación

    def install(self, engine: str, *, load: bool = True, background: bool = True) -> None:
        spec = self._spec(engine)
        with self.lock:
            if spec.id in self.busy:
                return
            self.errors.pop(spec.id, None)
            self.cancel.discard(spec.id)
            self.busy[spec.id] = {"state": "installing", "step": tr("Preparando", "Preparing"), "percent": None}

        def work() -> None:
            try:
                self._install(spec)
            except Cancelled:
                shutil.rmtree(self.dir(spec), ignore_errors=True)
                return
            except (EngineError, OSError, httpx.HTTPError) as e:
                with self.lock:
                    self.errors[spec.id] = said(e) or type(e).__name__
                if not background:
                    raise EngineError(self.errors[spec.id]) from e
                return
            finally:
                with self.lock:
                    self.busy.pop(spec.id, None)
                    self._tidy()
            if load and spec in registry.SPECS:
                self.load(spec.id, background=False, quiet=background)

        if background:
            threading.Thread(target=work, daemon=True).start()
        else:
            work()

    def _tidy(self) -> None:
        """Encerrado, el servidor no usa la caché de uv de la persona. La suya sobra cuando no se instala nada más."""
        cache = self.store.root / "cache" / "uv"
        if any(b["state"] == "installing" for b in self.busy.values()) or not cache.exists():
            return
        with contextlib.suppress(OSError):
            old = cache.rename(cache.with_name(f"uv.{time.time_ns()}"))
            threading.Thread(target=shutil.rmtree, args=(old, True), daemon=True).start()

    def _install(self, spec: Spec) -> None:
        home = self.dir(spec)
        home.mkdir(parents=True, exist_ok=True)
        card = gpu()
        torch = bool(spec.torch) and registry.with_torch(card)
        need = registry.needs(spec, card)[1]
        free = shutil.disk_usage(home).free // 1_000_000
        if free < need:
            raise EngineError(
                tr(
                    f"Faltan {(need - free) / 1000:.1f} GB libres en el disco.",
                    f"The disk needs {(need - free) / 1000:.1f} GB more.",
                )
            )
        if spec.worker == "llama":
            return self._install_text(spec)
        uv = uv_bin()
        self._step(spec, tr("Preparando Python", "Preparing Python"))
        self._run(spec, [uv, "venv", "--quiet", "--clear", "--python", python(), str(home / "venv")])
        self._step(spec, tr("Descargando componentes", "Downloading components"))
        packages = [*registry.QWEN_PACKAGES, *registry.torch_packages(card)] if torch else spec.packages
        # El índice de PyTorch no dice de cuándo es cada paquete: allí solo valen las versiones fijas.
        when = [] if torch else ["--exclude-newer", registry.FROZEN]
        cmd = [uv, "pip", "install", *when, "--python", str(self.python(spec)), *packages]
        self._run(spec, cmd, tr("Descargando componentes", "Downloading components"))
        if torch:
            self._download_repo(spec)
        else:
            files = [*spec.files, registry.library()] if spec.worker == "qwen_ggml" else spec.files
            total, done = sum(f.size for f in files), 0
            for f in files:
                self._download(spec, f, done, total)
                done += f.size
            if spec.worker == "qwen_ggml":
                self._unpack(home / files[-1].name)
        library = registry.library()
        ready = {"packages": packages, "torch": torch, "installed": time.time()}
        if spec.worker == "qwen_ggml" and not torch:
            ready["library"] = library.sha256
        (home / "ready.json").write_text(json.dumps(ready))

    def _install_text(self, spec: Spec) -> None:
        """Un modelo de lenguaje: el programa que lo mueve, ya compilado, y el modelo. No necesita Python."""
        home, program = self.dir(spec), registry.program()
        if not program:
            raise EngineError(tr("No hay una versión para este ordenador.", "There is no version for this computer."))
        files = [program, *spec.files]
        total, done = sum(f.size for f in files), 0
        for f in files:
            self._download(spec, f, done, total)
            done += f.size
        shutil.rmtree(home / "bin", ignore_errors=True)
        packed = home / program.name
        # La huella ya se ha comprobado, y aun así nada puede salir de su carpeta.
        if packed.suffix == ".zip":
            with zipfile.ZipFile(packed) as z:
                z.extractall(home / "bin")
        else:
            with tarfile.open(packed) as t:
                t.extractall(home / "bin", filter="data")
        packed.unlink()
        (home / "ready.json").write_text(json.dumps({"program": program.sha256, "installed": time.time()}))

    def _refresh(self, spec: Spec) -> None:
        """Al actualizar Aedo puede haber una biblioteca de voz más nueva. Sin internet, sigue la que hay."""
        library = registry.library()
        ready = self.dir(spec) / "ready.json"
        if spec.worker != "qwen_ggml" or self.uses_torch(spec) or not library:
            return
        info = json.loads(ready.read_text())
        if info.get("library") == library.sha256:
            return
        try:
            self._download(spec, library, 0, library.size, tries=2)
            self._unpack(self.dir(spec) / library.name)
        except (EngineError, OSError, httpx.HTTPError):
            return
        ready.write_text(json.dumps({**info, "library": library.sha256}))

    @staticmethod
    def _unpack(packed: Path) -> None:
        new = packed.with_name("voz.lib.part")
        new.write_bytes(lzma.decompress(packed.read_bytes()))
        os.replace(new, packed.with_name("voz.lib"))
        packed.unlink()

    def _run(self, spec: Spec, cmd: list[str], step: str | None = None) -> None:
        tail: collections.deque[str] = collections.deque(maxlen=12)
        env = {k: v for k, v in os.environ.items() if k not in ("VIRTUAL_ENV", "PYTHONPATH")}
        with (
            open(self.logs / f"{spec.id}-install.log", "a", encoding="utf-8", errors="replace") as log,
            subprocess.Popen(cmd, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, env=env, **NO_WINDOW) as p,
        ):
            for raw in p.stdout:
                line = raw.decode("utf-8", "replace").rstrip()
                log.write(line + "\n")
                if line.strip():
                    tail.append(line.strip())
                try:
                    if step and (m := re.match(r"\s*Downloading (\S+)", line)):
                        self._step(spec, f"{step}: {m[1]}")
                    elif step:
                        self._step(spec, step)
                except Cancelled:
                    p.kill()
                    raise
            code = p.wait()
        if code:
            why = next((t for t in reversed(tail) if "error" in t.lower() or "×" in t), tail[-1] if tail else f"código {code}")
            raise EngineError(tr("No se han podido instalar los componentes: ", "The components could not be installed: ") + why)

    def _download(self, spec: Spec, f: registry.File, before: int, total: int, tries: int = 6) -> None:
        dest = self.dir(spec) / f.name
        step = tr("Descargando el modelo", "Downloading the model")
        if dest.exists() and dest.stat().st_size == f.size and (not f.sha256 or sha256_of(dest) == f.sha256):
            return
        part = dest.with_suffix(dest.suffix + ".part")
        for attempt in range(tries):
            have = part.stat().st_size if part.exists() else 0
            try:
                headers = {"Range": f"bytes={have}-"} if have else {}
                with httpx.stream("GET", f.url, headers=headers, follow_redirects=True, timeout=30) as r:
                    r.raise_for_status()
                    if r.status_code != 206:
                        have = 0
                    with open(part, "ab" if have else "wb") as out:
                        for chunk in r.iter_bytes(1 << 18):
                            out.write(chunk)
                            have += len(chunk)
                            self._step(spec, step, min(100, (before + have) * 100 / total))
                if have != f.size or (f.sha256 and sha256_of(part) != f.sha256):
                    part.unlink()
                    raise EngineError(
                        tr(f"La descarga de {f.name} ha llegado incompleta.", f"The download of {f.name} was incomplete.")
                    )
                os.replace(part, dest)
                return
            except (httpx.TransportError, EngineError):
                if attempt == tries - 1:
                    raise
                time.sleep(2 * (attempt + 1))

    def _download_repo(self, spec: Spec) -> None:
        """Usa el propio huggingface_hub del motor, que reanuda descargas y comprueba los archivos."""
        target = self.dir(spec) / "model"
        step = tr("Descargando el modelo", "Downloading the model")
        code = (
            "import sys\nfrom huggingface_hub import snapshot_download\n"
            "snapshot_download(sys.argv[1], revision=sys.argv[3], local_dir=sys.argv[2], max_workers=4, ignore_patterns=['*.md', '.gitattributes'])\n"
        )
        env = {k: v for k, v in os.environ.items() if k not in ("VIRTUAL_ENV", "PYTHONPATH")}
        env.update(HF_HUB_DISABLE_PROGRESS_BARS="1", HF_HUB_DISABLE_TELEMETRY="1", PYTHONUTF8="1")
        for attempt in range(4):
            with open(self.logs / f"{spec.id}-install.log", "a", encoding="utf-8", errors="replace") as log:
                p = subprocess.Popen(
                    [str(self.python(spec)), "-c", code, spec.torch.repo, str(target), spec.torch.revision],
                    stdout=log,
                    stderr=log,
                    env=env,
                    **NO_WINDOW,
                )
                try:
                    while p.poll() is None:
                        done = sum(f.stat().st_size for f in target.rglob("*") if f.is_file()) if target.exists() else 0
                        self._step(spec, step, min(99.0, done / 1e4 / spec.torch.repo_mb))
                        time.sleep(0.7)
                except (Cancelled, FileNotFoundError) as e:
                    if isinstance(e, Cancelled):
                        p.kill()
                        p.wait()
                        raise
                    p.wait()  # un temporal ha desaparecido mientras se medía: solo afecta al porcentaje
            if p.returncode == 0:
                return
            time.sleep(3 * (attempt + 1))
        raise EngineError(
            tr(
                "No se ha podido descargar el modelo. Revisa la conexión a internet.",
                "The model could not be downloaded. Check the internet connection.",
            )
        )

    def abort_install(self, engine: str) -> None:
        with self.lock:
            if engine in self.busy:
                self.cancel.add(engine)

    def remove(self, engine: str) -> None:
        spec = self._spec(engine)
        with self.lock:
            if spec.id in self.busy:
                self.cancel.add(spec.id)
                return
        if self.current() == spec.id:
            self.unload()
        if self.mind:
            self.mind.close(spec)
        self.errors.pop(spec.id, None)
        shutil.rmtree(self.dir(spec), ignore_errors=True)
        if self.store.read().engine == spec.id:
            other = next((s.id for s in registry.SPECS if self.installed(s)), None)
            self.store.update(engine=other)

    # Carga

    def script(self, spec: Spec) -> Path:
        return WORKERS / f"{'qwen' if self.uses_torch(spec) else spec.worker}.py"

    def options(self, spec: Spec) -> dict:
        home = self.dir(spec)
        if spec.worker == "kokoro":
            return {"model": str(home / "kokoro-v1.0.onnx"), "voices": str(home / "voices-v1.0.bin")}
        from .voices import find, narrators

        warm = find(spec.id, narrators()[0]["id"])
        if self.uses_torch(spec):
            return {"model": str(home / "model"), "warm": warm}
        return {
            "library": str(home / "voz.lib"),
            "talker": str(home / "voz.gguf"),
            "codec": str(home / "codec.gguf"),
            "warm": warm,
        }

    def _in_use(self, spec: Spec, job: Job | None) -> bool:
        """Alguien usa otra voz, sin contar la frase que pide esta (`job`). Hay que tener el cerrojo."""
        now = self.current()
        if now in (None, spec.id):
            return False
        return (self.speaking and not job) or self.listened() or any(j.key[0] == now for j in self.queue)

    def load(
        self,
        engine: str,
        *,
        background: bool = True,
        quiet: bool = False,
        keep: bool = True,
        spare: bool = False,
        job: Job | None = None,
    ) -> None:
        """Con `keep`, es desde ahora el motor del servidor. Si no, solo se carga para quien lo ha pedido.

        Con `spare` es por si acaso: si alguien está usando la tarjeta, no se carga.
        """
        spec = self._spec(engine)
        if spec not in registry.SPECS:
            return
        if not self.installed(spec):
            raise EngineError(tr(f"El motor {spec.name} no está instalado.", f"The {spec.name} engine is not installed."))
        with self.lock:
            loaded = self.current() == spec.id
            if keep and (loaded or self.busy.get(spec.id, {}).get("state") == "loading"):
                self.store.update(engine=spec.id)
            if loaded or spec.id in self.busy:
                return
            self.errors.pop(spec.id, None)
            self.busy[spec.id] = {"state": "loading", "step": tr("Cargando el modelo", "Loading the model"), "percent": None}

        def work() -> None:
            worker = None
            try:
                with self.swap:
                    if spare and self.mind and self.mind.crowded(spec):
                        return
                    with self.lock:
                        if spare and self._in_use(spec, job):
                            return
                        old, self.worker = self.worker, None
                    if old:
                        old.close()
                    if self.mind and not spare:
                        self.mind.make_room(spec)
                    self._refresh(spec)
                    options = self.options(spec)
                    with self.lock:
                        self._still()
                        worker = Worker(spec, self.python(spec), self.script(spec), options, self.logs / f"{spec.id}.log")
                        self.starting = worker
                    worker.wait_ready(420)
                    with self.lock:
                        self._still()
                        self.worker = worker
                        self.used = time.monotonic()
                        self.recent.clear()
                if keep:
                    self.store.update(engine=spec.id)
            except Cancelled:
                return
            except (EngineError, OSError) as e:
                if worker:
                    worker.close()
                with self.lock:
                    self.errors[spec.id] = said(e)
                if not background and not quiet:
                    raise EngineError(said(e)) from e
            finally:
                with self.lock:
                    if self.starting is worker:  # ya puede haber otro cargándose
                        self.starting = None
                    self.busy.pop(spec.id, None)
                    self.wake.notify_all()

        if background:
            threading.Thread(target=work, daemon=True).start()
        else:
            work()

    def _still(self) -> None:
        if self.stopped:
            raise EngineError(tr("El servidor se está cerrando.", "The server is closing."))

    def free(self, engine: str) -> None:
        """El administrador pide la memoria. A media frase no: se cortaría, y el motor volvería con la siguiente."""
        with self.swap:
            with self.lock:
                if self.current() != engine:
                    return
                if self.speaking or self.queue:
                    raise EngineError(
                        tr(
                            "Ahora mismo está leyendo. Espera a que termine, o pausa los trabajos si prepara una descarga.",
                            "It is reading right now. Wait until it ends, or pause the jobs if it is preparing a download.",
                        )
                    )
                old, self.worker = self.worker, None
            old.close()

    def unload(self, engine: str | None = None) -> None:
        """Suelta la memoria. La siguiente frase lo vuelve a cargar."""
        with self.swap:
            with self.lock:
                if engine and self.current() != engine:
                    return
                old, self.worker = self.worker, None
            if old:
                old.close()

    @contextlib.contextmanager
    def lend(self, alone: Callable[[], bool], patience: float):
        """La tarjeta, para que arranque el modelo de lenguaje: mientras tanto no se carga ninguna voz.

        Si no caben los dos (`alone`), la voz se va. Da False si alguien la está usando o la va a usar.
        """
        if not self.swap.acquire(blocking=False):
            yield False  # se está cargando una voz
            return
        try:
            old, free = None, True
            if alone():
                with self.lock:
                    now = time.monotonic()
                    free = not self.speaking and not self.queue
                    if free and self.current():
                        free = now - self.heard >= patience and now - self.used >= 3
                        if free:
                            old, self.worker = self.worker, None
            if old:
                old.close()
            yield free
        finally:
            self.swap.release()

    def listened(self) -> bool:
        """Alguien está escuchando."""
        return time.monotonic() - self.heard < 30

    def shutdown(self) -> None:
        with self.lock:
            self.stopped = True
            self.cancel.update(k for k, b in self.busy.items() if b["state"] == "loading")
            if self.starting:
                self.starting.proc.kill()  # una voz puede tardar minutos en cargarse
            self.wake.notify_all()
        self.thread.join(5)
        self.unload()
        self.pace.close()

    def _spec(self, engine: str) -> Spec:
        spec = registry.BY_ID.get(engine)
        if not spec:
            raise EngineError(tr(f"No existe el motor «{engine}».", f"There is no “{engine}” engine."))
        return spec

    # Voz

    def submit(self, text: str, engine: str, voice: dict, lang: str, priority: int) -> Job:
        key = (engine, voice["id"], lang, text)
        if priority < SPARE:
            self.heard = time.monotonic()
        with self.lock:
            if hit := self.recent.get(key):
                self.recent.move_to_end(key)
                job = Job(0, 0, text, voice, lang, key, audio=hit[0], sample_rate=hit[1])
                job.done.set()
                return job
            job = self.jobs.get(key)
            if job:
                if priority < job.priority:
                    job.priority = priority
                    heapq.heapify(self.queue)
            else:
                if len(self.queue) >= 500:
                    raise EngineError(tr("Hay demasiadas frases en espera.", "Too many sentences are waiting."))
                job = Job(priority, next(self.order), text, voice, lang, key)
                self.jobs[key] = job
                heapq.heappush(self.queue, job)
            job.waiters += 1
            self.wake.notify_all()
            return job

    def abandon(self, job: Job) -> None:
        """Nadie espera ya esta frase: si no ha empezado, no se genera."""
        with self.lock:
            job.waiters -= 1
            if job.waiters <= 0 and job in self.queue:
                self.queue.remove(job)
                heapq.heapify(self.queue)
                self.jobs.pop(job.key, None)

    def _loop(self) -> None:
        try:
            self._serve()
        finally:
            self.awake.release()

    def _serve(self) -> None:
        spoken = False
        while True:
            with self.lock:
                while not self.stopped and not self.queue and not self._idle():
                    if spoken:
                        self.awake.refresh(self.used)
                    self.wake.wait(30)
                if self.stopped:
                    return
                job = heapq.heappop(self.queue) if self.queue else None
                self.speaking = job is not None
            if job is None:
                self.unload()
                continue
            spoken = True
            self.awake.refresh(time.monotonic())
            try:
                worker = self._worker_for(job)
                if worker is None:
                    return
                start = time.monotonic()
                x, sr = worker.speak(job.text, job.voice, job.lang)
                self.pace.add(job.key[0], x.size / sr, time.monotonic() - start, bool(self.mind and self.mind.working))
                x = level(trim(x, sr))
                if x.size < sr * 0.05:
                    raise EngineError(tr("El motor no ha generado sonido.", "The engine produced no sound."))
                job.audio, job.sample_rate = x, sr
                with self.lock:
                    self.recent[job.key] = (x, sr)
                    while len(self.recent) > 120:
                        self.recent.popitem(last=False)
            except EngineError as e:
                job.error = said(e)
            except (EOFError, OSError, ValueError):
                # El proceso ha muerto. La siguiente frase lo vuelve a arrancar.
                job.error = tr("El motor se ha cerrado de forma inesperada.", "The engine closed unexpectedly.")
            finally:
                with self.lock:
                    self.jobs.pop(job.key, None)
                    self.speaking = False
                    self.used = time.monotonic()
                job.done.set()

    def _idle(self) -> bool:
        """Lleva mucho rato sin hablar y ocupa la tarjeta gráfica, que puede hacer falta para otra cosa."""
        w = self.worker
        if not w or not w.spec.vram_mb:
            return False
        minutes = self.store.read().idle_minutes
        return minutes > 0 and time.monotonic() - self.used > minutes * 60

    def _worker_for(self, job: Job) -> Worker | None:
        """El motor pedido, listo para hablar. Lo carga o espera a que termine de cargarse."""
        engine = job.key[0]
        for tries in range(4):
            with self.lock:
                while engine in self.busy and not self.stopped:
                    if self.busy[engine]["state"] == "installing":
                        raise EngineError(tr("El motor se está instalando.", "The engine is being installed."))
                    self.wake.wait(1)
                if self.stopped:
                    return None
                if self.current() == engine:
                    return self.worker
            if tries == 3:
                break
            # Mientras tanto alguien ha podido pedir esa misma frase para oírla.
            self.load(engine, background=False, keep=False, spare=SPARE <= job.priority < BEHIND, job=job)
        raise EngineError(self.errors.get(engine) or tr("El motor no está disponible.", "The engine is not available."))
