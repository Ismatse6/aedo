"""Catálogo de motores: qué instalar, qué descargar y qué equipo necesitan.

Las versiones van fijadas a propósito. Son combinaciones probadas: una versión nueva de una
dependencia ha roto estos modelos más de una vez.
"""

from __future__ import annotations

import os
import platform
import sys
from dataclasses import dataclass, field

from .config import SITE
from .hardware import Gpu
from .text import tr

GGUF = "https://huggingface.co/Serveurperso/Qwen3-TTS-GGUF/resolve/b7ee2e8c7459c3bea99da23e3d178125a7d1713c/"
# Los paquetes de los motores se eligen entre los que había este día: uno que alguien estropee después no entra solo.
FROZEN = "2026-12-25"
KOKORO = "https://github.com/thewh1teagle/kokoro-onnx/releases/download/model-files-v1.0/"


@dataclass(frozen=True)
class File:
    url: str
    name: str
    size: int
    sha256: str = ""


@dataclass(frozen=True)
class Torch:
    repo: str  # modelo de Hugging Face
    repo_mb: int
    disk_mb: int
    vram_mb: int
    revision: str


@dataclass(frozen=True)
class Spec:
    id: str
    name: str
    description: str
    worker: str
    packages: list[str]
    disk_mb: int
    license: str
    languages: list[str]
    vram_mb: int = 0  # memoria que llega a ocupar con las frases más largas
    gpu: bool = False  # si no, también funciona solo con el procesador
    files: tuple[File, ...] = ()
    torch: Torch | None = None  # la otra forma de mover el mismo modelo, para NVIDIA sin Vulkan
    rank: int = 0  # calidad: gana el más alto que quepa
    extra: dict = field(default_factory=dict)


QWEN_LANGS = ["es", "en", "fr", "it", "pt", "de", "ja", "zh", "ko", "ru"]
QWEN_PACKAGES = [
    "faster-qwen3-tts==0.5.4",
    "qwen-tts-hf==0.1.1.post1",
    "transformers==5.15.1",
]

GGML_PACKAGES = ["numpy==2.5.5", "soundfile==0.14.0"]
CODEC = File(
    GGUF + "qwen-tokenizer-12hz-Q8_0.gguf",
    "codec.gguf",
    291150624,
    "1883beeed99348fc35e23dd225e9082f93f6f8c109330a33d935baa8acdbfd94",
)
# La biblioteca que mueve el modelo, compilada por scripts/voz.sh para cada sistema.
LIBRARIES = {
    (system, machine): File(f"{SITE}/dl/voz/libqwen-f7e9ad5-2-{name}.xz", "voz.lib.xz", size, sha)
    for system, machine, name, size, sha in [
        ("linux", "x86_64", "linux-x86_64.so", 5926636, "553cfb2029d155b58669deb6f61abc0a48e2793b69ef3d424e10866590e54175"),
        ("darwin", "arm64", "macos-arm64.dylib", 800156, "25555b7bb0e8c5daac925aab32e6be286ee8ee019eae31ae98accf1d44d8ceb5"),
        ("win32", "x86_64", "windows-x86_64.dll", 5428064, "4743fd7548597ef77813060d4f1370a7d26e5e9fbf4df0919a0cbdd2747319e0"),
    ]
}

