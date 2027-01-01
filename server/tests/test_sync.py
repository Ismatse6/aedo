"""Lo que va de un dispositivo a otro de la misma persona: posición, marcadores y notas."""

import time
from hashlib import sha256

import pytest
from starlette.testclient import TestClient
from test_server import a_book, linked, server, someone_else  # noqa: F401

from aedo_server import app as app_module
from aedo_server import sync
from aedo_server.engines import Manager
from aedo_server.sync import Sync

A, B = "a" * 32, "b" * 32


def now():
    return int(time.time() * 1000)


def stop(chapter=0, block=0, at=None, progress=0.5, **more):
    return {"chapter": chapter, "block": block, "from": 0, "at": at or now(), "progress": progress, **more}


def mark(i, at=None):
    return {"id": i, "chapter": 0, "block": 1, "from": 2, "at": at or now() - 5000}


def note(i, text="algo", at=None, **more):
    return {"id": i, "text": text, "at": at or now() - 5000, **more}


def swap(c, h=None, books=None, want=None, since=0, group=None):
    r = c.post("/api/sync/books", json={"books": books or {}, "want": want or [], "since": since, "group": group}, headers=h)
    assert r.status_code == 200, r.text
    return r.json()


def device(c, h):
    return next(d["id"] for d in c.get("/api/devices", headers=h).json()["devices"] if d["me"])


@pytest.fixture
def two(linked):  # noqa: F811
    """Un móvil y una tableta de la misma persona."""
    c, store, _ = linked
    other = someone_else(store, "tableta")
    assert c.post("/api/sync", json={"on": True}).json()["state"] == "on"
    (group,) = c.get("/api/sync", headers=other).json()["groups"]
    assert [d["name"] for d in group["devices"]] == ["prueba"]
    assert c.post("/api/sync", json={"on": True, "join": group["id"]}, headers=other).json()["state"] == "waiting"
    return c, other, store


@pytest.fixture
def both(two):
    c, other, store = two
    (ask,) = c.get("/api/info").json()["sync"]["asks"]
    assert ask["name"] == "tableta"
    assert c.post("/api/sync", json={"device": ask["device"], "yes": True}).status_code == 200
    return c, other, store


def test_nothing_is_kept_until_it_is_turned_on(linked):  # noqa: F811
    c, *_ = linked
    assert c.get("/api/info").json()["sync"] == {"state": "off"}
    assert c.post("/api/sync/books", json={"books": {A: {"stop": stop()}}}).status_code == 409


def test_a_new_device_waits_until_another_one_accepts_it(two):
    c, other, store = two
    swap(c, books={A: {"notes": [note("n1", "secreto")]}})
    assert c.post("/api/sync/books", json={}, headers=other).status_code == 409
    # No se acepta a sí mismo, ni lo acepta quien no está dentro.
    me = device(c, other)
    assert c.post("/api/sync", json={"device": me, "yes": True}, headers=other).status_code == 404
    stranger = someone_else(store, "vecino")
    c.post("/api/sync", json={"on": True}, headers=stranger)
    assert c.post("/api/sync", json={"device": me, "yes": True}, headers=stranger).status_code == 404
    assert swap(c, stranger)["books"] == {}
    assert c.post("/api/sync", json={"device": me, "yes": False}).status_code == 200
    assert c.get("/api/info", headers=other).json()["sync"] == {"state": "off"}


def test_the_last_place_wins_and_says_from_where(both):
    c, other, _ = both
    swap(c, books={A: {"stop": stop(1, 2, at=now() - 9000)}})
    swap(c, other, books={A: {"stop": stop(3, 4, at=now() - 20000)}})
    got = swap(c, other)["books"][A]["stop"]
    assert (got["chapter"], got["by"]) == (1, "prueba")
    swap(c, other, books={A: {"stop": stop(5, 0, done=now())}})
    got = swap(c)["books"][A]["stop"]
    assert got["chapter"] == 5 and got["by"] == "tableta" and got["done"]


def test_without_knowing_when_the_furthest_place_wins(both):
    c, other, _ = both
    swap(c, books={A: {"stop": stop(6, at=now() - 90000, progress=0.6, old=True)}})
    swap(c, other, books={A: {"stop": stop(1, at=now(), progress=0.1, old=True)}})
    assert swap(c, other)["books"][A]["stop"]["chapter"] == 6
    swap(c, other, books={A: {"stop": stop(2, at=now() - 99000, progress=0.2)}})
    assert swap(c)["books"][A]["stop"]["chapter"] == 2


def test_a_clock_ahead_does_not_win_for_ever(both):
    c, other, _ = both
    swap(c, books={A: {"stop": stop(1, at=now() + 10**9)}})
    time.sleep(0.01)
    swap(c, other, books={A: {"stop": stop(2)}})
    assert swap(c)["books"][A]["stop"]["chapter"] == 2


