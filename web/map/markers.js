import * as THREE from 'three';
import { stationMarkerDuplicates } from '../orbits/station-modules.js';
import { RE_KM } from '../states.js';
import { sunlightFraction } from '../solar.js';
import { diameterOf, AU_KM, assumedGeometricAlbedo } from './photometry.js';
import { defaultVisibility, needsLabelSignal } from './visibility.js';
import { apply } from '../frames.js';
import { labelPriority } from './label-priority.js';
import { SatelliteHalos, haloExtent } from './satellite-halos.js';


// Compress bright highlights so high display exposures still have usable range.
export const bodyExposure=0.75;
// Same unphased disk brightness used by the map markers. Keep the orbit
// legible through eclipse, compressing the flux range from LEO to deep space.
export function orbitLineStrength(flux) {
  return flux>0 ? .16+.84/(1+(4e-14/flux)**.24) : .16;
}

export function reflectedLight(x,y,z,earth,sun) {
  const distanceSq=(sun.x-x)**2+(sun.y-y)**2+(sun.z-z)**2;
  const lit=sunlightFraction(x-earth.x,y-earth.y,z-earth.z,sun.x-earth.x,sun.y-earth.y,sun.z-earth.z);
  return assumedGeometricAlbedo*lit*(AU_KM/RE_KM)**2/distanceSq;
}

function diskFlux(light,diameter,x,y,z,eye) {
  return light*(diameter/(2000*RE_KM))**2/((eye.x-x)**2+(eye.y-y)**2+(eye.z-z)**2);
}
const bodyExposureShader=`
  float bodyExposure(float light) {
    float value=sqrt(max(light,0.0)*${bodyExposure});
    if (value<=0.5) return value;
    return 1.0-0.5/(1.0+2.0*(value-0.5));
  }
`;

export const bodyTags={
  earth:{name:'Earth',color:'#86b6cc',id:Symbol('Earth')},
  moon:{name:'Moon',color:'#afa6d9',id:Symbol('Moon')}
};

function orbitUpdate(t) {
  const date=Date.parse(t.updated_utc || '');
  if (Number.isFinite(date)) return date;
  const jd=t.sat?.satrec?.jdsatepoch;
  return Number.isFinite(jd) ? (jd-2440587.5)*86400000 : -Infinity;
}

function occulted(eye, point, center, radius) {
  const dx = point.x-eye.x, dy = point.y-eye.y, dz = point.z-eye.z;
  const x = center.x-eye.x, y = center.y-eye.y, z = center.z-eye.z;
  const u = Math.min(1, (x*dx + y*dy + z*dz) / (dx*dx + dy*dy + dz*dz));
  return u > 0 && (x-u*dx)**2 + (y-u*dy)**2 + (z-u*dz)**2 < radius*radius;
}

// Both map projections provide CSS-pixel coordinates to the same label renderer.
export function rankMarkerLabels(markers) {
  markers.labelOrder.length=0;
  const {maxLabels,showTleLabels,minLabelSignal,labelSort}=markers.visibility;
  if (maxLabels!==0) {
    for (const i of markers.byNotability) {
      if (Number.isFinite(markers.screen[2*i]) && (showTleLabels || !markers.rows[i].sat) &&
          (!minLabelSignal || markers.signal[i]>=minLabelSignal)) markers.labelOrder.push(i);
    }
    if (labelSort==='brightness') markers.labelOrder.sort((a,b)=>markers.signal[b]-markers.signal[a]);
    if (labelSort==='updated') markers.labelOrder.sort((a,b)=>markers.updated[b]-markers.updated[a]);
  }
}

