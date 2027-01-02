"""Los libros que alguien ha subido, a la vista de todos los dispositivos enlazados.

El móvil manda el libro ya leído: su ficha y su texto, y aparte la portada y el PDF original. Aquí no se abre
ningún documento. Cada libro ocupa una carpeta que lleva por nombre la huella de su texto, así que el mismo
libro subido por dos personas es uno solo.
"""

from __future__ import annotations

import contextlib
import gzip
import json
import os
import re
import secrets
import shutil
import threading
import time
from collections.abc import Callable
from hashlib import sha256
from pathlib import Path

from .engines import EngineError
from .text import clean, tr

ROOM = 1_000_000_000  # siempre queda libre al menos esto en el disco
LIMITS = {"cover": 10_000_000, "original": 1_000_000_000}
PICTURES = {"image/jpeg", "image/png", "image/webp", "image/gif", "image/avif"}
BLOCKS = {"h1", "h2", "h3", "p", "quote", "li", "code"}
KINDS = {"pdf", "epub", "docx", "odt", "pptx", "rtf", "markdown", "text", "web", "html", "photo"}
WAITS = 2 * 86400  # una subida a medias se olvida a los dos días
NAME = re.compile(r"[0-9a-f]{32}")

TEXTS = {
    "title": 300,
    "author": 200,
    "lang": 12,
    "form": 20,
    "publisher": 200,
    "isbn": 20,
    "work": 60,
    "source": 2000,
    "file": 300,
}
NUMBERS = ("year", "pages", "looked")
NOTES = 1000  # de cada dispositivo en cada libro
MAX_NOTE = 20_000
HIDDEN = {"parts", "done", "mime", "device", "person"}  # de la ficha, lo que no sale del servidor


VIEWS = {
    "group": {"none", "author", "genre", "form", "decade", "lang"},
    "sort": {"recent", "title", "author", "year"},
    "layout": {"covers", "small", "list"},
}


class BadBook(ValueError):
    pass


class Full(EngineError):
    """No caben más libros, por el disco o por los límites que ha puesto quien administra el servidor."""


def free(root: Path) -> int:
    """Lo que queda en el disco para libros."""
    return max(0, shutil.disk_usage(root).free - ROOM)


def usage(root: Path) -> tuple[int, int]:
    """Cuántos libros hay y lo que ocupan, sin abrir la estantería: el servidor puede tenerla en uso."""
    n = size = 0
    for card in (root / "books").glob("*/card.json"):
        with contextlib.suppress(OSError, ValueError, KeyError):
            book = json.loads(card.read_text("utf-8"))
            n, size = n + book["done"], size + book["size"]
    return n, size


def number(v) -> bool:
    # NaN tampoco pasa: no cabe en JSON, y dejaría a todos sin la lista.
    return isinstance(v, (int, float)) and not isinstance(v, bool) and abs(v) < 1e15


def lines_of(raw) -> list[dict]:
    """En qué sitio de la página está cada línea."""
    keys = ("page", "x", "y", "w", "h", "from", "to")
    if not all(isinstance(x, dict) and all(number(x.get(k)) for k in keys) for x in raw):
        raise BadBook
    return [{k: x[k] for k in keys} for x in raw]


def feet_of(raw, text: str) -> list[dict]:
    """Las notas a pie de un párrafo. La que no se entiende se deja fuera."""
    size, out = len(text.encode("utf-16-le", "surrogatepass")) // 2, []
    for f in raw if isinstance(raw, list) else []:
        if not isinstance(f, dict) or type(f.get("at")) is not int or not 0 <= f["at"] <= size:
            continue
        if not isinstance(f.get("text"), str) or not f["text"].strip():
            continue
        foot = {"at": f["at"], "text": f["text"]}
        if type(f.get("mark")) is int and 0 < f["mark"] <= f["at"]:
            foot["mark"] = f["mark"]
        if isinstance(f.get("lines"), list):
            foot["lines"] = lines_of(f["lines"])
        out.append(foot)
    return out


def noted(chapters: list[dict]) -> bool:
    return any("foot" in b for c in chapters for b in c["blocks"])


