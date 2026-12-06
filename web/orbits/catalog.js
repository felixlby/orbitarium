import { linkStationModules, stationSolution } from './station-modules.js';
import { World, defaultTrail } from '../model.js';
import { mapEphemeris } from '../ephemeris.js';
import { RE_KM, segmentAt } from '../states.js';
import { sampleInertial } from './tle.js';
import { apply, sceneRotation } from '../frames.js';

export function orbitCoverage(target, time) {
  const segment = target.track && segmentAt(target.track, time);
  const sat = stationSolution(target.stationMember,time)?.target.sat || target.sat;
  let nearestMs = null;
  if (!segment) {
    for (const arc of target.track?.segments || []) {
      const endpoint = time < arc.t0_ms ? arc.t0_ms : arc.t1_ms;
      if (nearestMs === null || Math.abs(endpoint-time) < Math.abs(nearestMs-time)) nearestMs = endpoint;
    }
  }
  return {kind:segment ? 'samples' : sat && !(time < sat.earliestMs) ? 'tle' : 'none', segment:segment || null, nearestMs,
    tleEpochMs:sat ? (sat.satrec.jdsatepoch-2440587.5)*86400000 : null};
}

// Tessellate each native interval in the displayed frame. Testing the quarter
// points as well as the midpoint catches inflections in cubic Hermite data.
function* sampledRun(segment, start, stop, future, position, toleranceKm) {
  const points = [], times = [];
  let evaluations = 0;
  const first = position(start);
  points.push(...first);
  times.push(start);
  function* refine(a, pa, b, pb) {
    const mid = (a+b)/2;
    if (++evaluations % 8 === 0) yield;
    const pm = position(mid);
    // For distant interplanetary objects, bound angular error (~0.02 arcsec
    // detailed, ~0.08 arcsec batched) instead of generating sub-km chords at AU scales.
    const tolerance = Math.max(toleranceKm/RE_KM,Math.hypot(...pm)*2e-7*toleranceKm);
    function deviation(p, fraction) {
      const offset = k => p[k]-(pa[k]+fraction*(pb[k]-pa[k]));
      return Math.hypot(offset(0),offset(1),offset(2));
    }
    if (b-a>1 && (deviation(pm,.5)>tolerance || deviation(position((a+mid)/2),.25)>tolerance ||
        deviation(position((mid+b)/2),.75)>tolerance)) {
      yield* refine(a,pa,mid,pm);
      yield* refine(mid,pm,b,pb);
    } else {
      points.push(...pb);
      times.push(b);
    }
  }
  const grid = segment.gridStart ?? segment.t0_ms, step = segment.step_s*1000;
  let a = start, pa = first;
  for (let k = Math.floor((start-grid)/step)+1; a<stop; k++) {
    const b = Math.min(stop,grid+k*step);
    if (b<=a) continue;
    const pb = position(b);
    yield* refine(a,pa,b,pb);
    a=b; pa=pb;
  }
  return {points,times,future};
}

export class OrbitCatalog {
  constructor(pack) {
    this.world = new World(pack.core, { targets: [], regimes: pack.regimes }, mapEphemeris());
    this.world.frame = 'eci';
    this.targets = pack.targets.map(target => ({...target}));
    this.stationGroups = linkStationModules(this.targets);
    this.byId = new Map(this.targets.map(t => [t.id, t]));
    for (const t of this.targets) {
      const cislunar=t.source==='catalog' || /^(?:EM_|LUNAR_ORBIT$|CISLUNAR_HEO$|TRANSLUNAR$)/.test(t.regime);
      t.color = cislunar ? '#ffffff' : (this.world.regimes.get(t.regime) || this.world.regimes.get('OTHER')).color;
      t.span = t.sat ? { past: t.sat.periodMinutes*60, future: t.sat.periodMinutes*60 } : defaultTrail(t, this.world.window_s);
    }
    this.state = new Float64Array(6);
  }

  // Both adapters write a geometric geocentric ICRF state in km and km/s.
  stateAt(target, time, out) {
    const sat = stationSolution(target.stationMember,time)?.target.sat || target.sat;
    if (sat) return sampleInertial(sat, this.world, time, time / 86400000 + 2440587.5, out, 0, true);
    // Alternate TLEs for deep-space missions may describe only the launch phase.
    return !!this.world.stateAt(target, time, out);
  }

