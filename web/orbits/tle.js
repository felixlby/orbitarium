import * as THREE from 'three';
import { sgp4, gstime } from 'satellite.js';
import dspaceModule from 'satellite.js/lib/propagation/dspace.js';
import { GM_EARTH, RE_KM } from '../states.js';

const dspace = dspaceModule.default ?? dspaceModule;

// Express a TEME vector in the globe mesh's Earth-fixed axes (x, z, -y).
function globeVector(p, cos, sin, out, offset) {
  out[offset] = (cos * p.x + sin * p.y) / RE_KM;
  out[offset + 1] = p.z / RE_KM;
  out[offset + 2] = (sin * p.x - cos * p.y) / RE_KM;
}

export function propagateFixed(sat, jd, cos, sin, out, offset, velocity = false) {
  const minutes = (jd - sat.satrec.jdsatepoch) * 1440;
  const rec = sat.satrec;
  if (rec.irez) {
    // SGP4 accepts a completed 720-minute resonance integration step on its input record.
    // Retain that exact state across nearby samples, including reverse playback.
    const checkpoint = Math.trunc(minutes/720)*720;
    if (rec.atime !== checkpoint) {
      const step = dspace({...rec,t:checkpoint,tc:checkpoint,em:rec.ecco,inclm:rec.inclo,
        argpm:rec.argpo,nodem:rec.nodeo,mm:rec.mo,nm:rec.no});
      rec.atime=step.atime; rec.xli=step.xli; rec.xni=step.xni;
    }
  }
  // SGP4 can return finite but divergent positions long after the element epoch.
  // Sample in TEME so neither Earth rotation nor camera motion enters this check.
  const next = sgp4(sat.satrec, minutes + 1/60)?.position;
  const pv = sgp4(sat.satrec, minutes);
  const p = pv?.position;
  if (!p || !Number.isFinite(p.x + p.y + p.z)) return false;
  if (!next) return false;
  const radius = Math.min(Math.hypot(p.x,p.y,p.z),Math.hypot(next.x,next.y,next.z));
  const chordSquared = (next.x-p.x)**2 + (next.y-p.y)**2 + (next.z-p.z)**2;
  // One-second displacement of a bound Earth satellite, with a 5% speed margin.
  if (!(chordSquared <= 1.05**2 * 2*GM_EARTH/radius)) return false;
  globeVector(p, cos, sin, out, offset);
  // Rotate the inertial velocity as a vector, not as a derivative in the rotating frame.
  if (velocity) {
    if (!pv.velocity || !Number.isFinite(pv.velocity.x + pv.velocity.y + pv.velocity.z)) return false;
    globeVector(pv.velocity, cos, sin, out, offset + 3);
  }
  return true;
}

const fixed = new Float64Array(6), v = new THREE.Vector3();
const q = new THREE.Quaternion(), q0 = new THREE.Quaternion(), q1 = new THREE.Quaternion();

let lastWorld, lastTime, lastJd, cos, sin;

export function sampleInertial(T, w, t, jd, out, offset, velocity) {
  if (t < T.earliestMs) return false;
  if (w !== lastWorld || t !== lastTime || jd !== lastJd) {
    const angle = gstime(jd);
    cos = Math.cos(angle); sin = Math.sin(angle);
    w.earthQuaternion(t, q, q0, q1);
    lastWorld = w; lastTime = t; lastJd = jd;
  }
  if (!propagateFixed(T, jd, cos, sin, fixed, 0, velocity)) return false;
  for (let j = 0; j < (velocity ? 6 : 3); j += 3) {
    v.fromArray(fixed, j).multiplyScalar(RE_KM).applyQuaternion(q);
    out[offset + j] = v.x; out[offset + j + 1] = -v.z; out[offset + j + 2] = v.y;
  }
  return true;
}
