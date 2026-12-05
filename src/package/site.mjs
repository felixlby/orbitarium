import { brandAssets } from './branding.mjs';
import { browserBundle, progressiveBundle } from './browser-bundle.mjs';
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildLiveBackup } from './live-backup.mjs';
import { buildPackage } from './build.mjs';

const root = fileURLToPath(new URL('../../', import.meta.url));
const local = p => path.resolve(root,p);

export async function buildSite(values) {
  const out = local(values.out || 'dist/index.html'), folder = path.dirname(out);
  const tle = local(values['leo-catalog'] || 'dist/keeptrack-catalog.js');
  const zip = path.join(folder,'orbitarium.zip');
  let data = local(values.data || 'dist/data');
  if (!values.data) {
    const editionDir = ['data/catalog','build/online'].map(local).find(dir=>existsSync(path.join(dir,'active.json')));
    if (editionDir) {
      const { revision } = JSON.parse(await readFile(path.join(editionDir,'active.json'),'utf8'));
      if (/^[0-9a-f]{64}$/.test(revision)) data = path.join(editionDir,revision);
    }
  }
  let packed;
  if (values.package) {
    packed = await readFile(local(values.package));
    const {readPackage} = await import('../../web/data/package.js');
    await readPackage(packed);
    await mkdir(folder,{recursive:true});
    if (local(values.package) !== zip) await writeFile(zip,packed);
  } else {
    const includeTle = Boolean(values['leo-catalog']) || existsSync(tle);
    const published=local('dist/orbitarium.zip');
    const previous=values['previous-package'] ? local(values['previous-package']) :
      !values.data && existsSync(published) ? published : null;
    packed = await buildPackage({data, tle:includeTle ? tle : null, overlays:(values.overlay || []).map(local), out:zip,previous});
  }
  if (!values['pack-only']) {
    const worker = await browserBundle('web/orbits/state-worker.js');
    const progressive = values.hosted || values.offline;
    const viewer = !progressive && await browserBundle('web/map/main.js',{
      define:{ORBIT_WORKER_SOURCE:JSON.stringify(worker)},loader:{'.jpg':'dataurl'},
    });
    const {favicon,startup} = await brandAssets();
    const template = await readFile(local('web/map/index.html'),'utf8');
    const style = (await Promise.all(['shell.css','observer.css'].map(name=>readFile(local('web/map/'+name),'utf8')))).join('\n');
    const licenses = await Promise.all(['LICENSE','LICENSES/Cislunar-Eye.txt','web/vendor/three/LICENSE','web/vendor/CELESTIAL_LICENSE','node_modules/satellite.js/LICENSE.md','node_modules/fflate/LICENSE'].map(f=>readFile(local(f),'utf8')));
    const script = ('/*! '+licenses.join('\n')+' */\n'+viewer).replaceAll('</script','<\\/script');
    const fields = {ICON:favicon,STARTUP:startup,PACKAGE:values.offline ? Buffer.from(packed).toString('base64') : '',SCRIPT:progressive ? await progressiveBundle(folder,worker,licenses,Boolean(values.hosted)) : '<script>'+script+'</script>',WORKSPACE_STYLE:style};
    fields.LIVE = JSON.stringify(values.offline ? null : await buildLiveBackup(packed,folder,data,values.hosted)).replaceAll('<','\\u003c');
    fields.CONFIG = JSON.stringify(JSON.parse(await readFile(local(values.config || 'web/map/config.json'),'utf8'))).replaceAll('<','\\u003c');
    await writeFile(out,template.replace(/\{\{([A-Z_]+)\}\}/g,(_,key)=>fields[key]));
    console.log('Built orbit map:',out);
  }
}
