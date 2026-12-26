"""Voces disponibles en cada motor."""

from __future__ import annotations

import json
from functools import lru_cache
from pathlib import Path

from .text import tr

HERE = Path(__file__).parent / "voices"

# Kokoro tiene más voces; estas son las que suenan mejor según sus autores, más todas las de español.
KOKORO = [
    ("ef_dora", "Dora", "es", "f"), ("em_alex", "Álex", "es", "m"), ("em_santa", "Santa", "es", "m"),
    ("af_heart", "Heart", "en-US", "f"), ("af_bella", "Bella", "en-US", "f"), ("af_nicole", "Nicole", "en-US", "f"),
    ("am_michael", "Michael", "en-US", "m"), ("am_fenrir", "Fenrir", "en-US", "m"), ("am_puck", "Puck", "en-US", "m"),
    ("bf_emma", "Emma", "en-GB", "f"), ("bm_george", "George", "en-GB", "m"), ("bm_fable", "Fable", "en-GB", "m"),
    ("ff_siwis", "Siwis", "fr", "f"), ("if_sara", "Sara", "it", "f"), ("im_nicola", "Nicola", "it", "m"),
    ("pf_dora", "Dora", "pt-BR", "f"), ("pm_alex", "Alex", "pt-BR", "m"),
    ("hf_alpha", "Alpha", "hi", "f"), ("hm_omega", "Omega", "hi", "m"),
]  # fmt: skip


@lru_cache
def narrators() -> list[dict]:
    """Narradores de Aedo: voces inventadas a partir de una descripción, no copiadas de nadie.

    El primero de cada idioma es el que lee si nadie ha elegido otro.
    """
    raw = json.loads((HERE / "narradores.json").read_text("utf-8"))
    return [{**v, "audio": str(HERE / v["audio"])} for v in raw]


def voices_of(engine: str) -> list[dict]:
    if engine == "kokoro":
        return [{"engine": engine, "id": i, "name": n, "lang": lang, "gender": g, "native": True} for i, n, lang, g in KOKORO]
    return [
        {
            "engine": engine,
            "id": v["id"],
            "name": v["name"],
            "lang": v["lang"],
            "gender": v["gender"],
            "description": tr(v["description"], v["description_en"]),
            "native": True,
        }
        for v in narrators()
    ]


def find(engine: str, voice: str) -> dict | None:
    """Datos que necesita el motor para hablar con esa voz."""
    if engine == "kokoro":
        return next(({"id": v[0]} for v in KOKORO if v[0] == voice), None)
    return next(({"id": v["id"], "audio": v["audio"], "text": v["text"]} for v in narrators() if v["id"] == voice), None)


def default_voice(engine: str, lang: str) -> str:
    base = lang.lower().split("-")[0]
    all_ = voices_of(engine)
    return next((v["id"] for v in all_ if v["lang"].lower().split("-")[0] == base), all_[0]["id"])
