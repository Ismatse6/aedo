"""Averigua quiénes hablan en una novela y de quién es cada intervención.

Son tres pasadas: quién aparece en cada trozo del libro, quién es quién una vez leído todo, y quién dice cada cosa. La
primera y la última las hace el modelo por partes; la aplicación ya ha separado lo que se dice de lo que se cuenta.
"""

from __future__ import annotations

import json
import math
import re
import unicodedata
from collections import Counter

from .engines import EngineError
from .mind import Mind
from .text import tr

WINDOW = 11_000  # caracteres que se leen de una vez para saber quién aparece
SCENE = 4200  # los que se leen para decir quién habla
TURNS = 36  # intervenciones de una vez
BEFORE = 1400  # lo que se recuerda de lo anterior, con quién hablaba
MOST = 60  # personajes que se tienen en cuenta
READING, LISTING = 6, 8  # lo que cuesta leer una ventana y hacer la lista, en escenas. La app hace la misma cuenta: `partsOf`
SURE = 0.93  # por debajo, se dice que no está claro

NARRATOR, MAN, WOMAN = -1, -2, -3
NAMELESS = "?"  # alguien cuenta la historia en primera persona y ahí no se dice quién es
OTHERS = {"Narrador": NARRATOR, "Otro hombre": MAN, "Otra mujer": WOMAN}
AGES = ["niño", "joven", "adulto", "mayor"]

Pieces = list[tuple[int | None, str]]


