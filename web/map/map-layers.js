import * as THREE from 'three';
import geography from '../assets/earth-geography.json' with {type:'json'};
import skyCatalog from '../assets/stars.json' with {type:'json'};
import { skyDirection, sphericalLinePositions } from '../sky.js';
import { Occupancy } from '../labels.js';
import { surfaceOverlayBlending } from '../atmosphere/pass.js';
import { siteAirMaterial } from './site-atmosphere.js';

export const defaultMapLayers = Object.freeze({borders:false, placeNames:false, constellations:false});

function lineGeometry(lines, angle, radius) {
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position',new THREE.Float32BufferAttribute(sphericalLinePositions(lines,angle,radius),3));
  return geometry;
}

function borderLines() {
  // At most one degree per chord. Radius offset exceeds its maximum sagitta
  // (~0.000038 Earth radii), keeping borders on the visible face of the mesh.
  return new THREE.LineSegments(lineGeometry(geography.landBorders,1,1.0001),
    new THREE.LineBasicMaterial({color:0xc5d3d5,opacity:.68,transparent:true,depthWrite:false,...surfaceOverlayBlending}));
}

function skyLines(sky) {
  const material = new THREE.ShaderMaterial({
    transparent:true,depthTest:false,depthWrite:false,toneMapped:false,
    uniforms:{inertialFromView:sky.uniforms.worldFromView},
    vertexShader:`uniform mat3 inertialFromView;
      void main(){
        vec3 view = vec3(dot(inertialFromView[0],position),dot(inertialFromView[1],position),dot(inertialFromView[2],position));
        gl_Position = projectionMatrix * vec4(view,1.0);
      }`,
    fragmentShader:`void main(){
        gl_FragColor=vec4(0.14,0.26,0.47,0.55);
        #include <colorspace_fragment>
      }`,
  });
  const lines = new THREE.LineSegments(lineGeometry(skyCatalog.lines,2,1),material);
  lines.frustumCulled = false; // Direction vectors, independent of camera position.
  return lines;
}

function nameRows(rows,kind) {
  return rows.map(([lon,lat,name,rank]) => ({direction:skyDirection(lon,lat), name, rank, kind}));
}

// Distance and direction are from the camera; both sphere and ray use scene units.
export function blockedBySphere(direction, sphereVector, radius, maxDistance = Infinity) {
  const projected = direction.dot(sphereVector);
  const perpendicularSq = sphereVector.lengthSq()-projected*projected;
  if (projected <= 0 || perpendicularSq >= radius*radius) return false;
  return projected-Math.sqrt(Math.max(0,radius*radius-perpendicularSq)) < maxDistance;
}

export class MapLayers {
  constructor(sky) {
    this.sky = sky;
    this.settings = {...defaultMapLayers};
    this.sites = [];
    this.siteHits = [];
    this.airScene=new THREE.Scene();
    this.airGroup=new THREE.Group();
    this.airScene.add(this.airGroup);
    this.airUniforms={opaqueDepth:{value:null},viewport:{value:new THREE.Vector2()},logFar:{value:0}};
    this.sunDirection=new THREE.Vector3();
    this.earthInverse=new THREE.Quaternion();
    this.grid = new Occupancy();
    this.frameFromInertial = new THREE.Matrix3();
    this.viewFromFrame = new THREE.Matrix3();
    this.point = new THREE.Vector3();
    this.ray = new THREE.Vector3();
    this.viewForward = new THREE.Vector3();
    this.earthVector = new THREE.Vector3();
    this.moonVector = new THREE.Vector3();
  }

  attachEarth(earth) {
    this.earth = earth;
    if (this.borders) earth.add(this.borders);
    this.attachSiteModels();
  }

  setSites(sites) {
    if (this.siteRecords===sites) return;
    this.siteRecords=sites;
    this.siteHits.length=0;
    for (const {model,air} of this.sites) {
      model.removeFromParent();
      model.material.dispose();
      air.removeFromParent();
      air.material.dispose();
    }
    this.sites=sites.map(site=>({...site,record:site,kind:'site',direction:skyDirection(site.lon,site.lat)}))
      .sort((a,b)=>Number(Boolean(b.active))-Number(Boolean(a.active)));
    for (const row of this.sites) {
      this.siteGeometry ??= new THREE.SphereGeometry(1,24,16);
      const color=row.color || '#83d9ff';
      row.model=new THREE.Mesh(this.siteGeometry,new THREE.MeshPhongMaterial({
        color,emissive:color,emissiveIntensity:.85,shininess:25
      }));
      row.model.name=row.name || 'Observer';
      row.model.scale.setScalar(.005);
      row.air=new THREE.Mesh(this.siteGeometry,siteAirMaterial(color,this.airUniforms));
      row.air.quaternion.setFromUnitVectors(THREE.Object3D.DEFAULT_UP,row.direction);
      this.airGroup.add(row.air);
    }
    this.attachSiteModels();
  }

