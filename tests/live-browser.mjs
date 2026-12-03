import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {readFile} from 'node:fs/promises';
import {existsSync} from 'node:fs';
import path from 'node:path';
import {chromium} from 'playwright';

const remote = process.argv[2];
const server = createServer(async(req,res)=>{
  const pathname = new URL(req.url,'http://localhost').pathname;
  if (!/^\/(?:index\.html|catalog-meta\.json|elements\.bin|fallback\/[\w.-]+)?$/.test(pathname)) { res.writeHead(404).end(); return; }
  try {
    const bytes=await readFile('dist'+(pathname==='/' ? '/index.html' : pathname));
    res.setHeader('Content-Type',pathname.endsWith('/') || pathname.endsWith('.html') ? 'text/html':'application/octet-stream');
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
  await page.waitForFunction(()=>document.querySelector('#status')?.hidden,{},{timeout:120000});
  assert.equal(await page.locator('#offline').textContent(),'');
  assert.equal(await page.locator('[data-page="import"]').isVisible(),false);
  assert.deepEqual(await page.evaluate(()=>indexedDB.databases()),[]);
  for (const host of ['app.keeptrack.space','celestrak.org','exoplanet5.github.io']) assert.ok(sources.has(host),host);
  const label=page.locator('[data-provenance]');
  console.log(await label.innerText(),await label.getAttribute('title'));
  assert.deepEqual(errors,[]);
} finally { await browser.close(); if (!remote) server.close(); }
