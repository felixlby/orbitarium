import * as THREE from 'three';
import geography from '../assets/earth-geography.json' with {type:'json'};
import skyCatalog from '../assets/stars.json' with {type:'json'};
import { skyDirection, sphericalLinePositions } from '../sky.js';
import { Occupancy } from '../labels.js';
import { surfaceOverlayBlending } from '../atmosphere/pass.js';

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
    this.grid = new Occupancy();
    this.frameFromInertial = new THREE.Matrix3();
    this.viewFromFrame = new THREE.Matrix3();
    this.point = new THREE.Vector3();
    this.ray = new THREE.Vector3();
    this.earthVector = new THREE.Vector3();
    this.moonVector = new THREE.Vector3();
  }

  attachEarth(earth) {
    this.earth = earth;
    if (this.borders) earth.add(this.borders);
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

  drawLabels(canvas,camera,bodies,width,height,markerRects = []) {
    if (!this.settings.placeNames && !this.settings.constellations) return;
    const ctx = canvas.getContext('2d'), grid = this.grid;
    const {earth,moon,moonRadius} = bodies;
    const earthVector = this.earthVector.subVectors(earth.position,camera.position);
    const moonVector = this.moonVector.subVectors(moon.position,camera.position);
    const focalPx = camera.projectionMatrix.elements[5]*height/2;
    const globeRadiusPx = focalPx/Math.sqrt(Math.max(.0001,earthVector.lengthSq()-1));
    this.frameFromInertial.copy(this.sky.fromFrame).transpose();
    this.viewFromFrame.setFromMatrix4(camera.matrixWorldInverse);
    grid.clear();
    for (const r of markerRects) grid.add({x:r.left,y:r.top,width:r.right-r.left,height:r.bottom-r.top});
    ctx.save();
    ctx.lineJoin='round'; ctx.lineWidth=2.7; ctx.strokeStyle='rgba(5,12,18,.88)';
    ctx.textAlign='left'; ctx.textBaseline='middle';
    const place = (row) => {
      const {kind,rank,direction,name} = row;
      const p = this.point.copy(direction), ray = this.ray;
      if (kind === 'sky') {
        p.applyMatrix3(this.frameFromInertial);
        if (blockedBySphere(p,earthVector,1) || blockedBySphere(p,moonVector,moonRadius)) return;
        ray.copy(p);
      } else {
        if (globeRadiusPx < (kind==='country' ? 38+rank*9 : 95+rank*32)) return;
        p.applyQuaternion(earth.quaternion);
        if (-p.dot(earthVector) <= 1) return; // Point lies beyond Earth's local horizon.
        ray.copy(p).add(earthVector);
        const distance = ray.length();
        ray.multiplyScalar(1/distance);
        if (blockedBySphere(ray,moonVector,moonRadius,distance)) return;
      }
      ray.applyMatrix3(this.viewFromFrame);
      if (ray.z >= 0) return;
      const x = width/2-focalPx*ray.x/ray.z, y = height/2+focalPx*ray.y/ray.z;
      if (x<0 || x>width || y<10 || y>height-10) return;
      const length = row.width ??= ctx.measureText(name).width;
      const box = {x:kind==='city' ? x+4 : x-length/2, y:y-6, width:length, height:12};
      if (box.x<3 || box.x+length>width-3 || grid.collides(box,5)) return;
      grid.add(box);
      if (kind==='city') ctx.fillRect(x-1,y-1,2,2);
      ctx.strokeText(name,box.x,y);
      ctx.fillText(name,box.x,y);
    };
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
