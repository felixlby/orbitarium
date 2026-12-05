"""Desktop online data channel for Orbitarium. Run with --open to open the viewer."""
import argparse
import base64
import csv
import hashlib
import http.client
import json
import math
import os
import re
import struct
import sqlite3
import subprocess
import shutil
import sys
import tempfile
import threading
import webbrowser
from datetime import datetime, timezone
from functools import lru_cache
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.error import HTTPError, URLError
from urllib.parse import parse_qs, urlencode, urlsplit
from urllib.request import Request, urlopen

from . import library

ROOT = Path(__file__).resolve().parents[2]
DIST = ROOT / "dist"
STORE = library.DATA / "catalog"
PUBLISHED = "https://exoplanet5.github.io/cislunar-eye/data/"
HORIZONS = "https://ssd.jpl.nasa.gov/api/horizons.api"
PORT = 8766
FILE = re.compile(r"(?:core|catalog|targets-[a-z0-9-]+)\.js")
SERIAL = threading.Lock()
PUBLISH_LOCK = threading.Lock()
MISSION_LOCK = threading.Lock()
mission_status = {"running": False}


class ChannelError(ValueError):
    pass


def start_mission_refresh():
    with MISSION_LOCK:
        if mission_status["running"]:
            return dict(mission_status)
        mission_status.clear()
        mission_status["running"] = True

    def run():
        folder = ROOT / "build" / "neocp-helper-venv"
        venv = folder / ("Scripts/python.exe" if os.name == "nt" else "bin/python")
        python = venv if venv.is_file() else Path(sys.executable).with_name(
            "python.exe" if sys.executable.endswith("pythonw.exe") else Path(sys.executable).name)
        try:
            process = subprocess.run(
                [str(python), "-B", "-I", str(ROOT / "scripts" / "refresh_mission_orbits.py")],
                cwd=ROOT, capture_output=True, encoding="utf-8", errors="replace",
                env={**os.environ, "PYTHONIOENCODING": "utf-8"}, timeout=900,
                creationflags=subprocess.CREATE_NO_WINDOW if os.name == "nt" else 0,
            )
            result = json.loads(process.stdout) if process.stdout else {
                "error": process.stderr.strip().splitlines()[-1] if process.stderr.strip() else "No refresh result",
            }
        except (OSError, subprocess.TimeoutExpired, ValueError) as error:
            result = {"error": str(error)}
        with MISSION_LOCK:
            mission_status.update(result=result, running=False, checked=utc())

    threading.Thread(target=run, name="mission-ephemerides", daemon=True).start()
    return {"running": True}


def refresh_missions_hourly(stop):
    while not stop.is_set():
        start_mission_refresh()
        stop.wait(3600)


def utc(ms=None):
    t = datetime.now(timezone.utc) if ms is None else datetime.fromtimestamp(ms / 1000, timezone.utc)
    return t.isoformat(timespec="seconds").replace("+00:00", "Z")


def download(url, limit):
    contact = os.getenv("ORBITARIUM_CONTACT", "interactive desktop client")
    headers = {"User-Agent": f"Orbitarium/1.0 ({contact})", "Cache-Control": "no-cache"}
    try:
        with urlopen(Request(url, headers=headers), timeout=45) as response:
            body = response.read(limit + 1)
    except HTTPError as e:
        raise ChannelError(f"The provider returned HTTP {e.code}. Try again later.") from e
    except (OSError, URLError, http.client.HTTPException) as e:
        raise ChannelError(f"Could not reach the provider: {getattr(e, 'reason', e)}") from e
    if len(body) > limit:
        raise ChannelError("The provider response exceeded the download limit.")
    return body


def sidecar(body, key):
    # Parse the published registration envelope as JSON before allowing it into the viewer.
    s = body.decode("utf-8").strip()
    prefix = f'CLE.register("{key}",'
    if not s.startswith(prefix) or not s.endswith(");"):
        raise ChannelError(f"Invalid {key} file from the publisher.")
    data = json.loads(s[len(prefix):-2])
    kind = "targets" if key.startswith("targets-") else key
    if data.get("schema") != f"cle/{kind}@1":
        raise ChannelError(f"Unsupported {key} schema from the publisher.")
    return data


def active():
    pointer = STORE / "active.json"
    return json.loads(pointer.read_bytes()) if pointer.is_file() else {}


