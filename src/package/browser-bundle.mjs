import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { build } from 'esbuild';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../../',import.meta.url));
const vendor = path.join(root,'web/vendor/three');

const localThree={name:'local-three',setup(builder) {
      builder.onResolve({filter:/^three$/},()=>({path:path.join(vendor,'three.module.min.js')}));
      builder.onResolve({filter:/^three\/addons\//},args=>({path:path.join(vendor,args.path.slice(6))}));
}};

export async function browserBundle(entry,options = {}) {
  const result = await build({
    entryPoints:[path.resolve(root,entry)], bundle:true, write:false, format:'iife',
    target:'es2022', minify:true, legalComments:'inline',plugins:[localThree],
    ...options,
  });
  return result.outputFiles[0].text;
}

export async function progressiveBundle(folder,worker,licenses,hosted) {
  const outdir=path.join(folder,'assets');
  async function asset(name,ext,bytes) {
    const hash=createHash('sha256').update(bytes).digest('hex').slice(0,16);
    const file=name+'-'+hash+'.'+ext;
    await writeFile(path.join(outdir,file),bytes);
    return 'assets/'+file;
  }
  if (hosted) await mkdir(outdir,{recursive:true});
  const directory=path.join(root,'web/assets');
  const full=await readFile(path.join(directory,'de440s-context.json'));
  const ephemeris=hosted && await asset('de440s','json',full);
  const detailNames=['earth-day-8192','earth-night-8192'];
  const details=new Map();
  if (hosted) for (const name of detailNames) {
    details.set(name,await asset(name,'jpg',await readFile(path.join(directory,name+'.jpg'))));
  }
  const {stars}=JSON.parse(await readFile(path.join(directory,'hipparcos-v8.json')));
  const previewStars={units:stars.units};
  const magnitudes=Buffer.from(stars.mag,'base64'), visible=[];
  for (let i=0;i<stars.n;i++) if (magnitudes.readInt16LE(i*2)*stars.units.mag<=4) visible.push(i);
  previewStars.n=visible.length;
  for (const key of ['ra','dec','mag','bv']) {
    const fullColumn=Buffer.from(stars[key],'base64'), column=Buffer.alloc(visible.length*2);
    visible.forEach((index,i)=>fullColumn.copy(column,i*2,index*2,index*2+2));
    previewStars[key]=column.toString('base64');
  }
  const previews={};
  for (const [key,name] of Object.entries({earth:'earth_4096',night:'earth-night-4096',moon:'moon_4096',sky:'milkyway-2020-4k'})) {
    previews[key]='data:image/jpeg;base64,'+(await readFile(path.join(directory,'preview',name+'.jpg'))).toString('base64');
  }
  const assets={name:'map-startup-assets',setup(builder) {
    builder.onLoad({filter:/hipparcos-v8\.json$/},()=>({contents:JSON.stringify({stars:previewStars}),loader:'json'}));
    if (hosted) builder.onLoad({filter:/de440s-context\.json$/},()=>({contents:JSON.stringify(startupEphemeris(JSON.parse(full))),loader:'json'}));
    builder.onResolve({filter:/\/assets\/.+\.jpg$/},args=>({
      path:details.get(path.parse(args.path).name) || '#map-image-'+path.parse(args.path).name,namespace:'texture-url'
    }));
    builder.onLoad({filter:/.*/,namespace:'texture-url'},args=>({contents:'export default '+JSON.stringify(args.path)}));
  }};
  const result=await build({entryPoints:[path.join(root,'web/map/main.js')],bundle:true,write:false,format:'iife',
    target:'es2020',minify:true,legalComments:'inline',
    plugins:[assets,localThree],banner:{js:'/*! '+licenses.join('\n')+' */'},
    define:{ORBIT_WORKER_SOURCE:JSON.stringify(worker),ORBIT_PREVIEWS:JSON.stringify(previews),
      ORBIT_FULL_STARS:JSON.stringify('#map-stars'),...(hosted && {ORBIT_FULL_EPHEMERIS:JSON.stringify(ephemeris)})}});
  // Start the viewer as soon as its bytes arrive. Each following element becomes
  // available atomically as the HTML parser reaches the end of its start tag.
  const code=result.outputFiles[0].text;
  const html=[hosted ? '<script async src="'+await asset('viewer','js',code)+'"></script>' :
    '<script>'+code.replaceAll(/<\/script/gi,'<\\/script')+'</script>'];
  const payload=(id,value)=>html.push('<div hidden id="'+id+'" data-map-payload="'+value+'"></div>');
  payload('map-stars',JSON.stringify(stars).replaceAll('&','&amp;').replaceAll('"','&quot;'));
  for (const name of ['earth_4096','milkyway-2020-4k','earth-night-4096','moon_4096',...(hosted ? [] : detailNames)]) {
    const jpeg=await readFile(path.join(directory,name+'.jpg'));
    payload('map-image-'+name,'data:image/jpeg;base64,'+jpeg.toString('base64'));
  }
  return html.join('\n');
}

// Both the 16-day DE440 blocks and weekly attitude knots start on this grid.
export function startupEphemeris(data,now=Date.now()) {
  const day=86400000, grid=112*day;
  const start=Math.max(0,Math.floor((now-data.start_ms)/grid)*grid-grid);
  const stop=Math.min(data.end_ms-data.start_ms,start+3*grid);
  if (stop<=start) return data;
  function subset(key,step,values) {
    const bytes=Buffer.from(data[key],'base64');
    return bytes.subarray(start/step*values*4,(Math.ceil(stop/step)+1)*values*4).toString('base64');
  }
  return {...data,start_ms:data.start_ms+start,end_ms:data.start_ms+stop,
    coefficients:subset('coefficients',data.block_s*1000,6*data.terms),
    low:subset('low',data.block_s*1000,12),attitude:subset('attitude',data.attitude_step_s*1000,4)};
}
