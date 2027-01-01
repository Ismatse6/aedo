"""La orden `aedo-server`."""

from __future__ import annotations

import argparse
import contextlib
import os
import socket
import sys
import time

import httpx

from . import __version__, registry, service, share, voices
from .config import BETA, SITE, Config, Store
from .engines import EngineError, Manager, uv_bin
from .hardware import gpu
from .news import newest, rank
from .pairing import Pairing
from .text import tr

COLOR = sys.stdout.isatty() and "NO_COLOR" not in os.environ
if sys.platform == "win32" and COLOR:
    os.system("")  # activa los colores en la consola de Windows


def c(code: str, s: str) -> str:
    return f"\x1b[{code}m{s}\x1b[0m" if COLOR else s


def bold(s: str) -> str:
    return c("1", s)


def dim(s: str) -> str:
    return c("2", s)


def wine(s: str) -> str:
    return c("38;5;168", s)


def ok(s: str) -> None:
    print(f"  {c('32', '✓')} {s}")


def warn(s: str) -> None:
    print(f"  {c('33', '!')} {s}")


def die(s: str) -> None:
    print(f"\n  {c('31', '✗')} {s}\n", file=sys.stderr)
    raise SystemExit(1)


def ask(question: str, default: bool = True, alone: bool | None = None) -> bool:
    """`alone` es lo que vale si no hay nadie a quien preguntar."""
    if not sys.stdin.isatty():
        return default if alone is None else alone
    yes, no = tr("s", "y"), "n"
    hint = f"{yes.upper()}/{no}" if default else f"{yes}/{no.upper()}"
    a = input(f"  {question} {dim(f'[{hint}]')} ").strip().lower()
    return default if not a else a[0] in ("s", "y")


def running(port: int) -> dict | None:
    try:
        j = httpx.get(f"http://127.0.0.1:{port}/api/health", timeout=2, trust_env=False).json()
        return j if j.get("app") == "aedo" else None
    except (httpx.HTTPError, ValueError, AttributeError):
        return None


def wait_running(port: int, seconds: float = 25) -> bool:
    end = time.time() + seconds
    while time.time() < end:
        if running(port):
            return True
        time.sleep(0.3)
    return False


# Órdenes


def cmd_start(a: argparse.Namespace, store: Store) -> None:
    import uvicorn

    from .app import create

    if a.port:
        store.update(port=a.port)
    cfg = store.read()
    if running(cfg.port):
        die(tr(f"Aedo ya está en marcha en el puerto {cfg.port}.", f"Aedo is already running on port {cfg.port}."))
    host = a.host or ("0.0.0.0" if cfg.lan else "127.0.0.1")
    with socket.socket() as s:
        if sys.platform != "win32":
            s.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
        try:
            s.bind((host, cfg.port))
        except OSError:
            die(
                tr(
                    f"El puerto {cfg.port} está ocupado. Usa otro: aedo-server start --port 7444",
                    f"Port {cfg.port} is in use. Try another: aedo-server start --port 7444",
                )
            )
    manager = Manager(store)
    if cfg.engine and cfg.engine in registry.BY_ID and manager.installed(registry.BY_ID[cfg.engine]):
        manager.load(cfg.engine)
    app = create(store, manager, tunnel=cfg.share == "tunnel", news=cfg.notices)
    pid = store.root / "server.pid"
    pid.write_text(str(os.getpid()))
    if not a.quiet:
        print(
            f"\n  {wine('Aedo')} {dim(__version__)}  http://localhost:{cfg.port}\n  {dim(tr('Ctrl+C para parar', 'Ctrl+C to stop'))}\n"
        )
    try:
        uvicorn.run(
            app,
            host=host,
            port=cfg.port,
            log_level="warning",
            access_log=False,
            timeout_graceful_shutdown=3,
            limit_concurrency=300,  # cada app deja una petición esperando novedades
            server_header=False,
            # Solo se cree de dónde viene una petición si lo dice Tailscale o el túnel, que están en este ordenador.
            forwarded_allow_ips="127.0.0.1",
        )
    finally:
        pid.unlink(missing_ok=True)


def show_pair(store: Store, wait_tunnel: float = 0) -> None:
    import segno

    cfg = store.read()
    if not running(cfg.port):
        die(
            tr(
                "El servidor no está en marcha. Arráncalo con: aedo-server start",
                "The server is not running. Start it with: aedo-server start",
            )
        )
    if cfg.share == "tunnel":
        end = time.time() + wait_tunnel
        while not share.tunnel_url(store) and time.time() < end:
            time.sleep(0.4)
    urls = share.addresses(store)
    if not urls:
        die(tr("Este equipo no tiene conexión de red.", "This computer has no network connection."))
    code = Pairing(store.root).new()
    link = f"{urls[0]}/#/pair?code={code}"
    print(f"\n  {bold(tr('Escanea este código con la cámara del móvil', 'Scan this code with your phone camera'))}\n")
    segno.make(link, error="l").terminal(compact=True, border=2)
    print(f"\n  {tr('Enlace', 'Link')}     {link}")
    print(f"  {tr('Dirección', 'Address')}  {urls[0]}")
    print(f"  {tr('Código', 'Code')}     {bold(wine(code))}")
    print(
        f"\n  {dim(tr('Sirve una vez y caduca en 15 minutos. Para otro: aedo-server pair', 'It works once and expires in 15 minutes. For another: aedo-server pair'))}\n"
    )


