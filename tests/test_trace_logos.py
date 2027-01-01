import json
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / ".github/scripts"))
import sync_trace_logos as sync
sys.path.pop(0)


class TraceLogosTests(unittest.TestCase):
    def test_bad_downloads_do_not_block_valid_logos(self):
        prefix = "https://trace-logos.ru/assets/logos/svgs/"
        files = {
            "bad": b'<!DOCTYPE svg [<!ENTITY x "x">]><svg/>',
            "broken": b"<svg>",
            "html": b"<html/>",
            "active": sync.SVG11_DTD + b"<svg><script/></svg>",
            "severpress": sync.SVG11_DTD + b"<svg/>",
        }
        source = {"logos": [{"name": k, "svgUrl": prefix + k + ".svg"} for k in files]}
        blobs = {f"assets/logos/svgs/{k}.svg": sync.blob_id(v) for k, v in files.items()}
        with tempfile.TemporaryDirectory() as tmp, patch.object(sync, "OUTPUT", Path(tmp)), \
                patch.object(sync, "load_source", return_value=(source, {}, "https://raw.githubusercontent.com/test/", blobs)), \
                patch.object(sync, "fetch", side_effect=lambda url: files[Path(url).stem]):
            self.assertEqual(sync.sync(None), (["severpress"], []))
            catalog = json.loads((Path(tmp) / "catalog.json").read_text())
            self.assertEqual(len(catalog["assets"]), 1)
            self.assertEqual((Path(tmp) / catalog["assets"][0]["file"]).read_bytes(), b"<svg/>")
            self.assertEqual(sync.sync(None), ([], []))
            source["logos"].pop()
            with self.assertRaises(ValueError):
                sync.sync(None)
            self.assertEqual(sync.old_catalog(), catalog)

    def test_hash_refresh_and_cache(self):
        path = "assets/logos/svgs/a b.svg"
        base = "https://raw.githubusercontent.com/test/commit/"
        source = {"logos": [{"name": "A", "svgUrl": "/" + path}]}
        data = sync.SVG11_DTD + b"<svg/>"
        blobs = {path: sync.blob_id(data)}
        with tempfile.TemporaryDirectory() as tmp, patch.object(sync, "OUTPUT", Path(tmp)), \
                patch.object(sync, "load_source", return_value=(source, {}, base, blobs)), \
                patch.object(sync, "fetch", return_value=data) as fetch:
            sync.sync(None)
            sync.sync(None)
            fetch.assert_called_once_with(base + path.replace(" ", "%20"))
            file = sync.old_catalog()["assets"][0]["file"]
            target = Path(tmp) / file
            target.write_bytes(b"<svg>corrupt</svg>")
            sync.sync(None)
            self.assertEqual(target.read_bytes(), b"<svg/>")
            updated = b"<svg>changed</svg>"
            blobs[path] = sync.blob_id(updated)
            with self.assertRaisesRegex(ValueError, "Git blob mismatch"):
                sync.sync(None)
            self.assertEqual(target.read_bytes(), b"<svg/>")
            fetch.return_value = updated
            self.assertEqual(sync.sync(None), ([], [target.name]))
            self.assertEqual(target.read_bytes(), updated)
            fetch.reset_mock()
            sync.sync(None)
            fetch.assert_not_called()
