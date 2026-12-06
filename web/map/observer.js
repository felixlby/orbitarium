import { stationSolution } from '../orbits/station-modules.js';
import * as THREE from 'three';
import { AU_KM, assumedGeometricAlbedo, diameterOf, dimensionSource, fluxRatio, visualMagnitude } from './photometry.js';
import { geodeticSite, groundObserver } from './ground-observer.js';
import { bindTonight } from './tonight.js';
import { bindSites } from './observer-sites.js';
import { bindPassChart } from './pass-chart.js';
import { bindFlatMap } from './flat-map.js';
import { trailSpan } from './orbit-settings.js';
import { surfaceOverlayBlending } from '../atmosphere/pass.js';

const utc=t=>new Date(t).toISOString().replace('T',' ').slice(0,19)+' UTC';
const fmt=(n,unit='',d=1)=>Number.isFinite(n)?n.toFixed(d)+unit:'—';
const day=86400000;

export function earthSiteAt(view,event) {
  if (!view.bodies) return null;
  const rect=view.canvas.getBoundingClientRect();
  const coords=new THREE.Vector2(2*(event.clientX-rect.left)/rect.width-1,1-2*(event.clientY-rect.top)/rect.height);
  const ray=new THREE.Raycaster(); ray.setFromCamera(coords,view.camera);
  const hit=ray.intersectObjects([view.bodies.earth,view.bodies.moon],false)[0];
  if (hit?.object!==view.bodies.earth || !hit.uv) return null;
  return geodeticSite(180*hit.uv.y-90,360*hit.uv.x-180);
}

function createPin() {
  const canvas=document.createElement('canvas');canvas.width=canvas.height=32;
  const ctx=canvas.getContext('2d');ctx.beginPath();ctx.arc(16,16,10,0,Math.PI*2);
  ctx.fillStyle='#091621';ctx.fill();ctx.strokeStyle='#83d9ff';ctx.lineWidth=4;ctx.stroke();
  ctx.beginPath();ctx.arc(16,16,2.5,0,Math.PI*2);ctx.fillStyle='#fff';ctx.fill();
  const map=new THREE.CanvasTexture(canvas);
  const pin=new THREE.Sprite(new THREE.SpriteMaterial({map,depthTest:true,depthWrite:false,sizeAttenuation:false,transparent:true,...surfaceOverlayBlending}));
  pin.scale.setScalar(.015);return pin;
}

