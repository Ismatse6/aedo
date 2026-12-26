"""Graba la hoja que se lee en la portada con un servidor de Aedo y mide cuándo suena cada palabra.

    AEDO_URL=http://localhost:7333 AEDO_TOKEN=... python scripts/narrate.py [en|es] [id ...]

Necesita ffmpeg y un Python con faster-whisper. Lee los textos de site/public (antes, node scripts/home.mjs).
"""
import difflib, hashlib, json, os, re, subprocess, sys, tempfile, unicodedata, urllib.request
from html.parser import HTMLParser
from pathlib import Path

import numpy

PUBLIC = Path(__file__).resolve().parent.parent / "site/public"
VOICE = {"en": ("orfeo", "en-GB"), "es": ("anselmo", "es-ES")}
PAPER = {"en": ("talia", "en-US"), "es": ("demodoco", "es-ES")}
# Cómo se escribe para que suene bien.
SOUNDS = {"Međedović": "Medyédovich"}


class Texts(HTMLParser):
    """Lo que lleva data-say, sin lo que el narrador se salta (clase j)."""

    def __init__(self):
        super().__init__()
        self.found, self.at, self.depth, self.skip = {}, None, 0, 0

    def handle_starttag(self, tag, attrs):
        a = dict(attrs)
        if self.at is None and "data-say" in a:
            self.at, self.depth = a["data-say"], 1
            self.found[self.at] = ""
        elif self.at is not None:
            self.depth += 1
            if self.skip or "j" in (a.get("class") or "").split():
                self.skip += 1

    def handle_endtag(self, tag):
        if self.at is None:
            return
        self.depth -= 1
        self.skip = max(0, self.skip - 1)
        if not self.depth:
            self.at = None

    def handle_data(self, data):
        if self.at is not None and not self.skip:
            self.found[self.at] += data


def speak(text, voice, lang, out):
    for a, b in SOUNDS.items():
        text = text.replace(a, b)
    body = json.dumps({"text": text, "voice": voice, "engine": "qwen", "lang": lang, "format": "wav"}).encode()
    req = urllib.request.Request(os.environ["AEDO_URL"] + "/api/speech", body, {"Content-Type": "application/json", "Authorization": f"Bearer {os.environ['AEDO_TOKEN']}"})
    with urllib.request.urlopen(req, timeout=120) as r:
        out.write_bytes(r.read())


def pcm(file, rate):
    raw = ["ffmpeg", "-v", "error", "-i", str(file), "-f", "f32le", "-ac", "1", "-ar", str(rate), "-"]
    return numpy.frombuffer(subprocess.run(raw, check=True, capture_output=True).stdout, "f4")


plain = lambda w: re.sub(r"[^\w]", "", "".join(c for c in unicodedata.normalize("NFD", w.lower()) if not unicodedata.combining(c)))


def starts(model, file, words, lang):
    """El segundo en que empieza cada palabra: las que el reconocedor entiende, y las demás repartidas entre ellas."""
    segments, info = model.transcribe(pcm(file, 16000), language=lang, word_timestamps=True, beam_size=3)
    heard = [w for s in segments for w in s.words]
    known = {}
    for m in difflib.SequenceMatcher(None, [plain(w) for w in words], [plain(w.word) for w in heard], autojunk=False).get_matching_blocks():
        for k in range(m.size):
            known[m.a + k] = heard[m.b + k].start
    known.setdefault(0, 0.0)
    known[len(words)] = info.duration
    marks, out = sorted(known), []
    for i in range(len(words)):
        a = max(k for k in marks if k <= i)
        b = min(k for k in marks if k > i)
        size = lambda x, y: sum(len(w) + 1 for w in words[x:y])
        out.append(round(known[a] + (known[b] - known[a]) * size(a, i) / size(a, b), 2))
    return out, round(info.duration, 2), len(known) - 1


def main():
    import nvidia.cublas.lib, nvidia.cudnn.lib  # noqa: F401  faster-whisper las busca ya cargadas
    from faster_whisper import WhisperModel

    model = WhisperModel("deepdml/faster-whisper-large-v3-turbo-ct2", device="cuda", compute_type="int8_float16")
    for lang in [a for a in sys.argv[1:] if a in VOICE] or VOICE:
        only = [a for a in sys.argv[1:] if a not in VOICE]
        t = Texts()
        t.feed((PUBLIC / ("" if lang == "en" else "es") / "index.html").read_text())
        folder = PUBLIC / "voces" / lang
        folder.mkdir(parents=True, exist_ok=True)
        table = folder / "page.json"
        marks = json.loads(table.read_text()) if table.exists() else {}
        for key, text in t.found.items():
            if only and key not in only:
                continue
            words = text.split()
            voice, accent = (PAPER if key == "paper" else VOICE)[lang]
            with tempfile.TemporaryDirectory() as tmp:
                parts = re.split(r"(?<=[.:]) (?=[A-ZÁÉÍÓÚ])", " ".join(words))
                sound = []
                for p in parts:
                    speak(p if p[-1] in ".:!?" else p + ".", voice, accent, Path(tmp) / "a.wav")
                    x = pcm(Path(tmp) / "a.wav", 24000)
                    loud = numpy.flatnonzero(abs(x) > 0.006)
                    sound += [x[max(0, loud[0] - 600) : loud[-1] + 1800], numpy.zeros(9000, "f4")]
                mp3 = folder / f"{key}.mp3"
                make = ["ffmpeg", "-v", "error", "-y", "-f", "f32le", "-ar", "24000", "-ac", "1", "-i", "-", "-af", "loudnorm=I=-18:TP=-2,aresample=24000", "-b:a", "56k", str(mp3)]
                subprocess.run(make, input=numpy.concatenate(sound).tobytes(), check=True)
            at, seconds, sure = starts(model, mp3, words, lang)
            marks[key] = {"v": hashlib.sha1(mp3.read_bytes()).hexdigest()[:8], "d": seconds, "at": at}
            print(lang, key, f"{seconds} s, {sure} de {len(words)} palabras reconocidas", flush=True)
        table.write_text(json.dumps({k: marks[k] for k in t.found}, separators=(",", ":")) + "\n")


main()