SPECS: list[Spec] = [
    Spec(
        id="qwen",
        name="Homero",
        description=tr(
            "La voz más natural, con narradores propios de Aedo en varios idiomas. Usa Qwen3-TTS 1.7B.",
            "The most natural voice, with Aedo's own narrators in several languages. Uses Qwen3-TTS 1.7B.",
        ),
        worker="qwen_ggml",
        packages=GGML_PACKAGES,
        files=(
            File(
                GGUF + "qwen-talker-1.7b-base-Q8_0.gguf",
                "voz.gguf",
                2079448256,
                "4b9a33a236908dd9435a42f7a396e38038329d053b704342a6413c08544c4fda",
            ),
            CODEC,
        ),
        disk_mb=2700,
        vram_mb=4350,
        gpu=True,
        torch=Torch("Qwen/Qwen3-TTS-12Hz-1.7B-Base", 4560, 11000, 5200, "fd4b254389122332181a7c3db7f27e918eec64e3"),
        license="Apache 2.0",
        languages=QWEN_LANGS,
        rank=30,
    ),
    Spec(
        id="qwen-small",
        name="Hesíodo",
        description=tr(
            "Los mismos narradores en un modelo más pequeño, para tarjetas con menos memoria. Usa Qwen3-TTS 0.6B.",
            "The same narrators in a smaller model, for cards with less memory. Uses Qwen3-TTS 0.6B.",
        ),
        worker="qwen_ggml",
        packages=GGML_PACKAGES,
        files=(
            File(
                GGUF + "qwen-talker-0.6b-base-Q8_0.gguf",
                "voz.gguf",
                992615488,
                "d54dbaf10591421fa764ed630d764efa717ae40cd959bd48c66d4eb1af226426",
            ),
            CODEC,
        ),
        disk_mb=1600,
        vram_mb=3100,
        gpu=True,
        torch=Torch("Qwen/Qwen3-TTS-12Hz-0.6B-Base", 2520, 9000, 3200, "5d83992436eae1d760afd27aff78a71d676296fc"),
        license="Apache 2.0",
        languages=QWEN_LANGS,
        rank=20,
    ),
    Spec(
        id="kokoro",
        name="Kokoro",
        description=tr(
            "Ligero y muy rápido. Funciona en cualquier ordenador, también sin tarjeta gráfica.",
            "Light and very fast. Runs on any computer, even without a graphics card.",
        ),
        worker="kokoro",
        packages=["kokoro-onnx==0.6.1", "onnxruntime>=1.20.1"],
        files=(
            File(
                KOKORO + "kokoro-v1.0.onnx",
                "kokoro-v1.0.onnx",
                325532387,
                "7d5df8ecf7d4b1878015a32686053fd0eebe2bc377234608764cc0ef3636a6c5",
            ),
            File(
                KOKORO + "voices-v1.0.bin",
                "voices-v1.0.bin",
                28214398,
                "bca610b8308e8d99f32e6fe4197e7ec01679264efed0cac9140fe9c29f1fbf7d",
            ),
        ),
        disk_mb=800,
        license="Apache 2.0 + GPL 3.0 (espeak-ng)",
        languages=["es", "en", "fr", "it", "pt", "hi"],
        rank=10,
    ),
]
# No es una voz: reconoce el texto de los documentos escaneados. Sus modelos vienen dentro del paquete.
OCR = Spec(
    id="ocr",
    name=tr("Lector de escaneados", "Scan reader"),
    description=tr(
        "Reconoce el texto de los documentos que son imágenes.",
        "Recognises the text of documents made of images.",
    ),
    worker="ocr",
    packages=["rapidocr==3.10.1", "onnxruntime>=1.20.1", "opencv-python-headless>=4.10"],
    disk_mb=500,
    license="Apache 2.0",
    languages=[],
)
# Tampoco son voces: son los modelos de lenguaje que traducen y que averiguan quién habla en una novela.
# Los mueve llama.cpp, que publica un programa ya compilado para cada sistema.
LLAMA = "https://github.com/ggml-org/llama.cpp/releases/download/b13725/llama-b13725-bin-"
PROGRAMS = {
    key: File(LLAMA + name, name, size, sha)
    for key, name, size, sha in [
        (("linux", "x86_64"), "ubuntu-vulkan-x64.tar.gz", 29526805, "2722c8ec7f67fa5a30e8998f6a4b72b776246450e646026fee78f7d8f194a86c"),
        (("linux", "arm64"), "ubuntu-vulkan-arm64.tar.gz", 24955518, "0da1733fa2bc07520fb7069df4f623cdcc14b3e81bbbc1793918d0cf1e37f375"),
        (("win32", "x86_64"), "win-vulkan-x64.zip", 31192002, "93cf3156dadbaaed7759e25ef47632929f73ae99acf8f5161c4c88f4c5c1c531"),
        (("darwin", "arm64"), "macos-arm64.tar.gz", 17924296, "eab1f1f48b82703186b7923bdcb185963711d57b358d46d7e3459476492e5fff"),
    ]
}  # fmt: skip
# Lo que Iris ha aprendido a traducir.
IRIS = {"es", "en", "fr", "it", "de", "pt", "ja", "zh", "ko", "ru", "nl", "pl", "tr", "ar", "uk", "cs", "hi", "id", "vi", "th", "he", "fa"}  # fmt: skip
TEXTS: list[Spec] = [
    Spec(
        id="hermes",
        name="Hermes",
        description=tr(
            "Traduce con naturalidad y reconoce a los personajes de una novela. Usa Gemma 4 12B.",
            "Translates naturally and recognises the characters of a novel. Uses Gemma 4 12B.",
        ),
        worker="llama",
        packages=[],
        files=(
            File(
                "https://huggingface.co/google/gemma-4-12B-it-qat-q4_0-gguf/resolve/29d097773436b69ff9feafd636ab4cf873786537/gemma-4-12b-it-qat-q4_0.gguf",
                "texto.gguf",
                6975879296,
                "93567e57a8fe10b23569b9d9ec38cd005deedf71e29477c421a4b83f418a538b",
            ),
        ),
        disk_mb=7200,
        vram_mb=7500,
        gpu=True,
        license="Apache 2.0",
        languages=[],
        rank=30,
        extra={"cast": True, "ctx": 8192},
    ),
    Spec(
        id="iris",
        name="Iris",
        description=tr(
            "Traduce en cualquier ordenador, con menos soltura que Hermes. Usa Hy-MT3 1.8B.",
            "Translates on any computer, less fluently than Hermes. Uses Hy-MT3 1.8B.",
        ),
        worker="llama",
        packages=[],
        files=(
            File(
                "https://huggingface.co/tencent/Hy-MT3-1.8B-GGUF/resolve/02969629feae5b30a9c084179517a5de188f8862/Hy-MT3-1.8B-Q8_0.gguf",
                "texto.gguf",
                1908528448,
                "03e246991a57d31fe01ac203331e032eabd327ffd0098e570411b811f6119af8",
            ),
        ),
        disk_mb=2100,
        vram_mb=2500,
        license="Apache 2.0",
        languages=[],
        rank=10,
        extra={"ctx": 4096, "langs": IRIS},
    ),
]
BY_ID = {s.id: s for s in [*SPECS, OCR, *TEXTS]}


