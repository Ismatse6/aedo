"""Arranque automático con la sesión del usuario, sin permisos de administrador."""

from __future__ import annotations

import contextlib
import os
import re
import shutil
import subprocess
import sys
import time
from pathlib import Path

from .config import BETA, SUFFIX, Store
from .hardware import run
from .text import tr

NAME = "aedo-server"
LABEL = "app.aedo.server" + ("-beta" if BETA else "")
TASK = f"Aedo Server{SUFFIX}"


class ServiceError(Exception):
    pass


def executable() -> list[str]:
    """Cómo volver a lanzar este mismo programa."""
    here = Path(sys.argv[0]).resolve()
    if here.stem == NAME and here.exists():
        return [str(here)]
    if found := shutil.which(NAME):
        return [found]
    return [sys.executable, "-m", "aedo_server"]


def _ok(cmd: list[str], what: str) -> None:
    r = subprocess.run(cmd, capture_output=True, text=True, errors="replace")
    if r.returncode:
        raise ServiceError(f"{what}: {(r.stderr or r.stdout).strip()[-400:]}")


def unit_path() -> Path:
    return Path(os.environ.get("XDG_CONFIG_HOME", Path.home() / ".config")) / "systemd/user" / f"{NAME}.service"


def plist_path() -> Path:
    return Path.home() / "Library/LaunchAgents" / f"{LABEL}.plist"


def supported() -> bool:
    if sys.platform.startswith("linux"):
        return bool(shutil.which("systemctl")) and Path("/run/systemd/system").exists()
    return sys.platform in ("darwin", "win32")


def _quote(s: str) -> str:
    return '"' + s.replace("\\", "\\\\").replace('"', '\\"').replace("%", "%%") + '"'


# El encierro, solo en Linux. Aunque alguien se colara en el servidor, no vería los documentos ni las claves de la persona,
# y no podría escribir fuera de la carpeta de Aedo. Lo primero funciona en cualquier sistema; lo segundo, si el núcleo
# deja aislar a un usuario normal.
CAREFUL = ["NoNewPrivileges=yes", "LockPersonality=yes", "RestrictRealtime=yes", "RestrictSUIDSGID=yes", "UMask=0077"]
SEALED = [
    "ProtectSystem=strict", "ProtectHome=tmpfs", "PrivateTmp=yes", "PrivateUsers=yes", "ProtectProc=invisible",
    "ProtectKernelTunables=yes", "ProtectKernelModules=yes", "ProtectKernelLogs=yes", "ProtectControlGroups=yes",
    "ProtectClock=yes", "CapabilityBoundingSet=", "RestrictNamespaces=yes", "SystemCallArchitectures=native",
    "SystemCallFilter=@system-service", "SystemCallErrorNumber=EPERM",
    "RestrictAddressFamilies=AF_UNIX AF_INET AF_INET6 AF_NETLINK",
]  # fmt: skip


def _programs(store: Store) -> list[Path]:
    """Lo que hay en la carpeta de la persona y el servidor necesita leer: su programa y el Python que lo mueve."""
    found = [sys.prefix, sys.base_prefix, Path(__file__).parent]
    # El Python de cada entorno puede ser un enlace a otro enlace: el nombre intermedio solo está escrito aquí.
    for cfg in [Path(sys.prefix) / "pyvenv.cfg", *(store.root / "engines").glob("*/venv/pyvenv.cfg")]:
        with contextlib.suppress(OSError):
            found += [Path(m[1]).parent for m in re.finditer(r"^home *= *(.+)$", cfg.read_text("utf-8"), re.M)]
    home, root = Path.home(), store.root.resolve()
    every = {q for p in found for q in (Path(os.path.abspath(p)), Path(p).resolve())}
    return sorted(p for p in every if home in p.parents and p != root and root not in p.parents and p.exists())


def _walls(store: Store) -> list[str]:
    root = store.root.resolve()
    mine = _programs(store)
    # Los discos que se montan aparte también guardan cosas de la persona.
    disks = [d for d in ("/mnt", "/media", "/srv", "/run/media") if not any(Path(d) in p.parents for p in (root, *mine))]
    return [
        *SEALED,
        f"BindPaths={_quote(str(root))}",
        f"ReadWritePaths={_quote(str(root))}",
        *(f"BindReadOnlyPaths={_quote(str(p))}" for p in mine),
        *(f"InaccessiblePaths=-{d}" for d in disks),
    ]


