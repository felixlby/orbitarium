import test from 'node:test';
import assert from 'node:assert/strict';
import {build} from 'esbuild';
import {fileURLToPath} from 'node:url';
const root=fileURLToPath(new URL('../',import.meta.url));
const bundle=await build({entryPoints:[root+'/web/map/week-passes.js'],bundle:true,format:'esm',write:false,
  alias:{three:root+'/web/vendor/three/three.module.min.js'}});
const {forecastPasses}=await import('data:text/javascript;base64,'+Buffer.from(bundle.outputFiles[0].contents).toString('base64'));
const day=86400000;
test('seven days include geometric passes, with separate daylight, eclipse and optical windows',async()=>{
  const at=t=>{
    const phase=(t%day)/day, d=Math.floor(t/day);
    return {elevation:10-100*Math.abs(phase-.5),lit:d===1 || phase<.47 ? 0:1,sunElevation:d===0?20:-15};
  };
  const {passes}=await forecastPasses(at,[[0,7*day]],()=>false,0);
  assert.equal(passes.length,7);
  assert.deepEqual(passes.slice(0,3).map(p=>p.visibility),['Daylight / bright twilight','In shadow','Dark & sunlit']);
  assert.ok(Math.abs(passes[2].windows[0].start-2.47*day)<200);
  assert.ok(Math.abs(passes[2].stop-2.6*day)<200);
});

test('each revolution retains its geometric maximum while short sunlit intervals obey the requested elevation',async()=>{
  const period=600000;
  const at=t=>{
    const phase=t%period,index=Math.floor(t/period);
    const elevation=90*(1-((phase-300000)/200000)**2);
    // Second revolution enters shadow about one second after rise; on the
    // other two the satellite stays sunlit to culmination.
    return {elevation,lit:index===1 && phase>=101000?0:1,sunElevation:-24};
  };
  const {passes}=await forecastPasses(at,[[0,3*period]]);
  assert.equal(passes.length,3);
  assert.ok(passes.every(p=>p.elevation>89.99));
  assert.deepEqual(passes.map(p=>p.windows.length),[1,0,1]);
  assert.ok(passes[1].darkSunlitPeak.elevation>0 && passes[1].darkSunlitPeak.elevation<1);
  assert.ok(passes[0].windows[0].elevation>89.99);
  for (const i of [0,2]) {
    const p=passes[i],w=p.windows[0];
    assert.ok(p.start<w.start && w.stop<p.stop && Math.abs(w.peak-p.peak)<100);
  }
  const all=await forecastPasses(at,[[0,3*period]],()=>false,0);
  assert.deepEqual(all.passes.map(p=>p.windows.length),[1,1,1]);
  assert.ok(all.passes[1].windows[0].stop-all.passes[1].windows[0].start<1200);
});

test('sampled loss of trajectory truncates a pass at its last valid state and does not manufacture horizon crossings',async()=>{
  const at=t=>t>=32100 && t<54100?null:{elevation:10,lit:1,sunElevation:-25};
  const result=await forecastPasses(at,[[0,90000]],()=>false,0);
  assert.equal(result.passes.length,2);
  const [first,second]=result.passes;
  assert.ok(first.hasSet===false && Math.abs(first.stop-32100)<55);
  assert.ok(second.hasRise===false && Math.abs(second.start-54100)<55);
  assert.equal(result.missing,true);
});
test('coverage gaps and unknown sunlight remain explicit',async()=>{
  const result=await forecastPasses(()=>({elevation:10}),[[0,60000],[120000,180000]]);
  assert.equal(result.passes.length,2);assert.equal(result.passes[0].stop,60000);
  assert.equal(result.passes[1].visibility,'Lighting unknown');
  assert.equal((await forecastPasses(()=>null,[[0,10000]])).sampled,false);
  assert.equal(await forecastPasses(()=>({elevation:10}),[[0,60000]],()=>true),null);
});
