import { configuration, preference, savePreference } from './preferences.js';
import { geodeticSite } from './ground-observer.js';
import { geoidHeightM } from './geoid.js';

function validSite(value) {
  return value && Number.isFinite(value.lat) && Math.abs(value.lat)<=90 &&
    Number.isFinite(value.lon) && Math.abs(value.lon)<=180 && Number.isFinite(value.altitude ?? 0);
}

const cities=[
  ['Beijing',39.9042,116.4074,'#ffb35e'],['London',51.5074,-.1278,'#7ed8ff'],
  ['Moscow',55.7558,37.6173,'#cca7ff'],['Washington, DC',38.9072,-77.0369,'#7de5ab'],
  ['Los Angeles',34.0522,-118.2437,'#ff95aa']
];
const colorOf=value=>/^#[a-f0-9]{6}$/i.test(value)?value:'#83d9ff';

export function bindSites(panel,onSite,onPick,inspectorList,onFocus=()=>{}) {
  const field=key=>panel.querySelector('[data-'+key+']');
  const form=panel.querySelector('form'), list=field('saved-sites'), name=field('site-name');
  const lat=field('lat'),lon=field('lon'),alt=field('altitude'),datum=field('height-datum'),status=field('site');
  const stored=preference('observerSites',[]);
  const sites=new Map((Array.isArray(stored)?stored:[]).filter(s=>validSite(s) && typeof s.name==='string' && s.name)
    .map(s=>[s.name,s]));
  const persist=()=>savePreference('observerSites',[...sites.values()]);
  if (!preference('observerCitiesAdded',false)) {
    for (const [name,lat,lon,color] of cities) if (!sites.has(name))
      sites.set(name,{name,lat,lon,color,altitude:0,datum:'msl',visible:true});
    persist();savePreference('observerCitiesAdded',true);
  }
  const lists=[list,inspectorList], remove=field('delete-site'),color=field('site-color'),visible=field('site-visible');
  function refreshList() {
    for (const select of lists) {
      select.replaceChildren(new Option('Choose a saved site…',''));
      for (const label of sites.keys()) select.add(new Option(label,label));
      select.disabled=!sites.size;
    }
  }
  function apply(value,focus=false) {
    if (!validSite(value)) {
      form.reset();remove.disabled=true; status.textContent='Choose a site or enter coordinates.';
      for (const select of lists) select.value='';
      savePreference('observerSite',null);onSite(null,[...sites.values()].filter(s=>s.visible!==false));
      if (focus) onFocus(null);
      return;
    }
    const record={name:value.name || '',lat:value.lat,lon:value.lon,altitude:value.altitude ?? 0,
      datum:value.datum==='msl'?'msl':'ellipsoid',color:colorOf(value.color),visible:value.visible!==false};
    const saved=sites.get(record.name);
    const savedName=saved && ['lat','lon','altitude','datum'].every(k=>record[k]===saved[k]) ? record.name : '';
    for (const select of lists) select.value=savedName;
    remove.disabled=!savedName;color.value=record.color;visible.checked=record.visible;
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
    const markers=[...sites.values()].filter(s=>s.visible!==false && s.name!==savedName);
    if (record.visible) markers.push({...record,name:record.name || 'Observer',active:true});
    onSite(site,markers);
    if (focus) onFocus(site);
  }
  const read=()=>({lat:lat.valueAsNumber,lon:lon.valueAsNumber,altitude:alt.valueAsNumber,datum:datum.value,name:name.value.trim(),
    visible:visible.checked,color:color.value});
  form.addEventListener('submit',event=>{
    event.preventDefault();
    const value=read();
    if (event.submitter===field('save-site')) {
      if (!value.name) {
        name.setCustomValidity('Enter a name to save this site.');
        name.reportValidity();name.setCustomValidity('');return;
      }
      sites.set(value.name,value);
      persist();
      refreshList();
    }
    apply(value,true);
  });
  name.addEventListener('input',()=>name.setCustomValidity(''));
  for (const select of lists) select.addEventListener('change',()=>{ if (sites.has(select.value)) {name.setCustomValidity('');apply(sites.get(select.value),true);} });
  for (const control of [visible,color]) control.addEventListener('change',()=>{
    const saved=sites.get(list.value);
    if (!saved || !['lat','lon','altitude','datum','name'].every(k=>read()[k]===saved[k])) return;
    Object.assign(saved,{visible:visible.checked,color:color.value});persist();apply(saved);
  });
  remove.addEventListener('click',()=>{
    if (!sites.delete(list.value)) return;
    persist();refreshList();apply(sites.values().next().value,true);
  });
  field('pick').addEventListener('click',onPick);
  refreshList();
  // The original latitude/longitude preference used zero ellipsoid height.
  apply(preference('observerSite',configuration.observerSite || sites.values().next().value));
  return {selectMarker(record) {
    if (record.active) {onFocus(record);return;}
    name.setCustomValidity('');
    apply(record,true);
  },pick(value) {
    name.setCustomValidity('');
    apply({lat:+value.lat.toFixed(6),lon:+value.lon.toFixed(6),altitude:0,datum:'msl'});
  }};
}
