import { footprintRing, groundMapPoint, mapSegment, subpoint } from './ground-projection.js';
import { groundSample, groundWindow } from './ground-layers.js';
import { projectGroundTrack, strokeGroundTrack } from './flat-ground-track.js';
import { geodeticSite } from './ground-observer.js';
import { trailSpan } from './orbit-settings.js';
import { flatNavigation } from './flat-navigation.js';
import { groundSunlight } from './flat-sunlight.js';
import { drawSiteBeacon, drawSiteGlow } from './site-beacon.js';
import { FlatSatellites } from './flat-satellites.js';
import { stationMarkerDuplicates } from '../orbits/station-modules.js';
import {Matrix4,Quaternion} from 'three';
import {RE_KM} from '../states.js';
import geography from '../assets/earth-geography.json' with {type:'json'};

const stamp=t=>new Date(t).toISOString().replace('T',' ').slice(0,19);
const width=1440,height=720;
const radiansToPixels=width/(2*Math.PI);
const places=[...geography.countries,...geography.places];
function setText(node,text) {
  if (node.textContent!==text) node.textContent=text;
}
function project(points,index) {
  const x=points[index],y=points[index+1],z=points[index+2];
  return [width/2+radiansToPixels*Math.atan2(-z,x),height/2-radiansToPixels*Math.atan2(y,Math.hypot(x,z))];
}

function coverageImage(mask) {
  const tile=document.createElement('canvas');tile.width=mask.width;tile.height=mask.height;
  const ctx=tile.getContext('2d'),image=ctx.createImageData(tile.width,tile.height);
  const pixels=mask.pixels();
  for (let i=3;i<pixels.length;i+=4) if (pixels[i]) {
    image.data[i-3]=67;image.data[i-2]=222;image.data[i-1]=165;image.data[i]=93;
  }
  ctx.putImageData(image,0,0);
  return tile;
}

