import {json2satrec} from 'satellite.js';
import {unzipSync} from 'fflate';
import {checkedTrack, mergeTracks, readPackage, validateContext} from './package.js';
import {elementCategory, mergeRecord, parseTLEWithProgress, readTle} from '../orbits/tle-loader.js';

const cislunar = 'https://exoplanet5.github.io/cislunar-eye/data/';
export const keepTrackCatalogURL = 'https://app.keeptrack.space/tle/tle.json';

async function download(url, idleMs=30000) {
  const controller=new AbortController();
  let timer;
  const arm=()=>{ clearTimeout(timer); timer=setTimeout(()=>controller.abort(),idleMs); };
  arm();
  try {
    const response=await fetch(url,{cache:'no-cache',signal:controller.signal});
    if (!response.ok) throw new Error('HTTP '+response.status);
    const reader=response.body.getReader(), chunks=[];
    for (;;) {
      arm();
      const {done,value}=await reader.read();
      if (done) break;
      chunks.push(value);
    }
    return new Response(new Blob(chunks));
  } finally { clearTimeout(timer); }
}
async function verify(bytes, hash) {
  const actual = new Uint8Array(await crypto.subtle.digest('SHA-256',bytes));
  if (Array.from(actual,b=>b.toString(16).padStart(2,'0')).join('') !== hash) throw new Error('Checksum mismatch');
}
export function sidecar(text, key) {
  const prefix = 'CLE.register("'+key+'",', source = text.trim();
  if (!source.startsWith(prefix) || !source.endsWith(');')) throw new Error('Invalid '+key+' envelope');
  const doc = JSON.parse(source.slice(prefix.length,-2));
  if (doc.schema !== 'cle/'+(key.startsWith('targets-')?'targets':key)+'@1') throw new Error('Unknown '+key+' schema');
  return doc;
}
async function liveSamples(mirror,asset) {
  const edition = await (await download(cislunar+'manifest.js',18000)).arrayBuffer();
  const manifest = sidecar(new TextDecoder().decode(edition),'manifest');
  let copies;
  if (mirror) {
    try {
      await verify(edition,mirror.manifestHash);
      copies=unzipSync(new Uint8Array(await asset(mirror)));
    } catch { /* A changed publication or unavailable mirror is read directly from its publisher. */ }
  }
  const entries = Object.entries(manifest.files), stamp = manifest.built_utc;
  if (!Number.isFinite(Date.parse(stamp)) || entries.length > 48 || !entries.every(([name,f])=>
    /^(core|catalog|targets-[a-z0-9-]+)\.js$/.test(name) && f.bytes > 0 && f.bytes <= 48000000))
    throw new Error('Invalid Cislunar Eye manifest');
  const docs = new Map(await Promise.all(entries.map(async ([name,info])=>{
    const key = name.slice(0,-3);
    let body = copies?.[name] || await (await download(cislunar+name)).arrayBuffer();
    try { await verify(body,info.sha256); }
    catch {
      body = await (await download(cislunar+name+'?v='+info.sha256)).arrayBuffer();
      await verify(body,info.sha256);
    }
    if (body.byteLength !== info.bytes) throw new Error('Incomplete '+key);
    const doc = sidecar(new TextDecoder().decode(body),key);
    // The publisher timestamps the Earth/Moon context separately. The manifest
    // identifies its exact bytes even when it was written in the next second.
    if (key==='core' ? !Number.isFinite(Date.parse(doc.meta?.built_utc)) : doc.built_utc!==stamp)
      throw new Error('Invalid build time for '+key);
    return [key,doc];
  })));
  const core = docs.get('core'), catalog = docs.get('catalog');
  validateContext(core,catalog,{frame:'ICRF',position:'km',velocity:'km/s',window:core?.meta?.window});
  if (catalog.chunks.length+2 !== docs.size || new Set(catalog.chunks).size !== catalog.chunks.length)
    throw new Error('Incomplete trajectory edition');
  const targets = new Map(catalog.targets.map(row=>[row.id,{id:row.id,name:row.label || row.name,norad:row.norad,
    horizons_id:row.horizons_id,regime:row.regime,trail:row.trail,source:'catalog',obj_type:row.obj_type,sources:row.sources,links:row.links}]));
  if (targets.size !== catalog.targets.length) throw new Error('Duplicate target IDs');
  for (const key of catalog.chunks) {
    for (const [id,payload] of Object.entries(docs.get(key).targets)) {
      if (targets.has(id) && payload.track) targets.get(id).track=checkedTrack(payload.track,id);
    }
  }
  return {core,regimes:catalog.regimes,targets:[...targets.values()],manifest:{built:stamp}};
}
function readMeanElements(row) {
  if (!row || !/^\d{1,9}$/.test(String(row.NORAD_CAT_ID)) ||
      (row.EPHEMERIS_TYPE!=null && !['','0','2','3'].includes(String(row.EPHEMERIS_TYPE))) ||
      (row.REF_FRAME && row.REF_FRAME!=='TEME') || (row.TIME_SYSTEM && row.TIME_SYSTEM!=='UTC') ||
      (row.CENTER_NAME && row.CENTER_NAME!=='EARTH') || (row.MEAN_ELEMENT_THEORY && row.MEAN_ELEMENT_THEORY!=='SGP4') ||
      !['MEAN_MOTION','INCLINATION','RA_OF_ASC_NODE','ECCENTRICITY','ARG_OF_PERICENTER','MEAN_ANOMALY','BSTAR','MEAN_MOTION_DOT','MEAN_MOTION_DDOT']
        .every(k=>row[k]!=null && row[k]!=='' && Number.isFinite(Number(row[k]))) ||
      !(row.MEAN_MOTION>0 && row.ECCENTRICITY>=0 && row.ECCENTRICITY<1 && row.INCLINATION>=0 && row.INCLINATION<=180) ||
      typeof row.EPOCH!=='string' || !Number.isFinite(Date.parse(row.EPOCH.replace(/Z?$/,'Z')))) return null;
  const satrec=json2satrec(row);
  if (satrec.error || !Number.isFinite(satrec.jdsatepoch+satrec.no)) return null;
  const year=Number(/^(\d{4})-/.exec(row.OBJECT_ID)?.[1]);
  const catalogId=String(Number(row.NORAD_CAT_ID));
  const name=row.OBJECT_NAME || 'NORAD '+catalogId;
  return {satrec,catalogId,name,category:elementCategory(row,name),periodMinutes:1440/row.MEAN_MOTION,
    earliestMs:year>=1957 ? Date.UTC(year,0,1) : Date.UTC(1957,9,4)};
}
async function ommElements(rows) {
  const sats=[];
  if (!Array.isArray(rows)) throw new Error('Invalid OMM catalog');
  for (let i=0;i<rows.length;i++) {
    const sat=readMeanElements(rows[i]);
    if (sat) {sat.origin=rows[i].provider; sats.push(sat);}
    if (i%1024===1023) await new Promise(resolve=>setTimeout(resolve,0));
  }
  if (!sats.length) throw new Error('Empty OMM catalog');
  return sats;
}
async function liveElements(url) {
  const response = await download(url,30000);
  return (await parseTLEWithProgress(await response.text(),()=>{})).satellites;
}
const epochMillis = sat => (sat.satrec.jdsatepoch-2440587.5)*86400000;
function tleEpoch(lineEpoch) {
  const yy=Number(lineEpoch.slice(0,2));
  return Date.UTC(yy<57 ? 2000+yy : 1900+yy,0,1)+(Number(lineEpoch.slice(2))-1)*86400000;
}

