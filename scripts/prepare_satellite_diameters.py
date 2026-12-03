"""Extract NORAD body diameters in metres from a downloaded KeepTrack public catalog."""
import argparse
import json
import math
from datetime import date
from pathlib import Path

OUTPUT = Path(__file__).resolve().parents[1] / "web" / "assets" / "satellite-diameters.json"
ALPHA5 = "0123456789ABCDEFGHJKLMNPQRSTUVWXYZ"


def prepare(source, retrieved, output):
    diameters = {}
    for row in json.loads(source.read_bytes()):
        number = row.get("tle1", "")[2:7].strip()
        if len(number) == 5 and number[0].isalpha() and number[0] in ALPHA5:
            number = str(ALPHA5.index(number[0])) + number[1:]
        try:
            diameter = float(row["diameter"])
        except (KeyError, ValueError, TypeError):
            continue
        if number.isdigit() and math.isfinite(diameter) and diameter > 0:
            diameters[int(number)] = diameter
    if not diameters:
        raise ValueError("No catalog diameters found.")
    data = {"source": "KeepTrack public catalog, body diameter (m)",
            "url": "https://app.keeptrack.space/tle/tle.json",
            "retrieved": retrieved.isoformat(),
            "diameters": dict(sorted(diameters.items()))}
    output.write_text(json.dumps(data, separators=(",", ":")) + "\n", encoding="utf-8")
    print(f"{len(diameters):,} catalog body diameters")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("source", type=Path)
    parser.add_argument("--retrieved", type=date.fromisoformat, required=True)
    parser.add_argument("--output", type=Path, default=OUTPUT)
    args = parser.parse_args()
    prepare(args.source, args.retrieved, args.output)
