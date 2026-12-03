import { sampleInertial } from './tle.js';
import { hermiteInto } from '../states.js';

// Eight position samples span a fast-playback window. The weights depend only on the clock,
// so the renderer computes them once per frame for the entire catalog.
export const positionKnots = 8;
export function positionWeights(u,out) {
  const x=u*(positionKnots-1);
  for (let i=0;i<positionKnots;i++) {
    let weight=1;
    for (let j=0;j<positionKnots;j++) if (j!==i) weight*=(x-j)/(i-j);
    out[i]=weight;
  }
  return out;
}
export function interpolatePosition(samples,offset,weights,out) {
  let x=0,y=0,z=0;
  for (let i=0;i<positionKnots;i++,offset+=3) {
    x+=weights[i]*samples[offset]; y+=weights[i]*samples[offset+1]; z+=weights[i]*samples[offset+2];
  }
  out[0]=x; out[1]=y; out[2]=z;
}
export function samplePositionWindow(satellites,world,start,end) {
  const stride=positionKnots*3, rv=new Float64Array(satellites.length*stride);
  const direct=new Uint8Array(satellites.length);
  const weights=new Float64Array(positionKnots), actual=new Float64Array(3), estimate=new Float64Array(3);
  for (let k=0;k<positionKnots;k++) {
    const time=start+(end-start)*k/(positionKnots-1), jd=time/86400000+2440587.5;
    for (let i=0;i<satellites.length;i++) {
      const a=i*stride+3*k;
      if (!sampleInertial(satellites[i],world,time,jd,rv,a,false)) rv[a]=NaN;
    }
  }
  for (let k=0;k<positionKnots-1;k++) {
    const u=(k+0.5)/(positionKnots-1), time=start+u*(end-start), jd=time/86400000+2440587.5;
    positionWeights(u,weights);
    for (let i=0;i<satellites.length;i++) {
      if (direct[i]) continue;
      const valid=sampleInertial(satellites[i],world,time,jd,actual,0,false);
      interpolatePosition(rv,i*stride,weights,estimate);
      if (valid!==Number.isFinite(estimate[0]) ||
          valid && Math.hypot(actual[0]-estimate[0],actual[1]-estimate[1],actual[2]-estimate[2])>0.002) direct[i]=1;
    }
  }
  // A partially valid arc must use the same per-instant validity checks as direct propagation.
  for (let i=0;i<satellites.length;i++) {
    const first=Number.isFinite(rv[i*stride]);
    for (let k=1;k<positionKnots;k++) if (Number.isFinite(rv[i*stride+3*k])!==first) direct[i]=1;
  }
  return {rv,direct};
}

export function sampleWindow(satellites,world,start,end) {
  const rv = new Float64Array(satellites.length*12);
  const direct = new Uint8Array(satellites.length);
  const actual = new Float64Array(6), estimate = new Float64Array(6);
  for (const [side,t] of [start,end].entries()) {
    const jd = t/86400000 + 2440587.5;
    for (let i=0; i<satellites.length; i++) {
      const offset = 12*i+side*6;
      if (!sampleInertial(satellites[i],world,t,jd,rv,offset,true)) rv[offset] = NaN;
    }
  }
  // Some stale elements yield finite SGP4 positions inconsistent with their velocities.
  // Check both halves of the interval; a midpoint alone can cancel symmetric errors.
  for (const u of [0.25,0.75]) {
    const time = start + u*(end-start), jd = time/86400000 + 2440587.5;
    for (let i=0; i<satellites.length; i++) {
      if (direct[i]) continue;
      const a = 12*i;
      const usable = Number.isFinite(rv[a]) && Number.isFinite(rv[a+6]);
      const ok = sampleInertial(satellites[i],world,time,jd,actual,0,true);
      if (!usable || !ok) {
        direct[i] = ok || Number.isFinite(rv[a]) || Number.isFinite(rv[a+6]);
        continue;
      }
      hermiteInto(rv,2*i,u,(end-start)/1000,estimate);
      if (Math.hypot(actual[0]-estimate[0],actual[1]-estimate[1],actual[2]-estimate[2])>0.002) direct[i] = 1;
    }
  }
  // Reported TEME velocities need not exactly differentiate the propagated position series.
  // For flagged arcs, estimate tangents from positions and independently recheck the fit.
  const before=new Float64Array(3), after=new Float64Array(3);
  for (let i=0; i<satellites.length; i++) {
    if (!direct[i]) continue;
    const offset=12*i, sat=satellites[i];
    if (!Number.isFinite(rv[offset]) || !Number.isFinite(rv[offset+6])) continue;
    const position=(t,out)=>sampleInertial(sat,world,t,t/86400000+2440587.5,out,0,false);
    let usable=true;
    for (const [side,t] of [start,end].entries()) {
      if (!position(t-1000,before) || !position(t+1000,after)) { usable=false; break; }
      for (let k=0;k<3;k++) rv[offset+side*6+3+k]=(after[k]-before[k])/2;
    }
    if (!usable) continue;
    for (const u of [0.25,0.5,0.75]) {
      hermiteInto(rv,2*i,u,(end-start)/1000,estimate);
      if (!position(start+u*(end-start),actual) ||
          Math.hypot(actual[0]-estimate[0],actual[1]-estimate[1],actual[2]-estimate[2])>0.002) {
        usable=false; break;
      }
    }
    direct[i]=usable ? 0 : 1;
  }
  return {start,end,rv,direct};
}
