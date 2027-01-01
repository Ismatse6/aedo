"""Lo que alguien lleva de un dispositivo a otro: por dónde va en cada libro, sus marcadores y sus notas.

Un libro se reconoce por la huella de su texto, la misma que le da nombre en la biblioteca del servidor, así que aquí no
hace falta saber ni su título. Cada dispositivo lo activa por su cuenta y manda solo lo que ha cambiado. De la posición
vale la última; los marcadores y las notas se juntan uno a uno, y de lo borrado queda constancia para que no lo devuelva
un dispositivo que todavía lo tenga.

Quién comparte con quién: en una familia, los dispositivos confirmados de una misma persona; fuera de ella, un grupo en
el que cada dispositivo nuevo lo acepta otro que ya estaba. Cuando se va el último, se borra todo.
"""

from __future__ import annotations

import contextlib
import json
import os
import re
import secrets
import shutil
import threading
import time
from pathlib import Path

from .shelf import NAME, Full, free, notes_of, number, place_of
from .text import tr

ID = re.compile(r"[\w.:-]{1,40}", re.ASCII)
MARKS = 2000  # de cada libro
GONE = 5000
SIZE = 200_000_000  # de cada grupo
BATCH = 200  # libros en cada respuesta
WEIGHT = 2_000_000


def moment(v, now: float) -> int:
    """Un reloj adelantado ganaría a los demás para siempre: nada es posterior a ahora."""
    return int(max(0, min(v, now))) if number(v) else 0


def stop_of(raw, now: float) -> dict | None:
    """Por dónde va."""
    place = place_of(raw, ("chapter", "block", "from"), ("part",))
    if not place or not number(raw.get("at")):
        return None
    place |= {"at": moment(raw["at"], now), "progress": min(1, max(0, raw["progress"])) if number(raw.get("progress")) else 0}
    if number(raw.get("done")):
        place["done"] = moment(raw["done"], now)
    if number(raw.get("page")) and raw["page"] >= 1:
        place["page"] = int(raw["page"])
    # De antes de que la app apuntara cuándo se movió: solo se sabe cuándo se abrió.
    if raw.get("old") is True:
        place["old"] = True
    return place


def rank(stop: dict | None) -> tuple:
    """La que gana es la última. Entre dos antiguas, la que va más adelante."""
    if not stop:
        return (-1,)
    return (0, stop["progress"], stop["at"]) if stop.get("old") else (1, stop["at"])


def marks_of(raw, now: float) -> dict[str, dict]:
    out = {}
    for m in raw[:MARKS] if isinstance(raw, list) else []:
        place = place_of(m, ("chapter", "block", "from"), ("part",))
        if place and isinstance(m.get("id"), str) and ID.fullmatch(m["id"]) and number(m.get("at")):
            out[m["id"]] = {"id": m["id"], **place, "at": moment(m["at"], now)}
    return out


def mine_of(raw, now: float) -> dict[str, dict]:
    """Las notas, también las que solo lee uno. `open`, si las deja leer a los demás."""
    shown = {n["id"] for n in raw if isinstance(n, dict) and n.get("open") is True} if isinstance(raw, list) else set()
    out = {}
    for n in notes_of(raw):
        if not ID.fullmatch(n["id"]):
            continue
        n |= {"at": moment(n["at"], now), "edited": moment(n.get("edited", n["at"]), now)}
        out[n["id"]] = {**n, "open": True} if n["id"] in shown else n
    return out


def gone_of(raw, now: float) -> dict[str, int]:
    all_ = raw.items() if isinstance(raw, dict) else []
    good = {k: moment(v, now) for k, v in all_ if ID.fullmatch(k) and number(v)}
    return dict(sorted(good.items(), key=lambda x: -x[1])[:GONE])


