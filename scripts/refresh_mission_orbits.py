"""Refresh the official spacecraft ephemerides in Orbitarium's local library."""
import argparse
import base64
import json
import math
import sys
from collections import defaultdict
from concurrent.futures import ThreadPoolExecutor, as_completed
from datetime import datetime, timezone
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "src"))
from orbitarium import library, mission_sources as missions

SPICE = ("jwst", "tess", "soho", "euclid", "smile")
CDF = ("wind", "dscovr")
SSC = {
    "artemis-p1": ("artemisp1", "reconstructed"),
    "artemis-p2": ("artemisp2", "reconstructed"),
    "artemis-ii-orion": ("artemis2orion", "final"),
    "aditya-l1": ("adityal1", "prediction"),
    "imap": ("imap", "prediction"),
    "solar-1": ("solar1", "prediction"),
    "carruthers-geocorona-observatory": ("carruthers", "prediction"),
}
TARGETS = (*SPICE, *CDF, *SSC)


def daily_records(row):
    """Keep recent revisions on stable daily grids and preserve coverage at midnight."""
    if row["track"]["segments"][0]["product"]["kind"] == "final":
        yield row
        return
    by_day = defaultdict(list)
    day_ms = missions.DAY * 1000
    for seg in row["track"]["segments"]:
        start, count, step = seg["t0_ms"], seg["n"], seg["step_s"] * 1000
        samples = base64.b64decode(seg["rv"])
        first_day = int(start // day_ms)
        last_day = math.ceil((start + (count - 1) * step) / day_ms) - 1
        for day in range(first_day, last_day + 1):
            first = max(0, math.ceil((day * day_ms - start) / step))
            last = min(count - 1, math.ceil(((day + 1) * day_ms - start) / step))
            if first < last:
                by_day[day].append({
                    **seg, "t0_ms": round(start + first * step), "n": last - first + 1,
                    "rv": base64.b64encode(samples[first * 48:(last + 1) * 48]).decode("ascii"),
                })
    for segments in by_day.values():
        yield {**row, "track": {**row["track"], "segments": segments}}


def refresh(targets, as_of, known=None, accept=None):
    today = int(as_of.timestamp()) // missions.DAY * missions.DAY
    # Anchor requests to UTC dates, so retries reuse the same sample grid.
    start, stop = today - 28 * missions.DAY, today + 10 * missions.DAY
    errors, scheduled, inventory = [], [], {}
    with ThreadPoolExecutor(max_workers=5) as pool:
        catalog = pool.submit(missions.ssc_catalog) if any(t in SSC for t in targets) else None
        for target in targets:
            if target in SPICE:
                scheduled.append((target, "spk", pool.submit(missions.spk_products,target,start,stop,known)))
            elif target in CDF:
                scheduled.append((target, "cdf", pool.submit(
                    missions.cdf_arcs, target, today - 7 * missions.DAY, today + 7 * missions.DAY)))
            if target == "imap":
                scheduled.append((target, "NOAA RTSW", pool.submit(missions.imap_operational)))
        if catalog:
            try:
                listing = catalog.result()
            except Exception as error:
                errors.append({"target": "SSCWeb", "product": "observatories", "error": str(error)})
            else:
                for target in targets:
                    if target in SSC:
                        code, kind = SSC[target]
                        scheduled.append((target, code, pool.submit(
                            missions.ssc_arcs, target, code, kind, listing, today - 10 * missions.DAY, stop)))
        jobs = []
        for target, source, future in scheduled:
            if source != "spk":
                jobs.append((target, source, future))
                continue
            try:
                products, listing = future.result()
                inventory.update(listing)
                if not products:
                    raise ValueError("No matching official SPK in the mission directory")
            except Exception as error:
                errors.append({"target": target, "product": source, "error": str(error)})
                continue
            for body, provider, url, kind in products:
                jobs.append((target, url.rsplit("/", 1)[-1], pool.submit(
                    missions.spk_arc, target, body, provider, url, kind, start, stop)))

        records = []
        origins={future:(target,source) for target,source,future in jobs}
        for future in as_completed(origins):
            target,source=origins[future]
            try:
                result = future.result()
                if source == "cdf":
                    result, failures = result
                    errors.extend({"target": target, "product": source, "error": detail} for detail in failures)
                if not isinstance(result, list):
                    result = [result]
                accepted=[row for row in result if row]
                if accept and accepted:
                    accept(accepted)
                records.extend(accepted)
                if not accepted:
                    errors.append({"target": target, "product": source, "error": "No samples in the requested window"})
            except Exception as error:
                errors.append({"target": target, "product": source, "error": str(error)})
    failures={item["product"] for item in errors}
    return records, errors, {feed:[name for name in names if name not in failures] for feed,names in inventory.items()}


def main():
    options = argparse.ArgumentParser(description=__doc__)
    options.add_argument("--target", choices=TARGETS, action="append", help="Limit refresh to the specified target")
    options.add_argument("--dry-run", action="store_true", help="Fetch and check products without writing to SQLite")
    args = options.parse_args()
    known={}
    if not args.dry_run:
        library.seed(library.ROOT / "dist", library.ROOT / "build" / "online")
        known=library.mission_inventory()
    def persist(rows):
        return library.add_records({"arcs":[day for row in rows for day in daily_records(row)],
                                    "scope":"published","source":"Official mission ephemerides"})
    records, errors, inventory = refresh(args.target or TARGETS, datetime.now(timezone.utc),known,
                                          None if args.dry_run else persist)
    result = {
        "targets": sorted({row["id"] for row in records}), "products": len(records),
        "errors": errors,
    }
    if not args.dry_run and (records or inventory):
        result.update(library.add_records({"scope":"published"},mission_listing=inventory))
    print(json.dumps(result))
    return 0 if records else 1


if __name__ == "__main__":
    raise SystemExit(main())
