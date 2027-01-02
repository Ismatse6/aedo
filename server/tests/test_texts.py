"""Traducir libros con un modelo de mentira: orden, recogida, turnos con la voz y respuestas raras."""

import io
import json
import re
import sys
import tarfile
import threading
import time
from types import SimpleNamespace

import pytest
from test_server import FakeWorker, linked, server  # noqa: F401

from aedo_server import card, registry, translate
from aedo_server.chores import Chores
from aedo_server.config import Store
from aedo_server.engines import EngineError, Manager
from aedo_server.hardware import Gpu
from aedo_server.mind import Busy, Mind
from aedo_server.shelf import notes_of
from aedo_server.translate import Translation, clean, good

HERMES, IRIS = registry.BY_ID["hermes"], registry.BY_ID["iris"]
TOWER = Gpu("RTX 4080 SUPER", "cuda", 16376, 900, vulkan=True)
LAPTOP = Gpu("RTX 4060", "cuda", 8188, 100, vulkan=True)


def have(m, *specs):
    for s in specs:
        m.dir(s).mkdir(parents=True, exist_ok=True)
        (m.dir(s) / "ready.json").write_text("{}")


class Talker:
    """Contesta como el modelo: «hola» se convierte en «HOLA»."""

    def __init__(self):
        self.asked = []
        self.gate = threading.Event()
        self.gate.set()
        self.answer = None

    def __call__(self, mind, spec, text, *, schema=None, **_):
        self.gate.wait(5)
        self.asked.append(text)
        if self.answer and (a := self.answer(text, schema)) is not None:
            return a, []
        if schema:
            body = json.loads(text[text.rindex("\n{") :])
            return json.dumps({k: v.upper() for k, v in body.items()}), []
        found = re.search(r"<text>\n(.*)\n</text>", text, re.S)
        return (found[1] if found else text.split("\n\n")[-1]).upper(), []


@pytest.fixture
def talker(monkeypatch):
    t = Talker()
    monkeypatch.setattr(Mind, "chat", lambda *a, **k: t(*a, **k))
    return t


@pytest.fixture
def able(linked, talker):  # noqa: F811
    c, _, m = linked
    have(m, HERMES)
    return c, talker


