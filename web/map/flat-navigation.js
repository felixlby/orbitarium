const clamp=(v,lo,hi)=>Math.max(lo,Math.min(hi,v));
const wrap=(v,span)=>((v%span)+span)%span;

export function flatNavigation(canvas,width,height,redraw,pick,interrupt=()=>{},hover=()=>{},activate=()=>{}) {
  let cx=width/2,cy=height/2,zoom=null,queued=false,lastMetrics,dragged=false;
  let previousPick,lastPick;
  const pointers=new Map();
  function metrics() {
    const rect=canvas.getBoundingClientRect(),w=rect.width,h=rect.height;
    if (!w || !h) return null;
    const fit=Math.min(w/width,h/height),cover=Math.max(w/width,h/height);
    const scale=fit*(zoom ?? cover/fit),half=Math.min(height/2,h/(2*scale));
    cx=wrap(cx,width);cy=clamp(cy,half,height-half);
    return {rect,w,h,fit,scale};
  }
  function schedule() {
    if (queued) return;
    queued=true;requestAnimationFrame(()=>{queued=false;redraw();});
  }
  function adjust(factor,from,to=from) {
    const m=metrics();if (!m) return;
    previousPick=lastPick=null;
    if (pointers.size) dragged=true;
    const worldX=cx+(from[0]-m.w/2)/m.scale,worldY=cy+(from[1]-m.h/2)/m.scale;
    zoom=clamp(m.scale*factor/m.fit,1,32);
    cx=worldX-(to[0]-m.w/2)/(zoom*m.fit);cy=worldY-(to[1]-m.h/2)/(zoom*m.fit);
    interrupt();schedule();
  }
  function command(action) {
    const m=metrics();if (!m) return;
    if (action==='fit') {interrupt();cx=width/2;cy=height/2;zoom=1;schedule();return;}
    adjust(action==='in'?1.6:1/1.6,[m.w/2,m.h/2]);
  }
  function position(event) {
    const rect=canvas.getBoundingClientRect();return [event.clientX-rect.left,event.clientY-rect.top];
  }
  function hit(event,callback) {
    const m=metrics(),[x,y]=position(event);
    if (!m) return;
    const latitude=90-180*(cy+(y-m.h/2)/m.scale)/height;
    if (x>=0 && x<=m.w && y>=0 && y<=m.h && Math.abs(latitude)<=90) {
      return callback(latitude,360*wrap(cx+(x-m.w/2)/m.scale,width)/width-180,8/m.scale,x,y);
    }
    hover(null);
  }
  function gesture() {
    const [a,b]=pointers.values();
    return b?{center:[(a.x+b.x)/2,(a.y+b.y)/2],span:Math.hypot(a.x-b.x,a.y-b.y)}:{center:[a.x,a.y],span:0};
  }
  canvas.addEventListener('pointerdown',e=>{
    if (e.button!==0 || pointers.size>=2) return;
    const [x,y]=position(e);if (!pointers.size) dragged=false;else dragged=true;
    pointers.set(e.pointerId,{x,y,startX:x,startY:y});canvas.setPointerCapture(e.pointerId);
    canvas.focus({preventScroll:true});
  });
  canvas.addEventListener('pointermove',e=>{
    const pointer=pointers.get(e.pointerId);if (!pointer) {if (!pointers.size) hit(e,hover);return;}
    const before=gesture(),[x,y]=position(e);
    dragged ||= Math.hypot(x-pointer.startX,y-pointer.startY)>3;
    pointer.x=x;pointer.y=y;
    const after=gesture();
    if (dragged) adjust(before.span && after.span?after.span/before.span:1,before.center,after.center);
  });
  canvas.addEventListener('pointerup',e=>{
    const pointer=pointers.get(e.pointerId);if (!pointer) return;
    pointers.delete(e.pointerId);
    const [x,y]=position(e);
    previousPick=lastPick;
    lastPick=!dragged && !pointers.size && Math.hypot(x-pointer.startX,y-pointer.startY)<=3 ? hit(e,pick) : null;
  });
  canvas.addEventListener('dblclick',()=>{
    if (lastPick!=null && lastPick===previousPick) activate(lastPick);
    previousPick=lastPick=null;
  });
  canvas.addEventListener('pointerleave',()=>hover(null));
  for (const event of ['pointercancel','lostpointercapture']) canvas.addEventListener(event,e=>{
    if (pointers.delete(e.pointerId)) previousPick=lastPick=null;
  });
  canvas.addEventListener('wheel',e=>{
    e.preventDefault();
    const delta=e.deltaY*(e.deltaMode===1?16:e.deltaMode===2?canvas.clientHeight:1);
    adjust(Math.exp(clamp(-delta*.0018,-1,1)),position(e));
  },{passive:false});
  canvas.addEventListener('keydown',e=>{
    const action={'+':'in','=':'in','-':'out',Home:'fit'}[e.key];
    const delta={ArrowLeft:[-80,0],ArrowRight:[80,0],ArrowUp:[0,-80],ArrowDown:[0,80]}[e.key];
    if (action) command(action);
    else if (delta) {const m=metrics();if (!m) return;interrupt();cx+=delta[0]/m.scale;cy+=delta[1]/m.scale;schedule();}
    else return;
    e.preventDefault();
  });
  new ResizeObserver(schedule).observe(canvas);
  const backdrop=document.createElement('canvas'),back=backdrop.getContext('2d',{alpha:false});
  let cached;
  function paint(ctx,render,background,revision,finish) {
    const m=metrics();if (!m) return;
    const dpr=Math.min(2,devicePixelRatio || 1),w=Math.round(m.w*dpr),h=Math.round(m.h*dpr);
    if (canvas.width!==w || canvas.height!==h) {canvas.width=w;canvas.height=h;}
    const left=cx-m.w/(2*m.scale),right=cx+m.w/(2*m.scale);
    const scale=m.scale*dpr,top=(m.h/2-cy*m.scale)*dpr;
    function tiles(context,draw) {
      for (let i=Math.floor(left/width);i<Math.ceil(right/width);i++) {
        const offset=width*i;
        context.save();context.setTransform(scale,0,0,scale,(offset-left)*scale,top);
        context.beginPath();context.rect(0,0,width,height);context.clip();
        draw(context,m.scale,{left:left-offset,right:right-offset,top:-top/scale,bottom:(h-top)/scale});
        context.restore();
      }
    }
    if (!cached || cached.left!==left || cached.top!==top || cached.scale!==scale ||
        cached.revision!==revision || backdrop.width!==w || backdrop.height!==h) {
      if (backdrop.width!==w || backdrop.height!==h) {backdrop.width=w;backdrop.height=h;}
      back.fillStyle='#0b1723';back.fillRect(0,0,w,h);
      tiles(back,background);
      cached={left,top,scale,revision};
    }
    ctx.setTransform(1,0,0,1,0,0);ctx.drawImage(backdrop,0,0);
    tiles(ctx,render);
    finish(draw=>tiles(ctx,draw));
    const value=(m.scale/m.fit).toFixed(2);
    if (value!==lastMetrics) {canvas.dataset.zoom=value;lastMetrics=value;}
  }
  function showPoint([x,y]) {
    const m=metrics();if (!m) return;
    const dx=wrap(x-cx+width/2,width)-width/2;
    if (Math.abs(dx)*m.scale>m.w*.46 || Math.abs(y-cy)*m.scale>m.h*.46) {cx=x;cy=y;}
  }
  function releaseBackdrop() {
    cached=null;backdrop.width=backdrop.height=1;
  }
  return {paint,command,showPoint,releaseBackdrop,center([x,y]) {cx=x;cy=y;}};
}
