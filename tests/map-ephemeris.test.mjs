import test from 'node:test';
import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import data from '../web/assets/de440s-context.json' with {type:'json'};
import {startupEphemeris} from '../src/package/browser-bundle.mjs';
import { mapEphemeris } from '../web/ephemeris.js';
import { sampleTrack } from '../web/states.js';

test('long-range geometric states and terrestrial orientation agree with DE440s and Skyfield ITRS', async () => {
  const root=fileURLToPath(new URL('../',import.meta.url));
  const result=await build({stdin:{resolveDir:root,contents:"export {World} from './web/model.js'; export {Vector3,Quaternion} from 'three';"},
    alias:{three:resolve(root,'web/vendor/three/three.module.min.js')},bundle:true,write:false,format:'esm'});
  const {World,Quaternion,Vector3}=await import('data:text/javascript;base64,'+Buffer.from(result.outputFiles[0].contents).toString('base64'));
  const e=mapEphemeris(), workerWorld={quat:{t0:0,n:2,step:1,extended:e.attitude}};
  // Independent direct SPK evaluations using Skyfield with the project's builtin timescale.
  // rv is geometric geocentric ICRF (km, km/s); axis is Greenwich in scene axes.
  const samples=[
    [-3786825600,[-262484.82334,230687.18979,93859.92091,-0.78136406,-0.72507959,-0.21076175],
      [31562918.28054,-131789131.07607,-57190040.01304,29.57235499,5.95336723,2.58570234],
      [-0.21386695,-0.00284288,-0.97685866]],
    [1822737600,[-72820.00246,-343881.03848,-178111.90966,0.96305124,-0.24265904,-0.04713495],
      [-146538169.06008,-27706707.13926,-12009656.69196,6.50762285,-26.66949972,-11.55995474],
      [-0.97202281,0.00265036,0.23487151]],
    [5680281600,[199545.78202,-310780.81295,-147416.04097,0.83659563,0.51781681,0.13081261],
      [21431813.58582,-133559037.46446,-57851728.49634,29.96416110,4.09417492,1.77124571],
      [-0.14582710,0.00237385,-0.98930724]],
  ];
  for (const [seconds,moon,sun,greenwich] of samples) {
    const t=seconds*1000;
    for (const [track,expected] of [[e.moonTrack,moon],[e.sunTrack,sun]]) {
      const rv=new Float64Array(6);
      assert.ok(sampleTrack(track,t,rv));
      const diff=rv.map((v,k)=>v-expected[k]);
      assert.ok(Math.hypot(...diff.slice(0,3))<0.15);
      assert.ok(Math.hypot(...diff.slice(3))<0.00001);
    }
    const q=World.prototype.earthQuaternion.call(workerWorld,t,new Quaternion(),new Quaternion(),new Quaternion());
    assert.ok(new Vector3(1,0,0).applyQuaternion(q).distanceTo(new Vector3(...greenwich))<1e-5);
  }
  assert.equal(sampleTrack(e.moonTrack,e.t0-1,[]),null);
  assert.equal(sampleTrack(e.sunTrack,e.t1+1,[]),null);
});

test('startup ephemeris retains the full Moon and Sun states and attitude knots across its window',()=>{
  const full=mapEphemeris(data), seed=startupEphemeris(data,Date.UTC(2026,11,4)), preview=mapEphemeris(seed);
  assert.ok(seed.coefficients.length<data.coefficients.length/100);
  for (const t of [preview.t0,Date.UTC(2026,11,4),preview.t1]) {
    for (const key of ['moonTrack','sunTrack']) {
      const rv=new Float64Array(6), expected=new Float64Array(6);
      assert.ok(sampleTrack(preview[key],t,rv) && sampleTrack(full[key],t,expected));
      for (let i=0;i<6;i++) assert.ok(Math.abs(rv[i]-expected[i])<1e-4);
    }
  }
  const offset=(preview.t0-full.t0)/full.attitude.step*4;
  assert.deepEqual(preview.attitude.xyzw,full.attitude.xyzw.slice(offset,offset+preview.attitude.xyzw.length));
  mapEphemeris(data);
});
