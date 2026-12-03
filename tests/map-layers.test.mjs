import test from 'node:test';
import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const root = fileURLToPath(new URL('../',import.meta.url));
const bundle = await build({stdin:{resolveDir:root,contents:`
  export * from './web/map/map-layers.js';
  export {skyDirection,sphericalLinePositions} from './web/sky.js';
  export {Scene,Group,Matrix3,Vector3,PerspectiveCamera} from 'three';
`},alias:{three:resolve(root,'web/vendor/three/three.module.min.js')},bundle:true,write:false,format:'esm'});
const {MapLayers,blockedBySphere,skyDirection,sphericalLinePositions,Scene,Group,Matrix3,Vector3,PerspectiveCamera} =
  await import('data:text/javascript;base64,'+Buffer.from(bundle.outputFiles[0].contents).toString('base64'));

test('geographic longitudes and J2000 right ascensions share the globe’s axis convention',() => {
  assert.ok(skyDirection(0,0).distanceTo(new Vector3(1,0,0)) < 1e-12);
  assert.ok(skyDirection(90,0).distanceTo(new Vector3(0,0,-1)) < 1e-12);
  assert.ok(skyDirection(90,90).distanceTo(new Vector3(0,1,0)) < 1e-12);
  const vertices=sphericalLinePositions([[[179,0],[-179,0]]],1,1.0001);
  for (let i=0;i<vertices.length;i+=6) {
    const a=new Vector3().fromArray(vertices,i), b=new Vector3().fromArray(vertices,i+3);
    assert.ok(a.x<0 && b.x<0);
    assert.ok(a.add(b).multiplyScalar(.5).length()>1,'border chord remains above Earth');
  }
  const ray=new Vector3(0,0,-1);
  assert.equal(blockedBySphere(ray,new Vector3(0,0,-4),1),true);
  assert.equal(blockedBySphere(ray,new Vector3(0,0,-4),1,2),false);
  assert.equal(blockedBySphere(ray,new Vector3(1.1,0,-4),1),false);
});

test('independent map layers align, hide and reattach when a map package changes',() => {
  const matrix=new Matrix3(), sky={scene:new Scene(),fromFrame:matrix,uniforms:{worldFromView:{value:matrix}}};
  const layers=new MapLayers(sky), earth=new Group(), replacement=new Group(), moon=new Group();
  moon.position.set(50,0,0);
  layers.attachEarth(earth);
  assert.equal(earth.children.length,0);
  layers.set({borders:true,placeNames:true,constellations:true});
  assert.ok(layers.borders.geometry.attributes.position.count>3000);
  assert.ok(layers.figures.geometry.attributes.position.count>1000);
  assert.equal(earth.children[0],layers.borders);
  assert.equal(layers.figures.material.uniforms.inertialFromView,sky.uniforms.worldFromView);
  layers.attachEarth(replacement);
  assert.equal(earth.children.length,0);
  assert.equal(replacement.children.length,1);
  const camera = new PerspectiveCamera(40,1,.001,1000);
  camera.position.copy(skyDirection(116.4,39.9)).multiplyScalar(1.3);
  camera.lookAt(0,0,0); camera.updateMatrixWorld(true);
  const labels=new Map();
  const ctx={save(){},restore(){},strokeText(){},fillRect(){},measureText(text){return {width:text.length*6};},
    fillText(text,x,y){labels.set(text,[x,y]);}};
  layers.drawLabels({getContext:()=>ctx},camera,{earth:replacement,moon,moonRadius:.27},800,800);
  assert.ok(labels.has('Beijing'),'correct near-side city appears in local view');
  assert.equal(labels.has('New York'),false);
  layers.set({placeNames:false,constellations:false});
  labels.clear();
  layers.drawLabels({getContext:()=>ctx},camera,{earth:replacement,moon,moonRadius:.27},800,800);
  assert.equal(labels.size,0);
  assert.equal(layers.figures.visible,false);
  assert.equal(layers.borders.visible,true);
});
