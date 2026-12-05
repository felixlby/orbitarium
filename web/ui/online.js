import { utc } from './format.js';
import { decodeTrack } from '../loader.js';
import { listMissions, fetchTrajectory } from '../orbits/sscweb.js';
import { decodeArc, isDesktop, publishedScope, saveArc } from '../data/import-store.js';
import { mergeTracks } from '../data/package.js';
import { sampleSegment, sampleTrack } from '../states.js';

const isoShort = value => Number.isFinite(Date.parse(value)) ? utc(Date.parse(value)).slice(0, 16) : 'unknown';
const spacecraftId = /^-[1-9]\d{0,8}$/;

// The Inspector trail renderer uses regular grids and a single anchor per target.
export function inspectorTrack(world, track, center) {
  const segments = [], moon = new Float64Array(6);
  for (const seg of track.segments) {
    const start = Math.max(world.t0,seg.t0_ms), end = Math.min(world.t1,seg.t1_ms);
    if (start >= end) continue;
    const changeCenter = (seg.center ?? track.center) !== center;
    if (!changeCenter && seg.gridStart == null && start === seg.t0_ms && end === seg.t1_ms) {
      segments.push(seg);
      continue;
    }
    const grid = seg.gridStart ?? seg.t0_ms, step = seg.step_s * 1000;
    const first = grid + Math.ceil((start-grid)/step)*step, last = grid + Math.floor((end-grid)/step)*step;
    const edges = [...new Set([start,...[first,last].filter(t=>start<t && t<end),end])].sort((a,b)=>a-b);
    for (let k=0; k+1<edges.length; k++) {
      const left=edges[k], right=edges[k+1], n=left===first && right===last ? Math.round((right-left)/step)+1 : 2;
      const dt=(right-left)/(n-1), rv=new Float64Array(6*n);
      const sigma=seg.sigma && new Float32Array(n);
      for (let i=0; i<n; i++) {
        const time=left+i*dt;
        sampleSegment(seg,time,rv,6*i);
        if (sigma) sigma[i]=seg.sigma[Math.round((time-grid)/step)];
        if (changeCenter) {
          sampleTrack(world.moonTrack,time,moon);
          for (let j=0; j<6; j++) rv[6*i+j] += (center==='moon' ? -1 : 1)*moon[j];
        }
      }
      segments.push({...seg,t0_ms:left,t1_ms:right,n,step_s:dt/1000,rv,sigma,center,
        gridStart:undefined,sub:undefined,join:'gap',openStart:left===seg.t0_ms && seg.openStart,
        openEnd:right===seg.t1_ms && seg.openEnd});
    }
  }
  return {...track,center,segments,t0_ms:segments[0]?.t0_ms,t1_ms:segments.at(-1)?.t1_ms};
}

export function restoreMissionTracks(world, savedArcs) {
  const pending = new Map();
  for (const wire of savedArcs) {
    if (wire.source !== 'mission') continue;
    const target = world.byId.get(wire.id);
    if (!target) continue;
    const {track} = decodeArc(wire);
    if (track.t0_ms >= world.t1 || track.t1_ms <= world.t0) continue;
    pending.set(target,mergeTracks(pending.get(target) || target.track,track));
  }
  for (const [target,track] of pending) {
    const fitted = inspectorTrack(world,track,target.track?.center || track.center);
    if (!fitted.segments.some(seg=>seg.product)) continue;
    target.track = fitted;
    target.draw = true;
  }
  return pending.size;
}

function sscTarget(world, mission) {
  const normalize = s => String(s || '').toLowerCase().replace(/[^a-z0-9]/g, '');
  const base = mission.id.replace(/pred(?:ict)?$/, '');
  const keys = new Set([normalize(base), normalize(mission.name)]);
  const existing = world.targets.find(t => !t.removed && t.source !== 'request' && t.cat.ssc_id === mission.id);
  if (existing) return existing;
  const matches = world.targets.filter(t => !t.removed && t.source !== 'request' &&
    [t.id, t.cat.name, t.cat.label, t.cat.ssc_id?.replace(/pred(?:ict)?$/, ''), ...(t.cat.aliases || [])]
      .some(key => keys.has(normalize(key))));
  return matches.length === 1 ? matches[0] : null;
}

