const hour=3600000, day=24*hour;
const months=['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];
const dateLabel = date => date.getUTCDate()+' '+months[date.getUTCMonth()];
const halfAngle=Math.PI/3;
const sine=Math.sin(halfAngle);
const projectOffset=offset=>Math.sin(2*offset*halfAngle)/(2*sine);
const timeOffset=projected=>Math.asin(2*projected*sine)/(2*halfAngle);

export function bindYearAxis(canvas,input,seek) {
  const ctx=canvas.getContext('2d');
  let time,start,end,drag,days=7,gain=.25;
  const axisWidth = width => Math.max(1,width-26);
  function draw() {
    if (time==null || start==null) return;
    const {width,height}=canvas.getBoundingClientRect(), ratio=devicePixelRatio || 1;
    if (!width || !height) return;
    const cx=width/2, y=8, pixels=axisWidth(width), windowMs=days*day;
    const left=time-windowMs/2, right=time+windowMs/2;
    const xAt=t=>cx+projectOffset((t-time)/windowMs)*pixels;
    if (canvas.width!==Math.round(width*ratio) || canvas.height!==Math.round(height*ratio)) {
      canvas.width=Math.round(width*ratio); canvas.height=Math.round(height*ratio);
    }
    ctx.setTransform(ratio,0,0,ratio,0,0); ctx.clearRect(0,0,width,height);
    function line(x1,y1,x2,y2,color,weight=1) {
      ctx.beginPath(); ctx.strokeStyle=color; ctx.lineWidth=weight;
      ctx.moveTo(x1,y1); ctx.lineTo(x2,y2); ctx.stroke();
    }
    const sheen=ctx.createLinearGradient(xAt(left),0,xAt(right),0);
    for (const [at,color] of [[0,'#11192200'],[.12,'#29364185'],[.5,'#4a607480'],[.88,'#29364185'],[1,'#11192200']])
      sheen.addColorStop(at,color);
    ctx.fillStyle=sheen;ctx.fillRect(xAt(left),y-3,pixels,12);
    line(xAt(left),y,xAt(right),y,'#647585');
    const validStart=Math.max(start,left),validEnd=Math.min(end,right);
    if (validStart<validEnd) line(xAt(validStart),y,xAt(validEnd),y,'#abbccb');
    ctx.font='10px "Segoe UI", sans-serif'; ctx.textAlign='center'; ctx.textBaseline='top';
    const labelCount=Math.max(1,Math.floor(pixels/45));
    // Fixed UTC steps for hour/day scales. Long-scale ticks follow actual calendar months.
    const minor=days===.25 ? hour/4 : days===1 ? hour : days===7 ? 6*hour : day;
    const major=days===.25 ? hour : days===1 ? 3*hour : days===7 ? day : 7*day;
    const stride=Math.ceil(windowMs/(major*labelCount));
    let labelEnd=-Infinity;
    for (let t=Math.ceil(left/minor)*minor;t<=right;t+=minor) {
      const date=new Date(t);
      let label='';
      if (days===365) {
        if (date.getUTCDate()===1 && date.getUTCMonth()%Math.ceil(12/labelCount)===0) label=months[date.getUTCMonth()];
        else if (![1,8,15,22].includes(date.getUTCDate())) continue;
      } else if (t%(major*stride)===0) {
        label=days<=1 ? String(date.getUTCHours()).padStart(2,'0')+':00' : dateLabel(date);
      }
      const x=xAt(t);
      const facing=Math.cos(2*halfAngle*(t-time)/windowMs);
      ctx.globalAlpha=facing;
      line(x,y,x,y+(label ? 5 : 3)*facing,t>=start && t<=end ? '#dae6ed' : '#8d9eab');
      if (label && x>=17 && x<=width-17) {
        const labelWidth=ctx.measureText(label).width*(.7+.3*facing);
        if (x-labelWidth/2>labelEnd+3) {
          ctx.fillStyle='#e0e8ed';ctx.fillText(label,x,y+7,labelWidth);labelEnd=x+labelWidth/2;
        }
      }
    }
    ctx.globalAlpha=1;
    line(cx,y-5,cx,y+5,'#f2f8ff',2);
    ctx.fillStyle='#e8f5ff'; ctx.beginPath(); ctx.arc(cx,y,2,0,2*Math.PI); ctx.fill();
  }
  function pointer(event) {
    const rect=canvas.getBoundingClientRect();
    return Math.max(-.5,Math.min(.5,(event.clientX-rect.left-rect.width/2)/axisWidth(rect.width)));
  }
  function clamp(time) { return Math.max(start,Math.min(end,Math.round(time/1000)*1000)); }
  let queued=0;
  function commitDrag() {
    if (queued) cancelAnimationFrame(queued);
    queued=0;
    if (drag?.moved && drag.committed!==clamp(drag.time)) {
      drag.committed=clamp(drag.time);
      seek(drag.committed);
    }
  }
  input.addEventListener('pointerdown',event=>{
    if (input.disabled || drag || event.button!==0 || time==null) return;
    event.preventDefault(); input.focus({preventScroll:true}); input.setPointerCapture(event.pointerId);
    drag={id:event.pointerId,time,offset:pointer(event),initialX:event.clientX,moved:false,committed:clamp(time)};
    seek(clamp(time));
  });
  function move(event) {
    if (drag?.id!==event.pointerId || (!drag.moved && Math.abs(event.clientX-drag.initialX)<3)) return;
    const offset=pointer(event);
    drag.moved=true;
    drag.time=Math.max(start,Math.min(end,drag.time-(offset-drag.offset)*days*day*gain*(event.shiftKey ? .125 : 1)));
    drag.offset=offset;
    if (!queued) queued=requestAnimationFrame(commitDrag);
  }
  input.addEventListener('pointermove',move);
  input.addEventListener('pointerup',event=>{
    if (drag?.id!==event.pointerId) return;
    move(event);
    if (drag.moved) commitDrag();
    else seek(clamp(drag.time+timeOffset(drag.offset)*days*day),true);
    drag=null;
  });
  input.addEventListener('lostpointercapture',event=>{
    if (drag?.id===event.pointerId) { commitDrag(); drag=null; }
  });
  new ResizeObserver(draw).observe(canvas);
  return {
    setGain(value) { gain=value; },
    setWindow(t0,t1) { start=t0; end=t1; drag=null; draw(); },
    setDays(value) {
      days=value; drag=null;
      input.title='Drag to change time · '+(days<1 ? days*24+' hours' : days+' days')+' across';
      draw();
    },
    update(ms) { time=ms; draw(); },
  };
}
