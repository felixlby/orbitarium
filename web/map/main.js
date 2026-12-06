import { finishStartup, startupFailed } from '../ui/startup.js';
import { imagerySource } from './imagery-source.js';
import { OrbitMotion } from '../orbits/motion.js';
import { OrbitCatalog } from '../orbits/catalog.js';
import { OrbitMap } from './view.js';
import { changeVisibility, defaultVisibility } from './visibility.js';
import { sampleAtmosphere } from '../atmosphere/radiance.js';
import { bytes } from '../loader.js';
import earth from '../assets/earth_4096.jpg';
import night from '../assets/earth-night-4096.jpg';
import earthDetail from '../assets/earth-day-8192.jpg';
import nightDetail from '../assets/earth-night-8192.jpg';
import moon from '../assets/moon_4096.jpg';
import skyMap from '../assets/milkyway-2020-4k.jpg';
import hipparcos from '../assets/hipparcos-v8.json';
import { defaultSkyAppearance, changeSkyAppearance } from './catalog-stars.js';
import { bindWorkspace } from './workspace.js';
import { bindImports } from './imports.js';
import { dataProvenance } from '../ui/format.js';
import { bindSources } from './sources.js';
import { bindObserver } from './observer.js';
import { defaultMapLayers } from './map-layers.js';
import { configuration, initialSettings, preference, savePreference } from './preferences.js';

const canvas = document.getElementById('map'), status = document.getElementById('status'), root = document.getElementById('orbitarium');
let view, currentPack, revision = 0;
let visibility = initialSettings('visibility',defaultVisibility,changeVisibility);
let skyAppearance = initialSettings('sky',defaultSkyAppearance,changeSkyAppearance);
function layerSettings(settings) {
  return Object.fromEntries(Object.keys(defaultMapLayers).map(key=>[key,settings?.[key] === true]));
}
let layers = layerSettings(preference('layers',configuration.layers || defaultMapLayers));
const sources=bindSources(root.querySelector('[data-sources-content]'),()=>view);
const observer = bindObserver(root,()=>view,{openTonightPass:(id,time)=>workspace.openTonightPass(id,time),
  jumpTime:time=>workspace.seek(time,true),
  enterFlatMap:()=>workspace.selectPanel('')});
window.Orbitarium = Object.freeze({
  sampleAtmosphere,
  getMapLayers: () => ({...layers}),
  setMapLayers(settings) {
    layers = layerSettings({...layers,...settings});
    savePreference('layers',layers);
    view?.setMapLayers(layers);
    workspace.syncSettings();
  },
  getSkyAppearance: () => ({...skyAppearance}),
  setSkyAppearance(settings) {
    skyAppearance = changeSkyAppearance(skyAppearance,settings);
    savePreference('sky',skyAppearance);
    view?.setSkyAppearance(skyAppearance);
    workspace.syncSettings();
    return {...skyAppearance};
  },
  getSatelliteVisibility: () => ({ ...visibility }),
  setSatelliteVisibility(settings) {
    visibility = changeVisibility(visibility,settings);
    savePreference('visibility',visibility);
    view?.setVisibility(visibility);
    workspace.syncSettings();
    return { ...visibility };
  },
});
const workspace = bindWorkspace(root,canvas,() => view,window.Orbitarium,name=>{
  if (name!=='observe') observer.cancelPick();
  if (name==='tonight') observer.refreshTonight();
},()=>observer.update(true));
const imports = bindImports(root,{
  getPack:() => currentPack,
  getTime:() => view?.lastTime,
  install,
  bundled,
  onDataStatus({source,updated,details,displayed,finished,total,complete=false}) {
    const label = root.querySelector('[data-provenance]');
    label.querySelector('[data-source-status]').textContent=dataProvenance(source,updated);
    const progress=label.querySelector('[data-catalog-progress]');
    progress.hidden=displayed==null;
    if (!progress.hidden) {
      const bar=progress.querySelector('progress');
      bar.hidden=complete; bar.max=total; bar.value=finished;
      label.dataset.loaded=String(displayed);
      label.dataset.loading=String(!complete);
      progress.querySelector('span').textContent=displayed.toLocaleString('en-US')+' satellites loaded'+
        (complete ? '' : ' · '+finished+'/'+total+' checks');
      if (!complete && status.closest('#orbit-intro:not(.failed)')) {
        status.textContent=source+' · '+progress.querySelector('span').textContent;
      }
    }
    label.title = details || '';
    label.hidden = false;
  },
  selectPanel:workspace.selectPanel,
  onPackageError:showLoadError,
});
if (root.dataset.mapMode!=='flat' && matchMedia('(min-width:900px)').matches) workspace.selectPanel('targets');
async function texture(url,priority='auto') {
  const img=new Image(); img.fetchPriority=priority; img.src=await imagerySource(url); await img.decode(); return img;
}
const urls={earth,night,moon,sky:skyMap};
const previews=typeof ORBIT_PREVIEWS==='undefined' ? null : ORBIT_PREVIEWS;
const assets=Promise.all(Object.entries(previews || urls).map(async ([key,url])=>[key,await texture(url)]))
  .then(entries=>({...Object.fromEntries(entries),earthDetail,nightDetail,preview:Boolean(previews),stars:hipparcos.stars}));

