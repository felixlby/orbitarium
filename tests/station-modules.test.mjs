import test from 'node:test';
import assert from 'node:assert/strict';
import {linkStationModules,stationSolution,stationMarkerDuplicates,distinctStationWindows} from '../web/orbits/station-modules.js';
import {RE_KM} from '../web/states.js';
import {build} from 'esbuild';
import {fileURLToPath} from 'node:url';

const root=fileURLToPath(new URL('../',import.meta.url));
const {outputFiles}=await build({entryPoints:[root+'web/orbits/motion.js'],bundle:true,write:false,format:'esm',
  alias:{three:root+'web/vendor/three/three.module.min.js'}});
const {OrbitMotion}=await import('data:text/javascript;base64,'+Buffer.from(outputFiles[0].contents).toString('base64'));

const now = Date.UTC(2026,11,4);

test('only identical windows for the same docked station are consolidated',()=>{
  const core=row(48274,now),module=row(53239,now),other=row(99999,now);
  linkStationModules([module,other,core]);
  const entry=(target,start)=>({target,start,peak:start+10000,stop:start+20000});
  const current=entry(core,now),attached=entry(module,now),later=entry(module,now+6000000);
  const independent=entry(other,now),approach=Date.UTC(2022,6,24,10);
  const arrival=entry(module,approach),station=entry(core,approach);
  const rows=[attached,current,independent,later,arrival,station];
  assert.deepEqual(distinctStationWindows(rows,core.id),[current,independent,later,arrival,station]);
  assert.deepEqual(distinctStationWindows(rows,module.id),[attached,independent,later,arrival,station]);
});
function row(id,epoch) {
  return {id:String(id),norad:id,sat:{satrec:{jdsatepoch:epoch/86400000+2440587.5}}};
}

test('mixed-age station records share the newest worker slot without changing catalog identity',()=>{
  const unity=row(25575,now-270*86400000), zarya=row(25544,now), debris=row(99999,now);
  const targets=[unity,debris,zarya], groups=linkStationModules(targets);
  const motion=new OrbitMotion({targets,world:{t0:now-1000,t1:now+1000}});
  motion.snapshot={start:now,rv:Float64Array.from([1,2,3,4,5,6,7,8,9])};
  const positions=new Float64Array(9),valid=new Uint8Array(3);
  assert.ok(motion.update(now,positions,valid));
  assert.deepEqual(positions.slice(0,3),positions.slice(6));
  assert.deepEqual(Array.from(positions.slice(0,3)),[7/RE_KM,9/RE_KM,-8/RE_KM]);
  assert.equal(positions[3],4/RE_KM);
  assert.equal(stationSolution(unity.stationMember,now).target,zarya);
  assert.ok(unity.sat.satrec.jdsatepoch < zarya.sat.satrec.jdsatepoch);
  assert.equal(stationSolution(unity.stationMember,Date.UTC(1998,11,6)),null);
  const duplicates=new Set();
  stationMarkerDuplicates(groups,now,null,valid,duplicates);
  assert.deepEqual([...duplicates],[0]);
  stationMarkerDuplicates(groups,now,unity.id,valid,duplicates);
  assert.deepEqual([...duplicates],[2]);
  zarya.hidden=true;
  stationMarkerDuplicates(groups,now,null,valid,duplicates);
  assert.equal(duplicates.size,0);
});

test('independent arrivals, epoch ties and docking boundaries',()=>{
  const zarya=row(25544,now), unity=row(25575,now), nauka=row(49044,now+1000);
  linkStationModules([unity]);
  assert.equal(stationSolution(unity.stationMember,now).target,unity);
  linkStationModules([unity,nauka,zarya]);
  assert.equal(stationSolution(zarya.stationMember,now).target,nauka);
  const beforeNauka=Date.UTC(2010,0,1);
  assert.equal(stationSolution(unity.stationMember,beforeNauka).target,zarya);
  assert.equal(stationSolution(nauka.stationMember,beforeNauka),null);
  const predocking=row(25575,Date.UTC(1998,11,6));
  linkStationModules([predocking]);
  assert.equal(stationSolution(predocking.stationMember,now),null);
});
