"""Prepare offline sky assets from NASA SVS 4851 and VizieR I/239/hip_main."""
import argparse
import json
import os
from pathlib import Path

import numpy as np
from PIL import Image
from pack_stars import b64, pack

ASSETS = Path(__file__).resolve().parents[1] / "web" / "assets"


def prepare_stars(files):
    records = {}
    for file in files:
        for line in file.read_text(encoding="utf-8").splitlines():
            fields = [s.strip() for s in line.split("\t")]
            if not fields[0].isdigit():
                continue
            hip, ra, dec, mag, bv, east, north = fields
            if not (ra and dec and mag) or float(mag) >= 8:
                continue
            a, d = np.deg2rad([float(ra), float(dec)])
            # Carry the ICRS unit direction from J1991.25 to the atlas epoch J2000.0.
            direction = np.array([np.cos(d)*np.cos(a), np.cos(d)*np.sin(a), np.sin(d)])
            motion = float(east or 0)*np.array([-np.sin(a), np.cos(a), 0.0])
            motion += float(north or 0)*np.array([-np.cos(a)*np.sin(d), -np.sin(a)*np.sin(d), np.cos(d)])
            x, y, z = direction + np.deg2rad(8.75 / 3600000)*motion
            records[int(hip)] = ([np.rad2deg(np.arctan2(y,x)) % 360, np.rad2deg(np.arctan2(z,np.hypot(x,y))), float(mag)],
                                 round(float(bv)*1000) if bv else -32768)
    ids = sorted(records)
    if not ids:
        raise ValueError("No Hipparcos entries with positions in input.")
    doc = pack({"meta":{"source":"ESA Hipparcos, CDS I/239/hip_main", "epoch":"J2000.0",
                        "magnitudeLimitExclusive":8, "bv":"int16 little-endian millimagnitudes; -32768 is unknown"},
                "stars":[records[i][0] for i in ids], "hip_ids":ids})
    doc["stars"]["bv"] = b64(np.array([records[i][1] for i in ids],dtype="<i2"))
    (ASSETS / "hipparcos-v8.json").write_text(json.dumps(doc,separators=(",",":"))+"\n", encoding="utf-8")
    print(len(ids), "bright stars")


def prepare_background(file):
    os.environ["OPENCV_IO_ENABLE_OPENEXR"] = "1"
    import cv2
    image = cv2.imread(str(file),cv2.IMREAD_COLOR | cv2.IMREAD_ANYDEPTH)
    if image is None or image.shape != (2048,4096,3) or image.dtype != np.float32:
        raise ValueError("Expected the 4K celestial milkyway_2020_4k.exr in linear RGB.")
    rgb = image[::12,::12,::-1]
    gain = 0.014 / np.percentile(rgb @ np.array([0.2126,0.7152,0.0722],dtype=np.float32),99)
    result = np.empty(image.shape,dtype=np.uint8)
    for y in range(0,len(image),64):
        linear = np.maximum(image[y:y+64,:,::-1],0) * gain
        linear /= 1 + linear.max(axis=2,keepdims=True)
        srgb = np.where(linear<=0.0031308,12.92*linear,1.055*np.power(linear,1/2.4)-0.055)
        result[y:y+64] = np.rint(255*srgb)
    Image.fromarray(result).save(ASSETS / "milkyway-2020-4k.jpg",quality=88,optimize=True)


if __name__ == "__main__":
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--hip-tsv",type=Path,nargs="+",help="Columns HIP, RAICRS, DEICRS, Vmag, B-V, pmRA, pmDE")
    parser.add_argument("--milkyway-exr",type=Path)
    args=parser.parse_args()
    if args.hip_tsv:
        prepare_stars(args.hip_tsv)
    if args.milkyway_exr:
        prepare_background(args.milkyway_exr)