def test_marks_and_notes_are_put_together_and_what_is_gone_does_not_come_back(both):
    c, other, _ = both
    swap(c, books={A: {"marks": [mark("m1")], "notes": [note("n1")]}})
    swap(c, other, books={A: {"marks": [mark("m2")], "notes": [note("n2")]}})
    got = swap(c)["books"][A]
    assert {m["id"] for m in got["marks"]} == {"m1", "m2"} and {n["id"] for n in got["notes"]} == {"n1", "n2"}
    swap(c, books={A: {"gone": {"m1": now(), "n2": now()}}})
    swap(c, other, books={A: {"marks": [mark("m1"), mark("m2")], "notes": [note("n2")]}})
    got = swap(c, other)["books"][A]
    assert [m["id"] for m in got["marks"]] == ["m2"] and [n["id"] for n in got["notes"]] == ["n1"]
    assert got["gone"].keys() == {"m1", "n2"}
    # Deshacer el borrado, o escribir después en otro sitio, sí la devuelve.
    time.sleep(0.01)
    swap(c, other, books={A: {"notes": [note("n2", "otra vez", edited=now())]}})
    assert {n["id"] for n in swap(c)["books"][A]["notes"]} == {"n1", "n2"}


def test_the_last_version_of_a_note_stays(both):
    c, other, _ = both
    swap(c, books={A: {"notes": [note("n1", "nuevo", edited=now() - 100)]}})
    swap(c, other, books={A: {"notes": [note("n1", "viejo", edited=now() - 3000)]}})
    assert swap(c, other)["books"][A]["notes"][0]["text"] == "nuevo"


def test_only_what_is_new_travels(both, monkeypatch):
    c, other, _ = both
    first = swap(c, books={A: {"stop": stop()}})
    assert first["books"] == {}  # lo que uno acaba de traer no vuelve
    before = c.get("/api/info").json()
    swap(c, other, books={B: {"stop": stop()}})
    assert c.get("/api/info").json()["sync"]["rev"] > before["sync"]["rev"]
    assert c.get("/api/info").json()["changes"] != before["changes"]
    got = swap(c, since=first["rev"], group=first["group"])
    assert got["books"].keys() == {B}
    assert swap(c, since=got["rev"], group=got["group"])["books"] == {}
    # Un libro recién añadido pide lo suyo, aunque sea de antes.
    assert swap(c, since=got["rev"], group=got["group"], want=[A])["books"].keys() == {A}
    assert swap(c, since=got["rev"])["books"].keys() == {A, B}
    # Lo de otro grupo no entra en este.
    assert c.post("/api/sync/books", json={"books": {B: {"stop": stop(9)}}, "group": "otro"}).status_code == 409
    # A trozos si son muchos, sin perder ninguno.
    monkeypatch.setattr(sync, "BATCH", 1)
    one = swap(c, other)
    assert one["more"] and len(one["books"]) == 1
    two = swap(c, other, since=one["rev"], group=one["group"])
    assert not two["more"] and one["books"].keys() | two["books"].keys() == {A, B}


def test_my_own_changes_do_not_wake_me(both):
    c, other, _ = both
    before = [c.get("/api/info", headers=h).json()["changes"] for h in (None, other)]
    swap(c, books={A: {"stop": stop()}})
    after = [c.get("/api/info", headers=h).json()["changes"] for h in (None, other)]
    assert before[0] == after[0] and before[1] != after[1]


def test_it_is_still_there_after_a_restart(both):
    c, _, store = both
    swap(c, books={A: {"stop": stop(4), "notes": [note("n1")]}})
    again = Sync(store.root)
    got = again.swap(me := device(c, None), again.peers(me)["group"], {}, [], 0)["books"][A]
    assert got["stop"]["chapter"] == 4 and got["notes"][0]["id"] == "n1"
    assert (store.root / "sync").stat().st_mode & 0o077 == 0


def test_the_last_one_out_takes_everything(both):
    c, other, store = both
    swap(c, books={A: {"notes": [note("n1")]}})
    c.post("/api/sync", json={"on": False})
    assert swap(c, other)["books"].keys() == {A}
    c.delete(f"/api/devices/{device(c, other)}")
    c.get("/api/info")
    for _ in range(50):
        if not list((store.root / "sync").glob("*/*")):
            break
        time.sleep(0.02)
    assert not [p for p in (store.root / "sync").iterdir() if p.is_dir()]
    assert "algo" not in "".join(p.read_text() for p in (store.root / "sync").iterdir())


