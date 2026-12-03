import * as THREE from 'three';
import { RE_KM } from '../states.js';
import { sunRadius } from '../solar.js';
import { solarTransmission, topKm } from './model.js';

const earth = new THREE.Vector3(), moon = new THREE.Vector3();
const up = new THREE.Vector3(), right = new THREE.Vector3(), ray = new THREE.Vector3();
const centroid = new THREE.Vector3();
const rings = 8, sectors = 8;

// Integrate the exposed part of the photosphere, weighted by limb darkening
// and atmospheric transmission. Angles are in radians, distances in Earth radii.
export function cameraSunlight(camera,bodies,direction,throughput) {
  direction.subVectors(bodies.light.position,camera.position);
  const distance=direction.length();
  throughput.set(0,0,0);
  if (distance<=sunRadius) return 0;
  direction.divideScalar(distance);
  const sinRadius=sunRadius/distance, radius=Math.asin(sinRadius);
  earth.subVectors(bodies.earth.position,camera.position);
  moon.subVectors(bodies.moon.position,camera.position);
  const earthRange=earth.length(), moonRange=moon.length();
  if (earthRange<1-1e-12 || moonRange<=bodies.moonRadius) return radius;
  const earthSep=earth.angleTo(direction), moonSep=moon.angleTo(direction);
  const earthRadius=Math.asin(Math.min(1,1/earthRange)), moonRadius=Math.asin(bodies.moonRadius/moonRange);
  const earthDepth=earthRange<distance ? earthRadius-earthSep : -Math.PI;
  const moonDepth=moonRange<distance ? moonRadius-moonSep : -Math.PI;
  const coveredRadius=Math.max(0,earthDepth,moonDepth);
  if (coveredRadius>=radius) return radius;
  const inAir=earthRange<1+topKm/RE_KM;
  const nearEarth=earthRange<distance && earthSep<Math.asin(Math.min(1,(1+topKm/RE_KM)/earthRange))+radius;
  if (!nearEarth && !inAir && moonDepth<=-radius) {
    throughput.set(1,1,1);
    return radius;
  }

  // Align azimuth zero with the most obstructing limb. Clip every annulus
  // before sampling it so even a crescent narrower than one sample contributes.
  const lunar=moonDepth>earthDepth, body=lunar ? moon : earth;
  const separation=lunar ? moonSep : earthSep, limb=lunar ? moonRadius : earthRadius;
  const cosSep=Math.cos(separation), sinSep=Math.sin(separation);
  right.copy(body).addScaledVector(direction,-body.dot(direction));
  if (right.lengthSq()<1e-18) {
    right.set(Math.abs(direction.y)>.9 ? 1 : 0,Math.abs(direction.y)>.9 ? 0 : 1,0);
    right.addScaledVector(direction,-right.dot(direction));
  }
  right.normalize(); up.crossVectors(direction,right);
  const innerArea=(Math.sin(coveredRadius)/sinRadius)**2, areaStep=(1-innerArea)/rings;
  const moonTangent=Math.sqrt(moonRange*moonRange-bodies.moonRadius*bodies.moonRadius);
  const altitude=Math.max(0,(earthRange-1)*RE_KM);
  if (areaStep<=0) return radius;
  centroid.set(0,0,0);
  for (let i=0;i<rings;i++) {
    const area=innerArea+(i+.5)*areaStep, sinTheta=sinRadius*Math.sqrt(area);
    const cosTheta=Math.sqrt(1-sinTheta*sinTheta);
    let blocked=0;
    if (Math.max(earthDepth,moonDepth)>-radius) {
      const gap=Math.cos(limb)-cosSep*cosTheta, amplitude=sinSep*sinTheta;
      if (gap<=-amplitude) continue;
      if (gap<amplitude) blocked=Math.acos(gap/amplitude);
    }
    const arc=2*(Math.PI-blocked);
    // The disk average of 0.4+0.6*mu is 0.8.
    const mu0=Math.sqrt((rings-i)*areaStep), mu1=Math.sqrt((rings-i-1)*areaStep);
    const meanMu=(2/3)*(mu0*mu0+mu0*mu1+mu1*mu1)/(mu0+mu1);
    const weight=(.4+.6*meanMu)*areaStep*arc/(2*Math.PI*sectors*.8);
    for (let j=0;j<sectors;j++) {
      const phi=blocked+(j+.5)*arc/sectors;
      ray.copy(direction).multiplyScalar(cosTheta)
        .addScaledVector(right,sinTheta*Math.cos(phi)).addScaledVector(up,sinTheta*Math.sin(phi));
      if (!lunar && moonDepth>-radius && moon.dot(ray)>=moonTangent) continue;
      const [r,g,b]=nearEarth || inAir ? solarTransmission(altitude,-earth.dot(ray)/earthRange) : [1,1,1];
      throughput.x+=weight*r; throughput.y+=weight*g; throughput.z+=weight*b;
      centroid.addScaledVector(ray,weight*(.2126*r+.7152*g+.0722*b));
    }
  }
  if (centroid.lengthSq()>0) direction.copy(centroid).normalize();
  return radius;
}
