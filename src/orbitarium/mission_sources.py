"""Download and sample the official products selected for the local orbit library."""
import base64
import hashlib
import json
import re
import ssl
import tempfile
import xml.etree.ElementTree as ET
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timezone
from email.utils import parsedate_to_datetime
from http.client import IncompleteRead
from pathlib import Path
from threading import Lock
from urllib.error import HTTPError
from urllib.parse import quote, urljoin
from urllib.request import Request, urlopen

import numpy as np
import truststore
from jplephem.daf import DAF
from skyfield.api import load

DAY = 86400
SSC = "https://sscweb.gsfc.nasa.gov/WS/sscr/2/"
SPDF = "https://spdf.gsfc.nasa.gov/pub/data/"
ESA = "https://spiftp.esac.esa.int/data/SPICE/"
MAST = "https://archive.stsci.edu/missions/tess/models/"
SOHO = "https://soho.nascom.nasa.gov/data/ancillary/orbit/spice/"
RTSW = "https://services.swpc.noaa.gov/json/rtsw/rtsw_ephemerides_1h.json"
UTC = timezone.utc
TLS = truststore.SSLContext(ssl.PROTOCOL_TLS_CLIENT)
NAMESPACE = {"s": "http://sscweb.gsfc.nasa.gov/schema"}
QUALITY = {"reconstructed": "ref", "prediction": "pred", "final": "archive", "operational": "operational"}
FRAME_BIAS = np.array([
    [0.9999999999999942, 7.078279477857337e-8, -8.056217380986972e-8],
    [-7.078279477857337e-8, 0.9999999999999969, -3.306041454222137e-8],
    [8.056217146976134e-8, 3.306040883980553e-8, 0.9999999999999922],
])


def stamp(seconds):
    return datetime.fromtimestamp(seconds, UTC).isoformat(timespec="milliseconds").replace("+00:00", "Z")


def epoch(value):
    return datetime.fromisoformat(value.replace("Z", "+00:00")).timestamp()


def file_modified(headers):
    modified = headers.get("Last-Modified")
    return stamp(parsedate_to_datetime(modified).timestamp()) if modified else None


def request(url, size, **headers):
    headers = {"User-Agent": "Orbitarium mission ephemeris client", "Accept-Encoding": "identity", **headers}
    for attempt in range(2):
        try:
            with urlopen(Request(url, headers=headers), timeout=16, context=TLS) as response:
                data = response.read(size + 1)
                if len(data) > size:
                    raise ValueError("Mission product exceeds the download limit")
                return data, response.headers
        except HTTPError as error:
            if attempt or error.code < 500:
                raise
        except (OSError, IncompleteRead):
            if attempt:
                raise


def links(url, pattern):
    data, _ = request(url, 4_000_000)
    return sorted({name for name in re.findall(r'href="([^"]+)"', data.decode("latin-1"))
                   if re.fullmatch(pattern, name)})


def mission_product(kind, name, url, modified, start, end, digest=None, basis=None):
    # Neither HTTP Last-Modified nor the end of a reconstructed arc is an OD data cutoff.
    return {"kind": kind, "id": name, "url": url, "timeSchema": 2, "publishedUtc": None,
            "fileModifiedUtc": modified, "observationCutoffUtc": None,
            "coverageStartUtc": stamp(start), "coverageEndUtc": stamp(end),
            "contentSha256": digest, "hashBasis": basis,
            "reconstructedThroughUtc": stamp(end) if kind in ("reconstructed", "final") else None,
            "predictionThroughUtc": stamp(end) if kind == "prediction" else None}


def arc(target, source, product, parts):
    from orbitarium.library import now
    retrieved = now()
    product = {**product, "retrievedUtc": retrieved}
    segments = []
    for times, states in parts:
        if len(times) < 2:
            continue
        if states.shape != (len(times), 6) or not np.isfinite(states).all():
            raise ValueError("Invalid ephemeris state")
        step = times[1] - times[0]
        if step <= 0 or not np.allclose(np.diff(times), step, atol=1e-5, rtol=0):
            raise ValueError("Irregular ephemeris segment")
        segments.append({
            "t0_ms": round(times[0] * 1000), "step_s": step, "n": len(times),
            "quality": QUALITY[product["kind"]], "src": "mission:" + source, "product": product,
            "rv": base64.b64encode(states.astype("<f8", copy=False).tobytes()).decode("ascii"),
            "join_before": "gap" if segments else "start",
        })
    if not segments:
        return None
    return {"id": target, "name": target, "source": "mission", "retrieved": retrieved,
            "track": {"center": "earth", "dtype": "f64", "segments": segments}}


