"""Restore or checkpoint only public mission products in the Pages forecast-history branch."""
import argparse
import gzip
import hashlib
import io
import json
import re
import sys
import zipfile
from pathlib import Path

sys.path.insert(0,str(Path(__file__).resolve().parents[1]/"src"))
from orbitarium import library


def blob_path(folder, digest):
    if not re.fullmatch("[0-9a-f]{64}",digest):
        raise ValueError("Invalid forecast archive digest")
    return folder/"forecasts"/digest[:2]/(digest+".zlib")


def active_path(folder,target):
    if not re.fullmatch("[A-Za-z0-9_-]+",target):
        raise ValueError("Invalid public mission target")
    return folder/"current"/(target+".json.gz")


def seed_published_forecasts():
    """Archive forecasts shipped in the public release, including the first deployment."""
    with library.connection() as db, zipfile.ZipFile(io.BytesIO(library.read_package())) as package:
        db.execute("BEGIN IMMEDIATE")
        docs={}
        for row in json.loads(package.read("catalog.json"))["targets"]:
            if row.get("source")!="mission":
                continue
            refs=[*row.get("priorSampleOrbits",[]),row.get("orbit")]
            for ref in refs:
                if not ref or ref.get("kind")!="samples":
                    continue
                if ref["file"] not in docs:
                    docs[ref["file"]]=json.loads(package.read(ref["file"]))
                track=docs[ref["file"]][ref["key"]]
                steps=[]
                retrieved=ref.get("retrievedUtc") or (row.get("retrieved") if ref==row.get("orbit") else None)
                for seg in track["segments"]:
                    product=seg.get("product") or {}
                    if product.get("kind")!="prediction":
                        continue
                    src=track["srcs"][seg["src"]] if isinstance(seg.get("src"),int) else seg.get("src","")
                    calibrated=library.calibrated_product(product,src,retrieved)
                    steps.append({**seg,"src":src,"product":calibrated})
                if steps:
                    wire={"id":row["id"],"name":row["name"],"source":"mission","metadata":{},
                          "retrieved":steps[0]["product"].get("retrievedUtc") or retrieved,
                          "track":{"center":track["center"],"dtype":track["dtype"],"segments":steps}}
                    library.archive_forecast(db,"published",wire)


def restore(folder,history):
    index=folder/"index.json"
    if not index.exists():
        return
    listing=json.loads(index.read_text(encoding="utf8"))
    if listing["schema"]!=1:
        raise ValueError("Unknown forecast archive edition")
    if history:
        with library.connection() as db:
            for target,key,first,start,end,checksum in listing["history"]:
                raw=blob_path(folder,checksum).read_bytes()
                if hashlib.sha256(raw).hexdigest()!=checksum:
                    raise ValueError("Corrupt archived forecast: "+key)
                db.execute("""INSERT OR IGNORE INTO prediction_archive(scope,target,digest,first_retrieved,
                        start_ms,end_ms,record) VALUES ('published',?,?,?,?,?,?)""",(target,key,first,start,end,raw))
    for target,checksum in listing["active"].items():
        raw=active_path(folder,target).read_bytes()
        if hashlib.sha256(raw).hexdigest()!=checksum:
            raise ValueError("Corrupt current mission records: "+target)
        rows=json.loads(gzip.decompress(raw))
        if any(r["id"]!=target or r["source"]!="mission" for r in rows):
            raise ValueError("Invalid public mission records")
        library.add_records({"scope":"published","arcs":rows,"source":"Official mission ephemerides"})
    library.add_records({"scope":"published"},mission_listing=listing["inventory"])


def checkpoint(folder):
    active,history,groups={},[],{}
    with library.connection() as db:
        db.execute("BEGIN")
        for target,raw in db.execute("""SELECT target,record FROM arcs WHERE scope='published' AND provider='mission'
                ORDER BY target,seq"""):
            groups.setdefault(target,[]).append(json.loads(raw))
        for target,key,first,start,end,raw in db.execute("""SELECT target,digest,first_retrieved,start_ms,end_ms,record
                FROM prediction_archive WHERE scope='published' ORDER BY target,digest"""):
            checksum=hashlib.sha256(raw).hexdigest()
            path=blob_path(folder,checksum)
            if not path.exists():
                path.parent.mkdir(parents=True,exist_ok=True)
                path.write_bytes(raw)
            history.append([target,key,first,start,end,checksum])
        inventory=json.loads(library.meta(db).get("missionInventory","{}"))
    for target,rows in groups.items():
        path=active_path(folder,target)
        path.parent.mkdir(parents=True,exist_ok=True)
        raw=gzip.compress(library.compact(rows).encode(),compresslevel=6,mtime=0)
        path.write_bytes(raw)
        active[target]=hashlib.sha256(raw).hexdigest()
    folder.mkdir(parents=True,exist_ok=True)
    (folder/"index.json").write_text(library.compact({"schema":1,"history":history,"active":active,"inventory":inventory}),
                                     encoding="utf8")
    print(f"Checkpointed {len(history)} forecast arcs for {len(groups)} active mission targets")


if __name__=="__main__":
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument("action",choices=["restore","checkpoint"])
    parser.add_argument("folder",type=Path)
    parser.add_argument("--history",action="store_true",help="Restore prior forecasts before appending new versions")
    args=parser.parse_args()
    library.seed(library.ROOT/"dist",library.ROOT/"build/online")
    if args.action=="restore":
        restore(args.folder,args.history)
        if args.history:
            seed_published_forecasts()
    else:
        checkpoint(args.folder)
