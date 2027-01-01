"""Averiguar quién habla, con un modelo de mentira que contesta lo que le toca."""

import json
import re

import numpy as np
import pytest
import soundfile as sf
from test_server import collect, linked, server  # noqa: F401
from test_texts import HERMES, IRIS, Talker, able, gather, have, talker  # noqa: F401

from aedo_server import voices
from aedo_server.cast import MAN, Casting, answer, certainty, people_of, plain
from aedo_server.engines import EngineError
from aedo_server.workers.base import sample


def talk(c, n, *turns):
    """Un párrafo de diálogo: cada turno, con «dijo X» detrás si lleva nombre."""
    pieces = []
    for t, (who, words) in enumerate(turns):
        pieces.append([t, f"—{words} "])
        if who:
            pieces.append([None, f"—dijo {who}—. "])
    return [c, n, pieces]


def tell(c, n, words):
    return [c, n, [[None, words]]]


ANA = {
    "nombre": "Ana Ozores",
    "otros": ["la Regenta", "Anita"],
    "genero": "mujer",
    "edad": "joven",
    "rasgos": "casada y soñadora",
}
FERMIN = {"nombre": "Fermín", "otros": ["el Magistral"], "genero": "hombre", "edad": "adulto", "rasgos": "canónigo ambicioso"}


def reads(first=False):
    """Quién aparece, quién es quién, y para cada número, el nombre que hay en «dijo X»."""

    def answer_(text, schema):
        if "primera_persona" in schema["properties"]:
            seen = [p for p in (ANA, FERMIN) if p["nombre"].split()[0] in text]
            return json.dumps({"personajes": seen, "primera_persona": first, "narrador": "Anita" if first else ""})
        if "personajes" in schema["properties"]:
            rows = re.findall(r"^(\d+)\. (\w+)", text, re.M)
            cards = [
                {
                    "numeros": [int(n)],
                    "nombre": w,
                    "genero": "mujer" if w == "Ana" else "hombre",
                    "edad": "adulto",
                    "perfil": "Habla poco.",
                }
                for n, w in rows
            ]
            return json.dumps({"personajes": cards})
        text = text[text.rindex("Fragmento:") :]
        said = {}
        for n in schema["required"]:
            part = text[text.index(f"[{n}]") :]
            m = re.search(r"—dijo (\w+)", part.split("\n")[0])
            said[n] = m[1] if m else "Otro hombre"
        return json.dumps(said)

    return answer_


NOVEL = [
    tell(0, 0, "Ana entró en la catedral. Allí estaba Fermín."),
    talk(0, 1, ("Ana", "Buenas tardes.")),
    talk(0, 2, ("Fermín", "Llega usted tarde."), ("Ana", "Lo sé.")),
    tell(0, 3, "Se quedaron callados."),
    talk(1, 0, ("Fermín", "¿Vendrá mañana?")),
    talk(1, 1, (None, "No.")),
]


def test_it_finds_out_who_speaks(able):  # noqa: F811
    c, t = able
    t.answer = lambda text, schema: reads()(text, schema)
    assert c.post("/api/text/n", json={"kind": "cast", "tag": "a", "blocks": NOVEL}).json()["total"] > 1
    items, last = gather(c, "n")
    [people] = [i for i in items if i[0] == "people"]
    assert [p["name"] for p in people[1]] == ["Ana", "Fermín"] and people[2] is None
    ana = people[1][0]
    assert ana["gender"] == "f" and "la Regenta" in ana["others"]
    who = {tuple(i[1:3]): [p for p, _ in i[3]] for i in items if i[0] == "who"}
    assert who == {(0, 1): [0], (0, 2): [1, 0], (1, 0): [1], (1, 1): [MAN]}
    assert last["done"] == last["total"]