@pytest.mark.parametrize(
    "bad",
    [
        {"x": 1},
        {A: 3},
        {"../../config": {"stop": stop()}},
        {
            A: {
                "stop": {"chapter": "1"},
                "marks": [3, {}],
                "notes": [None, {"id": 1}, {"open": True}, {"open": True, "id": []}],
                "gone": {"../x": 1, "m": "a"},
            }
        },
        {A: {"stop": stop(at=float("1e300"))}},
        {
            A: {"shut": {"n": 1}, "notes": [{"id": "n", "at": "hoy", "text": "x", "shown": "ayer", "edited": []}]},
            B: {"shut": [3]},
        },
    ],
)
def test_nonsense_is_left_out(both, bad):
    c, *_ = both
    assert swap(c, books=bad)["books"] == {}
    assert swap(c)["books"] in ({}, {A: {}})


def test_strangers_do_not_sync(both):
    c, other, _ = both
    swap(c, books={A: {"notes": [note("n1")]}})
    c.post("/api/use", json={"use": "anonymous"})
    assert "sync" not in c.get("/api/info").json()
    assert c.post("/api/sync/books", json={}, headers=other).status_code == 409


def test_in_a_family_it_is_between_the_confirmed_devices_of_a_person(linked):  # noqa: F811
    c, store, _ = linked
    c.post("/api/use", json={"use": "family"})
    assert c.post("/api/sync", json={"on": True}).status_code == 409
    ana = c.post("/api/family", json={"name": "Ana", "me": True}).json()["id"]
    assert c.post("/api/sync", json={"on": True}).json()["state"] == "on"
    swap(c, books={A: {"notes": [note("n1", "secreto")]}})
    tablet, luis = someone_else(store, "tableta"), someone_else(store, "luis")
    c.post("/api/family", json={"name": "Luis", "me": True}, headers=luis)
    assert c.post("/api/sync", json={"on": True}, headers=luis).json()["groups"] == []
    assert swap(c, luis)["books"] == {}
    # Dice ser Ana, pero todavía no lo ha confirmado nadie.
    c.post("/api/family/me", json={"id": ana}, headers=tablet)
    assert c.post("/api/sync", json={"on": True}, headers=tablet).json()["state"] == "waiting"
    assert c.post("/api/sync/books", json={}, headers=tablet).status_code == 409
    c.post("/api/family/sure", json={"device": device(c, tablet), "yes": True})
    assert c.get("/api/info", headers=tablet).json()["sync"]["state"] == "on"
    assert swap(c, tablet)["books"][A]["notes"][0]["text"] == "secreto"
    # Ahora la usa Luis: lo de Ana deja de verse, y no se activa solo para él.
    luis_id = c.get("/api/family", headers=luis).json()["me"]
    c.post("/api/family/me", json={"id": luis_id}, headers=tablet)
    assert c.get("/api/info", headers=tablet).json()["sync"] == {"state": "off"}


def test_a_note_closed_on_one_device_is_closed_for_everyone_at_once(both):
    c, other, store = both
    reader = someone_else(store, "lector")
    book = c.post("/api/library", json=a_book()).json()["id"]
    url = f"/api/library/{book}/notes"
    opened = note("n1", "a la vista", edited=now() - 1000)
    swap(c, books={book: {"notes": [{**opened, "open": True}]}})
    c.post(url, json={"name": "Ana", "notes": [opened]})
    c.post(url, json={"name": "Ana", "notes": [opened]}, headers=other)
    # La traen los dos, pero es una.
    assert [n["id"] for n in c.get(url, headers=reader).json()["notes"]] == ["n1"]
    assert c.get(url).json()["notes"] == []
    swap(c, other, books={book: {"notes": [{**opened, "shown": now() - 500}]}})
    assert c.get(url, headers=reader).json()["notes"] == []
    # El que no se ha enterado la vuelve a traer, y no vale.
    c.post(url, json={"name": "Ana", "notes": [opened]})
    assert c.get(url, headers=reader).json()["notes"] == []
    c.post(url, json={"name": "Ana", "notes": [{**opened, "shown": now()}]})
    assert len(c.get(url, headers=reader).json()["notes"]) == 1


def test_there_is_a_limit(both, monkeypatch):
    c, *_ = both
    swap(c, books={A: {"notes": [note("n1")]}})
    monkeypatch.setattr(sync, "SIZE", 10)
    assert c.post("/api/sync/books", json={"books": {B: {"stop": stop()}}}).status_code == 507


def test_nobody_hides_the_note_of_another_with_the_same_name(both):
    c, _, store = both
    reader, rude = someone_else(store, "lector"), someone_else(store, "otro")
    url = f"/api/library/{c.post('/api/library', json=a_book()).json()['id']}/notes"
    c.post(url, json={"name": "Ana", "notes": [note("n1", "la mía")]})
    c.post(url, json={"name": "Otro", "notes": [note("n1", "la suya", edited=now())]}, headers=rude)
    assert {n["text"] for n in c.get(url, headers=reader).json()["notes"]} == {"la mía", "la suya"}


