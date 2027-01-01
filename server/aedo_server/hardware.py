"""Qué tarjeta gráfica hay y cuánta memoria le queda."""

from __future__ import annotations

import platform
import re
import shutil
import subprocess
import sys
import time
from dataclasses import dataclass
from pathlib import Path

from . import vulkan


@dataclass
class Gpu:
    name: str
    kind: str  # "cuda" (NVIDIA), "vulkan" (las demás tarjetas), "apple" o "cpu"
    vram_total_mb: int = 0
    vram_used_mb: int = 0
    driver: int = 0  # versión principal del controlador; 0 si no se sabe
    arch: float = 0  # generación de la tarjeta: 6.x GTX 10, 7.5 RTX 20 y GTX 16, 8.6 RTX 30, 8.9 RTX 40, 12.0 RTX 50
    busy: int = 0  # lo que está trabajando, de 0 a 100; 0 si no se sabe
    vulkan: bool = False  # la tarjeta también responde por Vulkan, que es lo que usan los motores


def run(cmd: list[str], timeout: float = 10) -> str:
    flags = {"creationflags": 0x08000000} if sys.platform == "win32" else {}  # sin ventana negra
    try:
        r = subprocess.run(cmd, capture_output=True, text=True, timeout=timeout, encoding="utf-8", errors="replace", **flags)
        return r.stdout if r.returncode == 0 else ""
    except (OSError, subprocess.SubprocessError):
        return ""


def _smi() -> str | None:
    if found := shutil.which("nvidia-smi"):
        return found
    if sys.platform == "win32":
        import os

        p = os.path.join(os.environ.get("SystemRoot", r"C:\Windows"), "System32", "nvidia-smi.exe")
        return p if os.path.exists(p) else None
    return None


_cache: tuple[float, Gpu] | None = None


def gpu(max_age: float = 2) -> Gpu:
    """La GPU con más memoria, o el procesador si no hay ninguna compatible."""
    global _cache
    if _cache and time.monotonic() - _cache[0] < max_age:
        return _cache[1]
    found = _detect()
    _cache = (time.monotonic(), found)
    return found


def _detect() -> Gpu:
    if smi := _smi():
        ask = "name,memory.total,memory.used,driver_version"
        # Los controladores antiguos no saben decir la generación, y con ella rechazan la pregunta entera.
        out = run([smi, f"--query-gpu={ask},compute_cap,utilization.gpu", "--format=csv,noheader,nounits"]) or run(
            [smi, f"--query-gpu={ask}", "--format=csv,noheader,nounits"]
        )
        best: Gpu | None = None
        for line in out.splitlines():
            g = parse_smi(line)
            if g and (best is None or g.vram_total_mb > best.vram_total_mb):
                best = g
        if best:
            best.vulkan = any(c["vendor"] == vulkan.NVIDIA and c["kind"] == "discrete" for c in vulkan.cards())
            return best
    if sys.platform == "darwin" and platform.machine() == "arm64":
        mem = run(["sysctl", "-n", "hw.memsize"]).strip()
        name = run(["sysctl", "-n", "machdep.cpu.brand_string"]).strip() or "Apple Silicon"
        return Gpu(name, "apple", int(mem) // 1_048_576 if mem.isdigit() else 0)
    # Las integradas van unas treinta veces más despacio que la voz: con ellas es mejor el procesador.
    cards = [c for c in vulkan.cards() if c["kind"] == "discrete"]
    amd = amd_memory()
    if cards:
        c = max(cards, key=lambda c: c["vram_mb"])
        used = min((u for total, u in amd if abs(total - c["vram_mb"]) < 600), default=0) if c["vendor"] == vulkan.AMD else 0
        return Gpu(re.sub(r"\s*\(.*\)$", "", c["name"]), "vulkan", c["vram_mb"], used, vulkan=True)
    if amd and max(amd)[0] >= 3500:
        return Gpu("AMD Radeon", "vulkan", *max(amd))
    return Gpu(cpu_name(), "cpu")


def amd_memory() -> list[tuple[int, int]]:
    """Memoria total y ocupada de cada tarjeta AMD, que en Linux cuenta el propio núcleo."""
    out = []
    for total in Path("/sys/class/drm").glob("card*/device/mem_info_vram_total"):
        try:
            used = total.with_name("mem_info_vram_used")
            out.append((int(total.read_text()) // 1_048_576, int(used.read_text()) // 1_048_576))
        except (OSError, ValueError):
            continue
    return out


def parse_smi(line: str) -> Gpu | None:
    parts = [p.strip() for p in line.split(",")]
    if len(parts) < 4 or not parts[1].isdigit():
        return None
    driver = parts[3].split(".")[0]
    try:
        arch = float(parts[4])
    except (IndexError, ValueError):
        arch = 0
    used = int(parts[2]) if parts[2].isdigit() else 0
    busy = int(parts[5]) if len(parts) > 5 and parts[5].isdigit() else 0
    return Gpu(parts[0], "cuda", int(parts[1]), used, int(driver) if driver.isdigit() else 0, arch, busy)


def cpu_name() -> str:
    if sys.platform.startswith("linux"):
        try:
            with open("/proc/cpuinfo", encoding="utf-8") as f:
                for line in f:
                    if line.startswith("model name"):
                        return line.split(":", 1)[1].strip()
        except OSError:
            pass
    if sys.platform == "darwin":
        return run(["sysctl", "-n", "machdep.cpu.brand_string"]).strip() or "Mac"
    return platform.processor() or "Procesador"
