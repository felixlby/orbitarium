import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile, mkdir } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { createServer } from 'node:http';
import path from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { build } from 'esbuild';
import { unzipSync, zipSync, strToU8 } from 'fflate';
import { decodeTrack } from '../web/loader.js';
import { sampleTrack } from '../web/states.js';

const root = fileURLToPath(new URL('../',import.meta.url));
// This suite covers the explicit single-file offline export. Hosted startup has its own browser checks.
const {buildSite} = await import('../src/package/site.mjs');
await buildSite({package:'dist/orbitarium.zip',offline:true,out:'build/offline-test/index.html'});
const html = await readFile(path.join(root,'build/offline-test/index.html')), archive = await readFile(path.join(root,'dist/orbitarium.zip'));
const raw = unzipSync(archive), json = name => JSON.parse(Buffer.from(raw[name]).toString());
const core = json('context.json'), manifest = json('manifest.json'), catalog = json('catalog.json'), t = core.meta.now_ms || Date.parse(core.meta.now_utc);
const s = new Float64Array(6); sampleTrack(decodeTrack(core.sun.track),t,s);
const len = Math.hypot(...s.slice(0,3)), x = s[0]/len, y = s[2]/len, z = -s[1]/len;
const c = Math.cos(.68), sn = Math.sin(.68), dx = c*x+sn*z, dz = -sn*x+c*z, h = Math.hypot(dx,dz);
const tracks = {}, rows = catalog.targets.filter(r => r.orbit?.file === 'tle.json').slice(0,100);
for (const [i,source] of ['catalog','horizons','sscweb','request'].entries()) {
  const id = 'probe-'+source, offset = (i-1.5)*.45, scale = 6378.137;
  const pos = [(1.9*dx+offset*dz/h)*scale, -(1.9*dz-offset*dx/h)*scale, 1.9*y*scale];
  const rv = Float64Array.from([...pos,0,.01,0,...pos,0,.01,0]);
  tracks[id] = {dtype:'f64',center:'earth',segments:[{t0_ms:t-3600000,n:2,step_s:7200,rv:Buffer.from(rv.buffer).toString('base64'),src:source,quality:'ref'}]};
  rows.unshift({id,name:id,source,obj_type:['payload','rocket_body','debris','OTHER'][i],updated_utc:new Date(t).toISOString(),
    regime:'OTHER',orbit:{kind:'samples',file:'probe.json',key:id}});
}
const fixtureFiles = {};
// Place two stationary probes on opposite sides of the globe, separated horizontally on screen.
for (const [id,distance,offset] of [['near-limb-test',4.6-1/6378.137,0],['far-limb-test',-1.05,.22]]) {
  const p = [(distance*dx+offset*dz/h)*6378.137,-(distance*dz-offset*dx/h)*6378.137,distance*y*6378.137];
  if (id==='near-limb-test') {
    // Lift the close-up probe above the row of pickable labels.
    p[0]-=.14*dx*y/h; p[1]+=.14*dz*y/h; p[2]+=.14*h;
  }
  const rv = Float64Array.from([...p,0,0,0,...p,0,0,0]);
  tracks[id] = {dtype:'f64',center:'earth',segments:[{t0_ms:t-3600000,n:2,step_s:7200,rv:Buffer.from(rv.buffer).toString('base64'),src:'catalog',quality:'ref'}]};
  rows.push({id,name:id,diameterM:3,source:'catalog',regime:'OTHER',orbit:{kind:'samples',file:'probe.json',key:id}});
}
manifest.files = {};
function member(name,data) {
  fixtureFiles[name] = data;
  manifest.files[name] = { bytes:data.length, sha256:createHash('sha256').update(data).digest('hex') };
}
member('context.json',raw['context.json']);
member('catalog.json',strToU8(JSON.stringify({...catalog,targets:rows})));
member('probe.json',strToU8(JSON.stringify(tracks)));
const tle = json('tle.json');
member('tle.json',strToU8(JSON.stringify(Object.fromEntries(rows.filter(r=>r.orbit.kind==='tle').map(r=>[r.norad,tle[r.norad]])))));
fixtureFiles['manifest.json'] = strToU8(JSON.stringify(manifest));
const fixture = Buffer.from(zipSync(fixtureFiles));
function embedFixture(bytes) {
  const source=html.toString(), tag='<script id="offline" type="application/octet-stream">';
  const start=source.indexOf(tag), end=source.indexOf('</script>',start);
  assert.ok(start>=0 && end>start);
  return source.slice(0,start+tag.length)+bytes.toString('base64')+source.slice(end);
}
const fixtureHtml=embedFixture(fixture);
const corruptedFixture=Buffer.from(zipSync({...fixtureFiles,'probe.json':strToU8('{}')}));
let releaseViewer;
const viewerGate=new Promise(resolve=>{releaseViewer=resolve;});
const server = createServer(async(req,res) => {
  if (req.url==='/slow/index.html') {
    const split=fixtureHtml.indexOf('<main aria-label="Orbitarium map">');
    assert.ok(split>0);
    res.writeHead(200,{'Content-Type':'text/html'});
    res.write(fixtureHtml.slice(0,split));
    await viewerGate;
    res.end(fixtureHtml.slice(split));
    return;
  }
  const payload = req.url==='/broken/index.html' ? embedFixture(corruptedFixture) :
    {'/site/index.html':html,'/fixture/index.html':fixtureHtml}[req.url];
  if (!payload) {res.writeHead(404).end(); return;}
  res.setHeader('Content-Type',req.url.endsWith('.zip')?'application/zip':'text/html'); res.end(payload);
});
await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
const systemChrome = process.env.LOCALAPPDATA && path.join(process.env.LOCALAPPDATA,'ms-playwright','chromium-1255','chrome-win64','chrome.exe');
const exe = process.env.CHROME_PATH || (systemChrome && existsSync(systemChrome) ? systemChrome : undefined);
let browser;
try {
  browser = await chromium.launch({executablePath:exe,headless:true});
  const page = await browser.newPage({viewport:{width:1100,height:760}});
  const errors = [], requests = [];
  page.on('pageerror',e=>errors.push(e.message)); page.on('request',r=>requests.push(r.url()));
  page.on('console',message=>{ if (message.type()==='error' && /shader|WebGL/i.test(message.text())) errors.push(message.text()); });
  // Observe actual labels and WebGL line-strip draws without adding instrumentation to the viewer.
  await page.addInitScript(() => {
    const canvas = CanvasRenderingContext2D.prototype, gl = WebGL2RenderingContext.prototype;
    const clear = canvas.clearRect, text = canvas.fillText, arc = canvas.arc;
    window.mapRings = [];
    window.earthDraws = 0;
    canvas.arc = function(x,y,r,...rest){
      if(this.canvas.id==='labels') window.mapRings.push({x,y,r,color:this.strokeStyle});
      if(this.canvas.classList.contains('orbit-year-axis')) window.playheadX=x;
      return arc.call(this,x,y,r,...rest);
    };
    window.mapLabels = {}; window.mapCenters = {}; window.mapLines = 0; window.mapBatches = 0; window.mapPoints = 0;
    window.nonSiteLabels=()=>{
      const sites=new Set(Array.from(document.querySelector('[data-saved-sites]')?.options ?? [],o=>o.value));
      return Object.keys(window.mapLabels).filter(name=>!sites.has(name) && name!=='Observer');
    };
    canvas.clearRect = function(...args){ if (this.canvas.id==='labels') {window.mapLabels={}; window.mapRings=[]; window.mapLines=0; window.mapBatches=0;} return clear.apply(this,args); };
    canvas.fillText = function(name,x,y,...rest){
      if (this.canvas.classList.contains('orbit-year-axis')) (window.axisTicks ||= {})[name]=x;
      if(this.canvas.id==='labels') {
        window.mapLabels[name]=[x+3,y-4];
        window.mapCenters[name]=window.mapRings.at(-1);
      }
      return text.call(this,name,x,y,...rest);
    };
    for (const method of ['drawArrays','drawElements']) {
      const draw = gl[method];
      gl[method] = function(mode,...args){
      if (mode===this.TRIANGLES && args[0]===128*63*6) window.earthDraws++;
      if (window.captureSitePose && mode===this.TRIANGLES && [128*63*6,24*15*6].includes(args[0])) {
        const program=this.getParameter(this.CURRENT_PROGRAM);
        const mv=this.getUniformLocation(program,'modelViewMatrix'),diffuse=this.getUniformLocation(program,'diffuse');
        if (mv && diffuse) {
          const matrix=Array.from(this.getUniform(program,mv));
          if (args[0]===128*63*6) window.sitePose={earth:matrix,models:[]};
          else window.sitePose?.models.push(matrix);
        }
      }
      if (mode === this.LINE_STRIP || mode === this.LINE_LOOP) window.mapLines++;
      if (mode === this.LINES) window.mapBatches++;
      if (mode === this.POINTS) {
        const program = this.getParameter(this.CURRENT_PROGRAM), size = this.getUniformLocation(program,'size');
        if (size) {
          window.mapPoints++;
          if (window.omitMarkers) return;
        }
      }
      return draw.call(this,mode,...args);
    };
    }
  });
  const afterPackage = Date.parse(core.meta.window.stop_utc) + 5*86400000;
  await page.clock.setSystemTime(new Date(afterPackage));
  async function ready() {
    await page.waitForFunction(()=>document.querySelector('#status').hidden && Object.keys(window.mapLabels).length);
    await page.locator('#orbit-intro').waitFor({state:'hidden'});
  }
  await page.goto('http://127.0.0.1:'+server.address().port+'/slow/index.html',{waitUntil:'commit'});
  try {
    const splash=page.locator('#orbit-intro');
    await splash.locator('#status').waitFor();
    const word=splash.locator('.intro-letters'), lap=splash.locator('.intro-lap');
    assert.ok(await word.evaluate(el=>el.getAnimations()[0].effect.getTiming().delay>=1000));
    await lap.evaluate(async el=>{
      const animation=el.getAnimations()[0];
      if (animation.effect.getTiming().iterations!==2) throw new Error('Expected two waiting orbits');
      await animation.finished;
    });
    assert.ok(await splash.isVisible(),'loading screen survives a slow transfer after both laps');
    const status=await splash.locator('#status').boundingBox(),mark=await splash.locator('svg.intro-stage').boundingBox();
    assert.ok(status.y>=mark.y+mark.height);
  } finally { releaseViewer(); }
  await ready();
  await page.goto('http://127.0.0.1:'+server.address().port+'/site/index.html'); await ready();
  const displayed = Date.parse(await page.locator('[data-clock]').getAttribute('datetime'));
  assert.ok(displayed >= afterPackage && displayed < afterPackage + 60000,'opening an old package starts at wall time');
  assert.ok(!requests.some(u=>u.endsWith('.zip')),'static edition reads the embedded archive');
  const provenance=await page.locator('[data-provenance]').innerText();
  assert.ok(provenance.startsWith(manifest.dataSource ? 'Static package · '+manifest.dataSource+' · Updated ' : 'Static package · Updated '));
  assert.match(provenance,/Updated \d{4}-\d{2}-\d{2}/);
  assert.equal(await page.evaluate(()=>window.mapLines),0);
  const bodyFrames=await page.evaluate(async()=>{
    const before=window.earthDraws;
    for (let i=0;i<12;i++) await new Promise(requestAnimationFrame);
    return window.earthDraws-before;
  });
  assert.ok(bodyFrames>=11,'Earth redraws during each playback frame, including within a single UTC second');
  await mkdir(path.join(root,'build/screens'),{recursive:true});
  await page.screenshot({path:path.join(root,'build/screens/map-open.png')});
  const targetsPanel = page.getByRole('button',{name:'Targets',exact:true});
  if (await targetsPanel.getAttribute('aria-expanded') === 'true') await targetsPanel.click();
  const settingsPanel = page.getByRole('button',{name:'Settings',exact:true});
  async function toggleReferences() {
    const opening = await settingsPanel.getAttribute('aria-expanded') !== 'true';
    await settingsPanel.click();
    if (opening && await page.locator('#references').isHidden()) {
      await page.getByRole('button',{name:'Orbits & time',exact:true}).click();
    }
  }
  const defaults=await page.evaluate(()=>window.Orbitarium.getSatelliteVisibility());
  assert.deepEqual(defaults,{mode:'physical',showTleLabels:true,markerSizePx:2,bodyScale:1,haloSize:4,haloBrightness:1,
    maxLabels:'auto',minLabelSignal:0,labelSort:'notability'});
  await settingsPanel.click();
  await page.getByLabel('Display mode').selectOption('marker');
  await page.reload(); await ready();
  assert.equal(await page.evaluate(()=>window.Orbitarium.getSatelliteVisibility().mode),'marker');
  await page.evaluate(()=>window.Orbitarium.setSatelliteVisibility({maxLabels:0}));
  await page.waitForFunction(()=>window.nonSiteLabels().every(n=>['Earth','Moon'].includes(n)));
  await page.evaluate(()=>window.Orbitarium.setSatelliteVisibility({maxLabels:100,minLabelSignal:0,labelSort:'updated'}));
  await toggleReferences();
  const reference=key=>page.locator('#references input[value="'+key+'"]');
  const timelineWidth=page.getByLabel('Timeline width');
  assert.equal(await timelineWidth.inputValue(),'7');
  await timelineWidth.selectOption('1');
  await page.getByLabel('Orbit line style').selectOption('dashed');
  await page.getByLabel('Orbit time window').selectOption('custom');
  await page.locator('[name="pastHours"]').fill('1.5');
  await page.locator('[name="pastHours"]').press('Tab');
  await page.reload(); await ready();
  await toggleReferences();
  assert.equal(await timelineWidth.inputValue(),'1');
  assert.equal(await page.locator('[name="trailStyle"]').inputValue(),'dashed');
  assert.equal(await page.locator('[name="pastHours"]').inputValue(),'1.5');
  await timelineWidth.selectOption('7');
  await page.getByLabel('Orbit line style').selectOption('forecast');
  await page.getByLabel('Orbit time window').selectOption('auto');
  await reference('geo').check();
  await page.waitForFunction(()=>window.mapLines===1);
  for (const [index,key] of ['moon','iss','css'].entries()) {
    await reference(key).check();
    await page.waitForFunction(expected=>window.mapLines===expected,3+index*2);
  }
  for (const key of ['css','iss','moon','geo']) await reference(key).uncheck();
  await page.waitForFunction(()=>window.mapLines===0);
  await toggleReferences();
  for (const name of ['Moon','Earth']) {
    await page.mouse.move(400,200);
    await page.mouse.wheel(0,11000);
    await page.waitForFunction(()=>window.mapLabels.Earth && window.mapLabels.Moon);
    if (name==='Earth') {
      const label=await page.evaluate(()=>window.mapLabels.Earth);
      await page.mouse.click(...label);
      assert.notEqual(await page.locator('#map').getAttribute('aria-label'),'Orbit map · Earth');
      const center=await page.evaluate(()=>window.mapCenters.Earth);
      await page.mouse.click(center.x,center.y);
      await page.waitForFunction(()=>document.querySelector('#map').getAttribute('aria-label')==='Orbit map · Earth');
      await page.waitForTimeout(850);
      assert.ok(await page.evaluate(()=>Boolean(window.mapLabels.Earth)),'single-click keeps the distant Earth view');
      const beforeZoom=await page.evaluate(()=>window.mapCenters.Earth);
      await page.mouse.dblclick(beforeZoom.x,beforeZoom.y);
    } else {
      await page.mouse.click(...await page.evaluate(n=>window.mapLabels[n],name));
    }
    try {
      await page.waitForFunction(n=>document.querySelector('#map').getAttribute('aria-label')==='Orbit map · '+n && !window.mapLabels[n],name);
    } catch (cause) {
      const view=await page.evaluate(()=>({label:document.querySelector('#map').getAttribute('aria-label'),earth:window.mapCenters.Earth,moon:window.mapCenters.Moon,labels:window.mapLabels}));
      throw new Error(name+' focus failed: '+JSON.stringify(view),{cause});
    }
    if (name==='Moon') {
      await toggleReferences();
      await reference('moon').check();
      await page.waitForFunction(()=>window.mapLines===2);
      assert.equal(await page.evaluate(()=>window.mapLabels.Moon),undefined);
      await reference('moon').uncheck();
      await toggleReferences();
    }
  }
  async function drop(buffer) {
    await page.evaluate(base64=>{
      const dt=new DataTransfer(); dt.items.add(new File([Uint8Array.from(atob(base64),c=>c.charCodeAt(0))],'edition.zip'));
      dispatchEvent(new DragEvent('drop',{dataTransfer:dt,cancelable:true}));
    },buffer.toString('base64'));
  }
  await page.clock.setSystemTime(new Date(t));
  await page.goto('http://127.0.0.1:'+server.address().port+'/fixture/index.html'); await ready();
  if (await targetsPanel.getAttribute('aria-expanded') === 'true') await targetsPanel.click();
  await page.waitForFunction(()=>window.mapLabels['probe-request'] && window.mapLabels['probe-horizons'] && window.mapCenters['near-limb-test']);
  for (const [key,norad] of [['iss','25544'],['css','48274']]) {
    assert.equal(await reference(key).isDisabled(),!rows.some(row=>String(row.norad)===norad));
  }
  async function globePixels(hide) {
    const tick = await page.evaluate(value => {
      window.omitMarkers=value;
      document.querySelector('#map').dispatchEvent(new PointerEvent('pointerleave'));
      return window.mapPoints;
    },hide);
    await page.waitForFunction(n=>window.mapPoints>n,tick);
    return (await page.locator('#map').screenshot({style:'#labels { visibility:hidden }'})).toString('base64');
  }
  const background = await globePixels(true), foreground = await globePixels(false);
  const rearX = 550 + (380/Math.tan(Math.PI/9))*.22/(4.6+1.05);
  const deltas = await page.evaluate(async ([a,b,rearX])=>{
    const front=window.mapCenters['near-limb-test'];
    async function pixels(base64) {
      const image = await createImageBitmap(new Blob([Uint8Array.from(atob(base64),c=>c.charCodeAt(0))],{type:'image/png'}));
      const canvas = document.createElement('canvas'); canvas.width=image.width; canvas.height=image.height;
      const ctx=canvas.getContext('2d'); ctx.drawImage(image,0,0); return ctx.getImageData(0,0,canvas.width,canvas.height).data;
    }
    const [off,on]=await Promise.all([pixels(a),pixels(b)]);
    return [front,{x:rearX,y:380}].map(p=>{
      const x=Math.round(p.x), y=Math.round(p.y);
      let max=0;
      for(let j=y-2;j<=y+2;j++) for(let i=x-2;i<=x+2;i++) for(let k=0;k<3;k++) {
        const idx=(j*1100+i)*4+k; max=Math.max(max,Math.abs(off[idx]-on[idx]));
      }
      return max;
    });
  },[background,foreground,rearX]);
  assert.ok(deltas[0]>12 && deltas[1]<4,'front marker visible and rear marker occluded in rendered pixels: '+deltas);
  assert.equal(await page.evaluate(()=>window.mapLabels['far-limb-test']),undefined);
  assert.deepEqual(await page.locator('select[name="mode"] option').evaluateAll(opts=>opts.map(o=>o.value)),['physical','marker']);
  assert.equal(await page.evaluate(()=>window.Orbitarium.setSatelliteVisibility({haloBrightness:2}).haloBrightness),2);
  await page.evaluate(()=>window.Orbitarium.setSatelliteVisibility({showTleLabels:false}));
  await page.waitForFunction(()=>window.nonSiteLabels().every(n=>n.startsWith('probe-') || n.endsWith('-limb-test')));
  await page.evaluate(()=>window.Orbitarium.setSatelliteVisibility({showTleLabels:true}));
  await page.waitForFunction(()=>window.mapLabels['probe-sscweb']);
  async function point(name) {
    const [x,y] = await page.evaluate(n=>window.mapLabels[n],name); await page.mouse.move(x,y);
  }
  for (const name of ['probe-catalog','probe-horizons','probe-sscweb','probe-request']) {
    if (name==='probe-catalog') assert.equal(await page.evaluate(()=>window.mapCenters['probe-catalog'].color),'#ffffff');
    await point(name); await page.waitForFunction(()=>window.mapLines===2);
    await page.mouse.down(); await page.mouse.up();
    assert.equal(await page.locator('#map').getAttribute('aria-label'),'Orbit map · '+name);
    await page.mouse.move(0,0); await page.waitForFunction(()=>window.mapLines===2); await page.keyboard.press('Escape');
    await page.waitForFunction(()=>window.mapLines===0);
  }
  await point('probe-horizons'); await page.mouse.down(); await page.mouse.up();
  await point('probe-sscweb'); await page.waitForFunction(()=>window.mapLines===4);
  await page.mouse.move(0,0); await page.waitForFunction(()=>window.mapLines===2);
  await page.keyboard.press('Escape'); await page.waitForFunction(()=>window.mapLines===0);
  const sat = await page.evaluate(names=>Object.keys(window.mapLabels).find(n=>names.includes(n)),
    rows.filter(r=>r.orbit.kind==='tle' && rows.filter(other=>other.name===r.name).length===1).map(r=>r.name));
  assert.ok(sat); await point(sat); await page.waitForFunction(()=>window.mapLines===2);
  const xy = await page.evaluate(n=>window.mapLabels[n],sat); await page.mouse.dblclick(...xy);
  assert.equal(await page.locator('#map').getAttribute('aria-label'),'Orbit map · '+sat);
  const rings = await (await page.waitForFunction(n=>{
    const selected=window.mapCenters[n], canvas=document.getElementById('map');
    // Inspect the text and its associated circle in one completed frame. A
    // new worker frame can clear both while Playwright reads the next result.
    if (!window.mapLabels[n] || !window.mapRings.includes(selected) ||
        Math.hypot(selected.x-canvas.clientWidth/2,selected.y-canvas.clientHeight/2)>=2) return null;
    return {count:window.mapRings.length,labels:window.nonSiteLabels().length,selected};
  },sat,{timeout:4000})).jsonValue();
  assert.ok(rings.count>=rings.labels && rings.selected.r>=5,'labels and focused satellite carry rings');
  assert.equal(rings.selected.color,catalog.regimes.find(r=>r.key===rows.find(r=>r.name===sat).regime)?.color.toLowerCase() ?? catalog.regimes.find(r=>r.key==='OTHER').color.toLowerCase());

  const button = name => page.getByRole('button',{name,exact:true});
  assert.equal(await page.locator('[data-page="import"]').isVisible(),false);
  let chooserOpened=false;
  page.once('filechooser',()=>{chooserOpened=true;});
  await drop(Buffer.from('not an orbit archive'));
  await page.keyboard.press('o');
  await page.evaluate(()=>new Promise(requestAnimationFrame));
  assert.equal(chooserOpened,false);
  assert.equal(await page.locator('#status').isHidden(),true);
  assert.equal(await page.locator('#map').getAttribute('aria-label'),'Orbit map · '+sat);
  await page.reload(); await ready();
  if (await targetsPanel.getAttribute('aria-expanded') !== 'true') await targetsPanel.click();
  const search = page.getByRole('searchbox',{name:'Search targets'});
  await search.fill('probe-request');
  const requestRow = page.locator('.orbit-target-button').filter({hasText:'probe-request'});
  await requestRow.click();
  assert.equal(await page.locator('[data-target-source]').textContent(),'MPC / NEOCP');
  assert.match(await page.locator('[data-target-solution]').innerText(),/request.*Earth-centered ICRF samples/);
  const slider = page.getByRole('slider',{name:'UTC time'});
  await slider.fill(String(afterPackage/1000));
  await page.waitForFunction(()=>document.querySelector('[data-target-coverage]').textContent.includes('Nearest sample'));
  assert.ok((await page.locator('[data-target-coverage]').textContent()).includes(new Date(t+3600000).toISOString().slice(0, 19).replace('T',' ')));
  assert.equal(await page.locator('[data-focus-target]').isDisabled(),true);
  assert.equal(await page.evaluate(()=>window.mapLabels['probe-request']),undefined);
  await slider.fill(String(t/1000));
  await page.waitForFunction(()=>window.mapLines===2);
  await button('MPC / NEOCP group color').click();
  await button('Teal').click();
  await page.waitForFunction(()=>window.mapCenters['probe-request']?.color==='#62b7b4');
  await button('probe-request color').click();
  await button('Amber').click();
  await page.waitForFunction(()=>window.mapCenters['probe-request']?.color==='#e8be79');
  await page.locator('[data-group-mode]').selectOption('orbit');
  assert.equal(await page.locator('[data-target-color-mode]').textContent(),'Custom color');
  await button('Hide probe-request').click();
  await page.waitForFunction(()=>!window.mapLabels['probe-request'] && window.mapLines===0);
  await button('Show probe-request').click();
  await page.waitForFunction(()=>window.mapCenters['probe-request']?.color==='#e8be79' && window.mapLines===2);
  await button('Collapse Introduction').click();
  assert.equal(await page.locator('#orbit-inspector-details').isVisible(),false);
  assert.equal(await page.locator('#map').getAttribute('aria-label'),'Orbit map · probe-request');
  assert.equal(await page.locator('#orbit-preview-inspector').innerText(),'probe-request');
  await button('Expand Introduction').click();
  assert.equal(await page.locator('[data-target-name]').innerText(),'probe-request');
  await button('Use group color').click();
  await page.waitForFunction(()=>window.mapCenters['probe-request']?.color!=='#e8be79');
  await button('Close Introduction').click();
  await button('Close Targets').click();
  const ring=await slider.boundingBox(), center=ring.x+ring.width/2;
  await slider.focus();
  assert.equal(await page.locator('.orbit-scrub').evaluate(node=>getComputedStyle(node).outlineStyle),'none');
  const prior=Number(await slider.inputValue());
  assert.ok(ring.width<=410 && ring.height<=30,'compact timeline controls');
  await page.mouse.move(center,ring.y+ring.height-19);
  await page.mouse.down(); await page.mouse.move(center-16,ring.y+ring.height-19,{steps:4}); await page.mouse.up();
  const delta=Number(await slider.inputValue())-prior;
  assert.ok(Math.abs(delta-16*7*86400/(ring.width-26)/4)<5,'drag distance follows the seven-day visible window');
  const clickX=Math.round(center+.24*(ring.width-26)), paused=Number(await slider.inputValue());
  await page.mouse.click(clickX,ring.y+ring.height-19);
  const arcOffset=Math.asin(2*Math.sin(Math.PI/3)*(clickX-center)/(ring.width-26))/(2*Math.PI/3);
  assert.ok(Math.abs(Number(await slider.inputValue())-paused-arcOffset*7*86400)<5,'click follows the perspective scale');
  assert.match(await page.locator('.orbit-year-axis').evaluate(canvas=>getComputedStyle(canvas).maskImage),/gradient/);
  assert.ok(await page.evaluate(()=>Object.keys(window.axisTicks).some(label=>/^\d+ \w{3}$/.test(label))));
  assert.ok(Math.abs(ring.x+await page.evaluate(()=>window.playheadX)-await page.evaluate(()=>innerWidth/2))<1);
  const clock = page.locator('[data-clock]');
  await slider.fill(String(t/1000));
  await page.waitForFunction(epoch=>Date.parse(document.querySelector('[data-clock]').dateTime)===epoch,t);
  await button('Play in reverse').click();
  await page.waitForFunction(epoch=>Date.parse(document.querySelector('[data-clock]').dateTime)<epoch-100,t);
  await button('Play forward').click();
  await page.waitForFunction(epoch=>Date.parse(document.querySelector('[data-clock]').dateTime)>epoch+100,t);
  await button('Pause').click();
  for (const name of ['Play in reverse','Play forward']) {
    const cycle=await button(name).evaluate(button=>Array.from({length:7},()=>{
      button.click();
      return Number(document.querySelector('[data-rate]').value);
    }));
    assert.deepEqual(cycle,[2,4,8,16,32,64,2]);
  }
  await button('Play in reverse').dblclick();
  const resetTime=afterPackage+180000;
  await page.clock.setSystemTime(new Date(resetTime));
  await button('Return to now and play').click();
  assert.equal(await page.locator('[data-rate]').inputValue(),'1');
  assert.equal(await button('Play forward').getAttribute('aria-pressed'),'true');
  await page.waitForFunction(epoch=>{
    const shown=Date.parse(document.querySelector('[data-clock]').dateTime);
    return shown>epoch+100 && shown<epoch+10000;
  },resetTime);
  await button('Pause').click();
  await slider.fill(String(t/1000));
  await page.clock.setSystemTime(new Date(t));
  const frame = page.locator('summary[aria-label^="Reference frame,"]');
  await frame.click();
  await button('Earth–Moon rotating').click();
  assert.equal(await page.locator('[data-frame-label]').textContent(),'Earth–Moon rotating');
  await page.waitForFunction(()=>Object.keys(window.mapLabels).length>0);
  await frame.click();
  await button('Earth inertial').click();

  await page.reload(); await ready();
  await search.fill('probe-request');
  const perTarget=page.locator('[data-target-trail="probe-request"]');
  await perTarget.click();
  assert.equal(await perTarget.getAttribute('aria-pressed'),'true');
  await page.waitForFunction(()=>window.mapLines>0 && window.mapBatches===0);
  const previousLabelLimit = await page.evaluate(()=>window.Orbitarium.getSatelliteVisibility().maxLabels);
  await page.evaluate(()=>window.Orbitarium.setSatelliteVisibility({maxLabels:0}));
  await page.waitForFunction(()=>window.mapLines>0 && window.mapLabels['probe-request'] &&
    window.mapCenters['probe-request']?.r>=5);
  assert.equal(await page.locator('#map').getAttribute('aria-label'),'Orbit map');
  await page.evaluate(maxLabels=>window.Orbitarium.setSatelliteVisibility({maxLabels}),previousLabelLimit);
  const grouping=page.locator('[data-group-mode]');
  await grouping.selectOption('type');
  assert.match(await perTarget.locator('xpath=ancestor::section[@data-group][1]').locator('.orbit-group-toggle').innerText(),/Other objects/);
  const otherTrails=button('Orbit · Other objects');
  assert.equal(await otherTrails.getAttribute('aria-pressed'),'true');
  await otherTrails.click();
  assert.equal(await perTarget.getAttribute('aria-pressed'),'false');
  await otherTrails.click();
  await page.reload(); await ready();
  assert.equal(await grouping.inputValue(),'type');
  for (const [type,target] of [['Rocket bodies','probe-horizons'],['Debris','probe-sscweb'],['Satellites / payloads','probe-catalog']]) {
    await search.fill(type);
    assert.equal(await page.locator(`[data-target-id="${target}"]`).isVisible(),true);
  }
  await search.fill('');
  await grouping.selectOption('source');
  const tleGroup=button('Orbit · TLE catalogs');
  await tleGroup.click();
  await page.waitForFunction(()=>window.mapBatches===4);
  assert.equal(await tleGroup.getAttribute('aria-pressed'),'true');
  await page.reload(); await ready();
  await search.fill('probe-request');
  assert.equal(await perTarget.getAttribute('aria-pressed'),'true');
  await search.fill('');
  assert.equal(await tleGroup.getAttribute('aria-pressed'),'true');
  const firstTle=rows.find(row=>row.orbit.kind==='tle');
  await search.fill(String(firstTle.norad));
  const tleTrail=page.locator('[data-target-trail="'+firstTle.id+'"]');
  assert.equal(await tleTrail.getAttribute('aria-pressed'),'true');
  await tleTrail.click();
  assert.equal(await tleGroup.getAttribute('aria-pressed'),'mixed');
  await tleTrail.click();
  assert.equal(await tleGroup.getAttribute('aria-pressed'),'true');
  await search.fill('');
  await tleGroup.click();
  await search.fill('probe-request'); await perTarget.click();
  await page.waitForFunction(()=>window.mapBatches===0);
  await button('Close Targets').click();
  // A saved "off" only unpins a trail. Hover still previews it in Physical mode.
  await page.evaluate(()=>window.Orbitarium.setSatelliteVisibility({mode:'physical'}));
  await page.waitForFunction(()=>window.mapLines===0 && window.mapLabels['probe-request']);
  await point('probe-request');
  await page.waitForFunction(()=>document.querySelector('#map').style.cursor==='pointer');
  await page.waitForFunction(()=>window.mapLines===2,null,{timeout:5000});
  await page.mouse.move(0,0);
  await page.waitForFunction(()=>window.mapLines===0);

  await settingsPanel.click();
  await page.getByRole('button',{name:'Display',exact:true}).click();
  await page.getByLabel('Display mode').selectOption('physical');
  assert.equal(await page.locator('[name="brightness"]').count(),0);
  await button('Appearance').click();
  assert.ok(await page.locator('[name="haloBrightness"]').isVisible());
  const haloSlider=page.locator('[name="haloSize"]');
  await page.locator('[name="bodyScale"]').fill('100');
  await page.locator('[name="haloBrightness"]').fill('64');
  await haloSlider.fill('128');
  const expanded=await page.evaluate(()=>window.Orbitarium.getSatelliteVisibility());
  assert.deepEqual([expanded.bodyScale,expanded.haloBrightness,expanded.haloSize],[100,64,128]);
  await page.locator('[name="bodyScale"]').fill('2.5');
  await haloSlider.fill('6.25');
  assert.equal(await page.evaluate(()=>window.Orbitarium.getSatelliteVisibility().haloSize),6.25);
  assert.ok(await page.locator('[name="markerSizePx"]').isHidden());
  await button('Sky & map').click();
  await page.locator('input[name="borders"]').check();
  await page.waitForFunction(()=>window.mapBatches===1);
  await page.locator('input[name="placeNames"]').check();
  const placeNames=JSON.parse(await readFile(path.join(root,'web/assets/earth-geography.json'),'utf8'));
  await page.waitForFunction(names=>names.some(name=>name in window.mapLabels),
    [...placeNames.countries,...placeNames.places].map(row=>row[2]));
  await page.locator('input[name="constellations"]').check();
  await page.waitForFunction(()=>window.mapBatches===2);
  await page.reload(); await ready();
  assert.deepEqual(await page.evaluate(()=>window.Orbitarium.getMapLayers()),{borders:true,placeNames:true,constellations:true});
  assert.equal(await page.evaluate(()=>window.Orbitarium.getSatelliteVisibility().haloBrightness),64);
  assert.equal(await page.evaluate(()=>window.Orbitarium.getSatelliteVisibility().bodyScale),2.5);
  assert.equal(await page.evaluate(()=>window.Orbitarium.getSatelliteVisibility().haloSize),6.25);
  assert.equal(await page.evaluate(()=>window.Orbitarium.getSatelliteVisibility().mode),'physical');
  assert.match(await page.locator('[data-provenance]').textContent(),/Static package/);

  await page.evaluate(()=>{window.captureSitePose=true;});
  await button('Pause').click();
  await slider.fill(String(t/1000));
  const siteForm=()=>page.evaluate(()=>['site-name','lat','lon','altitude','height-datum']
    .map(key=>document.querySelector('[data-'+key+']').value));
  const priorSite=await siteForm();
  await page.waitForFunction(epoch=>window.sitePose && Date.parse(document.querySelector('[data-clock]').dateTime)===epoch,t);
  const beforePick=await page.evaluate(async()=>{
    await new Promise(requestAnimationFrame);return window.sitePose.earth;
  });
  const summitModel=[550,400];
  await page.mouse.click(525,435);
  assert.deepEqual(await siteForm(),priorSite,'ordinary ground clicks leave the saved observer intact');
  await button('Observe').click();
  await page.mouse.click(525,420);
  assert.deepEqual(await siteForm(),priorSite,'opening Observe alone does not arm coordinate picking');
  await button('Pick on Earth').click();
  const pickControl=page.locator('[data-observer-panel] [data-pick]');
  assert.equal(await pickControl.getAttribute('aria-pressed'),'true');
  assert.equal(await page.locator('#map').evaluate(node=>getComputedStyle(node).cursor),'crosshair');
  await page.mouse.click(465,120);
  assert.deepEqual(await siteForm(),priorSite,'an empty-sky miss does not commit coordinates');
  assert.equal(await pickControl.getAttribute('aria-pressed'),'true');
  await page.mouse.click(...summitModel);
  await page.waitForFunction(()=>document.querySelector('[data-site]').textContent.includes('EGM96'));
  const pickedSite=await siteForm();
  assert.notDeepEqual(pickedSite.slice(1,3),priorSite.slice(1,3));
  const afterPick=await page.evaluate(async()=>{
    await new Promise(requestAnimationFrame);await new Promise(requestAnimationFrame);
    return window.sitePose.earth;
  });
  assert.ok(afterPick.every((v,i)=>Math.abs(v-beforePick[i])<.0001),'picking coordinates preserves the globe camera');
  assert.equal(await pickControl.getAttribute('aria-pressed'),'false');
  await page.mouse.click(525,435);
  assert.deepEqual(await siteForm(),pickedSite,'successful coordinate picking automatically disarms');
  await button('Pick on Earth').click();
  await page.keyboard.press('Escape');
  assert.equal(await pickControl.getAttribute('aria-pressed'),'false');
  await page.mouse.click(530,430);
  assert.deepEqual(await siteForm(),pickedSite,'Escape cancels the armed pick before a ground click');
  assert.equal(await page.locator('[data-observer-panel] [data-angles]').count(),0);
  const coordinates=await page.locator('[data-lat]').inputValue();
  const summitLongitude=await page.locator('[data-lon]').inputValue();
  await page.locator('[data-site-name]').fill('Summit');
  await page.locator('[data-altitude]').fill('1680');
  await page.locator('[data-height-datum]').selectOption('ellipsoid');
  await button('Save named site').click();
  await page.locator('[data-site-name]').fill('Southern site');
  await page.locator('[data-lat]').fill('-75');
  await page.locator('[data-altitude]').fill('12');
  await page.locator('[data-height-datum]').selectOption('msl');
  await button('Save named site').click();
  await page.reload(); await ready();
  await button('Pause').click();
  await slider.fill(String(t/1000));
  await button('Observe').click();
  assert.equal(await page.locator('[data-saved-sites]').inputValue(),'Southern site');
  async function checkSummit() {
    await page.waitForFunction(()=>document.querySelector('[data-saved-sites]').value==='Summit');
    assert.equal(await page.locator('[data-lat]').inputValue(),coordinates);
    assert.equal(await page.locator('[data-lon]').inputValue(),summitLongitude);
    assert.equal(await page.locator('[data-altitude]').inputValue(),'1680');
    assert.equal(await page.locator('[data-height-datum]').inputValue(),'ellipsoid');
  }
  async function clickGlobeName(name,double=false) {
    const coords=await (await page.waitForFunction(n=>{
      const p=window.mapLabels[n];
      return p && document.elementFromPoint(...p)?.id==='map' ? p : null;
    },name)).jsonValue();
    if (double) await page.mouse.dblclick(...coords);else await page.mouse.click(...coords);
  }
  // Read the camera-space positions from actual globe and sphere draw calls.
  // A centred station lies on the optical axis; its geocentre lies directly
  // below it in camera coordinates even while orbiting at an oblique angle.
  async function centeredSite(name) {
    const sample=await (await page.waitForFunction(n=>{
      const canvas=document.querySelector('#map'),p=window.mapLabels[n],frame=window.sitePose;
      if (!p || !frame || Math.abs(p[0]-canvas.clientWidth/2)>140 || Math.abs(p[1]-canvas.clientHeight/2)>40) return null;
      const focal=canvas.clientHeight/(2*Math.tan(Math.PI/9));
      const onAxis=frame.models.some(m=>m[14]<0 && focal*Math.hypot(m[12],m[13])/-m[14]<2);
      return onAxis && frame.earth[13]<-.04 && Math.abs(frame.earth[12])<.006 ? frame.earth : null;
    },name)).jsonValue();
    return sample;
  }
  async function earthOverview() {
    await page.waitForFunction(()=>window.sitePose && Math.hypot(...window.sitePose.earth.slice(12,14))<.02);
  }
  async function leaveOrbitOn(surface) {
    const pt=await page.evaluate(wantGround=>{
      const canvas=document.querySelector('#map'),width=canvas.clientWidth,height=canvas.clientHeight;
      const eye=window.sitePose.earth.slice(12,15),f=height/(2*Math.tan(Math.PI/9));
      for (let y=100;y<height-110;y+=27) for (let x=140;x<width-80;x+=31) {
        if (document.elementFromPoint(x,y)!==canvas) continue;
        if (Object.values(window.mapLabels).some(([lx,ly])=>Math.abs(y-ly)<19 && x>lx-20 && x<lx+120)) continue;
        if (window.mapRings.some(p=>p.r<40 && Math.hypot(p.x-x,p.y-y)<p.r+12)) continue;
        const vx=(x-width/2)/f,vy=(height/2-y)/f,length=Math.hypot(vx,vy,1);
        const along=(eye[0]*vx+eye[1]*vy-eye[2])/length,miss=Math.hypot(...eye)**2-along**2;
        // Leave a margin at the globe's limb and clear all station and target labels.
        if (along>0 && (wantGround?miss<.75:miss>1.4)) return [x,y];
      }
      return null;
    },surface);
    assert.ok(pt,'unobstructed '+(surface?'ground':'sky')+' point available');
    await page.mouse.click(...pt);
    await earthOverview();
    await checkSummit();
    assert.equal(await page.locator('#map').getAttribute('aria-label'),'Orbit map · probe-horizons');
  }
  await page.evaluate(()=>{window.captureSitePose=true;});
  await button('Observe').click();
  await clickGlobeName('Summit');
  await checkSummit();
  await centeredSite('Summit');
  await clickGlobeName('probe-horizons');
  assert.equal(await page.locator('#map').getAttribute('aria-label'),'Orbit map · probe-horizons');
  await checkSummit();
  assert.match(await page.locator('[data-observing-site]').textContent(),/Summit.*1680 m WGS84/);
  const beforeTurn=await centeredSite('Summit');
  await page.mouse.move(485,438);await page.mouse.down();
  await page.mouse.move(550,465,{steps:12});await page.mouse.up();
  await page.waitForFunction(prev=>Math.hypot(...[0,1,2,4,5,6].map(i=>window.sitePose.earth[i]-prev[i]))>.05,beforeTurn);
  await centeredSite('Summit');
  await clickGlobeName('Summit',true);
  await page.waitForTimeout(900); // A stale double-click target would complete its 780 ms flight.
  await centeredSite('Summit');
  assert.equal(await page.locator('#map').getAttribute('aria-label'),'Orbit map · probe-horizons');
  await leaveOrbitOn(true);
  await button('Observe').click();
  await page.locator('[data-saved-sites]').selectOption('Southern site');
  await centeredSite('Southern site');
  assert.equal(await page.locator('[data-height-datum]').inputValue(),'msl');
  assert.equal(await page.locator('[data-altitude]').inputValue(),'12');
  assert.equal(await page.locator('#map').getAttribute('aria-label'),'Orbit map · probe-horizons');
  await button('Observe').click();
  await page.locator('#map').focus();
  await page.keyboard.press('Escape');
  await earthOverview();
  assert.equal(await page.locator('#map').getAttribute('aria-label'),'Orbit map · probe-horizons');
  await page.reload();await ready();
  await button('Pause').click();await slider.fill(String(t/1000));
  await page.evaluate(()=>{window.captureSitePose=true;});
  if (await targetsPanel.getAttribute('aria-expanded')==='true') await targetsPanel.click();
  await clickGlobeName('probe-horizons');
  assert.equal(await page.locator('[data-saved-sites]').inputValue(),'Southern site');
  await page.mouse.click(...summitModel);
  await checkSummit();
  await centeredSite('Summit');
  assert.equal(await page.locator('#map').getAttribute('aria-label'),'Orbit map · probe-horizons');
  await leaveOrbitOn(false);
  await page.evaluate(()=>{window.captureSitePose=false;});
  const groundSky=page.locator('[data-ground-sky-view]'),groundCanvas=page.locator('[data-ground-sky-canvas]');
  const openSky=page.locator('[data-open-ground-sky]'),skyStatus=page.locator('[data-ground-sky-status]');
  async function enterGroundSky() {
    await openSky.click();
    await groundSky.waitFor({state:'visible'});
  }
  async function skyTime(epoch) {
    await page.waitForFunction(time=>Math.abs(Date.parse(document.querySelector('[data-ground-sky-canvas]').dataset.skyUtc)-time)<1000,epoch);
    assert.match(await skyStatus.textContent(),/UTC/);
  }
  async function checkSkyExit(id) {
    await groundSky.waitFor({state:'hidden'});
    await checkSummit();
    assert.equal(await page.locator('#map').getAttribute('aria-label'),'Orbit map · '+id);
  }
  const mapBox=await page.locator('#map').boundingBox();
  await enterGroundSky();await skyTime(t);
  assert.match(await groundSky.textContent(),/Summit.*probe-horizons/);
  assert.match(await skyStatus.textContent(),/Az [\d.]+° · El [\d.]+° · [\d,]+ km/);
  const viewBox=await groundCanvas.boundingBox();
  assert.ok(viewBox.width>=mapBox.width-1 && viewBox.height>=mapBox.height-1,'first-person sky fills the globe viewport');
  const firstSkyFrame=await groundCanvas.evaluate(canvas=>canvas.toDataURL());
  const future=t+20*60000;
  await slider.fill(String(future/1000));await skyTime(future);
  assert.notEqual(await groundCanvas.evaluate(canvas=>canvas.toDataURL()),firstSkyFrame,'seeking redraws the actual sky canvas');
  await button('Play forward').click();
  await page.waitForFunction(from=>Date.parse(document.querySelector('[data-ground-sky-canvas]').dataset.skyUtc)>from+1000,future);
  await button('Pause').click();
  const blankSky=await groundCanvas.evaluate(canvas=>{
    const box=canvas.getBoundingClientRect();
    for (const fraction of [.18,.3,.43]) {
      const x=box.x+box.width*fraction,y=box.y+.28*box.height;
      if (document.elementFromPoint(x,y)===canvas) return [x,y];
    }
  });
  assert.ok(blankSky,'clear sky receives pointer input');
  await page.mouse.click(...blankSky);await checkSkyExit('probe-horizons');
  await enterGroundSky();await page.keyboard.press('Escape');await checkSkyExit('probe-horizons');
  await slider.fill(String(t/1000));
  await targetsPanel.click();await search.fill('far-limb-test');
  await page.locator('.orbit-target-button').filter({hasText:'far-limb-test'}).click();
  await page.waitForFunction(()=>document.querySelector('[data-angles]').textContent.includes('below horizon'));
  await enterGroundSky();await skyTime(t);
  assert.match(await skyStatus.textContent(),/below (the )?horizon/i);
  await page.locator('[data-exit-ground-sky]').click();await checkSkyExit('far-limb-test');
  if (await targetsPanel.getAttribute('aria-expanded')==='true') await targetsPanel.click();
  await targetsPanel.click(); await search.fill('probe-request'); await requestRow.click();
  await page.waitForFunction(()=>document.querySelector('[data-angles]').textContent.includes('Az '));
  assert.match(await page.locator('[data-observing-site]').textContent(),/Summit.*1680 m/);
  const skyBox=await page.locator('[data-pass-sky]').boundingBox();
  assert.ok(skyBox.width>0 && Math.abs(skyBox.width-skyBox.height)<1);
  await page.waitForFunction(()=>/Maximum|No .*pass|No trajectory coverage/i.test(document.querySelector('[data-pass]').textContent));
  for (const layer of ['footprint','track','coverage']) {
    const toggle=page.locator('[data-ground-layer="'+layer+'"]');
    await toggle.click(); assert.equal(await toggle.getAttribute('aria-pressed'),'true');
  }
  await page.waitForFunction(()=>window.mapBatches>=3);
  await page.locator('.orbit-sources > summary').click();
  await page.waitForFunction(()=>document.querySelector('[data-selected-source]').textContent.includes('probe-request'));
  assert.match(await page.locator('[data-sources-content]').textContent(),/Hipparcos/);
  await page.locator('.orbit-sources > summary').click();
  await page.locator('.observer-calc summary').click();
  await page.locator('[data-diameter]').fill('3');
  assert.match(await page.locator('[data-mag]').textContent(),/Estimated V · .*\d/);
  await page.locator('[data-use-geometry]').click();
  assert.ok(Number(await page.locator('[data-range]').inputValue())>0);
  await page.locator('[data-inspector-color]').selectOption({label:'Ice'});
  assert.equal(await page.locator('[data-target-color-mode]').textContent(),'Custom color');
  await page.locator('[data-inspector-orbit]').check();
  assert.equal(await page.locator('[data-target-trail="probe-request"]').getAttribute('aria-pressed'),'true');
  assert.match(await page.locator('[data-sky-time]').textContent(),/UTC · .*Sun/);
  const flatLink=page.getByRole('navigation',{name:'Map pages'}).getByRole('link',{name:'2D Map'});
  await flatLink.click();
  await page.locator('#ground-map-page').waitFor({state:'visible'});
  assert.equal(await flatLink.getAttribute('aria-current'),'page');
  assert.equal(await page.locator('#orbitarium > main').count(),2);
  await page.waitForFunction(()=>document.querySelector('[data-map-status]').textContent.includes(' → '));
  assert.equal(await page.locator('#ground-map-title').textContent(),'probe-request');
  assert.equal(await page.locator('#ground-map-page').isVisible(),true);
  const flatCanvas=page.locator('#ground-map-page canvas'),bounds=await flatCanvas.boundingBox();
  assert.equal(bounds.width,1100);assert.equal(bounds.height,760);
  await page.locator('[data-map-zoom="in"]').click();
  await page.waitForFunction(()=>Number(document.querySelector('#ground-map-page canvas').dataset.zoom)>1.6);
  await page.locator('[data-map-zoom="fit"]').click();
  await page.waitForFunction(()=>document.querySelector('#ground-map-page canvas').dataset.zoom==='1.00');
  await page.locator('[data-flat-layer="sunlight"]').uncheck();
  await page.locator('[data-flat-layer="sunlight"]').check();
  await page.locator('[data-flat-layer="coverage"]').uncheck();
  await page.goBack();
  await page.waitForFunction(()=>document.querySelector('#ground-map-page').hidden);
  assert.equal(await page.locator('[data-inspector-color]').inputValue(),'#88b6d2');
  const fullscreen=page.locator('.orbit-nav [data-map-fullscreen]');
  await fullscreen.click();
  await page.waitForFunction(()=>document.fullscreenElement?.id==='orbitarium');
  await flatLink.click();
  await page.locator('#ground-map-page').waitFor({state:'visible'});
  assert.equal(await fullscreen.getAttribute('aria-label'),'Exit fullscreen');
  await page.getByRole('link',{name:'3D Globe'}).click();
  await page.locator('#ground-map-page').waitFor({state:'hidden'});
  assert.equal(await page.evaluate(()=>document.fullscreenElement?.id),'orbitarium');
  await fullscreen.click();
  await page.waitForFunction(()=>!document.fullscreenElement && document.querySelector('[data-map-fullscreen]').getAttribute('aria-pressed')==='false');
  assert.equal(await fullscreen.getAttribute('aria-label'),'Fullscreen');

  assert.deepEqual(await page.evaluate(()=>indexedDB.databases()),[],'static edition never creates an orbit database');
  assert.ok(requests.filter(u=>/^https?:/.test(u)).every(u=>new URL(u).origin==='http://127.0.0.1:'+server.address().port &&
    new URL(u).pathname.endsWith('/index.html')),'static origin never requests an API, archive or external data');
  await page.goto('http://127.0.0.1:'+server.address().port+'/broken/index.html');
  await page.waitForFunction(()=>document.querySelector('#status')?.textContent.includes('probe.json'));
  assert.equal(await page.locator('#status').isVisible(),true,'a corrupt embedded member produces a load error');
  assert.ok(await page.locator('#orbit-intro.failed .intro-retry').isVisible());
  await page.emulateMedia({reducedMotion:'reduce'});
  assert.equal(await page.locator('#orbit-intro .intro-stage').evaluate(el=>el.getAnimations({subtree:true}).length),0);
  await page.setViewportSize({width:390,height:844}); await page.goto(pathToFileURL(path.join(root,'build/offline-test/index.html')).href); await ready();
  assert.equal(await page.locator('#map').evaluate(el=>el.clientWidth),390); assert.equal(await page.evaluate(()=>window.mapLines),0);
  const shaderTest = await build({entryPoints:[path.join(root,'tests/support/depth-scene.js')],bundle:true,write:false,
    format:'iife',globalName:'sceneTest',alias:{three:path.join(root,'web/vendor/three/three.module.min.js')}});
  await page.addScriptTag({content:shaderTest.outputFiles[0].text});
  const chartReference=await page.evaluate(()=>window.sceneTest.probePassChartReference());
  for (const sample of Object.values(chartReference)) {
    assert.ok(Math.abs(sample.reference-sample.playhead)<1,'chart field uses the chosen map/window epoch');
    assert.ok(sample.sky.includes('Sky reference') && sample.sky.includes('Sun '+sample.sun));
    assert.ok(sample.light.includes('Sun altitude '+sample.sun) && sample.light.includes('Sunlit '+sample.lit));
    assert.match(sample.summary,/maximum 70\.0°/i,'geometric maximum remains on the full pass');
  }
  assert.ok(chartReference.start.stars<chartReference.peak.stars);
  assert.match(chartReference.peak.light,/No reflected sunlight/);
  assert.match(chartReference.tonight.light,/Estimated V/);
  assert.ok(chartReference.visible.reference<chartReference.peak.reference && chartReference.tonight.reference<chartReference.peak.reference);
  assert.equal(chartReference.tonight.reference,58000);
  const priorities=await page.evaluate(()=>window.sceneTest.probeLabelPriority());
  assert.deepEqual(priorities,['dark','famous','a-old','far','a'].map(id=>[[id],[id]]));
  assert.deepEqual(await page.evaluate(()=>window.sceneTest.probeSparseLabels()),[40,60,12,0]);
  assert.deepEqual(await page.evaluate(()=>window.sceneTest.probeLabelPriority(true)),[['near'],['famous'],['newer'],[],[],['near']]);
  assert.deepEqual(await page.evaluate(()=>window.sceneTest.probeReferenceLabels()),
    {visible:['CSS','ISS','Moon'],hiddenMoon:['CSS','ISS'],off:[],separate:true});
  const [west,seam,east,ra6h,north,south]=await page.evaluate(()=>window.sceneTest.probeCelestialSky());
  assert.ok([west,seam,east].every(rgb=>rgb.every(v=>v>100)), 'a star straddling RA 12h stays continuous: '+[west,seam,east]);
  assert.ok(ra6h[1]>80 && !ra6h[0] && !ra6h[2], 'right ascension increases westward on the atlas');
  assert.ok(north[0]>70 && !north[2] && south[2]>60 && !south[0], 'celestial pole sampling: '+[north,south]);
  const light=await page.evaluate(()=>window.sceneTest.probeCatalogStars());
  assert.deepEqual(light.translated,light.bright,'catalog directions have no translational parallax');
  assert.ok(light.bright.rgb[0]>light.bright.rgb[2] && light.faint.rgb[2]>light.faint.rgb[0]);
  assert.ok(light.bright.rgb[1]>light.faint.rgb[1] && light.larger.lit>light.bright.lit);
  assert.ok(light.dimmer.rgb[1]<light.bright.rgb[1] && light.off.lit===0 && light.background.lit>0);
  assert.deepEqual(await page.evaluate(()=>window.Orbitarium.setSkyAppearance({starSize:0.8})),
    {starSize:0.8,starBrightness:1,milkyWayBrightness:1});
  const disk=await page.evaluate(()=>window.sceneTest.probeSolarDisk());
  assert.ok(disk.diameter>=33 && disk.diameter<=35 && disk.center>disk.limb && disk.limb>0 && disk.eclipsed===0,
    'solar angular diameter, limb darkening and geometric occultation: '+JSON.stringify(disk));
  const [openSun,grazing,behindEarth,behindMoon,firstLight,beforeRise]=disk.optics;
  assert.ok(openSun.halo[0]>20 && grazing.halo[0]>0 && grazing.halo[0]<openSun.halo[0] &&
    grazing.core[0]>grazing.core[2]+20 && grazing.halo[0]>grazing.halo[2],
    'solar disk and off-disk glare respond to limb extinction: '+JSON.stringify(disk.optics));
  assert.ok([behindEarth,behindMoon].every(probe=>probe.direct.every(value=>value===0) && probe.halo[0]<=3),
    'eclipses remove optical glare and leave only the local sky');
  const {depth,rims,surfaceLight,compact,picked,zoomed,illumination,markerChecks,gainChecks,unresolvedPower,phases,sizing,profiles,farMarker,haloChecks,shadowHalo,markerHalo} = await page.evaluate(()=>window.sceneTest.probeDepth());
  for (let i=1;i<haloChecks.length;i++) {
    const prev=haloChecks[i-1],cur=haloChecks[i];
    assert.ok(cur.total>prev.total && cur.diameter>prev.diameter && Math.abs(cur.core-haloChecks[0].core)<=1,
      'halo control increases the illuminated area and total light while preserving the resolved core: '+JSON.stringify(haloChecks));
  }
  assert.ok(haloChecks[0].count===0 && haloChecks[1].count>0 && shadowHalo.total===0 && markerHalo.count===0,
    'zero radius, eclipsed body and marker mode do not emit halos');
  for (const p of profiles) {
    const expected=256/Math.tan(19*Math.PI/180)*.05/p.rangeKm;
    assert.ok(Math.abs(expected-p.diameter)<3 && p.core>20,'angular diameter of a resolved 50 m body: '+JSON.stringify(p));
  }
  assert.ok(Math.max(...profiles.map(p=>p.core))-Math.min(...profiles.map(p=>p.core))<=5,
    'resolved surface radiance stays constant as range changes: '+JSON.stringify(profiles));
  const litPixels=phases.flat();
  assert.ok(Math.min(...litPixels)>20 && Math.max(...litPixels)-Math.min(...litPixels)<=1,
    'fully sunlit sphere has the same brightness at front, side and back phases: '+JSON.stringify(phases));
  assert.ok(sizing.every((p,i)=>Math.abs(p.diameter-sizing[1].diameter*[.5,1,2][i])<3 &&
    Math.abs(p.core-sizing[1].core)<=1),'body scale changes diameter at constant surface brightness: '+JSON.stringify(sizing));
  assert.ok(unresolvedPower[1]>0 && Math.abs(unresolvedPower[0]/unresolvedPower[1]-4)<.45,
    'doubling unresolved range quarters collected flux: '+unresolvedPower);
  const surfaces=await page.evaluate(()=>window.sceneTest.probeNightSurface());
  const beacons=await page.evaluate(()=>window.sceneTest.probeSiteBeacons());
  for (const sample of [beacons.close,beacons.saved,beacons.far,beacons.east,beacons.north]) {
    assert.equal(sample.meshes.length,1,'each site has one sphere attached to the rotating Earth');
    const [mesh]=sample.meshes;
    assert.equal(mesh.geometry,'SphereGeometry');assert.equal(mesh.map,false);assert.equal(mesh.depthTest,true);
    assert.ok(mesh.centerRadius-mesh.radius<1 && mesh.centerRadius+mesh.radius>1,'the surface cuts through the sphere');
    assert.ok(mesh.radius>0 && mesh.radius<=.018001,'world-space diameter stays bounded at a distance');
    assert.deepEqual(sample.labels,['Test site']);
  }
  assert.ok(beacons.close.width>=7 && beacons.close.width<=12,'close-up active station is about five CSS pixels in radius');
  assert.ok(beacons.saved.width>=6 && beacons.saved.width<=beacons.close.width,'saved stations use compact spheres');
  assert.ok(beacons.far.width<beacons.close.width/2 && beacons.far.count>0,'the capped sphere shrinks with distance');
  assert.ok(Math.abs(beacons.close.x-beacons.center)<1 && Math.abs(beacons.close.y-beacons.center)<1);
  assert.ok(beacons.east.x>beacons.center+20 && Math.abs(beacons.east.y-beacons.center)<1);
  assert.ok(beacons.north.y<beacons.center-20 && Math.abs(beacons.north.x-beacons.center)<1,
    'Earth rotation carries the rendered site from east to north');
  for (const sample of [beacons.back,beacons.behindMoon]) {
    assert.equal(sample.count,0,'the intervening solid body hides the WebGL station');
    assert.deepEqual(sample.labels,[],'the occulted station name disappears');
  }
  assert.deepEqual(beacons.flat,beacons.zoomed,'the map dot remains anchored and readable at different zoom levels');
  const [r,g,b,alpha]=beacons.flat[12];
  assert.deepEqual([r,g,b,alpha],[255,153,51,255],'the center retains the assigned station color');
  const solid=beacons.flat.slice(10,15);
  assert.ok(solid.every(pixel=>pixel[0]===r && pixel[1]===g && pixel[2]===b && pixel[3]===255),
    'the 2D symbol is a filled colored dot');
  assert.ok(beacons.flat.slice(0,4).concat(beacons.flat.slice(-4)).every(pixel=>pixel[3]===0),'the map dot has no halo');
  const siteAir=beacons.illumination;
  assert.ok(siteAir.day.skirt>1 && siteAir.night.skirt>2*siteAir.day.skirt,
    'outside the unchanged station sphere, local air brightens more on the night side: '+JSON.stringify(siteAir));
  assert.equal(siteAir.day.exterior,0);assert.equal(siteAir.night.exterior,0);
  assert.equal(siteAir.back.any,0,'the solid Earth occludes all station air');
  assert.equal(siteAir.moon.any,0,'foreground lunar depth occludes all station air');
  assert.ok(surfaces.snow.displayed>surfaces.sea.displayed+4 && Math.abs(surfaces.snow.mask-surfaces.sea.mask)<2 &&
    surfaces.day.mask>20 && surfaces.city.mask>20,'night ice, sea, direct sunlight and city emission: '+JSON.stringify(surfaces));
  assert.ok(firstLight.halo[0]>beforeRise.halo[0]+3 && firstLight.halo[0]<grazing.halo[0],
    'off-disk glare starts at the first exposed crescent: '+JSON.stringify(disk.optics));
  const composite=await page.evaluate(()=>window.sceneTest.probeSatelliteComposite());
  const {dark:sky,oceanDay,glare}=composite;
  const linear=byte=>{
    const s=byte/255;
    return s<=.04045 ? s/12.92 : ((s+.055)/1.055)**2.4;
  };
  for (const sample of [oceanDay,glare]) {
    const point=linear(sample.point)-linear(sample.background[0]);
    assert.ok(Math.abs(point-linear(sky.point))<.006,
      'subpixel body radiance is independent of backing scenery: '+JSON.stringify(composite));
    assert.ok(Math.abs(sample.sphere-sky.sphere)<=1,'stable resolved surface: '+JSON.stringify(composite));
    assert.ok(Math.abs(linear(sample.wing)-linear(sample.background[1])-linear(sky.wing))<.006 &&
      Math.abs(linear(sample.combined)-linear(sample.point)-linear(sky.combined)+linear(sky.point))<.008,
      'satellite halo adds equal linear light across backgrounds: '+JSON.stringify(composite));
  }
  assert.ok(sky.tail[1]>3 && sky.tail.at(-1)<=1 &&
    sky.tail.every((v,i)=>v<=(i ? sky.tail[i-1] : sky.wing)),
    'extended halo wing fades to the sky beyond the former cutoff: '+JSON.stringify(sky.tail));
  assert.ok(sky.wing>15 && sky.combined>sky.point+20,'halo contributes to core and wings');
  assert.equal(gainChecks[0].count,0);
  assert.equal(gainChecks[0].total,haloChecks[0].total);
  assert.ok(gainChecks.every((sample,i)=>Math.abs(sample.core-haloChecks[0].core)<=1 &&
    (!i || sample.total>gainChecks[i-1].total)),'halo gain preserves body brightness: '+JSON.stringify(gainChecks));
  assert.ok(illumination[0]===0 && illumination[1]>0 && illumination[2]>illumination[1],
    'physical reflection disappears in umbra and recovers through penumbra: '+illumination);
  assert.ok(markerChecks[0]>0 && markerChecks.every(v=>v===markerChecks[0]),'markers remain stable across lighting and exposure: '+markerChecks);
  assert.ok(farMarker>5,'unresolved catalog object retains an observable marker: '+farMarker);
  assert.deepEqual(compact,[0,1,2]);
  assert.equal(picked,'1');
  assert.deepEqual(zoomed,[0,1]);
  assert.deepEqual(depth.map(p=>p.order),[['points','earth'],['earth','points']]);
  for (const {delta} of depth) assert.ok(delta[0]>20 && delta[1]===0,'depth in both draw orders: '+delta);
  const blue = ([r,g,b])=>b>g && g>r && b>4, green = ([r,g,b])=>g>r && g>b && g>2;
  assert.ok(blue(rims[0]) && green(rims[1]) && green(rims[2]) && blue(rims[3]),'day haze and airglow follow the Sun: '+JSON.stringify(rims));
  assert.ok(surfaceLight[0]>surfaceLight[1]+10,'surface illumination follows the Sun: '+surfaceLight);
  console.log('Shared depth in both draw orders; day/night illumination, sunlit haze and dark-limb airglow verified.');
  assert.deepEqual(errors,[]);
  console.log('Map passed: read-only static HTTP and offline file, settings persistence, orbit batches, Earth/sky layers, ground observations, playback and selection.');
} finally { await browser?.close(); server.close(); }
