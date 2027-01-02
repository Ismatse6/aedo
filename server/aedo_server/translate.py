"""Traduce un libro párrafo a párrafo, empezando por donde se está leyendo.

Cada párrafo se traduce por separado del resto en el resultado, y así el sitio por el que se va, las notas y los
marcadores son los mismos en los dos idiomas. El modelo sí ve lo anterior, para no perder el hilo.
"""

from __future__ import annotations

import json
import re

from .engines import EngineError
from .mind import Mind
from .text import split, tr

AHEAD = 40_000  # caracteres que se traducen por delante de la lectura si no se ha pedido el libro entero
GROUP = 1800  # lo que se traduce de una vez
FIRST = 500  # la primera parte es más corta: hay alguien esperando
LONG = 2400  # un párrafo más largo se traduce por partes
BEFORE = 700  # lo que se recuerda de lo anterior

LANGS = {
    "es": "European Spanish as spoken in Spain", "en": "English", "fr": "French", "it": "Italian", "de": "German",
    "pt": "Brazilian Portuguese", "ja": "Japanese", "zh": "Simplified Chinese", "ko": "Korean", "ru": "Russian", "ca": "Catalan",
    "nl": "Dutch", "pl": "Polish", "tr": "Turkish", "ar": "Arabic", "uk": "Ukrainian", "cs": "Czech", "el": "Greek",
    "hi": "Hindi", "id": "Indonesian", "vi": "Vietnamese", "th": "Thai", "he": "Hebrew", "fa": "Persian", "sv": "Swedish",
    "da": "Danish", "no": "Norwegian", "fi": "Finnish", "hu": "Hungarian", "ro": "Romanian", "bg": "Bulgarian",
    "gl": "Galician", "eu": "Basque",
}  # fmt: skip
HABITS = {
    "es": " Use the long dash (—) for dialogue, as Spanish novels do, and «» for quotations.",
    "fr": " Follow French typographic conventions for dialogue and quotations.",
}


NOTE = 1_000_000  # las notas a pie de un párrafo llevan su número más esto, una vez por cada una


def order(c: int, b: int) -> tuple[int, int, int]:
    """Cada nota va detrás de su párrafo."""
    return (c, b % NOTE if b >= 0 else b, b)