function resolveTarget(targets, raw) {
  const value = raw.trim().toLowerCase();
  const match = targets.find(({ cat, source, removed }) => !removed && source !== 'request' && [cat.horizons_id, cat.id, cat.name, cat.label, ...(cat.aliases || [])]
    .some(key => key != null && String(key).toLowerCase() === value));
  if (match && !match.cat.horizons_id) throw new Error('This catalog target has no Horizons ID. Use Fetch catalog for its published trajectory.');
  if (match) return { id: String(match.cat.horizons_id), target: match };
  if (spacecraftId.test(value)) return { id: value, target: null };
  throw new Error('Choose a catalog name or enter a negative Horizons spacecraft ID, such as -85.');
}

async function request(channel, data) {
  let response;
  try {
    response = await fetch('/api/' + channel, { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(data), signal: AbortSignal.timeout(channel === 'catalog' ? 180000 : 120000) });
  } catch (err) {
    throw new Error(err.name === 'TimeoutError' ? 'The online request timed out. Try again later.' : 'The desktop data service is unavailable. Reopen Orbitarium.lnk and retry.');
  }
  const doc = await response.json();
  if (!response.ok || doc.error) throw new Error(doc.error || `Data service returned HTTP ${response.status}.`);
  return doc;
}

export async function setupOnline(world, acceptTrack, savedArcs) {
  const get = id => document.getElementById(id);
  if (!isDesktop()) {get('online-data').hidden=true;return;}
  const panel = get('online-data'), input = get('horizons-input'), message = get('online-message');
  const catalogButton = get('online-catalog'), submit = get('horizons-fetch'), edition = window.ORBITARIUM_EDITION;
  const sscButton = get('ssc-fetch'), select = get('ssc-mission');
  let missions = [], busy = false;
  const windowText = [world.t0, world.t1].map(t => utc(t).slice(0, 16)).join(' → ') + ' UTC';
  const report = (msg, failed = false) => { message.textContent = msg; message.classList.toggle('warn', failed); };
  const editionText = e => e ? `Published ${isoShort(e.built)} · checked ${isoShort(e.checked)} UTC`
    : `Bundled edition · built ${isoShort(world.meta.built_utc)} UTC`;
  get('online-edition').textContent = editionText(edition);
  const outside = Date.now() < world.t0 || Date.now() > world.t1;
  get('horizons-window').textContent = 'Scene window · ' + windowText + (outside ? '. Today is outside this window.' : '');
  const options = get('horizons-options');
  for (const { cat } of world.targets.filter(t => t.cat.horizons_id)) {
    const option = document.createElement('option');
    option.value = cat.name;
    option.label = 'Horizons ' + cat.horizons_id;
    options.append(option);
  }
  async function run(work) {
    if (busy) return;
    busy = true;
    select.disabled = submit.disabled = catalogButton.disabled = sscButton.disabled = true;
    try { await work(); }
    catch (err) { report(err.message, true); }
    finally {
      busy = sscButton.disabled = false;
      submit.disabled = catalogButton.disabled = !window.ORBITARIUM_DESKTOP;
      select.disabled = !missions.length;
    }
  }
  if (edition && sessionStorage.getItem('orbitarium.showEdition') === edition.revision) {
    sessionStorage.removeItem('orbitarium.showEdition');
    panel.open = true;
    report(`Loaded ${world.targets.length} native targets. Search Targets to select one.`);
  }
  async function remember(doc, target, source) {
    const key = source === 'sscweb' ? 'ssc_id' : 'horizons_id';
    const row = {id:target?.id || source+'-'+doc.id, name:doc.name, source, track:doc.track,
      metadata:{[key]:doc.id}, retrieved:doc.retrieved, inspectorWindow:[world.t0,world.t1]};
    await saveArc(publishedScope,row);
    return 'Saved '+acceptTrack(doc,target,source)+' to local database';
  }
  try {
    for (const wire of savedArcs) {
      if (!['sscweb','horizons'].includes(wire.source)) continue;
      const row=decodeArc(wire);
      if (row.track.t0_ms < world.t0 || row.track.t1_ms > world.t1) continue;
      const id = row.metadata.ssc_id || row.metadata.horizons_id;
      acceptTrack({id,name:row.name,track:row.track,retrieved:row.retrieved || world.meta.built_utc},world.byId.get(row.id),row.source,true);
    }
  } catch { report('Some saved trajectories could not be restored.',true); }
  catalogButton.addEventListener('click', () => run(async () => {
    report('Checking the latest Cislunar Eye publication…');
    const latest = await request('catalog', {});
    if (latest.revision === edition?.revision) {
      get('online-edition').textContent = editionText(latest);
      report('The loaded catalog matches the latest publication.');
    } else {
      sessionStorage.setItem('orbitarium.showEdition', latest.revision);
      location.reload();
    }
  }));
  get('horizons-form').addEventListener('submit', e => {
    e.preventDefault();
    void run(async () => {
      const { id, target } = resolveTarget(world.targets, input.value);
      const center = target?.regime.key === 'LUNAR_ORBIT' ? 'moon' : 'earth';
      report(`Fetching Horizons ${id} for the scene window…`);
      const doc = await request('horizons', { id, center, start: world.t0, end: world.t1 });
      if (doc.id !== id || doc.track?.center !== center || !Number.isFinite(Date.parse(doc.retrieved))) {
        throw new Error('The response did not match the requested Horizons target.');
      }
      const status = await remember({ ...doc, track: decodeTrack(doc.track) }, target, 'horizons');
      const { t0_ms, n, step_s } = doc.track.segments[0];
      const stop = t0_ms + (n - 1) * step_s * 1000;
      const coverage = t0_ms > world.t0 || stop < world.t1 ? ` · coverage ${utc(t0_ms)} → ${utc(stop)} UTC` : '';
      report(`${status} · retrieved ${isoShort(doc.retrieved)} UTC${coverage}.`);
    });
  });
  function missionCoverage() {
    const mission = missions[select.selectedIndex];
    get('ssc-coverage').textContent = mission ? 'Product coverage · ' + utc(mission.start).slice(0, 10)
      + ' → ' + utc(mission.end).slice(0, 10) + ' UTC' : '';
  }
  select.addEventListener('change', () => { missionCoverage(); report(''); });
  sscButton.addEventListener('click', () => run(async () => {
    if (!missions.length) {
      report('Reading the SSCWeb mission directory…');
      missions = await listMissions(world.t0, world.t1);
      if (!missions.length) throw new Error('No SSCWeb missions overlap this scene window.');
      select.replaceChildren(...missions.map(m => new Option(m.name + ' · ' + m.id, m.id)));
      if (missions.some(m => m.id === 'ace')) select.value = 'ace';
      sscButton.textContent = 'Fetch';
      missionCoverage();
      report(`${missions.length} trajectory products overlap this scene window. Choose one and click Fetch.`);
      return;
    }
    const mission = missions[select.selectedIndex];
    report('Fetching ' + mission.name + ' from SSCWeb…');
    const doc = await fetchTrajectory(mission, world.t0, world.t1);
    const status = await remember(doc, sscTarget(world, mission), 'sscweb');
    const segs = doc.track.segments, last = segs.at(-1), end = last.t0_ms + (last.n - 1) * last.step_s * 1000;
    report(`${status} · ${utc(segs[0].t0_ms)} → ${utc(end)} UTC`
      + (segs.length > 1 ? ` · ${segs.length} continuous segments.` : '.'));
  }));
}
