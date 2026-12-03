import { RE_KM } from '../states.js';
import { shells, glowLines, wattsPerRayleigh, rayleighKm, solarIrradiance, aerosolKm, aerosolAlbedo, asymmetry, horizonCos, solarTransmission, wavelengthsNm } from './model.js';

const radians = Math.PI/180;
function angleCos(deg) { return Math.cos(deg*radians); }
function smooth(x) { const t=Math.max(0,Math.min(1,x)); return t*t*(3-2*t); }

// Interpolate tabulated 233 K ozone cross sections around the emission lines (m^2).
const ozoneSamples = [3.5,4.266,4.672,4.398,4.701,5.019,4.305,3.74,3.215,2.662].map(x=>x*1e-25);
function lineExtinction(shell,line) {
  const index=(line.nm-550)/10, i=Math.floor(index);
  const ozone=ozoneSamples[i]+(index-i)*(ozoneSamples[i+1]-ozoneSamples[i]);
  return 0.00124062*(line.nm/1000)**-4*shell.rayleigh + aerosolKm*shell.aerosol + 300*2.687e20/15*ozone*shell.ozone;
}

// A pencil beam in a local zenith frame. The CPU reference returns radiometric values before display exposure.
export function sampleAtmosphere({observerAltitudeKm,viewZenithDeg,solarZenithDeg,relativeAzimuthDeg=0}) {
  if (!Number.isFinite(observerAltitudeKm) || observerAltitudeKm<0 || !Number.isFinite(relativeAzimuthDeg) ||
      ![viewZenithDeg,solarZenithDeg].every(a=>Number.isFinite(a)&&a>=0&&a<=180)) throw new RangeError('Invalid altitude or zenith geometry.');
  const r=RE_KM+observerAltitudeKm, v=angleCos(viewZenithDeg), sun=angleCos(solarZenithDeg);
  const impact=r*Math.sin(viewZenithDeg*radians), origin=r*v;
  const ground=origin<0 && impact<RE_KM;
  const end=ground ? -Math.sqrt((RE_KM-impact)*(RE_KM+impact)) : Infinity;
  const cosine=v*sun+Math.sin(viewZenithDeg*radians)*Math.sin(solarZenithDeg*radians)*angleCos(relativeAzimuthDeg);
  const phaseR=3*(1+cosine*cosine)/(16*Math.PI);
  const phaseA=(1-asymmetry**2)/(4*Math.PI*(1+asymmetry**2-2*asymmetry*cosine)**1.5);
  const trans=[1,1,1], radiance=[0,0,0], lineT=glowLines.map(()=>1), lineR=glowLines.map(()=>0);
  const integral=(tau,ds)=>tau>0 ? ds*(-Math.expm1(-tau)/tau) : ds;
  for (const sign of [-1,1]) {
    for(let j=0;j<shells.length;j++) {
      const s=shells[sign<0?shells.length-1-j:j];
      const outer=RE_KM+s.hi, inner=RE_KM+s.lo;
      if(impact>=outer) continue;
      const b=Math.sqrt((outer-impact)*(outer+impact)), a=Math.sqrt(Math.max(0,(inner-impact)*(inner+impact)));
      const start=Math.max(origin,sign<0?-b:a), stop=Math.min(end,sign<0?-a:b);
      if(stop<=start) continue;
      const ds=stop-start, mid=(start+stop)/2, radius=Math.hypot(impact,mid);
      const mu=Math.max(-1,Math.min(1,(r*sun+(mid-origin)*cosine)/radius));
      const h=Math.max(0,radius-RE_KM), horizon=horizonCos(h);
      const disk=Math.max(-1,Math.min(1,(Math.asin(mu)-Math.asin(horizon))/.00465));
      const visible=(Math.acos(-disk)+disk*Math.sqrt(1-disk*disk))/Math.PI;
      const incident=visible ? solarTransmission(h,Math.max(horizon,mu)) : [0,0,0];
      for(let k=0;k<3;k++) {
        const tau=s.extinction[k]*ds;
        radiance[k]+=trans[k]*integral(tau,ds)*incident[k]*visible*solarIrradiance[k]*
          (s.rayleigh*rayleighKm[k]*phaseR+s.aerosol*aerosolKm*aerosolAlbedo*phaseA);
        trans[k]*=Math.exp(-tau);
      }
      const night=1-smooth((mu+.208)/.208);
      for(const [k,line] of glowLines.entries()) {
        const tau=lineExtinction(s,line)*ds;
        lineR[k]+=lineT[k]*integral(tau,ds)*s.lineR[k]*night;
        lineT[k]*=Math.exp(-tau);
      }
    }
  }
  return {hitsGround:ground,wavelengthsNm:[...wavelengthsNm],transmittance:trans,solarRadianceWm2SrNm:radiance,
    airglow:glowLines.map((l,i)=>({species:l.species,wavelengthNm:l.nm,rayleigh:lineR[i],radianceWm2Sr:lineR[i]*wattsPerRayleigh(l.nm)}))};
}
