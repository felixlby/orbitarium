import * as THREE from 'three';
import { surfaceOverlayBlending } from '../atmosphere/pass.js';
import { stationSolution } from '../orbits/station-modules.js';
import { trailSpan } from './orbit-settings.js';
import { footprintRing, GroundCoverageMask, subpoint } from './ground-projection.js';

const style={transparent:true,depthWrite:false,...surfaceOverlayBlending};
const earthRate=7.292115e-5;

export function groundSample(catalog,target) {
  const state=new Float64Array(6), q=new THREE.Quaternion(), q0=q.clone(), q1=q.clone();
  const point=new THREE.Vector3();
  return (time,segment=null)=>{
    const valid=segment ? catalog.world.stateOnSegment(target,segment,time,state) : catalog.stateAt(target,time,state);
    if (!valid) return null;
    catalog.world.earthQuaternion(time,q,q0,q1).invert();
    point.set(state[0],state[2],-state[1]).applyQuaternion(q);
    // At most ~0.7 degrees of ground motion per sample, including Earth rotation.
    const speed=Math.hypot(state[3],state[4],state[5]);
    const rate=earthRate+(Number.isFinite(speed) ? speed/Math.max(1,point.length()) : .0012);
    return {point,step:Math.min(180000,12/rate)};
  };
}

export function* groundWindow(catalog,target,time,settings,layers) {
  const {world}=catalog, span=trailSpan(target,settings,time);
  const start=Math.max(world.t0,time-1000*span.past), end=Math.min(world.t1,time+1000*span.future);
  const sample=groundSample(catalog,target);
  const segments=target.track?.segments ?? (target.sat ? [null] : []);
  const coverage=layers.coverage ? new GroundCoverageMask() : null, lines=[];
  const surface=new Float64Array(3), last=new Float64Array(3);
  let samples=0;
  for (const segment of segments) {
    const from=Math.max(start,segment ? segment.t0_ms+(segment.openStart ? 1 : 0) : target.sat.earliestMs ?? start);
    const to=Math.min(end,segment ? segment.t1_ms-(segment.openEnd?1:0) : end);
    let connected=false, previousSolution;
    for (let t=from;t<=to;) {
      const state=sample(t,segment);
      if (state && subpoint(state.point.x,state.point.y,state.point.z,surface)) {
        const {x,y,z}=state.point;
        coverage?.add(x,y,z);
        if (layers.track) {
          const solution=target.stationMember && stationSolution(target.stationMember,t);
          if (connected && solution===previousSolution) lines.push(...last,...surface);
          last.set(surface); previousSolution=solution; connected=true;
        }
        samples++;
      } else connected=false;
      if (t===to) break;
      t=Math.min(to,t+(state?.step || 30000));
      yield;
    }
  }
  return {lines,coverage,samples};
}

function positions(values) {
  return new THREE.BufferGeometry().setAttribute('position',new THREE.Float32BufferAttribute(values,3));
}

export class GroundLayers {
  constructor() {
    this.settings={footprint:false,track:false,coverage:false};
    this.group=new THREE.Group();
    const ringPositions=new Float32Array(360*3);
    this.ring=new THREE.LineLoop(positions(ringPositions),new THREE.LineBasicMaterial({...style,color:0xffce60}));
    this.point=new THREE.Points(positions([0,0,0]),new THREE.PointsMaterial({...style,color:0xffdc86,size:7,sizeAttenuation:false}));
    this.point.material.onBeforeCompile=shader=>{
      shader.fragmentShader=shader.fragmentShader.replace('#include <clipping_planes_fragment>',
        '#include <clipping_planes_fragment>\nif (distance(gl_PointCoord,vec2(0.5)) > 0.5) discard;');
    };
    this.ring.frustumCulled=this.point.frustumCulled=false;
    this.ring.renderOrder=3; this.point.renderOrder=4;
    this.track=new THREE.LineSegments(positions([]),new THREE.LineBasicMaterial({...style,color:0x46e7ff}));
    this.track.renderOrder=2;
    this.group.add(this.ring,this.point,this.track);
    this.group.visible=false;
  }
  set(settings) {
    for (const key of Object.keys(this.settings)) {
      if (typeof settings[key]!=='boolean' || this.settings[key]===settings[key]) continue;
      this.settings[key]=settings[key];
      if (key!=='footprint') this.resetWindow();
    }
  }
  resetWindow() {
    this.job=null; this.anchor=null;
    this.track.visible=false;
    if (this.area) this.area.visible=false;
  }
  attach(earth) {
    if (this.area) this.area.geometry=earth.geometry;
    else {
      this.area=new THREE.Mesh(earth.geometry,new THREE.MeshBasicMaterial({...style,color:0x49dcaa,opacity:.36}));
      this.area.scale.setScalar(1.00008); this.area.visible=false;
      this.group.add(this.area);
    }
    earth.add(this.group);
  }
  update(catalog,target,time,settings,earth) {
    const {footprint,track,coverage}=this.settings;
    const enabled=Boolean(target && !target.hidden && (footprint || track || coverage));
    let changed=this.group.visible!==enabled;
    this.group.visible=enabled;
    if (!enabled) { this.target=null; this.resetWindow(); return {changed,pending:false}; }
    if (this.group.parent!==earth) { this.attach(earth); changed=true; }
    if (target!==this.target || catalog!==this.catalog) {
      this.catalog=catalog; this.target=target;
      this.sample=groundSample(catalog,target);
      this.resetWindow(); this.epoch=null; changed=true;
    }
    if (time!==this.epoch || footprint!==this.showFootprint) {
      this.epoch=time; this.showFootprint=footprint;
      const position=footprint && this.sample(time)?.point;
      const ring=this.ring.geometry.attributes.position, point=this.point.geometry.attributes.position;
      this.point.visible=this.ring.visible=Boolean(position && subpoint(position.x,position.y,position.z,point.array));
      if (this.point.visible) {
        footprintRing(position.x,position.y,position.z,ring.array);
        ring.needsUpdate=point.needsUpdate=true;
      }
      changed=true;
    }
    if (track || coverage) {
      const span=trailSpan(target,settings,time);
      const cadence=Math.max(1000,Math.min(30000,(span.past+span.future)*5));
      if (!this.job && (this.anchor===null || Math.abs(time-this.anchor)>=cadence)) {
        this.job=groundWindow(catalog,target,time,settings,{track,coverage});
        this.anchor=time;
      }
      const deadline=performance.now()+3;
      while (this.job && performance.now()<deadline) {
        const step=this.job.next();
        if (step.done) {
          this.job=null; changed=true;
          const {lines,coverage:mask,samples}=step.value;
          if (track) {
            this.track.geometry.dispose(); this.track.geometry=positions(lines);
            this.track.visible=lines.length>0;
          }
          if (coverage) {
            const material=this.area.material;
            if (samples) {
              const pixels=mask.pixels();
              if (!material.map) {
                material.map=new THREE.DataTexture(pixels,mask.width,mask.height);
                material.map.magFilter=material.map.minFilter=THREE.LinearFilter;
                material.map.wrapS=THREE.RepeatWrapping; material.needsUpdate=true;
              } else material.map.image.data=pixels;
              material.map.needsUpdate=true;
            }
            this.area.visible=samples>0;
          }
        }
      }
    }
    return {changed,pending:Boolean(this.job)};
  }
}
