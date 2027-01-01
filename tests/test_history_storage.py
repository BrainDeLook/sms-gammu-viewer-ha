"""Bounded history reads, private diagnostics and transactional database transfers."""
import ast
from contextlib import closing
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

    def test_conversations(self):
        s=self.store
        day="2026-03-01"
        first=s.add("123","Ссылка https://example.org",day+"T20:01:00")
        s.add("124","другое",day+"T20:02:00")
        self.assertEqual(s.search("ссылКА",day,0)["messages"][0]["id"],first)
        self.assertEqual(s.calendar("123"),{day:first})
        self.assertEqual(s.links_page("123",first+1)[0]["id"],first)
        self.assertEqual(len(s.get_contacts(-1,["124"])),1)
        s.bulk("archive",["123","124"],None)
        self.assertTrue(all(c["is_archived"] for c in s.get_contacts()))
        s.bulk("unarchive",["123"],None)
        s.set_chat_folders([{"name":"Demo","id":"a","numbers":[]}])
        s.bulk("folder",["123","124","123"],"a")
        self.assertEqual(s.get_chat_folders()[0]["numbers"],["123","124"])
        s.block("124",True)
        self.assertEqual(s.spam()[0]["total"],1)
        self.assertEqual(s.latest_message()["number"],"123")
        self.assertEqual(s.unread_count(),1)
        self.assertEqual(len(s.get_contacts()),1)
        self.assertFalse(s.search("другое","",0)["messages"])
        self.assertFalse(s.search("124","",0)["contacts"])
        s.block("124",False)
        self.assertEqual(len(s.get_contacts()),2)
        s.bulk("delete",["124"],None)
        self.assertEqual(s.get_message_count(),1)

    def test_maintenance(self):
        s=self.store
        ids=[s.add("123",str(i),f"2020-03-01T22:00:0{i}") for i in range(4)]
        s.pin_message(ids[0])
        s.star_message(ids[1])
        for i in ids[:3]:
            s.mark_read(i)
        with s._conn() as db:
            db.execute("UPDATE messages SET received='2020-03-01T22:00:00'")
        opts=dict(retention=0,keep_unread=True,keep_pinned=True,keep_starred=True)
        self.assertIsNone(s.expiry_limit(opts))
        opts["retention"]=30
        limit=s.expiry_limit(opts)
        self.assertEqual(s.maintain(opts,limit),1)
        self.assertEqual([r["id"] for r in s.get_by_number("123")],[ids[0],ids[1],ids[3]])

    def test_transfers_and_call_update(self):
        spec=importlib.util.spec_from_file_location("transfers",ROOT/"transfers.py")
        t=importlib.util.module_from_spec(spec)
        spec.loader.exec_module(t)
        s=self.store
        data={"number":"+123","name":"Фамилия, Имя","notes":"длинное поле "*10}
        rows=t.parse_vcard(t.vcard([data]).decode())
        self.assertEqual(s.import_contacts(rows),1)
        self.assertEqual(s.import_contacts(rows),0)
        self.assertEqual(s.get_contact("+123")["notes"],data["notes"])
        self.assertEqual(s.search("фамилия","",0)["contacts"][0]["number"],"+123")
        s.add("+123","=1<script>alert(1)</script>","2026-03-01T22:00:00")
        self.assertNotIn(b"<script>",t.transcript(s.get_all(),"html"))
        self.assertIn(b"'=1",t.transcript(s.get_all(),"csv"))
        row=s.add_call("","ringing")
        s.finish_call(row,"+123","missed")
        call,=s.get_call_history()
        self.assertEqual((call["reason"],call["contact_name"]),("missed",data["name"]))

    def test_queue_recovery_and_retry(self):
        s = self.store
        job = s.start_send("123", "test", 0)
        s.defer_send(job["id"], 50)
        self.assertIsNone(s.claim_scheduled(49))
        retry = s.claim_scheduled(50)
        self.assertEqual(retry["operation"], job["operation"])
        self.assertEqual(retry["attempts"], 1)
        s.recover_scheduled()
        self.assertIsNone(s.claim_scheduled(60))
        self.assertEqual(s.scheduled()[0]["state"], "unknown")
        self.assertTrue(s.retry_send(job["id"], 80))
        self.assertNotEqual(s.claim_scheduled(80)["operation"], job["operation"])

    def test_restore_pre_queue_snapshot(self):
        s = self.store
        s.start_send("123", "test", 0)
        s.snapshot(self.backup)
        s.recover_scheduled()
        with closing(sqlite3.connect(self.backup)) as db, db:
            db.execute("ALTER TABLE scheduled_sms DROP COLUMN operation")
            db.execute("ALTER TABLE scheduled_sms DROP COLUMN attempts")
        s.restore_snapshot(self.backup)
        self.assertEqual(s.scheduled()[0]["state"], "restored")
        self.assertIsNone(s.claim_scheduled(10))

    def test_balance_rules(self):
        tree = ast.parse((ROOT / "ussd.py").read_text("utf8"))
        tree.body = [node for node in tree.body if getattr(node, "name", "") == "amount"]
        ns = {"re": __import__("re"), "HomeAssistantError": ValueError}
        exec(compile(tree, "ussd.py", "exec"), ns)
        parse = ns["amount"]
        self.assertEqual(parse("Остаток 15 ГБ. Баланс −1 024,31 руб.", "RUB", ""), -1024.31)
        self.assertEqual(parse("2026. Остаток: 12.41", "USD", "Остаток"), 12.41)
        with self.assertRaises(ValueError):
            parse("Осталось 344 МБ до 31.12", "RUB", "")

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

    async def test_wallpaper_scope_and_validation(self):
        import base64
        import re
        from unittest.mock import AsyncMock
        from aiohttp import web

        path = ROOT / "__init__.py"
        method = next(n for n in ast.walk(ast.parse(path.read_text(encoding="utf-8")))
                      if getattr(n, "name", "") == "_wallpaper")
        scope = dict(web=web, SmsStore=module.SmsStore, KEY_HASS_USER="user", re=re, base64=base64)
        exec(compile(ast.Module(body=[method], type_ignores=[]), str(path), "exec"), scope)
        view = SimpleNamespace(hass=SimpleNamespace(async_add_executor_job=asyncio.to_thread),
                               _json=web.json_response, _error=lambda msg, code: web.Response(status=code))

        class Request(dict):
            pass

        async def call(number=None, value=None, user="alice"):
            req = Request(user=SimpleNamespace(id=user, is_admin=user == "admin"))
            req.query = {} if number is None else {"number": number}
            req.method = "GET" if value is None else "POST"
            req.json = AsyncMock(return_value={"value": value})
            return await scope["_wallpaper"](view, req, self.store)

        self.assertEqual((await call(value="forest")).status, 403)
        self.assertEqual((await call(value="forest", user="admin")).status, 200)
        self.assertEqual((await call("123", "#112233")).status, 200)
        self.assertEqual(json.loads((await call("123")).text)["value"], "#112233")
        self.assertEqual(json.loads((await call("123", user="bob")).text)["default"], "forest")
        self.assertEqual(json.loads((await call("124")).text)["default"], "forest")
        for value in ("url(http://example.com)", "data:image/jpeg;base64,abc", ["theme"], "x"*400001):
            self.assertEqual((await call("123", value)).status, 400)
        self.assertEqual((await call("123", "inherit")).status, 200)
        self.assertEqual(json.loads((await call("123")).text)["default"], "forest")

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
