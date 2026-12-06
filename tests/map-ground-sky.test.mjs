import test from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { fileURLToPath } from 'node:url';

const root=fileURLToPath(new URL('../',import.meta.url));
const bundle=await build({entryPoints:[root+'/web/map/ground-sky.js'],bundle:true,format:'esm',write:false,
  alias:{three:root+'/web/vendor/three/three.module.min.js'}});
const {GroundSky,groundPerspective}=await import('data:text/javascript;base64,'+Buffer.from(bundle.outputFiles[0].contents).toString('base64'));
const near=(a,b)=>assert.ok(Math.abs(a-b)<1e-7,`${a} ≠ ${b}`);

test('station perspective follows azimuth/elevation; north-facing east is right and the horizon is level',()=>{
  const cam=groundPerspective(800,500,0,20),center=cam.angles(0,20);
  near(center.x,400);near(center.y,250);
  const east=cam.angles(25,0),west=cam.angles(335,0);
  assert.ok(east.x>center.x && west.x<center.x);
  near(east.y,west.y);near(east.y,cam.horizon);
  assert.ok(cam.horizon>center.y && cam.horizon<500);
  assert.equal(cam.angles(180,0),null);
  const zenith=groundPerspective(500,800,43,90);near(zenith.angles(240,90).y,400);
  assert.ok(zenith.horizon>800);
});

function recordingCanvas() {
  const arcs=[],texts=[],gradients=[];
  const ctx={setTransform(){},fillRect(){},beginPath(){},moveTo(){},lineTo(){},stroke(){},fill(){},strokeText(){},
    measureText:s=>({width:s.length*6}),arc:(x,y,r)=>arcs.push({x,y,r}),fillText:s=>texts.push(s)};
  ctx.createRadialGradient=ctx.createLinearGradient=()=>{
    const stops=[];gradients.push(stops);
    return {addColorStop:(at,color)=>stops.push([at,color])};
  };
  return {width:0,height:0,getContext:()=>ctx,getBoundingClientRect:()=>({width:800,height:500}),arcs,texts,gradients};
}
const site={position:[6378,0,0],east:[0,1,0],north:[0,0,1],up:[1,0,0]};
function globe(sign) {
  return {earthQuaternion:(time,q)=>q.identity(),sunTrack:{segments:[{t0_ms:0,t1_ms:10000,
    sample:(t,out)=>out.set([sign*149597870,0,0,0,0,0])}]}};
}

test('above-horizon selected object supplies a labeled CSS-pixel hit circle; gaps and below-horizon data clear it',()=>{
  const canvas=recordingCanvas(),sky=new GroundSky(canvas),world=globe(-1);
  sky.setStars([]);
  const sat={id:'iss',name:'ISS',color:'#ace'}, look={azimuth:120,elevation:32,lit:0};
  const hit=sky.draw(world,site,0,sat,look);
  near(hit.x,400);near(hit.y,250);assert.ok(hit.radius>=7);assert.ok(canvas.texts.includes('ISS'));
  const labels=canvas.texts.filter(t=>t==='ISS').length;
  assert.equal(sky.draw(world,site,10,sat,{azimuth:200,elevation:-5}),null);
  assert.equal(sky.draw(world,site,20,sat,null),null);
  assert.equal(sky.draw(world,null,30,sat,look),null);
  assert.equal(canvas.texts.filter(t=>t==='ISS').length,labels);
});

test('Earth rotation and full star conversion are reused between frames; real sun direction changes sky and star visibility',()=>{
  let rotations=0;
  const canvas=recordingCanvas(),renderer=new GroundSky(canvas),night=globe(-1),day=globe(1);
  night.earthQuaternion=(time,q)=>{rotations++;return q.identity();};
  renderer.setStars([[0,60,1],[0,70,2]]);
  // At equator and identity orientation, both stars are north at altitude 30°/20°.
  renderer.draw(night,site,0,null,null);
  const count=rotations,nightArcs=canvas.arcs.length,nightColors=JSON.stringify(canvas.gradients[0]);
  assert.ok(count>0 && nightArcs>=2);
  renderer.draw(night,site,200,null,null);assert.equal(rotations,count);
  renderer.draw(night,site,1200,null,null);assert.ok(rotations>count);
  canvas.arcs.length=0;canvas.gradients.length=0;
  renderer.draw(day,site,0,null,null);
  assert.ok(canvas.arcs.length<nightArcs);
  assert.notEqual(JSON.stringify(canvas.gradients[0]),nightColors);
});
