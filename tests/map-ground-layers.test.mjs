import test from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { Mesh, SphereGeometry } from '../web/vendor/three/three.module.min.js';
import { footprintRing, groundMapPoint, GroundCoverageMask, mapSegment, subpoint, surfaceLift } from '../web/map/ground-projection.js';
import { projectGroundTrack, strokeGroundTrack } from '../web/map/flat-ground-track.js';

test('ground tracks follow the orbit style across samples, time boundaries, map wraps and gaps',t=>{
  const previous=globalThis.Path2D;
  globalThis.Path2D=class {constructor(){this.commands=[];}moveTo(x,y){this.commands.push(['M',x,y]);}lineTo(x,y){this.commands.push(['L',x,y]);}};
  t.after(()=>{if (previous===undefined) delete globalThis.Path2D;else globalThis.Path2D=previous;});
  const tracks=projectGroundTrack([
    {points:[351,8,0,354,8,0,358,8,0,1,8,0,5,8,0],times:[0,3,7,10,14]},
    {points:[11,8,0,13,8,0],times:[20,22]}
  ],(values,i)=>[values[i],values[i+1]],360);
  const strokes=[],ctx={pattern:[],setLineDash(v){this.pattern=v;},stroke(path){strokes.push([this.pattern,this.lineDashOffset,path.commands]);}};
  for (const style of ['solid','dashed','forecast']) {
    strokes.length=0;strokeGroundTrack(ctx,tracks,5,style,1);
    const dash=[6,4];
    const expected=style==='forecast'?[[],dash,dash,dash]:style==='solid'?[[],[],[]]:[dash,dash,dash];
    assert.deepEqual(strokes.map(v=>v[0]),expected);
    assert.deepEqual(ctx.pattern,[]);assert.equal(ctx.lineDashOffset,0,'footprint stays solid');
    if (style==='forecast') {
      assert.deepEqual(strokes[0][2],[['M',351,8],['L',354,8],['L',356,8]]);
      assert.deepEqual(strokes[1][2],[['M',356,8],['L',358,8],['L',360,8]]);
      assert.deepEqual(strokes[2][2],[['M',0,8],['L',1,8],['L',5,8]]);
      assert.deepEqual(strokes.map(v=>v[1]),[0,5,9,0],'phase continues through seam and restarts across gap');
    }
  }
});

test('flat ground tracks cross both map edges without drawing a line across the interior',()=>{
  const points=[],ctx={moveTo:(x,y)=>points.push([x,y]),lineTo:(x,y)=>points.push([x,y])};
  mapSegment(ctx,[359,30],[1,34],360);
  assert.deepEqual(points,[[359,30],[361,34],[-1,30],[1,34]]);
  points.length=0;
  mapSegment(ctx,[1,34],[359,30],360);
  assert.deepEqual(points,[[1,34],[-1,30],[361,34],[359,30]]);
});

const three=fileURLToPath(new URL('../web/vendor/three/three.module.min.js',import.meta.url));
const bundle=await build({entryPoints:[fileURLToPath(new URL('../web/map/ground-layers.js',import.meta.url))],
  alias:{three},bundle:true,format:'esm',write:false});
const {GroundLayers}=await import('data:text/javascript;base64,'+Buffer.from(bundle.outputFiles[0].contents).toString('base64'));

test('day/night map follows Earth rotation, solar declination and polar night',async()=>{
  const source=fileURLToPath(new URL('../web/map/flat-sunlight.js',import.meta.url));
  const out=await build({entryPoints:[source],alias:{three},bundle:true,format:'esm',write:false});
  const {groundSunlight}=await import('data:text/javascript;base64,'+Buffer.from(out.outputFiles[0].contents).toString('base64'));
  let pixels;
  const ctx={createImageData:(w,h)=>({data:new Uint8Array(w*h*4)}),putImageData:image=>{pixels=image.data;}};
  const original=globalThis.document;
  globalThis.document={createElement:()=>({getContext:()=>ctx})};
  try {
    const sky=groundSunlight(),rad=Math.PI/180,dec=-23.4*rad;
    const world={earthQuaternion:(t,q)=>q.setFromAxisAngle({x:0,y:1,z:0},t/43200000*Math.PI),
      sunTrack:{segments:[{t0_ms:0,t1_ms:86400000,sample:(_,s)=>{s[0]=1.5e8*Math.cos(dec);s[2]=1.5e8*Math.sin(dec);}}]}};
    const alpha=(lat,lon)=>pixels[(Math.floor((90-lat)*2)*720+Math.floor((lon+180)*2))*4+3];
    sky(world,0);assert.equal(alpha(0,0),0);assert.equal(alpha(0,179),202);
    assert.equal(alpha(-88,0),0);assert.equal(alpha(88,0),202);
    assert.ok(alpha(0,100)>0 && alpha(0,100)<202);
    sky(world,43200000);assert.equal(alpha(0,0),202);assert.equal(alpha(0,179),0);
    assert.equal(sky(world,90000000),null);
  } finally {if (original===undefined) delete globalThis.document;else globalThis.document=original;}
});

// Independent forward geodetic solution: a ground point and its local zenith.
function local(phi,lambda) {
  const a=6378.137, e2=.0066943799901413165, sin=Math.sin(phi), cos=Math.cos(phi);
  const up=[cos*Math.cos(lambda),sin,-cos*Math.sin(lambda)], n=a/Math.sqrt(1-e2*sin*sin);
  return {up,site:[n*up[0],n*(1-e2)*up[1],n*up[2]]};
}

