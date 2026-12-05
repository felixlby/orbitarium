import assert from 'node:assert/strict';
import {unzipSync} from 'fflate';
import {createServer} from 'node:http';
import {readFile} from 'node:fs/promises';
import {existsSync} from 'node:fs';
import path from 'node:path';
import {chromium} from 'playwright';

const remote = process.argv[2];
const server = createServer(async(req,res)=>{
  const pathname = new URL(req.url,'http://localhost').pathname;
  if (!/^\/(?:index\.html|catalog-meta\.json|elements\.bin|(?:assets|fallback)\/[\w.-]+)?$/.test(pathname)) { res.writeHead(404).end(); return; }
  try {
    const bytes=await readFile((process.env.STATIC_ROOT || 'dist')+(pathname==='/' ? '/index.html' : pathname));
    const mime={'.js':'text/javascript','.mjs':'text/javascript','.json':'application/json','.html':'text/html','.jpg':'image/jpeg'};
    res.setHeader('Content-Type',pathname==='/'?'text/html':mime[path.extname(pathname)] || 'application/octet-stream');
    res.end(bytes);
  } catch { res.writeHead(404).end(); }
});
if (!remote) await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
const chrome=process.env.LOCALAPPDATA && path.join(process.env.LOCALAPPDATA,'ms-playwright','chromium-1255','chrome-win64','chrome.exe');
const browser=await chromium.launch({executablePath:process.env.CHROME_PATH || (chrome && existsSync(chrome)?chrome:undefined)});
try {
  const page=await browser.newPage(), errors=[], sources=new Set();
  page.on('pageerror',e=>errors.push(e.message));
  const imageRequests=[];
  page.on('request',r=>{
    const url=new URL(r.url());
    sources.add(url.hostname);
    if (/^https?:$/.test(url.protocol) && /\.jpg$|\/hipparcos-[^/]+\.json$/.test(url.pathname)) imageRequests.push(url.pathname);
  });
  // Start with all catalog and image transfers stalled. A real globe frame must still reach WebGL.
  let release;
  const archive=await readFile(new URL('../dist/orbitarium.zip',import.meta.url));
  const tle=JSON.parse(new TextDecoder().decode(unzipSync(archive,{filter:file=>file.name==='tle.json'})['tle.json']));
  const batch=Object.entries(tle).filter(([id])=>Number(id)<20000).slice(0,64);
  assert.equal(batch.length,64);
  const text=batch.map(([id,lines])=>['NORAD '+id,...lines].join('\n')).join('\n');
  let releaseKeep;
  const keepGate=new Promise(resolve=>{releaseKeep=resolve;});
  const gate=new Promise(resolve=>{release=resolve;});
  await page.route(/(?:\.jpg|\.json|\.bin|\.zip)(?:\?|$)|\/cislunar-eye\/|celestrak\.org/,async route=>{
    if (new URL(route.request().url()).hostname==='app.keeptrack.space') {
      await keepGate;
      await route.fulfill({contentType:'text/plain',headers:{'Access-Control-Allow-Origin':'*'},body:text}).catch(()=>{});
      return;
    }
    await gate;
    await route.continue().catch(()=>{});
  });
  await page.addInitScript(()=>{
    const gl=WebGL2RenderingContext.prototype;
    window.mapTextureSizes=new Set();
    window.decodedMapSizes=new Set();
    const decode=HTMLImageElement.prototype.decode;
    HTMLImageElement.prototype.decode=async function() {
      await decode.call(this);
      if (this.naturalWidth===4096 && this.src.startsWith('data:')) decodedMapSizes.add(this.src.length);
    };
    for (const name of ['texImage2D','texSubImage2D']) {
      const upload=gl[name];
      gl[name]=function(...args) {
        const image=args.at(-1);
        if (image?.naturalWidth===4096 && image.src.startsWith('data:')) mapTextureSizes.add(image.src.length);
        return upload.apply(this,args);
      };
    }
    const arrays=gl.drawArrays;
    gl.drawArrays=function(mode,first,count) {
      if (mode===this.POINTS) window.drawnStars=Math.max(window.drawnStars || 0,count);
      return arrays.call(this,mode,first,count);
    };
    const draw=gl.drawElements;
    WebGL2RenderingContext.prototype.drawElements=function(mode,count,...rest) {
      const result=draw.call(this,mode,count,...rest);
      if (this.canvas.id==='map' && mode===this.TRIANGLES && count===128*63*6) window.firstGlobeFrame ??= performance.now();
      return result;
    };
  });
  await page.goto(remote || 'http://127.0.0.1:'+server.address().port+'/',{waitUntil:'commit',timeout:90000});
  let previewSelection;
  try {
    await page.waitForFunction(()=>window.firstGlobeFrame && document.querySelector('#status')?.hidden,null,{timeout:45000});
    if (await page.evaluate(()=>JSON.parse(document.getElementById('starter-elements').textContent).records.some(r=>r.NORAD_CAT_ID===25544))) {
      const targets=page.locator('[data-page="targets"]');
      if (await targets.getAttribute('aria-expanded')!=='true') await targets.click();
      await page.getByRole('searchbox').fill('25544');
      await page.locator('.orbit-target-button').filter({hasText:'NORAD 25544'}).first().click();
      previewSelection=await page.locator('#map').getAttribute('aria-label');
      assert.match(previewSelection,/ISS|ZARYA/i);
    }
    console.log('First interactive Earth frame (cold load, catalog requests stalled):',await page.evaluate(()=>Math.round(firstGlobeFrame)),'ms');
    const initialCount=Number(await page.locator('[data-provenance]').getAttribute('data-loaded'));
    releaseKeep();
    await page.waitForFunction(expected=>{
      const status=document.querySelector('[data-provenance]');
      return Number(status.dataset.loaded)===expected && status.dataset.loading==='true';
    },initialCount+batch.length,{timeout:60000});
    await page.getByRole('searchbox').fill(batch[0][0]);
    assert.ok(await page.locator('[data-target-id="leo-'+batch[0][0]+'"]').first().isVisible());
    assert.equal(await page.locator('[data-catalog-progress] progress').isVisible(),true);
    if (previewSelection) assert.equal(await page.locator('#map').getAttribute('aria-label'),previewSelection);
    console.log('KeepTrack batch loaded while remaining feeds are stalled:',await page.locator('[data-loaded-count]').innerText());
    await page.waitForFunction(()=>{
      const payload=id=>document.getElementById(id)?.dataset.mapPayload;
      return ['earth_4096','earth-night-4096','milkyway-2020-4k'].every(name=>
        mapTextureSizes.has(payload('map-image-'+name)?.length)) &&
        decodedMapSizes.has(payload('map-image-moon_4096')?.length) && window.drawnStars===JSON.parse(payload('map-stars')).n;
    },null,{timeout:60000});
    assert.deepEqual(imageRequests.filter(url=>!/earth-(?:day|night)-8192-[a-f0-9]{16}\.jpg$/.test(url)),[]);
    console.log('Embedded 4K maps and full star catalog rendered with external image requests stalled.');
  } finally { releaseKeep(); release(); }
  // Intentional stalls above consume providers' timeout budgets on slow software-rendered CI.
  // Verify the real deployment's mirror integrity on an ordinary, uninterrupted page opening.
  await page.unrouteAll({behavior:'wait'});
  await page.reload({waitUntil:'domcontentloaded',timeout:90000});
  if (previewSelection) {
    await page.getByRole('searchbox').fill('25544');
    await page.locator('.orbit-target-button').filter({hasText:'NORAD 25544'}).first().click();
  }
  await page.waitForFunction(()=>document.querySelector('[data-provenance]')?.dataset.loading==='false',null,{timeout:remote ? 720000 : 120000});
  if (previewSelection) assert.equal(await page.locator('#map').getAttribute('aria-label'),previewSelection);
  assert.equal(await page.locator('#offline').textContent(),'');
  assert.equal(await page.locator('[data-page="import"]').isVisible(),false);
  assert.deepEqual(await page.evaluate(()=>indexedDB.databases()),[]);
  for (const host of ['app.keeptrack.space','celestrak.org','exoplanet5.github.io']) assert.ok(sources.has(host),host);
  const label=page.locator('[data-provenance]');
  assert.ok(Number(await label.getAttribute('data-loaded'))>1000);
  const provenance=await label.innerText();
  console.log(provenance,await label.getAttribute('title'));
  assert.match(provenance,/Cislunar Eye/);
  if (remote) assert.match(provenance.split('Unavailable:')[0],/Public OMM mirror/);
  assert.equal(await page.locator('[name="timelineDays"]').inputValue(),'7');
  assert.equal(await page.locator('[name="trailStyle"]').inputValue(),'forecast');
  const targets=page.locator('[data-page="targets"]');
  if (await targets.getAttribute('aria-expanded')!=='true') await targets.click();
  await page.getByRole('searchbox').fill('25544');
  await page.locator('.orbit-target-button').filter({hasText:'NORAD 25544'}).first().click();
  const selected=await page.locator('#map').getAttribute('aria-label');
  await page.getByRole('button',{name:'Collapse Introduction'}).click();
  assert.equal(await page.locator('#orbit-inspector-details').isVisible(),false);
  assert.equal(await page.locator('#map').getAttribute('aria-label'),selected);
  await page.getByRole('button',{name:'Expand Introduction'}).click();
  assert.equal(await page.locator('#orbit-inspector-details').isVisible(),true);
  const issOrbit=await page.locator('[data-target-solution]').textContent();
  assert.match(issOrbit,/ISS shared orbit · NORAD/);
  await page.getByRole('searchbox').fill('25575');
  await page.locator('.orbit-target-button').filter({hasText:'NORAD 25575'}).first().click();
  assert.match(await page.locator('#map').getAttribute('aria-label'),/UNITY/i);
  assert.equal(await page.locator('[data-target-solution]').textContent(),issOrbit);
  console.log('Zarya and Unity:',issOrbit);
  await page.locator('[data-page="observe"]').click();
  await page.locator('[data-lat]').fill('31.23');
  await page.locator('[data-lon]').fill('121.47');
  await page.locator('[data-site-name]').fill('Shanghai');
  await page.locator('[data-save-site]').click();
  await page.locator('[data-page="tonight"]').click();
  await page.locator('[data-night-sun]').fill('90');
  await page.locator('[data-night-light]').selectOption('any');
  await page.locator('[data-night-search]').click();
  await page.locator('[data-night-result]').first().click({timeout:60000});
  await page.waitForFunction(()=>document.querySelector('[data-pass]').textContent.includes('Observing window (gold)'));
  const sky=page.locator('[data-pass-sky]');
  const bare=await sky.evaluate(c=>c.toDataURL());
  await page.locator('[data-pass-equatorial]').check();
  const equatorial=await sky.evaluate(c=>c.toDataURL());
  assert.notEqual(equatorial,bare);
  await page.locator('[data-pass-horizon]').check();
  assert.notEqual(await sky.evaluate(c=>c.toDataURL()),equatorial);
  const [png]=await Promise.all([page.waitForEvent('download'),page.locator('[data-download-pass]').click()]);
  assert.match(png.suggestedFilename(),/UTC\.png$/);
  const raster=await readFile(await png.path());
  assert.deepEqual([raster.readUInt32BE(16),raster.readUInt32BE(20)],[2400,2400]);
  const dock=await page.locator('.orbit-inspector').boundingBox();
  const viewport=page.viewportSize();
  assert.ok(dock.height>viewport.height*.85 && dock.y>0 && dock.y+dock.height<viewport.height);
  assert.ok(dock.x+dock.width<viewport.width);
  assert.match(await page.locator('.orbit-year-axis').evaluate(canvas=>getComputedStyle(canvas).maskImage),/gradient/);
  assert.equal(await page.locator('.orbit-inspector [data-provenance]').count(),1);
  console.log('Hosted observing window and full pass PNG:',png.suggestedFilename());
  assert.deepEqual(errors,[]);
} finally { await browser.close(); if (!remote) server.close(); }
