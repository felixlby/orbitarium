import test from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { fileURLToPath } from 'node:url';
import { geoidHeightM } from '../web/map/geoid.js';
import { diameterOf, fluxRatio, visualMagnitude, lambertPhase } from '../web/map/photometry.js';

const root=fileURLToPath(new URL('../',import.meta.url));
const bundle=await build({entryPoints:[root+'/web/map/ground-observer.js'],bundle:true,format:'esm',write:false,
  alias:{three:root+'/web/vendor/three/three.module.min.js'}});
const {geodeticSite,lookAngles,groundObserver,passIntervals,findPass}=await import('data:text/javascript;base64,'+
  Buffer.from(bundle.outputFiles[0].contents).toString('base64'));

test('Lambert sphere obeys inverse square, size, geometric phase and Earth shadow',()=>{
  const full=fluxRatio(2,.2,1000,1);
  assert.ok(Math.abs(full-2e-13)<1e-25);
  assert.equal(lambertPhase(-1),0);
  assert.equal(visualMagnitude(fluxRatio(2,.2,1000,1,0)),Infinity);
  assert.equal(diameterOf({norad:5}),.165);
  assert.equal(diameterOf({norad:'unknown'}),null);
  assert.ok(Math.abs(visualMagnitude(full)-4.97742501084)<1e-8);
  assert.ok(Math.abs(fluxRatio(4,.2,1000,1)/full-4)<1e-12);
  assert.ok(Math.abs(fluxRatio(2,.2,2000,1)/full-.25)<1e-12);
  assert.ok(Math.abs(lambertPhase(0)-1/Math.PI)<1e-12);
});

test('WGS84 ENU has the correct polar radius and azimuth orientation',()=>{
  const station=geodeticSite(0,90);
  assert.ok(Math.abs(geodeticSite(90,0).position[2]-6356.752314245)<1e-8);
  assert.equal(lookAngles(station,0,6378.137+500,0).range,500);
  assert.ok(Math.abs(lookAngles(station,0,6378.137+500,0).elevation-90)<1e-12);
  assert.ok(Math.abs(lookAngles(station,-500,6378.137,0).azimuth-90)<1e-10);
  const cat={world:{earthQuaternion:(t,q)=>q.setFromAxisAngle({x:0,y:1,z:0},Math.PI/2)},
    stateAt(target,t,out){ out.set([0,6878.137,0,0,0,0]); return true; }};
  const observed=groundObserver(cat,{},geodeticSite(0,0))(0);
  assert.ok(Math.abs(observed.range-500)<1e-10);
  assert.ok(Math.abs(observed.elevation-90)<1e-10);
});

test('rise/peak/set solve true geometric horizon and respect split arcs',async()=>{
  const e=t=>20*(1-((t-60000)/30000)**2);
  const result=await findPass(e,[[0,120000]],11000);
  for(const [actual,expected] of [[result.rise,30000],[result.peak,60000],[result.set,90000]])
    assert.ok(Math.abs(actual-expected)<100);
  const runs=passIntervals({track:{segments:[{t0_ms:10000,t1_ms:40000},{t0_ms:80000,t1_ms:100000}]}},0,120000);
  assert.deepEqual(runs,[[10000,40000],[80000,100000]]);
  assert.equal((await findPass(e,runs,5000)).set,null,'missing samples cannot supply a set time');
  assert.equal((await findPass(e,[[60000,120000]],5000)).rise,null,'ongoing pass stays open at the start');
  assert.deepEqual(await findPass(()=>null,[[0,1]],1000),{none:true,sampled:false});
  const grazing=t=>.001*(1-((t-62000)/2000)**2);
  assert.ok(Math.abs((await findPass(grazing,[[0,120000]],15000)).peak-62000)<100);
});

test('range and peak report coverage limits even for always-up objects',async()=>{
  const r=await findPass(()=>30,[[0,76000]],15000);
  assert.equal(r.rise,null);assert.equal(r.set,null);assert.equal(r.elevation,30);
  assert.equal(await findPass(()=>1,[[0,30]],1,()=>true),null);
});

test('site height is applied along local up, including negative heights and EGM96 offsets',()=>{
  const pole=geodeticSite(90,0,1800);
  assert.ok(Math.abs(pole.position[2]-6358.552314245)<1e-8);
  const coast=geodeticSite(0,90,-100);
  assert.ok(Math.abs(lookAngles(coast,0,6878.137,0).range-500.1)<1e-9);
  assert.ok(Math.abs(geoidHeightM(0,0)-17.16158)<0.05);
  assert.ok(Math.abs(geoidHeightM(-90,45)+29.53385)<0.05);
  assert.equal(geoidHeightM(34.5,-180),geoidHeightM(34.5,180));
});
