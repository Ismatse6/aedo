"""La tarjeta gráfica: qué cabe, qué se cuenta de ella, cuándo se suelta y lo que se calcula que tarda cada cosa."""

import shutil
import sys
import threading
import time
from types import SimpleNamespace

import pytest
from test_server import FakeWorker, linked, server  # noqa: F401
from test_texts import HERMES, IRIS, LAPTOP, TOWER, book, gather, have

from aedo_server import card, chores, engines, registry, translate
from aedo_server.card import Look, Pace, memory_of
from aedo_server.config import Store
from aedo_server.engines import EngineError, Manager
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
    asked = threading.Event()
    ready, mind.ready = mind.ready, lambda: ready() or asked.set()
    assert asked.wait(5)
    time.sleep(0.1)
    # Mientras espere otro trabajo, sigue cargado.
    first = mind.proc
    c.request("DELETE", "/api/text/libro")
    time.sleep(0.2)
    assert mind.proc is first and mind.working
    c.request("DELETE", "/api/text/otro")
    assert until(lambda: mind.proc is None, 1)


CASTING = {
    "kind": "cast",
    "blocks": [[0, 0, [[0, "—Hola, Fermín."]]], [0, 1, [[0, "—Buenos días, Ana."]]]],
    "people": [{"name": "Ana"}, {"name": "Fermín"}],
}


@unix
def test_it_is_not_over_until_the_last_part_can_be_collected(real, monkeypatch):
    c, _, m, _ = real
    arrived, release = threading.Event(), threading.Event()
    monkeypatch.setattr(m.pace, "add", lambda *_: arrived.set() or release.wait(5))
    chat = Mind.chat
    monkeypatch.setattr(Mind, "chat", lambda *a, **k: chat(*a, **k) and ('{"1":"Ana","2":"Fermín"}', []))
    assert c.post("/api/text/libro", json=CASTING).status_code == 200
    assert arrived.wait(3)
    for _ in range(3):
        j = c.get("/api/text/libro/0?mark=").json()
        assert not (j["over"] and not j["items"])
    release.set()
    items, last = gather(c)
    assert last["over"] and len([x for x in items if x[0] == "who"]) == 2


@unix
def test_pausing_or_leaving_it_while_it_starts_stops_it(real, monkeypatch):
    c, _, _, minds = real
    launch = Mind._launch
    for leave in (False, True):
        arrived, release = threading.Event(), threading.Event()
        monkeypatch.setattr(Mind, "_launch", lambda *a, go=(arrived, release): go[0].set() or go[1].wait(5) and launch(*a))
        c.post("/api/text/libro", json={"lang": "en", "blocks": book(4, 4)})
        mind = minds[-1]
        assert arrived.wait(3) and not mind.proc
        if leave:
            c.request("DELETE", "/api/text/libro")
        else:
            c.post("/api/card", json={"paused": True})
        release.set()
        assert until(lambda mind=mind: mind.spec is None and not mind.lock.locked())
        time.sleep(0.2)
        assert mind.worked == 0 and mind.proc is None
        if not leave:
            assert c.get("/api/text/libro/0?mark=").json()["state"] == "paused"
            c.request("DELETE", "/api/text/libro")
            c.post("/api/card", json={"paused": False})


def small(m):
    """Iris, con el mismo programa de mentira que Hermes."""
    have(m, IRIS)
    shutil.copytree(m.dir(HERMES) / "bin", m.dir(IRIS) / "bin")


@unix
@pytest.mark.parametrize("order", [("cabe", "espera"), ("espera", "cabe")])
@pytest.mark.parametrize("how", ["wait", "turn"])
def test_one_that_waits_does_not_stop_the_others_nor_keeps_the_card(real, monkeypatch, order, how):
    c, store, m, minds = real
    small(m)
    see(monkeypatch, LAPTOP)
    m.worker = FakeWorker(HOMERO)
    store.update(engine=HOMERO.id)
    m.heard = time.monotonic()  # alguien escucha: por turnos, también tiene que esperar
    c.post("/api/card", json={"paused": True})
    for name in order:
        c.post(f"/api/text/{name}", json={"lang": "en", "blocks": book(1, 1), "how": "small" if name == "cabe" else how})
    c.post("/api/card", json={"paused": False})
    assert gather(c, "cabe")[1]["over"]
    assert until(lambda: c.get("/api/text/espera/0?mark=").json()["state"] == ("room" if how == "wait" else "voice"))
    assert until(lambda: minds[-1].proc is None, 3) and m.worker
    # En cuanto se va la voz, le toca.
    m.worker = None
    m.heard = -1e9
    assert gather(c, "espera")[1]["over"]


