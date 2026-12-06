import { chartField, chartStars, drawChartField, skyProjection } from './pass-sky.js';
export { skyProjection, observerSkyFrame, equatorialGrid } from './pass-sky.js';
import { preference, savePreference } from './preferences.js';
import hipparcos from '../assets/hipparcos-v8.json';

import { DIRECTORY_SOURCES, SOURCE_LABEL, badgeOf } from '../ui/format.js';
import { fluxRatio, visualMagnitude } from './photometry.js';
import { stationSolution } from '../orbits/station-modules.js';
import { findPass, groundObserver, passIntervals } from './ground-observer.js';
import {bindWeekPasses} from './week-passes.js';

const day=86400000;
const utc=time=>new Date(Math.round(time/1000)*1000).toISOString().slice(0,19).replace('T',' ');
const clock=time=>utc(time).slice(11);
const step=15000;

// The horizon is the site's geometric tangent plane. Search continuously sampled
// intervals separately so a gap can never become a line in the sky chart.
export async function visiblePass(at, intervals, now, searchStop, cancelled=()=>false, chartStop=searchStop,chartStart=now) {
  const elevation=t=>at(t)?.elevation;
  let sampled=false, coveredUntil=now, continuousCoverage=true;
  for (const [from,to] of intervals) {
    const a=Math.max(from,now), b=Math.min(to,searchStop);
    if (b<=a) continue;
    if (a>coveredUntil+1) continuousCoverage=false;
    coveredUntil=Math.max(coveredUntil,b);
    const result=await findPass(elevation,[[a,b]],step,cancelled);
    if (!result || cancelled()) return null;
    if (result.none) {
      sampled ||= result.sampled;
      if (!result.sampled) continuousCoverage=false;
      continue;
    }
    let start=result.rise, stop=result.set, hasRise=start!=null, hasSet=stop!=null;
    const candidates=[{time:result.peak,elevation:result.elevation}];
    // If the playhead is already inside the pass, trace that same pass backwards.
    if (!hasRise) {
      const reverse=await findPass(t=>elevation(-t),[[-result.peak,-from]],step,cancelled);
      if (!reverse || cancelled()) return null;
      start=-(reverse.set ?? reverse.end) || 0;
      hasRise=reverse.set!=null;
      candidates.push({time:-reverse.peak,elevation:reverse.elevation});
    }
    if (!hasSet) {
      const forward=await findPass(elevation,[[result.peak,to]],step,cancelled);
      if (!forward || cancelled()) return null;
      stop=forward.set ?? forward.end;
      hasSet=forward.set!=null;
      candidates.push({time:forward.peak,elevation:forward.elevation});
    }
    const visibleSince=start;
    const highest=candidates.reduce((best,p)=>p.elevation>best.elevation?p:best);
    // A continuously visible object has no distinct rise-to-set arc in this
    // search. Show just the available part of the requested day.
    if (!hasRise && !hasSet && start<=now && stop>=chartStop) {
      start=Math.max(start,chartStart);
      stop=Math.min(stop,chartStop);
    }
    const peak=Math.max(start,Math.min(stop,highest.time));
    const count=Math.max(12,Math.min(360,Math.ceil((stop-start)/4000)));
    const times=new Set([start,stop,peak]);
    for (let i=1;i<count;i++) times.add(start+(stop-start)*i/count);
    const points=[];
    for (const time of [...times].sort((x,y)=>x-y)) {
      const position=at(time);
      if (!position || !Number.isFinite(position.azimuth) || !Number.isFinite(position.elevation)) continue;
      // Refined roots are within 0.1 s of the geometric horizon.
      const edge=(hasRise && time===start) || (hasSet && time===stop);
      if (!edge && position.elevation<0) continue;
      points.push({time,azimuth:position.azimuth,elevation:edge?0:position.elevation});
    }
    if (!points.length) return {kind:'unavailable'};
    const highPoint=points.reduce((best,p)=>p.elevation>best.elevation?p:best);
    return {kind:'pass',start,stop,visibleSince,hasRise,hasSet,peak:highPoint.time,elevation:highPoint.elevation,points};
  }
  return {kind:sampled?'none':'unavailable',full:continuousCoverage && coveredUntil>=searchStop};
}

