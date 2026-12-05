import test from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const {outputFiles}=await build({
  entryPoints:[fileURLToPath(new URL('../web/map/markers.js',import.meta.url))],
  alias:{three:fileURLToPath(new URL('../web/vendor/three/three.module.min.js',import.meta.url))},
  bundle:true,write:false,format:'esm',
});
const {MapMarkers}=await import('data:text/javascript;base64,'+Buffer.from(outputFiles[0].contents).toString('base64'));

test('orbit brightness responds to apparent size, distance, and Earth shadow even with the target outside the camera view',()=>{
  const target={id:'probe'}, marker={index:new Map([[target.id,0]]),valid:[1],positions:[2,0,0],diameters:[3]};
  const earth={position:{x:0,y:0,z:0}}, light={position:{x:23455,y:0,z:0}}, eye={x:1,y:.1,z:0};
  const read=()=>MapMarkers.prototype.orbitStrength.call(marker,target,{earth,light},eye);
  const lit=read(); eye.x=-10; const far=read();
  marker.diameters[0]=10; assert.ok(read()>far);
  marker.positions[0]=-2; const shadow=read();
  assert.ok(shadow>0 && shadow<far && far<lit && lit<1);
});

test('pinned trajectories retain their names and locator rings when the ordinary label budget is zero', () => {
  const labels = [], rings = [];
  const ctx = {
    setTransform(){}, clearRect(){}, save(){}, restore(){}, beginPath(){}, stroke(){}, strokeText(){},
    moveTo(){}, lineTo(){}, measureText:name=>({width:name.length*6}),
    fillText:name=>labels.push(name), arc:(x,y)=>rings.push([x,y]),
  };
  const markers = {
    rows:[{id:'first',name:'First',color:'#fff'}, {id:'second',name:'Second',color:'#fff'},
      {id:'other',name:'Other',color:'#fff'}],
    index:new Map([['first',0],['second',1],['other',2]]),
    screen:[50,50,50,50,180,70], pixelDiameter:{getX:()=>1},
    ctx, labels:{width:320,height:180}, widths:new Map(), bodyLabels:[], referenceIds:[],
    visibility:{maxLabels:0}, labelOrder:[], trailIds:['first','second'],
  };
  MapMarkers.prototype.draw.call(markers,320,180,1,null,null);
  assert.deepEqual(labels,['First','Second']);
  assert.deepEqual(rings,[[50,50],[50,50]]);
  markers.trailIds=[];
  labels.length=rings.length=0;
  MapMarkers.prototype.draw.call(markers,320,180,1,null,null);
  assert.equal(labels.length,0);
  assert.equal(rings.length,0);
});