  attachSiteModels() {
    if (!this.earth || !this.sites.length) return;
    // The tessellated globe lies slightly inside its analytic sphere. Anchor
    // the centre on the actual triangle so even a close-up shows a hemisphere.
    const surface=this.earth.isMesh && new THREE.Mesh(this.earth.geometry,this.earth.material);
    const ray=new THREE.Raycaster();
    for (const {model,direction,air} of this.sites) {
      ray.ray.origin.copy(direction).multiplyScalar(2);
      ray.ray.direction.copy(direction).negate();
      const hit=surface && ray.intersectObject(surface,false)[0];
      model.position.copy(hit?.point || direction);
      air.position.copy(model.position);
      this.earth.add(model);
    }
  }

  drawSiteAir(renderer,camera,bodies,cache) {
    if (!this.sites.length || !cache) return;
    this.airGroup.position.copy(bodies.earth.position);
    this.airGroup.quaternion.copy(bodies.earth.quaternion);
    this.sunDirection.subVectors(bodies.light.position,bodies.earth.position).normalize();
    this.sunDirection.applyQuaternion(this.earthInverse.copy(this.airGroup.quaternion).invert());
    const {opaqueDepth,viewport,logFar}=this.airUniforms;
    opaqueDepth.value=cache.depthTexture;
    viewport.value.set(cache.width,cache.height);
    logFar.value=Math.log2(camera.far+1);
    for (const {model,air,direction} of this.sites) {
      air.scale.setScalar(4*model.scale.x);
      const daylight=THREE.MathUtils.smoothstep(direction.dot(this.sunDirection),-.1,.25);
      air.material.uniforms.strength.value=1.4-daylight;
    }
    renderer.render(this.airScene,camera);
  }

  set(settings) {
    for (const key of Object.keys(defaultMapLayers)) {
      if (typeof settings[key] === 'boolean') this.settings[key] = settings[key];
    }
    if (this.settings.borders && !this.borders) {
      this.borders = borderLines();
      this.earth?.add(this.borders);
    }
    if (this.borders) this.borders.visible = this.settings.borders;
    if (this.settings.placeNames && !this.places) {
      this.places = [...nameRows(geography.countries,'country'),...nameRows(geography.places,'city')];
    }
    if (this.settings.constellations && !this.figures) {
      this.figures = skyLines(this.sky);
      this.sky.scene.add(this.figures);
      this.constellationNames = nameRows(skyCatalog.cons,'sky');
    }
    if (this.figures) this.figures.visible = this.settings.constellations;
  }

  pickSite(x,y) {
    let nearest=null,nearestDistance=Infinity;
    for (const hit of this.siteHits) {
      const {box}=hit;
      if (box && x>=box.x && x<=box.x+box.width && y>=box.y && y<=box.y+box.height) return hit.row.record;
      const distance=(x-hit.x)**2+(y-hit.y)**2;
      if (hit.radius>=1 && distance<=(hit.radius+2)**2 && distance<nearestDistance) {
        nearestDistance=distance;nearest=hit.row.record;
      }
    }
    return nearest;
  }

