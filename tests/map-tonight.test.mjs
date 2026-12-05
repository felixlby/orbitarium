import test from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { fileURLToPath } from 'node:url';
const root=fileURLToPath(new URL('../',import.meta.url));
const bundle=await build({entryPoints:[root+'/web/map/tonight-windows.js'],bundle:true,format:'esm',write:false,
  alias:{three:root+'/web/vendor/three/three.module.min.js'}});
const {nightBounds,nightDate,nightTargetRuns,observingNight,observingWindows}=await import('data:text/javascript;base64,'+Buffer.from(bundle.outputFiles[0].contents).toString('base64'));
const hour=3600000,minute=60000,day=24*hour;
const close=(a,b,ms=160)=>assert.ok(Math.abs(a-b)<=ms,`${a} should be within ${ms} ms of ${b}`);

test('site night follows longitude across midnight and the date line, independently of browser timezone',()=>{
  const utc=Date.parse('2026-12-05T18:30:00Z'); // 02:30 locally at 120 E.
  assert.equal(nightDate(utc,120,-18),'2026-12-05');
  assert.equal(nightDate(utc+7*hour,120,15),'2026-12-06');
  assert.equal(nightDate(utc,-150,10),'2026-12-05');
  const a=nightBounds('2026-12-06',179),b=nightBounds('2026-12-05',-179);
  assert.equal(a[1]-a[0],day);close(a[0]-b[0],8*minute,1);
});

test('solar threshold cuts both twilight endpoints and separates polar day, polar night and absent coverage',async()=>{
  const sun=t=>30*Math.cos(2*Math.PI*t/day);
  const night=await observingNight(sun,[0,day],[[0,day]],-15);
  assert.equal(night.runs.length,1);close(night.runs[0][0],8*hour);close(night.runs[0][1],16*hour);
  assert.equal(night.partial,false);
  assert.deepEqual((await observingNight(()=>-25,[0,day],[[0,day]],-18)).runs,[[0,day]]);
  assert.deepEqual((await observingNight(()=>12,[0,day],[[0,day]],0)).runs,[]);
  const gap=await observingNight(()=>null,[0,day],[[0,day]],-6);
  assert.equal(gap.sampled,false);assert.equal(gap.partial,true);
  const partial=await observingNight(()=>-25,[0,day],[[0,hour],[3*hour,4*hour]],-18);
  assert.deepEqual(partial.runs,[[0,hour],[3*hour,4*hour]]);assert.equal(partial.partial,true);
});

test('elevation and shadow transition split a pass; filtered peaks remain inside each visible interval',async()=>{
  const at=t=>({elevation:50-5*Math.abs(t/minute-5),lit:Math.min(1,Math.max(0,Math.abs(t/minute-5)-.5)),sunElevation:-12});
  const opts={minElevation:35,lighting:'sunlit'};
  const {rows}=await observingWindows(at,[[0,10*minute]],opts);
  assert.equal(rows.length,2);
  close(rows[0].start,2*minute);close(rows[0].stop,4.5*minute);
  close(rows[1].start,5.5*minute);close(rows[1].stop,8*minute);
  for (const row of rows) assert.ok(row.peak>=row.start && row.peak<=row.stop);
  const full=await observingWindows(at,[[0,10*minute]],{...opts,lighting:'full'});
  close(full.rows[0].stop,3.5*minute);close(full.rows[1].start,6.5*minute);
  const shadow=await observingWindows(at,[[0,10*minute]],{...opts,lighting:'shadow'});
  assert.equal(shadow.rows.length,1);close(shadow.rows[0].peak,5*minute);
});

test('clamped target arcs keep coverage gaps and omit unknown lighting under active illumination filters',async()=>{
  const target={track:{segments:[{t0_ms:0,t1_ms:minute},{t0_ms:2*minute,t1_ms:3*minute,join:'gap'}]}};
  const runs=nightTargetRuns(target,[[minute/2,3*minute]]);
  assert.deepEqual(runs,[[minute/2,minute],[2*minute,3*minute]]);
  const at=()=>({elevation:30,azimuth:0});
  const any=await observingWindows(at,runs,{minElevation:10,lighting:'any'});
  assert.equal(any.rows.length,2);
  const filtered=await observingWindows(at,runs,{minElevation:10,lighting:'sunlit'});
  assert.equal(filtered.rows.length,0);assert.equal(filtered.missing,true);
  assert.equal(await observingWindows(at,runs,{minElevation:10,lighting:'any'},()=>true),null);
});