def machine() -> tuple[str, str]:
    m = platform.machine().lower()
    return sys.platform, {"amd64": "x86_64", "aarch64": "arm64"}.get(m, m)


def program() -> File | None:
    return PROGRAMS.get(machine())


def library() -> File | None:
    return LIBRARIES.get(machine())


def with_torch(gpu: Gpu) -> bool:
    """PyTorch es la reserva: ocupa cuatro veces más y va a la mitad de velocidad. Se puede forzar con AEDO_TORCH=1."""
    return gpu.kind == "cuda" and (os.environ.get("AEDO_TORCH") == "1" or not gpu.vulkan or not library())


def needs(spec: Spec, gpu: Gpu) -> tuple[int, int]:
    """Memoria gráfica y disco que pide en este equipo, en MB."""
    return (spec.torch.vram_mb, spec.torch.disk_mb) if spec.torch and with_torch(gpu) else (spec.vram_mb, spec.disk_mb)


def fits(spec: Spec, gpu: Gpu) -> bool:
    if spec.worker == "llama" and not program():
        return False
    if not spec.gpu:
        return True
    if spec.worker == "llama":
        # Los modelos de lenguaje caben justos en una tarjeta de 8 GB: lo que falte va al procesador, y tarda algo más.
        return (
            gpu.kind != "cpu"
            and gpu.vulkan | (gpu.kind == "apple")
            and gpu.vram_total_mb >= spec.vram_mb * (2 if gpu.kind == "apple" else 1)
        )
    if gpu.kind == "cpu" or problem(gpu) or not (library() or with_torch(gpu)):
        return False
    vram = needs(spec, gpu)[0]
    if gpu.kind == "apple":  # la memoria es la de todo el equipo
        return gpu.vram_total_mb >= vram * 2.2
    # El escritorio y el navegador también usan memoria: hay que dejarles sitio.
    return gpu.vram_total_mb >= vram + 700


