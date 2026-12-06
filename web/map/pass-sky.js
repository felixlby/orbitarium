import * as THREE from 'three';
import { decode } from '../loader.js';
import { skyDirection, unpackStars } from '../sky.js';
import { starColor } from './catalog-stars.js';
import { siteSunAngles } from './ground-observer.js';

const degrees=180/Math.PI;

// Azimuthal equidistant chart as seen looking up, north up and east left.
export function skyProjection(azimuth,elevation) {
  const angle=azimuth/degrees, radial=(90-elevation)/90;
  return [-Math.sin(angle)*radial,-Math.cos(angle)*radial];
}

export function observerSkyFrame(world,site,time) {
  const q=new THREE.Quaternion(), fixedToIcrf=world.earthQuaternion(time,q,q.clone(),q.clone());
  function inertial(axis) {
    return new THREE.Vector3(axis[0],axis[2],-axis[1]).applyQuaternion(fixedToIcrf);
  }
  const east=inertial(site.east), north=inertial(site.north), up=inertial(site.up);
  function project(direction) {
    const e=east.dot(direction), n=north.dot(direction), u=up.dot(direction), length=Math.hypot(e,n);
    const altitude=Math.atan2(u,length)*degrees, radial=1-altitude/90;
    return {xy:length>1e-10?[-e/length*radial,-n/length*radial]:[0,0],altitude};
  }
  return {project,equatorial:(raDeg,decDeg)=>project(skyDirection(raDeg,decDeg))};
}

export function chartStars(catalog) {
  const rows=unpackStars(catalog), colors=catalog.bv && decode(catalog.bv,'i16'), color=new THREE.Color();
  const stars=[];
  for (const [i,[ra,dec,mag]] of rows.entries()) {
    if (mag>5.5) continue;
    stars.push({direction:skyDirection(ra,dec),mag,color:'#'+starColor(colors?.[i] ?? -32768,color).getHexString()});
  }
  return stars.sort((a,b)=>b.mag-a.mag);
}

function visibleCurve(frame,at,from,to) {
  const path=[], sample=value=>frame.equatorial(...at(value));
  let prev=sample(from), run=prev.altitude>=0?[prev]:[];
  for (let a=from;a<to;a+=2) {
    const b=Math.min(a+2,to), next=sample(b);
    if ((prev.altitude>=0)!==(next.altitude>=0)) {
      let lo=a,hi=b;
      for (let i=0;i<10;i++) {
        const mid=(lo+hi)/2;
        if ((sample(mid).altitude>=0)===(prev.altitude>=0)) lo=mid;else hi=mid;
      }
      run.push(sample((lo+hi)/2));
      if (prev.altitude>=0) { path.push(run);run=[]; }
    }
    if (next.altitude>=0) run.push(next);
    prev=next;
  }
  if (run.length) path.push(run);
  return path;
}

export function equatorialGrid(frame) {
  const lines=[];
  for (let ra=0;ra<360;ra+=30) lines.push({
    label:ra%60===0?'RA '+ra/15+'h':'',paths:visibleCurve(frame,dec=>[ra,dec],-90,90)
  });
  for (let dec=-60;dec<=60;dec+=30) lines.push({
    label:'Dec '+(dec>0?'+':'')+dec+'°',paths:visibleCurve(frame,ra=>[ra,dec],0,360)
  });
  return lines;
}

// Clear-sky display approximation. Interpolate the zenith, horizon, sunward
// horizon and naked-eye limiting magnitude through the twilight bands.
const skyStops=[
  [-18,[8,16,29],[20,30,46],[22,33,50],5.9],
  [-12,[13,25,51],[31,45,73],[67,64,88],4.6],
  [-6,[27,61,110],[79,100,141],[197,133,115],1.6],
  [0,[44,105,167],[137,174,198],[251,185,121],-2.1],
  [15,[39,115,193],[137,190,224],[204,219,222],-3],
  [90,[27,103,184],[145,198,232],[174,210,234],-3],
];
export function clearSky(sun) {
  if (!sun) return null;
  const h=sun.elevation;
  const i=skyStops.findIndex(stop=>stop[0]>=h);
  const upper=i<0?skyStops.length-1:i, b=skyStops[upper], a=skyStops[Math.max(0,upper-1)];
  const f=a===b?0:(h-a[0])/(b[0]-a[0]);
  const mix=(x,y)=>x+(y-x)*f;
  const color=k=>a[k].map((v,j)=>Math.round(mix(v,b[k][j]))).join(',');
  return {zenith:color(1),horizon:color(2),sunward:color(3),limit:mix(a[4],b[4]),sun,
    phase:h>=0?'Daylight':h>=-6?'Civil twilight':h>=-12?'Nautical twilight':h>=-18?'Astronomical twilight':'Night'};
}

export function chartField(world,site,time,stars) {
  const frame=observerSkyFrame(world,site,time);
  const sky=clearSky(siteSunAngles(world,site)(time));
  const visible=[];
  for (const star of stars) {
    if (sky && star.mag>=sky.limit) continue;
    const p=frame.project(star.direction);
    if (p.altitude<=0) continue;
    const extinction=.17*(1/(Math.sin(p.altitude/degrees)+.50572*(p.altitude+6.07995)**-1.6364)-1);
    const alpha=sky?Math.min(1,Math.max(0,(sky.limit-star.mag-extinction)/.7)):1;
    if (alpha>0) visible.push({xy:p.xy,mag:star.mag,color:star.color,alpha});
  }
  return {frame,visible,time,sky};
}

