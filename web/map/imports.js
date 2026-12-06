import { mapEphemeris } from '../ephemeris.js';
import { catalogCheckCount, keepTrackCatalogURL, openStaticCatalog, previewCatalog, sidecar } from '../data/live-catalog.js';
import { checkedTrack, mergeTracks, readPackage } from '../data/package.js';
import { readCatalogFiles, fromStoredTles, saveCatalog } from '../leo/catalog-import.js';
import { loadTLEFromURL, mergeRecord, TLE_SOURCES } from '../orbits/tle-loader.js';
import { fetchTrajectory, listMissions } from '../orbits/sscweb.js';
import { checkDesig, helperBase, MPC_LIST } from '../ui/neocp.js';
import { getStatus, getSnapshot, publishedScope, saveArc, decodeArc, importPackage, usePublishedPackage, migrateBrowserImports, isDesktop } from '../data/import-store.js';

function mergeTles(pack, sats) {
  const targets = new Map(pack.targets.map(target => [target.id,target]));
  const byNorad = new Map(pack.targets.filter(target => target.norad).map(target => [String(target.norad),target]));
  const accepted = new Map();
  let added = 0, updated = 0;
  for (const sat of sats) {
    const old = byNorad.get(sat.catalogId);
    const current = old?.sat || old?.alternate?.sat;
    if (current) accepted.set(sat.catalogId,current);
    if (!mergeRecord(accepted,{...sat})) continue;
    const row = old ? {...old} : {id:'leo-' + sat.catalogId,name:sat.name,norad:sat.catalogId,regime:'OTHER'};
    if (!old) added++;
    else updated++;
    const next = accepted.get(sat.catalogId);
    if (row.track) row.alternate = {sat:next};
    else Object.assign(row,{sat:next,source:'keeptrack',dataOrigin:next.origin});
    targets.set(row.id,row);
  }
  return {pack:added || updated ? {...pack,targets:[...targets.values()]} : pack,added,updated};
}

function databaseEdition(base,snapshot) {
  const pack=mergeTles(base,fromStoredTles(snapshot.tle)).pack;
  if (!snapshot.arcs.length) return pack;
  const targets=new Map(pack.targets.map(row=>[row.id,row]));
  for (const wire of snapshot.arcs) {
    const saved=decodeArc(wire);
    targets.set(saved.id,trackRow(saved,targets.get(saved.id)));
  }
  return {...pack,targets:[...targets.values()]};
}

async function addPublishedMetadata(pack) {
  if (pack.targets.some(row=>row.source==='catalog' && (row.obj_type==null || row.sources==null || row.links==null))) {
    // Only recover metadata from the matching edition of the published catalog.
    try {
      const response=await fetch('/data/catalog.js',{signal:AbortSignal.timeout(5000)});
      if (!response.ok) return pack;
      const edition=sidecar(await response.text(),'catalog');
      if (edition.built_utc!==pack.manifest.built) return pack;
      const entries=new Map(edition.targets.map(row=>[row.id,row]));
      return {...pack,targets:pack.targets.map(row=>{
        const native=entries.get(row.id);
        return native ? {...row,obj_type:row.obj_type ?? native.obj_type,sources:row.sources ?? native.sources,
          links:row.links ?? native.links} : row;
      })};
    } catch { /* Packages without matching metadata still provide their orbits. */ }
  }
  return pack;
}

// Each network request is bounded even though unrelated targets and the playhead are not.
// Both local vector services accept a 30-day request. Horizons needs whole-minute endpoints.
export function trajectoryRequestWindow(time) {
  const center = Math.floor(time / 60000) * 60000, halfSpan = 15 * 86400000;
  return {start:center - halfSpan, end:center + halfSpan};
}

function trackRow({id,source,name,track,metadata},previous) {
  const row = {...previous,id,name:previous?.name || name,regime:previous?.regime || metadata.regime || 'OTHER',
    source:previous?.source === 'mission' ? 'mission' : source,track:mergeTracks(previous?.track,track),...metadata};
  if (source === 'mission') delete row.dataOrigin;
  if (row.sat) { row.alternate = {sat:row.sat}; delete row.sat; }
  return row;
}

