"""Kokoro 82M: muy rápido, también sin tarjeta gráfica."""

from __future__ import annotations

import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

from base import Engine, serve  # noqa: E402

LANGS = {
    "es": "es",
    "en": "en-us",
    "en-us": "en-us",
    "en-gb": "en-gb",
    "fr": "fr-fr",
    "it": "it",
    "pt": "pt-br",
    "pt-br": "pt-br",
    "hi": "hi",
}


class Kokoro(Engine):
    def load(self, options: dict) -> None:
        import onnxruntime as ort
        from kokoro_onnx import Kokoro as Model

        so = ort.SessionOptions()
        # Solo núcleos físicos: con todos los hilos va más lento y bloquea el equipo.
        so.intra_op_num_threads = max(1, min(8, (os.cpu_count() or 4) // 2))
        session = ort.InferenceSession(options["model"], so, providers=["CPUExecutionProvider"])
        self.model = Model.from_session(session, options["voices"])
        self.speak("Hola.", {"id": "ef_dora"}, "es", 0)

    def speak(self, text, voice, lang, seed):
        name = voice["id"]
        # El idioma de la voz decide el acento, salvo que el texto esté en otro que Kokoro conozca.
        own = {"a": "en-us", "b": "en-gb", "e": "es", "f": "fr-fr", "h": "hi", "i": "it", "p": "pt-br"}.get(name[0], "en-us")
        spoken = LANGS.get(lang.lower()) or LANGS.get(lang.lower().split("-")[0]) or own
        if spoken[:2] == own[:2]:
            spoken = own
        x, self.sample_rate = self.model.create(text, voice=name, speed=1.0, lang=spoken)
        return x


if __name__ == "__main__":
    serve(Kokoro())
