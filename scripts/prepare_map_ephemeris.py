"""Prepare the static map's geometric ICRF Sun and Moon from the installed JPL DE440s.

Fits position components in 16-day TT blocks. The Earth orientation table stores
ITRS -> scene with the rapid Earth rotation removed, so it needs only weekly knots.
"""
import base64
import json
import sys
from datetime import datetime, timezone
from pathlib import Path

import numpy as np
from scipy.fft import dct
from scipy.spatial.transform import Rotation

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "src"))
from cle.context import Context
from cle.earthrot import scene_matrices

DAY = 86400
START = datetime(1850, 1, 1, tzinfo=timezone.utc).timestamp()
END = datetime(2150, 1, 1, tzinfo=timezone.utc).timestamp()
BLOCK = 16 * DAY
TERMS = 16


def encoded(array):
    return base64.b64encode(np.ascontiguousarray(array, dtype="<f4")).decode("ascii")


def prepare():
    ctx = Context()
    blocks = int(np.ceil((END - START + 70) / BLOCK))
    nodes = np.cos(np.pi * (np.arange(TERMS) + 0.5) / TERMS)
    coeff = []
    for first in range(0, blocks, 100):
        indices = np.arange(first, min(first + 100, blocks))
        tt = START + (indices[:, None] + (1 + nodes) / 2) * BLOCK
        times = ctx.ts.tt_jd(2440587.5, tt.ravel() / DAY)
        per_body = []
        for body in (ctx.moon, ctx.sun):
            positions = (body - ctx.earth).at(times).position.km.T.reshape(len(indices), TERMS, 3)
            polynomials = dct(positions, type=2, axis=1) / TERMS
            polynomials[:, 0, :] *= 0.5
            per_body.append(polynomials)
        coeff.append(np.stack(per_body, axis=1))
    coefficients = np.concatenate(coeff)
    rounded = coefficients.astype('<f4')
    # Preserve the low-order bits of the two largest coefficients in each axis;
    # single precision alone rounds geocentric solar position by several km.
    low = coefficients[:, :, :2, :] - rounded[:, :, :2, :].astype(float)
    # Interpolate only the slow pole, precession/nutation and UT1-UTC correction.
    attitude_step = 7 * DAY
    epochs = np.arange(START, END + attitude_step, attitude_step)
    residuals = []
    for utc in np.array_split(epochs, max(1, len(epochs) // 200)):
        tt_days = ctx.times(utc).tt - 2451545
        theta = 2 * np.pi * ((0.7790572732640 + 1.00273781191135448 * tt_days) % 1)
        residuals.append((Rotation.from_matrix(scene_matrices(ctx.ts, utc))
                          * Rotation.from_euler("y", -theta[:, None])).as_quat())
    return dict(source="JPL DE440s", kernel_sha256=ctx.kernel_sha256, start_ms=int(START*1000),
                end_ms=int(END*1000), block_s=BLOCK, terms=TERMS,
                leap_ms=((ctx.ts.leap_dates - 2440587.5) * 86400000).astype(np.int64).tolist(),
                coefficients=encoded(rounded), low=encoded(low),
                attitude_step_s=attitude_step, attitude=encoded(np.concatenate(residuals)))


if __name__ == "__main__":
    dest = ROOT / "web/assets/de440s-context.json"
    dest.write_text(json.dumps(prepare(), separators=(",", ":")) + "\n", encoding="ascii")

