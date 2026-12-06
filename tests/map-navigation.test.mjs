import test from 'node:test';
import assert from 'node:assert/strict';
import {fileURLToPath} from 'node:url';
import {build} from 'esbuild';

const root=fileURLToPath(new URL('../',import.meta.url));
const {outputFiles}=await build({stdin:{resolveDir:root,contents:
  "export * from './web/map/navigation.js'; export {OrbitMap} from './web/map/view.js'; export {MapMarkers,bodyTags} from './web/map/markers.js'; export {PerspectiveCamera,Quaternion,Vector2,Vector3} from 'three';"},
  bundle:true,write:false,format:'esm',alias:{
    'three/addons':root+'/web/vendor/three/addons',
    three:root+'/web/vendor/three/three.module.min.js'}});
const {OrbitNavigation,MapOrbitControls,nearEarthTarget,OrbitMap,MapMarkers,bodyTags,PerspectiveCamera,Quaternion,Vector2,Vector3}=
  await import('data:text/javascript;base64,'+Buffer.from(outputFiles[0].contents).toString('base64'));
const v=(x=0,y=0,z=0)=>new Vector3(x,y,z);
function setup() {
  const camera=new PerspectiveCamera(40,1,.000001,1e5);
  camera.position.set(0,0,4.6);
  const controls=new MapOrbitControls(camera,null);
  controls.enableDamping=true;
  return {camera,controls,nav:new OrbitNavigation(camera,controls)};
}
const close=(actual,expected)=>assert.ok(actual.distanceTo(expected)<1e-8, actual.toArray()+' != '+expected.toArray());

test('station orbit keeps the pivot, local zenith and viewing azimuth fixed to the rotating Earth',()=>{
  for (const direction of [v(0,1,0),v(0,-1,0),v(0,0,-1),v(.3,.4,.5).normalize()]) {
    const {camera,controls,nav}=setup();
    const earth={position:v(),quaternion:new Quaternion()};
    const site=direction.clone().multiplyScalar(.99985);
    nav.orbitSite(earth,site);
    close(controls.target,site);close(camera.up,direction);
    assert.equal(controls.enablePan,false);
    controls._sphericalDelta.theta=.21;controls._sphericalDelta.phi=9;
    controls.enableDamping=false;controls.update();
    const offset=camera.position.clone().sub(controls.target);
    assert.ok(offset.dot(direction)>0,'camera stays above the station horizon');
    nav.orbitSite(earth,site);
    close(camera.position,offset.clone().add(site));
    for (const angle of [1.1,-2.2,0]) {
      earth.quaternion.setFromAxisAngle(v(1,0,0),angle);earth.position.set(3,-1,2);
      nav.updateSite(earth);controls.update();
      close(camera.up,direction.clone().applyQuaternion(earth.quaternion));
      close(controls.target,site.clone().applyQuaternion(earth.quaternion).add(earth.position));
      close(camera.position,offset.clone().applyQuaternion(earth.quaternion).add(controls.target));
      assert.ok(-direction.clone().applyQuaternion(earth.quaternion).dot(v(0,1,0).applyQuaternion(camera.quaternion))<0);
    }
    nav.leaveSite(earth,true);
    close(controls.target,earth.position);
    close(camera.up,v(0,1,0));
    assert.equal(controls.enablePan,true);assert.equal(controls.maxPolarAngle,Math.PI);
    assert.ok(Math.abs(controls.getDistance()-4.6)<1e-8);
  }
});

test('an interrupted flight starts at the displayed eye, tracks its moving endpoint and accepts manual navigation',()=>{
  const {camera,controls,nav}=setup(), start=camera.position.clone();
  nav.begin(v(0,0,-60),v(),v(0,0,.7),.00002,100);
  close(camera.position,start);
  for (const t of [200,350,500]) {
    nav.advance(v(0,.1,-60),t);
    assert.ok(camera.position.length()>1 && controls.getDistance()>.69);
  }
  const mid=camera.position.clone();
  nav.begin(v(0,2,-1),v(),v(1,0,.2),.00002,500);
  close(camera.position,mid);
  const end=v(.3,2,-1);
  nav.advance(end,1500);
  close(controls.target,end); close(camera.position,v(1.3,2,-.8));
  nav.begin(v(0,0,60),v(),v(0,0,1.2),.3,1500);
  nav.advance(v(0,0,60),1700); const cameraBefore=camera.position.clone();
  controls.dispatchEvent({type:'start'}); nav.advance(v(2,0,60),1900);
  assert.equal(nav.flight,null); close(camera.position,cameraBefore);
});