def test_what_does_not_fit_is_said_and_nothing_is_lost(both, monkeypatch):
    c, other, _ = both
    swap(c, books={A: {"marks": [mark("m1"), mark("m2")]}})
    monkeypatch.setattr(sync, "MARKS", 2)
    got = swap(c, other, books={A: {"marks": [mark("m3")]}, B: {"marks": [mark("m4")]}})
    assert got["over"] == [A]
    assert {m["id"] for m in swap(c)["books"][A]["marks"]} == {"m1", "m2"} and B in swap(c)["books"]
    # Quitar uno hace sitio.
    assert swap(c, other, books={A: {"marks": [mark("m3")], "gone": {"m1": now()}}})["over"] == []
    monkeypatch.setattr(sync, "TEXT", 10)
    assert swap(c, books={A: {"notes": [note("n1", "x" * 11)]}})["over"] == [A]
    # Lo que llega vacío por ser demasiado grande no se da por guardado.
    assert c.post("/api/sync/books", json={"want": []}).status_code == 413


def test_a_book_that_was_asked_for_is_not_forgotten_when_there_are_many(both, monkeypatch):
    c, other, _ = both
    first = swap(c, books={A: {"stop": stop()}, B: {"stop": stop()}})
    monkeypatch.setattr(sync, "BATCH", 1)
    got = swap(c, other, want=[A, B], since=first["rev"], group=first["group"])
    assert len(got["books"]) == 1 and {*got["books"], *got["left"]} == {A, B}


def test_closing_a_note_makes_room_even_when_there_is_none(both, monkeypatch):
    c, other, store = both
    reader = someone_else(store, "lector")
    book = c.post("/api/library", json=a_book()).json()["id"]
    url, opened = f"/api/library/{book}/notes", note("n1", "a la vista", edited=now() - 1000)
    swap(c, books={book: {"notes": [{**opened, "open": True}]}})
    c.post(url, json={"name": "Ana", "notes": [opened]})
    monkeypatch.setattr(sync, "SIZE", 10)
    # Lo demás no cabe, pero la nota deja de verse.
    books = {B: {"stop": stop()}, book: {"notes": [{**opened, "shown": now() - 500}]}}
    assert c.post("/api/sync/books", json={"books": books}, headers=other).status_code == 507
    assert c.get(url, headers=reader).json()["notes"] == []


def test_a_note_is_closed_even_if_its_device_no_longer_syncs_or_could_not_be_told(both, monkeypatch):
    c, other, store = both
    reader = someone_else(store, "lector")
    book = c.post("/api/library", json=a_book()).json()["id"]
    url, opened = f"/api/library/{book}/notes", note("n1", "a la vista", edited=now() - 1000)
    swap(c, books={book: {"notes": [{**opened, "open": True}]}})
    c.post(url, json={"name": "Ana", "notes": [opened]})
    swap(c, other)
    c.post("/api/sync", json={"on": False})
    # Algo falla justo al retirarla: tampoco se enseña.
    monkeypatch.setattr("aedo_server.shelf.Shelf.hush", lambda *_: None)
    swap(c, other, books={book: {"notes": [{**opened, "shown": now() - 500}]}})
    assert c.get(url, headers=reader).json()["notes"] == []
    c.post(url, json={"name": "Ana", "notes": [opened]})
    assert c.get(url, headers=reader).json()["notes"] == []


def a_family(c, store):
    """Ana con un móvil y una tableta que se sincronizan, y Luis."""
    c.post("/api/use", json={"use": "family"})
    ana = c.post("/api/family", json={"name": "Ana", "me": True}).json()["id"]
    c.post("/api/sync", json={"on": True})
    tablet, luis = someone_else(store, "tableta"), someone_else(store, "luis")
    c.post("/api/family", json={"name": "Luis", "me": True}, headers=luis)
    c.post("/api/family/me", json={"id": ana}, headers=tablet)
    c.post("/api/sync", json={"on": True}, headers=tablet)
    return ana, tablet, luis


def test_a_closed_note_does_not_come_back_to_the_profile(linked):  # noqa: F811
    c, store, _ = linked
    ana, tablet, luis = a_family(c, store)
    c.post("/api/family/sure", json={"device": device(c, tablet), "yes": True})
    c.get("/api/info")
    opened = note("n1", "a la vista", edited=now() - 1000)
    shown = {"books": [{"title": "La Odisea", "notes": [opened]}]}
    swap(c, books={A: {"notes": [{**opened, "open": True}]}})
    c.post("/api/family/show", json=shown, headers=tablet)
    assert len(c.get(f"/api/family/{ana}", headers=luis).json()["notes"]) == 1
    swap(c, books={A: {"notes": [{**opened, "shown": now() - 500}]}})
    assert c.get(f"/api/family/{ana}", headers=luis).json()["notes"] == []
    # La tableta todavía no se ha enterado.
    c.post("/api/family/show", json=shown, headers=tablet)
    assert c.get(f"/api/family/{ana}", headers=luis).json()["notes"] == []


