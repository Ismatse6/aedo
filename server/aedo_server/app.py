"""La API y la propia aplicación web."""

from __future__ import annotations

import asyncio
import contextlib
import mimetypes
import time
from contextvars import ContextVar
from functools import partial
from hashlib import sha256
from pathlib import Path
from urllib.parse import urlsplit

from starlette.applications import Starlette
from starlette.concurrency import run_in_threadpool
from starlette.middleware import Middleware
from starlette.middleware.cors import CORSMiddleware
from starlette.requests import Request
from starlette.responses import FileResponse, JSONResponse, PlainTextResponse, Response
from starlette.routing import Mount, Route
from starlette.staticfiles import StaticFiles

from . import __version__, registry, voices
from .audio import MIME, encode
from .batch import MAX_LINES, Batches
from .cast import Casting, people_of
from .chores import Chores
from .config import OLD_SITE, SITE, Config, Store
from .engines import BEHIND, SPARE, EngineError, Job, Manager
from .extract import FetchError, fetch
from .family import USES, Family
from .hardware import gpu
from .keys import Keys
from .mind import Mind
from .news import News
from .ocr import Reader
from .pairing import Pairing
from .service import sealed
from .share import Tunnel, addresses
from .shelf import LIMITS, NAME, PICTURES, VIEWS, BadBook, Full, Shelf, free, number
from .speech import ask, finish
from .sync import Sync
from .text import SPANISH, clean, is_spanish, localized, said, tr
from .translate import LANGS, Translation, order

WEB = Path(__file__).parent / "web"
MAX_CHARS = 5000
MAX_IMAGE = 15_000_000
MAX_BATCH = 30_000_000
MAX_TEXT = 40_000_000
MAX_BOOK = 80_000_000
MAX_NOTES = 10_000_000
# Windows guarda estos tipos en el registro y a veces están mal: el navegador rechazaría la aplicación.
for ext, kind in {".js": "text/javascript", ".mjs": "text/javascript", ".wasm": "application/wasm", ".webmanifest": "application/manifest+json", ".svg": "image/svg+xml", ".woff2": "font/woff2"}.items():  # fmt: skip
    mimetypes.add_type(kind, ext)


speaks_spanish = ContextVar("speaks_spanish", default=SPANISH)


class Json(JSONResponse):
    """Contesta en el idioma de la app, que puede no ser el de este ordenador."""

    def render(self, content) -> bytes:
        return super().render(localized(content, speaks_spanish.get()))


def fail(status: int, detail: str) -> Response:
    return Json({"detail": detail, "error": {"message": detail}}, status)


def is_local(req: Request) -> bool:
    """La página está abierta en este mismo equipo.

    No basta con mirar la dirección: Tailscale y Cloudflare también llegan desde 127.0.0.1, y una web
    cualquiera podría apuntar su dominio aquí. Por eso se exige además el nombre, que no haya
    intermediarios y que la petición salga de una página de confianza.
    """
    if not req.client or req.client.host not in ("127.0.0.1", "::1"):
        return False
    if any(
        h in req.headers
        for h in ("x-forwarded-for", "forwarded", "cf-connecting-ip", "cf-ray", "tailscale-user-login", "x-forwarded-host")
    ):
        return False
    if urlsplit(f"//{req.headers.get('host', '')}").hostname not in ("localhost", "127.0.0.1", "::1"):
        return False
    origin = req.headers.get("origin")
    return origin is None or origin in (SITE, OLD_SITE) or urlsplit(origin).hostname in ("localhost", "127.0.0.1", "::1")


def is_public(req: Request) -> bool:
    """Llega por el túnel, que está abierto a cualquiera de internet."""
    return "cf-ray" in req.headers or "cf-connecting-ip" in req.headers


# Lo que se espera a que algo cambie. Menos de lo que aguantan callados los intermediarios.
QUIET = 25


