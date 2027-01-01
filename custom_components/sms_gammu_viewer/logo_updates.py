"""Independent, content-addressed Trace Logos updates from the project repository."""
import asyncio
import hashlib
import json
from pathlib import Path
import re
import time

from aiohttp import web
from homeassistant.components.http import HomeAssistantView
from homeassistant.helpers.aiohttp_client import async_get_clientsession
from homeassistant.helpers.storage import Store
from homeassistant.helpers.dispatcher import async_dispatcher_send

from .const import DOMAIN

REPO = "BrainDeLook/sms-gammu-viewer-ha"
PREFIX = "custom_components/sms_gammu_viewer/frontend/brand_assets"
BUNDLE = Path(__file__).parent / "frontend/brand_assets"
SIGNAL = "sms_gammu_viewer_logos"


class LogoFile(HomeAssistantView):
    """Serve only public SVGs from the current catalog, never private avatars."""
    url = "/api/sms_gammu_logo/{digest}"
    name = "api:sms_gammu_viewer:logo"
    requires_auth = False

    def __init__(self, hass):
        self.hass = hass

    async def get(self, request, digest):
        coord = next(iter(self.hass.data.get(DOMAIN, {}).values()), None)
        path = coord.logos.files.get(digest) if coord else None
        if not path:
            raise web.HTTPNotFound()
        return web.FileResponse(path, headers={
            "Content-Type":"image/svg+xml", "Cache-Control":"public,max-age=31536000,immutable",
            "Content-Security-Policy":"default-src 'none'; style-src 'unsafe-inline'; sandbox",
            "X-Content-Type-Options":"nosniff",
        })


class LogoCatalog:
    def __init__(self, coord):
        self.coord = coord
        self.hass = coord.hass
        self.root = Path(self.hass.config.path(".storage","sms_gammu_catalog"))
        self.store = Store(self.hass, 1, "sms_gammu_viewer.logos")
        self.lock = asyncio.Lock()
        self.bundle_files = {}
        self.files = {}
        self.logos = []
        self.info = {"auto":False,"checked":0}

    def read(self, path, bundled=False):
        data = path.read_bytes()
        digest = hashlib.sha256(data).hexdigest()
        payload = json.loads(data)
        index = {x["file"]:x["sha256"] for x in payload["assets"]}
        if not index or not payload["logos"]:
            raise ValueError("Empty catalog")
        files = {}
        for file, sha in index.items():
            if not re.fullmatch(r"svg/[A-Za-z0-9._()-]+\.svg",file) or not re.fullmatch("[a-f0-9]{64}",sha):
                raise ValueError("Invalid asset path")
            files[sha] = BUNDLE / file if bundled else self.bundle_files.get(sha, self.root / (sha + ".svg"))
        for logo in payload["logos"]:
            logo["localUrl"] = "/api/sms_gammu_logo/" + index[logo["localFile"]]
        return digest, files, payload["logos"]

    async def load(self):
        self.info.update(await self.store.async_load() or {})
        self.bundled, self.bundle_files, self.logos = await self.hass.async_add_executor_job(
            self.read, BUNDLE / "catalog.json", True)
        self.files = self.bundle_files
        self.version = self.bundled
        installed = self.info.get("installed")
        if installed and installed != self.bundled:
            try:
                version, files, logos = await self.hass.async_add_executor_job(self.read,self.root / installed)
                if version != installed or not await self.hass.async_add_executor_job(
                    lambda: all(self.valid(path, sha) for sha, path in files.items() if sha not in self.bundle_files)
                ):
                    raise ValueError("Incomplete catalog")
                self.version, self.files, self.logos = version, files, logos
            except (OSError,ValueError,KeyError):
                self.info.pop("installed", None)
        self.index()

    def index(self):
        self.by_url = {x["svgUrl"]:x for x in self.logos}
        self.lookup = []
        for logo in self.logos:
            text = self.coord._brand_match_text(
                " ".join(str(logo.get(k) or "") for k in ("name", "name_en", "tags")))
            self.lookup.append((text, frozenset(text.split()), logo))

    def match(self, names, overrides):
        found = {self.by_url[k]["svgUrl"]:self.by_url[k] for k in overrides if k in self.by_url}
        for name in names:
            needle = self.coord._brand_match_text(name)
            if not needle:
                continue
            terms = {word for word in needle.split() if len(word) >= 2}
            for text, tokens, logo in self.lookup:
                if needle in text or not terms.isdisjoint(tokens):
                    found[logo["svgUrl"]] = logo
                    break
        return {"logos": list(found.values())}

    def status(self):
        return {**self.info,"version":self.version,"count":len(self.logos),"bundled":self.version==self.bundled}

    async def _get(self, url, limit):
        async with async_get_clientsession(self.hass).get(url,timeout=45,allow_redirects=False) as response:
            if response.status != 200:
                raise ValueError(f"GitHub HTTP {response.status}")
            data = bytearray()
            async for chunk in response.content.iter_chunked(65536):
                data.extend(chunk)
                if len(data)>limit:
                    raise ValueError("Catalog download too large")
            return bytes(data)

    async def manage(self, action):
        async with self.lock:
            run = self.hass.async_add_executor_job
            if action in ("enable","disable"):
                self.info["auto"] = action == "enable"
            elif action == "restore":
                version, files, logos = await run(self.read,BUNDLE/"catalog.json",True)
                self.info.update(auto=False,installed=None)
                self.version,self.files,self.logos = version,files,logos
            else:
                ref = json.loads(await self._get(f"https://api.github.com/repos/{REPO}/git/ref/heads/main",65536))["object"]["sha"]
                if not re.fullmatch("[a-f0-9]{40}",ref):
                    raise ValueError("Invalid commit")
                base = f"https://raw.githubusercontent.com/{REPO}/{ref}/{PREFIX}/"
                latest = self.info.get("latest")
                if not latest or self.info.get("ref") != ref or (action == "install" and latest != self.version):
                    data = await self._get(base+"catalog.json",16*1024*1024)
                    latest = hashlib.sha256(data).hexdigest()
                self.info.update(ref=ref, latest=latest, checked=int(time.time()))
                if action == "install" and latest != self.version:
                    await run(self.root.mkdir, 0o700, True, True)
                    path = self.root / latest
                    await run(path.write_bytes,data)
                    version, files, logos = await run(self.read,path)
                    payload = await run(json.loads,data)
                    for asset in payload["assets"]:
                        sha = asset["sha256"]
                        if sha in self.bundle_files:
                            continue
                        target = files[sha]
                        if await run(self.valid,target,sha):
                            continue
                        body = await self._get(base+asset["file"],16*1024*1024)
                        if hashlib.sha256(body).hexdigest()!=sha:
                            raise ValueError("Bad logo checksum")
                        await run(target.write_bytes,body)
                    self.info["installed"] = version
                    self.version,self.files,self.logos = version,files,logos
            if action in ("install","restore"):
                self.index()
                self.coord.push_event("logos_updated",{})
            await self.store.async_save(self.info)
            async_dispatcher_send(self.hass,SIGNAL)
            return self.status()

    @staticmethod
    def valid(path, sha):
        return path.exists() and hashlib.sha256(path.read_bytes()).hexdigest()==sha
