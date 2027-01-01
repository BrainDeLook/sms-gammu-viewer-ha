"""Per-installation operations. No retention or backup schedule is enabled implicitly."""
import asyncio
from contextlib import closing
import sqlite3
from datetime import datetime, timezone
import logging
from pathlib import Path
import time

import aiohttp
import voluptuous as vol
from homeassistant.exceptions import HomeAssistantError
from homeassistant.helpers.storage import Store
from homeassistant.helpers.dispatcher import async_dispatcher_send
from homeassistant.util import dt as dt_util

from .const import DOMAIN, CONF_LANGUAGE, DEFAULT_LANGUAGE

_LOGGER = logging.getLogger(__name__)
SIGNAL = DOMAIN + "_connectivity"
DEFAULTS = dict(alerts=False, delay=90, incoming=False, retention=0,
                keep_pinned=True, keep_starred=True, keep_unread=True,
                backup_days=0, hour=3, copies=7)
OPTIONS = vol.Schema({
    **{vol.Required(k): bool for k in ("alerts", "incoming", "keep_pinned", "keep_starred", "keep_unread")},
    vol.Required("delay"): vol.All(int, vol.Range(min=30, max=3600)),
    vol.Required("retention"): vol.All(int, vol.Range(min=0, max=3650)),
    vol.Required("backup_days"): vol.In([0, 1, 7, 30]),
    vol.Required("hour"): vol.All(int, vol.Range(min=0, max=23)),
    vol.Required("copies"): vol.All(int, vol.Range(min=1, max=30)),
})


CALL_EVENTS = vol.Schema({vol.Required("events"): [{
    vol.Required("id"): str, vol.Required("call"): str,
    vol.Required("number"): vol.Match(r"^(?:\+?[0-9]{1,20})?$"),
    vol.Required("reason"): vol.In(["ringing", "incoming", "missed"]),
}]})