test('ground projection gives geodetic nadir and a zero-elevation WGS84 footprint, including at the pole',()=>{
  const vertices=new Float64Array(360*3), out=new Float64Array(3);
  for (const [lat,lon,height] of [[42,173,420],[90,0,480],[0,-179.9,35786],[-64,12,380000]]) {
    const {up,site}=local(lat*Math.PI/180,lon*Math.PI/180), sat=site.map((x,i)=>x+height*up[i]);
    assert.ok(subpoint(...sat,out));
    up.forEach((u,i)=>assert.ok(Math.abs(u-out[i]/surfaceLift)<1e-10));
    const map={};assert.ok(groundMapPoint(...sat,1440,720,map));
    assert.ok(Math.abs(map.x-(180+lon)*4)<1e-6);
    assert.ok(Math.abs(map.y-(90-lat)*4)<1e-5);
    assert.ok(footprintRing(...sat,vertices));
    for (let i=0;i<vertices.length;i+=3) {
      const [x,y,z]=vertices.slice(i,i+3);
      const edge=local(Math.atan2(y,Math.hypot(x,z)),Math.atan2(-z,x));
      const above=edge.up.reduce((sum,k,j)=>sum+k*(sat[j]-edge.site[j]),0);
      assert.ok(Math.abs(above)<1e-8);
    }
  }
  assert.equal(subpoint(0,0,0,out),false);
  assert.equal(groundMapPoint(0,0,0,1440,720,{}),false);
  assert.equal(footprintRing(6378,0,0,vertices),false);
});

test('swept mask paints each above-horizon cell exactly once across the antimeridian and poles',()=>{
  const width=180,height=90, mask=new GroundCoverageMask(width,height);
  const states=[[-7000,0,-60],[-7000,0,60],[0,9000,0],[35000,-28000,18500]];
  for (const sat of states) mask.add(...sat);
  const pixels=mask.pixels();
  for(let j=0;j<height;j++) for(let i=0;i<width;i++) {
    const {site,up}=local(Math.PI*((j+.5)/height-.5),2*Math.PI*((i+.5)/width-.5));
    const visible=states.some(sat=>up.reduce((sum,n,k)=>sum+n*(sat[k]-site[k]),0)>=0);
    assert.equal(pixels[4*(width*j+i)+3],visible ? 255 : 0);
  }
});

test('ground layers follow Earth rotation and clear the instantaneous footprint in catalog gaps',()=>{
  const target={track:{segments:[{t0_ms:0,t1_ms:40000},{t0_ms:100000,t1_ms:140000}]},span:{past:140,future:140}};
  const state=(target,seg,time,out)=>{ out.set([7000,0,0,0,0,0]); return true; };
  const catalog={world:{t0:0,t1:140000,stateOnSegment:state,
    earthQuaternion:(t,q)=>q.setFromAxisAngle({x:0,y:1,z:0},Math.PI*t/200000)},
    stateAt:(target,time,out)=>target.track.segments.some(seg=>time>=seg.t0_ms && time<=seg.t1_ms) && state(target,null,time,out)};
  const earth=new Mesh(new SphereGeometry(1)), layers=new GroundLayers(), settings={trailWindow:'auto'};
  layers.set({footprint:true,track:true,coverage:true});
  function run(t,selected=target) {
    while(layers.update(catalog,selected,t,settings,earth).pending) {}
  }
  run(0);
  assert.equal(layers.group.parent,earth);
  assert.ok(layers.area.visible && layers.track.visible && layers.ring.visible && layers.point.visible);
  let coords=layers.point.geometry.attributes.position.array;
  assert.ok(Math.abs(coords[0]-surfaceLift)<1e-6 && Math.abs(coords[2])<1e-6);
  // No line joins the first data arc to the second across the gap.
  const positions=layers.track.geometry.attributes.position.array;
  const distances=layers.track.geometry.attributes.pathDistance.array;
  const seconds=layers.track.geometry.attributes.sampleSeconds.array;
  let previousTime;
  for(let i=0;i<positions.length;i+=6) {
    const start=Math.atan2(positions[i+2],positions[i]), end=Math.atan2(positions[i+5],positions[i+3]);
    assert.ok(end<=Math.PI*.2+1e-6 || start>=Math.PI*.5-1e-6);
    const j=i/3;
    assert.ok(distances[j+1]>distances[j]);
    assert.equal(distances[j],seconds[j]===previousTime?distances[j-1]:0);
    previousTime=seconds[j+1];
  }
  assert.equal(layers.trackUniforms.dashMode.value,0);
  settings.trailStyle='dashed';run(1000);assert.equal(layers.trackUniforms.dashMode.value,2);
  assert.equal(layers.trackUniforms.playhead.value,1);
  settings.trailStyle='solid';run(1001);assert.equal(layers.trackUniforms.dashMode.value,1);
  run(60000);
  assert.equal(layers.point.visible,false);
  assert.equal(layers.ring.visible,false);
  run(100000);
  assert.ok(Math.abs(coords[0])<1e-6 && Math.abs(coords[2]-surfaceLift)<1e-6);
  layers.set({coverage:false,track:false}); run(100000);
  assert.ok(!layers.area.visible && !layers.track.visible && layers.point.visible);
  run(100000,null); assert.equal(layers.group.visible,false);
});
