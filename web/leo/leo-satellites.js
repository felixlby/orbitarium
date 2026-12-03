// TLE point cloud and selection adapters for the original inspector view.
import * as THREE from 'three';
import { gstime } from 'satellite.js';
import { propagateFixed, sampleInertial } from '../orbits/tle.js';

import { apply } from '../frames.js';
import { RE_KM } from '../states.js';

export const OBJECT_TYPES = {
  payload: 'Active payload', inactivePayload: 'Inactive or unknown payload',
  rocketBody: 'Rocket body', debris: 'Debris', unknown: 'Unclassified',
};


export function evaluateCatalogTarget(T, w, t) {
  const jd = Math.floor(t / 1000) / 86400 + 2440587.5;  // match the point cloud's one-second updates
  T.has = sampleInertial(T, w, t, jd, T.state, 0, false);
  if (T.has) apply(w.R, T.state, T.pos);
  return T.has;
}

// Sample only the selected TLE, as native Earth-centred ICRF segments (km and km/s).
// A failed propagation breaks the segment so the renderer never bridges a gap.
export function sampleCatalogTrail(T, w, start, stop) {
  const periodMs = T.periodMinutes * 60000;
  const perOrbit = Math.min(2048, Math.ceil(160 / (1 - T.satrec.ecco)));
  const intervals = Math.max(1, Math.ceil((stop - start) / periodMs * perOrbit));
  const step = (stop - start) / intervals, rv = new Float64Array(6 * (intervals + 1));
  const segments = [];
  let first = 0;
  for (let i = 0; i <= intervals + 1; i++) {
    const t = start + i * step;
    if (i <= intervals && sampleInertial(T, w, t, t / 86400000 + 2440587.5, rv, i * 6, true)) continue;
    if (i - first >= 2) segments.push({
      t0_ms: start + first * step, t1_ms: start + (i - 1) * step, step_s: step / 1000, n: i - first,
      rv: rv.subarray(first * 6, i * 6), quality: 'gp', join: 'gap',
    });
    first = i + 1;
  }
  return { center: 'earth', t0_ms: start, t1_ms: stop, segments };
}

export class LEOSatellites {
  constructor() {
    this.satellites = [];
    this.geometry = null;
    this.material = null;
    this.points = null;
    this.positions = null;
  }

  loadSatellites(sats) {
    this.shown = 0;
    this.satellites = sats;
    this.lastSecond = null;
    this.positions = new Float32Array(this.satellites.length * 3);
    this.createGeometry();
  }

  createGeometry() {
    if (this.geometry) this.geometry.dispose();
    if (this.material) this.material.dispose();

    this.geometry = new THREE.BufferGeometry();
    this.geometry.setAttribute('position', new THREE.BufferAttribute(this.positions, 3));

    const colors = new Float32Array(this.satellites.length * 3);
    const opacity = new Float32Array(this.satellites.length);
    
    const color = new THREE.Color();
    this.satellites.forEach((sat, i) => color.set(sat.css).toArray(colors, i * 3));

    this.geometry.setAttribute('color', new THREE.BufferAttribute(colors, 3));
    this.geometry.setAttribute('dotOpacity', new THREE.BufferAttribute(opacity, 1));

    this.material = new THREE.ShaderMaterial({
      vertexColors: true,
      transparent: true,
      depthWrite: false,
      uniforms: {
        pixelRatio: { value: window.devicePixelRatio || 1 },
      },
      vertexShader: `
        #include <common>
        #include <logdepthbuf_pars_vertex>
        uniform float pixelRatio;
        attribute float dotOpacity;
        varying vec4 tint;

        void main() {
          vec4 view = modelViewMatrix * vec4(position, 1.0);
          gl_Position = projectionMatrix * view;
          #include <logdepthbuf_vertex>
          float rangeKm = max(-view.z * ${RE_KM.toFixed(3)}, 1.0);
          float pointSize = clamp(pow(14000.0 / rangeKm, 2.1), 2.2, 35.0);
          tint = vec4(color, dotOpacity);
          gl_PointSize = pointSize * pixelRatio;
        }
      `,
      fragmentShader: `
        #include <common>
        #include <logdepthbuf_pars_fragment>
        varying vec4 tint;
        void main() {
          #include <logdepthbuf_fragment>
          if (tint.a <= 0.0) discard;
          float radius = length(2.0 * gl_PointCoord - 1.0);
          float alpha = clamp(2.0 * (0.53 - min(radius, 1.0)) + 0.5, 0.0, 1.0);
          gl_FragColor = vec4(tint.rgb, tint.a * alpha);
          #include <colorspace_fragment>
        }
      `,
    });

    this.points = new THREE.Points(this.geometry, this.material);
    this.points.frustumCulled = false;
  }

  update(time_ms) {
    const second = Math.floor(time_ms / 1000);
    if (second === this.lastSecond || !this.points) return;
    this.lastSecond = second;
    const jd = second / 86400 + 2440587.5;
    // TEME to Earth-fixed. The parent Earth supplies frame rotation and focus offset.
    const angle = gstime(jd), c = Math.cos(angle), s = Math.sin(angle);
    const opacity = this.geometry.attributes.dotOpacity;
    this.shown = 0;
    this.satellites.forEach((sat, i) => {
      if (!sat.visible) { opacity.array[i] = 0; return; }
      const valid = propagateFixed(sat, jd, c, s, this.positions, 3*i);
      opacity.array[i] = valid ? 0.82 : 0;
      if (valid) this.shown++;
    });
    this.geometry.attributes.position.needsUpdate = true;
    opacity.needsUpdate = true;
  }

}