def cmd_pair(a: argparse.Namespace, store: Store) -> None:
    show_pair(store, wait_tunnel=20)


def progress_install(manager: Manager, engine: str) -> None:
    """Instala mostrando el avance en una sola línea."""
    import threading

    failure: list[str] = []

    def work() -> None:
        try:
            manager.install(engine, load=False, background=False)
        except EngineError as e:
            failure.append(str(e))

    t = threading.Thread(target=work, daemon=True)
    t.start()
    last = ""
    while t.is_alive():
        t.join(0.25)
        b = manager.busy.get(engine)
        if not b:
            continue
        pc = b["percent"]
        bar = ""
        if pc is not None:
            n = int(pc / 4)
            bar = f" {wine('━' * n)}{dim('━' * (25 - n))} {pc:3.0f} %"
        line = f"  {b['step'][:58]}{bar}"
        if COLOR:
            print(f"\r\x1b[2K{line}", end="", flush=True)
        elif b["step"] != last:
            print(line, flush=True)
        last = b["step"]
    if COLOR:
        print("\r\x1b[2K", end="")
    if failure:
        die(failure[0])


def prepare(manager: Manager, spec: registry.Spec, a: argparse.Namespace) -> registry.Spec:
    """Instala el motor y comprueba que habla en este equipo. Si no puede, sigue con uno más ligero."""
    while True:
        if manager.installed(spec):
            ok(tr(f"Motor {spec.name} instalado", f"{spec.name} engine installed"))
            return spec
        disk = registry.needs(spec, gpu())[1]
        print(f"\n  {bold(spec.name)}: {spec.description}")
        print(f"  {dim(tr(f'Ocupa {disk / 1000:.0f} GB en el disco.', f'Takes {disk / 1000:.0f} GB of disk space.'))}\n")
        if not a.yes and not ask(tr("¿Instalarlo?", "Install it?")):
            die(tr("Instalación cancelada.", "Installation cancelled."))
        progress_install(manager, spec.id)
        ok(tr(f"Motor {spec.name} instalado", f"{spec.name} engine installed"))
        print(
            f"  {dim(tr('Probando la voz. La primera vez puede tardar un minuto…', 'Trying the voice. The first time can take a minute…'))}"
        )
        try:
            speed = try_voice(manager, spec)
        except EngineError as e:
            warn(tr(f"{spec.name} no funciona en este equipo. {e}", f"{spec.name} does not work on this computer. {e}"))
            # Los motores para tarjetas comparten el mismo programa: si uno se cierra, el otro también.
            lighter = [s for s in registry.SPECS if not s.gpu and s is not spec]
            hint = tr(
                "Cierra los programas que usen la tarjeta gráfica o actualiza su controlador, y actívalo después en la app, en Voz.",
                "Close the programs that use the graphics card or update its driver, and then activate it in the app, under Voice.",
            )
        else:
            if speed >= 1.2 or not spec.gpu:
                ok(
                    tr(
                        f"La voz funciona: {speed:.1f} veces más rápida que la lectura",
                        f"The voice works: {speed:.1f} times faster than reading",
                    )
                )
                return spec
            warn(
                tr(
                    f"{spec.name} va demasiado lento en este equipo para escuchar sin cortes.",
                    f"{spec.name} is too slow on this computer to listen without gaps.",
                )
            )
            lighter = [s for s in registry.SPECS if s.rank < spec.rank]
            hint = tr("Puedes volver a él en la app, en Voz.", "You can go back to it in the app, under Voice.")
        if a.engine or not lighter:
            return spec
        print(f"    {dim(hint)}")
        spec = max(lighter, key=lambda s: s.rank)


def prepare_texts(manager: Manager, voice: registry.Spec, a: argparse.Namespace) -> None:
    """Los modelos que traducen y reconocen personajes. La voz funciona sin ellos."""
    for spec in registry.companions(voice, gpu()):
        if not manager.installed(spec):
            print(f"\n  {bold(spec.name)}: {spec.description}")
            print(
                f"  {dim(tr(f'Ocupa {spec.disk_mb / 1000:.0f} GB en el disco.', f'Takes {spec.disk_mb / 1000:.0f} GB of disk space.'))}\n"
            )
            if not a.yes and not ask(tr("¿Instalarlo?", "Install it?")):
                continue
            progress_install(manager, spec.id)
        ok(tr(f"{spec.name} instalado", f"{spec.name} installed"))


