import * as THREE from 'three';
import { sampleTrack } from '../states.js';
import { footprintRing } from './ground-projection.js';

const rad=Math.PI/180;
const twilight=Math.sin(-18*rad);

// A clear-sky cartographic tint that reaches its full depth at astronomical night.
export function nightOpacity(sinElevation) {
  const f=Math.max(0,Math.min(1,sinElevation/twilight));
  return Math.round(202*f*f*(3-2*f));
}

export function groundSunlight() {
  const tile=document.createElement('canvas');tile.width=720;tile.height=360;
  const ctx=tile.getContext('2d'),pixels=ctx.createImageData(tile.width,tile.height);
  const cosLon=new Float64Array(tile.width);
  const state=new Float64Array(6),sun=new THREE.Vector3(),q=new THREE.Quaternion(),q0=q.clone(),q1=q.clone();
  const ring=new Float64Array(720*3);
  let previous,second,result;
  return (world,time)=>{
    const epoch=Math.floor(time/1000);
    if (world===previous && epoch===second) return result;
    previous=world;second=epoch;result=null;
    if (!world?.sunTrack || !sampleTrack(world.sunTrack,time,state)) return null;
    world.earthQuaternion(time,q,q0,q1).invert();
    sun.set(state[0],state[2],-state[1]).applyQuaternion(q);
    footprintRing(sun.x,sun.y,sun.z,ring);
    const lon=Math.atan2(-sun.z,sun.x),lat=Math.atan2(sun.y,Math.hypot(sun.x,sun.z));
    const sinDec=Math.sin(lat),cosDec=Math.cos(lat);
    for (let x=0;x<tile.width;x++) cosLon[x]=Math.cos(((x+.5)*360/tile.width-180)*rad-lon);
    for (let y=0,i=0;y<tile.height;y++) {
      const phi=(90-(y+.5)*180/tile.height)*rad,north=Math.sin(phi)*sinDec,equator=Math.cos(phi)*cosDec;
      for (let x=0;x<tile.width;x++,i+=4) {
        pixels.data[i]=5;pixels.data[i+1]=12;pixels.data[i+2]=32;
        pixels.data[i+3]=nightOpacity(north+equator*cosLon[x]);
      }
    }
    ctx.putImageData(pixels,0,0);
    result={tile,ring,lon:lon/rad,lat:lat/rad};
    return result;
  };
}