def refresh_catalog(install=None):
    manifest_body = download(PUBLISHED + "manifest.js", 128_000)
    manifest = sidecar(manifest_body, "manifest")
    if not re.fullmatch(r"\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?Z", manifest["built_utc"]):
        raise ChannelError("Invalid publication time in the upstream manifest.")
    revision = hashlib.sha256(manifest_body).hexdigest()
    files = manifest["files"]
    if not {"core.js", "catalog.js"} <= files.keys() or len(files) > 48 or not all(FILE.fullmatch(n) for n in files):
        raise ChannelError("Unexpected files in the published catalog.")
    if any(not 0 < f["bytes"] <= 48_000_000 for f in files.values()) or sum(f["bytes"] for f in files.values()) > 128_000_000:
        raise ChannelError("Unexpected catalog download size.")
    STORE.mkdir(parents=True, exist_ok=True)
    folder = STORE / revision
    if not folder.is_dir():
        with tempfile.TemporaryDirectory(dir=STORE) as temp:
            stage = Path(temp) / "data"
            stage.mkdir()
            chunks = set()
            for name, info in files.items():
                body = download(PUBLISHED + name, info["bytes"])
                if len(body) != info["bytes"] or hashlib.sha256(body).hexdigest() != info["sha256"]:
                    raise ChannelError("The published files changed during download. Fetch the catalog again.")
                key = name[:-3]
                doc = sidecar(body, key)
                if key == "core":
                    # The context has its own generation time and its exact digest in this manifest.
                    datetime.fromisoformat(doc["meta"]["built_utc"].replace("Z","+00:00"))
                elif doc.get("built_utc") != manifest["built_utc"]:
                    raise ChannelError("The publisher returned files from different builds.")
                if key == "catalog":
                    chunks = {c + ".js" for c in doc["chunks"]}
                (stage / name).write_bytes(body)
            if chunks != files.keys() - {"core.js", "catalog.js"}:
                raise ChannelError("The published catalog and its trajectory files disagree.")
            (stage / "manifest.js").write_bytes(manifest_body)
            stage.rename(folder)
    result = {"revision": revision, "built": manifest["built_utc"], "checked": utc()}
    if install is not None:
        install(result,folder)
    pointer = STORE / "active.tmp"
    pointer.write_text(json.dumps(result), encoding="utf-8")
    os.replace(pointer, STORE / "active.json")
    return result


def vectors(target, center, start, end, step):
    settings = dict(COMMAND=target, CENTER="500@301" if center == "moon" else "500@399",
                    MAKE_EPHEM="YES", EPHEM_TYPE="VECTORS", OBJ_DATA="NO", REF_PLANE="FRAME",
                    REF_SYSTEM="ICRF", VEC_CORR="NONE", OUT_UNITS="KM-S", VEC_TABLE="2",
                    TIME_TYPE="UT", CSV_FORMAT="YES", STEP_SIZE=f"{step // 60} m",
                    START_TIME=utc(start)[:-1].replace("T", " "), STOP_TIME=utc(end)[:-1].replace("T", " "))
    query = urlencode({"format": "json", **{k: f"'{v}'" for k, v in settings.items()}})
    doc = json.loads(download(HORIZONS + "?" + query, 8_000_000))
    signature = doc.get("signature", {})
    if signature.get("source") != "NASA/JPL Horizons API" or signature.get("version") not in ("1.2", "1.3"):
        raise ChannelError("Unsupported Horizons API response version.")
    result = doc.get("result", "")
    header, sep, rest = result.partition("$$SOE")
    data, endmark, _ = rest.partition("$$EOE")
    if doc.get("error") or not sep or not endmark:
        msg = doc.get("error") or next((s.strip() for s in result.splitlines()
                                        if re.search(r"no ephemeris|no matches|no match found|no such", s, re.I)), "")
        boundary = re.search(r"No ephemeris for target[^\n]*?(after|prior to) A\.D\. (\d{4}-[A-Za-z]{3}-\d\d \d\d:\d\d:\d\d)(?:\.\d+)? UT", msg, re.I)
        if boundary:
            stamp = datetime.strptime(boundary[2].title(), "%Y-%b-%d %H:%M:%S").replace(tzinfo=timezone.utc)
            raise CoverageEdge(msg[:320], boundary[1].lower(), stamp.timestamp() * 1000)
        raise ChannelError("Horizons: " + (msg.strip()[:320] or f"No vector table for {target} in the requested window."))
    body_line = re.search(r"^Target body name:\s*(.+?)\s+\(" + re.escape(target) + r"\)", header, re.M)
    expected_center = "Moon (301)" if center == "moon" else "Earth (399)"
    if not body_line or not all(s in header for s in ("Center body name: " + expected_center, "Reference frame : ICRF",
            "Center-site name: BODY CENTER", "Output units    : KM-S", "GEOMETRIC cartesian states", "Calendar Date (UT")):
        raise ChannelError("Horizons returned an unexpected target, center, frame, time scale or unit.")
    packed = bytearray()
    rows = list(csv.reader(data.strip().splitlines()))
    if len(rows) != (end - start) // (step * 1000) + 1 or len(rows) < 2:
        raise ChannelError("Horizons did not return the complete requested time grid.")
    for i, row in enumerate(rows):
        epoch = (float(row[0]) - 2440587.5) * 86400000
        values = [float(x) for x in row[2:8]]
        if (not math.isfinite(epoch) or abs(epoch - (start + i * step * 1000)) > 2 or len(values) != 6
                or not all(map(math.isfinite, values)) or not any(values[:3])):
            raise ChannelError("Invalid sample or gap in the Horizons vector table.")
        packed.extend(struct.pack("<6d", *values))
    source = "horizons:" + target
    return {"id": target, "name": body_line[1].strip(), "retrieved": utc(),
            "track": {"center": center, "dtype": "f64", "segments": [{"t0_ms": start, "n": len(rows),
                      "step_s": step, "rv": base64.b64encode(packed).decode(), "src": source,
                      "quality": "agency", "join_before": "start"}]}}


