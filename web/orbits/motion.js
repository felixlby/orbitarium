import { stationSolution } from './station-modules.js';
import { RE_KM } from '../states.js';
import { positionKnots, positionWeights, interpolatePosition } from './state-window.js';

// TLE endpoints and native ephemerides share geocentric state units and the Hermite evaluator.
export class OrbitMotion {
  constructor(catalog) {
    this.catalog = catalog;
    this.state = new Float64Array(6);
    this.weights = new Float64Array(positionKnots);
    this.windows = new Map();
    this.workers = [];
    this.sequence = 0;
    const lines = [];
    this.slots = catalog.targets.map(({sat})=>sat ? lines.push(sat.tle1 ? [sat.tle1,sat.tle2] : {satrec:sat.satrec,earliestMs:sat.earliestMs})-1 : -1);
    this.lines = lines;
  }
  async prepare(time,onProgress) {
    if (!this.lines.length) return;
    const url = URL.createObjectURL(new Blob([ORBIT_WORKER_SOURCE],{type:'text/javascript'}));
    const count=Math.min(4,Math.max(1,(navigator.hardwareConcurrency || 2)-1),Math.ceil(this.lines.length/2048));
    this.slotCount=this.lines.length;
    let prepared=0;
    const chunk=Math.ceil(this.slotCount/count);
    try {
      await new Promise((resolve,reject)=>{
        for (let i=0;i<count;i++) {
          const offset=i*chunk, worker=new Worker(url);
          this.workers.push(worker);
          worker.onerror=event=>{
            this.failed=true;
            reject(new Error(event.message || 'Orbit worker failed.'));
          };
          worker.onmessage=({data})=>{
            const job=this.pending;
            if (!job || data.id!==job.id) return;
            if (data.prepared != null) {
              prepared+=data.prepared;
              onProgress(prepared/this.slotCount);
              return;
            }
            if (data.positions) {
              if (!job.cancelled) {
                const first=offset+data.first;
                job.rv.set(data.positions,3*first);
                job.ready.fill(1,first,first+data.positions.length/3);
                job.revision++;
              }
              if (!data.done) return;
            } else if (!job.cancelled) {
              job.rv.set(data.rv,offset*job.stride);
              if (data.direct.length) job.direct.set(data.direct,offset);
            }
            if (--job.remaining) return;
            this.pending=null;
            if (job.cancelled) {
              const {start,end}=this.latest;
              this.request(start,end);
              return;
            }
            if (job.start===job.end) this.snapshot=job;
            else this.windows.set(job.start,job);
            resolve();
          };
        }
        const start=this.startAt(time);
        this.request(start,Math.min(start+12000,this.catalog.world.t1),chunk,Boolean(onProgress));
        this.lines=null;
      });
    } finally { URL.revokeObjectURL(url); }
  }
  startAt(time,span = 12000) {
    const {t0,t1} = this.catalog.world;
    return Math.max(t0,Math.floor(Math.min(time,t1-1)/span)*span);
  }
  request(start,end,chunk,reportProgress=false) {
    if (this.pending) {
      if (!this.pending.cancelled && this.pending.start===start && this.pending.end===end) return;
      this.latest={start,end};
      if (!this.pending.cancelled) {
        this.pending.cancelled=true;
        for (const worker of this.workers) worker.postMessage({cancel:this.pending.id});
      }
      return;
    }
    const stride=start===end ? 3 : end-start>60000 ? 3*positionKnots : 12, id=++this.sequence;
    this.pending={start,end,id,stride,remaining:this.workers.length,rv:new Float64Array(this.slotCount*stride),
      direct:new Uint8Array(stride===3 ? 0 : this.slotCount),
      ready:stride===3 ? new Uint8Array(this.slotCount) : null,revision:0};
    this.workers.forEach((worker,i)=>{
      const init=chunk ? {lines:this.lines.slice(i*chunk,(i+1)*chunk),quat:this.catalog.world.quat,reportProgress} : {};
      worker.postMessage({...init,start,end,id,stride});
    });
  }
  partialSnapshot(time) {
    const job=this.pending;
    return job?.ready && !job.cancelled && job.start===time && job.revision ? job : null;
  }
  copyPartial(snapshot,time,positions,valid) {
    for (let i=0;i<valid.length;i++) {
      const target=this.catalog.targets[i];
      const shared=target.stationMember && stationSolution(target.stationMember,time);
      const slot=this.slots[shared ? shared.index : i];
      if (!snapshot.ready[slot]) continue;
      this.copySnapshot(snapshot.rv,slot,i,positions,valid);
    }
  }
  copySnapshot(rv,slot,i,positions,valid) {
    const a=3*slot,j=3*i;
    valid[i]=Number.isFinite(rv[a]);
    positions[j]=rv[a]/RE_KM; positions[j+1]=rv[a+2]/RE_KM; positions[j+2]=-rv[a+1]/RE_KM;
  }
  update(time, positions, valid, direction = 1, rate = 1) {
    const {t0,t1}=this.catalog.world;
    const span=rate>16 ? 768000 : rate>1 ? 60000 : 12000;
    let window;
    for (const [key,item] of this.windows) {
      if (time>=key && (time<item.end || time===t1 && item.end===t1)) window=item;
      if (item.end<time-span || key>time+span) this.windows.delete(key);
    }
    const snapshot=!window && this.snapshot?.start===time ? this.snapshot.rv : null;
    if (this.workers.length && !this.failed) {
      if (!window && !snapshot) {
        if (!direction) this.request(time,time);
        else if (!this.pending || this.pending.cancelled || this.pending.start>time || this.pending.end<=time) {
          // Start a miss at the playhead so a fast clock cannot outrun a nearly expired window.
          if (this.pending?.cancelled && this.latest.start<=time && this.latest.end>time) return false;
          const start=direction<0 ? Math.max(t0,time-span) : time;
          const end=direction<0 ? time : Math.min(t1,time+span);
          if (start<end) this.request(start,end);
          else this.request(time,time);
        }
        return false;
      }
      if (direction && !this.pending && window) {
        const next=direction<0 ? Math.max(t0,window.start-span) : window.end;
        const end=direction<0 ? window.start : Math.min(next+span,t1);
        if (next<end && !this.windows.has(next)) this.request(next,end);
      }
    }
    const dt=window ? (window.end-window.start)/1000 : 0;
    const u=window ? (time-window.start)/(dt*1000) : 0;
    const polynomial=window?.stride===3*positionKnots;
    if (polynomial) positionWeights(u,this.weights);
    // Every TLE in this window shares the same clock. Only positions are
    // uploaded to the renderer, so calculate the four Hermite weights once.
    const squared=u*u, cubed=squared*u;
    const h00=2*cubed-3*squared+1, h01=-2*cubed+3*squared;
    const h10=(cubed-2*squared+u)*dt, h11=(cubed-squared)*dt;
    for (let i=0; i<valid.length; i++) {
      const target = this.catalog.targets[i];
      const shared = target.stationMember && stationSolution(target.stationMember,time);
      const slot = this.slots[shared ? shared.index : i], j = 3*i;
      if (slot>=0 && snapshot) {
        this.copySnapshot(snapshot,slot,i,positions,valid);
      } else if (slot < 0 || !window || window.direct[slot]) {
        valid[i] = +this.catalog.positionAt(this.catalog.targets[i],time,positions,j);
      } else {
        const rv = window.rv, a = slot*(window.stride || 12);
        valid[i] = Number.isFinite(rv[a]) && (polynomial || Number.isFinite(rv[a+6]));
        if (!valid[i]) continue;
        if (polynomial) interpolatePosition(rv,a,this.weights,this.state);
        else for (let axis=0;axis<3;axis++) {
          const k=a+axis;
          this.state[axis]=h00*rv[k]+h10*rv[k+3]+h01*rv[k+6]+h11*rv[k+9];
        }
        positions[j] = this.state[0]/RE_KM;
        positions[j+1] = this.state[2]/RE_KM;
        positions[j+2] = -this.state[1]/RE_KM;
      }
    }
    return true;
  }
  dispose() { for (const worker of this.workers) worker.terminate(); this.windows.clear(); }
}
