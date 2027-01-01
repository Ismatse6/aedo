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

from .shelf import NAME, free, notes_of, number, place_of

ID = re.compile(r"[\w.:-]{1,40}", re.ASCII)
# De cada libro. Lo que pasa de aquí no se recorta: se dice, y ese libro se queda como estaba.
MARKS = 5000
NOTES = 5000
GONE = 20_000
TEXT = 100_000  # de cada nota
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
    for m in raw if isinstance(raw, list) else []:
        place = place_of(m, ("chapter", "block", "from"), ("part",))
        if place and isinstance(m.get("id"), str) and ID.fullmatch(m["id"]) and number(m.get("at")):
            out[m["id"]] = {"id": m["id"], **place, "at": moment(m["at"], now)}
    return out


def mine_of(raw, now: float) -> dict[str, dict]:
    """Las notas, también las que solo lee uno. `open`, si las deja leer a los demás."""
    out = {}
    for x in raw if isinstance(raw, list) else []:
        for n in notes_of([x], TEXT):
            if ID.fullmatch(n["id"]):
                out[n["id"]] = {**n, "at": moment(n["at"], now), "edited": moment(n.get("edited", n["at"]), now)}
                if x.get("open") is True:
                    out[n["id"]]["open"] = True
    return out


def gone_of(raw, now: float) -> dict[str, int]:
    all_ = raw.items() if isinstance(raw, dict) else []
    return {k: moment(v, now) for k, v in all_ if ID.fullmatch(k) and number(v)}


def whole(raw: dict) -> bool:
    """Si cabe entero. De lo contrario se perdería una parte sin que nadie lo supiera."""
    sizes = ((raw.get("marks"), MARKS), (raw.get("notes"), NOTES), (raw.get("gone"), GONE))
    if any(isinstance(x, (list, dict)) and len(x) > most for x, most in sizes):
        return False
    notes = [n for n in raw["notes"] if isinstance(n, dict)] if isinstance(raw.get("notes"), list) else []
    return not any(isinstance(n.get(k), str) and len(n[k]) > TEXT for n in notes for k in ("text", "quote"))


def blend(book: dict, new: dict, now: float) -> dict | None:
    """Junta lo que llega con lo que había. None si no cabe."""
    stop, old = stop_of(new.get("stop"), now), book.get("stop")
    gone = {**book.get("gone", {})}
    for k, at in gone_of(new.get("gone"), now).items():
        gone[k] = max(at, gone.get(k, 0))
    marks = {**marks_of(new.get("marks"), now), **book.get("marks", {})}
    notes = {**book.get("notes", {})}
    for k, n in mine_of(new.get("notes"), now).items():
        if k not in notes or n["edited"] > notes[k]["edited"]:
            notes[k] = n
    out = {
        "stop": {**stop, "by": new["by"]} if rank(stop) > rank(old) else old,
        "marks": {k: m for k, m in marks.items() if gone.get(k, -1) < m["at"]},
        "notes": {k: n for k, n in notes.items() if gone.get(k, -1) < n["edited"]},
        "gone": gone,
    }
    for k, most in (("marks", MARKS), ("notes", NOTES), ("gone", GONE)):
        # Quitar siempre se puede.
        if len(out[k]) > most and len(out[k]) > len(book.get(k, {})):
            return None
    return {k: v for k, v in out.items() if v}


def shut_of(book: dict) -> dict[str, int]:
    """Las notas que nadie más puede leer, y desde cuándo: las que se han cerrado y las que se han borrado."""
    return {**{k: n["edited"] for k, n in book.get("notes", {}).items() if not n.get("open")}, **book.get("gone", {})}