class Api:
    def __init__(self, store: Store, manager: Manager):
        self.store = store
        self.manager = manager
        self.pairing = Pairing(store.root)
        self.reader = Reader(manager)
        self.batches = Batches(store.root, manager)
        self.mind = Mind(manager)
        self.chores = Chores(self.mind)
        self.shelf = Shelf(store.root, lambda: store.read().books_gb * 1e9)
        self.family = Family(store.root)
        self.sync = Sync(store.root)
        self.admins: list[str] = []
        self.news: News | None = None
        # Un solo dispositivo no puede ocupar todos los hilos del servidor.
        self.fetching = asyncio.Semaphore(4)
        self.scanning = asyncio.Semaphore(2)
        self.ears: dict[str, float] = {}  # dispositivo -> la última vez que pidió una frase para oírla

    def guard(self, handler):
        async def inner(req: Request) -> Response:
            if not req.scope["aedo.device"]:
                no = tr("Este dispositivo no está enlazado.", "This device is not linked.")
                # `signs` lo distingue de un servidor anterior, que no entiende las firmas.
                late = {"clock": int(time.time())} if req.scope["aedo.late"] else {}
                return Json({"detail": no, "error": {"message": no}, "signs": True, **late}, 401)
            try:
                return await handler(req)
            except EngineError as e:
                return fail(500, said(e))

        return inner

    def use(self) -> str:
        """Quién usa este servidor. También se cambia desde la línea de comandos, así que se mira cada vez."""
        cfg = self.store.read()
        if self.family.broken:
            self.family.open()
        if self.family.broken:
            # Sin saber quién es quién no se retira nada de nadie.
            return cfg.use if cfg.use in USES else "personal"
        if cfg.use != "family":
            self.family.forget()
        self.family.tidy({d.id for d in cfg.devices})
        self._settle()
        use = cfg.use if cfg.use in USES else "personal"
        self.sync.tidy({d.id for d in cfg.devices}, use, dict(self.family.who), set(self.family.sure))
        return use

    def _settle(self) -> None:
        """En una familia administra una persona, con todos sus dispositivos; fuera de ella no hay personas.

        El dispositivo del administrador que ha dicho de quién es deja su permiso a esa persona: si después lo usa otro,
        ya no se lo lleva. Mientras no lo diga, o no esté confirmado, lo conserva él.
        """
        with self.store.lock:
            cfg = self.store.read()
            owners, admins = cfg.owners or [], cfg.admins
            sure = {d: p["id"] for d in list(self.family.who) if (p := self.family.person(d)) and p["sure"]}
            if cfg.use == "family":
                people = [p for p in admins if p in self.family.people]
                admins = [*dict.fromkeys([*people, *(sure[d] for d in owners if d in sure)])]
                owners = [d for d in owners if d not in sure]
            elif admins:
                owners = [*dict.fromkeys([*owners, *(d for d, p in sure.items() if p in admins)])]
                admins = []
            if admins != cfg.admins or owners != (cfg.owners or []):
                self.store.update(owners=owners, admins=admins)
            if admins != self.admins:
                self.admins = admins
                self.family.rev += 1  # la app vuelve a pedir quién es quién

    def _runs(self, device: str) -> bool:
        """Es un dispositivo de quien administra el servidor."""
        family, cfg = self.use() == "family", self.store.read()
        if device in (cfg.owners or []):
            return True
        p = self.family.person(device) if family else None
        # Decir que se es alguien no basta para tener sus permisos.
        return bool(p) and p["sure"] and p["id"] in cfg.admins

    def owns(self, req: Request) -> bool:
        """Es un dispositivo del administrador, o el propio ordenador."""
        return is_local(req) or self._runs(self._owner(req))

    def manages(self, req: Request) -> bool:
        """Enlazar dispositivos y verlos. En un servidor anónimo, solo su administrador."""
        return self.use() != "anonymous" or self.owns(req)

    @staticmethod
    def _not_here() -> Response:
        return fail(
            409,
            tr("Eso solo lo decide el administrador del servidor.", "Only the administrator of the server decides that."),
        )

    def only(self, may, handler):
        async def inner(req: Request) -> Response:
            return await handler(req) if may(req) else self._not_here()

        return self.guard(inner)

    def family_only(self, handler):
        async def inner(req: Request) -> Response:
            if self.use() != "family":
                return fail(409, tr("Este servidor no es de una familia.", "This server is not for a family."))
            if self.family.broken:
                return fail(
                    503, tr("El servidor no puede leer quién es de la familia.", "The server cannot read who is in the family.")
                )
            return await handler(req)

        return self.guard(inner)

    def shelf_only(self, handler):
        async def inner(req: Request) -> Response:
            if self.use() == "anonymous":
                return fail(409, tr("En este servidor no se comparten libros.", "Books are not shared on this server."))
            return await handler(req)

        return self.guard(inner)

    async def body(self, req: Request, limit: int = 200_000) -> dict:
        data = bytearray()
        with contextlib.suppress(ValueError):
            if int(req.headers.get("content-length") or 0) > limit:
                return {}
        async for chunk in req.stream():
            data += chunk
            if len(data) > limit:
                return {}
        import json

        try:
            j = json.loads(data or b"{}")
        except (ValueError, RecursionError):
            return {}
        return j if isinstance(j, dict) else {}

    # Sin enlazar

    async def health(self, req: Request) -> Response:
        cfg, local = self.store.read(), is_local(req)
        # Cualquiera que tenga la dirección puede ver esto: el nombre del equipo solo se da en casa y a los enlazados.
        return Json(
            {"app": "aedo", "id": cfg.server_id, "name": cfg.name if local else "Aedo", "local": local, "signs": True}
            # La versión diría a un extraño qué fallos probar.
            | ({} if is_public(req) and not req.scope["aedo.device"] else {"version": __version__})
            | ({"sealed": sealed(), "lan": cfg.lan} if local else {})
        )

    def _link(self, name: str, by: str | None = None) -> Response:
        dev, token = self.store.add_device(name, person=True, by=by)
        cfg = self.store.read()
        return Json({"token": token, "server_id": cfg.server_id, "name": cfg.name, "device_id": dev.id})

    async def pair(self, req: Request) -> Response:
        who, public = req.client.host if req.client else "", is_public(req)
        try:
            b = await asyncio.wait_for(self.body(req, 2000), 10)
        except asyncio.TimeoutError:  # noqa: UP041 - en Python 3.10 no es la misma
            return fail(408, tr("La petición no ha llegado entera.", "The request did not arrive complete."))
        if self.pairing.blocked(who, public):
            return fail(429, tr("Demasiados intentos. Espera unos minutos.", "Too many attempts. Wait a few minutes."))
        by = self.pairing.redeem(str(b.get("code", ""))[:40], who, public)
        if by is None:
            await asyncio.sleep(0.4)
            return fail(403, tr("El código no es válido o ha caducado.", "The code is wrong or has expired."))
        return self._link(str(b.get("device", "")), by)

    async def pair_local(self, req: Request) -> Response:
        if not is_local(req):
            return fail(403, tr("Solo desde el propio ordenador.", "Only from this computer."))
        b = await self.body(req)
        return self._link(str(b.get("device", "")))

    # Enlazados

    def stamp(self, me: str) -> str:
        """Cambia cuando cambia algo que las apps enseñan: los libros, sus notas, la familia o quién usa el servidor.

        También con lo que traen los demás dispositivos de uno, y eso solo para él.
        """
        use, cfg = self.use(), self.store.read()
        ours = (cfg.use, cfg.name, cfg.owners, cfg.admins, cfg.engine, cfg.books_gb, cfg.view, cfg.paused)
        # Con un límite diario, al cambiar el día cambia lo que se puede subir.
        send = (cfg.uploads, cfg.uploaders, cfg.uploads_day, cfg.uploads_day and time.strftime("%j"))
        links = [(d.id, d.fresh) for d in cfg.devices]
        now = (use, *ours, send, links, self.news and self.news.version, self.family.rev, self.shelf.rev, self.shelf.said)
        now = (*now, self._synced(me) if use != "anonymous" else None)
        return sha256(repr(now).encode()).hexdigest()[:16]

    async def changes(self, req: Request) -> Response:
        """Contesta en cuanto algo cambia, o al rato si no cambia nada.

        No es un canal abierto (SSE o WebSocket) porque los túneles gratuitos de Cloudflare lo retienen. Se mira el
        sello en vez de esperar un aviso porque `aedo-server` también cambia los ajustes, desde otro proceso.
        """
        seen, until = req.query_params.get("seen"), time.monotonic() + QUIET
        while (now := self.stamp(self._owner(req))) == seen and time.monotonic() < until and not await req.is_disconnected():
            await asyncio.sleep(0.5)
        return Json({"changes": now})

    async def info(self, req: Request) -> Response:
        # Antes que lo demás: lo que cambie mientras tanto se avisará después.
        use, me = self.use(), self._owner(req)
        changes = self.stamp(me)

        def collect() -> dict:
            g = gpu()
            cfg = self.store.read()
            return {
                "name": cfg.name,
                "version": __version__,
                "device": {"name": g.name, "kind": g.kind, "vram_total_mb": g.vram_total_mb, "vram_used_mb": g.vram_used_mb},
                "engines": self.manager.describe(),
                "ocr": self.manager.describe([registry.OCR])[0],
                "texts": self.manager.describe(registry.TEXTS),
                **self._texts(),
                "default_engine": cfg.engine,
                "addresses": addresses(self.store),
                # Sabe preparar un libro por su cuenta, y entregarlo cuando el móvil vuelva.
                "batch": True,
                # Cuenta cómo está la tarjeta gráfica, y lo que tardaría cada trabajo.
                "card": True,
                "paused": cfg.paused,
                # Lo que hay que enseñar a `/api/changes` para esperar al siguiente cambio.
                "changes": changes,
                # La hora de aquí, que es la que vale para saber qué fue antes.
                "now": time.time(),
                # Con `hands`, quien diga ser el dueño de este dispositivo pasa a administrar el servidor.
                # Quién lo usa, si este dispositivo es del administrador y si puede tocar lo que es de todos.
                "use": use,
                "chosen": cfg.use is not None,
                "owner": self.owns(req),
                "manage": self.manages(req),
                **(self._for_owner(me) if self.owns(req) else {}),
                **(
                    {
                        "family": {
                            "rev": self.family.rev,
                            # Ahora mismo no se sabe quién es cada uno, que no es lo mismo que no ser nadie.
                            **({"lost": True} if self.family.broken else {}),
                            "me": self.family.person(me),
                            "hands": me in (cfg.owners or []),
                            # Guarda las notas de un libro que no está aquí con los que enseña cada uno.
                            "apart": True,
                        }
                    }
                    if use == "family"
                    else {}
                ),
                # Los libros que comparte con todos los enlazados. Entre desconocidos, ninguno.
                **(
                    {"library": self._room(req, cfg), **({} if self.sync.broken else {"sync": self._synced(me)})}
                    if use != "anonymous"
                    else {}
                ),
            }

        return Json(await run_in_threadpool(collect))

    def _for_owner(self, me: str) -> dict:
        """Lo que solo interesa a quien administra: quién se ha enlazado y si hay una versión nueva."""
        new = [
            {"id": d.id, "name": d.name, "by": d.by, "created": d.created}
            for d in self.store.read().devices
            if d.fresh and d.id != me
        ]
        return {"arrivals": new, "update": self.news.version if self.news else None}

    def _engines(self) -> list[str]:
        """Motores instalados, con el del servidor delante: el que ha elegido su administrador, o el que haya."""
        now = self.store.read().engine or self.manager.current()
        return sorted((s.id for s in registry.SPECS if self.manager.installed(s)), key=lambda i: i != now)

    async def voices(self, req: Request) -> Response:
        # Una voz de otro motor le quitaría la tarjeta al que está puesto: los demás solo ven las de ese.
        ready = self._engines()
        if not req.url.path.startswith("/v1/") and not self.owns(req):
            ready = ready[:1]
        # Las de los personajes van aparte: una app anterior las enseñaría como narradores.
        cast = [v for e in ready for v in voices.cast_of(e)]
        return Json({"voices": [v for e in ready for v in voices.voices_of(e)], "cast": cast})

    async def engine(self, req: Request) -> Response:
        eid, action = req.path_params["engine"], req.path_params["action"]
        m = self.manager
        actions = {
            "install": m.install,
            "load": m.load,
            "remove": m.remove,
            "cancel": m.abort_install,
            "unload": m.free,
        }
        if eid not in registry.BY_ID or action not in actions:
            return fail(404, tr("No existe.", "Not found."))
        # Los motores son cosa del administrador. Abrir un libro despierta el que ya está puesto: eso lo hace cualquiera.
        if (action != "load" or [eid] != self._engines()[:1]) and not self.owns(req):
            return self._not_here()
        if action == "install" and not registry.fits(registry.BY_ID[eid], gpu()):
            no_room = tr("Este motor no cabe en la tarjeta gráfica.", "This engine does not fit in the graphics card.")
            return fail(400, registry.problem(gpu()) or no_room)
        if eid == registry.OCR.id:
            await run_in_threadpool(self.reader.close)
        if action == "unload" and registry.BY_ID[eid] in registry.TEXTS:
            await run_in_threadpool(self.mind.close, registry.BY_ID[eid])
        # Quien abre un libro con una voz de otro motor lo necesita ya, pero no lo elige para todos.
        b = await self.body(req) if action == "load" else {}
        more = {"keep": False} if b.get("keep") is False else {}
        if b.get("spare") is True:
            more["spare"] = True
        await run_in_threadpool(partial(actions[action], eid, **more))
        return Json((await run_in_threadpool(m.describe, [registry.BY_ID[eid]]))[0])

    async def ocr(self, req: Request) -> Response:
        """El texto de una página escaneada, con la posición de cada línea."""
        image = bytearray()
        async for chunk in req.stream():
            image += chunk
            if len(image) > MAX_IMAGE:
                return fail(413, tr("La imagen es demasiado grande.", "The image is too large."))
        if not image:
            return fail(400, tr("Falta la imagen.", "The image is missing."))
        async with self.scanning:
            return Json(await run_in_threadpool(self.reader.read, bytes(image)))

    async def new_code(self, req: Request) -> Response:
        """Un código para enlazar otro dispositivo desde uno ya enlazado."""
        import segno

        base = (await run_in_threadpool(addresses, self.store) or [str(req.base_url).rstrip("/")])[0]
        code = self.pairing.new(req.scope["aedo.device"].name)
        link = f"{base}/#/pair?code={code}"
        svg = segno.make(link, error="m").svg_inline(border=2, dark="#1b161a", light="#fff", omitsize=True)
        return Json({"code": code, "link": link, "svg": svg, "expires": time.time() + 900})

    async def devices(self, req: Request) -> Response:
        me = self._owner(req)
        all_, owns, use = self.manages(req), self.owns(req), self.use()
        who = self.family.person(me) if use == "family" else None

        def may(device: str) -> bool:
            """Desenlazarlo: el propio siempre. En una familia, además, los demás de uno."""
            if device == me or owns:
                return True
            if use == "family":
                return bool(who) and who["sure"] and device in self.family.devices(who["id"])
            return use == "personal" and not self._runs(device)

        if req.method == "DELETE":
            wanted = req.path_params["device"]
            if not all_ and wanted != me:
                return fail(404, tr("No existe.", "Not found."))
            if not may(wanted):
                return self._not_here()
            ok = self.store.remove_device(wanted)
            self.use()  # lo que enseñaba se va con él
        elif req.method == "POST":
            if not owns:
                return self._not_here()
            b, wanted = await self.body(req), req.path_params["device"]
            if b.get("known") is True:
                return Json({"ok": True}) if self.store.known(wanted) else fail(404, tr("No existe.", "Not found."))
            on = b.get("owner") is True
            if use == "family" and (p := self.family.person(wanted)) and p["sure"]:
                return self._appoint(req, p["id"], on)
            ok = self.store.set_owner(wanted, on)
        if req.method != "GET":
            return Json({"ok": True}) if ok else fail(404, tr("No existe.", "Not found."))
        return Json(
            {
                "devices": [
                    {"id": d.id, "name": d.name, "created": d.created, "seen": d.seen, "me": d.id == me}
                    | {"owner": self._runs(d.id), "may": may(d.id)}
                    | ({"person": p["name"]} if use == "family" and (p := self.family.person(d.id)) else {})
                    for d in self.store.read().devices
                    if all_ or d.id == me
                ]
            }
        )

    async def extract(self, req: Request) -> Response:
        url = str((await self.body(req)).get("url", ""))
        try:
            async with self.fetching:
                return Json(await run_in_threadpool(fetch, url))
        except FetchError as e:
            return fail(422, said(e))

    @staticmethod
    def _pause(v) -> float:
        try:
            return max(0.0, min(3.0, float(v or 0)))
        except (TypeError, ValueError):
            return 0.0

    @staticmethod
    def _no_engine() -> Response:
        return fail(503, tr("Todavía no hay ningún motor instalado.", "No engine is installed yet."))

    def _choose(self, req: Request, engine: str, wanted: str, lang: str) -> tuple[str, dict, str] | None:
        """El motor, la voz y el idioma con los que se va a leer, aunque lo pedido ya no exista."""
        ready = self._engines()
        if not ready:
            return None
        if not req.url.path.startswith("/v1/") and not self.owns(req):
            engine = ready[0]
        if engine not in ready:
            engine = ready[0]
        voice = voices.find(engine, wanted)
        if voice is None:
            # Al cambiar de motor, la voz elegida antes puede no existir: se busca otra del mismo idioma.
            voice = voices.find(engine, voices.default_voice(engine, lang or "es"))
        if not lang:
            lang = next((v["lang"] for v in voices.voices_of(engine) if v["id"] == voice["id"].partition("~")[0]), "es")
        return engine, voice, lang

    def _owner(self, req: Request) -> str:
        return req.scope["aedo.device"].id

    async def order(self, req: Request) -> Response:
        """Encarga el audio de muchas frases, que se va haciendo aunque nadie espere."""
        b = await self.body(req, MAX_BATCH)
        raw = b.get("lines")
        lines = []
        for x in raw if isinstance(raw, list) else []:
            if isinstance(x, list) and len(x) in (3, 4) and (text := clean(str(x[1]))) and len(text) <= MAX_CHARS:
                lines.append((str(x[0])[:80], text, self._pause(x[2]), str(x[3])[:80] if len(x) == 4 else ""))
        if not lines or len(lines) > MAX_LINES:
            return fail(400, tr("Falta el texto.", "The text is missing."))
        chosen = self._choose(req, str(b.get("engine") or ""), str(b.get("voice") or ""), str(b.get("lang") or "")[:12])
        if not chosen:
            return self._no_engine()
        # Una voz que ya no está la lee el narrador.
        cast = {v: voices.find(chosen[0], v) for *_, v in lines if v}
        lines = [(key, text, pause, cast.get(v)) for key, text, pause, v in lines]
        name = req.path_params["name"][:80]
        await run_in_threadpool(self.batches.add, self._owner(req), name, str(b.get("tag") or "")[:80], *chosen, lines)
        return Json({"total": len(lines)})

    async def collect(self, req: Request) -> Response:
        """Entrega lo que ya está hecho de un encargo. Si no hay nada nuevo, espera un poco antes de contestar."""
        owner, name = self._owner(req), req.path_params["name"][:80]
        if req.method == "DELETE":
            return Json({"ok": await run_in_threadpool(self.batches.drop, owner, name)})
        batch = self.batches.get(owner, name)
        if not batch:
            return fail(404, tr("No existe.", "Not found."))
        start = req.path_params["start"]
        await run_in_threadpool(self.batches.wait, batch, start, 20)
        try:
            data = await run_in_threadpool(self.batches.take, batch, start, speaks_spanish.get())
        except FileNotFoundError:
            return fail(404, tr("No existe.", "Not found."))
        return Response(data, media_type="application/octet-stream", headers={"Cache-Control": "no-store"})

    # La tarjeta gráfica

    async def card(self, req: Request) -> Response:
        """Qué ocupa la memoria y qué se está haciendo. Lo ve cualquiera, sin los títulos de los demás; lo para el administrador."""
        if req.method == "POST":
            if not self.owns(req):
                return self._not_here()
            on = (await self.body(req)).get("paused")
            if not isinstance(on, bool):
                return fail(400, tr("Falta decir si se para o sigue.", "Say whether to pause or go on."))
            await run_in_threadpool(self.chores.pause, on)
            self.batches.wake()
        return Json(await run_in_threadpool(self._card, self._owner(req)))

    def _card(self, me: str) -> dict:
        now, m = self.mind.look(), self.manager
        talking = m.speaking or bool(m.queue)
        parts = [
            {
                "id": p.spec.id,
                "name": p.spec.name,
                "kind": "text" if p.spec in registry.TEXTS else "voice",
                "mb": p.mb,
                "about": p.about,
                "busy": self.mind.working if p.spec in registry.TEXTS else talking,
            }
            for p in now.parts
        ]
        jobs = []
        for c in [c for c in list(self.chores.all.values()) if not c.over and not c.resting]:
            jobs.append(
                {
                    "kind": c.work.kind,
                    "state": self.chores.state(c),
                    "p": c.work.done / max(1, c.work.total) if c.work.finite() else None,
                    "left": self.chores.left(c),
                    "title": c.work.title if c.owner == me else None,
                    "mine": c.owner == me,
                }
            )
        paused = self.store.read().paused
        for b in [b for b in list(self.batches.all.values()) if not b.over]:
            p = len(b.made) / max(1, len(b.lines))
            state = "paused" if paused else "working" if b is self.batches.now else "queued"
            left = self.batches.left(b) if state == "working" else None
            jobs.append({"kind": "audio", "state": state, "p": p, "left": left, "title": None, "mine": b.owner == me})
        return {
            "name": now.gpu.name,
            "kind": now.gpu.kind,
            "total_mb": now.gpu.vram_total_mb,
            "used_mb": now.used,
            "others_mb": now.others,
            # Hay equipos que no dicen lo que ocupan los demás programas.
            "known": now.gpu.vram_used_mb > 0,
            "parts": parts,
            "jobs": jobs,
            "listening": sum(time.monotonic() - t < 60 for t in list(self.ears.values())),
            "paused": paused,
        }

    async def plan(self, req: Request) -> Response:
        """Lo que pasaría al encargar un trabajo ahora: si cabe en la tarjeta y lo rápido que iría."""
        kind, lang = req.path_params["kind"], req.query_params.get("lang", "")[:12]
        m = self.manager

        def collect() -> dict | None:
            if kind in ("cast", "translate"):
                plan = self.mind.plan(kind, lang)
                # El último en pedirlo va el primero. Delante solo puede quedar el párrafo que otro espera leer: segundos.
                return plan and {**plan, "ahead": 0, "paused": self.store.read().paused}
            spec = registry.BY_ID.get(req.query_params.get("engine") or "") or registry.BY_ID.get(self.store.read().engine or "")
            if kind != "voice" or spec not in registry.SPECS:
                return None
            now, text = self.mind.look(), self.mind.current()
            pace, sure = m.pace.of(spec.id, bool(text))
            loaded = m.current() == spec.id
            fits = loaded or now.room(spec, text)
            return {
                # Con la voz puesta, el modelo de lenguaje sigue solo si caben los dos.
                "fits": fits,
                "loaded": loaded,
                "why": None if fits else "text" if now.room(spec) else "others",
                "total_mb": now.gpu.vram_total_mb,
                "used_mb": now.used,
                "ways": [{"how": None, "name": spec.name, "mb": m.vram(spec), "pace": pace, "sure": sure}],
                "ahead": sum(self.batches.left(b) for b in list(self.batches.all.values()) if not b.over),
                "paused": self.store.read().paused,
            }

        found = await run_in_threadpool(collect)
        return Json(found) if found else fail(404, tr("No existe.", "Not found."))

    # Traducir y reconocer personajes

    @staticmethod
    def _how(x) -> str | None:
        return x if x in ("turn", "wait", "small") else None

    def _texts(self) -> dict:
        """Lo que se puede hacer hoy con el texto de un libro."""
        have = self.mind.installed()
        return {"translate": [x for x in LANGS if any(registry.speaks(s, x) for s in have)], "cast": bool(self.mind.reader())}

    @staticmethod
    def _rev(x) -> int:
        return x if type(x) is int else 0

    @staticmethod
    def _place(x) -> tuple[int, int]:
        ok = isinstance(x, list) and len(x) == 2 and all(isinstance(n, int) and not isinstance(n, bool) for n in x)
        return (x[0], x[1]) if ok else (0, 0)

    async def text_order(self, req: Request) -> Response:
        """Encarga traducir un libro. Lo hecho se recoge por partes, y sigue aunque el móvil se vaya."""
        b = await self.body(req, MAX_TEXT)
        if b.get("kind") == "cast":
            return await self.cast_order(req, b)
        name, lang = req.path_params["name"][:80], str(b.get("lang") or "")[:12]
        blocks = []
        for x in b["blocks"] if isinstance(b.get("blocks"), list) else []:
            if isinstance(x, list) and len(x) == 3 and isinstance(x[2], str) and all(type(n) is int for n in x[:2]):
                blocks.append((x[0], x[1], x[2]))
        if not blocks or len(blocks) > MAX_LINES:
            return fail(400, tr("Falta el texto.", "The text is missing."))
        can = await run_in_threadpool(self._texts)
        if lang not in can["translate"]:
            return fail(503, tr("Este servidor no traduce a ese idioma.", "This server does not translate into that language."))
        work = Translation(
            sorted(blocks, key=lambda x: order(*x[:2])),
            lang,
            str(b.get("title") or "")[:200],
            str(b.get("author") or "")[:200],
            self._place(b.get("at")),
            b.get("whole") is True,
        )
        self.chores.add(
            self._owner(req), name, str(b.get("tag") or "")[:80], work, self._rev(b.get("rev")), self._how(b.get("how"))
        )
        return Json({"total": work.total})

    async def cast_order(self, req: Request, b: dict) -> Response:
        """Encarga averiguar quién habla en una novela. La app ya manda separado lo que se dice de lo que se cuenta."""
        blocks: dict[tuple[int, int], list] = {}
        count = 0
        for x in b["blocks"] if isinstance(b.get("blocks"), list) else []:
            if not (isinstance(x, list) and len(x) == 3 and all(type(n) is int for n in x[:2]) and isinstance(x[2], list)):
                continue
            pieces = [
                (p[0], p[1])
                for p in x[2]
                if isinstance(p, list)
                and len(p) == 2
                and isinstance(p[1], str)
                and (p[0] is None or (type(p[0]) is int and 0 <= p[0] < 500))
            ]
            count += len(pieces)
            # Los turnos van seguidos: cada hueco sería una respuesta que nadie ha pedido.
            turns = list(dict.fromkeys(t for t, _ in pieces if t is not None))
            if pieces and turns == list(range(len(turns))):
                blocks[x[0], x[1]] = pieces
        if not blocks or count > MAX_LINES * 4:
            return fail(400, tr("Falta el texto.", "The text is missing."))
        if not await run_in_threadpool(self.mind.reader):
            return fail(
                503, tr("Hace falta Hermes para reconocer a los personajes.", "Hermes is needed to recognise the characters.")
            )
        people = people_of(b.get("people"))
        known = {}
        for x in b["who"] if people and isinstance(b.get("who"), list) else []:
            if isinstance(x, list) and len(x) == 3 and isinstance(x[2], list) and all(type(n) is int for n in [*x[:2], *x[2]]):
                turns = {t for t, _ in blocks.get((x[0], x[1]), ()) if t is not None}
                if turns and len(x[2]) == len(turns):
                    known[x[0], x[1]] = [n if -3 <= n < len(people) else -1 for n in x[2]]
        teller = b.get("narrator")
        work = await run_in_threadpool(
            Casting,
            [(*k, blocks[k]) for k in sorted(blocks)],
            str(b.get("title") or "")[:200],
            str(b.get("author") or "")[:200],
            self._place(b.get("at")),
            people,
            teller if people and type(teller) is int and 0 <= teller < len(people) else None,
            known,
        )
        name = req.path_params["name"][:80]
        self.chores.add(
            self._owner(req), name, str(b.get("tag") or "")[:80], work, self._rev(b.get("rev")), self._how(b.get("how"))
        )
        return Json({"total": work.total})

    async def text_job(self, req: Request) -> Response:
        """Por dónde va la lectura, que es lo que se hace antes; o que ya no hace falta."""
        owner, name = self._owner(req), req.path_params["name"][:80]
        if req.method == "DELETE":
            return Json({"ok": self.chores.drop(owner, name)})
        chore = self.chores.get(owner, name)
        if not chore:
            return fail(404, tr("No existe.", "Not found."))
        b = await self.body(req)
        self.chores.move(
            chore, self._place(b.get("at")), b.get("whole") is True, self._rev(b.get("rev")), self._how(b.get("how"))
        )
        return Json({"ok": True})

    async def text_collect(self, req: Request) -> Response:
        chore = self.chores.get(self._owner(req), req.path_params["name"][:80])
        if not chore:
            return fail(404, tr("No existe.", "Not found."))
        start = req.path_params["start"]
        await run_in_threadpool(self.chores.wait, chore, start, 20, req.query_params.get("mark"))
        return Json(self.chores.take(chore, start, speaks_spanish.get()))

    # Quién lo usa

    async def set_use(self, req: Request) -> Response:
        use = (await self.body(req)).get("use")
        if use not in USES:
            return fail(400, tr("No existe.", "Not found."))
        self.store.update(use=use)
        return Json({"use": self.use()})

    async def people(self, req: Request) -> Response:
        me = self.family.person(self._owner(req))
        if req.method == "POST":
            b = await self.body(req)
            p = self.family.add(b.get("name"), b.get("color"))
            if not p:
                return fail(400, tr("Falta el nombre.", "The name is missing."))
            if b.get("me") is True:
                self.family.choose(self._owner(req), p["id"])
            return Json(p)
        admins = self.store.read().admins
        people = [{**p, "admin": p["id"] in admins} for p in self.family.all()]
        if not me:  # solo hace falta para saber cuál es uno
            people = [{k: v for k, v in p.items() if k != "shows"} | {"shows": []} for p in people]
        mine = me["id"] if me and me["sure"] else ""
        names = {d.id: d.name for d in self.store.read().devices}
        asks = [
            {"device": d, "name": names.get(d, ""), "person": p}
            for d, p in self.family.asks(None if self.owns(req) else mine)
            if d != self._owner(req)
        ]
        return Json({"people": people, "me": me and me["id"], "asks": asks, "rev": self.family.rev})

    async def confirm(self, req: Request) -> Response:
        """Que un dispositivo es de quien dice. Lo sabe otro suyo que ya lo era, o el administrador."""
        b, me = await self.body(req), self.family.person(self._owner(req))
        device, yes = b.get("device"), b.get("yes")
        who = self.family.person(device) if isinstance(device, str) else None
        if not who or not isinstance(yes, bool):
            return fail(404, tr("No existe.", "Not found."))
        if not self.owns(req) and not (me and me["sure"] and me["id"] == who["id"]):
            return fail(409, tr("Eso solo lo confirma esa persona.", "Only that person can confirm that."))
        self.family.confirm(device, yes)
        return Json({"ok": True})

    async def choose(self, req: Request) -> Response:
        p = (await self.body(req)).get("id")
        if not self.family.choose(self._owner(req), p if isinstance(p, str) else None, p in self.store.read().admins):
            return fail(404, tr("Esa persona ya no está en la familia.", "That person is no longer in the family."))
        return Json({"ok": True})

    async def show(self, req: Request) -> Response:
        """Lo que este dispositivo enseña a la familia, todo de una vez. Vacío, nada."""
        me = self._owner(req)
        b = await self.body(req, MAX_NOTES)
        if self.sync.broken:
            # No se sabe cuáles se han cerrado. Darlas por retiradas las perdería.
            return self._unread()
        if b and not self.family.person(me):
            return fail(409, tr("Primero di quién eres.", "Say who you are first."))
        for x in b["books"] if isinstance(b.get("books"), list) else []:
            if isinstance(x, dict) and isinstance(x.get("notes"), list):
                x["notes"] = self.sync.fresh(me, x["notes"])
        await run_in_threadpool(self.family.show, me, b)
        return Json({"ok": True})

    async def person(self, req: Request) -> Response:
        p, me = req.path_params["person"], self._owner(req)
        gone = fail(404, tr("Esa persona ya no está en la familia.", "That person is no longer in the family."))
        admin = p in self.store.read().admins
        if req.method == "DELETE":
            if admin:
                return fail(
                    409,
                    tr(
                        "Administra el servidor. Antes tiene que dejar de hacerlo.",
                        "They administer the server. First they have to stop.",
                    ),
                )
            if self.family.drop(p, me, force=self.owns(req)):
                return Json({"ok": True})
            busy = tr("Todavía usa algún dispositivo. Desenlázalo antes.", "They still use a device. Unlink it first.")
            return fail(409, busy) if self.family.devices(p) else gone
        mine = self.family.person(me)
        if req.method == "POST":
            b = await self.body(req)
            if isinstance(b.get("admin"), bool):
                if not self.owns(req):
                    return self._not_here()
                return self._appoint(req, p, b["admin"]) if p in self.family.people else gone
            if self.family.devices(p) and not (mine and mine["id"] == p) and not self.owns(req):
                return fail(
                    409,
                    tr(
                        "Eso solo lo cambian esa persona o el administrador.",
                        "Only that person or the administrator can change that.",
                    ),
                )
            done = self.family.change(p, b.get("name"), b.get("color"))
            return Json(done) if done else gone
        if not mine:
            return fail(409, tr("Primero di quién eres.", "Say who you are first."))
        out = await run_in_threadpool(self.family.profile, p, self.sync.fresh)
        if not out:
            return gone
        notes = await run_in_threadpool(self.shelf.notes_from, self.family.devices(p), self.sync.fresh)
        notes = sorted([*notes, *out["notes"]], key=lambda x: -x["notes"][-1]["at"])
        return Json({**out, "admin": admin, "notes": notes})

    def _appoint(self, req: Request, person: str, on: bool) -> Response:
        """Hace administrador a alguien, o deja de serlo. Uno mismo no puede dejarlo: se quedaría sin poder volver."""
        mine = self.family.person(self._owner(req))
        if not on and mine and mine["id"] == person and not is_local(req):
            alone = tr(
                "No puedes dejar de ser administrador tú mismo. Que lo haga otro, o desde el ordenador del servidor.",
                "You cannot stop being an administrator yourself. Another one can do it, or from the computer of the server.",
            )
            return fail(409, alone)
        self.store.set_admin(person, on)
        self.use()
        return Json({"ok": True})

    # Entre los dispositivos de uno

    def _named(self, devices: list[str]) -> list[dict]:
        names = {d.id: d.name for d in self.store.read().devices}
        return [{"device": d, "name": names[d]} for d in devices if d in names]

    def _synced(self, me: str) -> dict:
        """Si este dispositivo comparte con otros lo que lee, y quién espera a que lo acepte."""
        state = self.sync.state(me)
        if state != "on":
            return {"state": state}
        return {"state": state, "rev": self.sync.rev(me), "asks": self._named(self.sync.peers(me)["asks"])}

    async def syncing(self, req: Request) -> Response:
        """Activarlo en este dispositivo, quitarlo, o aceptar a otro."""
        me, use = self._owner(req), self.use()
        if self.sync.broken:
            return self._unread()
        who = self.family.person(me) if use == "family" else None
        if req.method == "POST":
            b = await self.body(req)
            if b.get("on") is True:
                if use == "family" and not who:
                    return fail(409, tr("Primero di quién eres.", "Say who you are first."))
                join = b.get("join") if isinstance(b.get("join"), str) else None
                if not self.sync.on(me, who and who["id"], join, bool(who and who["sure"])):
                    return fail(404, tr("No existe.", "Not found."))
            elif b.get("on") is False:
                self.sync.off(me)
            elif not isinstance(b.get("yes"), bool) or not self.sync.confirm(me, str(b.get("device")), b["yes"]):
                return fail(404, tr("No existe.", "Not found."))
        found = self.sync.peers(me)
        return Json(
            {
                **self._synced(me),
                "devices": [{**d, "me": d["device"] == me} for d in self._named(found["devices"])],
                # A cuáles puede pedir unirse. En una familia no hace falta elegir: son los de uno.
                "groups": [] if use == "family" else [{"id": g, "devices": self._named(d)} for g, d in found["others"].items()],
            }
        )

    @staticmethod
    def _unread() -> Response:
        return fail(
            503,
            tr("El servidor no puede leer o guardar lo que se sincroniza.", "The server cannot read or save what is synced."),
        )

    async def sync_books(self, req: Request) -> Response:
        me = self._owner(req)
        off = fail(409, tr("La sincronización no está activada.", "Syncing is not on."))
        before = self.sync.peers(me)["group"]
        if self.sync.broken:
            return self._unread()
        if not before:
            return off
        b = await self.body(req, MAX_NOTES)
        if not isinstance(b.get("books"), dict):
            # Lo que no cabe llega vacío: no se puede dar por guardado.
            return fail(413, tr("Es demasiado para una sola vez.", "That is too much at once."))
        # Mientras llegaba, este dispositivo puede haber pasado a otra persona.
        self.use()
        group = self.sync.peers(me)["group"]
        # Lo que se escribió para un grupo no entra en otro. La app empieza de cero, sin decir ninguno.
        if group != before or b.get("group") not in (None, "", group):
            return off
        since = b.get("since") if b.get("group") else 0
        try:
            out = await run_in_threadpool(self.sync.swap, me, group, b["books"], b.get("want"), since)
        except OSError:
            return self._unread()
        if not out:
            return off
        # Lo que ha dejado de enseñar se retira ya, aunque lo hubiera traído otro dispositivo que ahora está apagado.
        reach = self.sync.reach(group)
        for name, ids in out.pop("shut").items():
            await run_in_threadpool(self.shelf.hush, name, reach, ids)
            await run_in_threadpool(self.family.hush, reach, ids)
        if out.pop("full"):
            return fail(507, tr("No queda sitio en el servidor.", "There is no room left on the server."))
        names = {d.id: d.name for d in self.store.read().devices}
        for x in out["books"].values():
            if "stop" in x:
                x["stop"] = {**x["stop"], "by": names.get(x["stop"]["by"], "")}
        return Json({**out, "group": group})

    # La biblioteca compartida

    def _room(self, req: Request, cfg: Config) -> dict:
        mine = self.shelf.privates() if self.owns(req) else None
        used, limit = self.shelf.used(), int(cfg.books_gb * 1e9)
        return {
            "books": sum(self._seen(req, name) for name in self.shelf.names()),
            # Se pueden subir solo para uno mismo.
            "private": True,
            **({"hidden": {"books": len(mine), "used": sum(b["size"] for b in mine)}} if mine is not None else {}),
            "view": cfg.view,
            "rev": self.shelf.rev,
            "notes": True,
            # Si este dispositivo puede subir, y cuántos le quedan hoy cuando hay un límite.
            "upload": {"may": self._sends(req), "day": cfg.uploads_day, "left": self._left(req)},
            "used": used,
            "limit": limit,
            "free": free(self.store.root),
        }

    def _sends(self, req: Request) -> bool:
        """Puede subir libros. El administrador, siempre."""
        cfg = self.store.read()
        if cfg.uploads != "some" or self.owns(req):
            return True
        me, chosen = self._owner(req), cfg.uploaders or []
        if self.use() != "family":
            return me in chosen
        who = self.family.person(me)
        # Decir que se es alguien no basta para tener su permiso.
        return bool(who) and who["sure"] and who["id"] in chosen

    def _left(self, req: Request) -> int | None:
        """Los libros nuevos que aún puede subir hoy. None: los que quiera."""
        day = self.store.read().uploads_day
        if day is None or self.owns(req):
            return None
        me = self._owner(req)
        who = self.family.person(me) if self.use() == "family" else None
        return max(0, day - self.shelf.today(me, who and who["id"]))

    @staticmethod
    def _no_uploads() -> Response:
        return fail(
            409,
            tr(
                "El administrador del servidor elige quién sube libros.",
                "The administrator of the server chooses who uploads books.",
            ),
        )

    async def uploads(self, req: Request) -> Response:
        """Quién puede subir libros y cuántos al día. Solo para el administrador."""
        family, cfg = self.use() == "family", self.store.read()
        if family:
            names = {p["id"]: {"name": p["name"], "color": p["color"]} for p in self.family.all()}
        else:
            names = {d.id: {"name": d.name} for d in cfg.devices}
        if req.method == "POST":
            b = await self.body(req)
            bad = fail(400, tr("No existe.", "Not found."))
            new: dict = {}
            if "who" in b:
                if b["who"] not in ("all", "some"):
                    return bad
                new["uploads"] = b["who"]
                if b["who"] == "some" and cfg.uploaders is None:
                    new["uploaders"] = list(names)  # se empieza con todos, y se quita a quien se quiera
            if "day" in b:
                day = b["day"]
                if day is not None and (not isinstance(day, int) or isinstance(day, bool) or not 1 <= day <= 10_000):
                    return bad
                new["uploads_day"] = day
            if "id" in b:
                if not isinstance(b["id"], str) or b["id"] not in names or not isinstance(b.get("may"), bool):
                    return bad
                rest = [x for x in new.get("uploaders", cfg.uploaders or []) if x != b["id"]]
                new["uploaders"] = [*rest, b["id"]] if b["may"] else rest
            if not new:
                return bad
            cfg = self.store.update(**new)
        run, chosen = (cfg.admins if family else cfg.owners) or [], cfg.uploaders or []
        people = [
            {
                "id": i,
                **who,
                "admin": i in run,
                "may": i in run or cfg.uploads != "some" or i in chosen,
                "today": self.shelf.today("", i) if family else self.shelf.today(i),
            }
            for i, who in names.items()
        ]
        return Json({"who": cfg.uploads, "day": cfg.uploads_day, "people": people})

    def _uploaded(self, req: Request, name: str) -> bool:
        """Lo subió este dispositivo o, en una familia, otro de la misma persona."""
        me, book = self._owner(req), self.shelf.whose(name)
        if not book or not book[0]:
            return False
        if self.use() != "family":
            return book[0] == me
        # Quién era al subirlo. Si entonces no era una familia, quien usa ahora aquel dispositivo.
        who, then = self.family.person(me), book[1] or (self.family.person(book[0]) or {}).get("id")
        # Decir que se es alguien no basta para lo suyo: hace falta que lo confirme.
        return bool(who) and who["id"] == then and (who["sure"] or book[0] == me)

    def _seen(self, req: Request, name: str) -> bool:
        """Un libro privado no existe para los demás, tampoco para el administrador."""
        return not self.shelf.private(name) or self._uploaded(req, name)

    async def books(self, req: Request) -> Response:
        if req.method == "GET":
            all_ = await run_in_threadpool(self.shelf.all)
            books = [{**b, "mine": self._uploaded(req, b["id"])} for b in all_ if self._seen(req, b["id"])]
            return Json({"books": books, "rev": self.shelf.rev})
        if not self._sends(req):
            return self._no_uploads()
        b = await self.body(req, MAX_BOOK)
        dev = req.scope["aedo.device"]
        who = self.family.person(dev.id) if self.use() == "family" else None
        try:
            mine, day = partial(self._uploaded, req), None if self.owns(req) else self.store.read().uploads_day
            person, private = who and who["id"], b.get("private") is True
            done = await run_in_threadpool(self.shelf.add, b, dev.name, dev.id, person, private, mine, day)
            return Json({**done, "left": self._left(req)})
        except Full as e:
            return fail(507, said(e))
        except BadBook:
            return fail(400, tr("Este libro no se puede guardar en el servidor.", "This book cannot be kept on the server."))

    async def limit(self, req: Request) -> Response:
        gb = (await self.body(req)).get("gb")
        if not number(gb) or not 1 <= gb <= 1_000_000:
            return fail(400, tr("El límite va en GB, desde 1.", "The limit is in GB, from 1."))
        return Json({"library": self._room(req, self.store.update(books_gb=gb))})

    async def view(self, req: Request) -> Response:
        """Cómo ven todos la biblioteca del servidor."""
        b = await self.body(req)
        if any(not isinstance(b.get(k), str) or b[k] not in good for k, good in VIEWS.items()):
            return fail(400, tr("No existe.", "Not found."))
        cfg = self.store.update(view={k: b[k] for k in VIEWS})
        return Json({"library": self._room(req, cfg)})

    async def privates(self, _: Request) -> Response:
        def named(b: dict) -> dict:
            person, device = b.pop("person"), b.pop("device")
            who = self.family.people.get(person or "") or self.family.person(device) or {}
            return {**b, "by": who.get("name") or b["by"]}

        return Json({"books": [named(b) for b in self.shelf.privates()]})

    def _not_yours(self) -> Response:
        return fail(
            409,
            tr(
                "Solo puede quitarlo quien lo subió o el administrador del servidor.",
                "Only whoever uploaded it or the administrator of the server can remove it.",
            ),
        )

    async def book(self, req: Request) -> Response:
        name = req.path_params["book"]
        if req.method == "POST":  # para todos, o solo para mí
            private = (await self.body(req)).get("private")
            if not isinstance(private, bool) or not self._seen(req, name):
                return fail(404, tr("No existe.", "Not found."))
            if not self._uploaded(req, name):
                return self._not_yours()
            new = await run_in_threadpool(self.shelf.turn, name, private, partial(self._uploaded, req))
            return Json({"id": new}) if new else fail(404, tr("No existe.", "Not found."))
        if not self._seen(req, name) and not self.owns(req):
            return fail(404, tr("No existe.", "Not found."))
        if self.shelf.whose(name) and not self._uploaded(req, name) and not self.owns(req):
            return self._not_yours()
        ok = await run_in_threadpool(self.shelf.drop, name)
        return Json({"ok": True}) if ok else fail(404, tr("No existe.", "Not found."))

    async def book_notes(self, req: Request) -> Response:
        """Cada uno trae las que quiere que se lean, todas de una vez, y se lleva las de los demás."""
        me = self._owner(req)
        mine = await self.body(req, MAX_NOTES) if req.method == "POST" else None
        if mine is not None and not isinstance(mine.get("notes"), list):
            return fail(400, tr("Las notas no han llegado bien.", "The notes did not arrive properly."))
        linked = {d.id for d in self.store.read().devices}
        family = self.use() == "family"
        if mine is not None and self.sync.broken:
            return self._unread()
        if mine is not None:
            mine["notes"] = self.sync.fresh(me, mine["notes"])

        def sign(device: str) -> dict:
            p = self.family.person(device)
            return {"by": p["name"], "who": p["id"]} if p else {}

        if not self._seen(req, req.path_params["book"]):
            return fail(404, tr("Este libro ya no está en el servidor.", "This book is no longer on the server."))
        book, signs = req.path_params["book"], sign if family else None
        found = await run_in_threadpool(self.shelf.notes, book, me, linked, mine, signs, self.sync.kin, self.sync.fresh)
        if found is None:
            return fail(404, tr("Este libro ya no está en el servidor.", "This book is no longer on the server."))
        if family and not self.family.person(me):
            found = []  # quien no ha dicho quién es no lee lo de los demás
        return Json({"notes": found})

    async def book_feet(self, req: Request) -> Response:
        """Quien lo subió le añade sus notas a pie. Nunca crea un libro: puede que ya no esté, o que ahora sea privado."""
        name = req.path_params["book"]
        gone = fail(404, tr("Este libro ya no está en el servidor.", "This book is no longer on the server."))
        if not self.shelf.whose(name) or not self._seen(req, name):
            return gone
        if not self._uploaded(req, name):
            return self._not_yours()
        raw = (await self.body(req, MAX_BOOK)).get("chapters")
        try:
            ok = await run_in_threadpool(self.shelf.annotate, name, raw, partial(self._uploaded, req))
        except Full as e:
            return fail(507, said(e))
        except BadBook:
            ok = False
        return Json({"ok": True}) if ok else fail(409, tr("El texto no es el mismo.", "The text is not the same."))

    async def book_part(self, req: Request) -> Response:
        name, part = req.path_params["book"], req.path_params["part"]
        gone = fail(404, tr("Este libro ya no está en el servidor.", "This book is no longer on the server."))
        if not NAME.fullmatch(name) or not self._seen(req, name):
            return gone
        if req.method != "POST":
            found = self.shelf.file(name, part)
            if not found:
                return gone
            path, mime = found
            # El nombre es la huella del texto, así que el texto no cambia nunca, aunque se le añadan notas a pie. La portada puede llegar más tarde.
            headers = {"Cache-Control": "private, max-age=604800", "X-Content-Type-Options": "nosniff"}
            if part == "text":
                headers["Content-Encoding"] = "gzip"
            return FileResponse(path, media_type=mime, headers=headers)
        mime = req.headers.get("content-type", "").partition(";")[0].strip().lower()
        if part not in LIMITS or (part == "cover" and mime not in PICTURES):
            return fail(400, tr("Este libro no se puede guardar en el servidor.", "This book cannot be kept on the server."))
        try:
            size = int(req.headers.get("content-length") or 0)
        except ValueError:
            size = 0
        big = fail(413, tr("El archivo es demasiado grande.", "The file is too large."))
        if size > LIMITS[part]:
            return big
        lost = fail(400, tr("El archivo no ha llegado bien.", "The file did not arrive properly."))
        if size <= 0:
            return lost
        if self.shelf.has(name, part) and not self._uploaded(req, name) and not self.owns(req):
            return self._not_yours()  # cambiar su portada o su original sería otra forma de quitarlo
        if not self._sends(req) and not self._uploaded(req, name):
            return self._no_uploads()
        try:
            tmp = await run_in_threadpool(self.shelf.begin, name, part, size)
        except Full as e:
            return fail(507, said(e))
        if not tmp:
            return gone
        got = 0
        try:
            with tmp.open("wb") as f:
                async for chunk in req.stream():
                    got += len(chunk)
                    if got > LIMITS[part]:
                        return big
                    # Un PDF de cientos de megas no puede dejar esperando a quien está escuchando.
                    await run_in_threadpool(f.write, chunk)
            if not got or (part == "original" and not await run_in_threadpool(self._is_pdf, tmp)):
                return lost
            return Json({"ok": True}) if await run_in_threadpool(self.shelf.finish, name, part, tmp, mime) else gone
        except FileNotFoundError:
            return gone  # alguien lo ha quitado mientras llegaba
        finally:
            await run_in_threadpool(self.shelf.end, tmp)

    @staticmethod
    def _is_pdf(path: Path) -> bool:
        with path.open("rb") as f:
            return b"%PDF-" in f.read(1024)

    async def speech(self, req: Request) -> Response:
        b = await self.body(req)
        openai = req.url.path.startswith("/v1/")
        text = clean(str(b.get("input" if openai else "text") or ""))
        fmt = str(b.get("response_format" if openai else "format") or "mp3").lower()
        fmt = "opus" if fmt == "ogg" else fmt
        if not text:
            return fail(400, tr("Falta el texto.", "The text is missing."))
        if len(text) > MAX_CHARS:
            return fail(
                413, tr(f"El texto no puede pasar de {MAX_CHARS} caracteres.", f"The text cannot exceed {MAX_CHARS} characters.")
            )
        pause = self._pause(b.get("pause"))
        if fmt not in MIME:
            return fail(400, tr("Formato de audio no admitido.", "Unsupported audio format."))
        chosen = self._choose(
            req,
            str(b.get("model" if openai else "engine") or ""),
            str(b.get("voice") or ""),
            str(b.get("lang") or b.get("language") or "")[:12],
        )
        if not chosen:
            return self._no_engine()
        engine, voice, lang = chosen
        try:
            priority = max(0, min(100, int(b.get("priority") or 0)))
        except (TypeError, ValueError, OverflowError):
            priority = 0

        if priority < SPARE:
            self.ears[self._owner(req)] = time.monotonic()
        elif priority < BEHIND and await run_in_threadpool(self.mind.crowded, registry.BY_ID[engine]):
            # Abrir un libro no le quita el sitio a un trabajo: la voz se cargará al empezar a escuchar.
            return fail(409, tr("La tarjeta gráfica está ocupada.", "The graphics card is busy."))
        jobs = ask(self.manager, text, engine, voice, lang, priority)
        try:
            for j in jobs:
                await self._wait(req, j)
        except asyncio.CancelledError:
            for j in jobs:
                self.manager.abandon(j)
            raise
        except ConnectionAbortedError:
            for j in jobs:
                self.manager.abandon(j)
            return Response(status_code=499)
        if bad := next((j.error for j in jobs if j.error), None):
            return fail(500, bad)
        x, sr = finish(jobs, pause)
        data = await run_in_threadpool(encode, x, sr, fmt)
        seconds = len(x) / sr
        return Response(data, media_type=MIME[fmt], headers={"X-Aedo-Duration": f"{seconds:.3f}", "Cache-Control": "no-store"})

    @staticmethod
    async def _wait(req: Request, job: Job) -> None:
        loop = asyncio.get_running_loop()
        step = 0.01
        until = loop.time() + 600
        while not job.done.is_set():
            await asyncio.sleep(step)
            step = min(0.05, step * 1.3)
            if step >= 0.05 and await req.is_disconnected():
                raise ConnectionAbortedError
            if loop.time() > until:
                job.error = "timeout"
                return

    async def models(self, _: Request) -> Response:
        return Json(
            {"object": "list", "data": [{"id": e, "object": "model", "created": 0, "owned_by": "aedo"} for e in self._engines()]}
        )


