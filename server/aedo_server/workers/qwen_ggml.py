"""Qwen3-TTS sin PyTorch, con la biblioteca qwentts.cpp: Vulkan en tarjetas AMD, Intel y NVIDIA, y Metal en los Mac.

La biblioteca solo se usa por su interfaz pública en C (`qwen.h`, versión 6 de sus estructuras).
"""

from __future__ import annotations

import ctypes as C
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

from base import serve  # noqa: E402
from qwen import LANGS, Qwen  # noqa: E402

ABI = 6


class InitParams(C.Structure):
    _fields_ = [
        ("abi_version", C.c_int), ("talker_path", C.c_char_p), ("codec_path", C.c_char_p), ("use_fa", C.c_bool), ("clamp_fp16", C.c_bool),
        ("max_batch", C.c_int), ("codec_chunk_sec", C.c_float), ("device", C.c_char_p),
    ]  # fmt: skip


class VoiceRef(C.Structure):
    _fields_ = [
        ("spk", C.POINTER(C.c_float)), ("spk_dim", C.c_int), ("codes", C.POINTER(C.c_int32)), ("frames", C.c_int), ("books", C.c_int),
    ]  # fmt: skip


class Audio(C.Structure):
    _fields_ = [("samples", C.POINTER(C.c_float)), ("n", C.c_int), ("rate", C.c_int), ("channels", C.c_int)]


class TtsParams(C.Structure):
    _fields_ = [
        ("abi_version", C.c_int), ("text", C.c_char_p), ("lang", C.c_char_p), ("instruct", C.c_char_p), ("speaker", C.c_char_p),
        ("ref_audio", C.POINTER(C.c_float)), ("ref_n", C.c_int), ("ref_text", C.c_char_p),
        ("seed", C.c_int64), ("max_new_tokens", C.c_int), ("temperature", C.c_float), ("top_k", C.c_int), ("top_p", C.c_float),
        ("repetition_penalty", C.c_float), ("sub_temperature", C.c_float), ("sub_top_k", C.c_int), ("sub_top_p", C.c_float),
        ("dump_dir", C.c_char_p), ("cancel", C.c_void_p), ("cancel_data", C.c_void_p), ("on_chunk", C.c_void_p), ("on_chunk_data", C.c_void_p),
        ("ref_spk", C.POINTER(C.c_float)), ("ref_spk_dim", C.c_int), ("ref_codes", C.POINTER(C.c_int32)), ("ref_frames", C.c_int),
    ]  # fmt: skip


class Ggml(Qwen):
    def load(self, options: dict) -> None:
        lib = self.lib = C.CDLL(options["library"])
        lib.qt_init.restype = C.c_void_p
        lib.qt_init.argtypes = [C.POINTER(InitParams)]
        lib.qt_last_error.restype = C.c_char_p
        lib.qt_version.restype = C.c_char_p
        lib.qt_extract_voice_ref.argtypes = [C.c_void_p, C.POINTER(C.c_float), C.c_int, C.POINTER(VoiceRef)]
        lib.qt_synthesize.argtypes = [C.c_void_p, C.POINTER(TtsParams), C.POINTER(Audio)]
        lib.qt_audio_free.argtypes = [C.POINTER(Audio)]
        p = InitParams()
        lib.qt_init_default_params(C.byref(p))
        if p.abi_version != ABI:
            raise RuntimeError(f"libqwen habla la versión {p.abi_version} y se esperaba la {ABI}")
        # En Windows, la biblioteca abre los archivos con la codificación del sistema.
        p.talker_path, p.codec_path = os.fsencode(options["talker"]), os.fsencode(options["codec"])
        if options.get("device"):
            p.device = options["device"].encode()
        self.model = lib.qt_init(C.byref(p))
        if not self.model:
            raise RuntimeError(self.why())
        self.prompts = {}
        if warm := options.get("warm"):
            self.speak("Hola, esto es una prueba.", warm, "es", 0)

    def why(self) -> str:
        error = (self.lib.qt_last_error() or b"libqwen no dice por que").decode("utf-8", "replace")
        # Los archivos ya se comprobaron al descargarlos: si no se cargan o no sale audio, es que no caben en la tarjeta.
        return f"out of memory: {error}" if "load failed" in error or "no audio" in error else error

    def prompt(self, voice: dict) -> VoiceRef:
        if voice["id"] not in self.prompts:
            import numpy as np
            import soundfile as sf

            x, rate = sf.read(voice["audio"], dtype="float32", always_2d=True)
            if rate != 24000:
                raise RuntimeError(f"La muestra de {voice['id']} debe estar a 24 kHz")
            x = np.ascontiguousarray(x.mean(axis=1))
            ref = VoiceRef()
            if self.lib.qt_extract_voice_ref(self.model, x.ctypes.data_as(C.POINTER(C.c_float)), len(x), C.byref(ref)):
                raise RuntimeError(self.why())
            self.prompts[voice["id"]] = ref
        return self.prompts[voice["id"]]

    def once(self, text: str, voice: dict, lang: str, seed: int, limit: int):
        import numpy as np

        ref = self.prompt(voice)
        p = TtsParams()
        self.lib.qt_tts_default_params(C.byref(p))
        p.text, p.lang, p.ref_text = (
            text.encode(),
            LANGS.get(lang.lower().split("-")[0], "Auto").lower().encode(),
            voice["text"].encode(),
        )
        p.seed, p.max_new_tokens = seed, min(limit, 1600)  # la memoria reservada es de 2048, con la muestra de voz
        p.temperature, p.top_k, p.repetition_penalty = 0.7, 40, 1.05
        p.ref_spk, p.ref_spk_dim, p.ref_codes, p.ref_frames = ref.spk, ref.spk_dim, ref.codes, ref.frames
        out = Audio()
        if self.lib.qt_synthesize(self.model, C.byref(p), C.byref(out)):
            raise RuntimeError(self.why())
        try:
            # Con un texto casi vacío, como «[1]», a veces no dice nada.
            if not out.samples or out.n <= 0:
                return np.zeros(0, dtype=np.float32)
            self.sample_rate = out.rate
            return np.ctypeslib.as_array(out.samples, (out.n,)).copy()
        finally:
            self.lib.qt_audio_free(C.byref(out))


if __name__ == "__main__":
    serve(Ggml())