async function json(url, options = {}) {
  let response;
  try { response = await fetch(url,{...options,signal:AbortSignal.timeout(120000)}); }
  catch (error) { throw new Error(error.name === 'TimeoutError' ? 'The request timed out.' : 'The data service could not be reached.'); }
  const body = await response.json().catch(() => null);
  if (!response.ok || !body || body.error) throw new Error(body?.message || body?.error || 'Data service returned HTTP ' + response.status + '.');
  return body;
}
function casefold(value) { return String(value || '').toLowerCase(); }

async function openHostedMap(backup,install,onDataStatus) {
  const extend=async()=>{
    const controller=new AbortController();
    const timer=setTimeout(()=>controller.abort(),45000);
    try {
      const response=await fetch(ORBIT_FULL_EPHEMERIS,{signal:controller.signal});
      if (!response.ok) throw new Error('Ephemeris HTTP '+response.status);
      mapEphemeris(await response.json());
    } finally { clearTimeout(timer); }
  };
  let expanded=false;
  const now=Date.now(), {t0,t1}=mapEphemeris();
  if (now<t0 || now>=t1) { await extend(); expanded=true; }
  const seed=JSON.parse(document.getElementById('starter-elements').textContent);
  const initial=previewCatalog(backup.previewCore,seed.records);
  await install(initial);
  let installedEphemeris=mapEphemeris();
  let displayed=initial.targets.length, installedVersion=0, finished=0;
  let latest, queued=false, applying=Promise.resolve(), lastSwap=0;
  let stage='Updating satellite catalog…';
  const show=()=>onDataStatus({source:stage,updated:seed.updated,displayed,finished,total:catalogCheckCount});
  const progress=message=>{stage=message; show();};
  function receive(batch) {
    latest=batch; finished=batch.finished;
    stage=batch.label+' · Updating catalog';
    show();
    if (queued || batch.version===installedVersion) return;
    queued=true;
    applying=applying.then(async()=>{
      // Coalesce shards arriving during propagation and avoid rebuilding thousands of markers for each file.
      const delay=lastSwap+1200-performance.now();
      if (lastSwap && delay>0) await new Promise(resolve=>setTimeout(resolve,delay));
      queued=false;
      const {version,snapshot}=latest;
      if (version===installedVersion) return;
      const result=snapshot();
      if (!result) return;
      const ephemeris=mapEphemeris();
      await install(result.pack,true,undefined,true);
      installedEphemeris=ephemeris;
      installedVersion=version;
      displayed=result.count;
      lastSwap=performance.now();
      show();
    }).catch(error=>{
      stage='Batch update failed · '+error.message;
      show();
    });
  }
  show();
  await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
  try {
    const [result,full]=await Promise.all([openStaticCatalog(backup,progress,
      {targets:initial.targets,updated:seed.updated,mirror:seed.mirror},receive),
      expanded || extend().then(()=>true,()=>false)]);
    await applying;
    // The long-range ephemeris may arrive after the last set of satellite records.
    if (installedVersion!==result.version || installedEphemeris!==mapEphemeris()) {
      await install(result.pack,true,undefined,true);
    }
    if (!full) result.details+='\nExtended time range unavailable on this connection.';
    onDataStatus({...result,displayed:result.count,finished:catalogCheckCount,total:catalogCheckCount,complete:true});
  } catch (error) {
    await applying;
    onDataStatus({source:'Catalog update failed · Reload to retry',updated:seed.updated,details:error.message,
      displayed,finished,total:catalogCheckCount,complete:true});
  }
}