def try_voice(manager: Manager, spec: registry.Spec) -> float:
    """Segundos de voz por cada segundo de trabajo."""
    manager.load(spec.id, background=False)
    text = tr(
        "Háblame, Musa, de aquel varón de multiforme ingenio que anduvo errante largo tiempo.",
        "Tell me, Muse, of that man of many ways, who was driven far and wide for a long time.",
    )
    lang = tr("es", "en")
    voice = voices.find(spec.id, voices.default_voice(spec.id, lang))
    start = time.monotonic()
    job = manager.submit(text, spec.id, voice, lang, 0)
    if not job.done.wait(180) or job.audio is None:
        raise EngineError(job.error or tr("No ha contestado a tiempo.", "It did not answer in time."))
    return len(job.audio) / job.sample_rate / max(0.01, time.monotonic() - start)


def cmd_setup(a: argparse.Namespace, store: Store) -> None:
    g = gpu()
    print(f"\n  {wine(bold('Aedo'))} · {tr('servidor de voz', 'voice server')}\n")
    mem = f" · {g.vram_total_mb / 1024:.0f} GB" if g.vram_total_mb else ""
    ok(f"{g.name}{mem}")
    if g.kind == "cpu":
        warn(
            tr(
                "No se ha encontrado una tarjeta gráfica dedicada: se usará un motor ligero que funciona con el procesador.",
                "No dedicated graphics card was found: a light engine that runs on the processor will be used.",
            )
        )
    trouble = registry.problem(g)
    if trouble and not a.engine:
        warn(trouble)
    spec = next((s for s in registry.SPECS if s.id == a.engine), None) if a.engine else registry.recommended(g)
    if spec is None:
        die(tr(f"No existe el motor «{a.engine}».", f"There is no “{a.engine}” engine."))
    vram, disk = registry.needs(spec, g)
    if not registry.fits(spec, g):
        if trouble:
            die(trouble)
        die(
            tr(
                f"{spec.name} necesita {vram / 1000:.0f} GB de memoria gráfica.",
                f"{spec.name} needs {vram / 1000:.0f} GB of graphics memory.",
            )
        )
    manager = Manager(store)
    try:
        spec = prepare(manager, spec, a)
        if BETA:
            prepare_texts(manager, spec, a)
    finally:
        manager.shutdown()
    store.update(engine=spec.id)

    if a.share == "auto" and not share.tailscale_name():
        warn(
            tr(
                "Tailscale no está conectado: solo se podrá entrar desde tu red.",
                "Tailscale is not connected: only reachable from your network.",
            )
        )
    elif a.share:
        turn_share(store, a.share, a.yes)
    elif not store.read().share and share.tailscale_name():
        with contextlib.suppress(share.ShareError):
            share.tailscale_on(store.read().port)
            store.update(share="tailscale")
            ok(tr("Acceso desde fuera de casa con Tailscale", "Access away from home with Tailscale"))
            offer_close(store)

    port = store.read().port
    if a.no_service or not service.supported():
        print(f"\n  {tr('Arranca el servidor con:', 'Start the server with:')} {bold('aedo-server start')}\n")
        return
    try:
        service.install(store)
    except service.ServiceError as e:
        warn(str(e))
        print(f"\n  {tr('Arranca el servidor con:', 'Start the server with:')} {bold('aedo-server start')}\n")
        return
    if not wait_running(port):
        die(
            tr(
                "El servidor no ha arrancado. Mira qué pasa con: aedo-server doctor",
                "The server did not start. See why with: aedo-server doctor",
            )
        )
    ok(tr("En marcha. Arrancará solo con el equipo.", "Running. It will start with the computer."))
    if store.read().lan and (hint := service.firewall_hint(port)):
        print()
        warn(
            tr(
                "Hay un cortafuegos activo. Para conectar desde el móvil, abre el puerto con:",
                "A firewall is active. To connect from your phone, open the port with:",
            )
        )
        print(f"    {bold(hint)}")
        if sys.platform == "win32":
            print(f"    {dim(tr('(en PowerShell como administrador)', '(in PowerShell as administrator)'))}")
    show_pair(store, wait_tunnel=30)
    print(f"  {tr('En este mismo ordenador:', 'On this computer:')} {bold(f'http://localhost:{port}')}\n")


def offer_close(store: Store) -> None:
    """Con Tailscale todo va cifrado, también en casa: la wifi sin cifrar deja de hacer falta."""
    if not store.read().lan:
        return
    print(
        "\n  "
        + tr(
            "Ahora puedes cerrar la entrada por la wifi, que va sin cifrar. Quien no tenga Tailscale en el móvil dejará de entrar.",
            "You can now close the way in through the wifi, which is not encrypted. Phones without Tailscale will not get in.",
        )
    )
    if ask(tr("¿Cerrarla?", "Close it?"), alone=False):
        turn_lan(store, False)
    else:
        print(
            f"  {dim(tr('Puedes hacerlo cuando quieras: aedo-server wifi off', 'You can do it any time: aedo-server wifi off'))}"
        )


def turn_lan(store: Store, on: bool) -> None:
    store.update(lan=on)
    ok(
        tr("Se puede entrar desde la red de casa, sin cifrar.", "Reachable from the home network, not encrypted.")
        if on
        else tr("La entrada por la wifi está cerrada.", "The way in through the wifi is closed.")
    )
    if not on and not store.read().share:
        warn(
            tr(
                "Solo se puede entrar desde este ordenador. Para usar el móvil: aedo-server share tailscale",
                "Only reachable from this computer. To use your phone: aedo-server share tailscale",
            )
        )


