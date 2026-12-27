"""Direcciones del servidor: la red de casa y el acceso seguro desde fuera."""

from __future__ import annotations

import json
import os
import platform
import re
import shutil
import socket
import subprocess
import sys
import tarfile
import threading
import time
from hashlib import sha256
from pathlib import Path

import httpx

from .config import BETA, Store
from .hardware import run
from .text import tr

# Una versión fija, con la huella de cada archivo. Se cambia a mano, y con cada versión de Aedo conviene mirar si hay otra.
CLOUDFLARED = "2026.12.2"
PRINTS = {
    "cloudflared-linux-amd64": "758796d8fdea3c095a6899865e50a7a80b99d12d63a6e0e881ac14dcb1da51c2",
    "cloudflared-linux-arm64": "4dcab96c353485a9b7f3919c2762f2875560553469460c821a696b6f16e2d947",
    "cloudflared-darwin-amd64.tgz": "f64432dc7b116f78f70853900cc2bb2fd8bc2d9b38acd704b23dcdce2cacfa97",
    "cloudflared-darwin-arm64.tgz": "9a01239dc2fbdb1af4b7ea7230db612069ae2e6a2ca4466ee70e18b04b7156e3",
    "cloudflared-windows-amd64.exe": "6957105acaf646bd45a85f651057bde93738a7124dc41d6324f8abfe530a7264",
}


# En Tailscale todo el ordenador comparte un nombre: la beta va por otra puerta para no quitarle la suya al de siempre.
DOOR = 8443 if BETA else 443


class ShareError(Exception):
    pass


def lan_ips() -> list[str]:
    """Direcciones en la red local; primero la que sale a internet."""
    out: list[str] = []
    with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as s:
        try:
            s.connect(("192.0.2.1", 9))  # no envía nada: solo pregunta por qué tarjeta saldría
            out.append(s.getsockname()[0])
        except OSError:
            pass
    try:
        for a in socket.getaddrinfo(socket.gethostname(), None, socket.AF_INET):
            out.append(a[4][0])
    except OSError:
        pass
    # Fuera las de VPN y contenedores, que desde el móvil no sirven.
    good = [ip for ip in dict.fromkeys(out) if not ip.startswith(("127.", "169.254.", "172.17.", "172.18."))]
    return sorted(good, key=lambda ip: ip.startswith("100."))


# Tailscale


def tailscale_bin() -> str | None:
    if found := shutil.which("tailscale"):
        return found
    for p in (r"C:\Program Files\Tailscale\tailscale.exe", "/Applications/Tailscale.app/Contents/MacOS/Tailscale"):
        if os.path.exists(p):
            return p
    return None


def tailscale_name() -> str | None:
    """Nombre completo de este equipo en Tailscale, si está conectado."""
    ts = tailscale_bin()
    if not ts:
        return None
    try:
        st = json.loads(run([ts, "status", "--json"], 5) or "{}")
    except ValueError:
        return None
    if st.get("BackendState") != "Running":
        return None
    return (st.get("Self") or {}).get("DNSName", "").rstrip(".") or None


def tailscale_on(port: int) -> str:
    ts = tailscale_bin()
    if not ts:
        raise ShareError(
            tr(
                "Tailscale no está instalado: https://tailscale.com/download",
                "Tailscale is not installed: https://tailscale.com/download",
            )
        )
    name = tailscale_name()
    if not name:
        raise ShareError(
            tr(
                "Tailscale no está conectado. Ejecuta «tailscale up» y vuelve a intentarlo.",
                "Tailscale is not connected. Run “tailscale up” and try again.",
            )
        )
    # Si falta activar HTTPS en la cuenta, este comando espera a que se haga: por eso el límite.
    p = subprocess.Popen(
        [ts, "serve", "--bg", "--yes", f"--https={DOOR}", str(port)], stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True
    )
    try:
        out, _ = p.communicate(timeout=20)
    except subprocess.TimeoutExpired:
        p.kill()
        out, _ = p.communicate()
        link = re.search(r"https://login\.tailscale\.com/\S+", out or "")
        raise ShareError(
            tr(
                "Activa HTTPS en tu cuenta de Tailscale y repite el comando: ",
                "Turn on HTTPS in your Tailscale account and run this again: ",
            )
            + (link[0] if link else "https://login.tailscale.com/admin/dns")
        ) from None
    if p.returncode:
        if "denied" in out.lower() or "operator" in out.lower():
            raise ShareError(
                tr("Tailscale pide permiso. Ejecuta una vez: ", "Tailscale asks for permission. Run once: ")
                + "sudo tailscale set --operator=$USER"
            )
        raise ShareError(out.strip()[-400:])
    return address(name)


def address(name: str) -> str:
    return f"https://{name}" if DOOR == 443 else f"https://{name}:{DOOR}"


def funnel_on(port: int) -> bool:
    """Alguien ha publicado este puerto en internet con Tailscale Funnel, que Aedo nunca activa."""
    ts = tailscale_bin()
    try:
        st = json.loads((ts and run([ts, "serve", "status", "--json"], 5)) or "{}")
    except ValueError:
        return False
    public = {host for host, on in (st.get("AllowFunnel") or {}).items() if on}
    return any(
        f":{port}" in str(h.get("Proxy", ""))
        for host, web in (st.get("Web") or {}).items()
        if host in public
        for h in (web.get("Handlers") or {}).values()
    )