// Cislunar, KeepTrack, OMM mirror, CelesTrak, the supplement and the TLE gap check.
export const catalogCheckCount=6;

export function openStaticCatalog(backup,progress,seed,onBatch) {
  const assetBase=location.protocol==='file:' ? 'https://felixlby.github.io/orbitarium/' : document.baseURI;
  return loadLiveCatalog(backup,{assetBase,progress,seed,onBatch});
}

export function previewCatalog(core,records) {
  const targets=[];
  for (const row of records) {
    const sat=readMeanElements(row);
    if (!sat) continue;
    sat.origin=row.provider;
    targets.push({id:'leo-'+sat.catalogId,norad:sat.catalogId,name:sat.name,regime:'OTHER',
      source:'keeptrack',dataOrigin:row.provider,sat});
  }
  return {core,targets};
}

function assembleCatalog(backup,online,local,baseline,records) {
  const used=new Set(), rows = new Map((online?.targets || []).map(r=>[r.id,r]));
  const newerBackup = online && Date.parse(backup.built)>Date.parse(online.manifest.built);

  if (baseline) {
    const liveNorads=new Set([...rows.values()].filter(r=>r.norad).map(r=>String(r.norad)));
    for (const r of baseline.targets) {
      const live = rows.get(r.id);
      if (r.archivedCatalogUtc && !live && r.norad && liveNorads.has(String(r.norad))) continue;
      if (!live?.track || newerBackup && r.track) { rows.set(r.id,{...r,dataOrigin:'Packaged Cislunar Eye'}); if (r.track) used.add(r.id); }
    }
  }
  for (const original of local?.targets || []) {
    const row={...original,dataOrigin:'Packaged supplement'};
    const current = rows.get(row.id);
    if (current?.track && row.track) {
      const localNewer = Date.parse(row.retrieved)>Date.parse(online?.manifest.built || backup.built);
      const track = localNewer ? mergeTracks(current.track,row.track) : mergeTracks(row.track,current.track);
      const primary=row.source==='mission' || localNewer ? row : current;
      rows.set(row.id,{...primary,track,obj_type:primary.obj_type ?? current.obj_type ?? row.obj_type});
    } else if (!current?.track) rows.set(row.id,row);
    used.add(row.id);
  }
  const byNorad = new Map([...rows.values()].filter(r=>r.norad).map(r=>[String(r.norad),r]));
  for (const [id,sat] of records) {
    const row = byNorad.has(id) ? {...byNorad.get(id)} : {id:'leo-'+id,name:sat.name,norad:id,regime:'OTHER'};
    if (row.track) row.alternate={sat};
    else { row.source='keeptrack'; row.sat=sat; row.dataOrigin=sat.origin; }
    if (!row.track && sat.fromBackup) used.add(row.id);
    rows.set(row.id,row);
  }
  let context=(newerBackup && baseline) || online || baseline || local;
  if (!context && backup.previewCore) context={core:backup.previewCore};
  if (!context) return null;
  const targets=[...rows.values()];
  const counted=new Set();
  for (const row of targets) if (row.track || row.sat) counted.add(row.norad ? 'norad:'+row.norad : row.id);
  return {pack:{...context,targets},gaps:used.size,count:counted.size};
}

