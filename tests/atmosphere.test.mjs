import test from 'node:test';
import assert from 'node:assert/strict';
import { solarTransmission, horizonCos, glowLines, wattsPerRayleigh, transmissionTable, lookupSize, topKm } from '../web/atmosphere/model.js';
import { sampleAtmosphere } from '../web/atmosphere/radiance.js';
import { RE_KM } from '../web/states.js';
import { changeVisibility, defaultVisibility } from '../web/map/visibility.js';

const near=(value,expected,tol)=>assert.ok(Math.abs(value-expected)<=tol, value+' vs '+expected);

test('vertical optical depth equals the integrated molecular, aerosol and 300 DU ozone columns',()=>{
  const sigma=[1.209e-25,3.5e-25,1.582e-26];
  const computed=solarTransmission(0,1);
  for(const [i,nm] of [680,550,440].entries()) {
    const tau=8*.00124062*(nm/1000)**-4 + .005328 + 300*2.687e20*sigma[i];
    near(computed[i],Math.exp(-tau),1e-10);
  }
  assert.deepEqual(solarTransmission(1,horizonCos(1)-.01),[0,0,0]);
});
test('grazing sunlight agrees with independent fine-step integration of continuous density',()=>{
  const h=15, r=RE_KM+h, mu=horizonCos(h)+.004, impact2=r*r*(1-mu*mu);
  const length=-r*mu+Math.sqrt((RE_KM+400)**2-impact2);
  const n=32000, ds=length/n;
  let tau=0;
  for(let i=0;i<n;i++) {
    const x=(i+.5)*ds;
    const z=Math.sqrt(r*r+2*r*mu*x+x*x)-RE_KM;
    tau+=ds*(.00124062*.55**-4*Math.exp(-z/8)+.005328/1.2*Math.exp(-z/1.2)
      +300*2.687e20/15*3.5e-25*Math.max(0,1-Math.abs(z-25)/15));
  }
  near(solarTransmission(h,mu)[1],Math.exp(-tau),.003);
});
test('GPU lookup coordinates and reference transmittance agree off the grid',()=>{
  const table=transmissionTable();
  for(const h of [.5,8,25,97,250]) for(const u of [.05,.35,.8]) {
    const horizon=horizonCos(h);
    const x=Math.sqrt(u)*(lookupSize-1), y=Math.sqrt(h/topKm)*(lookupSize-1);
    const truth=solarTransmission(h,horizon+u*(1-horizon));
    for(let k=0;k<3;k++) {
      let value=0;
      for(const dx of [0,1]) for(const dy of [0,1]) {
        const weight=(1-Math.abs(Math.floor(x)+dx-x))*(1-Math.abs(Math.floor(y)+dy-y));
        value+=weight*table[4*((Math.floor(y)+dy)*lookupSize+Math.floor(x)+dx)+k]/255;
      }
      near(value,truth[k],.008);
    }
  }
});
test('dark vertical emission columns recover preset rayleighs; individual layers brighten at their own limb',()=>{
  const at=z=>sampleAtmosphere({observerAltitudeKm:500,viewZenithDeg:z,solarZenithDeg:180});
  const column=at(180);
  assert.ok(column.hitsGround);
  for(const [i,line] of column.airglow.entries()) near(line.rayleigh,glowLines[i].verticalR,.003);
  near(wattsPerRayleigh(557.7),2.83443e-10,2e-15);
  const tangent=h=>at(180-Math.asin((RE_KM+h)/(RE_KM+500))*180/Math.PI);
  const green=tangent(97), red=tangent(250);
  assert.ok(!green.hitsGround && !red.hitsGround);
  assert.ok(green.airglow[0].rayleigh>10*column.airglow[0].rayleigh && red.airglow[0].rayleigh<.01);
  assert.ok(red.airglow[3].rayleigh>10*column.airglow[3].rayleigh);
  const space=at(0);
  assert.deepEqual(space.transmittance,[1,1,1]);
  assert.deepEqual(space.solarRadianceWm2SrNm,[0,0,0]);
  assert.ok(space.airglow.every(l=>l.rayleigh===0));
});
test('daytime skylight and nightglow respond independently to solar geometry',()=>{
  const sample=sun=>sampleAtmosphere({observerAltitudeKm:0,viewZenithDeg:0,solarZenithDeg:sun});
  assert.ok(sample(40).solarRadianceWm2SrNm.every(v=>v>0));
  assert.deepEqual(sample(180).solarRadianceWm2SrNm,[0,0,0]);
  assert.ok(sample(40).airglow.every(l=>l.rayleigh===0));
  assert.ok(sample(180).airglow.every(l=>l.rayleigh>0));
});
test('automatic TLE labels accept only a boolean setting',()=>{
  const restored=changeVisibility(defaultVisibility,{mode:'marker',brightness:0,haloSize:7});
  assert.deepEqual(restored,{...defaultVisibility,mode:'marker',haloSize:7,haloBrightness:1});
  assert.throws(()=>changeVisibility(defaultVisibility,{haloBrightness:65}),RangeError);
  assert.equal(changeVisibility(defaultVisibility,{showTleLabels:false}).showTleLabels,false);
  assert.throws(()=>changeVisibility(defaultVisibility,{showTleLabels:0}),TypeError);
});
