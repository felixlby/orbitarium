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
    const mime={'.mjs':'text/javascript','.json':'application/json','.html':'text/html','.jpg':'image/jpeg'};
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
  await page.goto(remote || 'http://127.0.0.1:'+server.address().port+'/',{waitUntil:'domcontentloaded',timeout:90000});
  await page.waitForFunction(()=>document.querySelector('#status')?.hidden,{},{timeout:remote ? 720000 : 120000});
  assert.equal(await page.locator('#offline').textContent(),'');
  assert.equal(await page.locator('[data-page="import"]').isVisible(),false);
  assert.deepEqual(await page.evaluate(()=>indexedDB.databases()),[]);
  for (const host of ['app.keeptrack.space','celestrak.org','exoplanet5.github.io']) assert.ok(sources.has(host),host);
  const label=page.locator('[data-provenance]');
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
