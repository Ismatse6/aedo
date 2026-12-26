"""Descarga páginas para leerlas, sin dejar que se use para curiosear en la red de casa."""

from __future__ import annotations

import base64
import ipaddress
import re
import socket
import time
from urllib.parse import unquote, urljoin, urlsplit

import httpx

from .text import tr

MAX_HTML = 12_000_000
PATIENCE = 90  # segundos para descargarla entera
NAT64 = ipaddress.ip_network("64:ff9b::/96")
MAX_FILE = 80_000_000
FILES = {
    "application/pdf": ".pdf",
    "application/epub+zip": ".epub",
    "application/vnd.openxmlformats-officedocument.wordprocessingml.document": ".docx",
    "application/vnd.oasis.opendocument.text": ".odt",
    "application/vnd.openxmlformats-officedocument.presentationml.presentation": ".pptx",
    "application/rtf": ".rtf",
    "text/rtf": ".rtf",
}
# Sin hacerse pasar por un navegador: Wikipedia, entre otras, rechaza a quien lo finge.
AGENT = "Mozilla/5.0 (compatible; ReadAloud/1.0)"


class FetchError(Exception):
    pass


def public_ip(host: str, port: int) -> str:
    """Resuelve el nombre una sola vez y exige que todas sus direcciones sean públicas."""
    try:
        found = {a[4][0] for a in socket.getaddrinfo(host, port, type=socket.SOCK_STREAM)}
    except (OSError, UnicodeError) as e:
        raise FetchError(tr("No existe esa dirección.", "That address does not exist.")) from e
    for ip in found:
        addr = ipaddress.ip_address(ip.split("%")[0])
        mapped = getattr(addr, "ipv4_mapped", None)
        if addr.version == 6 and addr in NAT64:  # una dirección IPv4, quizá de casa, escrita como IPv6
            mapped = ipaddress.ip_address(int(addr) & 0xFFFFFFFF)
        if not (mapped or addr).is_global or addr.is_multicast:
            raise FetchError(tr("Esa dirección pertenece a una red privada.", "That address belongs to a private network."))
    return sorted(found, key=lambda x: ":" in x)[0]


def fetch(url: str) -> dict:
    current = url
    for _ in range(6):
        try:
            u = urlsplit(current)
            port = u.port
        except ValueError as e:
            raise FetchError(tr("Esa dirección está mal escrita.", "That address is misspelled.")) from e
        if u.scheme not in ("http", "https") or not u.hostname or u.username:
            raise FetchError(tr("Solo se pueden abrir enlaces http y https.", "Only http and https links can be opened."))
        port = port or (443 if u.scheme == "https" else 80)
        ip = public_ip(u.hostname, port)
        # Se conecta a la dirección ya comprobada: así el nombre no puede cambiar entre medias.
        host = f"[{ip}]" if ":" in ip else ip
        target = u._replace(netloc=f"{host}:{port}", fragment="").geturl()
        headers = {
            "Host": u.netloc,
            "User-Agent": AGENT,
            "Accept": "text/html,application/xhtml+xml,application/pdf,application/epub+zip;q=0.9,*/*;q=0.5",
            "Accept-Language": "es,en;q=0.8",
        }
        try:
            with (
                httpx.Client(timeout=20, trust_env=False) as c,
                c.stream("GET", target, headers=headers, extensions={"sni_hostname": u.hostname}) as r,
            ):
                if r.is_redirect:
                    current = urljoin(current, r.headers.get("location", ""))
                    continue
                if r.status_code in (401, 402, 403, 429, 451):
                    raise FetchError(
                        tr(
                            "Esa web no deja que otras aplicaciones abran sus páginas. Copia el texto y pégalo en Aedo.",
                            "That site does not let other apps open its pages. Copy the text and paste it into Aedo.",
                        )
                    )
                if r.status_code >= 400:
                    raise FetchError(
                        tr(
                            f"La página ha respondido con un error {r.status_code}.",
                            f"The page answered with error {r.status_code}.",
                        )
                    )
                return read(r, current)
        except httpx.HTTPError as e:
            raise FetchError(tr("La página no responde.", "The page does not respond.")) from e
    raise FetchError(tr("El enlace redirige demasiadas veces.", "The link redirects too many times."))


def read(r: httpx.Response, url: str) -> dict:
    mime = r.headers.get("content-type", "").split(";")[0].strip().lower()
    name = unquote(urlsplit(url).path.rsplit("/", 1)[-1])
    if mime == "application/octet-stream":
        mime = next((m for m, e in FILES.items() if name.lower().endswith(e)), mime)
    is_file = mime in FILES
    limit = MAX_FILE if is_file else MAX_HTML
    data, until = bytearray(), time.monotonic() + PATIENCE
    for chunk in r.iter_bytes(1 << 16):
        data += chunk
        if time.monotonic() > until:
            raise FetchError(tr("La página tarda demasiado.", "The page takes too long."))
        if len(data) > limit:
            raise FetchError(tr("La página es demasiado grande.", "The page is too large."))
    if is_file:
        if not name.lower().endswith(FILES[mime]):
            name = (name or "documento") + FILES[mime]
        return {"url": url, "file": base64.b64encode(data).decode(), "name": name, "mime": mime}
    if mime and not mime.startswith("text/") and "xml" not in mime:
        raise FetchError(tr("Ese enlace no lleva a un texto.", "That link does not lead to a text."))
    return {"url": url, "html": decode(bytes(data), r.headers.get("content-type", ""))}


def decode(data: bytes, content_type: str) -> str:
    m = re.search(r"charset=[\"']?([\w-]+)", content_type) or re.search(rb"<meta[^>]+charset=[\"']?([\w-]+)", data[:4096], re.I)
    enc = m[1] if m else "utf-8"
    if isinstance(enc, bytes):
        enc = enc.decode("ascii", "ignore")
    try:
        return data.decode(enc, "replace")
    except LookupError:
        return data.decode("utf-8", "replace")
