"""La tarjeta gráfica: qué cabe, qué se cuenta de ella, cuándo se suelta y lo que se calcula que tarda cada cosa."""

import sys
import threading
import time

import pytest
from test_server import FakeWorker, linked, server  # noqa: F401
from test_texts import HERMES, IRIS, LAPTOP, TOWER, book, gather, have

from aedo_server import card, chores, registry, translate
from aedo_server.card import Look, Pace, memory_of
from aedo_server.hardware import Gpu, parse_smi
from aedo_server.mind import Mind

HOMERO = registry.BY_ID["qwen"]
unix = pytest.mark.skipif(sys.platform == "win32", reason="usa un programa de Unix")


def until(what, seconds=5):
    end = time.monotonic() + seconds
    while not (got := what()) and time.monotonic() < end:
        time.sleep(0.01)
    return got


def see(monkeypatch, g, used=None):
    monkeypatch.setattr(card, "gpu", lambda *_, **__: g)
    monkeypatch.setattr(card, "memory_of", lambda pids, _: dict.fromkeys(pids, used) if used else {})


@pytest.mark.parametrize(
    "gpu, others, both, alone",
    [
        (TOWER, 900, True, True),
        (TOWER, 6000, False, True),  # con un juego abierto
        (TOWER, 11000, False, False),
        (LAPTOP, 100, False, True),
        (Gpu("M4", "apple", 32768), 0, True, True),
        (Gpu("M1", "apple", 16384), 0, False, True),
        (Gpu("CPU", "cpu"), 0, True, True),
    ],
)
def test_what_fits_depends_on_the_other_programs(gpu, others, both, alone, monkeypatch):
    monkeypatch.setattr(registry, "with_torch", lambda g: False)
    now = Look(gpu, [], others)
    assert now.room(HOMERO, HERMES) is both and now.alone(HERMES) is alone


def test_the_memory_of_each_program(monkeypatch):
    monkeypatch.setattr(card, "_smi", lambda: "smi")
    monkeypatch.setattr(card, "run", lambda _: "10, 3100\n11, 7375\n12, [N/A]\nruido\n")
    assert memory_of([10, 12], TOWER) == {10: 3100}
    monkeypatch.setattr(card, "gpu", lambda **_: Gpu("x", "cuda", 16376, 12000, vulkan=True))
    now = card.look([(HOMERO, 10), (HERMES, 11), (registry.BY_ID["kokoro"], 13)])
    assert [(p.mb, p.about) for p in now.parts] == [(3100, False), (7375, False)] and now.others == 12000 - 10475
    # Lo que no se sabe se dice aproximado.
    monkeypatch.setattr(card, "run", lambda _: "")
    assert card.look([(HOMERO, 10)]).parts[0].about


def test_the_work_of_the_card_is_read():
    assert parse_smi("RTX 4080 SUPER, 16376, 900, 620.85, 8.9, 73").busy == 73
    assert parse_smi("GTX 970, 4096, 100, 470.1").busy == 0


def test_the_pace_is_learnt_and_kept(tmp_path):
    p = Pace(tmp_path)
    first, sure = p.of("hermes.cast")
    assert first > 0 and not sure
    p.add("hermes.cast", 10, 100)
    assert p.of("hermes.cast") == (0.1, True)
    # Mientras alguien escucha va más despacio: la mitad, hasta que se mide.
    assert p.of("hermes.cast", True) == (0.05, True)
    p.add("hermes.cast", 8, 100, True)
    assert p.of("hermes.cast", True) == (0.08, True)
    # Lo de hace mucho pesa cada vez menos.
    for _ in range(20):
        p.add("hermes.cast", 40, 100)
    assert p.of("hermes.cast")[0] > 0.38
    p.close()
    assert Pace(tmp_path).of("hermes.cast")[0] == pytest.approx(p.of("hermes.cast")[0], rel=0.01)
    (tmp_path / "ritmo.json").write_text('{"a": 3}')
    assert Pace(tmp_path).all == {}