def reload(store: Store) -> bool:
    """Aplica lo que solo se mira al arrancar. Falso si hay que reiniciarlo a mano."""
    port = store.read().port
    if service.installed():
        with contextlib.suppress(service.ServiceError):
            service.restart(store)
        wait_running(port)
    elif running(port):
        warn(tr("Reinicia el servidor para aplicar el cambio.", "Restart the server to apply the change."))
        return False
    return True


def cmd_wifi(a: argparse.Namespace, store: Store) -> None:
    if a.mode:
        turn_lan(store, a.mode == "on")
        reload(store)
    elif store.read().lan:
        warn(tr("La entrada por la wifi está abierta, sin cifrar.", "The way in through the wifi is open, not encrypted."))
    else:
        ok(tr("La entrada por la wifi está cerrada.", "The way in through the wifi is closed."))


def turn_share(store: Store, mode: str, yes: bool = False) -> None:
    port = store.read().port
    if mode == "auto":
        # El túnel abre el ordenador a internet: solo si alguien lo pide por su nombre.
        mode = "tailscale"
    if mode == "off":
        if store.read().share == "tailscale":
            share.tailscale_off()
        store.update(share=None)
        if not store.read().lan:
            return turn_lan(store, False)
        return ok(tr("Solo se puede entrar desde tu red.", "Only reachable from your network."))
    if mode == "tailscale":
        try:
            url = share.tailscale_on(port)
        except share.ShareError as e:
            die(str(e))
        store.update(share="tailscale")
        ok(f"{tr('Acceso con Tailscale:', 'Access with Tailscale:')} {url}")
        return offer_close(store)
    if store.read().share != "tunnel":
        warn(
            tr(
                "El túnel da a este ordenador una dirección pública: cualquiera de internet podrá llamar a Aedo.\n"
                "    Solo entran los dispositivos enlazados, pero un fallo de Aedo quedaría a la vista de todos.\n"
                "    Con Tailscale nadie de fuera llega ni a intentarlo: aedo-server share tailscale",
                "The tunnel gives this computer a public address: anyone on the internet will be able to call Aedo.\n"
                "    Only linked devices get in, but a flaw in Aedo would be in sight of everyone.\n"
                "    With Tailscale, nobody from outside even gets to try: aedo-server share tailscale",
            )
        )
        if not yes and not ask(tr("¿Abrir el túnel?", "Open the tunnel?"), False):
            die(tr("El túnel no se ha abierto. Sin preguntas: --yes", "The tunnel was not opened. Without questions: --yes"))
    store.update(share="tunnel")
    ok(tr("Túnel activado.", "Tunnel turned on."))
    warn(
        tr(
            "La dirección del túnel cambia cada vez que se reinicia el servidor. Para una fija, usa Tailscale.",
            "The tunnel address changes each time the server restarts. For a fixed one, use Tailscale.",
        )
    )


def cmd_share(a: argparse.Namespace, store: Store) -> None:
    turn_share(store, a.mode, a.yes)
    port = store.read().port
    if not reload(store):
        return
    if a.mode != "off" and running(port):
        show_pair(store, wait_tunnel=40)


def cmd_status(a: argparse.Namespace, store: Store) -> None:
    cfg = store.read()
    g = gpu()
    live = running(cfg.port)
    print()
    (ok if live else warn)(tr("En marcha", "Running") if live else tr("Parado", "Stopped"))
    print(
        f"  {tr('Equipo', 'Computer')}   {g.name}"
        + (f" · {g.vram_used_mb / 1024:.1f} / {g.vram_total_mb / 1024:.0f} GB" if g.vram_total_mb else "")
    )
    print(f"  {tr('Motor', 'Engine')}    {registry.BY_ID[cfg.engine].name if cfg.engine in registry.BY_ID else '—'}")
    for u in share.addresses(store):
        print(f"  {dim('→')} {u}")
    print(f"  {len(cfg.devices)} {tr('dispositivos enlazados', 'linked devices')}\n")


def cmd_engines(a: argparse.Namespace, store: Store) -> None:
    g = gpu()
    best = (registry.recommended(g), registry.recommended(g, registry.TEXTS))
    root = store.root / "engines"
    print()
    for s in [*registry.SPECS, *registry.TEXTS]:
        have = (root / s.id / "ready.json").exists()
        mark = c("32", "●") if have else dim("○")
        note = (
            tr("instalado", "installed")
            if have
            else tr("no cabe en tu tarjeta", "does not fit your card")
            if not registry.fits(s, g)
            else ""
        )
        star = wine(tr(" recomendado", " recommended")) if s in best else ""
        print(f"  {mark} {bold(s.id.ljust(12))}{s.name}{star}  {dim(note)}\n    {dim(s.description)}")
    print()