def chapters_of(raw) -> list[dict]:
    """Solo lo que se conoce: lo que se guarda aquí se abre después en el móvil de otra persona."""
    out = []
    for c in raw if isinstance(raw, list) else []:
        if not isinstance(c, dict) or not isinstance(c.get("blocks"), list):
            raise BadBook
        blocks = []
        for b in c["blocks"]:
            if not isinstance(b, dict) or b.get("type") not in BLOCKS or not isinstance(b.get("text"), str):
                raise BadBook
            block = {"type": b["type"], "text": b["text"]}
            if isinstance(b.get("lines"), list):
                block["lines"] = lines_of(b["lines"])
            if feet := feet_of(b.get("foot"), b["text"]):
                block["foot"] = feet
            if b.get("apart") is True:
                block["apart"] = True
            blocks.append(block)
        out.append({"title": str(c.get("title") or "")[:300], "blocks": blocks})
    if not any(b["text"].strip() for c in out for b in c["blocks"]):
        raise BadBook
    return out


def card_of(raw, chapters: list[dict]) -> dict:
    if not isinstance(raw, dict) or raw.get("kind") not in KINDS or not clean(str(raw.get("title") or "")):
        raise BadBook
    card = {"kind": raw["kind"]}
    card |= {k: v for k, n in TEXTS.items() if isinstance(raw.get(k), str) and (v := clean(raw[k])[:n])}
    card |= {k: raw[k] for k in NUMBERS if number(raw.get(k))}
    card.setdefault("lang", "es")
    if isinstance(raw.get("genres"), list):
        card["genres"] = [clean(str(g))[:40] for g in raw["genres"][:20]]
    if isinstance(raw.get("own"), list):
        card["own"] = [clean(str(k))[:20] for k in raw["own"][:20]]
    if raw.get("named") is True:
        card["named"] = True
    # Las cuentas se hacen aquí: con ellas la app calcula por dónde va cada uno. JavaScript cuenta en UTF-16.
    total, card["chapterOffsets"] = 0, []
    for c in chapters:
        card["chapterOffsets"].append(total)
        total += sum(len(b["text"].encode("utf-16-le", "surrogatepass")) // 2 for b in c["blocks"])
    card["chars"] = total
    return card


def place_of(raw, keys: tuple[str, ...], parts: tuple[str, ...]) -> dict | None:
    """Un punto del texto, o un tramo. Si se contó sobre una traducción, en cuál y qué parte del párrafo es."""
    if not isinstance(raw, dict) or not all(number(raw.get(k)) and raw[k] >= 0 for k in keys):
        return None
    place = {k: int(raw[k]) for k in keys}
    if lang := plain(raw.get("lang"), 12):
        place |= {"lang": lang, **{k: min(1, max(0, raw[k])) for k in parts if number(raw.get(k))}}
    return place


def notes_of(raw, most: int = MAX_NOTE) -> list[dict]:
    """Las notas que alguien deja leer. La que no se entiende se deja fuera."""
    out = []
    for n in raw[:NOTES] if isinstance(raw, list) else []:
        if not isinstance(n, dict) or not number(n.get("at")):
            continue
        note = {"id": plain(n.get("id"), 40), "at": n["at"], "text": plain(n.get("text"), most)}
        if not note["id"] or not note["text"]:
            continue
        if number(n.get("edited")):
            note["edited"] = n["edited"]
        if number(n.get("shown")):  # cuándo se abrió a los demás, o se cerró
            note["shown"] = n["shown"]
        if place := place_of(n.get("place"), ("chapter", "block", "from", "last", "to"), ("part", "partTo")):
            note["place"] = place
            note["quote"] = plain(n.get("quote"), most)
        out.append(note)
    return out


def once(notes: list[dict]) -> list[dict]:
    """Quien lleva sus notas de un dispositivo a otro manda la misma desde varios: queda la última versión."""
    best: dict[str, dict] = {}
    for n in notes:
        if n["id"] not in best or n.get("edited", n["at"]) > best[n["id"]].get("edited", best[n["id"]]["at"]):
            best[n["id"]] = n
    return list(best.values())


def plain(v, limit: int) -> str:
    # A diferencia de `clean`, respeta los saltos de línea. Media pareja de un emoji no se puede enviar.
    return v.encode("utf-8", "ignore").decode()[:limit].strip() if isinstance(v, str) else ""


class Shelf:
    def __init__(self, root: Path, limit: Callable[[], float] = lambda: float("inf")):
        self.root = root / "books"
        self.limit = limit
        self.coming: dict[Path, int] = {}  # lo que está llegando ya ocupa su sitio
        self.lock = threading.RLock()
        self.books: dict[str, dict] = {}
        # Cambia con cada libro que entra o sale, y al reiniciar: así la app sabe cuándo volver a pedir la lista.
        self.rev = secrets.randbelow(10**9)
        self.said = 0  # cambia con las notas abiertas
        self.tally = root / "uploads.json"
        try:
            self.sent = json.loads(self.tally.read_text("utf-8"))
        except (OSError, ValueError):
            self.sent = {}
        for d in self.root.iterdir() if self.root.is_dir() else []:
            try:
                book = json.loads((d / "card.json").read_text("utf-8"))
                stale = not book["done"] and time.time() - book["added"] > WAITS
            except (OSError, ValueError, KeyError):
                stale = d.is_dir() and time.time() - d.stat().st_mtime > WAITS
                book = None
            for half in d.glob("*.tmp"):
                half.unlink(missing_ok=True)
            if stale:
                shutil.rmtree(d, ignore_errors=True)
            elif book:
                self.books[d.name] = book

    def _room(self, extra: int = 0) -> None:
        self.root.mkdir(parents=True, exist_ok=True)
        if shutil.disk_usage(self.root).free < ROOM + extra:
            raise Full(tr("El ordenador del servidor no tiene espacio libre.", "The server's computer has no free space."))

    def used(self) -> int:
        with self.lock:
            return sum(b["size"] for b in self.books.values()) + sum(self.coming.values())

    def today(self, device: str, person: str | None = None) -> int:
        """Los libros que alguien ha subido hoy, también los que ya ha quitado.

        Se miran la persona y el dispositivo: decir que se es otro no empieza la cuenta de nuevo.
        """
        with self.lock:
            done = self.sent.get("by", []) if self.sent.get("day") == time.strftime("%Y-%m-%d") else []
            return sum(d == device or (person is not None and p == person) for d, p in done)

    def _count(self, device: str, person: str | None) -> None:
        day = time.strftime("%Y-%m-%d")
        if self.sent.get("day") != day:
            self.sent = {"day": day, "by": []}
        self.sent["by"].append([device, person])
        tmp = self.tally.with_suffix(".tmp")
        tmp.write_text(json.dumps(self.sent), "utf-8")
        os.replace(tmp, self.tally)

    def _fits(self, extra: int) -> None:
        self._room(extra)
        if self.used() + extra > (limit := self.limit()):
            gb = f"{limit / 1e9:g}"
            raise Full(
                tr(
                    f"Los libros han llegado al límite de {gb} GB de este servidor. Su administrador puede ampliarlo.",
                    f"The books have reached the {gb} GB limit of this server. Its administrator can raise it.",
                )
            )

    def _save(self, name: str) -> None:
        d = self.root / name
        tmp = d / "card.tmp"
        tmp.write_text(json.dumps(self.books[name]), "utf-8")
        os.replace(tmp, d / "card.json")
        if self.books[name]["done"]:
            self.rev += 1

    def _missing(self, name: str) -> list[str]:
        return [p for p in self.books[name]["parts"] if not (self.root / name / p).exists()]

    def _settle(self, name: str) -> None:
        """Un libro no se enseña hasta que ha llegado entero."""
        book = self.books[name]
        if not self._missing(name):
            book["done"] = True
        book["size"] = sum(f.stat().st_size for f in (self.root / name).iterdir())
        self._save(name)

    def add(
        self,
        raw: dict,
        by: str,
        device: str = "",
        person: str | None = None,
        private: bool = False,
        mine=None,
        day: int | None = None,
    ) -> dict:
        """Empieza a guardar un libro. `day` es cuántos nuevos puede subir hoy quien lo trae."""
        chapters = chapters_of(raw.get("chapters"))
        card = card_of(raw.get("card"), chapters)
        wanted = [p for p in LIMITS if isinstance(raw.get("parts"), list) and p in raw["parts"]]
        text = "\n".join(b["text"] for c in chapters for b in c["blocks"])
        twin = name = sha256(text.encode("utf-8", "surrogatepass")).hexdigest()[:32]
        data = gzip.compress(json.dumps({"chapters": chapters}).encode(), 6)
        with self.lock:
            if private:
                name = self._private(twin, mine) or secrets.token_hex(16)
            old = self.books.get(name)
            if old and old["done"]:
                # Ya estaba. Si a quien lo subió le faltaba el original o la portada, se completan.
                old["parts"] = sorted({*old["parts"], *wanted})
                self._save(name)
            else:
                # Seguir una subida que se quedó a medias no es otra.
                if not old and day is not None and self.today(device, person) >= day:
                    raise Full(
                        tr(
                            f"Este servidor admite {day} al día de cada persona. Mañana se podrá subir más.",
                            f"This server takes {day} a day from each person. More can be uploaded tomorrow.",
                        )
                    )
                self._fits(len(data))
                d = self.root / name
                d.mkdir(exist_ok=True)
                (d / "text").write_bytes(data)
                whose = {"by": by, "device": device, "person": person, **({"private": True, "twin": twin} if private else {})}
                self.books[name] = {**card, **whose, "added": time.time(), "parts": wanted, "done": False, "size": 0}
                self._settle(name)
                if not old:
                    self._count(device, person)
            return {"id": name, "missing": self._missing(name)}

    def annotate(self, name: str, raw, mine=lambda _: True) -> bool:
        """Las primeras versiones subían los libros sin sus notas a pie de página. Solo se añaden ellas, y solo si el texto es el mismo."""
        chapters = chapters_of(raw)
        with self.lock:
            # Mientras llegaban, puede haberlo quitado quien lo subió y haber subido otra persona el suyo.
            if not self.books.get(name, {}).get("done") or not mine(name):
                return False
            path = self.root / name / "text"
            try:
                there = json.loads(gzip.decompress(path.read_bytes()))["chapters"]
            except (OSError, ValueError, KeyError, EOFError):
                return False
            # Repartido de otra manera, los sitios que ya están apuntados serían otros.
            if [[b["text"] for b in c["blocks"]] for c in there] != [[b["text"] for b in c["blocks"]] for c in chapters]:
                return False
            if noted(there) or not noted(chapters):
                return True
            for old, new in zip(there, chapters, strict=True):
                for b, x in zip(old["blocks"], new["blocks"], strict=True):
                    b |= {k: x[k] for k in ("foot", "apart") if k in x}
            data = gzip.compress(json.dumps({"chapters": there}).encode(), 6)
            size = path.stat().st_size
            self._fits(len(data) - size)
            tmp = path.with_suffix(".tmp")
            tmp.write_bytes(data)
            os.replace(tmp, path)
            self.books[name]["size"] += len(data) - size
            self._save(name)
            return True

    def _private(self, twin: str, mine) -> str | None:
        """El privado que uno ya tiene con ese texto. `mine` dice cuáles ve; que otro tenga el mismo no se nota."""
        for name, b in self.books.items():
            if b.get("private") and b["twin"] == twin and mine and mine(name):
                return name
        return None

    def private(self, name: str) -> bool:
        with self.lock:
            return bool(self.books.get(name, {}).get("private"))

    def turn(self, name: str, private: bool, mine=None) -> str | None:
        """Lo deja solo para quien lo subió, o para todos. Cambia de nombre, y dice cuál es el nuevo."""
        with self.lock:
            b = self.books.get(name)
            if not b or not b["done"]:
                return None
            if bool(b.get("private")) == private:
                return name
            new = (self._private(name, mine) or secrets.token_hex(16)) if private else b["twin"]
            there = self.books.get(new)
            if there and there["done"]:
                self.drop(name)
                return new
            if there:
                self.drop(new)
            os.replace(self.root / name, self.root / new)
            self.books[new] = {k: v for k, v in self.books.pop(name).items() if k not in ("private", "twin")}
            if private:
                self.books[new] |= {"private": True, "twin": name}
            self._save(new)
            return new

    def begin(self, name: str, part: str, size: int) -> Path | None:
        """Dónde escribir una parte mientras llega. None si nadie ha anunciado ese libro."""
        with self.lock:
            if name not in self.books or part not in self.books[name]["parts"]:
                return None
            old = self.root / name / part
            self._fits(size - (old.stat().st_size if old.exists() else 0))
            tmp = self.root / name / f"{part}.{secrets.token_hex(4)}.tmp"
            self.coming[tmp] = size
            return tmp

    def end(self, tmp: Path) -> None:
        """Ha llegado, o ya no va a llegar."""
        with self.lock:
            self.coming.pop(tmp, None)
        tmp.unlink(missing_ok=True)

    def whose(self, name: str) -> tuple[str | None, str | None] | None:
        """El dispositivo que lo subió y quién era. De los que subieron versiones anteriores no se sabe."""
        with self.lock:
            b = self.books.get(name)
            return b and (b.get("device"), b.get("person"))

    def has(self, name: str, part: str) -> bool:
        return (self.root / name / part).exists()

    def finish(self, name: str, part: str, tmp: Path, mime: str) -> bool:
        with self.lock:
            if name not in self.books:
                tmp.unlink(missing_ok=True)
                return False
            os.replace(tmp, self.root / name / part)
            if part == "cover":
                self.books[name]["mime"] = mime
            self._settle(name)
            return True

    def notes(self, name: str, device: str, linked: set[str], mine=None, sign=None, kin=None, fresh=None) -> list[dict] | None:
        """Lo que han escrito los demás en un libro. Con `mine`, antes cambia lo de este dispositivo.

        En una familia, `sign` dice quién usa cada dispositivo, y las notas llevan su nombre de ahora. `kin` da lo mismo
        para dos dispositivos que se sincronizan: la nota que traen los dos es una sola. `fresh` quita de las de un
        dispositivo las que otro de los suyos ha cerrado.
        """
        with self.lock:
            if name not in self.books or not self.books[name]["done"]:
                return None
            path = self.root / name / "notes.json"
            try:
                all_ = json.loads(path.read_text("utf-8"))
            except (OSError, ValueError):
                all_ = {}
            if mine is not None:
                before = all_.pop(device, None)
                if notes := notes_of(mine.get("notes")):
                    all_[device] = {"name": plain(mine.get("name"), 60), "notes": notes}
                self._room()
                tmp = path.with_suffix(".tmp")
                tmp.write_text(json.dumps(all_), "utf-8")
                os.replace(tmp, path)
                if before != all_.get(device):
                    self.said += 1
            # Las de un dispositivo que ya no está enlazado no las podría retirar nadie.
            kin = kin or (lambda d: d)
            own = {n["id"] for n in all_.get(device, {}).get("notes", [])}
            by: dict[str, list[dict]] = {}
            for d, who in all_.items():
                if d != device and d in linked:
                    signed = {"by": who["name"], **((sign and sign(d)) or {})}
                    # Nadie tapa la nota de otro dándole a la suya el mismo nombre: solo se miran entre sí las de uno.
                    notes = [
                        {**n, **signed}
                        for n in (fresh(d, who["notes"]) if fresh else who["notes"])
                        if kin(d) != kin(device) or n["id"] not in own
                    ]
                    by.setdefault(kin(d), []).extend(notes)
            return [n for notes in by.values() for n in once(notes)]

    def hush(self, name: str, devices: set[str], ids: list[str]) -> None:
        """Retira notas de alguien en un libro, las haya traído el dispositivo que las haya traído."""
        with self.lock:
            path = self.root / name / "notes.json"
            try:
                all_ = json.loads(path.read_text("utf-8"))
            except (OSError, ValueError):
                return
            left = {}
            for d, who in all_.items():
                notes = [n for n in who["notes"] if d not in devices or n["id"] not in ids]
                if notes:
                    left[d] = {**who, "notes": notes}
            if left != all_:
                tmp = path.with_suffix(".tmp")
                tmp.write_text(json.dumps(left), "utf-8")
                os.replace(tmp, path)
                self.said += 1

    def notes_from(self, devices: set[str], fresh=lambda _, notes: notes) -> list[dict]:
        """Las notas que alguien deja leer, libro por libro."""
        with self.lock:
            books = [(name, b) for name, b in self.books.items() if b["done"] and not b.get("private")]
        out = []
        for name, b in books:
            try:
                all_ = json.loads((self.root / name / "notes.json").read_text("utf-8"))
            except (OSError, ValueError):
                continue
            if found := once([n for d, who in all_.items() if d in devices for n in fresh(d, who["notes"])]):
                out.append({"book": name, "title": b["title"], "notes": sorted(found, key=lambda n: n["at"])})
        return sorted(out, key=lambda x: -x["notes"][-1]["at"])

    def names(self) -> list[str]:
        with self.lock:
            return [name for name, b in self.books.items() if b["done"]]

    def privates(self) -> list[dict]:
        """Lo que el administrador puede saber de ellos: que están, lo que ocupan y de quién son. El título no."""
        with self.lock:
            keys = ("size", "added", "by", "device", "person")
            return [{"id": name, **{k: b[k] for k in keys}} for name, b in self.books.items() if b.get("private")]

    def all(self) -> list[dict]:
        with self.lock:
            return [
                {**{k: v for k, v in b.items() if k not in HIDDEN}, "id": name}
                | {p: (self.root / name / p).exists() for p in LIMITS}
                for name, b in self.books.items()
                if b["done"]
            ]

    def file(self, name: str, part: str) -> tuple[Path, str] | None:
        with self.lock:
            book = self.books.get(name)
            path = self.root / name / part
            if not book or not book["done"] or part not in ("text", *LIMITS) or not path.exists():
                return None
            return path, {"text": "application/json", "original": "application/pdf"}.get(part) or book.get("mime", "image/jpeg")

    def drop(self, name: str) -> bool:
        with self.lock:
            if not self.books.pop(name, None):
                return False
            self.rev += 1
            shutil.rmtree(self.root / name, ignore_errors=True)
            return True
