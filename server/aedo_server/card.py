"""La tarjeta gráfica: quién ocupa su memoria, qué cabe todavía y lo que tarda cada cosa en este ordenador."""

from __future__ import annotations

import contextlib
import json
import os
import re
import threading
import time
from collections.abc import Callable
from dataclasses import dataclass
from pathlib import Path

from . import registry
from .hardware import Gpu, _smi, gpu, run
from .registry import Spec


@dataclass
class Part:
    """Un modelo de Aedo que está en la tarjeta."""

    spec: Spec
    mb: int
    about: bool  # el sistema no dice cuánto ocupa cada programa: es lo que suele ocupar


@dataclass
class Look:
    gpu: Gpu
    parts: list[Part]
    others: int  # lo que ocupan los demás programas, en MB
    vram: Callable[[Spec], int] | None = None  # lo que ocupa cada modelo tal como está instalado

    def _mb(self, spec: Spec) -> int:
        return self.vram(spec) if self.vram else registry.needs(spec, self.gpu)[0]

    @property
    def used(self) -> int:
        """Lo que está ocupado, contando lo que se está cargando."""
        return max(self.gpu.vram_used_mb, min(self.gpu.vram_total_mb, sum(p.mb for p in self.parts)))

    def room(self, *specs: Spec) -> bool:
        """Si esos modelos caben a la vez, aunque lleguen a ocupar todo lo que pueden. Lo que no es de Aedo no se toca."""
        g, specs = self.gpu, [s for s in specs if s and s.vram_mb]
        if g.kind == "cpu" or not specs:
            return True
        # En un Mac la memoria es la de todo el equipo: la mitad es para lo demás.
        total = g.vram_total_mb / (2 if g.kind == "apple" else 1)
        spare = 300 if g.vram_used_mb else 500
        return total - self.others >= sum(self._mb(s) for s in specs) + spare

    def alone(self, spec: Spec) -> bool:
        """Si cabe sin la voz. Puede quedarse algo corto: lo que no quepa lo hace el procesador, y apenas se nota."""
        g = self.gpu
        half = 2 if g.kind == "apple" else 1
        return g.kind == "cpu" or g.vram_total_mb / half - self.others >= self._mb(spec) * 0.93


def memory_of(pids: list[int], g: Gpu) -> dict[int, int]:
    """Los MB de la tarjeta que ocupa cada proceso. Windows y macOS no lo dicen."""
    out: dict[int, int] = {}
    if g.kind == "cuda" and (smi := _smi()):
        for line in run([smi, "--query-compute-apps=pid,used_memory", "--format=csv,noheader,nounits"]).splitlines():
            pid, _, mb = (x.strip() for x in line.partition(","))
            if pid.isdigit() and mb.isdigit() and int(pid) in pids:
                out[int(pid)] = out.get(int(pid), 0) + int(mb)
    elif g.kind == "vulkan":
        for pid in pids:
            if mb := _from_kernel(pid):
                out[pid] = mb
    return out


def _from_kernel(pid: int) -> int:
    """En Linux, las AMD y las Intel lo apuntan junto a los archivos abiertos del proceso."""
    clients: dict[str, int] = {}
    with contextlib.suppress(OSError):
        for f in Path(f"/proc/{pid}/fdinfo").iterdir():
            with contextlib.suppress(OSError):
                text = f.read_text()
                who = re.search(r"^drm-client-id:\s*(\d+)", text, re.M)
                kb = re.search(r"^drm-(?:memory|resident)-(?:vram|local)\d*:\s*(\d+) KiB", text, re.M)
                if who and kb:
                    clients[who[1]] = int(kb[1])
    return sum(clients.values()) // 1024


def look(loaded: list[tuple[Spec, int]], vram: Callable[[Spec], int] | None = None) -> Look:
    """Cómo está ahora, con los modelos que Aedo tiene en marcha y sus procesos."""
    loaded = [(s, pid) for s, pid in loaded if s.vram_mb]
    g = gpu(max_age=0.5)
    real = memory_of([pid for _, pid in loaded], g) if loaded else {}
    parts = []
    for s, pid in loaded:
        usual = vram(s) if vram else registry.needs(s, g)[0]
        mb = real.get(pid, 0)
        # Mientras se carga todavía no ocupa lo suyo, pero ese sitio ya está cogido.
        parts.append(Part(s, mb, False) if mb > usual / 4 else Part(s, usual, True))
    ours = sum(p.mb for p in parts)
    return Look(g, parts, max(0, g.vram_used_mb - ours), vram)


# Lo que hace cada modelo en un segundo, hasta que se mide en este ordenador: segundos de voz, caracteres traducidos y escenas de
# una novela. Son las medidas de una RTX 4060 de portátil.
USUAL = {
    "qwen": 4.0, "qwen-small": 6.0, "kokoro": 6.0,
    "hermes.translate": 90.0, "iris.translate": 270.0, "hermes.cast": 0.24,
}  # fmt: skip
SHARED = "+voz"  # a la vez que alguien escucha
MEMORY = 400  # segundos de trabajo que se recuerdan: lo de hace mucho pesa cada vez menos


class Pace:
    """Lo rápido que va cada cosa aquí. Se aprende trabajando, y se guarda para poder decirlo antes de empezar."""

    def __init__(self, root: Path):
        self.path = root / "ritmo.json"
        self.lock = threading.Lock()
        self.saved = 0.0
        self.all: dict[str, list[float]] = {}
        with contextlib.suppress(OSError, ValueError, TypeError, AttributeError):
            raw = json.loads(self.path.read_text("utf-8"))
            self.all = {str(k): [float(u), float(s)] for k, (u, s) in raw.items() if u > 0 and s > 0}

    def add(self, key: str, units: float, seconds: float, shared: bool = False) -> None:
        if units <= 0 or seconds <= 0:
            return
        with self.lock:
            k = key + SHARED * shared
            u, s = self.all.get(k, (0.0, 0.0))
            keep = min(1.0, MEMORY / (s + seconds))
            self.all[k] = [(u + units) * keep, (s + seconds) * keep]
            if time.monotonic() - self.saved < 20 and self.saved:
                return
            self.saved = time.monotonic()
            self._save()

    def close(self) -> None:
        with self.lock:
            if self.saved:
                self._save()

    def _save(self) -> None:
        with contextlib.suppress(OSError):
            tmp = self.path.with_suffix(".tmp")
            tmp.write_text(json.dumps({k: [round(u, 3), round(s, 3)] for k, (u, s) in self.all.items()}), "utf-8")
            os.replace(tmp, self.path)

    def of(self, key: str, shared: bool = False) -> tuple[float, bool]:
        """Cuánto hace en un segundo, y si se ha medido aquí."""
        with self.lock:
            for k in [key + SHARED, key] if shared else [key]:
                # Con menos de unos segundos de trabajo, la medida no dice nada.
                if (x := self.all.get(k)) and x[1] >= 5:
                    return x[0] / x[1] / (2 if shared and k == key else 1), True
        usual = USUAL.get(key, 1.0) / (2 if shared else 1)
        # Sin tarjeta, un modelo de lenguaje va muchísimo más despacio.
        return usual / (8 if "." in key and gpu(60).kind == "cpu" else 1), False
