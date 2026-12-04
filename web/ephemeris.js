import initialData from './assets/de440s-context.json' with {type:'json'};
import { decode } from './loader.js';

let ephemeris;

function ttOffsetSeconds(utc,data) {
  // The Skyfield timescale used to prepare the coefficients assigns TAI−UTC=10 s
  // before the first leap in 1972 and holds the last announced offset in future.
  let leaps = data.leap_ms.length;
  while (leaps && utc < data.leap_ms[leaps-1]) leaps--;
  return 42.184 + leaps;
}

function bodyTrack(coefficients, low, body, data) {
  const {start_ms:start, end_ms:end, block_s:block, terms} = data;
  function sample(t, out, offset) {
    const elapsed = ((t-start)/1000 + ttOffsetSeconds(t,data)) / block;
    const record = Math.floor(elapsed), x = 2*(elapsed-record)-1;
    const first = (2*record + body)*terms*3, correction = (2*record + body)*6;
    for (let axis=0;axis<3;axis++) {
      // Clenshaw recurrence for a Chebyshev series and its first derivative.
      let b1=0, b2=0, d1=0, d2=0;
      for (let k=terms-1;k>0;k--) {
        const b = coefficients[first+3*k+axis] + 2*x*b1-b2;
        const d = 2*b1 + 2*x*d1-d2;
        b2=b1; b1=b; d2=d1; d1=d;
      }
      out[offset+axis] = coefficients[first+axis] + low[correction+axis] + x*(b1+low[correction+3+axis])-b2;
      out[offset+axis+3] = (b1+x*d1-d2+low[correction+3+axis])*2/block;
    }
    return out;
  }
  const segment = {t0_ms:start,t1_ms:end,step_s:3600,src:data.source,quality:'ref',sample};
  return {center:'earth',t0_ms:start,t1_ms:end,segments:[segment]};
}

export function mapEphemeris(data) {
  if (!data && ephemeris) return ephemeris;
  data ??= initialData;
  const coefficients = decode(data.coefficients,'f32'), low = decode(data.low,'f32');
  ephemeris = {
    t0:data.start_ms, t1:data.end_ms,
    moonTrack:bodyTrack(coefficients,low,0,data), sunTrack:bodyTrack(coefficients,low,1,data),
    attitude:{leaps:data.leap_ms,t0:data.start_ms,step:data.attitude_step_s*1000,xyzw:decode(data.attitude,'f32')},
  };
  return ephemeris;
}
