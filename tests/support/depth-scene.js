import { CelestialBackground } from '../../web/map/celestial-background.js';
import * as THREE from 'three';
import { MapMarkers } from '../../web/map/markers.js';
import { AtmospherePass } from '../../web/atmosphere/pass.js';
import { photosphere } from '../../web/map/photosphere.js';
import { MapLayers } from '../../web/map/map-layers.js';
import { drawSiteBeacon } from '../../web/map/site-beacon.js';
import { au } from '../../web/solar.js';

export function probeLabelPriority(settingsCheck=false) {
  const entry=(id,z,extra={})=>({id,name:id,z,color:'#abc',diameterM:50,...extra});
  const camera=new THREE.PerspectiveCamera(40,1,.001,1e6);
  camera.position.z=16; camera.updateMatrixWorld();
  const bodies={earth:{position:new THREE.Vector3()},moon:{position:new THREE.Vector3(60,0,0)},
    moonRadius:.27,light:{position:new THREE.Vector3(.6*au,0,-.8*au)}};
  function visible(rows,labelSort,minLabelSignal) {
    const markers=new MapMarkers({targets:rows},document.createElement('canvas'));
    if (labelSort) markers.visibility={...markers.visibility,labelSort,minLabelSignal};
    rows.forEach((r,i)=>{markers.positions.set([0,0,r.z],i*3); markers.valid[i]=1;});
    markers.project(camera,bodies,500,500); markers.draw(500,500,1,null,null);
    const ids=markers.rects.map(r=>r.id); markers.dispose(); return ids;
  }
  const dark=entry('dark',1.1,{norad:'25544'}), famous=entry('famous',3,{norad:'48274'});
  const newer=entry('newer',3,{updated_utc:'2026-12-01'}),older=entry('older',3,{updated_utc:'2026-10-01'});
  const near=entry('near',8),far=entry('far',3);
  if (settingsCheck) {
    const rows=[near,newer,famous];
    return [...['brightness','notability','updated'].map(mode=>visible(rows,mode,.001)),
      visible([dark],'brightness',.3),visible([far],'brightness',.3),
      visible([dark,near],'notability',.3)];
  }
  return [[dark,newer],[newer,famous],[entry('a-old',3,{updated_utc:'2026-01-01'}),newer],[far,near],[entry('b',3),entry('a',3)]]
    .map(rows=>[visible(rows),visible(rows.reverse())]);
}

export function probeSparseLabels() {
  const rows=Array.from({length:60},(_,i)=>({id:String(i),name:'A'+i,color:'#abc'}));
  rows.push({...rows[0],id:'duplicate'},{...rows[1],id:'same-cell',name:'Nearby'});
  const m=new MapMarkers({targets:rows},document.createElement('canvas'));
  for (let i=0;i<rows.length;i++) {
    const point=i===61 ? [75,35] : [20+i%10*110,35+Math.floor(i/10)*40];
    m.screen.set(point,2*i);
    m.labelOrder.push(i);
  }
  const counts=[m.visibility.maxLabels,null,12,0].map(maxLabels=>{
    m.visibility={...m.visibility,maxLabels}; m.draw(1200,350,1,null,null); return m.rects.length;
  });
  m.dispose(); return counts;
}

