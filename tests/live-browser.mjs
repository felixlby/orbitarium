import assert from 'node:assert/strict';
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
  page.on('request',r=>sources.add(new URL(r.url()).hostname));
  // Start with all catalog and image transfers stalled. A real globe frame must still reach WebGL.
  let release;
  let releaseMirror;
  const mirrorGate=new Promise(resolve=>{releaseMirror=resolve;});
  const gate=new Promise(resolve=>{release=resolve;});
  await page.route(/(?:\.jpg|\.json|\.bin|\.zip)(?:\?|$)|\/cislunar-eye\/|celestrak\.org/,async route=>{
    const pathname=new URL(route.request().url()).pathname;
    await (/(catalog-meta\.json|elements\.bin)$/.test(pathname) ? mirrorGate : gate);
    await route.continue().catch(()=>{});
  });
  await page.addInitScript(()=>{
    const draw=WebGL2RenderingContext.prototype.drawElements;
    WebGL2RenderingContext.prototype.drawElements=function(mode,count,...rest) {
      const result=draw.call(this,mode,count,...rest);
      if (this.canvas.id==='map' && mode===this.TRIANGLES && count===128*63*6) window.firstGlobeFrame ??= performance.now();
      return result;
    };
  });
  await page.goto(remote || 'http://127.0.0.1:'+server.address().port+'/',{waitUntil:'domcontentloaded',timeout:90000});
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
    releaseMirror();
    await page.waitForFunction(()=>{
      const status=document.querySelector('[data-provenance]');
      return Number(status.dataset.loaded)>1000 && status.dataset.loading==='true';
    },null,{timeout:90000});
    assert.equal(await page.locator('[data-catalog-progress] progress').isVisible(),true);
    if (previewSelection) assert.equal(await page.locator('#map').getAttribute('aria-label'),previewSelection);
    console.log('One mirror loaded while remaining feeds are stalled:',await page.locator('[data-loaded-count]').innerText());
  } finally { releaseMirror(); release(); }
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
  await page.getByRole('button',{name:'Collapse Inspector'}).click();
  assert.equal(await page.locator('#orbit-inspector-details').isVisible(),false);
  assert.equal(await page.locator('#map').getAttribute('aria-label'),selected);
  await page.getByRole('button',{name:'Expand Inspector'}).click();
  assert.equal(await page.locator('#orbit-inspector-details').isVisible(),true);
  assert.deepEqual(errors,[]);
} finally { await browser.close(); if (!remote) server.close(); }