def _inside(store: Store) -> dict[str, str]:
    """Dentro no está la caché de la persona: la suya va en su carpeta."""
    cache = store.root.resolve() / "cache"
    return {
        "AEDO_SEALED": "1",
        "XDG_CACHE_HOME": str(cache),
        "UV_CACHE_DIR": str(cache / "uv"),
        "__GL_SHADER_DISK_CACHE_PATH": str(cache),
    }


def sealed() -> bool:
    """Este proceso está encerrado de verdad: no le basta con que se lo hayan dicho."""
    home = Path.home()
    return "AEDO_SEALED" in os.environ and not os.access(home, os.W_OK) and not (home / ".config").exists()


def can_seal(store: Store) -> bool:
    """Prueba el encierro con este mismo programa. Hay sistemas que no lo permiten, y otros que lo ignoran sin decirlo."""
    if os.environ.get("AEDO_SEALED") == "0" or not shutil.which("systemd-run"):
        return False
    code = "import sys, aedo_server.app as _; from aedo_server.service import sealed; sys.exit(0 if sealed() else 3)"
    cmd = ["systemd-run", "--user", "--wait", "--quiet", "--collect", "--pipe"]
    cmd += [x for p in (*CAREFUL, *_walls(store)) for x in ("-p", p)]
    cmd += [f"--setenv={k}={v}" for k, v in _inside(store).items()]
    try:
        r = subprocess.run([*cmd, sys.executable, "-c", code], capture_output=True, timeout=60, stdin=subprocess.DEVNULL)
    except (OSError, subprocess.SubprocessError):
        return False
    return r.returncode == 0


def install(store: Store) -> None:
    cmd = [*executable(), "start", "--quiet"]
    home = os.environ.get("AEDO_HOME")
    if sys.platform.startswith("linux"):
        p = unit_path()
        p.parent.mkdir(parents=True, exist_ok=True)
        walls, env = list(CAREFUL), {"PATH": os.environ.get("PATH", ""), "AEDO_HOME": str(store.root.resolve())}
        if can_seal(store):
            walls += _walls(store)
            env |= _inside(store)
        rows = "".join(f"{x}\n" for x in [*(f"Environment={_quote(f'{k}={v}')}" for k, v in env.items()), *walls])
        p.write_text(
            "[Unit]\nDescription=Servidor de voz de Aedo\nAfter=network-online.target\nStartLimitIntervalSec=0\n\n"
            f"[Service]\nExecStart={' '.join(_quote(c) for c in cmd)}\n{rows}"
            "Restart=on-failure\nRestartSec=5\nTimeoutStopSec=20\n\n[Install]\nWantedBy=default.target\n"
        )
        _ok(["systemctl", "--user", "daemon-reload"], "systemd")
        _ok(["systemctl", "--user", "enable", NAME], "systemd")
        _ok(["systemctl", "--user", "restart", NAME], "systemd")
        # Sin esto, tras reiniciar el equipo no arrancaría hasta que alguien iniciara sesión.
        run(["loginctl", "enable-linger"])
    elif sys.platform == "darwin":
        import plistlib

        p = plist_path()
        p.parent.mkdir(parents=True, exist_ok=True)
        body = {
            "Label": LABEL, "ProgramArguments": cmd, "RunAtLoad": True, "KeepAlive": {"SuccessfulExit": False},
            "StandardErrorPath": str(store.root / "logs/server.log"), "StandardOutPath": str(store.root / "logs/server.log"),
            "EnvironmentVariables": {"PATH": os.environ.get("PATH", ""), **({"AEDO_HOME": home} if home else {})},
        }  # fmt: skip
        p.write_bytes(plistlib.dumps(body))
        target = f"gui/{os.getuid()}/{LABEL}"
        run(["launchctl", "bootout", target], 30)
        # launchd se despide del servicio anterior por su cuenta, y hasta entonces no acepta el nuevo.
        for _ in range(50):
            if not run(["launchctl", "print", target]):
                break
            time.sleep(0.2)
        for left in range(5, -1, -1):
            try:
                _ok(["launchctl", "bootstrap", f"gui/{os.getuid()}", str(p)], "launchd")
                break
            except ServiceError:
                if not left:
                    raise
                time.sleep(1)
    elif sys.platform == "win32":
        # wscript lanza el servidor sin dejar una ventana de consola abierta.
        script = store.root / "start.vbs"
        line = " ".join(f'""{c}""' for c in cmd)
        script.write_text(f'CreateObject("WScript.Shell").Run "{line}", 0, False\r\n', encoding="utf-16")
        startup = _startup()
        startup.write_text(f'CreateObject("WScript.Shell").Run "wscript.exe ""{script}""", 0, False\r\n', encoding="utf-16")
        stop_running(store)
        subprocess.Popen(["wscript.exe", str(script)])
    else:
        raise ServiceError(tr("Este sistema no permite el arranque automático.", "This system does not support automatic start."))