def position_parts(times, positions, step, velocity=None):
    cuts = np.flatnonzero(~np.isclose(np.diff(times), step, atol=1e-5, rtol=0)) + 1
    for indices in np.split(np.arange(len(times)), cuts):
        if len(indices) >= 2:
            pos = positions[indices]
            vel = velocity[indices] if velocity is not None else np.gradient(
                pos, step, axis=0, edge_order=min(2, len(indices) - 1))
            yield times[indices], np.column_stack((pos, vel))


def imap_operational():
    from cle.context import Context
    from skyfield.framelib import ecliptic_frame

    body, headers = request(RTSW, 2_000_000)
    fields = ("x_gse", "y_gse", "z_gse")
    samples, conflicts = {}, set()
    for row in json.loads(body):
        if row["source"] != "IMAP" or any(row[k] is None for k in fields):
            continue
        time = epoch(row["time_tag"] + "Z")
        position = tuple(row[k] for k in fields)
        if time in samples and samples[time] != position:
            conflicts.add(time)
        samples[time] = position
    now = datetime.now(UTC).timestamp()
    times = np.array(sorted(t for t in samples.keys()-conflicts if t <= now))
    if len(times) < 2:
        return None
    ctx = Context()
    sun = ctx.sun_rv(times)[:, :3]
    x = sun / np.linalg.norm(sun, axis=1, keepdims=True)
    y = np.cross(ecliptic_frame.rotation_at(ctx.times(times))[2].T, x)
    y /= np.linalg.norm(y, axis=1, keepdims=True)
    z = np.cross(x, y)
    gse = np.array([samples[t] for t in times])
    positions = gse[:, [0]] * x + gse[:, [1]] * y + gse[:, [2]] * z
    product = mission_product("operational", "NOAA RTSW 1 h IMAP", RTSW, file_modified(headers), times[0], times[-1])
    return arc("imap", "NOAA SWPC", product, position_parts(times, positions, 3600))


def ssc_catalog():
    body, _ = request(SSC + "observatories", 2_000_000, Accept="application/xml")
    return {row.findtext("s:Id", namespaces=NAMESPACE): row
            for row in ET.fromstring(body).findall("s:Observatory", NAMESPACE)}


