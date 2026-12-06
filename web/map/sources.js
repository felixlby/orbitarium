import { segmentAt } from '../states.js';
import { parseSource } from '../loader.js';
import { stationSolution } from '../orbits/station-modules.js';
import { escapeHtml } from '../ui/format.js';
import { productFields,productTimeText } from '../data/mission-product.js';

const providers = {
  catalog:['Cislunar Eye · published trajectories','https://exoplanet5.github.io/cislunar-eye/'],
  horizons:['NASA/JPL Horizons','https://ssd.jpl.nasa.gov/horizons/'],
  sscweb:['NASA SSCWeb','https://sscweb.gsfc.nasa.gov/'],
  keeptrack:['KeepTrack · public element catalog','https://app.keeptrack.space/tle/tle.json'],
  celestrak:['CelesTrak · general perturbations elements','https://celestrak.org/NORAD/elements/'],
  satchecker:['IAU CPS SatChecker · archived OMM sets','https://satchecker.cps.iau.org/tools/omms-at-epoch/?format=zip'],
  gp:['Space-Track · general perturbations elements','https://www.space-track.org/'],
  request:['Minor Planet Center · NEO Confirmation Page','https://minorplanetcenter.net/iau/NEO/toconfirm_tabular.html'],
  pluto:['Project Pluto · NEOCP orbit solutions','https://www.projectpluto.com/neocp2/summary.htm'],
  fo:['Project Pluto · Find_Orb orbit fits','https://github.com/Bill-Gray/find_orb'],
  bgtle:['Bill Gray · high-altitude satellite elements','https://github.com/Bill-Gray/tles'],
  hpop:['Supplied state vector · HPOP propagation'],
  mission:['Official mission ephemerides'],
};
const referenceGroups = {
  'Orbit services & catalogs':[
    ...['catalog','keeptrack','celestrak','satchecker','gp','horizons','sscweb','request','pluto','fo','bgtle'].map(k=>providers[k]),
    ['Orbitarium · shared public OMM mirror and update record','https://felixlby.github.io/orbitarium/catalog-meta.json'],
    ['NASA SPDF · mission CDF orbit products','https://spdf.gsfc.nasa.gov/pub/data/'],
    ['NASA CDAWeb · SPDF archive mirror','https://cdaweb.gsfc.nasa.gov/pub/data/'],
    ['ESA SPICE · mission kernels, including NASA FDF JWST products','https://spiftp.esac.esa.int/data/SPICE/'],
    ['NASA/STScI MAST · TESS ephemerides','https://archive.stsci.edu/missions/tess/models/'],
    ['NASA/ESA SOHO · orbit kernels','https://soho.nascom.nasa.gov/data/ancillary/orbit/spice/'],
    ['NOAA SWPC · real-time solar wind ephemerides','https://services.swpc.noaa.gov/json/rtsw/rtsw_ephemerides_1h.json'],
  ],
  'Earth, Moon & sky':[
    ['US Naval Observatory · twilight definitions for the clear-sky display','https://aa.usno.navy.mil/faq/RST_defs'],
    ['NASA Blue Marble Next Generation · MODIS daytime Earth, September 2004','https://science.nasa.gov/earth/earth-observatory/blue-marble-next-generation/base-topography-bathymetry/'],
    ['NASA Black Marble · Suomi NPP VIIRS night lights, 2016','https://science.nasa.gov/earth/earth-observatory/earth-at-night/maps/'],
    ['LROC WAC · global lunar mosaic','https://data.lroc.im-ldi.com/lroc/view_rdr/WAC_GLOBAL/'],
    ['Natural Earth 1:110m · country borders, country and city labels','https://github.com/nvkelso/natural-earth-vector/tree/ca96624a56bd078437bca8184e78163e5039ad19/geojson'],
    ['NASA Goddard SVS · Deep Star Maps 2020 Milky Way layer','https://svs.gsfc.nasa.gov/4851/'],
    ['ESA Hipparcos via CDS · sky and pass-chart stars, I/239','https://vizier.cds.unistra.fr/viz-bin/VizieR?-source=I/239/hip_main'],
    ['D3-Celestial via SatObserver-MX · constellation lines and names, BSC5/HYG','https://github.com/ofrohn/d3-celestial'],
  ],
  'Observer, reference frames & models':[
    ['NGA WGS 84 · observer ellipsoid, position and horizon','https://earth-info.nga.mil/?action=wgs84&dir=wgs84'],
    ['NGA EGM96 via PROJ · geoid heights for mean sea level conversion','https://cdn.proj.org/us_nga_egm96_15.tif'],
    ['Site coordinates and elevation · observer input or saved location'],
    ['JPL DE440s · geometric Sun and Moon ephemerides','https://naif.jpl.nasa.gov/pub/naif/generic_kernels/spk/planets/de440s.bsp'],
    ['NAIF PCK00011 · lunar orientation','https://naif.jpl.nasa.gov/pub/naif/generic_kernels/pck/pck00011.tpc'],
    ['NAIF LSK · leap seconds','https://naif.jpl.nasa.gov/pub/naif/generic_kernels/lsk/naif0012.tls'],
    ['Skyfield · terrestrial orientation and timescales','https://rhodesmill.org/skyfield/time.html'],
    ['satellite.js · SGP4/SDP4 propagation of TLE and OMM','https://github.com/shashwatak/satellite-js'],
    ['NAIF SPICE · mission kernel evaluation','https://naif.jpl.nasa.gov/naif/'],
    ['KeepTrack · catalog body diameters for photometry and markers','https://app.keeptrack.space/tle/tle.json'],
    ['Satellite reflected light · diffuse-sphere model','https://doi.org/10.1051/0004-6361/202659054'],
    ['Bruneton · atmospheric optical parameters','https://ebruneton.github.io/precomputed_atmospheric_scattering/atmosphere/demo/demo.cc.html'],
    ['PALACE · airglow emission heights','https://gmd.copernicus.org/articles/18/4353/2025/'],
    ['ESO Paranal · observed night-sky emission spectrum','https://www.aanda.org/articles/aa/pdf/2008/14/aa9279-07.pdf'],
    ['Airglow radiance · Rayleigh unit','https://pubmed.ncbi.nlm.nih.gov/20165307/'],
    ['Wyman et al. · CIE color matching approximations','https://jcgt.org/published/0002/02/01/'],
  ],
  'Satellite classification & software':[
    ['Jonathan McDowell · GCAT payload purpose definitions','https://planet4589.org/space/gcat/web/cat/pcols.html'],
    ['GCAT Standard Payload Catalog','https://planet4589.org/space/gcat/tsv/cat/psatcat.tsv'],
    ['GCAT Extended Payload Catalog','https://planet4589.org/space/gcat/tsv/cat/psatcat100k.tsv'],
    ['CNSA · Queqiao lunar communications relay missions','https://www.cnsa.gov.cn/n6758823/n6758844/n10518102/n10518147/c10503942/content.html'],
    ['Three.js r170 · map rendering','https://github.com/mrdoob/three.js/tree/r170'],
    ['fflate · orbit package decoding','https://github.com/101arrowz/fflate'],
  ],
};

