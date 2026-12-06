import * as THREE from 'three';
import { sampleTrack, RE_KM } from '../states.js';
import { sunlightFraction } from '../solar.js';

const rad=Math.PI/180;
const a=6378.137, flattening=1/298.257223563, e2=flattening*(2-flattening);
export function geodeticSite(lat,lon,heightM=0) {
  if (!Number.isFinite(lat) || !Number.isFinite(lon) || Math.abs(lat)>90 || Math.abs(lon)>180)
    throw new RangeError('Latitude or longitude outside WGS84 bounds.');
  const phi=lat*rad, lambda=lon*rad, cp=Math.cos(phi), sp=Math.sin(phi), cl=Math.cos(lambda), sl=Math.sin(lambda);
  const n=a/Math.sqrt(1-e2*sp*sp);
  if (!Number.isFinite(heightM)) throw new RangeError('Invalid ellipsoid height.');
  const h=heightM/1000;
  return {lat,lon,heightM,position:[(n+h)*cp*cl,(n+h)*cp*sl,(n*(1-e2)+h)*sp],
    east:[-sl,cl,0],north:[-sp*cl,-sp*sl,cp],up:[cp*cl,cp*sl,sp]};
}

// Height along the WGS84 surface normal. The projection also works at either pole.
export function geodeticHeightKm(horizontal,polar) {
  let latitude=Math.atan2(polar,horizontal);
  for (let i=0;i<5;i++) {
    const sin=Math.sin(latitude);
    const normalRadius=a/Math.sqrt(1-e2*sin*sin);
    latitude=Math.atan2(polar+e2*normalRadius*sin,horizontal);
  }
  const sin=Math.sin(latitude);
  return horizontal*Math.cos(latitude)+polar*sin-a*Math.sqrt(1-e2*sin*sin);
}

export function lookAngles(site,x,y,z) {
  x-=site.position[0]; y-=site.position[1]; z-=site.position[2];
  const component = basis=>basis[0]*x+basis[1]*y+basis[2]*z;
  const e=component(site.east), n=component(site.north), u=component(site.up);
  return {azimuth:(Math.atan2(e,n)/rad+360)%360,elevation:Math.atan2(u,Math.hypot(e,n))/rad,range:Math.hypot(x,y,z)};
}

export function siteSunAngles(world,site) {
  const sun=new Float64Array(6), solar=new THREE.Vector3();
  const q=new THREE.Quaternion(), q0=q.clone(), q1=q.clone();
  return time=>{
    if (!world.sunTrack || !sampleTrack(world.sunTrack,time,sun)) return null;
    world.earthQuaternion(time,q,q0,q1).invert();
    solar.set(sun[0],sun[2],-sun[1]).applyQuaternion(q);
    return lookAngles(site,solar.x,-solar.z,solar.y);
  };
}

export function siteSunAltitude(world,site) {
  const angles=siteSunAngles(world,site);
  return time=>angles(time)?.elevation ?? null;
}

// Input states are geocentric ICRF. earthQuaternion maps Earth-fixed scene axes
// (X,Z,-Y) into inertial scene axes. Rotate back before applying the ENU basis.
export function groundObserver(catalog,target,site) {
  const state=new Float64Array(6), sun=new Float64Array(6);
  const q=new THREE.Quaternion(), q0=q.clone(), q1=q.clone(), r=new THREE.Vector3(), solar=r.clone();
  return (time,lighting=false) => {
    if (!catalog.stateAt(target,time,state)) return null;
    const world=catalog.world;
    world.earthQuaternion(time,q,q0,q1).invert();
    r.set(state[0],state[2],-state[1]).applyQuaternion(q);
    const angles=lookAngles(site,r.x,-r.z,r.y);
    if (!lighting) return angles;
    if (!world.sunTrack || !sampleTrack(world.sunTrack,time,sun)) return angles;
    solar.set(sun[0],sun[2],-sun[1]).applyQuaternion(q);
    angles.sunElevation=lookAngles(site,solar.x,-solar.z,solar.y).elevation;
    const vx=site.position[0]-r.x, vy=site.position[1]+r.z, vz=site.position[2]-r.y;
    solar.sub(r); angles.sunRange=solar.length();
    angles.cosPhase=Math.min(1,Math.max(-1,(solar.x*vx-solar.z*vy+solar.y*vz)/(angles.sunRange*angles.range)));
    angles.lit=sunlightFraction(state[0]/RE_KM,state[1]/RE_KM,state[2]/RE_KM,sun[0]/RE_KM,sun[1]/RE_KM,sun[2]/RE_KM);
    return angles;
  };
}