def recommended(gpu: Gpu, among: list[Spec] = SPECS) -> Spec | None:
    return max((s for s in among if fits(s, gpu)), key=lambda s: s.rank, default=None)


def companions(voice: Spec, gpu: Gpu) -> list[Spec]:
    """Los modelos de lenguaje que convienen con esa voz: el mejor y, si se tienen que turnar, además uno que quepa con ella."""
    best = recommended(gpu, TEXTS)
    if not best or together(voice, best, gpu):
        return [best] if best else []
    return [best, *(s for s in TEXTS if s is not best and fits(s, gpu) and together(voice, s, gpu))]


def speaks(text: Spec, lang: str) -> bool:
    """Ese modelo de lenguaje sabe traducir a ese idioma."""
    return "langs" not in text.extra or lang in text.extra["langs"]


def together(voice: Spec | None, text: Spec, gpu: Gpu) -> bool:
    """Si la voz y el modelo de lenguaje caben a la vez en la tarjeta. Si no, se turnan."""
    if gpu.kind == "cpu" or not voice or not voice.vram_mb:
        return True
    total = gpu.vram_total_mb / (2 if gpu.kind == "apple" else 1)
    return total >= needs(voice, gpu)[0] + text.vram_mb + 500


def problem(gpu: Gpu) -> str | None:
    """Por qué esta tarjeta no puede con los motores grandes, aparte de la memoria."""
    if gpu.kind == "vulkan" and not gpu.vulkan:
        return tr(
            "Falta el controlador Vulkan de la tarjeta. Instala mesa-vulkan-drivers (en Arch, vulkan-radeon) y repite la instalación.",
            "The Vulkan driver of the card is missing. Install mesa-vulkan-drivers (vulkan-radeon on Arch) and run the installer again.",
        )
    if not with_torch(gpu):
        return None
    if gpu.arch and gpu.arch < 7.5:
        return tr(
            "Los motores Homero y Hesíodo necesitan una tarjeta RTX o GTX 16.",
            "The Homero and Hesíodo engines need an RTX or GTX 16 card.",
        )
    if gpu.driver and gpu.driver < (570 if gpu.arch >= 12 else 528):
        return tr(
            f"El controlador de NVIDIA es muy antiguo ({gpu.driver}). Actualízalo y repite la instalación.",
            f"The NVIDIA driver is too old ({gpu.driver}). Update it and run the installer again.",
        )
    return None


def torch_packages(gpu: Gpu) -> list[str]:
    """PyTorch, en la compilación que entiende este controlador. Se pide a su propio índice: en Windows, PyPI solo lo tiene sin CUDA."""
    if gpu.driver == 0 or gpu.driver >= 580:
        version, audio, cuda = "2.16.0", "2.11.1", "cu132"
    elif gpu.arch >= 12:  # la serie RTX 50 no existe para CUDA 12.6
        version, audio, cuda = "2.11.0", "2.11.0", "cu128"
    else:
        version, audio, cuda = "2.14.1", "2.11.0", "cu126"
    return [f"torch=={version}", f"torchaudio=={audio}", "--torch-backend", cuda]