class Casting:
    kind = "cast"

    def __init__(
        self,
        blocks: list[tuple[int, int, Pieces]],
        title: str = "",
        author: str = "",
        at: tuple[int, int] = (0, 0),
        people: list[dict] | None = None,
        narrator: int | None = None,
        known: dict[tuple[int, int], list[int]] | None = None,
    ):
        self.blocks, self.title, self.author, self.at = blocks, title, author, at
        self.people = people
        self.narrator = narrator
        self.found: list[dict] = []
        self.views: Counter[str] = Counter()  # en qué persona cuenta cada trozo, y quién
        self.windows = self._windows()
        self.scenes = self._scenes()
        # Párrafo -> quién dice cada intervención, empezando por lo que la app ya sabía.
        known = known or {}
        self.out = {i: [(p, 1.0) for p in known[b[:2]]] for i, b in enumerate(blocks) if b[:2] in known}
        self.left = {n for n, s in enumerate(self.scenes) if any(i not in self.out and self._talks(i) for i in s)}
        self.read = 0
        # Lo que la app ya sabía cuenta como hecho.
        self.total = READING * len(self.windows) + LISTING + len(self.scenes)
        self.done = self.total - len(self.left) if people is not None else 0

    def finite(self) -> bool:
        return True

    def over(self) -> bool:
        return self.people is not None and not self.left

    def urgent(self) -> bool:
        return False

    def move(self, at: tuple[int, int], whole: bool) -> None:
        self.at = at

    def step(self, mind: Mind) -> list | None:
        spec = mind.reader()
        if not spec:
            raise EngineError(
                tr("Hace falta Hermes para reconocer a los personajes.", "Hermes is needed to recognise the characters.")
            )
        if self.people is None:
            if self.read < len(self.windows):
                self._look(mind, spec, self.windows[self.read])
                self.read += 1
                self.done += READING
                return []
            self.people, self.narrator = self._settle(mind, spec)
            self.done += LISTING
            return [["people", self.people, self.narrator]]
        n = min(self.left, key=self._near, default=None)
        if n is None:
            return None
        out = self._share(mind, spec, self.scenes[n])
        self.left.discard(n)
        self.done += 1
        return out

    def _near(self, n: int) -> tuple[bool, int]:
        last = self.scenes[n][-1]
        return self.blocks[last][:2] < self.at, n

    # Los trozos

    def _talks(self, i: int) -> bool:
        return any(turn is not None for turn, _ in self.blocks[i][2])

    def _windows(self) -> list[list[int]]:
        """El libro en trozos seguidos. Los que no tienen diálogo dicen poco de quién habla, y casi todos se saltan."""
        out: list[list[int]] = [[]]
        size = 0
        for i, (_, _, pieces) in enumerate(self.blocks):
            n = sum(len(t) for _, t in pieces)
            if size + n > WINDOW and out[-1]:
                out.append([])
                size = 0
            out[-1].append(i)
            size += n
        talks = [any(self._talks(i) for i in w) for w in out]
        return [w for n, (w, t) in enumerate(zip(out, talks, strict=True)) if w and (t or n < 2)]

    def _scenes(self) -> list[list[int]]:
        """Grupos de párrafos seguidos con diálogo. No se cortan en mitad de una conversación si se puede evitar."""
        out: list[list[int]] = []
        size = turns = quiet = 0
        for i, (chapter, _, pieces) in enumerate(self.blocks):
            n = len({t for t, _ in pieces if t is not None})
            length = sum(len(t) for _, t in pieces)
            fresh = not out or self.blocks[out[-1][-1]][0] != chapter
            full = turns + n > TURNS or size + length > SCENE * 1.5 or (size > SCENE and quiet >= 1 and n)
            if n and (fresh or full or quiet > 1500):
                out.append([])
                size = turns = 0
                # Lo que se cuenta justo antes dice quién está en la escena.
                k, room = i, 700
                while k > 0 and self.blocks[k - 1][0] == chapter and room > 0:
                    if self._talks(k - 1):
                        break
                    k -= 1
                    room -= sum(len(t) for _, t in self.blocks[k][2])
                out[-1] += range(k, i)
            if not out or self.blocks[out[-1][-1] if out[-1] else i][0] != chapter:
                continue
            quiet = 0 if n else quiet + length
            if n or quiet < 1500:
                out[-1].append(i)
                size += length
                turns += n
        return [s for s in out if any(self._talks(i) for i in s)]

    # Quién aparece

    def _name(self) -> str:
        return f"«{self.title}»" + (f", de {self.author}" if self.author else "") if self.title else "una novela"

    def _look(self, mind: Mind, spec, window: list[int]) -> None:
        text = "\n".join("".join(t for _, t in self.blocks[i][2]) for i in window)
        ask = (
            f"Este es un fragmento de {self._name()}. Haz la lista de los personajes que hablan en él, y de los demás que "
            "están presentes. No incluyas a los que solo se nombran de pasada.\n"
            "- nombre: el más completo con que se le llama en el fragmento. Si no se dice, cómo se le describe («la portera»).\n"
            "- otros: las demás formas de llamarle en el fragmento: apodos, cargos, tratamientos, diminutivos.\n"
            "- genero: hombre o mujer.\n- edad: niño, joven (hasta unos treinta años), adulto o mayor (desde unos sesenta).\n"
            "- rasgos: cómo es y qué relación tiene con los demás, en menos de quince palabras.\n"
            "Di también si quien cuenta la historia lo hace en primera persona, y en ese caso su nombre si se sabe. Lo que "
            "dicen los personajes en los diálogos no cuenta para eso.\n\n"
            f"<fragmento>\n{text}\n</fragmento>"
        )
        person = {
            "type": "object",
            "properties": {
                "nombre": {"type": "string"},
                "otros": {"type": "array", "items": {"type": "string"}, "maxItems": 6},
                "genero": {"enum": ["hombre", "mujer"]},
                "edad": {"enum": AGES},
                "rasgos": {"type": "string"},
            },
            "required": ["nombre", "otros", "genero", "edad", "rasgos"],
        }
        schema = {
            "type": "object",
            "properties": {
                "personajes": {"type": "array", "items": person, "maxItems": 25},
                "primera_persona": {"type": "boolean"},
                "narrador": {"type": "string"},
            },
            "required": ["personajes", "primera_persona", "narrador"],
        }
        got = answer(mind.chat(spec, ask, schema=schema, most=2600)[0])
        self.views[(str(got.get("narrador") or "").strip() or NAMELESS) if got.get("primera_persona") else ""] += 1
        for p in got.get("personajes") or []:
            name = str(p.get("nombre") or "").strip()
            if name:
                others = [t for o in p.get("otros") or [] if (t := str(o).strip(" .,;:[]()\"'"))]
                self.found.append({**p, "nombre": name, "otros": others})

    # Quién es quién

    def _joined(self) -> list[dict]:
        """Los de todos los trozos, juntando los que se llaman igual."""
        out: list[dict] = []
        by: dict[str, dict] = {}
        for p in self.found:
            key = plain(p["nombre"])
            old = by.get(key)
            if not old:
                old = by[key] = {"names": Counter(), "gender": Counter(), "age": Counter(), "traits": [], "seen": 0}
                out.append(old)
            old["seen"] += 1
            old["names"].update([p["nombre"], *p["otros"]])
            old["gender"][p.get("genero")] += 1
            old["age"][p.get("edad")] += 1
            if p.get("rasgos"):
                old["traits"].append(str(p["rasgos"]))
        return sorted(out, key=lambda x: -x["seen"])[: MOST * 2]

    def _settle(self, mind: Mind, spec) -> tuple[list[dict], int | None]:
        found = self._joined()
        if not found:
            return [], None
        rows = []
        for i, p in enumerate(found):
            names = [n for n, _ in p["names"].most_common(7)]
            traits = " / ".join(dict.fromkeys(p["traits"][:2] + p["traits"][-1:]))[:220]
            rows.append(f"{i + 1}. {names[0]}" + (f" (también: {', '.join(names[1:])})" if names[1:] else "") + f": {traits}")
        ask = (
            f"Al leer {self._name()} por partes se han ido apuntando estos personajes, y algunos están repetidos con otro "
            "nombre. Junta los que sean la misma persona y deja una sola ficha de cada una, empezando por los más importantes.\n"
            "- numeros: los de la lista que son esa persona.\n"
            "- nombre: el más conocido, sin tratamientos si no hacen falta.\n"
            "- perfil: quién es y cómo habla, en una frase corta.\n"
            "No juntes a familiares con el mismo apellido ni a dos personas porque compartan un cargo. Quita lo que no sea "
            "una persona concreta, como «la gente» o «los criados».\n\n" + "\n".join(rows)
        )
        schema = {
            "type": "object",
            "properties": {
                "personajes": {
                    "type": "array",
                    "maxItems": MOST,
                    "items": {
                        "type": "object",
                        "properties": {
                            "numeros": {"type": "array", "items": {"type": "integer"}, "minItems": 1, "maxItems": 12},
                            "nombre": {"type": "string"},
                            "genero": {"enum": ["hombre", "mujer"]},
                            "edad": {"enum": AGES},
                            "perfil": {"type": "string"},
                        },
                        "required": ["numeros", "nombre", "genero", "edad", "perfil"],
                    },
                }
            },
            "required": ["personajes"],
        }
        got = answer(mind.chat(spec, ask, schema=schema, most=4000)[0]).get("personajes") or []
        people: list[dict] = []
        seen: list[int] = []
        used: set[int] = set()
        for p in got:
            rows_ = [n - 1 for n in p.get("numeros") or [] if 0 < n <= len(found) and n - 1 not in used]
            name = str(p.get("nombre") or "").strip()[:60]
            if not rows_ or not name:
                continue
            used.update(rows_)
            names = sum((found[i]["names"] for i in rows_), Counter())
            # Una respuesta cortada puede dejar una ficha a medias: lo que falte lo dice lo leído.
            gender = p.get("genero") or found[rows_[0]]["gender"].most_common(1)[0][0]
            age = p.get("edad") or found[rows_[0]]["age"].most_common(1)[0][0]
            people.append(self._person(len(people), name, names, gender, age, str(p.get("perfil") or "")))
            seen.append(sum(found[i]["seen"] for i in rows_))
        # Lo que el modelo se haya dejado y salga en más de un sitio.
        for i, p in enumerate(found):
            if i not in used and p["seen"] > 1 and len(people) < MOST:
                name = p["names"].most_common(1)[0][0]
                gender, age = p["gender"].most_common(1)[0][0], p["age"].most_common(1)[0][0]
                people.append(
                    self._person(len(people), name[:60], p["names"], gender, age, p["traits"][0] if p["traits"] else "")
                )
                seen.append(p["seen"])
        self._twins(people, seen)
        # Los que más salen, primero: la app les reparte antes las voces.
        people = [people[i] | {"id": n} for n, i in enumerate(sorted(range(len(people)), key=lambda i: -seen[i]))]
        return people, self._teller(people)

    @staticmethod
    def _twins(people: list[dict], seen: list[int]) -> None:
        """Quien se llama justo como otra ficha dice que también le llaman, y solo una, es el mismo. Y Juanito Pérez, Juan Pérez."""
        for i in reversed(range(len(people))):
            p = people[i]
            also = [
                k
                for k, q in enumerate(people)
                if k != i and (short(p["name"]) == short(q["name"]) or any(plain(p["name"]) == plain(o) for o in q["others"]))
            ]
            if len(also) != 1 or people[also[0]]["gender"] != p["gender"]:
                continue
            q = people[also[0]]
            q["others"] = [*q["others"], *(o for o in (p["name"], *p["others"]) if o not in (q["name"], *q["others"]))][:8]
            seen[also[0]] += seen[i]
            del people[i], seen[i]

    @staticmethod
    def _person(i: int, name: str, names: Counter, gender, age, about: str) -> dict:
        return {
            "id": i,
            "name": name,
            "others": [n[:60] for n, _ in names.most_common(9) if plain(n) != plain(name)][:8],
            "gender": "f" if gender == "mujer" else "m",
            "age": AGES.index(age) if age in AGES else 2,
            "about": about.strip()[:200],
        }

    def _teller(self, people: list[dict]) -> int | None:
        """Quién cuenta la historia, si es alguien de ella."""
        first = Counter({k: n for k, n in self.views.items() if k})
        if sum(first.values()) * 2 <= sum(self.views.values()):
            return None
        for name, _ in first.most_common():
            for p in people if name != NAMELESS else ():
                if any(plain(name) == plain(x) for x in (p["name"], *p["others"])):
                    return p["id"]
        return None

    # Quién habla

    def _share(self, mind: Mind, spec, scene: list[int]) -> list:
        who = self._present(scene)
        names = self._names(who)
        asked: list[tuple[int, int]] = []
        text = []
        for i in scene:
            line, seen = "", set()
            for turn, t in self.blocks[i][2]:
                if turn is not None and turn not in seen:
                    seen.add(turn)
                    asked.append((i, turn))
                    line += f"[{len(asked)}]"
                line += t
            text.append(line)
        teller = f" La cuenta {self.people[self.narrator]['name']}, en primera persona." if self.narrator is not None else ""
        cards = "\n".join(
            f"- {names[p['id']]}"
            + (f" ({', '.join(p['others'][:5])})" if p["others"] else "")
            + f": {'mujer' if p['gender'] == 'f' else 'hombre'}, {p['about']}"
            for p in who
        )
        before = self._before(scene, names)
        ask = (
            f"Este es un fragmento de {self._name()}.{teller} Cada intervención lleva delante un número entre corchetes. Di "
            "quién pronuncia cada una.\n"
            "Fíjate en los verbos de habla («dijo», «contestó»), en a quién se dirige cada uno por su nombre o su cargo (quien "
            "nombra a otro no es ese otro), en el contenido y en que, sin acotación, los turnos se alternan.\n"
            "«Otro hombre» y «Otra mujer» son los que no están en la lista. «Narrador», para lo que no dice nadie: citas, "
            "títulos y palabras entre comillas.\n\n"
            f"Personajes:\n{cards}\n\n"
            + (f"Lo anterior, con quién decía cada cosa:\n{before}\n\n" if before else "")
            + f"Fragmento:\n{chr(10).join(text)}\n\nPara cada número del 1 al {len(asked)}, escribe quién habla."
        )
        options = [*names.values(), *OTHERS]
        keys = [str(n + 1) for n in range(len(asked))]
        schema = {
            "type": "object",
            "properties": {k: {"enum": options} for k in keys},
            "required": keys,
            "additionalProperties": False,
        }
        for room in (22, 60):
            said, tokens = mind.chat(spec, ask, schema=schema, most=100 + room * len(asked), probs=True)
            got, sure = answer(said), certainty(tokens)
            if all(k in got for k in keys):
                break
        else:
            # Sin contestar no es lo mismo que dudoso: así no se da por leído.
            raise EngineError(tr("El modelo de lenguaje no ha sabido contestar.", "The language model could not answer."))
        ids = {n: i for i, n in names.items()} | OTHERS
        out: dict[int, list] = {}
        for k, (i, turn) in zip(keys, asked, strict=True):
            row = out.setdefault(i, [])
            row += [(NARRATOR, 0.0)] * (turn - len(row))
            row.append((ids.get(got.get(k), NARRATOR), sure.get(k, 0.0)))
        self.out |= out
        return [["who", *self.blocks[i][:2], [[p, int(s >= SURE)] for p, s in row]] for i, row in out.items()]

    def _names(self, who: list[dict]) -> dict[int, str]:
        """Como se les llama en la pregunta, sin que haya dos iguales."""
        out: dict[int, str] = {}
        for p in who:
            name = p["name"].replace('"', "")
            taken = {*out.values(), *OTHERS}
            out[p["id"]] = name if name not in taken else next(n for k in range(2, 99) if (n := f"{name} {k}") not in taken)
        return out

    def _present(self, scene: list[int]) -> list[dict]:
        """Los que pueden estar hablando: los que se nombran aquí o un poco antes, los que venían hablando y los principales."""
        first = scene[0]
        near = " ".join("".join(t for _, t in self.blocks[i][2]) for i in range(max(0, first - 12), scene[-1] + 1))
        words = f" {plain(near)} "
        spoke = {p for i in range(max(0, first - 30), first) for p, _ in self.out.get(i, []) if p >= 0}
        here = []
        for p in self.people:
            named = any(f" {plain(n)} " in words for n in (p["name"], *p["others"], p["name"].split()[0]) if len(plain(n)) > 2)
            if named or p["id"] in spoke or p["id"] < 6 or p["id"] == self.narrator:
                here.append((not named and p["id"] not in spoke, p["id"], p))
        return [p for *_, p in sorted(here, key=lambda x: x[:2])[:24]]

    def _before(self, scene: list[int], names: dict[int, str]) -> str:
        """El final de lo anterior, que dice de quién es el turno."""
        labels = {**{p["id"]: p["name"] for p in self.people}, **names, NARRATOR: "", MAN: "Un hombre", WOMAN: "Una mujer"}
        out, size, i = [], 0, scene[0] - 1
        while i >= 0 and size < BEFORE and self.blocks[i][0] == self.blocks[scene[0]][0]:
            row, line, seen = self.out.get(i), "", set()
            for turn, t in self.blocks[i][2]:
                if turn is not None and row and turn not in seen and turn < len(row) and labels.get(row[turn][0]):
                    seen.add(turn)
                    line += f"[{labels[row[turn][0]]}]"
                line += t
            out.append(line)
            size += len(line)
            i -= 1
        return "\n".join(reversed(out)) if size > 40 else ""