class Sync:
    """`lock` guarda quién está con quién y el índice de los libros, y se suelta enseguida: lo esperan todas las
    peticiones. `io` deja que los dispositivos traigan y se lleven libros de uno en uno, que puede tardar.
    """

    def __init__(self, root: Path):
        self.root = root / "sync"
        self.path = self.root / "groups.json"
        self.lock = threading.RLock()
        self.io = threading.Lock()
        # De cada grupo: los dispositivos de alguien, los que esperan a que los acepte y los que se fueron pero siguen
        # enlazados, que pueden haber dejado a la vista notas que aquí se cierran después.
        self.groups: dict[str, dict] = {}
        with contextlib.suppress(OSError, ValueError):
            self.groups = json.loads(self.path.read_text("utf-8"))
        self.books = {g: self._look(g) for g in self.groups}
        self.closed: dict[str, dict[str, int]] = {}

    def _look(self, group: str) -> dict[str, dict]:
        """De cada libro basta con saber cuándo cambió, quién lo trajo, lo que ocupa y qué notas están cerradas."""
        found = {}
        for p in (self.root / group).glob("*.json"):
            with contextlib.suppress(OSError, ValueError, KeyError):
                b = json.loads(p.read_text("utf-8"))
                found[p.stem] = {"rev": int(b["rev"]), "from": b.get("from"), "size": p.stat().st_size, "shut": shut_of(b)}
        return found

    def _write(self, path: Path, text: str) -> None:
        path.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
        tmp = path.with_suffix(".tmp")
        fd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
        with os.fdopen(fd, "w", encoding="utf-8") as f:
            f.write(text)
        os.replace(tmp, path)

    def _save(self) -> None:
        self._write(self.path, json.dumps(self.groups))

    def _read(self, group: str, name: str) -> dict:
        try:
            return json.loads((self.root / group / f"{name}.json").read_text("utf-8"))
        except (OSError, ValueError):
            return {}

    # Quién comparte con quién

    def _group(self, device: str) -> str | None:
        return next((g for g, x in self.groups.items() if device in x["devices"]), None)

    def _leave(self, device: str) -> None:
        for g, x in list(self.groups.items()):
            if device in x["devices"]:
                x["left"] = [*x["left"], device]
            x["devices"] = [d for d in x["devices"] if d != device]
            x["asks"] = [d for d in x["asks"] if d != device]
            if x["devices"]:
                continue
            had = self.books.pop(g, None)
            self.closed.pop(g, None)
            if x["person"] and x["asks"]:
                if not had:
                    continue
                # Quien espera a que lo confirmen sigue esperando, pero de lo que había no queda nada.
                x["left"] = []
                self.groups[secrets.token_hex(8)] = x
            del self.groups[g]
            shutil.rmtree(self.root / g, ignore_errors=True)

    def tidy(self, linked: set[str], use: str, who: dict[str, str], sure: set[str]) -> None:
        """Se va el dispositivo que ya no está enlazado o que ahora usa otra persona. `who`: de quién es cada uno.

        En una familia solo entra el que es seguro de esa persona (`sure`): los demás esperan, y no cuentan para nada.
        """
        with self.lock:
            if not self.groups:
                return
            before = json.dumps(self.groups)
            for x in list(self.groups.values()):
                person = x["person"]
                right = use == ("family" if person else "personal")
                for d in (*x["devices"], *x["asks"]):
                    if not right or d not in linked or (person and who.get(d) != person):
                        self._leave(d)
                if person:
                    for d in [d for d in x["asks"] if d in sure]:
                        x["asks"].remove(d)
                        x["devices"].append(d)
                    for d in [d for d in x["devices"] if d not in sure]:
                        x["asks"].append(d)
                        x["devices"].remove(d)
                    if not x["devices"]:
                        self._leave("")
            for x in self.groups.values():
                x["left"] = [d for d in x["left"] if d in linked]
            if json.dumps(self.groups) != before:
                self._save()

    def state(self, device: str) -> str:
        with self.lock:
            if self._group(device):
                return "on"
            return "waiting" if any(device in x["asks"] for x in self.groups.values()) else "off"

    def on(self, device: str, person: str | None, join: str | None = None, sure: bool = False) -> bool:
        """`sure`: en una familia, si ya se sabe que es de quien dice."""
        with self.lock:
            if person:
                mine = next((g for g, x in self.groups.items() if x["person"] == person), None)
                waits = not sure
                if mine and device in self.groups[mine]["asks" if waits else "devices"]:
                    return True
            else:
                mine, waits = join, join is not None
                if waits and (join not in self.groups or self.groups[join]["person"]):
                    return False
                if (now := self._group(device)) and mine in (None, now):
                    return True
            self._leave(device)
            if person:
                mine = next((g for g, x in self.groups.items() if x["person"] == person), None)
            if mine not in self.groups:
                if waits and not person:
                    return False
                mine = secrets.token_hex(8)
                self.groups[mine] = {"person": person, "devices": [], "asks": [], "left": []}
            self.groups[mine]["asks" if waits else "devices"].append(device)
            self._save()
            return True

    def off(self, device: str) -> None:
        with self.lock:
            self._leave(device)
            self._save()

    def confirm(self, me: str, device: str, yes: bool) -> bool:
        """Lo acepta cualquiera de los que ya estaban. En una familia se confirma de quién es, no esto."""
        with self.lock:
            mine = self.groups.get(self._group(me) or "")
            if not mine or mine["person"] or device not in mine["asks"]:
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

    def reach(self, group: str) -> set[str]:
        """Los dispositivos que pueden haber enseñado una nota de este grupo."""
        with self.lock:
            x = self.groups.get(group)
            return {*x["devices"], *x["left"]} if x else set()

    def peers(self, device: str) -> dict:
        """El grupo de un dispositivo, quién espera para entrar y los demás grupos, a los que podría pedirlo."""
        with self.lock:
            g = self._group(device)
            mine = self.groups.get(g or "", {"person": None, "devices": [], "asks": []})
            others = {x: list(y["devices"]) for x, y in self.groups.items() if x != g and not y["person"]}
            asks = [] if mine["person"] else list(mine["asks"])
            return {"group": g, "devices": list(mine["devices"]), "asks": asks, "others": others}

    def rev(self, device: str) -> int:
        """Cambia con lo que traen los demás, y no con lo que trae uno mismo."""
        with self.lock:
            books = self.books.get(self._group(device) or "", {})
            return max((b["rev"] for b in books.values() if b["from"] != device), default=0)

    # Los libros

    def swap(self, device: str, group: str, books, want, since) -> dict:
        """Deja lo que trae un dispositivo y se lleva lo que han cambiado los demás desde `since`.

        `want` son los libros de los que no sabe nada todavía, porque acaba de añadirlos. Vacío si ya no es del grupo:
        se mira cada vez, porque entretanto puede haber pasado a otra persona.
        """
        now = time.time() * 1000
        with self.io:
            with self.lock:
                if not group or self._group(device) != group:
                    return {}
                all_ = self.books.setdefault(group, {})
            since = since if number(since) else 0
            top = max((b["rev"] for b in all_.values()), default=0)
            news, total = {k for k, b in all_.items() if b["rev"] > since}, sum(b["size"] for b in all_.values())
            over, full, shut = [], False, {}
            for name, raw in books.items() if isinstance(books, dict) else []:
                if not NAME.fullmatch(name) or not isinstance(raw, dict):
                    continue
                old = self._read(group, name) if name in all_ else {}
                was = {k: old[k] for k in ("stop", "marks", "notes", "gone") if k in old}
                new = blend(was, {**raw, "by": device}, now) if whole(raw) else None
                if new is None:
                    over.append(name)
                    continue
                if new == was:
                    continue
                text = json.dumps({**new, "rev": top + 1, "from": device})
                more = len(text) - all_.get(name, {}).get("size", 0)
                if more > 0 and (total + more > SIZE or not free(self.root.parent)):
                    full = True
                    continue
                with self.lock:
                    if self._group(device) != group:
                        return {}
                    self._write(self.root / group / f"{name}.json", text)
                    top, total = top + 1, total + more
                    all_[name] = {"rev": top, "from": device, "size": len(text), "shut": shut_of(new)}
                    self.closed.pop(group, None)
                before = {k for k, n in was.get("notes", {}).items() if n.get("open")}
                if closed := [k for k in before if not new.get("notes", {}).get(k, {}).get("open")]:
                    shut[name] = closed
            asked = {k for k in want if isinstance(k, str) and k in all_} if isinstance(want, list) else set()
            out, weight, last = {}, 0, since
            for k in sorted(asked | news, key=lambda k: (k not in asked, all_[k]["rev"])):
                if out and (len(out) >= BATCH or weight > WEIGHT):
                    break
                b = self._read(group, k)
                if k not in asked:
                    last = all_[k]["rev"]
                out[k] = {x: b[x] for x in ("stop", "gone") if x in b} | {
                    x: list(b[x].values()) for x in ("marks", "notes") if x in b
                }
                weight += all_[k]["size"]
            left = [k for k in asked if k not in out]
            more = any(k not in out for k in news)
            with self.lock:
                if self._group(device) != group:
                    return {}
            rev = last if more else top
            return {"books": out, "rev": rev, "more": more, "left": left, "over": over, "full": full, "shut": shut}

    def fresh(self, device: str, notes: list) -> list:
        """De las notas abiertas de un dispositivo, las que ninguno de los suyos ha cerrado o borrado después.

        Se mira al guardarlas y también cada vez que alguien las va a leer: así no queda ninguna a la vista aunque la
        traiga un dispositivo que no se ha enterado, o aunque algo fallara al retirarla.
        """
        with self.lock:
            shut: dict[str, int] = {}
            for g, x in self.groups.items():
                if device not in x["devices"] and device not in x["left"]:
                    continue
                if g not in self.closed:
                    self.closed[g] = {}
                    for b in self.books.get(g, {}).values():
                        self.closed[g].update(b["shut"])
                shut = {**shut, **self.closed[g]} if shut else self.closed[g]
        if not shut:
            return notes
        out = []
        for n in notes:
            at = n.get("edited", n.get("at")) if isinstance(n, dict) else None
            if not (number(at) and isinstance(n.get("id"), str) and at <= shut.get(n["id"], -1)):
                out.append(n)
        return out
