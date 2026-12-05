"""Transactional local orbital library. Dist artifacts are read once, when seeding an empty library."""
import base64
import calendar
import hashlib
import io
import json
import math
import re
import sqlite3
import struct
import zipfile
import zlib
from contextlib import contextmanager
from datetime import datetime, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
DATA = ROOT / "data"
LIMIT = 192 * 1024 * 1024


def now():
    return datetime.now(timezone.utc).isoformat(timespec="milliseconds").replace("+00:00", "Z")


def compact(record):
    return json.dumps(record, separators=(",", ":"), ensure_ascii=False, allow_nan=False)


@contextmanager
def connection():
    DATA.mkdir(parents=True, exist_ok=True)
    db = sqlite3.connect(DATA / "orbits.sqlite3", timeout=30)
    try:
        with db:
            yield db
    finally:
        db.close()


def meta(db):
    return dict(db.execute("SELECT key,value FROM metadata"))


def put(db, key, value):
    db.execute("INSERT OR REPLACE INTO metadata VALUES (?,?)", (key,value))


def changed(db, source, stamp=None):
    db.execute("UPDATE metadata SET value=CAST(value AS INTEGER)+1 WHERE key='revision'")
    put(db,"updated",stamp or now())
    put(db,"source",source)


def package_info(blob):
    try:
        with zipfile.ZipFile(io.BytesIO(blob)) as archive:
            files = archive.infolist()
            if len(files)>512 or sum(f.file_size for f in files)>LIMIT or len({f.filename for f in files})!=len(files):
                raise ValueError("Oversized or duplicate package members")
            manifest=json.loads(archive.read("manifest.json"))
            if manifest.get("schema")!="orbitarium/1" or set(archive.namelist())!=set(manifest["files"])|{"manifest.json"}:
                raise ValueError("Invalid package manifest")
            for f, record in manifest["files"].items():
                if not re.fullmatch(r"[A-Za-z0-9_-]+\.json", f):
                    raise ValueError("Invalid package member")
                data=archive.read(f)
                if record["bytes"]!=len(data) or record["sha256"]!=hashlib.sha256(data).hexdigest():
                    raise ValueError("Package checksum mismatch")
            if not {"catalog.json","context.json"}<=set(manifest["files"]):
                raise ValueError("Missing package catalog or context")
            return hashlib.sha256(blob).hexdigest(),manifest
    except (zipfile.BadZipFile,KeyError,UnicodeError) as e:
        raise ValueError("Invalid orbital package") from e


def save_package(db,blob,digest,name):
    db.execute("INSERT OR IGNORE INTO packages VALUES (?,?,?)",(digest,name,blob))


LEGACY_MISSION_PROVIDERS = {
    "NASA SSCWeb", "NASA SPDF", "NASA FDF via ESA SPICE", "NASA/STScI MAST",
    "NASA/ESA SOHO", "ESA SPICE", "NOAA SWPC",
}
TIME_KEYS = ("publishedUtc","fileModifiedUtc","observationCutoffUtc","coverageStartUtc","coverageEndUtc",
             "reconstructedThroughUtc","predictionThroughUtc","retrievedUtc")


def calibrated_product(product, source, retrieved):
    if product.get("timeSchema") == 2:
        return product
    old_fetcher = isinstance(source,str) and source.removeprefix("mission:") in LEGACY_MISSION_PROVIDERS
    return {**product, "timeSchema": 2,
            "publishedUtc": None if old_fetcher else product.get("publishedUtc"),
            "fileModifiedUtc": product.get("publishedUtc") if old_fetcher else None,
            "observationCutoffUtc": None, "coverageStartUtc": None,
            "coverageEndUtc": product.get("predictionThroughUtc") or product.get("reconstructedThroughUtc"),
            "retrievedUtc": retrieved}