def tailscale_off() -> None:
    if ts := tailscale_bin():
        run([ts, "serve", f"--https={DOOR}", "off"], 10)


# Túnel de Cloudflare: no necesita cuenta, pero la dirección cambia en cada arranque


def cloudflared_bin(root: Path) -> str:
    if found := shutil.which("cloudflared"):
        return found
    win = sys.platform == "win32"
    dest = root / "bin" / f"cloudflared-{CLOUDFLARED}{'.exe' if win else ''}"
    if dest.exists():
        return str(dest)
    arch = "arm64" if platform.machine().lower() in ("arm64", "aarch64") else "amd64"
    name = (
        "cloudflared-windows-amd64.exe"
        if win
        else f"cloudflared-darwin-{arch}.tgz"
        if sys.platform == "darwin"
        else f"cloudflared-linux-{arch}"
    )
    shutil.rmtree(dest.parent, ignore_errors=True)  # las versiones anteriores
    dest.parent.mkdir(parents=True, exist_ok=True)
    part, url = dest.with_name("cloudflared.part"), "https://github.com/cloudflare/cloudflared/releases/download"
    print_ = sha256()
    try:
        with httpx.stream("GET", f"{url}/{CLOUDFLARED}/{name}", follow_redirects=True, timeout=60) as r:
            r.raise_for_status()
            with open(part, "wb") as f:
                for chunk in r.iter_bytes():
                    f.write(chunk)
                    print_.update(chunk)
    except httpx.HTTPError as e:
        raise ShareError(tr("No se ha podido descargar cloudflared.", "cloudflared could not be downloaded.")) from e
    if print_.hexdigest() != PRINTS[name]:
        part.unlink()
        raise ShareError(tr("cloudflared no ha llegado como debía.", "cloudflared did not arrive as it should."))
    if name.endswith(".tgz"):
        with tarfile.open(part) as t:
            src = t.extractfile("cloudflared")
            assert src
            dest.write_bytes(src.read())
        part.unlink()
    else:
        os.replace(part, dest)
    dest.chmod(0o755)
    return str(dest)


class Tunnel:
    """Mantiene abierto el túnel mientras el servidor está en marcha."""

    def __init__(self, store: Store, port: int):
        self.store = store
        self.port = port
        self.url: str | None = None
        self.stop = threading.Event()
        self.proc: subprocess.Popen | None = None
        self.file = store.root / "tunnel.json"
        self.file.unlink(missing_ok=True)
        self.thread = threading.Thread(target=self._loop, daemon=True)
        self.thread.start()

    def _loop(self) -> None:
        wait = 3
        while not self.stop.is_set():
            try:
                self._once()
                wait = 3
            except (ShareError, OSError) as e:
                print(f"tunnel: {e}", file=sys.stderr)
                wait = min(wait * 2, 120)
            self.url = None
            self.file.unlink(missing_ok=True)
            self.stop.wait(wait)

    def _once(self) -> None:
        exe = cloudflared_bin(self.store.root)
        flags = {"creationflags": 0x08000000} if sys.platform == "win32" else {}
        cmd = [exe, "tunnel", "--no-autoupdate", "--url", f"http://127.0.0.1:{self.port}"]
        # Sin --config vacío, un cloudflared ya configurado en el equipo mezclaría sus propias reglas.
        cmd[2:2] = ["--config", os.devnull if sys.platform != "win32" else "NUL"]
        self.proc = subprocess.Popen(
            cmd, stdout=subprocess.DEVNULL, stderr=subprocess.PIPE, text=True, encoding="utf-8", errors="replace", **flags
        )
        for line in self.proc.stderr:
            if not self.url and (m := re.search(r"https://[a-z0-9-]+\.trycloudflare\.com", line)):
                self.url = m[0]
            # La dirección no funciona hasta que hay al menos una conexión abierta.
            if self.url and "Registered tunnel connection" in line:
                self.file.write_text(json.dumps({"url": self.url, "at": time.time()}))
        self.proc.wait()

    def close(self) -> None:
        self.stop.set()
        if self.proc and self.proc.poll() is None:
            self.proc.terminate()
        self.file.unlink(missing_ok=True)


def tunnel_url(store: Store) -> str | None:
    try:
        return json.loads((store.root / "tunnel.json").read_text())["url"]
    except (OSError, ValueError, KeyError):
        return None


def public_url(store: Store) -> str | None:
    mode = store.read().share
    if mode == "tunnel":
        return tunnel_url(store)
    if mode == "tailscale":
        name = tailscale_name()
        return address(name) if name else None
    return None


def addresses(store: Store) -> list[str]:
    """Todas las direcciones útiles, de la más cómoda a la menos."""
    cfg = store.read()
    out = [f"http://{ip}:{cfg.port}" for ip in lan_ips()] if cfg.lan else []
    if url := public_url(store):
        out.insert(0, url)
    return out
