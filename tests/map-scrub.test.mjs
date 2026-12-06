import test from 'node:test';
import assert from 'node:assert/strict';
import {fileURLToPath} from 'node:url';
import {build} from 'esbuild';

const root=fileURLToPath(new URL('../',import.meta.url));
const {outputFiles}=await build({stdin:{resolveDir:root,contents:`
  export {OrbitMotion} from './web/orbits/motion.js';
  export {OrbitMap} from './web/map/view.js';
  export {MapMarkers} from './web/map/markers.js';
  export {Vector3} from 'three';
`},bundle:true,write:false,format:'esm',alias:{'three/addons':root+'/web/vendor/three/addons',three:root+'/web/vendor/three/three.module.min.js'}});
const {OrbitMotion,OrbitMap,MapMarkers,Vector3}=await import('data:text/javascript;base64,'+Buffer.from(outputFiles[0].contents).toString('base64'));

test('scrub shows only current-epoch positions and fills out the same epoch as worker batches arrive',()=>{
  const targets=['ordinary','pin','selected','no coverage','worker'].map((id,i)=>({id,i,sat:{}}));
  const world={t0:0,t1:1e6,frame:'eci',evaluate(){}};
  const catalog={targets,world,positionAt(row,time,out,j){
    if (row.i===3) return false;
    out[j]=time+row.i;return true;
  }};
  const markers=Object.assign(Object.create(MapMarkers.prototype),{
    rows:targets,catalog,index:new Map(targets.map((row,i)=>[row.id,i])),previewRows:[0,3],
    referenceIds:[],trailIds:[],positions:new Float64Array(15),valid:new Uint8Array(5),
  });
  const motion=new OrbitMotion(catalog);
  motion.slotCount=5;motion.workers=[{postMessage(){}}];
  const paints=[];
  const view=Object.assign(Object.create(OrbitMap.prototype),{catalog,motion,markers,flatMapActive:true,
    width:20,height:20,redraw:true,direction:0,rate:1,sky:{setFrame(){}},bodies:{update(){}},
    timeAt(){return this.epoch;},onFlatFrame(changed){paints.push(changed);}});
  view.epoch=3000;view.frame(0);
  assert.deepEqual([...markers.valid],[1,0,0,0,0],'no selection or pins still shows an exact ordinary satellite');
  const old=motion.pending;
  view.selected='selected';markers.trailIds=['pin'];view.epoch=14000;view.frame(40);
  assert.deepEqual([...markers.valid],[1,1,1,0,0]);
  assert.deepEqual([markers.positions[0],markers.positions[3],markers.positions[6]],[14000,14001,14002]);
  assert.equal(old.cancelled,true);assert.equal(motion.partialSnapshot(3000),null);
  motion.pending=null;motion.request(14000,14000);
  const job=motion.pending;
  job.rv.set([6378.137,0,0],12);job.ready[4]=1;job.revision=1;
  view.frame(80);
  assert.deepEqual([...markers.valid],[1,1,1,0,1]);assert.equal(markers.positions[12],1);
  assert.equal(paints.at(-1),true,'same-epoch partial progress invalidates cached 2D markers');
  job.rv.fill(NaN);job.rv.set([12756.274,0,0],12);
  motion.snapshot=job;motion.pending=null;
  view.frame(120);
  assert.equal(view.markerTime,14000);assert.equal(view.partialRevision,null);
  assert.deepEqual([...markers.valid],[0,0,0,0,1]);assert.equal(markers.positions[12],2);
  assert.equal(paints.at(-1),true);
});

test('camera follows time jumps without a new flight and holds its anchor through gaps',()=>{
  const point=(x=0,y=0,z=0)=>new Vector3(x,y,z);
  const target={id:'followed'},view=Object.assign(Object.create(OrbitMap.prototype),{
    catalog:{byId:new Map([[target.id,target]]),world:{t0:0,t1:100000}},
    navigation:{flight:null,tickUp(){},sensitivity(){}},markers:{index:new Map([[target.id,0]]),valid:[1],positions:[2,3,4]},
    camera:{position:point(0,0,5)},controls:{target:point()},bodies:{earth:{position:point()},moon:{position:point()}},
    following:target.id,returnPose:{body:'Earth'},followAnchor:point(),followDelta:point(),navPoint:point(),pinned:{reset(){}},
    direction:0,epoch:0,started:0,rate:1,
  });
  const bookmark=view.returnPose;
  view.seek(10000);view.updateNavigation(0);
  assert.deepEqual(view.controls.target.toArray(),[2,3,4]);assert.deepEqual(view.camera.position.toArray(),[2,3,9]);
  view.markers.valid[0]=0;view.seek(90000);view.updateNavigation(10);
  assert.equal(view.following,target.id);assert.equal(view.returnPose,bookmark);
  assert.deepEqual(view.controls.target.toArray(),[2,3,4]);assert.deepEqual(view.camera.position.toArray(),[2,3,9]);
  view.markers.positions=[-5,1,-2];view.markers.valid[0]=1;view.seek(40000);view.updateNavigation(20);
  assert.deepEqual(view.controls.target.toArray(),[-5,1,-2]);assert.deepEqual(view.camera.position.toArray(),[-5,1,3]);
  assert.equal(view.navigation.flight,null);
});
