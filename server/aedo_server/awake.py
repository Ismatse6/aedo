"""Evita que el ordenador se duerma solo mientras alguien escucha desde otro sitio."""

from __future__ import annotations

import contextlib
import os
import shutil
import signal
import subprocess
import sys
import time

from .text import tr

LINGER = 300  # segundos después de la última frase: la app pide varias por adelantado


class Awake:
    """Se llama siempre desde el mismo hilo: en Windows el permiso pertenece al hilo que lo pide."""

    def __init__(self):
        self.on = False
        self.proc: subprocess.Popen | None = None

    def refresh(self, used: float) -> None:
        wanted = time.monotonic() - used < LINGER
        if wanted and (not self.on or (self.proc and self.proc.poll() is not None)):
            self._hold()
        elif not wanted and self.on:
            self.release()

    def _hold(self) -> None:
        self.on = True
        if sys.platform == "win32":
            self._windows(0x80000000 | 0x00000001)  # ES_CONTINUOUS | ES_SYSTEM_REQUIRED
            return
        if self.proc:
            return  # ya se intentó y el sistema no lo permite
        me = str(os.getpid())
        if sys.platform == "darwin":
            cmd = ["caffeinate", "-i", "-w", me]
        elif shutil.which("systemd-inhibit"):
            # Termina con el servidor aunque este se cierre de golpe.
            why = tr("Aedo está leyendo en voz alta", "Aedo is reading aloud")
            cmd = ["systemd-inhibit", "--what=idle:sleep", "--who=Aedo", f"--why={why}", "tail", f"--pid={me}", "-f", os.devnull]
        else:
            return
        with contextlib.suppress(OSError):
            quiet = subprocess.DEVNULL
            self.proc = subprocess.Popen(cmd, stdin=quiet, stdout=quiet, stderr=quiet, start_new_session=True)

    def release(self) -> None:
        self.on = False
        if sys.platform == "win32":
            self._windows(0x80000000)
        if self.proc:
            with contextlib.suppress(OSError):
                os.killpg(self.proc.pid, signal.SIGTERM)
                self.proc.wait(3)
            self.proc = None

    @staticmethod
    def _windows(flags: int) -> None:
        import ctypes

        with contextlib.suppress(AttributeError, OSError):
            ctypes.windll.kernel32.SetThreadExecutionState(flags)