def short(name: str) -> tuple[str, ...]:
    """El nombre sin diminutivo, si lleva apellido: sin él puede ser el hijo de quien se llama igual."""
    first, *rest = plain(name).split() or [""]
    return (re.sub(r"(c?it|ill)?[oa]$", "", first) if rest else first, *rest)


def people_of(raw) -> list[dict] | None:
    """Los personajes que la app ya tenía, para seguir por donde iba si el servidor se ha reiniciado."""
    if not isinstance(raw, list) or not raw or len(raw) > MOST * 3:
        return None
    out = []
    for i, p in enumerate(raw):
        if not isinstance(p, dict) or not isinstance(p.get("name"), str) or not p["name"].strip():
            return None
        others = [str(o)[:60] for o in p["others"][:8]] if isinstance(p.get("others"), list) else []
        age = p.get("age")
        out.append(
            {
                "id": i,
                "name": p["name"].strip()[:60],
                "others": others,
                "gender": "f" if p.get("gender") == "f" else "m",
                "age": age if age in (0, 1, 2, 3) else 2,
                "about": str(p.get("about") or "")[:200],
            }
        )
    return out


def answer(text: str) -> dict:
    """Lo que ha contestado, aunque se haya quedado sin sitio a medias."""
    try:
        return json.loads(text)
    except ValueError:
        pass
    # Hasta el último elemento completo.
    for m in reversed(list(re.finditer(r"[}\"]\s*,", text))):
        for end in ("}", "]}", "}]}"):
            try:
                return json.loads(text[: m.start() + 1] + end)
            except ValueError:
                continue
    raise EngineError(tr("El modelo de lenguaje no ha sabido contestar.", "The language model could not answer."))


def certainty(tokens: list[tuple[str, float]]) -> dict[str, float]:
    """Lo seguro que estaba de cada nombre: el peor de sus trozos, que es donde podía haber elegido otro."""
    out: dict[str, float] = {}
    text = ""
    for token, logprob in tokens:
        m = re.search(r'"(\d+)"\s*:\s*"([^"]*)$', text)
        if m:
            out[m[1]] = min(out.get(m[1], 1.0), math.exp(min(0.0, logprob)))
        text = (text + token)[-200:]
    return out


def plain(s: str) -> str:
    """Sin acentos, mayúsculas ni signos, para comparar nombres."""
    s = "".join(c for c in unicodedata.normalize("NFD", s.lower()) if unicodedata.category(c) != "Mn")
    return re.sub(r"[^a-z0-9]+", " ", s).strip()