export function bindFlatMap(root,getView,getSites,onEnter) {
  const page=root.querySelector('#ground-map-page'), canvas=page.querySelector('canvas');
  const ctx=canvas.getContext('2d'), title=page.querySelector('h2'), epoch=page.querySelector('[data-map-epoch]');
  const status=page.querySelector('[data-map-status]'),siteLabel=page.querySelector('[data-map-site]');
  const modes=[...root.querySelectorAll('[data-map-mode]')],layers={track:true,coverage:true,footprint:true,sunlight:true};
  const surface=new Float64Array(3), ring=new Float64Array(360*3);
  const solar=groundSunlight();
  const dots=[],siteHits=[],satellites=new FlatSatellites(),inverse=new Quaternion(),rotation=new Matrix4();
  let dotRows=[],dotMarkers,dotEpoch,dotSelection,appearanceDirty=true,drawRequest=0;
  let follow=null,borders,hovered=null,hoverPoint,pickMode,backgroundRevision=0,backgroundState;
  function scheduleDraw() {
    if (!drawRequest && !page.hidden) drawRequest=requestAnimationFrame(draw);
  }
  function nearest(lat,lon,radius) {
    const x=(lon+180)*width/360,y=(90-lat)*height/180;
    const label=satellites.pickLabel(x,y);
    if (label && !label.hidden) return label;
    let closest=null,limit=radius*radius;
    for (const dot of dots) {
      if (dot.target.hidden) continue;
      const dx=Math.abs(x-dot.x),distance=Math.min(dx,width-dx)**2+(y-dot.y)**2;
      if (distance<=limit) {limit=distance;closest=dot;}
    }
    return closest?.target;
  }
  function siteAt(x,y) {
    for (let i=siteHits.length-1;i>=0;i--) {
      const hit=siteHits[i];
      if (x<hit.clipLeft || x>=hit.clipRight) continue;
      if ((x-hit.x)**2+(y-hit.y)**2<=hit.radius**2) return hit.site;
      if (hit.label && x>=hit.label.left && x<=hit.label.right && Math.abs(y-hit.label.y)<=7) return hit.site;
    }
    return null;
  }
  function updateHover() {
    pickMode=Boolean(getView()?.pickingSite);
    let station,hit=null;
    if (hoverPoint && !pickMode) {
      const {lat,lon,radius,x,y}=hoverPoint;
      station=siteAt(x,y);
      if (!station) hit=nearest(lat,lon,radius);
    }
    const name=station?.name || hit?.name || '',cursor=pickMode?'crosshair':(station || hit?'pointer':'');
    if (canvas.title!==name) canvas.title=name;
    if (canvas.style.cursor!==cursor) canvas.style.cursor=cursor;
    if (hit!==hovered) {hovered=hit;scheduleDraw();}
  }
  const navigation=flatNavigation(canvas,width,height,scheduleDraw,(lat,lon,radius,x,y)=>{
    const view=getView();if (!view) return;
    if (view.pickingSite) {
      view.onEarthSite?.(geodeticSite(lat,lon));
      hoverPoint={lat,lon,radius,x,y};updateHover();
      return;
    }
    const site=siteAt(x,y);
    if (site) {view.onPickSite?.(site);return;}
    const hit=nearest(lat,lon,radius);
    if (hit) {view.select(hit.id);return hit.id;}
  },()=>{follow=null;hoverPoint=null;},(lat,lon,radius,x,y)=>{
    hoverPoint=lat==null ? null : {lat,lon,radius,x,y};
    updateHover();
  },id=>getView()?.focus(id));
  function projectTargets(view) {
    const markers=view.markers,earth=view.bodies.earth;
    if (!appearanceDirty && markers===dotMarkers && view.markerTime===dotEpoch && view.selected===dotSelection) return;
    if (dotMarkers!==markers) {
      dotRows=markers.rows.map((target,index)=>({x:0,y:0,target,index}));
      hovered=null;
    }
    dotMarkers=markers;dotEpoch=view.markerTime;dotSelection=view.selected;appearanceDirty=false;
    dots.length=0;
    if (dotEpoch==null) return;
    stationMarkerDuplicates(view.catalog.stationGroups || [],dotEpoch,view.selected,markers.valid,markers.stationDuplicates);
    const m=rotation.makeRotationFromQuaternion(inverse.copy(earth.quaternion).invert()).elements;
    const coords=markers.positions;
    for (let i=0;i<markers.rows.length;i++) {
      const dot=dotRows[i];
      if (!markers.valid[i] || dot.target.hidden || markers.stationDuplicates.has(i)) continue;
      const j=3*i,x=coords[j]-earth.position.x,y=coords[j+1]-earth.position.y,z=coords[j+2]-earth.position.z;
      if (!groundMapPoint((m[0]*x+m[4]*y+m[8]*z)*RE_KM,(m[1]*x+m[5]*y+m[9]*z)*RE_KM,
        (m[2]*x+m[6]*y+m[10]*z)*RE_KM,width,height,dot)) continue;
      dots.push(dot);
      if (dot.target.id===follow) navigation.center([dot.x,dot.y]);
    }
  }
  let catalog,target,sample,settings,anchor,windowResult,animation,job;
  let pinnedFrame,pinnedSnapshot,pinnedPaths=new Map();
  function updatePinned(view,time) {
    const ids=view.markers.trailIds;
    if (pinnedSnapshot?.ids===ids && pinnedSnapshot.catalog===catalog && pinnedSnapshot.settings===settings &&
        Math.abs(pinnedSnapshot.time-time)<(pinnedFrame?300000:30000)) return;
    cancelAnimationFrame(pinnedFrame);pinnedFrame=0;pinnedPaths.clear();
    pinnedSnapshot={ids,catalog,settings,time};
    let index=0,task,row;
    function advance() {
      const deadline=performance.now()+3;
      let added=false;
      while (performance.now()<deadline) {
        if (!task) {
          if (index===ids.length) break;
          row=catalog.byId.get(ids[index++]);
          if (!row || row.hidden) continue;
          task=groundWindow(catalog,row,time,settings,{track:true,coverage:false});
        }
        const part=task.next();
        if (part.done) {pinnedPaths.set(row,projectGroundTrack(part.value.runs,project,width));task=null;added=true;}
      }
      if (added) scheduleDraw();
      pinnedFrame=task || index<ids.length ? requestAnimationFrame(advance) : 0;
    }
    if (ids.length) pinnedFrame=requestAnimationFrame(advance);
  }
  function discard() {
    cancelAnimationFrame(animation);
    job=null;anchor=null;windowResult=null;
  }
  function draw() {
    drawRequest=0;
    const view=getView();
    if (page.hidden || !view?.catalog) return;
    projectTargets(view);
    const time=view.lastTime ?? view.timeAt(), sites=getSites();
    const light=layers.sunlight && solar(view.catalog.world,time);
    const point=sample?.(time)?.point;
    const valid=point && subpoint(point.x,point.y,point.z,surface);
    const earth=view.bodies?.earth.material.map?.image, map=view.mapLayers.settings;
    if (!backgroundState || backgroundState.earth!==earth || backgroundState.light!==light ||
        backgroundState.borders!==map.borders || backgroundState.names!==map.placeNames) {
      backgroundState={earth,light,borders:map.borders,names:map.placeNames};
      backgroundRevision++;
    }
    satellites.beginFrame();
    siteHits.length=0;
    navigation.paint(ctx,(_,scale,bounds)=>paintOverlays(view,valid,point,1/scale,bounds),
      (back,scale)=>paintBackground(back,view,earth,light,1/scale),backgroundRevision,
      drawTiles=>{
        satellites.endFrame(ctx,view,hovered?.id);
        if (sites.length) drawTiles((_,scale,bounds)=>paintSites(sites,1/scale,bounds,light));
      });
    if (pickMode!==Boolean(view.pickingSite)) updateHover();
    siteLabel.hidden=!sites.length;
    setText(siteLabel,sites.length+' observing '+(sites.length===1?'site':'sites'));
    setText(epoch,stamp(time)+' UTC');
    setText(title,target?.name || target?.id || 'Ground track');
    setText(status,!target?'Select a satellite in Targets.':target.hidden?'Satellite hidden in Targets.':
      [(valid?'':'No position at this time.'),windowResult?
        (windowResult.samples?'Geometric visibility · ':'No trajectory in window · ')+stamp(windowResult.start)+' → '+stamp(windowResult.end)+' UTC':
        job?'Computing orbit window…':''].filter(Boolean).join(' '));
  }
  function paintBackground(ctx,view,earth,light,px) {
    ctx.fillStyle='#102234';ctx.fillRect(0,0,width,height);
    if (earth) {ctx.globalAlpha=.85;ctx.drawImage(earth,0,0,width,height);ctx.globalAlpha=1;}
    if (light) {
      ctx.drawImage(light.tile,0,0,width,height);
      ctx.beginPath();
      for (let i=0;i<light.ring.length;i+=3) mapSegment(ctx,project(light.ring,i),project(light.ring,(i+3)%light.ring.length),width);
      ctx.setLineDash([5*px,4*px]);ctx.strokeStyle='#f4cd99';ctx.lineWidth=px;ctx.stroke();ctx.setLineDash([]);
    }
    ctx.lineWidth=.65*px;ctx.strokeStyle='rgba(202,224,232,.25)';ctx.beginPath();
    for (let x=0;x<width;x+=width/12) {ctx.moveTo(x,0);ctx.lineTo(x,height);}
    for (let y=0;y<height;y+=height/6) {ctx.moveTo(0,y);ctx.lineTo(width,y);}
    ctx.stroke();
    if (view.mapLayers.settings.borders) {
      if (!borders) {
        borders=new Path2D();
        for (const line of geography.landBorders) {
          let previous;
          for (const [lon,lat] of line) {
            const next=[(lon+180)*width/360,(90-lat)*height/180];
            if (previous) mapSegment(borders,previous,next,width);
            previous=next;
          }
        }
      }
      ctx.strokeStyle='#a2b5bf';ctx.lineWidth=.7*px;ctx.stroke(borders);
    }
    ctx.font=(11*px)+'px sans-serif';ctx.textAlign='center';ctx.textBaseline='top';
    ctx.fillStyle='#d6e8ef';ctx.strokeStyle='#152331';ctx.lineWidth=2*px;
    function gridLabel(label,x,y) {ctx.strokeText(label,x,y);ctx.fillText(label,x,y);}
    for (let lon=-120;lon<=120;lon+=60) gridLabel(Math.abs(lon)+'°'+(lon<0?'W':lon>0?'E':''),(lon+180)*width/360,5);
    ctx.textAlign='left';
    for (let lat=-60;lat<=60;lat+=30) gridLabel(Math.abs(lat)+'°'+(lat<0?'S':lat>0?'N':''),5,(90-lat)*height/180+3);
    if (view.mapLayers.settings.placeNames) {
      for (const [lon,lat,name,rank] of places) {
        if (rank<=Math.max(1,2/px)) gridLabel(name,(lon+180)*width/360,(90-lat)*height/180);
      }
    }
  }
  function paintOverlays(view,valid,point,px,bounds) {
    const playhead=view.lastTime ?? view.timeAt(),pattern=settings?.trailStyle ?? 'forecast';
    if (windowResult?.mask && layers.coverage) {
      ctx.save();ctx.translate(0,height);ctx.scale(1,-1);ctx.drawImage(windowResult.mask,0,0,width,height);ctx.restore();
    }
    if (windowResult && layers.track) {
      ctx.lineWidth=1.8*px;ctx.strokeStyle='#46e7ff';
      strokeGroundTrack(ctx,windowResult.track,playhead,pattern,px);
    }
    ctx.lineWidth=1.2*px;
    for (const [row,path] of pinnedPaths) {
      if (row===target && layers.track || row.hidden) continue;
      ctx.strokeStyle=row.color || '#87cce8';strokeGroundTrack(ctx,path,playhead,pattern,px);
    }
    ctx.setLineDash([]);
    if (valid) {
      if (layers.footprint && footprintRing(point.x,point.y,point.z,ring)) {
        ctx.strokeStyle='#ffce60';ctx.lineWidth=1.8*px;ctx.beginPath();
        for (let i=0;i<ring.length;i+=3) mapSegment(ctx,project(ring,i),project(ring,(i+3)%ring.length),width);
        ctx.stroke();
      }
    }
    satellites.draw(ctx,view,dots,px,bounds,hovered?.id);
  }
  function paintSites(sites,px,bounds,light) {
    ctx.textBaseline='middle';ctx.textAlign='left';
    const left=Math.max(0,bounds.left),right=Math.min(width,bounds.right);
    const top=Math.max(0,bounds.top),bottom=Math.min(height,bounds.bottom);
    // Paint light under every foreground marker and continue it across the date line.
    for (const site of sites) {
      const x=(site.lon+180)*width/360,y=(90-site.lat)*height/180,radius=(site.active?23:19)*px;
      if (y+radius<top || y-radius>bottom) continue;
      const first=Math.ceil((left-radius-x)/width),last=Math.floor((right+radius-x)/width);
      for (let copy=first;copy<=last;copy++) drawSiteGlow(ctx,x+copy*width,y,radius,site,light);
    }
    for (const site of sites) {
      const x=(site.lon+180)*width/360,y=(90-site.lat)*height/180;
      if (x<left || x>right || y<top || y>bottom) continue;
      drawSiteBeacon(ctx,x,y,px,site.color,site.active);
      // The same station can have different label positions on adjacent wrapped tiles.
      const hit={site,x:(x-bounds.left)/px,y:(y-bounds.top)/px,radius:site.active?7:6,
        clipLeft:(left-bounds.left)/px,clipRight:(right-bounds.left)/px};
      siteHits.push(hit);
      if (site.name) {
        ctx.font=(site.active?'bold ':'')+11*px+'px sans-serif';ctx.lineWidth=3*px;
        const labelWidth=ctx.measureText(site.name).width;
        const tx=Math.max(left+2*px,Math.min(right-2*px-labelWidth,x+8*px));
        const ty=Math.max(top+7*px,Math.min(bottom-7*px,y-7*px));
        hit.label={left:(tx-bounds.left)/px-1.5,right:(tx+labelWidth-bounds.left)/px+1.5,y:(ty-bounds.top)/px};
        ctx.strokeStyle='#101824';ctx.strokeText(site.name,tx,ty);
        ctx.fillStyle=site.color || '#83d9ff';ctx.fillText(site.name,tx,ty);
      }
    }
  }
  function update() {
    const view=getView();
    if (page.hidden || !view?.catalog) return;
    view.flatMapActive=true;
    view.onFlatFocus=focus;
    view.onFlatFrame=flatFrame;
    if (follow!==view.selected) follow=null;
    const next=view.catalog.byId.get(view.selected),time=view.lastTime ?? view.timeAt();
    if (next!==target || catalog!==view.catalog || settings!==view.trailSettings || Boolean(sample)!==Boolean(next && !next.hidden)) {
      const newlySelected=next!==target;
      discard();catalog=view.catalog;target=next;settings=view.trailSettings;
      sample=target && !target.hidden ? groundSample(catalog,target) : null;
      const point=newlySelected && sample?.(time)?.point;
      if (point && subpoint(point.x,point.y,point.z,surface)) navigation.showPoint(project(surface,0));
    }
    updatePinned(view,time);
    if (sample && (layers.track || layers.coverage)) {
      const span=trailSpan(target,settings,time),delta=Math.abs(time-anchor);
      const refresh=Math.max(1000,Math.min(30000,(span.past+span.future)*5));
      if (anchor==null || (!job && delta>=refresh) || (job && delta>Math.max(300000,refresh*10))) {
        const start=Math.max(catalog.world.t0,time-1000*span.past),end=Math.min(catalog.world.t1,time+1000*span.future);
        if (delta>Math.max(300000,refresh*10)) discard();
        anchor=time;
        const current=job=groundWindow(catalog,target,time,settings,{...layers});
        function advance() {
          if (job!==current || page.hidden) return;
          const deadline=performance.now()+6;
          do {
            const step=current.next();
            if (!step.done) continue;
            const {coverage,runs,samples}=step.value,track=projectGroundTrack(runs,project,width);
            windowResult={start,end,track,samples,mask:coverage && coverageImage(coverage)};
            job=null;scheduleDraw();return;
          } while (performance.now()<deadline);
          animation=requestAnimationFrame(advance);
        }
        animation=requestAnimationFrame(advance);
      }
    }
    scheduleDraw();
  }
  function focus(id) {follow=id;appearanceDirty=true;update();}
  function flatFrame(changed) {appearanceDirty ||= changed;scheduleDraw();}
  function syncMode() {
    const flat=location.hash==='#ground-map',changed=page.hidden===flat;
    page.hidden=!flat;root.dataset.mapMode=flat?'flat':'globe';
    document.getElementById('map').closest('main').inert=flat;
    document.title=flat?'2D Ground Map · Orbitarium':'Orbitarium';
    for (const link of modes) {
      if (link.dataset.mapMode===root.dataset.mapMode) link.setAttribute('aria-current','page');
      else link.removeAttribute('aria-current');
    }
    const view=getView();
    if (view) {view.flatMapActive=flat;view.projectAgain=view.redraw=true;}
    for (const button of root.querySelectorAll('[data-ground-layer]')) {
      const key=button.dataset.groundLayer;
      button.setAttribute('aria-pressed',String(flat?layers[key]:Boolean(view?.groundLayers?.settings[key])));
    }
    if (changed && flat && view) onEnter();
    if (flat) {appearanceDirty=true;update();} else {
      discard();cancelAnimationFrame(pinnedFrame);pinnedFrame=0;pinnedSnapshot=null;pinnedPaths.clear();dots.length=0;
      cancelAnimationFrame(drawRequest);drawRequest=0;navigation.releaseBackdrop();satellites.release();siteHits.length=0;hoverPoint=hovered=null;pickMode=undefined;
    }
  }
  function changeLayer(key,on) {
    layers[key]=on;
    if (key!=='sunlight') {
      getView()?.setGroundLayers({[key]:on});
      root.querySelector('[data-ground-layer="'+key+'"]').setAttribute('aria-pressed',String(on));
    }
    if (['coverage','track'].includes(key)) discard();
    update();
  }
  for (const input of page.querySelectorAll('[data-flat-layer]')) input.addEventListener('change',()=>changeLayer(input.dataset.flatLayer,input.checked));
  for (const btn of root.querySelectorAll('[data-ground-layer]')) btn.addEventListener('click',()=>{
    const key=btn.dataset.groundLayer,on=btn.getAttribute('aria-pressed')==='true';
    page.querySelector('[data-flat-layer="'+key+'"]').checked=on;changeLayer(key,on);
  });
  for (const button of root.querySelectorAll('[data-map-zoom]')) button.addEventListener('click',()=>navigation.command(button.dataset.mapZoom));
  window.addEventListener('hashchange',syncMode);syncMode();
  return update;
}