function safeUrl(raw) {
  if (typeof raw!=='string' || !/^https?:\/\//i.test(raw)) return '';
  try {
    const url=new URL(raw);
    return url.username || url.password ? '' : url.href;
  } catch { return ''; }
}

function reference(label, url) {
  const href=safeUrl(url);
  return href ? '<a href="'+escapeHtml(href)+'" target="_blank" rel="noopener noreferrer">'+escapeHtml(label)+'</a>' : escapeHtml(label);
}

function origin(value) {
  if (!value) return ['Packaged orbital elements · provider unspecified'];
  if (/^CelesTrak\b/i.test(value)) return [value,providers.celestrak[1]];
  if (/^KeepTrack\b/i.test(value)) return [value,providers.keeptrack[1]];
  if (/^IAU SatChecker\b/i.test(value)) return [value,providers.satchecker[1]];
  if (/Cislunar Eye/i.test(value)) return [value,providers.catalog[1]];
  return [value,safeUrl(value)];
}

function arcSource(segment) {
  const raw=typeof segment.src==='string' ? segment.src : '';
  const kind=raw.split(/[:+_]/)[0].toLowerCase();
  if (kind==='mission') return [raw.slice(raw.indexOf(':')+1) || 'Mission product',safeUrl(segment.product?.url)];
  return Object.hasOwn(providers,kind) ? providers[kind] : [raw || 'Source unspecified',safeUrl(raw)];
}

// Support either a list of names/URLs or named entries supplied by an imported catalog.
function declaredSources(value) {
  if (value==null) return [];
  if (Array.isArray(value)) return value.flatMap(declaredSources);
  if (typeof value==='string') {
    if (safeUrl(value)) return [[value,value]];
    const source=parseSource(value);
    return [[value,safeUrl(source.ref) || providers[source.kind]?.[1]]];
  }
  if (typeof value!=='object') return [];
  const label=value.label || value.name || value.title || value.provider || value.ref || value.url || value.href;
  if (typeof label==='string') return [[label,safeUrl(value.url || value.href || value.ref)]];
  return Object.entries(value).flatMap(([key,item])=>typeof item==='string' ? [[safeUrl(item)?key:key+' · '+item,safeUrl(item)]] : declaredSources(item));
}

const list=rows=>'<ul>'+rows.map(([name,url])=>'<li>'+reference(name,url)+'</li>').join('')+'</ul>';
const section=(title,html)=>'<details><summary>'+escapeHtml(title)+'</summary>'+html+'</details>';

export function catalogSources(catalog,manifest={}) {
  const providersUsed=new Map(), products=new Map(), declarations=new Map();
  const declare=rows=>{ for (const row of rows) declarations.set(JSON.stringify(row),row); };
  declare(declaredSources(manifest.sources)); declare(declaredSources(manifest.credits));
  for (const t of catalog?.targets || []) {
    const seen=new Map();
    const add=([name,url])=>seen.set(name,url);
    if (t.source==='keeptrack') add(origin(t.sat?.origin || t.dataOrigin));
    else if (Object.hasOwn(providers,t.source)) add(providers[t.source]);
    if (t.dataOrigin && t.source!=='keeptrack') add(origin(t.dataOrigin));
    if (t.alternate?.sat) add(origin(t.alternate.sat.origin));
    declare(declaredSources(t.sources));declare(declaredSources(t.links));
    for (const seg of t.track?.segments || []) {
      const [name,url]=arcSource(seg), product=seg.product;
      add([name,product ? '' : url]);
      if (product) {
        const id=product.id || product.url || name;
        const row=[t.name+' · '+id+' ('+(product.kind || 'unspecified')+')',safeUrl(product.url)];
        products.set(JSON.stringify(row),row);
      }
    }
    for (const [name,url] of seen) {
      const previous=providersUsed.get(name);
      providersUsed.set(name,{url:url || previous?.url,count:(previous?.count || 0)+1});
    }
  }
  const counts=[...providersUsed].map(([k,v])=>[k+' · '+v.count.toLocaleString('en-US')+' target'+(v.count===1?'':'s'),v.url]);
  return {counts,products:[...products.values()],declarations:[...declarations.values()]};
}

function currentSource(target,time) {
  if (!target) return '<p>Select a target to inspect its orbit source.</p>';
  const title='<strong>'+escapeHtml(target.name)+'</strong>';
  const seg=target.track && segmentAt(target.track,time);
  if (seg) {
    const [name,url]=arcSource(seg), p=seg.product;
    const rows=[[name,url]];
    if (seg.src && !p && seg.src!==name) rows.push([seg.src]);
    if (p) {
      rows.push([p.id || 'Original product',p.url],[p.kind || 'Product type unspecified'],
        ...productFields.map(([label,key])=>[label+' · '+productTimeText(p[key])]));
    }
    return title+list(rows);
  }
  const shared=stationSolution(target.stationMember,time)?.target, active=shared || target, sat=active.sat;
  if (sat && !(time<sat.earliestMs)) {
    const [name,url]=origin(sat.origin || active.dataOrigin);
    const epoch=(sat.satrec.jdsatepoch-2440587.5)*86400000;
    return title+list([[name,url],[(sat.tle1?'TLE':'OMM')+' · NORAD '+(active.norad || sat.catalogId)+' · '+new Date(epoch).toISOString()]]);
  }
  return title+'<p>No orbit solution at this time.</p>';
}

export function bindSources(container,getView) {
  const panel=container.closest('details');
  const preview=panel.parentElement?.querySelector('[data-credit-preview]');
  container.innerHTML='<section><h3>Selected orbit</h3><div data-selected-source></div></section>'+
    '<section><h3>Loaded catalog</h3><div data-loaded-sources></div></section>'+
    Object.entries(referenceGroups).map(([name,rows])=>section(name,list(rows))).join('');
  const selected=container.querySelector('[data-selected-source]'), loaded=container.querySelector('[data-loaded-sources]');
  let catalog, manifest={}, dirty=true, last='';
  function update() {
    const view=getView();
    const target=catalog?.byId.get(view?.selected), time=view?.lastTime ?? view?.timeAt?.();
    if (preview) {
      const arc=target?.track && segmentAt(target.track,time);
      const sat=stationSolution(target?.stationMember,time)?.target.sat || target?.sat;
      const label=arc ? arcSource(arc)[0] : sat && time>=(sat.earliestMs ?? -Infinity) ? origin(sat.origin || target.dataOrigin)[0] : null;
      const text=target ? target.name+' · '+(label || 'No orbit solution at this time') : 'Earth & Moon · NASA / LROC · Stars · ESA Hipparcos';
      if (preview.textContent!==text) preview.textContent=text;
    }
    if (!panel.open) return;
    if (dirty) {
      const {counts,products,declarations}=catalogSources(catalog,manifest);
      const summary=[manifest.name,manifest.dataSource,manifest.built && 'Built '+manifest.built,manifest.packaged && 'Packaged '+manifest.packaged]
        .filter(Boolean).map(escapeHtml).join(' · ');
      loaded.innerHTML=(summary?'<p>'+summary+'</p>':'')+(counts.length?list(counts):'<p>No sources loaded.</p>')+
        (declarations.length?section('Declared sources ('+declarations.length+')',list(declarations)):'')+
        (products.length?section('Mission products ('+products.length+')',list(products)):'');
      dirty=false;
    }
    const refs=[...declaredSources(target?.sources),...declaredSources(target?.links)];
    const html=currentSource(target,time)+
      (refs.length ? section('Target catalog references',list(refs)) : '');
    if (html!==last) { selected.innerHTML=html;last=html; }
  }
  panel.addEventListener('toggle',event=>{if (event.target===panel) update();});
  return {update,setCatalog(value,info={}){catalog=value;manifest=info || {};dirty=true;update();}};
}
