import * as THREE from 'three';
import { RE_KM } from '../states.js';
import { cameraSunlight } from './solar-glare.js';
import { shells, topKm, transmissionTable, lookupSize, aerosolKm, aerosolAlbedo, asymmetry, ozoneKm, rayleighKm, solarIrradiance } from './model.js';

const vec3 = values => 'vec3('+values.map(x=>x.toPrecision(10)).join(',')+')';
// Cartographic overlays blend color while retaining the surface illumination in alpha.
export const surfaceOverlayBlending = {
  blending:THREE.CustomBlending, blendSrc:THREE.SrcAlphaFactor, blendDst:THREE.OneMinusSrcAlphaFactor,
  blendSrcAlpha:THREE.ZeroFactor, blendDstAlpha:THREE.OneFactor,
};
function texture(data,width,height,type,filter) {
  const t=new THREE.DataTexture(data,width,height,THREE.RGBAFormat,type);
  t.minFilter=t.magFilter=filter;
  t.needsUpdate=true;
  return t;
}
function profileTexture() {
  const data=new Float32Array(8*shells.length);
  for (const [i,s] of shells.entries()) {
    data.set([s.hi,s.rayleigh,s.aerosol,s.ozone],4*i);
    data.set([...s.emission,s.lo],4*(shells.length+i));
  }
  return texture(data,shells.length,2,THREE.FloatType,THREE.NearestFilter);
}

