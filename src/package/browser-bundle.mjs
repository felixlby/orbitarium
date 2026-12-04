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

export async function hostedBundle(folder,worker,licenses) {
  const outdir=path.join(folder,'assets');
  await mkdir(outdir,{recursive:true});
  const directory=path.join(root,'web/assets');
  const full=await readFile(path.join(directory,'de440s-context.json'));
  const filename='de440s-'+createHash('sha256').update(full).digest('hex').slice(0,16)+'.json';
  await writeFile(path.join(outdir,filename),full);
  const {stars}=JSON.parse(await readFile(path.join(directory,'hipparcos-v8.json')));
  const fullStars=JSON.stringify(stars);
  const starsFile='hipparcos-'+createHash('sha256').update(fullStars).digest('hex').slice(0,16)+'.json';
  await writeFile(path.join(outdir,starsFile),fullStars);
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
    builder.onLoad({filter:/de440s-context\.json$/},()=>({contents:JSON.stringify(startupEphemeris(JSON.parse(full))),loader:'json'}));
    builder.onResolve({filter:/\/assets\/.+\.jpg$/},async args=>{
      const file=path.resolve(args.resolveDir,args.path), bytes=await readFile(file);
      const name=path.parse(file).name+'-'+createHash('sha256').update(bytes).digest('hex').slice(0,16)+'.jpg';
      await writeFile(path.join(outdir,name),bytes);
      return {path:'assets/'+name,namespace:'texture-url'};
    });
    builder.onLoad({filter:/.*/,namespace:'texture-url'},args=>({contents:'export default '+JSON.stringify(args.path)}));
  }};
  const result=await build({entryPoints:[path.join(root,'web/map/main.js')],bundle:true,format:'iife',
    outdir,entryNames:'map',metafile:true,target:'es2020',minify:true,legalComments:'inline',
    plugins:[assets,localThree],banner:{js:'/*! '+licenses.join('\n')+' */'},
    define:{ORBIT_WORKER_SOURCE:JSON.stringify(worker),ORBIT_PREVIEWS:JSON.stringify(previews),
      ORBIT_FULL_STARS:JSON.stringify('assets/'+starsFile),ORBIT_FULL_EPHEMERIS:JSON.stringify('assets/'+filename)}});
  const entry=Object.keys(result.metafile.outputs)[0];
  const version=createHash('sha256').update(await readFile(entry)).digest('hex').slice(0,16);
  return `<script defer src="assets/${path.basename(entry)}?v=${version}" onerror="document.getElementById('status').textContent='Map download failed. Reload to retry.'"></script>`;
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