def cmd_install(a: argparse.Namespace, store: Store) -> None:
    if a.engine not in registry.BY_ID:
        die(
            tr(
                f"No existe el motor «{a.engine}». Míralos con: aedo-server engines",
                f"There is no “{a.engine}” engine. List them with: aedo-server engines",
            )
        )
    manager = Manager(store)
    progress_install(manager, a.engine)
    ok(tr(f"{registry.BY_ID[a.engine].name} instalado", f"{registry.BY_ID[a.engine].name} installed"))
    if registry.BY_ID[a.engine] not in registry.SPECS:
        return  # El servidor lo encuentra solo: reiniciarlo cortaría a quien esté escuchando.
    store.update(engine=a.engine)
    with contextlib.suppress(service.ServiceError):
        service.restart(store)
        if service.installed():
            wait_running(store.read().port)


def cmd_devices(a: argparse.Namespace, store: Store) -> None:
    if a.remove:
        return (
            ok(tr("Dispositivo desenlazado", "Device unlinked"))
            if store.remove_device(a.remove)
            else die(tr("No existe ese dispositivo.", "There is no such device."))
        )
    from .family import Family

    cfg = store.read()
    family = Family(store.root) if cfg.use == "family" else None

    def person(device: str) -> dict | None:
        """En una familia administra la persona, no el dispositivo."""
        p = family.person(device) if family else None
        return p if p and p["sure"] else None

    def runs(device: str) -> bool:
        return device in (cfg.owners or []) or bool((p := person(device)) and p["id"] in cfg.admins)

    if a.admin:
        if all(d.id != a.admin for d in cfg.devices):
            die(tr("No existe ese dispositivo.", "There is no such device."))
        now, p = not runs(a.admin), person(a.admin)
        if p:
            store.set_admin(p["id"], now)
        if not p or not now:
            store.set_owner(a.admin, now)
        if p:
            ok(
                tr(f"{p['name']} administra ahora el servidor", f"{p['name']} now administers the server")
                if now
                else tr(f"{p['name']} ya no administra el servidor", f"{p['name']} no longer administers the server")
            )
            return
        ok(
            tr("Ahora es administrador", "It is now an administrator")
            if now
            else tr("Ya no es administrador", "It is no longer an administrator")
        )
        return
    devices = cfg.devices
    print()
    for d in devices:
        who = f"{p['name']} · {d.name}" if family and (p := family.person(d.id)) else d.name
        print(
            f"  {bold(d.id)}  {who.ljust(28)} {dim(time.strftime('%Y-%m-%d', time.localtime(d.seen or d.created)))}  {wine(tr('administrador', 'administrator')) if runs(d.id) else ''}"
        )
    print(
        f"\n  {dim(tr('Para quitar uno: aedo-server devices --remove ID', 'To remove one: aedo-server devices --remove ID'))}\n"
        f"  {dim(tr('Para que administre el servidor, o deje de hacerlo: aedo-server devices --admin ID (en una familia, la persona que lo usa)', 'To make it an administrator, or no longer: aedo-server devices --admin ID (in a family, the person who uses it)'))}\n"
        if devices
        else f"  {tr('Ninguno todavía.', 'None yet.')}\n"
    )


def cmd_books(a: argparse.Namespace, store: Store) -> None:
    from .shelf import free, usage

    if a.limit is not None:
        if not 1 <= a.limit <= 1_000_000:
            die(tr("El límite va en GB, desde 1.", "The limit is in GB, from 1."))
        store.update(books_gb=a.limit)
    if a.day is not None:
        if a.day < 0:
            die(tr("El límite diario va en libros, y 0 lo quita.", "The daily limit is in books, and 0 removes it."))
        store.update(uploads_day=a.day or None)
    (n, size), limit = usage(store.root), store.read().books_gb
    ok(tr(f"{n} libros: {size / 1e9:.1f} GB de {limit:g} GB", f"{n} books: {size / 1e9:.1f} GB of {limit:g} GB"))
    left = free(store.root) / 1e9
    print(f"  {dim(tr(f'En el disco quedan {left:.0f} GB libres', f'There are {left:.0f} GB free on the disk'))}")
    print(
        f"  {dim(tr('Para cambiar el límite: aedo-server books --limit 200', 'To change the limit: aedo-server books --limit 200'))}"
    )


def cmd_use(a: argparse.Namespace, store: Store) -> None:
    said = {
        "personal": tr("Personal: tus dispositivos, o gente de confianza", "Personal: your devices, or people you trust"),
        "family": tr(
            "Familiar: cada uno dice quién es y elige qué enseña", "Family: each one says who they are and chooses what to show"
        ),
        "anonymous": tr(
            "Anónimo: para gente que no se conoce. Nadie ve nada de los demás, y solo lo gestiona su administrador",
            "Anonymous: for people who do not know each other. Nobody sees anything of the others, and only its administrator manages it",
        ),
    }
    if a.who:
        store.update(use=a.who)
    ok(said[store.read().use or "personal"])


def cmd_token(a: argparse.Namespace, store: Store) -> None:
    _, token = store.add_device(a.name)
    print(token)