class Operations:
    def __init__(self, coord):
        self.coord = coord
        self.hass = coord.hass
        self.store = Store(self.hass, 1, DOMAIN + ".operations", private=True)
        self.directory = Path(self.hass.config.path(".storage", DOMAIN + "_backups"))
        self.lock = asyncio.Lock()
        self.status = {"gateway": None, "modem": None, "network": None}
        self.since = None
        self.alarm = False
        self.last_disconnect = None
        self.call_status = "disabled"
        self.polling = False

    async def load(self):
        self.state = await self.store.async_load() or {}
        self.options = {**DEFAULTS, **self.state.get("options", {})}
        self.last_disconnect = self.state.get("last_disconnect")

    async def configure(self, data):
        async with self.lock:
            self.options = OPTIONS(data)
            self.state["options"] = self.options
            await self.store.async_save(self.state)
            if self.options["incoming"]:
                self.call_status = "starting"

    async def notify(self, title, text, tag):
        for target in self.coord._notify_targets:
            domain, _, service = target.partition(".")
            if service:
                try:
                    await self.hass.services.async_call(domain, service, {
                        "title": title, "message": text,
                        "data": {"tag": DOMAIN + "_" + tag, "url": "/sms-viewer"},
                    }, blocking=False)
                except (HomeAssistantError, vol.Invalid):
                    _LOGGER.warning("SMS status notification target unavailable")

    def label(self, ru, en):
        return ru if self.coord.entry.data.get(CONF_LANGUAGE, DEFAULT_LANGUAGE) == "ru" else en

    async def observe(self, signal, network):
        """A readable queue alone does not establish modem availability."""
        modem = bool(signal or network)
        gateway = modem
        if not modem:
            try:
                await self.coord.client._request("GET", "/health", timeout=5)
                gateway = True
            except aiohttp.ClientResponseError:
                gateway = True
            except (aiohttp.ClientError, TimeoutError, ValueError):
                gateway = False
        state = network.get("State") if isinstance(network, dict) else None
        registered = state in ("HomeNetwork", "RoamingNetwork", "Roaming", 1, 5) if state is not None else None
        self.status = dict(gateway=gateway, modem=modem, network=registered)
        now = time.monotonic()
        reason = None
        if not gateway:
            reason = self.label("Шлюз недоступен", "Gateway unreachable")
        elif not modem:
            reason = self.label("Модем не отвечает", "Modem unavailable")
        elif registered is False:
            reason = self.label("Нет регистрации в сети", "Not registered on network")
        if reason:
            if self.since is None:
                self.since = now
            if now - self.since >= self.options["delay"] and not self.alarm:
                self.last_disconnect = int(time.time() - (now - self.since))
                self.state["last_disconnect"] = self.last_disconnect
                self.alarm = True
                await self.store.async_save(self.state)
                if self.options["alerts"]:
                    await self.notify("SMS", reason, "connectivity")
        elif registered is True or (modem and self.since is None):
            if self.alarm and self.options["alerts"]:
                elapsed = round(now - self.since)
                await self.notify("SMS", self.label(f"Связь восстановлена через {elapsed} с",
                                  f"Connection restored after {elapsed} s"), "connectivity")
            self.since = None
            self.alarm = False
        async_dispatcher_send(self.hass, SIGNAL)

    async def poll_calls(self, now):
        """Read a short journal from the authenticated gateway, one request at a time."""
        enabled = self.options["incoming"]
        if self.polling or (not enabled and self.call_status == "disabled"):
            return
        self.polling = True
        try:
            result = await self.coord.client._request("POST", "/v1/calls", timeout=8,
                json={"enabled": enabled, "after": self.state.get("cursor")})
            self.call_status = "listening" if enabled else "disabled"
            if not enabled or not self.options["incoming"]:
                return
            events = CALL_EVENTS(result)["events"]
            if not events:
                return
            run = self.hass.async_add_executor_job
            for event in events:
                number, reason = event["number"], event["reason"]
                key = event["call"]
                previous = self.state.get("ring")
                if previous and previous["call"] == key:
                    await run(self.coord.store.finish_call, previous["id"], number, reason)
                else:
                    row = await run(self.coord.store.add_call, number, reason)
                    if row is None:
                        return
                    self.state["ring"] = {"id":row,"call":key}
                if reason != "ringing":
                    self.state.pop("ring",None)
                self.state["cursor"] = event["id"]
                await self.store.async_save(self.state)
                self.coord.push_event("incoming_call", event)
                self.hass.bus.async_fire(DOMAIN + "_incoming_call", event)
                if reason != "incoming":
                    contact = await run(self.coord.store.get_contact, number) if number else None
                    name = contact["name"] if contact else number or self.label("Скрытый номер","Private number")
                    title = self.label("Входящий звонок","Incoming call") if reason=="ringing" else self.label("Пропущенный звонок","Missed call")
                    await self.notify(title, name, key)
        except aiohttp.ClientResponseError as exc:
            self.call_status = "unsupported" if exc.status in (404,405,503) else "error"
        except (aiohttp.ClientError, TimeoutError, ValueError, vol.Invalid):
            self.call_status = "error"
        finally:
            if not enabled:
                self.call_status = "disabled"
            self.polling = False

    def backups(self):
        return sorted((p.name for p in self.directory.glob("sms-*.db") if p.is_file()), reverse=True)

    def backup(self):
        self.directory.mkdir(mode=0o700, parents=True, exist_ok=True)
        name = datetime.now(timezone.utc).strftime("sms-%Y%m%d-%H%M%S-%f.db")
        tmp = self.directory / (name + ".part")
        try:
            self.coord.store.snapshot(tmp)
            with closing(sqlite3.connect(tmp)) as copy:
                if copy.execute("PRAGMA quick_check").fetchone()[0] != "ok":
                    raise sqlite3.DatabaseError("Snapshot verification failed")
            tmp.replace(self.directory / name)
        finally:
            tmp.unlink(missing_ok=True)
        for old in self.backups()[self.options["copies"]:]:
            (self.directory / old).unlink()

    async def tick(self, now):
        local = dt_util.as_local(now)
        if self.lock.locked() or local.hour < self.options["hour"]:
            return
        day = local.date().toordinal()
        async with self.lock:
            run = self.hass.async_add_executor_job
            interval = self.options["backup_days"]
            due = interval and day - self.state.get("backup_day", 0) >= interval
            daily = day != self.state.get("maintenance_day")
            if not daily and not due:
                return
            store = self.coord.store
            cutoff = await run(store.expiry_limit, self.options) if daily else None
            if due or cutoff:
                await run(self.backup)
                self.state["backup_day"] = day
            if daily:
                deleted = await run(store.maintain, self.options, cutoff)
                if deleted:
                    self.coord.push_event("database_restored", {})
                self.state["maintenance_day"] = day
                self.state["removed"] = deleted
            await self.store.async_save(self.state)