export function probeReferenceLabels() {
  const targets=['CSS','ISS','Rear'].map(id=>({id,name:id,color:'#abe',sat:{}}));
  const canvas=document.createElement('canvas'), markers=new MapMarkers({targets},canvas);
  markers.visibility={...markers.visibility,showTleLabels:false};
  markers.positions.set([0,0,1.1,.01,0,1.1,0,0,-1.1]); markers.valid.fill(1);
  const camera=new THREE.PerspectiveCamera(40,1,.001,1e6);
  camera.position.z=4; camera.updateMatrixWorld();
  const bodies={earth:{position:new THREE.Vector3()},moon:{position:new THREE.Vector3(.9,.4,0)},
    moonRadius:.1,light:{position:new THREE.Vector3(0,0,23455)}};
  bodies.moon.position.x=1.3;
  const names=[];
  canvas.getContext('2d').fillText=text=>names.push(text);
  function draw() {
    names.length=0; markers.project(camera,bodies,400,400); markers.draw(400,400,1,null,null);
    return names.slice();
  }
  markers.referenceIds=['CSS','ISS','Rear'];
  const visible=draw(), rectangles=markers.rects.slice(0,2);
  bodies.moon.position.set(0,0,-2);
  const hiddenMoon=draw();
  markers.referenceIds=[];
  const off=draw(); markers.dispose();
  return {visible,hiddenMoon,off,separate:rectangles[0].bottom<rectangles[1].top};
}
// Render the production point material into a small framebuffer. Swap the draw order
// deliberately so that an accidental reliance on object sorting fails this test.
export function probeDepth() {
  const width = 512;
  const renderer = new THREE.WebGLRenderer({logarithmicDepthBuffer:true, antialias:false});
  renderer.setSize(width,width,false);
  const output = new THREE.WebGLRenderTarget(width,width);
  renderer.setRenderTarget(output);
  const camera = new THREE.PerspectiveCamera(38,1,.00001,1e6);
  camera.position.z = 4;
  const scene = new THREE.Scene(), light = new THREE.DirectionalLight(0xffffff,2);
  light.position.set(-1,0,0);
  const earth = new THREE.Mesh(new THREE.SphereGeometry(1,128,96),new THREE.MeshLambertMaterial({color:0x607080}));
  const atmosphere = new AtmospherePass(renderer);
  let useAtmosphere = false;
  const positions = [[-.2,0,1.04],[.2,0,-1.04]];
  const targets = positions.map((p,i)=>({id:String(i),color:'#ffffff',diameterM:50,p}));
  const markers = new MapMarkers({targets,positionAt(t,time,out,i){out.set(t.p,i);return true;}},document.createElement('canvas'));
  function setPositions(markers) {
    for (const [i,row] of markers.rows.entries()) {
      markers.positions.set(row.p,i*3);
      markers.valid[i] = 1;
    }
    markers.geometry.attributes.position.needsUpdate = true;
  }
  markers.visibility={...markers.visibility,mode:"marker"};
  setPositions(markers); scene.add(earth,markers.mesh,light);
  let order;
  earth.onBeforeRender = () => order.push('earth');
  markers.mesh.onBeforeRender = (renderer,scene,camera,geometry,material) => { if (material===markers.material) order.push('points'); };
  function frame() {
    order = [];
    if (useAtmosphere) atmosphere.begin(renderer,width,width);
    renderer.render(scene,camera);
    if (useAtmosphere) atmosphere.finish(renderer,camera,{earth,light},output);
    const pixels = new Uint8Array(width*width*4);
    renderer.readRenderTargetPixels(output,0,0,width,width,pixels);
    return pixels;
  }
  markers.mesh.visible = false;
  let surface = frame();
  const sample = (array,x,y,k) => array[(y*width+x)*4+k];
  function regionChange(on,p) {
    const v = new THREE.Vector3(...p).project(camera);
    const x = Math.floor((1+v.x)*width/2), y = Math.floor((1+v.y)*width/2);
    let peak=0;
    for (let j=y-1;j<=y+1;j++) for(let i=x-1;i<=x+1;i++)
      peak=Math.max(peak,Math.abs(sample(on,i,j,0)-sample(surface,i,j,0)));
    return peak;
  }
  markers.mesh.visible = true;
  const distantBody={position:new THREE.Vector3(1000,0,0)};
  const sunLight = {position:new THREE.Vector3(0,0,23455)};
  markers.project(camera,{earth:distantBody,moon:distantBody,moonRadius:.27,light:sunLight},width,width);
  const depth = [-1,1].map(priority=>{
    markers.mesh.renderOrder = priority;
    const on=frame();
    return {order,delta:positions.map(p=>regionChange(on,p))};
  });
  const originalEye=camera.position.clone();
  markers.visibility={...markers.visibility,mode:'physical',haloSize:0};
  const profiles=[1,2,.5].map(rangeKm=>{
    camera.position.set(positions[0][0],0,positions[0][2]+rangeKm/6378.137);
    camera.updateMatrixWorld();
    markers.project(camera,{earth,moon:distantBody,moonRadius:.27,light:sunLight},width,width);
    markers.mesh.visible=false; surface=frame(); markers.mesh.visible=true;
    const pixels=frame(), center=width/2;
    const delta=x=>Math.abs(sample(pixels,x,center,0)-sample(surface,x,center,0));
    const row=Array.from({length:width},(_,x)=>delta(x));
    const diameter=row.filter(v=>v>1).length;
    return {rangeKm,diameter,core:delta(center)};
  });
  // Read the full image to separate increased total light and apparent radius
  // from a change in the physical sphere's size or surface brightness.
  earth.visible=false;
  camera.position.set(positions[0][0],0,positions[0][2]+1/6378.137);
  camera.updateMatrixWorld();
  function haloImage(size,mode='physical',haloBrightness=1) {
    markers.visibility={...markers.visibility,mode,haloSize:size,haloBrightness};
    markers.project(camera,{earth,moon:distantBody,moonRadius:.27,light:sunLight},width,width);
    const pixels=frame(), center=width/2;
    let total=0, diameter=0;
    for (let i=0;i<pixels.length;i+=4) total+=pixels[i];
    for (let x=0;x<width;x++) if (sample(pixels,x,center,0)>3) diameter++;
    return {total,diameter,core:sample(pixels,center,center,0),count:markers.halos.geometry.instanceCount};
  }
  const sizing=[0.5,1,2].map(bodyScale=>{
    markers.visibility={...markers.visibility,bodyScale};
    return haloImage(0);
  });
  markers.visibility={...markers.visibility,bodyScale:1};
  const haloChecks=[0,1,3,5].map(size=>haloImage(size));
  const gainChecks=[0,.25,1,4,64].map(gain=>haloImage(3,'physical',gain));
  sunLight.position.set(0,0,-au);
  const shadowHalo=haloImage(5);
  const markerHalo=haloImage(5,'marker');
  markers.visibility={...markers.visibility,mode:'physical',haloSize:0};
  // Equal solar irradiance illuminates the entire display sphere at every phase.
  earth.visible=false;
  const offPlane={position:new THREE.Vector3(0,1000,0)};
  const phases=[[1,0],[-1,0],[0,1],[0,-1]].map(([x,z])=>{
    sunLight.position.set(positions[0][0]+x*au,0,positions[0][2]+z*au);
    markers.project(camera,{earth:offPlane,moon:offPlane,moonRadius:.27,light:sunLight},width,width);
    const pixels=frame();
    return [-10,10].map(dx=>sample(pixels,width/2+dx,width/2,0));
  });
  // Recover pre-display radiance from a linear render target. These two
  // distances put the same 50 m satellite below one pixel in both cases.
  sunLight.position.set(0,0,au);
  const unresolvedPower=[60,120].map(rangeKm=>{
    camera.position.set(positions[0][0],0,positions[0][2]+rangeKm/6378.137);
    camera.updateMatrixWorld();
    markers.project(camera,{earth,moon:distantBody,moonRadius:.27,light:sunLight},width,width);
    const pixels=frame();
    let power=0;
    for (let y=width/2-2;y<=width/2+2;y++) for (let x=width/2-2;x<=width/2+2;x++)
      power+=(sample(pixels,x,y,0)/255)**2;
    return power;
  });
  camera.position.set(positions[0][0],0,positions[0][2]+.07); camera.updateMatrixWorld();
  markers.mesh.visible=false; surface=frame(); markers.mesh.visible=true;
  const satellite = new THREE.Vector3(...positions[0]);
  const towardEarth = satellite.clone().normalize().negate();
  const earthAngle = Math.asin(1/satellite.length());
  const baselineVisibility = markers.visibility;
  const illuminationAt = angle=>{
    sunLight.position.copy(towardEarth).applyAxisAngle(new THREE.Vector3(0,1,0),angle).multiplyScalar(au).add(satellite);
    markers.project(camera,{earth,moon:distantBody,moonRadius:.27,light:sunLight},width,width);
    return regionChange(frame(),positions[0]);
  };
  const illumination = [0,earthAngle,Math.PI].map(illuminationAt);
  markers.visibility={...baselineVisibility,mode:'marker',haloBrightness:0};
  const markerChecks=[0,earthAngle,Math.PI].map(illuminationAt);
  markers.visibility=baselineVisibility;
  sunLight.position.set(0,0,au);
  earth.visible=true;
  camera.position.copy(originalEye);
  camera.position.z = 400;
  markers.visibility={...baselineVisibility,mode:'marker'};
  camera.updateMatrixWorld();
  const occluders={earth,moon:{position:new THREE.Vector3(1000,0,0)},moonRadius:.27,light:sunLight};
  markers.project(camera,occluders,width,width);
  markers.mesh.visible=false; surface=frame(); markers.mesh.visible=true;
  const farMarker = regionChange(frame(),positions[0]);
  camera.position.z = 4;
  camera.updateMatrixWorld();

  const denseTargets = [0,.004,.9].map((x,i)=>({id:String(i),sat:{},p:[x,0,1.04],color:'#ffffff'}));
  const dense = new MapMarkers({targets:denseTargets,positionAt(t,time,out,i){out.set(t.p,i);return true;}},document.createElement('canvas'));
  setPositions(dense);
  const visible = () => {
    dense.project(camera,occluders,width,width);
    return Array.from(dense.order.array.slice(0,dense.geometry.drawRange.count));
  };
  const compact = visible();
  const picked = dense.pick(dense.screen[2],dense.screen[3]);
  camera.position.z = 1.24; camera.updateMatrixWorld();
  const zoomed = visible();
  camera.position.z = 4; camera.updateMatrixWorld();
  dense.dispose();
  markers.mesh.visible=false; useAtmosphere=true;
  function rim(pixels,sign) {
    // Only the atmosphere lies outside the projected solid radius.
    const radius = width/(2*Math.tan(19*Math.PI/180)*Math.sqrt(15));
    const peaks = [0,0,0];
    for (let d=1;d<=6;d++) for(let k=0;k<3;k++) {
      const x = Math.round((width-1)/2 + sign*(radius+d-0.5));
      peaks[k]=Math.max(peaks[k],sample(pixels,x,width/2,k));
    }
    return peaks;
  }
  const litLeft=frame(); light.position.x=1;
  const litRight=frame();
  const rims=[rim(litLeft,-1),rim(litLeft,1),rim(litRight,-1),rim(litRight,1)];
  const surfaceLight = [sample(litLeft,120,256,2),sample(litRight,120,256,2)];
  markers.dispose(); atmosphere.dispose(); earth.geometry.dispose(); earth.material.dispose();
  output.dispose(); renderer.dispose();
  return {depth,rims,surfaceLight,farMarker,compact,picked,zoomed,illumination,markerChecks,gainChecks,unresolvedPower,phases,sizing,profiles,haloChecks,shadowHalo,markerHalo};
}