class CoverageEdge(ChannelError):
    def __init__(self, message, side, ms):
        super().__init__("Horizons: " + message)
        self.side, self.ms = side, ms


def horizons(params):
    target, center = str(params.get("id", "")), params.get("center")
    start, end = params.get("start"), params.get("end")
    if (not re.fullmatch(r"-?[1-9][0-9]{0,8}", target) or center not in ("earth", "moon")
            or type(start) is not int or type(end) is not int or not 0 <= start < end <= 7258118400000
            or start % 60000 or end % 60000 or not 60000 <= end - start <= 45 * 86400000):
        raise ValueError("Invalid Horizons ID, center or time window.")
    # Five-minute sampling resolves lunar orbits and eccentric geocentric perigees.
    step = math.gcd(300, (end - start) // 1000)
    if (end - start) // (step * 1000) > 15000:
        raise ValueError("The requested time grid is too large.")
    if not SERIAL.acquire(blocking=False):
        raise ChannelError("A Horizons request is already running. Try again when it finishes.")
    try:
        for attempt in range(3):  # A mission may start and end within the displayed window.
            try:
                return vectors(target, center, start, end, step)
            except CoverageEdge as e:
                grid = step * 1000
                index = (e.ms - start) / grid
                a = start if e.side == "after" else start + math.ceil(index) * grid
                b = start + math.floor(index) * grid if e.side == "after" else end
                if attempt == 2 or not start <= a < b <= end or (a, b) == (start, end):
                    raise
                start, end = a, b
    finally:
        SERIAL.release()


def run_node(args, *, payload=None):
    node = shutil.which("node")
    if not node:
        raise ChannelError("The desktop package tools require Node.js.")
    try:
        result = subprocess.run([node,*args], input=payload, cwd=ROOT, capture_output=True, timeout=150,
                                creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
    except subprocess.TimeoutExpired as exc:
        raise ChannelError("The local package operation timed out.") from exc
    if result.returncode:
        raise ValueError("The local package validator or builder rejected the data.")


def install_catalog(info,folder,previous=None):
    with library.connection() as db:
        edition=json.loads(library.meta(db).get("edition","{}"))
        if edition.get("built") and info["built"] < edition["built"]:
            raise ChannelError("Publisher offered an older edition. The current local edition was retained.")
        if previous is None and edition.get("revision")==info["revision"] and library.meta(db).get("mapBuilt")==info["built"]:
            library.put(db,"edition",json.dumps(info))
            return
    with tempfile.TemporaryDirectory(dir=STORE) as temp:
        out=Path(temp)
        args=["scripts/build_site.mjs","--pack-only","--data",str(folder),"--out",str(out/"index.html")]
        if previous is None:
            with library.connection() as db:
                previous=out/"previous.zip"
                previous.write_bytes(db.execute("SELECT content FROM packages WHERE hash=?",
                                     (library.meta(db)["published"],)).fetchone()[0])
        args+=["--previous-package",str(previous)]
        tle=library.read_sidecar("seed","keeptrack-catalog.js")
        if tle:
            (out/"keeptrack-catalog.js").write_bytes(tle)
            args+=["--leo-catalog",str(out/"keeptrack-catalog.js")]
        run_node(args)
        library.commit_catalog((out/"orbitarium.zip").read_bytes(),folder,info)


@lru_cache(maxsize=1)
def desktop_shell(path, modified_ns, size):
    # The offline package is already in SQLite. Keep the shared UI and embedded configuration.
    html = path.read_bytes()
    html = re.sub(br'(<script id="offline" type="application/octet-stream">)[^<]*(</script>)', br'\1\2', html, count=1)
    return html.replace(b"<head>", b"<head><script>window.ORBITARIUM_DESKTOP=true;window.CLE_HELPER='http://127.0.0.1:8765';</script>", 1)


class Handler(BaseHTTPRequestHandler):
    def log_message(self, fmt, *args):
        if sys.stderr:
            super().log_message(fmt, *args)

    def reply(self, status, data, kind="application/json"):
        if kind == "application/json":
            data = json.dumps(data, separators=(",", ":")).encode()
        self.send_response(status)
        self.send_header("Content-Type", kind)
        self.send_header("Content-Length", str(len(data)))
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.end_headers()
        try:
            self.wfile.write(data)
        except (BrokenPipeError, ConnectionResetError, ConnectionAbortedError):
            pass

    def local(self):
        return self.headers.get("Host") == self.server.address

    def do_POST(self):
        if (not self.local() or self.headers.get("Origin") not in (None, "http://" + self.server.address)
                or self.headers.get("Sec-Fetch-Site") == "cross-site"):
            return self.reply(403, {"error": "Open the local desktop viewer to update its library."})
        try:
            size = int(self.headers.get("Content-Length", "0"))
            kind=self.headers.get_content_type()
            if self.path == "/api/library/package" and kind=="application/octet-stream":
                if not 0<size<=library.LIMIT: raise ValueError("Invalid package size.")
                blob=self.rfile.read(size)
                digest,_ = library.package_info(blob)
                run_node(["scripts/check_package.mjs"],payload=blob)
                from urllib.parse import unquote
                name=unquote(self.headers.get("X-Package-Name","Imported package"))[:200]
                return self.reply(200,library.select_package(blob,name,self.headers.get("X-Legacy-Migration")=="1",digest))
            if kind!="application/json":
                return self.reply(403,{"error":"JSON request required."})
            limit=library.LIMIT if self.path=="/api/library/records" else 1024
            if not 2 <= size <= limit:
                raise ValueError("Invalid request size.")
            params = json.loads(self.rfile.read(size))
            if not isinstance(params, dict):
                raise ValueError("Expected an object.")
            if self.path == "/api/library/records":
                return self.reply(200,library.add_records(params))
            if self.path == "/api/library/published":
                return self.reply(200,library.use_published())
            if self.path == "/api/library/missions":
                return self.reply(202,start_mission_refresh())
            if self.path == "/api/catalog":
                if not PUBLISH_LOCK.acquire(blocking=False):
                    raise ChannelError("A catalog download is already running.")
                try:
                    result = refresh_catalog(install_catalog)
                finally:
                    PUBLISH_LOCK.release()
            elif self.path == "/api/horizons":
                result = horizons(params)
            else:
                return self.reply(404, {"error": "Unknown data channel."})
        except ChannelError as e:
            return self.reply(502, {"error": str(e)})
        except (ValueError, KeyError, TypeError, IndexError, OverflowError) as e:
            return self.reply(400, {"error": f"Invalid request or provider response: {e}"})
        except (OSError, sqlite3.Error) as e:
            return self.reply(500, {"error": f"Could not store the catalog: {e}"})
        self.reply(200, result)

    def do_GET(self):
        if not self.local():
            return self.reply(403, {"error": "Invalid host."})
        path = urlsplit(self.path).path
        if path == "/api/library":
            return self.reply(200,library.snapshot(parse_qs(urlsplit(self.path).query).get("scope",[None])[0]))
        if path == "/api/library/arcs":
            scope=parse_qs(urlsplit(self.path).query).get("scope",[None])[0]
            return self.reply(200,library.snapshot(scope, tle=False)["arcs"])
        if path == "/api/library/tle":
            return self.reply(200,library.snapshot(arcs=False)["tle"])
        if path == "/api/library/status":
            return self.reply(200,library.status())
        if path == "/api/library/missions":
            with MISSION_LOCK:
                status = dict(mission_status)
            status["missionTimeSchema"] = 2
            status["retainsCatalogHistory"] = True
            return self.reply(200,status)
        digest=re.fullmatch(r"/api/library/packages/([0-9a-f]{64})",path)
        if digest:
            blob=library.read_package(digest[1])
            return self.reply(200,blob,"application/zip") if blob else self.reply(404,{"error":"Unknown package."})
        if path == "/api/version":
            return self.reply(200, {"viewer": "Orbitarium", "root": str(ROOT)})
        if path in ("/", "/index.html"):
            path = DIST / "index.html"
            info = path.stat()
            html = desktop_shell(path, info.st_mtime_ns, info.st_size)
            return self.reply(200, html, "text/html; charset=utf-8")
        if path == "/inspector.html" and (DIST / "inspector.html").is_file():
            html = (DIST / "inspector.html").read_text(encoding="utf-8")
            with library.connection() as db:
                info = json.loads(library.meta(db).get("edition","{}"))
            boot = "<script>window.ORBITARIUM_DESKTOP=true;window.CLE_HELPER='http://127.0.0.1:8765';"
            if info:
                base = "/online/" + info["revision"]
                html = html.replace('src="data/', f'src="{base}/').replace('window.CLE_DATA_BASE="data"', f'window.CLE_DATA_BASE="{base}"')
                boot += "window.ORBITARIUM_EDITION=" + json.dumps(info) + ";"
            return self.reply(200, html.replace("<head>", "<head>" + boot + "</script>", 1).encode(), "text/html; charset=utf-8")
        match = re.fullmatch(r"/(?:data|online/([0-9a-f]{64}))/(manifest\.js|core\.js|catalog\.js|targets-[a-z0-9-]+\.js)", path)
        if match:
            content = library.read_sidecar(match[1],match[2])
        elif path == "/orbitarium.zip":
            return self.reply(200,library.read_package(),"application/zip")
        elif path == "/keeptrack-catalog.js":
            content = library.read_sidecar("seed","keeptrack-catalog.js")
        else:
            content = None
        if content is None:
            return self.reply(404, {"error": "File not found."})
        self.reply(200,content,"text/javascript; charset=utf-8")


class DesktopServer(ThreadingHTTPServer):
    allow_reuse_address = False


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--open", action="store_true")
    parser.add_argument("--port", type=int, default=PORT)
    args = parser.parse_args()
    # During an upgrade an older viewer can still own the normal port. Keep it
    # running and open the SQLite-capable instance for this same workspace.
    for port in range(args.port,args.port+4):
        address = f"127.0.0.1:{port}"
        url = f"http://{address}/"
        try:
            server = DesktopServer(("127.0.0.1", port), Handler)
            break
        except OSError:
            if not args.open:
                raise
            with urlopen(url + "api/version", timeout=3) as r:
                if json.load(r) != {"viewer": "Orbitarium", "root": str(ROOT)}:
                    raise RuntimeError("The Orbitarium port is in use by another application.")
            try:
                with urlopen(url + "api/library/status", timeout=5) as r:
                    if "revision" not in json.load(r):
                        raise RuntimeError("The local database did not report its revision.")
                with urlopen(url + "api/library/missions", timeout=5) as r:
                    mission = json.load(r)
                    if "running" not in mission:
                        raise RuntimeError("The local mission refresh channel did not report its status.")
                    if mission.get("missionTimeSchema")!=2 or not mission.get("retainsCatalogHistory"):
                        continue
            except HTTPError as error:
                if error.code == 404:
                    continue
                raise
            webbrowser.open(url)
            return
    else:
        raise RuntimeError("No free port or current Orbitarium service was found.")
    library.seed(DIST,ROOT / "build" / "online")
    server.address = address
    if args.open:
        webbrowser.open(url)
    stop = threading.Event()
    threading.Thread(target=refresh_missions_hourly, args=(stop,), daemon=True).start()
    try:
        with server:
            server.serve_forever()
    finally:
        stop.set()


if __name__ == "__main__":
    main()