def blend(book: dict, new: dict, now: float) -> tuple[dict, list[str]]:
    """Junta lo que llega con lo que había. También dice qué notas ya no puede leer nadie más."""
    stop, old = stop_of(new.get("stop"), now), book.get("stop")
    gone = {**book.get("gone", {})}
    for k, at in gone_of(new.get("gone"), now).items():
        gone[k] = max(at, gone.get(k, 0))
    marks = {**marks_of(new.get("marks"), now), **book.get("marks", {})}
    notes = {**book.get("notes", {})}
    for k, n in mine_of(new.get("notes"), now).items():
        if k not in notes or n["edited"] > notes[k]["edited"]:
            notes[k] = n
    marks = {k: m for k, m in marks.items() if gone.get(k, -1) < m["at"]}
    notes = {k: n for k, n in notes.items() if gone.get(k, -1) < n["edited"]}
    out = {
        "stop": {**stop, "by": new["by"]} if rank(stop) > rank(old) else old,
        "marks": dict(list(marks.items())[:MARKS]),
        "notes": notes,
        "gone": dict(sorted(gone.items(), key=lambda x: -x[1])[:GONE]),
    }
    shut = [k for k, n in book.get("notes", {}).items() if n.get("open") and not notes.get(k, {}).get("open")]
    return {k: v for k, v in out.items() if v}, shut


