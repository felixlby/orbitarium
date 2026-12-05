import * as THREE from 'three';
import { decode } from '../loader.js';
import { skyDirection, unpackStars } from '../sky.js';
import { starColor } from './catalog-stars.js';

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

export function chartField(world,site,time,stars) {
  const frame=observerSkyFrame(world,site,time);
  const visible=[];
  for (const star of stars) {
    const p=frame.project(star.direction);
    if (p.altitude>0) visible.push({xy:p.xy,mag:star.mag,color:star.color});
  }
  return {frame,visible,time};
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
  for (const {xy,mag,color} of field?.visible || []) {
    const [x,y]=pos(xy);
    // Keep the bright asterisms legible in a narrow side panel without enlarging faint stars.
    const core=.42+2.6/(1+Math.exp(1.15*(mag-2.15)));
    if (mag<=3.2) {
      const halo=ctx.createRadialGradient(x,y,0,x,y,core*2.8);
      halo.addColorStop(0,color+(mag<1.7?'91':'64'));halo.addColorStop(1,color+'00');
      ctx.fillStyle=halo;arc(x,y,core*2.8);ctx.fill();
    }
    ctx.globalAlpha=Math.min(1,.29+.83*Math.exp(-.62*Math.max(0,mag-2.8)));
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
