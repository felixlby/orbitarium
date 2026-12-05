"""Export the selected SQLite catalog, including user imports, as a standalone orbitarium/1 ZIP."""
import argparse
import gzip
import hashlib
import io
import json
import os
import sys
import tempfile
import zipfile
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "src"))
from orbitarium import library
from orbitarium.desktop import run_node, sidecar


def epoch(line):
    year = int(line[18:20])
    return (1900 + year if year >= 57 else 2000 + year, float(line[20:32]))


def export_prediction_history(output,target=None):
    output=Path(output).resolve()
    output.parent.mkdir(parents=True,exist_ok=True)
    with tempfile.TemporaryDirectory(dir=output.parent) as tmp:
        temp=Path(tmp)/"forecast-history"
        with gzip.open(temp,"wt",encoding="utf-8") as file:
            for record in library.prediction_history(target=target):
                file.write(library.compact(record)+"\n")
        os.replace(temp,output)
    return output


def export_library(output):
    data = library.snapshot()
    with zipfile.ZipFile(io.BytesIO(library.read_package(data["active"]))) as base:
        members = {name: base.read(name) for name in base.namelist()}
    manifest = json.loads(members.pop("manifest.json"))
    catalog = json.loads(members["catalog.json"])
    targets = {row["id"]: row for row in catalog["targets"]}
    if data["scope"] == "published" and any(
        row["source"] == "catalog" and any(key not in row for key in ("obj_type", "sources", "links")) for row in targets.values()
    ):
        body = library.read_sidecar(None, "catalog.js")
        edition = sidecar(body, "catalog") if body else {}
        if edition.get("built_utc") == manifest["built"]:
            for entry in edition["targets"]:
                row = targets.get(entry["id"])
                if row:
                    for key in ("obj_type", "sources", "links"):
                        if row.get(key) is None and entry.get(key) is not None:
                            row[key] = entry[key]
    by_norad = {str(row["norad"]): row for row in targets.values() if row.get("norad")}
    documents = {}

    def document(name):
        if name not in documents:
            documents[name] = json.loads(members[name]) if name in members else {}
        return documents[name]

    def new_member(stem):
        name = stem + ".json"
        while name in members:
            stem += "-local"
            name = stem + ".json"
        return name

    tle_member = new_member("library-tle")
    for tle in data["tle"]:
        key = str(tle["catalogId"])
        row = by_norad.get(key) or {"id": "leo-" + key, "name": tle.get("name") or "NORAD " + key,
                                    "norad": key, "regime": "OTHER", "category": tle.get("category", "unknown")}
        orbit = row.get("orbit") or {}
        ref = orbit if orbit.get("kind") == "tle" else row.get("alternateTle")
        if ref and epoch(document(ref["file"])[ref["key"]][0]) >= epoch(tle["tle1"]):
            continue
        ref = {"kind": "tle", "file": tle_member, "key": key}
        if tle.get("origin"):
            ref["origin"] = tle["origin"]
        document(tle_member)[key] = [tle["tle1"], tle["tle2"]]
        if orbit.get("kind") == "samples":
            row["alternateTle"] = ref
        else:
            row.update(source="keeptrack", orbit=ref)
        targets[row["id"]] = row

    arc_member = new_member("library-tracks")
    for index, arc in enumerate(data["arcs"]):
        row = targets.get(arc["id"]) or {"id": arc["id"], "name": arc["name"], "regime": "OTHER"}
        orbit = row.get("orbit") or {}
        if orbit.get("kind") == "samples":
            # A release used to seed a hosted runner can already contain this daily solution.
            refs=[orbit,*row.get("priorSampleOrbits",[])]
            if any(document(ref["file"])[ref["key"]] == arc["track"] for ref in refs):
                continue
            row.setdefault("priorSampleOrbits", []).append(orbit)
        elif orbit.get("kind") == "tle":
            row["alternateTle"] = orbit
        key = str(index)
        document(arc_member)[key] = arc["track"]
        source="mission" if row.get("source")=="mission" else arc["source"]
        ref={"kind":"samples","file":arc_member,"key":key}
        if arc.get("retrieved"):
            ref["retrievedUtc"]=arc["retrieved"]
        row.update(arc["metadata"], source=source, orbit=ref)
        if arc.get("retrieved"):
            row["retrieved"] = arc["retrieved"]
        targets[row["id"]] = row
    catalog["targets"] = list(targets.values())
    documents["catalog.json"] = catalog
    for name, doc in documents.items():
        members[name] = library.compact(doc).encode()
    manifest.update(packaged=library.now(), databaseUpdated=data["updated"], dataSource=data["source"])
    manifest["files"] = {name: {"bytes":len(value), "sha256":hashlib.sha256(value).hexdigest()} for name,value in members.items()}
    members["manifest.json"] = library.compact(manifest).encode()
    output = Path(output).resolve()
    output.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=output.parent) as tmp:
        candidate = Path(tmp) / "orbitarium.zip"
        with zipfile.ZipFile(candidate, "w", compression=zipfile.ZIP_DEFLATED, compresslevel=6) as archive:
            for name, value in members.items():
                archive.writestr(name, value)
        run_node(["scripts/check_package.mjs"], payload=candidate.read_bytes())
        os.replace(candidate, output)
    return output


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    modes=parser.add_mutually_exclusive_group()
    modes.add_argument("--out", type=Path, default=library.DATA / "exports/orbitarium.zip")
    modes.add_argument("--history-out",type=Path,help="Export archived sampled forecasts as gzip-compressed JSON Lines")
    parser.add_argument("--target",help="Limit a history export to one catalog target")
    args = parser.parse_args()
    if args.target and not args.history_out:
        parser.error("--target requires --history-out")
    library.seed(library.ROOT / "dist", library.ROOT / "build/online")
    print(export_prediction_history(args.history_out,args.target) if args.history_out else export_library(args.out))
