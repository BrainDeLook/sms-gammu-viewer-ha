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
        with tempfile.TemporaryDirectory() as tmp, patch.object(sync, "OUTPUT", Path(tmp)), \
                patch.object(sync, "load_source", return_value=(source, {})), \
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
