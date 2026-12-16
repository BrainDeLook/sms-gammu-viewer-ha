"""Exercise the real SQLite migration and coordinator with a fake SMS gateway."""
import ast
import asyncio
import importlib.util
import logging
from pathlib import Path
import sqlite3
import tempfile
import time
from types import SimpleNamespace
import unittest
from unittest.mock import AsyncMock

ROOT = Path(__file__).parents[1] / "custom_components" / "sms_gammu_viewer"
spec = importlib.util.spec_from_file_location("chat_store", ROOT / "store.py")
store_module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(store_module)


class ChatToolsTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.path = Path(directory.name) / "sms.db"
        db = sqlite3.connect(self.path)
        db.execute("CREATE TABLE muted_numbers (number TEXT PRIMARY KEY, muted_at TEXT NOT NULL)")
        db.execute("INSERT INTO muted_numbers VALUES ('old','2020')")
        db.commit()
        db.close()
        self.store = store_module.SmsStore(self.path)
        self.store.init()

    def test_archive_and_mute(self):
        s = self.store
        self.assertTrue(s.is_muted("old"))
        s.add_contact("123", "Test")
        s.add("123", "First", "2026-01-01")
        s.archive("123", True)
        s.add("123", "First", "2026-01-01")
        self.assertTrue(s.get_contacts()[0]["is_archived"])
        s.mute("123", int(time.time()) + 3600)
        s.add("123", "Second", "2026-01-02")
        s.add_outgoing("123", "Reply")
        s.init()
        chat = s.get_contacts()[0]
        self.assertEqual(chat["last_incoming"], "Second")
        self.assertTrue(chat["is_archived"])
        self.assertTrue(s.get_all_contacts()[0]["is_muted"])
        s.mute("123", int(time.time()) - 1)
        self.assertFalse(s.is_muted("123"))
        self.assertFalse(s.get_all_contacts()[0]["is_muted"])
        self.assertEqual(s.get_muted_numbers(), ["old"])
        s.add("123", "Third", "2026-01-03")
        self.assertFalse(s.get_contacts()[0]["is_archived"])
        self.assertEqual(s.expire_mutes(int(time.time())), ["123"])

    def test_scoped_delete(self):
        s = self.store
        a = s.add("123", "Same", "2026-01-01")
        b = s.add("123", "Second", "2026-01-02")
        other = s.add("999", "Same", "2026-01-01")
        s.star_message(a)
        s.pin_message(b)
        s.archive("123", True)
        self.assertEqual(s.delete_selected("123", [a, b, b, other]), 2)
        self.assertFalse(s.is_starred(a))
        self.assertEqual(s.get_contacts()[0]["number"], "999")
        with s._conn() as db:
            self.assertFalse(db.execute("SELECT * FROM pinned_messages").fetchall())
            self.assertFalse(db.execute("SELECT * FROM archived_numbers").fetchall())

    def test_recover_cancel_and_claim(self):
        s = self.store
        first = s.schedule("123", "A", 5000)
        second = s.schedule("123", "B", 6000)
        s.init()
        self.assertEqual(s.next_due(), 5000)
        self.assertIsNone(s.claim_scheduled(4999))
        self.assertEqual(s.claim_scheduled(5000)["id"], first)
        self.assertIsNone(s.claim_scheduled(5000))
        self.assertFalse(s.cancel_scheduled(first))
        self.assertTrue(s.cancel_scheduled(second))
        s.recover_scheduled()
        self.assertEqual(s.scheduled()[0]["state"], "unknown")
        self.assertIsNone(s.claim_scheduled(6000))
        self.assertTrue(s.cancel_scheduled(first))
        s.schedule("123", "late", 1)
        self.assertEqual(s.claim_scheduled(902)["state"], "missed")
        self.assertIsNone(s.next_due())

    async def test_dispatch_once_after_idle(self):
        path = ROOT / "__init__.py"
        tree = ast.parse(path.read_text(encoding="utf-8"))
        loop = next(n for n in ast.walk(tree) if isinstance(n, ast.AsyncFunctionDef) and n.name == "_scheduled_loop")
        scope = dict(asyncio=asyncio, time=time, _LOGGER=logging.getLogger(__name__))
        exec(compile(ast.Module(body=[loop], type_ignores=[]), str(path), "exec"), scope)
        done = asyncio.Event()
        coord = SimpleNamespace(
            store=self.store, call_in_progress=False, send_in_progress=False,
            hass=SimpleNamespace(async_add_executor_job=asyncio.to_thread),
            _queue_changed=asyncio.Event(), send_sms=AsyncMock(side_effect=[True, False]),
            push_event=lambda name, data: done.set(),
        )
        task = asyncio.create_task(scope["_scheduled_loop"](coord))
        try:
            for text in ["ok", "uncertain"]:
                done.clear()
                self.store.schedule("123", text, int(time.time()))
                coord._queue_changed.set()
                await asyncio.wait_for(done.wait(), 3)
            self.assertEqual(coord.send_sms.await_count, 2)
            self.assertEqual([x["state"] for x in self.store.scheduled()], ["unknown"])
        finally:
            task.cancel()
            await asyncio.gather(task, return_exceptions=True)


    async def test_api_validates_before_changing_storage(self):
        path = ROOT / "__init__.py"
        tree = ast.parse(path.read_text(encoding="utf-8"))
        view = next(n for n in tree.body if isinstance(n, ast.ClassDef) and n.name == "SmsApiView")
        post = next(n for n in view.body if isinstance(n, ast.AsyncFunctionDef) and n.name == "post")
        scope = dict(time=time, web=SimpleNamespace(Request=object, Response=object))
        exec(compile(ast.Module(body=[post], type_ignores=[]), str(path), "exec"), scope)
        coord = SimpleNamespace(store=self.store, _queue_changed=asyncio.Event(), push_event=lambda *_: None)
        api = SimpleNamespace(
            hass=SimpleNamespace(async_add_executor_job=asyncio.to_thread),
            _coord=lambda: coord, _json=lambda data: data, _error=lambda msg, status: status,
        )

        async def submit(action, **payload):
            request = SimpleNamespace(json=AsyncMock(return_value=payload))
            return await scope["post"](api, request, action)

        now = int(time.time())
        for number, due in [("123", now - 1), ("123", True), ("brand", now + 30), ("123", now + 400 * 86400)]:
            self.assertEqual(await submit("schedule", number=number, text="x", due=due), 400)
        self.assertEqual(self.store.scheduled(), [])
        result = await submit("schedule", number="+123", text="test", due=now + 10)
        self.assertTrue(coord._queue_changed.is_set())
        self.assertTrue((await submit("cancel_scheduled", id=result["id"]))["ok"])
        self.assertEqual(await submit("cancel_scheduled", id=result["id"]), 409)
        self.assertEqual(await submit("delete_selected", number="123", ids=[True]), 400)
        self.assertEqual(await submit("archive", number="123", enabled="false"), 400)
        self.assertEqual(await submit("mute_for", number="123", seconds=0), 400)
        await submit("mute_for", number="123", seconds=3600)
        self.assertTrue(self.store.is_muted("123"))
        folder = dict(id="custom", name="Bank", numbers=[], rule="Receipt, payment")
        await submit("save_chat_folders", folders=[folder])
        self.assertEqual(self.store.get_chat_folders()[0]["rule"], folder["rule"])

    async def test_reply_only_marks_original_sms_on_success(self):
        path = ROOT / "__init__.py"
        tree = ast.parse(path.read_text(encoding="utf-8"))
        handler = next(n for n in ast.walk(tree) if getattr(n, "name", "") == "_on_notification_action")
        coordinator = SimpleNamespace(send_sms=AsyncMock(return_value=True), push_event=lambda *_: None)
        scope = dict(hass=SimpleNamespace(async_add_executor_job=asyncio.to_thread),
                     coordinator=coordinator, store=self.store, NOTIFY_ACTION_READ_PREFIX="read_",
                     NOTIFY_ACTION_REPLY_PREFIX="reply_", _LOGGER=logging.getLogger(__name__))
        exec(compile(ast.Module(body=[handler], type_ignores=[]), str(path), "exec"), scope)

        async def reply(key, text):
            await scope["_on_notification_action"](SimpleNamespace(data=dict(action="reply_" + key, reply_text=text)))

        first = self.store.add("+1234", "A", "2026-01-01")
        second = self.store.add("+1234", "B", "2026-01-02")
        brand = self.store.add("1Brand", "C", "2026-01-03")
        for key, text in [(f"id:{brand}:1Brand", "no"), ("id:9999:+1234", "no"), (f"id:{first}:+999", "no"), (f"id:{first}:+1234", "  "),
                          ("+999", "no"), (f"id:{second}:+1234", None)]:
            await reply(key, text)
        coordinator.send_sms.assert_not_awaited()
        await reply(f"id:{first}:+1234", " hello ")
        coordinator.send_sms.assert_awaited_once_with("+1234", "hello")
        coordinator.send_sms.return_value = False
        with self.assertLogs(level="WARNING"):
            await reply("+1234", "legacy")
        self.assertEqual([m["is_read"] for m in self.store.get_messages_with_starred("+1234")], [1, 0])