test('radial up, restored scene up and a reference-frame change preserve the geometric pivot',()=>{
  const {camera,controls,nav}=setup(), p=v(1,1,0).normalize(), y=v(0,1,0);
  controls.target.set(.3,.1,-.2);
  const pivot=controls.target.clone();
  for (let t=0;t<1000;t+=16) { nav.tickUp(p,t); controls.update(); }
  close(camera.up,p); close(controls.target,pivot);
  close(p.clone().applyQuaternion(controls._quat),y);
  const eye=camera.position.clone(),range=controls.getDistance();
  const identity=[1,0,0,0,1,0,0,0,1], newFrame=[0,-1,0,1,0,0,0,0,1], anchor=v(4,2,0);
  nav.rotateFrame(identity,newFrame,anchor,null);
  close(controls.target,v(-pivot.y,pivot.x,pivot.z));
  close(camera.position,v(-eye.y,eye.x,eye.z)); close(anchor,v(-2,4,0));
  for (let t=1000;t<2000;t+=16) {nav.tickUp(null,t); controls.update();}
  close(camera.up,v(-1,0,0));
  nav.applyUp(v(0,0,1));
  nav.tickUp(null,2016);
  close(camera.up,v(0,0,1));
  assert.ok(Math.abs(controls.getDistance()-range)<1e-9);
});

test('wheel and pinch round trips preserve the zoom pivot and near-surface angular response',()=>{
  const {camera,controls,nav}=setup(), earth=v(),moon=v(60,0,0);
  controls.target.set(.1,.05,0); camera.position.set(.1,.05,1.08);
  controls.update(); const pivot=controls.target.clone(), start=camera.position.clone();
  nav.sensitivity(earth,moon,.27); const speed=controls.rotateSpeed;
  controls._panOffset.set(10,10,0);
  controls.dispatchEvent({type:'start'}); controls._scale=4; controls.update();
  controls.dispatchEvent({type:'start'}); controls._scale=.25; controls.update();
  close(camera.position,start); close(controls.target,pivot);
  nav.sensitivity(earth,moon,.27); assert.equal(controls.rotateSpeed,speed);
  controls._getSecondPointerPosition=()=>new Vector2(100,0);
  controls._handleTouchStartDollyPan({pageX:200,pageY:0});
  controls._handleTouchMoveDollyPan({pageX:260,pageY:5}); controls.update();
  controls._handleTouchMoveDollyPan({pageX:200,pageY:0}); controls.update();
  close(controls.target,pivot); close(camera.position,start);
});

test('ordinary selection changes gravity; explicit tracking and deselection fly out and back to the saved Earth view',()=>{
  const {camera,controls,nav}=setup(), view=Object.create(OrbitMap.prototype);
  const near={id:'sat',name:'station',sat:{satrec:{alta:.08}}};
  controls.minDistance=1.04;
  Object.assign(view,{camera,controls,navigation:nav,canvas:{setAttribute(){}},catalog:{byId:new Map([['sat',near]])},
    bodies:{earth:{position:v(),quaternion:new Quaternion()},moon:{position:v(60,0,0)},moonRadius:.27},
    markers:{index:new Map([['sat',0]]),positions:[1.07,0,0],valid:[1]}, markerTime:0,
    navPoint:v(),gravityUp:v(),followAnchor:v(),followDelta:v()});
  const originalEye=camera.position.clone(), originalPivot=controls.target.clone();
  view.select('sat');
  for (let t=0;t<700;t+=16) {view.updateNavigation(t,true); controls.update();}
  assert.equal(view.following,undefined);
  close(camera.up,v(1,0,0)); close(controls.target,originalPivot); close(camera.position,originalEye);
  for (const [height,expected] of [[500,v(0,1,0)],[500.001,v(0,1,0)],[499.999,v(1,0,0)]]) {
    view.markers.positions=[1+height/6378.137,0,0];
    for (let frame=0;frame<60;frame++) {view.updateNavigation(nav.stamp+16,true); controls.update();}
    close(camera.up,expected);
  }
  view.markers.positions=[1.07,0,0];
  view.focus('sat'); const arrival=nav.flight.start+1000;
  view.updateNavigation(arrival,true); controls.update();
  assert.equal(view.following,'sat'); close(controls.target,v(1.07,0,0));
  view.markers.positions=[1.06,.03,0];
  view.updateNavigation(arrival+16,true); controls.update();
  close(controls.target,v(1.06,.03,0));
  view.select(null);
  const returned=nav.flight.start+1200;
  view.updateNavigation(returned,true); controls.update();
  for (let t=Math.max(arrival,returned)+16;t<Math.max(arrival,returned)+2000;t+=16) { view.updateNavigation(t,true); controls.update(); }
  assert.equal(view.following,bodyTags.earth.id);
  close(camera.up,v(0,1,0)); close(controls.target,originalPivot); close(camera.position,originalEye);
  assert.equal(controls.minDistance,1.04);
});