def test_the_one_who_tells_the_story_is_recognised(able):  # noqa: F811
    c, t = able
    t.answer = lambda text, schema: reads(first=True)(text, schema)
    c.post("/api/text/n", json={"kind": "cast", "blocks": NOVEL})
    items, _ = gather(c, "n")
    [people] = [i for i in items if i[0] == "people"]
    assert people[1][people[2]]["name"] == "Ana"


def test_it_goes_on_with_the_people_it_already_had(able):  # noqa: F811
    c, t = able
    t.answer = lambda text, schema: reads()(text, schema)
    people = [{"name": "Ana", "others": [], "gender": "f", "age": 1, "about": ""}, {"name": "Fermín"}]
    c.post("/api/text/n", json={"kind": "cast", "blocks": NOVEL[4:], "people": people, "narrator": 0})
    items, _ = gather(c, "n")
    assert [i[:3] for i in items] == [["who", 1, 0], ["who", 1, 1]] and len(t.asked) == 1


def test_what_was_already_shared_is_not_asked_again(able):  # noqa: F811
    c, t = able
    t.answer = lambda text, schema: reads()(text, schema)
    people = [{"name": "Ana"}, {"name": "Fermín"}]
    order = {"kind": "cast", "blocks": NOVEL, "people": people, "who": [[0, 1, [0]], [0, 2, [1, 0]], ["x"], [9, 9, [99]]]}
    t.gate.clear()
    total = c.post("/api/text/n", json=order).json()["total"]
    # Lo que ya se sabía cuenta: el porcentaje no vuelve a empezar.
    assert c.get("/api/text/n/0?mark=").json()["done"] == total - 1 > 0
    t.gate.set()
    items, last = gather(c, "n")
    assert [i[:3] for i in items] == [["who", 1, 0], ["who", 1, 1]] and len(t.asked) == 1
    assert last["over"] and last["done"] == total


def test_a_batch_has_a_voice_for_each_line(linked):  # noqa: F811
    c, _, m = linked
    lines = [["a", "Uno.", 0], ["b", "Dos.", 0, "em_alex"], ["c", "Tres.", 0, "nadie"], ["d", "Cuatro.", 0, ""]]
    c.post("/api/batch/l", json={"engine": "kokoro", "voice": "ef_dora", "lang": "es", "tag": "v", "lines": lines})
    _, clips = collect(c, "l")
    assert [k for k, *_ in clips] == ["a", "b", "c", "d"]
    assert [v for _, v, _ in m.worker.calls] == ["ef_dora", "em_alex", "ef_dora", "ef_dora"]


def test_only_hermes_recognises_characters(linked, talker):  # noqa: F811
    c, _, m = linked
    have(m, IRIS)
    assert c.post("/api/text/n", json={"kind": "cast", "blocks": NOVEL}).status_code == 503


@pytest.mark.parametrize(
    "blocks",
    [
        None,
        "hola",
        [[0, 0, "texto"]],
        [[0, 0, [["0", "a"]]]],
        [[0, 0, [[-1, "a"]]]],
        [[True, 0, [[0, "a"]]]],
        [[0, 0, [[0, "a"], [400, "b"]]]],
    ],
)
def test_strange_novels_are_refused(able, blocks):  # noqa: F811
    assert able[0].post("/api/text/n", json={"kind": "cast", "blocks": blocks}).status_code == 400


def test_what_the_app_knew_has_to_fit_the_novel(able, monkeypatch):  # noqa: F811
    c, t = able
    t.answer = lambda text, schema: reads()(text, schema)
    people = [{"name": "Ana"}, {"name": "Fermín"}]
    # Filas de otro tamaño, párrafos repetidos y personajes que no existen.
    who = [[0, 1, [0] * 5000], [0, 2, [1]], [1, 0, [77]], [0, 0, [1]]]
    order = {"kind": "cast", "blocks": NOVEL[:5] * 50, "people": people, "who": who}
    assert c.post("/api/text/n", json=order).status_code == 200
    items, _ = gather(c, "n")
    assert [i[:3] for i in items] == [["who", 0, 1], ["who", 0, 2]]
    monkeypatch.setattr("aedo_server.app.MAX_LINES", 2)
    assert c.post("/api/text/n", json={"kind": "cast", "blocks": [talk(0, 0, *[("Ana", "Sí.")] * 9)]}).status_code == 400


