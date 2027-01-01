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


# Para los personajes de una novela hacen falta más voces que narradores: los de España, más graves o más agudos. De cada
# una: cuánto cambia el tono (en %), su frecuencia y para qué edades vale, primero la que mejor le va (niño, joven, adulto,
# mayor). Se ha medido que todas conservan el acento de España; las que lo perdían no están.
CAST = {
    "demodoco": [(100, 91, [2, 3]), (120, 108, [2])],
    "anselmo": [(100, 122, [3, 2]), (90, 101, [3]), (110, 137, [2]), (120, 151, [1])],
    "tomas": [(100, 93, [2, 3]), (90, 87, [3]), (110, 104, [2])],
    "gaspar": [(100, 128, [2]), (90, 110, [2, 3]), (110, 142, [1, 2]), (120, 160, [1])],
    "leandro": [(100, 113, [2]), (90, 103, [3, 2]), (110, 127, [2, 1]), (120, 133, [1])],
    "safo": [(100, 188, [1, 2]), (90, 170, [2]), (110, 203, [1]), (130, 246, [0])],
    "anite": [(100, 186, [2, 1]), (90, 168, [2, 3]), (110, 198, [1]), (120, 213, [1])],
    "erina": [(100, 154, [2, 3]), (90, 134, [3]), (110, 168, [2]), (120, 178, [1, 2])],
    "corina": [(100, 170, [2, 1]), (90, 155, [3, 2]), (110, 186, [1, 2]), (120, 211, [1]), (130, 222, [0])],
}
HOW = {
    90: ("más grave", "lower"),
    110: ("más aguda", "higher"),
    120: ("muy aguda", "much higher"),
    130: ("de niño", "of a child"),
}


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


def cast_of(engine: str) -> list[dict]:
    """Las voces que puede tener un personaje. No salen al elegir narrador."""
    if engine == "kokoro":
        return [
            {**v, "of": v["id"], "hz": 200 if v["gender"] == "f" else 120, "ages": [2, 1, 3]}
            for v in voices_of(engine)
            if v["lang"] == "es"
        ]
    out = []
    for v in voices_of(engine):
        for pitch, hz, ages in CAST.get(v["id"], []):
            more = {"of": v["id"], "hz": hz, "ages": ages}
            if pitch != 100:
                es, en = HOW[pitch]
                more |= {"id": f"{v['id']}~{pitch}", "name": tr(f"{v['name']}, {es}", f"{v['name']}, {en}")}
            out.append({**v, **more})
    return out


def find(engine: str, voice: str) -> dict | None:
    """Datos que necesita el motor para hablar con esa voz."""
    base, _, pitch = voice.partition("~")
    if pitch and engine != "kokoro":
        known = pitch.isdigit() and any(p == int(pitch) for p, *_ in CAST.get(base, []))
        v = find(engine, base) if known else None
        return v and {**v, "id": voice, "pitch": int(pitch) / 100}
    if engine == "kokoro":
        return next(({"id": v[0]} for v in KOKORO if v[0] == voice), None)
    return next(({"id": v["id"], "audio": v["audio"], "text": v["text"]} for v in narrators() if v["id"] == voice), None)


def default_voice(engine: str, lang: str) -> str:
    base = lang.lower().split("-")[0]
    all_ = voices_of(engine)
    return next((v["id"] for v in all_ if v["lang"].lower().split("-")[0] == base), all_[0]["id"])