// Exercise the map's cached background, depth copy and overlay pass together.
export function probeSatelliteComposite() {
  const width=129, renderer=new THREE.WebGLRenderer({logarithmicDepthBuffer:true});
  renderer.setSize(width,width,false); renderer.autoClear=false; renderer.setClearColor(0);
  const pass=new AtmospherePass(renderer), scene=new THREE.Scene(), overlay=new THREE.Scene();
  const camera=new THREE.PerspectiveCamera(4,1,.0000002,1e6);
  const ocean=new THREE.MeshPhongMaterial({color:0x142c44,specular:0});
  pass.applySurfaceLighting(ocean,{atmosphere:true});
  const earth=new THREE.Mesh(new THREE.SphereGeometry(1,96,48),ocean);
  const moon=new THREE.Mesh(new THREE.SphereGeometry(.27,48,24),new THREE.MeshBasicMaterial());
  moon.position.set(10,0,-6);
  const light=new THREE.DirectionalLight(0xffffff,2.3), disk=photosphere();
  scene.add(earth,moon,light,light.target,disk);
  const bodies={earth,moon,moonRadius:.27,light,solarAngularRadius:.00465};
  const markers=new MapMarkers({targets:[{id:'test',name:'Test',color:'#fff',diameterM:20}]},document.createElement('canvas'));
  overlay.add(markers.mesh); markers.positions.set([0,0,-.04]); markers.valid[0]=1;
  const gl=renderer.getContext();
  function pixel(dx) {
    const rgba=new Uint8Array(4);
    gl.readPixels((width>>1)+dx,width>>1,1,1,gl.RGBA,gl.UNSIGNED_BYTE,rgba);
    return rgba[0];
  }
  function measure(position,sun) {
    earth.position.set(position,0,-4); light.target.position.copy(earth.position);
    light.position.set(...sun); disk.position.copy(light.position);
    function draw(scale,size,visible) {
      markers.visibility={...markers.visibility,bodyScale:scale,haloSize:size};
      markers.project(camera,bodies,width,width);
      pass.drawCached(renderer,camera,bodies,true,()=>{
        renderer.clear(); renderer.render(scene,camera);
      });
      markers.mesh.visible=visible;
      renderer.render(overlay,camera);
      pass.present(renderer);
      return [0,4,6,7,8,10,15].map(pixel);
    }
    markers.visibility={...markers.visibility,haloBrightness:.2};
    const background=draw(1,0,false);
    const point=draw(1,0,true)[0], sphere=draw(50,0,true)[0];
    const [combined,wing,...tail]=draw(1,24,true);
    return {background,point,sphere,combined,wing,tail};
  }
  const dark=measure(3,[0,0,au]), oceanDay=measure(0,[0,0,au]), glare=measure(3,[.034*au,0,-au]);
  markers.dispose(); pass.dispose(); renderer.dispose();
  for (const object of [earth,moon,disk]) {object.geometry.dispose();object.material.dispose();}
  return {dark,oceanDay,glare};
}