class Sync:
    def __init__(self, root: Path):
        self.root = root / "sync"
        self.path = self.root / "groups.json"
        self.lock = threading.RLock()
        self.groups: dict[str, dict] = {}
        self.books: dict[str, dict[str, dict]] = {}  # de cada grupo, los suyos
        with contextlib.suppress(OSError, ValueError):
            self.groups = json.loads(self.path.read_text("utf-8"))

    def _write(self, path: Path, what: dict) -> int:
        path.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
        text = json.dumps(what, ensure_ascii=False)
        tmp = path.with_suffix(".tmp")
        fd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
        with os.fdopen(fd, "w", encoding="utf-8") as f:
            f.write(text)
        os.replace(tmp, path)
        return len(text)

    def _save(self) -> None:
        self._write(self.path, self.groups)

    def _of(self, group: str) -> dict[str, dict]:
        if group not in self.books:
            found = {}
            for p in (self.root / group).glob("*.json"):
                with contextlib.suppress(OSError, ValueError, KeyError):
                    b = json.loads(p.read_text("utf-8"))
                    found[p.stem] = {**b, "rev": int(b["rev"]), "size": p.stat().st_size}
            self.books[group] = found
        return self.books[group]

    # Quién comparte con quién

    def _group(self, device: str) -> str | None:
        return next((g for g, x in self.groups.items() if device in x["devices"]), None)

    def _leave(self, device: str) -> None:
        for g, x in list(self.groups.items()):
            x["devices"] = [d for d in x["devices"] if d != device]
            x["asks"] = [d for d in x["asks"] if d != device]
            if not x["devices"]:
                del self.groups[g]
                self.books.pop(g, None)
                shutil.rmtree(self.root / g, ignore_errors=True)

    def tidy(self, linked: set[str], use: str, who: dict[str, str]) -> None:
        """Se va el dispositivo que ya no está enlazado o que ahora usa otra persona. `who`: de quién es cada uno."""
        with self.lock:
            if not self.groups:
                return
            gone = set()
            for x in self.groups.values():
                right = use == ("family" if x["person"] else "personal")
                for d in (*x["devices"], *x["asks"]):
                    if not right or d not in linked or (x["person"] and who.get(d) != x["person"]):
                        gone.add(d)
            for d in gone:
                self._leave(d)
            if gone:
                self._save()

    def state(self, device: str, sure: bool | None) -> str:
        """`sure`: en una familia, si ya se sabe que es de quien dice. Fuera de ella, None."""
        with self.lock:
            if self._group(device):
                return "waiting" if sure is False else "on"
            return "waiting" if any(device in x["asks"] for x in self.groups.values()) else "off"

    def on(self, device: str, person: str | None, join: str | None = None) -> bool:
        with self.lock:
            if person:
                mine = next((g for g, x in self.groups.items() if x["person"] == person), None)
            else:
                mine = join
                if join is not None and (join not in self.groups or self.groups[join]["person"]):
                    return False
            if self._group(device) and mine in (None, self._group(device)):
                return True
            self._leave(device)
            if mine is None:
                mine = secrets.token_hex(8)
                self.groups[mine] = {"person": person, "devices": [], "asks": []}
            self.groups[mine]["devices" if person or join is None else "asks"].append(device)
            self._save()
            return True

    def off(self, device: str) -> None:
        with self.lock:
            self._leave(device)
            self._save()

    def confirm(self, me: str, device: str, yes: bool) -> bool:
        """Lo acepta cualquiera de los que ya estaban."""
        with self.lock:
            mine = self.groups.get(self._group(me) or "")
            if not mine or device not in mine["asks"]:
                return False
            mine["asks"].remove(device)
            if yes:
                mine["devices"].append(device)
            self._save()
            return True

    def kin(self, device: str) -> str:
        """Lo mismo para todos los dispositivos que comparten."""
        with self.lock:
            return self._group(device) or device

    def peers(self, device: str) -> dict:
        """El grupo de un dispositivo, quién espera para entrar y los demás grupos, a los que podría pedirlo."""
        with self.lock:
            g = self._group(device)
            mine = self.groups.get(g or "", {"devices": [], "asks": []})
            others = {x: y["devices"] for x, y in self.groups.items() if x != g and not y["person"]}
            return {"group": g, "devices": list(mine["devices"]), "asks": list(mine["asks"]), "others": others}

    def rev(self, device: str) -> int:
        """Cambia con lo que traen los demás, y no con lo que trae uno mismo."""
        with self.lock:
            g = self._group(device)
            return max((b["rev"] for b in self._of(g).values() if b.get("from") != device), default=0) if g else 0

    # Los libros

    def swap(self, device: str, books, want, since) -> dict:
        """Deja lo que trae un dispositivo y se lleva lo que han cambiado los demás desde `since`.

        `want` son los libros de los que no sabe nada todavía, porque acaba de añadirlos.
        """
        now = time.time() * 1000
        with self.lock:
            g = self._group(device)
            if not g:
                return {}
            all_ = self._of(g)
            since = since if number(since) else 0
            top = max((b["rev"] for b in all_.values()), default=0)
            news, shut, total = {k for k, b in all_.items() if b["rev"] > since}, {}, sum(b["size"] for b in all_.values())
            for name, raw in books.items() if isinstance(books, dict) else []:
                if not NAME.fullmatch(name) or not isinstance(raw, dict):
                    continue
                old = all_.get(name, {})
                was = {k: old[k] for k in ("stop", "marks", "notes", "gone") if k in old}
                new, closed = blend(was, {**raw, "by": device}, now)
                if new == was:
                    continue
                if total > SIZE or not free(self.root.parent):
                    raise Full(tr("No queda sitio en el servidor.", "There is no room left on the server."))
                top += 1
                new |= {"rev": top, "from": device}
                size = self._write(self.root / g / f"{name}.json", new)
                total += size - old.get("size", 0)
                all_[name] = {**new, "size": size}
                if closed:
                    shut[name] = closed
            asked = {k for k in want if isinstance(k, str) and k in all_} if isinstance(want, list) else set()
            out, weight, last = {}, 0, since
            for k in sorted(asked | news, key=lambda k: (k not in asked, all_[k]["rev"])):
                b = all_[k]
                if k not in asked:
                    if out and (len(out) >= BATCH or weight > WEIGHT):
                        break
                    last = b["rev"]
                out[k] = {x: b[x] for x in ("stop", "gone") if x in b} | {
                    x: list(b[x].values()) for x in ("marks", "notes") if x in b
                }
                weight += b["size"]
            more = any(k not in out for k in news)
            return {"books": out, "rev": last if more else top, "more": more, "shut": shut}

    def fresh(self, device: str, name: str, notes: list) -> list:
        """Las notas abiertas que este dispositivo trae de un libro, sin las que otro de los suyos ha cerrado o borrado después."""
        with self.lock:
            b = self._of(g).get(name, {}) if (g := self._group(device)) else {}
            shut = {k: n["edited"] for k, n in b.get("notes", {}).items() if not n.get("open")} | b.get("gone", {})
        out = []
        for n in notes:
            at = n.get("edited", n.get("at")) if isinstance(n, dict) else None
            if not (number(at) and isinstance(n.get("id"), str) and at <= shut.get(n["id"], -1)):
                out.append(n)
        return out
