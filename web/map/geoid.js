import { gunzipSync } from 'fflate';
import grid from '../assets/egm96.json' with {type:'json'};

let values;
export function geoidHeightM(lat,lon) {
  if (!values) {
    // Signed decimetres, delta encoded along each west-to-east row.
    const bytes=gunzipSync(Uint8Array.from(atob(grid.data),c=>c.charCodeAt(0)));
    const input=new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength);
    values=new Int16Array(grid.rows*grid.cols);
    for (let i=0;i<values.length;i++)
      values[i]=input.getInt16(i*2,true)+(i%grid.cols ? values[i-1] : 0);
  }
  const x=((lon+180)/grid.stepDeg)%grid.cols, y=(90-lat)/grid.stepDeg;
  const col=Math.floor(x), row=Math.floor(y), dx=x-col, dy=y-row;
  const at=r=>values[r*grid.cols+col]*(1-dx)+values[r*grid.cols+(col+1)%grid.cols]*dx;
  return (at(row)*(1-dy)+at(Math.min(grid.rows-1,row+1))*dy)*grid.unitM;
}
