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
BY_ID = {s.id: s for s in [*SPECS, OCR]}


def library() -> File | None:
    machine = {"amd64": "x86_64", "aarch64": "arm64"}.get(platform.machine().lower(), platform.machine().lower())
    return LIBRARIES.get((sys.platform, machine))


def with_torch(gpu: Gpu) -> bool:
    """PyTorch es la reserva: ocupa cuatro veces más y va a la mitad de velocidad. Se puede forzar con AEDO_TORCH=1."""
    return gpu.kind == "cuda" and (os.environ.get("AEDO_TORCH") == "1" or not gpu.vulkan or not library())


def needs(spec: Spec, gpu: Gpu) -> tuple[int, int]:
    """Memoria gráfica y disco que pide en este equipo, en MB."""
    return (spec.torch.vram_mb, spec.torch.disk_mb) if spec.torch and with_torch(gpu) else (spec.vram_mb, spec.disk_mb)


def fits(spec: Spec, gpu: Gpu) -> bool:
    if not spec.gpu:
        return True
    if gpu.kind == "cpu" or problem(gpu) or not (library() or with_torch(gpu)):
        return False
    vram = needs(spec, gpu)[0]
    if gpu.kind == "apple":  # la memoria es la de todo el equipo
        return gpu.vram_total_mb >= vram * 2.2
    # El escritorio y el navegador también usan memoria: hay que dejarles sitio.
    return gpu.vram_total_mb >= vram + 700


def recommended(gpu: Gpu) -> Spec:
    return max((s for s in SPECS if fits(s, gpu)), key=lambda s: s.rank)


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