// Sample the displayed surface and its contrast signal through the production atmosphere pass.
export function probeNightSurface() {
  const renderer=new THREE.WebGLRenderer({logarithmicDepthBuffer:true});
  renderer.setSize(65,65,false);
  const pass=new AtmospherePass(renderer), scene=new THREE.Scene();
  const camera=new THREE.PerspectiveCamera(38,1,.0001,1e6);
  camera.position.z=4; camera.updateMatrixWorld();
  const material=new THREE.MeshPhongMaterial({specular:0});
  pass.applySurfaceLighting(material,{atmosphere:true});
  const earth=new THREE.Mesh(new THREE.SphereGeometry(1,64,32),material);
  const light=new THREE.DirectionalLight(0xffffff,2);
  scene.add(earth,light,light.target,new THREE.AmbientLight(0xffffff,.15));
  const output=new THREE.WebGLRenderTarget(65,65);
  function measure(albedo,emission,sunZ) {
    material.color.setHex(albedo); material.emissive.setHex(emission); light.position.z=sunZ;
    pass.begin(renderer,65,65); renderer.render(scene,camera);
    pass.finish(renderer,camera,{earth,light},output);
    const rgba=new Uint8Array(4);
    renderer.readRenderTargetPixels(output,32,32,1,1,rgba);
    const displayed=.2126*rgba[0]+.7152*rgba[1]+.0722*rgba[2];
    return {displayed,mask:rgba[3]};
  }
  // (0,0,24) is the night atlas sample over inland Greenland at 72 N, 42 W.
  const snow=measure(0xffffff,0x000018,-10), sea=measure(0x121820,0,-10);
  const day=measure(0xffffff,0,10), daySea=measure(0x121820,0,10), city=measure(0xffffff,0xffe397,-10);
  output.dispose(); pass.dispose(); material.dispose(); earth.geometry.dispose(); renderer.dispose();
  return {snow,sea,day,daySea,city};
}

