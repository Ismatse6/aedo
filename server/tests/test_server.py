"""La API con un motor de mentira: comprueba permisos, enlace, cola y formatos."""

import itertools
import json
import re
import secrets
import socket
import sys
import threading
import time
from pathlib import Path
from types import SimpleNamespace

import numpy as np
import pytest
from starlette.testclient import TestClient

from aedo_server import app as app_module
from aedo_server import cli, config, extract, keys, news, ocr, registry, service, share, text, voices
from aedo_server.audio import encode, join, level, trim
from aedo_server.awake import LINGER, Awake
from aedo_server.config import OLD_SITE, SITE, Store
from aedo_server.engines import EngineError, Manager
from aedo_server.hardware import Gpu, parse_smi
from aedo_server.pairing import Pairing
from aedo_server.spoken import aloud, words


class FakeWorker:
    def __init__(self, spec):
        self.spec = spec
        self.proc = SimpleNamespace(pid=0)
        self.calls = []
        self.gate = threading.Event()
        self.gate.set()

    def alive(self):
        return True

    def close(self):
        pass

    def speak(self, t, voice, lang):
        self.calls.append((t, voice["id"], lang))
        self.gate.wait(5)
        if "falla" in t:
            raise EngineError("no puedo")
        x = 0.3 * np.sin(np.linspace(0, 900, 24000 // 2, dtype=np.float32))
        return x, 24000


@pytest.fixture
def server(tmp_path):
    store = Store(tmp_path)
    m = Manager(store)
    spec = registry.BY_ID["kokoro"]
    m.dir(spec).mkdir(parents=True)
    (m.dir(spec) / "ready.json").write_text("{}")
    m.worker = FakeWorker(spec)
    store.update(engine="kokoro")
    app = app_module.create(store, m, web=tmp_path / "nada")
    with TestClient(app, base_url="http://localhost:7333", client=("127.0.0.1", 5000)) as c:
        yield c, store, m


@pytest.fixture
def linked(server):
    c, store, m = server
    _, token = store.add_device("prueba")
    c.headers["Authorization"] = f"Bearer {token}"
    return c, store, m


def test_health_is_public(server):
    j = server[0].get("/api/health").json()
    assert j["app"] == "aedo" and j["local"] is True


@pytest.mark.parametrize("path", ["/api/info", "/api/voices", "/api/devices", "/v1/models", "/v1/audio/voices"])
def test_everything_else_needs_a_token(server, path):
    c = server[0]
    assert c.get(path).status_code == 401
    assert c.get(path, headers={"Authorization": "Bearer nada"}).status_code == 401


def test_posts_need_a_token(server):
    for path in ("/api/speech", "/api/extract", "/api/ocr", "/api/pair/new", "/api/engines/kokoro/remove", "/v1/audio/speech"):
        assert server[0].post(path, json={}).status_code == 401, path


def test_pairing_works_once(server):
    c, store, _ = server
    code = Pairing(store.root).new()
    r = c.post("/api/pair", json={"code": code.lower().replace("-", " "), "device": "Móvil"})
    assert r.status_code == 200
    assert c.get("/api/info", headers={"Authorization": f"Bearer {r.json()['token']}"}).status_code == 200
    assert c.post("/api/pair", json={"code": code}).status_code == 403
    assert store.read().devices[0].name == "Móvil"
    assert r.json()["token"] not in store.path.read_text()


def test_pairing_blocks_guessing(server, monkeypatch):
    async def quick(_):
        return None

    monkeypatch.setattr(app_module.asyncio, "sleep", quick)
    codes = [server[0].post("/api/pair", json={"code": f"AAAA{i:04}"}).status_code for i in range(14)]
    assert codes[0] == 403 and codes[-1] == 429


def test_expired_codes_do_not_work(tmp_path, monkeypatch):
    p = Pairing(tmp_path)
    code = p.new()
    now = time.time()
    monkeypatch.setattr(time, "time", lambda: now + 16 * 60)
    assert not p.redeem(code)


def test_local_pairing_only_from_this_computer(server):
    c = server[0]
    assert c.post("/api/pair/local", json={}).status_code == 200
    for site in (SITE, OLD_SITE):
        assert c.post("/api/pair/local", json={}, headers={"Origin": site}).status_code == 200
    bad = [
        {"Origin": "https://malo.example"},
        {"Origin": "null"},
        {"Host": "malo.example:7333"},
        {"Host": "192.168.1.5:7333"},
        {"X-Forwarded-For": "8.8.8.8"},
        {"CF-Connecting-IP": "8.8.8.8"},
        {"Tailscale-User-Login": "alguien"},
    ]
    for h in bad:
        assert c.post("/api/pair/local", json={}, headers=h).status_code == 403, h


def test_local_pairing_rejects_other_machines(server):
    app = server[0].app
    with_lan = TestClient(app, base_url="http://localhost:7333", client=("192.168.1.9", 5000))
    assert with_lan.post("/api/pair/local", json={}).status_code == 403


def test_speech(linked):
    c, _, m = linked
    r = c.post("/api/speech", json={"text": "Hola, mundo.", "voice": "ef_dora", "engine": "kokoro", "lang": "es"})
    assert r.status_code == 200 and r.headers["content-type"] == "audio/mpeg"
    assert r.content[:3] == b"ID3" or r.content[0] == 0xFF
    assert float(r.headers["x-aedo-duration"]) > 0.3
    c.post("/api/speech", json={"text": "Hola, mundo.", "voice": "ef_dora", "engine": "kokoro", "lang": "es"})
    assert len(m.worker.calls) == 1, "la segunda vez sale de la memoria"


def test_speech_pause(linked):
    c = linked[0]

    def seconds(pause):
        r = c.post("/api/speech", json={"text": "Hola, mundo.", "voice": "ef_dora", "engine": "kokoro", "pause": pause})
        return float(r.headers["x-aedo-duration"])

    base = seconds(0)
    assert seconds(0.5) == pytest.approx(base + 0.5, abs=0.01)
    assert seconds("mucho") == base
    assert seconds(99) == pytest.approx(base + 3, abs=0.01)


def test_answers_in_the_language_of_the_app(linked):
    c = linked[0]
    seen = {
        c.get("/api/info", headers={"accept-language": x}).json()["engines"][0]["description"][:6]
        for x in ("es-ES,es;q=0.9", "en-GB")
    }
    assert seen == {"La voz", "The mo"}
    bad = [c.post("/api/speech", json={}, headers={"accept-language": x}).json()["detail"] for x in ("es", "en")]
    assert bad == ["Falta el texto.", "The text is missing."]


def test_frees_the_card_when_nobody_listens(linked):
    c, store, m = linked
    m.worker.spec = registry.BY_ID["qwen"]
    assert not m._idle()
    m.used -= 61 * 60
    assert m._idle()
    store.update(idle_minutes=0)
    assert not m._idle()
    store.update(idle_minutes=30)
    with m.lock:
        m.wake.notify_all()
    for _ in range(50):
        if m.worker is None:
            break
        time.sleep(0.02)
    assert m.worker is None


def test_keeps_the_computer_awake_only_while_listening(monkeypatch):
    a, calls = Awake(), []
    monkeypatch.setattr(a, "_hold", lambda: (calls.append("hold"), setattr(a, "on", True)))
    now = time.monotonic()
    a.refresh(now)
    a.refresh(now)
    assert calls == ["hold"] and a.on
    a.refresh(now - LINGER - 1)
    assert not a.on


def test_scanned_pages(linked, monkeypatch):
    c, _, m = linked
    assert c.get("/api/info").json()["ocr"]["state"] == "available"
    assert "ocr" not in [e["id"] for e in c.get("/api/info").json()["engines"]]
    r = c.post("/api/ocr", content=b"x", headers={"accept-language": "es"})
    assert r.status_code == 500 and "escaneados" in r.json()["detail"]
    assert c.post("/api/ocr", content=b"").status_code == 400
    page = {"width": 10, "height": 20, "lines": [{"text": "Hola", "x": 1, "y": 2, "w": 3, "h": 4}]}
    monkeypatch.setattr(ocr.Reader, "read", lambda self, image: page if image == b"foto" else None)
    assert c.post("/api/ocr", content=b"foto").json() == page


def test_openai_api(linked):
    r = linked[0].post("/v1/audio/speech", json={"model": "tts-1", "input": "Hello", "voice": "alloy", "response_format": "wav"})
    assert r.status_code == 200 and r.content[:4] == b"RIFF"


@pytest.mark.parametrize("text", ["...", "* * *", "—\x00—"])
def test_speech_with_nothing_to_say_is_silence(linked, text):
    r = linked[0].post("/api/speech", json={"text": text})
    assert r.status_code == 200 and float(r.headers["X-Aedo-Duration"]) >= 0.2


def test_speech_with_absurd_numbers(linked):
    assert linked[0].post("/api/speech", content=b'{"text":"hola","pause":NaN,"priority":1e999}').status_code == 200


def test_clean():
    assert text.clean("a\ud800b \ud83d\ude00\x07") == "ab 😀"


def test_speech_errors(linked):
    c = linked[0]
    assert c.post("/api/speech", json={"text": "  "}).status_code == 400
    assert c.post("/api/speech", json={"text": "a" * 6000}).status_code == 413
    assert c.post("/api/speech", json={"text": "a", "format": "exe"}).status_code == 400
    assert c.post("/api/speech", content=b"[1,2").status_code == 400
    r = c.post("/api/speech", json={"text": "esto falla"})
    assert r.status_code == 500 and r.json()["detail"] == "no puedo"
    assert c.post("/api/speech", json={"text": "y esto no"}).status_code == 200


def test_unknown_voice_falls_back_to_language(linked):
    c, _, m = linked
    c.post("/api/speech", json={"text": "Bonjour", "voice": "demodoco", "engine": "qwen", "lang": "fr"})
    assert m.worker.calls[-1][1] == "ff_siwis"


def test_urgent_sentences_go_first(server):
    m = server[2]
    m.worker.gate.clear()
    v = {"id": "x"}
    first = m.submit("primera", "kokoro", v, "es", 5)
    time.sleep(0.1)
    late = [m.submit(f"luego {i}", "kokoro", v, "es", 9) for i in range(3)]
    dropped = m.submit("cancelada", "kokoro", v, "es", 1)
    m.abandon(dropped)
    urgent = m.submit("urgente", "kokoro", v, "es", 0)
    m.submit("luego 2", "kokoro", v, "es", 1)
    m.worker.gate.set()
    for j in (first, urgent, *late):
        assert j.done.wait(5)
    assert [c[0] for c in m.worker.calls] == ["primera", "urgente", "luego 2", "luego 0", "luego 1"]


def test_devices_can_be_removed(linked):
    c, store, _ = linked
    d = c.get("/api/devices").json()["devices"]
    assert d[0]["me"] and "token" not in d[0]
    assert c.delete(f"/api/devices/{d[0]['id']}").status_code == 200
    assert c.get("/api/devices").status_code == 401


def test_new_code_gives_a_qr(linked):
    j = linked[0].post("/api/pair/new").json()
    assert j["link"].endswith(j["code"]) and j["svg"].startswith("<svg")


def test_config_survives_and_is_private(tmp_path):
    a = Store(tmp_path)
    a.update(name="Torre")
    _, token = a.add_device("x")
    b = Store(tmp_path)
    assert b.read().name == "Torre" and b.find_token(token)
    b.remove_device(b.read().devices[0].id)
    assert a.find_token(token) is None, "el servidor en marcha ve el cambio hecho desde la línea de comandos"
    assert (tmp_path / "config.json").stat().st_mode & 0o077 == 0


@pytest.mark.parametrize(
    "url",
    [
        "http://127.0.0.1/", "http://localhost:7333/", "http://192.168.1.1/", "http://10.0.0.1/", "http://169.254.169.254/latest/",
        "http://[::1]/", "http://[::ffff:127.0.0.1]/", "http://0.0.0.0/", "http://100.64.0.1/", "file:///etc/passwd", "ftp://a.com",
        "http://user@8.8.8.8/", "http://2130706433/", "http://0x7f.1/", "nada", "", "http://a.com:99999/", "http://[::1/",
    ],
)  # fmt: skip
def test_extract_refuses_private_addresses(url):
    with pytest.raises(extract.FetchError):
        extract.fetch(url)


def test_engine_choice():
    def best(kind, mb):
        return registry.recommended(Gpu("x", kind, mb)).id

    assert best("cuda", 16384) == "qwen"
    assert best("cuda", 8188) == "qwen"
    assert best("cuda", 4096) == "qwen-small"
    assert best("cuda", 2048) == "kokoro"
    assert best("apple", 32768) == "qwen"
    assert best("apple", 8192) == "qwen-small"
    assert best("cpu", 0) == "kokoro"


def test_every_narrator_is_complete():
    ids = [v["id"] for v in voices.narrators()]
    assert len(set(ids)) == len(ids) >= 10
    for v in voices.narrators():
        from pathlib import Path

        assert Path(v["audio"]).stat().st_size > 50_000 and len(v["text"]) > 60 and v["description_en"]
    assert voices.find("qwen", "demodoco") and voices.find("qwen", "nadie") is None
    assert voices.default_voice("qwen", "en-GB") in ids
    assert voices.default_voice("qwen", "es") == voices.default_voice("qwen-small", "es-ES") == "demodoco"
    assert not {"caliope", "femio"} & set(ids)


def test_split_keeps_every_word():
    t = " ".join(f"Frase número {i}, con algo más de contenido para que ocupe." for i in range(40)) + " " + "palabra " * 120
    parts = text.split(t)
    assert all(len(p) <= 380 for p in parts)
    assert " ".join(parts).split() == t.split()
    assert text.split("  ") == []


def test_audio_finishing():
    sr = 24000
    tone = 0.02 * np.sin(np.linspace(0, 3000, sr, dtype=np.float32))
    x = np.concatenate([np.zeros(sr, np.float32), tone, np.zeros(2 * sr, np.float32)])
    y = trim(x, sr)
    assert 1.0 < len(y) / sr < 1.3
    z = level(y)
    assert np.abs(z).max() > np.abs(y).max() and np.abs(z).max() <= 1
    assert trim(np.zeros(sr, np.float32), sr).size == sr and level(np.zeros(0, np.float32)).size == 0
    assert len(join([y, y], sr)) > 2 * len(y)
    for fmt in ("mp3", "wav", "flac", "opus", "pcm"):
        assert len(encode(z, sr, fmt)) > 1000


def test_words():
    assert words(21) == "veintiuno"
    assert words(21, True) == "veintiún"
    assert words(2_300_451) == "dos millones trescientos mil cuatrocientos cincuenta y uno"


@pytest.mark.parametrize(
    ("written", "said"),
    [
        (
            "Costó 1.299,50 € y no 45 $.",
            "Costó mil doscientos noventa y nueve euros con cincuenta y no cuarenta y cinco dólares.",
        ),
        ("Hasta $12,500.", "Hasta doce mil quinientos dólares."),
        ("Son 3.000 M€, 1 € y 0,75 €.", "Son tres mil millones de euros, un euro y setenta y cinco céntimos."),
        ("Véase el art. 12, párr. 3, de la pág. 48.", "Véase el artículo 12, párrafo 3, de la página 48."),
        ("Vino la Dra. Pérez de EE. UU. Luego se fue.", "Vino la Doctora Pérez de Estados Unidos. Luego se fue."),
        ("S. M. Felipe VI y D. Juan, no Philip D. Murphy.", "Su Majestad Felipe VI y don Juan, no Philip D. Murphy."),
        ("Mide 3,5 km² y tarda 30 min.", "Mide 3,5 kilómetros cuadrados y tarda 30 minutos."),
        ("Bajó a −5 °C el 1.º de mayo.", "Bajó a menos 5 grados el primero de mayo."),
        ("Peras, etc., en el s. XVI a. C.", "Peras, etcétera, en el siglo dieciséis antes de Cristo."),
        ("En 1931 asistieron 2.350 personas a las 18:45.", "En 1931 asistieron 2350 personas a las 18:45."),
        ("CAPÍTULO IV", "CAPÍTULO cuarto"),
        ("Alfonso XIII e Isabel II, en los siglos XIX y XX.", "Alfonso trece e Isabel II, en los siglos diecinueve y veinte."),
        ("La parte civil, el libro civil y un acto vil.", "La parte civil, el libro civil y un acto vil."),
        ("Hasta 3 000 000 EUR o llame al 91 555 32 10.", "Hasta tres millones de euros o llame al 91 555 32 10."),
        ("El 1040-SR. Envía $100 millones y $20 mil.", "El 1040-SR. Envía cien millones de dólares y 20 mil dólares."),
        ("Fila 1 $33,100 y 550 550.", "Fila 1 treinta y tres mil cien dólares y 550 550."),
        ("La IP es 10.120.300.5 y el DVD, XL.", "La IP es 10.120.300.5 y el DVD, XL."),
    ],
)
def test_aloud(written, said):
    assert aloud(written, "es-ES") == said


def test_addresses_are_said_as_people_do():
    assert (
        aloud("Escríbeme a juan.gil@ejemplo.es para saber más.", "es")
        == "Escríbeme a juan punto gil arroba ejemplo punto es para saber más."
    )
    assert aloud("Más en https://www.aedo-voz.app/guia/.", "es") == "Más en aedo guion voz punto app barra guia."
    assert aloud("Write to joe_b@example.com.", "en") == "Write to joe underscore b at example dot com."


def test_aloud_in_other_languages():
    assert aloud("See Fig. 3, e.g. the table.", "en-US") == "See Figure 3, for example, the table."
    assert (
        aloud("Henry VIII, 14 April 1531, Chapter IV.", "en-GB") == "Henry the eighth, 14 April fifteen thirty-one, Chapter four."
    )
    assert (
        aloud("In 1905, £45 at −5 °C; 1900 people.", "en")
        == "In nineteen oh five, 45 pounds at minus 5 degrees Celsius; 1900 people."
    )
    assert aloud("The part I play in book ill-fated.", "en") == "The part I play in book ill-fated."
    assert aloud("Votaron 1.200.300 personas.", "es") == "Votaron un millón doscientos mil trescientos personas."
    assert aloud("Art. 5 kostet 3 €.", "de") == "Art. 5 kostet 3 €."


def test_torch_follows_the_driver():
    def build(line):
        g = parse_smi(line)
        return registry.recommended(g).id, registry.torch_packages(g)[-1]

    assert build("NVIDIA GeForce RTX 5080, 16303, 900, 591.44, 12.0") == ("qwen", "cu132")
    assert build("NVIDIA GeForce RTX 5080, 16303, 900, 572.16, 12.0") == ("qwen", "cu128")
    assert build("NVIDIA GeForce RTX 4070 Ti SUPER, 16376, 900, 550.120, 8.9") == ("qwen", "cu126")
    assert build("NVIDIA GeForce RTX 3060, 12288, 0, 595.10") == ("qwen", "cu132")
    assert build("NVIDIA GeForce GTX 1080, 8192, 0, 580.10, 6.1")[0] == "kokoro"
    assert build("NVIDIA GeForce RTX 3060, 12288, 0, 470.10, 8.6")[0] == "kokoro"
    assert "570" not in registry.problem(parse_smi("RTX 5080, 16303, 0, 566.10, 12.0"))
    assert parse_smi("[N/A]") is None


def test_every_brand_gets_the_natural_voice(monkeypatch):
    from aedo_server import hardware, vulkan

    lib = registry.File("https://x/lib", "lib", 1)
    monkeypatch.setattr(registry, "library", lambda: lib)

    def card(name, vendor, mb, kind="discrete"):
        return {"name": name, "vendor": vendor, "kind": kind, "api": [1, 3], "vram_mb": mb}

    def detect(cards, smi="", amd=()):
        monkeypatch.setattr(vulkan, "cards", lambda: cards)
        monkeypatch.setattr(hardware, "amd_memory", lambda: list(amd))
        monkeypatch.setattr(hardware, "_smi", lambda: "smi" if smi else None)
        monkeypatch.setattr(hardware, "run", lambda *a, **k: smi)
        monkeypatch.setattr(hardware, "cpu_name", lambda: "CPU")
        monkeypatch.setattr("platform.machine", lambda: "x86_64")
        g = hardware._detect()
        return g, registry.recommended(g).id

    # AMD, también cuando el procesador trae otra tarjeta integrada.
    g, best = detect(
        [card("AMD Radeon Graphics", 0x1002, 24000, "integrated"), card("AMD Radeon RX 7800 XT (RADV NAVI32)", 0x1002, 16368)]
    )
    assert (g.name, g.vram_total_mb, best) == ("AMD Radeon RX 7800 XT", 16368, "qwen")
    assert detect([card("Intel(R) Arc(TM) A380 Graphics", 0x8086, 6064)])[1] == "qwen"
    # Una integrada tiene mucha memoria, pero no fuerza suficiente.
    assert detect([card("Intel(R) UHD Graphics", 0x8086, 12000, "integrated")])[1] == "kokoro"
    # NVIDIA con Vulkan no depende de la versión de CUDA, tampoco si es antigua.
    g, best = detect([card("NVIDIA GeForce GTX 1080", 0x10DE, 8192)], "NVIDIA GeForce GTX 1080, 8192, 10, 470.10, 6.1\n")
    assert best == "qwen" and not registry.with_torch(g) and registry.problem(g) is None
    # Sin Vulkan, como en WSL, queda PyTorch.
    g, best = detect([], "NVIDIA GeForce RTX 4080, 16376, 10, 591.10, 8.9\n")
    assert best == "qwen" and registry.with_torch(g) and registry.needs(registry.BY_ID["qwen"], g)[1] > 10000
    g, best = detect([], amd=[(16368, 900)])
    assert best == "kokoro" and "Vulkan" in registry.problem(g)


def test_asks_vulkan_without_breaking():
    from aedo_server import vulkan

    assert isinstance(vulkan.cards(), list)


def test_library_is_checked_and_unpacked(tmp_path, monkeypatch):
    import hashlib
    import lzma

    import httpx

    from aedo_server import engines
    from aedo_server.config import Store

    packed = lzma.compress(b"biblioteca")
    files = {"/voz": b"modelo", "/codec": b"codec", "/lib": packed}
    monkeypatch.setattr(engines.httpx, "stream", lambda m, url, **k: httpx.Client(transport=httpx.MockTransport(lambda r: httpx.Response(200, content=files[r.url.path]))).stream(m, url))  # fmt: skip
    monkeypatch.setattr(engines.time, "sleep", lambda s: None)
    monkeypatch.setattr(engines.Manager, "_run", lambda *a, **k: None)
    monkeypatch.setattr(engines, "uv_bin", lambda: "uv")
    monkeypatch.setattr(engines, "gpu", lambda: Gpu("AMD", "vulkan", 16000, vulkan=True))
    spec = registry.BY_ID["qwen"]
    good = registry.File("https://x/lib", "lib.xz", len(packed), hashlib.sha256(packed).hexdigest())
    model = (registry.File("https://x/voz", "voz.gguf", 6), registry.File("https://x/codec", "codec.gguf", 5))
    monkeypatch.setitem(registry.BY_ID, "qwen", engines.registry.Spec(**{**spec.__dict__, "files": model}))
    m = engines.Manager(Store(tmp_path))
    try:
        monkeypatch.setattr(registry, "library", lambda: good)
        m.install("qwen", load=False, background=False)
        o = m.options(registry.BY_ID["qwen"])
        assert Path(o["library"]).read_bytes() == b"biblioteca" and m.script(registry.BY_ID["qwen"]).name == "qwen_ggml.py"
        # Al publicar otra, se cambia sola al cargar el motor. Si no se puede bajar, sigue la que hay.
        spec, files["/lib"] = registry.BY_ID["qwen"], lzma.compress(b"nueva")
        monkeypatch.setattr(registry, "library", lambda: registry.File(good.url, good.name, len(files["/lib"]), "0" * 64))
        m._refresh(spec)
        assert Path(o["library"]).read_bytes() == b"biblioteca"
        sha = hashlib.sha256(files["/lib"]).hexdigest()
        monkeypatch.setattr(registry, "library", lambda: registry.File(good.url, good.name, len(files["/lib"]), sha))
        m._refresh(spec)
        assert Path(o["library"]).read_bytes() == b"nueva"
        # Una biblioteca que no es la nuestra no se llega a cargar.
        m.remove("qwen")
        monkeypatch.setattr(registry, "library", lambda: registry.File(good.url, good.name, good.size, "0" * 64))
        with pytest.raises(engines.EngineError):
            m.install("qwen", load=False, background=False)
        assert not m.installed(registry.BY_ID["qwen"])
    finally:
        m.shutdown()


def test_setup_falls_back_to_a_lighter_engine(monkeypatch, capsys):
    import argparse

    from aedo_server import cli

    monkeypatch.setattr(cli, "gpu", lambda: Gpu("AMD", "vulkan", 16000, vulkan=True))
    monkeypatch.setattr(cli, "progress_install", lambda *a: None)
    manager = argparse.Namespace(installed=lambda spec: False)
    result = {}
    monkeypatch.setattr(cli, "try_voice", lambda m, spec: result[spec.id]() if callable(result[spec.id]) else result[spec.id])

    def run(engine=None):
        return cli.prepare(manager, registry.BY_ID[engine or "qwen"], argparse.Namespace(yes=True, engine=engine)).id

    def broken():
        raise EngineError("Se ha cerrado.")

    result.update({"qwen": 4.5, "qwen-small": 6.0, "kokoro": 9.0})
    assert run() == "qwen"
    result["qwen"] = 0.8  # va lento: cabe probar el pequeño
    assert run() == "qwen-small"
    result["qwen"] = broken  # se cierra: el pequeño usa el mismo programa
    assert run() == "kokoro"
    assert "Se ha cerrado" in capsys.readouterr().out
    assert run("qwen") == "qwen"  # quien pide un motor concreto se queda con él


@pytest.mark.parametrize(
    ("lang", "text", "said"),
    [
        ("es", "El λόγος y la φρόνησις.", "El lógos y la frónesis."),
        ("es", "ψυχή, οὐρανός, ἄγγελος, Ἀχιλλεύς", "psijé, uranós, ánguelos, Ajilleús"),
        ("en", "ὕβρις, Ὅμηρος, ψυχή", "hybris, Homeros, psyche"),
        ("es", "El ángulo α mide 2π y hay 10 Ω.", "El ángulo alfa mide 2 pi y hay 10 ohmios."),
        ("es", "ΔT y 5 μm", "ΔT y 5 μm"),
        ("ru", "слово λόγος", "слово λόγος"),
    ],
)
def test_griego(lang, text, said):
    assert aloud(text, lang) == said


def test_capitulos_solo_con_su_numero():
    said = {
        "I": "uno.",
        "IV.": "cuatro.",
        "XXIV.": "veinticuatro.",
        "II. El faro": "dos. El faro",
        "IV.- «La carta»": "cuatro. «La carta»",
    }
    said |= {t: t for t in ("I. Newton", "C", "L", "VI la luz.", "Vi.", "MI")}
    assert {t: aloud(t, "es") for t in said} == said
    assert aloud("XIV", "en") == "fourteen." and aloud("I am here.", "en") == "I am here."


# Encargos: un libro entero


def bundle(r):
    import json
    import struct

    n = struct.unpack(">I", r.content[:4])[0]
    head, data = json.loads(r.content[4 : 4 + n]), r.content[4 + n :]
    clips = []
    for key, size, seconds in head["items"]:
        clips.append((key, data[:size], seconds))
        data = data[size:]
    assert not data
    return head, clips


def order(c, texts, name="libro", **more):
    lines = [[f"k{i}", t, 0.5] for i, t in enumerate(texts)]
    return c.post(
        f"/api/batch/{name}", json={"engine": "kokoro", "voice": "ef_dora", "lang": "es", "tag": "v1", "lines": lines, **more}
    )


def collect(c, name="libro", start=0):
    """Todo el encargo, como lo recoge el móvil."""
    clips = []
    for _ in range(200):
        head, new = bundle(c.get(f"/api/batch/{name}/{start}"))
        clips += new
        start = head["next"]
        if head["error"] or start >= head["total"]:
            return head, clips
    raise AssertionError("no termina")


def test_a_batch_is_made_without_anyone_waiting(linked):
    c, store, m = linked
    assert c.get("/api/info").json()["batch"] is True
    assert order(c, [f"Frase número {i}." for i in range(8)]).json() == {"total": 8}
    until = time.time() + 5
    while len(m.worker.calls) < 8 and time.time() < until:
        time.sleep(0.02)
    head, clips = collect(c)
    assert head["tag"] == "v1" and [k for k, *_ in clips] == [f"k{i}" for i in range(8)]
    assert all(len(d) > 500 and s == pytest.approx(1, abs=0.35) for _, d, s in clips)
    # Lo que ya se ha recogido no se queda en el ordenador.
    c.get("/api/batch/libro/8")
    assert not [f for f in (store.root / "encargos").rglob("*") if f.is_file()]
    assert c.delete("/api/batch/libro").json() == {"ok": True}
    assert c.get("/api/batch/libro/0").status_code == 404


def test_a_batch_can_be_collected_again_after_a_cut(linked):
    c, *_ = linked
    order(c, ["Una.", "Dos.", "Tres."])
    until = time.time() + 5
    while bundle(c.get("/api/batch/libro/0"))[0]["ready"] < 3 and time.time() < until:
        time.sleep(0.02)
    # La respuesta se perdió por el camino: mientras no pida lo siguiente, se le vuelve a dar lo mismo.
    first = bundle(c.get("/api/batch/libro/0"))
    assert first == bundle(c.get("/api/batch/libro/0")) and len(first[1]) == 3
    head, rest = bundle(c.get("/api/batch/libro/2"))
    assert [k for k, *_ in rest] == ["k2"] and head["next"] == 3
    assert [k for k, *_ in bundle(c.get("/api/batch/libro/0"))[1]] == ["k2"]


def test_listening_goes_before_a_batch(linked):
    c, _, m = linked
    m.worker.gate.clear()
    order(c, [f"Del encargo {i}." for i in range(30)])
    while not m.worker.calls:
        time.sleep(0.01)
    done = []
    th = threading.Thread(
        target=lambda: done.append(c.post("/api/speech", json={"text": "Ahora mismo.", "voice": "ef_dora", "lang": "es"}))
    )
    th.start()
    time.sleep(0.2)
    m.worker.gate.set()
    th.join(5)
    assert done[0].status_code == 200
    assert "Ahora mismo." in [t for t, *_ in m.worker.calls][:3]


def test_a_sentence_that_fails_does_not_spoil_a_batch(linked):
    c, *_ = linked
    order(c, ["Una.", "Esta falla.", "Tres.", "…"])
    head, clips = collect(c)
    assert head["error"] is None and [len(d) > 0 for _, d, _ in clips] == [True, False, True, True]
    order(c, [f"Todo falla {i}." for i in range(20)])
    head, _ = collect(c)
    assert head["error"] == "no puedo"


def test_batches_belong_to_each_device(linked):
    c, store, m = linked
    m.worker.gate.clear()
    order(c, ["Una.", "Dos."])
    _, other = store.add_device("otro")
    h = {"Authorization": f"Bearer {other}"}
    assert c.get("/api/batch/libro/0", headers=h).status_code == 404
    assert c.delete("/api/batch/libro", headers=h).json() == {"ok": False}
    assert c.post("/api/batch/libro", json={"lines": []}).status_code == 400
    assert c.delete("/api/batch/libro").json() == {"ok": True}
    m.worker.gate.set()
    time.sleep(0.1)
    assert not list((store.root / "encargos").iterdir())
    for path in ("/api/batch/libro/0",):
        assert c.get(path, headers={"Authorization": "Bearer nada"}).status_code == 401


def test_a_batch_waits_for_whoever_listens_with_another_engine(linked):
    from aedo_server.batch import Batch

    c, store, m = linked
    b = app_module.Batches(store.root / "x", m)
    order_ = Batch("yo", "", "qwen", {"id": "a"}, "es", [("k", "Hola.", 0.0)], store.root)
    m.heard = time.monotonic()
    th = threading.Thread(target=b._polite, args=(order_,))
    th.start()
    th.join(0.2)
    assert th.is_alive()
    with b.news:
        order_.closed = True
        b.news.notify_all()
    th.join(2)
    assert not th.is_alive()


def test_old_batches_are_thrown_away(linked, monkeypatch):
    c, store, m = linked
    order(c, ["Una."])
    collect(c)
    api = next(r for r in c.app.routes if getattr(r, "path", "") == "/api/health").endpoint.__self__
    b = api.batches.get(*next(iter(api.batches.all)))
    b.seen -= 4 * 86400
    order(c, ["Otra."], name="otro")
    until = time.time() + 3
    while len(api.batches.all) > 1 and time.time() < until:
        time.sleep(0.02)
    assert [n for _, n in api.batches.all] == ["otro"]


# La biblioteca compartida

PDF = b"%PDF-1.7\n" + b"x" * 5000


def a_book(text="Canta, oh diosa, la cólera del Pelida Aquiles.", parts=(), **card):
    lines = [{"page": 1, "x": 10, "y": 20.5, "w": 300, "h": 12, "from": 0, "to": len(text)}]
    chapters = [
        {"title": "Uno", "blocks": [{"type": "h1", "text": "Uno 😀"}]},
        {"title": "", "blocks": [{"type": "p", "text": text, "lines": lines}]},
    ]
    return {
        "card": {"title": "Ilíada", "author": "Homero", "kind": "pdf", "lang": "es", "pages": 3, **card},
        "chapters": chapters,
        "parts": list(parts),
    }


def someone_else(store, name="padre"):
    return {"Authorization": f"Bearer {store.add_device(name)[1]}"}


def test_a_book_is_for_everyone_linked(linked):
    c, store, _ = linked
    assert c.get("/api/info").json()["library"]["books"] == 0
    other = someone_else(store)
    r = c.post("/api/library", json=a_book(parts=["original", "cover"])).json()
    assert sorted(r["missing"]) == ["cover", "original"]
    # Hasta que no llega entero, nadie lo ve.
    assert c.get("/api/library", headers=other).json()["books"] == []
    assert c.get(f"/api/library/{r['id']}/text", headers=other).status_code == 404
    url = f"/api/library/{r['id']}"
    assert c.post(f"{url}/cover", content=b"\xff\xd8\xff", headers={"Content-Type": "image/jpeg"}).status_code == 200
    assert c.post(f"{url}/original", content=PDF, headers={"Content-Type": "application/pdf"}).status_code == 200
    (book,) = c.get("/api/library", headers=other).json()["books"]
    assert book["title"] == "Ilíada" and book["by"] == "prueba" and book["cover"] and book["original"]
    # La app cuenta los caracteres como JavaScript: el emoji son dos.
    assert book["chapterOffsets"] == [0, 6] and book["chars"] == 6 + 46
    text = c.get(f"{url}/text", headers=other)
    assert text.json()["chapters"] == a_book()["chapters"]
    assert c.get(f"{url}/original", headers=other).content == PDF
    assert c.get(f"{url}/cover", headers=other).headers["content-type"] == "image/jpeg"
    assert c.get("/api/info").json()["library"]["books"] == 1


def test_books_need_a_linked_device(server):
    c, _, _ = server
    for method, url in [("GET", ""), ("POST", ""), ("GET", "/x/text"), ("POST", "/x/cover"), ("DELETE", "/x")]:
        assert c.request(method, f"/api/library{url}").status_code == 401


def test_the_same_book_twice_is_one(linked):
    c, store, _ = linked
    a = c.post("/api/library", json=a_book()).json()
    b = c.post("/api/library", json=a_book(title="La Ilíada", parts=["original"]), headers=someone_else(store)).json()
    # El segundo trae la página original, que faltaba. El libro no deja de verse mientras llega.
    assert a["id"] == b["id"] and b["missing"] == ["original"]
    (book,) = c.get("/api/library").json()["books"]
    assert book["title"] == "Ilíada" and book["by"] == "prueba" and not book["original"]
    c.post(f"/api/library/{a['id']}/original", content=PDF)
    assert c.get("/api/library").json()["books"][0]["original"]


def away(store, name):
    """Alguien que no está en el ordenador del servidor."""
    dev, token = store.add_device(name)
    return {"Authorization": f"Bearer {token}", **AWAY}, dev.id


def test_a_book_is_removed_by_whoever_uploaded_it_or_by_the_administrator(linked):
    c, store, _ = linked
    (ana, a), (dad, _), (boss, b) = away(store, "Ana"), away(store, "Papá"), away(store, "Jefe")
    store.set_owner(b, True)
    up = lambda text, who, **k: c.post("/api/library", json=a_book(text, **k), headers=who).json()["id"]  # noqa: E731
    mine = lambda who: [b["mine"] for b in c.get("/api/library", headers=who).json()["books"]]  # noqa: E731
    one = up("Uno.", ana, parts=["cover"])
    pic = {"content": b"\xff\xd8\xff"}
    assert c.post(f"/api/library/{one}/cover", **pic, headers={**ana, "Content-Type": "image/jpeg"}).status_code == 200
    assert (mine(ana), mine(dad), mine(boss)) == ([True], [False], [False])
    assert a not in c.get("/api/library", headers=dad).text, "de quién es cada dispositivo no sale"
    # Ni quitarlo, ni cambiarle la portada, ni quedárselo por subirlo otra vez.
    assert c.delete(f"/api/library/{one}", headers=dad).status_code == 409
    assert c.post(f"/api/library/{one}/cover", **pic, headers={**dad, "Content-Type": "image/jpeg"}).status_code == 409
    up("Uno.", dad)
    assert c.delete(f"/api/library/{one}", headers=dad).status_code == 409
    assert c.delete(f"/api/library/{one}", headers=ana).status_code == 200
    two = up("Dos.", ana)
    assert c.delete(f"/api/library/{two}", headers=boss).status_code == 200
    # De los que subió una versión anterior no se sabe: solo el administrador.
    three = up("Tres.", ana)
    card = store.root / "books" / three / "card.json"
    card.write_text(json.dumps({k: v for k, v in json.loads(card.read_text()).items() if k not in ("device", "person")}))
    old = app_module.Shelf(store.root)
    assert old.whose(three) == (None, None)


def test_in_a_family_a_book_belongs_to_the_person_and_not_to_the_device(linked):
    c, store, _ = linked
    (phone, _), (tablet, t), (dad, _) = away(store, "móvil"), away(store, "tableta"), away(store, "papá")
    before = c.post("/api/library", json=a_book("Antes."), headers=tablet).json()["id"]
    store.update(use="family")
    ana = c.post("/api/family", json={"name": "Ana", "me": True}, headers=phone).json()["id"]
    c.post("/api/family/me", json={"id": ana}, headers=tablet)
    c.post("/api/family", json={"name": "Papá", "me": True}, headers=dad)
    after = c.post("/api/library", json=a_book("Después."), headers=tablet).json()["id"]
    assert c.delete(f"/api/library/{before}", headers=phone).status_code == 200
    store.remove_device(t)
    assert c.delete(f"/api/library/{after}", headers=dad).status_code == 409
    assert c.delete(f"/api/library/{after}", headers=phone).status_code == 200, "aunque la tableta ya no esté"


def test_a_private_book_does_not_exist_for_anyone_else(linked):
    c, store, _ = linked
    store.update(use="family")
    (ana, _), (dad, _), (boss, b) = away(store, "móvil de Ana"), away(store, "papá"), away(store, "jefe")
    store.set_owner(b, True)
    for who, name in ((ana, "Ana"), (dad, "Papá"), (boss, "Jefe")):
        c.post("/api/family", json={"name": name, "me": True}, headers=who)
    see = lambda who: [b["id"] for b in c.get("/api/library", headers=who).json()["books"]]  # noqa: E731
    count = lambda who: c.get("/api/info", headers=who).json()["library"]["books"]  # noqa: E731

    def book(**k):
        return {**a_book("Diario.", parts=["cover"]), **k}

    pic = {"content": b"\xff\xd8\xff"}
    jpg = {"Content-Type": "image/jpeg"}
    r = c.post("/api/library", json=book(private=True), headers=ana).json()
    mine = r["id"]
    c.post(f"/api/library/{mine}/cover", **pic, headers={**ana, **jpg})
    (mio,) = c.get("/api/library", headers=ana).json()["books"]
    assert mio["private"] and mio["mine"] and count(ana) == 1
    note = {"name": "Ana", "notes": [{"id": "n1", "text": "Secreto.", "at": 1}]}
    assert c.post(f"/api/library/{mine}/notes", json=note, headers=ana).status_code == 200
    person = c.get("/api/info", headers=ana).json()["family"]["me"]["id"]
    for who in (dad, boss):
        assert see(who) == [] and count(who) == 0
        for path in ("/text", "/cover", "/notes"):
            assert c.get(f"/api/library/{mine}{path}", headers=who).status_code == 404
        assert c.post(f"/api/library/{mine}", json={"private": False}, headers=who).status_code == 404
        assert c.post(f"/api/library/{mine}/cover", **pic, headers={**who, **jpg}).status_code == 404
        assert c.get(f"/api/family/{person}", headers=who).json()["notes"] == [], "ni su título, por sus notas"
    assert c.delete(f"/api/library/{mine}", headers=dad).status_code == 404
    # Quien sube el mismo no se entera de que ya había uno.
    his = c.post("/api/library", json=book(), headers=dad).json()
    assert his["missing"] == ["cover"] and his["id"] != mine
    c.post(f"/api/library/{his['id']}/cover", **pic, headers={**dad, **jpg})
    assert sorted(see(ana)) == sorted([mine, his["id"]]) and see(boss) == [his["id"]]
    assert c.post("/api/library", json=book(private=True), headers=ana).json()["id"] == mine
    # El administrador sabe que está y lo que ocupa, sin el título, y puede quitarlo si falta sitio.
    assert c.get("/api/private", headers=dad).status_code == 409
    assert "hidden" not in c.get("/api/info", headers=dad).json()["library"]
    (seen,) = c.get("/api/private", headers=boss).json()["books"]
    assert seen.keys() == {"id", "size", "added", "by"} and seen["by"] == "Ana"
    assert c.get("/api/info", headers=boss).json()["library"]["hidden"] == {"books": 1, "used": seen["size"]}
    assert c.delete(f"/api/library/{mine}", headers=boss).status_code == 200 and see(ana) == [his["id"]]


def test_a_book_can_be_opened_to_everyone_and_kept_again(linked):
    c, store, _ = linked
    (ana, _), (dad, _) = away(store, "Ana"), away(store, "Papá")
    see = lambda who: [b["id"] for b in c.get("/api/library", headers=who).json()["books"]]  # noqa: E731
    turn = lambda name, private, who: c.post(f"/api/library/{name}", json={"private": private}, headers=who)  # noqa: E731
    one = c.post("/api/library", json=a_book("Uno."), headers=ana).json()["id"]
    assert turn(one, True, dad).status_code == 409
    kept = turn(one, True, ana).json()["id"]
    assert kept != one and see(ana) == [kept] and see(dad) == []
    assert c.get(f"/api/library/{one}/text", headers=dad).status_code == 404
    assert app_module.Shelf(store.root).private(kept), "también al reiniciar"
    assert turn(kept, False, ana).json()["id"] == one and see(dad) == [one]
    # Si mientras tanto lo ha subido otro para todos, el de los dos es el mismo.
    kept = turn(one, True, ana).json()["id"]
    assert c.post("/api/library", json=a_book("Uno."), headers=dad).json()["id"] == one
    assert turn(kept, False, ana).json()["id"] == one and see(ana) == [one]
    assert c.delete(f"/api/library/{one}", headers=ana).status_code == 409


def test_saying_that_one_is_someone_is_not_enough_for_their_private_books(linked):
    c, store, _ = linked
    store.update(use="family")
    (phone, _), (thief, t), (tablet, tab), (boss, b) = (away(store, x) for x in ("móvil", "otro", "tableta", "jefe"))
    store.set_owner(b, True)
    ana = c.post("/api/family", json={"name": "Ana", "me": True}, headers=phone).json()["id"]
    book = c.post("/api/library", json={**a_book("Diario."), "private": True}, headers=phone).json()["id"]
    opened = c.post("/api/library", json=a_book("Abierto."), headers=phone).json()["id"]
    see = lambda who: book in [b["id"] for b in c.get("/api/library", headers=who).json()["books"]]  # noqa: E731
    asks = lambda who: [a["device"] for a in c.get("/api/family", headers=who).json()["asks"]]  # noqa: E731
    sure = lambda who, d, yes: c.post("/api/family/sure", json={"device": d, "yes": yes}, headers=who).status_code  # noqa: E731
    for who in (thief, tablet):
        c.post("/api/family/me", json={"id": ana}, headers=who)
        assert not see(who) and asks(who) == []
    assert not c.get("/api/info", headers=tablet).json()["family"]["me"]["sure"]
    assert c.delete(f"/api/library/{opened}", headers=thief).status_code == 409
    assert sure(thief, t, True) == 409 and sure(thief, tab, True) == 409
    assert sorted(asks(phone)) == sorted([t, tab]) == sorted(asks(boss))
    assert sure(phone, tab, True) == 200 and see(tablet)
    assert sure(tablet, t, False) == 200 and asks(phone) == []
    assert c.get("/api/info", headers=thief).json()["family"]["me"] is None
    # Subir el mismo texto tampoco le dice que Ana ya lo tenía.
    lost, _ = away(store, "perdido")
    c.post("/api/family/me", json={"id": ana}, headers=lost)
    again = c.post("/api/library", json={**a_book("Diario.", parts=["cover"]), "private": True}, headers=lost).json()
    assert again["id"] != book and again["missing"] == ["cover"]
    assert sure(phone, store.read().devices[-1].id, False) == 200
    # Irse y volver no vale, y un móvil nuevo tampoco aunque Ana ya no tenga ninguno: lo confirma el administrador.
    c.post("/api/family/me", json={"id": None}, headers=tablet)
    c.post("/api/family/me", json={"id": ana}, headers=tablet)
    assert not see(tablet)
    store.remove_device(next(d.id for d in store.read().devices if d.name == "móvil"))
    new, n = away(store, "móvil nuevo")
    c.post("/api/family/me", json={"id": ana}, headers=new)
    assert not see(new) and sure(boss, n, True) == 200 and see(new)


def test_the_administrator_says_how_the_shared_library_looks(linked):
    c, store, _ = linked
    dad, _ = away(store, "papá")
    assert c.get("/api/info", headers=dad).json()["library"]["view"] is None
    look = {"group": "author", "sort": "title", "layout": "list"}
    assert c.post("/api/view", json=look, headers=dad).status_code == 409
    for bad in ({}, {**look, "group": "tag"}, {**look, "layout": 3}, {**look, "sort": []}):
        assert c.post("/api/view", json=bad).status_code == 400
    assert c.post("/api/view", json={**look, "otro": 1}).status_code == 200
    assert c.get("/api/info", headers=dad).json()["library"]["view"] == look


def test_the_books_have_a_limit_that_the_administrator_can_raise(linked):
    c, store, _ = linked
    dad, _ = away(store, "papá")
    room = lambda: c.get("/api/info", headers=dad).json()["library"]  # noqa: E731
    assert room()["limit"] == 100e9 and room()["used"] == 0 and room()["free"] > 0
    c.post("/api/library", json=a_book("Uno."))
    used = room()["used"]
    assert used > 0
    assert c.post("/api/limit", json={"gb": 500}, headers=dad).status_code == 409
    for bad in (0, -1, "10", None, True, 1e12):
        assert c.post("/api/limit", json={"gb": bad}).status_code == 400
    # Lleno: no entra nada más, pero lo que hay sigue.
    store.update(books_gb=(used + 5) / 1e9)
    r = c.post("/api/library", json=a_book("Dos."), headers=dad)
    assert r.status_code == 507 and "administra" in r.json()["detail"].lower()
    assert len(c.get("/api/library", headers=dad).json()["books"]) == 1
    now = c.get("/api/info").json()["changes"]
    assert c.post("/api/limit", json={"gb": 250}).json()["library"]["limit"] == 250e9
    assert c.get("/api/info").json()["changes"] != now
    # Lo que está llegando ya cuenta: dos a la vez no se cuelan.
    name = c.post("/api/library", json=a_book("Dos.", parts=["original"]), headers=dad).json()["id"]
    shelf = app_module.Shelf(store.root, lambda: shelf_limit)
    shelf_limit = shelf.used() + 1500
    tmp = shelf.begin(name, "original", 1000)
    with pytest.raises(app_module.Full):
        shelf.begin(name, "original", 1000)
    shelf.end(tmp)
    assert shelf.begin(name, "original", 1000)


def test_the_app_hears_at_once_that_something_changed(linked, monkeypatch):
    c, store, _ = linked
    other = someone_else(store)
    news = lambda seen: c.get(f"/api/changes?seen={seen}").json()["changes"]  # noqa: E731
    seen = lambda: c.get("/api/info").json()["changes"]  # noqa: E731
    first = seen()

    def soon(what):
        """Lo que tarda en saberse algo que pasa mientras se espera."""
        now, start = seen(), time.monotonic()
        t = threading.Timer(0.3, what)
        t.start()
        assert news(now) == seen() != now
        t.join()
        return time.monotonic() - start

    out = {}
    assert soon(lambda: out.update(c.post("/api/library", json=a_book(), headers=other).json())) < 3
    note = {"name": "Ana", "notes": [{"id": "n1", "text": "Qué bien.", "at": 1}]}
    url = f"/api/library/{out['id']}/notes"
    assert soon(lambda: c.post(url, json=note, headers=other)) < 3
    # También lo que se cambia desde la línea de comandos, que es otro proceso.
    assert soon(lambda: Store(store.root).update(use="family")) < 3
    # Mandar lo mismo no es una novedad, ni empezar a subir un libro: si nada cambia, contesta al rato.
    now = seen()
    c.post(url, json=note, headers=other)
    c.post("/api/library", json=a_book("Otro libro.", parts=["original"]), headers=other)
    assert seen() == now != first
    monkeypatch.setattr(app_module, "QUIET", 0.6)
    assert news(now) == now
    assert c.get("/api/changes", headers={"Authorization": "Bearer nada"}).status_code == 401


def test_books_survive_a_restart_and_can_be_removed(linked):
    c, store, _ = linked
    name = c.post("/api/library", json=a_book()).json()["id"]
    half = c.post("/api/library", json=a_book("Otro libro.", parts=["original"])).json()["id"]
    before = c.get("/api/info").json()["library"]["rev"]
    again = app_module.Shelf(store.root)
    assert [b["id"] for b in again.all()] == [name]
    # La mitad de una subida se olvida con el tiempo.
    assert again._missing(half) == ["original"]
    card = store.root / "books" / half / "card.json"
    card.write_text(re.sub(r'"added": [\d.]+', '"added": 1', card.read_text()))
    assert half not in app_module.Shelf(store.root).books and not card.exists()
    assert c.delete(f"/api/library/{name}", headers=someone_else(store)).status_code == 200
    assert c.get("/api/library").json()["books"] == []
    assert c.get("/api/info").json()["library"]["rev"] != before
    assert c.delete(f"/api/library/{name}").status_code == 404


@pytest.mark.parametrize(
    "bad",
    [
        {},
        {"card": {"title": "x", "kind": "pdf"}, "chapters": []},
        {**a_book(), "card": {"title": " ", "kind": "pdf"}},
        {**a_book(), "card": {"title": "x", "kind": "exe"}},
        {**a_book(), "chapters": [{"blocks": [{"type": "script", "text": "x"}]}]},
        {**a_book(), "chapters": [{"blocks": [{"type": "p", "text": "x", "lines": [{"page": "1"}]}]}]},
    ],
)
def test_strange_books_are_refused(linked, bad):
    assert linked[0].post("/api/library", json=bad).status_code == 400


def test_strange_data_does_not_spoil_the_list(linked):
    c, store, _ = linked
    raw = a_book(author="Ho\ud800mero", year=7).copy()
    body = json.dumps(raw).replace('"year": 7', '"year": NaN')
    name = c.post("/api/library", content=body).json()["id"]
    (book,) = c.get("/api/library").json()["books"]
    assert "year" not in book and book["author"] == "Homero"
    # Ni se sale de su carpeta ni acepta cualquier archivo.
    for url in ("..%2F..%2Fconfig.json/text", f"{name}/card.json", f"{name}/..%2F..%2F..%2Fconfig.json", "../config.json"):
        assert c.get(f"/api/library/{url}").status_code == 404
    assert c.post(f"/api/library/{name}/original", content=PDF).status_code == 404  # no lo había anunciado
    c.post("/api/library", json=a_book(parts=["original", "cover"]))
    assert c.post(f"/api/library/{name}/original", content=b"<html>").status_code == 400
    assert c.post(f"/api/library/{name}/cover", content=b"<svg>", headers={"Content-Type": "image/svg+xml"}).status_code == 400
    assert not list((store.root / "books").rglob("*.tmp"))


def test_no_books_without_room(linked, monkeypatch):
    c, _, _ = linked
    monkeypatch.setattr("aedo_server.shelf.ROOM", 10**18)
    r = c.post("/api/library", json=a_book(), headers={"Accept-Language": "en"})
    assert r.status_code == 507 and "free space" in r.json()["detail"]


def a_note(text="Me recuerda al mar.", **extra):
    place = {"chapter": 1, "block": 0, "from": 0, "last": 0, "to": 5}
    return {"id": "n1", "text": text, "at": 1766600000000, "place": place, "quote": "Canta", **extra}


def test_open_notes_are_read_by_the_others(linked):
    c, store, _ = linked
    assert c.get("/api/info").json()["library"]["notes"] is True
    url = f"/api/library/{c.post('/api/library', json=a_book()).json()['id']}/notes"
    other = someone_else(store)
    assert c.get(url, headers=other).json() == {"notes": []}
    general = {"id": "n2", "text": "Un libro\n\npara volver 😀", "at": 5, "extra": "<b>"}
    r = c.post(url, json={"name": "Ana", "notes": [a_note(), general]})
    assert r.json() == {"notes": []}  # las mías no me vuelven
    a, b = c.get(url, headers=other).json()["notes"]
    assert a == {**a_note(), "by": "Ana"}
    assert b == {"id": "n2", "text": "Un libro\n\npara volver 😀", "at": 5, "by": "Ana"}
    # Cada uno cambia solo las suyas.
    assert len(c.post(url, json={"name": "Papá", "notes": [a_note("Y a mí.")]}, headers=other).json()["notes"]) == 2
    (his,) = c.post(url, json={"name": "Ana", "notes": []}).json()["notes"]
    assert (his["by"], his["text"]) == ("Papá", "Y a mí.")
    assert c.get(url, headers=other).json() == {"notes": []}


def test_notes_leave_with_their_device_and_their_book(linked):
    c, store, _ = linked
    name = c.post("/api/library", json=a_book()).json()["id"]
    url = f"/api/library/{name}/notes"
    other = someone_else(store)
    c.post(url, json={"name": "Papá", "notes": [a_note()]}, headers=other)
    assert len(c.get(url).json()["notes"]) == 1
    # Al volver a subir el libro no se pierden.
    c.post("/api/library", json=a_book())
    assert len(c.get(url).json()["notes"]) == 1
    him = next(d for d in store.read().devices if d.name == "padre")
    assert c.delete(f"/api/devices/{him.id}").status_code == 200
    assert c.get(url).json() == {"notes": []}
    assert c.delete(f"/api/library/{name}").status_code == 200
    assert c.get(url).status_code == 404
    assert c.post(url, json={"name": "Ana", "notes": [a_note()]}).status_code == 404


@pytest.mark.parametrize(
    "bad",
    [
        "x",
        {"id": "n", "text": "", "at": 1},
        {"id": "", "text": "Hola", "at": 1},
        {"id": "n", "text": "Hola", "at": "ayer"},
        {"id": "n", "text": ["Hola"], "at": 1},
    ],
)
def test_strange_notes_are_left_out(linked, bad):
    c, store, _ = linked
    url = f"/api/library/{c.post('/api/library', json=a_book()).json()['id']}/notes"
    c.post(url, json={"name": 3, "notes": [bad, a_note(place={"chapter": -1})]})
    (n,) = c.get(url, headers=someone_else(store)).json()["notes"]
    assert n == {"id": "n1", "text": "Me recuerda al mar.", "at": 1766600000000, "by": ""}
    assert c.post(url, json={"notes": "x"}).status_code == 400
    assert c.post(url, content=b"nada").status_code == 400
    assert c.request("GET", url, headers={"Authorization": "Bearer no"}).status_code == 401
    assert c.get("/api/library/..%2f..%2fx/notes").status_code == 404


# Quién lo usa y quién lo decide

AWAY = {"Host": "torre.ts.net", "X-Forwarded-For": "8.8.8.8"}


def test_only_the_owner_decides_who_it_is_for(server):
    c, store, _ = server
    pairing = Pairing(store.root)

    def link(name):
        r = c.post("/api/pair", json={"code": pairing.new(), "device": name}, headers=AWAY).json()
        return {"Authorization": f"Bearer {r['token']}", **AWAY}, r["device_id"]

    store.add_device("programa")  # una clave para otro programa no hace administrador a nadie
    (mine, me), (dad, his) = link("mi móvil"), link("papá")
    assert c.get("/api/info", headers=mine).json()["owner"] and not c.get("/api/info", headers=dad).json()["owner"]
    assert c.post("/api/use", json={"use": "family"}, headers=dad).status_code == 409
    assert store.read().use is None
    assert c.post("/api/use", json={"use": "family"}, headers=mine).status_code == 200
    # Ni se nombra administrador a sí mismo, ni echa al que lo es. Lo demás sigue siendo cosa de todos.
    assert c.post(f"/api/devices/{his}", json={"owner": True}, headers=dad).status_code == 409
    assert c.delete(f"/api/devices/{me}", headers=dad).status_code == 409
    assert c.post("/api/pair/new", headers=dad).status_code == 200
    assert c.post(f"/api/devices/{his}", json={"owner": True}, headers=mine).status_code == 200
    assert {d["name"]: d["owner"] for d in c.get("/api/devices", headers=dad).json()["devices"]} == {
        "programa": False, "mi móvil": True, "papá": True,
    }  # fmt: skip
    # Un servidor anónimo lo gestiona su administrador desde donde esté.
    c.post("/api/use", json={"use": "anonymous"}, headers=mine)
    c.post(f"/api/devices/{his}", json={"owner": False}, headers=mine)
    assert c.post("/api/pair/new", headers=mine).status_code == 200 and c.post("/api/pair/new", headers=dad).status_code == 409
    assert len(c.get("/api/devices", headers=mine).json()["devices"]) == 3
    # Si se va el último, no hereda nadie: ni quien queda, ni quien llega.
    c.delete(f"/api/devices/{me}", headers=mine)
    new, _ = link("otro")
    assert not any(c.get("/api/info", headers=h).json()["owner"] for h in (dad, new))
    assert c.get("/api/info", headers={"Authorization": new["Authorization"]}).json()["owner"], "en el propio ordenador, siempre"


def test_a_server_from_before_belongs_to_whoever_linked_first(tmp_path):
    a = Store(tmp_path)
    first, _ = a.add_device("primero")
    a.add_device("segundo")
    raw = json.loads(a.path.read_text())
    assert raw["owners"] is None
    raw.pop("owners")
    a.path.write_text(json.dumps(raw))
    assert Store(tmp_path).read().owners == [first.id]


def family_of(c, store, *names):
    """Una familia con un dispositivo para cada uno. El primero es el del cliente de la prueba."""
    assert c.post("/api/use", json={"use": "family"}).json() == {"use": "family"}
    out = []
    for i, name in enumerate(names):
        h = someone_else(store, f"móvil de {name}") if i else {}
        out.append((h, c.post("/api/family", json={"name": name, "me": True}, headers=h).json()["id"]))
    return out


def test_a_server_is_private_until_someone_says_otherwise(linked):
    c, _, _ = linked
    info = c.get("/api/info").json()
    assert info["use"] == "personal" and not info["chosen"] and info["manage"] and "family" not in info and info["library"]
    assert c.get("/api/family").status_code == 409
    assert c.post("/api/use", json={"use": "todos"}).status_code == 400
    c.post("/api/use", json={"use": "family"})
    info = c.get("/api/info").json()
    assert info["use"] == "family" and info["chosen"] and info["family"]["me"] is None


def test_each_one_says_who_they_are(linked):
    c, store, _ = linked
    (_, ana), (dad, papa) = family_of(c, store, "Ana", "Papá")
    assert c.get("/api/info", headers=dad).json()["family"]["me"]["name"] == "Papá"
    people = c.get("/api/family").json()
    assert [(p["name"], p["devices"], p["shows"]) for p in people["people"]] == [("Ana", 1, []), ("Papá", 1, [])]
    assert people["me"] == ana and people["people"][0]["color"] != people["people"][1]["color"]
    # Uno puede dejar creado a otro, y cambiarlo mientras no tenga dispositivo.
    eva = c.post("/api/family", json={"name": "Eba"}).json()["id"]
    assert c.post(f"/api/family/{eva}", json={"name": "Eva"}).json()["name"] == "Eva"
    assert c.post(f"/api/family/{ana}", json={"name": "Otro"}, headers={**dad, **AWAY}).status_code == 409
    assert c.delete(f"/api/family/{ana}", headers={**dad, **AWAY}).status_code == 409
    assert c.delete(f"/api/family/{eva}").status_code == 200
    assert c.post("/api/family/me", json={"id": eva}).status_code == 404
    assert c.post("/api/family", json={"name": "  "}).status_code == 400
    assert {d["name"]: d.get("person") for d in c.get("/api/devices").json()["devices"]} == {
        "prueba": "Ana",
        "móvil de Papá": "Papá",
    }
    # Todo sigue ahí al reiniciar, y nadie más del ordenador puede leerlo.
    again = app_module.Family(store.root)
    assert [p["name"] for p in again.all()] == ["Ana", "Papá"]
    assert (store.root / "family.json").stat().st_mode & 0o077 == 0


def test_nothing_is_shown_unless_wanted(linked):
    c, store, _ = linked
    (_, ana), (dad, _) = family_of(c, store, "Ana", "Papá")
    url = f"/api/family/{ana}"
    empty = c.get(url, headers=dad).json()
    assert "reading" not in empty and "books" not in empty and empty["notes"] == []
    now = {"title": "Ilíada", "author": "Homero", "progress": 40.4, "at": 1766600000000, "chars": 9, "book": "../x"}
    c.post("/api/family/show", json={"reading": [now, {"title": ""}, 3]})
    seen = c.get(url, headers=dad).json()
    assert (
        seen["reading"] == [{"title": "Ilíada", "author": "Homero", "progress": 40, "at": 1766600000000}] and "books" not in seen
    )
    c.post("/api/family/show", json={"books": [{**now, "done": True, "favorite": 1}]})
    seen = c.get(url, headers=dad).json()
    # Quien enseña sus libros no enseña por dónde va.
    assert seen["books"] == [{"title": "Ilíada", "author": "Homero", "done": True}] and "reading" not in seen
    # Quien no ha dicho quién es no ve nada, ni siquiera quién enseña algo.
    guest = someone_else(store, "tableta")
    assert c.get(url, headers=guest).status_code == 409
    assert all(not p["shows"] for p in c.get("/api/family", headers=guest).json()["people"])
    assert c.post("/api/family/show", json={"books": [now]}, headers=guest).status_code == 409
    c.post("/api/family/show", json={})
    assert "books" not in c.get(url, headers=dad).json()
    assert "Ilíada" not in (store.root / "family.json").read_text()


def test_choosing_someone_elses_name_reveals_nothing(linked):
    c, store, _ = linked
    (_, ana), (dad, _) = family_of(c, store, "Ana", "Papá")
    c.post("/api/family/show", json={"reading": [{"title": "Odisea", "at": 1}]})
    sly = someone_else(store, "otro")
    c.post("/api/family/me", json={"id": ana}, headers=sly)
    c.post("/api/family/show", json={"books": [{"title": "Falso"}]}, headers=sly)
    mine = c.get(f"/api/family/{ana}", headers=dad).json()
    assert mine["devices"] == 2 and mine["shows"] == ["reading", "books"]
    # Quitar ese dispositivo se lleva lo que había puesto, y nada más.
    other = next(d for d in store.read().devices if d.name == "otro")
    c.delete(f"/api/devices/{other.id}")
    mine = c.get(f"/api/family/{ana}", headers=dad).json()
    assert mine["devices"] == 1 and mine["shows"] == ["reading"]


def test_changing_who_you_are_or_what_the_server_is_takes_it_all_away(linked):
    c, store, _ = linked
    (_, ana), (dad, papa) = family_of(c, store, "Ana", "Papá")
    c.post("/api/family/show", json={"reading": [{"title": "Odisea"}]})
    c.post("/api/family/me", json={"id": papa})
    assert not any(p["shows"] for p in c.get("/api/family").json()["people"])
    c.post("/api/family/show", json={"reading": [{"title": "Odisea"}]})
    store.update(use="personal")  # como desde la línea de comandos
    c.get("/api/info")
    assert "Odisea" not in (store.root / "family.json").read_text()
    c.post("/api/use", json={"use": "family"})
    assert [p["name"] for p in c.get("/api/family").json()["people"]] == ["Ana", "Papá"]


def test_family_notes_are_signed_by_the_person(linked):
    c, store, _ = linked
    (_, ana), (dad, papa) = family_of(c, store, "Ana", "Papá")
    book = c.post("/api/library", json=a_book()).json()["id"]
    url = f"/api/library/{book}/notes"
    c.post(url, json={"name": "Otra", "notes": [a_note()]})
    (n,) = c.get(url, headers=dad).json()["notes"]
    assert (n["by"], n["who"]) == ("Ana", ana)
    assert c.get(url, headers=someone_else(store, "tableta")).json() == {"notes": []}
    (group,) = c.get(f"/api/family/{ana}", headers=dad).json()["notes"]
    assert group["book"] == book and group["title"] == "Ilíada" and [x["text"] for x in group["notes"]] == ["Me recuerda al mar."]
    assert c.get(f"/api/family/{papa}").json()["notes"] == []


def test_strangers_see_nothing_of_each_other(linked):
    c, store, _ = linked
    (_, ana), (dad, _) = family_of(c, store, "Ana", "Papá")
    book = c.post("/api/library", json=a_book()).json()["id"]
    c.post(f"/api/library/{book}/notes", json={"name": "Ana", "notes": [a_note()]})
    c.post("/api/use", json={"use": "anonymous"})
    away = {**dad, **AWAY}
    info = c.get("/api/info", headers=away).json()
    assert "library" not in info and "family" not in info and not info["manage"]
    for method, path in [
        ("GET", "/api/library"), ("GET", f"/api/library/{book}/text"), ("GET", f"/api/library/{book}/notes"),
        ("DELETE", f"/api/library/{book}"), ("GET", "/api/family"), ("GET", f"/api/family/{ana}"),
        ("POST", "/api/use"), ("POST", "/api/pair/new"), ("POST", "/api/engines/kokoro/remove"),
    ]:  # fmt: skip
        assert c.request(method, path, headers=away).status_code == 409, path
    assert c.post("/api/engines/kokoro/load", headers=away).status_code == 200
    # Cada uno ve y quita solo el suyo.
    (d,) = c.get("/api/devices", headers=away).json()["devices"]
    assert d["name"] == "móvil de Papá" and d["me"]
    other = next(x for x in store.read().devices if x.name == "prueba")
    assert c.delete(f"/api/devices/{other.id}", headers=away).status_code == 404
    assert c.delete(f"/api/devices/{d['id']}", headers=away).status_code == 200
    # El administrador vuelve atrás, también desde el móvil.
    assert len(c.get("/api/devices").json()["devices"]) == 1
    assert c.post("/api/use", json={"use": "personal"}).status_code == 200
    assert c.get("/api/info").json()["library"]["books"] == 1


def test_a_person_runs_a_family_with_all_their_devices(server):
    c, store, _ = server
    pairing = Pairing(store.root)

    def link(name):
        r = c.post("/api/pair", json={"code": pairing.new(), "device": name}, headers=AWAY).json()
        return {"Authorization": f"Bearer {r['token']}", **AWAY}, r["device_id"]

    def owner(h):
        return c.get("/api/info", headers=h).json()["owner"]

    (phone, his_phone), (tablet, _), (dads, _) = link("móvil"), link("tableta"), link("el de papá")
    c.post("/api/use", json={"use": "family"}, headers=phone)
    # Hasta que dice quién es, lo es el dispositivo; después, la persona.
    assert owner(phone) and store.read().owners == [his_phone]
    ana = c.post("/api/family", json={"name": "Ana", "me": True}, headers=phone).json()["id"]
    assert owner(phone) and (store.read().owners, store.read().admins) == ([], [ana])
    papa = c.post("/api/family", json={"name": "Papá", "me": True}, headers=dads).json()["id"]
    assert {p["name"]: p["admin"] for p in c.get("/api/family", headers=dads).json()["people"]} == {"Ana": True, "Papá": False}
    assert c.get(f"/api/family/{ana}", headers=dads).json()["admin"]

    # Decir que se es ella no basta; confirmado, su otro dispositivo también administra.
    c.post("/api/family/me", json={"id": ana}, headers=tablet)
    before = c.get("/api/info", headers=tablet).json()
    assert not before["owner"] and c.post("/api/limit", json={"gb": 5}, headers=tablet).status_code == 409
    (ask,) = c.get("/api/family", headers=phone).json()["asks"]
    assert c.post("/api/family/sure", json={"device": ask["device"], "yes": True}, headers=phone).status_code == 200
    after = c.get("/api/info", headers=tablet).json()
    assert after["owner"] and after["changes"] != before["changes"]

    # Quien hereda el móvil no hereda el permiso.
    c.post("/api/family/me", json={"id": papa}, headers=phone)
    assert not owner(phone) and owner(tablet)

    # Otra persona puede serlo, si quien lo es quiere. Ninguna se lo quita a sí misma ni se la puede borrar.
    assert c.post(f"/api/family/{papa}", json={"admin": True}, headers=dads).status_code == 409
    assert c.post(f"/api/family/{ana}", json={"admin": False}, headers=tablet).status_code == 409
    assert c.delete(f"/api/family/{ana}", headers=tablet).status_code == 409
    rev = c.get("/api/family", headers=dads).json()["rev"]
    assert c.post(f"/api/family/{papa}", json={"admin": True}, headers=tablet).status_code == 200
    assert owner(dads) and c.get("/api/family", headers=dads).json()["rev"] != rev
    assert c.post(f"/api/family/{ana}", json={"admin": False}, headers=dads).status_code == 200
    assert not owner(tablet)

    # Fuera de una familia no hay personas: lo son los dispositivos de quien administraba.
    c.post("/api/use", json={"use": "personal"}, headers=dads)
    assert owner(dads) and not owner(tablet) and store.read().admins == []
    c.post("/api/use", json={"use": "family"}, headers=dads)
    assert owner(dads) and store.read().admins == [papa]


def test_the_administrator_changes_and_removes_anyone(linked):
    c, store, _ = linked
    (_, ana), (dad, papa) = family_of(c, store, "Ana", "Papá")
    third = {**someone_else(store, "móvil de Leo"), **AWAY}
    leo = c.post("/api/family", json={"name": "Leo", "me": True}, headers=third).json()["id"]
    dad = {**dad, **AWAY}
    boss = {"Authorization": c.headers["Authorization"], **AWAY}
    store.set_admin(ana, True)
    # Los demás, solo lo suyo.
    assert c.post(f"/api/family/{leo}", json={"name": "Otro"}, headers=dad).status_code == 409
    assert c.delete(f"/api/family/{leo}", headers=dad).status_code == 409
    assert c.post(f"/api/family/{papa}", json={"name": "Padre", "color": 3}, headers=boss).json()["name"] == "Padre"
    c.post("/api/family/show", json={"books": [{"title": "Ilíada"}]}, headers=dad)
    assert c.delete(f"/api/family/{papa}", headers=boss).status_code == 200
    # Su dispositivo sigue enlazado, sin nadie, y nada de lo que enseñaba queda.
    assert c.get("/api/info", headers=dad).json()["family"]["me"] is None
    assert "Ilíada" not in (store.root / "family.json").read_text()
    # Todos ven quién administra.
    assert {p["name"]: p["admin"] for p in c.get("/api/family", headers=third).json()["people"]} == {"Ana": True, "Leo": False}


def test_nobody_becomes_administrator_by_being_first_to_use_a_name(linked):
    c, store, _ = linked
    (_, _ana), (_, _) = family_of(c, store, "Ana", "Papá")
    leo = c.post("/api/family", json={"name": "Leo"}).json()["id"]
    assert c.post(f"/api/family/{leo}", json={"admin": True}).status_code == 200
    who = {**someone_else(store, "móvil nuevo"), **AWAY}
    c.post("/api/family/me", json={"id": leo}, headers=who)
    info = c.get("/api/info", headers=who).json()
    assert not info["owner"] and info["family"]["me"]["sure"] is False


def test_a_family_from_the_previous_version_keeps_its_administrator(server):
    c, store, m = server
    mine, token = store.add_device("mi móvil", person=True)
    h = {"Authorization": f"Bearer {token}", **AWAY}
    c.post("/api/use", json={"use": "family"}, headers=h)
    ana = c.post("/api/family", json={"name": "Ana", "me": True}, headers=h).json()["id"]
    raw = json.loads(store.path.read_text())
    raw.pop("admins")
    raw["owners"] = [mine.id]
    store.path.write_text(json.dumps(raw))
    with TestClient(app_module.create(Store(store.root), m, web=store.root / "nada"), base_url="http://localhost:7333") as again:
        assert again.get("/api/info", headers=h).json()["owner"]
        assert again.get("/api/family", headers=h).json()["people"][0]["admin"]
    assert (json.loads(store.path.read_text())["admins"], json.loads(store.path.read_text())["owners"]) == ([ana], [])


def test_in_a_family_each_one_unlinks_only_their_own(linked):
    c, store, _ = linked
    (_, _ana), (dad, papa) = family_of(c, store, "Ana", "Papá")
    dad, tablet = {**dad, **AWAY}, {**someone_else(store, "tableta de Papá"), **AWAY}
    c.post("/api/family/me", json={"id": papa}, headers=tablet)
    ids = {d.name: d.id for d in store.read().devices}
    may = {d["name"]: d["may"] for d in c.get("/api/devices", headers=dad).json()["devices"]}
    assert may == {"prueba": False, "móvil de Papá": True, "tableta de Papá": True}
    assert c.delete(f"/api/devices/{ids['prueba']}", headers=dad).status_code == 409
    # La tableta dice ser suya, pero nadie lo ha confirmado.
    assert c.delete(f"/api/devices/{ids['móvil de Papá']}", headers=tablet).status_code == 409
    assert c.delete(f"/api/devices/{ids['tableta de Papá']}", headers=dad).status_code == 200


def test_only_the_administrator_touches_the_engines(server, monkeypatch):
    c, store, m = server
    for x in ("qwen", registry.OCR.id):
        m.dir(registry.BY_ID[x]).mkdir(parents=True)
        (m.dir(registry.BY_ID[x]) / "ready.json").write_text("{}")
    _, boss = store.add_device("mío", person=True)
    _, other = store.add_device("de otro", person=True)
    boss, other = ({"Authorization": f"Bearer {t}", **AWAY} for t in (boss, other))
    done = []
    for a in ("install", "load", "remove", "abort_install", "unload"):
        monkeypatch.setattr(m, a, lambda e, a=a, **k: done.append((a, e, *k)))
    for use in ("personal", "family", "anonymous"):
        store.update(use=use)
        for path in (
            "qwen/load",
            "qwen/install",
            "qwen/remove",
            "kokoro/unload",
            "kokoro/remove",
            "kokoro/cancel",
            "ocr/install",
        ):
            assert c.post(f"/api/engines/{path}", headers=other).status_code == 409, (use, path)
    assert done == []
    # Abrir un libro despierta el que está puesto.
    assert c.post("/api/engines/kokoro/load", headers=other).status_code == 200
    assert c.post("/api/engines/qwen/load", headers=boss).status_code == 200
    assert c.post("/api/engines/qwen/load", json={"keep": False}, headers=boss).status_code == 200
    assert done == [("load", "kokoro"), ("load", "qwen"), ("load", "qwen", "keep")]

    # Los demás eligen entre las voces del que está puesto, y pedir otra no lo cambia.
    def engines(h, path="/api/voices"):
        return {v["engine"] for v in c.get(path, headers=h).json()["voices"]}

    assert engines(boss) == {"kokoro", "qwen"} and engines(other) == {"kokoro"}
    ask = {"text": "Hola, mundo.", "engine": "qwen", "voice": "demodoco", "lang": "es"}
    assert c.post("/api/speech", json=ask, headers=other).status_code == 200
    assert m.worker.calls[-1][1] in {v["id"] for v in voices.voices_of("kokoro")}
    before = c.get("/api/info", headers=other).json()["changes"]
    store.update(engine="qwen")
    assert engines(other) == {"qwen"} and c.get("/api/info", headers=other).json()["changes"] != before


def test_a_sentence_with_another_engine_does_not_change_the_one_of_the_server(server, monkeypatch):
    from aedo_server import engines

    _, store, m = server
    spec = registry.BY_ID["qwen"]
    m.dir(spec).mkdir(parents=True)
    (m.dir(spec) / "ready.json").write_text("{}")

    class Quick(FakeWorker):
        def __init__(self, spec, *_):
            super().__init__(spec)

        def wait_ready(self, timeout):
            pass

    monkeypatch.setattr(engines, "Worker", Quick)
    monkeypatch.setattr(m, "_refresh", lambda s: None)
    job = m.submit("Hola.", "qwen", voices.voices_of("qwen")[0], "es", 0)
    assert job.done.wait(5) and not job.error
    assert m.current() == "qwen" and store.read().engine == "kokoro"
    m.load("qwen", background=False, keep=False)
    assert store.read().engine == "kokoro"
    m.load("qwen", background=False)
    assert store.read().engine == "qwen"


def test_the_command_line_names_a_person_in_a_family(linked, capsys):
    import argparse

    from aedo_server import cli

    c, store, _ = linked
    (_, _ana), (dad, papa) = family_of(c, store, "Ana", "Papá")
    his = next(d.id for d in store.read().devices if d.name == "móvil de Papá")
    dad = {**dad, **AWAY}
    ask = argparse.Namespace(remove=None, admin=his)
    cli.cmd_devices(ask, store)
    assert "Papá" in capsys.readouterr().out and store.read().admins == [papa]
    assert c.get("/api/info", headers=dad).json()["owner"]
    cli.cmd_devices(argparse.Namespace(remove=None, admin=None), store)
    assert "Papá · móvil de Papá" in capsys.readouterr().out
    cli.cmd_devices(ask, store)
    assert not c.get("/api/info", headers=dad).json()["owner"]


def test_the_administrator_says_who_uploads_and_how_many_a_day(linked, monkeypatch):
    c, store, _ = linked
    _, (dad, papa), (kid, leo) = family_of(c, store, "Ana", "Papá", "Leo")
    dad, kid, cousin = ({**h, **AWAY} for h in (dad, kid, someone_else(store)))
    n = itertools.count()
    up = lambda h: c.post("/api/library", json=a_book(f"Libro número {next(n)}."), headers=h)  # noqa: E731
    may = lambda h: c.get("/api/info", headers=h).json()["library"]["upload"]  # noqa: E731
    assert may(dad) == {"may": True, "day": None, "left": None} and up(dad).status_code == 200

    # Solo el administrador lo ve y lo cambia.
    for body in (None, {"day": 1}):
        r = c.get("/api/uploads", headers=dad) if body is None else c.post("/api/uploads", json=body, headers=dad)
        assert r.status_code == 409
    for bad in ({}, {"who": "nadie"}, {"day": 0}, {"day": True}, {"day": "2"}, {"id": "x", "may": True}, {"id": papa, "may": 1}):
        assert c.post("/api/uploads", json=bad).status_code == 400

    # Al elegir, se empieza con todos los que hay. Quien llega después espera a que le dejen.
    r = c.post("/api/uploads", json={"who": "some"}).json()
    assert r["who"] == "some" and all(p["may"] for p in r["people"])
    before = c.get("/api/info", headers=kid).json()["changes"]
    r = c.post("/api/uploads", json={"id": leo, "may": False}).json()
    assert {p["name"]: p["may"] for p in r["people"]} == {"Ana": True, "Papá": True, "Leo": False}
    assert c.get("/api/info", headers=kid).json()["changes"] != before
    assert not may(kid)["may"] and up(kid).status_code == 409 and up(dad).status_code == 200
    # Ni diciendo que es otro, ni siendo alguien nuevo, ni completando el libro de otro.
    c.post("/api/family/me", json={"id": papa}, headers=kid)
    assert up(kid).status_code == 409
    c.post("/api/family", json={"name": "Nadie", "me": True}, headers=kid)
    assert up(kid).status_code == 409 and up(cousin).status_code == 409
    half = c.post("/api/library", json=a_book("A medias.", parts=["original"]), headers=dad).json()["id"]
    pdf = {**kid, "Content-Type": "application/pdf"}
    assert c.post(f"/api/library/{half}/original", content=b"%PDF-1.7", headers=pdf).status_code == 409

    # Un límite al día, que cuenta lo que ya se ha subido y también lo que se ha quitado.
    c.post("/api/uploads", json={"who": "all"})
    r = c.post("/api/uploads", json={"day": 4}).json()
    assert r["day"] == 4 and {p["name"]: p["today"] for p in r["people"]}["Papá"] == 3
    assert may(dad)["left"] == 1 and may({})["left"] is None
    last = up(dad).json()
    assert last["left"] == 0
    c.delete(f"/api/library/{last['id']}", headers=dad)
    r = up(dad)
    assert r.status_code == 507 and "4" in r.json()["detail"]
    # Lo que se quedó a medias se puede acabar, y otro dispositivo suyo lleva la misma cuenta.
    assert c.post("/api/library", json=a_book("A medias.", parts=["original"]), headers=dad).status_code == 200
    c.post("/api/family/me", json={"id": papa}, headers=cousin)
    assert up(cousin).status_code == 507
    assert all(up({}).status_code == 200 for _ in range(5))
    # Se sabe al reiniciar, y al día siguiente se empieza de nuevo.
    assert app_module.Shelf(store.root).today("", papa) == 4
    now = c.get("/api/info", headers=dad).json()["changes"]
    real = time.strftime
    monkeypatch.setattr(time, "strftime", lambda f, *a: "otro día" if f in ("%Y-%m-%d", "%j") else real(f, *a))
    assert may(dad)["left"] == 4 and up(dad).status_code == 200
    assert c.get("/api/info", headers=dad).json()["changes"] != now
    assert c.post("/api/uploads", json={"day": None}).json()["day"] is None and may(dad)["left"] is None


def test_outside_a_family_devices_upload(linked):
    c, store, _ = linked
    other = {**someone_else(store), **AWAY}
    r = c.post("/api/uploads", json={"who": "some"}).json()
    him = next(p for p in r["people"] if p["name"] == "padre")
    assert c.post("/api/library", json=a_book("Uno."), headers=other).status_code == 200
    c.post("/api/uploads", json={"id": him["id"], "may": False})
    assert c.post("/api/library", json=a_book("Dos."), headers=other).status_code == 409
    assert c.post("/api/library", json=a_book("Dos.")).status_code == 200


def test_notes_of_a_book_that_is_not_here_are_in_the_profile(linked):
    c, store, _ = linked
    _, (dad, papa) = family_of(c, store, "Ana", "Papá")
    note = {"id": "n1", "text": "Me gustó.", "at": 5, "place": None}
    there = {"title": "Otro", "book": "0" * 32, "notes": [note]}
    shown = {"reading": [{"title": "Lejos", "notes": [note]}], "books": [{"title": "Lejos", "notes": [note, {"id": "x"}]}, there]}
    assert c.post("/api/family/show", json=shown, headers=dad).status_code == 200
    p = c.get(f"/api/family/{papa}").json()
    # Las de un libro que está en el servidor van con el libro.
    assert p["notes"] == [{"title": "Lejos", "notes": [{"id": "n1", "text": "Me gustó.", "at": 5}]}]
    assert p["reading"] == [{"title": "Lejos"}] and all("notes" not in b for b in p["books"])
    # Al dejar de enseñar los libros se van con ellos.
    c.post("/api/family/show", json={"reading": []}, headers=dad)
    assert c.get(f"/api/family/{papa}").json()["notes"] == []


# Seguridad

VECTOR = ("clave-de-prueba", "POST", "/api/batch/café|1", "seen=ab", 1766600000, "0123456789abcdef")


def signed(token, method, path, query="", at=None, nonce=None):
    d = config.digest(token)
    at, nonce = int(time.time()) if at is None else at, nonce or secrets.token_hex(16)
    s = keys.sign(d, method, path, query, at, nonce)
    return {"Authorization": f"Aedo {keys.name_of(d)}.{at}.{nonce}.{s}"}, keys.mac(d, f"yes\n{s}")


def test_signature_is_the_one_of_the_app():
    """La misma está en app/tests/sign.test.ts."""
    head, proof = signed(*VECTOR)
    said = (Path(__file__).parents[2] / "app/tests/sign.test.ts").read_text("utf-8")
    assert head["Authorization"] in said and proof in said


def test_signed_requests_work_once_and_are_answered_with_proof(server):
    c, store, _ = server
    _, token = store.add_device("móvil")
    head, proof = signed(token, "GET", "/api/info")
    r = c.get("/api/info", headers=head)
    assert r.status_code == 200 and r.headers["x-aedo-proof"] == proof
    again = c.get("/api/info", headers=head)
    assert again.status_code == 401 and "x-aedo-proof" not in again.headers
    # Copiada, no sirve para otra cosa.
    head, _ = signed(token, "GET", "/api/info")
    assert c.get("/api/voices", headers=head).status_code == 401
    assert c.post("/api/pair/new", headers=signed(token, "GET", "/api/pair/new")[0]).status_code == 401


def test_a_wrong_clock_is_told_the_time(server):
    c, store, _ = server
    _, token = store.add_device("móvil")
    head, proof = signed(token, "GET", "/api/info", at=int(time.time()) - 5000)
    r = c.get("/api/info", headers=head)
    assert r.status_code == 401 and abs(r.json()["clock"] - time.time()) < 5 and r.headers["x-aedo-proof"] == proof
    assert "clock" not in c.get("/api/info", headers=signed("otra", "GET", "/api/info", at=1)[0]).json()


@pytest.mark.parametrize(
    "bad", ["Aedo", "Aedo x", "Aedo " + "0" * 16 + ".1.0." + "0" * 64, "Bearer", "Aedo é.1.2.3", "Basic YTpi"]
)
def test_broken_signatures_are_strangers(server, bad):
    assert server[0].get("/api/info", headers={"Authorization": bad.encode()}).status_code == 401


def test_unlinked_devices_cannot_sign(server):
    c, store, _ = server
    dev, token = store.add_device("móvil")
    store.remove_device(dev.id)
    assert c.get("/api/info", headers=signed(token, "GET", "/api/info")[0]).status_code == 401


CLOUD = {"CF-Ray": "1", "CF-Connecting-IP": "203.0.113.9", "Host": "x.trycloudflare.com"}


def test_a_stranger_from_the_tunnel_cannot_stop_the_house_from_linking(server, monkeypatch):
    async def quick(_):
        return None

    c, store, _ = server
    monkeypatch.setattr(app_module.asyncio, "sleep", quick)
    house = TestClient(c.app, base_url="http://192.168.1.5:7333", client=("192.168.1.40", 5000))
    codes = [c.post("/api/pair", json={"code": "no"}, headers=CLOUD).status_code for _ in range(8)]
    assert codes == [403] * 5 + [429] * 3
    code = Pairing(store.root).new()
    assert house.post("/api/pair", json={"code": code}).status_code == 200


def test_many_strangers_share_a_limit(tmp_path):
    p = Pairing(tmp_path)
    for i in range(40):
        assert p.redeem("no", f"203.0.113.{i}", True) is None
    assert p.blocked("198.51.100.1", True) and not p.blocked("192.168.1.40")


def test_the_version_is_not_for_strangers(server):
    c = server[0]
    assert "version" in c.get("/api/health").json()
    j = c.get("/api/health", headers=CLOUD).json()
    assert "version" not in j and "sealed" not in j and j["name"] == "Aedo"


def test_the_administrator_is_told_of_new_devices(server):
    c, store, _ = server
    first = c.post("/api/pair", json={"code": Pairing(store.root).new(), "device": "Mío"}).json()["token"]
    mine = {"Authorization": f"Bearer {first}"}
    assert c.get("/api/info", headers=mine).json()["arrivals"] == []
    before = c.get("/api/info", headers=mine).json()["changes"]
    second = c.post("/api/pair", json={"code": c.post("/api/pair/new", headers=mine).json()["code"], "device": "Suyo"}).json()
    away = TestClient(c.app, base_url="http://192.168.1.5:7333", client=("192.168.1.40", 5000))
    theirs = {"Authorization": f"Bearer {second['token']}"}
    assert "arrivals" not in away.get("/api/info", headers=theirs).json()
    now = c.get("/api/info", headers=mine).json()
    assert [(d["name"], d["by"]) for d in now["arrivals"]] == [("Suyo", "Mío")] and now["changes"] != before
    path = f"/api/devices/{second['device_id']}"
    assert away.post(path, json={"known": True}, headers=theirs).status_code == 409
    assert c.post(path, json={"known": True}, headers=mine).status_code == 200
    assert c.get("/api/info", headers=mine).json()["arrivals"] == []


def test_deep_json_does_not_break_it(server):
    assert server[0].post("/api/pair", content=b"[" * 1900).status_code == 403


def test_closed_wifi_gives_no_home_address(tmp_path, monkeypatch):
    monkeypatch.setattr(share, "lan_ips", lambda: ["192.168.1.5"])
    store = Store(tmp_path)
    assert share.addresses(store) == ["http://192.168.1.5:7333"]
    store.update(lan=False)
    assert share.addresses(store) == []


@pytest.mark.parametrize("lan, host", [(True, "0.0.0.0"), (False, "127.0.0.1")])
def test_where_it_listens(tmp_path, monkeypatch, lan, host):
    import uvicorn

    seen = {}
    monkeypatch.setattr(uvicorn, "run", lambda app, **k: seen.update(k))
    store = Store(tmp_path)
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        port = s.getsockname()[1]
    store.update(lan=lan, port=port, notices=False)
    cli.cmd_start(cli.build().parse_args(["start", "--quiet"]), store)
    assert seen["host"] == host and seen["forwarded_allow_ips"] == "127.0.0.1"


def test_the_tunnel_is_not_opened_by_accident(tmp_path, monkeypatch):
    monkeypatch.setattr(cli.sys.stdin, "isatty", lambda: False, raising=False)
    store = Store(tmp_path)
    with pytest.raises(SystemExit):
        cli.turn_share(store, "tunnel")
    assert store.read().share is None
    cli.turn_share(store, "tunnel", yes=True)
    assert store.read().share == "tunnel"
    monkeypatch.setattr(share, "tailscale_bin", lambda: None)
    with pytest.raises(SystemExit):
        cli.turn_share(Store(tmp_path / "b"), "auto")


def test_a_changed_cloudflared_is_not_kept(tmp_path, monkeypatch):
    class Fake:
        def __enter__(self):
            return self

        def __exit__(self, *_):
            return None

        def raise_for_status(self):
            return self

        def iter_bytes(self):
            yield b"malo"

    monkeypatch.setattr(share.shutil, "which", lambda _: None)
    monkeypatch.setattr(share.httpx, "stream", lambda *a, **k: Fake())
    with pytest.raises(share.ShareError):
        share.cloudflared_bin(tmp_path)
    assert not list((tmp_path / "bin").iterdir())


def test_every_download_has_its_print():
    files = [f for s in registry.SPECS for f in s.files] + list(registry.LIBRARIES.values())
    assert all(re.fullmatch(r"[0-9a-f]{64}", f.sha256) for f in files)
    assert all(re.fullmatch(r"[0-9a-f]{40}", s.torch.revision) for s in registry.SPECS if s.torch)


def test_a_private_address_written_as_ipv6_is_still_private(monkeypatch):
    monkeypatch.setattr(extract.socket, "getaddrinfo", lambda *a, **k: [(0, 0, 0, "", ("64:ff9b::c0a8:101", 80, 0, 0))])
    with pytest.raises(extract.FetchError):
        extract.public_ip("malo.example", 80)


def test_the_dependencies_are_the_locked_ones():
    here = Path(__file__).parents[1]
    wanted = re.search(r"\ndependencies = \[\n(.*?)\n\]", (here / "pyproject.toml").read_text(), re.S)[1]
    lock = (here / "uv.lock").read_text()
    for name, version in re.findall(r'"([\w.-]+)([^";]*)', wanted):
        assert version.startswith("=="), name
        assert f'name = "{name}"\nversion = "{version[2:]}"' in lock, name


@pytest.mark.skipif(sys.platform == "win32", reason="permisos de Unix")
def test_the_folder_is_only_for_its_owner(tmp_path):
    (tmp_path / "a").mkdir(mode=0o755)
    assert Store(tmp_path / "a").root.stat().st_mode & 0o777 == 0o700


def test_the_walls_do_not_open_the_home(tmp_path, monkeypatch):
    home = tmp_path / "casa"
    store = Store(home / ".local/share/aedo")
    venv = store.root / "engines/kokoro/venv"
    venv.mkdir(parents=True)
    python = home / ".local/share/uv/python/cpython-3.12/bin"
    python.mkdir(parents=True)
    (venv / "pyvenv.cfg").write_text(f"home = {python}\n")
    monkeypatch.setattr(service.Path, "home", lambda: home)
    assert service._programs(store) == [python.parent]
    # El del propio programa, aunque todavía no haya motores.
    mine = home / "programa"
    mine.mkdir()
    (venv / "pyvenv.cfg").rename(mine / "pyvenv.cfg")
    monkeypatch.setattr(service.sys, "prefix", str(mine))
    assert service._programs(store) == [python.parent, mine]
    walls = service._walls(store)
    assert "ProtectHome=tmpfs" in walls and f'BindPaths="{store.root}"' in walls


def test_news_only_of_later_versions(monkeypatch):
    sent = []

    def say(v):
        monkeypatch.setattr(
            news.httpx, "get", lambda *a, **k: sent.append(k["headers"]) or SimpleNamespace(json=lambda: {"version": v})
        )
        return news.newest()

    assert say("99.0.0") == "99.0.0"
    # La app de Android pregunta como «Aedo»: así se cuentan aparte.
    assert sent == [{"User-Agent": "Aedo-Server"}]
    assert [say(v) for v in ("0.0.1", "99.0.0; rm -rf ~", None, 3)] == [None] * 4


def test_the_cache_stays_while_something_is_being_installed(tmp_path):
    m = Manager(Store(tmp_path))
    cache = tmp_path / "cache/uv"
    cache.mkdir(parents=True)
    m.busy["ocr"] = {"state": "installing"}
    m._tidy()
    assert cache.exists()
    m.busy.clear()
    m._tidy()
    assert not cache.exists()
    m.shutdown()


def test_a_beta_lives_next_to_the_usual_server(tmp_path, monkeypatch):
    src = Path(config.__file__).read_text("utf-8")
    assert "\nBETA = 0\n" in src
    module = type(config)("aedo_beta_config")
    monkeypatch.setitem(sys.modules, "aedo_beta_config", module)
    exec(compile(src.replace("\nBETA = 0\n", "\nBETA = 3\n"), "config", "exec"), module.__dict__)
    monkeypatch.delenv("AEDO_HOME", raising=False)
    assert module.PORT != config.PORT and module.data_dir() != config.data_dir()
    assert module.default_name() == config.default_name() + " Beta"
    monkeypatch.setattr(news, "BETA", 3)
    monkeypatch.setattr(news.httpx, "get", lambda *a, **k: pytest.fail("a beta asks for nothing"))
    assert news.newest() is None


def noted_book():
    book = a_book()
    first = book["chapters"][0]["blocks"][0]
    first["foot"] = [
        {"at": 2, "text": "Una nota.", "mark": 1, "lines": [{"page": 1, "x": 1, "y": 2, "w": 3, "h": 4, "from": 0, "to": 9}]}
    ]
    return book


def test_a_book_keeps_its_footnotes(linked):
    c, _, _ = linked
    book = noted_book()
    book["chapters"][0]["blocks"][0]["apart"] = True
    name = c.post("/api/library", json={**book, "parts": []}).json()["id"]
    assert c.get(f"/api/library/{name}/text").json()["chapters"] == book["chapters"]


def test_strange_footnotes_are_left_out(linked):
    c, _, _ = linked
    book = a_book()
    book["chapters"][0]["blocks"][0]["foot"] = [
        {"at": 99999, "text": "lejos"},
        {"at": "1", "text": "x"},
        {"at": 0, "text": " "},
        3,
    ]
    name = c.post("/api/library", json={**book, "parts": []}).json()["id"]
    assert "foot" not in c.get(f"/api/library/{name}/text").json()["chapters"][0]["blocks"][0]


def test_a_book_uploaded_without_its_footnotes_takes_them_later(linked):
    c, _, _ = linked
    name = c.post("/api/library", json={**a_book(), "parts": []}).json()["id"]
    book, url = noted_book(), f"/api/library/{name}"

    def there():
        return c.get(f"{url}/text").json()["chapters"]

    # Subirlo otra vez no lo toca.
    assert c.post("/api/library", json={**book, "parts": []}).json()["id"] == name
    assert there() == a_book()["chapters"]
    # De lo que llega solo se toman las notas, no los títulos ni los tipos.
    sly = noted_book()
    sly["chapters"][0]["title"] = "Otro título"
    sly["chapters"][0]["blocks"][0]["type"] = "code"
    assert c.post(f"{url}/feet", json={"chapters": sly["chapters"]}).status_code == 200
    assert there() == book["chapters"]
    # Las que ya están no se cambian por otras.
    other = noted_book()
    other["chapters"][0]["blocks"][0]["foot"][0]["text"] = "Otra."
    c.post(f"{url}/feet", json={"chapters": other["chapters"]})
    assert there() == book["chapters"]


def test_footnotes_are_only_added_by_whoever_uploaded_it_and_to_the_same_text(linked):
    c, store, _ = linked
    name = c.post("/api/library", json={**a_book(), "parts": []}).json()["id"]
    url = f"/api/library/{name}"
    chapters = noted_book()["chapters"]
    other = someone_else(store)
    assert c.post(f"{url}/feet", json={"chapters": chapters}, headers=other).status_code == 409
    longer = noted_book()["chapters"]
    longer[0]["blocks"][0]["text"] += " Y algo más."
    for bad in (longer, [], None, "x"):
        assert c.post(f"{url}/feet", json={"chapters": bad}).status_code == 409
    assert c.get(f"{url}/text").json()["chapters"] == a_book()["chapters"]
    # Cambia de manos mientras llegan: se vuelve a mirar al guardarlas.
    assert app_module.Shelf(store.root).annotate(name, chapters, lambda _: False) is False
    assert c.get(f"{url}/text").json()["chapters"] == a_book()["chapters"]
    # Si otro dispositivo lo ha hecho privado, el de antes ya no está y no vuelve a aparecer.
    new = c.post(url, json={"private": True}).json()["id"]
    assert c.post(f"{url}/feet", json={"chapters": chapters}).status_code == 404
    assert [b["id"] for b in c.get("/api/library").json()["books"]] == [new]