@pytest.mark.parametrize("field", ["genero", "edad", "perfil"])
def test_a_card_cut_short_is_completed_with_what_was_read(field):
    whole = {"personajes": [{"numeros": [1], "nombre": "Ana", "genero": "mujer", "edad": "adulto", "perfil": "Habla."}]}
    del whole["personajes"][0][field]

    class Half:
        def chat(self, *a, **k):
            return json.dumps(whole), []

    k = Casting([(0, 0, [(0, "—Hola.")])])
    k.found = [ANA]
    [p], _ = k._settle(Half(), None)
    assert p["name"] == "Ana" and p["gender"] == "f" and p["age"] in (1, 2)


def test_the_one_who_tells_it_is_known_although_only_named_once():
    k = Casting([tuple(x) for x in NOVEL], "", "")
    k.views.update({"?": 2, "Anita": 1})
    assert k._teller([{"id": 0, "name": "Ana", "others": ["Anita"]}]) == 0
    k.views.update({"": 3})
    assert k._teller([{"id": 0, "name": "Ana", "others": ["Anita"]}]) is None


class Short:
    """Se queda sin sitio antes de acabar las primeras veces."""

    def __init__(self, times):
        self.times, self.asked = times, []

    def chat(self, spec, text, schema=None, most=0, probs=False):
        self.asked.append(most)
        keys = schema["required"][: 1 if len(self.asked) <= self.times else None]
        return json.dumps(dict.fromkeys(keys, "Otro hombre")), []


def test_a_speech_nobody_answered_for_is_asked_again():
    k = Casting([(0, 0, [(0, "—Hola. "), (1, "—Adiós.")])], "", "", people=people_of([{"name": "Ana"}]))
    m = Short(1)
    assert k._share(m, None, [0]) == [["who", 0, 0, [[MAN, 0], [MAN, 0]]]]
    assert m.asked[1] > m.asked[0]
    with pytest.raises(EngineError):
        k._share(Short(2), None, [0])


def test_the_scene_being_read_goes_first():
    blocks = [(c, n, [(0, "—Hola. " * 40)]) for c in range(4) for n in range(20)]
    k = Casting(blocks, at=(2, 5), people=[], narrator=None)
    first = min(k.left, key=k._near)
    last = k.scenes[first][-1]
    assert blocks[last][:2] >= (2, 5) and blocks[k.scenes[first][0]][0] == 2


def test_every_speech_is_in_one_scene_and_only_one():
    blocks = []
    for c in range(3):
        for n in range(120):
            talks = n % 7 < 4 and not 40 < n < 80
            blocks.append(
                (c, n, [(0, "—Una frase de alguien. " * 3), (None, "—dijo.")] if talks else [(None, "Se cuenta algo. " * 20)])
            )
    k = Casting(blocks, people=[])
    seen = [i for s in k.scenes for i in s if any(t is not None for t, _ in blocks[i][2])]
    assert sorted(seen) == [i for i, b in enumerate(blocks) if b[2][0][0] is not None] and len(set(seen)) == len(seen)
    assert all(len({blocks[i][0] for i in s}) == 1 for s in k.scenes)
    assert max(sum(len(t) for i in s for _, t in blocks[i][2]) for s in k.scenes) < 9000


def test_two_people_with_the_same_name_are_told_apart():
    k = Casting([(0, 0, [(0, "—Hola.")])], people=people_of([{"name": "Juan"}, {"name": "Juan"}, {"name": "Narrador"}]))
    names = k._names(k.people)
    assert len({*names.values(), "Narrador"}) == 4


