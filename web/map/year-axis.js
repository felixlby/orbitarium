const day=86400000;
const months=['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];
const yearStart=year=>Date.UTC(year,0,1);

// Integer coordinates are UTC New Years. February 29 occupies a full tick in leap years.
function yearPhase(time) {
  const year=new Date(time).getUTCFullYear(), start=yearStart(year);
  return year+(time-start)/(yearStart(year+1)-start);
}
function epochAt(phase) {
  const year=Math.floor(phase), start=yearStart(year);
  return start+(phase-year)*(yearStart(year+1)-start);
}

export function bindYearAxis(canvas,input,seek) {
  const ctx=canvas.getContext('2d');
  let time,start,end,drag,ticks=[],tickYear;
  const axisWidth = width => Math.max(1,width-32);
  function draw() {
    if (time==null) return;
    const {width,height}=canvas.getBoundingClientRect(), ratio=devicePixelRatio || 1;
    const cx=width/2, y=12, span=axisWidth(width);
    if (!width || !height) return;
    if (canvas.width!==Math.round(width*ratio) || canvas.height!==Math.round(height*ratio)) {
      canvas.width=Math.round(width*ratio); canvas.height=Math.round(height*ratio);
    }
    ctx.setTransform(ratio,0,0,ratio,0,0); ctx.clearRect(0,0,width,height);
    const phase=yearPhase(time), year=Math.floor(phase);
    if (year!==tickYear) {
      ticks=[];
      for (let y=year-1;y<=year+1;y++) {
        const first=yearStart(y), next=yearStart(y+1);
        for (let t=first;t<next;t+=day) {
          const date=new Date(t), d=date.getUTCDate();
          ticks.push({phase:y+(t-first)/(next-first),day:d,month:date.getUTCMonth()});
        }
      }
      tickYear=year;
    }
    const from=Math.max(-.5,yearPhase(start)-phase), to=Math.min(.5,yearPhase(end)-phase);
    function line(x1,y1,x2,y2,color,weight=1) {
      ctx.beginPath(); ctx.strokeStyle=color; ctx.lineWidth=weight;
      ctx.moveTo(x1,y1); ctx.lineTo(x2,y2); ctx.stroke();
    }
    line(cx-span/2,y,cx+span/2,y,'#788894');
    line(cx+from*span,y,cx+to*span,y,'#b3c4d1');
    ctx.font='10px "Segoe UI", sans-serif'; ctx.textAlign='center'; ctx.textBaseline='top';
    for (const tick of ticks) {
      const offset=tick.phase-phase;
      if (Math.abs(offset)>.5) continue;
      const month=tick.day===1;
      if (!month && tick.day%5!==0) continue;
      const x=cx+offset*span;
      line(x,y,x,y+(month ? 6 : 3),offset>=from && offset<=to ? '#b3c4d1' : '#788894');
      if (month && (span>=340 || tick.month%2===0)) {
        ctx.fillStyle='#e0e8ed';
        ctx.fillText(months[tick.month],x,y+9);
      }
    }
    line(cx,y-7,cx,y+6,'#f2f8ff',2);
    ctx.fillStyle='#e8f5ff'; ctx.beginPath(); ctx.arc(cx,y,2.5,0,2*Math.PI); ctx.fill();
  }
  function pointer(event) {
    const rect=canvas.getBoundingClientRect();
    return Math.max(-.5,Math.min(.5,(event.clientX-rect.left-rect.width/2)/axisWidth(rect.width)));
  }
  function clamp(time) { return Math.max(start,Math.min(end,Math.round(time/1000)*1000)); }
  input.addEventListener('pointerdown',event=>{
    if (input.disabled || drag || event.button!==0 || time==null) return;
    event.preventDefault(); input.focus({preventScroll:true}); input.setPointerCapture(event.pointerId);
    drag={id:event.pointerId,phase:yearPhase(time),offset:pointer(event),initialX:event.clientX,moved:false};
    seek(clamp(time));
  });
  input.addEventListener('pointermove',event=>{
    if (drag?.id!==event.pointerId) return;
    if (!drag.moved && Math.abs(event.clientX-drag.initialX)<3) return;
    const offset=pointer(event), delta=offset-drag.offset;
    drag.moved=true;
    const epoch=clamp(epochAt(drag.phase-delta));
    drag.phase=yearPhase(epoch); drag.offset=offset;
    seek(epoch);
  });
  input.addEventListener('pointerup',event=>{
    if (drag?.id!==event.pointerId) return;
    if (!drag.moved) seek(clamp(epochAt(drag.phase+drag.offset)));
    drag=null;
  });
  input.addEventListener('lostpointercapture',()=>{ drag=null; });
  new ResizeObserver(draw).observe(canvas);
  return {
    setWindow(t0,t1) {
      start=t0; end=t1; drag=null;
      input.title='Drag the timeline · Solar and lunar ephemeris: '+new Date(t0).toISOString().slice(0,10)+' to '+new Date(t1).toISOString().slice(0,10)+' UTC';
    },
    update(ms) { time=ms; draw(); },
  };
}
