import { OrbitNavigation, MapOrbitControls } from './navigation.js';
import { earthSiteAt } from './observer.js';
import * as THREE from 'three';
import { Bodies } from '../scene/bodies.js';
import { refineEarthImagery } from './earth-imagery.js';
import { CelestialBackground } from './celestial-background.js';
import { MapTrail, trailLookaheadMs } from './trail.js';
import { PinnedTrails } from './pinned-trails.js';
import { defaultOrbitSettings, trailSpan } from './orbit-settings.js';
import { MapLayers } from './map-layers.js';
import { GroundLayers } from './ground-layers.js';
import { MapMarkers, bodyTags } from './markers.js';
import { photosphere } from './photosphere.js';
import { AtmospherePass } from '../atmosphere/pass.js';
import { defaultVisibility } from './visibility.js';
import { RE_KM } from '../states.js';
import { skyDirection } from '../sky.js';

const origin = new Float64Array(3);
const halfLunarPeriodSeconds = 27.3217 * 86400 / 2;

function geostationaryRing() {
  const radius=42164/RE_KM;
  const points=Array.from({length:513},(_,i)=>{
    const angle=2*Math.PI*i/512;
    return new THREE.Vector3(radius*Math.cos(angle),0,radius*Math.sin(angle));
  });
  return new THREE.Line(new THREE.BufferGeometry().setFromPoints(points),
    new THREE.LineBasicMaterial({color:0x72b6af,transparent:true,opacity:.72,depthWrite:false}));
}