export function probeSiteBeacons() {
  const size=257,center=(size-1)/2;
  const renderer=new THREE.WebGLRenderer({logarithmicDepthBuffer:true});
  renderer.setSize(size,size,false);
  const output=new THREE.WebGLRenderTarget(size,size);
  renderer.setRenderTarget(output);
  const labelsCanvas=document.createElement('canvas');
  labelsCanvas.width=labelsCanvas.height=size;
  const labels=[],ctx=labelsCanvas.getContext('2d',{willReadFrequently:true});
  const fillText=ctx.fillText.bind(ctx);
  ctx.fillText=(name,...args)=>{labels.push(name);fillText(name,...args);};
  const scene=new THREE.Scene(), camera=new THREE.PerspectiveCamera(38,1,.0001,100);
  const earth=new THREE.Mesh(new THREE.SphereGeometry(1,128,64),new THREE.MeshBasicMaterial({color:0x151515}));
  const moon=new THREE.Mesh(new THREE.SphereGeometry(.27,48,24),new THREE.MeshBasicMaterial({color:0x333333}));
  moon.position.x=10;scene.add(earth,moon,new THREE.AmbientLight(0xffffff,1.5));
  const bodies={earth,moon,moonRadius:.27}, layers=new MapLayers({fromFrame:new THREE.Matrix3()});
  layers.attachEarth(earth);
  const orange='#ff9933',pixels=new Uint8Array(size*size*4);
  function globe(distance,lon,rotation=0,active=true) {
    camera.position.z=distance;camera.updateMatrixWorld();
    earth.rotation.z=rotation;scene.updateMatrixWorld(true);
    layers.setSites([{lat:0,lon,name:'Test site',color:orange,active}]);
    labels.length=0;ctx.clearRect(0,0,size,size);
    layers.drawLabels(labelsCanvas,camera,bodies,size,size);
    renderer.render(scene,camera);
    renderer.readRenderTargetPixels(output,0,0,size,size,pixels);
    let count=0,xSum=0,ySum=0,xMin=size,xMax=-1;
    for (let i=0;i<pixels.length;i+=4) {
      if (pixels[i]<30 || pixels[i]<1.2*pixels[i+1] || pixels[i+1]<1.2*pixels[i+2]) continue;
      const x=i/4%size,y=size-1-Math.floor(i/4/size);
      count++;xSum+=x;ySum+=y;xMin=Math.min(xMin,x);xMax=Math.max(xMax,x);
    }
    const meshes=[];
    earth.traverse(object=>{
      if (object===earth || !object.isMesh) return;
      const geometry=object.geometry;
      geometry.computeBoundingSphere();
      const sphere=geometry.boundingSphere.clone().applyMatrix4(object.matrixWorld);
      meshes.push({geometry:geometry.type,map:!!object.material.map,depthTest:object.material.depthTest,
        centerRadius:sphere.center.distanceTo(earth.position),radius:sphere.radius});
    });
    return {count,width:count?xMax-xMin+1:0,x:count?xSum/count:null,y:count?ySum/count:null,meshes,labels:[...labels]};
  }
  function flat(scale) {
    ctx.clearRect(0,0,size,size);ctx.save();ctx.scale(scale,scale);
    drawSiteBeacon(ctx,(center+.5)/scale,(center+.5)/scale,1/scale,orange,true);
    ctx.restore();
    const data=ctx.getImageData(center-12,center,25,1).data;
    return Array.from({length:25},(_,i)=>Array.from(data.slice(4*i,4*i+4)));
  }
  const close=globe(1.25,-90),saved=globe(1.25,-90,0,false),far=globe(7,-90);
  const east=globe(2,-80),north=globe(2,-80,Math.PI/2),back=globe(2,90);
  moon.position.set(0,0,1.65);
  const behindMoon=globe(2,-90),dot=flat(1),zoomed=flat(32);
  renderer.autoClear=false;
  const pass=new AtmospherePass(renderer),light=new THREE.DirectionalLight(0xffffff,1);
  bodies.light=light;scene.add(light,light.target);
  const gl=renderer.getContext(),side=49;
  function air(lon,sunZ,hideBehindMoon=false) {
    camera.position.z=2;camera.updateMatrixWorld();
    moon.position.set(hideBehindMoon?0:10,0,hideBehindMoon?1.65:0);
    light.position.z=sunZ;
    layers.setSites([{lat:0,lon,color:orange,active:true}]);
    layers.drawLabels(labelsCanvas,camera,bodies,size,size);
    function sample(enabled) {
      pass.drawCached(renderer,camera,bodies,!enabled,()=>{renderer.clear();renderer.render(scene,camera);});
      if (enabled) layers.drawSiteAir(renderer,camera,bodies,pass.cache);
      pass.present(renderer);
      const rgba=new Uint8Array(side*side*4);
      gl.readPixels(center-(side>>1),center-(side>>1),side,side,gl.RGBA,gl.UNSIGNED_BYTE,rgba);
      return rgba;
    }
    const off=sample(false),on=sample(true);
    let skirt=0,ringPixels=0,exterior=0,any=0;
    for (let y=0;y<side;y++) for (let x=0;x<side;x++) {
      const i=4*(y*side+x),r=Math.hypot(x-(side>>1),y-(side>>1));
      const delta=on[i]-off[i];
      any=Math.max(any,Math.abs(delta),Math.abs(on[i+1]-off[i+1]),Math.abs(on[i+2]-off[i+2]));
      if (r>=7 && r<=9) {skirt+=delta;ringPixels++;}
      if (r>23) exterior=Math.max(exterior,Math.abs(delta));
    }
    return {skirt:skirt/ringPixels,exterior,any};
  }
  const illumination={night:air(-90,-10),day:air(-90,10),back:air(90,-10),moon:air(-90,-10,true)};
  pass.dispose();
  layers.setSites([]);
  earth.geometry.dispose();earth.material.dispose();moon.geometry.dispose();moon.material.dispose();
  output.dispose();renderer.dispose();
  return {center,close,saved,far,east,north,back,behindMoon,flat:dot,zoomed,illumination};
}