def test_who_is_not_confirmed_does_not_count(linked):  # noqa: F811
    c, store, _ = linked
    _, tablet, _ = a_family(c, store)
    swap(c, books={A: {"notes": [note("n1", "secreto")]}})
    assert [d["name"] for d in c.get("/api/sync").json()["devices"]] == ["prueba"]
    assert c.get("/api/info").json()["sync"]["asks"] == []
    assert c.post("/api/sync", json={"device": device(c, tablet), "yes": True}).status_code == 404
    # Al irse el único confirmado se borra todo, y quien esperaba sigue esperando.
    c.post("/api/sync", json={"on": False})
    time.sleep(0.1)
    assert not list((store.root / "sync").glob("*/*.json"))
    assert c.get("/api/info", headers=tablet).json()["sync"]["state"] == "waiting"
    c.post("/api/family/sure", json={"device": device(c, tablet), "yes": True})
    assert c.get("/api/info", headers=tablet).json()["sync"]["state"] == "on"
    assert swap(c, tablet)["books"] == {}


def test_a_request_on_its_way_does_not_reach_the_books_of_another_person(tmp_path):
    s = Sync(tmp_path)
    s.on("movil", "ana", sure=True)
    s.on("tableta", "luis", sure=True)
    luis, ana = s.peers("tableta")["group"], s.peers("movil")["group"]
    s.swap("tableta", luis, {A: {"notes": [note("n1", "de Luis")]}}, [], 0)
    # El móvil pasa a ser de Luis sin que nadie lo haya confirmado, con una petición a medias.
    s.tidy({"movil", "tableta"}, "family", {"movil": "luis", "tableta": "luis"}, {"tableta"})
    s.on("movil", "luis", sure=False)
    assert s.state("movil") == "waiting"
    assert s.swap("movil", ana, {}, [A], 0) == {} and s.swap("movil", luis, {}, [A], 0) == {}


def test_correcting_a_note_does_not_open_it_again(both):
    c, other, _ = both
    opened = note("n1", "a la vista", at=now() - 9000)
    swap(c, books={A: {"notes": [{**opened, "open": True}]}})
    swap(c, books={A: {"notes": [{**opened, "shown": now() - 5000}]}})
    # La tableta no sabía que estaba cerrada, y corrige después una palabra.
    fixed = {**opened, "open": True, "text": "corregida", "edited": now() - 1000, "base": opened["at"]}
    # Y se entera enseguida, sin esperar a que otro toque algo.
    (got,) = swap(c, other, books={A: {"notes": [fixed]}}, since=10**9)["books"][A]["notes"]
    assert got["text"] == "corregida" and "open" not in got and got["shown"] > opened["at"]
    (got,) = swap(c)["books"][A]["notes"]
    assert got["text"] == "corregida" and "open" not in got


def test_a_note_that_was_deleted_restored_and_closed_is_still_closed(tmp_path):
    s = Sync(tmp_path)
    s.on("movil", None)
    g, t = s.peers("movil")["group"], now() - 9000
    n = note("n1", at=t)
    s.swap("movil", g, {A: {"notes": [{**n, "open": True}], "gone": {"n1": t + 10}}}, [], 0)
    s.swap("movil", g, {A: {"notes": [{**n, "open": True, "edited": t + 20, "shown": t + 20}]}}, [], 0)
    s.swap("movil", g, {A: {"notes": [{**n, "edited": t + 20, "shown": t + 30}]}}, [], 0)
    assert s.fresh("movil", [{**n, "edited": t + 20, "shown": t + 20}]) == []
    assert len(s.fresh("movil", [{**n, "edited": t + 20, "shown": t + 40}])) == 1


def test_what_was_closed_stays_closed_when_the_group_is_gone(both):
    c, other, store = both
    opened = note("n1", "a la vista", edited=now() - 1000)
    swap(c, books={A: {"notes": [{**opened, "open": True}]}})
    c.post("/api/sync", json={"on": False}, headers=other)
    swap(c, books={A: {"notes": [{**opened, "shown": now() - 500}]}})
    c.post("/api/sync", json={"on": False})
    s, tablet = Sync(store.root), device(c, other)
    assert s.groups == {} and s.fresh(tablet, [opened]) == []
    assert len(s.fresh(tablet, [{**opened, "shown": now()}])) == 1


