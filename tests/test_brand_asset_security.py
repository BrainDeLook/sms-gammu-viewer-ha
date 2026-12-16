"""Exercise image delivery helpers without importing Home Assistant."""
import ast
import asyncio
import base64
from datetime import timedelta
import hashlib
import logging
from pathlib import Path
import re
import tempfile
from types import SimpleNamespace
import unittest
from unittest.mock import AsyncMock, Mock
from urllib.parse import quote, urlsplit, parse_qs

SOURCE = Path(__file__).parents[1] / "custom_components/sms_gammu_viewer/__init__.py"
TREE = ast.parse(SOURCE.read_text(encoding="utf-8"))


def load_helpers(config_dir):
    signer = Mock(side_effect=lambda hass, path, expiration, **kwargs: path + "?authSig=test")
    namespace = dict(Path=Path, hashlib=hashlib, timedelta=timedelta,
                     HomeAssistant=object, HomeAssistantView=object, re=re,
                     async_sign_path=signer, __file__=str(SOURCE), FRONTEND_PATH="frontend")
    helpers = {"_brand_asset_dir", "_brand_asset_id", "_bundled_brand_dir",
               "_signed_brand_asset_url", "_signed_brand_catalog",
               "_catalog_local_assets", "_bundled_png_source", "BrandAssetView"}
    # The view annotations need only stand-ins; the actual handler runs below.
    namespace["web"] = SimpleNamespace(Request=object, Response=lambda **kw: kw,
                                      HTTPNotFound=FileNotFoundError)
    module = ast.Module(body=[n for n in TREE.body if getattr(n, "name", "") in helpers], type_ignores=[])
    exec(compile(module, str(SOURCE), "exec"), namespace)
    hass = SimpleNamespace(config=SimpleNamespace(config_dir=config_dir))
    hass.async_add_executor_job = lambda fn, *args: asyncio.to_thread(fn, *args)
    return namespace, signer, hass