  positionAt(target, time, out, i = 0) {
    if (!this.stateAt(target, time, this.state)) return false;
    const [x,y,z] = this.state;
    out[i] = x / RE_KM; out[i+1] = z / RE_KM; out[i+2] = -y / RE_KM;
    return true;
  }

  trail(target, now, lookaheadMs = 0) {
    const job = this.trailSteps(target,now,lookaheadMs);
    let step;
    do { step = job.next(); } while (!step.done);
    return step.value;
  }

  *trailSteps(target, now, lookaheadMs, {batch = false, span, maxTurns = Infinity} = {}) {
    const orbit = stationSolution(target.stationMember,now)?.target || target;
    span ??= orbit.span;
    const { frame, frames } = this.world;
    const basis = new Float64Array(9), rotation = new Float64Array(9);
    const runs = [];
    const sections = target.track?.segments || (target.sat ? [{t0_ms:this.world.t0, t1_ms:this.world.t1,
      step_s:orbit.sat.periodMinutes*60/320}] : []);
    for (const future of [false, true]) {
      const from = Math.max(this.world.t0, future ? now : now - 1000 * span.past);
      const to = Math.min(this.world.t1, future ? now + 1000 * span.future + lookaheadMs : now + lookaheadMs);
      for (const seg of sections) {
        const start = Math.max(from, seg.t0_ms), stop = Math.min(to, seg.t1_ms);
        if (stop <= start) continue;
        if (target.track) {
          // Sample this specific solution on both sides of its own interval.
          // A lookup by time alone would select the next source at a shared endpoint.
          const position = time => {
            this.world.stateOnSegment(target,seg,time,this.state);
            const [x,y,z] = this.state;
            const p = [x/RE_KM,z/RE_KM,-y/RE_KM];
            if (frame!=='eci') {
              sceneRotation(frames.matrix(frame,time,basis),rotation);
              apply(rotation,p,p);
            }
            return p;
          };
          runs.push(yield* sampledRun(seg,start,stop,future,position,batch ? 2 : .5));
          yield;
          continue;
        }
        const maxSamples = batch ? 48 : 2048;
        // Long custom windows may cover many revolutions. Sample every revolution to avoid aliasing loops into chords.
        const periodMs=orbit.sat.periodMinutes*60000;
        const budgetStep=(span[future?'future':'past']*1000+lookaheadMs)/maxSamples;
        const step = Math.max(seg.step_s*500,Math.min(budgetStep,periodMs/(batch ? 48 : 160)));
        let points = [], times = [];
        let lastSolution;
        const append = t => {
          if (target.stationMember) {
            const solution = stationSolution(target.stationMember,t)?.target || target;
            if (lastSolution && lastSolution !== solution) flush();
            lastSolution = solution;
          }
          const index = points.length;
          if (!this.positionAt(target,t,points,index)) { flush(); return; }
          if (frame !== 'eci') {
            sceneRotation(frames.matrix(frame,t,basis),rotation);
            apply(rotation,points,points,index,index);
          }
          times.push(t);
        };
        const flush = () => {
          if (times.length>=2) runs.push({points,times,future});
          points=[]; times=[];
        };
        // A large group can contain millions of repeated revolutions. Spread real
        // arcs across its requested window and never connect across omitted time.
        const duration=stop-start, sampled=Math.min(duration,maxTurns*periodMs);
        const pieces=sampled<duration ? Math.min(4,maxTurns+1) : 1;
        const length=sampled/pieces;
        for (let i=0;i<pieces;i++) {
          const a=pieces===1 ? start : start+(duration-length)*i/(pieces-1);
          const b=i===pieces-1 ? stop : a+length;
          append(a);
          for (let k=Math.floor((a-seg.t0_ms)/step)+1; seg.t0_ms+k*step<b; k++) {
            append(seg.t0_ms+k*step);
            if (k%16 === 0) yield;
          }
          append(b);
          flush();
          yield;
        }
      }
    }
    return runs;
  }
}
