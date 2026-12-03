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
