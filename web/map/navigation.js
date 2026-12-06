import {OrbitControls} from 'three/addons/controls/OrbitControls.js';
import {Matrix3, Quaternion, Raycaster, Sphere, Vector2, Vector3} from 'three';

import {RE_KM} from '../states.js';
import {geodeticHeightKm} from './ground-observer.js';

const worldUp=new Vector3(0,1,0);
const nearEarthRadius=8; // Geocentric scene units. Includes LEO, navigation and geosynchronous orbits.
const planetPickRadius=12;
const gravityCeilingKm=500;
const duration=780;
const nearEarthTracks=new WeakMap();

export function nearEarthTarget(target,radius) {
  if (!target) return false;
  if (target.sat) {
    const apogee=1+target.sat.satrec.alta;
    return apogee>=1 && apogee<=nearEarthRadius;
  }
  const track=target.track;
  if (track?.center!=='earth' || !(radius>0 && radius<=nearEarthRadius)) return false;
  if (['LEO','MEO','GEO'].includes(target.regime)) return true;
  if (target.regime!=='OTHER') return false;
  // A deep-space trajectory can pass close to Earth. Inspect the whole available arc once.
  if (!nearEarthTracks.has(track)) {
    const bound=(nearEarthRadius*RE_KM)**2;
    const confined=track.segments?.length>0 && track.segments.every(({rv})=>{
      for (let i=0;i<rv.length;i+=6) {
        if (rv[i]**2+rv[i+1]**2+rv[i+2]**2>bound) return false;
      }
      return true;
    });
    nearEarthTracks.set(track,confined);
  }
  return nearEarthTracks.get(track);
}

// A pinch often moves one finger a little earlier than the other. The standard
// combined dolly/pan interprets that motion as a distance-scaled pivot translation.
export class MapOrbitControls extends OrbitControls {
  _handleTouchStartDollyPan(event) {
    super._handleTouchStartDollyPan(event);
    this.pinchDistance=this._dollyStart.y;
    this.pinchCenter=this._panStart.clone();
    this.pinchMode=null;
  }
  _handleTouchMoveDollyPan(event) {
    const other=this._getSecondPointerPosition(event);
    if (!this.pinchMode) {
      const spread=Math.abs(Math.hypot(event.pageX-other.x,event.pageY-other.y)-this.pinchDistance)/2;
      const travel=Math.hypot((event.pageX+other.x)/2-this.pinchCenter.x,(event.pageY+other.y)/2-this.pinchCenter.y);
      if (Math.max(spread,travel)<5) return;
      this.pinchMode=spread>=.85*travel ? 'zoom' : 'pan';
    }
    if (this.pinchMode==='zoom' && this.enableZoom) this._handleTouchMoveDolly(event);
    else if (this.pinchMode==='pan' && this.enablePan) this._handleTouchMovePan(event);
  }
}

