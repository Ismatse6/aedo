"""La familia: quién es cada uno y lo que ha querido enseñar a los demás.

Nada se enseña por defecto. Lo que se ve lo manda cada dispositivo cuando su dueño lo activa allí: el servidor
no puede pedirlo, y elegir el nombre de otra persona no descubre nada suyo que no esté ya a la vista de todos.
Sus libros privados solo los ve un dispositivo seguro (`sure`): el primero que tuvo, o el que se confirma desde
otro que ya lo era o desde el del administrador. Quién administra el servidor está en los ajustes (`admins`), para que
también se pueda cambiar con `aedo-server`.
"""

from __future__ import annotations

import json
import os
import secrets
import threading
import time
from pathlib import Path

from .shelf import NAME, notes_of, number, once, plain

USES = ("personal", "family", "anonymous")
COLORS = 8
PEOPLE = 30
BOOKS = 3000  # de cada dispositivo
READING = 5


def books_of(raw, limit: int) -> list[dict]:
    """Solo lo que se conoce de cada libro. El que no se entiende se deja fuera.

    Las notas son las de un libro que no está en el servidor: no hay otro sitio donde los demás puedan leerlas.
    """
    out = []
    for b in raw[:limit] if isinstance(raw, list) else []:
        if not isinstance(b, dict) or not (title := plain(b.get("title"), 300)):
            continue
        book = {"title": title}
        if author := plain(b.get("author"), 200):
            book["author"] = author
        if number(b.get("progress")):
            book["progress"] = max(0, min(100, round(b["progress"])))
        if number(b.get("at")):
            book["at"] = int(b["at"])
        for k in ("done", "favorite"):
            if b.get(k) is True:
                book[k] = True
        if isinstance(b.get("book"), str) and NAME.fullmatch(b["book"]):
            book["book"] = b["book"]
        elif notes := notes_of(b.get("notes")):
            book["notes"] = notes
        out.append(book)
    return out


