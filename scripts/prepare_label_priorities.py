"""Build the country-independent mission index from McDowell's two GCAT Standard Payload Catalog TSVs."""
import argparse
import csv
import json
import re
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
SOURCE = "https://planet4589.org/space/gcat/tsv/cat/"
STATION_PROGRAMS = {"DOS", "Almaz", "TsM", "TsM-e", "ISS Node", "ISS Module", "Tiangong"}
MISSIONS = {"AST": "astronomy", "NAV": "navigation", "COM": "communications", "MET": "weather", "MET-RO": "weather"}


def build(paths):
    groups = {key: set() for key in ("station", *dict.fromkeys(MISSIONS.values()))}
    editions = {}
    for path in paths:
        with path.open(encoding="utf-8") as source:
            fields = next(source).strip().split("\t")
            editions[SOURCE + path.name] = next(source).removeprefix("# Updated ").strip()
            if "#JCAT" not in fields or "Category" not in fields:
                raise ValueError(f"Unexpected GCAT columns in {path}")
            for row in csv.DictReader(source, fieldnames=fields, delimiter="\t"):
                code = row["#JCAT"].strip()
                if not re.fullmatch(r"S\d+", code):
                    continue
                # A question mark denotes an uncertain assignment in GCAT.
                categories = {v.rstrip("*") for v in row["Category"].strip().split("/")}
                # SS also covers crew vehicles; use the station programs and Skylab workshop.
                if "SS" in categories and (row["Program"].strip() in STATION_PROGRAMS or code == "S06633"):
                    groups["station"].add(int(code[1:]))
                    continue
                for mission, group in MISSIONS.items():
                    if mission in categories:
                        groups[group].add(int(code[1:]))
                        break
    if not all(groups.values()):
        raise ValueError("Incomplete mission catalog")
    return {"credit": "Jonathan C. McDowell, General Catalog of Artificial Space Objects",
            "sources": editions, "missions": {k: sorted(v) for k, v in groups.items()}}


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("catalogs", type=Path, nargs="+", help="psatcat.tsv and psatcat100k.tsv")
    args = parser.parse_args()
    catalog = build(args.catalogs)
    out = ROOT / "web/assets/label-missions.json"
    out.write_text(json.dumps(catalog, separators=(",", ":"))+"\n", encoding="utf-8")
    print({k: len(v) for k,v in catalog["missions"].items()})