export function bindImports(root, {getPack, install, getTime, selectPanel, onPackageError, bundled, onDataStatus=()=>{}}) {
  if (!isDesktop()) {
    root.querySelector('[data-page="import"]').hidden=true;
    return {openPackagePicker(){},drop(){},async initialize(){
      try {
        const backup=JSON.parse(document.getElementById('live-data')?.textContent || 'null');
        if (backup) {
          const preview=backup.previewCore && typeof ORBIT_FULL_EPHEMERIS!=='undefined';
          if (preview) {
            await openHostedMap(backup,install,onDataStatus);
          } else {
            const result=await openStaticCatalog(backup,message=>{document.getElementById('status').textContent=message;});
            await install(result.pack);
            onDataStatus(result);
          }
          return;
        }
        const pack=await readPackage(await bundled());
        await install(pack);
        onDataStatus({source:pack.manifest.dataSource ? 'Static package · '+pack.manifest.dataSource : 'Static package',
          updated:pack.manifest.databaseUpdated || pack.manifest.packaged || pack.manifest.built});
      } catch(error) {onPackageError(error);}
    }};
  }
  const find = selector => root.querySelector(selector);
  const method = find('[data-method]'), provider = find('[data-source]'), action = find('[data-import-action]');
  const file = find('#package'), folder = find('[data-folder]'), feedback = find('.orbit-feedback');
  const progress = find('[data-import-progress]');
  const updateAll = find('[data-update-all]');
  const tleList = find('[data-tle-source]'), missions = find('[data-mission]'), listCandidates = find('[data-candidate-list]');
  const usePublished = find('[data-use-published]'), packageLabel = find('[data-active-package]');
  let scope = publishedScope, loadedRevision, base, baseDigest, baseScope;
  let busy = false, missionList = [], allMissions;
  for (const [id,{name}] of Object.entries(TLE_SOURCES)) tleList.add(new Option(name,id));
  tleList.value = 'stations';
  const report = message => { feedback.textContent = message; };
  function showProgress(label,fraction) {
    if (fraction == null) progress.removeAttribute('value');
    else progress.value=fraction;
    const message=fraction == null ? label : label+' · '+Math.floor(fraction*100)+'%';
    report(message);
    const opening=document.querySelector('#orbit-intro #status');
    if (opening && opening.textContent!==message) opening.textContent=message;
  }

  function updateMenu() {
    const online = method.value === 'online', source = provider.value;
    find('[data-source-field]').hidden = !online;
    for (const label of root.querySelectorAll('[data-channel-field]')) label.hidden = !online || label.dataset.channelField !== source;
    listCandidates.hidden = !online || source !== 'mpc';
    const local = {package:'Choose ZIP…',tle:'Choose TLE files…',folder:'Choose TLE folder…'};
    const labels = {celestrak:'Fetch catalog',keeptrack:'Fetch catalog',sscweb:missionList.length ? 'Fetch trajectory' : 'List missions',
      mpc:'Fetch trajectory',horizons:'Fetch trajectory',catalog:'Update catalog',mission:'Refresh mission ephemerides'};
    action.textContent = online ? labels[source] : local[method.value];
    action.disabled = busy;
    updateAll.disabled = busy;
    listCandidates.disabled = busy;
    method.disabled = provider.disabled = busy;
    usePublished.hidden = method.value !== 'package' || scope === publishedScope;
    usePublished.disabled = busy;
    file.accept = method.value === 'package' ? '.zip' : '.tle,.2le,.3le,.txt,.json';
    file.multiple = method.value !== 'package';
  }
  async function run(work) {
    if (busy) return;
    busy = true; updateMenu(); progress.hidden=false; feedback.title=''; showProgress('Loading…');
    try { await work(); } catch (error) { report(error.message); }
    finally { busy = false; progress.hidden=true; updateMenu(); }
  }
  function requirePack() {
    const pack = getPack();
    if (!pack) throw new Error('Open an Orbitarium ZIP before adding trajectories.');
    return pack;
  }
  async function applyTles(result) {
    const pack = requirePack();
    if (!result.satellites.length) throw new Error(result.firstInvalid || 'No valid TLE records.');
    showProgress('Merging satellite records…');
    const {added,updated} = mergeTles(pack,result.satellites);
    showProgress('Saving to local database…');
    await saveCatalog(result.satellites);
    await loadDatabase(true);
    const stats = [added+' added',updated+' updated',(result.satellites.length-added-updated)+' unchanged'];
    if (result.invalid) stats.push(result.invalid+' invalid');
    if (result.skipped) stats.push(result.skipped+' files skipped');
    if (result.firstInvalid) stats.push(result.firstInvalid);
    stats.push('saved to local database');
    report(stats.join(' · '));
  }

  async function refreshMissions() {
    let status = await json('/api/library/missions',{method:'POST',
      headers:{'Content-Type':'application/json'},body:'{}'});
    while (status.running) {
      await new Promise(resolve=>setTimeout(resolve,2500));
      status = await json('/api/library/missions');
    }
    if (status.result?.error) throw new Error(status.result.error);
    if (!Array.isArray(status.result?.targets)) throw new Error('No mission refresh result.');
    return status.result;
  }
  const refreshCatalog = () => json('/api/catalog',{method:'POST',headers:{'Content-Type':'application/json'},body:'{}'});
  async function fetchOnline() {
    const channel = provider.value;
    if (channel === 'mission') {
      showProgress('Checking official mission products…');
      const {targets,errors=[]} = await refreshMissions();
      await loadDatabase(true);
      report(targets.length+' targets with official products'+(errors.length ? ' · '+errors.length+' product checks incomplete' : '')+
        (scope!==publishedScope ? ' · Saved to the published catalog' : ''));
      feedback.title = errors.map(item=>item.target+' · '+item.error).join('\n');
      return;
    }
    if (channel === 'catalog') {
      showProgress('Checking catalog publication…');
      await refreshCatalog();
      await loadDatabase(true);
      report(scope===publishedScope?'Published catalog is current':'Published catalog updated · imported package remains selected');
      return;
    }
    const pack = requirePack();
    if (channel === 'celestrak' || channel === 'keeptrack') {
      const selected = channel === 'keeptrack' ? {name:'KeepTrack',url:keepTrackCatalogURL} : TLE_SOURCES[tleList.value];
      showProgress('Downloading '+selected.name+'…');
      const result = await loadTLEFromURL(selected.url,fraction=>showProgress('Parsing catalog',fraction));
      for (const sat of result.satellites) sat.origin = channel === 'keeptrack' ? 'KeepTrack' : 'CelesTrak · ' + selected.name;
      await applyTles(result);
      return;
    }
    const selectedTime = Math.round(getTime() ?? Date.now());
    const {start,end} = trajectoryRequestWindow(selectedTime);
    let doc, previous, metadata;
    showProgress('Requesting trajectory…');
    if (channel === 'sscweb') {
      if (!allMissions) {
        showProgress('Loading mission list…');
        allMissions = await listMissions(-Infinity,Infinity);
      }
      const available = allMissions.filter(row => row.start < end && row.end > start);
      const selectedId = missions.value;
      const chooseMission = !missionList.length || !available.some(row => row.id === selectedId);
      if (available.length !== missionList.length || available.some((row,i) => row !== missionList[i])) {
        missionList = available;
        missions.replaceChildren(...missionList.map(mission => new Option(mission.name,mission.id)));
        missions.disabled = !missionList.length;
        if (!chooseMission) missions.value = selectedId;
        else if (missionList.some(mission => mission.id === 'ace')) missions.value = 'ace';
      }
      if (!available.length) throw new Error('No SSCWeb missions overlap the requested dates.');
      if (chooseMission) {
        report(missionList.length + ' missions found. Select a mission and fetch its trajectory.');
        return;
      }
      const mission = missionList.find(row => row.id === missions.value);
      doc = await fetchTrajectory(mission,start,end);
      previous = pack.targets.find(row => row.ssc_id === doc.id);
      if (!previous) {
        const matches = pack.targets.filter(row => row.source !== 'request' && casefold(row.name) === casefold(doc.name));
        if (matches.length === 1) previous = matches[0];
      }
      metadata = {ssc_id:doc.id};
    } else if (channel === 'mpc') {
      const design = checkDesig(find('[data-designation]').value);
      if (!design.ok) throw new Error('Enter a 5–8 character NEOCP designation.');
      const base = helperBase();
      const query = new URLSearchParams({t0:start,t1:end,now:selectedTime});
      let response;
      try { response = await json(base + '/api/neocp/' + encodeURIComponent(design.desig) + '?' + query); }
      catch (error) { throw new Error('NEOCP helper · ' + error.message); }
      if (!response.ok || response.desig !== design.desig) throw new Error('The helper returned a different candidate.');
      doc = {id:design.desig,name:design.desig,track:checkedTrack(response.object?.track,design.desig)};
      previous = pack.targets.find(row => row.id === 'req-' + design.desig);
      metadata = {regime:response.object?.catalog?.regime || 'NEOCP_GEO'};
    } else {
      if (!window.ORBITARIUM_DESKTOP) throw new Error('Start Orbitarium.lnk to fetch JPL trajectories.');
      const query = find('[data-horizons]').value.trim();
      previous = pack.targets.find(row => row.horizons_id && [row.name,row.id,String(row.horizons_id)].some(value => casefold(value) === casefold(query)));
      const id = String(previous?.horizons_id || query);
      if (!/^-[1-9]\d{0,8}$/.test(id)) throw new Error('Enter a catalog spacecraft name or a negative JPL spacecraft ID.');
      const center = previous?.regime === 'LUNAR_ORBIT' ? 'moon' : 'earth';
      doc = await json('./api/horizons',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({id,center,start,end})});
      if (doc.id !== id || doc.track?.center !== center) throw new Error('JPL returned a different spacecraft or reference center.');
      doc.track = checkedTrack(doc.track,id);
      metadata = {horizons_id:id};
    }
    if (getPack() !== pack) throw new Error('The data package changed. Fetch again for the new package.');
    if (!doc.track.segments.some(seg => seg.t0_ms < end && seg.t1_ms > start))
      throw new Error('The service returned no trajectory for the requested dates.');
    const source = channel === 'mpc' ? 'request' : channel;
    showProgress('Preparing orbit map…');
    const id = previous?.id || (source === 'request' ? 'req-' : source + '-') + doc.id;
    const record = {id,source,name:doc.name,track:doc.track,metadata,retrieved:doc.retrieved || new Date().toISOString()};
    await saveArc(scope,record);
    await loadDatabase(true);
    report('Saved '+(previous?.name || doc.name)+' to the local database');
  }

  method.addEventListener('change',() => { report(''); updateMenu(); });
  provider.addEventListener('change',() => { report(''); updateMenu(); });
  async function loadDatabase(preserve=false) {
    if (!preserve) showProgress('Reading local orbit database…');
    const snapshot=await getSnapshot();
    if (snapshot.active!==baseDigest || snapshot.scope!==baseScope) {
      const response=await fetch('/api/library/packages/'+snapshot.active,{cache:'no-cache'});
      if (!response.ok) throw new Error('The selected package is unavailable in the local database.');
      base=await readPackage(await response.arrayBuffer());
      if (snapshot.scope===publishedScope) base=await addPublishedMetadata(base);
      baseDigest=snapshot.active;
      baseScope=snapshot.scope;
      missionList=[]; missions.disabled=true;
    }
    const edition=databaseEdition(base,snapshot);
    await install({...edition,manifest:{...edition.manifest,name:snapshot.name}},preserve,showProgress);
    loadedRevision=snapshot.revision;
    scope=snapshot.scope;
    packageLabel.textContent='Active package: '+snapshot.name;
    onDataStatus({source:'Local database · '+snapshot.source,updated:snapshot.updated,revision:snapshot.revision});
  }
  usePublished.addEventListener('click',() => void run(async () => {
    await usePublishedPackage();
    await loadDatabase();
    report('Using the published database catalog');
  }));
  updateAll.addEventListener('click',() => void run(async () => {
    const results = [];
    async function update(name, work) {
      showProgress('Checking '+name+'…');
      try { results.push(name+': '+await work()); }
      catch (error) { results.push(name+': failed ('+error.message+')'); }
      report(results.join(' · '));
    }
    for (const [name,url] of [['KeepTrack',keepTrackCatalogURL],['CelesTrak',TLE_SOURCES.active.url]]) {
      await update(name,async () => {
        const {satellites,invalid}=await loadTLEFromURL(url,f=>showProgress('Parsing '+name,f));
        for (const sat of satellites) sat.origin=name;
        await saveCatalog(satellites);
        return satellites.length+' checked'+(invalid?' · '+invalid+' invalid':'');
      });
    }
    await update('Cislunar Eye',async () => { await refreshCatalog(); return 'catalog checked'; });
    await update('Official missions',async () => {
      const {targets,errors=[]}=await refreshMissions();
      feedback.title=errors.map(item=>item.target+' · '+item.error).join('\n');
      return 'Targets with products: '+targets.length+(errors.length?' · '+errors.length+' product checks incomplete':'');
    });
    showProgress('Reloading the local satellite library…');
    try { await loadDatabase(true); }
    catch (error) { results.push('Map reload failed: '+error.message); }
    if (scope!==publishedScope) results.push('Catalog and mission updates use the published library; imported package stays selected');
    report(results.join(' · '));
  }));
  action.addEventListener('click',() => {
    if (method.value === 'online') void run(fetchOnline);
    else (method.value === 'folder' ? folder : file).click();
  });
  listCandidates.addEventListener('click',() => void run(async () => {
    showProgress('Loading candidate list…');
    const rows = await json(MPC_LIST);
    if (!Array.isArray(rows)) throw new Error('Unexpected MPC candidate list.');
    const values = rows.map(row => checkDesig(String(row.Temp_Desig || ''))).filter(row => row.ok);
    find('#map-neocp-options').replaceChildren(...values.map(row => new Option(row.desig)));
    report(values.length + ' candidates. Select a designation to request its trajectory.');
  }));
  function openFiles(files, kind) {
    if (!files.length) return;
    return run(async () => {
      if (kind === 'package') {
        try {
          const zip=files[0];
          showProgress('Reading '+zip.name+'…');
          const buffer=await new Promise((resolve,reject)=>{
            const reader=new FileReader();
            reader.onprogress=event=>{ if (event.total) showProgress('Reading '+zip.name,event.loaded/event.total); };
            reader.onload=()=>resolve(reader.result);
            reader.onerror=()=>reject(reader.error);
            reader.readAsArrayBuffer(zip);
          });
          showProgress('Checking orbit package…');
          await readPackage(buffer);
          await importPackage(buffer,zip.name);
          await loadDatabase();
          report('Saved '+zip.name+' to the local database');
        }
        catch (error) { onPackageError(error); throw error; }
      } else await applyTles(await readCatalogFiles(files,showProgress));
    });
  }
  for (const input of [file,folder]) input.addEventListener('change',() => {
    const files = [...input.files];
    input.value = '';
    void openFiles(files,input === file && method.value === 'package' ? 'package' : 'tle');
  });
  let checking=false;
  async function checkChanges() {
    if (document.hidden || busy || checking || loadedRevision==null) return;
    checking=true;
    try {
      const status=await getStatus();
      if (!busy && status.revision!==loadedRevision) await run(()=>loadDatabase(true));
    } catch(error) {report('Database check: '+error.message);}
    finally {checking=false;}
  }
  window.addEventListener('focus',checkChanges);
  document.addEventListener('visibilitychange',checkChanges);
  window.setInterval(checkChanges,30000);
  updateMenu();
  return {
    initialize() {
      return run(async () => {
        let notice='';
        try { await migrateBrowserImports(); } catch (error) { notice='Previous browser imports could not be migrated: '+error.message; }
        try {
          await loadDatabase();
          report(notice);
        } catch(error) {onPackageError(error);throw error;}
      });
    },
    openPackagePicker() { selectPanel('import'); method.value = 'package'; updateMenu(); if (!busy) file.click(); },
    drop(files) {
      if (!files.length) return;
      selectPanel('import');
      return openFiles(files,/\.zip$/i.test(files[0].name) ? 'package' : 'tle');
    },
  };
}