LLAMA = """#!{python}
import json, sys, time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
class H(BaseHTTPRequestHandler):
    def log_message(self, *a): pass
    def out(self, x):
        b = json.dumps(x).encode()
        self.send_response(200); self.send_header("Content-Length", str(len(b))); self.end_headers(); self.wfile.write(b)
    def do_GET(self): self.out({{}})
    def do_POST(self):
        text = json.loads(self.rfile.read(int(self.headers["Content-Length"])))["messages"][0]["content"]
        time.sleep({slow})
        try: said = json.dumps({{k: v.upper() for k, v in json.loads(text[text.rindex("\\n{{"):]).items()}})
        except ValueError: said = "HOLA"
        self.out({{"choices": [{{"message": {{"content": said}}}}]}})
ThreadingHTTPServer(("127.0.0.1", int(sys.argv[sys.argv.index("--port") + 1])), H).serve_forever()
"""


@pytest.fixture
def real(linked, monkeypatch):  # noqa: F811
    """Un servidor con un modelo de verdad: un programa que arranca, contesta y se cierra."""
    c, store, m = linked
    have(m, HERMES)
    program = m.dir(HERMES) / "bin" / "llama-server"
    program.parent.mkdir()
    program.write_text(LLAMA.format(python=sys.executable, slow=0.05))
    program.chmod(0o755)
    minds = []
    init = Mind.__init__
    see(monkeypatch, TOWER)
    monkeypatch.setattr(Mind, "__init__", lambda self, *a: init(self, *a) or minds.append(self))
    add = chores.Chores.add
    monkeypatch.setattr(chores.Chores, "add", lambda self, *a, **k: minds.append(self.mind) or add(self, *a, **k))
    return c, store, m, minds


@unix
def test_the_model_leaves_as_soon_as_there_is_no_work(real):
    c, _, _, minds = real
    c.post("/api/text/libro", json={"lang": "en", "blocks": book(1, 2)})
    assert len(gather(c)[0]) == 2
    mind = minds[-1]
    assert mind.worked > 0 and until(lambda: mind.proc is None, 1)
    assert c.get("/api/card").json()["jobs"] == []


@unix
def test_it_does_not_come_back_for_every_paragraph(real, monkeypatch):
    monkeypatch.setattr(translate, "AHEAD", 600)
    monkeypatch.setattr(translate, "GROUP", 130)
    c, _, _, minds = real
    c.post("/api/text/libro", json={"lang": "en", "blocks": book(20, 6)})
    mind = minds[-1]
    assert until(lambda: mind.worked and mind.proc is None)
    work = mind.worked
    # Un poco más adelante todavía hay de sobra; pasada la mitad, prepara otro trozo.
    c.post("/api/text/libro/at", json={"at": [0, 2], "rev": 1})
    time.sleep(0.1)
    assert mind.worked == work and mind.proc is None
    c.post("/api/text/libro/at", json={"at": [1, 1], "rev": 2})
    assert until(lambda: mind.worked > work and mind.proc is None)


@unix
def test_the_administrator_stops_the_jobs_and_they_go_on(real):
    c, store, _, minds = real
    c.post("/api/text/libro", json={"lang": "en", "title": "Nada", "blocks": book(30, 6), "whole": True})
    mind = minds[-1]
    assert until(lambda: mind.worked)
    now = c.post("/api/card", json={"paused": True}).json()
    assert now["paused"] and store.read().paused and now["jobs"][0]["state"] == "paused" and now["jobs"][0]["title"] == "Nada"
    assert until(lambda: mind.proc is None, 1)
    j = c.get("/api/text/libro/0?mark=").json()
    assert j["state"] == "paused" and not j["error"] and j["left"] is None
    assert c.get("/api/info").json()["paused"] is True
    done = j["done"]
    time.sleep(0.2)
    assert c.get("/api/text/libro/0?mark=").json()["done"] == done
    c.post("/api/card", json={"paused": False})
    assert gather(c)[1]["over"]


@unix
def test_waiting_for_room_does_not_take_away_the_voice(real, monkeypatch):
    c, _, m, minds = real
    see(monkeypatch, LAPTOP)
    m.worker = FakeWorker(HOMERO)
    m.used = m.heard = -1e9
    c.post("/api/text/libro", json={"lang": "en", "blocks": book(1, 2), "how": "wait"})
    assert until(lambda: c.get("/api/text/libro/0?mark=").json()["state"] == "room")
    assert m.worker and not minds[-1].proc
    # Cambia de idea: que se turne con ella.
    c.post("/api/text/libro/at", json={"at": [0, 0], "how": "turn", "rev": 9})
    assert gather(c)[1]["over"] and not m.worker


