import data from '../assets/satellite-diameters.json' with {type:'json'};
export const AU_KM = 149597870.7;
export const assumedGeometricAlbedo = 0.2;
export const solarMagnitudeV = -26.77;
export const dimensionSource = data;

export function diameterOf(target) {
  return Number.isFinite(target?.diameterM) && target.diameterM > 0 ? target.diameterM :
    data.diameters[target?.norad] || null;
}

export function lambertPhase(cosAlpha) {
  const cosine = Math.min(1,Math.max(-1,cosAlpha));
  if (cosine === -1) return 0;
  return (Math.sqrt(1-cosine*cosine)+(Math.PI-Math.acos(cosine))*cosine)/Math.PI;
}

// Geometric albedo gives full-phase brightness relative to a Lambert disk of equal cross-section.
export function fluxRatio(diameterM, geometricAlbedo, rangeKm, cosAlpha, sunlight=1, sunRangeKm=AU_KM) {
  if (!(diameterM>0 && rangeKm>0 && sunRangeKm>0 && geometricAlbedo>=0 && sunlight>=0 && sunlight<=1)) return NaN;
  return geometricAlbedo*(diameterM/(2000*rangeKm))**2*(AU_KM/sunRangeKm)**2*lambertPhase(cosAlpha)*sunlight;
}

export function visualMagnitude(ratio) {
  return ratio>0 ? solarMagnitudeV-2.5*Math.log10(ratio) : ratio===0 ? Infinity : NaN;
}