// Opening a Tonight row must recover the geometric pass containing its
// recorded window. Never substitute the next pass if the data no longer match.
export async function passAtWindow(at,runs,window,cancelled=()=>false) {
  const run=runs.find(([a,b])=>a<=window.peak && window.peak<=b);
  if (!run || !(at(window.peak)?.elevation>0)) return {kind:'unavailable'};
  const result=await visiblePass(at,[run],window.peak,run[1],cancelled,window.stop,window.start);
  if (!result || cancelled()) return null;
  if (result.kind!=='pass' || result.start>window.start+100 || result.stop<window.stop-100) return {kind:'unavailable'};
  return result;
}

function markTimes(result) {
  const points=result.points;
  const index=new Set([0,points.length-1]);
  const high=points.findIndex(p=>p.time===result.peak);
  if (high>0 && high<points.length-1) index.add(high);
  if (index.size===2) index.add(Math.floor(points.length/2));
  return [...index].sort((a,b)=>a-b).map(i=>points[i]);
}

function render(canvas,model,field,settings,download=false) {
  const ctx=canvas.getContext('2d'), size=400;
  ctx.setTransform(canvas.width/size,0,0,canvas.height/size,0,0);
  ctx.fillStyle='#0c141e'; ctx.fillRect(0,0,size,size);
  const x0=200,y0=download?170:200,radius=download?116:165;
  const pos=([x,y])=>[x0+radius*x,y0+radius*y];
  function line(x1,y1,x2,y2) {
    ctx.beginPath();ctx.moveTo(x1,y1);ctx.lineTo(x2,y2);ctx.stroke();
  }
  function circle(x,y,r,fill) {
    ctx.beginPath();ctx.arc(x,y,r,0,Math.PI*2);
    if (fill) ctx.fill(); else ctx.stroke();
  }
  function text(value,x,y,color,font='13px sans-serif') {
    ctx.font=font; ctx.fillStyle=color; ctx.fillText(value,x,y);
  }
  ctx.textAlign='center'; ctx.textBaseline='middle'; ctx.lineWidth=1;
  drawChartField(ctx,field,settings,x0,y0,radius);
  if (!model) return;
  const {result,target,site}=model;
  ctx.beginPath();
  for (const [i,p] of result.points.entries()) {
    const [x,y]=pos(skyProjection(p.azimuth,p.elevation));
    if (i===0) ctx.moveTo(x,y); else ctx.lineTo(x,y);
  }
  if (field?.sky && field.sky.sun.elevation>-6) {
    ctx.strokeStyle='#193754';ctx.lineWidth=3.8;ctx.stroke();
  }
  ctx.strokeStyle='#87d9ff';ctx.lineWidth=2.1;ctx.stroke();
  for (const interval of model.windows ?? (model.window?[model.window]:[])) {
    ctx.beginPath();
    for (const [i,p] of result.points.filter(p=>p.time>=interval.start && p.time<=interval.stop).entries()) {
      const [x,y]=pos(skyProjection(p.azimuth,p.elevation));
      if (i===0) ctx.moveTo(x,y);else ctx.lineTo(x,y);
    }
    ctx.lineWidth=3.2;ctx.strokeStyle='#fce3a2';ctx.stroke();
  }
  const occupied=[];
  for (const p of markTimes(result)) {
    const [x,y]=pos(skyProjection(p.azimuth,p.elevation));
    const label=clock(p.time);
    ctx.font='bold 12px sans-serif';
    const w=ctx.measureText(label).width+5,h=15;
    const offsets=[[7,-9],[-w-7,-9],[7,9],[-w-7,9],[7,-26],[-w-7,-26],[7,26],[-w-7,26]];
    let left,mid;
    for (const [dx,dy] of offsets) {
      left=Math.min(size-w-4,Math.max(4,x+dx)); mid=Math.min(size-12,Math.max(12,y+dy));
      if (!occupied.some(r=>left<r[0]+w+2 && left+w+2>r[0] && Math.abs(mid-r[1])<h+2)) break;
    }
    occupied.push([left,mid]);
    ctx.strokeStyle='#a0daed';ctx.lineWidth=.8;line(x,y,Math.max(left,Math.min(x,left+w)),mid);
    ctx.fillStyle='#0c141e';ctx.fillRect(left-1,mid-h/2,w+2,h);
    ctx.fillStyle='#fce3a2';circle(x,y,2.6,true);
    text(label,left+w/2,mid,'#fce3a2','bold 12px sans-serif');
  }
  if (!download) return;
  ctx.font='bold 13px sans-serif';ctx.fillStyle='#f0f6fa';ctx.fillText(target.name || target.id,200,12,384);
  const coord=(n,pos,neg)=>Math.abs(n).toFixed(3)+'° '+(n<0?neg:pos);
  ctx.font='11px sans-serif';ctx.fillStyle='#b3c3d3';
  ctx.fillText(site.label || [coord(site.lat,'N','S'),coord(site.lon,'E','W'),(site.heightM ?? 0)+' m WGS84'].join(' · '),200,30,384);
  text((result.hasRise?'Rise':'Visible from (clipped)')+'  '+utc(result.start)+' UTC',200,311,'#e1eaf1','12px sans-serif');
  text((result.hasSet?'Set':'Visible through (clipped)')+'  '+utc(result.stop)+' UTC',200,326,'#e1eaf1','12px sans-serif');
  text('Geometric maximum '+result.elevation.toFixed(1)+'° at '+clock(result.peak)+' UTC',200,341,'#b8cad8','11px sans-serif');
  if (field) text('Sky reference '+utc(field.time)+' UTC · '+(field.sky?.phase ?? 'Solar position unavailable'),200,354,'#b8cad8','10px sans-serif');
  if (model.window) text('Observing window '+clock(model.window.start)+' → '+clock(model.window.stop)+' UTC',200,366,'#fce3a2','10px sans-serif');
  ctx.textAlign='right';ctx.fillStyle='#b8cad8';ctx.font='10px sans-serif';
  ctx.fillText('Orbit · '+passSources(target,result).join(' / '),389,378,378);
  ctx.fillText('Stars · ESA Hipparcos     Site · observer coordinates',389,388,378);
}

