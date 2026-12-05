import { test } from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { readFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { sgp4, gstime, twoline2satrec } from 'satellite.js';
import { readPackage } from '../web/data/package.js';
import { sampleTrack } from '../web/states.js';
import { overlayOrbit } from '../src/package/sources.mjs';

const file = new URL('../dist/orbitarium.zip',import.meta.url);
test('lunar pole and prime meridian agree with CSPICE across epochs',async()=>{
  const root=fileURLToPath(new URL('../',import.meta.url));
  const {outputFiles}=await build({stdin:{resolveDir:root,contents:
    "export {lunarQuaternion} from './web/scene/lunar-attitude.js'; export {Quaternion,Vector3} from 'three';"},
    bundle:true,write:false,format:'esm',alias:{three:fileURLToPath(new URL('../web/vendor/three/three.module.min.js',import.meta.url))}});
  const {lunarQuaternion,Quaternion,Vector3}=await import('data:text/javascript;base64,'+Buffer.from(outputFiles[0].contents).toString('base64'));
  // CSPICE pxform(IAU_MOON,J2000) with naif0012.tls and the IAU lunar constants,
  // converted to scene coordinates. Each pair gives the prime meridian and north pole.
  for (const [utc,meridian,pole] of [
    ['2000-01-01T12:00:00Z',[0.784121100051,0.271704548064,-0.557970195455],[-0.022608663682,0.910979745211,0.411830975208]],
    ['2026-12-02T13:00:00Z',[0.980917228019,-0.087920021089,0.173411250117],[0.016164787866,0.925706076046,0.377898082034]],
  ]) {
    const q=lunarQuaternion(Date.parse(utc),new Quaternion(),new Quaternion());
    assert.ok(new Vector3(1,0,0).applyQuaternion(q).distanceTo(new Vector3(...meridian))<1e-9);
    assert.ok(new Vector3(0,1,0).applyQuaternion(q).distanceTo(new Vector3(...pole))<1e-9);
  }
});

test('map states and both trail halves meet the marker in Earth-centered ICRF', { skip:!existsSync(file) },async()=>{
  const {outputFiles} = await build({stdin:{contents:`export {OrbitCatalog} from './web/orbits/catalog.js';
      export {OrbitMotion} from './web/orbits/motion.js'; export {sampleWindow,samplePositionWindow} from './web/orbits/state-window.js';
      export {propagateFixed} from './web/orbits/tle.js'; export {MapTrail} from './web/map/trail.js'; export {Vector3} from 'three';`,resolveDir:fileURLToPath(new URL('../',import.meta.url))},
    bundle:true,write:false,format:'esm',minify:true,alias:{three:fileURLToPath(new URL('../web/vendor/three/three.module.min.js',import.meta.url))}});
  const {OrbitCatalog,OrbitMotion,sampleWindow,samplePositionWindow,propagateFixed,MapTrail,Vector3} = await import('data:text/javascript;base64,'+Buffer.from(outputFiles[0].contents).toString('base64'));
  const pack=await readPackage(await readFile(file));
  const catalog = new OrbitCatalog(pack), w = catalog.world;
  for (const resonance of [1,2]) {
    const record=catalog.targets.find(row=>row.sat?.satrec.irez===resonance)?.sat;
    if (!record) continue;
    const original=twoline2satrec(record.tle1,record.tle2);
    for (const days of [30.2,30.7,30.1,-14.5,-14.49,0.1]) {
      const jd=original.jdsatepoch+days;
      const expected=sgp4(original,(jd-original.jdsatepoch)*1440);
      const out=new Float64Array(6);
      assert.ok(propagateFixed(record,jd,1,0,out,0,true));
      for (const [side,v] of [expected.position,expected.velocity].entries()) {
        for (const [k,coord] of [v.x,v.z,-v.y].entries()) assert.ok(Math.abs(out[side*3+k]*6378.137-coord)<1e-8);
      }
    }
  }
  // A partial refresh can leave a docked module with a different orbit and epoch.
  const zarya=catalog.targets.find(row=>Number(row.norad)===25544);
  const unity=catalog.targets.find(row=>Number(row.norad)===25575);
  assert.ok(zarya?.sat && unity?.sat);
  const older={...unity,sat:{...unity.sat,periodMinutes:unity.sat.periodMinutes-1,satrec:{...unity.sat.satrec,
    jdsatepoch:zarya.sat.satrec.jdsatepoch-2,mo:unity.sat.satrec.mo+0.5}}};
  const pair=new OrbitCatalog({...pack,targets:[older,zarya]});
  const [attached,primary]=pair.targets;
  const stationState=new Float64Array(6),moduleState=new Float64Array(6);
  assert.ok(pair.stateAt(primary,w.now,stationState));
  assert.ok(pair.stateAt(attached,w.now,moduleState));
  assert.deepEqual(moduleState,stationState);
  assert.deepEqual(pair.trail(attached,w.now),pair.trail(primary,w.now));
  const t = w.now, state = new Float64Array(6), native = catalog.byId.get('lro');
  assert.equal(native.track.center,'moon'); assert.ok(catalog.stateAt(native,t,state));
  const relative = new Float64Array(6), moon = new Float64Array(6);
  assert.ok(sampleTrack(native.track,t,relative)); assert.ok(sampleTrack(w.moonTrack,t,moon));
  for (let i=0; i<6; i++) assert.ok(Math.abs(state[i]-relative[i]-moon[i])<1e-7);
  const sat = catalog.targets.find(r => r.sat && catalog.stateAt(r,t,state));
  const jd = t/864e5+2440587.5, pv = sgp4(sat.sat.satrec,(jd-sat.sat.satrec.jdsatepoch)*1440);
  assert.ok(Math.abs(Math.hypot(...state.slice(0,3))-Math.hypot(...Object.values(pv.position)))<1e-6);
  assert.ok(Math.abs(Math.hypot(...state.slice(3))-Math.hypot(...Object.values(pv.velocity)))<1e-9);
  // Use an exact quaternion sample and the inverse rotation to check the direction as well as the range.
  const n = Math.round((t-w.quat.t0)/w.quat.step);
  assert.equal(w.quat.t0+n*w.quat.step,t);
  const [qx,qy,qz,qw] = w.quat.xyzw.slice(4*n,4*n+4);
  const a = state[0], b = state[2], c = -state[1];
  const tx = 2*(-qy*c+qz*b), ty=2*(-qz*a+qx*c), tz=2*(-qx*b+qy*a);
  const fixedX = a+qw*tx-qy*tz+qz*ty;
  assert.ok(Math.abs(fixedX-(pv.position.x*Math.cos(gstime(jd))+pv.position.y*Math.sin(gstime(jd))))<1e-6);
  for (const target of [native,sat]) {
    const position = new Float64Array(3); catalog.positionAt(target,t,position);
    const runs = catalog.trail(target,t);
    for (const end of [runs.filter(r=>!r.future).at(-1).points.slice(-3),runs.find(r=>r.future).points.slice(0,3)]) {
      assert.ok(Math.hypot(...end.map((x,i)=>x-position[i]))<1e-7);
    }
  }
  const subset = new OrbitCatalog(await readPackage(await readFile(file)));
  subset.targets = [native,sat];
  const motion = new OrbitMotion(subset), start = motion.startAt(t);
  const positions = new Float64Array(6), valid = new Uint8Array(2);
  const anchor = new Vector3(), head = new Vector3();
  catalog.positionAt(sat,t,state); anchor.fromArray(state);
  for (const batch of [false,true]) {
    const span={past:120,future:90}, job=catalog.trailSteps(sat,t,0,{batch,span});
    let step;
    do { step=job.next(); } while (!step.done);
    const runs=step.value;
    assert.equal(runs[0].times[0],t-120000);
    assert.equal(runs.at(-1).times.at(-1),t+90000);
    for (const run of runs) {
      for (const pattern of ['solid','dashed','forecast']) {
        const line=new MapTrail(run,sat.color,anchor,pattern);
        line.update(t,span,anchor,.001);
        assert.equal(Boolean(line.material.isLineDashedMaterial),pattern==='dashed' || pattern==='forecast' && run.future);
        line.material.dispose(); line.geometry.dispose();
      }
    }
  }
  const day=86400000;
  const overview=catalog.trailSteps(sat,t,0,{batch:true,span:{past:86400,future:86400},maxTurns:1});
  let overviewStep;
  do { overviewStep=overview.next(); } while (!overviewStep.done);
  const overviewRuns=overviewStep.value;
  assert.equal(overviewRuns[0].times[0],t-day);
  assert.equal(overviewRuns.at(-1).times.at(-1),t+day);
  assert.ok(overviewRuns.length>=4 && overviewRuns.reduce((n,r)=>n+r.times.length,0)<120);
  assert.ok(overviewRuns.every(r=>r.times.at(-1)-r.times[0]<=sat.sat.periodMinutes*60000));
  const lines = catalog.trail(sat,t,30000).map(run=>new MapTrail(run,sat.color,anchor));
  for (const offset of [0,12000]) {
    const from=start+offset;
    motion.windows.set(from,sampleWindow([sat.sat],w,from,from+12000));
    for (const delta of [87.5,6100.25,11999.75]) {
      const time=from+delta;
      assert.ok(motion.update(time,positions,valid));
      for (const [i,row] of subset.targets.entries()) {
        assert.equal(valid[i],1);
        catalog.positionAt(row,time,state);
        assert.ok(Math.hypot(...state.slice(0,3).map((v,k)=>v-positions[i*3+k]))*6378137<2);
      }
      head.fromArray(positions,3);
      for (const line of lines) {
        line.update(time,sat.span,head,0.001);
        const {start,count}=line.geometry.drawRange;
        const i=line.future ? start : start+count-1;
        const tip=new Vector3().fromBufferAttribute(line.vertices,i).add(line.position);
        assert.ok(tip.distanceTo(head)*6378137<0.05,'cached trail junction follows the current subsecond position');
      }
    }
  }
  const stop=start+768000;
  const fast=samplePositionWindow([sat.sat],w,start,stop);
  motion.windows.clear();
  motion.windows.set(start,{...fast,start,end:stop,stride:24});
  for (const u of [0.002,0.037,0.173,0.481,0.76,0.992]) {
    const time=start+(stop-start)*u;
    assert.ok(motion.update(time,positions,valid,-1,64));
    assert.ok(catalog.positionAt(sat,time,state));
    assert.equal(valid[1],1);
    assert.ok(Math.hypot(...state.slice(0,3).map((v,k)=>v-positions[3+k]))*6378137<2);
  }
});
test('sampled trails preserve source boundaries, centers and curvature in all three frames', {skip:!existsSync(file)}, async()=>{
  const root=fileURLToPath(new URL('../',import.meta.url));
  const {outputFiles}=await build({stdin:{resolveDir:root,contents:`
    export {OrbitCatalog} from './web/orbits/catalog.js';
    export {MapTrail} from './web/map/trail.js';
    export {Vector3} from 'three';`},bundle:true,write:false,format:'esm',
    alias:{three:fileURLToPath(new URL('../web/vendor/three/three.module.min.js',import.meta.url))}});
  const {OrbitCatalog,MapTrail,Vector3}=await import('data:text/javascript;base64,'+Buffer.from(outputFiles[0].contents).toString('base64'));
  const cat=new OrbitCatalog(await readPackage(await readFile(file))), w=cat.world, now=w.now;
  const radius=6378.137;
  // The first cubic has an inflection exactly at its midpoint. The second
  // solution starts at the same UTC instant, but uses a different origin.
  const first={t0_ms:now-3600000,t1_ms:now,step_s:3600,n:2,center:'earth',
    rv:Float64Array.of(20000,0,0,0,8,0,22000,0,0,0,8,0)};
  const second={...first,center:'moon',t0_ms:now,t1_ms:now+3600000,
    rv:Float64Array.of(2000,0,0,0,1,0,0,2000,0,-1,0,0)};
  const target={track:{center:'earth',segments:[first,second]},span:{past:3600,future:3600}};
  function expected(segment,time) {
    const state=new Float64Array(6);
    sampleTrack({segments:[segment]},time,state);
    if (segment.center==='moon') {
      const moon=new Float64Array(6);
      sampleTrack(w.moonTrack,time,moon);
      for(let k=0;k<3;k++) state[k]+=moon[k];
    }
    const R=w.frames.matrix(w.frame,time);
    const dot=row=>state[0]*R[3*row]+state[1]*R[3*row+1]+state[2]*R[3*row+2];
    return [dot(0)/radius,dot(2)/radius,-dot(1)/radius];
  }
  for (const frame of ['eci','em','se']) for (const batch of [false,true]) {
    w.frame=frame;
    const job=cat.trailSteps(target,now,0,{batch});
    let result;
    do { result=job.next(); } while(!result.done);
    assert.equal(result.value.length,2);
    const head=new Vector3(...expected(second,now));
    for (const run of result.value) {
      const seg=run.future ? second : first;
      assert.ok(run.times.length>3);
      const endpoint=run.future ? 0 : run.times.length-1;
      const end=new Vector3(...expected(seg,now));
      assert.ok(new Vector3().fromArray(run.points,endpoint*3).distanceTo(end)*radius<1e-6);
      const line=new MapTrail(run,'#fff',head);
      line.update(now,target.span,head,.001);
      assert.ok(new Vector3().fromBufferAttribute(line.vertices,endpoint).add(line.position).distanceTo(end)*radius<.05);
      for (let i=1;i<run.times.length;i++) for(const f of [.2,.5,.8]) {
        const at=(1-f)*run.times[i-1]+f*run.times[i], check=expected(seg,at);
        const error=check.map((x,k)=>x-(1-f)*run.points[3*i-3+k]-f*run.points[3*i+k]);
        assert.ok(Math.hypot(...error)*radius<(batch ? 2.05 : .52),frame+' interpolated chord');
      }
    }
  }
});

test('collector preserves SSCWeb gaps and accepts an MPC helper result with the same packet interface',()=>{
  const start = Date.UTC(2026,0,1), window = {t0_ms:start,t1_ms:start+600000};
  const dates = [0,60,180,240].map(s=>new Date(start+1000*s).toISOString());
  const normalized = overlayOrbit({id:'a',source:'sscweb',name:'A',positions:{step_s:60,dates,axes:[[100,101,104,106],[1,1,2,3],[4,6,7,8]]}},window);
  assert.equal(normalized.track.segments.length,2); assert.equal(normalized.track.segments[1].join_before,'gap');
  const mpc = overlayOrbit({id:'req-X',source:'request',object:{catalog:{name:'X'},track:normalized.track}},window);
  assert.equal(mpc.name,'X'); assert.equal(mpc.track,normalized.track);
});

test('map time follows individual orbit coverage outside the packaged snapshot', {skip:!existsSync(file)}, async()=>{
  const root=fileURLToPath(new URL('../',import.meta.url));
  const {outputFiles}=await build({stdin:{resolveDir:root,contents:
    "export {OrbitCatalog,orbitCoverage} from './web/orbits/catalog.js'; export {OrbitMotion} from './web/orbits/motion.js';"},
    bundle:true,write:false,format:'esm',minify:true,alias:{three:fileURLToPath(new URL('../web/vendor/three/three.module.min.js',import.meta.url))}});
  const {OrbitCatalog,OrbitMotion,orbitCoverage}=await import('data:text/javascript;base64,'+Buffer.from(outputFiles[0].contents).toString('base64'));
  const pack=await readPackage(await readFile(file)), catalog=new OrbitCatalog(pack);
  const after=Date.parse(pack.core.meta.window.stop_utc)+86400000;
  const sat=catalog.targets.find(t=>String(t.norad)==='5'), state=new Float64Array(6);
  assert.equal(catalog.targets.length,pack.targets.length);
  assert.ok(catalog.stateAt(sat,after,state));
  assert.equal(orbitCoverage(sat,after).kind,'tle');
  const jd=sat.sat.satrec.jdsatepoch, expected=sgp4(twoline2satrec(sat.sat.tle1,sat.sat.tle2),(after/864e5+2440587.5-jd)*1440);
  assert.ok(Math.abs(Math.hypot(...state.slice(0,3))-Math.hypot(...Object.values(expected.position)))<1e-6);
  assert.ok(catalog.trail(sat,after).some(run=>run.future && run.times[0]===after));
  const workerStart=new OrbitMotion(catalog).startAt(after);
  assert.ok(workerStart<=after && after<workerStart+12000);
  assert.equal(catalog.stateAt(sat,Date.UTC(1900,0,1),state),false);
  assert.equal(orbitCoverage(sat,Date.UTC(1900,0,1)).kind,'none');

  const sample=catalog.targets.find(target=>target.track && target.alternate);
  const a={...sample.track.segments[0],openEnd:false};
  const b={...a,openStart:false,t0_ms:a.t1_ms+60000,t1_ms:a.t1_ms+120000};
  const gapped={...sample,track:{...sample.track,segments:[a,b],t1_ms:b.t1_ms}};
  assert.equal(orbitCoverage(gapped,a.t1_ms).kind,'samples');
  assert.equal(orbitCoverage(gapped,a.t1_ms+50000).nearestMs,a.t1_ms+60000);
  assert.equal(orbitCoverage(gapped,a.t1_ms+50000).kind,'none');
  assert.equal(catalog.stateAt(gapped,a.t1_ms+50000,state),false);
  const missing={id:'missing',span:{past:86400,future:86400}};
  assert.equal(orbitCoverage(missing,after).nearestMs,null);
  assert.equal(catalog.stateAt(missing,after,state),false);
  assert.deepEqual(catalog.trail(missing,after),[]);
});

test('divergent SGP4 positions are rejected even when the propagator returns finite vectors',async()=>{
  const {outputFiles}=await build({entryPoints:[fileURLToPath(new URL('../web/orbits/tle.js',import.meta.url))],
    bundle:true,write:false,format:'esm',minify:true,alias:{three:fileURLToPath(new URL('../web/vendor/three/three.module.min.js',import.meta.url))}});
  const {propagateFixed}=await import('data:text/javascript;base64,'+Buffer.from(outputFiles[0].contents).toString('base64'));
  const satrec=twoline2satrec('1 37518U 93036BMX 26299.49282591  .02105172  27395-2  58389-2 0  9994',
    '2 37518  73.9433 348.2421 0013743 340.2257  19.8444 15.94195594707657');
  const t=Date.UTC(2026,11,2)/86400000+2440587.5, out=new Float64Array(6);
  assert.ok(sgp4(satrec,(t-satrec.jdsatepoch)*1440)?.position);
  assert.equal(propagateFixed({satrec},t,1,0,out,0,true),false);
  assert.equal(propagateFixed({satrec},satrec.jdsatepoch,1,0,out,0,true),true);
  const geo=twoline2satrec('1 41866U 16071A   26317.44466097 -.00000079  00000-0  00000+0 0  9995',
    '2 41866   0.7079  83.5262 0002381 168.4150 216.0293  1.00271602 36602');
  assert.equal(propagateFixed({satrec:geo},t,1,0,out,0,true),true);
});