class SlowWorker(FakeWorker):
    """Una voz que se carga cuando se le deja."""

    go = threading.Event()

    def __init__(self, spec, *_):
        super().__init__(spec)
        self.proc = SimpleNamespace(pid=0, kill=self.go.set)

    def wait_ready(self, _):
        self.go.wait(5)


@pytest.fixture
def loads(monkeypatch):
    SlowWorker.go.set()
    monkeypatch.setattr(engines, "Worker", SlowWorker)
    monkeypatch.setattr(Manager, "_refresh", lambda *_: None)


@unix
@pytest.mark.parametrize("how", ["load", "speech"])
def test_opening_a_book_does_not_take_the_card_from_a_job(real, loads, monkeypatch, how):
    c, store, m, minds = real
    have(m, HOMERO)
    see(monkeypatch, LAPTOP)
    m.worker = None
    store.update(engine=HOMERO.id)

    def opening():
        if how == "load":
            return c.post("/api/engines/qwen/load", json={"spare": True})
        return c.post("/api/speech", json={"text": "Hola.", "engine": "qwen", "priority": 30})

    # El modelo todavía no ha arrancado, pero ya es suyo el sitio.
    arrived, release, launch = threading.Event(), threading.Event(), Mind._launch
    monkeypatch.setattr(Mind, "_launch", lambda *a: arrived.set() or release.wait(5) and launch(*a))
    c.post("/api/text/libro", json={"lang": "en", "blocks": book(50, 5), "whole": True})
    assert arrived.wait(3)
    t = threading.Thread(target=opening)
    t.start()
    time.sleep(0.1)
    release.set()
    t.join(5)
    mind = minds[-1]
    assert until(lambda: mind.worked) and mind.cuts == 0
    opening()
    time.sleep(0.1)
    assert mind.cuts == 0 and not m.worker
    c.request("DELETE", "/api/text/libro")
    assert until(lambda: mind.proc is None)
    opening()
    assert until(lambda: m.current() == HOMERO.id)


def test_opening_a_book_does_not_cut_who_listens_with_another_voice(linked, loads):  # noqa: F811
    c, _, m = linked
    have(m, HOMERO)
    w = m.worker
    w.gate.clear()
    job = m.submit("Hola.", w.spec.id, {"id": "x"}, "es", 0)
    assert until(lambda: w.calls)
    c.post("/api/engines/qwen/load", json={"spare": True, "keep": False})
    time.sleep(0.1)
    w.gate.set()
    assert job.done.wait(2) and not job.error and m.worker is w
    # Entre una frase y la siguiente, tampoco.
    c.post("/api/engines/qwen/load", json={"spare": True, "keep": False})
    time.sleep(0.1)
    assert m.worker is w
    m.heard = -1e9
    c.post("/api/engines/qwen/load", json={"spare": True, "keep": False})
    assert until(lambda: m.current() == HOMERO.id)


def test_what_is_prepared_changes_an_idle_voice_and_not_one_that_starts(linked, loads, monkeypatch):  # noqa: F811
    c, _, m = linked
    have(m, HOMERO)
    w, asked = m.worker, []

    def crowded(*_):  # alguien empieza a escuchar justo mientras se mira la memoria
        asked.append(1)
        m.heard = time.monotonic()
        return False

    monkeypatch.setattr(Mind, "crowded", crowded)
    m.load(HOMERO.id, background=False, keep=False, spare=True)
    assert asked and m.worker is w
    monkeypatch.setattr(Mind, "crowded", lambda *_: False)
    m.heard = -1e9
    say = {"text": "Hola.", "engine": HOMERO.id, "priority": 30}
    assert c.post("/api/speech", json=say).status_code == 200 and m.current() == HOMERO.id


def test_if_someone_wants_to_hear_it_meanwhile_it_is_read(linked, loads, monkeypatch):  # noqa: F811
    _, _, m = linked
    have(m, HOMERO)
    load, tries = m.load, []

    def late(engine, **k):
        tries.append(k["spare"])
        if len(tries) == 2:
            job.priority = 0
        return None if k["spare"] else load(engine, **k)

    monkeypatch.setattr(m, "load", late)
    with m.lock:
        job = m.submit("Hola.", HOMERO.id, {"id": "x"}, "es", 30)
    assert job.done.wait(3) and not job.error and tries == [True, True, False]


