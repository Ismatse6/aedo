"""Rutas, ajustes y dispositivos enlazados."""

from __future__ import annotations

import contextlib
import json
import os
import platform
import secrets
import socket
import sys
import threading
import time
from dataclasses import asdict, dataclass, field
from hashlib import sha256
from pathlib import Path

# Qué beta es, si lo es. La pone scripts/beta.sh: es otro servidor, que convive en el mismo ordenador con el de siempre.
BETA = 0
PORT = 7334 if BETA else 7333
SUFFIX = " Beta" if BETA else ""
SITE = os.environ.get("AEDO_SITE", "https://aedo.fyi").rstrip("/")
# Sigue abierta: quien usa la app en el navegador tiene allí sus libros.
OLD_SITE = "https://aedo-voz.vercel.app"


def data_dir() -> Path:
    if custom := os.environ.get("AEDO_HOME"):
        return Path(custom).expanduser()
    if sys.platform == "win32":
        return Path(os.environ.get("LOCALAPPDATA", Path.home() / "AppData/Local")) / f"Aedo{SUFFIX}"
    if sys.platform == "darwin":
        return Path.home() / "Library/Application Support" / f"Aedo{SUFFIX}"
    return Path(os.environ.get("XDG_DATA_HOME", Path.home() / ".local/share")) / ("aedo-beta" if BETA else "aedo")


def default_name() -> str:
    return (platform.node() or socket.gethostname() or "Aedo").split(".")[0] + SUFFIX


@dataclass
class Device:
    id: str
    name: str
    token: str  # SHA-256 del token: el original solo lo tiene el dispositivo.
    created: float
    seen: float = 0
    by: str = ""  # el dispositivo que lo invitó; vacío, el propio ordenador
    fresh: bool = False  # el administrador todavía no ha visto que se ha enlazado


@dataclass
class Config:
    server_id: str = field(default_factory=lambda: secrets.token_hex(6))
    name: str = field(default_factory=default_name)
    port: int = PORT
    engine: str | None = None
    idle_minutes: int = 60  # sin nadie escuchando, el motor suelta la memoria gráfica; 0: nunca
    paused: bool = False  # el administrador ha parado los trabajos que no son escuchar: análisis, traducciones y descargas
    share: str | None = None  # None, "tailscale" o "tunnel"
    lan: bool = True  # atiende a la red de casa, sin cifrar; si no, solo por Tailscale, el túnel o este ordenador
    notices: bool = True  # mira una vez al día si hay una versión nueva
    use: str | None = None  # quién lo usa: "personal", "family" o "anonymous"; None: nadie lo ha dicho, como "personal"
    owners: list[str] | None = None  # los dispositivos del administrador; None: todavía no se ha enlazado ninguno
    admins: list[str] = field(default_factory=list)  # en una familia, las personas que lo administran
    books_gb: float = 100  # lo que pueden ocupar entre todos los libros subidos
    uploads: str = "all"  # quién sube libros: "all", todos; "some", solo los de `uploaders`. El administrador, siempre
    uploaders: list[str] | None = None  # personas en una familia, dispositivos fuera de ella; None: aún no se ha elegido
    uploads_day: int | None = None  # libros que puede subir cada uno en un día; None: los que quiera
    view: dict | None = None  # cómo se ve la biblioteca del servidor: agrupada, ordenada y con qué aspecto
    devices: list[Device] = field(default_factory=list)


def digest(token: str) -> str:
    return sha256(token.encode()).hexdigest()