def archive_forecast(db, scope, row):
    """Persist the original samples. Re-fetches of the same version keep their first retrieval."""
    segments = row["track"]["segments"]
    predictions = [s for s in segments if s["product"]["kind"] == "prediction"]
    if not predictions:
        return None
    # Keep immutable input values including sample grids, provider timestamps and byte digests.
    # The retrieval time can change on every poll without the product itself changing.
    stable = [{**s, "product": {k:v for k,v in s["product"].items() if k!="retrievedUtc"}} for s in segments]
    canonical = {"center":row["track"]["center"],"dtype":row["track"]["dtype"],"segments":stable}
    digest = hashlib.sha256(json.dumps(canonical,sort_keys=True,separators=(",",":")).encode()).hexdigest()
    key = scope,row["id"],digest
    prior = db.execute("SELECT first_retrieved FROM prediction_archive WHERE scope=? AND target=? AND digest=?",key).fetchone()
    if prior:
        return prior[0]
    retrieved = row.get("retrieved") or predictions[0]["product"].get("retrievedUtc")
    db.execute("""INSERT INTO prediction_archive(scope,target,digest,first_retrieved,start_ms,end_ms,record)
                VALUES (?,?,?,?,?,?,?)""", (*key,retrieved,predictions[0]["t0_ms"],
                max(s["t0_ms"]+(s["n"]-1)*s["step_s"]*1000 for s in predictions),
                zlib.compress(compact(row).encode(),3)))
    return retrieved


def prediction_history(scope=None, target=None):
    """Iterate archived sampled forecasts separately from the live map snapshot."""
    with connection() as db:
        db.execute("BEGIN")
        selected = scope or meta(db)["scope"]
        sql = "SELECT digest,record FROM prediction_archive WHERE scope=?"
        params = [selected]
        if target:
            sql += " AND target=?"
            params.append(target)
        for digest, record in db.execute(sql+" ORDER BY julianday(first_retrieved),digest",params):
            yield {"archiveSha256":digest,"scope":selected,"arc":json.loads(zlib.decompress(record))}


def migrate_mission_times(db):
    if db.execute("SELECT 1 FROM metadata WHERE key='missionTimeSchema' AND value='2'").fetchone():
        return
    touched = False
    for seq,scope,raw in db.execute("SELECT seq,scope,record FROM arcs WHERE provider='mission' ORDER BY seq"):
        row = json.loads(raw)
        for seg in row["track"]["segments"]:
            seg["product"] = calibrated_product(seg["product"],seg["src"],row.get("retrieved"))
        archive_forecast(db,scope,row)
        db.execute("UPDATE arcs SET record=? WHERE seq=?", (compact(row),seq))
        touched = True
    put(db,"missionTimeSchema","2")
    if touched:
        db.execute("UPDATE metadata SET value=CAST(value AS INTEGER)+1 WHERE key='revision'")


