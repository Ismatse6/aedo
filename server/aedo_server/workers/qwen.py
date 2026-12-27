"""Qwen3-TTS: voces expresivas con las muestras de los narradores de Aedo."""

from __future__ import annotations

import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

from base import Engine, sample, serve  # noqa: E402

LANGS = {
    "es": "Spanish", "en": "English", "fr": "French", "it": "Italian", "pt": "Portuguese",
    "de": "German", "ja": "Japanese", "zh": "Chinese", "ko": "Korean", "ru": "Russian",
}  # fmt: skip
FRAMES = 12.5  # códigos por segundo de audio


class Qwen(Engine):
    def load(self, options: dict) -> None:
        import torch
        from faster_qwen3_tts import FasterQwen3TTS

        self.torch = torch
        torch.backends.cuda.matmul.allow_tf32 = True
        self.model = FasterQwen3TTS.from_pretrained(options["model"], device="cuda", dtype=torch.bfloat16, max_seq_len=1024)
        self.prompts: dict = {}
        warm = options.get("warm")
        if warm:
            self.speak("Hola, esto es una prueba.", warm, "es", 0)

    def prompt(self, voice: dict):
        if voice["id"] not in self.prompts:
            self.prompts[voice["id"]] = self.model.model.create_voice_clone_prompt(
                ref_audio=(sample(voice), 24000) if "pitch" in voice else voice["audio"], ref_text=voice["text"]
            )
        return self.prompts[voice["id"]]

    def once(self, text: str, voice: dict, lang: str, seed: int, limit: int):
        import numpy as np

        self.torch.manual_seed(seed)
        wavs, self.sample_rate = self.model.generate_voice_clone(
            text=text,
            language=LANGS.get(lang.lower().split("-")[0], "Auto"),
            ref_text=voice["text"],
            voice_clone_prompt=self.prompt(voice),
            max_new_tokens=limit,
            temperature=0.7,
            top_k=40,
            repetition_penalty=1.05,
        )
        w = wavs[0]
        return np.asarray(w.detach().float().cpu() if hasattr(w, "detach") else w, dtype=np.float32).reshape(-1)

    def speak(self, text, voice, lang, seed):
        # Estos modelos a veces divagan o se callan antes de tiempo: la duración los delata.
        expected = len(text) / 14
        limit = int((expected * 2.4 + 3) * FRAMES)
        best, score = None, 1e9
        for attempt in range(3):
            x = self.once(text, voice, lang, seed + attempt * 7919, limit)
            d = len(x) / self.sample_rate
            off = max(d / (expected + 0.6), (expected * 0.75) / max(d, 0.05))
            if off < score:
                best, score = x, off
            if d < limit / FRAMES * 0.97 and off < 2.1:
                return x
        return best


if __name__ == "__main__":
    serve(Qwen())
