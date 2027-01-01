"""Exercise USSD replies without Home Assistant, a modem or actual network calls."""
import ast
import asyncio
from datetime import datetime, timezone
from pathlib import Path
import re
from types import SimpleNamespace
import unittest
from unittest.mock import AsyncMock

source = Path(__file__).parents[1] / "custom_components/sms_gammu_viewer/ussd.py"
tree = ast.parse(source.read_text("utf8"))
tree.body = [node for node in tree.body if getattr(node, "name", "") in ("Ussd", "amount")]
scope = dict(asyncio=asyncio, re=re, time=SimpleNamespace(time=lambda: 100),
             HomeAssistantError=ValueError,
             dt_util=SimpleNamespace(parse_datetime=datetime.fromisoformat, DEFAULT_TIME_ZONE=timezone.utc))
exec(compile(tree, str(source), "exec"), scope)


class SmsReplyTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        self.monitor = object.__new__(scope["Ussd"])
        self.monitor.lock = asyncio.Lock()
        self.monitor.pending = dict(started=30, expires=140, request_id="example", balance=True)
        self.monitor.reading = dict(value=123, stale=True)
        self.monitor.options = dict(currency="RUB")
        self.monitor.history = []
        self.monitor.save = AsyncMock()

    async def receive(self, text, sender="beeline", stamp=95):
        date = datetime.fromtimestamp(stamp, timezone.utc).isoformat()
        await self.monitor.receive_sms(SimpleNamespace(data=dict(number=sender, date=date, text=text)))

    async def test_only_new_operator_messages(self):
        await self.receive("Баланс: 12 руб.", sender="Friend")
        await self.receive("Баланс: 12 руб.", stamp=10)
        await self.receive("Скидка 300 руб. на подписку")
        self.assertEqual(self.monitor.history, [])
        await self.receive("Баланс: 12,34 руб.", sender="Beeline")
        self.assertEqual(self.monitor.reading["value"], 12.34)
        self.monitor.save.assert_awaited_once()
        await self.receive("Баланс: 60 руб.")
        self.assertEqual(self.monitor.reading["value"], 12.34)

    async def test_packages_do_not_change_money(self):
        await self.receive('Ваш тариф "Demo". Сейчас вам доступно:\n7 минут и 888.1 Мб.')
        self.assertEqual(self.monitor.history[0]["via"], "sms")
        self.assertEqual(self.monitor.history[0]["request_id"], "example")
        self.assertEqual(self.monitor.reading, dict(value=123, stale=True))
        self.monitor.save.assert_not_awaited()

    async def test_expired_request(self):
        self.monitor.pending["expires"] = 99
        await self.receive("Баланс: 22 руб.")
        self.assertEqual(self.monitor.history, [])
