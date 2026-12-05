import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { mergeTracks, readPackage } from '../web/data/package.js';
import { trajectoryRequestWindow } from '../web/map/imports.js';
import { sampleTrack } from '../web/states.js';
import { buildPackage } from '../src/package/build.mjs';

test('trajectory requests follow the playhead, including dates before the packaged ephemeris', () => {
  const epoch = Date.UTC(2010,9,12,3,12,37);
  const {start,end} = trajectoryRequestWindow(epoch);
  assert.equal(start, Date.UTC(2010,8,27,3,12));
  assert.equal(end, Date.UTC(2010,9,27,3,12));
});

test('publishing retains removed stable identities, historical samples and fresh same-NORAD elements across editions',async()=>{
  const dir=await mkdtemp(join(tmpdir(),'orbitarium-history-'));
  try {
    await writeFile(join(dir,'core.js'),await readFile(new URL('../dist/data/core.js',import.meta.url)));
    const stamp='2026-11-30T12:00:00Z', metadata={id:'historical-probe',name:'Original probe',norad:5,regime:'OTHER'};
    const track={center:'earth',dtype:'f64',segments:[{t0_ms:1000,n:2,step_s:60,
      rv:Buffer.from(new Float64Array([7100,1,1,1,1,1,7100,1,1,1,1,1]).buffer).toString('base64')}]};
    const registration=(key,value)=>writeFile(join(dir,key+'.js'),'CLE.register("'+key+'",'+JSON.stringify(value)+');');
    const make=async(date,rows,tracks,out,previous,tle)=>{
      await registration('catalog',{built_utc:date,regimes:[{key:'OTHER',color:'#ffffff'}],targets:rows,chunks:['targets-fixture']});
      await registration('targets-fixture',{targets:tracks});
      await buildPackage({data:dir,out,previous,tle});
    };
    const first=join(dir,'old.zip'), next=join(dir,'new.zip'), tle=join(dir,'active.tle');
    const identity={id:'metadata-only',name:'No trajectory',regime:'OTHER'};
    await make(stamp,[metadata,identity],{[metadata.id]:{track}},first);
    await writeFile(tle,['VANGUARD','1 00005U 58002B   26317.00642301  .00000402  00000-0  53269-3 0  9999',
      '2 00005  34.2428 214.9789 1839381  89.5747 291.4184 10.86099202459467'].join('\n'));
    await make('2026-12-05T12:00:00Z',[],{},next,first,tle);
    await make('2026-12-06T12:00:00Z',[],{},next,next,tle);
    const {targets}=await readPackage(await readFile(next));
    assert.deepEqual(targets.map(r=>r.id).sort(),[metadata.id,identity.id].sort());
    const probe=targets.find(r=>r.norad), at=new Float64Array(6);
    assert.equal(probe.archivedCatalogUtc,stamp); assert.equal(probe.alternate.sat.origin,'active.tle');
    assert.ok(sampleTrack(probe.track,31000,at)); assert.equal(at[0],7100);
    assert.equal(sampleTrack(probe.track,62000,at),null);
    assert.equal(targets.find(r=>r.id===identity.id).orbit,null);
    await make('2026-12-07T12:00:00Z',[metadata],{[metadata.id]:{track}},next,next,tle);
    const recovered=(await readPackage(await readFile(next))).targets.find(r=>r.id===metadata.id);
    assert.equal(recovered.archivedCatalogUtc,undefined);
  } finally { await rm(dir,{recursive:true,force:true}); }
});