class Translation:
    kind = "translate"

    def __init__(
        self,
        blocks: list[tuple[int, int, str]],
        lang: str,
        title: str = "",
        author: str = "",
        at: tuple[int, int] = (0, 0),
        whole: bool = False,
    ):
        self.blocks = blocks  # capítulo, párrafo y texto, en orden
        self.lang, self.title, self.author = lang, title, author
        self.at, self.whole = at, whole
        self.out: dict[int, str] = {}
        self.titles = {c: i for i, (c, b, _) in enumerate(blocks) if b < 0}
        self.total = sum(len(t) for *_, t in blocks)
        self.short = self.total <= AHEAD  # un artículo se traduce entero
        self.done = 0
        self.ample = False  # hay de sobra por delante de la lectura

    def finite(self) -> bool:
        """Se va a hacer entero, y no solo lo que pida la lectura."""
        return self.whole or self.short

    def over(self) -> bool:
        return len(self.out) >= len(self.blocks)

    def move(self, at: tuple[int, int], whole: bool) -> None:
        self.at, self.whole = at, whole

    def _start(self) -> int:
        return next((i for i, (c, b, _) in enumerate(self.blocks) if order(c, b)[:2] >= self.at), 0)

    def _next(self) -> tuple[int | None, int]:
        """El primer párrafo sin traducir desde donde se lee, y cuántos caracteres hay hasta él."""
        n, start = len(self.blocks), self._start()
        # El título del capítulo que se lee está antes que su texto, pero se ve arriba.
        if (title := self.titles.get(self.at[0])) is not None and title not in self.out:
            return title, 0
        far = 0
        for k in range(n):
            i = (start + k) % n
            if i not in self.out:
                return i, far
            far += len(self.blocks[i][2])
        return None, far

    def urgent(self) -> bool:
        i, far = self._next()
        return i is not None and self._ahead(i) and far < 1500

    def _ahead(self, i: int) -> bool:
        return i >= self._start() or i == self.titles.get(self.at[0])

    def step(self, mind: Mind) -> list | None:
        first, far = self._next()
        if first is None:
            return None
        spec = mind.translator(self.lang, mind.how)
        if not spec:
            raise EngineError(tr("No hay ningún modelo para traducir.", "There is no model to translate with."))
        # Con lo justo por delante habría que volver a cargar el modelo a cada párrafo: se hace un buen trozo de una vez, y el
        # siguiente cuando se ha leído la mitad.
        enough = far > (AHEAD / 2 if self.ample else AHEAD) or not self._ahead(first)
        self.ample = enough and not self.finite()
        if self.ample:
            # Lo de delante ya está. Los demás títulos se ven en el índice, y son cortos.
            left = [i for i in self.titles.values() if i not in self.out]
            return self._make(mind, spec, left[: 12 if spec.extra.get("cast") else 1], 90) if left else None
        big = bool(spec and spec.extra.get("cast"))
        room = FIRST if far < 300 else GROUP
        group = [first]
        # Iris solo entiende los textos de uno en uno.
        while (
            big and (i := group[-1] + 1) < len(self.blocks) and i not in self.out and self.blocks[i][0] == self.blocks[first][0]
        ):
            if first < self._start() and i < self._start():
                break  # el título, y el principio del capítulo ya ha quedado atrás
            if sum(len(self.blocks[g][2]) for g in group) + len(self.blocks[i][2]) > room:
                break
            group.append(i)
        return self._make(mind, spec, group, 8 if self.urgent() else 90)

    def _make(self, mind: Mind, spec, group: list[int], patience: float) -> list:
        texts, before = [self.blocks[i][2] for i in group], self._before(group[0])
        ask = Asker(mind, spec, self, patience)
        done = ask.many(texts, *before) if len(texts) > 1 else [ask.one(texts[0], *before)]
        for i, t in zip(group, done, strict=True):
            self.out[i] = t
            self.done += len(self.blocks[i][2])
        return [[*self.blocks[i][:2], self.out[i]] for i in group]

    def _before(self, i: int) -> tuple[str, str]:
        source, target = "", ""
        for k in range(i - 1, -1, -1):
            if k not in self.out or self.blocks[k][0] != self.blocks[i][0] or len(source) > BEFORE:
                break
            source, target = f"{self.blocks[k][2]}\n{source}", f"{self.out[k]}\n{target}"
        return source[-BEFORE * 2 :].strip(), target[-BEFORE * 2 :].strip()