  drawLabels(canvas,camera,bodies,width,height,markerRects = []) {
    this.siteHits.length=0;
    if (!this.sites.length && !this.settings.placeNames && !this.settings.constellations) return;
    const ctx = canvas.getContext('2d'), grid = this.grid;
    const {earth,moon,moonRadius} = bodies;
    const earthVector = this.earthVector.subVectors(earth.position,camera.position);
    const moonVector = this.moonVector.subVectors(moon.position,camera.position);
    const focalPx = camera.projectionMatrix.elements[5]*height/2;
    const globeRadiusPx = focalPx/Math.sqrt(Math.max(.0001,earthVector.lengthSq()-1));
    this.frameFromInertial.copy(this.sky.fromFrame).transpose();
    this.viewFromFrame.setFromMatrix4(camera.matrixWorldInverse);
    this.viewForward.setFromMatrixColumn(camera.matrixWorld,2).negate();
    grid.clear();
    for (const r of markerRects) grid.add({x:r.left,y:r.top,width:r.right-r.left,height:r.bottom-r.top});
    ctx.save();
    ctx.lineJoin='round'; ctx.lineWidth=2.7; ctx.strokeStyle='rgba(5,12,18,.88)';
    ctx.textAlign='left'; ctx.textBaseline='middle';
    const place = (row) => {
      const {kind,rank,direction,name} = row;
      const p = this.point.copy(direction), ray = this.ray;
      let distance;
      if (kind === 'sky') {
        p.applyMatrix3(this.frameFromInertial);
        if (blockedBySphere(p,earthVector,1) || blockedBySphere(p,moonVector,moonRadius)) return;
        ray.copy(p);
      } else {
        if (kind!=='site' && globeRadiusPx < (kind==='country' ? 38+rank*9 : 95+rank*32)) return;
        p.applyQuaternion(earth.quaternion);
        ray.copy(p).multiplyScalar(kind==='site'?row.model.position.length():1).add(earthVector);
        if (kind==='site') {
          const depth=ray.dot(this.viewForward);
          row.model.scale.setScalar(Math.min(.018,(row.active?5:4)*Math.max(camera.near,depth)/focalPx));
        }
        if (-p.dot(earthVector) <= 1) return; // Point lies beyond Earth's local horizon.
        distance = ray.length();
        ray.multiplyScalar(1/distance);
        if (blockedBySphere(ray,moonVector,moonRadius,distance)) return;
      }
      ray.applyMatrix3(this.viewFromFrame);
      if (ray.z >= 0) return;
      const x = width/2-focalPx*ray.x/ray.z, y = height/2+focalPx*ray.y/ray.z;
      if (kind==='site') {
        const r=row.model.scale.x*focalPx/(-ray.z*distance);
        if (x+r<0 || x-r>width || y+r<0 || y-r>height) return;
        grid.add({x:x-r,y:y-r,width:2*r,height:2*r});
        this.siteHits.push({row,x,y,radius:r});
        return;
      }
      if (x<0 || x>width || y<10 || y>height-10) return;
      const length = row.width ??= ctx.measureText(name).width;
      const box = {x:kind==='city' ? x+4 : x-length/2, y:y-6, width:length, height:12};
      if (box.x<3 || box.x+length>width-3 || grid.collides(box,5)) return;
      grid.add(box);
      if (kind==='city') ctx.fillRect(x-1,y-1,2,2);
      ctx.strokeText(name,box.x,y);
      ctx.fillText(name,box.x,y);
    };
    for (const site of this.sites) place(site);
    for (const hit of this.siteHits) {
      const {row,x,y}=hit;
      if (!row.name) continue;
      ctx.font=(row.active?'600 ':'')+'11px "Segoe UI",sans-serif';
      ctx.fillStyle=row.color || '#83d9ff';
      const length=Math.min(row.width ??= ctx.measureText(row.name).width,Math.max(1,width-8));
      let best,cost=Infinity;
      for (const dy of [0,-14,14,-28,28]) {
        for (const dx of [8,-8-length]) {
          const box={x:Math.max(4,Math.min(width-length-4,x+dx)),y:Math.max(2,Math.min(height-15,y+dy-6)),width:length,height:13};
          const hits=grid.hits(box);
          if (hits<cost) {best=box;cost=hits;}
          if (cost===0) break;
        }
        if (cost===0) break;
      }
      grid.add(best);
      hit.box=best;
      ctx.strokeText(row.name,best.x,best.y+6,length);
      ctx.fillText(row.name,best.x,best.y+6,length);
    }
    if (this.settings.placeNames && globeRadiusPx>40) {
      ctx.font='11px "Segoe UI",sans-serif'; ctx.fillStyle='#e4e6dc';
      for (const row of this.places) place(row);
    }
    if (this.settings.constellations) {
      ctx.font='italic 11px "Segoe UI",sans-serif'; ctx.fillStyle='#abbad3';
      for (const row of this.constellationNames) place(row);
    }
    ctx.restore();
  }
}