def test_a_note_is_closed_even_if_the_rest_of_the_book_does_not_fit(both, monkeypatch):
    c, other, _ = both
    opened = note("n1", "a la vista", edited=now() - 1000)
    swap(c, books={A: {"notes": [{**opened, "open": True}]}})
    monkeypatch.setattr(sync, "TEXT", 20)
    got = swap(c, other, books={A: {"notes": [{**opened, "shown": now() - 500}, note("n2", "x" * 30)]}})
    assert got["over"] == [A]
    (left,) = swap(c)["books"][A]["notes"]
    assert left["id"] == "n1" and "open" not in left


def test_a_disk_that_fails_does_not_erase_what_there_was(both, monkeypatch):
    c, *_ = both
    swap(c, books={A: {"notes": [note("n1")]}})

    def broken(*_):
        raise OSError("disco")

    with monkeypatch.context() as m:
        m.setattr(Sync, "_read", broken)
        assert c.post("/api/sync/books", json={"books": {A: {"stop": stop()}}}).status_code == 503
    assert swap(c)["books"][A]["notes"][0]["id"] == "n1"


def test_editing_a_note_that_was_deleted_brings_it_back_only_for_me(tmp_path):
    s = Sync(tmp_path)
    s.on("movil", None)
    g, t = s.peers("movil")["group"], now() - 9000
    n = {**note("n1", at=t), "open": True}
    s.swap("movil", g, {A: {"notes": [n]}}, [], 0)
    s.swap("movil", g, {A: {"notes": [{**n, "open": False, "shown": t + 50}]}}, [], 0)
    s.swap("movil", g, {A: {"gone": {"n1": t + 40}}}, [], 0)
    # Otro la corrige sin saber que se ha borrado, ni que antes se había cerrado.
    fixed = {**n, "text": "corregida", "edited": t + 90, "shown": t + 45, "base": t}
    (got,) = s.swap("movil", g, {A: {"notes": [fixed]}}, [], 0)["books"][A]["notes"]
    assert got["text"] == "corregida" and "open" not in got
    assert s.fresh("movil", [{k: v for k, v in fixed.items() if k != "open"}]) == []
    # Volver a abrirla a propósito sí vale.
    (got,) = s.swap("movil", g, {A: {"notes": [{**fixed, "shown": t + 95}]}}, [A], 0)["books"][A]["notes"]
    assert got["open"]


def test_what_was_closed_in_a_group_stays_closed_in_the_next_one(both):
    c, other, store = both
    opened = note("n1", "a la vista", edited=now() - 1000)
    swap(c, books={A: {"notes": [{**opened, "open": True}]}})
    c.post("/api/sync", json={"on": False}, headers=other)
    swap(c, books={A: {"notes": [{**opened, "shown": now() - 500}]}})
    c.post("/api/sync", json={"on": False})
    # La tableta no se enteró, y empieza de nuevo con un tercero, que la enseñaría.
    third = someone_else(store, "portátil")
    c.post("/api/sync", json={"on": True}, headers=other)
    (got,) = swap(c, other, books={A: {"notes": [{**opened, "open": True}]}})["books"][A]["notes"]
    assert "open" not in got
    group = c.get("/api/sync", headers=third).json()["groups"][0]["id"]
    c.post("/api/sync", json={"on": True, "join": group}, headers=third)
    c.post("/api/sync", json={"device": device(c, third), "yes": True}, headers=other)
    assert "open" not in swap(c, third)["books"][A]["notes"][0]
    assert Sync(store.root).fresh(device(c, third), [opened]) == []


@pytest.mark.parametrize("order", [(0, 1, 2), (2, 1, 0), (1, 2, 0), (2, 0, 1)])
def test_no_text_is_lost_whatever_the_order_in_which_they_connect(tmp_path, order):
    s = Sync(tmp_path)
    s.on("d0", None)
    g, t = s.peers("d0")["group"], now() - 9000
    s.swap("d0", g, {A: {"notes": [note("n1", "primera", at=t)]}}, [], 0)
    for d in ("d1", "d2"):
        s.on(d, None, g)
        s.confirm("d0", d, True)
    for i in order:
        n = note("n1", f"versión {i}", at=t, edited=t + 10 * (i + 1), base=t)
        # Repetirlo, porque la respuesta se perdió, no cambia nada.
        for _ in range(2):
            s.swap(f"d{i}", g, {A: {"notes": [n]}}, [], 0)
    got = {n["id"]: n["text"] for n in s.swap("d0", g, {}, [A], 0)["books"][A]["notes"]}
    assert got.pop("n1") == "versión 2"
    assert sorted(got.values()) == ["versión 0", "versión 1"]
    assert got.keys() == {sha256(f"n1:{t + 10 * k}".encode()).hexdigest()[:32] for k in (1, 2)}


