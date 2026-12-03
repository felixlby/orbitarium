import * as THREE from 'three';
import { sunRadius } from '../solar.js';

export function photosphere() {
  const material = new THREE.ShaderMaterial({
    vertexShader: `
      #include <common>
      #include <logdepthbuf_pars_vertex>
      varying vec3 surfaceNormal, toEye;
      void main() {
        vec4 mv = modelViewMatrix * vec4(position, 1.0);
        surfaceNormal = normalMatrix * normal;
        toEye = -mv.xyz;
        gl_Position = projectionMatrix * mv;
        #include <logdepthbuf_vertex>
      }`,
    fragmentShader: `
      #include <logdepthbuf_pars_fragment>
      varying vec3 surfaceNormal, toEye;
      void main() {
        #include <logdepthbuf_fragment>
        float mu = clamp(dot(normalize(surfaceNormal), normalize(toEye)), 0.0, 1.0);
        // Approximate broadband limb darkening at the map's fixed exposure.
        // The opaque pass reserves alpha zero for direct photospheric radiance.
        gl_FragColor = vec4(vec3(1.0,0.99,0.97) * (0.4 + 0.6*mu), 0.0);
        #include <colorspace_fragment>
      }`,
  });
  return new THREE.Mesh(new THREE.SphereGeometry(sunRadius,96,48),material);
}
