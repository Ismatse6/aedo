"""Textos en español o inglés, según el idioma del sistema."""

from __future__ import annotations

import locale
import os
import re


def is_spanish(lang: str) -> bool:
    return lang.strip().lower().startswith(("es", "spanish", "ca", "gl", "eu"))


def _spanish() -> bool:
    lang = (
        os.environ.get("AEDO_LANG") or os.environ.get("LC_ALL") or os.environ.get("LC_MESSAGES") or os.environ.get("LANG") or ""
    )
    if not lang:
        try:
            lang = locale.getlocale()[0] or ""
        except ValueError:
            lang = ""
        if os.name == "nt":
            try:
                import ctypes

                lang = locale.windows_locale.get(ctypes.windll.kernel32.GetUserDefaultUILanguage(), lang)
            except (AttributeError, OSError):
                pass
    return is_spanish(lang)


SPANISH = _spanish()


class Text(str):
    """Un mensaje en el idioma del equipo que recuerda los dos, por si quien lo pide usa el otro."""

    __slots__ = ("both",)

    def __new__(cls, es: str, en: str):
        t = super().__new__(cls, es if SPANISH else en)
        t.both = (es, en)
        return t


def tr(es: str, en: str) -> Text:
    return Text(es, en)


def said(e: BaseException) -> str:
    """El mensaje de un error, sin perder sus dos idiomas."""
    return e.args[0] if e.args and isinstance(e.args[0], Text) else str(e)


def localized(x, spanish: bool):
    """Lo mismo, con cada mensaje en el idioma de quien lo va a leer."""
    if isinstance(x, Text):
        return x.both[0 if spanish else 1]
    if isinstance(x, dict):
        return {k: localized(v, spanish) for k, v in x.items()}
    if isinstance(x, list):
        return [localized(v, spanish) for v in x]
    return x


def clean(text: str) -> str:
    """Sin medios caracteres ni caracteres de control, que un libro estropeado puede traer y cierran el motor."""
    text = text.encode("utf-16", "surrogatepass").decode("utf-16", "ignore")
    return re.sub(r"[\x00-\x08\x0b-\x1f\x7f]", " ", text).strip()


def split(text: str, limit: int = 380) -> list[str]:
    """Trocea textos largos por frases: los modelos pierden el hilo con párrafos enteros."""
    text = re.sub(r"\s+", " ", text).strip()
    if len(text) <= limit:
        return [text] if text else []
    out: list[str] = []
    cur = ""
    for piece in re.split(r"(?<=[.!?…。！？])\s+", text):
        while len(piece) > limit:
            cut = max(piece.rfind(s, int(limit * 0.4), limit) for s in ("; ", ": ", ", ", " "))
            cut = cut + 1 if cut > 0 else limit
            if cur:
                out.append(cur)
                cur = ""
            out.append(piece[:cut].strip())
            piece = piece[cut:].strip()
        if cur and len(cur) + len(piece) + 1 > limit:
            out.append(cur)
            cur = piece
        else:
            cur = f"{cur} {piece}".strip()
    if cur:
        out.append(cur)
    return out
