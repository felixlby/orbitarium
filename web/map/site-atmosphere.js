import * as THREE from 'three';
import { RE_KM } from '../states.js';

// The back of each sphere bounds the pixels affected by a local light.
// Integrate only the air between the camera and the first opaque surface.
export function siteAirMaterial(color,shared) {
  return new THREE.ShaderMaterial({
    uniforms:{...shared,tint:{value:new THREE.Color(color)},strength:{value:1}},
    side:THREE.BackSide,transparent:true,depthTest:false,depthWrite:false,
    blending:THREE.CustomBlending,blendSrc:THREE.OneFactor,blendDst:THREE.OneFactor,
    blendSrcAlpha:THREE.ZeroFactor,blendDstAlpha:THREE.OneFactor,toneMapped:false,
    vertexShader:`
      varying vec3 center,offset,up;
      varying float radius;
      void main() {
        center=modelViewMatrix[3].xyz;
        radius=length(modelViewMatrix[0].xyz);
        up=normalize(modelViewMatrix[1].xyz);
        offset=mat3(modelViewMatrix)*position/radius;
        gl_Position=projectionMatrix*vec4(center+radius*offset,1.);
      }`,
    fragmentShader:`
      uniform sampler2D opaqueDepth;
      uniform vec2 viewport;
      uniform float logFar,strength;
      uniform vec3 tint;
      varying vec3 center,offset,up;
      varying float radius;
      void main() {
        vec3 ray=normalize(center+radius*offset);
        vec3 closest=offset-ray*dot(offset,ray);
        float halfChord=sqrt(max(0.,1.-dot(closest,closest)));
        float middle=dot(center,ray);
        float depth=texture2D(opaqueDepth,gl_FragCoord.xy/viewport).r;
        float opaque=(exp2(depth*logFar)-1.)/(-ray.z);
        float start=max(-halfChord,-middle/radius);
        float stop=min(halfChord,(opaque-middle)/radius);
        if (stop<=start) discard;
        float ds=(stop-start)/8.,light=0.;
        for (int i=0;i<8;i++) {
          vec3 p=closest+ray*(start+(float(i)+.5)*ds);
          float r2=dot(p,p),height=max(0.,dot(p,up))*radius;
          float density=exp(-height*${(RE_KM/8.5).toFixed(2)});
          light+=ds*density*exp(-4.*r2)*(1.-smoothstep(.65,1.,r2));
        }
        gl_FragColor=vec4(tint*strength*light,1.);
        #include <colorspace_fragment>
      }`
  });
}