test('gravity uses the instantaneous WGS84 height in a rotated frame',()=>{
  const {nav}=setup(), a=6378.137, f=1/298.257223563, e2=f*(2-f);
  const earth={quaternion:new Quaternion().setFromAxisAngle(v(1,0,0),.8)};
  const sat={sat:{satrec:{alta:24}}};
  for (const latitude of [0,45,90,-90]) {
    const phi=latitude*Math.PI/180, sin=Math.sin(phi), cos=Math.cos(phi), n=a/Math.sqrt(1-e2*sin*sin);
    for (const height of [499.999,500,500.001]) {
      const radial=v((n+height)*cos/a,(n*(1-e2)+height)*sin/a,0).applyQuaternion(earth.quaternion);
      assert.equal(nav.gravityApplies(sat,radial,earth),height<500);
    }
  }
});

test('distant picking groups Earth satellites while keeping the Moon and outer trajectories distinct',()=>{
  const {camera,nav}=setup();
  const tags={earth:{id:Symbol()},moon:{id:Symbol()}}, near={sat:{satrec:{alta:5.61}}}, deep={sat:{satrec:{alta:35}}};
  assert.ok(nearEarthTarget(near,6.6));
  assert.equal(nearEarthTarget(deep,1.2),false);
  assert.equal(nearEarthTarget({regime:'TRANSLUNAR',track:{center:'earth'}},1.2),false);
  const sampled={regime:'OTHER',track:{center:'earth',segments:[{rv:[6800,0,0,0,0,0,220000,0,0,0,0,0]}]}};
  assert.equal(nearEarthTarget(sampled,1.1),false);
  assert.equal(nearEarthTarget({regime:'NEOCP_GEO',track:{center:'earth'}},1.2),false);
  let hovered='near';
  const map={canvas:{getBoundingClientRect:()=>({left:20,top:10,width:200,height:200})},
    catalog:{byId:new Map([['near',near],['deep',deep]])},
    bodies:{earth:{position:v()},moon:{position:v(60,0,0)},moonRadius:.27},
    markers:{pick:()=>hovered,index:new Map([['near',0],['deep',1]]),positions:[1.2,0,0,1.1,0,.1]}};
  assert.equal(nav.pick(map,120,110,tags),'near');
  camera.position.set(0,0,20); camera.lookAt(0,0,0); camera.updateMatrixWorld();
  assert.equal(nav.pick(map,120,110,tags),tags.earth.id);
  assert.equal(nav.pick(map,140,110,tags),'near','a satellite outside Earth’s limb stays selectable at distance');
  hovered='deep'; assert.equal(nav.pick(map,120,110,tags),'deep');
  hovered=null; assert.equal(nav.pick(map,120,110,tags),tags.earth.id);
  assert.equal(nav.pick(map,20,10,tags),null);
  map.bodies.moon.position.set(0,0,10);
  assert.equal(nav.pick(map,120,110,tags),tags.moon.id);
  const markers={rects:[{id:bodyTags.earth.id,left:14,right:42,top:10,bottom:24}],
    pickCount:1,pickOrder:[0],screen:[24,15],rows:[{id:'near'}]};
  assert.equal(MapMarkers.prototype.pick.call(markers,24,15),'near');
  assert.equal(MapMarkers.prototype.pick.call(markers,37,16),null);
});
