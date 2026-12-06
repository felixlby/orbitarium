import { GroundSky } from './ground-sky.js';

export function bindGroundSkyView(root,getView,getContext) {
  const panel=root.querySelector('[data-ground-sky-view]');
  const canvas=panel.querySelector('canvas'),open=root.querySelector('[data-open-ground-sky]');
  const title=panel.querySelector('[data-ground-sky-title]'),status=panel.querySelector('[data-ground-sky-status]');
  let renderer,stars,hit,press,dirty=true,previousTime,previousStamp=-Infinity;
  let activeSite,activeTarget,activeCatalog,activeColor;
  function close(restoreFocus=true,leaveOrbit=true) {
    if (panel.hidden) return;
    panel.hidden=true;
    delete root.dataset.groundSky;
    open.setAttribute('aria-pressed','false');
    const view=getView();
    view.groundSkyFrame=null;
    if (leaveOrbit) view.exitSiteOrbit();
    // Markers and bodies were not drawn while the observer clock continued.
    view.markerTime=view.lastTime=null;
    if (restoreFocus) (view.flatMapActive?root.querySelector('#ground-map-page canvas'):view.canvas).focus({preventScroll:true});
    press=hit=null;
  }
  function sync() {
    const {site,target,catalog}=getContext();
    open.disabled=!site || !target || target.hidden;
    if (open.disabled && !panel.hidden) close(false);
    if (site!==activeSite || target!==activeTarget || catalog!==activeCatalog || target?.color!==activeColor) dirty=true;
    activeSite=site;activeTarget=target;activeCatalog=catalog;activeColor=target?.color;
  }
  function draw(stamp,time) {
    if (panel.hidden || !dirty && (time===previousTime || stamp-previousStamp<1000/30)) return;
    const {site,target,catalog,observe}=getContext();
    if (!site || !target || target.hidden || !observe) {close(false);return;}
    const look=observe(time,true);
    hit=renderer.draw(catalog.world,site,time,target,look);
    const utc=new Date(time).toISOString();
    canvas.dataset.skyUtc=utc;
    const metrics=look?'Az '+look.azimuth.toFixed(1)+'° · El '+look.elevation.toFixed(1)+'° · '+
      Math.round(look.range).toLocaleString('en-US')+' km'+(look.elevation<0?' · Below horizon':
        look.lit===0?' · In Earth’s shadow':''):'No trajectory at this time';
    const label=site.name || site.lat.toFixed(3)+'°, '+site.lon.toFixed(3)+'°';
    const heading=label+' · '+(target.name || target.id);
    const detail=utc.slice(0,19).replace('T',' ')+' UTC · '+metrics;
    if (title.textContent!==heading) title.textContent=heading;
    if (status.textContent!==detail) status.textContent=detail;
    previousTime=time;previousStamp=stamp;dirty=false;
  }
  open.addEventListener('click',()=>{
    if (!panel.hidden) {close();return;}
    sync();if (open.disabled) return;
    if (!renderer) {renderer=new GroundSky(canvas);if (stars) renderer.setStars(stars);}
    root.dataset.groundSky='active';panel.hidden=false;open.setAttribute('aria-pressed','true');
    const view=getView();
    view.groundSkyFrame=draw;dirty=true;
    draw(performance.now(),view.timeAt());
    canvas.focus({preventScroll:true});
  });
  root.querySelector('[data-exit-ground-sky]').addEventListener('click',()=>close());
  // A drag or pinch is not an empty-sky click.
  canvas.addEventListener('pointerdown',e=>{
    press=e.isPrimary && e.button===0?{id:e.pointerId,x:e.clientX,y:e.clientY}:null;
    if (press) canvas.setPointerCapture(e.pointerId);
  });
  canvas.addEventListener('pointermove',e=>{
    if (press && Math.hypot(e.clientX-press.x,e.clientY-press.y)>=5) press=null;
  });
  canvas.addEventListener('pointercancel',()=>{press=null;});
  canvas.addEventListener('pointerup',e=>{
    const clicked=press?.id===e.pointerId && Math.hypot(e.clientX-press.x,e.clientY-press.y)<5;
    press=null;
    if (!clicked) return;
    const rect=canvas.getBoundingClientRect();
    if (!hit || Math.hypot(e.clientX-rect.left-hit.x,e.clientY-rect.top-hit.y)>hit.radius) close();
  });
  root.addEventListener('keydown',e=>{
    if (e.key==='Escape' && !panel.hidden) {e.preventDefault();e.stopPropagation();close();}
  },true);
  root.addEventListener('click',e=>{
    if (!panel.hidden && e.target.closest('a[data-map-mode],button[data-body],[data-focus-target]')) close(false);
  },true);
  window.addEventListener('hashchange',()=>close(false));
  new ResizeObserver(()=>{dirty=true;}).observe(canvas);
  return {sync,closeForPick:()=>close(false,false),setStars(catalog) {stars=catalog;renderer?.setStars(stars);dirty=true;}};
}
