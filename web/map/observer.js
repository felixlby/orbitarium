import { stationSolution } from '../orbits/station-modules.js';
import * as THREE from 'three';
import { AU_KM, assumedGeometricAlbedo, diameterOf, dimensionSource, fluxRatio, visualMagnitude } from './photometry.js';
import { geodeticSite, groundObserver, passIntervals, findPass } from './ground-observer.js';
import { configuration, preference, savePreference } from './preferences.js';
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

export function bindObserver(panel,getView) {
  panel.innerHTML=`
    <form class="observer-site"><label>Latitude (°N)<input data-lat type="number" min="-90" max="90" step="any" required></label>
      <label>Longitude (°E)<input data-lon type="number" min="-180" max="180" step="any" required></label>
      <button class="orbit-link" type="submit">Set site</button><button class="orbit-link" type="button" data-pick>Pick on Earth</button></form>
    <p data-site role="status">Click Earth to choose an observation site.</p>
    <h3 data-target>Satellite observation</h3><p data-angles></p><p data-light></p><small data-elements></small>
    <button class="orbit-link" type="button" data-next disabled>Find next pass · 24 h</button><p data-pass role="status"></p>
    <details class="observer-calc"><summary>Visual magnitude calculator</summary>
      <p>Diffuse sphere, Johnson V. Diameter is a body-size proxy. Panels, attitude, glints and atmospheric extinction are excluded.</p>
      <label>Diameter (m)<input data-diameter type="number" min="0" step="any" placeholder="Enter diameter"></label>
      <small data-diameter-source></small>
      <label>Geometric albedo<input data-albedo type="number" min="0" max="1" step=".01" value="0.20"></label>
      <label>Range (km)<input data-range type="number" step="any" min="0" value="1000"></label>
      <label>Phase angle (°)<input data-phase type="number" step="any" min="0" max="180" value="0"></label>
      <label>Sunlit fraction<input data-lit type="number" step="any" min="0" max="1" value="1"></label>
      <button class="orbit-link" type="button" data-use-geometry disabled>Use current site geometry</button>
      <p data-mag role="status"></p>
    </details>`;
  const el=key=>panel.querySelector('[data-'+key+']');
  const lat=el('lat'),lon=el('lon'),diam=el('diameter'),albedo=el('albedo'),range=el('range'),phase=el('phase'),lit=el('lit');
  const next=el('next'),copy=el('use-geometry'),pass=el('pass');
  let site,selected,catalog,observe,pin,latest,solarRange=AU_KM,lastSecond,request=0,lastTime,passAnchor=null;
  const magText=ratio=>ratio===0?'No reflected sunlight':fmt(visualMagnitude(ratio),' mag',2);
  function calculate() {
    const values=[diam,albedo,range,phase,lit].map(i=>i.valueAsNumber);
    if (!values.every(Number.isFinite) || ![diam,albedo,range,phase,lit].every(i=>i.validity.valid) || values[0]<=0 || values[2]<=0) {
      el('mag').textContent='Enter a diameter, albedo, range, phase and sunlit fraction.'; return;
    }
    el('mag').textContent='Estimated V · '+magText(fluxRatio(values[0],values[1],values[2],Math.cos(values[3]*Math.PI/180),values[4],solarRange));
  }
  const panelOpen=()=>!panel.closest('[data-panel-view]')?.hidden;
  function placePin(view) {
    if (!site || !view?.bodies) return;
    if (!pin) pin=createPin();
    if (pin.parent!==view.bodies.earth) view.bodies.earth.add(pin);
    // Earth imagery is displayed on a sphere parameterized with geodetic latitude.
    pin.position.set(site.up[0],site.up[2],-site.up[1]).multiplyScalar(1.0004);
  }
  function clearPass() { request++; passAnchor=null; pass.textContent=''; }
  function update(force=false) {
    const view=getView();if (!view?.catalog) return;
    const target=view.catalog.byId.get(view.selected), time=view.lastTime ?? view.timeAt(), second=Math.floor(time/1000);
    const changed=selected!==target || catalog!==view.catalog;
    if (changed) {
      selected=target;catalog=view.catalog;clearPass(); observe=site && target ? groundObserver(catalog,target,site) : null;
      const d=diameterOf(target);diam.value=d??'';solarRange=AU_KM;
      el('diameter-source').textContent=d ? (target.diameterM?'Diameter from orbit catalog.':'Body diameter from '+dimensionSource.source+' · '+dimensionSource.retrieved)+
        (['25544','48274'].includes(String(target.norad))?' · module dimensions, assembled station may be much larger.':'') : 'No catalog diameter. Enter an estimate to model this object.';
      calculate();placePin(view);
    }
    if (!force && !changed && second===lastSecond) return;
    if (passAnchor!=null && (Math.abs(time-lastTime)>120000 || time<passAnchor-60000 || time>passAnchor+day)) clearPass();
    lastTime=time;lastSecond=second;
    if (!panelOpen()) return;
    next.disabled=!(site && target);latest=observe?.(time,true);copy.disabled=!Number.isFinite(latest?.lit);
    const sat=stationSolution(target?.stationMember,time)?.target.sat || target?.sat;
    const tleEpoch=sat && (sat.satrec.jdsatepoch-2440587.5)*day;
    el('elements').textContent=Number.isFinite(tleEpoch)?
      'TLE propagation · '+fmt(Math.abs(time-tleEpoch)/day,' d',1)+(time>=tleEpoch?' after':' before')+' element epoch.':'';
    el('target').textContent=target?.name || 'Satellite observation';
    el('angles').textContent=!site?'Choose a site to see the local sky.':!target?'Select a satellite in Targets or on the map.':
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
  function selectSite(value) {
    site=geodeticSite(value.lat,value.lon);lat.value=site.lat.toFixed(4);lon.value=site.lon.toFixed(4);
    el('site').textContent=site.lat.toFixed(3)+'° N, '+site.lon.toFixed(3)+'° E · WGS84, 0 m';
    savePreference('observerSite',{lat:site.lat,lon:site.lon});
    clearPass();const view=getView();if (view) { view.pickingSite=false;view.projectAgain=view.redraw=true; }
    observe=site && selected ? groundObserver(catalog,selected,site):null;
    placePin(view);update(true);
  }
  panel.querySelector('form').addEventListener('submit',event=>{ event.preventDefault();selectSite({lat:lat.valueAsNumber,lon:lon.valueAsNumber}); });
  el('pick').addEventListener('click',()=>{
    const view=getView();if (view) {view.pickingSite=true;el('site').textContent='Click a point on the globe.';}
  });
  for (const field of [diam,albedo,range,phase,lit]) field.addEventListener('input',()=>{ calculate();update(true); });
  copy.addEventListener('click',()=>{
    if (!latest) return;
    range.value=latest.range.toFixed(3);phase.value=(Math.acos(latest.cosPhase)*180/Math.PI).toFixed(3);lit.value=latest.lit.toFixed(6);
    solarRange=latest.sunRange;calculate();
  });
  next.addEventListener('click',async()=>{
    const view=getView();if (!site || !selected || !observe) return;
    const generation=++request, t=view.lastTime ?? view.timeAt(),end=Math.min(t+day,catalog.world.t1);
    const at=observe;
    passAnchor=t; pass.textContent='Searching from '+utc(t)+'…';
    const runs=passIntervals(selected,t,end);
    const result=await findPass(ms=>at(ms)?.elevation,runs,15000,()=>generation!==request);
    if (!result || generation!==request) return;
    if (result.none) {pass.textContent=result.sampled?'No geometric pass in available samples during the next 24 h.':'No trajectory coverage during the next 24 h.'; return;}
    pass.textContent=(result.rise==null?'Already above horizon at start of coverage':'Rise '+utc(result.rise))+
      ' · Peak '+fmt(result.elevation,'°')+' at '+utc(result.peak)+' · '+(result.set==null?'Above horizon at end of coverage':'Set '+utc(result.set));
    const peak=at(result.peak,true);
    if (Number.isFinite(peak?.lit)) {
      pass.textContent+=' · Sun altitude at peak '+fmt(peak.sunElevation,'°')+' · sunlit '+fmt(100*peak.lit,'%',0);
      const flux=fluxRatio(diam.valueAsNumber,albedo.valueAsNumber,peak.range,peak.cosPhase,peak.lit,peak.sunRange);
      if (Number.isFinite(flux)) pass.textContent+=' · '+magText(flux);
    }
  });
  new MutationObserver(()=>{ if(panelOpen()) update(true); }).observe(panel.closest('[data-panel-view]') || panel,{attributes:true,attributeFilter:['hidden']});
  const saved=preference('observerSite',configuration.observerSite);
  if (Number.isFinite(saved?.lat) && Number.isFinite(saved.lon) && Math.abs(saved.lat)<=90 && Math.abs(saved.lon)<=180)
    selectSite(saved);
  calculate();
  return {selectSite,update};
}
