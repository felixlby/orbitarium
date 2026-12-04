import * as THREE from 'three';
import { catalogStars } from './catalog-stars.js';

// NASA's celestial plate carree atlas puts RA 0h at the center, increasing leftward.
export class CelestialBackground {
  constructor(image, renderer, stars) {
    const atlas = new THREE.Texture(image);
    atlas.colorSpace = THREE.SRGBColorSpace;
    atlas.wrapS = THREE.RepeatWrapping;
    atlas.anisotropy = Math.min(8,renderer.capabilities.getMaxAnisotropy());
    atlas.needsUpdate = true;
    this.uniforms = {
      atlas:{value:atlas},
      milkyWayBrightness:{value:1},
      worldFromView:{value:new THREE.Matrix3()},
      rayScale:{value:new THREE.Vector2()},
    };
    const material = new THREE.ShaderMaterial({
      uniforms:this.uniforms, depthWrite:false, depthTest:false, toneMapped:false,
      vertexShader:`varying vec2 screen;
        void main() {
          screen = position.xy;
          gl_Position = vec4(screen, 0.0, 1.0);
        }`,
      fragmentShader:`uniform sampler2D atlas;
        uniform mat3 worldFromView;
        uniform float milkyWayBrightness;
        uniform vec2 rayScale;
        varying vec2 screen;
        const float pi = 3.14159265359;
        vec2 atlasUV(vec3 d) {
          float r = length(d.xz);
          float lon = r > 1e-7 ? atan(d.z,d.x) : 0.0;
          return vec2(0.5 + lon/(2.0*pi), 0.5 + atan(d.y,r)/pi);
        }
        void main() {
          vec3 d = normalize(worldFromView * vec3(screen * rayScale, -1.0));
          vec2 uv = atlasUV(d);
          // Adjacent rays across the 12h meridian are neighbors for mip filtering too.
          vec2 dx = dFdx(uv), dy = dFdy(uv);
          dx.x -= floor(dx.x + 0.5);
          dy.x -= floor(dy.x + 0.5);
          vec3 rgb = textureGrad(atlas, uv, dx, dy).rgb;
          // At a pole longitude is singular. Integrate the pixel in ray space instead.
          vec3 rayDx=dFdx(d), rayDy=dFdy(d);
          float polarWeight=1.0-smoothstep(0.06,0.14,length(d.xz));
          if (polarWeight>0.0) {
            float lod=log2(max(1.0,0.5*float(textureSize(atlas,0).y)/pi*max(length(rayDx),length(rayDy))));
            vec3 sum=vec3(0.0);
            for (int j=0;j<2;j++) for (int i=0;i<2;i++) {
              vec3 subray=normalize(d+(float(i)-0.5)*0.5*rayDx+(float(j)-0.5)*0.5*rayDy);
              sum+=textureLod(atlas,atlasUV(subray),lod).rgb;
            }
            rgb=mix(rgb,0.25*sum,polarWeight);
          }
          float luminance = dot(rgb, vec3(0.2126, 0.7152, 0.0722));
          gl_FragColor = vec4(milkyWayBrightness * 0.70 * rgb * pow(luminance,0.025), 1.0);
          #include <colorspace_fragment>
        }`,
    });
    // A single triangle covers the viewport; celestial directions have no mesh edges.
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position',new THREE.Float32BufferAttribute([-1,-1,0,3,-1,0,-1,3,0],3));
    const sky = new THREE.Mesh(geometry,material);
    sky.frustumCulled = false;
    this.scene = new THREE.Scene();
    this.scene.add(sky);
    this.fromFrame = new THREE.Matrix3();
    this.rotationMatrix = new THREE.Matrix4();
    if (stars) this.setStars(stars);
  }
  setStars(catalog) {
    const stars=catalogStars(catalog);
    if (this.stars) {
      this.scene.remove(this.stars);
      this.stars.geometry.dispose(); this.stars.material.dispose();
    }
    this.stars=stars; this.scene.add(stars);
  }
  setAppearance({starSize,starBrightness,milkyWayBrightness}) {
    this.uniforms.milkyWayBrightness.value=milkyWayBrightness;
    if (this.stars) {
      this.stars.material.uniforms.starSize.value=starSize;
      this.stars.material.uniforms.starBrightness.value=starBrightness;
      this.stars.visible=starSize>0 && starBrightness>0;
    }
  }
  setFrame(rotation) {
    const [a,b,c,d,e,f,g,h,i] = rotation;
    this.fromFrame.set(a,d,g,b,e,h,c,f,i);
    if (this.stars) {
      this.rotationMatrix.set(a,b,c,0,d,e,f,0,g,h,i,0,0,0,0,1);
      this.stars.quaternion.setFromRotationMatrix(this.rotationMatrix);
    }
  }
  render(renderer,camera) {
    if (this.stars) {
      const u=this.stars.material.uniforms;
      u.pixelRatio.value=renderer.getPixelRatio();
      renderer.getDrawingBufferSize(u.viewport.value);
    }
    this.uniforms.worldFromView.value.setFromMatrix4(camera.matrixWorld).premultiply(this.fromFrame);
    this.uniforms.rayScale.value.set(1/camera.projectionMatrix.elements[0],1/camera.projectionMatrix.elements[5]);
    renderer.render(this.scene,camera);
  }
}
