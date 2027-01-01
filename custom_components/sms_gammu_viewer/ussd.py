"""USSD access and opt-in SIM balance monitoring."""
import asyncio
import re
import secrets
import time

import aiohttp
import voluptuous as vol
from homeassistant.exceptions import HomeAssistantError
from homeassistant.util import dt as dt_util
from homeassistant.helpers.storage import Store
from homeassistant.helpers.dispatcher import async_dispatcher_send

SIGNAL = "sms_gammu_viewer_balance"
CODE = vol.All(str, vol.Match(r"^[*#][0-9*#]{1,60}#\Z"))
OPTIONS = vol.Schema({
    vol.Required("code"): CODE,
    vol.Required("auto"): bool,
    vol.Required("hours"): vol.All(int, vol.Range(min=1, max=168)),
    vol.Required("currency"): vol.All(str, vol.Match(r"^[A-Z]{3}\Z")),
    vol.Required("threshold"): vol.All(vol.Coerce(float), vol.Range(min=-1000000,max=1000000)),
    vol.Required("prefix"): vol.All(str, vol.Length(max=60)),
    vol.Required("favorites"): vol.All([{vol.Required("name"): vol.All(str,vol.Length(min=1,max=48)), vol.Required("code"): CODE}], vol.Length(max=24)),
})


def amount(text, currency, prefix):
    """Match an amount only by explicit label or currency, ignoring data and dates."""
    number = r"([+\-−]?\s*\d+(?:[ \u00a0\u202f]\d{3})*(?:[.,]\d{1,2})?)(?!\d|[.,]\d)"
    if prefix:
        pattern = re.escape(prefix) + r"[\s:=]*" + number
    else:
        unit = r"(?:руб(?:лей|ля|ль)?|р|rub|₽)" if currency == "RUB" else currency
        pattern = r"(?<![\d.,])" + number + r"\s*" + unit + r"(?!\w)"
    match = re.search(pattern, text, re.I)
    if not match:
        raise HomeAssistantError("Balance not recognized")
    return float("".join(match[1].split()).replace(",", ".").replace("−", "-"))


class UssdError(HomeAssistantError):
    """Report the failed USSD stage without exposing commands or private data."""

    def __init__(self, message, status):
        super().__init__(message)
        self.status = status


class Ussd:
    def __init__(self, coord):
        self.coord = coord
        self.storage = Store(coord.hass, 1, "sms_gammu_viewer.ussd", private=True)
        self.options = dict(code="*102#", auto=False, hours=6, currency="RUB",
                            threshold=100, prefix="", favorites=[])
        self.reading = {}
        self.history = []
        self.pending = None
        self.lock = asyncio.Lock()
        self.attempt = 0

    async def load(self):
        data = await self.storage.async_load() or {}
        self.options.update(data.get("options", {}))
        self.reading = data.get("reading", {})
        self.attempt = data.get("attempt", 0)

    async def save(self):
        await self.storage.async_save(dict(options=self.options, reading=self.reading, attempt=self.attempt))
        async_dispatcher_send(self.coord.hass, SIGNAL)

    async def configure(self, data):
        options = OPTIONS(data)
        async with self.lock:
            if any(options[k] != self.options[k] for k in ("code","currency","prefix")):
                self.reading = {}
                self.attempt = 0
                self.pending = None
            self.options = options
            await self.save()

    async def receive_sms(self, event):
        """Recognize only fresh Beeline service replies, never use traffic as money."""
        pending = self.pending
        if not pending or pending["expires"] < time.time():
            return
        data = event.data
        text = data["text"].strip()
        if data["number"].casefold() != "beeline":
            return
        packages = text.startswith("Ваш тариф ") and "Сейчас вам доступно:" in text and "Мб" in text
        money = re.match(r"^(?:Ваш )?баланс[ :]+[+−-]?\s*\d+(?:[ \u00a0\u202f]\d{3})*(?:[.,]\d{1,2})?\s*(?:руб|₽|р\b)", text, re.I)
        if not (packages or money):
            return
        stamp = dt_util.parse_datetime(data["date"])
        if stamp is None or stamp.replace(tzinfo=stamp.tzinfo or dt_util.DEFAULT_TIME_ZONE).timestamp() < pending["started"] - 2:
            return
        async with self.lock:
            if self.pending is not pending:
                return
            self.pending = None
            self.history = [dict(code="*102#", text=text, time=int(time.time()),
                                 request_id=pending["request_id"], via="sms"), *self.history[:19]]
            if pending["balance"] and money and self.options["currency"] == "RUB":
                value = amount(money[0], "RUB", "")
                self.reading = dict(value=value, updated=int(time.time()))
                await self.save()

    async def tick(self, now):
        if self.options["auto"] and time.time() - self.attempt >= self.options["hours"] * 3600:
            try:
                await self.run()
            except HomeAssistantError:
                pass  # stale state is exposed by the sensors

    async def run(self, code=None, session=None):
        balance = code is None
        if self.lock.locked() or self.coord.call_in_progress:
            raise HomeAssistantError("Modem busy")
        async with self.lock:
            if balance:
                self.attempt = int(time.time())
                code = self.options["code"]
            elif session:
                if not re.fullmatch(r"[a-f0-9]{32}",session) or not re.fullmatch(r"[0-9*#]{1,32}",code):
                    raise HomeAssistantError("Invalid USSD response")
            else:
                CODE(code)
            started = int(time.time())
            if code == "*102#" and self.pending and self.pending["expires"] > started:
                self.pending["balance"] |= balance
                return self.pending
            try:
                reply = await self.coord.client.ussd(code, session)
                if reply.get("status") in ("NotSupported","Timeout","AnotherClient","Unknown"):
                    raise HomeAssistantError(reply["status"])
                self.history = [dict(code=code, text=reply["text"], time=int(time.time())), *self.history[:19]]
                if balance:
                    if reply.get("session"):
                        raise HomeAssistantError("USSD menu instead of balance")
                    value = amount(reply["text"], self.options["currency"], self.options["prefix"])
                    self.reading = dict(value=value, updated=int(time.time()))
                return reply
            except (aiohttp.ClientError, TimeoutError, KeyError) as err:
                if balance:
                    self.reading["stale"] = True
                if isinstance(err, TimeoutError):
                    raise UssdError("Gateway response timed out", 504) from err
                if isinstance(err, aiohttp.ClientResponseError):
                    if err.status == 504 and code == "*102#" and not session:
                        network = (self.coord.status_cache or {}).get("network") or {}
                        if str(network.get("NetworkCode", "")).replace(" ", "") == "25099":
                            self.pending = dict(status="PendingSms", started=started, expires=started + 110,
                                                request_id=secrets.token_hex(8), balance=balance)
                            return self.pending
                    message = {
                        400: "Invalid USSD command",
                        401: "Gateway authentication failed",
                        404: "Gateway does not support USSD",
                        409: "USSD session expired or busy",
                        504: "No USSD response from modem",
                    }.get(err.status, "Modem rejected USSD")
                    raise UssdError(message, err.status if err.status in (400,409,504) else 502) from err
                raise UssdError("USSD gateway unavailable", 502) from err
            except HomeAssistantError:
                if balance:
                    self.reading["stale"] = True
                raise
            finally:
                if balance:
                    await self.save()