export function probeSolarDisk() {
  const size=256, renderer=new THREE.WebGLRenderer({logarithmicDepthBuffer:true});
  const output=new THREE.WebGLRenderTarget(size,size);
  renderer.setSize(size,size,false);
  renderer.setRenderTarget(output);
  const camera=new THREE.PerspectiveCamera(4,1,.0000002,1e6);
  const scene=new THREE.Scene(), disk=photosphere();
  disk.position.z=-au;
  scene.add(disk);
  const row=new Uint8Array(size*4);
  function scan() {
    renderer.render(scene,camera);
    renderer.readRenderTargetPixels(output,0,size/2,size,1,row);
    return Array.from({length:size},(_,i)=>row[4*i]);
  }
  const clear=scan();
  const earth=new THREE.Mesh(new THREE.SphereGeometry(1,48,32),new THREE.MeshBasicMaterial({color:0}));
  earth.position.z=-4;
  scene.add(earth);
  const hidden=scan();
  const pass=new AtmospherePass(renderer), rgb=new Uint8Array(4);
  const moon=new THREE.Mesh(new THREE.SphereGeometry(.27,48,32),earth.material);
  moon.position.set(8,0,-8); scene.add(moon);
  const bodies={earth,moon,moonRadius:.27,light:{position:disk.position,target:earth},solarAngularRadius:0.00465};
  function glare(x,moonX=8) {
    earth.position.x=x; moon.position.x=moonX;
    pass.drawCached(renderer,camera,bodies,true,()=>{renderer.clear();renderer.render(scene,camera);});
    pass.present(renderer);
    const sample=i=>{
      const gl=renderer.getContext();
      gl.readPixels(i,size/2,1,1,gl.RGBA,gl.UNSIGNED_BYTE,rgb);
      return Array.from(rgb.slice(0,3));
    };
    return {core:sample(128),halo:sample(64),direct:pass.material.uniforms.lensLight.value.toArray()};
  }
  const optics=[glare(3),glare(1.0019),glare(0),glare(3,0),glare(.9825),glare(.980)];
  pass.dispose(); moon.geometry.dispose();
  for (const mesh of [disk,earth]) { mesh.geometry.dispose(); mesh.material.dispose(); }
  output.dispose(); renderer.dispose();
  return {diameter:clear.filter(v=>v>0).length,center:clear[128],limb:clear[144],eclipsed:hidden[128],optics};
}

