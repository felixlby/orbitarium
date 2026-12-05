import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { unzipSync, zipSync, strFromU8, strToU8 } from 'fflate';
import { elementOrigin } from '../../web/data/package.js';

// A scheduled rebuild of identical inputs must keep its immutable asset URLs.
const archiveOptions = {level:6,mtime:new Date(2000,0,1)};
const digest = bytes => createHash('sha256').update(bytes).digest('hex');

// Publish independent, immutable fallbacks. The page can start solely from upstream catalogs.
export async function buildLiveBackup(packed, folder, data, preview=false) {
  const raw = unzipSync(packed);
  const json = name => JSON.parse(strFromU8(raw[name]));
  const manifest = json('manifest.json'), catalog = json('catalog.json');
  const directory = path.join(folder, 'fallback');
  await mkdir(directory, {recursive:true});
  async function asset(label, ext, bytes) {
    const hash = digest(bytes);
    const file = label + '-' + hash.slice(0,16) + '.' + ext;
    await writeFile(path.join(directory,file),bytes);
    return {file:'fallback/'+file,sha256:hash};
  }
  // A byte-identical same-origin copy accelerates unchanged upstream editions.
  let mirror = null;
  try {
    const body = await readFile(path.join(data,'manifest.js'));
    const match = /^CLE\.register\("manifest",\s*([\s\S]+)\);$/.exec(body.toString().trim());
    const files = JSON.parse(match[1]).files, copies = {};
    for (const [name,entry] of Object.entries(files)) {
      if (!/^(core|catalog|targets-[a-z0-9-]+)\.js$/.test(name)) throw new Error('Invalid file name');
      const bytes = await readFile(path.join(data,name));
      if (bytes.length !== entry.bytes || digest(bytes)!==entry.sha256) throw new Error('Checksum mismatch');
      copies[name]=bytes;
    }
    mirror={...await asset('upstream','zip',zipSync(copies,archiveOptions)),manifestHash:digest(body)};
  } catch (error) { console.warn('Skipping optional Cislunar Eye mirror:',error.message); }
  const members = new Map();
  function value(ref) {
    if (!members.has(ref.file)) members.set(ref.file,json(ref.file));
    return members.get(ref.file)[ref.key];
  }
  async function samplePackage(label, rows) {
    const files = {'context.json':raw['context.json']}, tables = new Map();
    const targets = rows.map(({alternateTle, ...row}) => {
      if (row.orbit?.kind === 'tle') row.orbit = null;
      for (const ref of [row.orbit,...(row.priorSampleOrbits || [])].filter(Boolean)) {
        if (!tables.has(ref.file)) tables.set(ref.file,Object.create(null));
        tables.get(ref.file)[ref.key] = value(ref);
      }
      return row;
    });
    for (const [name,table] of tables) files[name] = strToU8(JSON.stringify(table));
    files['catalog.json'] = strToU8(JSON.stringify({...catalog,targets}));
    const info = Object.fromEntries(Object.entries(files).map(([name,bytes])=>[name,{bytes:bytes.length,sha256:digest(bytes)}]));
    files['manifest.json'] = strToU8(JSON.stringify({...manifest,files:info}));
    return asset(label,'zip',zipSync(files,archiveOptions));
  }
  const local = catalog.targets.filter(row=>!['catalog','keeptrack'].includes(row.source));
  const baseline = catalog.targets.filter(row=>row.source==='catalog' || (row.source==='keeptrack' && !row.id.startsWith('leo-')));
  const shards = new Map();
  for (const row of catalog.targets) {
    const ref = row.orbit?.kind === 'tle' ? row.orbit : row.alternateTle;
    if (!ref) continue;
    const [l1,l2] = value(ref);
    const key = Math.floor(Number(row.norad)/2000);
    if (!shards.has(key)) shards.set(key,[]);
    shards.get(key).push([String(row.norad),row.name,l1,l2,row.category ?? 'unknown',elementOrigin(ref,manifest)]);
  }
  const groups = [];
  for (const [key,rows] of shards) {
    const blob = await asset('tle-'+key,'json',strToU8(JSON.stringify(rows)));
    groups.push({...blob,epochs:rows.map(([id,,line])=>[id,line.slice(18,32)])});
  }
  // The preview uses DE440 for the Moon and Sun and the published Earth orientation when in range.
  const core=preview && json('context.json');
  return {
    ...(core ? {previewCore:{meta:core.meta,earth:core.earth,moon:{radius_km:core.moon.radius_km},sun:{}}} : {}),
    mirror,built:manifest.built, updated:manifest.databaseUpdated || manifest.packaged,
    sampledIds:baseline.filter(r=>r.orbit?.kind==='samples').map(r=>r.id),
    archivedIds:baseline.filter(r=>r.archivedCatalogUtc).map(r=>r.id),
    cislunar:await samplePackage('cislunar',baseline),
    supplement:local.length ? await samplePackage('local',local) : null,
    tle:await asset('elements','json',strToU8(JSON.stringify(groups))),
  };
}
