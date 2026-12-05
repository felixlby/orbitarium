import * as THREE from 'three';
import { decode } from '../loader.js';
import { skyDirection, unpackStars } from '../sky.js';

export const defaultSkyAppearance = Object.freeze({starSize:1, starBrightness:1, milkyWayBrightness:1});

export function changeSkyAppearance(current,settings) {
  if (!settings || typeof settings !== 'object' || Array.isArray(settings)) throw new TypeError('Expected sky appearance settings.');
  for (const [key,value] of Object.entries(settings)) {
    if (!Object.hasOwn(defaultSkyAppearance,key)) throw new TypeError('Unknown sky setting: '+key);
    if (!Number.isFinite(value) || value<0 || value>4) throw new RangeError(key+' must be between 0 and 4.');
  }
  return Object.freeze({...current,...settings});
}

// Display chromaticities for representative Johnson B-V indices, interpolated in linear RGB.
const palette = [[-0.3,0xb4caff],[0,0xe3ebff],[0.65,0xfff4de],[1.4,0xffcf9f],[2,0xffac80]]
  .map(([index,hex])=>[index,new THREE.Color(hex)]);

export function starColor(index,color) {
  if (index===-32768) return color.setRGB(1,1,1);
  const bv=THREE.MathUtils.clamp(index/1000,palette[0][0],palette.at(-1)[0]);
  const hi=palette.findIndex(([v])=>v>=bv);
  if (hi===0) return color.copy(palette[0][1]);
  const [v,left]=palette[hi-1], [w,right]=palette[hi];
  return color.copy(left).lerp(right,(bv-v)/(w-v));
}

export function catalogStars(catalog) {
  const rows=unpackStars(catalog), bv=decode(catalog.bv,'i16');
  const positions=new Float32Array(3*rows.length), colors=new Float32Array(positions.length);
  const magnitudes=new Float32Array(rows.length), color=new THREE.Color();
  for (const [i,[ra,dec,mag]] of rows.entries()) {
    skyDirection(ra,dec).toArray(positions,3*i);
    magnitudes[i]=mag;
    starColor(bv[i],color);
    const luminance=color.r*0.2126+color.g*0.7152+color.b*0.0722;
    color.multiplyScalar(1/luminance).toArray(colors,3*i);
  }
  const geometry=new THREE.BufferGeometry();
  geometry.setAttribute('position',new THREE.BufferAttribute(positions,3));
  geometry.setAttribute('tint',new THREE.BufferAttribute(colors,3));
  geometry.setAttribute('magnitude',new THREE.BufferAttribute(magnitudes,1));
  const material=new THREE.ShaderMaterial({
    uniforms:{pixelRatio:{value:1}, viewport:{value:new THREE.Vector2()},starSize:{value:1},starBrightness:{value:1}},
    transparent:true, blending:THREE.AdditiveBlending,depthTest:false,depthWrite:false,toneMapped:false,
    vertexShader:`attribute float magnitude;
      attribute vec3 tint;
      uniform vec2 viewport;
      uniform float pixelRatio,starSize,starBrightness;
      varying float sigma;
      varying vec2 center;
      varying vec3 intensity;
      void main(){
        // Directions at infinity rotate with the camera and have no translational parallax.
        gl_Position=projectionMatrix*vec4(mat3(viewMatrix)*mat3(modelMatrix)*position,1.0);
        center=(0.5*gl_Position.xy/gl_Position.w+0.5)*viewport;
        sigma=max(0.36,(0.34+0.075*max(0.0,6.0-magnitude))*starSize*pixelRatio);
        gl_PointSize=ceil(9.0*sigma+2.0);
        // Compress the magnitude range for a daylight-exposed orbital map.
        intensity=tint*starBrightness*min(1.1,0.38*pow(10.0,-0.19*(magnitude-1.0)));
      }`,
    fragmentShader:`varying float sigma;
      varying vec2 center;
      varying vec3 intensity;
      void main(){
        vec2 offset=(gl_FragCoord.xy-center)/sigma;
        float r2=dot(offset,offset);
        gl_FragColor=vec4(intensity*exp(-0.5*r2)*(1.0-smoothstep(12.25,20.25,r2)),1.0);
        #include <colorspace_fragment>
      }`,
  });
  const points=new THREE.Points(geometry,material);
  points.frustumCulled=false;
  points.renderOrder=1;
  return points;
}
