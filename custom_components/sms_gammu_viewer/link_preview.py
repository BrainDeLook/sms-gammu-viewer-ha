"""Opt-in public web previews. Never pass HA cookies or credentials to a site."""
from __future__ import annotations

import asyncio
import base64
from functools import cache
from html.parser import HTMLParser
from ipaddress import ip_address
from pathlib import Path
import re
import ssl
from urllib.parse import urljoin

import aiohttp
from yarl import URL


class PublicResolver(aiohttp.ThreadedResolver):
    """Filter the exact addresses used by the connector, including on redirects."""

    async def resolve(self, host, port=0, family=0):
        records = await super().resolve(host, port, family)
        for record in records:
            ip = ip_address(record["host"])
            if not ip.is_global or ip.is_multicast or getattr(ip, "ipv4_mapped", None):
                raise OSError("Non-public address")
        return records


class Metadata(HTMLParser):
    def __init__(self):
        super().__init__()
        self.fields: dict[str, str] = {}
        self.title = []
        self.in_title = False

    def handle_starttag(self, tag, attrs):
        if tag == "title":
            self.in_title = True
        elif tag == "meta":
            values = dict(attrs)
            key = (values.get("property") or values.get("name") or "").lower()
            content = values.get("content")
            if content and key in {"og:title", "og:description", "description", "og:image",
                                  "twitter:title", "twitter:description", "twitter:image"}:
                self.fields.setdefault(key, content.strip())

    def handle_endtag(self, tag):
        if tag == "title":
            self.in_title = False

    def handle_data(self, data):
        if self.in_title:
            self.title.append(data)


def _metadata(data: bytes, charset: str | None) -> tuple[str, str, str]:
    parser = Metadata()
    encoding = "cp1251" if (charset or "").lower() in {"windows-1251", "cp1251"} else "utf-8"
    parser.feed(data.decode(encoding, errors="replace"))
    fields = parser.fields
    title = fields.get("og:title") or fields.get("twitter:title") or "".join(parser.title)
    description = fields.get("og:description") or fields.get("twitter:description") or fields.get("description", "")
    image = fields.get("og:image") or fields.get("twitter:image", "")
    return " ".join(title.split())[:160], " ".join(description.split())[:320], image


@cache
def _beeline_tls() -> ssl.SSLContext:
    # dl.beeline.ru sends the R3 intermediate instead of R46. Require a full
    # chain to a system root, using the missing intermediate from
    # https://secure.globalsign.com/cacert/gsgccr46dvtlsca2025.crt
    context = ssl.create_default_context()
    context.verify_flags &= ~ssl.VERIFY_X509_PARTIAL_CHAIN
    context.load_verify_locations(cafile=Path(__file__).with_name("globalsign-r46-dv-2025.pem"))
    return context


async def _download(session, address: str, *, image=False):
    limit = 512 * 1024 if image else 192 * 1024
    for _ in range(4):
        url = URL(address).with_fragment(None)
        # Numeric hosts bypass aiohttp's resolver. Require a DNS name on every hop.
        if (len(address) > 2048 or url.scheme not in {"https", "http"}
                or url.raw_user is not None or url.raw_password is not None
                or url.port != (443 if url.scheme == "https" else 80)
                or not re.fullmatch(r"(?:[a-z0-9-]{1,63}\.)+[a-z][a-z0-9-]{1,62}", url.raw_host or "")
                or url.raw_host.endswith((".local", ".internal", ".localhost", ".home.arpa"))):
            raise ValueError("Invalid public web URL")
        tls = True
        if url.scheme == "https" and url.raw_host == "dl.beeline.ru":
            tls = await asyncio.to_thread(_beeline_tls)
        async with session.get(url, allow_redirects=False, ssl=tls) as response:
            if response.status in (301, 302, 303, 307, 308) and response.headers.get("Location"):
                address = urljoin(str(url), response.headers["Location"])
                continue
            if response.status != 200 or response.headers.get("Content-Encoding", "identity") != "identity":
                raise ValueError("Unsupported response")
            mime = response.content_type
            if image:
                if mime not in {"image/jpeg", "image/png", "image/webp", "image/gif"}:
                    raise ValueError("Unsupported image")
            elif mime not in {"text/html", "application/xhtml+xml"}:
                raise ValueError("Not HTML")
            data = bytearray()
            async for chunk in response.content.iter_chunked(16384):
                data.extend(chunk)
                if len(data) > limit:
                    if image:
                        raise ValueError("Image too large")
                    break
                if not image and b"</head>" in data[-len(chunk)-7:].lower():
                    break
            return str(url), bytes(data[:limit]), mime, response.charset
    raise ValueError("Too many redirects")


async def fetch_preview(address: str) -> dict[str, str] | None:
    result = {}
    try:
        async with asyncio.timeout(8), aiohttp.ClientSession(
            connector=aiohttp.TCPConnector(resolver=PublicResolver()),
            cookie_jar=aiohttp.DummyCookieJar(), auto_decompress=False,
            headers={"Accept-Encoding": "identity"}, trust_env=False,
        ) as session:
            page, data, _, charset = await _download(session, address)
            title, description, image = await asyncio.to_thread(_metadata, data, charset)
            if title or description or image:
                result = {"title": title, "description": description, "host": URL(page).raw_host}
            if image:
                _, raw, mime, _ = await _download(session, urljoin(page, image), image=True)
                result["image"] = f"data:{mime};base64," + base64.b64encode(raw).decode("ascii")
    except (aiohttp.ClientError, OSError, ValueError, TimeoutError, AssertionError):
        # A broken thumbnail must not discard a valid title and description.
        pass
    return result or None
