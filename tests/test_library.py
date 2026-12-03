import base64
import copy
import json
import struct
import sys
import tempfile
import threading
import unittest
import zipfile
from concurrent.futures import ThreadPoolExecutor
from contextlib import contextmanager
from pathlib import Path
from unittest.mock import patch
from urllib.error import HTTPError
from urllib.request import Request, urlopen

ROOT = Path(__file__).resolve().parents[1]
sys.path[:0] = [str(ROOT / "src"), str(ROOT / "scripts")]
from orbitarium import desktop, library
from export_library import export_library


def checksum(s):
    return s[:68] + str((sum(int(c) for c in s[:68] if c.isdigit()) + s[:68].count("-")) % 10)


def tle(code, day=318):
    return {"catalogId":str(code), "name":"Test satellite", "category":"unknown",
            "tle1":checksum(f"1 {code:05d}U 58002B   26{day:03d}.00642301  .00000402  00000-0  53269-3 0  9999"),
            "tle2":checksum(f"2 {code:05d}  34.2428 214.9789 1839381  89.5747 291.4184 10.86099202459467")}


def arc():
    return {"id":"test-horizons", "name":"Test", "source":"horizons", "metadata":{"horizons_id":"-151"},
            "track":{"center":"earth","dtype":"f64","segments":[{"t0_ms":1000,"step_s":30,"n":2,
            "src":"horizons:-151", "rv":base64.b64encode(struct.pack("<12d",*range(12))).decode()}]}}


@contextmanager
def serve():
    with desktop.DesktopServer(("127.0.0.1",0),desktop.Handler) as server:
        server.address = "%s:%s" % server.server_address
        thread = threading.Thread(target=server.serve_forever, kwargs={"poll_interval":.02})
        thread.start()
        try:
            yield "http://" + server.address
        finally:
            server.shutdown()
            thread.join()


class LibraryTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.folder = Path(tmp.name)
        self.enterContext(patch.object(library, "DATA", self.folder / "db"))
        library.seed(ROOT / "dist", ROOT / "build/online")

    def test_seed_and_unchanged_catalog(self):
        state = library.status()
        library.seed(self.folder / "missing", self.folder / "absent")
        self.assertEqual(state, library.use_published())
        with library.connection() as db:
            values = library.meta(db)
            edition = json.loads(values["edition"])
        self.assertEqual(library.read_package(), (ROOT / "dist/orbitarium.zip").read_bytes())
        self.assertIn(edition["built"],library.read_sidecar(None, "manifest.js").decode()[:200])
        if values["mapBuilt"] == edition["built"]:
            checked = {**edition, "checked":"2026-12-03T00:00:00Z"}
            desktop.install_catalog(checked, self.folder / "absent")
            self.assertEqual(state,library.status())
            with library.connection() as db:
                self.assertEqual(json.loads(library.meta(db)["edition"]), checked)
        previous = ROOT / "build/neocp-refresh.json"
        if previous.is_file():
            successful = [r for r in json.loads(previous.read_bytes())["results"].values() if r.get("ok") and r.get("object",{}).get("track")]
            imported = library.snapshot(tle=False)["arcs"]
            self.assertEqual({a["name"] for a in imported}, {r["desig"] for r in successful})
            if imported:
                self.assertIn("catalog",imported[0]["details"])

    def test_concurrent_epochs_and_transaction_rollback(self):
        with ThreadPoolExecutor(max_workers=4) as pool:
            list(pool.map(lambda d: library.add_records({"tle":[tle(42,d),tle(1000+d)]}), [314,317,315,316]))
        rows = {r["catalogId"]:r for r in library.snapshot(arcs=False)["tle"]}
        self.assertEqual(len(rows),5)
        self.assertEqual(rows["42"],tle(42,317))
        state = library.status()
        self.assertEqual(state,library.add_records({"tle":[tle(42,316),tle(42,317)]}))
        bad = arc()
        bad["track"]["segments"][0]["rv"] = "AAAA"
        with self.assertRaisesRegex(ValueError,"values"):
            library.add_records({"tle":[tle(440)],"arcs":[arc(),bad]})
        self.assertEqual(state,library.status())
        self.assertEqual(len(library.snapshot(arcs=False)["tle"]),5)
        with self.assertRaisesRegex(ValueError,"identity"):
            library.add_records({"arcs":[{**arc(),"metadata":{"source":"broken"}}]})
        latest = library.add_records({"arcs":[arc()]})
        self.assertEqual(latest,library.add_records({"arcs":[{**arc(),"retrieved":library.now()}]}))
        self.assertNotEqual(latest["revision"],state["revision"])

    def test_http_restart_and_portable_export(self):
        with serve() as base:
            def post(path,data,kind="application/json"):
                body = json.dumps(data).encode() if kind == "application/json" else data
                with urlopen(Request(base+path,body,{"Content-Type":kind})) as r:
                    return json.load(r)
            original = library.status()
            with self.assertRaises(HTTPError) as invalid:
                post("/api/library/package",b"broken","application/octet-stream")
            invalid.exception.close()
            self.assertEqual(invalid.exception.code,400)
            self.assertEqual(library.status(),original)
            data = library.read_package()
            selected = post("/api/library/package",data,"application/octet-stream")
            self.assertEqual(selected["scope"], selected["active"])
            self.assertEqual(selected,library.select_package(data,"Same",legacy=True))
            good = post("/api/library/records",{"tle":[tle(42)],"arcs":[arc()],"source":"Integration test"})
            malformed=copy.deepcopy(arc())
            malformed["track"]["segments"][0]["sigma_km"]="AA=="
            with self.assertRaises(HTTPError) as invalid:
                post("/api/library/records",{"arcs":[malformed]})
            invalid.exception.close()
            self.assertEqual(invalid.exception.code,400)
            with self.assertRaises(HTTPError) as denied:
                urlopen(Request(base+"/api/library/published", b"{}", {"Origin":"https://example.com","Content-Type":"application/json"}))
            denied.exception.close()
            self.assertEqual(denied.exception.code,403)
            self.assertEqual(good,library.status())
            with urlopen(base+"/") as resp: html = resp.read()
            self.assertIn(b'window.ORBITARIUM_DESKTOP=true',html)
            self.assertIn(b'<script id="offline" type="application/octet-stream"></script>',html)
            self.assertLess(len(html), (ROOT / "dist/index.html").stat().st_size-len(data))
        library.seed(self.folder/"no-publish",self.folder/"no-history")
        with serve() as base:
            with urlopen(base+"/api/library") as r: restored = json.load(r)
            self.assertEqual(restored["active"],selected["active"])
            self.assertEqual(restored["source"],"Integration test")
            self.assertEqual(restored["tle"],[tle(42)])
            self.assertEqual(restored["arcs"][0]["id"],"test-horizons")
        output = export_library(self.folder/"published/orbitarium.zip")
        with zipfile.ZipFile(output) as release:
            catalog = {r["id"]:r for r in json.loads(release.read("catalog.json"))["targets"]}
            row = catalog["test-horizons"]["orbit"]
            self.assertEqual(json.loads(release.read(row["file"]))[row["key"]], arc()["track"])
            manifest = json.loads(release.read("manifest.json"))
            self.assertEqual(manifest["databaseUpdated"],good["updated"])
        self.assertEqual(library.use_published()["scope"],"published")
        self.assertNotIn("test-horizons",[r["id"] for r in library.snapshot()["arcs"]])


if __name__ == "__main__":
    unittest.main()
