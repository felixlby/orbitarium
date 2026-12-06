import * as THREE from 'three';
import { isDashedTrail, trailDashPx, trailGapPx } from './orbit-settings.js';

export const trailLookaheadMs = 30000;

function bound(times,t,afterEqual=false) {
  let low=0, high=times.length;
  while (low<high) {
    const mid=(low+high)>>>1;
    if (times[mid]<t || (afterEqual && times[mid]===t)) low=mid+1; else high=mid;
  }
  return low;
}

export class MapTrail extends THREE.Line {
  constructor({points,times,future},color,anchor,pattern='forecast') {
    const geometry = new THREE.BufferGeometry();
    const style = {color,transparent:true,opacity:.94,depthWrite:false};
    const dashed=isDashedTrail(pattern,future);
    super(geometry,dashed ? new THREE.LineDashedMaterial(style) : new THREE.LineBasicMaterial(style));
    this.position.copy(anchor);
    this.frustumCulled=false;
    this.times=times; this.future=future;
    this.samples=Float64Array.from(points,(v,k)=>v-anchor.getComponent(k%3));
    this.vertices=new THREE.Float32BufferAttribute(this.samples,3).setUsage(THREE.DynamicDrawUsage);
    geometry.setAttribute('position',this.vertices);
    this.edges=[];
    if (dashed) {
      this.computeLineDistances();
      this.distances=this.geometry.attributes.lineDistance;
      this.originalDistances=this.distances.array.slice();
      const phase=this.phase={value:0};
      this.material.onBeforeCompile=shader=>{
        shader.uniforms.startDistance=phase;
        shader.vertexShader='uniform float startDistance;\n'+shader.vertexShader.replace('scale * lineDistance','scale * (lineDistance - startDistance)');
      };
    }
  }
  update(time,span,head,pixel) {
    const ts=this.times, last=ts.length-1;
    const from=Math.max(ts[0],this.future ? time : time-span.past*1000);
    const to=Math.min(ts[last],this.future ? time+span.future*1000 : time);
    this.visible=to>from;
    if (!this.visible) return;
    const first=Math.max(0,bound(ts,from,true)-1), end=bound(ts,to);
    const write=(i,left,right,t)=>{
      const u=right===left ? 0 : (t-ts[left])/(ts[right]-ts[left]);
      // Preserve one-sided endpoint states at a change of orbit solution.
      const atHead=t===time && t>ts[0] && t<ts[last];
      for (let k=0;k<3;k++) {
        const a=this.samples[3*left+k], b=this.samples[3*right+k];
        this.vertices.array[3*i+k]=atHead ? head.getComponent(k)-this.position.getComponent(k) : a+(b-a)*u;
      }
      this.vertices.addUpdateRange(3*i,3);
      if (this.distances) {
        const d=this.originalDistances;
        this.distances.setX(i,d[left]+(d[right]-d[left])*u);
        this.distances.addUpdateRange(i,1);
      }
    };
    for (const i of this.edges) if (i!==first && i!==end) write(i,i,i,ts[i]);
    write(first,first,Math.min(first+1,last),from);
    write(end,Math.max(end-1,0),end,to);
    this.edges[0]=first; this.edges[1]=end;
    this.vertices.needsUpdate=true;
    this.geometry.setDrawRange(first,end-first+1);
    if (this.distances) {
      this.distances.needsUpdate=true;
      this.phase.value=this.distances.getX(first);
      this.material.dashSize=trailDashPx*pixel; this.material.gapSize=trailGapPx*pixel;
    }
  }
}