class Family:
    def __init__(self, root: Path):
        self.path = root / "family.json"
        self.lock = threading.RLock()
        self.rev = secrets.randbelow(10**9)
        self.people: dict[str, dict] = {}
        self.who: dict[str, str] = {}  # dispositivo: persona
        self.shown: dict[str, dict] = {}  # dispositivo: lo que enseña
        self.sure: set[str] = set()  # dispositivos que son de quien dicen
        # Está, pero no se puede leer. Darla por vacía borraría lo que cada uno tiene en otros sitios.
        self.broken = False
        self.open()

    def open(self) -> None:
        try:
            raw = json.loads(self.path.read_text("utf-8")) if self.path.exists() else {}
        except (OSError, ValueError):
            self.broken = True
            return
        self.people, self.who, self.shown = (raw.get(k, {}) for k in ("people", "who", "shown"))
        self.sure, self.broken = set(raw.get("sure", [])), False

    def _save(self) -> None:
        tmp = self.path.with_suffix(".tmp")
        fd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
        with os.fdopen(fd, "w", encoding="utf-8") as f:
            all_ = {"people": self.people, "who": self.who, "shown": self.shown, "sure": sorted(self.sure)}
            json.dump(all_, f, ensure_ascii=False)
        os.replace(tmp, self.path)
        self.rev += 1

    def tidy(self, linked: set[str]) -> None:
        """Un dispositivo que ya no está enlazado se lleva lo suyo."""
        with self.lock:
            gone = (self.who.keys() | self.shown.keys()) - linked
            for d in gone:
                self.who.pop(d, None)
                self.shown.pop(d, None)
                self.sure.discard(d)
            if gone:
                self._save()

    def person(self, device: str) -> dict | None:
        with self.lock:
            p = self.who.get(device)
            if p not in self.people:
                return None
            return {"id": p, **{k: self.people[p][k] for k in ("name", "color")}, "sure": device in self.sure}

    def _public(self, p: str) -> dict:
        shown = [self.shown.get(d, {}) for d, x in self.who.items() if x == p]
        return {
            "id": p,
            **{k: self.people[p][k] for k in ("name", "color")},
            "devices": len(shown),
            "shows": [k for k in ("reading", "books") if any(k in s for s in shown)],
        }

    def all(self) -> list[dict]:
        with self.lock:
            return sorted((self._public(p) for p in self.people), key=lambda p: p["name"].casefold())

    def add(self, name, color) -> dict | None:
        with self.lock:
            name = plain(name, 40)
            if not name or len(self.people) >= PEOPLE:
                return None
            p = secrets.token_hex(4)
            used = [x["color"] for x in self.people.values()]
            free = min(range(COLORS), key=used.count)
            self.people[p] = {"name": name, "color": self._color(color, free), "created": time.time()}
            self._save()
            return self._public(p)

    @staticmethod
    def _color(v, other: int) -> int:
        return v if isinstance(v, int) and not isinstance(v, bool) and 0 <= v < COLORS else other

    def change(self, p: str, name, color) -> dict | None:
        with self.lock:
            if p not in self.people:
                return None
            now = self.people[p]
            now["name"] = plain(name, 40) or now["name"]
            now["color"] = self._color(color, now["color"])
            self._save()
            return self._public(p)

    def choose(self, device: str, p: str | None, guarded: bool = False) -> bool:
        """Quién usa este dispositivo. Al cambiar de persona, lo que enseñaba se retira.

        El primero que tiene alguien es seguro: no hay nada suyo que descubrir. Salvo `guarded`, quien administra el
        servidor: entonces decir que se es esa persona daría sus permisos.
        """
        with self.lock:
            if p is not None and p not in self.people:
                return False
            if self.who.get(device) != p:
                self.shown.pop(device, None)
                self.who.pop(device, None)
                self.sure.discard(device)
                if p:
                    self.who[device] = p
                    if not self.people[p].get("used"):
                        self.people[p]["used"] = True
                        if not guarded:
                            self.sure.add(device)
                self._save()
            return True

    def asks(self, p: str | None = None) -> list[tuple[str, str]]:
        """Los dispositivos que dicen ser de alguien y están por confirmar, con quién dicen ser."""
        with self.lock:
            return [(d, x) for d, x in self.who.items() if d not in self.sure and p in (None, x)]

    def confirm(self, device: str, yes: bool) -> bool:
        with self.lock:
            if device not in self.who:
                return False
            if not yes:
                return self.choose(device, None)
            self.sure.add(device)
            self._save()
            return True

    def drop(self, p: str, device: str, force: bool = False) -> bool:
        """Solo se quita uno mismo, o a quien ya no tiene ningún dispositivo. Con `force`, el administrador a cualquiera:

        sus dispositivos siguen enlazados y vuelven a preguntar de quién son.
        """
        with self.lock:
            theirs = [d for d, x in self.who.items() if x == p]
            if p not in self.people or (not force and any(d != device for d in theirs)):
                return False
            for d in theirs:
                self.choose(d, None)
            self.people.pop(p)
            self._save()
            return True

    def show(self, device: str, raw: dict) -> None:
        """Todo lo que enseña este dispositivo, de una vez. Lo que no viene deja de verse."""
        with self.lock:
            new = {}
            if isinstance(raw.get("reading"), list):
                new["reading"] = [{k: v for k, v in b.items() if k != "notes"} for b in books_of(raw["reading"], READING)]
            if isinstance(raw.get("books"), list):
                new["books"] = [
                    {k: v for k, v in b.items() if k not in ("progress", "at")} for b in books_of(raw["books"], BOOKS)
                ]
            if new == self.shown.get(device, {}):
                return
            self.shown.pop(device, None)
            if new:
                self.shown[device] = new
            self._save()

    def hush(self, devices: set[str], ids: list[str]) -> None:
        """Retira notas de lo que enseñan los dispositivos de alguien."""
        with self.lock:
            for d in devices:
                books = self.shown.get(d, {}).get("books", [])
                if any(n["id"] in ids for b in books for n in b.get("notes", [])):
                    for b in books:
                        b["notes"] = [n for n in b.get("notes", []) if n["id"] not in ids]
                    self._save()

    def forget(self) -> None:
        """Al dejar de ser una familia, nada de lo enseñado se guarda."""
        with self.lock:
            if self.shown:
                self.shown = {}
                self._save()

    def profile(self, p: str, fresh=lambda _, notes: notes) -> dict | None:
        """Lo que los demás ven de alguien, juntando todos sus dispositivos. `fresh` quita las notas que ya ha cerrado."""
        with self.lock:
            if p not in self.people:
                return None
            theirs = [d for d, x in self.who.items() if x == p and d in self.shown]
            mine = [self.shown[d] for d in theirs]
            out = self._public(p)
            for k in out["shows"]:
                seen: dict[tuple, dict] = {}
                for b in sorted((b for s in mine for b in s.get(k, [])), key=lambda b: b.get("at", 0)):
                    key = (b["title"].casefold(), b.get("author", "").casefold())
                    seen[key] = {**seen.get(key, {}), **b}
                out[k] = sorted(seen.values(), key=lambda b: -b.get("at", 0)) if k == "reading" else list(seen.values())
            apart: dict[str, list[dict]] = {}
            for device in theirs:
                for b in self.shown[device].get("books", []):
                    if notes := fresh(device, b.get("notes", [])):
                        apart.setdefault(b["title"], []).extend(notes)
            out["notes"] = [{"title": t, "notes": sorted(once(n), key=lambda n: n["at"])} for t, n in apart.items()]
            for b in out.get("books", []):
                b.pop("notes", None)
            return out

    def devices(self, p: str) -> set[str]:
        with self.lock:
            return {d for d, x in self.who.items() if x == p}
