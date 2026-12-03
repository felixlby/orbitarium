"""Export the selected SQLite catalog, including user imports, as a standalone orbitarium/1 ZIP."""
import argparse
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
from orbitarium.desktop import run_node


def epoch(line):
    year = int(line[18:20])
    return (1900 + year if year >= 57 else 2000 + year, float(line[20:32]))


def export_library(output):
    data = library.snapshot()
    with zipfile.ZipFile(io.BytesIO(library.read_package(data["active"]))) as base:
        members = {name: base.read(name) for name in base.namelist()}
    manifest = json.loads(members.pop("manifest.json"))
    catalog = json.loads(members["catalog.json"])
    targets = {row["id"]: row for row in catalog["targets"]}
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
            # A seeded package may already contain this exact solution.
            if document(orbit["file"])[orbit["key"]] == arc["track"]:
                continue
            row.setdefault("priorSampleOrbits", []).append(orbit)
        elif orbit.get("kind") == "tle":
            row["alternateTle"] = orbit
        key = str(index)
        document(arc_member)[key] = arc["track"]
        row.update(arc["metadata"], source=arc["source"], orbit={"kind":"samples", "file":arc_member, "key":key})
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
    parser.add_argument("--out", type=Path, default=library.DATA / "exports/orbitarium.zip")
    args = parser.parse_args()
    library.seed(library.ROOT / "dist", library.ROOT / "build/online")
    print(export_library(args.out))