class App(StaticFiles):
    """La aplicación. Los archivos con huella en el nombre no cambian nunca; el resto se comprueba siempre."""

    async def get_response(self, path: str, scope) -> Response:
        r = await super().get_response(path, scope)
        r.headers["Cache-Control"] = "public, max-age=31536000, immutable" if path.startswith("assets/") else "no-cache"
        r.headers["X-Content-Type-Options"] = "nosniff"
        r.headers["Referrer-Policy"] = "no-referrer"
        r.headers["X-Frame-Options"] = "DENY"
        # Lo que puede ejecutar la página lo dice ella misma (vite.config.ts); que nadie la meta en otra solo vale aquí.
        r.headers["Content-Security-Policy"] = "frame-ancestors 'none'"
        return r


async def no_app(_: Request) -> Response:
    return PlainTextResponse(f"Aedo {__version__}. {tr('La aplicación está en', 'The application is at')} {SITE}")


def create(store: Store, manager: Manager, *, web: Path = WEB, tunnel: bool = False, news: bool = False) -> Starlette:
    api = Api(store, manager)
    g, shared, family = api.guard, api.shelf_only, api.family_only

    @contextlib.asynccontextmanager
    async def life(app: Starlette):
        app.state.tunnel = Tunnel(store, store.read().port) if tunnel else None
        api.news = News() if news else None
        yield
        if api.news:
            api.news.close()
        if app.state.tunnel:
            app.state.tunnel.close()
        await run_in_threadpool(api.batches.close)
        await run_in_threadpool(api.reader.close)
        await run_in_threadpool(api.chores.close)
        await run_in_threadpool(manager.shutdown)

    routes = [
        Route("/api/health", api.health),
        Route("/api/pair", api.pair, methods=["POST"]),
        Route("/api/pair/local", api.pair_local, methods=["POST"]),
        Route("/api/pair/new", api.only(api.manages, api.new_code), methods=["POST"]),
        Route("/api/info", g(api.info)),
        Route("/api/changes", g(api.changes)),
        Route("/api/voices", g(api.voices)),
        Route("/api/engines/{engine}/{action}", g(api.engine), methods=["POST"]),
        Route("/api/devices", g(api.devices)),
        Route("/api/devices/{device}", g(api.devices), methods=["POST", "DELETE"]),
        Route("/api/ocr", g(api.ocr), methods=["POST"]),
        Route("/api/extract", g(api.extract), methods=["POST"]),
        Route("/api/speech", g(api.speech), methods=["POST"]),
        Route("/api/card", g(api.card), methods=["GET", "POST"]),
        Route("/api/plan/{kind}", g(api.plan)),
        Route("/api/batch/{name}", g(api.order), methods=["POST"]),
        Route("/api/batch/{name}", g(api.collect), methods=["DELETE"]),
        Route("/api/batch/{name}/{start:int}", g(api.collect)),
        Route("/api/text/{name}", g(api.text_order), methods=["POST"]),
        Route("/api/text/{name}", g(api.text_job), methods=["DELETE"]),
        Route("/api/text/{name}/at", g(api.text_job), methods=["POST"]),
        Route("/api/text/{name}/{start:int}", g(api.text_collect)),
        Route("/api/sync", shared(api.syncing), methods=["GET", "POST"]),
        Route("/api/sync/books", shared(api.sync_books), methods=["POST"]),
        Route("/api/library", shared(api.books), methods=["GET", "POST"]),
        Route("/api/library/{book}", shared(api.book), methods=["POST", "DELETE"]),
        Route("/api/library/{book}/notes", shared(api.book_notes), methods=["GET", "POST"]),
        Route("/api/library/{book}/feet", shared(api.book_feet), methods=["POST"]),
        Route("/api/library/{book}/{part}", shared(api.book_part), methods=["GET", "POST"]),
        Route("/api/view", api.only(api.owns, api.view), methods=["POST"]),
        Route("/api/private", api.only(api.owns, api.privates)),
        Route("/api/limit", api.only(api.owns, api.limit), methods=["POST"]),
        Route("/api/uploads", api.only(api.owns, api.uploads), methods=["GET", "POST"]),
        Route("/api/use", api.only(api.owns, api.set_use), methods=["POST"]),
        Route("/api/family", family(api.people), methods=["GET", "POST"]),
        Route("/api/family/sure", family(api.confirm), methods=["POST"]),
        Route("/api/family/me", family(api.choose), methods=["POST"]),
        Route("/api/family/show", family(api.show), methods=["POST"]),
        Route("/api/family/{person}", family(api.person), methods=["GET", "POST", "DELETE"]),
        # Compatible con OpenAI, para usar el servidor desde otros programas.
        Route("/v1/audio/speech", g(api.speech), methods=["POST"]),
        Route("/v1/audio/voices", g(api.voices)),
        Route("/v1/models", g(api.models)),
    ]
    routes.append(Mount("/", App(directory=web, html=True)) if (web / "index.html").exists() else Route("/", no_app))
    cors = Middleware(
        CORSMiddleware,
        allow_origins=["*"],  # no hay cookies: sin la clave de un dispositivo enlazado no se puede hacer nada
        allow_methods=["GET", "POST", "DELETE"],
        allow_headers=["Authorization", "Content-Type"],
        expose_headers=["X-Aedo-Duration", "X-Aedo-Proof"],
        max_age=86400,
    )
    return Starlette(routes=routes, middleware=[cors, Middleware(Visitor), Middleware(Keys, store=store)], lifespan=life)


class Visitor:
    """Atiende a quien llama en su idioma y desde donde llama.

    Algunas versiones de Chrome preguntan antes de dejar que una web hable con la red local.
    """

    def __init__(self, app):
        self.app = app

    async def __call__(self, scope, receive, send):
        async def reply(message):
            if message["type"] == "http.response.start":
                message["headers"] = [*message.get("headers", []), (b"access-control-allow-private-network", b"true")]
            await send(message)

        if scope["type"] == "http" and (lang := dict(scope["headers"]).get(b"accept-language", b"").decode("latin-1")):
            speaks_spanish.set(is_spanish(lang))
        await self.app(scope, receive, reply if scope["type"] == "http" else send)
