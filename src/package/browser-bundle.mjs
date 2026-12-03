import { build } from 'esbuild';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../../',import.meta.url));
const vendor = path.join(root,'web/vendor/three');

export async function browserBundle(entry,options = {}) {
  const result = await build({
    entryPoints:[path.resolve(root,entry)], bundle:true, write:false, format:'iife',
    target:'es2022', minify:true, legalComments:'inline',
    plugins:[{name:'local-three',setup(builder) {
      builder.onResolve({filter:/^three$/},()=>({path:path.join(vendor,'three.module.min.js')}));
      builder.onResolve({filter:/^three\/addons\//},args=>({path:path.join(vendor,args.path.slice(6))}));
    }}],
    ...options,
  });
  return result.outputFiles[0].text;
}
