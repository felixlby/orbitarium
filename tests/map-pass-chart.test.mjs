import test from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { fileURLToPath } from 'node:url';

const root=fileURLToPath(new URL('../',import.meta.url));
const bundle=await build({entryPoints:[root+'/web/map/pass-chart.js'],bundle:true,format:'esm',write:false,
  alias:{three:root+'/web/vendor/three/three.module.min.js'}});
const {visiblePass,passAtWindow,skyProjection,observerSkyFrame,equatorialGrid}=await import('data:text/javascript;base64,'+Buffer.from(bundle.outputFiles[0].contents).toString('base64'));
const at=t=>({azimuth:((t/1000)%360+360)%360,elevation:35*(1-((t-90000)/60000)**2)});
const almost=(a,b)=>assert.ok(Math.abs(a-b)<110,`expected ${a} near ${b}`);

test('all-sky daylight suppresses the brightest star and twilight reveals bright stars before faint stars',async()=>{
  const skyBundle=await build({entryPoints:[root+'/web/map/pass-sky.js'],bundle:true,format:'esm',write:false,
    alias:{three:root+'/web/vendor/three/three.module.min.js'}});
  const {chartField}=await import('data:text/javascript;base64,'+Buffer.from(skyBundle.outputFiles[0].contents).toString('base64'));
  const world={earthQuaternion:(t,q)=>q.identity(),sunTrack:{segments:[{t0_ms:0,t1_ms:180,sample:(t,out)=>{
    const h=(90-t)*Math.PI/180;
    out[0]=6378+1.5e8*Math.sin(h);out[1]=1.5e8*Math.cos(h);
  }}]}};
  const site={position:[6378,0,0],east:[0,1,0],north:[0,0,1],up:[1,0,0]};
  const stars=[-1.44,2,5.45].map(mag=>({mag,direction:{x:1,y:0,z:0},color:'#fff'}));
  const field=t=>chartField(world,site,t,stars);
  assert.equal(field(32).sky.phase,'Daylight');assert.equal(field(32).visible.length,0);
  assert.deepEqual(field(96).visible.map(s=>s.mag),[-1.44]);
  assert.equal(field(120).sky.phase,'Night');assert.equal(field(120).visible.length,3);
  assert.equal(field(300).sky,null);
});

test('next and in-progress passes cover the entire positive elevation arc', async()=>{
  for (const now of [0,95000]) {
    const r=await visiblePass(at,[[0,200000]],now,180000);
    almost(r.start,30000); almost(r.stop,150000); almost(r.peak,90000);
    assert.ok(r.hasRise && r.hasSet);
    assert.ok(r.points.length>=3 && r.points.every(p=>p.elevation>=0));
    almost(r.points[0].time,r.start); almost(r.points.at(-1).time,r.stop);
  }
});

test('pass crossing the prediction horizon is traced to the actual setting',async()=>{
  const r=await visiblePass(at,[[0,200000]],0,65000);
  almost(r.stop,150000); assert.equal(r.hasSet,true);
});

test('search separates missing data, no pass and coverage-clipped continuous visibility',async()=>{
  assert.equal((await visiblePass(()=>null,[[0,300000]],0,100000)).kind,'unavailable');
  assert.equal((await visiblePass(()=>({elevation:-5}),[[0,300000]],0,100000)).kind,'none');
  const r=await visiblePass(()=>({azimuth:1,elevation:60}),[[0,40000],[80000,100000]],10000,80000);
  assert.equal(r.start,0); assert.equal(r.stop,40000);
  assert.equal(r.hasRise,false); assert.equal(r.hasSet,false);
});

test('sky chart projects the zenith to the center and places east to the left when looking up',()=>{
  assert.ok(Math.hypot(...skyProjection(145,90))<1e-10);
  assert.deepEqual(skyProjection(0,0).map(Math.round),[-0,-1]);
  assert.ok(skyProjection(90,0)[0]<-.999 && skyProjection(270,0)[0]>.999);
});

test('a continuously visible target displays a bounded interval and keeps both boundaries open',async()=>{
  const result=await visiblePass(()=>({elevation:35,azimuth:90}),[[-100000,300000]],0,200000,()=>false,180000);
  assert.equal(result.start,0);assert.equal(result.stop,180000);
  assert.equal(result.hasRise,false);assert.equal(result.hasSet,false);
  assert.ok(result.points.every(p=>p.time>=0 && p.time<=180000));
});

test('a search cancelled during target changes returns no chart',async()=>{
  const result=await visiblePass(()=>({elevation:10,azimuth:0}),[[0,90000]],0,85000,()=>true);
  assert.equal(result,null);
});

test('a selected observing record opens its own revolution and cannot silently advance to the next rise',async()=>{
  const period=180000,sample=t=>at(t%period);
  const runs=[[0,3*period]];
  const second=await passAtWindow(sample,runs,{start:period+60000,peak:period+90000,stop:period+115000});
  assert.equal(second.kind,'pass');almost(second.start,period+30000);almost(second.stop,period+150000);
  const before={start:period+5000,peak:period+10000,stop:period+18000};
  assert.equal((await passAtWindow(sample,runs,before)).kind,'unavailable');
  const straddlesGap=await passAtWindow(sample,[[0,period+80000],[period+85000,3*period]],
    {start:period+75000,peak:period+90000,stop:period+100000});
  assert.equal(straddlesGap.kind,'unavailable');
});

test('equatorial coordinates follow site latitude and Earth attitude at the supplied UTC epoch',()=>{
  const hour=3600000;
  const world={earthQuaternion:(time,q)=>q.setFromAxisAngle({x:0,y:1,z:0},time/hour*Math.PI/12)};
  const lat=45*Math.PI/180;
  const site={east:[0,1,0],north:[-Math.sin(lat),0,Math.cos(lat)],up:[Math.cos(lat),0,Math.sin(lat)]};
  const start=observerSkyFrame(world,site,0), later=observerSkyFrame(world,site,6*hour);
  assert.ok(Math.abs(start.equatorial(0,45).altitude-90)<1e-10);
  assert.ok(Math.abs(later.equatorial(90,45).altitude-90)<1e-10);
  const north=later.equatorial(180,90),east=later.equatorial(180,0), west=later.equatorial(0,0);
  assert.ok(Math.abs(north.xy[0])<1e-10 && Math.abs(north.xy[1]+.5)<1e-10);
  assert.ok(Math.abs(east.xy[0]+1)<1e-10 && Math.abs(west.xy[0]-1)<1e-10);
});

test('equatorial grid clips separate visible runs at the true local horizon',()=>{
  const world={earthQuaternion:(time,q)=>q.identity()};
  const site={east:[0,1,0],north:[0,0,1],up:[1,0,0]};
  const grid=equatorialGrid(observerSkyFrame(world,site,0));
  const equator=grid.find(line=>line.label==='Dec 0°');
  assert.equal(equator.paths.length,2,'the far hemisphere divides 0–360° into two visible paths');
  for (const path of grid.flatMap(line=>line.paths)) for(const p of path) {
    assert.ok(p.altitude>=-.002);
    assert.ok(p.xy.every(Number.isFinite) && Math.hypot(...p.xy)<=1.00003);
  }
  assert.ok(grid.some(line=>line.label==='RA 0h' && line.paths.length));
});