// Composite in linear light: transmitted background + in-scattered sunlight + nightglow.
// Copy geometric depth back so foreground catalog overlays still test against the same bodies.
export class AtmospherePass {
  constructor(renderer) {
    const hdr=renderer.extensions.has('EXT_color_buffer_float');
    this.target=new THREE.WebGLRenderTarget(1,1,{type:hdr?THREE.HalfFloatType:THREE.UnsignedByteType,
      colorSpace:hdr?THREE.LinearSRGBColorSpace:THREE.SRGBColorSpace,
      minFilter:THREE.NearestFilter,magFilter:THREE.NearestFilter,depthBuffer:true});
    this.target.depthTexture=new THREE.DepthTexture(1,1,THREE.UnsignedIntType);
    this.clearColor=new THREE.Color();
    this.profiles=profileTexture();
    this.transmission=texture(transmissionTable(),lookupSize,lookupSize,THREE.UnsignedByteType,THREE.LinearFilter);
    this.scene=new THREE.Scene();
    this.screenCamera=new THREE.Camera();
    this.material=new THREE.ShaderMaterial({
      defines:hdr ? {} : {LDR_COMPOSITE:1},
      uniforms:{
        background:{value:this.target.texture}, depths:{value:this.target.depthTexture},
        profiles:{value:this.profiles}, sunlight:{value:this.transmission},
        eye:{value:new THREE.Vector3()}, sun:{value:new THREE.Vector3()},
        orientation:{value:new THREE.Matrix3()}, projectionScale:{value:new THREE.Vector2()},
        // A common display gain keeps the limb visible at the map's daylight exposure.
        logFar:{value:0}, nightGain:{value:6000},
        solarAngularRadius:{value:0.00465}, solarFlux:{value:1},
        lensDirection:{value:new THREE.Vector3()}, lensLight:{value:new THREE.Vector3()}, lensRadius:{value:0},
      },
      depthWrite:true,depthTest:true,depthFunc:THREE.AlwaysDepth,
      vertexShader:`varying vec2 ndc;
        void main(){ ndc=position.xy; gl_Position=vec4(position.xy,0.0,1.0); }`,
      fragmentShader:`
        uniform sampler2D background, depths, profiles, sunlight;
        uniform vec3 eye, sun;
        uniform vec3 lensDirection, lensLight;
        uniform float lensRadius;
        uniform mat3 orientation;
        uniform vec2 projectionScale;
        uniform float logFar, nightGain, solarAngularRadius, solarFlux;
        varying vec2 ndc;
        const float R=${RE_KM.toFixed(4)}, top=${topKm.toFixed(1)};
        const vec3 betaR=${vec3(rayleighKm)}, betaO=${vec3(ozoneKm)}, irradiance=${vec3(solarIrradiance)};
        const float betaA=${aerosolKm}, albedo=${aerosolAlbedo}, g=${asymmetry};
        const int count=${shells.length};
        vec3 incident(float h,float mu) {
          float horizon=-sqrt(max(0.0,h*(2.0*R+h)))/(R+h);
          float elevation=asin(clamp(mu,-1.0,1.0))-asin(horizon);
          float solarDisk=clamp(elevation/solarAngularRadius,-1.0,1.0);
          float visible=(acos(-solarDisk)+solarDisk*sqrt(max(0.0,1.0-solarDisk*solarDisk)))/3.14159265;
          vec2 uv=sqrt(clamp(vec2((mu-horizon)/(1.0-horizon),h/top),0.0,1.0));
          return visible*texture2D(sunlight,(uv*${lookupSize-1}.0+0.5)/${lookupSize}.0).rgb;
        }
        vec3 exposeBeam(vec3 beam,float disk) {
          return mix(beam,1.0-exp(-18.0*beam),disk);
        }
        vec3 integrate(vec3 base,float disk,vec3 ray,float stop,out vec3 trans,out vec3 airLight) {
          trans=vec3(1.0);
          airLight=vec3(0.0);
          float center=-dot(eye,ray);
          vec3 nearest=cross(ray,cross(eye,ray));
          float impact=length(nearest);
          if(impact>=R+top || (center<0.0 && length(eye)>R+top)) return exposeBeam(base,disk);
          // Ray coordinate is signed distance from closest approach, in km.
          float start=-center, end=min(stop-center,sqrt(max(0.0,(R+top-impact)*(R+top+impact))));
          if(impact<R && center>0.0) end=min(end,-sqrt(max(0.0,(R-impact)*(R+impact))));
          if(end<=start) return exposeBeam(base,disk);
          float mu=dot(ray,sun);
          float phaseR=0.05968310366*(1.0+mu*mu);
          float phaseA=(1.0-g*g)/(12.56637061*pow(1.0+g*g-2.0*g*mu,1.5));
          vec3 scattered=vec3(0.0), glow=vec3(0.0);
          for(int leg=0;leg<2;leg++) {
            if((leg==0 && start>=0.0)||(leg==1 && end<=0.0)) continue;
            for(int j=0;j<count;j++) {
              int i=leg==0 ? count-1-j : j;
              vec4 layer=texelFetch(profiles,ivec2(i,0),0);
              float outer=R+layer.x;
              if(outer<=impact) continue;
              vec4 emission=texelFetch(profiles,ivec2(i,1),0);
              float inner=R+emission.w;
              float b=sqrt((outer-impact)*(outer+impact));
              float a=sqrt(max(0.0,(inner-impact)*(inner+impact)));
              float from=max(start,leg==0?-b:a), to=min(end,leg==0?-a:b);
              if(to<=from) continue;
              float ds=to-from;
              vec3 mid=nearest+ray*(0.5*(from+to));
              float radius=length(mid), solarCos=dot(mid,sun)/radius;
              vec3 tau=(betaR*layer.y+vec3(betaA*layer.z)+betaO*layer.w)*ds;
              vec3 through=exp(-tau);
              vec3 meanT=mix((1.0-through)/max(tau,vec3(1e-8)),1.0-0.5*tau,lessThan(tau,vec3(0.001)));
              vec3 weight=trans*meanT*ds;
              if(layer.x<=130.0) scattered+=weight*incident(max(0.0,radius-R),solarCos)*irradiance*
                (betaR*layer.y*phaseR+vec3(betaA*albedo*layer.z*phaseA));
              float night=1.0-smoothstep(-0.208,0.0,solarCos);
              glow+=weight*emission.rgb*night;
              trans*=through;
            }
          }
          airLight=solarFlux*scattered+max(glow,vec3(0.0));
          return exposeBeam(base*trans,disk)+4.0*solarFlux*scattered+nightGain*max(glow,vec3(0.0));
        }
        void main(){
          vec2 uv=0.5*(ndc+1.0);
          float depth=texture2D(depths,uv).r;
          vec3 view=normalize(vec3(ndc*projectionScale,-1.0));
          float stop=(exp2(depth*logFar)-1.0)*R/(-view.z);
          vec3 ray=orientation*view;
          vec4 source=texture2D(background,uv);
          float disk=lensRadius>0.0 && depth<1.0 ? 1.0-step(0.49,source.a) : 0.0;
          vec3 trans,airLight;
          vec3 result=integrate(source.rgb,disk,ray,stop,trans,airLight);
          vec3 glare=vec3(0.0);
          if(lensRadius>0.0) {
            float r=length(ray-lensDirection)/lensRadius;
            // Optical glare follows the transmitted disk flux and vanishes in total eclipse.
            // Two finite-energy optical scatter profiles with continuous wings.
            float halo=3.2*pow(1.0+0.17*r*r,-1.5)+0.12*pow(1.0+0.012*r*r,-1.6);
            glare=pow(lensLight,vec3(0.45))*vec3(1.0,0.96,0.90)*halo;
            #ifdef LDR_COMPOSITE
              result+=(1.0-clamp(result,0.0,1.0))*(1.0-exp(-glare));
            #else
              result+=glare;
            #endif
          }
          // Surface materials encode illumination in [0.5,0.95]; ordinary sky
          // uses 1 and the solar disk uses 0. RGB is only for displaying the scene.
          vec3 weights=vec3(0.2126,0.7152,0.0722);
          float surface=(depth<1.0 && source.a>=0.49 && source.a<0.97)
            ? clamp((source.a-0.5)/0.45,0.0,1.0) : 0.0;
          float illumination=dot(trans*(surface+disk*solarFlux)+airLight+glare,weights);
          gl_FragColor=vec4(result,clamp(illumination,0.0,1.0));
          gl_FragDepth=depth;
          #include <colorspace_fragment>
        }`,
    });
    this.quad=new THREE.Mesh(new THREE.PlaneGeometry(2,2),this.material);
    this.quad.frustumCulled=false; this.scene.add(this.quad);
  }
  // Reuse the integrated Earth and sky between body updates at a stationary camera.
  drawCached(renderer,camera,bodies,refresh,drawBackground) {
    if (!this.cache) {
      // Keep radiance linear through the overlay pass. The opaque target is
      // reused as the composition buffer once color and depth have been cached.
      this.cache = new THREE.WebGLRenderTarget(1,1,{type:this.target.texture.type,colorSpace:this.target.texture.colorSpace,
        minFilter:THREE.NearestFilter,magFilter:THREE.NearestFilter});
      this.cache.depthTexture=new THREE.DepthTexture(1,1,THREE.UnsignedIntType);
      if (renderer.getContext().getContextAttributes().antialias) {
        this.target.samples=Math.min(2,renderer.capabilities.maxSamples);
      }
      this.output = new THREE.ShaderMaterial({
        uniforms:{radiance:{value:this.target.texture}},depthTest:false,depthWrite:false,
        vertexShader:this.material.vertexShader,
        fragmentShader:`varying vec2 ndc;
          uniform sampler2D radiance;
          void main() {
            vec3 light=texture2D(radiance,0.5*(ndc+1.0)).rgb;
            // A smooth highlight shoulder preserves hue and midtone exposure.
            float peak=max(light.r,max(light.g,light.b));
            if(peak>0.72) light*=(1.0-0.28*exp(-(peak-0.72)/0.28))/peak;
            gl_FragColor=vec4(light,1.0);
            #include <colorspace_fragment>
            // Stable, sub-code-value dither at the final display quantization.
            float noise=fract(52.9829189*fract(dot(gl_FragCoord.xy,vec2(.06711056,.00583715))))-.5;
            gl_FragColor.rgb+=noise/255.0;
          }`,
      });
      this.copy = new THREE.ShaderMaterial({
        uniforms:{colorMap:{value:this.cache.texture},depthMap:{value:this.cache.depthTexture}},
        depthTest:true,depthWrite:true,depthFunc:THREE.AlwaysDepth,
        vertexShader:this.material.vertexShader,
        fragmentShader:`varying vec2 ndc;
          uniform sampler2D colorMap, depthMap;
          void main() {
            vec2 uv=0.5*(ndc+1.0);
            gl_FragColor=vec4(texture2D(colorMap,uv).rgb,1.0);
            gl_FragDepth=texture2D(depthMap,uv).r;
            #include <colorspace_fragment>
          }`,
      });
      refresh = true;
    }
    if (refresh) {
      const {width,height} = renderer.domElement;
      this.cache.setSize(width,height);
      this.begin(renderer,width,height);
      drawBackground();
      this.quad.material = this.material;
      this.finish(renderer,camera,bodies,this.cache);
    }
    renderer.setRenderTarget(this.target);
    this.quad.material = this.copy;
    renderer.render(this.scene,this.screenCamera);
    this.quad.material = this.material;
  }
  present(renderer) {
    renderer.setRenderTarget(null);
    this.quad.material=this.output;
    renderer.render(this.scene,this.screenCamera);
    this.quad.material=this.material;
  }
  applySurfaceLighting(material,{atmosphere}) {
    const previous = material.onBeforeCompile;
    const key = material.customProgramCacheKey();
    material.onBeforeCompile = (shader,renderer) => {
      previous.call(material,shader,renderer);
      if (atmosphere) {
        shader.uniforms.solarTransmittance = {value:this.transmission};
        shader.fragmentShader = 'uniform sampler2D solarTransmittance;\n' + shader.fragmentShader.replace('#include <lights_fragment_end>', `
        #include <lights_fragment_end>
        #if NUM_DIR_LIGHTS > 0
          float sunMu = clamp(dot(normal,directionalLights[0].direction),0.0,1.0);
          vec2 uvSun = (vec2(sqrt(sunMu),0.0)*${lookupSize-1}.0+0.5)/${lookupSize}.0;
          vec3 solarT = texture2D(solarTransmittance,uvSun).rgb;
          reflectedLight.directDiffuse *= solarT;
          reflectedLight.directSpecular *= solarT;
        #endif`);
      }
      shader.fragmentShader=shader.fragmentShader.replace('#include <opaque_fragment>', `
        #include <opaque_fragment>
        // The night-lights atlas has a blue terrain base underneath its warm city lights.
        vec3 emission=min(totalEmissiveRadiance,vec3(max(totalEmissiveRadiance.r,totalEmissiveRadiance.g)));
        vec3 weights=vec3(0.2126,0.7152,0.0722);
        float illumination=dot(emission,weights);
        #if NUM_DIR_LIGHTS > 0
          // The map's directional light is 2.3 at 1 AU. Incidence and
          // atmospheric transmission are independent of the diffuse atlas.
          vec3 beam=directionalLights[0].color/2.3;
          illumination+=dot(beam${atmosphere ? '*solarT' : ''},weights)*max(0.0,dot(normal,directionalLights[0].direction));
        #endif
        gl_FragColor.a=0.5+0.45*clamp(illumination,0.0,1.0);`);
    };
    material.customProgramCacheKey = () => key + (atmosphere ? '-ground-illumination' : '-surface-illumination');
    material.needsUpdate=true;
  }
  begin(renderer,width,height) {
    this.target.setSize(width,height);
    renderer.setRenderTarget(this.target);
    renderer.setClearColor(renderer.getClearColor(this.clearColor),renderer.getClearAlpha());
  }
  finish(renderer,camera,bodies,output=null) {
    const u=this.material.uniforms;
    u.eye.value.copy(camera.position).sub(bodies.earth.position).multiplyScalar(RE_KM);
    u.sun.value.copy(bodies.light.position).sub(bodies.light.target.position).normalize();
    u.solarAngularRadius.value=bodies.solarAngularRadius ?? 0.00465;
    u.solarFlux.value=bodies.solarIrradianceScale ?? 1;
    u.lensRadius.value=bodies.solarAngularRadius && bodies.moon ?
      cameraSunlight(camera,bodies,u.lensDirection.value,u.lensLight.value) : 0;
    u.orientation.value.setFromMatrix4(camera.matrixWorld);
    u.projectionScale.value.set(1/camera.projectionMatrix.elements[0],1/camera.projectionMatrix.elements[5]);
    u.logFar.value=Math.log2(camera.far+1);
    renderer.setRenderTarget(output);
    renderer.render(this.scene,this.screenCamera);
  }
  dispose() {
    this.cache?.dispose(); this.copy?.dispose(); this.output?.dispose();
    this.target.dispose(); this.profiles.dispose(); this.transmission.dispose();
    this.quad.geometry.dispose(); this.material.dispose();
  }
}
