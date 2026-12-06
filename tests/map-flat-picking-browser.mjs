import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { chromium } from 'playwright';

const root=fileURLToPath(new URL('../',import.meta.url));
const {outputFiles}=await build({stdin:{resolveDir:root,contents:
  "export {bindFlatMap} from './web/map/flat-map.js'; export {MapMarkers} from './web/map/markers.js'; " +
  "export {drawSiteGlow} from './web/map/site-beacon.js';"},
  alias:{three:path.join(root,'web/vendor/three/three.module.min.js')},bundle:true,format:'iife',globalName:'mapTest',write:false});
const installed=process.env.LOCALAPPDATA && path.join(process.env.LOCALAPPDATA,'ms-playwright/chromium-1255/chrome-win64/chrome.exe');
const browser=await chromium.launch({executablePath:process.env.CHROME_PATH || (installed && existsSync(installed)?installed:undefined)});
try {
  const page=await browser.newPage({viewport:{width:900,height:430},deviceScaleFactor:2});
  const errors=[];
  page.on('pageerror',error=>errors.push(error.message));
  await page.goto('about:blank#ground-map');
  await page.setContent(`<style>*{margin:0}canvas{display:block;width:900px;height:300px}</style>
    <main hidden><canvas id="map"></canvas></main><section id="ground-map-page" hidden><canvas tabindex="0"></canvas>
    <h2></h2><span data-map-epoch></span><span data-map-site></span><span data-map-status></span></section>
    <button data-map-zoom="fit">Fit</button>`);
  await page.addScriptTag({content:outputFiles[0].text});
  const glows=await page.evaluate(()=>{
    const canvas=document.createElement('canvas');canvas.width=canvas.height=96;
    const ctx=canvas.getContext('2d',{willReadFrequently:true}),site={lat:0,lon:30,color:'#ff4422'};
    function profile(sun) {
      ctx.fillStyle='#000';ctx.fillRect(0,0,96,96);
      mapTest.drawSiteGlow(ctx,48,48,20,site,sun);
      return [6,10,15,21].map(r=>[...ctx.getImageData(48+r,48,1,1).data].slice(0,3));
    }
    return {noSun:profile(false),day:profile({lat:0,lon:30}),night:profile({lat:0,lon:-150})};
  });
  assert.deepEqual(glows.noSun,glows.day);
  assert.ok(glows.night[0][0]>glows.day[0][0]);
  for (const profile of [glows.day,glows.night]) {
    assert.ok(profile[0][0]>profile[1][0] && profile[1][0]>profile[2][0] && profile[2][0]>0);
    assert.ok(profile[0][0]>profile[0][1] && profile[0][1]>profile[0][2]);
    assert.deepEqual(profile[3],[0,0,0]);
  }
  await page.evaluate(()=>{
    const probe={id:'probe',name:'Probe',color:'#ffffff'};
    const canvas=document.querySelector('section canvas'),markers=new mapTest.MapMarkers({targets:[probe]},canvas,
      {mode:'marker',markerSizePx:5,bodyScale:1,haloBrightness:0,maxLabels:0,minLabelSignal:0,labelSort:'notability'});
    markers.valid[0]=1;markers.positions.set([0,0,2]); // longitude −90°, latitude 0°
    window.sites=[{id:'station',name:'Test station',lat:30,lon:30,heightM:1200},
      {id:'edge',name:'Date line station',lat:45,lon:179}];
    window.calls=[];
    window.view={markers,markerTime:0,lastTime:0,catalog:{byId:new Map(),world:{}},mapLayers:{settings:{}},
      camera:{projectionMatrix:{elements:new Array(16).fill(1)}},
      bodies:{earth:{material:{},position:{x:0,y:0,z:0},quaternion:{x:0,y:0,z:0,w:1}},light:{position:{x:20,y:0,z:0}}},
      select(id){this.selected=id;calls.push(['target',id]);},focus(id){calls.push(['focus',id]);},
      onPickSite(site){this.site=site;calls.push(['site',site.id]);},
      onEarthSite(site){this.pickingSite=false;this.site=site;calls.push(['earth',site.lat,site.lon]);}};
    mapTest.bindFlatMap(document.body,()=>view,()=>sites,()=>{});
    document.querySelector('[data-map-zoom]').click();
  });
  await page.waitForFunction(()=>document.querySelector('section canvas').dataset.zoom==='1.00');
  async function calls() {return page.evaluate(()=>window.calls.splice(0));}
  async function setPickMode(armed) {
    await page.evaluate(async value=>{
      view.pickingSite=value;view.onFlatFrame();await new Promise(requestAnimationFrame);
    },armed);
  }
  const cursor=()=>page.locator('section canvas').evaluate(canvas=>canvas.style.cursor);
  const sat=[300,150],site=[500,100],label=[528,93];
  await page.mouse.click(...sat);await page.mouse.click(...site);
  assert.deepEqual(await calls(),[['target','probe'],['site','station']]);
  assert.deepEqual(await page.evaluate(()=>[view.selected,view.site.heightM]),['probe',1200]);
  await page.mouse.dblclick(...label);await page.mouse.click(...sat);
  assert.deepEqual(await calls(),[['site','station'],['site','station'],['target','probe']]);
  assert.equal(await page.evaluate(()=>view.site.id),'station');
  await page.mouse.dblclick(...sat);
  assert.deepEqual(await calls(),[['target','probe'],['target','probe'],['focus','probe']]);
  await page.mouse.click(450,150);await page.mouse.move(...site);
  assert.deepEqual(await calls(),[],'ordinary empty ground clicks and hover preserve the site');
  assert.deepEqual(await page.evaluate(()=>[view.selected,view.site.id]),['probe','station']);
  assert.equal(await page.locator('section canvas').getAttribute('title'),'Test station');
  await page.mouse.click(500,112);
  assert.deepEqual(await calls(),[],'the illuminated area around a station does not enlarge its pick target');
  // At fit zoom the seams are x=150 and x=750. Both painted copies of the date-line
  // label select the saved record, while the few pixels immediately across the seam do not.
  await page.mouse.click(120,68);await page.mouse.click(720,68);await page.mouse.click(751,75);
  const seam=await calls();
  assert.deepEqual(seam,[['site','edge'],['site','edge']]);
  await page.mouse.move(...sat);
  await setPickMode(true);assert.equal(await cursor(),'crosshair');
  await setPickMode(false);assert.equal(await cursor(),'pointer','cancel restores hover without pointer movement');
  await setPickMode(true);await page.mouse.click(...sat);
  assert.deepEqual(await calls(),[['earth',0,-90]],'explicit ground pick takes priority over the satellite');
  assert.equal(await cursor(),'pointer');
  await setPickMode(true);await page.mouse.click(600,200);await page.mouse.click(450,150);
  assert.deepEqual(await calls(),[['earth',-30,90]],'one explicit action selects exactly one terrain point');
  assert.equal(await cursor(),'');
  await page.mouse.click(...sat);await page.mouse.click(...label);
  assert.deepEqual(await calls(),[['target','probe'],['site','station']],
    'fixed screen coordinates still reach the same satellite and site after pickup');
  await page.evaluate(async()=>{
    sites.push({id:'overlap',name:'Coincident station',lat:0,lon:-90});
    view.onFlatFrame();await new Promise(requestAnimationFrame);
  });
  await page.mouse.click(...sat);
  assert.deepEqual(await calls(),[['site','overlap']],'site painted over a satellite gets first pick');
  await page.evaluate(async()=>{sites.pop();view.onFlatFrame();await new Promise(requestAnimationFrame);});
  await page.mouse.click(...sat);
  assert.deepEqual(await calls(),[['target','probe']],'an absent site leaves nothing pickable');
  await page.mouse.move(...site);await page.mouse.down();await page.mouse.move(550,120);await page.mouse.up();
  await page.mouse.down();await page.mouse.wheel(0,-120);await page.waitForTimeout(100);await page.mouse.up();
  assert.deepEqual(await calls(),[],'pan and wheel gestures do not select a station');
  assert.deepEqual(errors,[]);
  console.log('Flat map passed site and satellite picking in both orders, double-click tracking, wrapped labels, terrain, hover, pan and zoom.');
} finally {
  await browser.close();
}