export class OrbitMap {
  constructor(canvas, overlay, assets, visibility = defaultVisibility) {
    this.canvas = canvas; this.overlay = overlay; this.assets = assets;
    this.visibility = visibility;
    this.direction = 1; this.rate = 1;
    this.renderer = new THREE.WebGLRenderer({ canvas, antialias:true, logarithmicDepthBuffer:true });
    this.renderer.setPixelRatio(Math.min(devicePixelRatio,2)); this.renderer.autoClear = false;
    this.renderer.setClearColor(0x070c12);
    this.atmosphere = new AtmospherePass(this.renderer);
    this.overlays = new THREE.Scene();
    this.camera = new THREE.PerspectiveCamera(40,1,0.0000002,1e6);
    this.controls = new MapOrbitControls(this.camera,canvas);
    this.controls.maxDistance = 1e5;
    this.controls.rotateSpeed = .45;
    this.controls.panSpeed = .7;
    this.controls.zoomSpeed = .75;
    this.controls.enableDamping = true;
    this.controls.dampingFactor = .16;
    this.controls.mouseButtons.MIDDLE = THREE.MOUSE.ROTATE;
    this.controls.mouseButtons.RIGHT = null;
    this.navigation = new OrbitNavigation(this.camera,this.controls);
    this.navigation.onInterrupt=()=>{this.following=null; this.relocate=false;};
    this.navPoint = new THREE.Vector3();
    this.gravityUp = new THREE.Vector3();
    this.followAnchor = new THREE.Vector3();
    this.followDelta = new THREE.Vector3();
    this.sky = new CelestialBackground(assets.sky,this.renderer,assets.stars);
    this.mapLayers = new MapLayers(this.sky);
    this.pinned = new PinnedTrails(this.overlays);
    this.trailSettings = defaultOrbitSettings;
    this.detailedTrails=[];
    this.lines = new Map();
    this.references = new Set();
    this.geo = geostationaryRing();
    this.geo.visible=false; this.overlays.add(this.geo);
    this.controls.addEventListener('change', () => { this.projectAgain = this.redraw = true; });
    new ResizeObserver(() => {
      this.width = canvas.clientWidth; this.height = canvas.clientHeight;
      this.renderer.setSize(this.width,this.height,false);
      this.camera.aspect = this.width / Math.max(this.height,1); this.camera.updateProjectionMatrix(); this.projectAgain = this.redraw = true;
    }).observe(canvas);
    const hit = e => this.navigation.pick(this,e.clientX,e.clientY,bodyTags);
    let down = null, clicked = null, lastClick = null;
    canvas.addEventListener('pointerdown', e => {
      if (e.pointerType==='mouse') {
        e.preventDefault();
        canvas.focus({preventScroll:true});
        // OrbitControls handles Shift+rotate as pan; Ctrl+middle is dolly.
        this.controls.mouseButtons.MIDDLE = e.ctrlKey ? THREE.MOUSE.DOLLY : THREE.MOUSE.ROTATE;
      }
      clicked=null;
      down=e.isPrimary && e.button===0 && !e.shiftKey && !e.ctrlKey && !e.metaKey
        ? {x:e.clientX,y:e.clientY,pointer:e.pointerId,id:hit(e)} : null;
    },{capture:true});
    canvas.addEventListener('auxclick',e=>e.preventDefault());
    canvas.addEventListener('pointercancel',()=>{ down=null; });
    canvas.addEventListener('pointermove', e => {
      if (down && Math.hypot(e.clientX-down.x,e.clientY-down.y)>=5) down=null;
      this.pointer = e.buttons || e.pointerType === 'touch' ? null : [e.clientX,e.clientY];
      this.pointerMoved = true;
    });
    canvas.addEventListener('pointerleave', () => { this.pointer = this.hovered = null; this.redraw = true; });
    canvas.addEventListener('pointerup', e => {
      if (down && e.button===0 && down.pointer===e.pointerId && Math.hypot(e.clientX-down.x,e.clientY-down.y)<5) {
        if (this.pickingSite) {
          down=clicked=lastClick=null;
          const site=earthSiteAt(this,e);
          if (site) this.onEarthSite?.(site);
          return;
        }
        const repeat=lastClick && e.timeStamp-lastClick.stamp<500 && Math.hypot(e.clientX-lastClick.x,e.clientY-lastClick.y)<4;
        const station=this.siteAtPointer(e.clientX,e.clientY);
        if (station || (repeat && lastClick.station)) {
          down=clicked=null;
          lastClick={station:true,x:e.clientX,y:e.clientY,stamp:e.timeStamp};
          if (station) this.onPickSite?.(station);
          return;
        }
        // A rolling gravity frame may shift the label between the two pointer events.
        const released=hit(e);
        const earth=bodyTags.earth.id;
        let id=down.id;
        if (released===earth || down.id===earth) id=released;
        else if (repeat && lastClick.id!==earth) id=lastClick.id;
        lastClick={id,x:e.clientX,y:e.clientY,stamp:e.timeStamp};
        clicked=id;
        if (this.navigation.site && (id==null || id===earth)) {
          clicked=lastClick=down=null;
          this.exitSiteOrbit();
          return;
        }
        if (id===earth) {
          this.navigation.leaveSite(this.bodies.earth,true);
          this.select(null,false);
          this.returnPose=this.following=this.navigation.flight=null;
          this.canvas.setAttribute('aria-label','Orbit map · Earth');
          this.onBodyFocus?.('earth');
        } else if (id===bodyTags.moon.id) this.focus(id);
        else this.select(id);
      }
      down = null;
    });
    canvas.addEventListener('dblclick', () => { if (clicked) this.focus(clicked); });
    canvas.addEventListener('keydown', e => {
      if (e.key === 'Escape') {
        this.pointer=this.hovered=null;
        if (this.navigation.site) {
          this.exitSiteOrbit();
          e.stopPropagation();
        } else this.select(null);
      }
      if (e.key === 'Enter' && this.selected) this.focus(this.selected);
    });
    this.renderer.setAnimationLoop(stamp => {
      if (!this.onFirstFrame) return this.frame(stamp);
      try {
        if (!this.frame(stamp)) return;
      } catch (error) {
        this.renderer.setAnimationLoop(null);
        this.onStartupRenderError(error);
        return;
      }
      this.onFirstFrame();
      this.onFirstFrame=null;
    });
  }
  setPackage(catalog,motion,epoch,{preserveView = false} = {}) {
    const w=catalog.world;
    const reuseBodies=preserveView && this.bodies?.moonRadius===w.moonRadius/RE_KM;
    const markers=new MapMarkers(catalog,this.overlay,this.visibility,this.renderer.getPixelRatio());
    const scene=reuseBodies ? this.scene : new THREE.Scene();
    const bodies=reuseBodies ? this.bodies : new Bodies(w,scene,this.renderer,this.assets,[]);
    const sunDisk=reuseBodies ? this.sunDisk : photosphere();
    if (reuseBodies) bodies.w=w;
    else {
      this.mapLayers.attachEarth(bodies.earth);
      bodies.light.add(sunDisk);
      this.atmosphere.applySurfaceLighting(bodies.earth.material,{atmosphere:true});
      this.atmosphere.applySurfaceLighting(bodies.moon.material,{atmosphere:false});
      bodies.terminator.visible=false;
    }
    this.setPinnedTrails([]);
    this.referenceTargets={
      iss:catalog.targets.find(t=>String(t.norad)==='25544'),
      css:catalog.targets.find(t=>String(t.norad)==='48274'),
      moon:{track:w.moonTrack,color:'#afa6d9',span:{past:halfLunarPeriodSeconds,future:halfLunarPeriodSeconds}}
    };
    w.evaluate(epoch); bodies.update(epoch,origin);
    this.sky.setFrame(w.S);
    if (this.scene) {
      this.motion.dispose();
      this.clearLines(); this.overlays.remove(this.markers.mesh); this.markers.dispose();
      if (!reuseBodies) for (const mesh of [this.bodies.earth,this.bodies.moon,this.bodies.terminator,this.sunDisk]) {
        mesh.geometry.dispose(); mesh.material.map?.dispose(); mesh.material.emissiveMap?.dispose(); mesh.material.dispose();
      }
    }
    this.overlays.add(markers.mesh);
    const resolveId=id=>{
      if (!preserveView || !id) return null;
      if (catalog.byId.has(id) || this.bodyFor(id)) return id;
      const norad=this.catalog?.byId.get(id)?.norad;
      return norad ? catalog.targets.find(target=>String(target.norad)===String(norad))?.id ?? null : null;
    };
    const previousTarget=resolveId(this.selected), previousFollow=resolveId(this.following);
    Object.assign(this,{ catalog,motion,markers,scene,bodies,sunDisk,epoch,started:performance.now(),lastTime:null,markerTime:null,partialRevision:null,
      selected:previousTarget,hovered:null,pointer:null,following:previousFollow,redraw:true });
    if (preserveView) {
      if (this.returnPose && !previousTarget) this.releaseFollow();
      return;
    }
    this.navigation.leaveSite(bodies.earth);
    this.pendingSite=undefined;
    this.navigation.flight=this.returnPose=this.navigation.freeUp=null;
    this.navigation.stopInertia();
    this.navigation.applyUp(new THREE.Vector3(0,1,0));
    this.controls.target.set(0,0,0);
    const sun = w.sun;
    this.camera.position.set(sun[0],sun[2],-sun[1]).normalize().applyAxisAngle(new THREE.Vector3(0,1,0),.68).multiplyScalar(4.6);
    this.controls.minDistance = 1.04; this.controls.update();
    this.canvas.setAttribute('aria-label','Orbit map');
  }
  select(id,release=true) {
    const changed = id !== this.selected;
    this.selected = id; this.redraw = true;
    if (release && changed && this.returnPose) this.releaseFollow();
    this.canvas.setAttribute('aria-label', id ? 'Orbit map · '+this.catalog.byId.get(id).name : 'Orbit map');
    if (changed) { this.projectAgain = true; this.onSelection?.(id); }
  }
  timeAt(stamp = performance.now()) {
    const {t0,t1} = this.catalog.world;
    return Math.max(t0,Math.min(t1,this.epoch + Math.max(0,stamp-this.started)*this.direction*this.rate));
  }
  seek(time) {
    const {t0,t1} = this.catalog.world;
    if (this.navigation.flight && Math.abs(time-this.timeAt())>1000) this.relocate=true;
    this.epoch = Math.max(t0,Math.min(t1,time));
    this.started = performance.now();
    this.pinned.reset();
    this.groundLayers?.resetWindow();
    this.redraw = true;
  }
  setPlayback(direction,rate = this.rate,time = this.lastTime ?? this.timeAt()) {
    this.epoch = time;
    this.started = performance.now();
    this.direction = direction;
    this.rate = rate;
    if (!direction) this.groundLayers?.resetWindow();
    this.redraw = true;
  }
  setFrame(frame) {
    if (this.catalog.world.frame === frame) return;
    const world=this.catalog.world, oldBasis=world.S.slice();
    world.frame=frame;
    world.evaluate(this.lastTime ?? this.timeAt());
    if (!this.navigation.site) this.navigation.rotateFrame(oldBasis,world.S,this.followAnchor,this.returnPose);
    this.lastTime = this.markerTime = null;
    this.markers.valid.fill(0);
    this.clearLines();
    this.pinned.reset();
    this.projectAgain = this.redraw = true;
  }
  setTargetAppearance(targets, recolor = true) {
    if (this.flatMapActive) this.onFlatAppearance?.();
    if (recolor) this.markers.updateColors(targets);
    for (const target of targets) this.clearLine(target);
    if (this.pinned.targets.length && targets.some(target=>target.orbitEnabled)) this.pinned.reset();
    this.projectAgain = this.redraw = true;
  }
  setTrailSettings(settings) {
    const previous=this.trailSettings;
    if (['trailStyle','trailWindow','pastHours','futureHours'].every(key=>previous[key]===settings[key])) return;
    this.trailSettings=settings;
    this.groundLayers?.resetWindow();
    this.projectAgain=true;
    this.clearLines();
    this.pinned.configure(settings);
    const dashed=settings.trailStyle==='dashed';
    if (Boolean(this.geo.material.isLineDashedMaterial)!==dashed) {
      const style={color:this.geo.material.color,transparent:true,opacity:.72,depthWrite:false};
      this.geo.material.dispose();
      this.geo.material=dashed ? new THREE.LineDashedMaterial(style) : new THREE.LineBasicMaterial(style);
      if (dashed) this.geo.computeLineDistances();
    }
    this.redraw=true;
  }
  setReferences(keys) {
    this.references=new Set(keys);
    this.geo.visible=this.references.has('geo');
    this.markers.referenceIds=keys.map(key=>this.referenceTargets[key]?.id).filter(id=>id!=null);
    this.projectAgain=this.redraw=true;
  }
  setPinnedTrails(targets) {
    this.detailedTrails=targets.length<=12 ? targets : [];
    this.pinned.set(targets.length<=12 ? [] : targets);
    if (this.markers) this.markers.trailIds=targets.map(target=>target.id);
    this.redraw=true;
  }
  setMapLayers(settings) {
    this.mapLayers.set(settings);
    this.projectAgain=this.redraw=true;
  }
  setGroundLayers(settings) {
    this.groundLayers ??= new GroundLayers();
    this.groundLayers.set(settings);
    this.projectAgain=this.redraw=true;
  }
  setSkyAppearance(settings) {
    this.sky.setAppearance(settings);
    this.projectAgain=true;
    this.redraw=true;
  }
  setVisibility(settings) {
    this.visibility = settings;
    if (this.markers) this.markers.visibility = settings;
    this.projectAgain = this.redraw = true;
  }
  bodyFor(id) {
    if (id===bodyTags.earth.id) return this.bodies.earth;
    if (id===bodyTags.moon.id) return this.bodies.moon;
    return null;
  }
  fly(id,point,pivotOffset,eyeOffset,minDistance) {
    this.following=id; this.relocate=false;
    this.followAnchor.copy(point);
    this.navigation.begin(point,pivotOffset,eyeOffset,minDistance,performance.now());
    this.projectAgain=this.redraw=true;
  }
  orbitSite(site) {
    if (!this.bodies) return;
    if (this.flatMapActive) {
      if (this.navigation.site) this.pendingSite=site;
      return;
    }
    if (site) {
      const row=this.mapLayers.sites.find(s=>s.lat===site.lat && s.lon===site.lon);
      this.following=this.returnPose=null;
      this.relocate=false;
      this.navigation.orbitSite(this.bodies.earth,row?.model.position ?? skyDirection(site.lon,site.lat));
    } else this.navigation.leaveSite(this.bodies.earth,true);
    this.projectAgain=this.redraw=true;
  }
  exitSiteOrbit() {
    this.pendingSite=undefined;
    this.navigation.leaveSite(this.bodies.earth,true);
    this.projectAgain=this.redraw=true;
  }
  releaseFollow() {
    const pose=this.returnPose;
    if (!pose) return;
    this.returnPose=null;
    const point=this.bodyFor(pose.body).position;
    this.fly(pose.body,point,pose.pivotOffset,pose.eyeOffset,pose.minDistance);
    this.onBodyFocus?.(pose.body===bodyTags.moon.id?'moon':'earth');
  }
  focus(id) {
    if (this.flatMapActive && this.catalog.byId.has(id)) {
      this.select(id);this.onFlatFocus?.(id);return;
    }
    const body=this.bodyFor(id);
    if (!body && (!this.markers.valid[this.markers.index.get(id)] || this.catalog.byId.get(id)?.hidden)) return;
    this.navigation.leaveSite(this.bodies.earth);
    const eyeOffset=this.camera.position.clone().sub(this.controls.target);
    if (body) {
      const lunar=id===bodyTags.moon.id, radius=lunar ? this.bodies.moonRadius : 1;
      this.select(null,false); this.returnPose=null; this.pointer=this.hovered=null;
      this.fly(id,body.position,new THREE.Vector3(),eyeOffset.setLength(4.6*radius),1.04*radius);
      this.canvas.setAttribute('aria-label','Orbit map · '+(lunar ? 'Moon' : 'Earth'));
      this.onBodyFocus?.(lunar ? 'moon' : 'earth');
      return;
    }
    const i=this.markers.index.get(id), target=this.catalog.byId.get(id);
    if (!this.returnPose) {
      const bodyId=this.bodyFor(this.following) ? this.following : bodyTags.earth.id;
      this.returnPose={body:bodyId,pivotOffset:this.controls.target.clone().sub(this.bodyFor(bodyId).position),
        eyeOffset:eyeOffset.clone(),minDistance:this.controls.minDistance};
    }
    this.select(id,false);
    const point=new THREE.Vector3().fromArray(this.markers.positions,3*i);
    eyeOffset.copy(this.camera.position).sub(point).normalize();
    const radial=point.clone().sub(this.bodies.earth.position);
    // Also keep a follow destination above the rendered surface when approaching from its far side.
    const insideEarth=this.navPoint.copy(radial).addScaledVector(eyeOffset,.7).lengthSq()<1;
    if (insideEarth || this.navigation.gravityApplies(target,radial,this.bodies.earth)) {
      radial.normalize();
      const vertical=eyeOffset.dot(radial);
      if (vertical<.2 || vertical>.97) {
        // Approach a far-side satellite above its local horizon and avoid the nadir roll singularity.
        eyeOffset.addScaledVector(radial,-vertical);
        if (eyeOffset.lengthSq()<1e-10) eyeOffset.setFromMatrixColumn(this.camera.matrixWorld,0).projectOnPlane(radial);
        eyeOffset.normalize().addScaledVector(radial,vertical<.2 ? .3 : 2).normalize();
      }
    }
    this.fly(id,point,new THREE.Vector3(),eyeOffset.setLength(.7),.00002);
  }
  updateNavigation(stamp) {
    if (this.pendingSite!==undefined) {
      const site=this.pendingSite;
      this.pendingSite=undefined;
      this.orbitSite(site);
    }
    if (this.navigation.site) {
      this.navigation.updateSite(this.bodies.earth);
      this.navigation.sensitivity(this.bodies.earth.position,this.bodies.moon.position,this.bodies.moonRadius);
      return;
    }
    const body=this.bodyFor(this.following);
    const i=this.markers.index.get(this.following);
    let point=body?.position;
    if (this.following && !body && this.markers.valid[i] && !this.catalog.byId.get(this.following).hidden) {
      point=this.navPoint.fromArray(this.markers.positions,3*i);
    } else if (this.following && !body && this.catalog.byId.get(this.following)?.hidden) {
      this.releaseFollow();
      point=this.bodyFor(this.following)?.position;
    }
    if (point) {
      if (this.navigation.flight) {
        this.navigation.advance(point,this.relocate ? Infinity : stamp);
        this.followAnchor.copy(point); this.projectAgain=this.redraw=true;
      } else this.translateFollow(point);
      this.relocate=false;
    }
    const selected=this.catalog.byId.get(this.selected), j=this.markers.index.get(this.selected);
    let radial=null;
    if (selected && this.markers.valid[j]) {
      const up=this.gravityUp.fromArray(this.markers.positions,3*j).sub(this.bodies.earth.position);
      if (this.navigation.gravityApplies(selected,up,this.bodies.earth)) radial=up.normalize();
    }
    if (point || !this.following) this.navigation.tickUp(radial,stamp);
    this.navigation.sensitivity(this.bodies.earth.position,this.bodies.moon.position,this.bodies.moonRadius);
  }
  translateFollow(point) {
    this.followDelta.subVectors(point,this.followAnchor);
    this.camera.position.add(this.followDelta);
    this.controls.target.add(this.followDelta);
    this.followAnchor.copy(point);
  }
  clearLine(id) {
    for (const line of this.lines.get(id)?.runs || []) {
      this.overlays.remove(line); line.geometry.dispose(); line.material.dispose();
    }
    this.lines.delete(id);
  }
  clearLines() { for (const id of this.lines.keys()) this.clearLine(id); }
  syncTrails(time,projectionChanged) {
    const deadline = performance.now()+3;
    let pending = false;
    const active = new Set();
    for (const target of this.detailedTrails) {
      if (!target.hidden && this.markers.valid[this.markers.index.get(target.id)]) active.add(target);
    }
    for (const id of [this.hovered,this.selected]) {
      const target = this.catalog.byId.get(id);
      if (target && !target.hidden && this.markers.valid[this.markers.index.get(id)]) active.add(target);
    }
    for (const key of this.references) {
      const target=this.referenceTargets[key];
      if (target && !target.hidden && (key==='moon' || this.markers.valid[this.markers.index.get(target.id)])) active.add(target);
    }
    if (this.geo.visible) {
      this.geo.quaternion.copy(this.bodies.earth.quaternion);
      if (this.geo.material.isLineDashedMaterial) {
        const pixel=2*this.camera.position.distanceTo(this.bodies.earth.position)/(this.height*this.camera.projectionMatrix.elements[5]);
        this.geo.material.dashSize=6*pixel; this.geo.material.gapSize=4*pixel;
      }
    }
    for (const target of this.lines.keys()) if (!active.has(target)) this.clearLine(target);
    const head = new THREE.Vector3();
    const strength=target=>this.markers.orbitStrength(target,this.bodies,this.camera.position);
    for (const target of active) {
      if (target===this.referenceTargets.moon) head.copy(this.bodies.moon.position);
      else head.fromArray(this.markers.positions,3*this.markers.index.get(target.id));
      let entry=this.lines.get(target);
      if (!entry || time<entry.from || time>=entry.until) {
        this.clearLine(target);
        const from = this.direction<0 ? Math.max(this.catalog.world.t0,time-trailLookaheadMs) : time;
        const span=trailSpan(target,this.trailSettings,from);
        entry={runs:[],from,span,until:from+trailLookaheadMs*2,job:this.catalog.trailSteps(target,from,trailLookaheadMs*2,{span})};
        this.lines.set(target,entry);
      }
      if (entry.job) {
        while (performance.now()<deadline) {
          const step=entry.job.next();
          if (!step.done) continue;
          entry.runs=step.value.map(run=>new MapTrail(run,target.color,head,this.trailSettings.trailStyle));
          for (const line of entry.runs) this.overlays.add(line);
          entry.job=null;
          break;
        }
        if (entry.job) pending=true;
      }
      const pixel=2*this.camera.position.distanceTo(head)/(this.height*this.camera.projectionMatrix.elements[5]);
      const light=target===this.referenceTargets.moon ? 1 : strength(target);
      for (const line of entry.runs) {
        line.material.opacity=.94*light;
        line.update(time,entry.span,head,pixel);
      }
    }
    return this.pinned.update(this.catalog,time,this.height*this.camera.projectionMatrix.elements[5]/2,strength,projectionChanged) || pending;
  }
  frame(stamp) {
    if (!this.catalog || !this.width || !this.height) return;
    if (this.groundSkyFrame && !this.onFirstFrame) {
      const time=this.timeAt(stamp);
      if (time!==this.lastTime) {
        this.lastTime=time;
        this.onTime?.(time,false);
      }
      this.groundSkyFrame?.(stamp,time);
      return;
    }
    // The flat map has its own gesture paints. Sample motion on a wall clock,
    // independent of the one-second inspector clock and playback speed.
    const flat=this.flatMapActive && !this.onFirstFrame;
    if (flat && !this.redraw && stamp<this.nextFlatSample) return;
    if (flat) {
      const interval=1000/30,late=stamp-(this.nextFlatSample ?? stamp);
      this.nextFlatSample=stamp+interval-(late>0?late%interval:0);
    }
    const world = this.catalog.world;
    const time = this.timeAt(stamp), moved = time !== this.lastTime;
    const hadMarkers = this.markerTime != null;
    const wasPartial=this.partialRevision!=null;
    let newMarkers=false;
    if (time!==this.markerTime || wasPartial) {
      if (this.markers.update(time,this.motion,this.direction,this.rate)) {
        this.partialRevision=null;
        newMarkers=true;
      } else {
        const snapshot=this.motion.partialSnapshot(time),revision=snapshot?.revision ?? 0;
        if (time!==this.markerTime || revision!==this.partialRevision || this.redraw) {
          this.markers.preview(time,this.motion,snapshot,this.selected,this.following);
          this.partialRevision=revision;
          newMarkers=true;
        }
      }
      if (newMarkers) this.markerTime=time;
    }
    if (!flat && this.pointerMoved) {
      this.pointerMoved=false;
      const hovered=this.pointer ? this.navigation.pick(this,...this.pointer,bodyTags) : null;
      if (hovered!==this.hovered) { this.hovered=hovered; this.redraw=true; }
    }
    if (moved) {
      world.evaluate(time);
      this.sky.setFrame(world.S);
      this.bodies.update(time,origin); this.lastTime = time;
    }
    if (newMarkers && world.frame !== 'eci') this.markers.rotate(world.S);
    const refreshed=newMarkers && wasPartial && (!moved || this.partialRevision==null);
    if (moved || newMarkers) this.onTime?.(time,!hadMarkers || refreshed);
    if (flat) {
      if (moved || newMarkers || this.redraw) this.onFlatFrame?.(this.redraw || refreshed);
      this.redraw=false;
      return;
    }
    this.updateNavigation(stamp);
    this.controls.update();
    if (!moved && !newMarkers && !this.redraw) return;
    const ground=this.groundLayers?.update(this.catalog,this.catalog.byId.get(this.selected),time,this.trailSettings,this.bodies.earth);
    this.camera.updateMatrixWorld();
    const refreshBackdrop = moved || this.projectAgain || ground?.changed;
    if (refreshBackdrop) refineEarthImagery(this);
    const reproject = refreshBackdrop || newMarkers;
    if (reproject) {
      this.markers.project(this.camera,this.bodies,this.width,this.height,this.markerTime ?? time,this.selected); this.projectAgain = false;
    }
    this.markers.draw(this.width,this.height,this.renderer.getPixelRatio(),this.selected,this.hovered);
    if (this.pointer && reproject) {
      const id = this.navigation.pick(this,...this.pointer,bodyTags);
      if (id !== this.hovered) {
        this.hovered = id;
        this.markers.draw(this.width,this.height,this.renderer.getPixelRatio(),this.selected,id);
      }
    }
    this.mapLayers.drawLabels(this.overlay,this.camera,this.bodies,this.width,this.height,this.markers.rects);
    const overSite=this.pointer && this.siteAtPointer(...this.pointer);
    this.canvas.style.cursor = (this.hovered || overSite) ? 'pointer' : 'grab';
    const trailsPending=this.syncTrails(time,reproject);
    const drawBackground = ()=>{
      this.renderer.clear(); this.sky.render(this.renderer,this.camera); this.renderer.clearDepth();
      this.renderer.render(this.scene,this.camera);
    };
    this.atmosphere.drawCached(this.renderer,this.camera,this.bodies,
      refreshBackdrop || Boolean(this.following),drawBackground);
    this.mapLayers.drawSiteAir(this.renderer,this.camera,this.bodies,this.atmosphere.cache);
    this.renderer.render(this.overlays,this.camera);
    this.atmosphere.present(this.renderer);
    this.redraw = trailsPending || ground?.pending;
    return true;
  }

  siteAtPointer(clientX,clientY) {
    const rect=this.canvas.getBoundingClientRect();
    return this.mapLayers.pickSite(clientX-rect.left,clientY-rect.top);
  }
}
