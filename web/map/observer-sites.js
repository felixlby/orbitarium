import { configuration, preference, savePreference } from './preferences.js';
import { geodeticSite } from './ground-observer.js';
import { geoidHeightM } from './geoid.js';

function validSite(value) {
  return value && Number.isFinite(value.lat) && Math.abs(value.lat)<=90 &&
    Number.isFinite(value.lon) && Math.abs(value.lon)<=180 && Number.isFinite(value.altitude ?? 0);
}

export function bindSites(panel,onSite,onPick) {
  const field=key=>panel.querySelector('[data-'+key+']');
  const form=panel.querySelector('form'), list=field('saved-sites'), name=field('site-name');
  const lat=field('lat'),lon=field('lon'),alt=field('altitude'),datum=field('height-datum'),status=field('site');
  const stored=preference('observerSites',[]);
  const sites=new Map((Array.isArray(stored)?stored:[]).filter(s=>validSite(s) && typeof s.name==='string' && s.name)
    .map(s=>[s.name,s]));
  function refreshList() {
    list.replaceChildren(new Option('Choose a saved site…',''));
    for (const label of sites.keys()) list.add(new Option(label,label));
    list.disabled=!sites.size;
  }
  function apply(value) {
    if (!validSite(value)) return;
    const record={name:value.name || '',lat:value.lat,lon:value.lon,altitude:value.altitude ?? 0,
      datum:value.datum==='msl'?'msl':'ellipsoid'};
    const saved=sites.get(record.name);
    list.value=saved && ['lat','lon','altitude','datum'].every(k=>record[k]===saved[k]) ? record.name : '';
    name.value=record.name; lat.value=record.lat; lon.value=record.lon;
    alt.value=record.altitude; datum.value=record.datum;
    const height=record.altitude+(record.datum==='msl' ? geoidHeightM(record.lat,record.lon) : 0);
    const site=geodeticSite(record.lat,record.lon,height);
    site.name=record.name;
    const coordinate=(n,positive,negative)=>Math.abs(n).toFixed(4)+'° '+(n<0?negative:positive);
    site.label=[record.name,coordinate(record.lat,'N','S')+', '+coordinate(record.lon,'E','W'),
      record.altitude+' m '+(record.datum==='msl'?'MSL (EGM96)':'WGS84 ellipsoid')].filter(Boolean).join(' · ');
    status.textContent=site.label;
    savePreference('observerSite',record);
    onSite(site);
  }
  const read=()=>({lat:lat.valueAsNumber,lon:lon.valueAsNumber,altitude:alt.valueAsNumber,datum:datum.value,name:name.value.trim()});
  form.addEventListener('submit',event=>{
    event.preventDefault();
    const value=read();
    if (event.submitter===field('save-site')) {
      if (!value.name) {
        name.setCustomValidity('Enter a name to save this site.');
        name.reportValidity();name.setCustomValidity('');return;
      }
      sites.set(value.name,value);
      savePreference('observerSites',[...sites.values()]);
      refreshList();
    }
    apply(value);
  });
  name.addEventListener('input',()=>name.setCustomValidity(''));
  list.addEventListener('change',()=>{ if (sites.has(list.value)) {name.setCustomValidity('');apply(sites.get(list.value));} });
  field('pick').addEventListener('click',()=>{onPick();status.textContent='Click your location on the map.';});
  refreshList();
  // The original latitude/longitude preference used zero ellipsoid height.
  apply(preference('observerSite',configuration.observerSite));
  return {pick(value) {
    name.setCustomValidity('');
    apply({lat:+value.lat.toFixed(6),lon:+value.lon.toFixed(6),altitude:0,datum:'msl'});
  }};
}
