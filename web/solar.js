import { RE_KM } from './states.js';

// Scene distances are in Earth radii. IAU nominal solar radius and astronomical unit.
export const sunRadius = 695700 / RE_KM;
export const au = 149597870.7 / RE_KM;

const clampCos = x => Math.max(-1, Math.min(1, x));

// Fraction of the uniform solar disk visible above a spherical Earth's limb.
// Coordinates are Earth-centered. Only partial overlaps need inverse trig.
export function sunlightFraction(x, y, z, sunX, sunY, sunZ) {
  const earthSq = x*x + y*y + z*z;
  if (earthSq <= 1) return 0;
  const dx = sunX-x, dy = sunY-y, dz = sunZ-z;
  const sunSq = dx*dx + dy*dy + dz*dz;
  if (sunSq <= earthSq || sunSq <= sunRadius*sunRadius) return 1;
  const dot = -(x*dx + y*dy + z*dz);
  // Compare separation to the sum and difference of the apparent angular radii.
  const tangentProduct = Math.sqrt((earthSq-1)*(sunSq-sunRadius*sunRadius));
  if (dot <= tangentProduct-sunRadius) return 1;
  if (dot >= tangentProduct+sunRadius && sunSq >= earthSq*sunRadius*sunRadius) return 0;
  const earthAngle = Math.asin(1/Math.sqrt(earthSq));
  const sunAngle = Math.asin(sunRadius/Math.sqrt(sunSq));
  const ratio = earthAngle/sunAngle;
  if (dot >= tangentProduct+sunRadius) return Math.max(0,1-ratio*ratio);
  const distance = Math.acos(clampCos(dot/Math.sqrt(earthSq*sunSq)))/sunAngle;
  if (distance <= Math.abs(ratio-1)) return Math.max(0,1-ratio*ratio);
  const chord = (1 + distance*distance - ratio*ratio)/(2*distance);
  const height = Math.sqrt(Math.max(0,1-chord*chord));
  const overlap = Math.acos(clampCos(chord)) + ratio*ratio*Math.acos(clampCos((distance-chord)/ratio)) - distance*height;
  return Math.max(0, Math.min(1, 1-overlap/Math.PI));
}
