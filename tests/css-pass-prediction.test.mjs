import assert from 'node:assert/strict';
import test from 'node:test';
import {fileURLToPath} from 'node:url';
import {build} from 'esbuild';

const root=fileURLToPath(new URL('../',import.meta.url));
const {outputFiles}=await build({stdin:{resolveDir:root,contents:`
  export {OrbitCatalog,orbitCoverage} from './web/orbits/catalog.js';
  export {readTle} from './web/orbits/tle-loader.js';
  export {geodeticSite,groundObserver} from './web/map/ground-observer.js';
  export {forecastPasses} from './web/map/week-passes.js';
`},bundle:true,format:'esm',minify:true,write:false,alias:{three:root+'web/vendor/three/three.module.min.js'}});
const {OrbitCatalog,orbitCoverage,readTle,geodeticSite,groundObserver,forecastPasses}=await import(
  'data:text/javascript;base64,'+Buffer.from(outputFiles[0].contents).toString('base64'));

// CelesTrak NORAD 48274, frozen so later GP updates do not change these cases.
// Reference events and topocentric angles from Skyfield SGP4 + DE440s,
// WGS84, no refraction. Solar limb contacts include partial illumination.
const sat=readTle('1 48274U 21035A   26340.13684289  .00021095  00000+0  25603-3 0  9997',
  '2 48274  41.4712 356.9967 0008097   4.9165 355.1752 15.60065721320028','CSS (TIANHE)');
const target={id:'css',name:'CSS (TIANHE)',norad:48274,sat};
// Use the shipped map ephemeris and Earth attitude across the test window.
const core={meta:{now_utc:'2026-12-06T00:00:00Z',window:{start_utc:'2026-12-01',stop_utc:'2027-01-01'}},
  earth:{quat:{t0_ms:0,step_s:1,n:0}},moon:{},sun:{}};
const pack={core,targets:[target],regimes:[]};
const catalog=new OrbitCatalog(pack);
const observe=(lat,lon,height)=>groundObserver(catalog,catalog.targets[0],geodeticSite(lat,lon,height));
const beijing=observe(39.9042,116.4074,0);
function close(value,expected,tolerance) {
  assert.ok(Math.abs(value-expected)<=tolerance,`${value} differs from ${expected} by more than ${tolerance}`);
}
function utc(day,clock) {return Date.parse('2026-12-'+day+'T'+clock+'Z');}
test('four consecutive Beijing passes each set below the horizon before the next rise',async()=>{
  const {passes}=await forecastPasses(beijing,[[utc('06','15:00:00'),utc('06','21:00:00')]]);
  const expected=[
    ['15:49:42','16:00:11',73.81],['17:26:43','17:37:14',70.96],
    ['19:03:39','19:13:56',39.09],['20:41:15','20:48:58',7.62]];
  assert.equal(passes.length,expected.length);
  for (const [i,p] of passes.entries()) {
    close(p.start,utc('06',expected[i][0]),2000);close(p.stop,utc('06',expected[i][1]),2000);
    close(p.elevation,expected[i][2],0.08);
    assert.equal(p.visibility,'In shadow');
    if (i) assert.ok(beijing((passes[i-1].stop+p.start)/2).elevation<0);
  }
});
test('Beijing near-zenith pass peaks in eclipse and only receives sunlight below one degree',async()=>{
  const span=[[utc('13','10:00:00'),utc('13','13:00:00')]];
  const {passes}=await forecastPasses(beijing,span);
  const expected=[['10:34:46','10:39:39','10:44:33',23.85,22.21],['12:11:06','12:16:18','12:21:32',88.97,.66]];
  assert.equal(passes.length,2);
  for (const [i,p] of passes.entries()) {
    for (const [k,name] of ['start','peak','stop'].entries()) close(p[name],utc('13',expected[i][k]),2000);
    close(p.elevation,expected[i][3],.08);close(p.darkSunlitPeak.elevation,expected[i][4],.15);
    assert.equal(beijing(p.peak,true).lit,0);
  }
  assert.equal(passes[0].windows.length,1);
  assert.equal(passes[1].windows.length,0);
  const horizon=await forecastPasses(beijing,span,()=>false,0);
  const [glimpse]=horizon.passes[1].windows;
  close((glimpse.stop-glimpse.start)/1000,11,2);
});
test('topocentric azimuth, elevation, range and solar altitude match independent references',()=>{
  const t=utc('13','10:38:00');
  for (const [lat,lon,h,el,az,km,sun] of [
    [39.9042,116.4074,0,15.8851,194.3429,1093.326,-20.0508],
    [39.9042,116.4074,3000,15.7338,194.3429,1092.509,-20.0508],
    [-33.8688,151.2093,0,-34.7675,327.1048,7877.052,-17.0612]]) {
    const p=observe(lat,lon,h)(t,true);
    close(p.elevation,el,.015);close(p.azimuth,az,.04);close(p.range,km,.4);close(p.sunElevation,sun,.02);
  }
});
test('displayed element epoch follows the shared docked orbit used for propagation',()=>{
  const newer={...target,id:'wentian',norad:53239,sat:{...sat,satrec:{...sat.satrec,jdsatepoch:sat.satrec.jdsatepoch+1}}};
  const together=new OrbitCatalog({...pack,targets:[target,newer]});
  const epoch=orbitCoverage(together.targets[0],utc('13','12:00:00')).tleEpochMs;
  close(epoch,(newer.sat.satrec.jdsatepoch-2440587.5)*86400000,1);
});
test('navigation and geosynchronous weather satellite geometry matches Skyfield near the element epoch',()=>{
  const time=Date.parse('2026-11-14T18:17:00Z');
  const references=[
    {id:'24876',site:[39.9042,116.4074],angles:[31.64693,174.85821,22530.6991],lines:[
      '1 24876U 97035A   26317.27684215  .00000013  00000-0  00000+0 0  9998',
      '2 24876  56.0852  92.7471 0106741  59.5339 301.4945  2.00564857214941']},
    {id:'41866',site:[38.9072,-77.0369],angles:[37.02762,220.19272,38000.0992],lines:[
      '1 41866U 16071A   26317.44466097 -.00000079  00000-0  00000+0 0  9995',
      '2 41866   0.7079  83.5262 0002381 168.4150 216.0293  1.00271602 36602']}];
  for (const {id,site,angles,lines} of references) {
    const record={id,norad:Number(id),sat:readTle(...lines,id)};
    const cat=new OrbitCatalog({...pack,targets:[record]});
    const sample=groundObserver(cat,cat.targets[0],geodeticSite(...site))(time);
    close(sample.elevation,angles[0],.01);
    close(sample.azimuth,angles[1],.01);
    close(sample.range,angles[2],.15);
  }
});
