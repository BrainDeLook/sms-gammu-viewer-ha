"""Bounded history reads, private diagnostics and transactional database transfers."""
import ast
import asyncio
import importlib.util
import io
import json
from pathlib import Path
import sqlite3
import tempfile
from types import SimpleNamespace
import unittest

ROOT = Path(__file__).parents[1] / "custom_components" / "sms_gammu_viewer"
spec = importlib.util.spec_from_file_location("history_store", ROOT / "store.py")
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)


class HistoryStorageTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.directory = Path(directory.name)
        self.store = module.SmsStore(self.directory / "live.db")
        self.store.init()
        self.backup = self.directory / "snapshot.db"

    def test_long_history(self):
        s = self.store
        with s._conn() as db:
            db.executemany("INSERT INTO messages(number,text,date,received) VALUES ('123',?,'same','today')",
                           ((f"Счёт {i} " + "x"*512,) for i in range(10000)))
        other = s.add("456", "private", "tomorrow")
        s.pin_message(14)
        s.star_message(15)
        index = s.history_index("123")
        self.assertEqual([r["id"] for r in index], list(range(1,10001)))
        self.assertEqual(sum("text" in r for r in index), 98)
        self.assertLess(len(json.dumps(index)), 500000)
        self.assertEqual(len(s.history_index("123", True)), 12)
        self.assertEqual(s.history_search("123", "СЧЁТ 4000 "), [4001])
        self.assertEqual([m["id"] for m in s.history_page("123", [1,2,other])], [1,2])
        s.read_through("123", 9998)
        unread, chats = s.chat_summary(1)
        self.assertEqual(unread, 3)
        self.assertEqual(len(chats), 1)
        self.assertEqual(s.latest_message()["number"], "456")

    def test_restore_consistent_backup_and_previous(self):
        s = self.store
        s.add_contact("123", "Person")
        msg_id = s.add("123", "hello", "today")
        s.pin_message(msg_id)
        s.set_chat_folders([{"id":"work", "rule":"payment"}])
        s.mute("123")
        s.archive("123", True)
        s.schedule("123", "Do not resend", 100)
        s.snapshot(self.backup)
        s.clear_all()
        s.add("456", "new", "later")
        s.restore_snapshot(self.backup)
        self.assertEqual(s.latest_message(), {"number":"123","text":"hello"})
        self.assertTrue(s.is_muted("123"))
        self.assertTrue(s.get_contacts()[0]["is_archived"])
        self.assertTrue(s.history_index("123")[0]["is_message_pinned"])
        self.assertEqual(s.get_chat_folders()[0]["rule"], "payment")
        self.assertEqual(s.get_contact("123")["name"], "Person")
        self.assertEqual(s.scheduled()[0]["state"], "restored")
        self.assertIsNone(s.claim_scheduled(101))
        self.assertEqual(module.SmsStore(s.recovery_path).latest_message()["text"], "new")

    def test_invalid_backup_cannot_replace_live_data(self):
        s = self.store
        s.add("123", "live", "today")
        for payload in [b"", b"not a database"]:
            self.backup.write_bytes(payload)
            with self.assertRaises((ValueError, sqlite3.DatabaseError)):
                s.restore_snapshot(self.backup)
            self.assertEqual(s.latest_message()["text"], "live")
        self.backup.unlink()
        s.snapshot(self.backup)
        db = sqlite3.connect(self.backup)
        db.execute("DROP TABLE phonebook")
        db.close()
        with self.assertRaises(ValueError):
            s.restore_snapshot(self.backup)
        self.assertFalse(s.recovery_path.exists())
        self.assertEqual(s.latest_message()["text"], "live")

    def test_cannot_restore_during_dispatch(self):
        self.store.snapshot(self.backup)
        self.store.schedule("123", "pending", 1)
        self.store.claim_scheduled(1)
        with self.assertRaises(ValueError):
            self.store.restore_snapshot(self.backup)
        self.assertEqual(self.store.scheduled()[0]["state"], "sending")

    async def test_native_diagnostics_are_allowlisted(self):
        path = ROOT / "diagnostics.py"
        tree = ast.parse(path.read_text(encoding="utf-8"))
        scope = {"DOMAIN":"viewer", "HomeAssistant":object, "ConfigEntry":object}
        exec(compile(ast.Module(body=[node for node in tree.body if isinstance(node, ast.AsyncFunctionDef)],
                                type_ignores=[]), str(path), "exec"), scope)
        self.store.add("secret-number", "secret-text", "today")
        self.store.add_contact("secret-number", "secret-person")
        coord = SimpleNamespace(store=self.store, _interval=10, _modem_ok=True, _error_streak=0,
                                status_cache={"imei":"secret-imei"}, collecting=False, send_in_progress=False,
                                call_in_progress=False, _queue_task=None, _task=None, _status_task=None)
        hass = SimpleNamespace(data={"viewer":{"a":coord}}, async_add_executor_job=asyncio.to_thread)
        entry = SimpleNamespace(entry_id="a", data={"password":"secret-password"})
        result = await scope["async_get_config_entry_diagnostics"](hass, entry)
        self.assertEqual(result["database"]["counts"]["messages"], 1)
        self.assertNotIn("secret", json.dumps(result))

    async def test_non_admin_cannot_read_or_restore(self):
        path = ROOT / "__init__.py"
        tree = ast.parse(path.read_text(encoding="utf-8"))
        method = next(n for n in ast.walk(tree) if getattr(n, "name", "") == "_database_transfer")
        scope = dict(web=SimpleNamespace(Request=object, StreamResponse=object), SmsCoordinator=object, KEY_HASS_USER="hass_user")
        exec(compile(ast.Module(body=[method], type_ignores=[]), str(path), "exec"), scope)
        for action in ["backup","backup_previous","restore"]:
            code = await scope["_database_transfer"](SimpleNamespace(_error=lambda msg,code:code),
                {"hass_user":SimpleNamespace(is_admin=False)}, None, action)
            self.assertEqual(code,403)

    async def test_streamed_backup_restore_http(self):
        try:
            from aiohttp import web
            from aiohttp.test_utils import TestClient, TestServer
        except ImportError:
            self.skipTest("Requires aiohttp")
        path = ROOT / "__init__.py"
        tree = ast.parse(path.read_text(encoding="utf-8"))
        method = next(n for n in ast.walk(tree) if getattr(n, "name", "") == "_database_transfer")
        key = web.RequestKey("hass_user") if hasattr(web, "RequestKey") else "hass_user"
        scope = dict(web=web, SmsCoordinator=object, Path=Path, asyncio=asyncio, KEY_HASS_USER=key,
                     sqlite3=sqlite3, tempfile=tempfile)
        exec(compile(ast.Module(body=[method], type_ignores=[]), str(path), "exec"), scope)
        view = SimpleNamespace(hass=SimpleNamespace(async_add_executor_job=asyncio.to_thread),
                               _backup_lock=asyncio.Lock(), _json=web.json_response,
                               _error=lambda message,status:web.Response(text=message,status=status))
        coord = SimpleNamespace(store=self.store, collecting=False, send_in_progress=False,
                                call_in_progress=False, _queue_changed=asyncio.Event(), _events=[],
                                push_event=lambda name,data:coord._events.append(name))

        async def handler(request):
            request[key] = SimpleNamespace(is_admin=True)
            return await scope["_database_transfer"](view,request,coord,request.match_info["action"])

        self.store.add("123", "test"*80000, "today")
        app = web.Application()
        app.router.add_route("*", "/{action}", handler)
        async with TestClient(TestServer(app)) as client:
            response = await client.get("/backup")
            self.assertEqual(response.headers["Cache-Control"], "no-store")
            data = await response.read()
            self.assertGreater(len(data),262144)
            self.store.clear_all()
            self.assertEqual((await client.post("/restore",data=io.BytesIO(data))).status,400)
            headers = {"X-SMS-Restore":"replace"}
            self.assertEqual((await client.post("/restore",data=io.BytesIO(data),headers=headers)).status,200)
            self.assertEqual(coord._events, ["database_restored"])
            self.assertEqual(self.store.get_message_count(),1)
            previous = await client.get("/backup_previous")
            self.assertTrue((await previous.read()).startswith(b"SQLite format 3"))