def cmd_idle(a: argparse.Namespace, store: Store) -> None:
    if a.minutes is None:
        now = store.read().idle_minutes
    elif a.minutes == "off":
        now = 0
    elif a.minutes.isdigit() and 0 < int(a.minutes) <= 10080:
        now = int(a.minutes)
    else:
        die(tr("Escribe los minutos o «off».", "Write the minutes, or “off”."))
    store.update(idle_minutes=now)
    ok(
        tr(
            f"El motor suelta la tarjeta gráfica tras {now} minutos sin nadie escuchando",
            f"The engine frees the graphics card after {now} minutes with nobody listening",
        )
        if now
        else tr("El motor se queda siempre cargado", "The engine always stays loaded")
    )


def cmd_service(a: argparse.Namespace, store: Store) -> None:
    if a.action == "install":
        try:
            service.install(store)
        except service.ServiceError as e:
            die(str(e))
        wait_running(store.read().port)
        ok(tr("Arranque automático activado", "Automatic start turned on"))
    elif a.action == "restart":
        with contextlib.suppress(service.ServiceError):
            service.restart(store)
        wait_running(store.read().port)
        ok(tr("Reiniciado", "Restarted"))
    elif a.action == "stop":
        service.stop(store)
        ok(tr("Parado", "Stopped"))
    else:
        service.uninstall(store)
        ok(tr("Arranque automático desactivado", "Automatic start turned off"))


def cmd_doctor(a: argparse.Namespace, store: Store) -> None:
    cfg = store.read()
    g = gpu()
    print(f"\n  {bold(tr('Revisión de Aedo', 'Aedo check-up'))} {dim(__version__)}\n")
    (ok if g.kind != "cpu" else warn)(
        f"{g.name}"
        + (f" · {g.vram_total_mb / 1024:.0f} GB" if g.vram_total_mb else tr(" · sin GPU compatible", " · no compatible GPU"))
    )
    if trouble := registry.problem(g):
        warn(trouble)
    have = [s for s in registry.SPECS if (store.root / "engines" / s.id / "ready.json").exists()]
    if have:
        ok(tr("Motores: ", "Engines: ") + ", ".join(s.name for s in have))
    else:
        warn(tr("No hay motores. Ejecuta: aedo-server setup", "There are no engines. Run: aedo-server setup"))
    live = running(cfg.port)
    if live:
        ok(tr(f"Responde en el puerto {cfg.port}", f"Answering on port {cfg.port}"))
    else:
        warn(tr("No responde. Arráncalo con: aedo-server start", "Not answering. Start it with: aedo-server start"))
    if service.supported():
        if service.installed():
            ok(tr("Arranque automático activado", "Automatic start is on"))
        else:
            warn(
                tr(
                    "Sin arranque automático. Actívalo con: aedo-server service install",
                    "No automatic start. Turn it on with: aedo-server service install",
                )
            )
    if cfg.lan and (hint := service.firewall_hint(cfg.port)):
        warn(tr("Si el móvil no conecta, abre el puerto: ", "If your phone cannot connect, open the port: ") + bold(hint))
    if cfg.share:
        url = share.public_url(store)
        if url:
            try:
                good = httpx.get(url + "/api/health", timeout=12).json().get("app") == "aedo"
            except (httpx.HTTPError, ValueError):
                good = False
            (ok if good else warn)(
                f"{tr('Desde fuera', 'From outside')}: {url}" + ("" if good else tr(" no responde", " is not answering"))
            )
        else:
            warn(tr("El acceso desde fuera está activado, pero no conectado.", "Outside access is on, but not connected."))
    doctor_safety(cfg, live)
    print(f"\n  {dim(tr('Datos y registros:', 'Data and logs:'))} {store.root}\n")


def doctor_safety(cfg: Config, live: dict | None) -> None:
    """Lo que está abierto y cómo cerrarlo."""
    print(f"\n  {bold(tr('Seguridad', 'Security'))}\n")
    if sys.platform.startswith("linux") and live:
        if live.get("sealed"):
            ok(
                tr(
                    "Encerrado: no ve tus documentos ni puede escribir fuera de su carpeta",
                    "Sealed: it cannot see your documents or write outside its folder",
                )
            )
        else:
            warn(
                tr(
                    "Sin encerrar: puede leer lo mismo que tu usuario. Repite: aedo-server service install",
                    "Not sealed: it can read whatever your user can. Run again: aedo-server service install",
                )
                if service.installed()
                else tr(
                    "Sin encerrar: arrancado a mano puede leer lo mismo que tu usuario",
                    "Not sealed: started by hand, it can read whatever your user can",
                )
            )
    elif not sys.platform.startswith("linux"):
        warn(
            tr(
                "En este sistema Aedo no se encierra: puede leer lo mismo que tu usuario",
                "On this system Aedo is not sealed: it can read whatever your user can",
            )
        )
    if not cfg.lan:
        ok(tr("Wifi cerrada", "Wifi closed"))
    elif cfg.share == "tailscale":
        warn(
            tr(
                "Wifi abierta, sin cifrar. Con Tailscale en todos los móviles, ciérrala: aedo-server wifi off",
                "Wifi open, not encrypted. With Tailscale on every phone, close it: aedo-server wifi off",
            )
        )
    else:
        warn(
            tr(
                "Wifi abierta, sin cifrar: no abras este puerto en el router",
                "Wifi open, not encrypted: do not open this port on your router",
            )
        )
    if cfg.share == "tunnel":
        warn(
            tr(
                "Túnel abierto: cualquiera de internet puede llamar a Aedo. Para cerrarlo: aedo-server share off",
                "Tunnel open: anyone on the internet can call Aedo. To close it: aedo-server share off",
            )
        )
    if share.funnel_on(cfg.port):
        warn(
            tr(
                "Tailscale Funnel publica este servidor en internet. Para cerrarlo: tailscale funnel reset",
                "Tailscale Funnel publishes this server on the internet. To close it: tailscale funnel reset",
            )
        )
    n = len(cfg.devices)
    ok(tr(f"{n} dispositivos enlazados. Míralos con: aedo-server devices", f"{n} linked devices. See them: aedo-server devices"))
    if v := newest(6):
        warn(tr(f"Hay una versión nueva, la {v}: aedo-server update", f"There is a new version, {v}: aedo-server update"))


