import { isDashedTrail, trailDashPx, trailGapPx } from './orbit-settings.js';

// Cache contiguous subpaths. Only the short block containing the playhead is
// split while time advances; dash phase is measured along the original arc.
const blockSize=128;
function pathFrom(points,start=0,end=points.length) {
  const path=new Path2D();
  if (end>start) {
    path.moveTo(points[start].x,points[start].y);
    for (let i=start+1;i<end;i++) path.lineTo(points[i].x,points[i].y);
  }
  return path;
}

export function projectGroundTrack(runs,project,width) {
  const blocks=[];
  for (const {points,times} of runs) {
    if (times.length<2) continue;
    let block=[],previous,distance=0;
    function finish() {
      if (block.length>1) blocks.push({points:block,path:pathFrom(block)});
      block=[];
    }
    function append(x,y,t,d) {
      block.push({x,y,t,d});
      if (block.length>=blockSize) {
        const end=block.at(-1);finish();block.push(end);
      }
    }
    for (let i=0;i<times.length;i++) {
      const [x,y]=project(points,3*i),t=times[i];
      if (previous) {
        let dx=x-previous.x;
        const wrap=Math.abs(dx)>width/2 ? (dx>0?-width:width) : 0;
        dx+=wrap;
        const dy=y-previous.y,length=Math.hypot(dx,dy);
        if (wrap) {
          const edge=wrap>0?width:0;
          const u=dx===0?0:(edge-previous.x)/dx;
          const cutY=previous.y+u*dy,cutT=previous.t+u*(t-previous.t),cutD=distance+u*length;
          append(edge,cutY,cutT,cutD);finish();append(edge-wrap,cutY,cutT,cutD);
        }
        distance+=length;
      }
      append(x,y,t,distance);
      previous=block.at(-1);
    }
    finish();
  }
  return blocks;
}

export function strokeGroundTrack(ctx,blocks,time,style,px) {
  let current;
  function stroke(path,dashed,distance) {
    if (current!==dashed) {ctx.setLineDash(dashed?[trailDashPx*px,trailGapPx*px]:[]);current=dashed;}
    ctx.lineDashOffset=dashed?distance%((trailDashPx+trailGapPx)*px):0;
    ctx.stroke(path);
  }
  for (const {points,path} of blocks) {
    const first=points[0],last=points.at(-1);
    if (style==='solid' || style==='dashed' || time<=first.t || time>=last.t) {
      stroke(path,isDashedTrail(style,time<=first.t),first.d);continue;
    }
    // This block straddles the current epoch. Interpolate a common endpoint
    // so neither half overpaints or leaves a gap at the satellite.
    let i=1;while (points[i].t<time) i++;
    const a=points[i-1],b=points[i],u=(time-a.t)/(b.t-a.t);
    const x=a.x+u*(b.x-a.x),y=a.y+u*(b.y-a.y);
    const past=pathFrom(points,0,i);past.lineTo(x,y);stroke(past,false,0);
    const future=new Path2D();future.moveTo(x,y);
    for (;i<points.length;i++) future.lineTo(points[i].x,points[i].y);
    stroke(future,true,a.d+u*(b.d-a.d));
  }
  ctx.setLineDash([]);ctx.lineDashOffset=0;
}
