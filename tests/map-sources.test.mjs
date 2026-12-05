import test from 'node:test';
import assert from 'node:assert/strict';
import { catalogSources, bindSources } from '../web/map/sources.js';
import { elementOrigin } from '../web/data/package.js';

const product={id:'rec-v1.bsp',kind:'reconstructed',url:'https://example.org/rec-v1.bsp',
  reconstructedThroughUtc:'2026-12-04T00:00:00Z'};
const wind={id:'wind',name:'Wind',source:'mission',track:{segments:[
  {src:'horizons:-8',t0_ms:0,t1_ms:9},{src:'mission:Mission team',t0_ms:10,t1_ms:20,product},
  {src:'mission:Mission team',t0_ms:21,t1_ms:30,product}]}};
const custom={id:'imported',name:'Local <satellite>',source:'keeptrack',norad:42,
  sat:{origin:'observatory/december.tle',tle1:'1',satrec:{jdsatepoch:2451545},earliestMs:0}};
const catalog={targets:[wind,custom],byId:new Map([[wind.id,wind],[custom.id,custom]])};

test('legacy element attribution requires a matched member checksum, explicit imported origin wins',()=>{
  const file='elements.json',ref={file,key:'25544'}, manifest={files:{[file]:{sha256:'different'}}};
  assert.equal(elementOrigin(ref,manifest),undefined);
  manifest.files[file].sha256='bc7996d745be0cfa4769009c37c58217147a6583a832ca5a5020789b8b76f881';
  assert.equal(elementOrigin(ref,manifest),'CelesTrak · Active satellites');
  assert.equal(elementOrigin({...ref,origin:'Local station'},manifest),'Local station');
});

test('credits count distinct targets per provider and retain an imported file, product URL and package declarations',()=>{
  const data=catalogSources(catalog,{sources:{'Station team':'https://example.org/catalog'},credits:[{name:'A <Contributor>'}]});
  assert.equal(data.products.length,1);
  assert.equal(data.products[0][1],product.url);
  assert.ok(data.counts.some(([s])=>s==='Mission team · 1 target'));
  assert.ok(data.counts.some(([s,url])=>s.startsWith('NASA/JPL Horizons') && url.startsWith('https://ssd.jpl.nasa.gov/')));
  assert.ok(data.counts.some(([s,url])=>s.includes('observatory/december.tle') && !url));
  assert.deepEqual(data.declarations,[['Station team','https://example.org/catalog'],['A <Contributor>','']]);
});

test('the expanded source panel follows segment coverage, renders safe links and avoids re-rendering its catalog every tick',()=>{
  const panel={open:false,addEventListener(){}}, nodes={loaded:{},selected:{}};
  const container={closest:()=>panel,querySelector:selector=>selector.includes('loaded')?nodes.loaded:nodes.selected};
  const view={lastTime:5,selected:'wind'}, control=bindSources(container,()=>view);
  const dangerous={name:'<raw>',url:'javascript:alert(1)'};
  control.setCatalog(catalog,{name:'local.zip',credits:[dangerous]});
  assert.equal(nodes.loaded.innerHTML,undefined);
  panel.open=true;control.update();
  assert.match(nodes.selected.innerHTML,/horizons:-8/);
  assert.match(nodes.loaded.innerHTML,/local.zip/);
  assert.match(nodes.loaded.innerHTML,/&lt;raw&gt;/);
  assert.doesNotMatch(nodes.loaded.innerHTML,/javascript:|<raw>/);
  nodes.loaded.innerHTML='catalog retained';
  view.lastTime=15;control.update();
  assert.match(nodes.selected.innerHTML,/href="https:\/\/example\.org\/rec-v1\.bsp"/);
  assert.match(nodes.selected.innerHTML,/Reconstructed through · 2026-12-04/);
  assert.match(nodes.selected.innerHTML,/Observation data cutoff · Not reported/);
  assert.match(nodes.selected.innerHTML,/Mission publication · Not reported/);
  assert.match(nodes.selected.innerHTML,/Prediction through · Not reported/);
  assert.equal(nodes.loaded.innerHTML,'catalog retained');
  view.lastTime=31;control.update();assert.match(nodes.selected.innerHTML,/No orbit solution/);
  view.selected='imported';control.update();assert.match(nodes.selected.innerHTML,/observatory\/december\.tle/);
  assert.match(nodes.selected.innerHTML,/Local &lt;satellite&gt;/);
  assert.match(container.innerHTML,/Natural Earth/); assert.match(container.innerHTML,/EGM96/);
});