def book(chapters=3, each=4, size=60):
    return [[c, b, f"párrafo {c} {b} " + "palabra " * (size // 8)] for c in range(chapters) for b in range(each)]


def gather(c, name="libro", start=0, until=None):
    items = []
    for _ in range(200):
        j = c.get(f"/api/text/{name}/{start}").json()
        items += j["items"]
        start = j["next"]
        if j["over"] or j["error"] or (until and len(items) >= until):
            return items, j
    raise AssertionError("no termina")


def test_a_book_is_translated_by_paragraphs(able):
    c, _ = able
    blocks = book()
    r = c.post("/api/text/libro", json={"tag": "t1", "lang": "en", "title": "Prueba", "blocks": blocks})
    assert r.json() == {"total": sum(len(t) for *_, t in blocks)}
    items, last = gather(c)
    assert sorted(items) == [[a, b, t.upper().strip()] for a, b, t in blocks]
    assert last["done"] == last["total"] and last["tag"] == "t1"


def test_it_starts_where_the_reader_is(able):
    c, _ = able
    c.post("/api/text/libro", json={"lang": "en", "blocks": book(), "at": [1, 2], "whole": True})
    items, _ = gather(c)
    assert [i[:2] for i in items][0] == [1, 2] and [i[:2] for i in items][-1] == [1, 1]


def test_it_only_goes_a_little_ahead_until_the_reader_moves(able, monkeypatch):
    monkeypatch.setattr(translate, "AHEAD", 300)
    wait = Chores.wait
    monkeypatch.setattr(Chores, "wait", lambda self, chore, start, *_: wait(self, chore, start, 0.5))
    c, _ = able
    c.post("/api/text/libro", json={"lang": "en", "blocks": book(10, 6)})
    items, last = gather(c, until=5)
    time.sleep(0.2)
    first = len(items) + len(c.get(f"/api/text/libro/{last['next']}").json()["items"])
    assert first < 30
    assert c.post("/api/text/libro/at", json={"at": [8, 0]}).json() == {"ok": True}
    more, _ = gather(c, start=first, until=1)
    assert more[0][:2] == [8, 0]
    c.post("/api/text/libro/at", json={"at": [8, 0], "whole": True})
    rest, last = gather(c, start=first + len(more))
    assert last["over"] and first + len(more) + len(rest) == 60


def test_what_was_collected_is_not_kept_twice(able):
    c, _ = able
    c.post("/api/text/libro", json={"lang": "en", "blocks": book(), "whole": True})
    items, last = gather(c)
    again = c.get(f"/api/text/libro/{last['next']}").json()
    assert again["items"] == [] and again["over"]
    assert c.get("/api/text/libro/0").json()["next"] == len(items)


def test_jobs_belong_to_each_device(able, linked):  # noqa: F811
    c, _ = able
    c.post("/api/text/libro", json={"lang": "en", "blocks": book()})
    _, other = linked[1].add_device("otro")
    headers = {"Authorization": f"Bearer {other}"}
    assert c.get("/api/text/libro/0", headers=headers).status_code == 404
    assert c.request("DELETE", "/api/text/libro", headers=headers).json() == {"ok": False}
    assert c.request("DELETE", "/api/text/libro").json() == {"ok": True}
    assert c.get("/api/text/libro/0").status_code == 404
    assert c.post("/api/text/libro/at", json={}).status_code == 404


@pytest.mark.parametrize(
    "body, code",
    [
        ({"lang": "en"}, 400),
        ({"lang": "en", "blocks": "hola"}, 400),
        ({"lang": "en", "blocks": [[0, True, "x"], [0, "1", "x"], [0, 0], 7]}, 400),
        ({"lang": "tlh", "blocks": [[0, 0, "x"]]}, 503),
        ({"blocks": [[0, 0, "x"]]}, 503),
    ],
)
def test_strange_orders_are_refused(able, body, code):
    assert able[0].post("/api/text/libro", json=body).status_code == code


def test_nothing_is_translated_without_a_model(linked):  # noqa: F811
    c = linked[0]
    j = c.get("/api/info").json()
    assert j["translate"] == [] and j["cast"] is False and {t["id"] for t in j["texts"]} == {"hermes", "iris"}
    assert c.post("/api/text/libro", json={"lang": "en", "blocks": book()}).status_code == 503


def test_the_app_knows_what_can_be_done(linked):  # noqa: F811
    c, _, m = linked
    have(m, IRIS)
    j = c.get("/api/info").json()
    assert "en" in j["translate"] and "eu" not in j["translate"] and j["cast"] is False
    have(m, HERMES)
    j = c.get("/api/info").json()
    assert "eu" in j["translate"] and j["cast"] is True


def test_strangers_translate_nothing(server):  # noqa: F811
    c = server[0]
    assert c.post("/api/text/libro", json={}).status_code == 401
    assert c.get("/api/text/libro/0").status_code == 401


def test_a_bad_answer_is_asked_again_alone(able):
    c, t = able
    t.answer = lambda text, schema: "{roto" if schema else None
    c.post("/api/text/libro", json={"lang": "en", "blocks": book(1, 4)})
    items, _ = gather(c)
    assert [i[2] for i in items] == [b[2].upper().strip() for b in book(1, 4)]


def test_a_paragraph_that_never_works_stays_as_it_was(able):
    c, t = able
    t.answer = lambda text, schema: "" if "palabra" in text else None
    blocks = book(1, 1)
    c.post("/api/text/libro", json={"lang": "en", "blocks": blocks})
    assert gather(c)[0] == blocks


def test_only_numbers_are_not_asked(able):
    c, t = able
    c.post("/api/text/libro", json={"lang": "en", "blocks": [[0, 0, "* * *"]]})
    assert gather(c)[0] == [[0, 0, "* * *"]] and not t.asked


def test_a_broken_model_says_so_and_does_not_hang(able, monkeypatch):
    def broken(*_, **__):
        raise EngineError("El modelo de lenguaje no ha arrancado.")

    monkeypatch.setattr(Mind, "chat", broken)
    c = able[0]
    c.post("/api/text/libro", json={"lang": "en", "blocks": book()})
    assert "no ha arrancado" in gather(c)[1]["error"]


def test_the_voice_goes_first(able, monkeypatch):
    calls = []

    def busy(mind, spec, text, **_):
        calls.append(text)
        raise Busy

    monkeypatch.setattr(Mind, "chat", busy)
    c = able[0]
    c.post("/api/text/libro", json={"lang": "en", "blocks": book()})
    until = time.monotonic() + 3
    while not calls and time.monotonic() < until:
        time.sleep(0.01)
    time.sleep(0.05)
    monkeypatch.setattr("aedo_server.chores.Chores.wait", lambda *_: None)
    j = c.get("/api/text/libro/0").json()
    assert j["state"] == "voice" and not j["error"] and not j["items"]


def test_two_books_go_one_after_the_other(able):
    c, t = able
    t.gate.clear()
    c.post("/api/text/uno", json={"lang": "en", "blocks": book(), "whole": True})
    c.post("/api/text/dos", json={"lang": "en", "blocks": book(), "whole": True})
    until = time.monotonic() + 3
    states = ()
    while states != ("working", "queued") and time.monotonic() < until:
        # Sin nada que recoger, `mark` hace que conteste en cuanto cambia lo que se enseña.
        states = tuple(c.get(f"/api/text/{n}/0?mark=").json()["state"] for n in ("uno", "dos"))
    assert states == ("working", "queued")
    # El que se abre pasa delante, y el otro no se queda sin terminar.
    c.post("/api/text/dos/at", json={"at": [0, 0], "whole": True})
    t.gate.set()
    assert gather(c, "dos")[1]["over"] and gather(c, "uno")[1]["over"]


def test_whoever_waits_to_read_goes_first(tmp_path, talker):
    m = Manager(Store(tmp_path))
    have(m, HERMES)
    chores = Chores(Mind(m))
    talker.gate.clear()
    whole = Translation([(0, i, " ".join(f"uno {i} {k}" for k in range(150))) for i in range(6)], "en", whole=True)
    chores.add("a", "uno", "", whole)
    time.sleep(0.1)
    whole.urgent = lambda: False
    chores.add("b", "dos", "", Translation([(0, 0, "dos dos y nada más por ahora")], "en"))
    talker.gate.set()
    until = time.monotonic() + 5
    while len(talker.asked) < 7 and time.monotonic() < until:
        time.sleep(0.01)
    chores.close()
    assert "dos dos" in talker.asked[1]


def test_answers_are_checked():
    long = "Era una noche oscura y tormentosa, y nadie quería salir de casa."
    assert good(long, "It was a dark and stormy night, and nobody wanted to go out.")
    assert good(long, "那是一个漆黑的暴风雨之夜，没有人愿意离开家门。")
    assert not good(long, "Sí.")
    assert not good(long, "[Background]\nIt was a dark night.\nIt was a dark and stormy night, nobody went.")
    assert not good(long, "la la la " * 20)
    assert clean("Hola", "<translation>Hello</translation>") == "Hello"
    assert clean("Hola", '"Hello"') == "Hello"
    assert clean("«Hola»", "“Hello”") == "“Hello”"
    assert clean("for i in x", "```\nfor i in x\n```") == "for i in x"


def test_a_long_paragraph_goes_in_parts(able):
    c, t = able
    text = " ".join(f"Esta es la frase número {i} de un párrafo sin fin." for i in range(150))
    c.post("/api/text/libro", json={"lang": "en", "blocks": [[0, 0, text]]})
    assert gather(c)[0] == [[0, 0, text.upper()]] and len(t.asked) > 3


# Qué modelo para cada ordenador


def test_the_best_model_for_each_computer(monkeypatch):
    monkeypatch.setattr(registry, "machine", lambda: ("linux", "x86_64"))
    homero, light = registry.recommended(TOWER), registry.BY_ID["kokoro"]
    assert registry.companions(homero, TOWER) == [HERMES]
    # En 8 GB no cabe con la voz: también el pequeño, para leer sin cortes.
    assert registry.companions(homero, LAPTOP) == [HERMES, IRIS]
    assert registry.companions(light, Gpu("CPU", "cpu")) == [IRIS]
    monkeypatch.setattr(registry, "machine", lambda: ("freebsd", "riscv"))
    assert registry.companions(light, TOWER) == []


def test_with_no_room_for_both_the_small_one_translates(tmp_path, monkeypatch):
    m = Manager(Store(tmp_path))
    mind = Mind(m)
    have(m, HERMES, IRIS)
    best = registry.recommended(TOWER)
    m.worker = FakeWorker(best)
    monkeypatch.setattr(card, "gpu", lambda *_, **__: LAPTOP)
    assert mind.translator("en") is IRIS and mind.translator("eu") is HERMES and mind.reader() is HERMES
    monkeypatch.setattr(card, "gpu", lambda *_, **__: TOWER)
    mind._seen = None
    assert mind.translator("en") is HERMES


@pytest.fixture
def shared(tmp_path, monkeypatch):
    """Una tarjeta en la que la voz y el modelo no caben a la vez, y un modelo que se cierra nada más arrancar."""
    m = Manager(Store(tmp_path))
    mind = Mind(m)
    have(m, HERMES)
    program = m.dir(HERMES) / "bin" / "llama-server"
    program.parent.mkdir()
    program.write_text("#!/bin/sh\nexit 1\n")
    program.chmod(0o755)
    m.worker = FakeWorker(registry.recommended(TOWER))
    m.used = m.heard = -1e9
    monkeypatch.setattr(card, "gpu", lambda *_, **__: LAPTOP)
    launched = []
    launch = mind._launch
    monkeypatch.setattr(mind, "_launch", lambda *a: launched.append(m.current()) or launch(*a))
    yield m, mind, launched
    m.shutdown()


@pytest.mark.skipif(sys.platform == "win32", reason="usa un programa de Unix")
def test_the_model_waits_while_someone_listens(shared):
    m, mind, launched = shared
    m.heard = time.monotonic()
    with pytest.raises(Busy):
        mind.chat(HERMES, "hola")
    assert m.current() and not launched
    # Cuando nadie escucha, la voz deja el sitio.
    m.heard = -1e9
    with pytest.raises(EngineError):
        mind.chat(HERMES, "hola")
    assert launched == [None] and not m.current()


@pytest.mark.skipif(sys.platform == "win32", reason="usa un programa de Unix")
def test_the_model_never_cuts_a_sentence(shared):
    m, mind, launched = shared
    voice = m.worker
    voice.gate.clear()
    job = m.submit("una frase para una descarga", voice.spec.id, {"id": "x"}, "es", 50)
    until = time.monotonic() + 3
    while not voice.calls and time.monotonic() < until:
        time.sleep(0.01)
    with pytest.raises(Busy):
        mind.chat(HERMES, "hola", patience=0)
    voice.gate.set()
    assert job.done.wait(3) and job.error is None and not launched
    # Entre una frase y la siguiente de la misma descarga tampoco.
    with pytest.raises(Busy):
        mind.chat(HERMES, "hola", patience=0)


def test_nothing_starts_while_a_voice_is_loading_or_the_server_is_closing(shared):
    m, mind, launched = shared
    with m.swap, pytest.raises(Busy):
        mind.chat(HERMES, "hola")
    mind.close()
    with pytest.raises(Busy):
        mind.chat(HERMES, "hola")
    assert not launched and m.current()


def test_a_job_that_breaks_does_not_stop_the_others(able, linked):  # noqa: F811
    c, t = able
    m = linked[2]
    t.answer = lambda text, schema: 1 / 0
    c.post("/api/text/roto", json={"lang": "en", "blocks": book()})
    assert gather(c, "roto")[1]["error"]
    # Se ha quitado el modelo con trabajo pendiente.
    t.answer = None
    t.gate.clear()
    c.post("/api/text/uno", json={"lang": "en", "blocks": book(6, 6), "whole": True})
    (m.dir(HERMES) / "ready.json").unlink()
    t.gate.set()
    assert "no model" in gather(c, "uno")[1]["error"]
    have(m, HERMES)
    c.post("/api/text/dos", json={"lang": "en", "blocks": book()})
    assert len(gather(c, "dos")[0]) == 12


def test_titles_are_translated_even_when_reading_ahead(able, monkeypatch):
    monkeypatch.setattr(translate, "AHEAD", 300)
    c, _ = able
    blocks = [[n, -1, f"capítulo {n}"] for n in range(3)] + book()
    c.post("/api/text/libro", json={"lang": "en", "blocks": blocks, "at": [1, 2]})
    items, _ = gather(c, until=9)
    assert items[0] == [1, -1, "CAPÍTULO 1"] and items[1][:2] == [1, 2]
    assert {tuple(i[:2]) for i in items} >= {(0, -1), (2, -1)}


def test_the_most_forgotten_job_makes_room(able):
    c, _ = able
    for n in range(22):
        assert c.post(f"/api/text/l{n}", json={"lang": "en", "blocks": book(1, 1)}).status_code == 200
    assert c.get("/api/text/l0/0").status_code == 404 and c.get("/api/text/l21/0").status_code == 200


def test_changes_of_place_that_arrive_late_are_ignored(able, monkeypatch):
    c, _ = able
    made = []
    add = Chores.add
    monkeypatch.setattr(Chores, "add", lambda *a, **k: made.append(add(*a, **k)) or made[-1])
    c.post("/api/text/libro", json={"lang": "en", "blocks": book(), "rev": 5})
    [chore] = made
    c.post("/api/text/libro/at", json={"at": [2, 0], "whole": True, "rev": 8})
    c.post("/api/text/libro/at", json={"at": [1, 0], "whole": False, "rev": 7})
    assert chore.work.at == (2, 0) and chore.work.whole


def test_moving_while_it_decides_to_rest_wakes_it_up(tmp_path):
    chores = Chores(Mind(Manager(Store(tmp_path))))

    class Slow:
        total = done = steps = 0
        far = False

        def over(self):
            return False

        def finite(self):
            return False

        def urgent(self):
            return True

        def move(self, at, whole):
            self.far = True

        def step(self, mind):
            self.steps += 1
            if self.steps == 1:
                chores.move(chore, (9, 9), False)  # justo después de haber mirado dónde se lee
                return None
            return None

    work = Slow()
    chore = SimpleNamespace(
        work=work,
        over=False,
        resting=False,
        waits="",
        seen=time.time(),
        falls=0,
        rev=0,
        moves=0,
        made=[],
        taken=0,
        touched=0,
        until=0,
        busy=False,
        how=None,
        model=None,
    )
    chores.all["a", "b"] = chore
    chores.thread = threading.Thread(target=chores._loop, daemon=True)
    chores.thread.start()
    until = time.monotonic() + 2
    while not (chore.resting and work.steps > 1) and time.monotonic() < until:
        time.sleep(0.01)
    chores.close()
    assert work.steps == 2


def test_a_model_that_starts_while_closing_is_not_left_behind(shared, monkeypatch):
    m, mind, _ = shared
    m.worker = None
    launch = mind._launch

    def late(*a):
        mind.stopped = True  # `close` mira justo antes de que haya proceso
        launch(*a)

    monkeypatch.setattr(mind, "_launch", late)
    with pytest.raises(Busy):
        mind.chat(HERMES, "hola")
    assert mind.proc is None


def test_a_note_on_a_translation_keeps_its_place():
    place = {"chapter": 1, "block": 2, "from": 5, "last": 2, "to": 9, "lang": "en", "part": 0.25, "partTo": 7}
    [n] = notes_of([{"id": "a", "at": 1, "text": "hola", "place": place, "quote": "x"}])
    assert n["place"] == {**place, "partTo": 1}


def test_a_text_model_needs_no_python(tmp_path, monkeypatch):
    m = Manager(Store(tmp_path))
    packed = io.BytesIO()
    with tarfile.open(fileobj=packed, mode="w:gz") as t:
        data = b"#!/bin/sh\n"
        i = tarfile.TarInfo("llama/llama-server")
        i.size, i.mode = len(data), 0o755
        t.addfile(i, io.BytesIO(data))
    monkeypatch.setattr(registry, "machine", lambda: ("linux", "x86_64"))

    def download(spec, f, *_):
        (m.dir(spec) / f.name).write_bytes(packed.getvalue() if f.name.endswith(".gz") else b"gguf")

    monkeypatch.setattr(m, "_download", download)
    m.install("iris", background=False)
    assert m.installed(IRIS) and (m.dir(IRIS) / "bin/llama/llama-server").exists()
    assert not list(m.dir(IRIS).glob("*.gz")) and m.current() is None
    m.remove("iris")
    assert not m.installed(IRIS)


def test_footnotes_go_after_their_paragraph():
    from aedo_server.translate import Translation, order

    blocks = [(0, 1_000_000, "nota"), (0, 1, "b"), (0, 0, "a"), (0, -1, "t"), (0, 2_000_000, "otra"), (1, 0, "c")]
    blocks.sort(key=lambda x: order(*x[:2]))
    assert [t for *_, t in blocks] == ["t", "a", "nota", "otra", "b", "c"]
    assert Translation(blocks, "en", at=(0, 1))._start() == 4