export function drawChartField(ctx,field,settings,x0,y0,radius) {
  const pos=([x,y])=>[x0+radius*x,y0+radius*y];
  const arc=(x,y,r)=>{ctx.beginPath();ctx.arc(x,y,r,0,Math.PI*2);};
  const labels=[],occupied=[];
  function label(text,xy,color,w=ctx.measureText(text).width) {
    const [x,y]=pos(xy);
    if (occupied.some(r=>Math.abs(x-r.x)<(r.w+w)/2+3 && Math.abs(y-r.y)<11)) return false;
    occupied.push({x,y,w});labels.push({x,y,text,color});return true;
  }
  ctx.save();
  arc(x0,y0,radius);ctx.clip();
  const sky=field?.sky;
  if (sky) {
    const base=ctx.createRadialGradient(x0,y0,0,x0,y0,radius);
    base.addColorStop(0,'rgb('+sky.zenith+')');base.addColorStop(1,'rgb('+sky.horizon+')');
    ctx.fillStyle=base;ctx.fillRect(x0-radius,y0-radius,2*radius,2*radius);
    const [x,y]=pos(skyProjection(sky.sun.azimuth,Math.max(0,sky.sun.elevation)));
    const glow=ctx.createRadialGradient(x,y,0,x,y,radius*1.25);
    glow.addColorStop(0,'rgba('+sky.sunward+',.87)');glow.addColorStop(1,'rgba('+sky.sunward+',0)');
    ctx.fillStyle=glow;ctx.fillRect(x0-radius,y0-radius,2*radius,2*radius);
  }
  for (const {xy,mag,color,alpha} of field?.visible || []) {
    const [x,y]=pos(xy);
    ctx.globalAlpha=alpha;
    // Keep the bright asterisms legible in a narrow side panel without enlarging faint stars.
    const core=.42+2.6/(1+Math.exp(1.15*(mag-2.15)));
    if (mag<=3.2) {
      const halo=ctx.createRadialGradient(x,y,0,x,y,core*2.8);
      halo.addColorStop(0,color+(mag<1.7?'91':'64'));halo.addColorStop(1,color+'00');
      ctx.fillStyle=halo;arc(x,y,core*2.8);ctx.fill();
    }
    ctx.globalAlpha=alpha*Math.min(1,.29+.83*Math.exp(-.62*Math.max(0,mag-2.8)));
    ctx.fillStyle=color;arc(x,y,core);ctx.fill();
    if (mag<2.5) {ctx.fillStyle='#fff9eb';arc(x,y,core*.39);ctx.fill();}
  }
  ctx.globalAlpha=1;ctx.font='10px sans-serif';
  if (settings.horizon) {
    ctx.strokeStyle='#486273';ctx.lineWidth=.60;
    for (let az=0;az<360;az+=30) {
      ctx.beginPath();ctx.moveTo(x0,y0);ctx.lineTo(...pos(skyProjection(az,0)));ctx.stroke();
      if (az%90!==0) label('Az '+az+'°',skyProjection(az,9),'#a1ced9');
    }
    for (let alt=15;alt<90;alt+=15) {
      arc(x0,y0,radius*(1-alt/90));ctx.stroke();
      if (alt%30===0) label('Alt '+alt+'°',skyProjection(310,alt),'#a1ced9');
    }
  }
  if (settings.equatorial && field) {
    const grid=field.grid ??= equatorialGrid(field.frame);
    ctx.strokeStyle='#786a88';ctx.lineWidth=.7;ctx.setLineDash([3,2.5]);
    for (const {paths,label:text} of grid) {
      for (const path of paths) {
        ctx.beginPath();
        for (const [i,p] of path.entries()) {
          if (!i) ctx.moveTo(...pos(p.xy));else ctx.lineTo(...pos(p.xy));
        }
        ctx.stroke();
      }
      if (!text) continue;
      // Place each label on its own curve away from the horizon and poles.
      const candidates=paths.flat().filter(p=>p.altitude>12 && p.altitude<70)
        .sort((a,b)=>Math.abs(a.altitude-42)-Math.abs(b.altitude-42));
      for (const point of candidates) if (label(text,point.xy,'#d9b5e8')) break;
    }
  }
  ctx.textAlign='center';ctx.textBaseline='middle';ctx.lineWidth=2.5;ctx.setLineDash([]);
  for (const {x,y,text,color} of labels) {
    ctx.strokeStyle='#0c141e';ctx.strokeText(text,x,y);ctx.fillStyle=color;ctx.fillText(text,x,y);
  }
  ctx.restore();
  ctx.strokeStyle='#718396';ctx.lineWidth=.9;arc(x0,y0,radius);ctx.stroke();
  ctx.font='bold 14px sans-serif';ctx.textAlign='center';ctx.textBaseline='middle';ctx.fillStyle='#e1eaf1';
  for (const [name,x,y] of [['N',0,-1],['E',-1,0],['S',0,1],['W',1,0]])
    ctx.fillText(name,x0+(radius+12)*x,y0+(radius+12)*y);
}
