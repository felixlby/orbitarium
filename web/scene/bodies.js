// Textured Earth and Moon in the active display frame.
import * as THREE from 'three';
import { Line2 } from 'three/addons/lines/Line2.js';
import { LineMaterial } from 'three/addons/lines/LineMaterial.js';
import { LineGeometry } from 'three/addons/lines/LineGeometry.js';
import { solarTerminator, RE_KM } from '../states.js';
import { au, sunRadius } from '../solar.js';
import { lunarQuaternion } from './lunar-attitude.js';

export const SUN = '#ffd54f';
const LIFT = 1.0002, AXIS = new THREE.Vector3(0, 0, 1);

function texture(img, renderer) {
  const t = new THREE.Texture(img); t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = Math.min(8, renderer.capabilities.getMaxAnisotropy());
  if (img.complete && img.naturalWidth) t.needsUpdate = true; else img.addEventListener('load', () => { t.needsUpdate = true; }, { once: true });
  return t;
}

export function ring(color, width, opacity, materials) {
  const g = new LineGeometry();
  g.setPositions(Array.from({ length: 721 }, (_, i) => [Math.cos(i * Math.PI / 360), Math.sin(i * Math.PI / 360), 0]).flat());
  const m = new LineMaterial({ color, linewidth: width, transparent: true, opacity, worldUnits: false, depthWrite: false });
  materials.push(m);
  const line = new Line2(g, m); line.renderOrder = 3; return line;
}

export class Bodies {
  constructor(world, scene, renderer, images, materials) {
    this.w = world;
    // C8: with a night-lights image (images.night, NASA Earth Observatory city lights) the night side carries city lights as an emissive map, faded out across
    // the terminator by the Sun direction (cos z from −0.05 to −0.2 ≈ the Sun 3°–12° below the horizon), and the ambient
    // drops 0.22 → 0.10 so the night hemisphere reads as night.
    const night = images.night?.src ? texture(images.night, renderer) : null;
    scene.add(new THREE.AmbientLight(0xffffff, night ? .10 : .22));
    this.light = new THREE.DirectionalLight(0xffffff, 2.3); scene.add(this.light, this.light.target);
    const earthMat = new THREE.MeshPhongMaterial({ map: texture(images.earth, renderer), shininess: 5, specular: 0x151b22,
      ...(night ? { emissiveMap: night, emissive: 0xffffff, emissiveIntensity: .75 } : {}) });
    if (night) {
      earthMat.onBeforeCompile = sh => {
        sh.fragmentShader = sh.fragmentShader.replace('#include <emissivemap_fragment>', '#include <emissivemap_fragment>\n'
          + '#if NUM_DIR_LIGHTS > 0\n  totalEmissiveRadiance *= 1.0 - smoothstep(-0.2, -0.05, dot(normal, directionalLights[0].direction));\n#endif');
      };
      earthMat.customProgramCacheKey = () => 'earth-night';
    }
    this.earth = new THREE.Mesh(new THREE.SphereGeometry(1, 128, 64), earthMat);
    this.moonRadius = world.moonRadius / RE_KM;
    this.moon = new THREE.Mesh(new THREE.SphereGeometry(this.moonRadius, 96, 48),
      new THREE.MeshPhongMaterial({ map: texture(images.moon, renderer), shininess: 2, specular: 0x050505, color: 0xd8dade }));
    this.terminator = ring(SUN, 1.2, .55, materials);
    scene.add(this.earth, this.moon, this.terminator);
    this.qf = new THREE.Quaternion(); this.q = new THREE.Quaternion(); this.q0 = new THREE.Quaternion(); this.q1 = new THREE.Quaternion();
    this.m4 = new THREE.Matrix4(); this.v = new THREE.Vector3(); this.n = new THREE.Vector3();
  }

  // Scene rotation of the frame as a quaternion.
  frameQuaternion(S, q) {
    this.m4.set(S[0], S[1], S[2], 0, S[3], S[4], S[5], 0, S[6], S[7], S[8], 0, 0, 0, 0, 1);
    return q.setFromRotationMatrix(this.m4);
  }

  update(t, focusKm) {
    const w = this.w, f = focusKm, sv = (p, out) => out.set((p[0] - f[0]) / RE_KM, (p[2] - f[2]) / RE_KM, -(p[1] - f[1]) / RE_KM);
    this.frameQuaternion(w.S, this.qf);
    sv([0, 0, 0], this.earth.position);
    this.earth.quaternion.copy(this.qf).multiply(w.earthQuaternion(t, this.q, this.q0, this.q1));
    sv(w.moonF, this.moon.position);
    lunarQuaternion(t,this.moon.quaternion,this.q).premultiply(this.qf);
    const s = w.sunF;
    sv(s, this.light.position);
    this.light.target.position.copy(this.earth.position);
    const distance = this.light.position.distanceTo(this.earth.position);
    this.solarIrradianceScale = (au / distance)**2;
    this.solarAngularRadius = Math.asin(sunRadius / distance);
    this.light.intensity = 2.3 * this.solarIrradianceScale;
    const boundary = solarTerminator([s[0] / RE_KM, s[1] / RE_KM, s[2] / RE_KM], 1);
    const normal = this.n.set(boundary.normal[0], boundary.normal[2], -boundary.normal[1]);
    this.terminator.quaternion.setFromUnitVectors(AXIS, normal);
    this.terminator.position.copy(this.earth.position).addScaledVector(normal, Math.hypot(...boundary.center) * LIFT);
    this.terminator.scale.setScalar(boundary.radius * LIFT);
  }
}