export function probeCelestialSky() {
  const atlas=document.createElement('canvas'); atlas.width=2048; atlas.height=1024;
  const ctx=atlas.getContext('2d'); ctx.fillStyle='black'; ctx.fillRect(0,0,2048,1024);
  ctx.fillStyle='white';
  for (const x of [-16,2032]) ctx.fillRect(x,504,32,16);
  ctx.fillStyle='red'; ctx.fillRect(0,0,2048,16);
  ctx.fillStyle='blue'; ctx.fillRect(0,1008,2048,16);
  ctx.fillStyle='lime'; ctx.fillRect(504,504,16,16);
  const size=65, renderer=new THREE.WebGLRenderer();
  renderer.setSize(size,size,false);
  const output=new THREE.WebGLRenderTarget(size,size);
  renderer.setRenderTarget(output);
  const sky=new CelestialBackground(atlas,renderer), camera=new THREE.PerspectiveCamera(20,1,0.1,10);
  const center=(ra,dec)=>{
    const r=ra*Math.PI/180, d=dec*Math.PI/180;
    camera.up.set(0,Math.cos(d),Math.sin(d));
    camera.lookAt(Math.cos(d)*Math.cos(r),Math.sin(d),-Math.cos(d)*Math.sin(r));
    camera.updateMatrixWorld();
    sky.render(renderer,camera);
    const rgb=new Uint8Array(4);
    renderer.readRenderTargetPixels(output,32,32,1,1,rgb);
    return Array.from(rgb.slice(0,3));
  };
  const pixels=[center(179.8,0),center(180,0),center(180.2,0),center(90,0),center(0,90),center(0,-90)];
  output.dispose(); renderer.dispose();
  return pixels;
}