test('updated samples replace only their own intervals and preserve interpolation on the old grid', () => {
  function track(src, center, spans) {
    const segments = spans.map(([start,end]) => ({
      t0_ms:start,t1_ms:end,step_s:(end-start)/1000,n:2,src,
      rv:new Float64Array([start/1000,0,0,1,0,0,end/1000,0,0,1,0,0]),
    }));
    return {center,segments,t0_ms:segments[0].t0_ms,t1_ms:segments.at(-1).t1_ms};
  }
  const original = track('native','moon',[[0,20000]]);
  const first = mergeTracks(original,track('previous','earth',[[4250,7250],[30000,32000]]));
  const final = mergeTracks(first,track('fresh','earth',[[5000,6000],[12250,19250]]));
  const state = new Float64Array(6);
  for (const [t,src,center] of [[2000,'native','moon'],[4250,'previous','earth'],[5000,'fresh','earth'],
    [6000,'fresh','earth'],[6250,'previous','earth'],[7250,'previous','earth'],[8000,'native','moon'],
    [19250,'fresh','earth'],[19375,'native','moon'],[32000,'previous','earth']]) {
    const seg = sampleTrack(final,t,state);
    assert.equal(seg.src,src);
    assert.equal(seg.center ?? final.center,center);
    assert.ok(Math.abs(state[0]-t/1000) < 1e-9);
  }
  assert.equal(sampleTrack(final,25000,state),null);
  assert.equal(sampleTrack(final,32001,state),null);
});

test('the package keeps native coverage and imported arcs outside its original scene dates', async () => {
  const folder = await mkdtemp(join(tmpdir(),'orbitarium-overlay-'));
  try {
    const dir = fileURLToPath(new URL('../dist/data/',import.meta.url));
    const sidecar = async key => {
      const body = (await readFile(join(dir,key+'.js'),'utf8')).trim();
      return JSON.parse(body.slice(body.indexOf(',')+1,body.lastIndexOf(')')));
    };
    const cat = await sidecar('catalog');
    const native = cat.targets.find(t => t.drawn && t.chunk);
    const utc = Date.UTC(2003,0,1);
    const times = offset => [0,1,2].map(m => new Date(utc + offset + m*60000).toISOString());
    const overlay = offset => ({id:native.id,name:native.name,source:'sscweb',
      positions:{dates:times(offset),step_s:60,axes:[[10,11,12],[1,1,1],[1,1,1]]}});
    const input = join(folder,'input.json'), out = join(folder,'edition.zip');
    await writeFile(input,JSON.stringify([overlay(0),overlay(600000)]));
    await buildPackage({data:dir,overlays:[input],out});
    const pack = await readPackage(await readFile(out));
    const merged = pack.targets.find(t => t.id===native.id).track;
    const state = new Float64Array(6);
    assert.ok(sampleTrack(merged,utc+60000,state));
    assert.equal(sampleTrack(merged,utc+300000,state),null);
    assert.ok(sampleTrack(merged,utc+660000,state));
    const base = (await sidecar(native.chunk)).targets[native.id].track;
    assert.ok(sampleTrack(merged,base.segments[0].t0_ms,state));
  } finally { await rm(folder,{recursive:true,force:true}); }
});

test('mission reconstruction wins at both ends regardless of load order and the newest prediction fills the rest', () => {
  const track = (kind,id,publishedUtc,start,end) => ({center:'earth',t0_ms:start,t1_ms:end,segments:[{
    t0_ms:start,t1_ms:end,step_s:(end-start)/1000,n:2,src:id,rv:new Float64Array(12),
    product:{kind,id,publishedUtc},
  }]});
  const latest='2026-12-03T00:00:00Z', earlier='2026-12-02T00:00:00Z';
  const definitive=track('reconstructed','definitive',earlier,1000,3000);
  const forecast=track('prediction','new forecast',latest,0,5000);
  const obsolete=track('prediction','obsolete forecast',earlier,0,7000);
  const archive=track('final','final archive',earlier,-8000,-5000);
  const pick=(track,t)=>sampleTrack(track,t,new Float64Array(6))?.src;
  for (const order of [[definitive,forecast,obsolete,archive],[archive,obsolete,forecast,definitive]]) {
    const merged=order.reduce(mergeTracks,null);
    for (const [time,id] of [[-6000,'final archive'],[-1000,undefined],[999,'new forecast'],
      [1000,'definitive'],[3000,'definitive'],[3001,'new forecast'],[5000,'new forecast'],[6000,'obsolete forecast']]) {
      assert.equal(pick(merged,time),id,String(time));
    }
  }
});