export function bindObserver(root,getView,{openTonightPass,enterFlatMap}={}) {
  const panel=root.querySelector('.orbit-inspector');
  const buttons=panel.querySelectorAll('[data-ground-layer]');
  for (const button of buttons) button.addEventListener('click',()=>{
    const on=button.getAttribute('aria-pressed')!=='true';
    getView()?.setGroundLayers({[button.dataset.groundLayer]:on});
    button.setAttribute('aria-pressed',String(on));
  });
  const el=key=>panel.querySelector('[data-'+key+']');
  const diam=el('diameter'),albedo=el('albedo'),range=el('range'),phase=el('phase'),lit=el('lit');
  const chart=bindPassChart(el('pass-chart'),()=>({diameterM:diam.valueAsNumber,albedo:albedo.valueAsNumber}));
  const copy=el('use-geometry');
  let site,selected,catalog,observe,pin,latest,solarRange=AU_KM,lastSecond;
  const updateFlatMap=bindFlatMap(root,getView,()=>site,()=>enterFlatMap?.());
  const tonight=bindTonight(root.querySelector('[data-tonight-panel]'),()=>{
    const view=getView();
    return {catalog:view?.catalog,site,selected:view?.selected,time:view?.lastTime ?? view?.timeAt()};
  },row=>{
    const view=getView();if (!view || !site) return;
    if (openTonightPass) openTonightPass(row.target.id,row.peak);
    else { view.setPlayback(0,view.rate,row.peak);view.seek(row.peak);view.select(row.target.id); }
    chart.showWindow(view.catalog,row.target,site,row);
  });
  const magText=ratio=>ratio===0?'No reflected sunlight':fmt(visualMagnitude(ratio),' mag',2);
  function calculate() {
    const values=[diam,albedo,range,phase,lit].map(i=>i.valueAsNumber);
    if (!values.every(Number.isFinite) || ![diam,albedo,range,phase,lit].every(i=>i.validity.valid) || values[0]<=0 || values[2]<=0) {
      el('mag').textContent='Enter a diameter, albedo, range, phase and sunlit fraction.'; return;
    }
    el('mag').textContent='Estimated V · '+magText(fluxRatio(values[0],values[1],values[2],Math.cos(values[3]*Math.PI/180),values[4],solarRange));
  }
  function placePin(view) {
    if (!site || !view?.bodies) return;
    if (!pin) pin=createPin();
    if (pin.parent!==view.bodies.earth) view.bodies.earth.add(pin);
    // Earth imagery is displayed on a sphere parameterized with geodetic latitude.
    pin.position.set(site.up[0],site.up[2],-site.up[1]).multiplyScalar(1.0004);
  }
  function update(force=false) {
    const view=getView();if (!view?.catalog) return;
    updateFlatMap();
    const target=view.catalog.byId.get(view.selected), time=view.lastTime ?? view.timeAt(), second=Math.floor(time/1000);
    const changed=selected!==target || catalog!==view.catalog;
    if (changed) {
      selected=target;catalog=view.catalog; observe=site && target ? groundObserver(catalog,target,site) : null;
      const d=diameterOf(target);diam.value=d??'';solarRange=AU_KM;
      el('diameter-source').textContent=d ? (target.diameterM?'Diameter from orbit catalog.':'Body diameter from '+dimensionSource.source+' · '+dimensionSource.retrieved)+
        (['25544','48274'].includes(String(target.norad))?' · module dimensions, assembled station may be much larger.':'') : 'No catalog diameter. Enter an estimate to model this object.';
      calculate();placePin(view);
    }
    if (!force && !changed && second===lastSecond) return;
    lastSecond=second;
    tonight.refresh();
    chart.update(catalog,target,site,time);
    if (target) {
      const span=trailSpan(target,view.trailSettings,time);
      el('ground-window').textContent='Orbit window · '+utc(Math.max(catalog.world.t0,time-span.past*1000))+
        ' → '+utc(Math.min(catalog.world.t1,time+span.future*1000));
    }
    el('observing-site').textContent=site?.label || 'Set your location in Observe.';
    latest=observe?.(time,true);copy.disabled=!Number.isFinite(latest?.lit);
    const sat=stationSolution(target?.stationMember,time)?.target.sat || target?.sat;
    const tleEpoch=sat && (sat.satrec.jdsatepoch-2440587.5)*day;
    el('elements').textContent=Number.isFinite(tleEpoch)?
      'TLE propagation · '+fmt(Math.abs(time-tleEpoch)/day,' d',1)+(time>=tleEpoch?' after':' before')+' element epoch.':'';
    el('angles').textContent=!site?'':!target?'Select a satellite in Targets or on the map.':
      !latest?'No trajectory at this time.':
      'Az '+fmt(latest.azimuth,'°')+' · El '+fmt(latest.elevation,'°')+' · '+fmt(latest.range,' km')+(latest.elevation<0?' · below horizon':'');
    let light='';
    if (Number.isFinite(latest?.lit)) {
      const v=fluxRatio(diam.valueAsNumber,albedo.valueAsNumber,latest.range,latest.cosPhase,latest.lit,latest.sunRange);
      light='Sun altitude '+fmt(latest.sunElevation,'°')+' · sunlit '+fmt(100*latest.lit,'%',0);
      if (latest.elevation>=0 && Number.isFinite(v)) light+=' · '+magText(v);
    }
    el('light').textContent=light;
  }
  const sites=bindSites(root.querySelector('[data-observer-panel]'),value=>{
    site=value;

    tonight.refresh(true);
    const view=getView();
    if (view) { view.pickingSite=false;view.projectAgain=view.redraw=true; }
    observe=site && selected ? groundObserver(catalog,selected,site):null;
    placePin(view);update(true);
  },()=>{const view=getView();if(view) view.pickingSite=true;});
  for (const field of [diam,albedo,range,phase,lit]) field.addEventListener('input',()=>{ calculate();update(true); });
  copy.addEventListener('click',()=>{
    if (!latest) return;
    range.value=latest.range.toFixed(3);phase.value=(Math.acos(latest.cosPhase)*180/Math.PI).toFixed(3);lit.value=latest.lit.toFixed(6);
    solarRange=latest.sunRange;calculate();
  });
  calculate();
  return {selectSite:sites.pick,setSkyStars:chart.setStars,getSite:()=>site,refreshTonight:()=>tonight.refresh(true),update};
}