export class OrbitNavigation {
  constructor(camera,controls) {
    this.camera=camera; this.controls=controls;
    this.ray=new Raycaster(); this.ndc=new Vector2();
    this.earthSphere=new Sphere(new Vector3(),1);
    this.moonSphere=new Sphere();
    this.a=new Vector3(); this.b=new Vector3(); this.up=new Vector3();
    this.rotation=new Quaternion(); this.stepRotation=new Quaternion();
    this.reduced=globalThis.matchMedia?.('(prefers-reduced-motion: reduce)');
    controls.zoomToCursor=false;
    controls.addEventListener('start',()=>{
      this.stopInertia();
      if (this.flight) {
        this.flight=null;
        this.onInterrupt?.();
      }
    });
  }
  stopInertia() {
    // OrbitControls r170 retains pan and angular deltas between gestures.
    this.controls._panOffset.set(0,0,0);
    this.controls._sphericalDelta.set(0,0,0);
  }
  applyUp(up) {
    this.camera.up.copy(up);
    // r170 only initializes this orbit basis at construction, even if camera.up changes later.
    this.controls._quat.setFromUnitVectors(up,worldUp);
    this.controls._quatInverse.copy(this.controls._quat).invert();
  }
  orbitSite(earth,localPoint) {
    if (this.site?.point.distanceToSquared(localPoint)<1e-16) return;
    const {camera,controls}=this;
    const point=localPoint.clone().applyQuaternion(earth.quaternion).add(earth.position);
    const up=localPoint.clone().normalize().applyQuaternion(earth.quaternion);
    const offset=camera.position.clone().sub(point);
    const distance=Math.max(.012,Math.min(3.6,offset.length()));
    const angle=Math.max(.14,Math.min(1.33,offset.angleTo(up)));
    const horizontal=offset.projectOnPlane(up);
    // An observer at either pole or directly below the eye still has a
    // well-defined horizontal orbit. Use the current screen basis there.
    if (horizontal.lengthSq()<1e-12) horizontal.set(0,1,0).applyQuaternion(camera.quaternion).projectOnPlane(up);
    if (horizontal.lengthSq()<1e-12) horizontal.set(1,0,0).applyQuaternion(camera.quaternion).projectOnPlane(up);
    this.site ??= {enablePan:controls.enablePan,minPolarAngle:controls.minPolarAngle,
      maxPolarAngle:controls.maxPolarAngle,minDistance:controls.minDistance};
    this.site.point=localPoint.clone();
    this.site.rotation=earth.quaternion.clone();
    this.freeUp=this.flight=null;
    this.stopInertia();
    controls.enablePan=false;
    controls.minDistance=.00015;
    controls.minPolarAngle=.025;
    controls.maxPolarAngle=Math.PI/2-.04;
    controls.target.copy(point);
    camera.position.copy(point).addScaledVector(up,distance*Math.cos(angle))
      .addScaledVector(horizontal.normalize(),distance*Math.sin(angle));
    this.applyUp(up);
    controls.update();
  }
  updateSite(earth) {
    const site=this.site, {camera,controls}=this;
    const point=this.a.copy(site.point).applyQuaternion(earth.quaternion).add(earth.position);
    if (site.rotation.equals(earth.quaternion) && controls.target.equals(point)) return;
    const delta=this.rotation.copy(site.rotation).invert().premultiply(earth.quaternion);
    camera.position.sub(controls.target).applyQuaternion(delta).add(point);
    controls.target.copy(point);
    this.applyUp(this.up.copy(site.point).normalize().applyQuaternion(earth.quaternion));
    site.rotation.copy(earth.quaternion);
  }
  leaveSite(earth,overview=false) {
    if (!this.site) return;
    const {enablePan,minDistance,minPolarAngle,maxPolarAngle}=this.site;
    this.site=null;
    this.stopInertia();
    Object.assign(this.controls,{enablePan,minDistance,minPolarAngle,maxPolarAngle});
    this.applyUp(worldUp);
    this.controls.target.copy(earth.position);
    if (overview) {
      this.camera.position.sub(earth.position).setLength(4.6).add(earth.position);
      this.controls.minDistance=1.04;
      this.controls.update();
    }
  }
  gravityApplies(target,radial,earth) {
    if (radial.lengthSq()>=(1+gravityCeilingKm/RE_KM)**2) return false;
    if (!target.sat && (target.track?.center!=='earth' || ['NEOCP_GEO','EARTH_NEAR_HELIO'].includes(target.regime))) return false;
    const fixed=this.a.copy(radial).applyQuaternion(this.rotation.copy(earth.quaternion).invert()).multiplyScalar(RE_KM);
    const height=geodeticHeightKm(Math.hypot(fixed.x,fixed.z),fixed.y);
    return height>=0 && height<gravityCeilingKm-1e-9;
  }
  tickUp(radial,stamp) {
    const elapsed=this.stamp==null ? 16 : Math.max(0,stamp-this.stamp);
    this.stamp=stamp;
    if (radial && !this.freeUp) this.freeUp=this.camera.up.clone();
    const desired=radial || this.freeUp;
    if (!desired) return;
    if (!radial && this.camera.up.distanceToSquared(desired)<1e-20) {
      this.freeUp=null;
      return;
    }
    if (this.camera.up.distanceToSquared(desired)<1e-20) return;
    const angle=this.camera.up.angleTo(desired);
    const t=this.reduced?.matches || angle<1e-5 ? 1 : Math.min(1,Math.min(elapsed,50)*.005/angle);
    this.rotation.setFromUnitVectors(this.camera.up,desired);
    this.stepRotation.identity().slerp(this.rotation,t);
    this.applyUp(this.up.copy(this.camera.up).applyQuaternion(this.stepRotation).normalize());
  }
  // Fixed angular response at orbital distances; slower rotation close to a globe surface.
  sensitivity(earth,moon,moonRadius) {
    const height=Math.min(this.camera.position.distanceTo(earth)-1,
      this.camera.position.distanceTo(moon)/moonRadius-1);
    this.controls.rotateSpeed=.13+.27*Math.max(0,Math.min(1,height));
  }
  distantFromEarth(earth) {
    return this.camera.position.distanceToSquared(earth.position)>=planetPickRadius**2;
  }
  pick(map,x,y,bodyTags) {
    const rect=map.canvas.getBoundingClientRect();
    const localX=x-rect.left, localY=y-rect.top;
    const id=map.markers?.pick(localX,localY) ?? null;
    if (!map.bodies || id===bodyTags.moon.id) return id;
    this.ndc.set(2*localX/rect.width-1,1-2*localY/rect.height);
    this.ray.setFromCamera(this.ndc,this.camera);
    this.earthSphere.center.copy(map.bodies.earth.position);
    this.moonSphere.set(map.bodies.moon.position,map.bodies.moonRadius);
    const earth=this.ray.ray.intersectSphere(this.earthSphere,this.a);
    const moon=this.ray.ray.intersectSphere(this.moonSphere,this.b);
    const moonInFront=moon && (!earth || moon.distanceToSquared(this.camera.position)<earth.distanceToSquared(this.camera.position));
    if (id!=null) {
      if (earth && !moonInFront && this.distantFromEarth(map.bodies.earth)) {
        const i=map.markers.index.get(id);
        const radius=this.a.fromArray(map.markers.positions,3*i).distanceTo(map.bodies.earth.position);
        if (nearEarthTarget(map.catalog.byId.get(id),radius)) return bodyTags.earth.id;
      }
      return id;
    }
    if (moonInFront) return bodyTags.moon.id;
    return earth ? bodyTags.earth.id : null;
  }
  begin(point,pivotOffset,eyeOffset,minDistance,stamp) {
    this.stopInertia();
    this.controls.minDistance=Math.min(minDistance,this.controls.getDistance());
    this.flight={start:stamp,initialEye:this.camera.position.clone(),initialOffset:this.camera.position.clone().sub(this.controls.target),
      pivotOffset:pivotOffset.clone(),eyeOffset:eyeOffset.clone(),minDistance};
    this.advance(point,stamp);
  }
  advance(point,stamp) {
    const f=this.flight;
    if (!f) return;
    const t=this.reduced?.matches ? 1 : Math.max(0,Math.min(1,(stamp-f.start)/duration));
    const ease=t*t*(3-2*t);
    const endTarget=this.a.copy(point).add(f.pivotOffset);
    const endEye=this.b.copy(endTarget).add(f.eyeOffset);
    if (t===1) {
      this.camera.position.copy(endEye); this.controls.target.copy(endTarget); this.controls.minDistance=f.minDistance; this.flight=null;
      return;
    }
    // Swing around Earth instead of cutting a chord through it when flying to its far side.
    this.arc(f.initialEye,endEye,ease,this.camera.position);
    this.arc(f.initialOffset,f.eyeOffset,ease,this.controls.target);
    this.controls.target.negate().add(this.camera.position);
  }
  arc(from,to,t,out) {
    const r0=from.length(),r1=to.length();
    if (r0<=0 || r1<=0) return out.lerpVectors(from,to,t);
    this.rotation.setFromUnitVectors(this.a.copy(from).divideScalar(r0),this.b.copy(to).divideScalar(r1));
    this.stepRotation.identity().slerp(this.rotation,t);
    return out.copy(this.a).applyQuaternion(this.stepRotation).multiplyScalar(r0*Math.pow(r1/r0,t));
  }
  rotateFrame(oldBasis,newBasis,anchor,returnPose) {
    const rotation=new Matrix3().set(...newBasis).multiply(new Matrix3().set(...oldBasis).transpose());
    for (const v of [this.camera.position,this.controls.target,this.freeUp,anchor,returnPose?.pivotOffset,returnPose?.eyeOffset,
      this.flight?.initialEye,this.flight?.initialOffset,this.flight?.pivotOffset,this.flight?.eyeOffset]) v?.applyMatrix3(rotation);
    this.stopInertia();
    this.applyUp(this.up.copy(this.camera.up).applyMatrix3(rotation).normalize());
    this.controls.update();
  }
}
