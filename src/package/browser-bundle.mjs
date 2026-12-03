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
  const assets={name:'cacheable-map-assets',setup(builder) {
    builder.onResolve({filter:/\/assets\/.+\.(jpg|json)$/},async args=>{
      const file=path.resolve(args.resolveDir,args.path);
      const bytes=await readFile(file), parsed=path.parse(file);
      const hash=createHash('sha256').update(bytes).digest('hex').slice(0,16);
      const name=parsed.name+'-'+hash;
      if (parsed.ext==='.jpg') {
        await writeFile(path.join(outdir,name+'.jpg'),bytes);
        return {path:'assets/'+name+'.jpg',namespace:'texture-url'};
      }
      // The ephemeris imports native JSON. Other catalogs use ordinary ES module imports.
      const native=args.with.type==='json', filename=name+(native?'.json':'.mjs');
      await writeFile(path.join(outdir,filename),native?bytes:'export default '+bytes.toString('utf8')+';');
      return {path:'./'+filename,external:true};
    });
    builder.onLoad({filter:/.*/,namespace:'texture-url'},args=>({contents:'export default '+JSON.stringify(args.path)}));
  }};
  const result=await build({entryPoints:[path.join(root,'web/map/hosted.js')],bundle:true,format:'esm',splitting:true,
    outdir,outExtension:{'.js':'.mjs'},entryNames:'[name]-[hash]',chunkNames:'[name]-[hash]',metafile:true,
    target:'esnext',minify:true,legalComments:'inline',plugins:[assets,localThree],
    banner:{js:'/*! '+licenses.join('\n')+' */'},define:{ORBIT_WORKER_SOURCE:JSON.stringify(worker)}});
  const entry=Object.entries(result.metafile.outputs).find(([,info])=>info.entryPoint?.endsWith('map/hosted.js'))[0];
  return '<script type="module" src="assets/'+path.basename(entry)+'"></script>';
}