export async function loadLiveCatalog(backup, {assetBase, progress=()=>{},seed,onBatch}) {
  const notes = [], failed = [], dates = [], sources = new Set();
  const records=new Map(), ranks=new Map();
  let online,local,baseline,version=0,finished=0,cached;
  function snapshot() {
    return cached ??= assembleCatalog(backup,online,local,baseline,records);
  }
  function report(label,changed,complete=true) {
    if (changed) { version++; cached=null; }
    if (complete) finished++;
    onBatch?.({label,version,finished,total:catalogCheckCount,snapshot});
  }
  function accept(sats,label,rank) {
    let changed=false;
    for (const sat of sats || []) {
      const id=sat.catalogId, old=records.get(id);
      if (sat.satrec.jdsatepoch===old?.satrec.jdsatepoch && rank<ranks.get(id)) records.delete(id);
      sat.origin ||= label;
      if (mergeRecord(records,sat)) { ranks.set(id,rank); changed=true; }
    }
    return changed;
  }
  accept((seed?.targets || []).map(r=>r.sat),'Published OMM preview',3);
  function elements(label,rank,promise) {
    return promise.then(sats=>{
      if (sats?.length) {
        sources.add(label);
        const latest=sats.reduce((t,sat)=>Math.max(t,epochMillis(sat)),-Infinity);
        notes.push(label+' · '+sats.length+' records · latest epoch '+new Date(latest).toISOString());
      }
      report(label,accept(sats,label,rank));
    });
  }
  async function attempt(label, task) {
    try { return await task(); }
    catch (e) { failed.push(label); notes.push(label+' · '+e.message); return null; }
  }
  async function asset(ref) {
    const body = await (await download(new URL(ref.file,assetBase))).arrayBuffer();
    await verify(body,ref.sha256);
    return body;
  }
  const json = async ref=>JSON.parse(new TextDecoder().decode(await asset(ref)));
  progress('Checking Cislunar Eye, KeepTrack and CelesTrak…');
  const metadata=download(new URL('catalog-meta.json',assetBase),12000)
    .then(r=>r.json()).catch(()=>seed?.mirror || null);
  const mirrorFeed=attempt('Public OMM mirror',async()=>{
    const meta=await metadata;
    if (!/^[0-9a-f]{64}$/.test(meta?.sha256)) throw new Error('No mirror edition');
    const r=await download(new URL('elements.bin?v='+meta.sha256,assetBase),30000);
    const bytes=await r.arrayBuffer();
    await verify(bytes,meta.sha256);
    const stream=new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'));
    const sats=await ommElements(await new Response(stream).json());
    if (meta.updated) dates.push(Date.parse(meta.updated));
    return sats;
  });
  const activeFeed=attempt('CelesTrak',async()=>{
    const directory=await download('https://celestrak.org/NORAD/elements/jsonDir.php',12000)
      .then(r=>r.json()).catch(()=>[]);
    const stamp=directory[0]?.FILE_MTIME, meta=await metadata;
    if (stamp && stamp===meta?.sources?.CelesTrak && await mirrorFeed) {
      notes.push('CelesTrak · mirror verified against upstream directory · '+stamp);
      return null;
    }
    const r=await download('https://celestrak.org/NORAD/elements/gp.php?GROUP=active&FORMAT=json',30000);
    const sats=await ommElements(await r.json());
    if (stamp) dates.push(Date.parse(stamp.replace(' ','T').replace(' UTC','Z')));
    return sats;
  });
  const lunarFeed=async()=>{
    online=await attempt('Cislunar Eye',()=>liveSamples(backup.mirror,asset));
    if (online) {
      sources.add('Cislunar Eye'); dates.push(Date.parse(online.manifest.built));
      notes.push('Cislunar Eye · '+online.manifest.built);
    }
    const sampled=new Set(online?.targets.filter(row=>row.track).map(row=>row.id));
    const identities=new Set(online?.targets.map(row=>row.id));
    if (!online || Date.parse(backup.built)>Date.parse(online.manifest.built) || backup.sampledIds.some(id=>!sampled.has(id))
        || backup.archivedIds?.some(id=>!identities.has(id))) {
      if (online) report('Cislunar Eye',true,false);
      baseline=await attempt('Cislunar backup',async()=>readPackage(await asset(backup.cislunar)));
    }
    report('Cislunar Eye',Boolean(online || baseline));
  };
  const supplement=async()=>{
    local=backup.supplement && await attempt('Supplement',async()=>readPackage(await asset(backup.supplement)));
    for (const row of local?.targets || []) if (row.retrieved) dates.push(Date.parse(row.retrieved));
    report('Supplement',Boolean(local));
  };
  const liveElementsDone=Promise.all([
    elements('KeepTrack',0,attempt('KeepTrack',()=>liveElements(keepTrackCatalogURL))),
    elements('Public OMM mirror',1,mirrorFeed),
    elements('CelesTrak',2,activeFeed),
  ]);
  const fillGaps=async()=>{
    const [index]=await Promise.all([attempt('TLE backup index',()=>json(backup.tle)),liveElementsDone]);
    progress('Comparing orbit epochs and filling gaps…');
    const missing=(id,epoch)=>!records.has(id) || tleEpoch(epoch)>epochMillis(records.get(id))+0.1;
    const pending=(index || []).filter(group=>group.epochs.some(([id,epoch])=>missing(id,epoch)));
    async function fill() {
      while (pending.length) {
        const ref=pending.pop();
        const changed=await attempt('TLE backup '+ref.file.split('/').pop().split('-')[1],async()=>{
          const sats=[];
          for (const [id,name,l1,l2,category,origin] of await json(ref)) {
            if (!missing(id,l1.slice(18,32))) continue;
            const sat=readTle(l1,l2,name);
            if (sat.catalogId===id && !sat.satrec.error) {
              sat.category=category ?? elementCategory({},sat.name);
              sat.fromBackup=true;
              if (typeof origin==='string') sat.origin=origin;
              sats.push(sat);
            }
          }
          return accept(sats,'Packaged TLE',4);
        });
        if (changed) report('TLE backup',true,false);
      }
    }
    await Promise.all(Array.from({length:Math.min(4,pending.length)},fill));
    report('TLE backup',false);
  };
  await Promise.all([lunarFeed(),supplement(),fillGaps()]);
  const merged=snapshot();
  if (!merged) throw new Error('Could not load the Earth–Moon context. '+notes.join(' · '));
  if (seed?.targets.some(row=>records.get(row.sat.catalogId)===row.sat)) {
    sources.add('Published OMM preview'); dates.push(Date.parse(seed.updated));
  }
  if (!online && !baseline && !local) sources.add('Published Earth–Moon context');
  if (merged.gaps) { dates.push(Date.parse(backup.updated)); notes.push('Backup snapshot · '+backup.updated); }
  if (baseline && !online) dates.push(Date.parse(backup.built));
  const updated=dates.reduce((latest,t)=>Number.isFinite(t)?Math.max(latest,t):latest,-Infinity);
  const source=[...sources,...(merged.gaps ? ['Packaged gaps: '+merged.gaps] : []),
    ...(failed.length ? ['Unavailable: '+failed.join(', ')] : [])].join(' · ');
  return {pack:merged.pack,count:merged.count,version,source,updated:Number.isFinite(updated)?new Date(updated).toISOString():null,details:notes.join('\n')};
}