def _startup() -> Path:
    return Path(os.environ["APPDATA"]) / "Microsoft/Windows/Start Menu/Programs/Startup" / f"{TASK}.vbs"


def uninstall(store: Store) -> None:
    if sys.platform.startswith("linux"):
        run(["systemctl", "--user", "disable", "--now", NAME])
        unit_path().unlink(missing_ok=True)
        run(["systemctl", "--user", "daemon-reload"])
    elif sys.platform == "darwin":
        run(["launchctl", "bootout", f"gui/{os.getuid()}/{LABEL}"])
        plist_path().unlink(missing_ok=True)
    elif sys.platform == "win32":
        _startup().unlink(missing_ok=True)
        stop_running(store)


def installed() -> bool:
    if sys.platform.startswith("linux"):
        return unit_path().exists()
    if sys.platform == "darwin":
        return plist_path().exists()
    return sys.platform == "win32" and _startup().exists()


def restart(store: Store) -> None:
    if installed():
        install(store)


def stop(store: Store) -> None:
    """Lo para sin quitar el arranque automático."""
    if sys.platform.startswith("linux"):
        run(["systemctl", "--user", "stop", NAME], 30)
    elif sys.platform == "darwin":
        run(["launchctl", "bootout", f"gui/{os.getuid()}/{LABEL}"], 30)
    elif sys.platform == "win32":
        stop_running(store)


def stop_running(store: Store) -> None:
    """Cierra un servidor en marcha en Windows, donde no hay un gestor de servicios de usuario."""
    pid = store.root / "server.pid"
    try:
        n = int(pid.read_text())
    except (OSError, ValueError):
        return
    if str(n) in run(["tasklist", "/FI", f"PID eq {n}", "/FI", "IMAGENAME ne System", "/NH"]):
        run(["taskkill", "/PID", str(n), "/T", "/F"])
    pid.unlink(missing_ok=True)


def firewall_hint(port: int) -> str | None:
    """Orden que abre el puerto si hay un cortafuegos activo que se vea desde aquí."""
    if sys.platform.startswith("linux"):
        try:
            if "ENABLED=yes" in Path("/etc/ufw/ufw.conf").read_text():
                rules = ""
                with contextlib.suppress(OSError):  # solo root puede leer las reglas: se avisa por si acaso
                    rules = Path("/etc/ufw/user.rules").read_text()
                if f"--dport {port} " not in rules:
                    return f"sudo ufw allow {port}/tcp"
        except OSError:
            pass
        live = shutil.which("firewall-cmd") and run(["firewall-cmd", "--state"]).strip() == "running"
        if live and str(port) not in run(["firewall-cmd", "--list-ports"]):
            return f"sudo firewall-cmd --permanent --add-port={port}/tcp && sudo firewall-cmd --reload"
    rule = f"Aedo{SUFFIX}"
    if sys.platform == "win32" and rule not in run(["netsh", "advfirewall", "firewall", "show", "rule", f"name={rule}"]):
        return f'New-NetFirewallRule -DisplayName "{rule}" -Direction Inbound -Protocol TCP -LocalPort {port} -Action Allow -Profile Private,Domain'
    return None