export function drawMarkerLabels(markers,ctx,width,height,selected,hovered) {
  ctx.font = '11px "Segoe UI", sans-serif'; ctx.lineWidth = 3; ctx.strokeStyle = '#080e15';
  markers.rects = [];
  const bins=new Map(), stride=Math.ceil(width/96)+2;
  const occupied=new Set(), names=new Set(), columns=Math.floor(width/104)+1;
  const place = (t,x,y,radius,active) => {
    if (!Number.isFinite(x)) return;
    const cell=Math.floor(y/24)*columns+Math.floor(x/104);
    if (!active && (occupied.has(cell) || names.has(t.name))) return;
    let w=markers.widths.get(t.name);
    if (w===undefined) { w=ctx.measureText(t.name).width; markers.widths.set(t.name,w); }
    const left = Math.max(2,Math.min(width-w-3,x+radius+2)), right=left+w;
    const first=Math.floor(left/96), last=Math.floor(right/96);
    function clear(top) {
      for (let row=Math.floor((top-4)/24);row<=Math.floor((top+18)/24);row++)
        for (let col=Math.floor((left-8)/96);col<=Math.floor((right+8)/96);col++) {
          const bin=bins.get(row*stride+col);
          if (bin && bin.some(r=>left<r.right+8 && right>r.left-8 && top<r.bottom+4 && top+14>r.top-4)) return false;
        }
      return true;
    }
    const tops=(active ? [-14,5,-34,25,-54,45] : [-14]).map(d=>Math.max(2,Math.min(height-15,y+d)));
    let top=tops.find(clear);
    if (top===undefined) {
      if (!active) return;
      top=tops[0];
    }
    const rect={ id:t.id,left,right,top,bottom:top+14 };
    occupied.add(cell); names.add(t.name);
    markers.rects.push(rect);
    for (let row=Math.floor(top/24);row<=Math.floor(rect.bottom/24);row++)
      for (let col=first;col<=last;col++) {
        const key=row*stride+col;
        if (!bins.has(key)) bins.set(key,[]);
        bins.get(key).push(rect);
      }
    ctx.save();
    ctx.strokeStyle = t.color; ctx.lineWidth = active ? 1.5 : 1;
    ctx.beginPath(); ctx.arc(x,y,radius,0,2*Math.PI); ctx.stroke();
    if (active && top!==tops[0]) {
      const angle=Math.atan2(top+7-y,left-x);
      ctx.beginPath(); ctx.moveTo(x+radius*Math.cos(angle),y+radius*Math.sin(angle));
      ctx.lineTo(left,top+7); ctx.stroke();
    }
    ctx.restore();
    ctx.fillStyle = active ? '#fff' : t.color; ctx.strokeText(t.name,left,top+11); ctx.fillText(t.name,left,top+11);
  };
  const placeTarget=(i,active)=>place(markers.rows[i],markers.screen[2*i],markers.screen[2*i+1],
    Math.max(active ? 5 : 3.5,markers.pixelDiameter.getX(i)/2+2),active);
  const active = new Set([...markers.referenceIds,selected,hovered,...markers.trailIds].filter(Boolean));
  for (const id of active) if (markers.index.has(id)) placeTarget(markers.index.get(id),true);
  for (const {tag,x,y,radius} of markers.bodyLabels) place(tag,x,y,radius,true);
  const limit=markers.visibility.maxLabels==='auto' ? Math.max(12,Math.min(48,Math.round(width/30))) :
    markers.rects.length+(markers.visibility.maxLabels ?? Infinity);
  for (const i of markers.labelOrder) {
    if (markers.rects.length>=limit) break;
    if (!active.has(markers.rows[i].id)) placeTarget(i,false);
  }
}

