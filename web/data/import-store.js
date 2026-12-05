import { checkedTrack } from './package.js';

export const publishedScope = 'published';
export const isDesktop = () => globalThis.ORBITARIUM_DESKTOP === true;

async function library(path,options) {
  if (!isDesktop()) throw new Error('This static edition is read-only.');
  const response=await fetch('/api/library'+path,{cache:'no-store',...options});
  if (response.status===404 && location.origin==='http://127.0.0.1:8766') {
    const error=new Error('This port is running the earlier desktop service.');
    error.previousDesktop=true;
    throw error;
  }
  const body=await response.json();
  if (!response.ok) throw new Error(body.error || 'Local database error ('+response.status+').');
  if (options?.method==='POST' && body.revision!=null) {
    window.dispatchEvent(new CustomEvent('orbitarium-library-update',{detail:body}));
  }
  return body;
}
export const getStatus = () => library('/status');
export const getSnapshot = () => library('');
export const getTles = () => library('/tle');
export const getArcs = scope => library('/arcs?scope='+encodeURIComponent(scope));
export function writeRecords(params) {
  return library('/records',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(params)});
}
export const usePublishedPackage = () => library('/published',{method:'POST',headers:{'Content-Type':'application/json'},body:'{}'});
export function importPackage(buffer,name,legacy=false) {
  return library('/package',{method:'POST',headers:{'Content-Type':'application/octet-stream','X-Package-Name':encodeURIComponent(name),
    'X-Legacy-Migration':legacy?'1':'0'},body:buffer});
}

function base64(view) {
  const bytes=new Uint8Array(view.buffer,view.byteOffset,view.byteLength);
  if (bytes.toBase64) return bytes.toBase64();
  let result='';
  for(let at=0;at<bytes.length;at+=16384) result+=String.fromCharCode(...bytes.subarray(at,at+16384));
  return btoa(result);
}
export function encodeArc(row) {
  const track=row.track, dtype=track.segments[0].rv instanceof Float32Array?'f32':'f64';
  return {...row,track:{center:track.center,dtype,segments:track.segments.map(seg=>({
    t0_ms:seg.t0_ms,n:seg.n,step_s:seg.step_s,src:seg.src,quality:seg.quality,join_before:seg.join,
    jump_km:seg.jump_km,rv:base64(seg.rv),sigma_km:seg.sigma && base64(seg.sigma),product:seg.product
  }))}};
}
export function decodeArc(row) { return {...row,track:checkedTrack(row.track,row.id,row.retrieved)}; }
export function saveArc(scope,row) {
  return writeRecords({scope,source:row.source,arcs:[encodeArc(row)]});
}

function oldRows(name,store,key) {
  return new Promise((resolve,reject)=>{
    const request=indexedDB.open(name);
    request.onerror=()=>reject(request.error);
    request.onsuccess=()=>{
      const db=request.result;
      if (!db.objectStoreNames.contains(store)) {db.close();resolve(key?null:[]);return;}
      const tx=db.transaction(store);
      const read=key?tx.objectStore(store).get(key):tx.objectStore(store).getAll();
      tx.oncomplete=()=>{db.close();resolve(read.result);};
      tx.onabort=()=>{db.close();reject(tx.error);};
    };
  });
}

// Read the previous browser-only stores once. Keeping them intact permits recovery and retry.
export async function migrateBrowserImports() {
  if (!isDesktop() || !globalThis.indexedDB) return;
  const flag='orbitarium.sqlite-migrated.v1';
  let done=false;
  try {done=localStorage.getItem(flag)==='1';} catch {}
  if (done) return;
  const available=indexedDB.databases?new Set((await indexedDB.databases()).map(d=>d.name)):null;
  const oldTle='Orbitarium TLE catalog', oldMap='Orbitarium map imports';
  if (!available || available.has(oldTle)) {
    const tle=await oldRows(oldTle,'satellites');
    if (tle.length) await writeRecords({tle,source:'Migrated TLEs'});
  }
  if (!available || available.has(oldMap)) {
    const selection=await oldRows(oldMap,'selection','active');
    if (selection?.buffer) await importPackage(selection.buffer,selection.name,true);
    for (const row of await oldRows(oldMap,'arcs')) {
      const {scope,intervals,...arc}=row;
      await saveArc(scope,arc);
    }
  }
  try {localStorage.setItem(flag,'1');} catch {}
}
