import { Color } from 'three';
import { RE_KM } from '../states.js';
import { bodyExposure, drawMarkerLabels, rankMarkerLabels, reflectedLight } from './markers.js';
import { haloExtent, haloProfile } from './satellite-halos.js';
import { needsLabelSignal } from './visibility.js';

const worldWidth=1440;
const circumferenceM=2*Math.PI*RE_KM*1000;
const levels=Array.from({length:256},(_,v)=>'rgb('+v+','+v+','+v+')');
const color=new Color();
function srgb(v) {
  return v<=.0031308 ? 12.92*v : 1.055*v**(1/2.4)-.055;
}
function exposed(v) {
  const k=Math.sqrt(bodyExposure*v);
  return k<=.5?k:1-.5/(1+2*(k-.5));
}

// Paint into a single transparent layer. A large compound path of scattered
// circles can cause quadratic tessellation in software Canvas implementations.
const radialSteps=512;
const profile=Float32Array.from({length:radialSteps+1},(_,i)=>haloProfile(i*haloExtent**2/radialSteps));
const littleEndian=new Uint8Array(new Uint32Array([1]).buffer)[0]===1;
function rgba(r,g,b,a) {
  return littleEndian ? (a<<24)|(b<<16)|(g<<8)|r : (r<<24)|(g<<16)|(b<<8)|a;
}

class SatelliteRaster {
  constructor() {this.stencils=new Map();this.halos=new Map();}
  release() {
    if (this.canvas) this.canvas.width=this.canvas.height=1;
    this.image=this.words=null;this.dirty=false;
  }
  reset(width,height) {
    if (!this.canvas) {
      this.canvas=document.createElement('canvas');
      this.ctx=this.canvas.getContext('2d');
    }
    if (!this.image || this.canvas.width!==width || this.canvas.height!==height) {
      this.canvas.width=width;this.canvas.height=height;
      this.image=this.ctx.createImageData(width,height);
      this.words=new Uint32Array(this.image.data.buffer);
    } else this.words.fill(0);
    this.dirty=false;
  }
  stencil(diameter,fx,fy) {
    // Four phases per axis maintain smooth motion at fractional CSS pixels.
    const size=Math.round(diameter*16),ix=Math.round(fx*4),iy=Math.round(fy*4);
    const key=size*64+ix*8+iy;
    let rows=this.stencils.get(key);
    if (rows) return rows;
    const r=size/32,x0=ix/4,y0=iy/4;
    rows=[];
    for (let y=Math.floor(y0-r);y<=Math.ceil(y0+r);y++) {
      const values=[];
      let left;
      for (let x=Math.floor(x0-r);x<=Math.ceil(x0+r);x++) {
        const a=Math.round(255*Math.min(1,r+.5-Math.hypot(x+.5-x0,y+.5-y0)));
        if (a<=0) continue;
        if (left===undefined) left=x;
        values.push(a);
      }
      if (values.length) rows.push({left,y,values});
    }
    if (this.stencils.size>=192) this.stencils.clear();
    this.stencils.set(key,rows);return rows;
  }
  marker(x,y,diameter,color) {
    const dx=Math.floor(x),dy=Math.floor(y),width=this.canvas.width,height=this.canvas.height;
    const stencil=this.stencil(diameter,x-dx,y-dy);
    const {r,g,b,opaque}=color, data=this.image.data;
    for (const row of stencil) {
      const py=dy+row.y;if (py<0 || py>=height) continue;
      const left=dx+row.left,lo=Math.max(0,-left),hi=Math.min(row.values.length,width-left);
      let i=py*width+left+lo;
      for (let j=lo;j<hi;j++,i++) {
        const a=row.values[j];
        if (a===255) {this.words[i]=opaque;continue;}
        const off=i*4,back=data[off+3]*(1-a/255),out=a+back;
        if (!back) this.words[i]=rgba(r,g,b,a);
        else {
          data[off]=(r*a+data[off]*back)/out;data[off+1]=(g*a+data[off+1]*back)/out;
          data[off+2]=(b*a+data[off+2]*back)/out;data[off+3]=out;
        }
      }
    }
    this.dirty=true;
  }
  glowTable(glow) {
    const key=Math.round(12*Math.log2(glow));
    let sample=this.halos.get(key);
    if (sample) return sample;
    const gain=2**(key/12),alpha=Uint8ClampedArray.from(profile,p=>Math.round(255*srgb(gain*p)));
    let last=radialSteps;
    while (last>0 && !alpha[last]) last--;
    sample={alpha,radius:Math.sqrt((last+1)*haloExtent**2/radialSteps)};
    this.halos.set(key,sample);return sample;
  }
  addPixel(x,y,amount) {
    const w=this.canvas.width;
    if (amount<=0 || x<0 || y<0 || x>=w || y>=this.canvas.height) return;
    const i=y*w+x,alpha=Math.min(255,this.image.data[i*4+3]+amount);
    this.words[i]=rgba(255,255,255,alpha);
    this.dirty=true;
  }
  core(x,y,intensity) {
    const left=Math.floor(x-.5),top=Math.floor(y-.5),fx=x-.5-left,fy=y-.5-top;
    this.addPixel(left,top,Math.round(intensity*(1-fx)*(1-fy)));
    this.addPixel(left+1,top,Math.round(intensity*fx*(1-fy)));
    this.addPixel(left,top+1,Math.round(intensity*(1-fx)*fy));
    this.addPixel(left+1,top+1,Math.round(intensity*fx*fy));
  }
  halo(x,y,variance,peak) {
    const {alpha,radius}=this.glowTable(peak),r=Math.sqrt(variance)*radius;
    const width=this.canvas.width,height=this.canvas.height;
    const x0=Math.max(0,Math.ceil(x-r-.5)),x1=Math.min(width-1,Math.floor(x+r-.5));
    const y0=Math.max(0,Math.ceil(y-r-.5)),y1=Math.min(height-1,Math.floor(y+r-.5));
    const factor=radialSteps/(variance*haloExtent**2),data=this.image.data;
    for (let py=y0;py<=y1;py++) {
      const dy2=(py+.5-y)**2;
      let i=py*width+x0;
      for (let px=x0;px<=x1;px++,i++) {
        const a=alpha[Math.round(((px+.5-x)**2+dy2)*factor)];
        if (a) this.words[i]=rgba(255,255,255,Math.min(255,data[i*4+3]+a));
      }
    }
    this.dirty=true;
  }
  paint(ctx,physical) {
    if (!this.dirty) return;
    this.ctx.putImageData(this.image,0,0);
    ctx.save();ctx.setTransform(1,0,0,1,0,0);
    ctx.globalCompositeOperation=physical?'lighter':'source-over';
    ctx.drawImage(this.canvas,0,0);ctx.restore();
  }
}

