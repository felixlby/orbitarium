import * as THREE from 'three';

// A narrow Gaussian core and a weaker, wider scattering component form the halo.
// Draw all projected spheres in one pass. The small pixel filter preserves
// the integrated glow when the sphere is smaller than a screen pixel.
export const haloExtent = 8; // projected standard deviations
const coreWeight=.94, coreFalloff=.27, wingFalloff=.09;
export function haloProfile(r2) {
  const t=Math.max(0,Math.min(1,(r2-36)/28));
  return (coreWeight*Math.exp(-coreFalloff*r2)+(1-coreWeight)*Math.exp(-wingFalloff*r2))*(1-t*t*(3-2*t));
}

export class SatelliteHalos extends THREE.Mesh {
  constructor(capacity) {
    const geometry=new THREE.InstancedBufferGeometry();
    geometry.setAttribute('position',new THREE.Float32BufferAttribute([-1,-1,0, 1,-1,0, 1,1,0, -1,1,0],3));
    geometry.setIndex([0,1,2,0,2,3]);
    const instances=new THREE.InstancedInterleavedBuffer(new Float32Array(capacity*5),5,1).setUsage(THREE.DynamicDrawUsage);
    geometry.setAttribute('center',new THREE.InterleavedBufferAttribute(instances,3,0));
    geometry.setAttribute('bodyAndLight',new THREE.InterleavedBufferAttribute(instances,2,3));
    geometry.instanceCount=0;
    const material=new THREE.ShaderMaterial({
      uniforms:{viewport:{value:new THREE.Vector2(1,1)},haloSize:{value:0},haloBrightness:{value:1}},
      transparent:true,depthTest:true,depthWrite:false,blending:THREE.AdditiveBlending,
      vertexShader:`
        #include <common>
        #include <logdepthbuf_pars_vertex>
        attribute vec3 center;
        attribute vec2 bodyAndLight;
        uniform vec2 viewport;
        uniform float haloSize, haloBrightness;
        varying vec2 radial;
        varying float peak;
        void main() {
          vec4 mvPosition=modelViewMatrix*vec4(center,1.0);
          gl_Position=projectionMatrix*mvPosition;
          float sigma=bodyAndLight.x*haloSize;
          float variance=sigma*sigma+0.25;
          radial=${haloExtent.toFixed(1)}*position.xy;
          gl_Position.xy+=radial*sqrt(variance)*2.0/viewport*gl_Position.w;
          peak=0.24*haloBrightness*bodyAndLight.y*sigma*sigma/variance;
          #include <logdepthbuf_vertex>
        }`,
      fragmentShader:`
        #include <common>
        #include <logdepthbuf_pars_fragment>
        varying vec2 radial;
        varying float peak;
        void main() {
          float r2=dot(radial,radial);
          if (r2>=${(haloExtent**2).toFixed(1)}) discard;
          #include <logdepthbuf_fragment>
          float profile=${coreWeight}*exp(-${coreFalloff}*r2)+${(1-coreWeight).toFixed(2)}*exp(-${wingFalloff}*r2);
          float glow=sqrt(peak)*profile*(1.0-smoothstep(36.0,64.0,r2));
          gl_FragColor=vec4(vec3(glow),1.0);
          #include <colorspace_fragment>
        }`,
    });
    super(geometry,material);
    this.instances=instances;
    this.frustumCulled=false;
    this.renderOrder=2;
  }

  begin(size,width,height,brightness=1) {
    this.material.uniforms.haloBrightness.value=brightness;
    this.visible=size>0;
    this.geometry.instanceCount=0;
    this.material.uniforms.haloSize.value=size;
    this.material.uniforms.viewport.value.set(width,height);
  }

  addBody(x,y,z,radiusPx,reflectedLight) {
    const index=this.geometry.instanceCount++;
    const offset=index*this.instances.stride;
    this.instances.array[offset]=x;
    this.instances.array[offset+1]=y;
    this.instances.array[offset+2]=z;
    this.instances.array[offset+3]=radiusPx;
    this.instances.array[offset+4]=reflectedLight;
  }

  finish() {
    const count=this.geometry.instanceCount;
    if (!count) { this.visible=false; return; }
    this.instances.clearUpdateRanges();
    this.instances.addUpdateRange(0,count*this.instances.stride);
    this.instances.needsUpdate=true;
  }

  dispose() {
    this.geometry.dispose();
    this.material.dispose();
  }
}