class BrandAssetsTests(unittest.IsolatedAsyncioTestCase):
    async def test_numbered_brand_notification_uses_separate_icon_and_preserves_photo(self):
        with tempfile.TemporaryDirectory() as directory:
            ns, _, hass = load_helpers(directory)
            coordinator = next(n for n in TREE.body if isinstance(n, ast.ClassDef) and n.name == "SmsCoordinator")
            method = next(n for n in coordinator.body if getattr(n, "name", "") == "_notification_brand_image")
            ns.update(base64=base64, partial=__import__("functools").partial, _LOGGER=logging.getLogger(__name__))
            exec(compile(ast.Module(body=[method], type_ignores=[]), str(SOURCE), "exec"), ns)
            number = "+79990000000"
            options = {"brands_manual": [number], "brands_excluded": []}
            icon = "data:image/png;base64," + base64.b64encode(b"\x89PNGbrand").decode()
            coord = SimpleNamespace(hass=hass, _notify_images_enabled=lambda: True,
                store=SimpleNamespace(get_chat_folder_options=lambda: options,
                                      get_brand_custom_icon=lambda _: icon))
            image = await ns["_notification_brand_image"](coord, number, None)
            self.assertEqual(image["content_type"], "image/png")
            options["brands_manual"] = []
            self.assertIsNone(await ns["_notification_brand_image"](coord, number, None))
            photo = "data:image/png;base64," + base64.b64encode(b"\x89PNGperson").decode()
            image = await ns["_notification_brand_image"](coord, number, {"avatar": photo})
            self.assertIn(ns["_brand_asset_id"](photo), image["url"])

    async def test_private_view_reads_via_executor_and_rejects_invalid_paths(self):
        with tempfile.TemporaryDirectory() as directory:
            ns, _, hass = load_helpers(directory)
            view = ns["BrandAssetView"](hass)
            self.assertTrue(view.requires_auth)
            asset_dir = ns["_brand_asset_dir"](hass)
            asset_dir.mkdir(parents=True)
            asset_id = "a" * 64
            (asset_dir / asset_id).write_bytes(b"\x89PNG\r\nimage")
            response = await view.get(None, asset_id + ".png")
            self.assertEqual(response["content_type"], "image/png")
            self.assertEqual(response["headers"]["Cache-Control"], "private, no-store")
            for invalid in ("../secret", "b" * 64, asset_id + ".svg"):
                with self.assertRaises(FileNotFoundError):
                    await view.get(None, invalid)

    async def test_catalog_signatures_are_temporary_and_do_not_modify_cache(self):
        ns, signer, hass = load_helpers("unused")
        catalog = {"logos": [{"localUrl": "/api/sms_gammu_viewer_brand/" + "a" * 64}, {"localUrl": "/sms-viewer/frontend/brand_assets/svg/public.svg"}]}
        response = ns["_signed_brand_catalog"](hass, catalog)
        self.assertIn("?authSig=", response["logos"][0]["localUrl"])
        self.assertNotIn("?authSig=", catalog["logos"][0]["localUrl"])
        self.assertEqual(response["logos"][1], catalog["logos"][1])
        self.assertEqual(signer.call_args.args[2], timedelta(days=7))
        self.assertTrue(signer.call_args.kwargs["use_content_user"])
        signer.assert_called_once()

    async def test_bundled_catalog_mints_no_signatures(self):
        ns, signer, hass = load_helpers("unused")
        catalog_path = SOURCE.parent / "frontend/brand_assets/catalog.json"
        import json
        catalog = json.loads(catalog_path.read_text(encoding="utf-8"))
        self.assertTrue(any(item.get("localUrl") for item in catalog["logos"]))
        self.assertEqual(ns["_signed_brand_catalog"](hass, catalog), catalog)
        signer.assert_not_called()

    async def test_catalog_discovers_only_existing_assets_in_executor(self):
        with tempfile.TemporaryDirectory() as directory:
            ns, _, hass = load_helpers(directory)
            source = "https://trace-logos.ru/assets/logos/test.svg"
            asset_dir = ns["_brand_asset_dir"](hass)
            asset_dir.mkdir(parents=True)
            (asset_dir / ns["_brand_asset_id"](source)).write_bytes(b"svg")
            logos = [{"svgUrl": source}, {"pngUrl": "https://trace-logos.ru/assets/logos/missing.png", "localUrl": "stale"}]
            result = await hass.async_add_executor_job(ns["_catalog_local_assets"], hass, logos)
            self.assertIn("localUrl", result[0])
            self.assertNotIn("localUrl", result[1])
            self.assertNotIn("localUrl", logos[0])

    async def test_mobile_attachment_is_signed_but_chat_link_is_unchanged(self):
        ns, signer, hass = load_helpers("unused")
        coordinator = next(n for n in TREE.body if isinstance(n, ast.ClassDef) and n.name == "SmsCoordinator")
        notify = next(n for n in coordinator.body if getattr(n, "name", "") == "_notify")
        ns.update(quote=quote, CONF_LANGUAGE="language", DEFAULT_LANGUAGE="ru",
                  get_url=Mock(return_value="https://ha.example/"), NoURLAvailableError=RuntimeError,
                  NOTIFY_ACTION_REPLY_PREFIX="reply_", NOTIFY_ACTION_READ_PREFIX="read_",
                  _LOGGER=logging.getLogger(__name__))
        exec(compile(ast.Module(body=[notify], type_ignores=[]), str(SOURCE), "exec"), ns)
        hass.services = SimpleNamespace(async_call=AsyncMock())
        image = {"url": "/api/sms_gammu_viewer_brand/" + "a" * 64 + ".png", "content_type": "image/png"}
        coord = SimpleNamespace(
            hass=hass, entry=SimpleNamespace(data={}),
            _notify_targets=["notify.mobile_app_iphone", "notify.other"],
            store=SimpleNamespace(is_muted=lambda _: False, get_contact=lambda _: None,
                                  _display_sender_name=lambda name: name),
            _notification_brand_image=AsyncMock(return_value=image),
        )
        await ns["_notify"](coord, "+79991234567", "Test", 12)
        mobile_data = hass.services.async_call.call_args_list[0].args[2]["data"]
        self.assertEqual(mobile_data["attachment"], {"url": "https://ha.example" + image["url"] + "?authSig=test", "content-type": "png"})
        reply = mobile_data["actions"][0]
        self.assertEqual(reply["action"], "reply_id:12:+79991234567")
        self.assertEqual(reply["behavior"], "textInput")
        self.assertFalse(reply["authenticationRequired"])
        attachment = urlsplit(mobile_data["attachment"]["url"])
        self.assertEqual(attachment.scheme, "https")
        self.assertEqual(attachment.path, image["url"])
        self.assertEqual(parse_qs(attachment.query), {"authSig": ["test"]})
        ns["get_url"].assert_called_once_with(hass, prefer_external=True)
        self.assertEqual(mobile_data["url"], "/sms-viewer?chat=%2B79991234567")
        self.assertNotIn("attachment", hass.services.async_call.call_args_list[1].args[2]["data"])
        signer.assert_called_once()
        hass.services.async_call.reset_mock()
        ns["get_url"].side_effect = RuntimeError
        await ns["_notify"](coord, "+79991234567", "Still deliver SMS", 13)
        self.assertNotIn("attachment", hass.services.async_call.call_args_list[0].args[2]["data"])

        hass.services.async_call.reset_mock()
        await ns["_notify"](coord, "1Brand", "Test", 14)
        actions = hass.services.async_call.call_args_list[0].args[2]["data"]["actions"]
        self.assertFalse(any(action.get("behavior") == "textInput" for action in actions))

    async def test_no_direct_file_metadata_calls_in_async_functions(self):
        class Check(ast.NodeVisitor):
            def visit_Lambda(self, node):
                pass  # Deferred executor callbacks are not executed inline.

            def visit_FunctionDef(self, node):
                pass

            def visit_Call(self, node):
                if isinstance(node.func, ast.Attribute) and node.func.attr in {"is_file", "stat", "resolve"}:
                    raise AssertionError(f"Blocking metadata call at line {node.lineno}")
                self.generic_visit(node)

        for node in ast.walk(TREE):
            if isinstance(node, ast.AsyncFunctionDef):
                for statement in node.body:
                    Check().visit(statement)