function passSources(target,result) {
  const provider=t=>t.sat?.origin || t.dataOrigin || DIRECTORY_SOURCES[t.source] || t.source || 'Imported orbit';
  const sources=new Set();
  if (target.sat) {
    for (const {time} of result.points) {
      const t=stationSolution(target.stationMember,time)?.target || target;
      sources.add(provider(t)+(t.norad?' (NORAD '+t.norad+')':''));
    }
  } else {
    for (const seg of target.track?.segments || []) {
      if (seg.t0_ms>=result.stop || seg.t1_ms<=result.start) continue;
      const src=seg.src || '';
      const source=src.startsWith('mission:')?src.slice(8):SOURCE_LABEL[badgeOf(src)] || DIRECTORY_SOURCES[src] || src || provider(target);
      sources.add(source);
    }
  }
  if (!sources.size) sources.add(provider(target));
  return [...sources];
}

export function bindPassChart(panel,getPhotometry=()=>({}),jump=()=>{}) {
  panel.insertAdjacentHTML('beforeend','<h3>All-sky pass</h3><canvas data-pass-sky width="1200" height="1200" style="display:block;width:100%;height:auto;aspect-ratio:1" role="img" aria-label="Local sky, north up and east left"></canvas>'+
    '<p data-sky-time></p><p data-pass role="status"></p><p data-pass-light hidden></p><button type="button" class="orbit-link" data-download-pass disabled>Download pass PNG</button>');
  const canvas=panel.querySelector('canvas'), summary=panel.querySelector('[data-pass]'), button=panel.querySelector('[data-download-pass]');
  const light=panel.querySelector('[data-pass-light]');
  let generation=0,context=null,model=null,focused=null;
  const controls=panel.closest('.orbit-inspector') || panel.parentElement;
  const saved=preference('passChartGrids',{});
  const grids={equatorial:saved?.equatorial===true,horizon:saved?.horizon===true};
  const inputs={equatorial:controls?.querySelector('[data-pass-equatorial]'),horizon:controls?.querySelector('[data-pass-horizon]')};
  let starCatalog=hipparcos.stars,stars,field,skyContext;
  function setField(world,site,time) {
    if (!world || !site || !Number.isFinite(time)) {field=null;skyContext=null;return;}
    if (skyContext?.world===world && skyContext.site===site && skyContext.time===time) return;
    stars ??= chartStars(starCatalog);
    skyContext={world,site,time}; field=chartField(world,site,time,stars);
  }
  function draw() {
    canvas.dataset.skyUtc=field?new Date(field.time).toISOString():'';
    canvas.dataset.skyStars=String(field?.visible.length ?? 0);
    const sky=field?.sky;
    panel.querySelector('[data-sky-time]').textContent=field?
      'Sky reference · '+utc(field.time)+' UTC · '+
      (sky?sky.phase+' · Sun '+sky.sun.elevation.toFixed(1)+'° (clear sky)':'Solar position unavailable'):'';
    render(canvas,model,field,grids);
  }
  for (const [key,input] of Object.entries(inputs)) {
    if (!input) continue;
    input.checked=grids[key];
    input.addEventListener('change',()=>{grids[key]=input.checked;savePreference('passChartGrids',grids);draw();});
  }
  function resize() {
    const width=canvas.getBoundingClientRect().width;
    const size=Math.min(4096,Math.max(1200,Math.ceil(width*(globalThis.devicePixelRatio || 1))));
    if (canvas.width!==size) {canvas.width=canvas.height=size;draw();}
  }
  if (typeof ResizeObserver==='function') new ResizeObserver(resize).observe(canvas);
  globalThis.addEventListener?.('resize',resize);
  resize();draw();
  button.addEventListener('click',()=>{
    if (!model) return;
    const output=document.createElement('canvas');output.width=output.height=2400;
    const {target,result}=model;
    render(output,model,field,grids,true);
    output.toBlob(blob=>{
      if (!blob) return;
      const link=document.createElement('a'), url=URL.createObjectURL(blob);
      link.href=url;link.download=(target.name || target.id || 'satellite').replace(/[<>:"/\\|?*]/g,'-')+'_'+utc(result.start).replace(/[: ]/g,'-')+'_UTC.png';
      link.click();setTimeout(()=>URL.revokeObjectURL(url),1000);
    },'image/png');
  });
  function renderPhotometry() {
    const geometry=model?.lighting;
    light.hidden=!Number.isFinite(geometry?.lit);
    if (light.hidden) return;
    const {diameterM,albedo}=getPhotometry();
    const flux=fluxRatio(diameterM,albedo,geometry.range,geometry.cosPhase,geometry.lit,geometry.sunRange);
    let label='At '+utc(field.time)+' UTC · Sun altitude '+geometry.sunElevation.toFixed(1)+'° · Sunlit '+(geometry.lit*100).toFixed(0)+'%';
    if (flux===0) label+=' · No reflected sunlight';
    else if (Number.isFinite(flux)) label+=' · Estimated V '+visualMagnitude(flux).toFixed(2)+' mag';
    if (label!==light.textContent) light.textContent=label;
  }
  function clear(message) {
    model=null;button.disabled=true;light.hidden=true;light.textContent='';draw();
    summary.textContent=message;
  }
  function setReference(catalog,site,at,time) {
    setField(catalog.world,site,time);
    model.lighting=at(time,true);
    renderPhotometry();draw();button.disabled=false;
  }
  const forecast=bindWeekPasses(panel,({catalog,target,site,start,minElevation},row,message,manual,time=row?.peak)=>{
    if (focused && !manual) return;
    focused=null;context=null;++generation;
    if (!row) {
      setField(catalog.world,site,start);clear(message || 'Searching seven days of trajectory…');return;
    }
    const at=groundObserver(catalog,target,site);
    const times=new Set([row.start,row.peak,row.stop,...row.windows.flatMap(w=>[w.start,w.peak,w.stop])]);
    const count=Math.max(12,Math.min(720,Math.ceil((row.stop-row.start)/4000)));
    for (let i=1;i<count;i++) times.add(row.start+i*(row.stop-row.start)/count);
    const points=[];
    for (const time of [...times].sort((a,b)=>a-b)) {
      const look=at(time);if (look) points.push({time,azimuth:look.azimuth,elevation:Math.max(0,look.elevation)});
    }
    if (!points.length) {clear('No trajectory for the selected pass.');return;}
    model={target,site,result:{...row,points},windows:row.windows};
    setReference(catalog,site,at,time);
    summary.textContent=(row.hasRise?'Rise ':'Visible from ')+utc(row.start)+' UTC · '+(row.hasSet?'Set ':'Visible through ')+utc(row.stop)+
      ' UTC · Geometric maximum '+row.elevation.toFixed(1)+'° at '+utc(row.peak)+' UTC.'+
      (row.windows.length?' Gold: satellite sunlit at ≥'+minElevation+'° with Sun below −6°.':'');
  },jump);
  function update(catalog,target,site,time) {
    if (focused && (focused.catalog!==catalog || focused.target!==target || focused.site!==site ||
        time<focused.window.start-100 || time>focused.window.stop+100)) {
      const sameSelection=focused.catalog===catalog && focused.target===target && focused.site===site;
      focused=null;context=null;++generation;
      if (sameSelection) forecast.restore();
    }
    forecast.update(catalog,target,site,time);
    if (!site || !target || !catalog || !Number.isFinite(time)) {
      if (context && context.catalog===catalog && context.site===site && context.target===target &&
          (!site || !catalog || field && Math.abs(field.time-time)<1000)) return;
      ++generation;context={catalog,site,target};setField(catalog?.world,site,time);
      clear(!site?'Choose an observation site in Observe.':'Select a satellite to see its pass.'); return;
    }
    if (!focused || context===focused) {if (model) renderPhotometry();return;}
    context=focused;
    const {window}=focused,ticket=++generation;
    setField(catalog.world,site,window.peak);clear('Tracing the selected observing window…');
    const runs=passIntervals(target,Math.max(catalog.world.t0,window.start-day),Math.min(catalog.world.t1,window.stop+day));
    const at=groundObserver(catalog,target,site);
    const cancelled=()=>generation!==ticket;
    void passAtWindow(at,runs,window,cancelled).then(result=>{
      if (!result || cancelled()) return;
      if (result.kind!=='pass') {
        summary.textContent='The selected observing window is outside the available pass. Refresh the observing list.';
        return;
      }

      if (window) {
        // Insert the exact threshold crossings into the trajectory for the
        // highlight. Sub-second differences at horizon roots are clamped.
        for (const epoch of [window.start,window.peak,window.stop]) {
          if (epoch<result.start || epoch>result.stop || result.points.some(p=>p.time===epoch)) continue;
          const angles=at(epoch);
          if (angles) result.points.push({time:epoch,azimuth:angles.azimuth,elevation:Math.max(0,angles.elevation)});
        }
        result.points.sort((a,b)=>a.time-b.time);
      }
      model={target,site,result,window};
      setReference(catalog,site,at,window.peak);
      summary.textContent=(result.hasRise?'Rise ':'Visible from ')+utc(result.start)+' UTC · '+
        (result.hasSet?'Set ':'Visible through ')+utc(result.stop)+' UTC · Geometric maximum '+result.elevation.toFixed(1)+'° at '+utc(result.peak)+' UTC.'+
        (result.hasRise && result.hasSet?'':' Pass limited by search or ephemeris coverage.')+
        (window?' Observing window (gold) '+utc(window.start)+' → '+utc(window.stop)+' UTC.':'');
    }).catch(()=>{
      if (!cancelled()) clear('Could not compute this pass from the available trajectory.');
    });
  }
  return {update,setStars(catalog) {
    if (!catalog || catalog===starCatalog) return;
    starCatalog=catalog;stars=null;
    if (skyContext) {
      const {world,site,time}=skyContext;skyContext=null;
      setField(world,site,time);draw();
    }
  },showWindow(catalog,target,site,window) {
    focused={catalog,target,site,window};context=null;
    update(catalog,target,site,window.peak);
  }};
}
