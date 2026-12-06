import { footprintRing, mapSegment, subpoint } from './ground-projection.js';
import { groundSample, groundWindow } from './ground-layers.js';
import { geodeticSite } from './ground-observer.js';
import { trailSpan } from './orbit-settings.js';

const stamp=t=>new Date(t).toISOString().replace('T',' ').slice(0,19);
const width=1440,height=720;
const radiansToPixels=width/(2*Math.PI);
function project(points,index) {
  const x=points[index],y=points[index+1],z=points[index+2];
  return [width/2+radiansToPixels*Math.atan2(-z,x),height/2-radiansToPixels*Math.atan2(y,Math.hypot(x,z))];
}

function coverageImage(mask) {
  const tile=document.createElement('canvas');tile.width=mask.width;tile.height=mask.height;
  const ctx=tile.getContext('2d'),image=ctx.createImageData(tile.width,tile.height);
  const pixels=mask.pixels();
  for (let i=3;i<pixels.length;i+=4) if (pixels[i]) {
    image.data[i-3]=67;image.data[i-2]=222;image.data[i-1]=165;image.data[i]=93;
  }
  ctx.putImageData(image,0,0);
  return tile;
}

export function bindFlatMap(root,getView,getSite,onEnter) {
  const page=root.querySelector('#ground-map-page'), canvas=page.querySelector('canvas');
  const ctx=canvas.getContext('2d'), title=page.querySelector('h2'), epoch=page.querySelector('[data-map-epoch]');
  const status=page.querySelector('[data-map-status]'),siteLabel=page.querySelector('[data-map-site]');
  const modes=[...root.querySelectorAll('[data-map-mode]')],layers={track:true,coverage:true,footprint:true};
  const surface=new Float64Array(3), ring=new Float64Array(360*3);
  let catalog,target,sample,settings,anchor,windowResult,animation,job;
  function discard() {
    cancelAnimationFrame(animation);
    job=null;anchor=null;windowResult=null;
  }
  function draw() {
    const view=getView();
    if (page.hidden || !view?.catalog) return;
    const time=view.lastTime ?? view.timeAt(), site=getSite();
    ctx.fillStyle='#102234';ctx.fillRect(0,0,width,height);
    const earth=view.bodies?.earth.material.map?.image;
    if (earth) {ctx.globalAlpha=.68;ctx.drawImage(earth,0,0,width,height);ctx.globalAlpha=1;}
    ctx.lineWidth=1;ctx.strokeStyle='rgba(202,224,232,.25)';ctx.beginPath();
    for (let x=0;x<width;x+=width/12) {ctx.moveTo(x,0);ctx.lineTo(x,height);}
    for (let y=0;y<height;y+=height/6) {ctx.moveTo(0,y);ctx.lineTo(width,y);}
    ctx.stroke();
    ctx.font='16px sans-serif';ctx.textAlign='center';ctx.textBaseline='top';
    ctx.fillStyle='#d6e8ef';ctx.strokeStyle='#152331';ctx.lineWidth=3;
    function gridLabel(label,x,y) {ctx.strokeText(label,x,y);ctx.fillText(label,x,y);}
    for (let lon=-120;lon<=120;lon+=60) gridLabel(Math.abs(lon)+'°'+(lon<0?'W':lon>0?'E':''),(lon+180)*width/360,5);
    ctx.textAlign='left';
    for (let lat=-60;lat<=60;lat+=30) gridLabel(Math.abs(lat)+'°'+(lat<0?'S':lat>0?'N':''),5,(90-lat)*height/180+3);
    if (windowResult?.mask && layers.coverage) {
      ctx.save();ctx.translate(0,height);ctx.scale(1,-1);ctx.drawImage(windowResult.mask,0,0,width,height);ctx.restore();
    }
    if (windowResult && layers.track) {
      ctx.lineWidth=2.6;ctx.strokeStyle='#46e7ff';ctx.stroke(windowResult.track);
    }
    const point=sample?.(time)?.point;
    const valid=point && subpoint(point.x,point.y,point.z,surface);
    ctx.font='bold 19px sans-serif';ctx.textBaseline='middle';ctx.textAlign='left';
    if (valid) {
      if (layers.footprint && footprintRing(point.x,point.y,point.z,ring)) {
        ctx.strokeStyle='#ffce60';ctx.lineWidth=2.6;ctx.beginPath();
        for (let i=0;i<ring.length;i+=3) mapSegment(ctx,project(ring,i),project(ring,(i+3)%ring.length),width);
        ctx.stroke();
      }
      const [x,y]=project(surface,0);
      ctx.beginPath();ctx.arc(x,y,6,0,2*Math.PI);ctx.fillStyle=target.color || '#ffdc86';ctx.fill();
      ctx.strokeStyle='#fff';ctx.lineWidth=2;ctx.stroke();
      const name=target.name || target.id;
      const tx=Math.max(4,Math.min(width-ctx.measureText(name).width-4,x+10)),ty=Math.max(12,Math.min(height-12,y-13));
      ctx.strokeStyle='#121924';ctx.lineWidth=4;ctx.strokeText(name,tx,ty);ctx.fillStyle='#fff';ctx.fillText(name,tx,ty);
    }
    if (site) {
      const x=(site.lon+180)*width/360,y=(90-site.lat)*height/180;
      ctx.beginPath();ctx.moveTo(x,y-7);ctx.lineTo(x+7,y);ctx.lineTo(x,y+7);ctx.lineTo(x-7,y);ctx.closePath();
      ctx.fillStyle='#101726';ctx.fill();ctx.strokeStyle='#fff';ctx.lineWidth=2.5;ctx.stroke();
    }
    siteLabel.hidden=!site;
    epoch.textContent=stamp(time)+' UTC';
    title.textContent=target?.name || target?.id || 'Ground track';
    status.textContent=!target?'Select a satellite in Targets.':target.hidden?'Satellite hidden in Targets.':
      [(valid?'':'No position at this time.'),windowResult?
        (windowResult.samples?'Geometric visibility · ':'No trajectory in window · ')+stamp(windowResult.start)+' → '+stamp(windowResult.end)+' UTC':
        job?'Computing orbit window…':''].filter(Boolean).join(' ');
  }
  function update() {
    const view=getView();
    if (page.hidden || !view?.catalog) return;
    view.flatMapActive=true;
    const next=view.catalog.byId.get(view.selected),time=view.lastTime ?? view.timeAt();
    if (next!==target || catalog!==view.catalog || settings!==view.trailSettings || Boolean(sample)!==Boolean(next && !next.hidden)) {
      discard();catalog=view.catalog;target=next;settings=view.trailSettings;
      sample=target && !target.hidden ? groundSample(catalog,target) : null;
    }
    if (sample && (layers.track || layers.coverage)) {
      const span=trailSpan(target,settings,time),delta=Math.abs(time-anchor);
      const refresh=Math.max(1000,Math.min(30000,(span.past+span.future)*5));
      if (anchor==null || (!job && delta>=refresh) || (job && delta>Math.max(300000,refresh*10))) {
        const start=Math.max(catalog.world.t0,time-1000*span.past),end=Math.min(catalog.world.t1,time+1000*span.future);
        if (delta>Math.max(300000,refresh*10)) discard();
        anchor=time;
        const current=job=groundWindow(catalog,target,time,settings,{...layers});
        function advance() {
          if (job!==current || page.hidden) return;
          const deadline=performance.now()+6;
          do {
            const step=current.next();
            if (!step.done) continue;
            const {coverage,lines,samples}=step.value,track=new Path2D();
            for (let i=0;i<lines.length;i+=6) mapSegment(track,project(lines,i),project(lines,i+3),width);
            windowResult={start,end,track,samples,mask:coverage && coverageImage(coverage)};
            job=null;draw();return;
          } while (performance.now()<deadline);
          animation=requestAnimationFrame(advance);
        }
        animation=requestAnimationFrame(advance);
      }
    }
    draw();
  }
  function syncMode() {
    const flat=location.hash==='#ground-map',changed=page.hidden===flat;
    page.hidden=!flat;root.dataset.mapMode=flat?'flat':'globe';
    document.getElementById('map').closest('main').inert=flat;
    for (const button of modes) button.setAttribute('aria-pressed',String(button.dataset.mapMode===root.dataset.mapMode));
    const view=getView();
    if (view) {view.flatMapActive=flat;view.projectAgain=view.redraw=true;}
    if (changed && flat && view) onEnter();
    if (flat) update();else discard();
  }
  for (const button of modes) button.addEventListener('click',()=>{
    const hash=button.dataset.mapMode==='flat'?'#ground-map':'#globe';
    if (location.hash!==hash) location.hash=hash;
  });
  for (const input of page.querySelectorAll('[data-flat-layer]')) input.addEventListener('change',()=>{
    layers[input.dataset.flatLayer]=input.checked;
    if (input.dataset.flatLayer!=='footprint') discard();
    update();
  });
  canvas.addEventListener('click',event=>{
    const view=getView();if (!view?.pickingSite) return;
    const rect=canvas.getBoundingClientRect();
    view.onEarthSite?.(geodeticSite(90-180*(event.clientY-rect.top)/rect.height,360*(event.clientX-rect.left)/rect.width-180));
  });
  window.addEventListener('hashchange',syncMode);syncMode();
  return update;
}
