"""Build the shared public OMM mirror for static browsers using only public feeds."""
import argparse
import csv
import gzip
import hashlib
import io
import json
import math
from datetime import datetime, timezone
from pathlib import Path
from urllib.request import Request, urlopen
from zipfile import ZipFile

SITE = "https://felixlby.github.io/orbitarium/"
DIRECTORY = "https://celestrak.org/NORAD/elements/jsonDir.php"
ACTIVE = "https://celestrak.org/NORAD/elements/gp.php?GROUP=active&FORMAT=json"
SATCHECKER = "https://satchecker.cps.iau.org/tools/omms-at-epoch/?format=zip"
FIELDS = "MEAN_MOTION ECCENTRICITY INCLINATION RA_OF_ASC_NODE ARG_OF_PERICENTER MEAN_ANOMALY BSTAR MEAN_MOTION_DOT MEAN_MOTION_DDOT".split()


def fetch(url):
    req = Request(url, headers={"User-Agent": "Orbitarium/1.0 (+https://github.com/felixlby/orbitarium)"})
    with urlopen(req, timeout=90) as response:
        data = response.read(64_000_001)
    if len(data) > 64_000_000:
        raise ValueError("Catalog response exceeds limit")
    return data


def refresh(folder):
    records, stamps = {}, {}
    previous_hash = previous_update = None
    try:
        old = json.loads(fetch(SITE + "catalog-meta.json"))
        packed = fetch(SITE + "elements.bin?v=" + old["sha256"])
        if hashlib.sha256(packed).hexdigest() != old["sha256"]:
            raise ValueError("Previous edition checksum mismatch")
        for row in json.loads(gzip.decompress(packed)):
            records[int(row["NORAD_CAT_ID"])] = row
        stamps.update(old["sources"])
        previous_hash, previous_update = old['sha256'], old.get('updated')
    except Exception as exc:
        print("Previous edition unavailable:",exc,flush=True)

    def merge(incoming, provider):
        valid = []
        for raw in incoming:
            try:
                if str(raw.get("EPHEMERIS_TYPE",0)) not in ("", "0", "2", "3") or any(
                    raw.get(k) and raw[k].upper()!=v for k,v in
                    (("MEAN_ELEMENT_THEORY","SGP4"),("REF_FRAME","TEME"),("TIME_SYSTEM","UTC"),("CENTER_NAME","EARTH"))
                ):
                    continue
                row = {key:float(raw[key]) for key in FIELDS}
                ident = int(raw["NORAD_CAT_ID"])
                epoch = datetime.fromisoformat(raw["EPOCH"].rstrip("Z")).isoformat(timespec="microseconds")
                if ident <= 0 or not all(map(math.isfinite,row.values())) or not 0 <= row["ECCENTRICITY"] < 1 or row["MEAN_MOTION"] <= 0:
                    continue
                row.update(NORAD_CAT_ID=ident, EPOCH=epoch, OBJECT_NAME=raw.get("OBJECT_NAME"), OBJECT_ID=raw.get("OBJECT_ID"),
                           provider=provider if provider=="CelesTrak" else "IAU SatChecker / "+(raw.get("data_source") or "OMM"))
                valid.append(row)
            except (KeyError, ValueError, TypeError):
                continue
        if not valid:
            raise ValueError("No valid OMM records")
        for row in valid:
            old = records.get(row["NORAD_CAT_ID"])
            if not old or row["EPOCH"] >= old["EPOCH"]:
                records[row["NORAD_CAT_ID"]] = row
        print(provider,len(valid),"valid records",flush=True)

    try:
        version = json.loads(fetch(DIRECTORY))[0]["FILE_MTIME"]
        if stamps.get("CelesTrak") != version:
            merge(json.loads(fetch(ACTIVE)),"CelesTrak")
            stamps["CelesTrak"] = version
    except Exception as exc:
        print("CelesTrak unavailable:",exc,flush=True)
    today = datetime.now(timezone.utc).date().isoformat()
    if stamps.get("IAU SatChecker") != today:
        try:
            with ZipFile(io.BytesIO(fetch(SATCHECKER))) as archive:
                if archive.getinfo("omm_data.csv").file_size > 100_000_000:
                    raise ValueError("Unexpected OMM table size")
                with archive.open("omm_data.csv") as table:
                    merge(csv.DictReader(io.TextIOWrapper(table,encoding="utf-8-sig")),"IAU SatChecker")
            stamps["IAU SatChecker"] = today
        except Exception as exc:
            print("IAU SatChecker unavailable:",exc,flush=True)
    if not records:
        raise RuntimeError("No shared mirror data available")
    folder.mkdir(parents=True,exist_ok=True)
    content = json.dumps(list(records.values()),ensure_ascii=False,separators=(",",":")).encode()
    packed = gzip.compress(content,compresslevel=6,mtime=0)
    (folder/"elements.bin").write_bytes(packed)
    meta = {"sha256":hashlib.sha256(packed).hexdigest(),"sources":stamps,"count":len(records)}
    meta["updated"] = previous_update if previous_update and previous_hash == meta["sha256"] else datetime.now(timezone.utc).isoformat(timespec="seconds")
    (folder/"catalog-meta.json").write_text(json.dumps(meta),encoding="utf8")
    write_starter(folder,records,meta)
    print(meta,flush=True)


def write_starter(folder,records,meta):
    # Put a few freshly mirrored objects in the first frame, even if upstreams later time out.
    starter = {"records":[records[n] for n in (25544,48274,20580,43013,25338,41866) if n in records],
               "updated":meta.get("updated"),"mirror":meta}
    index = folder/"index.html"
    if index.exists():
        html = index.read_text(encoding="utf8")
        prefix = '<script id="starter-elements" type="application/json">'
        start = html.index(prefix)+len(prefix)
        stop = html.index("</script>",start)
        payload = json.dumps(starter,ensure_ascii=True,separators=(",",":")).replace("<","\\u003c")
        index.write_text(html[:start]+payload+html[stop:],encoding="utf8")


if __name__ == "__main__":
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument("folder",type=Path)
    refresh(parser.parse_args().folder)