def test_correcting_twice_before_hearing_back_is_not_a_conflict(tmp_path):
    s = Sync(tmp_path)
    s.on("movil", None)
    g, t = s.peers("movil")["group"], now() - 9000
    for i in range(3):
        s.swap(
            "movil", g, {A: {"notes": [note("n1", f"versión {i}", at=t, edited=t + i, base=t, trail=[*range(t, t + i)])]}}, [], 0
        )
    assert [n["text"] for n in s.swap("movil", g, {}, [A], 0)["books"][A]["notes"]] == ["versión 2"]


def test_without_knowing_who_is_with_whom_nothing_is_touched(both):
    c, _, store = both
    swap(c, books={A: {"notes": [note("n1")]}})
    book = c.post("/api/library", json=a_book()).json()["id"]
    path, devices = store.root / "sync" / "groups.json", {d["id"] for d in c.get("/api/devices").json()["devices"]}
    good = path.read_text()
    path.write_text(good[:20])
    s = Sync(store.root)
    s.tidy(set(), "personal", {}, set())
    assert s.broken and s.fresh("x", [note("n1")]) == []
    assert list((store.root / "sync").glob("*/*.json")) and path.read_text() == good[:20]
    again = TestClient(
        app_module.create(store, Manager(store), web=store.root / "nada"), base_url="http://localhost:7333", headers=c.headers
    )
    assert "sync" not in again.get("/api/info").json()
    assert again.get("/api/sync").status_code == again.post("/api/sync/books", json={"books": {}}).status_code == 503
    assert again.post(f"/api/library/{book}/notes", json={"name": "Ana", "notes": []}).status_code == 503
    # En cuanto se puede leer, sigue por donde estaba.
    path.write_text(good)
    s.tidy(devices, "personal", {}, set())
    assert not s.broken and s.groups and s.books


def test_the_limit_counts_what_is_about_to_come_in(tmp_path, monkeypatch):
    s = Sync(tmp_path)
    s.on("movil", None)
    g = s.peers("movil")["group"]
    monkeypatch.setattr(sync, "SIZE", 2000)
    assert not s.swap("movil", g, {A: {"notes": [note("n1", "x" * 500)]}}, [], 0)["full"]
    assert s.swap("movil", g, {B: {"notes": [note("n1", "x" * 1900)]}}, [], 0)["full"]


@pytest.mark.parametrize("first", ["corregir", "borrar"])
def test_deleting_a_note_does_not_take_away_what_another_one_was_writing(tmp_path, first):
    s = Sync(tmp_path)
    s.on("movil", None)
    g, t = s.peers("movil")["group"], now() - 9000
    s.swap("movil", g, {A: {"notes": [{**note("n1", "primera", at=t), "open": True}]}}, [], 0)
    fix = {"notes": [{**note("n1", "corregida", at=t, edited=t + 20, base=t), "open": True}]}
    wipe = {"gone": {"n1": t + 30}, "wiped": {"n1": [t]}}
    for b in (fix, wipe) if first == "corregir" else (wipe, fix):
        s.swap("movil", g, {A: b}, [], 0)
    # Repetirlo, porque la respuesta se perdió, no la trae otra vez.
    (got,) = s.swap("movil", g, {A: fix}, [A], 0)["books"][A]["notes"]
    assert (got["id"], got["text"]) == (sha256(f"n1:{t + 20}".encode()).hexdigest()[:32], "corregida") and "open" not in got
    s.swap("movil", g, {A: {"gone": {got["id"]: now()}, "wiped": {got["id"]: [t + 20]}}}, [], 0)
    assert "notes" not in s.swap("movil", g, {A: fix}, [A], 0)["books"][A]


def test_what_was_known_when_it_was_deleted_does_not_come_back(tmp_path):
    s = Sync(tmp_path)
    s.on("movil", None)
    g, t = s.peers("movil")["group"], now() - 9000
    fix = {"notes": [note("n1", "corregida", at=t, edited=t + 20, base=t)]}
    s.swap("movil", g, {A: fix}, [], 0)
    s.swap("movil", g, {A: {"gone": {"n1": t + 30}, "wiped": {"n1": [t + 20]}}}, [], 0)
    assert "notes" not in s.swap("movil", g, {A: fix}, [A], 0)["books"][A]


def test_two_windows_of_the_same_device_do_not_step_on_each_other(tmp_path):
    s = Sync(tmp_path)
    s.on("movil", None)
    g, t = s.peers("movil")["group"], now() - 9000
    for n in (
        note("n1", "primera", at=t),
        note("n1", "una", at=t, edited=t + 10, base=t),
        note("n1", "otra", at=t, edited=t + 20, base=t),
    ):
        s.swap("movil", g, {A: {"notes": [n]}}, [], 0)
    assert sorted(n["text"] for n in s.swap("movil", g, {}, [A], 0)["books"][A]["notes"]) == ["otra", "una"]


