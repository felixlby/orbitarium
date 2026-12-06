import {findPass, groundObserver, passIntervals} from './ground-observer.js';
import {bestElevation,observingWindows} from './tonight-windows.js';
import {orbitCoverage} from '../orbits/catalog.js';

const week=7*86400000;
const utc=t=>new Date(Math.round(t/1000)*1000).toISOString().slice(0,19).replace('T',' ');

export async function forecastPasses(at,runs,cancelled=()=>false,minElevation=10) {
  const passes=[];
  let sampled=false,missing=false;
  for (const [from,to] of runs) {
    let cursor=from;
    const elevation=t=>{
      const value=at(t)?.elevation;
      if (Number.isFinite(value)) sampled=true;else missing=true;
      return value;
    };
    while (cursor<to) {
      const arc=await findPass(elevation,[[cursor,to]],15000,cancelled);
      if (!arc || cancelled()) return null;
      if (arc.none) break;
      const start=arc.begin, stop=arc.set ?? arc.end;
      if (stop>start) {
        let dark=false,lit=false,unknown=false;
        const windows=[];
        let darkSunlitPeak=null;
        const optical=t=>{
          const state=at(t,true);
          if (!Number.isFinite(state?.sunElevation) || !Number.isFinite(state?.lit)) {unknown=true;return null;}
          dark ||= state.sunElevation<=-6;lit ||= state.lit>0;
          return Math.min(-6-state.sunElevation,state.lit);
        };
        let next=start;
        while (next<stop) {
          const visible=await findPass(optical,[[next,stop]],15000,cancelled);
          if (!visible || cancelled()) return null;
          if (visible.none) break;
          const end=visible.set ?? visible.end;
          if (end>visible.begin) {
            const inset=Math.min(100,(end-visible.begin)/3);
            const best=bestElevation(at,visible.begin+inset,end-inset,arc.peak);
            if (!darkSunlitPeak || best.elevation>darkSunlitPeak.elevation) darkSunlitPeak=best;
            if (minElevation===0) windows.push({start:visible.begin,stop:end,peak:best.time,elevation:best.elevation});
            else {
              const filtered=await observingWindows(at,[[visible.begin,end]],{minElevation,lighting:'any'},cancelled);
              if (!filtered || cancelled()) return null;
              windows.push(...filtered.rows);
            }
          }
          next=Math.max(next+150,end+150);
        }
        const visibility=windows.length?'Dark & sunlit':unknown?'Lighting unknown':
          darkSunlitPeak?'Dark & sunlit below '+minElevation+'°':
          !dark?'Daylight / bright twilight':!lit?'In shadow':'No dark, sunlit interval';
        passes.push({start,stop,peak:arc.peak,elevation:arc.elevation,hasRise:arc.rise!=null,hasSet:arc.set!=null,
          windows,darkSunlitPeak,visibility});
      }
      cursor=Math.max(cursor+150,stop+150);
    }
  }
  return {passes,sampled,missing};
}