// Search each continuous arc independently. Rise/set are zero-elevation roots;
// null rise/set means the pass reaches the boundary of supplied data/search.
export async function findPass(elevationAt,intervals,stepMs,cancelled=()=>false) {
  const root=(lo,hi,ascending)=>{
    for (let i=0;i<24 && hi-lo>100;i++) {
      const mid=(lo+hi)/2, h=elevationAt(mid);
      if (h==null) return null;
      if ((h>0)===ascending) hi=mid; else lo=mid;
    }
    return (lo+hi)/2;
  };
  // A missing state is a coverage edge, not a horizon crossing. Refine
  // inward to the last/first evaluable instant before classifying the edge.
  function coverageEdge(lo,hi,entering) {
    while (hi-lo>50) {
      const mid=(lo+hi)/2;
      if (Number.isFinite(elevationAt(mid))===entering) hi=mid;else lo=mid;
    }
    return entering?hi:lo;
  }
  function peak(lo,hi) {
    for(let i=0;i<25 && hi-lo>100;i++) {
      const l=(2*lo+hi)/3, r=(lo+2*hi)/3;
      if ((elevationAt(l)??-90)>(elevationAt(r)??-90)) hi=r; else lo=l;
    }
    return (lo+hi)/2;
  }
  let slice=performance.now(), sampled=false;
  for (const [from,to] of intervals) {
    if (from>to) continue;
    let last=from, h0=elevationAt(from), preH=null, preT, rise=null, firstVisible=from, best=from, bestH=h0, active=h0!=null && h0>0;
    sampled ||= h0!=null;
    function result(end,set) {
      const begin=rise ?? firstVisible,lo=Math.max(begin,best-stepMs),hi=Math.min(end,best+stepMs);
      for (const t of [lo,peak(lo,hi),hi]) {
        const h=elevationAt(t);
        if (h!=null && h>bestH) {best=t;bestH=h;}
      }
      return {rise,set,begin,peak:best,elevation:bestH,end};
    }
    while (last<to) {
      if (cancelled()) return null;
      if (performance.now()-slice>6) { await new Promise(resolve=>setTimeout(resolve,0)); slice=performance.now(); }
      const t=Math.min(to,last+stepMs), h=elevationAt(t);
      sampled ||= h!=null;
      if (active && (h==null || h<=0)) {
        const end=h==null?coverageEdge(last,t,false):t;
        const set=h==null && elevationAt(end)>0?null:root(last,end,false);
        return result(set ?? end,set);
      }
      // Refine a below-horizon local maximum to detect short grazing passes.
      if (!active && preH!=null && h0!=null && h!=null && h0<=0 && preH<h0 && h<h0 && h<=0) {
        const top=peak(preT,t), topH=elevationAt(top);
        if (topH>0) {
          const rise=root(preT,top,true), set=root(top,t,false);
          return {rise,begin:rise ?? top,peak:top,elevation:topH,set,end:set ?? top};
        }
      }
      if (h!=null && h>0) {
        if (!active) {
          firstVisible=h0==null?coverageEdge(last,t,true):last;
          rise=h0==null && elevationAt(firstVisible)>0?null:root(firstVisible,t,true);
          active=true;best=t;bestH=h;
        }
        else if (h>bestH) { best=t; bestH=h; }
      }
      preH=h0; preT=last; last=t; h0=h;
    }
    if (active) return result(to,null);
  }
  return {none:true,sampled};
}

export function passIntervals(target,start,end) {
  if (!target.track) {
    const from=Math.max(start,target.sat?.earliestMs ?? start);
    return target.sat && from<=end?[[from,end]]:[];
  }
  const runs=[];
  for (const seg of target.track.segments) {
    const from=Math.max(start,seg.t0_ms+(seg.openStart?1:0)), to=Math.min(end,seg.t1_ms-(seg.openEnd?1:0));
    if (to<from) continue;
    const last=runs.at(-1);
    if (last && from<=last[1]+1 && seg.join!=='gap') last[1]=Math.max(last[1],to);
    else runs.push([from,to]);
  }
  return runs;
}