def test_without_knowing_who_is_in_the_family_nothing_is_erased(linked):  # noqa: F811
    c, store, m = linked
    a_family(c, store)
    swap(c, books={A: {"notes": [note("n1")]}})
    path = store.root / "family.json"
    good = path.read_text()
    path.write_text(good[:20])
    again = TestClient(app_module.create(store, m, web=store.root / "nada"), base_url="http://localhost:7333", headers=c.headers)
    assert again.get("/api/info").json()["family"]["lost"]
    assert again.get("/api/family").status_code == 503
    assert path.read_text() == good[:20] and list((store.root / "sync").glob("*/*.json"))
    path.write_text(good)
    assert again.get("/api/info").json()["sync"]["state"] == "on"
    assert swap(again)["books"][A]["notes"][0]["id"] == "n1"


def test_deleting_my_own_correction_does_not_take_away_that_of_another(tmp_path):
    s = Sync(tmp_path)
    s.on("movil", None)
    g, t = s.peers("movil")["group"], now() - 9000
    s.swap("movil", g, {A: {"notes": [note("n1", "primera", at=t)]}}, [], 0)
    s.swap("movil", g, {A: {"notes": [note("n1", "la suya", at=t, edited=t + 20, base=t)]}}, [], 0)
    # Otro escribió la suya después, sin conexión, y la borró.
    s.swap("movil", g, {A: {"gone": {"n1": t + 40}, "wiped": {"n1": [t, t + 30]}}}, [], 0)
    assert [n["text"] for n in s.swap("movil", g, {}, [A], 0)["books"][A]["notes"]] == ["la suya"]


def test_deleting_after_many_corrections_still_knows_where_it_began(tmp_path):
    s = Sync(tmp_path)
    s.on("movil", None)
    g, t = s.peers("movil")["group"], now() - 9000
    s.swap("movil", g, {A: {"notes": [note("n1", "primera", at=t)]}}, [], 0)
    s.swap("movil", g, {A: {"notes": [note("n1", "la suya", at=t, edited=t + 1, base=t)]}}, [], 0)
    # Otro la corrigió muchas más veces de las que se recuerdan, sin conexión, y la borró.
    s.swap("movil", g, {A: {"gone": {"n1": t + 900}, "wiped": {"n1": [t, *range(t + 2, t + 2 + 2 * sync.SEEN)]}}}, [], 0)
    assert [n["text"] for n in s.swap("movil", g, {}, [A], 0)["books"][A]["notes"]] == ["la suya"]


def test_without_room_a_note_that_never_arrived_is_no_longer_read_either(tmp_path, monkeypatch):
    s = Sync(tmp_path)
    s.on("movil", None)
    g, t = s.peers("movil")["group"], now() - 9000
    monkeypatch.setattr(sync, "SIZE", 10)
    open_ = note("n1", "a la vista", at=t, open=True)
    assert s.swap("movil", g, {A: {"notes": [open_]}}, [], 0)["full"]
    assert [n["id"] for n in s.fresh("movil", [open_])] == ["n1"]
    # Aunque lo mande con todo lo que ya se sabía que había borrado, que no cuenta.
    monkeypatch.setattr(sync, "GONE", 3)
    s.swap("movil", g, {A: {"gone": {"x": t, "y": t}}}, [], 0)
    assert s.swap("movil", g, {A: {"stop": stop(), "gone": {"x": t, "y": t, "n1": t + 50}}}, [], 0)["full"]
    assert s.fresh("movil", [open_]) == []


@pytest.mark.parametrize("first", [0, 1])
def test_opening_a_note_does_not_show_a_later_text_that_was_written_for_oneself(tmp_path, first):
    s = Sync(tmp_path)
    s.on("movil", None)
    g, t = s.peers("movil")["group"], now() - 9000
    s.swap("movil", g, {A: {"notes": [note("n1", "primera", at=t)]}}, [], 0)
    opened = note("n1", "primera", at=t, shown=t + 90, open=True)
    private = note("n1", "lo que no quiero que lean", at=t, edited=t + 50, base=t)
    for n in (opened, private) if first else (private, opened):
        s.swap("movil", g, {A: {"notes": [n]}}, [], 0)
    (got,) = s.swap("movil", g, {}, [A], 0)["books"][A]["notes"]
    assert got["text"] == private["text"] and not got.get("open")
    # Y una vez que se ha visto, se puede abrir.
    s.swap("movil", g, {A: {"notes": [{**got, "open": True, "shown": t + 200}]}}, [], 0)
    assert s.swap("movil", g, {}, [A], 0)["books"][A]["notes"][0]["open"]