def test_others_do_not_see_what_i_read_nor_stop_it(linked, monkeypatch):  # noqa: F811
    c, store, m = linked
    have(m, HERMES)
    see(monkeypatch, TOWER)
    gate = threading.Event()
    monkeypatch.setattr(Mind, "chat", lambda *_, **__: gate.wait(5) and ("HOLA", []))
    c.post("/api/text/libro", json={"lang": "en", "title": "Mi secreto", "blocks": book(), "whole": True})
    _, other = store.add_device("otro")
    headers = {"Authorization": f"Bearer {other}", "X-Forwarded-For": "1.2.3.4"}
    seen = c.get("/api/card", headers=headers)
    assert seen.status_code == 200 and "secreto" not in seen.text and seen.json()["jobs"][0]["mine"] is False
    assert c.post("/api/card", json={"paused": True}, headers=headers).status_code == 409 and not store.read().paused
    assert c.post("/api/card", json={}).status_code == 400
    gate.set()


def test_what_would_happen(linked, monkeypatch):  # noqa: F811
    c, _, m = linked
    assert c.get("/api/plan/cast").status_code == 404 and c.get("/api/plan/nada").status_code == 404
    have(m, HERMES, IRIS)
    see(monkeypatch, TOWER)
    m.worker = FakeWorker(HOMERO)
    j = c.get("/api/plan/translate?lang=en").json()
    assert j["fits"] and [w["name"] for w in j["ways"]] == ["Hermes"] and j["ways"][0]["pace"] > 0 and j["ahead"] == 0
    see(monkeypatch, LAPTOP)
    time.sleep(1.05)
    j = c.get("/api/plan/translate?lang=en").json()
    assert not j["fits"] and j["why"] == "voice" and [w["how"] for w in j["ways"]] == ["turn", "wait", "small"]
    # El euskera solo lo sabe Hermes, y los personajes también.
    assert [w["how"] for w in c.get("/api/plan/translate?lang=eu").json()["ways"]] == ["turn", "wait"]
    assert [w["how"] for w in c.get("/api/plan/cast").json()["ways"]] == ["turn", "wait"]
    assert c.get("/api/plan/voice?engine=qwen").json()["ways"][0]["name"] == "Homero"


def test_how_long_is_left_counts_the_ones_before(linked, monkeypatch):  # noqa: F811
    c, _, m = linked
    have(m, HERMES)
    see(monkeypatch, TOWER)
    gate = threading.Event()
    monkeypatch.setattr(Mind, "chat", lambda *_, **__: gate.wait(5) and ("HOLA", []))
    m.pace.add("hermes.translate", 1000, 100)
    for n in ("uno", "dos"):
        c.post(f"/api/text/{n}", json={"lang": "en", "blocks": book(), "whole": True})
    total = sum(len(t) for *_, t in book())
    left = {n: c.get(f"/api/text/{n}/0?mark=").json()["left"] for n in ("uno", "dos")}
    assert sorted(left.values()) == pytest.approx([total / 10, total / 5], rel=0.01)
    gate.set()


def test_opening_a_book_is_not_listening(linked, monkeypatch):  # noqa: F811
    c, _, m = linked
    asked = []
    monkeypatch.setattr(Mind, "crowded", lambda _, voice: asked.append(voice.id) or True)
    m.heard = -1e9
    say = {"text": "Hola.", "priority": 30}
    assert c.post("/api/speech", json=say).status_code == 409
    assert asked and not m.listened() and c.get("/api/card").json()["listening"] == 0
    # Quien escucha va delante de todo.
    assert c.post("/api/speech", json={**say, "priority": 0}).status_code == 200
    assert len(asked) == 1 and m.listened() and c.get("/api/card").json()["listening"] == 1


@unix
def test_nobody_wants_it_and_the_card_is_free_at_once(real):
    c, _, m, minds = real
    (program := m.dir(HERMES) / "bin" / "llama-server").write_text(LLAMA.format(python=sys.executable, slow=30))
    program.chmod(0o755)
    for name in ("libro", "otro"):
        c.post(f"/api/text/{name}", json={"lang": "en", "blocks": book(30, 6), "whole": True})
    mind = minds[-1]
    assert until(lambda: mind.working)
    # Mientras espere otro trabajo, sigue cargado.
    first = mind.proc
    c.request("DELETE", "/api/text/libro")
    time.sleep(0.2)
    assert mind.proc is first and mind.working
    c.request("DELETE", "/api/text/otro")
    assert until(lambda: mind.proc is None, 1)