async function refineStars() {
  try {
    const stars=JSON.parse(await imagerySource(ORBIT_FULL_STARS));
    view.sky.setStars(stars);
    observer.setSkyStars(stars);
    view.sky.setFrame(view.catalog.world.S);
    view.setSkyAppearance(skyAppearance);
  } catch { /* The bright stars remain visible if the full star catalog cannot load. */ }
}
async function refinePreviews(maps) {
  if (typeof ORBIT_FULL_STARS!=='undefined') void refineStars();
  for (const key of ['earth','sky','night','moon']) {
    try {
      const image=await texture(urls[key],'low');
      const material=view.bodies.earth.material;
      const channel={earth:material.map,night:material.emissiveMap,moon:view.bodies.moon.material.map,sky:view.sky.uniforms.atlas.value}[key];
      maps[key]=image;
      channel.dispose(); channel.image=image; channel.needsUpdate=true;
      view.projectAgain=view.redraw=true;
    } catch { /* Keep the decoded startup image when its higher resolution is unavailable. */ }
  }
  maps.preview=false;
}

async function bundled() {
  return bytes(document.getElementById('offline').textContent.trim());
}
async function install(pack,preserveView = false,onProgress,background=false) {
  const request = ++revision;
  if (!background) { status.hidden=false; status.textContent='Loading orbit map…'; }
  let motion;
  try {
    const maps = await assets;
    const catalog = new OrbitCatalog(pack), w = catalog.world;
    const playhead = () => preserveView && view ? view.timeAt() : Date.now();
    if (view) w.frame = view.catalog.world.frame;
    motion = new OrbitMotion(catalog);
    await motion.prepare(playhead(),onProgress && (fraction=>onProgress('Preparing satellite orbits',fraction)));
    if (request !== revision) { motion.dispose(); return; }
    onProgress?.('Updating orbit map…');
    if (!view) {
      view = new OrbitMap(canvas,document.getElementById('labels'),maps,visibility);
      view.onFirstFrame=finishStartup;
      view.onFlatAppearance=()=>observer.update(true);
      view.onStartupRenderError=showLoadError;
      let observationSecond;
      view.onTime = (ms,changed) => {
        workspace.updateTime(ms,changed);
        const second=Math.floor(ms/1000);
        if (second!==observationSecond || (changed && view.flatMapActive)) { observationSecond=second; observer.update(); sources.update(); }
      };
      view.onSelection = id => { workspace.showSelection(id); observer.update(); sources.update(); };
      view.onBodyFocus = workspace.setBody;
      view.onEarthSite = observer.pickFromMap;
      view.onPickSite = observer.selectSiteMarker;
    }
    view.setSkyAppearance(skyAppearance);
    const epoch = playhead();
    view.setPackage(catalog,motion,epoch,{preserveView});
    view.setMapLayers(layers);
    currentPack = pack;
    workspace.useCatalog(catalog,epoch,preserveView);
    sources.setCatalog(catalog,pack.manifest);
    observer.update(true);
    if (!document.getElementById('orbit-intro')) status.hidden=true;
    if (maps.preview && !preserveView) requestAnimationFrame(()=>requestAnimationFrame(()=>void refinePreviews(maps)));
  } catch (error) {
    if (view?.motion !== motion) motion?.dispose();
    if (!background && request === revision) showLoadError(error);
    throw error;
  }
}
function showLoadError(error) {
  startupFailed();
  status.hidden = false;
  status.textContent = 'Could not load map. ' + error.message;
  if (error.previousDesktop) {
    const link=document.createElement('a');
    link.href='http://127.0.0.1:8767/';
    link.textContent='Open the local database map';
    status.append(' ',link);
  }
}
if (window.ORBITARIUM_DESKTOP) {
window.addEventListener('dragover',e => { e.preventDefault(); document.body.classList.add('dragging'); });
window.addEventListener('dragleave',e => { if (!e.relatedTarget) document.body.classList.remove('dragging'); });
window.addEventListener('drop',e => {
  e.preventDefault();
  document.body.classList.remove('dragging');
  void imports.drop([...e.dataTransfer.files]);
});
window.addEventListener('keydown',e => {
  if (e.key.toLowerCase() !== 'o' || e.metaKey || e.ctrlKey || e.altKey || e.defaultPrevented ||
      e.target.matches?.('input, textarea, select, [contenteditable]')) return;
  e.preventDefault();
  imports.openPackagePicker();
});
}
void imports.initialize();