// A flat map has an orthographic ground scale and no perspective eye.
// Map physical diameters at the equator use the actual metres per CSS pixel;
// an equivalent perspective distance gives the shared label signal scale.
export class FlatSatellites {
  constructor() {
    this.widths=new Map();this.labelOrder=[];this.bodyLabels=[];this.rects=[];
    this.colors=new Map();this.raster=new SatelliteRaster();
    this.pixelDiameter={getX:i=>this.diameters[i]};
    this.beginFrame();
  }
  beginFrame() {
    this.painted=false;this.rects.length=0;
  }
  release() {
    this.beginFrame();this.raster.release();
  }
  prepare(view,px,bounds,dpr) {
    const m=view.markers;
    if (this.markers!==m) {
      this.markers=m;this.rows=m.rows;this.index=m.index;
      this.byNotability=m.byNotability;this.updated=m.updated;
      this.screen=new Float32Array(m.rows.length*2);
      this.irradiance=new Float32Array(m.rows.length);
      this.signal=new Float64Array(m.rows.length);
      this.diameters=new Float32Array(m.rows.length);
      this.widths.clear();this.colors.clear();this.lightTime=NaN;
    }
    if (this.lightTime!==view.markerTime) {
      this.lightTime=view.markerTime;this.irradiance.fill(NaN);
    }
    this.visibility=m.visibility;this.referenceIds=m.referenceIds;this.trailIds=m.trailIds;
    this.screen.fill(NaN);this.px=px;this.left=bounds.left;this.top=bounds.top;
    this.width=(bounds.right-bounds.left)/px;this.height=(bounds.bottom-bounds.top)/px;this.dpr=dpr;
    this.raster.reset(Math.round(this.width*dpr),Math.round(this.height*dpr));
    this.painted=true;
  }
  markerColor(target,index) {
    let value=this.colors.get(target.color);
    if (value) return value;
    // The globe normalizes catalog colors to a common full-Sun luminance.
    const attribute=this.markers.geometry.attributes.color;
    const hex=color.fromBufferAttribute(attribute,index).getHex(),r=hex>>16,g=(hex>>8)&255,b=hex&255;
    value={r,g,b,opaque:rgba(r,g,b,255)};
    this.colors.set(target.color,value);return value;
  }
  draw(ctx,view,dots,px,bounds) {
    const dpr=ctx.getTransform().a*px;
    if (!this.painted) this.prepare(view,px,bounds,dpr);
    const settings=this.visibility,physical=settings.mode==='physical',measure=needsLabelSignal(settings);
    const {earth,light:sun}=view.bodies,m=view.markers;
    const metersPerPx=circumferenceM*px/worldWidth;
    const rangeM=metersPerPx*this.height*view.camera.projectionMatrix.elements[5]/2;
    for (const {target,index:i,x,y} of dots) {
      if (target.hidden || !m.valid[i] || m.stationDuplicates.has(i)) continue;
      const diameter=m.diameters[i] || 3, catalogPx=diameter/metersPerPx;
      const bodyPx=physical ? catalogPx*settings.bodyScale : settings.markerSizePx;
      const sigma=physical ? catalogPx*settings.haloSize*.5 : 0;
      const variance=sigma*sigma+.25/(dpr*dpr);
      const haloRadius=settings.haloBrightness && sigma ? haloExtent*Math.sqrt(variance) : 0;
      const margin=px*Math.max(bodyPx/2,haloRadius,1);
      if (x+margin<bounds.left || x-margin>bounds.right || y+margin<bounds.top || y-margin>bounds.bottom) continue;
      const sx=(x-bounds.left)/px,sy=(y-bounds.top)/px;
      if (sx>=0 && sx<=this.width && sy>=0 && sy<=this.height) {
        const old=this.screen[2*i];
        if (!Number.isFinite(old) || Math.abs(sx-this.width/2)<Math.abs(old-this.width/2)) {
          this.screen[2*i]=sx;this.screen[2*i+1]=sy;this.diameters[i]=bodyPx;
        }
      }
      let light=this.irradiance[i];
      if ((physical || measure) && !Number.isFinite(light)) {
        const j=i*3,p=m.positions;
        this.irradiance[i]=light=reflectedLight(p[j],p[j+1],p[j+2],earth.position,sun.position);
      }
      if (measure) {
        const flux=light*(diameter/(2*rangeM))**2;
        this.signal[i]=flux>0?bodyExposure/(1+4e-14/flux):0;
      }
      if (!physical) {
        this.raster.marker(sx*dpr,sy*dpr,bodyPx*dpr,this.markerColor(target,i));
        continue;
      }
      const resolved=bodyPx*dpr>=1;
      const body=exposed(light*(resolved?1:Math.PI/4*(bodyPx*dpr)**2));
      const grey=Math.min(255,Math.round(srgb(body)*255));
      if (resolved) {
        ctx.fillStyle=levels[grey];ctx.beginPath();ctx.arc(x,y,bodyPx*px/2,0,2*Math.PI);ctx.fill();
      }
      const glow=haloRadius && light>0 ? Math.sqrt(.24*settings.haloBrightness*light*sigma*sigma/variance) : 0;
      // Skip only contributions below half of the smallest display step.
      if (!resolved && grey>0) this.raster.core(sx*dpr,sy*dpr,grey);
      if (glow>.5/(255*12.92)) this.raster.halo(sx*dpr,sy*dpr,variance*dpr*dpr,glow);
    }
  }
  endFrame(ctx,view,hovered) {
    if (!this.painted) return;
    this.raster.paint(ctx,this.visibility.mode==='physical');
    rankMarkerLabels(this);
    ctx.save();ctx.setTransform(this.dpr,0,0,this.dpr,0,0);ctx.textAlign='left';ctx.textBaseline='alphabetic';
    drawMarkerLabels(this,ctx,this.width,this.height,view.selected,hovered);ctx.restore();
  }
  pickLabel(x,y) {
    if (!this.painted) return null;
    const sx=(x-this.left)/this.px,sy=(y-this.top)/this.px,period=worldWidth/this.px;
    for (const r of this.rects) {
      if (sy<r.top || sy>r.bottom) continue;
      const wrapped=sx+Math.round(((r.left+r.right)/2-sx)/period)*period;
      if (wrapped>=r.left && wrapped<=r.right) return this.rows[this.index.get(r.id)];
    }
    return null;
  }
}