def cmd_update(a: argparse.Namespace, store: Store) -> None:
    import re
    import subprocess

    if a.notices:
        store.update(notices=a.notices == "on")
        reload(store)
        return ok(
            tr("Aedo mira una vez al día si hay una versión nueva.", "Aedo looks once a day for a new version.")
            if a.notices == "on"
            else tr("Aedo ya no mira si hay versiones nuevas.", "Aedo no longer looks for new versions.")
        )
    if BETA:
        return ok(
            tr(
                f"Es la beta {BETA}. La orden para instalar la siguiente estará en",
                f"This is beta {BETA}. The command to install the next one will be at",
            )
            + " https://github.com/Ismatse6/aedo/releases"
        )
    try:
        r = httpx.get(f"{SITE}/dl/latest.txt", timeout=20)
        wheel = r.raise_for_status().text.strip()
    except httpx.HTTPError:
        die(tr(f"No se ha podido conectar con {SITE}", f"Could not connect to {SITE}"))
    m = re.fullmatch(r"aedo_server-(\d+\.\d+\.\d+)-py3-none-any\.whl", wheel)
    if not m:
        die(tr("La web no dice cuál es la última versión.", "The site does not say which the latest version is."))
    if rank(m[1]) <= rank(__version__):
        return ok(tr(f"Tienes la última versión, la {__version__}.", f"You have the latest version, {__version__}."))
    if a.check:
        return warn(
            tr(f"Hay una versión nueva, la {m[1]}: aedo-server update", f"There is a new version, {m[1]}: aedo-server update")
        )
    print(f"  {tr(f'Instalando la {m[1]}…', f'Installing {m[1]}…')}")
    if sys.platform == "win32":
        # Windows no deja cambiar un programa en marcha: lo hace el instalador, cuando este ya se ha cerrado.
        line = f"$env:AEDO_YES='1'; Start-Sleep 2; irm {SITE}/install.ps1 | iex; Read-Host"
        subprocess.Popen(["powershell", "-NoProfile", "-ExecutionPolicy", "Bypass", "-Command", line], creationflags=0x10)
        return
    exe, uv = service.executable()[0], uv_bin()
    done = subprocess.run(
        [uv, "tool", "install", "--quiet", "--force", "--reinstall-package", "aedo-server", "--refresh-package", "aedo-server"]
        + ["--python", "3.12", f"{SITE}/dl/{wheel}"]
    )
    if done.returncode:
        die(
            tr(
                "La instalación ha fallado. Sigue la versión de antes.",
                "The installation failed. The previous version is still there.",
            )
        )
    if service.installed():
        subprocess.run([exe, "service", "restart"])
    ok(tr(f"Aedo {m[1]} instalado.", f"Aedo {m[1]} installed."))


def cmd_uninstall(a: argparse.Namespace, store: Store) -> None:
    import shutil

    print(
        f"\n  {tr('Se borrarán los motores, los ajustes, los dispositivos enlazados y los libros subidos de', 'This deletes the engines, settings, linked devices and uploaded books in')}\n  {store.root}\n"
    )
    if not a.yes and not (sys.stdin.isatty() and ask(tr("¿Continuar?", "Continue?"), False)):
        die(tr("No se ha borrado nada.", "Nothing was deleted."))
    if store.read().share == "tailscale":
        share.tailscale_off()
    service.uninstall(store)
    for name in (
        "engines",
        "books",
        "logs",
        "bin",
        "config.json",
        "family.json",
        "pairing.json",
        "tunnel.json",
        "uploads.json",
        "ritmo.json",
        "encargos",
        "cache",
        "server.pid",
        "start.vbs",
    ):
        p = store.root / name
        shutil.rmtree(p) if p.is_dir() else p.unlink(missing_ok=True)
    with contextlib.suppress(OSError):
        store.root.rmdir()
    ok(
        tr(
            "Listo. Para quitar también el programa: uv tool uninstall aedo-server",
            "Done. To remove the program too: uv tool uninstall aedo-server",
        )
    )


