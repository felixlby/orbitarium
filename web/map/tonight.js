import { groundObserver, passIntervals, siteSunAltitude } from './ground-observer.js';
import { distinctStationWindows } from '../orbits/station-modules.js';
import { nightBounds, nightDate, nightTargetRuns, observingNight, observingWindows } from './tonight-windows.js';

const utc=t=>new Date(Math.round(t/1000)*1000).toISOString().slice(0,19).replace('T',' ');
const pageSize=30;

export function bindTonight(panel,getContext,openPass) {
  panel.innerHTML=`<form data-night-form>
    <label>Night of <input type="date" data-night-date required></label>
    <small>Site-local mean solar date · noon to noon</small>
    <label>Minimum elevation (°)<input type="number" data-night-elevation required min="0" max="90" step="any" value="10"></label>
    <label>Maximum Sun altitude (°)<input type="number" data-night-sun required min="-90" max="90" step="any" value="-6"></label>
    <label>Satellite illumination<select data-night-light><option value="sunlit">At least partly sunlit</option><option value="full">Fully sunlit</option><option value="shadow">In full shadow</option><option value="any">Any illumination</option></select></label>
    <label>Targets<select data-night-scope><option value="shown">Selected and shown orbits</option><option value="chosen">My target list</option><option value="all">Entire catalog</option></select></label>
    <div data-night-picker hidden>
      <label>Find targets<input type="search" data-night-query placeholder="Name, ID or NORAD"></label>
      <select data-night-matches multiple size="4" aria-label="Matching targets"></select>
      <button type="button" data-night-add>Add selected targets</button>
      <select data-night-chosen multiple size="3" aria-label="Targets in this search"></select>
      <button type="button" data-night-remove>Remove selected targets</button>
    </div>
    <button type="submit" class="orbit-link" data-night-search>Find observing windows</button>
    <button type="button" class="orbit-link" data-night-stop hidden>Stop</button>
  </form>
  <small data-night-site></small><p role="status" data-night-status></p>
  <div data-night-results></div><div data-night-pages hidden>
    <button type="button" data-night-prev>Previous</button> <span data-night-page></span> <button type="button" data-night-next>Next</button>
  </div>`;
  const el=k=>panel.querySelector('[data-night-'+k+']');
  const status=el('status'),results=el('results'),form=el('form'),date=el('date');
  const scope=el('scope'),matches=el('matches'),chosen=el('chosen');
  let generation=0,lastCatalog,lastSite,manualDate=false,rows=[],page=0,running=false,scopeSnapshot=null;
  const chosenIds=new Set();
  function activeSearch(on) {
    running=on;el('stop').hidden=!on;
    el('search').disabled=on || !lastSite || !lastCatalog;
  }
  function invalidate(message='') {
    ++generation;activeSearch(false);rows=[];page=0;scopeSnapshot=null;
    results.replaceChildren();el('pages').hidden=true;status.textContent=message;
  }
  function updateChoices() {
    const catalog=getContext().catalog;
    matches.replaceChildren();
    if (!catalog || scope.value!=='chosen') return;
    const needle=el('query').value.trim().toLowerCase();
    for (const t of catalog.targets) {
      if (chosenIds.has(t.id) || ![t.id,t.name,t.norad,t.cospar].some(s=>String(s ?? '').toLowerCase().includes(needle))) continue;
      matches.add(new Option(t.name+' · '+(t.norad || t.id),t.id));
      if (matches.length>=60) break;
    }
    chosen.replaceChildren();
    for (const id of chosenIds) {
      const t=catalog.byId.get(id);
      if (t) chosen.add(new Option(t.name+' · '+(t.norad || id),id));
    }
  }
  function displayRows() {
    results.replaceChildren();
    for (const row of rows.slice(page*pageSize,(page+1)*pageSize)) {
      const b=document.createElement('button');
      b.type='button';b.dataset.nightResult=row.target.id;
      const name=document.createElement('strong');name.textContent=row.target.name || row.target.id;
      const t=document.createElement('small');
      t.textContent=utc(row.start)+' → '+(utc(row.start).slice(0,10)===utc(row.stop).slice(0,10)?utc(row.stop).slice(11):utc(row.stop))+' UTC';
      const metrics=document.createElement('small');
      metrics.textContent='Peak '+row.elevation.toFixed(1)+'°'+
        (Number.isFinite(row.sunElevation)?' · Sun '+row.sunElevation.toFixed(1)+'°':'')+
        (Number.isFinite(row.lit)?' · '+Math.round(row.lit*100)+'% sunlit':'');
      b.append(name,document.createElement('br'),t,document.createElement('br'),metrics);
      b.addEventListener('click',()=>{
        const current=getContext();
        if (scopeSnapshot?.catalog===current.catalog && scopeSnapshot.site===current.site) openPass(row);
      });
      results.append(b);
    }
    el('pages').hidden=rows.length<=pageSize;
    const count=Math.ceil(rows.length/pageSize);
    el('page').textContent=(page+1)+' / '+count;
    el('prev').disabled=page===0;el('next').disabled=page>=count-1;
  }
  function refresh(force=false) {
    const {catalog,site,time}=getContext(), changed=lastSite!==site || lastCatalog!==catalog;
    if (!changed && !force) return;
    if (changed) {
      lastSite=site;lastCatalog=catalog;
      invalidate();
      if (catalog) for (const id of chosenIds) if (!catalog.byId.has(id)) chosenIds.delete(id);
      updateChoices();
    }
    el('site').textContent=site?.label || 'Set your observation site in Observe.';
    if (!manualDate && site && catalog && Number.isFinite(time)) {
      const suggested=nightDate(time,site.lon,siteSunAltitude(catalog.world,site)(time));
      if (date.value!==suggested) { date.value=suggested; invalidate(); }
    }
    activeSearch(running);
  }
  async function run() {
    refresh(true);
    const {catalog,site,selected}=getContext();
    if (!catalog || !site || !form.reportValidity()) return;
    invalidate();
    const ticket=generation,cancelled=()=>generation!==ticket;
    const targets=scope.value==='all'?catalog.targets:scope.value==='chosen'?
      [...chosenIds].map(id=>catalog.byId.get(id)).filter(Boolean):
      catalog.targets.filter(t=>t.id===selected || (t.orbitEnabled && !t.hidden));
    if (!targets.length) {status.textContent='Select a target, show an orbit, or choose targets from the catalog.';return;}
    const bounds=nightBounds(date.value,site.lon);
    const filters={minElevation:el('elevation').valueAsNumber,lighting:el('light').value};
    const sunLimit=el('sun').valueAsNumber,world=catalog.world;
    const coverage=world.sunTrack?passIntervals({track:world.sunTrack},Math.max(bounds[0],world.t0),Math.min(bounds[1],world.t1)):[];
    activeSearch(true);scopeSnapshot={catalog,site};
    status.textContent='Calculating solar altitude for '+date.value+'…';
    try {
      const night=await observingNight(siteSunAltitude(world,site),bounds,coverage,sunLimit,cancelled);
      if (!night || cancelled()) return;
      if (!night.runs.length) {
        status.textContent=!night.sampled?'Solar ephemeris unavailable for this site date.':
          'The Sun does not reach '+sunLimit+'° or lower '+(night.partial?'within the available ephemeris.':'during this site night.');
        return;
      }
      let i=0,missing=0,tick=performance.now();
      const expected=night.runs.reduce((s,[a,b])=>s+b-a,0);
      for (const target of targets) {
        if (cancelled()) return;
        const runs=nightTargetRuns(target,night.runs);

        const actual=runs.reduce((s,[a,b])=>s+b-a,0);
        const windows=await observingWindows(groundObserver(catalog,target,site),runs,filters,cancelled);
        if (!windows || cancelled()) return;
        for (const row of windows.rows) rows.push({...row,target});
        if (windows.missing || !windows.sampled || actual+1<expected) missing++;
        i++;
        if (performance.now()-tick>60) {
          status.textContent='Checked '+i+' / '+targets.length+' targets · '+rows.length+' windows';
          await new Promise(resolve=>setTimeout(resolve,0));tick=performance.now();
        }
      }
      rows=distinctStationWindows(rows,selected).sort((a,b)=>a.start-b.start || b.elevation-a.elevation);
      displayRows();
      status.textContent=(rows.length?rows.length+' matching observing window'+(rows.length===1?'':'s'):'No matching observing windows')+
        ' · '+targets.length+' targets checked'+(missing?' · '+missing+' with missing or partial coverage':'')+
        (night.partial?' · Partial solar ephemeris':'');
    } catch {
      if (!cancelled()) { rows=[];displayRows();status.textContent='Unable to calculate windows from the available ephemeris.'; }
    } finally {
      if (!cancelled()) activeSearch(false);
    }
  }
  form.addEventListener('submit',e=>{e.preventDefault();void run();});
  for (const input of [date,el('sun'),el('elevation'),el('light'),scope]) input.addEventListener('input',()=>{
    if (input===date) manualDate=Boolean(date.value);
    invalidate();
    if (input===scope) { el('picker').hidden=scope.value!=='chosen';updateChoices(); }
  });
  el('query').addEventListener('input',updateChoices);
  el('add').addEventListener('click',()=>{
    for (const opt of matches.selectedOptions) chosenIds.add(opt.value);
    invalidate();updateChoices();
  });
  el('remove').addEventListener('click',()=>{
    for (const opt of chosen.selectedOptions) chosenIds.delete(opt.value);
    invalidate();updateChoices();
  });
  el('stop').addEventListener('click',()=>{
    ++generation;activeSearch(false);
    rows=distinctStationWindows(rows,getContext().selected).sort((a,b)=>a.start-b.start || b.elevation-a.elevation);displayRows();
    status.textContent='Search stopped · '+rows.length+' windows from completed targets.';
  });
  el('prev').addEventListener('click',()=>{page--;displayRows();});
  el('next').addEventListener('click',()=>{page++;displayRows();});
  return {refresh};
}
