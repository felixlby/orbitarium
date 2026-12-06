import hipparcos from '../assets/hipparcos-v8.json';
import { chartField, chartStars } from './pass-sky.js';
import { assumedGeometricAlbedo, diameterOf, fluxRatio, visualMagnitude } from './photometry.js';

const rad=Math.PI/180;
const compass=['N','NE','E','SE','S','SW','W','NW'];
const limit=(x,lo,hi)=>Math.max(lo,Math.min(hi,x));

function horizontal(azimuth,elevation) {
  const az=azimuth*rad,el=elevation*rad,c=Math.cos(el);
  return [c*Math.sin(az),c*Math.cos(az),Math.sin(el)];
}

// Pinhole camera in local east/north/up. When facing north, east is on the right.
export function groundPerspective(width,height,azimuth,elevation) {
  const f=(height/2)/Math.tan(34*rad), az=azimuth*rad,el=elevation*rad;
  const sa=Math.sin(az),ca=Math.cos(az),se=Math.sin(el),ce=Math.cos(el);
  const cx=width/2,cy=height/2;
  function project(e,n,u) {
    const ahead=e*sa+n*ca,depth=ahead*ce+u*se;
    if (depth<=1e-6) return null;
    return {x:cx+f*(e*ca-n*sa)/depth,y:cy-f*(u*ce-ahead*se)/depth,depth};
  }
  return {width,height,cx,cy,f,azimuth,elevation,horizon:cy+f*Math.tan(el),project,
    angles:(az,alt)=>project(...horizontal(az,alt))};
}

function localSky(world,site,time,stars) {
  const {visible,sky}=chartField(world,site,time,stars);
  // Convert the cached horizon directions to local Cartesian vectors once.
  // Camera motion then only requires dot products and a perspective division.
  const points=visible.map(({xy:[x,y],mag,color,alpha})=>{
    const r=Math.hypot(x,y),el=(1-r)*Math.PI/2,c=r>1e-10?Math.cos(el)/r:0;
    return {e:-x*c,n:-y*c,u:Math.sin(el),mag,color,alpha};
  });
  return {world,site,time,points,sky};
}

function drawAtmosphere(ctx,camera,sky) {
  const {width,height,elevation,horizon,cy,f}=camera;
  const zenith=(sky?.zenith || '8,16,29').split(',').map(Number);
  const edge=(sky?.horizon || '20,30,46').split(',').map(Number);
  const gradient=ctx.createLinearGradient(0,0,0,height);
  for (let i=0;i<=10;i++) {
    const fraction=i/10;
    const altitude=limit(elevation+Math.atan((cy-height*fraction)/f)/rad,0,90);
    const weight=Math.sqrt(Math.sin(altitude*rad));
    gradient.addColorStop(fraction,'rgb('+edge.map((v,k)=>Math.round(v+(zenith[k]-v)*weight)).join(',')+')');
  }
  ctx.fillStyle=gradient;ctx.fillRect(0,0,width,height);
  if (sky?.sun && sky.sun.elevation>-18) {
    const light=camera.angles(sky.sun.azimuth,Math.max(0,sky.sun.elevation));
    if (light && light.x>-width && light.x<2*width && light.y>-height && light.y<2*height) {
      const halo=ctx.createRadialGradient(light.x,light.y,0,light.x,light.y,Math.max(width,height)*.65);
      halo.addColorStop(0,'rgba('+sky.sunward+',.82)');halo.addColorStop(1,'rgba('+sky.sunward+',0)');
      ctx.fillStyle=halo;ctx.fillRect(0,0,width,height);
    }
    if (sky.sun.elevation>=0 && light) {
      // The pinhole magnification increases away from the optical axis.
      const r=f*Math.tan(.266*rad)/light.depth;
      if (r>0 && r<Math.max(width,height) && light.x>-r && light.x<width+r && light.y>-r && light.y<height+r) {
        ctx.fillStyle='#fff9da';ctx.beginPath();ctx.arc(light.x,light.y,r,0,Math.PI*2);ctx.fill();
      }
    }
  }
  if (horizon<height) {
    const y=Math.max(0,horizon);
    const ambient=limit(((sky?.sun?.elevation ?? -18)+12)/24,0,1);
    const ground=ctx.createLinearGradient(0,y,0,height);
    ground.addColorStop(0,'rgb('+[13,20,25].map((v,i)=>Math.round(v+ambient*[51,55,52][i])).join(',')+')');
    ground.addColorStop(1,'rgb('+[7,12,16].map((v,i)=>Math.round(v+ambient*[28,32,32][i])).join(',')+')');
    ctx.fillStyle=ground;ctx.fillRect(0,y,width,height-y);
    ctx.strokeStyle='rgba(165,191,197,.50)';ctx.lineWidth=1;
    ctx.beginPath();ctx.moveTo(0,y);ctx.lineTo(width,y);ctx.stroke();
  }
}

