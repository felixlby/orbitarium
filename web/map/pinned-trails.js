import * as THREE from 'three';
import { orbitCoverage } from '../orbits/catalog.js';
import { defaultOrbitSettings, trailSpan } from './orbit-settings.js';

// Build large selections in batches. The display thread yields between sample
// blocks; all positions still come from the same propagator as individual trails.
const batchSize = 32;
export class PinnedTrails {
  constructor(scene) {
    this.scene=scene;
    this.targets=[];
    this.meshes=[];
    this.color=new THREE.Color();
    this.clock={value:0};
    this.settings=defaultOrbitSettings;
    this.dashMode={value:0};
    this.focalPixels={value:1};
    this.orbitLight={value:null};
    this.lightWidth={value:1};
    this.material=new THREE.LineBasicMaterial({vertexColors:true,transparent:true,opacity:0.62,depthWrite:false});
    this.material.onBeforeCompile = shader=>{
      shader.uniforms.playhead=this.clock;
      shader.uniforms.dashMode=this.dashMode;
      shader.uniforms.focalPixels=this.focalPixels;
      shader.uniforms.orbitLight=this.orbitLight;
      shader.uniforms.lightWidth=this.lightWidth;
      shader.vertexShader='uniform sampler2D orbitLight; uniform float lightWidth,focalPixels; attribute vec2 visibleTimes; attribute float sampleTime, pathDistance, orbitIndex; varying vec2 vBounds; varying float vSample, vDistance, vPixel, vLight;\n'+
        shader.vertexShader.replace('#include <project_vertex>','#include <project_vertex>\nvBounds=visibleTimes; vSample=sampleTime; vDistance=pathDistance; vPixel=gl_Position.w/focalPixels;\n'+
          'vLight=texture2D(orbitLight,(vec2(mod(orbitIndex,lightWidth),floor(orbitIndex/lightWidth))+0.5)/lightWidth).r;');
      shader.fragmentShader='uniform float dashMode, playhead; varying vec2 vBounds; varying float vSample, vDistance, vPixel, vLight;\n'+
        shader.fragmentShader.replace('#include <clipping_planes_fragment>',
          '#include <clipping_planes_fragment>\nfloat pixel=max(vPixel,1e-9);\n'+
          'diffuseColor.a*=vLight;\nif(playhead<vBounds.x || playhead>vBounds.y || ((dashMode>1.5 || (dashMode<0.5 && vSample>playhead)) && mod(vDistance,10.0*pixel)>6.0*pixel)) discard;');
    };
  }
  configure(settings) {
    this.settings=settings;
    this.dashMode.value=['forecast','solid','dashed'].indexOf(settings.trailStyle);
    this.reset();
  }
  set(targets) {
    this.targets=targets; this.reset();
    this.orbitLight.value?.dispose();
    this.orbitLight.value=null;
    if (!targets.length) return;
    const side=Math.ceil(Math.sqrt(targets.length));
    this.lightWidth.value=side;
    this.lightBytes=new Uint8Array(side*side).fill(255);
    this.orbitLight.value=new THREE.DataTexture(this.lightBytes,side,side,THREE.RedFormat);
    this.orbitLight.value.needsUpdate=true;
    this.lightDirty=true;
  }
  reset() {
    for (const mesh of this.meshes) if (mesh) { this.scene.remove(mesh); mesh.geometry.dispose(); }
    this.meshes=[]; this.job=null; this.batch=0; this.epoch=null;
  }
  *build(catalog,time,index) {
    const points=[], colors=[], bounds=[], samples=[], distances=[], orbitIndices=[];
    const maxTurns=Math.max(1,Math.floor(20000/this.targets.length));
    for (let orbit=index*batchSize;orbit<Math.min((index+1)*batchSize,this.targets.length);orbit++) {
      const target=this.targets[orbit];
      if (target.hidden) continue;
      const coverage=orbitCoverage(target,time);
      if (coverage.kind==='none' || !catalog.stateAt(target,time,catalog.state)) continue;
      const span=trailSpan(target,this.settings,time);
      const runs=yield* catalog.trailSteps(target,time,0,{batch:true,span,maxTurns});
      const arc=coverage.segment;
      const r=this.color.set(target.color);
      for (const run of runs) {
        let distance=0;
        for (let i=1;i<run.times.length;i++) {
          const j=3*i, p=run.points;
          const nextDistance=distance+Math.hypot(p[j]-p[j-3],p[j+1]-p[j-2],p[j+2]-p[j-1]);
          distances.push(distance,nextDistance);
          distance=nextDistance;
          for (const v of [i-1,i]) {
            const t=(run.times[v]-this.epoch)/1000;
            points.push(run.points[3*v],run.points[3*v+1],run.points[3*v+2]);
            colors.push(r.r,r.g,r.b);
            orbitIndices.push(orbit);
            samples.push(t);
            bounds.push(Math.max(t-span.future,arc ? (arc.t0_ms-this.epoch)/1000 : -1e15),
              Math.min(t+span.past,arc ? (arc.t1_ms-this.epoch)/1000 : 1e15));
          }
        }
      }
      yield;
    }
    if (!points.length) return null;
    const geometry=new THREE.BufferGeometry();
    geometry.setAttribute('position',new THREE.Float32BufferAttribute(points,3));
    geometry.setAttribute('color',new THREE.Float32BufferAttribute(colors,3));
    geometry.setAttribute('sampleTime',new THREE.Float32BufferAttribute(samples,1));
    geometry.setAttribute('pathDistance',new THREE.Float32BufferAttribute(distances,1));
    geometry.setAttribute('orbitIndex',new THREE.Float32BufferAttribute(orbitIndices,1));
    geometry.setAttribute('visibleTimes',new THREE.Float32BufferAttribute(bounds,2));
    return new THREE.LineSegments(geometry,this.material);
  }
  update(catalog,time,focalPixels,strength,projectionChanged) {
    if (!this.targets.length) return false;
    if (strength && (this.lightDirty || projectionChanged)) {
      let changed=false;
      for (let i=0;i<this.targets.length;i++) {
        const light=Math.round(255*strength(this.targets[i]));
        if (this.lightBytes[i]!==light) { this.lightBytes[i]=light; changed=true; }
      }
      if (changed) this.orbitLight.value.needsUpdate=true;
      this.lightDirty=false;
    }
    this.focalPixels.value=focalPixels;
    if (this.epoch===null) { this.epoch=time; this.cycleTime=time; }
    this.clock.value=(time-this.epoch)/1000;
    const count=Math.ceil(this.targets.length/batchSize);
    if (this.batch>=count) {
      if (Math.abs(time-this.cycleTime)<30000) return false;
      this.batch=0; this.cycleTime=time;
    }
    const deadline=performance.now()+2;
    while (this.batch<count && performance.now()<deadline) {
      this.job ??= this.build(catalog,time,this.batch);
      const {done,value}=this.job.next();
      if (!done) continue;
      const old=this.meshes[this.batch];
      if (old) { this.scene.remove(old); old.geometry.dispose(); }
      if (value) this.scene.add(value);
      this.meshes[this.batch++]=value; this.job=null;
    }
    return this.batch<count;
  }
}
