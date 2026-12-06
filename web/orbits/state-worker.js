import { sampleWindow, samplePositionWindow, positionKnots } from './state-window.js';
import { twoline2satrec } from 'satellite.js';
import { World } from '../model.js';
import { sampleInertial } from './tle.js';
import { earliestTleTime } from './tle-loader.js';

let satellites, world, current;
self.onmessage = async ({data}) => {
  if (data.cancel != null) {
    if (current?.id===data.cancel) current=null;
    return;
  }
  if (data.lines) {
    satellites = data.lines.map(record=>Array.isArray(record)
      ? {satrec:twoline2satrec(...record),earliestMs:earliestTleTime(record[0])} : record);
    world = {quat:data.quat,earthQuaternion:World.prototype.earthQuaternion};
  }
  current=data;
  const {start,end,id} = data, snapshot=start===end;
  const stride=data.stride;
  const rv=new Float64Array(satellites.length*stride), direct=new Uint8Array(snapshot ? 0 : satellites.length);
  let first=0;
  for (let i=0;i<satellites.length;i+=256) {
    const stop=Math.min(i+256,satellites.length);
    if (snapshot) {
      const jd=start/86400000+2440587.5;
      for (let j=i;j<stop;j++) if (!sampleInertial(satellites[j],world,start,jd,rv,3*j,false)) rv[3*j]=NaN;
      if (stop-first>=1024 || stop===satellites.length) {
        const positions=rv.slice(3*first,3*stop);
        self.postMessage({id,first,positions,done:stop===satellites.length},[positions.buffer]);
        first=stop;
      }
    } else {
      const sample=stride===positionKnots*3 ? samplePositionWindow : sampleWindow;
      const part=sample(satellites.slice(i,stop),world,start,end);
      rv.set(part.rv,i*stride); direct.set(part.direct,i);
    }
    if (data.reportProgress) self.postMessage({id,prepared:stop-i});
    if (stop<satellites.length) {
      await new Promise(resolve=>setTimeout(resolve,0));
      if (current!==data) { self.postMessage({id,cancelled:true}); return; }
    }
  }
  if (!snapshot) self.postMessage({id,rv,direct},[rv.buffer,direct.buffer]);
};