def test_it_closes_without_waiting_for_a_voice_that_loads(tmp_path, loads):
    SlowWorker.go.clear()
    m = Manager(Store(tmp_path))
    have(m, HOMERO)
    m.load(HOMERO.id)
    assert until(lambda: m.starting)
    start = time.monotonic()
    m.shutdown()
    assert time.monotonic() - start < 2 and not m.worker
    # Y después ya no empieza nada.
    with pytest.raises(EngineError):
        m.load(HOMERO.id, background=False)
    assert not m.worker


@unix
def test_leaving_one_does_not_make_the_next_wait_nor_stops_it(real, monkeypatch):
    c, _, m, minds = real
    small(m)
    slow = m.dir(HERMES) / "bin" / "llama-server"
    slow.write_text(LLAMA.format(python=sys.executable, slow=30))
    arrived, release, launch = threading.Event(), threading.Event(), Mind._launch
    monkeypatch.setattr(Mind, "_launch", lambda *a: arrived.set() or release.wait(5) and launch(*a))
    c.post("/api/text/libro", json={"lang": "en", "blocks": book(1, 1), "how": "turn"})
    assert arrived.wait(3)
    c.post("/api/text/otro", json={"lang": "en", "blocks": book(1, 1), "how": "small"})
    c.request("DELETE", "/api/text/libro")
    release.set()
    start = time.monotonic()
    assert gather(c, "otro")[1]["over"] and time.monotonic() - start < 4


def test_the_voice_is_not_taken_away_in_the_middle_of_a_sentence(linked):  # noqa: F811
    c, _, m = linked
    w = m.worker
    w.gate.clear()
    job = m.submit("Hola.", w.spec.id, {"id": "x"}, "es", 0)
    assert until(lambda: w.calls)
    r = c.post(f"/api/engines/{w.spec.id}/unload")
    assert r.status_code >= 400 and "reading right now" in r.text and m.worker is w
    w.gate.set()
    assert job.done.wait(2) and not job.error
    assert until(lambda: not m.speaking)
    assert c.post(f"/api/engines/{w.spec.id}/unload").status_code == 200 and m.worker is None


def test_a_download_cancelled_while_paused_makes_nothing(linked):  # noqa: F811
    c, _, m = linked
    c.post("/api/card", json={"paused": True})
    lines = [["uno", "Hola.", 0], ["dos", "Adiós.", 0]]
    assert c.post("/api/batch/a", json={"lang": "es", "lines": lines}).status_code == 200
    time.sleep(0.1)
    c.request("DELETE", "/api/batch/a")
    time.sleep(0.2)
    assert not m.worker.calls


def test_a_voice_without_card_bothers_nobody(linked, monkeypatch):  # noqa: F811
    c, _, m = linked
    have(m, HERMES)
    see(monkeypatch, Gpu("portátil", "cuda", 8188, 600, vulkan=True))
    assert m.current() == "kokoro" and c.get("/api/plan/cast").json()["fits"]


def test_a_voice_does_not_fit_if_others_use_the_card(linked, monkeypatch):  # noqa: F811
    c, _, m = linked
    have(m, HOMERO)
    see(monkeypatch, Gpu("portátil", "cuda", 8188, 7400, vulkan=True))
    j = c.get("/api/plan/voice?engine=qwen").json()
    assert not j["fits"] and j["why"] == "others"


def test_an_engine_counts_as_it_was_installed(linked, monkeypatch):  # noqa: F811
    c, store, m = linked
    have(m, HOMERO, HERMES)
    (m.dir(HOMERO) / "ready.json").write_text('{"torch": true}')
    store.update(engine=HOMERO.id)
    m.worker = FakeWorker(HOMERO)
    monkeypatch.setattr(registry, "with_torch", lambda _: False)
    see(monkeypatch, Gpu("torre", "cuda", 12288, 3200, vulkan=True), used=3200)
    assert m.describe([HOMERO])[0]["vram_mb"] == m.vram(HOMERO) == HOMERO.torch.vram_mb
    assert not c.get("/api/plan/cast").json()["fits"]