function drawBearings(ctx,camera) {
  const {width,height,horizon,azimuth,cx,f}=camera;
  const onHorizon=horizon<height-31;
  const y=onHorizon?horizon:height-27;
  ctx.textAlign='center';ctx.textBaseline='top';ctx.font='12px "Segoe UI",sans-serif';
  for (let bearing=0;bearing<360;bearing+=15) {
    const delta=((bearing-azimuth+540)%360-180)*rad;
    if (Math.abs(delta)>=Math.PI/2) continue;
    const x=onHorizon?camera.angles(bearing,0)?.x:cx+f*Math.tan(delta);
    if (!Number.isFinite(x) || x<14 || x>width-14) continue;
    const cardinal=bearing%45===0;
    ctx.strokeStyle='rgba(203,219,224,.68)';ctx.lineWidth=1;
    ctx.beginPath();ctx.moveTo(x,y);ctx.lineTo(x,y+(cardinal?7:4));ctx.stroke();
    const text=cardinal?compass[bearing/45]:bearing+'°';
    const metrics=ctx.measureText(text);
    // On a near-vertical or narrow view, keep cardinal landmarks preferred.
    if (!cardinal && f*Math.tan(15*rad)<metrics.width+8) continue;
    ctx.lineWidth=3;ctx.strokeStyle='rgba(10,19,25,.78)';ctx.strokeText(text,x,y+9);
    ctx.fillStyle=cardinal?'#edf4f6':'#d2dee3';ctx.fillText(text,x,y+9);
  }
}

function drawStars(ctx,camera,points) {
  for (const star of points) {
    const p=camera.project(star.e,star.n,star.u);
    if (!p || p.x<0 || p.y<0 || p.x>camera.width || p.y>camera.height) continue;
    const radius=.46+1.7/(1+Math.exp(1.15*(star.mag-1.85)));
    ctx.fillStyle=star.color;
    if (star.mag<2.7) {
      ctx.globalAlpha=.18*star.alpha;ctx.beginPath();ctx.arc(p.x,p.y,radius*2.3,0,Math.PI*2);ctx.fill();
    }
    ctx.globalAlpha=star.alpha*limit(1-.12*(star.mag-1),.38,1);
    ctx.beginPath();ctx.arc(p.x,p.y,radius,0,Math.PI*2);ctx.fill();
  }
  ctx.globalAlpha=1;
}

function drawTarget(ctx,camera,target,look,sky) {
  if (!target || !Number.isFinite(look?.azimuth) || !Number.isFinite(look.elevation) || look.elevation<0) return null;
  const p=camera.angles(look.azimuth,look.elevation);
  if (!p || p.x<0 || p.x>camera.width || p.y<0 || p.y>camera.height) return null;
  const ratio=fluxRatio(diameterOf(target),assumedGeometricAlbedo,look.range,look.cosPhase,look.lit,look.sunRange);
  const mag=visualMagnitude(ratio),limiting=sky?.limit ?? 5.9;
  // The selection reticle identifies even a dark or eclipsed satellite.
  if (Number.isFinite(mag) && mag<=limiting && look.lit!==0) {
    const r=limit(1+.45*(limiting-mag),1,3.4);
    ctx.fillStyle='#fff7dc';ctx.beginPath();ctx.arc(p.x,p.y,r,0,Math.PI*2);ctx.fill();
  }
  ctx.strokeStyle='#14212c';ctx.lineWidth=3;ctx.beginPath();ctx.arc(p.x,p.y,7,0,Math.PI*2);ctx.stroke();
  ctx.strokeStyle=target.color || '#bde5ff';ctx.lineWidth=1.5;ctx.stroke();
  ctx.font='600 14px "Segoe UI",sans-serif';ctx.textBaseline='middle';ctx.textAlign='left';
  const room=Math.max(1,camera.width-p.x-20),name=target.name || target.id;
  ctx.lineWidth=3;ctx.strokeStyle='#15202a';ctx.strokeText(name,p.x+13,p.y,room);
  ctx.fillStyle='#f4f8fb';ctx.fillText(name,p.x+13,p.y,room);
  return {x:p.x,y:p.y,radius:14};
}

export class GroundSky {
  constructor(canvas) {
    this.canvas=canvas;this.ctx=canvas.getContext('2d',{alpha:false});
    this.catalog=hipparcos.stars;this.heading=0;
  }
  setStars(catalog) {
    const stars=catalog?.stars ?? catalog;
    if (!stars || this.catalog===stars) return;
    this.catalog=stars;this.stars=null;this.field=null;
  }
  draw(world,site,time,target,look) {
    const rect=this.canvas.getBoundingClientRect(),width=rect.width,height=rect.height;
    if (width<1 || height<1 || !this.ctx) return null;
    const dpr=Math.min(globalThis.devicePixelRatio || 1,4096/Math.max(width,height));
    const w=Math.max(1,Math.round(width*dpr)),h=Math.max(1,Math.round(height*dpr));
    if (this.canvas.width!==w || this.canvas.height!==h) {this.canvas.width=w;this.canvas.height=h;}
    this.ctx.setTransform(w/width,0,0,h/height,0,0);
    if (world && site && Number.isFinite(time)) {
      if (this.field?.world!==world || this.field.site!==site || Math.abs(time-this.field.time)>=1000) {
        this.stars ??= chartStars(this.catalog);
        this.field=localSky(world,site,time,this.stars);
      }
    } else this.field=null;
    const positioned=Number.isFinite(look?.azimuth) && Number.isFinite(look.elevation);
    if (positioned) this.heading=(look.azimuth%360+360)%360;
    const elevation=positioned && look.elevation>=0?limit(look.elevation,0,90):15;
    const camera=groundPerspective(width,height,this.heading,elevation);
    drawAtmosphere(this.ctx,camera,this.field?.sky);
    drawStars(this.ctx,camera,this.field?.points || []);
    drawBearings(this.ctx,camera);
    return this.field?drawTarget(this.ctx,camera,target,look,this.field.sky):null;
  }
}
