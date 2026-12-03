import { RE_KM } from '../states.js';

export const topKm = 400;
export const wavelengthsNm = [680, 550, 440];
export const solarIrradiance = [1.474, 1.8504, 1.91198]; // W m^-2 nm^-1 at 1 AU
export const rayleighKm = wavelengthsNm.map(nm => 0.00124062 * (nm/1000)**-4);
export const aerosolKm = 0.005328 / 1.2;
export const aerosolAlbedo = 0.9, asymmetry = 0.8;
const ozonePeakColumnPerKm = 300 * 2.687e20 / 15;
export const ozoneKm = [1.209e-25, 3.5e-25, 1.582e-26].map(sigma => sigma * ozonePeakColumnPerKm);

// Shell boundaries resolve the aerosol layer, ozone column and the mesospheric emission peaks.
export const edgesKm = [0,.25,.5,1,1.5,2,3,4,5.5,7,9,10,12,15,18,21,25,29,33,37,40,48,60,72,80,84,87,90,92,94,96,98,100,103,107,115,130,155,180,200,220,240,260,280,300,330,360,400];
export const glowLines = [
  {species:'O I', nm:557.7, peakKm:97, sigmaKm:4.5, verticalR:250},
  {species:'Na D2', nm:589.0, peakKm:92, sigmaKm:4, verticalR:20},
  {species:'Na D1', nm:589.6, peakKm:92, sigmaKm:4, verticalR:10},
  {species:'O I', nm:630.0, peakKm:250, sigmaKm:35, verticalR:75},
  {species:'O I', nm:636.4, peakKm:250, sigmaKm:35, verticalR:25},
];
export const wattsPerRayleigh = nm => 1e10/(4*Math.PI) * 6.62607015e-34 * 299792458 / (nm*1e-9);

// Wyman et al. analytical CIE 1931 2-degree color matching functions, then XYZ to linear sRGB.
function lineColor(nm) {
  const bell = (peak,left,right) => Math.exp(-.5*((nm-peak)*(nm<peak?left:right))**2);
  const x = .362*bell(442,.0624,.0374)+1.056*bell(599.8,.0264,.0323)-.065*bell(501.1,.049,.0382);
  const y = .821*bell(568.8,.0213,.0247)+.286*bell(530.9,.0613,.0322);
  const z = 1.217*bell(437,.0845,.0278)+.681*bell(459,.0385,.0725);
  return [3.2406*x-1.5372*y-.4986*z,-.9689*x+1.8758*y+.0415*z,.0557*x-.2040*y+1.057*z];
}
const averageExp = (lo,hi,scale) => scale*(Math.exp(-lo/scale)-Math.exp(-hi/scale))/(hi-lo);
const density = (line,h) => Math.exp(-.5*((h-line.peakKm)/line.sigmaKm)**2);
export const shells = edgesKm.slice(1).map((hi,i) => {
  const lo=edgesKm[i], mid=(lo+hi)/2, width=hi-lo;
  const rayleigh=averageExp(lo,hi,8), aerosol=averageExp(lo,hi,1.2);
  const ozone=Math.max(0,1-Math.abs(mid-25)/15);
  return {lo,hi,width,rayleigh,aerosol,ozone, emission:[0,0,0], lineR:[],
    extinction:rayleighKm.map((beta,k)=>beta*rayleigh + aerosolKm*aerosol + ozoneKm[k]*ozone)};
});
for (const line of glowLines) {
  const color=lineColor(line.nm), power=wattsPerRayleigh(line.nm);
  const weights=shells.map(s=>(density(line,s.lo)+4*density(line,(s.lo+s.hi)/2)+density(line,s.hi))/6);
  const norm=weights.reduce((sum,w,i)=>sum+w*shells[i].width,0);
  for (const [i,s] of shells.entries()) {
    const localR=line.verticalR*weights[i]/norm;
    s.lineR.push(localR);
    for (let k=0;k<3;k++) s.emission[k]+=color[k]*power*localR;
  }
}

export function horizonCos(heightKm) {
  return -Math.sqrt(heightKm*(2*RE_KM+heightKm))/(RE_KM+heightKm);
}

// Exact chord lengths through piecewise constant spherical shells. mu is the outward zenith cosine.
export function solarTransmission(heightKm,mu) {
  if (mu<horizonCos(heightKm)-1e-12) return [0,0,0];
  const r=RE_KM+heightKm, impact2=r*r*(1-mu*mu), origin=r*mu, tau=[0,0,0];
  for (const s of shells) {
    const outer=Math.sqrt(Math.max(0,(RE_KM+s.hi)**2-impact2));
    const inner=Math.sqrt(Math.max(0,(RE_KM+s.lo)**2-impact2));
    const length=Math.max(0,outer-Math.max(origin,inner))+Math.max(0,-inner-Math.max(origin,-outer));
    for (let k=0;k<3;k++) tau[k]+=s.extinction[k]*length;
  }
  return tau.map(x=>Math.exp(-x));
}
export const lookupSize=256;
export function transmissionTable() {
  const data=new Uint8Array(lookupSize*lookupSize*4);
  for (let y=0;y<lookupSize;y++) {
    const h=topKm*(y/(lookupSize-1))**2, horizon=horizonCos(h);
    for (let x=0;x<lookupSize;x++) {
      const mu=horizon+(1-horizon)*(x/(lookupSize-1))**2;
      const trans=solarTransmission(h,mu), i=4*(y*lookupSize+x);
      for(let k=0;k<3;k++) data[i+k]=Math.round(trans[k]*255);
      data[i+3]=255;
    }
  }
  return data;
}