class Store:
    """El archivo de ajustes. Lo comparten el servicio y la línea de comandos."""

    def __init__(self, root: Path | None = None):
        self.root = root or data_dir()
        self.root.mkdir(parents=True, exist_ok=True, mode=0o700)
        if sys.platform != "win32":
            with contextlib.suppress(OSError):  # los libros y las notas no son para otros usuarios del ordenador
                self.root.chmod(0o700)
        self.path = self.root / "config.json"
        self.lock = threading.RLock()
        self._stamp: tuple[int, int] | None = None
        self._value = Config()
        self.read()

    def read(self) -> Config:
        with self.lock:
            try:
                st = self.path.stat()
            except FileNotFoundError:
                self.write()
                return self._value
            stamp = (st.st_mtime_ns, st.st_size)
            if stamp != self._stamp:
                try:
                    raw = json.loads(self.path.read_text("utf-8"))
                except ValueError as e:
                    raise SystemExit(f"El archivo de ajustes está dañado: {self.path}\n{e}") from e
                known = {k: v for k, v in raw.items() if k in Config.__dataclass_fields__}
                known["devices"] = [
                    Device(**{k: v for k, v in d.items() if k in Device.__dataclass_fields__}) for d in raw.get("devices", [])
                ]
                if "owners" not in raw and known["devices"]:
                    # De una versión sin administrador: lo es quien enlazó el primero.
                    known["owners"] = [min(known["devices"], key=lambda d: d.created).id]
                self._value = Config(**known)
                self._stamp = stamp
            return self._value

    def write(self) -> None:
        with self.lock:
            tmp = self.path.with_suffix(f".{os.getpid()}.tmp")
            fd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
            with os.fdopen(fd, "w", encoding="utf-8") as f:
                json.dump(asdict(self._value), f, indent=2, ensure_ascii=False)
            os.replace(tmp, self.path)
            st = self.path.stat()
            self._stamp = (st.st_mtime_ns, st.st_size)

    def update(self, **values) -> Config:
        with self.lock:
            cfg = self.read()
            for k, v in values.items():
                setattr(cfg, k, v)
            self.write()
            return cfg

    # Dispositivos

    def add_device(self, name: str, person: bool = False, by: str | None = None) -> tuple[Device, str]:
        """Con `person`, lo enlaza alguien desde la app. El primero es del administrador.

        `by` es quién lo invitó. De los que llegan con una invitación se avisa al administrador.
        """
        token = secrets.token_urlsafe(32)
        with self.lock:
            cfg = self.read()
            clean = "".join(c for c in name if c.isprintable()).strip()[:60]
            dev = Device(secrets.token_hex(4), clean or "Dispositivo", digest(token), time.time(), time.time())
            dev.by, dev.fresh = by or "", by is not None and bool(cfg.owners or cfg.admins)
            cfg.devices.append(dev)
            if person and cfg.owners is None:
                cfg.owners = [dev.id]
            self.write()
        return dev, token

    def remove_device(self, device_id: str) -> bool:
        with self.lock:
            cfg = self.read()
            before = len(cfg.devices)
            cfg.devices = [d for d in cfg.devices if d.id != device_id]
            if cfg.owners:
                # Si no queda ninguno no hereda nadie: se elige otro en el propio ordenador.
                cfg.owners = [d for d in cfg.owners if d != device_id]
            self.write()
            return len(cfg.devices) < before

    def known(self, device_id: str) -> bool:
        """El administrador ya sabe de este dispositivo."""
        with self.lock:
            dev = next((d for d in self.read().devices if d.id == device_id), None)
            if dev and dev.fresh:
                dev.fresh = False
                self.write()
            return dev is not None

    def set_owner(self, device_id: str, on: bool) -> bool:
        with self.lock:
            cfg = self.read()
            if all(d.id != device_id for d in cfg.devices):
                return False
            rest = [d for d in cfg.owners or [] if d != device_id]
            cfg.owners = [*rest, device_id] if on else rest
            self.write()
            return True

    def set_admin(self, person: str, on: bool) -> None:
        with self.lock:
            rest = [p for p in self.read().admins if p != person]
            self.update(admins=[*rest, person] if on else rest)

    def find_token(self, token: str) -> Device | None:
        if not token:
            return None
        h = digest(token)
        with self.lock:
            for d in self.read().devices:
                if secrets.compare_digest(d.token, h):
                    self.touch(d)
                    return d
        return None

    def touch(self, dev: Device) -> None:
        # Basta con saber el día en que se usó: así no se escribe en disco a cada frase.
        with self.lock:
            if time.time() - dev.seen > 3600:
                dev.seen = time.time()
                self.write()
