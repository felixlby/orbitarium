import { Vector3 } from 'three';

// NAIF pck00011.tpc, BODY301 and BODY3. Each row holds the argument at J2000,
// its rate (deg/day), and the RA, declination and prime-meridian amplitudes (deg).
const terms = [
  [125.045,-0.0529921,-3.8787,1.5419,3.5610],
  [250.089,-0.1059842,-0.1204,0.0239,0.1208],
  [260.008,13.0120009,0.0700,-0.0278,-0.0642],
  [176.625,13.3407154,-0.0172,0.0068,0.0158],
  [357.529,0.9856003,0,0,0.0252],
  [311.589,26.4057084,0.0072,-0.0029,-0.0066],
  [134.963,13.0649930,0,0.0009,-0.0047],
  [276.617,0.3287146,0,0,-0.0046],
  [34.226,1.7484877,0,0,0.0028],
  [15.134,-0.1589763,-0.0052,0.0008,0.0052],
  [119.743,0.0036096,0,0,0.0040],
  [239.961,0.1643573,0,0,0.0019],
  [25.053,12.9590088,0.0043,-0.0009,-0.0044],
];
const rad = Math.PI/180, j2000 = Date.UTC(2000,0,1,12);
// Effective UTC dates of changes in TAI−UTC (NAIF naif0012.tls).
const leaps = [
  '1972-01','1972-07','1973-01','1974-01','1975-01','1976-01','1977-01','1978-01',
  '1979-01','1980-01','1981-07','1982-07','1983-07','1985-07','1988-01','1990-01',
  '1991-01','1992-07','1993-07','1994-07','1996-01','1997-07','1999-01','2006-01',
  '2009-01','2012-07','2015-07','2017-01',
].map(month=>Date.parse(month+'-01T00:00:00Z'));
const north = new Vector3(0,1,0), equinox = new Vector3(1,0,0);

export function lunarQuaternion(utc,out,scratch) {
  let leapCount=leaps.length;
  while (leapCount>0 && utc<leaps[leapCount-1]) leapCount--;
  const tt=(utc-j2000)/86400000+(9+leapCount+32.184)/86400;
  const anomaly=6.239996+1.99096871e-7*tt*86400;
  const d=tt+0.001657*Math.sin(anomaly+0.01671*Math.sin(anomaly))/86400;
  let ra=269.9949+0.0031*d/36525, dec=66.5392+0.0130*d/36525;
  let meridian=38.3213+13.17635815*d-1.4e-12*d*d;
  for (const [phase,rate,a,b,c] of terms) {
    const angle=(phase+rate*d)*rad, sine=Math.sin(angle);
    ra+=a*sine; dec+=b*Math.cos(angle); meridian+=c*sine;
  }
  // Body-fixed to J2000 in the renderer's (X,Z,−Y) basis.
  return out.setFromAxisAngle(north,(90+ra)*rad)
    .multiply(scratch.setFromAxisAngle(equinox,(90-dec)*rad))
    .multiply(scratch.setFromAxisAngle(north,(meridian%360)*rad));
}