export function bindWeekPasses(panel,preview,jump) {
  panel.insertAdjacentHTML('afterbegin','<div class="week-passes"><h4>Seven-day pass forecast</h4><p data-week-status role="status"></p>'+
    '<label>Minimum elevation for dark &amp; sunlit windows (°) <input data-week-min type="number" min="0" max="90" step="any" required value="10"></label>'+
    '<label>Pass (UTC)<select data-week-pass disabled></select></label><p data-week-visibility></p>'+
    '<div><button type="button" class="orbit-link" data-week-jump="start">Start</button> <button type="button" class="orbit-link" data-week-jump="peak">Geometric maximum</button> '+
    '<button type="button" class="orbit-link" data-week-jump="stop">End</button> <button type="button" class="orbit-link" data-week-jump="visible">Sunlit maximum</button></div>'+
    '<button type="button" class="orbit-link" data-week-refresh>Forecast from map time</button></div>');
  const select=panel.querySelector('[data-week-pass]'),status=panel.querySelector('[data-week-status]');
  const threshold=panel.querySelector('[data-week-min]');
  const note=panel.querySelector('[data-week-visibility]'),buttons=[...panel.querySelectorAll('[data-week-jump]')];
  let context,latestTime,rows=[],ticket=0,held=null;
  function choose(manual=false) {
    const row=rows[select.selectedIndex];
    if (manual) held=row;
    for (const btn of buttons) btn.disabled=!row || (btn.dataset.weekJump==='visible' && !row.windows.length);
    if (!row) {note.textContent='';return;}
    const epoch=orbitCoverage(context.target,row.peak).tleEpochMs;
    const notes=['Geometric max '+row.elevation.toFixed(1)+'° at '+utc(row.peak)+' UTC'];
    if (row.darkSunlitPeak) notes.push('Dark & sunlit max '+row.darkSunlitPeak.elevation.toFixed(1)+'° at '+utc(row.darkSunlitPeak.time)+' UTC');
    if (row.windows.length) notes.push('Dark & sunlit at ≥'+context.minElevation+'°: '+
      row.windows.map(w=>utc(w.start)+' → '+utc(w.stop)+' UTC').join(', '));
    else notes.push(row.visibility);
    if (Number.isFinite(epoch)) notes.push('Element epoch '+utc(epoch)+' UTC · pass '+(Math.abs(row.peak-epoch)/86400000).toFixed(1)+
      ' d '+(row.peak>=epoch?'after':'before')+' epoch');
    note.textContent=notes.join(' · ');
    preview(context,row,'',manual);
    if (manual) jump(row.peak);
  }
  select.onchange=()=>choose(true);
  for (const btn of buttons) btn.onclick=()=>{
    const row=rows[select.selectedIndex],key=btn.dataset.weekJump;
    if (row) {
      held=row;
      const time=key==='visible'?row.windows.reduce((a,b)=>a.elevation>=b.elevation?a:b).peak:row[key];
      preview(context,row,'',true,time);
      jump(time);
    }
  };
  function update(catalog,target,site,time,force=false,preserveRow=null) {
    latestTime=time;
    const nearOrigin=context && Math.abs(time-context.start)<300000;
    const nearSelection=held && time>=held.start-1000 && time<=held.stop+1000;
    if (!force && context && context.catalog===catalog && context.target===target && context.site===site &&
        (nearOrigin || nearSelection)) return;
    const id=++ticket,end=time+week;
    const minElevation=threshold.validity.valid?threshold.valueAsNumber:context?.minElevation ?? 10;
    context={catalog,target,site,start:time,end,minElevation};
    rows=[];held=preserveRow;select.replaceChildren();select.disabled=true;choose();
    if (!catalog || !target || !site || !Number.isFinite(time)) {
      status.textContent='Choose a satellite and an observing site.';return;
    }
    const runs=passIntervals(target,Math.max(time,catalog.world.t0),Math.min(end,catalog.world.t1)).filter(([a,b])=>a<b);
    const bounds=utc(time)+' → '+utc(end)+' UTC';
    status.textContent='Searching · '+bounds;
    const at=groundObserver(catalog,target,site);
    preview(context,null,'',force);
    void forecastPasses(at,runs,()=>id!==ticket,minElevation).then(result=>{
      if (!result || id!==ticket) return;
      rows=result.passes;
      const coverage=runs.reduce((n,[a,b])=>n+b-a,0);
      const message=!result.sampled?'No trajectory coverage':rows.length?rows.length+' passes':'No geometric pass';
      status.textContent=message+' · '+bounds+(result.sampled && (coverage<week-1 || result.missing)?' · Partial trajectory coverage':'');
      select.replaceChildren(...rows.map((p,i)=>{
        const from=utc(p.start),to=utc(p.stop),end=from.slice(0,10)===to.slice(0,10)?to.slice(11):to.slice(5);
        return new Option(from.slice(5)+' → '+end+' UTC · Geom '+p.elevation.toFixed(1)+'° · '+
          (p.windows.length?'Dark & sunlit max '+p.darkSunlitPeak.elevation.toFixed(1)+'°':p.visibility),i);
      }));
      if (preserveRow) {
        const index=rows.findIndex(row=>row.start===preserveRow.start);
        if (index>=0) {select.selectedIndex=index;held=rows[index];}
      }
      select.disabled=!rows.length;choose();
      if (!rows.length) preview(context,null,message+'.');
    }).catch(err=>{if (id===ticket) {status.textContent='Forecast unavailable: '+err.message;preview(context,null,status.textContent);}});
  }
  panel.querySelector('[data-week-refresh]').onclick=()=>{
    if (context) update(context.catalog,context.target,context.site,latestTime,true);
  };
  threshold.addEventListener('change',()=>{
    if (!context || !threshold.reportValidity()) return;
    const playhead=latestTime;
    update(context.catalog,context.target,context.site,context.start,true,rows[select.selectedIndex]);
    latestTime=playhead;
  });
  return {update,restore:choose};
}