def seed(dist,legacy):
    with connection() as db:
        db.execute("PRAGMA journal_mode=WAL")
        db.executescript("""
            CREATE TABLE IF NOT EXISTS metadata(key TEXT PRIMARY KEY,value TEXT NOT NULL);
            CREATE TABLE IF NOT EXISTS packages(hash TEXT PRIMARY KEY,name TEXT NOT NULL,content BLOB NOT NULL);
            CREATE TABLE IF NOT EXISTS tle(norad TEXT PRIMARY KEY,epoch REAL NOT NULL,record TEXT NOT NULL);
            CREATE TABLE IF NOT EXISTS arcs(seq INTEGER PRIMARY KEY AUTOINCREMENT,scope TEXT NOT NULL,target TEXT NOT NULL,
                provider TEXT NOT NULL,coverage TEXT NOT NULL,record TEXT NOT NULL,
                UNIQUE(scope,target,provider,coverage));
            CREATE TABLE IF NOT EXISTS sidecars(revision TEXT, name TEXT, content BLOB NOT NULL, PRIMARY KEY(revision,name));
            CREATE TABLE IF NOT EXISTS prediction_archive(seq INTEGER PRIMARY KEY,scope TEXT NOT NULL,target TEXT NOT NULL,
                digest TEXT NOT NULL,first_retrieved TEXT,start_ms REAL NOT NULL,end_ms REAL NOT NULL,record BLOB NOT NULL,
                UNIQUE(scope,target,digest));
        """)
        db.execute("BEGIN IMMEDIATE")
        migrate_mission_times(db)
        if db.execute("SELECT 1 FROM metadata WHERE key='active'").fetchone():
            return
        blob=(dist/"orbitarium.zip").read_bytes()
        digest,manifest=package_info(blob)
        save_package(db,blob,digest,"Published catalog")
        put(db,"active",digest); put(db,"published",digest); put(db,"scope","published")
        put(db,"revision","0"); changed(db,"Published catalog",manifest.get("packaged") or manifest["built"])
        put(db,"mapBuilt",manifest["built"])
        active_file=legacy/"active.json"
        folder = dist / "data"
        checked = None
        if active_file.is_file():
            info = json.loads(active_file.read_bytes())
            revision = info.get("revision", "")
            if re.fullmatch("[0-9a-f]{64}", revision) and (legacy / revision / "manifest.js").is_file():
                folder = legacy / revision
                checked = info.get("checked")
        if (folder / "manifest.js").is_file():
            raw = (folder / "manifest.js").read_bytes()
            prefix = b'CLE.register("manifest",'
            if not raw.strip().startswith(prefix) or not raw.strip().endswith(b");"):
                raise ValueError("Invalid Inspector manifest")
            published = json.loads(raw.strip()[len(prefix):-2])
            info = {"revision": hashlib.sha256(raw).hexdigest(), "built": published["built_utc"],
                    "checked": checked or manifest.get("packaged")}
            save_sidecars(db, folder, info)
        source=dist/"keeptrack-catalog.js"
        if source.is_file():
            db.execute("INSERT OR REPLACE INTO sidecars VALUES ('seed','keeptrack-catalog.js',?)",(source.read_bytes(),))
        snapshot=legacy.parent/"neocp-refresh.json"
        if snapshot.is_file():
            for key,item in json.loads(snapshot.read_bytes()).get("results",{}).items():
                if item.get("ok") and item.get("object",{}).get("track"):
                    obj=item["object"]
                    arc={"id":"req-"+key,"name":key,"source":"request","track":obj["track"],
                         "metadata":{"regime":obj.get("catalog",{}).get("regime","NEOCP_GEO")},
                         "retrieved":item.get("built_utc"),
                         "details":{k:v for k,v in obj.items() if k!="track"}}
                    write_arc(db,"published",arc)


def save_sidecars(db,folder,info):
    revision=info["revision"]
    if not re.fullmatch("[0-9a-f]{64}",revision):
        raise ValueError("Invalid catalog revision")
    manifest = (folder / "manifest.js").read_bytes()
    if hashlib.sha256(manifest).hexdigest() != revision:
        raise ValueError("Catalog revision does not match the manifest")
    listing = json.loads(manifest.strip()[len(b'CLE.register("manifest",'):-2])["files"]
    if not {"core.js", "catalog.js"} <= listing.keys():
        raise ValueError("Incomplete catalog manifest")
    for name, record in listing.items():
        if not re.fullmatch(r"(?:core|catalog|targets-[a-z0-9-]+)\.js", name):
            raise ValueError("Invalid sidecar name")
        body = (folder / name).read_bytes()
        if len(body) != record["bytes"] or hashlib.sha256(body).hexdigest() != record["sha256"]:
            raise ValueError("Corrupt catalog file: " + name)
        db.execute("INSERT OR IGNORE INTO sidecars VALUES (?,?,?)", (revision, name, body))
    db.execute("INSERT OR IGNORE INTO sidecars VALUES (?,?,?)", (revision, "manifest.js", manifest))
    put(db,"edition",compact(info))


