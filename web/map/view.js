import { earthSiteAt } from './observer.js';
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { Bodies } from '../scene/bodies.js';
import { CelestialBackground } from './celestial-background.js';
import { MapTrail, trailLookaheadMs } from './trail.js';
import { PinnedTrails } from './pinned-trails.js';
import { MapLayers } from './map-layers.js';
import { MapMarkers, bodyTags } from './markers.js';
import { photosphere } from './photosphere.js';
import { AtmospherePass } from '../atmosphere/pass.js';
import { defaultVisibility } from './visibility.js';
import { RE_KM } from '../states.js';

const origin = new Float64Array(3);
const halfLunarPeriodSeconds = 27.3217 * 86400 / 2;

function geostationaryRing() {
  const radius=42164/RE_KM;
  const points=Array.from({length:512},(_,i)=>{
    const angle=2*Math.PI*i/512;
    return new THREE.Vector3(radius*Math.cos(angle),0,radius*Math.sin(angle));
  });
  return new THREE.LineLoop(new THREE.BufferGeometry().setFromPoints(points),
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
    this.controls = new OrbitControls(this.camera,canvas);
    this.controls.maxDistance = 1e5;
    this.controls.rotateSpeed = .45;
    this.controls.panSpeed = .7;
    this.controls.zoomSpeed = .75;
    this.controls.enableDamping = true;
    this.controls.dampingFactor = .16;
    this.controls.mouseButtons.MIDDLE = THREE.MOUSE.ROTATE;
    this.controls.mouseButtons.RIGHT = null;
    this.followAnchor = new THREE.Vector3();
    this.followDelta = new THREE.Vector3();
    this.sky = new CelestialBackground(assets.sky,this.renderer,assets.stars);
    this.mapLayers = new MapLayers(this.sky);
    this.pinned = new PinnedTrails(this.overlays);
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
    const hit = e => this.markers?.pick(e.clientX,e.clientY) || null;
    let down = null, clicked = null;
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
        const id=down.id;
        clicked=id;
        const site=e.button===0 && this.onEarthSite && (this.pickingSite || !id) && earthSiteAt(this,e);
        if (site) { clicked=null; this.onEarthSite(site); }
        else if (id===bodyTags.earth.id || id===bodyTags.moon.id) this.focus(id);
        else this.select(id);
      }
      down = null;
    });
    canvas.addEventListener('dblclick', () => { if (clicked) this.focus(clicked); });
    canvas.addEventListener('keydown', e => {
      if (e.key === 'Escape') { this.pointer = this.hovered = null; this.select(null); }
      if (e.key === 'Enter' && this.selected) this.focus(this.selected);
    });
    this.renderer.setAnimationLoop(stamp => this.frame(stamp));
  }
  setPackage(catalog,motion,epoch,{preserveView = false} = {}) {
    const scene = new THREE.Scene();
    const markers = new MapMarkers(catalog,this.overlay,this.visibility,this.renderer.getPixelRatio());
    const bodies = new Bodies(catalog.world,scene,this.renderer,this.assets,[]);
    this.mapLayers.attachEarth(bodies.earth);
    this.setPinnedTrails([]);
    const sunDisk = photosphere();
    bodies.light.add(sunDisk);
    this.atmosphere.applySurfaceLighting(bodies.earth.material,{atmosphere:true});
    this.atmosphere.applySurfaceLighting(bodies.moon.material,{atmosphere:false});
    bodies.terminator.visible = false;
    const w = catalog.world;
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
      for (const mesh of [this.bodies.earth,this.bodies.moon,this.bodies.terminator,this.sunDisk]) {
        mesh.geometry.dispose(); mesh.material.map?.dispose(); mesh.material.emissiveMap?.dispose(); mesh.material.dispose();
      }
    }
    this.overlays.add(markers.mesh);
    const previousTarget = preserveView && catalog.byId.has(this.selected) ? this.selected : null;
    const previousFollow = preserveView && (catalog.byId.has(this.following) ||
      this.following === bodyTags.earth.id || this.following === bodyTags.moon.id) ? this.following : null;
    Object.assign(this,{ catalog,motion,markers,scene,bodies,sunDisk,epoch,started:performance.now(),lastTime:null,markerTime:null,
      selected:previousTarget,hovered:null,pointer:null,following:previousFollow,redraw:true });
    if (preserveView) return;
    this.controls.target.set(0,0,0);
    const sun = w.sun;
    this.camera.position.set(sun[0],sun[2],-sun[1]).normalize().applyAxisAngle(new THREE.Vector3(0,1,0),.68).multiplyScalar(4.6);
    this.controls.minDistance = 1.04; this.controls.update();
    this.canvas.setAttribute('aria-label','Orbit map');
  }
  select(id) {
    const changed = id !== this.selected;
    this.selected = id; this.redraw = true;
    if (this.following !== id) this.following = null;
    this.canvas.setAttribute('aria-label', id ? 'Orbit map · '+this.catalog.byId.get(id).name : 'Orbit map');
    if (changed) this.onSelection?.(id);
  }
  timeAt(stamp = performance.now()) {
    const {t0,t1} = this.catalog.world;
    return Math.max(t0,Math.min(t1,this.epoch + Math.max(0,stamp-this.started)*this.direction*this.rate));
  }
  seek(time) {
    const {t0,t1} = this.catalog.world;
    this.epoch = Math.max(t0,Math.min(t1,time));
    this.started = performance.now();
    this.pinned.reset();
    this.redraw = true;
  }
  setPlayback(direction,rate = this.rate,time = this.lastTime ?? this.timeAt()) {
    this.epoch = time;
    this.started = performance.now();
    this.direction = direction;
    this.rate = rate;
    this.redraw = true;
  }
  setFrame(frame) {
    if (this.catalog.world.frame === frame) return;
    this.catalog.world.frame = frame;
    this.lastTime = this.markerTime = null;
    this.markers.valid.fill(0);
    this.clearLines();
    this.pinned.reset();
    this.projectAgain = this.redraw = true;
  }
  setTargetAppearance(targets, recolor = true) {
    if (recolor) this.markers.updateColors(targets);
    for (const target of targets) this.clearLine(target);
    if (this.pinned.targets.length && targets.some(target=>target.orbitEnabled)) this.pinned.reset();
    this.projectAgain = this.redraw = true;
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
    this.redraw=true;
  }
  setMapLayers(settings) {
    this.mapLayers.set(settings);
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
  focus(id) {
    if (id===bodyTags.earth.id || id===bodyTags.moon.id) {
      const lunar=id===bodyTags.moon.id, radius=lunar ? this.bodies.moonRadius : 1;
      const point=this.bodies[lunar ? 'moon' : 'earth'].position;
      const direction=this.camera.position.clone().sub(this.controls.target).normalize();
      this.select(null); this.following=id; this.pointer=this.hovered=null;
      this.followAnchor.copy(point); this.controls.target.copy(point); this.camera.position.copy(point).addScaledVector(direction,4.6*radius);
      this.controls.minDistance=1.04*radius; this.controls.update();
      this.canvas.setAttribute('aria-label','Orbit map · '+(lunar ? 'Moon' : 'Earth'));
      this.onBodyFocus?.(lunar ? 'moon' : 'earth');
      return;
    }
    const i = this.markers.index.get(id);
    if (!this.markers.valid[i] || this.catalog.byId.get(id).hidden) return;
    this.select(id); this.following = id;
    const point = new THREE.Vector3().fromArray(this.markers.positions,3*i);
    const direction = this.camera.position.clone().sub(point).normalize();
    this.followAnchor.copy(point); this.controls.target.copy(point); this.camera.position.copy(point).addScaledVector(direction,.7);
    this.controls.minDistance = .00002; this.controls.update();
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
  syncTrails(time) {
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
    if (this.geo.visible) this.geo.quaternion.copy(this.bodies.earth.quaternion);
    for (const target of this.lines.keys()) if (!active.has(target)) this.clearLine(target);
    const head = new THREE.Vector3();
    for (const target of active) {
      if (target===this.referenceTargets.moon) head.copy(this.bodies.moon.position);
      else head.fromArray(this.markers.positions,3*this.markers.index.get(target.id));
      let entry=this.lines.get(target);
      if (!entry || time<entry.from || time>=entry.until) {
        this.clearLine(target);
        const from = this.direction<0 ? Math.max(this.catalog.world.t0,time-trailLookaheadMs) : time;
        entry={runs:[],from,until:from+trailLookaheadMs*2,job:this.catalog.trailSteps(target,from,trailLookaheadMs*2)};
        this.lines.set(target,entry);
      }
      if (entry.job) {
        while (performance.now()<deadline) {
          const step=entry.job.next();
          if (!step.done) continue;
          entry.runs=step.value.map(run=>new MapTrail(run,target.color,head));
          for (const line of entry.runs) this.overlays.add(line);
          entry.job=null;
          break;
        }
        if (entry.job) pending=true;
      }
      const pixel=2*this.camera.position.distanceTo(head)/(this.height*this.camera.projectionMatrix.elements[5]);
      for (const line of entry.runs) line.update(time,target.span,head,pixel);
    }
    return this.pinned.update(this.catalog,time,this.height*this.camera.projectionMatrix.elements[5]/2) || pending;
  }
  frame(stamp) {
    if (!this.catalog || !this.width || !this.height) return;
    const world = this.catalog.world;
    const time = this.timeAt(stamp), moved = time !== this.lastTime;
    const hadMarkers = this.markerTime != null;
    const newMarkers = time !== this.markerTime && this.markers.update(time,this.motion,this.direction,this.rate);
    if (newMarkers) this.markerTime=time;
    else if (moved && hadMarkers) {
      // A worker may still be preparing this epoch. Never draw stale satellites against current bodies.
      this.markerTime=null;
      this.markers.valid.fill(0);
    }
    if (this.pointerMoved) {
      this.pointerMoved=false;
      const hovered=this.pointer ? this.markers.pick(...this.pointer) : null;
      if (hovered!==this.hovered) { this.hovered=hovered; this.redraw=true; }
    }
    if (moved) {
      world.evaluate(time);
      this.sky.setFrame(world.S);
      this.bodies.update(time,origin); this.lastTime = time;
    }
    if (newMarkers && world.frame !== 'eci') this.markers.rotate(world.S);
    if (moved || newMarkers) {
      this.onTime?.(time,hadMarkers !== (this.markerTime != null));
      if (this.following===bodyTags.earth.id || this.following===bodyTags.moon.id) {
        const p=this.bodies[this.following===bodyTags.moon.id ? 'moon' : 'earth'].position;
        this.translateFollow(p);
      } else if (this.following && newMarkers) {
        const i = this.markers.index.get(this.following);
        if (this.markers.valid[i] && !this.catalog.byId.get(this.following).hidden) {
          const p = new THREE.Vector3().fromArray(this.markers.positions,3*i);
          this.translateFollow(p);
        } else this.following = null;
      }
    }
    this.controls.update();
    if (!moved && !newMarkers && !this.redraw) return;
    this.camera.updateMatrixWorld();
    const refreshBackdrop = moved || this.projectAgain;
    const reproject = refreshBackdrop || newMarkers;
    if (reproject) {
      this.markers.project(this.camera,this.bodies,this.width,this.height); this.projectAgain = false;
    }
    this.markers.draw(this.width,this.height,this.renderer.getPixelRatio(),this.selected,this.hovered);
    if (this.pointer && reproject) {
      const id = this.markers.pick(...this.pointer);
      if (id !== this.hovered) {
        this.hovered = id;
        this.markers.draw(this.width,this.height,this.renderer.getPixelRatio(),this.selected,id);
      }
    }
    this.mapLayers.drawLabels(this.overlay,this.camera,this.bodies,this.width,this.height,this.markers.rects);
    this.canvas.style.cursor = this.hovered ? 'pointer' : 'grab';
    const trailsPending=this.syncTrails(time);
    const drawBackground = ()=>{
      this.renderer.clear(); this.sky.render(this.renderer,this.camera); this.renderer.clearDepth();
      this.renderer.render(this.scene,this.camera);
    };
    this.atmosphere.drawCached(this.renderer,this.camera,this.bodies,
      refreshBackdrop || Boolean(this.following),drawBackground);
    this.renderer.render(this.overlays,this.camera);
    this.atmosphere.present(this.renderer);
    this.redraw = trailsPending;
  }
}
