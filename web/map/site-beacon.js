import { nightOpacity } from './flat-sunlight.js';

const glows=new WeakMap(),rad=Math.PI/180;

// Cache the radial profile at 2× display resolution. Only its intensity varies with sunlight.
export function drawSiteGlow(ctx,x,y,radius,site,sun) {
  const color=site.color || '#83d9ff';
  let glow=glows.get(site);
  if (!glow || glow.color!==color) {
    const sprite=document.createElement('canvas');sprite.width=sprite.height=96;
    const g=sprite.getContext('2d'),gradient=g.createRadialGradient(48,48,0,48,48,48);
    gradient.addColorStop(0,color);gradient.addColorStop(.24,color+'b3');
    gradient.addColorStop(.49,color+'4d');gradient.addColorStop(.77,color+'12');gradient.addColorStop(1,color+'00');
    g.fillStyle=gradient;g.fillRect(0,0,96,96);
    glow={color,sprite};glows.set(site,glow);
  }
  if (sun && (glow.sun!==sun || glow.lat!==site.lat || glow.lon!==site.lon)) {
    const latitude=site.lat*rad,declination=sun.lat*rad;
    const sinElevation=Math.sin(latitude)*Math.sin(declination)+Math.cos(latitude)*Math.cos(declination)*Math.cos((site.lon-sun.lon)*rad);
    glow.night=nightOpacity(sinElevation)/202;glow.sun=sun;glow.lat=site.lat;glow.lon=site.lon;
  }
  ctx.save();ctx.globalCompositeOperation='lighter';ctx.globalAlpha=.26+(sun ? .36*glow.night : 0);
  ctx.drawImage(glow.sprite,x-radius,y-radius,2*radius,2*radius);ctx.restore();
}

// Geographic projection of the globe's site marker, sized in screen pixels.
export function drawSiteBeacon(ctx,x,y,unitsPerPixel,color='#83d9ff',active=false) {
  ctx.save();
  ctx.beginPath();
  ctx.arc(x,y,(active?5:4)*unitsPerPixel,0,2*Math.PI);
  ctx.fillStyle=color;
  ctx.fill();
  ctx.lineWidth=1.25*unitsPerPixel;
  ctx.strokeStyle='#15212b';
  ctx.stroke();
  ctx.restore();
}