def test_the_same_one_under_a_name_already_known_is_joined():
    people = [
        {"name": "Don Víctor", "others": ["Quintanar"], "gender": "m"},
        {"name": "Ana", "others": ["la Regenta"], "gender": "f"},
        {"name": "Quintanar", "others": ["magistrado"], "gender": "m"},
        {"name": "La regenta", "others": [], "gender": "m"},
    ]
    seen = [3, 4, 2, 1]
    Casting._twins(people, seen)
    assert [p["name"] for p in people] == ["Don Víctor", "Ana", "La regenta"] and seen == [5, 4, 1]
    assert people[0]["others"] == ["Quintanar", "magistrado"]


@pytest.mark.parametrize(
    ("a", "b", "same"),
    [
        ("Juan Santa Cruz", "Juanito Santa Cruz", True),
        ("Ana Ozores", "Anita Ozores", True),
        ("Carmen Ruiz", "Carmencita Ruiz", True),
        ("Juan", "Juanito", False),
        ("Pedro Rubín", "Pablo Rubín", False),
        ("Juan Rubín", "Juanito Santa Cruz", False),
    ],
)
def test_a_pet_name_with_the_same_surname_is_the_same_person(a, b, same):
    people = [{"name": n, "others": [], "gender": "m"} for n in (a, b)]
    seen = [3, 2]
    Casting._twins(people, seen)
    assert ([p["name"] for p in people], seen) == (([a], [5]) if same else ([a, b], [3, 2]))


def test_half_an_answer_is_better_than_none():
    whole = {"personajes": [{"nombre": "Ana"}, {"nombre": "Fermín"}], "primera_persona": False}
    cut = json.dumps(whole)[:45]
    assert answer(cut)["personajes"][0]["nombre"] == "Ana"
    with pytest.raises(EngineError):
        answer("no sé")


def test_how_sure_it_is():
    tokens = [
        ('{"', 0),
        ("1", 0),
        ('": "', 0),
        ("Ana", -0.1),
        (" Ozores", 0.0),
        ('", "', 0),
        ("2", 0),
        ('": "', 0),
        ("Fer", -2.0),
        ("mín", 0),
        ('"}', 0),
    ]
    sure = certainty(tokens)
    assert sure["1"] > 0.85 and sure["2"] < 0.2


def test_names_are_compared_without_accents():
    assert plain("  Doña Inés, la «loca» ") == "dona ines la loca"
    assert people_of([{"name": ""}]) is None and people_of("x") is None and people_of([]) is None


def test_character_voices_are_apart_from_the_narrators(linked, monkeypatch):  # noqa: F811
    c, _, m = linked
    j = c.get("/api/voices").json()
    assert all("~" not in v["id"] for v in j["voices"]) and {v["gender"] for v in j["cast"]} == {"f", "m"}
    assert "Safo, más grave" in [v["name"].both[0] for v in voices.cast_of("qwen") if "~" in v["id"]]
    cast = voices.cast_of("qwen")
    assert len({v["id"] for v in cast}) == len(cast) > 25
    for v in cast:
        assert voices.find("qwen", v["id"])["audio"] and v["lang"].startswith("es")
    assert voices.find("qwen", "gaspar~110")["pitch"] == 1.1
    assert voices.find("qwen", "gaspar~55") is None and voices.find("qwen", "talia~110") is None


def test_a_higher_voice_is_shorter_and_higher(tmp_path):
    t = np.arange(24000 * 2) / 24000
    f = tmp_path / "v.wav"
    sf.write(f, 0.5 * np.sin(2 * np.pi * 200 * t), 24000)
    for k in (1, 0.9, 1.2):
        x = sample({"id": "v", "audio": str(f), **({"pitch": k} if k != 1 else {})})
        peak = np.abs(np.fft.rfft(x[1000:-1000])).argmax() * 24000 / (len(x) - 2000)
        assert abs(peak - 200 * k) < 2 and abs(len(x) - 48000 / k) < 2