class Asker:
    def __init__(self, mind: Mind, spec, work: Translation, patience: float):
        self.mind, self.spec, self.work, self.patience = mind, spec, work, patience

    def _chat(self, text: str, size: int, **more) -> str:
        return self.mind.chat(self.spec, text, most=200 + int(size * 0.9), patience=self.patience, **more)[0]

    def _rules(self, before: str, after: str) -> str:
        w = self.work
        name = LANGS.get(w.lang, w.lang)
        what = f"«{w.title}»" + (f" by {w.author}" if w.author else "") if w.title else "a document"
        out = (
            f"You are a professional literary and technical translator into {name}. You are translating {what}.\n"
            f"Write natural, idiomatic {name}, as if it had been written in that language, faithful to the meaning, tone and register. "
            "Do not add, explain, summarise or leave anything out. Keep names, numbers, URLs, code and line breaks. "
            f"Text that is already in {name} stays as it is.{HABITS.get(w.lang, '')}\n"
        )
        if after:
            out += f"\nWhat comes just before, for context only (do not repeat it):\n<original>\n{before}\n</original>\n<translation>\n{after}\n</translation>\n"
        return out

    def many(self, texts: list[str], before: str, after: str) -> list[str]:
        """Varios párrafos seguidos en una sola pregunta, que es más rápido y mantiene el hilo."""
        keys = [str(i + 1) for i in range(len(texts))]
        schema = {
            "type": "object",
            "properties": {k: {"type": "string"} for k in keys},
            "required": keys,
            "additionalProperties": False,
        }
        body = json.dumps(dict(zip(keys, texts, strict=True)), ensure_ascii=False, indent=0)
        ask = f"{self._rules(before, after)}\nTranslate every value of this JSON object and answer with the same keys:\n{body}"
        try:
            got = json.loads(self._chat(ask, sum(map(len, texts)) + 20 * len(texts), schema=schema))
            out = [str(got[k]).strip() for k in keys]
        except (ValueError, KeyError, TypeError):
            out = [""] * len(texts)
        done: list[str] = []
        for source, target in zip(texts, out, strict=True):
            # El que haya salido mal se repite solo, con lo que ya hay delante.
            done.append(
                target
                if good(source, target)
                else self.one(source, "\n".join(texts[: len(done)])[-BEFORE:] or before, "\n".join(done)[-BEFORE:] or after)
            )
        return done

    def one(self, text: str, before: str, after: str) -> str:
        if not any(c.isalpha() for c in text):
            return text
        if len(text) > LONG:
            out: list[str] = []
            for part in split(text, GROUP):
                out.append(
                    self.one(part, (out and text[: text.find(part)][-BEFORE:]) or before, " ".join(out)[-BEFORE:] or after)
                )
            return " ".join(out)
        # Si se lía, casi siempre es con lo de antes: se le vuelve a pedir sin nada más que el párrafo.
        for more, heat in (((before, after), 0), (("", ""), 0), (("", ""), 0.4)):
            got = clean(text, self._chat(self._single(text, *more), len(text), heat=heat))
            if good(text, got):
                return got
        return text  # mejor en su idioma que perdido

    def _single(self, text: str, before: str, after: str) -> str:
        if self.spec.extra.get("cast"):
            return (
                f"{self._rules(before, after)}\nTranslate this text. Answer with the translation only:\n<text>\n{text}\n</text>"
            )
        name = LANGS.get(self.work.lang, self.work.lang)
        if before:
            return (
                f"[Background Information]\n{before[-BEFORE:]}\n\nPlease translate the following text into {name}, taking the provided background "
                f"information into consideration. Only output the translated result.\n\n[Source Text]\n{text}"
            )
        return f"Translate the following text into {name}. Note that you should only output the translated result without any additional explanation:\n\n{text}"


def clean(source: str, got: str) -> str:
    got = re.sub(r"^\s*<(text|translation)>\s*|\s*</(text|translation)>\s*$", "", got.strip()).strip()
    if "`" not in source:
        got = re.sub(r"^```\w*\s*|\s*```$", "", got).strip()
    pairs = {"“": "”", '"': '"', "«": "»"}
    if len(got) > 2 and pairs.get(got[0]) == got[-1] and source[0] not in "“\"«‘'—–" and got[0] not in got[1:-1]:
        got = got[1:-1]
    return got


def good(source: str, got: str) -> bool:
    """Que no falte ni sobre. El chino y el japonés dicen lo mismo con muchas menos letras."""
    if not got:
        return not source.strip()
    # Un párrafo es un párrafo: si vuelven varios, ha repetido lo de antes o ha añadido algo.
    if "\n" in got and "\n" not in source.strip():
        return False
    a, b = weight(source), weight(got)
    if a < 40:
        return b < 200
    if re.search(r"(.{3,40}?)\1{7,}", got):
        return False
    return 0.4 < b / a < 2.6


def weight(s: str) -> float:
    return sum(2.2 if c > "⺀" else 1 for c in s)
