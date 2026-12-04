import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile, mkdtemp, rm} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {unzipSync, zipSync, strToU8} from 'fflate';
import {buildLiveBackup} from '../src/package/live-backup.mjs';
import {loadLiveCatalog} from '../web/data/live-catalog.js';

test('each opening rechecks upstream, accepts newer epochs, and isolates unavailable sources and backup files',async t=>{
  const folder=await mkdtemp(path.join(os.tmpdir(),'orbitarium-live-'));
  t.after(()=>rm(folder,{recursive:true,force:true}));
  const raw=unzipSync(await readFile('dist/orbitarium.zip'));
  const catalog=JSON.parse(Buffer.from(raw['catalog.json']));
  const rows=catalog.targets.filter(r=>r.source!=='keeptrack').map(({alternateTle,...r})=>r);
  const vanguard=catalog.targets.find(r=>String(r.norad)==='5');
  rows.push(vanguard);
  raw['catalog.json']=strToU8(JSON.stringify({...catalog,targets:rows}));
  const packed=zipSync(raw,{level:0});
  const backup=await buildLiveBackup(packed,folder,'dist/data');
  const tomorrow=Date.now()+86400000;
  const clock=t.mock.method(Date,'now',()=>tomorrow);
  assert.deepEqual(await buildLiveBackup(packed,folder,'dist/data'),backup,'unchanged releases keep the same fallback URLs');
  clock.mock.restore();
  const [line,two]=JSON.parse(Buffer.from(raw[vanguard.orbit.file]))[vanguard.orbit.key];
  function epochLine(epoch) {
    const head=line.slice(0,18)+epoch+line.slice(32,68);
    return head+[...head].reduce((n,c)=>n+(c==='-'?1:Number(c)||0),0)%10;
  }
  let epoch='27001.12345678', outage=false, denyAssets=false, denyCislunar=false;
  let keepGate;
  const attempts=[];
  t.mock.method(globalThis,'fetch',async (url,opts)=>{
    const {hostname,pathname}=new URL(url);
    assert.equal(opts.cache,'no-cache');
    attempts.push(pathname);
    if (hostname==='release.test') return denyAssets ? new Response('',{status:404}) : new Response(await readFile(path.join(folder,pathname)));
    if (hostname==='exoplanet5.github.io') return denyCislunar ? new Response('',{status:503}) : new Response(await readFile(path.join('dist/data',path.basename(pathname))));
    if (outage) return new Response('',{status:403});
    if (pathname.endsWith('jsonDir.php')) return Response.json([]);
    if (hostname==='celestrak.org') return Response.json([{OBJECT_NAME:'Six-digit test',NORAD_CAT_ID:123456,
      EPOCH:'2026-12-01T05:32:43.123456',MEAN_MOTION:15.1,INCLINATION:53,RA_OF_ASC_NODE:120,
      ECCENTRICITY:.001,ARG_OF_PERICENTER:40,MEAN_ANOMALY:85,BSTAR:.00008,MEAN_MOTION_DOT:.000001,MEAN_MOTION_DDOT:0}]);
    await keepGate;
    return new Response(['Vanguard',epochLine(epoch),two].join('\n'));
  });
  const open=()=>loadLiveCatalog(backup,{assetBase:'https://release.test/'});
  const sat=map=>map.pack.targets.find(r=>String(r.norad)==='5').sat;
  let releaseKeep, showFirst;
  keepGate=new Promise(resolve=>{releaseKeep=resolve;});
  const ready=new Promise(resolve=>{showFirst=resolve;});
  const batches=[];
  const inFlight=loadLiveCatalog({...backup,previewCore:JSON.parse(Buffer.from(raw['context.json']))},{
    assetBase:'https://release.test/',onBatch:batch=>{
      batches.push(batch);
      if (batch.label==='CelesTrak') showFirst(batch.snapshot());
    },
  });
  try {
    const early=await ready;
    assert.ok(early.pack.targets.some(row=>row.id==='leo-123456'));
    assert.ok(!batches.some(batch=>batch.label==='KeepTrack'));
    assert.ok(batches.at(-1).finished<batches.at(-1).total);
  } finally { releaseKeep(); }
  const first=await inFlight;
  assert.equal(batches.at(-1).finished,batches.at(-1).total);
  assert.ok(batches.every((batch,i)=>!i || batch.version>=batches[i-1].version));
  assert.equal(sat(first).tle1,epochLine(epoch));
  assert.equal(first.pack.targets.find(r=>r.id==='leo-123456').sat.satrec.satnum,'123456');
  assert.ok(!attempts.some(p=>p.match(/\/tle-\d/)),'fresh epochs skip backup orbit shards');
  assert.ok(!attempts.includes('/cislunar-eye/data/core.js'),'unchanged edition can use the verified mirror');
  assert.ok(first.pack.targets.some(row=>row.track && row.source==='request'));
  epoch='27002.12345678'; denyAssets=true;
  const next=await open();
  assert.equal(sat(next).tle1,epochLine(epoch));
  assert.ok(next.pack.targets.some(r=>r.source==='catalog' && r.track));
  assert.ok(attempts.includes('/cislunar-eye/data/core.js'),'full online catalog works without the release files');
  assert.equal(attempts.filter(p=>p.endsWith('/manifest.js')).length,2);
  denyCislunar=true;
  const partialContext=await loadLiveCatalog({...backup,previewCore:JSON.parse(Buffer.from(raw['context.json']))},
    {assetBase:'https://release.test/'});
  assert.equal(sat(partialContext).tle1,epochLine(epoch),'reachable satellite feeds still update when both lunar catalogs are offline');
  assert.match(partialContext.source,/Published Earth–Moon context/);
  denyCislunar=false;
  denyAssets=false; epoch='22001.12345678';
  assert.equal(sat(await open()).tle1,line,'an older live epoch cannot replace a newer backup');
  outage=true;
  const partial=await open();
  assert.equal(sat(partial).tle1,line);
  assert.match(partial.source,/Unavailable/);
  assert.ok(partial.pack.targets.some(r=>r.source==='catalog' && r.track));
});
