"""Pregunta a Vulkan qué tarjetas hay, sin bibliotecas añadidas.

Los controladores de vídeo se cargan dentro de quien pregunta, y alguno falla de mala manera. Por eso se hace
en un proceso aparte (`python -m aedo_server.vulkan`), que escribe el resultado en JSON.
"""

from __future__ import annotations

import ctypes as C
import json
import struct
import sys
from functools import lru_cache

NVIDIA, AMD = 0x10DE, 0x1002
KINDS = {1: "integrated", 2: "discrete", 3: "virtual", 4: "cpu"}
LOADER = "vulkan-1.dll" if sys.platform == "win32" else "libvulkan.so.1"


class AppInfo(C.Structure):
    _fields_ = [
        ("type", C.c_int), ("next", C.c_void_p), ("app", C.c_char_p), ("app_version", C.c_uint32),
        ("engine", C.c_char_p), ("engine_version", C.c_uint32), ("api", C.c_uint32),
    ]  # fmt: skip


class InstanceInfo(C.Structure):
    _fields_ = [
        ("type", C.c_int), ("next", C.c_void_p), ("flags", C.c_uint32), ("app", C.POINTER(AppInfo)),
        ("layers", C.c_uint32), ("layer_names", C.c_void_p), ("extensions", C.c_uint32), ("extension_names", C.c_void_p),
    ]  # fmt: skip


def ask() -> list[dict]:
    vk = C.CDLL(LOADER)
    app = AppInfo(0, None, b"aedo", 1, b"aedo", 1, 1 << 22 | 2 << 12)
    info = InstanceInfo(1, None, 0, C.pointer(app), 0, None, 0, None)
    instance = C.c_void_p()
    if vk.vkCreateInstance(C.byref(info), None, C.byref(instance)):
        return []
    n = C.c_uint32()
    vk.vkEnumeratePhysicalDevices(instance, C.byref(n), None)
    cards = (C.c_void_p * n.value)()
    vk.vkEnumeratePhysicalDevices(instance, C.byref(n), cards)
    out = []
    for card in cards[: n.value]:
        # Solo se leen los primeros campos de cada estructura: el espacio de más es para el resto.
        props, memory = C.create_string_buffer(2048), C.create_string_buffer(1024)
        vk.vkGetPhysicalDeviceProperties(C.c_void_p(card), props)
        vk.vkGetPhysicalDeviceMemoryProperties(C.c_void_p(card), memory)
        api, _, vendor, _, kind = struct.unpack_from("<5I", props)
        name = props.raw[20:276].split(b"\0")[0].decode("utf-8", "replace")
        heaps = [struct.unpack_from("<QI", memory, 264 + 16 * i) for i in range(struct.unpack_from("<I", memory, 260)[0])]
        out.append({
            "name": name, "vendor": vendor, "kind": KINDS.get(kind, "other"), "api": [api >> 22 & 0x7F, api >> 12 & 0x3FF],
            "vram_mb": sum(size for size, flags in heaps if flags & 1) // 1_048_576,
        })  # fmt: skip
    vk.vkDestroyInstance(instance, None)
    return out


@lru_cache
def cards() -> list[dict]:
    """Las tarjetas capaces de mover los motores de voz. Se pregunta una vez: no cambian con el equipo encendido."""
    if sys.platform == "darwin":
        return []
    from .hardware import run

    try:
        found = json.loads(run([sys.executable, "-m", "aedo_server.vulkan"], timeout=20) or "[]")
    except ValueError:
        return []
    return [c for c in found if c["api"] >= [1, 2]]


if __name__ == "__main__":
    try:
        print(json.dumps(ask()))
    except (OSError, AttributeError):
        print("[]")  # no hay Vulkan en este equipo
