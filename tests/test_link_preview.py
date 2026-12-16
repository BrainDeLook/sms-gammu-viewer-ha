"""Preview requests with a simulated site. No external traffic."""
import importlib.util
import ssl
from pathlib import Path
import unittest
from unittest.mock import patch, AsyncMock

try:
    import aiohttp
except ImportError:
    raise unittest.SkipTest("Requires Home Assistant's aiohttp dependency")

PATH = Path(__file__).parents[1] / "custom_components/sms_gammu_viewer/link_preview.py"
spec = importlib.util.spec_from_file_location("link_preview", PATH)
preview = importlib.util.module_from_spec(spec)
spec.loader.exec_module(preview)


class Response:
    def __init__(self, body=b"", mime="text/html", redirect=None):
        self.body = body
        self.content = self
        self.status = 302 if redirect else 200
        self.headers = {"Location": redirect} if redirect else {}
        self.content_type = mime
        self.charset = None

    async def iter_chunked(self, size):
        for start in range(0, len(self.body), size):
            yield self.body[start:start+size]

    async def __aenter__(self):
        return self

    async def __aexit__(self, *args):
        pass


class PreviewTests(unittest.IsolatedAsyncioTestCase):
    async def test_open_graph(self):
        html = b'<head><title>Fallback</title><meta property="og:title" content="A &amp; B">' \
               b'<meta name="description" content="Two words"><meta property="og:image" content="/cover.png"></head>'
        with patch.object(aiohttp.ClientSession, "get", side_effect=[
            Response(redirect="/page"), Response(html), Response(b"png", "image/png")
        ]) as get:
            result = await preview.fetch_preview("https://example.org/link#fragment")
        self.assertEqual(result, dict(title="A & B", description="Two words", host="example.org",
                                      image="data:image/png;base64,cG5n"))
        self.assertEqual([str(call.args[0]) for call in get.call_args_list],
                         ["https://example.org/link", "https://example.org/page", "https://example.org/cover.png"])
        self.assertTrue(all(call.kwargs == {"allow_redirects": False, "ssl": True} for call in get.call_args_list))

    async def test_beeline_intermediate_only_on_matching_hop(self):
        with patch.object(aiohttp.ClientSession, "get", side_effect=[
            Response(redirect="https://example.org/page"), Response(b"<title>Page</title>")
        ]) as get:
            result = await preview.fetch_preview("https://dl.beeline.ru/short")
        self.assertEqual(result["title"], "Page")
        context = get.call_args_list[0].kwargs["ssl"]
        self.assertTrue(context.check_hostname)
        self.assertEqual(context.verify_mode, ssl.CERT_REQUIRED)
        self.assertFalse(context.verify_flags & ssl.VERIFY_X509_PARTIAL_CHAIN)
        self.assertIs(get.call_args_list[1].kwargs["ssl"], True)

    async def test_invalid_destinations(self):
        with patch.object(aiohttp.ClientSession, "get", return_value=Response(redirect="http://127.0.0.1/")) as get:
            for url in ["file:///etc/hosts", "http://localhost", "http://[::1]", "http://127.0.0.1",
                        "http://10.0.0.1", "http://2130706433", "http://user@example.com/",
                        "http://ha.local:8123/", "https://example.com:8888"]:
                self.assertIsNone(await preview.fetch_preview(url))
            get.assert_not_called()
            self.assertIsNone(await preview.fetch_preview("https://example.org"))
            get.assert_called_once()

    async def test_dns_results(self):
        resolver = preview.PublicResolver()
        for address in ("127.0.0.1", "169.254.169.254", "192.168.1.1", "::1", "fc00::1", "::ffff:127.0.0.1"):
            with patch.object(aiohttp.ThreadedResolver, "resolve", AsyncMock(return_value=[{"host": address}])):
                with self.assertRaises(OSError):
                    await resolver.resolve("example.org")

    async def test_unsafe_or_oversized_thumbnail_keeps_title(self):
        html = b'<title>Title</title><meta property="og:image" content="/image">'
        for image in [Response(b"data", "image/svg+xml"), Response(b"x" * 524289, "image/png"),
                      Response(redirect="http://localhost/")]:
            with patch.object(aiohttp.ClientSession, "get", side_effect=[Response(html), image]):
                self.assertEqual(await preview.fetch_preview("https://example.org"),
                                 dict(title="Title", host="example.org", description=""))