def ssc_arcs(target, code, kind, catalog, start, stop):
    row = catalog.get(code)
    if row is None:
        raise ValueError(f"SSCWeb product unavailable: {code}")
    begin, end = (epoch(row.findtext("s:" + f, namespaces=NAMESPACE)) for f in ("StartTime", "EndTime"))
    native = int(row.findtext("s:Resolution", namespaces=NAMESPACE))
    factor = max(1, (240 if target.startswith("artemis-") else 600) // native)
    if kind == "final":
        start, stop = begin, end
    else:
        start, stop = max(start, begin), min(stop, end)
    if stop <= start:
        return []
    endpoint = SSC + "locations/" + code + "/"
    query_time = lambda t: datetime.fromtimestamp(t, UTC).strftime("%Y%m%dT%H%M%SZ")
    url = endpoint + query_time(start) + "," + query_time(stop) + "/geij2000/?resolutionFactor=" + str(factor)
    body, headers = request(url, 8_000_000, Accept="application/xml")
    root = ET.fromstring(body)
    data = root.find(".//s:Data", NAMESPACE)
    if data is None or data.findtext("s:Id", namespaces=NAMESPACE).lower() != code.lower():
        raise ValueError(f"SSCWeb returned no samples for {code}")
    coord = data.find("s:Coordinates", NAMESPACE)
    if coord.findtext("s:CoordinateSystem", namespaces=NAMESPACE) != "GeiJ2000":
        raise ValueError("Unexpected SSCWeb frame")
    times = np.array([epoch(t.text) for t in data.findall("s:Time", NAMESPACE)])
    xyz = np.array([[float(x.text) for x in coord.findall("s:" + axis, NAMESPACE)] for axis in "XYZ"]).T
    if xyz.shape != (len(times), 3) or np.any(np.diff(times) <= 0):
        raise ValueError("Invalid SSCWeb ephemeris grid")
    if len(times)<2:
        return []
    # This product is the exact SSC query response. The listing bounds describe the
    # service's entire catalog, which can extend far beyond the returned trajectory.
    product = mission_product(kind, code, url, file_modified(headers), times[0], times[-1])
    return [arc(target, "NASA SSCWeb", product, position_parts(times, xyz, native * factor))]


def cdf_arcs(target, start, stop):
    from cdflib import CDF, cdfepoch

    wind = target == "wind"
    dataset = "wind/orbit/pre_or/" if wind else "dscovr/orbit/pre_or/"
    prefix = "wi_or_pre_" if wind else "dscovr_orbit_pre_"
    first = datetime.fromtimestamp(start, UTC).date()
    last = datetime.fromtimestamp(stop, UTC).date()
    selected = []
    for year in range(first.year, last.year + 1):
        suffix = dataset + str(year) + "/"
        try:
            base = SPDF + suffix
            names = links(base, prefix + r"\d{8}_v\d+\.cdf")
        except OSError:
            base = "https://cdaweb.gsfc.nasa.gov/pub/data/" + suffix
            names = links(base, prefix + r"\d{8}_v\d+\.cdf")
        for name in names:
            day, version = re.fullmatch(prefix + r"(\d{8})_v(\d+)\.cdf", name).groups()
            if first <= datetime.strptime(day, "%Y%m%d").date() <= last:
                selected.append((int(version), base + name))

    def load_cdf(item):
        _, url = item
        body, headers = request(url, 6_000_000)
        with tempfile.TemporaryDirectory() as temp:
            file = Path(temp) / url.rsplit("/", 1)[-1]
            file.write_bytes(body)
            cdf = CDF(file)
            try:
                if cdf.varattsget("GCI_POS")["UNITS"] != "km":
                    raise ValueError("Unexpected CDF position units")
                times = cdfepoch.to_datetime(cdf.varget("Epoch")).astype("datetime64[ms]").astype("int64") / 1000
                positions = cdf.varget("GCI_POS") @ FRAME_BIAS.T
            finally:
                del cdf
        step = 600 if wind else 60
        valid = np.isfinite(positions).all(axis=1) & (np.linalg.norm(positions, axis=1) < 1e8)
        if len(times) < 2 or np.any(np.diff(times) <= 0):
            raise ValueError("Invalid CDF epoch grid")
        product = mission_product("prediction", file.name, url, file_modified(headers), times[0], times[-1],
                                  hashlib.sha256(body).hexdigest(), "source-file")
        return arc(target, "NASA SPDF", product, position_parts(times[valid], positions[valid], step))

    records, errors = [], []
    with ThreadPoolExecutor(max_workers=4) as pool:
        jobs = [(item[1], pool.submit(load_cdf, item)) for item in sorted(selected)]
        for url, work in jobs:
            try:
                records.append(work.result())
            except (OSError, ValueError, KeyError) as error:
                errors.append(f"{url.rsplit('/', 1)[-1]}: {error}")
    if not selected:
        errors.append("No mission CDFs overlap the requested window")
    return records, errors


class RemoteKernel:
    """Expose an SPK's DAF records and original arrays through bounded HTTP ranges."""
    block = 65536

    def __init__(self, url):
        self.url, self.offset, self.length, self.modified = url, 0, None, None
        self.blocks = {}

    def seek(self, offset):
        self.offset = offset

    def fetch(self, first, last):
        headers = {"Range": f"bytes={first}-{last}"}
        if self.modified:
            headers["If-Range"] = self.modified
        body, response = request(self.url, last - first + 1, **headers)
        match = re.fullmatch(r"bytes (\d+)-(\d+)/(\d+)", response.get("Content-Range", ""))
        modified = response.get("Last-Modified")
        if (not match or (int(match[1]), int(match[2])) != (first, last) or len(body) != last - first + 1
                or self.length not in (None, int(match[3])) or self.modified not in (None, modified)):
            raise ValueError("The SPK changed or did not return the requested byte range")
        self.length, self.modified = int(match[3]), modified
        return body

    def read(self, size):
        first = self.offset
        self.offset += size
        block = first // self.block * self.block
        if self.offset > block + self.block:
            return self.fetch(first, self.offset - 1)
        if block not in self.blocks:
            end = block + self.block
            self.blocks[block] = self.fetch(block, min(end, self.length or end) - 1)
        return self.blocks[block][first - block:self.offset - block]


def spk_excerpt(url, target, first, last, output):
    remote = RemoteKernel(url)
    daf = DAF(remote)
    all_arcs = [(name, s) for name, s in daf.summaries() if s[2] == target and s[4] == 1]
    selected = [(name, s) for name, s in all_arcs if s[0] <= last and s[1] >= first]
    if not selected:
        return [], None, None, None
    if sum((s[-1] - s[-2] + 1) * 8 for _, s in selected) > 30_000_000:
        raise ValueError("The requested SPK arcs exceed the download limit")
    # Construct a local SPK with complete original arrays in the original segment order.
    def array(item):
        _, s = item
        return np.frombuffer(remote.fetch((s[-2] - 1) * 8, s[-1] * 8 - 1), dtype=daf.endian + "f8")
    with ThreadPoolExecutor(max_workers=4) as pool:
        arrays = list(pool.map(array, selected))
    with output.open("w+b") as file:
        file.write(daf.read_record(1) + b"\0" * 2048)
        file.flush()
        subset = DAF(file)
        subset.fward = subset.bward = 2
        subset.free = 385
        subset.write_file_record()
        for (name, s), values in zip(selected, arrays):
            subset.add_array(name, s, values)
        file.seek(0, 2)
        file.write(b"\0" * (-file.tell() % 1024))
    modified = file_modified({"Last-Modified": remote.modified})
    return [s for _, s in selected], min(s[0] for _, s in all_arcs), max(s[1] for _, s in all_arcs), modified


spice_lock = Lock()


def spk_arc(target, body, source, url, kind, start, stop):
    import spiceypy as spice
    from cle.context import KERNEL

    ts = load.timescale(builtin=True)
    step = 300 if target == "tess" else 900
    times = np.arange(-(-start // step) * step, stop + 1, step, dtype=float)
    days, seconds = np.divmod(times, DAY)
    t = ts.utc(1970, 1, 1 + days, 0, 0, seconds)
    et = (t.whole - 2451545 + t.tdb_fraction) * DAY
    with tempfile.TemporaryDirectory() as temp:
        file = Path(temp) / "mission.bsp"
        if target == "soho":
            binary, headers = request(url, 8_000_000)
            file.write_bytes(binary)
            with file.open("rb") as handle:
                bounds = [s for _, s in DAF(handle).summaries() if s[2] == body and s[4] == 1]
            end = max(s[1] for s in bounds)
            begin = min(s[0] for s in bounds)
            modified = file_modified(headers)
        else:
            bounds, begin, end, modified = spk_excerpt(url, body, et[0], et[-1], file)
            if not bounds:
                return None
        covered = np.logical_or.reduce([(et >= s[0]) & (et <= s[1]) for s in bounds])
        if covered.sum() < 2:
            return None
        digest = hashlib.sha256(file.read_bytes()).hexdigest()
        # CSPICE uses a process-wide kernel pool. Only the download runs in parallel.
        with spice_lock:
            spice.furnsh(str(KERNEL))
            try:
                spice.furnsh(str(file))
                states = np.array([spice.spkgeo(body, value, "J2000", 399)[0] for value in et[covered]])
            finally:
                spice.kclear()
    end_utc = ts.tdb_jd(2451545, end / DAY).utc_datetime().timestamp()
    begin_utc = ts.tdb_jd(2451545, begin / DAY).utc_datetime().timestamp()
    product = mission_product(kind, url.rsplit("/", 1)[-1], url, modified, begin_utc, end_utc,
                              digest, "source-file" if target=="soho" else "downloaded-spk-excerpt")
    return arc(target, source, product, position_parts(times[covered], states[:, :3], step, states[:, 3:]))


def spk_products(target, start, stop, known=None):
    if target == "jwst":
        base = ESA + "JWST/kernels/spk/"
        specs = [(r"jwst_rec_\d+_\d+_v\d+\.bsp", "reconstructed"),
                 (r"jwst_pre_\d+_\d+_v\d+\.bsp", "prediction")]
        body, source = -170, "NASA FDF via ESA SPICE"
    elif target == "tess":
        base = MAST
        specs = [(r"TESS_EPH_DEF_\d{7}_\d+\.bsp", "reconstructed"),
                 (r"TESS_EPH_PRE_\d{7}_\d+\.bsp", "prediction"),
                 (r"TESS_EPH_PRE_LONG_\d{7}_\d+\.bsp", "prediction")]
        body, source = -95, "NASA/STScI MAST"
    elif target == "soho":
        years = range(datetime.fromtimestamp(start, UTC).year, datetime.fromtimestamp(stop, UTC).year + 1)
        return [(-21, "NASA/ESA SOHO", SOHO + f"soho_{year}.bsp", "prediction") for year in years],{}
    else:
        base = ESA + target.upper() + "/kernels/spk/"
        specs = [(r"euclid_flp_\d+_\d+_\d+_v\d+\.bsp" if target == "euclid"
                  else r"smile_flp_em_\d+_\d+_v\d+\.bsp", "prediction")]
        body, source = (-680 if target == "euclid" else -463), "ESA SPICE"
    results, listing = [], {}
    for pattern, kind in specs:
        names = links(base, pattern)
        if not names:
            continue
        candidates=set(names[-(2 if target == "tess" and kind == "reconstructed" else 1):])
        if kind=="prediction":
            feed=target+"/"+pattern
            if feed in (known or {}):
                candidates.update(set(names)-set(known[feed]))
            listing[feed]=names
        for name in sorted(candidates):
            results.append((body, source, urljoin(base, quote(name)), kind))
    return results,listing