// Screen coordinates are shared by picking and labels so a hidden point cannot be picked through the globe.
export class MapMarkers {
  constructor(catalog, labels, visibility = defaultVisibility, pixelRatio = 1) {
    this.catalog = catalog;
    this.stationDuplicates = new Set();
    this.labels = labels;
    this.ctx = labels.getContext('2d');
    this.rows = catalog.targets;
    this.positions = new Float64Array(this.rows.length * 3);
    this.valid = new Uint8Array(this.rows.length);
    this.screen = new Float32Array(this.rows.length * 2);
    this.index = new Map(this.rows.map((t,i) => [t.id,i]));
    const ranks=this.rows.map(labelPriority);
    this.byNotability=this.rows.map((_,i)=>i).sort((a,b)=>ranks[a]-ranks[b] ||
      (this.rows[a].id<this.rows[b].id ? -1 : this.rows[a].id>this.rows[b].id ? 1 : 0));
    // Keep notable objects and a sample spread across the catalogue visible even on fast seeks.
    const stride=Math.max(1,Math.floor(this.rows.length/96));
    const stations=this.byNotability.filter(i=>Number(this.rows[i].norad)===25544 || Number(this.rows[i].norad)===48274);
    const ephemerides=this.byNotability.filter(i=>this.rows[i].track && !this.rows[i].sat).slice(0,192);
    this.previewRows=[...new Set([...stations,...ephemerides,...this.byNotability.slice(0,48),
      ...this.byNotability.filter((_,rank)=>rank%stride===0).slice(0,96)])];
    this.updated=this.rows.map(orbitUpdate);
    this.signal=new Float64Array(this.rows.length);
    this.diameters=Float32Array.from(this.rows,t=>diameterOf(t) ?? 0);
    this.labelOrder=[];
    this.trailIds=[];
    this.widths=new Map();
    this.geometry = new THREE.BufferGeometry();
    this.geometry.setAttribute('position', new THREE.BufferAttribute(new Float32Array(this.positions.length),3).setUsage(THREE.DynamicDrawUsage));
    this.visibility = visibility;
    this.physical = {value:visibility.mode==='physical'};
    this.pixelRatio=pixelRatio;
    this.pickOrder=new Uint32Array(this.rows.length);
    this.geometry.setAttribute('color', new THREE.BufferAttribute(new Float32Array(this.rows.length*3),3));
    this.updateColors(this.rows);
    const indices = Uint32Array.from(this.rows, (_,i) => i);
    this.order = new THREE.BufferAttribute(indices,1).setUsage(THREE.DynamicDrawUsage);
    this.geometry.setIndex(this.order);
    this.pixelDiameter = new THREE.BufferAttribute(new Float32Array(this.rows.length),1).setUsage(THREE.DynamicDrawUsage);
    this.geometry.setAttribute('pixelDiameter',this.pixelDiameter);
    this.reflection = new THREE.BufferAttribute(new Float32Array(this.rows.length),1).setUsage(THREE.DynamicDrawUsage);
    this.geometry.setAttribute('reflection',this.reflection);
    this.material = new THREE.PointsMaterial({ vertexColors:true, size:1, sizeAttenuation:false, depthTest:true, depthWrite:true });
    this.material.blending = THREE.CustomBlending;
    this.material.blendSrc = THREE.SrcAlphaFactor;
    this.material.blendDst = THREE.OneMinusSrcAlphaFactor;
    this.material.onBeforeCompile = (shader,renderer) => {
      shader.uniforms.physicalMode=this.physical;

      const gl=renderer.getContext();
      shader.uniforms.maxPointSide={value:gl.getParameter(gl.ALIASED_POINT_SIZE_RANGE)[1]};
      const varying='varying float diskPx, side, meanRadiance;\n';
      shader.vertexShader='uniform bool physicalMode; uniform float maxPointSide; attribute float pixelDiameter; attribute float reflection;\n'+varying+
        shader.vertexShader.replace('gl_PointSize = size;', `
          diskPx=pixelDiameter*size;
          side=physicalMode ? 3.0 : clamp(ceil(diskPx),1.0,maxPointSide);
          meanRadiance=reflection; gl_PointSize=side;`);
      shader.fragmentShader='uniform bool physicalMode;\n'+bodyExposureShader+varying+
        shader.fragmentShader.replace('#include <alphatest_fragment>', `
          vec2 offset=(gl_PointCoord-0.5)*side;
          if (physicalMode) {
            // Subpixel reconstruction. The four weights sum to one, so zoom
            // changes collected light through projected area exactly once.
            vec2 weights=max(vec2(0.0),1.0-abs(offset));
            float area=0.78539816*diskPx*diskPx*weights.x*weights.y;
            if (area<=0.0) discard;
            diffuseColor.rgb=vec3(bodyExposure(meanRadiance*area));
            diffuseColor.a=min(area,1.0);
          } else {
            float edge=clamp(0.5+0.5*diskPx-length(offset),0.0,1.0);
            if (edge<=0.0) discard;
            diffuseColor.a*=edge;
          }
          #include <alphatest_fragment>`).replace('#include <opaque_fragment>','gl_FragColor=vec4(outgoingLight,diffuseColor.a);');
    };
    this.mesh = new THREE.Points(this.geometry,this.material);
    // Camera-relative instance coordinates preserve metre-scale geometry far
    // from Earth. A shared sphere has real surface normals and writes scene depth.
    const sphereGeometry=new THREE.SphereGeometry(1,48,32);
    const capacity=Math.max(1,this.rows.length);
    this.irradiance=new THREE.InstancedBufferAttribute(new Float32Array(capacity),1).setUsage(THREE.DynamicDrawUsage);
    sphereGeometry.setAttribute('irradiance',this.irradiance);
    const sphereMaterial=new THREE.MeshBasicMaterial();
    sphereMaterial.onBeforeCompile=shader=>{
      shader.vertexShader='attribute float irradiance; varying float receivedLight;\n'+
        shader.vertexShader.replace('#include <begin_vertex>','#include <begin_vertex>\nreceivedLight=irradiance;');
      shader.fragmentShader='varying float receivedLight;\n'+bodyExposureShader+
        shader.fragmentShader.replace('#include <color_fragment>',
          '#include <color_fragment>\ndiffuseColor.rgb=vec3(bodyExposure(receivedLight));');
    };
    this.spheres=new THREE.InstancedMesh(sphereGeometry,sphereMaterial,capacity);
    this.spheres.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.spheres.frustumCulled=false; this.spheres.count=0;
    this.sphereTransform=new THREE.Matrix4();
    this.halos=new SatelliteHalos(capacity);
    this.mesh.add(this.spheres,this.halos);
    this.mesh.frustumCulled = false;
    this.rects = [];
    this.referenceIds = [];
    this.bodyLabels = [];
  }
  update(time,motion,direction,rate) {
    return motion.update(time,this.positions,this.valid,direction,rate);
  }
  preview(time,motion,snapshot,selected,following) {
    this.valid.fill(0);
    if (snapshot) motion.copyPartial(snapshot,time,this.positions,this.valid);
    const indices=new Set([this.index.get(selected),this.index.get(following)]);
    for (const ids of [this.referenceIds,this.trailIds]) {
      for (const id of ids) {
        if (indices.size>=128) break;
        indices.add(this.index.get(id));
      }
    }
    for (const i of this.previewRows) indices.add(i);
    for (const i of indices) {
      const row=this.rows[i];
      if (row && !row.hidden && !this.valid[i]) this.valid[i]=+this.catalog.positionAt(row,time,this.positions,3*i);
    }
  }
  rotate(rotation) {
    for (let i=0; i<this.rows.length; i++) {
      if (this.valid[i]) apply(rotation,this.positions,this.positions,3*i,3*i);
    }
  }
  orbitStrength(target,bodies,eye) {
    const i=this.index.get(target.id), j=3*i;
    if (!this.valid[i]) return orbitLineStrength(0);
    const x=this.positions[j], y=this.positions[j+1], z=this.positions[j+2];
    const light=reflectedLight(x,y,z,bodies.earth.position,bodies.light.position);
    return orbitLineStrength(diskFlux(light,this.diameters[i] || 3,x,y,z,eye));
  }
  updateColors(targets) {
    const colors = this.geometry.attributes.color;
    const color = new THREE.Color();
    const white = new THREE.Color(0xffffff);
    for (const target of targets) {
      color.set(target.color);
      // Category hue identifies the target; full-Sun luminance is common to every point.
      const luminance = 0.2126*color.r + 0.7152*color.g + 0.0722*color.b;
      if (luminance < .8) color.lerp(white,(.8-luminance)/(1-luminance));
      else color.multiplyScalar(.8/luminance);
      color.toArray(colors.array,3*this.index.get(target.id));
    }
    colors.needsUpdate = true;
  }
  project(camera, bodies, width, height, time, selected) {
    stationMarkerDuplicates(this.catalog.stationGroups || [],time,selected,this.valid,this.stationDuplicates);
    const p = new THREE.Vector3();
    const {markerSizePx} = this.visibility;
    const physical=this.physical.value=this.visibility.mode==='physical';
    const haloSize=physical && this.visibility.haloBrightness>0 ? this.visibility.haloSize : 0;
    this.halos.begin(haloSize,width*this.pixelRatio,height*this.pixelRatio,this.visibility.haloBrightness);
    const focalPx = height * camera.projectionMatrix.elements[5] / 2;
    this.bodyLabels.length=0;
    for (const key of ['earth','moon']) {
      const lunar=key==='moon', radius=lunar ? bodies.moonRadius : 1;
      const center=bodies[key].position, other=bodies[lunar ? 'earth' : 'moon'].position;
      p.copy(center).applyMatrix4(camera.matrixWorldInverse);
      const depth=-p.z;
      const radiusPx=focalPx*radius/depth;
      if (depth<=0 || radiusPx>36) continue;
      if (occulted(camera.position,center,other,lunar ? 1 : bodies.moonRadius)) continue;
      p.applyMatrix4(camera.projectionMatrix);
      if (Math.abs(p.x)<=1 && Math.abs(p.y)<=1 && Math.abs(p.z)<=1) {
        this.bodyLabels.push({tag:bodyTags[key],x:(1+p.x)*width/2,y:(1-p.y)*height/2,radius:Math.max(6,radiusPx+2)});
      }
    }
    this.mesh.position.copy(camera.position);
    const vertices = this.geometry.attributes.position;
    const earth = bodies.earth.position, sun = bodies.light.position;
    this.screen.fill(NaN);
    let count=0, resolved=0;
    this.pickCount=0;
    this.material.blendSrc=physical ? THREE.OneFactor : THREE.SrcAlphaFactor;
    this.material.depthWrite=!physical;
    this.mesh.renderOrder=physical ? 1 : 0;
    const measureSignal=needsLabelSignal(this.visibility);
    for (let i=0; i<this.rows.length; i++) {
      if (!this.valid[i] || this.rows[i].hidden || (this.rows[i].stationMember && this.stationDuplicates.has(i))) continue;
      p.fromArray(this.positions,i*3);
      const behindBody=occulted(camera.position,p,earth,1) || occulted(camera.position,p,bodies.moon.position,bodies.moonRadius);
      if (!physical && behindBody) continue;
      p.applyMatrix4(camera.matrixWorldInverse);
      if (p.z >= 0) continue;
      const depth = -p.z;
      const diameter=this.diameters[i] || 3; // Display proxy when the catalog has no body diameter.
      const catalogDiameterPx=focalPx*diameter/(1000*RE_KM*depth);
      const displayDiameter=diameter*this.visibility.bodyScale;
      const projectedDiameter=catalogDiameterPx*this.visibility.bodyScale;
      const drawSphere=physical && projectedDiameter*this.pixelRatio>=1;
      if (behindBody && !drawSphere) continue;
      p.applyMatrix4(camera.projectionMatrix);
      const margin=haloSize>0 ? Math.max(projectedDiameter,haloExtent*Math.hypot(catalogDiameterPx*haloSize,1/this.pixelRatio)) :
        drawSphere ? projectedDiameter : 0;
      if (Math.abs(p.x)>1+margin/width || Math.abs(p.y)>1+margin/height || Math.abs(p.z)>1) continue;
      if (!behindBody && Math.abs(p.x)<=1 && Math.abs(p.y)<=1) {
        this.screen[2*i]=(p.x+1)*width/2;
        this.screen[2*i+1]=(1-p.y)*height/2;
        this.pickOrder[this.pickCount++]=i;
      }
      const j = 3*i;
      vertices.setXYZ(i,this.positions[j]-camera.position.x,this.positions[j+1]-camera.position.y,this.positions[j+2]-camera.position.z);
      let receivedLight=0, signal=0;
      if (physical || measureSignal) {
        const x=this.positions[j], y=this.positions[j+1], z=this.positions[j+2];
        receivedLight=reflectedLight(x,y,z,earth,sun);
        if (measureSignal) {
          const flux=diskFlux(receivedLight,diameter,x,y,z,camera.position);
          signal=flux>0 ? 1/(1+4e-14/flux) : 0;
        }
      }
      this.pixelDiameter.setX(i,physical ? projectedDiameter : markerSizePx);
      if (haloSize>0 && receivedLight>0) {
        this.halos.addBody(vertices.getX(i),vertices.getY(i),vertices.getZ(i),catalogDiameterPx*this.pixelRatio/2,receivedLight);
      }
      if (drawSphere) {
        const radius=displayDiameter/(2000*RE_KM);
        this.sphereTransform.makeScale(radius,radius,radius).setPosition(
          this.positions[j]-camera.position.x,this.positions[j+1]-camera.position.y,this.positions[j+2]-camera.position.z);
        this.spheres.setMatrixAt(resolved,this.sphereTransform);
        this.irradiance.setX(resolved++,receivedLight);
      } else {
        if (physical) this.reflection.setX(i,receivedLight);
        this.order.array[count++]=i;
      }
      if (measureSignal) this.signal[i]=signal*bodyExposure;
    }
    this.halos.finish();
    this.spheres.count=resolved;
    if (resolved) {
      for (const attribute of [this.spheres.instanceMatrix,this.irradiance]) {
        attribute.clearUpdateRanges();
        attribute.addUpdateRange(0,resolved*attribute.itemSize);
        attribute.needsUpdate=true;
      }
    }
    this.geometry.setDrawRange(0,count);
    rankMarkerLabels(this);
    vertices.needsUpdate = this.order.needsUpdate = this.pixelDiameter.needsUpdate = true;
    if (physical) this.reflection.needsUpdate=true;
  }
  draw(width, height, ratio, selected, hovered) {
    const ctx = this.ctx;
    if (this.labels.width !== Math.round(width*ratio) || this.labels.height !== Math.round(height*ratio)) {
      this.labels.width = Math.round(width*ratio); this.labels.height = Math.round(height*ratio);
    }
    ctx.setTransform(ratio,0,0,ratio,0,0); ctx.clearRect(0,0,width,height);
    drawMarkerLabels(this,ctx,width,height,selected,hovered);
  }
  pick(x,y) {
    const label = this.rects.find(r => r.id!==bodyTags.earth.id && r.left<=x && x<=r.right && r.top<=y && y<=r.bottom);
    if (label) return label.id;
    let best = 36, id = null;
    for (let j=0; j<this.pickCount; j++) {
      const i=this.pickOrder[j];
      const d = (this.screen[2*i]-x)**2 + (this.screen[2*i+1]-y)**2;
      if (d < best) { best = d; id = this.rows[i].id; }
    }
    return id;
  }
  dispose() {
    this.halos.dispose();
    this.geometry.dispose(); this.material.dispose();
    this.spheres.dispose(); this.spheres.geometry.dispose(); this.spheres.material.dispose();
  }
}
