import { findPass, passIntervals } from './ground-observer.js';

const day=86400000, minute=60000;

// Use local mean solar time from longitude. A site's civil timezone cannot be
// inferred reliably from longitude and it may differ from the browser's zone.
export function nightBounds(date,longitude) {
  const midday=Date.parse(date+'T12:00:00Z')-longitude*day/360;
  return [midday,midday+day];
}

export function nightDate(time,longitude,sunElevation) {
  let local=time+longitude*day/360;
  const hour=new Date(local).getUTCHours();
  if (hour<12 && (Number.isFinite(sunElevation)?sunElevation<0:hour<6)) local-=day;
  return new Date(local).toISOString().slice(0,10);
}

function overlap(left,right) {
  const runs=[];
  for (const [a,b] of left) for (const [c,d] of right) {
    if (Math.min(b,d)>Math.max(a,c)) runs.push([Math.max(a,c),Math.min(b,d)]);
  }
  return runs;
}

// Enumerate each positive interval, preserving gaps and clipped endpoints.
async function sections(margin,runs,step,cancelled) {
  const parts=[];
  let sampled=false,missing=false;
  const value=t=>{
    const h=margin(t);
    if (Number.isFinite(h)) { sampled=true;return h; }
    missing=true;return null;
  };
  for (const [start,end] of runs) {
    let cursor=start;
    while (cursor<end) {
      if (cancelled()) return null;
      const pass=await findPass(value,[[cursor,end]],step,cancelled);
      if (!pass || cancelled()) return null;
      if (pass.none) break;
      const last=pass.set ?? pass.end;
      if (last>pass.begin) parts.push({start:pass.begin,stop:last,peak:pass.peak});
      // Roots converge within 100 ms. Step beyond that tolerance before
      // searching for another pass so the same crossing cannot recur.
      cursor=Math.max(last+150,cursor+150);
    }
  }
  return {parts,sampled,missing};
}

export async function observingNight(sunAt,bounds,coverage,sunLimit,cancelled=()=>false) {
  const runs=overlap([bounds],coverage);
  const search=await sections(t=>{
    const h=sunAt(t);
    return Number.isFinite(h)?sunLimit-h+1e-10:null;
  },runs,5*minute,cancelled);
  if (!search) return null;
  const duration=runs.reduce((sum,[a,b])=>sum+b-a,0);
  return {runs:search.parts.map(p=>[p.start,p.stop]),sampled:search.sampled,
    partial:search.missing || duration<bounds[1]-bounds[0]-1};
}

function lightingMargin(fraction,mode) {
  if (!Number.isFinite(fraction)) return null;
  if (mode==='sunlit') return fraction;
  if (mode==='full') return fraction-(1-1e-8);
  if (mode==='shadow') return 1e-8-fraction;
  return null;
}

export function bestElevation(at,from,to,hint) {
  let bestTime=from,best=-Infinity;
  function sample(t) {
    const e=at(t)?.elevation;
    if (Number.isFinite(e) && e>best) {best=e;bestTime=t;}
    return e ?? -Infinity;
  }
  sample(from);sample(to);
  if (hint>=from && hint<=to) sample(hint);
  // Smooth Earth-orbit passes have a single summit; long arcs can have multiple.
  // Bracket the highest sampled summit before refining it.
  const grid=Math.min(30000,(to-from)/12);
  if (grid>0) {
    for (let t=from+grid;t<to;t+=grid) sample(t);
    let lo=Math.max(from,bestTime-grid),hi=Math.min(to,bestTime+grid);
    for(let i=0;i<20 && hi-lo>100;i++) {
      const l=(2*lo+hi)/3,r=(lo+2*hi)/3;
      if (sample(l)>sample(r)) hi=r; else lo=l;
    }
  }
  return {time:bestTime,elevation:best};
}

// Thresholds apply throughout each returned interval. Shadow entry/exit can
// split a single geometric pass into two distinct observable windows.
export async function observingWindows(at,runs,{minElevation,lighting},cancelled=()=>false) {
  const passes=await sections(t=>{
    const e=at(t)?.elevation;
    return Number.isFinite(e)?e-minElevation+1e-10:null;
  },runs,30000,cancelled);
  if (!passes) return null;
  let missing=passes.missing;
  const rows=[];
  for (const pass of passes.parts) {
    let accepted=[pass];
    if (lighting!=='any') {
      const lit=await sections(t=>lightingMargin(at(t,true)?.lit,lighting),[[pass.start,pass.stop]],10000,cancelled);
      if (!lit) return null;
      accepted=lit.parts;missing ||= lit.missing;
    }
    for (const arc of accepted) {
      if (cancelled()) return null;
      // Refined roots can land on either side by up to 100 ms. Keep the
      // instant opened on the map inside all of the requested thresholds.
      const inset=Math.min(100,(arc.stop-arc.start)/3);
      const peak=bestElevation(at,arc.start+inset,arc.stop-inset,pass.peak), mid=at(peak.time,true);
      if (mid) rows.push({start:arc.start,stop:arc.stop,peak:peak.time,elevation:peak.elevation,
        sunElevation:mid.sunElevation,lit:mid.lit});
    }
  }
  return {rows,sampled:passes.sampled,missing};
}

export function nightTargetRuns(target,night) {
  if (!night.length) return [];
  return overlap(night,passIntervals(target,night[0][0],night.at(-1)[1]));
}
