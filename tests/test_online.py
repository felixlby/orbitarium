import base64
import json
import struct
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "src"))
from orbitarium import desktop as online


class OnlineTests(unittest.TestCase):
    def test_recorded_horizons_vectors(self):
        raw = (ROOT / "tests/fixtures/adapters/hz_151_2026-10-06_2026-11-05_1h.json").read_bytes()
        doc = json.loads(raw)
        # A recorded Chandra response, with independent epochs and states from its published table.
        rows = doc["result"].split("$$SOE")[1].split("$$EOE")[0].strip().splitlines()
        start = 1791291600000  # 2026-10-06 13:00 UTC
        with patch.object(online, "download", return_value=raw):
            result = online.vectors("-151", "earth", start, start + 30 * 86400000, 3600)
            with self.assertRaisesRegex(online.ChannelError, "target, center"):
                online.vectors("-85", "moon", start, start + 30 * 86400000, 3600)
        segment = result["track"]["segments"][0]
        self.assertEqual(segment["n"], 721)
        states = base64.b64decode(segment["rv"])
        for i in (0, 207, 720):
            self.assertEqual(struct.unpack_from("<6d", states, i * 48), tuple(map(float, rows[i].split(",")[2:8])))

    def test_partial_coverage_retries_only_the_overlapping_grid(self):
        with patch.object(online, "vectors", side_effect=[
            online.CoverageEdge("prior to start", "prior to", 550_000),
            online.CoverageEdge("after end", "after", 1_360_000),
            {"id": "-85"},
        ]) as fetch:
            result = online.horizons({"id": "-85", "center": "moon", "start": 0, "end": 1_800_000})
        self.assertEqual(result, {"id": "-85"})
        self.assertEqual(fetch.call_args.args, ("-85", "moon", 600_000, 1_200_000, 300))

    def test_failed_refresh_preserves_loaded_catalog(self):
        dist = ROOT / "dist/data"
        with tempfile.TemporaryDirectory() as temp, patch.object(online, "STORE", Path(temp)):
            with patch.object(online, "download", side_effect=lambda url, limit: (dist / url.rsplit("/", 1)[1]).read_bytes()):
                good = online.refresh_catalog()
            manifest = online.sidecar((dist / "manifest.js").read_bytes(), "manifest")
            manifest["files"]["core.js"]["sha256"] = "0" * 64
            invalid = ('CLE.register("manifest",' + json.dumps(manifest) + ');').encode()
            with patch.object(online, "download", side_effect=lambda url, limit: invalid if url.endswith("/manifest.js") else (dist / url.rsplit("/", 1)[1]).read_bytes()):
                with self.assertRaisesRegex(online.ChannelError, "changed during download"):
                    online.refresh_catalog()
            self.assertEqual(online.active(), good)
            self.assertEqual((Path(temp) / good["revision"] / "core.js").read_bytes(), (dist / "core.js").read_bytes())


if __name__ == "__main__":
    unittest.main()
