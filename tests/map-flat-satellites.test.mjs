import test from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { fileURLToPath } from 'node:url';

const root=fileURLToPath(new URL('../',import.meta.url));
const {outputFiles}=await build({stdin:{resolveDir:root,contents:
  "export {FlatSatellites} from './web/map/flat-satellites.js'; export {MapMarkers} from './web/map/markers.js';"},
  alias:{three:root+'/web/vendor/three/three.module.min.js'},bundle:true,format:'esm',write:false});
const {FlatSatellites,MapMarkers}=await import('data:text/javascript;base64,'+Buffer.from(outputFiles[0].contents).toString('base64'));

const originalDocument=globalThis.document;
test.beforeEach(()=>{
  globalThis.document={createElement:()=>{const c={};c.getContext=()=>({
    createImageData:(w,h)=>({data:new Uint8ClampedArray(w*h*4)}),putImageData:image=>{c.pixels=image.data;}});
    return c;}};
});
test.afterEach(()=>{if (originalDocument===undefined) delete globalThis.document;else globalThis.document=originalDocument;});

function fixture() {
  const rows=['A','B','C','D'].map((name,i)=>({id:name,name,color:'#3599bb',diameterM:300+i,updated_utc:`2026-01-0${i+1}`}));
  const texts=[],paths=[],sprites=[],cores=[],rings=[];
  const ctx={getTransform:()=>({a:1}),setTransform(){},save(){},restore(){},beginPath(){},stroke(){},strokeText(){},
    moveTo(){},lineTo(){},arc(...args){rings.push(args);},fill(path){paths.push(path);},fillRect(...args){cores.push(args);},
    drawImage(...args){sprites.push(args);},measureText:()=>({width:7}),fillText:name=>texts.push(name)};
  const settings={mode:'marker',markerSizePx:4,bodyScale:1,haloSize:8,haloBrightness:1,maxLabels:0,
    labelSort:'notability',showTleLabels:true,minLabelSignal:0};
  const markers=new MapMarkers({targets:rows},{getContext:()=>ctx},settings);
  markers.valid.fill(1);
  const view={markers,camera:{projectionMatrix:{elements:new Array(16).fill(1)}},markerTime:0,
    bodies:{earth:{position:{x:0,y:0,z:0}},light:{position:{x:23455,y:0,z:0}}}};
  const dots=rows.map((target,index)=>({target,index,x:100+180*index,y:180}));
  const satellite=new FlatSatellites();
  const bounds={left:0,top:0,right:1440,bottom:720};
  function render(hovered) {
    texts.length=paths.length=sprites.length=cores.length=rings.length=0;
    satellite.beginFrame();satellite.draw(ctx,view,dots,1,bounds);satellite.endFrame(ctx,view,hovered);
  }
  const alpha=(x,y)=>{const c=sprites[0]?.[0];return c?.pixels[(y*c.width+x)*4+3] ?? 0;};
  return {satellite,view,markers,settings,rows,dots,ctx,bounds,render,texts,paths,sprites,cores,rings,alpha};
}

test('flat map shares the globe label budget, pinned rings, update sorting and marker size',()=>{
  const {view,markers,settings,satellite,render,texts,sprites,rings,alpha}=fixture();
  markers.trailIds=['C'];view.selected='A';markers.stationDuplicates.add(3);
  render('B');
  assert.deepEqual(texts,['A','B','C']);
  assert.deepEqual(rings.map(r=>r[2]),[5,5,5]);
  assert.equal(sprites.length,1,'one marker layer blit for all targets');
  assert.equal(alpha(100,180),255);assert.ok(alpha(101,181)>0);assert.equal(alpha(103,180),0);
  assert.equal(alpha(640,180),0,'duplicate suppressed');
  assert.equal(satellite.pickLabel(111,174).id,'A');
  view.selected=null;markers.trailIds=[];settings.maxLabels=1;settings.labelSort='updated';
  render();assert.deepEqual(texts,['C']);
  markers.rows[2].sat={};settings.showTleLabels=false;render();assert.deepEqual(texts,['B']);
  markers.rows[1].hidden=true;render();assert.deepEqual(texts,['A']);
});

test('wrapped world copies share one label budget and preserve picking across the date line',()=>{
  const {satellite,ctx,view,dots,texts,markers}=fixture();
  view.selected='A';markers.valid.set([1,0,0,0]);
  markers.positions.set([-2,0,0]);markers.visibility.mode='physical';
  dots[0].x=1437;
  satellite.beginFrame();
  // A viewport straddling +180° / −180°, both copies in local map coordinates.
  satellite.draw(ctx,view,dots,1,{left:1380,right:1600,top:100,bottom:300});
  satellite.draw(ctx,view,dots,1,{left:-60,right:160,top:100,bottom:300});
  satellite.endFrame(ctx,view);
  assert.deepEqual(texts,['A']);
  assert.equal(satellite.pickLabel(7,174)?.id,'A');
});

test('cartographic physical bodies and halos share Earth shadow, display scale and independent halo controls',()=>{
  const {markers,settings,view,render,sprites,rings,alpha}=fixture();
  settings.mode='physical';markers.valid.set([1,1,0,0]);markers.positions.set([2,0,0,-2,0,0]);
  render();
  assert.equal(sprites.length,1);assert.ok(alpha(100,180)>0);assert.equal(alpha(280,180),0);
  const initial=alpha(101,180);settings.haloSize*=2;render();assert.ok(alpha(101,180)>initial);
  settings.haloBrightness=0;render();assert.equal(alpha(101,180),0);assert.ok(alpha(100,180)>0);
  settings.bodyScale=100;render();assert.equal(rings.length,2,'resolved disks include the dark silhouette');
  settings.mode='marker';settings.maxLabels=1;settings.labelSort='brightness';settings.minLabelSignal=.001;
  markers.rows[0].hidden=true;markers.valid[1]=0;view.markerTime++;
  render();assert.equal(rings.length,0);
});