// A solid background makes it possible to measure just the catalog light at known directions.
export function probeCatalogStars() {
  const width=65, renderer=new THREE.WebGLRenderer();
  renderer.setSize(width,width,false);
  const target=new THREE.WebGLRenderTarget(width,width);
  renderer.setRenderTarget(target);
  const atlas=document.createElement('canvas'); atlas.width=64; atlas.height=32;
  const ctx=atlas.getContext('2d'); ctx.fillStyle='#303030'; ctx.fillRect(0,0,64,32);
  const bytes=a=>btoa(String.fromCharCode(...new Uint8Array(a.buffer)));
  const stars={n:2,units:{deg:360/65536,mag:0.001},ra:bytes(new Uint16Array([0,16384])),
    dec:bytes(new Int16Array([0,0])),mag:bytes(new Int16Array([0,4000])),bv:bytes(new Int16Array([1300,-200]))};
  const sky=new CelestialBackground(atlas,renderer,stars), camera=new THREE.PerspectiveCamera(40,1,0.1,1000);
  const pixels=new Uint8Array(4*width*width);
  function sample(direction,x,starSize=1,starBrightness=1,milkyWayBrightness=0) {
    camera.position.set(x,x*0.3,-x);camera.lookAt(direction.clone().add(camera.position));camera.updateMatrixWorld();
    sky.setAppearance({starSize,starBrightness,milkyWayBrightness}); sky.render(renderer,camera);
    renderer.readRenderTargetPixels(target,0,0,width,width,pixels);
    const k=4*((width*width-1)/2);
    return {rgb:[...pixels.slice(k,k+3)],lit:pixels.filter((v,i)=>i%4===1 && v>2).length};
  }
  const x=new THREE.Vector3(1,0,0), z=new THREE.Vector3(0,0,-1);
  const result={bright:sample(x,0),translated:sample(x,25),faint:sample(z,0),
    larger:sample(x,0,2),dimmer:sample(x,0,1,0.5),off:sample(x,0,1,0),background:sample(x,0,1,0,1)};
  target.dispose();renderer.dispose();return result;
}
export {probePassChartReference} from './pass-chart-reference.js';