def commit_catalog(blob,folder,info,*,previous_digest=None):
    digest,_=package_info(blob)
    with connection() as db:
        db.execute("BEGIN IMMEDIATE")
        if previous_digest is not None and meta(db)["published"]!=previous_digest:
            raise ValueError("The published catalog changed during preparation. Retry against the current edition.")
        save_sidecars(db,folder,info)
        save_package(db,blob,digest,"Published catalog")
        put(db,"published",digest)
        put(db,"mapBuilt",info["built"])
        if meta(db)["scope"]=="published":
            put(db,"active",digest)
        changed(db,"Cislunar Eye")


def read_sidecar(revision,name):
    with connection() as db:
        if revision is None:
            revision=json.loads(meta(db).get("edition","{}")).get("revision")
        row=db.execute("SELECT content FROM sidecars WHERE revision=? AND name=?",(revision,name)).fetchone()
        return row[0] if row else None


def read_package(digest=None):
    with connection() as db:
        row=db.execute("SELECT content FROM packages WHERE hash=?",(digest or meta(db)["active"],)).fetchone()
        return row[0] if row else None


def state(db):
    values=meta(db)
    name=db.execute("SELECT name FROM packages WHERE hash=?",(values["active"],)).fetchone()[0]
    return {**{k:values[k] for k in ("active","scope","updated","source","revision")},"name":name}


def snapshot(scope=None, *, tle=True, arcs=True):
    with connection() as db:
        db.execute("BEGIN")
        result=state(db)
        if tle: result["tle"]=[json.loads(row[0]) for row in db.execute("SELECT record FROM tle")]
        if arcs: result["arcs"]=[json.loads(row[0]) for row in db.execute("SELECT record FROM arcs WHERE scope=? ORDER BY seq",(scope or result["scope"],))]
        return result


def status():
    with connection() as db:
        db.execute("BEGIN")
        return state(db)


def select_package(blob,name,legacy=False,digest=None):
    if digest is None:
        digest,_=package_info(blob)
    with connection() as db:
        db.execute("BEGIN IMMEDIATE")
        save_package(db,blob,digest,name)
        values = meta(db)
        if (not legacy or "importedPackage" not in values) and (values["active"], values["scope"]) != (digest, digest):
            put(db,"active",digest); put(db,"scope",digest); changed(db,name)
        put(db,"importedPackage","1")
        return state(db)


def use_published():
    with connection() as db:
        db.execute("BEGIN IMMEDIATE")
        values = meta(db)
        if values["scope"] != "published":
            put(db, "active", values["published"])
            put(db, "scope", "published")
            changed(db, "Published catalog")
        put(db, "importedPackage", "1")
        return state(db)


def write_tles(db,rows):
    if not isinstance(rows,list) or len(rows)>200000: raise ValueError("Invalid TLE list")
    prepared=[]
    alphabet="0123456789ABCDEFGHJKLMNPQRSTUVWXYZ"
    for row in rows:
        if not isinstance(row, dict): raise ValueError("Invalid TLE record")
        a,b=row["tle1"],row["tle2"]
        if len(a)!=69 or len(b)!=69 or not a.startswith("1 ") or not b.startswith("2 ") or a[2:7]!=b[2:7]:
            raise ValueError("Invalid TLE lines")
        if any((sum(int(c) for c in line[:68] if c.isdigit())+line[:68].count("-"))%10!=int(line[-1]) for line in (a,b)):
            raise ValueError("Invalid TLE checksum")
        code=a[2:7].strip().zfill(5)
        norad=str(alphabet.index(code[0])*10000+int(code[1:]))
        if norad!=str(row["catalogId"]): raise ValueError("TLE catalog ID mismatch")
        yy=int(a[18:20]); doy=float(a[20:32])
        year = 1900 + yy if yy >= 57 else 2000 + yy
        if not 1 <= doy < 366 + calendar.isleap(year): raise ValueError("Invalid TLE epoch")
        if not (b[26:33].isdigit() and 0 <= float(b[8:16]) <= 180 and float(b[52:63]) > 0
                and all(0 <= float(b[lo:hi]) <= 360 for lo, hi in ((17,25),(34,42),(43,51)))):
            raise ValueError("Invalid TLE orbital elements")
        if any(not isinstance(row[k], str) or len(row[k]) > 500 for k in ("name", "origin", "category") if k in row):
            raise ValueError("Invalid TLE metadata")
        epoch=year*1000+doy
        row={**row,"catalogId":norad}
        record={k:row[k] for k in ("catalogId","name","category","origin","tle1","tle2") if k in row}
        prepared.append((norad,epoch,compact(record)))
    before=db.total_changes
    db.executemany("""INSERT INTO tle VALUES (?,?,?) ON CONFLICT(norad) DO UPDATE SET
        epoch=excluded.epoch,record=excluded.record WHERE excluded.epoch>tle.epoch""",prepared)
    return db.total_changes!=before


