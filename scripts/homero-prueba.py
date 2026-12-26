"""Instala un motor grande en este equipo, aunque no tenga la tarjeta que pide, y le hace decir unas frases.

Sirve para saber si se instala, carga y habla en un sistema que no tenemos delante. Sin tarjeta usa el procesador.
Uso, con AEDO_HOME en una carpeta vacía: python scripts/homero-prueba.py [motor]
"""

import os
import sys
import time
from pathlib import Path

from aedo_server import engines, registry, voices
from aedo_server.config import Store
from aedo_server.hardware import Gpu, gpu

LINES = [
    "Había una vez un faro.",
    "El farero vivía solo, con un perro muy flaco y una radio que nunca funcionaba.",
]


def main(engine: str) -> int:
    real = gpu()
    print("Este equipo:", real, flush=True)
    engines.gpu = lambda *_: real if real.kind == "apple" else Gpu("Tarjeta de prueba", "vulkan", 16384, vulkan=True)
    manager = engines.Manager(Store())
    spec = registry.BY_ID[engine]
    if os.environ.get("CI") and real.kind == "apple":
        os.environ["HOMERO_M1"] = str(manager.script(spec).with_name("qwen_ggml.py"))
        manager.script = lambda _: Path(__file__).with_name("homero-m1.py")
    try:
        start = time.time()
        manager.install(engine, load=False, background=False)
        print(f"Instalado en {time.time() - start:.0f} s", flush=True)
        start = time.time()
        manager.load(engine, background=False)
        print(f"Cargado en {time.time() - start:.0f} s", flush=True)
        voice = voices.find(engine, "demodoco")
        for text in LINES:
            start = time.time()
            job = manager.submit(text, engine, voice, "es", 0)
            job.done.wait(400)
            if job.audio is None:
                print("Error:", job.error)
                return 1
            seconds, took = len(job.audio) / job.sample_rate, time.time() - start
            print(
                f"{seconds:.1f} s de voz en {took:.1f} s: {seconds / took:.1f} veces el tiempo real",
                flush=True,
            )
            if not len(text) / 30 < seconds < len(text) / 6 + 1:
                print("La duración no es la de esa frase")
                return 1
        return 0
    finally:
        manager.shutdown()
        log = manager.logs / f"{spec.id}.log"
        if log.exists():
            lines = [x for x in log.read_text("utf-8", "replace").splitlines() if "compile_pipeline" not in x]
            print(
                "--- registro del motor",
                *(lines if len(lines) < 80 else [*lines[:45], "…", *lines[-40:]]),
                sep="\n",
            )


if __name__ == "__main__":
    sys.exit(main(sys.argv[1] if len(sys.argv) > 1 else "qwen-small"))
