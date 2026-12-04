const hour=3600000, day=24*hour;
const months=['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];
const dateLabel = date => date.getUTCDate()+' '+months[date.getUTCMonth()];

export function bindYearAxis(canvas,input,seek) {
  const ctx=canvas.getContext('2d');
  let time,start,end,drag,days=7;
  const axisWidth = width => Math.max(1,width-26);
  function draw() {
    if (time==null || start==null) return;
    const {width,height}=canvas.getBoundingClientRect(), ratio=devicePixelRatio || 1;
    if (!width || !height) return;
    const cx=width/2, y=8, pixels=axisWidth(width), windowMs=days*day;
    const left=time-windowMs/2, right=time+windowMs/2;
    const xAt=t=>cx+(t-time)/windowMs*pixels;
    if (canvas.width!==Math.round(width*ratio) || canvas.height!==Math.round(height*ratio)) {
      canvas.width=Math.round(width*ratio); canvas.height=Math.round(height*ratio);
    }
    ctx.setTransform(ratio,0,0,ratio,0,0); ctx.clearRect(0,0,width,height);
    function line(x1,y1,x2,y2,color,weight=1) {
      ctx.beginPath(); ctx.strokeStyle=color; ctx.lineWidth=weight;
      ctx.moveTo(x1,y1); ctx.lineTo(x2,y2); ctx.stroke();
    }
    line(xAt(left),y,xAt(right),y,'#788894');
    line(xAt(Math.max(start,left)),y,xAt(Math.min(end,right)),y,'#b3c4d1');
    ctx.font='10px "Segoe UI", sans-serif'; ctx.textAlign='center'; ctx.textBaseline='top';
    const labelCount=Math.max(1,Math.floor(pixels/45));
    // Fixed UTC steps for hour/day scales. Long-scale ticks follow actual calendar months.
    const minor=days===.25 ? hour/4 : days===1 ? hour : days===7 ? 6*hour : day;
    const major=days===.25 ? hour : days===1 ? 3*hour : days===7 ? day : 7*day;
    const stride=Math.ceil(windowMs/(major*labelCount));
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
      line(x,y,x,y+(label ? 5 : 2.5),t>=start && t<=end ? '#b3c4d1' : '#788894');
      if (label && x>=17 && x<=width-17) {
        ctx.fillStyle='#e0e8ed'; ctx.fillText(label,x,y+7);
      }
    }
    line(cx,y-5,cx,y+5,'#f2f8ff',2);
    ctx.fillStyle='#e8f5ff'; ctx.beginPath(); ctx.arc(cx,y,2,0,2*Math.PI); ctx.fill();
  }
  function pointer(event) {
    const rect=canvas.getBoundingClientRect();
    return Math.max(-.5,Math.min(.5,(event.clientX-rect.left-rect.width/2)/axisWidth(rect.width)));
  }
  function clamp(time) { return Math.max(start,Math.min(end,Math.round(time/1000)*1000)); }
  input.addEventListener('pointerdown',event=>{
    if (input.disabled || drag || event.button!==0 || time==null) return;
    event.preventDefault(); input.focus({preventScroll:true}); input.setPointerCapture(event.pointerId);
    drag={id:event.pointerId,time,offset:pointer(event),initialX:event.clientX,moved:false};
    seek(clamp(time));
  });
  input.addEventListener('pointermove',event=>{
    if (drag?.id!==event.pointerId || (!drag.moved && Math.abs(event.clientX-drag.initialX)<3)) return;
    const offset=pointer(event);
    drag.moved=true;
    drag.time=clamp(drag.time-(offset-drag.offset)*days*day);
    drag.offset=offset;
    seek(drag.time);
  });
  input.addEventListener('pointerup',event=>{
    if (drag?.id!==event.pointerId) return;
    if (!drag.moved) seek(clamp(drag.time+drag.offset*days*day),true);
    drag=null;
  });
  input.addEventListener('lostpointercapture',()=>{ drag=null; });
  new ResizeObserver(draw).observe(canvas);
  return {
    setWindow(t0,t1) { start=t0; end=t1; drag=null; draw(); },
    setDays(value) {
      days=value; drag=null;
      input.title='Drag to change time · '+(days<1 ? days*24+' hours' : days+' days')+' across';
      draw();
    },
    update(ms) { time=ms; draw(); },
  };
}