def write_arc(db,scope,row):
    if not isinstance(row, dict) or not isinstance(row.get("track"), dict):
        raise ValueError("Invalid trajectory record")
    metadata = row.get("metadata", {})
    if (not isinstance(metadata, dict) or metadata.keys() - {"regime", "ssc_id", "horizons_id"}
            or any(not isinstance(v,str) or len(v)>500 for v in metadata.values())):
        raise ValueError("Invalid trajectory identity")
    row = {**row, "metadata":metadata}
    window = row.get("inspectorWindow")
    if window is not None and (not isinstance(window,list) or len(window)!=2
            or not all(isinstance(v,(int,float)) and math.isfinite(v) for v in window) or window[0]>=window[1]):
        raise ValueError("Invalid Inspector window")
    track=row["track"]
    if track.get("center") not in ("moon","earth") or track.get("dtype") not in ("f32","f64"):
        raise ValueError("Invalid trajectory frame or precision")
    if row["source"] not in ("sscweb","request","horizons","mission") or not all(isinstance(row.get(k),str) and 0<len(row[k])<=500 for k in ("id","name")):
        raise ValueError("Invalid target")
    segments=track["segments"]
    if not isinstance(segments,list) or not segments or len(segments)>50000: raise ValueError("Invalid segments")
    if row["source"]=="mission":
        segments=[dict(s) for s in segments]
        row={**row,"track":{**track,"segments":segments}}
    intervals=[]; products=[]; fmt="d" if track["dtype"]=="f64" else "f"; width=struct.calcsize(fmt)
    for seg in segments:
        n,step,start=seg["n"],seg["step_s"],seg["t0_ms"]
        if type(n)!=int or not 2<=n<=LIMIT//(width*6) or not math.isfinite(step) or step<=0 or not math.isfinite(start+(n-1)*step*1000): raise ValueError("Invalid grid")
        rv=base64.b64decode(seg["rv"],validate=True)
        if len(rv)!=n*6*width or any(not math.isfinite(v) for v, in struct.iter_unpack("<"+fmt,rv)): raise ValueError("Invalid trajectory values")
        if seg.get("sigma_km") is not None:
            sigma = base64.b64decode(seg["sigma_km"],validate=True)
            if len(sigma)!=n*4 or any(not math.isfinite(v) or v<0 for v, in struct.iter_unpack("<f",sigma)):
                raise ValueError("Invalid trajectory uncertainty")
        if intervals and start<intervals[-1][1]-1: raise ValueError("Overlapping trajectory grid")
        end=start+(n-1)*step*1000
        intervals.append((start,end))
        if row["source"]=="mission":
            product=seg.get("product")
            if (not isinstance(product,dict) or not {"kind","id","url"}<=product.keys() or
                product.keys()-{"kind","id","url","timeSchema","contentSha256","hashBasis",*TIME_KEYS} or
                product["kind"] not in ("reconstructed","final","prediction","operational")):
                raise ValueError("Invalid mission ephemeris product")
            if not all(isinstance(product[k],str) and 0<len(product[k])<=500 for k in ("id","url")):
                raise ValueError("Invalid mission ephemeris identity")
            if product.get("contentSha256") is not None and not re.fullmatch("[0-9a-f]{64}",str(product["contentSha256"])):
                raise ValueError("Invalid source content checksum")
            product=calibrated_product(product,seg.get("src",""),row.get("retrieved"))
            seg["product"]=product
            for key in TIME_KEYS:
                value=product.get(key)
                if value is not None and (not isinstance(value,str) or not value.endswith("Z")):
                    raise ValueError("Expected a mission product time in UTC")
                if value is not None:
                    parsed=datetime.fromisoformat(value)
                    if key in ("coverageEndUtc","predictionThroughUtc","reconstructedThroughUtc") and parsed.timestamp()*1000 < end-1:
                        raise ValueError("Samples extend past the mission product coverage")
                    if key=="coverageStartUtc" and parsed.timestamp()*1000 > start+1:
                        raise ValueError("Samples precede the mission product coverage")
            products.append((product["kind"],seg.get("src")))
    coverage=compact([row.get("inspectorWindow"),intervals,*([products] if products else [])])
    if products:
        first=archive_forecast(db,scope,row)
        if first and row.get("retrieved")!=first:
            row={**row,"retrieved":first}
            for s in segments:
                s["product"]={**s["product"],"retrievedUtc":first}
    encoded=compact(row)
    args=(scope,row["id"],row["source"],coverage)
    old=db.execute("SELECT record FROM arcs WHERE scope=? AND target=? AND provider=? AND coverage=?",args).fetchone()
    if old:
        previous = json.loads(old[0])
        def comparable(record):
            stable = {k:v for k,v in record.items() if k!="retrieved"}
            if products:
                stable["track"] = {**record["track"],"segments":[
                    {**s,"product":{k:v for k,v in s["product"].items() if k!="retrievedUtc"}}
                    for s in record["track"]["segments"]]}
            return stable
        if comparable(previous)==comparable(row):
            return False
        def version_time(p):
            value=p.get("publishedUtc") or p.get("fileModifiedUtc") or p.get("retrievedUtc")
            return datetime.fromisoformat(value).timestamp() if value else float("-inf")
        if products and any(version_time(new["product"]) < version_time(prior["product"])
                            for new,prior in zip(segments,previous["track"]["segments"])):
            return False
        if previous.get("retrieved") and row.get("retrieved") and (
            not products or all(version_time(n["product"])==version_time(p["product"])
                                for n,p in zip(segments,previous["track"]["segments"]))):
            if datetime.fromisoformat(row["retrieved"].replace("Z","+00:00")) < datetime.fromisoformat(previous["retrieved"].replace("Z","+00:00")):
                return False
    db.execute("INSERT OR REPLACE INTO arcs(scope,target,provider,coverage,record) VALUES (?,?,?,?,?)",(*args,encoded))
    return True


def mission_inventory():
    with connection() as db:
        return json.loads(meta(db).get("missionInventory","{}"))


def add_records(params, *, mission_listing=None):
    with connection() as db:
        db.execute("BEGIN IMMEDIATE")
        scope=params.get("scope",meta(db)["scope"])
        if not isinstance(scope,str) or scope!="published" and not re.fullmatch("[a-f0-9]{64}",scope): raise ValueError("Invalid package identifier")
        modified=write_tles(db,params.get("tle",[]))
        arcs=params.get("arcs",[])
        if not isinstance(arcs,list) or len(arcs)>50000: raise ValueError("Invalid trajectory list")
        for row in arcs:
            modified=write_arc(db,scope,row) or modified
        if mission_listing:
            prior=json.loads(meta(db).get("missionInventory","{}"))
            for feed,names in mission_listing.items():
                prior[feed]=sorted(set(prior.get(feed,[])).union(names))
            put(db,"missionInventory",compact(prior))
        if modified:
            changed(db,str(params.get("source","Local import"))[:200])
        return state(db)
