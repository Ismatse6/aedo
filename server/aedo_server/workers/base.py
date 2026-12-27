"""Protocolo entre el servidor y el proceso de cada motor.

Este archivo se ejecuta con el Python del motor, que no tiene instalado el servidor: solo puede
usar la biblioteca estándar y numpy.

Entrada (stdin): una petición JSON por línea.
Salida (stdout): tramas `<longitud JSON><longitud audio><JSON><audio float32>`.
"""

from __future__ import annotations

import json
import os
import struct
import sys
import traceback


class Pipe:
    def __init__(self) -> None:
        # Las bibliotecas escriben mensajes en stdout: se desvían para no romper el protocolo.
        self.out = os.fdopen(os.dup(1), "wb")
        os.dup2(2, 1)
        sys.stdout = sys.stderr

    def send(self, head: dict, audio: bytes = b"") -> None:
        raw = json.dumps(head).encode()
        self.out.write(struct.pack("<II", len(raw), len(audio)) + raw + audio)
        self.out.flush()


class Engine:
    sample_rate = 24000

    def load(self, options: dict) -> None:
        raise NotImplementedError

    def speak(self, text: str, voice: dict, lang: str, seed: int):
        """Devuelve un array float32 mono."""
        raise NotImplementedError


def sample(voice: dict):
    """La muestra de una voz, a 24 kHz. Con `pitch`, más grave o más aguda: es otra persona con el mismo acento."""
    import numpy as np
    import soundfile as sf

    x, rate = sf.read(voice["audio"], dtype="float32", always_2d=True)
    if rate != 24000:
        raise RuntimeError(f"La muestra de {voice['id']} debe estar a 24 kHz")
    x = x.mean(axis=1)
    k = voice.get("pitch", 1)
    if k != 1:
        # Se lee más deprisa o más despacio, con una ventana sinc para que no aparezcan silbidos.
        at = np.arange(int(len(x) / k)) * k
        i, width, cut = np.floor(at).astype(int), 24, min(1, 1 / k)
        wide, y = np.pad(x, (width, width + 2)), np.zeros(len(at))
        for j in range(1 - width, width + 1):
            d = at - (i + j)
            y += wide[i + j + width] * np.sinc(d * cut) * cut * (0.5 + 0.5 * np.cos(np.pi * np.clip(d / width, -1, 1)))
        x = y.astype(np.float32)
    return np.ascontiguousarray(x)


def explain(e: BaseException) -> dict:
    kind = "oom" if "out of memory" in str(e).lower() else "error"
    return {"error": f"{type(e).__name__}: {e}"[:600], "kind": kind}


def serve(engine: Engine) -> None:
    pipe = Pipe()
    try:
        engine.load(json.loads(sys.argv[1]) if len(sys.argv) > 1 else {})
    except BaseException as e:  # noqa: BLE001 - cualquier fallo al cargar debe llegar al servidor
        traceback.print_exc()
        pipe.send({"event": "failed", **explain(e)})
        raise SystemExit(1) from e
    pipe.send({"event": "ready", "sample_rate": engine.sample_rate})
    import numpy as np

    for line in sys.stdin:
        if not line.strip():
            continue
        req = json.loads(line)
        try:
            x = engine.speak(req["text"], req["voice"], req["lang"], req.get("seed", 0))
            x = np.nan_to_num(np.asarray(x, dtype=np.float32).reshape(-1))
            pipe.send({"id": req["id"], "ok": True, "sample_rate": engine.sample_rate}, x.tobytes())
        except Exception as e:  # noqa: BLE001 - una frase fallida no debe tumbar el motor
            traceback.print_exc()
            pipe.send({"id": req["id"], "ok": False, **explain(e)})
