// Coordinates are Earth-fixed scene axes: longitude east points toward -Z,
// the north pole toward +Y. Distances in orbital states are kilometres.
const a = 6378.137, b = a*(1-1/298.257223563);
const e2 = 1-(b/a)**2;
const tau = 2*Math.PI;
export const surfaceLift = 1.00022;

// Bowring's closed-form geodetic latitude avoids iterating for every catalog
// marker on every flat-map frame. Inputs are Earth-fixed scene kilometres.
export function groundMapPoint(x,y,z,width,height,out) {
  const p2=x*x+z*z;
  if (p2/(a*a)+y*y/(b*b)<=1) return false;
  const p=Math.sqrt(p2),u=y*a,v=p*b,norm=Math.sqrt(u*u+v*v);
  const s=u/norm,c=v/norm;
  const latitude=Math.atan2(y+e2*a*a/b*s*s*s,p-e2*a*c*c*c);
  out.x=width*(.5+Math.atan2(-z,x)/tau);
  out.y=height*(.5-latitude/Math.PI);
  return true;
}

// An equirectangular map repeats at ±180°. Clip the same short segment at
// each edge of the canvas instead of connecting across the whole world.
export function mapSegment(ctx,[x,y],[nextX,nextY],width) {
  const dx=nextX-x;
  if (Math.abs(dx)>width/2) {
    const shift=dx>0?-width:width;
    ctx.moveTo(x,y);ctx.lineTo(nextX+shift,nextY);
    ctx.moveTo(x-shift,y);ctx.lineTo(nextX,nextY);
  } else {ctx.moveTo(x,y);ctx.lineTo(nextX,nextY);}
}

// The globe texture uses geodetic latitude, so its point direction is the
// normal of the WGS84 ellipsoid at the observer directly under the spacecraft.
export function subpoint(x,y,z,out) {
  const horizontal = Math.hypot(x,z);
  if (!(Math.hypot(horizontal/a,y/b)>1)) return false;
  let latitude = Math.atan2(y,horizontal);
  for (let i=0;i<5;i++) {
    const sin=Math.sin(latitude);
    latitude=Math.atan2(y+e2*a*sin/Math.sqrt(1-e2*sin*sin),horizontal);
  }
  const scale=(horizontal ? Math.cos(latitude)/horizontal : 0)*surfaceLift;
  out[0]=x*scale; out[1]=Math.sin(latitude)*surfaceLift; out[2]=z*scale;
  return true;
}

// In a unit sphere scaled from the ellipsoid, all tangent points p satisfy
// p·satellite=1. Convert that circle back to geodetic normals for display.
export function footprintRing(x,y,z,vertices) {
  const sx=x/a, sy=y/b, sz=z/a, distance=Math.hypot(sx,sy,sz);
  if (!(distance>1)) return false;
  const nx=sx/distance, ny=sy/distance, nz=sz/distance;
  const horizontal=Math.hypot(nx,nz);
  const ux=horizontal ? -nz/horizontal : 1, uz=horizontal ? nx/horizontal : 0;
  const vx=ny*uz, vy=nz*ux-nx*uz, vz=-ny*ux;
  const center=1/distance, radius=Math.sqrt(1-center*center);
  const count=vertices.length/3;
  for (let i=0;i<count;i++) {
    const angle=tau*i/count, c=radius*Math.cos(angle), s=radius*Math.sin(angle);
    const px=center*nx+c*ux+s*vx, py=(center*ny+s*vy)*(a/b), pz=center*nz+c*uz+s*vz;
    const scale=surfaceLift/Math.hypot(px,py,pz);
    vertices[3*i]=px*scale; vertices[3*i+1]=py*scale; vertices[3*i+2]=pz*scale;
  }
  return true;
}

// Accumulate the union of sampled footprints in longitude spans. Each
// latitude row costs at most two writes per edge, even for a half-globe cap.
export class GroundCoverageMask {
  constructor(width=720,height=360) {
    this.width=width; this.height=height;
    this.edges=new Int32Array((width+1)*height);
    this.rows=Array.from({length:height},(_,j)=>{
      const phi=Math.PI*((j+.5)/height-.5), s=Math.sin(phi), c=Math.cos(phi);
      return {s,c,support:Math.hypot(a*c,b*s)};
    });
  }
  add(x,y,z) {
    const {width,rows,edges}=this;
    const horizontal=Math.hypot(x,z), center=(Math.atan2(-z,x)/tau+.5)*width-.5;
    for (let j=0;j<rows.length;j++) {
      // A ground site sees the satellite when (satellite - site)·up >= 0.
      const {s,c,support}=rows[j], limit=support-y*s, swing=horizontal*c;
      if (limit>swing) continue;
      const at=j*(width+1);
      if (limit<=-swing) { edges[at]++; edges[at+width]--; continue; }
      const half=Math.acos(limit/swing)*width/tau;
      let lo=Math.ceil(center-half), hi=Math.floor(center+half);
      if (hi<lo) continue;
      lo=(lo+width)%width; hi=(hi+width)%width;
      if (lo>hi) { edges[at]++; edges[at+width]--; }
      edges[at+lo]++; edges[at+hi+1]--;
    }
  }
  pixels() {
    const {width,height,edges}=this, pixels=new Uint32Array(width*height);
    for (let j=0;j<height;j++) {
      let sum=0;
      for (let i=0;i<width;i++) {
        sum+=edges[j*(width+1)+i];
        if (sum>0) pixels[j*width+i]=0xffffffff;
      }
    }
    return new Uint8Array(pixels.buffer);
  }
}