def build() -> argparse.ArgumentParser:
    p = argparse.ArgumentParser(prog="aedo-server", description=tr("Servidor de voz de Aedo.", "Aedo voice server."))
    p.add_argument("--version", action="version", version=__version__)
    sub = p.add_subparsers(dest="cmd", metavar=tr("orden", "command"))

    def add(name: str, f, text: str) -> argparse.ArgumentParser:
        s = sub.add_parser(name, help=text, description=text)
        s.set_defaults(run=f)
        return s

    s = add(
        "setup",
        cmd_setup,
        tr(
            "Instala el mejor motor para tu equipo y enlaza el móvil",
            "Install the best engine for your computer and link your phone",
        ),
    )
    s.add_argument("--engine", help=", ".join(s.id for s in registry.SPECS))
    s.add_argument(
        "--share", choices=["auto", "tailscale", "tunnel", "off"], help=tr("acceso desde fuera de casa", "access away from home")
    )
    s.add_argument("--no-service", action="store_true", help=tr("no arrancar con el equipo", "do not start with the computer"))
    s.add_argument("-y", "--yes", action="store_true", help=tr("no preguntar", "do not ask"))
    s = add("start", cmd_start, tr("Arranca el servidor", "Start the server"))
    s.add_argument("--host")
    s.add_argument("--port", type=int)
    s.add_argument("--quiet", action="store_true")
    add("pair", cmd_pair, tr("Muestra un código para enlazar un dispositivo", "Show a code to link a device"))
    s = add("share", cmd_share, tr("Permite escuchar fuera de casa", "Listen away from home"))
    s.add_argument("mode", nargs="?", default="auto", choices=["auto", "tailscale", "tunnel", "off"])
    s.add_argument("-y", "--yes", action="store_true", help=tr("no preguntar", "do not ask"))
    s = add(
        "wifi", cmd_wifi, tr("Abre o cierra la entrada por la red de casa", "Open or close the way in through the home network")
    )
    s.add_argument("mode", nargs="?", choices=["on", "off"])
    s = add("update", cmd_update, tr("Instala la última versión del servidor", "Install the latest version of the server"))
    s.add_argument("--check", action="store_true", help=tr("solo mira si la hay", "only see whether there is one"))
    s.add_argument("--notices", choices=["on", "off"], help=tr("mirarlo una vez al día", "look once a day"))
    add("status", cmd_status, tr("Estado del servidor", "Server status"))
    add("engines", cmd_engines, tr("Motores disponibles", "Available engines"))
    s = add("install", cmd_install, tr("Instala un motor", "Install an engine"))
    s.add_argument("engine")
    s = add("devices", cmd_devices, tr("Dispositivos enlazados", "Linked devices"))
    s.add_argument("--remove", metavar="ID")
    s.add_argument(
        "--admin", metavar="ID", help=tr("administra el servidor, o deja de hacerlo", "it administers the server, or no longer")
    )
    s = add("books", cmd_books, tr("Lo que ocupan los libros subidos", "How much space the uploaded books take"))
    s.add_argument("--limit", metavar="GB", type=float, help=tr("lo máximo que pueden ocupar", "the most they can take"))
    s.add_argument(
        "--day",
        metavar="N",
        type=int,
        help=tr("los que puede subir cada persona al día; 0: sin límite", "how many each person can upload a day; 0: no limit"),
    )
    s = add("use", cmd_use, tr("Quién usa el servidor", "Who uses the server"))
    s.add_argument("who", nargs="?", choices=["personal", "family", "anonymous"])
    s = add(
        "token",
        cmd_token,
        tr("Crea una clave para usar la API desde otro programa", "Create a key to use the API from another program"),
    )
    s.add_argument("name", nargs="?", default="API")
    s = add("service", cmd_service, tr("Arranque automático", "Automatic start"))
    s.add_argument("action", choices=["install", "uninstall", "restart", "stop"])
    s = add(
        "idle",
        cmd_idle,
        tr("Minutos sin uso antes de soltar la tarjeta gráfica", "Unused minutes before freeing the graphics card"),
    )
    s.add_argument("minutes", nargs="?", metavar=tr("minutos|off", "minutes|off"))
    add("doctor", cmd_doctor, tr("Busca problemas", "Look for problems"))
    s = add("uninstall", cmd_uninstall, tr("Borra los motores y los ajustes", "Delete engines and settings"))
    s.add_argument("-y", "--yes", action="store_true")
    return p


def main() -> None:
    for stream in (sys.stdout, sys.stderr):
        with contextlib.suppress(AttributeError, ValueError):
            stream.reconfigure(encoding="utf-8", errors="replace", line_buffering=True)
    p = build()
    a = p.parse_args()
    if not a.cmd:
        p.print_help()
        return
    try:
        a.run(a, Store())
    except EngineError as e:
        die(str(e))
    except (KeyboardInterrupt, EOFError):
        print()
        raise SystemExit(130) from None
